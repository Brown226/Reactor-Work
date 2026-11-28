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
	allInterfaceModes     = []string{"office", "coding", "review"}
	focusedInterfaceModes = []string{"office", "review"}
)

// Policy 是管理台接口的稳定 DTO；GroupIDs 对应新版 group UUID 字符串。
type Policy struct {
	Kind      string     `json:"kind"`
	Roles     []string   `json:"roles"`
	GroupIDs  []string   `json:"groupIds"`
	UIDs      []string   `json:"uids"`
	UpdatedAt *time.Time `json:"updatedAt,omitempty"`
	UpdatedBy *string    `json:"updatedBy,omitempty"`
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

func normalizePolicy(input policyInput) (Policy, error) {
	kind := input.Kind
	if strings.TrimSpace(kind) == "" {
		kind = input.ScopeKind
	}
	kind = strings.ToLower(strings.TrimSpace(kind))
	switch kind {
	case scopeOff, scopeAll, scopeRole, scopeGroup, scopeUser:
	default:
		return Policy{}, errors.New("kind 必须是 off / all / role / group / user 之一")
	}

	rolesInput := input.Roles
	if len(rolesInput) == 0 {
		rolesInput = input.ScopeRoles
	}
	roles := normalizeStringList(rolesInput)
	for i, role := range roles {
		role = strings.ToLower(role)
		if !validRole(role) {
			return Policy{}, errors.New("roles 仅支持 admin / user / group_admin")
		}
		roles[i] = role
	}
	roles = normalizeStringList(roles)

	groupIDs := input.GroupIDs
	if len(groupIDs) == 0 {
		groupIDs = input.GroupIDsSnake
	}
	if len(groupIDs) == 0 {
		groupIDs = input.ScopeGroupIDs
	}
	groupIDs, err := normalizeUUIDList(groupIDs, "groupIds")
	if err != nil {
		return Policy{}, err
	}

	uids := input.UIDs
	if len(uids) == 0 {
		uids = input.UserIDsSnake
	}
	if len(uids) == 0 {
		uids = input.ScopeUIDs
	}
	uids, err = normalizeUUIDList(uids, "uids")
	if err != nil {
		return Policy{}, err
	}

	policy := Policy{Kind: kind, Roles: []string{}, GroupIDs: []string{}, UIDs: []string{}}
	switch kind {
	case scopeRole:
		if len(roles) == 0 {
			return Policy{}, errors.New("按角色开放需至少选择一个角色")
		}
		policy.Roles = roles
	case scopeGroup:
		if len(groupIDs) == 0 {
			return Policy{}, errors.New("按分组开放需至少选择一个分组")
		}
		policy.GroupIDs = groupIDs
	case scopeUser:
		if len(uids) == 0 {
			return Policy{}, errors.New("按用户开放需至少选择一个用户")
		}
		policy.UIDs = uids
	case scopeAll:
		// all 不保存残留受众，避免后续切换 kind 时继承旧值。
	case scopeOff:
		// off 表示谁都不授权（管理员例外）。
	}
	return policy, nil
}

// CodingAllowed 判断 viewer 是否可以使用编程模式。管理员恒为 true。
func CodingAllowed(policy Policy, viewer Viewer) bool {
	if strings.EqualFold(viewer.Role, RoleAdmin) {
		return true
	}
	switch policy.Kind {
	case scopeAll:
		return true
	case scopeRole:
		role := strings.TrimSpace(viewer.Role)
		for _, candidate := range policy.Roles {
			if strings.EqualFold(candidate, role) {
				return true
			}
		}
		return false
	case scopeGroup:
		for _, groupID := range viewer.GroupIDs {
			for _, candidate := range policy.GroupIDs {
				if strings.EqualFold(candidate, strings.TrimSpace(groupID)) {
					return true
				}
			}
		}
		return false
	case scopeUser:
		userID := strings.TrimSpace(viewer.UserID)
		for _, candidate := range policy.UIDs {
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
