package reactorinterfacemode

import (
	"context"
	"errors"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/jackc/pgx/v5"
)

func (s *Service) getPolicy(ctx context.Context) (Policy, error) {
	var (
		policy    = defaultPolicy()
		kind      string
		roles     []string
		groupIDs  []string
		uids      []string
		cuaKind   string
		cuaRoles  []string
		cuaGroups []string
		cuaUIDs   []string
		bKind     string
		bRoles    []string
		bGroups   []string
		bUIDs     []string
		webKind   string
		webRoles  []string
		webGroups []string
		webUIDs   []string
		updatedAt = policy.UpdatedAt
		updatedBy *string
	)
	err := s.pool.QueryRow(ctx, `
		SELECT scope_kind, scope_roles, scope_group_ids, scope_uids,
			cua_scope_kind, cua_scope_roles, cua_scope_group_ids, cua_scope_uids,
			browser_scope_kind, browser_scope_roles, browser_scope_group_ids, browser_scope_uids,
			web_scope_kind, web_scope_roles, web_scope_group_ids, web_scope_uids,
			updated_at, updated_by
		FROM interface_mode_policy WHERE id = 1`).Scan(
		&kind, &roles, &groupIDs, &uids,
		&cuaKind, &cuaRoles, &cuaGroups, &cuaUIDs,
		&bKind, &bRoles, &bGroups, &bUIDs,
		&webKind, &webRoles, &webGroups, &webUIDs,
		&updatedAt, &updatedBy,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return policy, nil
	}
	if err != nil {
		return Policy{}, err
	}
	switch kind {
	case scopeOff, scopeAll, scopeRole, scopeGroup, scopeUser:
	default:
		return defaultPolicy(), nil
	}
	policy.Kind = kind
	policy.Roles = roles
	if policy.Roles == nil {
		policy.Roles = []string{}
	}
	policy.GroupIDs = groupIDs
	if policy.GroupIDs == nil {
		policy.GroupIDs = []string{}
	}
	policy.UIDs = uids
	if policy.UIDs == nil {
		policy.UIDs = []string{}
	}
	// 电脑控制受众：未知/脏数据按 off 兜底（默认禁止），不能放大权限。
	switch cuaKind {
	case scopeOff, scopeAll, scopeRole, scopeGroup, scopeUser:
		policy.ComputerUse = ComputerUsePolicy{
			Kind:     cuaKind,
			Roles:    nonNilStrings(cuaRoles),
			GroupIDs: nonNilStrings(cuaGroups),
			UIDs:     nonNilStrings(cuaUIDs),
		}
	default:
		policy.ComputerUse = defaultPolicy().ComputerUse
	}
	// 浏览器控制受众：未知/脏数据按 off 兜底（默认禁止），不能放大权限。
	switch bKind {
	case scopeOff, scopeAll, scopeRole, scopeGroup, scopeUser:
		policy.BrowserUse = BrowserUsePolicy{
			Kind:     bKind,
			Roles:    nonNilStrings(bRoles),
			GroupIDs: nonNilStrings(bGroups),
			UIDs:     nonNilStrings(bUIDs),
		}
	default:
		policy.BrowserUse = defaultPolicy().BrowserUse
	}
	// Web 登录受众：未知 kind 回落 off（off = 不限制），不能因脏数据把 Web 锁死。
	switch webKind {
	case scopeOff, scopeAll, scopeRole, scopeGroup, scopeUser:
		policy.WebAccess = WebAccessPolicy{
			Kind:     webKind,
			Roles:    nonNilStrings(webRoles),
			GroupIDs: nonNilStrings(webGroups),
			UIDs:     nonNilStrings(webUIDs),
		}
	default:
		policy.WebAccess = defaultPolicy().WebAccess
	}
	policy.UpdatedAt = updatedAt
	policy.UpdatedBy = updatedBy
	return policy, nil
}

func (s *Service) putPolicy(ctx context.Context, policy Policy, actor string) error {
	var updatedBy *string
	if actor = strings.TrimSpace(actor); actor != "" {
		updatedBy = &actor
	}
	// 零值 ComputerUse（内部调用/旧测试直接构造 Policy）按 off 写入，避免 CHECK 约束失败。
	cua := policy.ComputerUse
	if cua.Kind == "" {
		cua = defaultPolicy().ComputerUse
	}
	browser := policy.BrowserUse
	if browser.Kind == "" {
		browser = defaultPolicy().BrowserUse
	}
	web := policy.WebAccess
	if web.Kind == "" {
		web = defaultPolicy().WebAccess
	}
	_, err := s.pool.Exec(ctx, `
		INSERT INTO interface_mode_policy
			(id, scope_kind, scope_roles, scope_group_ids, scope_uids,
			 cua_scope_kind, cua_scope_roles, cua_scope_group_ids, cua_scope_uids,
			 browser_scope_kind, browser_scope_roles, browser_scope_group_ids, browser_scope_uids,
			 web_scope_kind, web_scope_roles, web_scope_group_ids, web_scope_uids,
			 updated_at, updated_by)
		VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, now(), $17)
		ON CONFLICT (id) DO UPDATE SET
			scope_kind = EXCLUDED.scope_kind,
			scope_roles = EXCLUDED.scope_roles,
			scope_group_ids = EXCLUDED.scope_group_ids,
			scope_uids = EXCLUDED.scope_uids,
			cua_scope_kind = EXCLUDED.cua_scope_kind,
			cua_scope_roles = EXCLUDED.cua_scope_roles,
			cua_scope_group_ids = EXCLUDED.cua_scope_group_ids,
			cua_scope_uids = EXCLUDED.cua_scope_uids,
			browser_scope_kind = EXCLUDED.browser_scope_kind,
			browser_scope_roles = EXCLUDED.browser_scope_roles,
			browser_scope_group_ids = EXCLUDED.browser_scope_group_ids,
			browser_scope_uids = EXCLUDED.browser_scope_uids,
			web_scope_kind = EXCLUDED.web_scope_kind,
			web_scope_roles = EXCLUDED.web_scope_roles,
			web_scope_group_ids = EXCLUDED.web_scope_group_ids,
			web_scope_uids = EXCLUDED.web_scope_uids,
			updated_at = now(),
			updated_by = EXCLUDED.updated_by`,
		policy.Kind, policy.Roles, policy.GroupIDs, policy.UIDs,
		cua.Kind, cua.Roles, cua.GroupIDs, cua.UIDs,
		browser.Kind, browser.Roles, browser.GroupIDs, browser.UIDs,
		web.Kind, web.Roles, web.GroupIDs, web.UIDs,
		updatedBy)
	return err
}

func nonNilStrings(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}

func (s *Service) groupsExist(ctx context.Context, ids []string) (bool, error) {
	if len(ids) == 0 {
		return true, nil
	}
	var count int
	if err := s.pool.QueryRow(ctx, `
		SELECT count(*)::int FROM groups
		WHERE deleted_at IS NULL AND id::text = ANY($1::text[])`, ids).Scan(&count); err != nil {
		return false, err
	}
	return count == len(ids), nil
}

func (s *Service) usersExist(ctx context.Context, ids []string) (bool, error) {
	if len(ids) == 0 {
		return true, nil
	}
	var count int
	if err := s.pool.QueryRow(ctx, `
		SELECT count(*)::int FROM users
		WHERE deleted_at IS NULL AND id::text = ANY($1::text[])`, ids).Scan(&count); err != nil {
		return false, err
	}
	return count == len(ids), nil
}

// viewerFor 从 RequireAgent 写入 context 的用户身份补充分组关系。
// group_admin 是新版权限模型中的有效角色，由 group_users.is_supervisor 推导。
func (s *Service) viewerFor(ctx context.Context, user identity.User) (Viewer, error) {
	viewer := Viewer{
		UserID:   strings.TrimSpace(user.ID),
		Role:     effectiveRole(user.Role, false),
		GroupIDs: []string{},
	}
	if viewer.Role == RoleAdmin {
		return viewer, nil
	}
	rows, err := s.pool.Query(ctx, `
		SELECT g.id::text, gu.is_supervisor
		FROM group_users gu
		JOIN groups g ON g.id = gu.group_id
		WHERE gu.user_id = $1 AND gu.removed_at IS NULL AND g.deleted_at IS NULL`, user.ID)
	if err != nil {
		return Viewer{}, err
	}
	defer rows.Close()
	supervises := false
	for rows.Next() {
		var groupID string
		var isSupervisor bool
		if err := rows.Scan(&groupID, &isSupervisor); err != nil {
			return Viewer{}, err
		}
		viewer.GroupIDs = append(viewer.GroupIDs, strings.ToLower(groupID))
		supervises = supervises || isSupervisor
	}
	if err := rows.Err(); err != nil {
		return Viewer{}, err
	}
	viewer.Role = effectiveRole(user.Role, supervises)
	return viewer, nil
}
