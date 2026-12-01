package legacymigrate

import (
	"context"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
)

// migrateGovernance 迁移标准清单、术语白名单、桌面策略与界面模式策略。
func (r *Runner) migrateGovernance(ctx context.Context) (StepResult, error) {
	result := StepResult{Name: StepGovernance}

	// 标准清单：按 (standard_no, standard_name) upsert，保留旧 id 无关。
	standards, updatedStandards := 0, 0
	err := r.queryLegacy(ctx, `
		SELECT standard_no, standard_name, coalesce(status,'current'), category, publish_date,
		       implement_date, abolish_date, replace_info, ident
		FROM standard ORDER BY id`, nil, func(rows pgx.Rows) error {
		var no, name, status string
		var category, replaceInfo, ident *string
		var publish, implement, abolish any
		if err := rows.Scan(&no, &name, &status, &category, &publish, &implement, &abolish, &replaceInfo, &ident); err != nil {
			return err
		}
		if r.opts.DryRun {
			standards++
			return nil
		}
		inserted, err := r.upsert(ctx, `
			INSERT INTO standard (standard_no, standard_name, status, category, publish_date,
				implement_date, abolish_date, replace_info, ident)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
			ON CONFLICT (standard_no, standard_name) DO UPDATE SET
				status = EXCLUDED.status,
				category = EXCLUDED.category,
				publish_date = EXCLUDED.publish_date,
				implement_date = EXCLUDED.implement_date,
				abolish_date = EXCLUDED.abolish_date,
				replace_info = EXCLUDED.replace_info,
				ident = EXCLUDED.ident,
				updated_at = now()`,
			no, name, normalizeStandardStatus(status), category, publish, implement, abolish, replaceInfo, ident)
		if err != nil {
			return err
		}
		if inserted {
			standards++
		} else {
			updatedStandards++
		}
		return nil
	})
	if err != nil {
		return result, fmt.Errorf("迁移标准清单: %w", err)
	}
	result.Migrated += standards
	result.Updated += updatedStandards

	// 术语白名单：按 (term, category) upsert。
	terms, updatedTerms := 0, 0
	err = r.queryLegacy(ctx, `SELECT term, coalesce(category,'自定义'), aliases, coalesce(is_builtin,false), created_by FROM terminology ORDER BY id`,
		nil, func(rows pgx.Rows) error {
			var term, category string
			var aliases, createdBy *string
			var builtin bool
			if err := rows.Scan(&term, &category, &aliases, &builtin, &createdBy); err != nil {
				return err
			}
			if r.opts.DryRun {
				terms++
				return nil
			}
			inserted, err := r.upsert(ctx, `
				INSERT INTO terminology (term, category, aliases, is_builtin, created_by)
				VALUES ($1, $2, $3, $4, $5)
				ON CONFLICT (term, category) DO UPDATE SET
					aliases = EXCLUDED.aliases, is_builtin = EXCLUDED.is_builtin, updated_at = now()`,
				term, category, aliases, builtin, createdBy)
			if err != nil {
				return err
			}
			if inserted {
				terms++
			} else {
				updatedTerms++
			}
			return nil
		})
	if err != nil {
		return result, fmt.Errorf("迁移术语白名单: %w", err)
	}
	result.Migrated += terms
	result.Updated += updatedTerms

	// 桌面策略：单行表，整行覆盖。
	var policy []byte
	var updatedBy *string
	err = r.legacy.QueryRow(ctx, `SELECT policy, updated_by FROM desktop_policy WHERE id=1`).Scan(&policy, &updatedBy)
	if err != nil && err != pgx.ErrNoRows {
		return result, fmt.Errorf("读取桌面策略: %w", err)
	}
	if len(policy) > 0 {
		inserted, err := r.upsert(ctx, `
			INSERT INTO desktop_policy (id, policy, updated_by) VALUES (1, $1, $2)
			ON CONFLICT (id) DO UPDATE SET policy = EXCLUDED.policy, updated_by = EXCLUDED.updated_by, updated_at = now()`,
			string(policy), updatedBy)
		if err != nil {
			return result, fmt.Errorf("写入桌面策略: %w", err)
		}
		countUpsert(&result, inserted)
	}

	// 界面模式策略：旧 dept → 新 group，旧三档角色 → 新三档。
	var kind string
	var roles []string
	var deptIDs []int32
	var uids []string
	var policyUpdatedBy *string
	err = r.legacy.QueryRow(ctx, `
		SELECT coalesce(scope_kind,'off'), scope_roles, scope_dept_ids, scope_uids, updated_by
		FROM interface_mode_policy WHERE id=1`).Scan(&kind, &roles, &deptIDs, &uids, &policyUpdatedBy)
	if err != nil && err != pgx.ErrNoRows {
		return result, fmt.Errorf("读取界面模式策略: %w", err)
	}
	if err == nil {
		newKind := normalizeScopeKind(kind)
		groupIDs := []string{}
		for _, dept := range deptIDs {
			if id, ok := r.groupIDs[int(dept)]; ok {
				groupIDs = append(groupIDs, id)
			} else {
				result.Notes = append(result.Notes, fmt.Sprintf("界面模式策略引用的部门 %d 未迁移", dept))
			}
		}
		userIDs := []string{}
		for _, uid := range uids {
			if id, ok := r.userIDs[uid]; ok {
				userIDs = append(userIDs, id)
			}
		}
		inserted, err := r.upsert(ctx, `
			INSERT INTO interface_mode_policy (id, scope_kind, scope_roles, scope_group_ids, scope_uids, updated_by)
			VALUES (1, $1, $2, $3, $4, $5)
			ON CONFLICT (id) DO UPDATE SET
				scope_kind = EXCLUDED.scope_kind,
				scope_roles = EXCLUDED.scope_roles,
				scope_group_ids = EXCLUDED.scope_group_ids,
				scope_uids = EXCLUDED.scope_uids,
				updated_by = EXCLUDED.updated_by,
				updated_at = now()`,
			newKind, mapRoles(roles), groupIDs, userIDs, policyUpdatedBy)
		if err != nil {
			return result, fmt.Errorf("写入界面模式策略: %w", err)
		}
		countUpsert(&result, inserted)
	}
	return result, nil
}

// normalizeStandardStatus 收敛到新库 CHECK 允许的四态。
func normalizeStandardStatus(status string) string {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "current", "upcoming", "abolished", "unknown":
		return strings.ToLower(strings.TrimSpace(status))
	}
	// 旧库用中文或空值时按「现行」处理，避免整行被约束拒绝。
	return "current"
}

// normalizeScopeKind 旧 dept 在新库叫 group。
func normalizeScopeKind(kind string) string {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "all", "role", "user":
		return strings.ToLower(strings.TrimSpace(kind))
	case "dept", "group":
		return "group"
	}
	return "off"
}

func mapRoles(roles []string) []string {
	out := make([]string, 0, len(roles))
	seen := map[string]bool{}
	for _, role := range roles {
		var mapped string
		switch strings.ToLower(strings.TrimSpace(role)) {
		case "platform_admin", "admin":
			mapped = "admin"
		case "dept_head", "group_admin":
			mapped = "group_admin"
		case "user":
			mapped = "user"
		}
		if mapped == "" || seen[mapped] {
			continue
		}
		seen[mapped] = true
		out = append(out, mapped)
	}
	return out
}
