package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/mcp/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// ToolPolicy 是逐工具三档策略。未登记工具一律按 ask（fail-closed：多问一次好过悄悄放行）。
type ToolPolicy string

const (
	ToolPolicyAllow ToolPolicy = "allow"
	ToolPolicyAsk   ToolPolicy = "ask"
	ToolPolicyBlock ToolPolicy = "block"
)

const DefaultToolPolicy = ToolPolicyAsk

var toolNamePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

func normalizeToolPolicy(value string) ToolPolicy {
	switch ToolPolicy(value) {
	case ToolPolicyAllow:
		return ToolPolicyAllow
	case ToolPolicyBlock:
		return ToolPolicyBlock
	case ToolPolicyAsk:
		return ToolPolicyAsk
	default:
		return ToolPolicyAsk
	}
}

func normalizePolicyValue(value any) ToolPolicy {
	text, _ := value.(string)
	return normalizeToolPolicy(text)
}

func (s *Service) toolPolicies(ctx context.Context, q resource.Queryer, connectorID string) (map[string]ToolPolicy, *time.Time, error) {
	rows, err := sqlc.New(q).ListToolPolicies(ctx, connectorID)
	if err != nil {
		return nil, nil, err
	}
	policies := make(map[string]ToolPolicy, len(rows))
	var updatedAt *time.Time
	for _, row := range rows {
		policies[row.ToolName] = normalizeToolPolicy(row.Policy)
		if updatedAt == nil || row.UpdatedAt.After(*updatedAt) {
			value := row.UpdatedAt
			updatedAt = &value
		}
	}
	return policies, updatedAt, nil
}

// toolProblem 对齐旧治理面的 problem 语义：坏工具不进入模型目录，也不允许被调用。
// 发现流程会跳过无法形成稳定策略键的工具；这里继续拦截名字或根 schema 不合约的工具。
func toolProblem(tool remoteTool) string {
	return toolProblemFor(tool.Name, tool.InputSchema)
}

func toolProblemFor(name string, schema map[string]any) string {
	if !toolNamePattern.MatchString(name) {
		return "工具名缺失或含非法字符"
	}
	if schema == nil {
		return "缺少 inputSchema"
	}
	if rawType, ok := schema["type"]; ok {
		rootType, isString := rawType.(string)
		if !isString || (rootType != "" && rootType != "object") {
			return "inputSchema 根类型必须是 object"
		}
	}
	data, err := json.Marshal(schema)
	if err != nil {
		return "inputSchema 无法序列化"
	}
	if len(data) > 64*1024 {
		return "inputSchema 超过 64KB 上限"
	}
	return ""
}

func policyFor(policies map[string]ToolPolicy, name string) ToolPolicy {
	if policy, ok := policies[name]; ok {
		return normalizeToolPolicy(string(policy))
	}
	return DefaultToolPolicy
}

// visibleTools 过滤 block/problem：调用方（管理端）需要看到全部工具时不要使用它。
func visibleTools(tools []resource.Object) []resource.Object {
	out := make([]resource.Object, 0, len(tools))
	for _, tool := range tools {
		if tool.String("problem") != "" || tool.String("policy") == string(ToolPolicyBlock) {
			continue
		}
		out = append(out, tool)
	}
	return out
}

type toolPolicyView struct {
	ConnectorID       string                `json:"connector_id"`
	DefaultToolPolicy ToolPolicy            `json:"default_tool_policy"`
	ToolPolicy        map[string]ToolPolicy `json:"tool_policy"`
	UpdatedAt         *time.Time            `json:"updated_at"`
}

func (s *Service) getToolPolicy(w http.ResponseWriter, r *http.Request) {
	u, _ := identity.UserFromContext(r.Context())
	connector, err := s.Connector(r.Context(), s.Store.Pool, chi.URLParam(r, "id"), u.ID, true)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	policies, updatedAt, err := s.toolPolicies(r.Context(), s.Store.Pool, connector.String("id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, toolPolicyView{
		ConnectorID:       connector.String("id"),
		DefaultToolPolicy: DefaultToolPolicy,
		ToolPolicy:        policies,
		UpdatedAt:         updatedAt,
	})
}

func (s *Service) putToolPolicy(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Policy map[string]any `json:"policy"`
	}
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if input.Policy == nil {
		resource.Fail(r.Context(), w, resource.Invalid("policy 必须是对象"))
		return
	}
	u, _ := identity.UserFromContext(r.Context())
	connector, err := s.Connector(r.Context(), s.Store.Pool, chi.URLParam(r, "id"), u.ID, true)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	tx, err := s.Store.Pool.Begin(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	defer rollbackMCP(r.Context(), tx, connector.String("id"), "", "put_tool_policy")
	queries := sqlc.New(tx)
	known, err := queries.ListKnownToolNames(r.Context(), connector.String("id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	knownSet := make(map[string]struct{}, len(known))
	for _, name := range known {
		knownSet[name] = struct{}{}
	}
	policy := make(map[string]ToolPolicy, len(input.Policy))
	names := make([]string, 0, len(input.Policy))
	for name, value := range input.Policy {
		name = strings.TrimSpace(name)
		if name == "" {
			resource.Fail(r.Context(), w, resource.InvalidCode("unknown_mcp_tool", "工具名不能为空"))
			return
		}
		if _, ok := knownSet[name]; !ok {
			resource.Fail(r.Context(), w, resource.InvalidCode("unknown_mcp_tool", "工具「"+name+"」不在当前快照中，请先同步"))
			return
		}
		policy[name] = normalizePolicyValue(value)
		names = append(names, name)
	}
	sort.Strings(names)
	if err = queries.DeleteToolPolicies(r.Context(), connector.String("id")); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	for _, name := range names {
		if err = queries.UpsertToolPolicy(r.Context(), sqlc.UpsertToolPolicyParams{
			ConnectorID:     connector.String("id"),
			ToolName:        name,
			Policy:          string(policy[name]),
			UpdatedByUserID: &u.ID,
		}); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
	}
	if err = resource.Audit(r.Context(), tx, u.ID, "mcp_tool_policy", connector.String("id"), "configure"); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if err = tx.Commit(r.Context()); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	updatedAt, err := s.toolPolicyUpdatedAt(r.Context(), connector.String("id"))
	if err != nil {
		slog.WarnContext(r.Context(), "操作失败", "module", "mcp", "operation", "putToolPolicy", "error", err)
	}
	resource.JSON(r.Context(), w, http.StatusOK, toolPolicyView{
		ConnectorID:       connector.String("id"),
		DefaultToolPolicy: DefaultToolPolicy,
		ToolPolicy:        policy,
		UpdatedAt:         updatedAt,
	})
}

func (s *Service) toolPolicyUpdatedAt(ctx context.Context, connectorID string) (*time.Time, error) {
	var value *time.Time
	err := s.Store.Pool.QueryRow(ctx, `SELECT max(updated_at) FROM mcp_tool_policy WHERE connector_id = $1`, connectorID).Scan(&value)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return value, err
}
