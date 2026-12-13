package reactorskillmarket

import (
	"context"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

// 插件使用分析。
//
// 口径边界（和技能/专家的「安装分析」不同，别混在一起看）：
//   - 下载次数：`plugin_marketplace.download_count`，服务端下载接口自增，是真实数据。
//   - 可见人数：`reactor_plugin_policy` 按受众展开到具体用户（分组含子分组）。
//     没有策略行 = 默认全员可用，与 putPluginPolicies「删掉的行即恢复默认可用」一致。
//   - 安装 / 启用：客户端本地状态（installed_plugins.json、enabledPlugins），
//     服务端没有事实表，也没有审计事件，因此不返回、不伪造 0——页面上直接说明。
type pluginUsage struct {
	ID            string    `json:"id"`
	Name          string    `json:"name"`
	DisplayName   string    `json:"display_name"`
	Version       string    `json:"version"`
	Category      string    `json:"category"`
	Published     bool      `json:"published"`
	DownloadCount int64     `json:"download_count"`
	VisibleUsers  int64     `json:"visible_users"`
	UpdatedAt     time.Time `json:"updated_at"`
}

type pluginUsageResponse struct {
	Items []pluginUsage `json:"items"`
}

func (s *Service) adminPluginUsage(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	items, err := s.listPluginUsage(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, pluginUsageResponse{Items: items})
}

// listPluginUsage 返回插件清单与下载/可见统计，按下载次数降序。
//
// 与 adminMarketUsage 分开：插件没有 user_*_state，指标维度只有下载与可见，
// 塞进同一响应会让两边字段都半空。
func (s *Service) listPluginUsage(ctx context.Context) ([]pluginUsage, error) {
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
		), users_total AS (
			SELECT count(*) AS n FROM users WHERE deleted_at IS NULL
		), visible AS (
			SELECT p.plugin_id, count(DISTINCT u.id) AS visible_users
			FROM reactor_plugin_policy p
			JOIN users u ON u.deleted_at IS NULL AND (
				p.scope_kind = 'all'
				OR (p.scope_kind = 'role' AND u.role = ANY(p.scope_roles))
				OR (p.scope_kind = 'user' AND u.id::text = ANY(p.scope_uids))
				OR (p.scope_kind = 'group' AND EXISTS (
					SELECT 1
					FROM group_tree t
					JOIN group_users gu ON gu.group_id = t.id
					WHERE t.root::text = ANY(p.scope_group_ids)
					  AND gu.user_id = u.id
					  AND gu.removed_at IS NULL
				))
			)
			GROUP BY p.plugin_id
		)
		SELECT p.id::text, p.name, COALESCE(p.display_name, ''), p.version,
			COALESCE(p.category, ''), p.published, p.download_count,
			CASE
				WHEN pol.plugin_id IS NULL THEN total.n
				ELSE COALESCE(v.visible_users, 0)
			END,
			p.updated_at
		FROM plugin_marketplace p
		LEFT JOIN reactor_plugin_policy pol ON pol.plugin_id = p.id::text
		LEFT JOIN visible v ON v.plugin_id = p.id::text
		CROSS JOIN users_total total
		WHERE p.deleted_at IS NULL
		ORDER BY p.download_count DESC, lower(p.name) ASC, p.id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []pluginUsage{}
	for rows.Next() {
		var item pluginUsage
		if err := rows.Scan(&item.ID, &item.Name, &item.DisplayName, &item.Version,
			&item.Category, &item.Published, &item.DownloadCount, &item.VisibleUsers,
			&item.UpdatedAt); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}
