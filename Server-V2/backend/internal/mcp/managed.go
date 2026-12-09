package mcp

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

// ManagedMcpServer 是 GET /api/v1/desktop/policy 的 managedMcp.servers[] 下发形状。
// 红线：不包含上游 URL、请求头或任何凭据；端侧只拿策略，不拿连接秘密。
type ManagedMcpServer struct {
	ID                string                `json:"id"`
	Name              string                `json:"name"`
	DisplayName       string                `json:"displayName"`
	Type              string                `json:"type"`
	Enabled           bool                  `json:"enabled"`
	ToolPolicy        map[string]ToolPolicy `json:"toolPolicy"`
	DefaultToolPolicy ToolPolicy            `json:"defaultToolPolicy"`
	UpdatedAt         string                `json:"updatedAt"`
}

// ManagedServersForUser 计算当前用户可见、已启用、认证模式为 none/centralized 的
// 托管连接。可见性复用 resource 的授权语义（系统资源可用性 + 资源授权 + 专家绑定）。
func ManagedServersForUser(ctx context.Context, q resource.Queryer, userID string) ([]ManagedMcpServer, error) {
	systemAllowed, err := resource.CanUseSystem(ctx, q, userID)
	if err != nil {
		return nil, err
	}
	rows, err := q.Query(ctx, `
		SELECT
			c.id::text,
			c.name,
			c.description,
			c.ownership_type,
			c.owner_user_id::text,
			c.updated_at,
			(SELECT max(p.updated_at) FROM mcp_tool_policy p WHERE p.connector_id = c.id) AS policy_updated_at
		FROM connectors c
		WHERE c.deleted_at IS NULL
			AND c.enabled
			-- 只取远端连接器：本机工程软件（transport=local）的 authorization_mode
			-- 同样是 none，不过滤就会漏进托管面，被端侧当成 HTTP MCP 注入并指向
			-- 服务端 relay，而 relay 对 local 明确返回 -32602。本机连接器走
			-- /api/v1/engineering/connectors 那条通道。
			AND c.transport = 'remote'
			AND c.authorization_mode IN ('none', 'centralized')
		ORDER BY lower(c.name), c.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	servers := []ManagedMcpServer{}
	for rows.Next() {
		var (
			id, name, description string
			ownershipType         string
			ownerUserID           string
			updatedAt             time.Time
			policyUpdatedAt       *time.Time
		)
		if err = rows.Scan(&id, &name, &description, &ownershipType, &ownerUserID, &updatedAt, &policyUpdatedAt); err != nil {
			return nil, err
		}
		visible, err := connectorVisible(ctx, q, userID, id, ownershipType, ownerUserID, systemAllowed)
		if err != nil {
			return nil, err
		}
		if !visible {
			continue
		}
		policy, err := managedToolPolicy(ctx, q, id)
		if err != nil {
			return nil, err
		}
		effectiveUpdatedAt := updatedAt
		if policyUpdatedAt != nil && policyUpdatedAt.After(effectiveUpdatedAt) {
			effectiveUpdatedAt = *policyUpdatedAt
		}
		displayName := strings.TrimSpace(description)
		if displayName == "" {
			displayName = name
		}
		servers = append(servers, ManagedMcpServer{
			ID:                id,
			Name:              name,
			DisplayName:       displayName,
			Type:              "http",
			Enabled:           true,
			ToolPolicy:        policy,
			DefaultToolPolicy: DefaultToolPolicy,
			UpdatedAt:         effectiveUpdatedAt.UTC().Format(time.RFC3339Nano),
		})
	}
	return servers, rows.Err()
}

func connectorVisible(ctx context.Context, q resource.Queryer, userID, connectorID, ownershipType, ownerUserID string, systemAllowed bool) (bool, error) {
	if ownershipType == "system" && !systemAllowed {
		return false, nil
	}
	if ownershipType == "user" && ownerUserID == userID {
		return true, nil
	}
	return resource.Allowed(ctx, q, "connector", connectorID, userID)
}

func managedToolPolicy(ctx context.Context, q resource.Queryer, connectorID string) (map[string]ToolPolicy, error) {
	rows, err := q.Query(ctx, `
		SELECT t.name, COALESCE(p.policy, 'ask'), t.input_schema
		FROM mcp_tools t
		JOIN connectors c ON c.id = t.connector_id
		LEFT JOIN LATERAL (
			SELECT cr.id, cr.tools_synced_at
			FROM connector_credentials cr
			WHERE cr.connector_id = c.id
				AND cr.user_id IS NULL
				AND cr.revoked_at IS NULL
			ORDER BY cr.created_at DESC, cr.id DESC
			LIMIT 1
		) central ON c.authorization_mode = 'centralized'
		LEFT JOIN mcp_tool_policy p
			ON p.connector_id = t.connector_id AND p.tool_name = t.name
		WHERE t.connector_id = $1
			AND t.deleted_at IS NULL
			AND t.enabled
			AND t.config_revision = c.config_revision
			AND (
				(c.authorization_mode = 'none'
					AND t.credential_id IS NULL
					AND t.discovered_at = c.tools_synced_at)
				OR
				(c.authorization_mode = 'centralized'
					AND t.credential_id = central.id
					AND t.discovered_at = central.tools_synced_at)
			)
		ORDER BY t.name`, connectorID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	policies := map[string]ToolPolicy{}
	for rows.Next() {
		var (
			name   string
			policy string
			raw    []byte
		)
		if err = rows.Scan(&name, &policy, &raw); err != nil {
			return nil, err
		}
		var schema map[string]any
		if err = json.Unmarshal(raw, &schema); err != nil || toolProblemFor(name, schema) != "" {
			continue
		}
		normalized := normalizeToolPolicy(policy)
		// block 保留在策略表里，端侧据此显式拒绝；网关目录另行过滤，不把可调用项暴露给模型。
		policies[name] = normalized
	}
	return policies, rows.Err()
}
