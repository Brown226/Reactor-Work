package reactorrolepermissions

import (
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

type roleView struct {
	Role
	Revision    int64      `json:"revision"`
	UpdatedAt   *time.Time `json:"updatedAt,omitempty"`
	UpdatedBy   *string    `json:"updatedBy,omitempty"`
	Permissions []string   `json:"permissions"`
}

type catalogPayload struct {
	GeneratedAt    time.Time    `json:"generatedAt"`
	CatalogVersion string       `json:"catalogVersion"`
	Permissions    []Permission `json:"permissions"`
	Roles          []roleView   `json:"roles"`
}

type effectiveUserView struct {
	ID                   string `json:"id"`
	Role                 string `json:"role"`
	LegacyRole           string `json:"legacyRole"`
	Scope                string `json:"scope"`
	RoleSource           string `json:"roleSource"`
	SupervisedGroupCount int64  `json:"supervisedGroupCount"`
}

type effectivePayload struct {
	GeneratedAt    time.Time         `json:"generatedAt"`
	CatalogVersion string            `json:"catalogVersion"`
	User           effectiveUserView `json:"user"`
	Permissions    []string          `json:"permissions"`
}

type roleState struct {
	RoleKey       string
	Revision      int64
	UpdatedAt     *time.Time
	UpdatedBy     *string
	PermissionSet []string
}

type updateRoleInput struct {
	Permissions      *[]string `json:"permissions"`
	ExpectedRevision *int64    `json:"expectedRevision"`
}

func catalogPayloadFor(states map[string]roleState, roles []Role, generatedAt time.Time) catalogPayload {
	permissions := append([]Permission{}, permissionCatalog...)
	views := make([]roleView, 0, len(roles))
	for _, role := range roles {
		state := states[role.Key]
		values := append([]string(nil), state.PermissionSet...)
		if values == nil {
			values = []string{}
		}
		views = append(views, roleView{
			Role:        role,
			Revision:    state.Revision,
			UpdatedAt:   state.UpdatedAt,
			UpdatedBy:   state.UpdatedBy,
			Permissions: values,
		})
	}
	return catalogPayload{
		GeneratedAt:    generatedAt.UTC(),
		CatalogVersion: CatalogVersion,
		Permissions:    permissions,
		Roles:          views,
	}
}

func revisionConflict(current int64) error {
	return &resource.Error{
		Status:     409,
		Code:       "revision_conflict",
		Message:    "角色权限已被其他操作更新，请刷新后重试",
		References: map[string]any{"currentRevision": current},
	}
}

func unknownRole(role string) error {
	return resource.Invalid("role 仅支持 admin、group_admin、user，收到 " + role)
}

func lockoutError() error {
	return &resource.Error{
		Status:  409,
		Code:    "admin_role_lockout",
		Message: "平台管理员必须保留 admin:roles:read 与 admin:roles:update，避免失去权限恢复入口",
	}
}
