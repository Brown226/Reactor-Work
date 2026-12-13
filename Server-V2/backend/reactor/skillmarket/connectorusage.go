package reactorskillmarket

import (
	"context"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

// 连接器使用分析。
//
// 口径边界（重要，见 docs/specs/resource-analysis-tab.md §3）：
//   - **远端 MCP**（`transport != 'local'`）由服务端代理调用，`mcp_tool_calls`
//     在网关结算时写入，有真实数据。
//   - **本机工程软件**（`transport = 'local'`）在客户端本地执行，不经网关，
//     服务端永远没有调用记录。这类连接器只返回安装态信息（是否存在、是否启用），
//     调用相关字段恒为 0 / null，前端必须明确标注，不能让管理员误以为也统计了。
//
// 安装态：连接器没有用户态表（无 user_connector_state），「安装」在本机诊断语义下
// 由客户端自己判断（有没有装那个软件），服务端无从知晓，因此不返回安装人数。

// connectorUsage 是单个连接器的使用聚合。
type connectorUsage struct {
	ID          string            `json:"id"`
	Name        string            `json:"name"`
	NameI18n    map[string]string `json:"name_i18n,omitempty"`
	Enabled     bool              `json:"enabled"`
	Transport   string            `json:"transport"`
	Description string            `json:"description"`
	// 与 name_i18n 同口径；分析页展示中文名而不是 slug。
	DescriptionI18n map[string]string `json:"description_i18n,omitempty"`
	// 远端 MCP 才有意义；本机连接器恒为 0 / null（不经网关）。
	Calls       int64      `json:"calls"`
	FailedCalls int64      `json:"failed_calls"`
	UsedUsers   int64      `json:"used_users"`
	LastUsedAt  *time.Time `json:"last_used_at"`
	CountsCalls bool       `json:"counts_calls"`
	// 可见人数：授权展开到具体用户后的去重计数；0 = 上架但没人能用。
	VisibleUsers int64 `json:"visible_users"`
}

type connectorUsageResponse struct {
	Items []connectorUsage `json:"items"`
}

// adminConnectorUsage 返回连接器列表与网关实测调用统计。
//
// 与 adminMarketUsage 分开：连接器没有安装用户态，指标维度完全不同
// （安装人数 vs 调用次数），塞进同一响应会让两边字段都半空。
func (s *Service) adminConnectorUsage(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	items, err := s.listConnectorUsage(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, connectorUsageResponse{Items: items})
}

// listConnectorUsage 列出未删除连接器，并为远端 MCP 关联网关调用统计。
//
// `counts_calls` 明确告诉前端「这条记录的调用数据是否可信」：本机连接器为 false，
// 前端据此显示「本机诊断，不产生网关调用」而不是一个 0。
func (s *Service) listConnectorUsage(ctx context.Context) ([]connectorUsage, error) {
	rows, err := s.pool.Query(ctx, `
		WITH RECURSIVE group_tree AS (
			SELECT g.id, g.id AS root
			FROM groups g
			WHERE g.deleted_at IS NULL
			UNION ALL
			SELECT c.id, t.root
			FROM groups c
			JOIN group_tree t ON c.parent_id = t.id
			WHERE c.deleted_at IS NULL
		), visible AS (
			SELECT rag.resource_id, count(DISTINCT u.id) AS visible_users
			FROM resource_access_grants rag
			JOIN users u ON u.deleted_at IS NULL AND (
				rag.all_users
				OR (rag.user_id IS NOT NULL AND u.id = rag.user_id)
				OR (rag.role IS NOT NULL AND u.role = rag.role)
				OR (rag.group_id IS NOT NULL AND EXISTS (
					SELECT 1
					FROM group_tree t
					JOIN group_users gu ON gu.group_id = t.id
					WHERE t.root = rag.group_id
					  AND gu.user_id = u.id
					  AND gu.removed_at IS NULL
				))
			)
			WHERE rag.resource_type = 'connector'
			GROUP BY rag.resource_id
		)
		SELECT c.id::text, c.name, c.name_i18n, c.enabled, c.transport, c.description,
			c.description_i18n,
			COALESCE(u.calls, 0), COALESCE(u.failed_calls, 0),
			COALESCE(u.used_users, 0), u.last_used_at,
			COALESCE(v.visible_users, 0)
		FROM connectors c
		LEFT JOIN (
			SELECT connector_id,
				count(*) AS calls,
				count(*) FILTER (WHERE status = 'failed') AS failed_calls,
				count(DISTINCT user_id) AS used_users,
				max(started_at) AS last_used_at
			FROM mcp_tool_calls
			GROUP BY connector_id
		) u ON u.connector_id = c.id
		LEFT JOIN visible v ON v.resource_id = c.id
		WHERE c.deleted_at IS NULL
		ORDER BY COALESCE(u.calls, 0) DESC, lower(c.name) ASC, c.id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []connectorUsage{}
	for rows.Next() {
		var item connectorUsage
		if err := rows.Scan(&item.ID, &item.Name, &item.NameI18n, &item.Enabled, &item.Transport,
			&item.Description, &item.DescriptionI18n, &item.Calls, &item.FailedCalls,
			&item.UsedUsers, &item.LastUsedAt, &item.VisibleUsers); err != nil {
			return nil, err
		}
		// 只有走服务端代理的远端 MCP 才有可信调用数据。
		item.CountsCalls = item.Transport != "local"
		if !item.CountsCalls {
			// 本机连接器：调用字段清零，避免「0 次调用」被误读成「统计到了但没人用」。
			item.Calls, item.FailedCalls, item.UsedUsers, item.LastUsedAt = 0, 0, 0, nil
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}
