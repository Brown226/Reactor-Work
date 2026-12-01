package legacymigrate

import (
	"context"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
)

type legacyAgent struct {
	ID          int
	Name        string
	Title       string
	Description *string
	Persona     *string
	ModelID     *string
	Skills      []string
	ScopeKind   string
	ScopeDepts  []int32
	ScopeUIDs   []string
	Enabled     bool
	Category    *string
	Official    bool
	Author      *string
	Tags        []string
	PublishedAt any
	SessionType *string
	PolicyMode  *string
	ThinkingLvl *string
	Starters    []string
}

// migrateExperts 把旧 agents 写成 experts + expert_preset，并按 name 绑定技能。
func (r *Runner) migrateExperts(ctx context.Context) (StepResult, error) {
	result := StepResult{Name: StepExperts}
	agents := []legacyAgent{}
	err := r.queryLegacy(ctx, `
		SELECT id, name, title, description, persona, model_id, skills,
		       coalesce(scope_kind,'all'), scope_dept_ids, scope_uids, coalesce(enabled,true),
		       category, coalesce(official,false), author, tags, published_at,
		       session_type, policy_mode, thinking_level, coalesce(starters,'{}'::text[])
		FROM agents ORDER BY id`, nil, func(rows pgx.Rows) error {
		var a legacyAgent
		if err := rows.Scan(&a.ID, &a.Name, &a.Title, &a.Description, &a.Persona, &a.ModelID,
			&a.Skills, &a.ScopeKind, &a.ScopeDepts, &a.ScopeUIDs, &a.Enabled, &a.Category,
			&a.Official, &a.Author, &a.Tags, &a.PublishedAt, &a.SessionType, &a.PolicyMode,
			&a.ThinkingLvl, &a.Starters); err != nil {
			return err
		}
		agents = append(agents, a)
		return nil
	})
	if err != nil {
		return result, err
	}
	for _, a := range agents {
		id := uuidV5(expertKey(a.Name))
		description := coalesce(a.Description, a.Title)
		prompt := coalesce(a.Persona, description)
		if r.opts.DryRun {
			result.Migrated++
			continue
		}
		inserted, err := r.upsert(ctx, `
			INSERT INTO experts (id, name, description, prompt, enabled, created_by_user_id,
				ownership_type, owner_user_id)
			VALUES ($1, $2, $3, $4, $5, $6, 'system', $6)
			ON CONFLICT (id) DO UPDATE SET
				name = EXCLUDED.name,
				description = EXCLUDED.description,
				prompt = EXCLUDED.prompt,
				enabled = EXCLUDED.enabled,
				updated_at = now()`,
			id, a.Name, description, prompt, a.Enabled, r.adminID)
		if err != nil {
			return result, fmt.Errorf("写入专家 %s: %w", a.Name, err)
		}
		countUpsert(&result, inserted)
		_, err = r.target.Exec(ctx, `
			INSERT INTO expert_preset (expert_id, session_type, policy_mode, thinking_level,
				starters, official, author, category, published_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
			ON CONFLICT (expert_id) DO UPDATE SET
				session_type = EXCLUDED.session_type,
				policy_mode = EXCLUDED.policy_mode,
				thinking_level = EXCLUDED.thinking_level,
				starters = EXCLUDED.starters,
				official = EXCLUDED.official,
				author = EXCLUDED.author,
				category = EXCLUDED.category,
				published_at = EXCLUDED.published_at,
				updated_at = now()`,
			id, normalizeSessionType(a.SessionType), normalizePolicyMode(a.PolicyMode),
			a.ThinkingLvl, startersJSON(a.Starters), a.Official, a.Author, a.Category, a.PublishedAt)
		if err != nil {
			return result, fmt.Errorf("写入专家预设 %s: %w", a.Name, err)
		}
		if _, err := r.target.Exec(ctx, `
			INSERT INTO reactor_legacy_experts (legacy_agent_id, expert_id)
			VALUES ($1, $2) ON CONFLICT (legacy_agent_id) DO UPDATE SET expert_id = EXCLUDED.expert_id`,
			a.ID, id); err != nil {
			return result, fmt.Errorf("写入专家映射 %s: %w", a.Name, err)
		}
		// 旧 agents.skills 存技能 name；映射不到的（未迁或已删）跳过并记录。
		for _, name := range a.Skills {
			skillID, ok := r.skillIDs[strings.TrimSpace(name)]
			if !ok {
				result.Notes = append(result.Notes, fmt.Sprintf("专家 %s 引用的技能 %s 未迁移", a.Name, name))
				continue
			}
			if _, err := r.target.Exec(ctx, `
				INSERT INTO expert_skills (expert_id, skill_id) VALUES ($1, $2)
				ON CONFLICT (expert_id, skill_id) DO NOTHING`, id, skillID); err != nil {
				return result, fmt.Errorf("绑定专家技能 %s/%s: %w", a.Name, name, err)
			}
		}
		if err := r.applyExpertScope(ctx, id, a); err != nil {
			return result, fmt.Errorf("授权专家 %s: %w", a.Name, err)
		}
	}
	return result, nil
}

func (r *Runner) applyExpertScope(ctx context.Context, expertID string, a legacyAgent) error {
	switch strings.ToLower(strings.TrimSpace(a.ScopeKind)) {
	case "", "all":
		return r.grantAllUsers(ctx, "expert", expertID)
	case "group", "dept":
		if r.opts.DryRun {
			return nil
		}
		for _, dept := range a.ScopeDepts {
			groupID, ok := r.groupIDs[int(dept)]
			if !ok {
				continue
			}
			if _, err := r.target.Exec(ctx, `
				INSERT INTO resource_access_grants (resource_type, resource_id, group_id, access_level, granted_by_user_id)
				VALUES ('expert', $1, $2, 'read_only', $3)
				ON CONFLICT (resource_type, resource_id, group_id) WHERE group_id IS NOT NULL DO NOTHING`,
				expertID, groupID, r.adminID); err != nil {
				return err
			}
		}
		return nil
	case "user":
		if r.opts.DryRun {
			return nil
		}
		for _, uid := range a.ScopeUIDs {
			userID, ok := r.userIDs[uid]
			if !ok {
				continue
			}
			if _, err := r.target.Exec(ctx, `
				INSERT INTO resource_access_grants (resource_type, resource_id, user_id, access_level, granted_by_user_id)
				VALUES ('expert', $1, $2, 'read_only', $3)
				ON CONFLICT (resource_type, resource_id, user_id) WHERE user_id IS NOT NULL DO NOTHING`,
				expertID, userID, r.adminID); err != nil {
				return err
			}
		}
		return nil
	}
	return r.grantAllUsers(ctx, "expert", expertID)
}

// 旧库 starters 是 text[]，新库 expert_preset.starters 是 jsonb 数组。
func startersJSON(values []string) string {
	raw, err := jsonMarshal(values)
	if err != nil || raw == "null" {
		return "[]"
	}
	return raw
}

// 旧库允许任意文本；新库有 CHECK 约束，非法值一律置空而不是让整行失败。
func normalizeSessionType(v *string) *string {
	if v == nil {
		return nil
	}
	switch strings.TrimSpace(*v) {
	case "code", "work", "general":
		return v
	}
	return nil
}

func normalizePolicyMode(v *string) *string {
	if v == nil {
		return nil
	}
	switch strings.TrimSpace(*v) {
	case "plan", "build", "edit", "yolo":
		return v
	}
	return nil
}
