package reactorrolepermissions

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5"
)

type queryer interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

var errPolicyMissing = errors.New("角色权限策略缺少初始化记录")

func normalizePermissionCodes(values []string) ([]string, error) {
	seen := make(map[string]struct{}, len(values))
	codes := make([]string, 0, len(values))
	for _, value := range values {
		code := strings.TrimSpace(value)
		if code == "" {
			return nil, resource.Invalid("permissions 不能包含空权限码")
		}
		if !permissionExists(code) {
			return nil, resource.Invalid("未知权限码: " + code)
		}
		if _, exists := seen[code]; exists {
			continue
		}
		seen[code] = struct{}{}
		codes = append(codes, code)
	}
	sort.Strings(codes)
	return codes, nil
}

func normalizeRoleStateCodes(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	codes := make([]string, 0, len(values))
	for _, value := range values {
		if !permissionExists(value) {
			continue
		}
		if _, exists := seen[value]; exists {
			continue
		}
		seen[value] = struct{}{}
		codes = append(codes, value)
	}
	sort.Strings(codes)
	return codes
}

func (s *Service) loadRoleStates(ctx context.Context, db queryer) (map[string]roleState, error) {
	states := make(map[string]roleState, len(roleCatalog))
	for _, role := range roleCatalog {
		states[role.Key] = roleState{
			RoleKey:       role.Key,
			PermissionSet: []string{},
		}
	}

	rows, err := db.Query(ctx, `
		SELECT p.role, p.revision, p.updated_at, p.updated_by_user_id::text, g.permission_code
		FROM role_permission_policy AS p
		LEFT JOIN role_permission_grant AS g ON g.role = p.role
		ORDER BY p.role, g.permission_code`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	grants := make(map[string][]string, len(roleCatalog))
	for rows.Next() {
		var (
			role       string
			revision   int64
			updatedAt  time.Time
			updatedBy  *string
			permission *string
		)
		if err := rows.Scan(&role, &revision, &updatedAt, &updatedBy, &permission); err != nil {
			return nil, err
		}
		if _, ok := states[role]; !ok {
			continue
		}
		value := updatedAt.UTC()
		state := states[role]
		state.Revision = revision
		state.UpdatedAt = &value
		state.UpdatedBy = updatedBy
		states[role] = state
		if permission != nil {
			grants[role] = append(grants[role], *permission)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, role := range roleCatalog {
		state := states[role.Key]
		if state.UpdatedAt == nil {
			return nil, fmt.Errorf("%w: %s", errPolicyMissing, role.Key)
		}
		state.PermissionSet = normalizeRoleStateCodes(grants[role.Key])
		states[role.Key] = state
	}
	return states, nil
}

func (s *Service) updateRolePermissions(
	ctx context.Context,
	role string,
	codes []string,
	expectedRevision int64,
	actorID *string,
) (map[string]roleState, error) {
	codes, err := normalizePermissionCodes(codes)
	if err != nil {
		return nil, err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()

	var currentRevision int64
	if err := tx.QueryRow(ctx,
		`SELECT revision FROM role_permission_policy WHERE role = $1 FOR UPDATE`,
		role,
	).Scan(&currentRevision); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errPolicyMissing
		}
		return nil, err
	}
	if expectedRevision > 0 && expectedRevision != currentRevision {
		return nil, revisionConflict(currentRevision)
	}
	if role == RoleAdmin {
		required := []string{"admin:roles:read", "admin:roles:update"}
		for _, code := range required {
			if !slices.Contains(codes, code) {
				return nil, lockoutError()
			}
		}
	}

	if _, err := tx.Exec(ctx,
		`DELETE FROM role_permission_grant WHERE role = $1`,
		role,
	); err != nil {
		return nil, err
	}
	if len(codes) > 0 {
		if _, err := tx.Exec(ctx, `
			INSERT INTO role_permission_grant (role, permission_code)
			SELECT $1, unnest($2::text[])`,
			role, codes,
		); err != nil {
			return nil, err
		}
	}
	if _, err := tx.Exec(ctx, `
		UPDATE role_permission_policy
		SET revision = revision + 1,
		    updated_by_user_id = $2::uuid,
		    updated_at = clock_timestamp()
		WHERE role = $1`,
		role, actorID,
	); err != nil {
		return nil, err
	}
	states, err := s.loadRoleStates(ctx, tx)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return states, nil
}

func (s *Service) supervisedGroupCount(ctx context.Context, userID string) (int64, error) {
	var count int64
	err := s.pool.QueryRow(ctx, `
		SELECT count(*)
		FROM group_users AS gu
		JOIN groups AS g ON g.id = gu.group_id
		WHERE gu.user_id = $1::uuid
		  AND gu.is_supervisor
		  AND gu.removed_at IS NULL
		  AND g.deleted_at IS NULL`,
		userID,
	).Scan(&count)
	return count, err
}

// effectiveRole 返回数据库身份和分组主管关系投影出的有效角色。
// group_admin 不写回 users.role，撤销主管后下一次请求立即失效。
func (s *Service) effectiveRole(ctx context.Context, user identity.User) (string, string, int64, error) {
	switch user.Role {
	case RoleAdmin:
		return RoleAdmin, "users.role", 0, nil
	case RoleUser:
		count, err := s.supervisedGroupCount(ctx, user.ID)
		if err != nil {
			return "", "", 0, err
		}
		if count > 0 {
			return RoleGroupAdmin, "group_supervisor", count, nil
		}
		return RoleUser, "users.role", 0, nil
	default:
		return "", "", 0, &resource.Error{
			Status:  http.StatusForbidden,
			Code:    "unsupported_role",
			Message: "当前账号角色不在角色权限矩阵内",
		}
	}
}

func (s *Service) effectivePermissions(ctx context.Context, user identity.User) (string, string, int64, []string, error) {
	if s.pool == nil {
		return "", "", 0, nil, errors.New("角色权限服务缺少数据库连接池")
	}
	role, source, groups, err := s.effectiveRole(ctx, user)
	if err != nil {
		return "", "", 0, nil, err
	}
	states, err := s.loadRoleStates(ctx, s.pool)
	if err != nil {
		return "", "", 0, nil, err
	}
	state, ok := states[role]
	if !ok {
		return "", "", 0, nil, errPolicyMissing
	}
	return role, source, groups, append([]string(nil), state.PermissionSet...), nil
}

// Authorize 供其他 Reactor 模块在已有身份中间件之后做权限点判断。
// 它不替代登录、角色范围或资源授权检查。
func (s *Service) Authorize(ctx context.Context, user identity.User, code string) (bool, error) {
	if !permissionExists(code) {
		return false, nil
	}
	_, _, _, permissions, err := s.effectivePermissions(ctx, user)
	if err != nil {
		return false, err
	}
	return slices.Contains(permissions, code), nil
}

func (s *Service) RequirePermission(code string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			user, ok := identity.UserFromContext(r.Context())
			if !ok {
				resource.Fail(r.Context(), w, &resource.Error{
					Status: http.StatusForbidden, Code: "forbidden", Message: "缺少当前用户身份",
				})
				return
			}
			allowed, err := s.Authorize(r.Context(), user, code)
			if err != nil {
				resource.Fail(r.Context(), w, err)
				return
			}
			if !allowed {
				resource.Fail(r.Context(), w, &resource.Error{
					Status: http.StatusForbidden, Code: "permission_denied", Message: "当前角色缺少所需权限",
				})
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
