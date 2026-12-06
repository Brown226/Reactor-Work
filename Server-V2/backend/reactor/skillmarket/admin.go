package reactorskillmarket

import (
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerAdmin(router chi.Router) {
	router.Get("/skills/{id}/curation", s.adminGetSkillCuration)
	router.Put("/skills/{id}/curation", s.adminPutSkillCuration)
	// 资源安装分析（下载量排行）。见 docs/specs/resource-analysis-tab.md。
	router.Get("/market/usage", s.adminMarketUsage)
	// 连接器分析：只统计远端 MCP 的网关调用，本机连接器无调用数据。
	router.Get("/market/connector-usage", s.adminConnectorUsage)
}
