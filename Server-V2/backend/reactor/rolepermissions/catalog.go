package reactorrolepermissions

import "sort"

const CatalogVersion = "2026-12-15.1"

const (
	RoleAdmin      = "admin"
	RoleGroupAdmin = "group_admin"
	RoleUser       = "user"
)

// Role 是固定角色元数据。角色本身仍由 users.role 与分组主管关系决定，
// 本模块只维护角色到权限点的授权集合。
type Role struct {
	Key         string `json:"key"`
	LegacyKey   string `json:"legacyKey"`
	Label       string `json:"label"`
	Scope       string `json:"scope"`
	Description string `json:"description"`
	Editable    bool   `json:"editable"`
}

// Permission 是权限目录中的稳定权限点。Method/Path 只用于管理台展示，
// 不参与运行时路由匹配。
type Permission struct {
	Code        string `json:"code"`
	LegacyCode  string `json:"legacyCode,omitempty"`
	Label       string `json:"label"`
	Group       string `json:"group"`
	Description string `json:"description"`
	Method      string `json:"method"`
	Path        string `json:"path"`
}

var roleCatalog = []Role{
	{
		Key: RoleAdmin, LegacyKey: "platform_admin", Label: "平台管理员", Scope: "all",
		Description: "全公司范围，默认拥有全部权限点", Editable: true,
	},
	{
		Key: RoleGroupAdmin, LegacyKey: "dept_head", Label: "二级管理员", Scope: "groups",
		Description: "所辖分组及成员范围；由分组主管关系动态投影", Editable: true,
	},
	{
		Key: RoleUser, LegacyKey: "user", Label: "普通用户", Scope: "self",
		Description: "仅本人范围", Editable: true,
	},
}

var permissionCatalog = []Permission{
	{Code: "admin:users:read", LegacyCode: "admin:users:read", Label: "查看成员", Group: "成员与组织", Description: "查看成员列表与资料", Method: "GET", Path: "/api/admin/v1/users*"},
	{Code: "admin:users:create", LegacyCode: "admin:users:create", Label: "创建成员", Group: "成员与组织", Description: "创建本地成员、管理员或批量导入", Method: "POST", Path: "/api/admin/v1/users*"},
	{Code: "admin:users:update", LegacyCode: "admin:users:*:update", Label: "编辑成员", Group: "成员与组织", Description: "修改成员资料、角色与状态", Method: "PATCH", Path: "/api/admin/v1/users/{userID}"},
	{Code: "admin:users:delete", LegacyCode: "admin:users:*:delete", Label: "删除成员", Group: "成员与组织", Description: "删除成员", Method: "DELETE", Path: "/api/admin/v1/users/{userID}"},
	{Code: "admin:users:reset-password:create", LegacyCode: "admin:users:*:reset-password:create", Label: "重置成员密码", Group: "成员与组织", Description: "管理员重置成员登录密码", Method: "POST", Path: "/api/admin/v1/users/{userID}/reset-password"},
	{Code: "admin:groups:read", LegacyCode: "admin:depts:tree:read", Label: "查看分组", Group: "成员与组织", Description: "查看分组树、成员与主管", Method: "GET", Path: "/api/admin/v1/groups"},
	{Code: "admin:groups:create", Label: "创建分组", Group: "成员与组织", Description: "新建分组或子分组", Method: "POST", Path: "/api/admin/v1/groups"},
	{Code: "admin:groups:update", Label: "编辑分组", Group: "成员与组织", Description: "重命名、移动或调整分组", Method: "*", Path: "/api/admin/v1/groups/*"},
	{Code: "admin:groups:delete", Label: "删除分组", Group: "成员与组织", Description: "删除分组", Method: "DELETE", Path: "/api/admin/v1/groups/{groupID}"},
	{Code: "admin:groups:members:update", Label: "调整分组成员", Group: "成员与组织", Description: "设置分组成员或移动成员", Method: "PUT", Path: "/api/admin/v1/groups/{groupID}/members"},
	{Code: "admin:groups:supervisors:update", Label: "设置分组主管", Group: "成员与组织", Description: "设置分组主管，影响 group_admin 有效角色", Method: "PUT", Path: "/api/admin/v1/groups/{groupID}/supervisors"},

	{Code: "admin:roles:read", Label: "查看角色权限", Group: "角色与权限", Description: "查看固定角色与权限矩阵", Method: "GET", Path: "/api/admin/v1/role-permissions"},
	{Code: "admin:roles:update", Label: "更新角色权限", Group: "角色与权限", Description: "全量替换角色权限集合", Method: "PUT", Path: "/api/admin/v1/role-permissions/{role}"},

	{Code: "admin:audits:read", Label: "查看操作审计", Group: "运营与审计", Description: "查看管理面操作审计", Method: "GET", Path: "/api/admin/v1/audits"},
	{Code: "admin:statistics:read", Label: "查看统计报表", Group: "运营与审计", Description: "查看模型、会话、成员统计", Method: "GET", Path: "/api/admin/v1/statistics/*"},
	{Code: "admin:billing:read", Label: "查看计费与额度", Group: "运营与审计", Description: "查看账户、流水与额度", Method: "GET", Path: "/api/admin/v1/billing/*"},
	{Code: "admin:billing:update", Label: "调整计费与额度", Group: "运营与审计", Description: "调整额度、充值或计费设置", Method: "*", Path: "/api/admin/v1/billing/*"},
	{Code: "admin:sessions:read", Label: "查看会话管理", Group: "运营与审计", Description: "查看会话索引与上报明细", Method: "GET", Path: "/api/admin/v1/sessions*"},
	{Code: "admin:sessions:delete", Label: "清理会话", Group: "运营与审计", Description: "删除会话及其上报明细", Method: "DELETE", Path: "/api/admin/v1/sessions/{id}"},
	{Code: "admin:platform-ops:read", Label: "查看平台运营", Group: "运营与审计", Description: "查看桌面端/Web 端运营看板与组合用量", Method: "GET", Path: "/api/admin/v1/metrics/*"},
	{Code: "admin:market:read", Label: "查看资源市场分析", Group: "运营与审计", Description: "查看技能、专家、连接器与插件市场的使用分析", Method: "GET", Path: "/api/admin/v1/market/*"},

	{Code: "admin:models:read", Label: "查看模型", Group: "模型与资源", Description: "查看模型与供应商配置", Method: "GET", Path: "/api/admin/v1/models*"},
	{Code: "admin:models:update", Label: "管理模型", Group: "模型与资源", Description: "新增、编辑、发现或删除模型", Method: "*", Path: "/api/admin/v1/models*"},
	{Code: "admin:model-providers:read", Label: "查看模型供应商", Group: "模型与资源", Description: "查看供应商配置与测试结果", Method: "GET", Path: "/api/admin/v1/model-providers*"},
	{Code: "admin:model-providers:update", Label: "管理模型供应商", Group: "模型与资源", Description: "新增、编辑、测试或删除供应商", Method: "*", Path: "/api/admin/v1/model-providers*"},
	{Code: "admin:resources:read", Label: "查看资源授权", Group: "模型与资源", Description: "查看技能、规则、专家、连接器与知识库授权", Method: "GET", Path: "/api/admin/v1/{resources,skills,experts,rules,connectors}*"},
	{Code: "admin:resources:update", Label: "管理资源授权", Group: "模型与资源", Description: "调整资源可见范围与读写级别", Method: "*", Path: "/api/admin/v1/{resources,skills,experts,rules,connectors}*"},
	{Code: "admin:resource-packs:read", Label: "查看资源包", Group: "模型与资源", Description: "查看运行资源包与分发状态", Method: "GET", Path: "/api/admin/v1/resource-packs*"},
	{Code: "admin:resource-packs:update", Label: "管理资源包", Group: "模型与资源", Description: "上传、编辑或删除运行资源包", Method: "*", Path: "/api/admin/v1/resource-packs*"},
	{Code: "admin:kb:read", Label: "查看知识库治理", Group: "模型与资源", Description: "查看知识库广场审核、发布与成员", Method: "GET", Path: "/api/admin/v1/kb/*"},
	{Code: "admin:kb:update", Label: "管理知识库治理", Group: "模型与资源", Description: "审核、发布知识库或调整成员", Method: "*", Path: "/api/admin/v1/kb/*"},
	{Code: "admin:api-keys:read", Label: "查看 API 密钥", Group: "模型与资源", Description: "查看管理面 API 密钥", Method: "GET", Path: "/api/admin/v1/api-keys*"},
	{Code: "admin:api-keys:update", Label: "管理 API 密钥", Group: "模型与资源", Description: "创建或删除管理面 API 密钥", Method: "*", Path: "/api/admin/v1/api-keys*"},
	{Code: "admin:analytics:read", Label: "查看智能问数", Group: "智能问数", Description: "查看数据源、语义模型、查询记录、治理规则与反馈", Method: "GET", Path: "/api/admin/v1/analytics/*"},
	{Code: "admin:analytics:query", Label: "执行问数", Group: "智能问数", Description: "按语义模型试跑或自然语言提问", Method: "POST", Path: "/api/admin/v1/analytics/{plan,ask}"},
	// 自由 SQL 试跑单独授权：避免把 admin:analytics:query 授予非管理员时连带开放 /query 绕过语义层与行列规则。
	{Code: "admin:analytics:sql", Label: "执行自由 SQL", Group: "智能问数", Description: "在数据源上直接执行只读 SELECT 试跑", Method: "POST", Path: "/api/admin/v1/analytics/query"},
	{Code: "admin:analytics:update", Label: "管理智能问数", Group: "智能问数", Description: "维护数据源、语义模型、行列权限、可信问题与反馈，并提交数据集审核", Method: "*", Path: "/api/admin/v1/analytics/*"},
	// 审批发布单独授权：模型维护者可以提交审核，通过/驳回/下线由审批权限控制。
	{Code: "admin:analytics:approve", Label: "审批发布智能问数", Group: "智能问数", Description: "通过、驳回或下线智能问数数据集", Method: "POST", Path: "/api/admin/v1/analytics/datasets/{id}/{approve,reject,unpublish}"},
	{Code: "admin:settings:read", Label: "查看系统设置", Group: "模型与资源", Description: "查看品牌、认证、邮件等设置", Method: "GET", Path: "/api/admin/v1/settings*"},
	{Code: "admin:settings:update", Label: "修改系统设置", Group: "模型与资源", Description: "修改品牌、认证、邮件等设置", Method: "*", Path: "/api/admin/v1/settings*"},

	{Code: "admin:desktop-policy:read", Label: "查看桌面策略", Group: "桌面与治理", Description: "查看组织级桌面策略", Method: "GET", Path: "/api/admin/v1/desktop-policy"},
	{Code: "admin:desktop-policy:update", Label: "修改桌面策略", Group: "桌面与治理", Description: "修改组织级桌面策略", Method: "PUT", Path: "/api/admin/v1/desktop-policy"},
	{Code: "admin:desktop-audit:read", Label: "查看桌面审计", Group: "桌面与治理", Description: "查看桌面端工具与命令审计", Method: "GET", Path: "/api/admin/v1/desktop-audit*"},
	{Code: "admin:quota-alerts:read", Label: "查看额度预警", Group: "桌面与治理", Description: "查看额度预警规则与事件", Method: "GET", Path: "/api/admin/v1/quota-alert*"},
	{Code: "admin:quota-alerts:update", Label: "管理额度预警", Group: "桌面与治理", Description: "新增、修改、删除或确认额度预警", Method: "*", Path: "/api/admin/v1/quota-alert*"},
	{Code: "admin:feedback:read", Label: "查看反馈", Group: "桌面与治理", Description: "查看用户反馈与消息线程", Method: "GET", Path: "/api/admin/v1/feedback*"},
	{Code: "admin:feedback:update", Label: "处理反馈", Group: "桌面与治理", Description: "回复或更新反馈状态", Method: "*", Path: "/api/admin/v1/feedback*"},
	{Code: "admin:updates:read", Label: "查看软件更新", Group: "桌面与治理", Description: "查看桌面端更新通道与产物", Method: "GET", Path: "/api/admin/v1/updates*"},
	{Code: "admin:updates:update", Label: "管理软件更新", Group: "桌面与治理", Description: "发布或撤回桌面端更新", Method: "*", Path: "/api/admin/v1/updates*"},
	{Code: "admin:notices:read", Label: "查看运营公告", Group: "桌面与治理", Description: "查看面向全部客户端的运营公告", Method: "GET", Path: "/api/admin/v1/notices*"},
	{Code: "admin:notices:update", Label: "管理运营公告", Group: "桌面与治理", Description: "发布、编辑、下线或删除运营公告", Method: "*", Path: "/api/admin/v1/notices*"},
	{Code: "admin:skill-market:read", Label: "查看技能市场", Group: "桌面与治理", Description: "查看技能目录与市场配置", Method: "GET", Path: "/api/admin/v1/skills*"},
	{Code: "admin:skill-market:update", Label: "管理技能市场", Group: "桌面与治理", Description: "维护技能目录与市场配置", Method: "*", Path: "/api/admin/v1/skills*"},
	{Code: "admin:plugin-market:read", Label: "查看插件市场", Group: "桌面与治理", Description: "查看服务端托管的插件市场与插件包", Method: "GET", Path: "/api/admin/v1/plugins*"},
	{Code: "admin:plugin-market:update", Label: "管理插件市场", Group: "桌面与治理", Description: "上传、编辑、上下架或删除插件", Method: "*", Path: "/api/admin/v1/plugins*"},
	{Code: "admin:plugin-policy:read", Label: "查看插件策略", Group: "桌面与治理", Description: "查看插件按角色/分组/用户的可用性策略", Method: "GET", Path: "/api/admin/v1/plugin-policies"},
	{Code: "admin:plugin-policy:update", Label: "管理插件策略", Group: "桌面与治理", Description: "修改插件可用性策略", Method: "*", Path: "/api/admin/v1/plugin-policies"},
	{Code: "admin:governance:read", Label: "查看治理配置", Group: "桌面与治理", Description: "查看标准、术语、规范库与界面模式", Method: "GET", Path: "/api/admin/v1/{standards,terminology,rule-libraries,interface-mode}*"},
	{Code: "admin:governance:update", Label: "管理治理配置", Group: "桌面与治理", Description: "维护标准、术语、规范库与界面模式", Method: "*", Path: "/api/admin/v1/{standards,terminology,rule-libraries,interface-mode}*"},
	{Code: "admin:ldap:read", Label: "查看 LDAP 同步", Group: "桌面与治理", Description: "查看 LDAP/AD 同步状态与日志", Method: "GET", Path: "/api/admin/v1/ldap*"},
	{Code: "admin:ldap:update", Label: "触发 LDAP 同步", Group: "桌面与治理", Description: "触发 LDAP/AD 组织同步", Method: "POST", Path: "/api/admin/v1/ldap*"},

	{Code: "agent:me:read", LegacyCode: "me:read", Label: "读取本人资料", Group: "Agent 能力", Description: "读取当前账号资料", Method: "GET", Path: "/api/v1/me"},
	{Code: "agent:permissions:read", Label: "读取本人权限", Group: "Agent 能力", Description: "读取当前用户有效角色与权限集合", Method: "GET", Path: "/api/v1/me/permissions"},
	{Code: "agent:resources:read", Label: "使用 AI 资源", Group: "Agent 能力", Description: "读取有权使用的模型、技能、规则、专家与连接器", Method: "GET", Path: "/api/v1/{model,skill,rule,expert,connector}*"},
	{Code: "agent:sessions:read", Label: "读取本人会话", Group: "Agent 能力", Description: "读取本人会话索引与上报", Method: "GET", Path: "/api/v1/sessions*"},
	{Code: "agent:sessions:update", Label: "管理本人会话", Group: "Agent 能力", Description: "创建、删除或上报本人会话", Method: "*", Path: "/api/v1/sessions*"},
	{Code: "agent:feedback:create", Label: "提交反馈", Group: "Agent 能力", Description: "提交用户反馈与补充消息", Method: "POST", Path: "/api/v1/feedback*"},
	{Code: "agent:desktop-policy:read", Label: "读取桌面策略", Group: "Agent 能力", Description: "读取组织级桌面策略与可用界面模式", Method: "GET", Path: "/api/v1/desktop/policy"},
}

var roleDefaults = map[string][]string{
	RoleAdmin: allPermissionCodeList(),
	RoleGroupAdmin: {
		"admin:users:read",
		"admin:users:update",
		"admin:groups:read",
		"admin:audits:read",
		"admin:billing:read",
		"admin:statistics:read",
		"admin:sessions:read",
		"admin:platform-ops:read",
		"admin:feedback:read",
		"agent:me:read",
		"agent:permissions:read",
		"agent:resources:read",
		"agent:sessions:read",
		"agent:sessions:update",
		"agent:feedback:create",
		"agent:desktop-policy:read",
	},
	RoleUser: {
		"agent:me:read",
		"agent:permissions:read",
		"agent:resources:read",
		"agent:sessions:read",
		"agent:sessions:update",
		"agent:feedback:create",
		"agent:desktop-policy:read",
	},
}

var permissionByCode = func() map[string]Permission {
	index := make(map[string]Permission, len(permissionCatalog))
	for _, permission := range permissionCatalog {
		index[permission.Code] = permission
	}
	return index
}()

func allPermissionCodeList() []string {
	codes := make([]string, 0, len(permissionCatalog))
	for _, permission := range permissionCatalog {
		codes = append(codes, permission.Code)
	}
	sort.Strings(codes)
	return codes
}

func allPermissionCodes() []string {
	return append([]string(nil), allPermissionCodeList()...)
}

func roleByKey(key string) (Role, bool) {
	for _, role := range roleCatalog {
		if role.Key == key {
			return role, true
		}
	}
	return Role{}, false
}

func permissionExists(code string) bool {
	_, ok := permissionByCode[code]
	return ok
}

func defaultPermissions(role string) ([]string, bool) {
	values, ok := roleDefaults[role]
	if !ok {
		return nil, false
	}
	result := append([]string(nil), values...)
	sort.Strings(result)
	return result, true
}

func sortedCatalogCodes() []string {
	codes := allPermissionCodeList()
	sort.Strings(codes)
	return codes
}
