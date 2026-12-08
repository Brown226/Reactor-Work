package reactorinterfacemode

import (
	"errors"
	"slices"
	"sort"
	"strings"
	"time"
)

const (
	scopeOff   = "off"
	scopeAll   = "all"
	scopeRole  = "role"
	scopeGroup = "group"
	scopeUser  = "user"

	RoleAdmin      = "admin"
	RoleGroupAdmin = "group_admin"
	RoleUser       = "user"
)

var (
	// 界面档只有 office / coding。审查档已并入办公档：客户端
	// `normalizeInterfaceModes` 会把旧服务端下发的 `review` 收敛为 `office`，
	// 服务端继续下发只会制造两套口径。存量策略没有 review 受众，去掉不影响判定。
	allInterfaceModes     = []string{"office", "coding"}
	focusedInterfaceModes = []string{"office"}
)

// ComputerUsePolicy 是电脑控制（Computer Use）受众策略。
//
// 与界面模式共用单行存储，但受众相互独立：办公用户也能单独开放电脑控制，
// 不需要同时开放编程界面。默认 off（未配置 = 禁止）。
type ComputerUsePolicy struct {
	Kind     string   `json:"kind"`
	Roles    []string `json:"roles"`
	GroupIDs []string `json:"groupIds"`
	UIDs     []string `json:"uids"`
}

// WebAccessPolicy 是 Web 端登录受众策略。
//
// 与界面模式、电脑控制共用单行存储，受众相互独立：能登录 Web 不等于有开发能力，
// 也不该跟管理员角色绑定——运维台、特定岗位都要能单独授到人。
// 默认 off（未配置 = 不限制，保持存量部署「所有企业账号可登录」的行为）。
type WebAccessPolicy struct {
	Kind     string   `json:"kind"`
	Roles    []string `json:"roles"`
	GroupIDs []string `json:"groupIds"`
	UIDs     []string `json:"uids"`
}

// BrowserUsePolicy 是浏览器控制（Browser Use）受众策略。
//
// 与界面模式、电脑控制共用单行存储，受众相互独立。默认 off（未配置 = 禁止）：
// browser-use 能驱动浏览器访问任意网页并执行页面脚本，等价于一条不受控的外网通道，
// 是安全评审点名要求严格管控的能力，绝不能因升级自动放开。
type BrowserUsePolicy struct {
	Kind     string   `json:"kind"`
	Roles    []string `json:"roles"`
	GroupIDs []string `json:"groupIds"`
	UIDs     []string `json:"uids"`
}

// Policy 是管理台接口的稳定 DTO；GroupIDs 对应新版 group UUID 字符串。
type Policy struct {
	Kind        string            `json:"kind"`
	Roles       []string          `json:"roles"`
	GroupIDs    []string          `json:"groupIds"`
	UIDs        []string          `json:"uids"`
	ComputerUse ComputerUsePolicy `json:"computerUse"`
	BrowserUse  BrowserUsePolicy  `json:"browserUse"`
	WebAccess   WebAccessPolicy   `json:"webAccess"`
	UpdatedAt   *time.Time        `json:"updatedAt,omitempty"`
	UpdatedBy   *string           `json:"updatedBy,omitempty"`
}

type policyInput struct {
	Kind          string   `json:"kind"`
	Roles         []string `json:"roles"`
	GroupIDs      []string `json:"groupIds"`
	GroupIDsSnake []string `json:"group_ids"`
	UIDs          []string `json:"uids"`
	UserIDsSnake  []string `json:"user_ids"`
	// 兼容管理台使用的 scope_* 形状；旧版接口使用 kind/roles/deptIds/uids。
	ScopeKind     string   `json:"scope_kind"`
	ScopeRoles    []string `json:"scope_roles"`
	ScopeGroupIDs []string `json:"scope_group_ids"`
	ScopeUIDs     []string `json:"scope_uids"`
	// 电脑控制受众；缺省按 off 处理（默认禁止）。
	ComputerUse *computerUseInput `json:"computerUse"`
	// 浏览器控制受众；缺省按 off 处理（默认禁止，与电脑控制同口径）。
	BrowserUse *computerUseInput `json:"browserUse"`
	// Web 登录受众；缺省按 off 处理（off = 不限制，与桌面端相反，见 normalizePolicy）。
	WebAccess *computerUseInput `json:"webAccess"`
}

type computerUseInput struct {
	Kind     string   `json:"kind"`
	Roles    []string `json:"roles"`
	GroupIDs []string `json:"groupIds"`
	UIDs     []string `json:"uids"`
}

// Viewer 是策略判定的唯一输入，不依赖 Cookie/Token 解析细节。
type Viewer struct {
	UserID   string
	Role     string
	GroupIDs []string
}

func defaultPolicy() Policy {
	return Policy{
		Kind:     scopeOff,
		Roles:    []string{},
		GroupIDs: []string{},
		UIDs:     []string{},
		ComputerUse: ComputerUsePolicy{
			Kind:     scopeOff,
			Roles:    []string{},
			GroupIDs: []string{},
			UIDs:     []string{},
		},
		BrowserUse: BrowserUsePolicy{
			Kind:     scopeOff,
			Roles:    []string{},
			GroupIDs: []string{},
			UIDs:     []string{},
		},
		WebAccess: WebAccessPolicy{
			Kind:     scopeOff,
			Roles:    []string{},
			GroupIDs: []string{},
			UIDs:     []string{},
		},
	}
}

func normalizeStringList(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	result := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		result = append(result, value)
	}
	sort.Strings(result)
	return result
}

func validRole(role string) bool {
	return role == RoleAdmin || role == RoleGroupAdmin || role == RoleUser
}

// validUUID 接受标准 8-4-4-4-12 十六进制 UUID，并统一为小写。
func validUUID(value string) bool {
	if len(value) != 36 {
		return false
	}
	for i := 0; i < len(value); i++ {
		if i == 8 || i == 13 || i == 18 || i == 23 {
			if value[i] != '-' {
				return false
			}
			continue
		}
		ch := value[i]
		if !(ch >= '0' && ch <= '9' || ch >= 'a' && ch <= 'f' || ch >= 'A' && ch <= 'F') {
			return false
		}
	}
	return true
}

func normalizeUUIDList(values []string, label string) ([]string, error) {
	values = normalizeStringList(values)
	for i := range values {
		if !validUUID(values[i]) {
			return nil, errors.New(label + " 必须是 UUID")
		}
		values[i] = strings.ToLower(values[i])
	}
	sort.Strings(values)
	return values, nil
}

// normalizeAudience 归一化一组受众范围（界面模式与电脑控制共用同一套规则）。
func normalizeAudience(kind string, roles, groupIDs, uids []string) (ComputerUsePolicy, error) {
	kind = strings.ToLower(strings.TrimSpace(kind))
	switch kind {
	case scopeOff, scopeAll, scopeRole, scopeGroup, scopeUser:
	default:
		return ComputerUsePolicy{}, errors.New("kind 必须是 off / all / role / group / user 之一")
	}

	roles = normalizeStringList(roles)
	for i, role := range roles {
		role = strings.ToLower(role)
		if !validRole(role) {
			return ComputerUsePolicy{}, errors.New("roles 仅支持 admin / user / group_admin")
		}
		roles[i] = role
	}
	roles = normalizeStringList(roles)

	groupIDs, err := normalizeUUIDList(groupIDs, "groupIds")
	if err != nil {
		return ComputerUsePolicy{}, err
	}
	uids, err = normalizeUUIDList(uids, "uids")
	if err != nil {
		return ComputerUsePolicy{}, err
	}

	policy := ComputerUsePolicy{Kind: kind, Roles: []string{}, GroupIDs: []string{}, UIDs: []string{}}
	switch kind {
	case scopeRole:
		if len(roles) == 0 {
			return ComputerUsePolicy{}, errors.New("按角色开放需至少选择一个角色")
		}
		policy.Roles = roles
	case scopeGroup:
		if len(groupIDs) == 0 {
			return ComputerUsePolicy{}, errors.New("按分组开放需至少选择一个分组")
		}
		policy.GroupIDs = groupIDs
	case scopeUser:
		if len(uids) == 0 {
			return ComputerUsePolicy{}, errors.New("按用户开放需至少选择一个用户")
		}
		policy.UIDs = uids
	case scopeAll:
		// all 不保存残留受众，避免后续切换 kind 时继承旧值。
	case scopeOff:
		// off 表示谁都不授权（管理员例外）。
	}
	return policy, nil
}

func normalizePolicy(input policyInput) (Policy, error) {
	rolesInput := input.Roles
	if len(rolesInput) == 0 {
		rolesInput = input.ScopeRoles
	}
	groupIDs := input.GroupIDs
	if len(groupIDs) == 0 {
		groupIDs = input.GroupIDsSnake
	}
	if len(groupIDs) == 0 {
		groupIDs = input.ScopeGroupIDs
	}
	uids := input.UIDs
	if len(uids) == 0 {
		uids = input.UserIDsSnake
	}
	if len(uids) == 0 {
		uids = input.ScopeUIDs
	}
	kind := input.Kind
	if strings.TrimSpace(kind) == "" {
		kind = input.ScopeKind
	}
	modes, err := normalizeAudience(kind, rolesInput, groupIDs, uids)
	if err != nil {
		return Policy{}, err
	}

	// 缺省 computerUse = off：管理台旧页面（未带该字段）保存后按默认禁止，绝不放宽。
	computerUse := ComputerUsePolicy{Kind: scopeOff, Roles: []string{}, GroupIDs: []string{}, UIDs: []string{}}
	if input.ComputerUse != nil {
		computerUse, err = normalizeAudience(
			input.ComputerUse.Kind,
			input.ComputerUse.Roles,
			input.ComputerUse.GroupIDs,
			input.ComputerUse.UIDs,
		)
		if err != nil {
			return Policy{}, err
		}
	}

	// 缺省 browserUse = off：浏览器自动化等同外网通道，未配置一律禁止，绝不放宽。
	browserUse := BrowserUsePolicy{Kind: scopeOff, Roles: []string{}, GroupIDs: []string{}, UIDs: []string{}}
	if input.BrowserUse != nil {
		normalized, browserErr := normalizeAudience(
			input.BrowserUse.Kind,
			input.BrowserUse.Roles,
			input.BrowserUse.GroupIDs,
			input.BrowserUse.UIDs,
		)
		if browserErr != nil {
			return Policy{}, browserErr
		}
		browserUse = BrowserUsePolicy(normalized)
	}

	// 缺省 webAccess = off：off 在 Web 侧表示「不限制」（与桌面端相反），
	// 因此旧管理台页面（未带该字段）保存后不会把 Web 用户锁在门外。
	webAccess := WebAccessPolicy{Kind: scopeOff, Roles: []string{}, GroupIDs: []string{}, UIDs: []string{}}
	if input.WebAccess != nil {
		normalized, webErr := normalizeAudience(
			input.WebAccess.Kind,
			input.WebAccess.Roles,
			input.WebAccess.GroupIDs,
			input.WebAccess.UIDs,
		)
		if webErr != nil {
			return Policy{}, webErr
		}
		webAccess = WebAccessPolicy(normalized)
	}

	return Policy{
		Kind:        modes.Kind,
		Roles:       modes.Roles,
		GroupIDs:    modes.GroupIDs,
		UIDs:        modes.UIDs,
		ComputerUse: computerUse,
		BrowserUse:  browserUse,
		WebAccess:   webAccess,
	}, nil
}

// CodingAllowed 判断 viewer 是否可以使用编程模式。管理员恒为 true。
func CodingAllowed(policy Policy, viewer Viewer) bool {
	if strings.EqualFold(viewer.Role, RoleAdmin) {
		return true
	}
	return audienceAllowed(policy.Kind, policy.Roles, policy.GroupIDs, policy.UIDs, viewer)
}

// ComputerUseAllowed 判断 viewer 是否可以使用电脑控制。管理员恒为 true（与编程界面一致，
// 避免配置错误把运维锁在门外）。
func ComputerUseAllowed(policy Policy, viewer Viewer) bool {
	if strings.EqualFold(viewer.Role, RoleAdmin) {
		return true
	}
	return audienceAllowed(
		policy.ComputerUse.Kind,
		policy.ComputerUse.Roles,
		policy.ComputerUse.GroupIDs,
		policy.ComputerUse.UIDs,
		viewer,
	)
}

// BrowserUseAllowed 判断 viewer 是否可以使用浏览器控制。管理员恒为 true
// （与电脑控制同口径，避免配置错误把运维锁在门外）。
func BrowserUseAllowed(policy Policy, viewer Viewer) bool {
	if strings.EqualFold(viewer.Role, RoleAdmin) {
		return true
	}
	return audienceAllowed(
		policy.BrowserUse.Kind,
		policy.BrowserUse.Roles,
		policy.BrowserUse.GroupIDs,
		policy.BrowserUse.UIDs,
		viewer,
	)
}

// WebAccessAllowed 判断 viewer 是否可以登录 Web 端。
//
// 语义与桌面能力相反：kind=off 表示**不限制**（未配置时所有企业账号可登录，
// 保持升级前行为）；配置了 all/role/group/user 才按受众放行。管理员恒为 true。
func WebAccessAllowed(policy Policy, viewer Viewer) bool {
	if strings.EqualFold(viewer.Role, RoleAdmin) {
		return true
	}
	if policy.WebAccess.Kind == "" || policy.WebAccess.Kind == scopeOff {
		return true
	}
	return audienceAllowed(
		policy.WebAccess.Kind,
		policy.WebAccess.Roles,
		policy.WebAccess.GroupIDs,
		policy.WebAccess.UIDs,
		viewer,
	)
}

func audienceAllowed(kind string, roles, groupIDs, uids []string, viewer Viewer) bool {
	switch kind {
	case scopeAll:
		return true
	case scopeRole:
		role := strings.TrimSpace(viewer.Role)
		for _, candidate := range roles {
			if strings.EqualFold(candidate, role) {
				return true
			}
		}
		return false
	case scopeGroup:
		for _, groupID := range viewer.GroupIDs {
			for _, candidate := range groupIDs {
				if strings.EqualFold(candidate, strings.TrimSpace(groupID)) {
					return true
				}
			}
		}
		return false
	case scopeUser:
		userID := strings.TrimSpace(viewer.UserID)
		for _, candidate := range uids {
			if strings.EqualFold(candidate, userID) {
				return true
			}
		}
		return false
	default:
		// off 与未知值都 fail-closed，脏数据不能放大权限。
		return false
	}
}

func allowedModes(codingAllowed bool) []string {
	if codingAllowed {
		return slices.Clone(allInterfaceModes)
	}
	return slices.Clone(focusedInterfaceModes)
}

func effectiveRole(storedRole string, supervisesGroup bool) string {
	role := strings.ToLower(strings.TrimSpace(storedRole))
	if role == RoleAdmin {
		return RoleAdmin
	}
	if role == RoleGroupAdmin || supervisesGroup {
		return RoleGroupAdmin
	}
	return RoleUser
}
