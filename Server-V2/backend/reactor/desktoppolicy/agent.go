package reactordesktoppolicy

import (
	"log/slog"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/mcp"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

type agentManagedMcp struct {
	Servers []mcp.ManagedMcpServer `json:"servers"`
}

type agentPolicyView struct {
	DefaultApprovalMode   string   `json:"defaultApprovalMode"`
	CommandBlacklist      []string `json:"commandBlacklist"`
	EgressAllowlist       []string `json:"egressAllowlist"`
	Quota                 Quota    `json:"quota"`
	ProductDocsURL        *string  `json:"productDocsUrl"`
	AllowedInterfaceModes []string `json:"allowedInterfaceModes"`
	// ComputerUseAllowed 是当前用户是否被允许使用电脑控制（桌面端据此隐藏入口并阻断执行）。
	// 缺省 false：未配置/解析失败一律按禁止处理。
	ComputerUseAllowed bool            `json:"computerUseAllowed"`
	ManagedMcp         agentManagedMcp `json:"managedMcp"`
	PolicyVersion      string          `json:"policyVersion"`
}

func (s *Service) registerAgent(router chi.Router) {
	router.Get("/desktop/policy", s.agentGetPolicy)
}

func (s *Service) agentGetPolicy(w http.ResponseWriter, r *http.Request) {
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusForbidden, Code: "forbidden", Message: "缺少当前用户身份",
		})
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	record, err := s.getPolicy(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	modes, err := s.allowedModesFor(r.Context(), user)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	computerUseAllowed, err := s.computerUseAllowedFor(r.Context(), user)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	managedMcp := agentManagedMcp{Servers: []mcp.ManagedMcpServer{}}
	if servers, err := mcp.ManagedServersForUser(r.Context(), s.pool, user.ID); err != nil {
		slog.WarnContext(r.Context(), "读取托管 MCP 策略失败，本次下发空托管面",
			"module", "reactor.desktoppolicy", "operation", "ManagedServersForUser", "error", err)
	} else if servers != nil {
		managedMcp.Servers = servers
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"policy": agentPolicyView{
			DefaultApprovalMode:   record.Policy.DefaultApprovalMode,
			CommandBlacklist:      record.Policy.CommandBlacklist,
			EgressAllowlist:       record.Policy.EgressAllowlist,
			Quota:                 record.Policy.Quota,
			ProductDocsURL:        record.Policy.ProductDocsURL,
			AllowedInterfaceModes: modes,
			ComputerUseAllowed:    computerUseAllowed,
			ManagedMcp:            managedMcp,
			PolicyVersion:         derivePolicyVersionWithManaged(record.UpdatedAt, record.Policy, managedMcp.Servers),
		},
	})
}
