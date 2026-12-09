package mcp

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

// engineeringConnector 是下发给客户端的本机工程软件连接器。
//
// 字段与客户端 DesktopServerSpec 一一对应
// （packages/services/src/engineering/mcp-link/registry.ts），客户端拿到后
// 直接并入自己的连接器目录，不需要再做一层映射。
type engineeringConnector struct {
	Server       string   `json:"server"`
	ProductName  string   `json:"productName"`
	ExeName      string   `json:"exeName"`
	ProgID       string   `json:"progId,omitempty"`
	Bridge       string   `json:"bridge"`
	CatalogID    string   `json:"catalogId,omitempty"`
	FeaturePaths []string `json:"featurePaths,omitempty"`
	ExeEnvVars   []string `json:"exeEnvVars,omitempty"`
	RootEnvVars  []string `json:"rootEnvVars,omitempty"`
	// SkillDir 是该软件对应的技能目录名（如 PKPM-Link）。建模内核没有本地 API
	// 目录，能力总览与「一键用它」都靠它定位技能包，缺了这两个卡片就没有入口。
	SkillDir string `json:"skillDir,omitempty"`
	// Starters 是多条示例问法，客户端详情弹层逐条列出、点一下预填到新会话草稿。
	// 单条 hint 只能演示一次；用户常常不知道「这东西还能干什么」，所以允许多条。
	Starters []string `json:"starters,omitempty"`
	Note     string   `json:"note,omitempty"`
	Hint     string   `json:"hint,omitempty"`
}

// engineeringConnectorCatalog 是下发响应。
//
// revision 用连接器的最大 config_revision 与数量共同推导，客户端据此判断
// 是否需要重写本地缓存文件，避免每次启动都无谓落盘。
type engineeringConnectorCatalog struct {
	Revision   string                 `json:"revision"`
	Connectors []engineeringConnector `json:"connectors"`
}

// engineeringConnectors 下发当前用户可见的本机工程软件连接器。
//
// 只返回 transport=local 且已启用的连接器：远端 MCP 连接器走的是
// managedMcp（桌面策略）那条通道，两者语义不同——远端由服务端代理，
// 本机由客户端自己执行。
func (s *Service) engineeringConnectors(w http.ResponseWriter, r *http.Request) {
	user, ok := identity.UserFromContext(r.Context())
	if !ok || strings.TrimSpace(user.ID) == "" {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusUnauthorized, Code: "unauthorized", Message: "请先登录",
		})
		return
	}
	catalog, err := s.engineeringCatalog(r.Context(), s.Store.Pool, user.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, catalog)
}

func (s *Service) engineeringCatalog(ctx context.Context, q resource.Queryer, userID string) (engineeringConnectorCatalog, error) {
	systemAllowed, err := resource.CanUseSystem(ctx, q, userID)
	if err != nil {
		return engineeringConnectorCatalog{}, err
	}
	rows, err := q.Query(ctx, `
		SELECT
			c.id::text,
			c.name,
			c.ownership_type,
			c.owner_user_id::text,
			c.local_spec,
			c.config_revision
		FROM connectors c
		WHERE c.deleted_at IS NULL
			AND c.enabled
			AND c.transport = 'local'
		ORDER BY lower(c.name), c.id`)
	if err != nil {
		return engineeringConnectorCatalog{}, err
	}
	defer rows.Close()

	result := engineeringConnectorCatalog{Connectors: []engineeringConnector{}}
	parts := []string{}
	for rows.Next() {
		var (
			id, name, ownershipType, ownerUserID string
			rawSpec                              []byte
			revision                             int64
		)
		if err := rows.Scan(&id, &name, &ownershipType, &ownerUserID, &rawSpec, &revision); err != nil {
			return engineeringConnectorCatalog{}, err
		}
		visible, err := connectorVisible(ctx, q, userID, id, ownershipType, ownerUserID, systemAllowed)
		if err != nil {
			return engineeringConnectorCatalog{}, err
		}
		if !visible {
			continue
		}
		spec, err := decodeLocalSpec(rawSpec)
		if err != nil {
			// 单条脏数据不该让整份目录下发失败：跳过它，其余照常下发。
			continue
		}
		entry := engineeringConnector{
			Server:       textOf(spec["server"]),
			ProductName:  textOf(spec["productName"]),
			ExeName:      textOf(spec["exeName"]),
			ProgID:       textOf(spec["progId"]),
			Bridge:       textOf(spec["bridge"]),
			CatalogID:    textOf(spec["catalogId"]),
			FeaturePaths: stringSlice(spec["featurePaths"]),
			ExeEnvVars:   stringSlice(spec["exeEnvVars"]),
			RootEnvVars:  stringSlice(spec["rootEnvVars"]),
			SkillDir:     textOf(spec["skillDir"]),
			Starters:     stringSlice(spec["starters"]),
			Note:         textOf(spec["note"]),
			Hint:         textOf(spec["hint"]),
		}
		// server 是客户端注册表的主键，缺失就没有意义；productName 缺失时退回连接器名。
		if entry.Server == "" {
			entry.Server = strings.ToLower(strings.ReplaceAll(name, " ", "-"))
		}
		if entry.ProductName == "" {
			entry.ProductName = name
		}
		result.Connectors = append(result.Connectors, entry)
		parts = append(parts, id+":"+resource.Hash(rawSpec))
	}
	if err := rows.Err(); err != nil {
		return engineeringConnectorCatalog{}, err
	}
	// revision 覆盖「条目集合」与「每条内容」，任一变化都会让客户端重写缓存。
	result.Revision = resource.Hash(strings.Join(parts, "|"))
	return result, nil
}

// decodeLocalSpec 把库里的 jsonb 解析成字符串 map。
//
// 用 map[string]any 而不是强类型结构：local_spec 的字段集与客户端
// DesktopServerSpec 同步演进，服务端不做字段级建模，避免加字段就要改两端。
func decodeLocalSpec(raw []byte) (map[string]any, error) {
	if len(raw) == 0 {
		return map[string]any{}, nil
	}
	var spec map[string]any
	if err := json.Unmarshal(raw, &spec); err != nil {
		return nil, err
	}
	if spec == nil {
		spec = map[string]any{}
	}
	return spec, nil
}

// textOf 把 jsonb 里的任意值取成去空白的字符串；非字符串一律视为空。
func textOf(value any) string {
	text, ok := value.(string)
	if !ok {
		return ""
	}
	return strings.TrimSpace(text)
}

func stringSlice(value any) []string {
	items, ok := value.([]any)
	if !ok {
		return nil
	}
	result := make([]string, 0, len(items))
	for _, item := range items {
		if text, ok := item.(string); ok {
			if trimmed := strings.TrimSpace(text); trimmed != "" {
				result = append(result, trimmed)
			}
		}
	}
	return result
}
