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
	// DevelopmentAllowed 是当前账号是否具备开发能力（终端、代码、网络与部署）。
	// 与 allowedInterfaceModes 同源于编程模式受众，但语义是能力授权而非界面档位；
	// 缺省 false：未配置/解析失败一律按办公账号处理。
	DevelopmentAllowed bool `json:"developmentAllowed"`
	// ComputerUseAllowed 是当前用户是否被允许使用电脑控制（桌面端据此隐藏入口并阻断执行）。
	// 缺省 false：未配置/解析失败一律按禁止处理。
	ComputerUseAllowed bool `json:"computerUseAllowed"`
	// BrowserUseAllowed 是当前用户是否被允许使用浏览器控制（browser-use 插件）。
	// 缺省 false：浏览器自动化等同外网通道，未配置一律禁止。
	BrowserUseAllowed bool `json:"browserUseAllowed"`
	// BlockedPlugins 是当前用户不可用的插件 id 列表（服务端权威）。
	// 客户端据此强制停用；空数组 = 不限制。内置插件与市场插件共用这一份。
	BlockedPlugins []string          `json:"blockedPlugins"`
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
	modes, developmentAllowed, err := s.allowedModesAndDevelopmentFor(r.Context(), user)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	computerUseAllowed, err := s.computerUseAllowedFor(r.Context(), user)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	browserUseAllowed, err := s.browserUseAllowedFor(r.Context(), user)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	blockedPlugins, err := s.blockedPluginsFor(r.Context(), user)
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
			DevelopmentAllowed:    developmentAllowed,
			ComputerUseAllowed:    computerUseAllowed,
			BrowserUseAllowed:     browserUseAllowed,
			BlockedPlugins:        blockedPlugins,
			ManagedMcp:            managedMcp,
			// 按 viewer 计算的能力也纳入版本：管理员收回开发者权限时，端侧会话级
			// 「不再询问」授权必须随之失效，否则旧会话仍按宽工具面运行。
			PolicyVersion: derivePolicyVersionWithCapabilities(
				record.UpdatedAt,
				record.Policy,
				managedMcp.Servers,
				developmentAllowed,
			),
		},
	})
}
