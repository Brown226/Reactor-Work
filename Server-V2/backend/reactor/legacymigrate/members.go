package legacymigrate

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
)

// 旧库角色 → 新库角色。dept_head 不给 admin，改由 group_users.is_supervisor 表达。
func mapRole(role string) string {
	switch strings.ToLower(strings.TrimSpace(role)) {
	case "platform_admin":
		return "admin"
	default:
		return "user"
	}
}

func mapAuthSource(source string) string {
	if strings.EqualFold(strings.TrimSpace(source), "ad") {
		return "ldap"
	}
	return "local"
}

type legacyDept struct {
	ID       int
	ParentID *int
	Name     string
	Path     string
	Depth    int
}

type legacyUser struct {
	ID           int
	UID          string
	Name         string
	Email        *string
	Source       string
	Role         string
	Status       string
	PasswordHash *string
	DepartmentID *int
	MustChange   bool
	CreatedAt    any
	UpdatedAt    any
}

// migrateGroups 按 depth 从浅到深写分组树，父分组必须已存在。
func (r *Runner) migrateGroups(ctx context.Context) (StepResult, error) {
	result := StepResult{Name: StepGroups}
	depts := []legacyDept{}
	err := r.queryLegacy(ctx, `SELECT id, parent_id, name, path, depth FROM departments ORDER BY depth, id`, nil, func(rows pgx.Rows) error {
		var d legacyDept
		if err := rows.Scan(&d.ID, &d.ParentID, &d.Name, &d.Path, &d.Depth); err != nil {
			return err
		}
		depts = append(depts, d)
		return nil
	})
	if err != nil {
		return result, err
	}
	// 旧库 path 以「/」连接，新库 groups 只有 name + parent_id，没有 path 列，
	// 所以路径只用于生成稳定 UUID 与映射表，不写入 groups。
	for _, d := range depts {
		var parentID *string
		if d.ParentID != nil {
			if id, ok := r.groupIDs[*d.ParentID]; ok {
				parentID = &id
			} else {
				result.Skipped++
				result.Notes = append(result.Notes, fmt.Sprintf("部门 %d(%s) 父级未迁移", d.ID, d.Path))
				continue
			}
		}
		id := uuidV5(groupKey(d.Path))
		if r.opts.DryRun {
			r.groupIDs[d.ID] = id
			result.Migrated++
			continue
		}
		inserted, err := r.upsert(ctx, `
			INSERT INTO groups (id, parent_id, name, created_by_user_id)
			VALUES ($1, $2, $3, NULL)
			ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, parent_id = EXCLUDED.parent_id, updated_at = now()`,
			id, parentID, d.Name)
		if err != nil {
			return result, fmt.Errorf("写入分组 %s: %w", d.Path, err)
		}
		countUpsert(&result, inserted)
		if _, err := r.target.Exec(ctx, `
			INSERT INTO reactor_legacy_groups (legacy_dept_id, legacy_path, group_id)
			VALUES ($1, $2, $3)
			ON CONFLICT (legacy_dept_id) DO UPDATE SET legacy_path = EXCLUDED.legacy_path, group_id = EXCLUDED.group_id`,
			d.ID, d.Path, id); err != nil {
			return result, fmt.Errorf("写入分组映射 %s: %w", d.Path, err)
		}
		r.groupIDs[d.ID] = id
	}
	return result, nil
}

// migrateUsers 写用户、邮箱去重、口令摘要与部门成员关系。
func (r *Runner) migrateUsers(ctx context.Context) (StepResult, error) {
	result := StepResult{Name: StepUsers}
	users := []legacyUser{}
	err := r.queryLegacy(ctx, `
		SELECT id, uid, name, email, source, role, status, password_hash, department_id,
		       must_change_password, created_at, updated_at
		FROM users ORDER BY id`, nil, func(rows pgx.Rows) error {
		var u legacyUser
		if err := rows.Scan(&u.ID, &u.UID, &u.Name, &u.Email, &u.Source, &u.Role, &u.Status,
			&u.PasswordHash, &u.DepartmentID, &u.MustChange, &u.CreatedAt, &u.UpdatedAt); err != nil {
			return err
		}
		users = append(users, u)
		return nil
	})
	if err != nil {
		return result, err
	}
	// 旧库有 4 条空邮箱与 3 组大小写重复邮箱；新库对 lower(email) 建唯一索引，
	// 冲突者统一改写成 <uid>@legacy.local，保证可登录且不丢账号。
	usedEmails := map[string]string{}
	for _, u := range users {
		if e := strings.ToLower(strings.TrimSpace(deref(u.Email))); e != "" {
			usedEmails[e] = u.UID
		}
	}
	for _, u := range users {
		email := strings.ToLower(strings.TrimSpace(deref(u.Email)))
		if email == "" || usedEmails[email] != u.UID {
			email = u.UID + "@legacy.local"
			result.Notes = append(result.Notes, fmt.Sprintf("账号 %s 邮箱为空或重复，改写为 %s", u.UID, email))
		}
		id := uuidV5(userKey(u.UID))
		// 新库已存在同 login_name 或同邮箱的账号（典型是启动时创建的初始管理员
		// admin）：复用其 UUID 并覆盖口令摘要，否则唯一索引会让整步失败，
		// 旧密码也就无法在新服务端登录。
		if existing, err := r.findExistingUser(ctx, u.UID, email); err != nil {
			return result, err
		} else if existing != "" {
			id = existing
			result.Notes = append(result.Notes, fmt.Sprintf("账号 %s 复用新库已有用户 %s", u.UID, existing))
		}
		if r.opts.DryRun {
			r.userIDs[u.UID] = id
			result.Migrated++
			continue
		}
		// 旧 bcrypt 摘要原样迁移：新服务端兼容校验并在登录成功后升级为 PBKDF2。
		var hash any
		if u.PasswordHash != nil && *u.PasswordHash != "" {
			hash = *u.PasswordHash
		}
		var disabledAt any
		if u.Status == "disabled" {
			disabledAt = u.UpdatedAt
		}
		// login_name 保存旧 uid：既保证账号名可登录，也让重复执行能稳定命中同一行。
		inserted, err := r.upsert(ctx, `
			INSERT INTO users (id, name, email, password_hash, role, status, joined_at,
				disabled_at, created_at, updated_at, auth_source, login_name)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $7, $9, $10, $11)
			ON CONFLICT (id) DO UPDATE SET
				name = EXCLUDED.name,
				email = EXCLUDED.email,
				password_hash = COALESCE(EXCLUDED.password_hash, users.password_hash),
				role = EXCLUDED.role,
				status = EXCLUDED.status,
				disabled_at = EXCLUDED.disabled_at,
				auth_source = EXCLUDED.auth_source,
				login_name = EXCLUDED.login_name,
				updated_at = now()`,
			id, u.Name, email, hash, mapRole(u.Role), u.Status, u.CreatedAt, disabledAt, u.UpdatedAt,
			mapAuthSource(u.Source), u.UID)
		if err != nil {
			return result, fmt.Errorf("写入用户 %s: %w", u.UID, err)
		}
		countUpsert(&result, inserted)
		if _, err := r.target.Exec(ctx, `
			INSERT INTO reactor_legacy_users (legacy_uid, legacy_email, user_id)
			VALUES ($1, $2, $3)
			ON CONFLICT (legacy_uid) DO UPDATE SET legacy_email = EXCLUDED.legacy_email, user_id = EXCLUDED.user_id`,
			u.UID, deref(u.Email), id); err != nil {
			return result, fmt.Errorf("写入用户映射 %s: %w", u.UID, err)
		}
		if u.MustChange {
			if _, err := r.target.Exec(ctx, `
				INSERT INTO user_password_change_state (user_id, must_change_password)
				VALUES ($1, true) ON CONFLICT (user_id) DO UPDATE SET must_change_password = true, updated_at = now()`,
				id); err != nil {
				return result, fmt.Errorf("写入改密标记 %s: %w", u.UID, err)
			}
		}
		// 旧角色 dept_head 用「组主管」表达；其余角色没有分组主管语义。
		supervisor := strings.EqualFold(strings.TrimSpace(u.Role), "dept_head")
		if u.DepartmentID != nil {
			groupID, ok := r.groupIDs[*u.DepartmentID]
			if !ok {
				result.Skipped++
				result.Notes = append(result.Notes, fmt.Sprintf("账号 %s 的部门 %d 未迁移", u.UID, *u.DepartmentID))
			} else if err := r.attachMember(ctx, groupID, id, supervisor); err != nil {
				return result, fmt.Errorf("写入成员关系 %s: %w", u.UID, err)
			}
		}
		r.userIDs[u.UID] = id
	}
	return result, nil
}

// findExistingUser 查找新库中已存在的同账号名或同邮箱用户。
// 返回空串表示不存在，调用方用 uuidv5 新建。
func (r *Runner) findExistingUser(ctx context.Context, loginName, email string) (string, error) {
	var id string
	err := r.target.QueryRow(ctx, `
		SELECT id::text FROM users
		WHERE deleted_at IS NULL
		  AND (lower(login_name) = lower($1) OR lower(email) = lower($2))
		ORDER BY (lower(login_name) = lower($1)) DESC
		LIMIT 1`, loginName, email).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("查询已有用户 %s: %w", loginName, err)
	}
	return id, nil
}

func (r *Runner) attachMember(ctx context.Context, groupID, userID string, supervisor bool) error {
	if r.opts.DryRun {
		return nil
	}
	_, err := r.target.Exec(ctx, `
		INSERT INTO group_users (group_id, user_id, assigned_by_user_id, is_supervisor)
		VALUES ($1, $2, $3, $4)
		ON CONFLICT (group_id, user_id) WHERE removed_at IS NULL
		DO UPDATE SET is_supervisor = EXCLUDED.is_supervisor`,
		groupID, userID, r.adminID, supervisor)
	return err
}

func deref(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

var errLegacyMissing = errors.New("旧库缺少该表")
