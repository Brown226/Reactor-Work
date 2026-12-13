package reactorskillmarket

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5"
)

var (
	errSkillNotFound = &resource.Error{
		Status: 404, Code: "skill_not_found", Message: "技能不存在或无权访问",
	}
	errExpertNotFound = &resource.Error{
		Status: 404, Code: "expert_not_found", Message: "专家不存在或无权访问",
	}
	errBundleNotFound = &resource.Error{
		Status: 404, Code: "bundle_not_found", Message: "技能套件不存在或无权访问",
	}
)

// visibleResourceSQL 统一用户可见性口径。
// $1=当前用户 ID，$2=是否管理员，$3=resource_access_grants.resource_type。
// 管理员可见全部未删除资源（不再要求 enabled）；普通用户只看 enabled 且
// 本人 user 资源或命中 system 资源授权的记录。
func visibleResourceSQL(alias string) string {
	return fmt.Sprintf(`(%[1]s.deleted_at IS NULL
		AND (
			$2::boolean
			OR (
				%[1]s.enabled = true
				AND (
					(%[1]s.ownership_type = 'user' AND %[1]s.owner_user_id = $1::uuid)
					OR (%[1]s.ownership_type = 'system' AND EXISTS (
						SELECT 1
						FROM resource_access_grants g
						WHERE g.resource_type = $3
							AND g.resource_id = %[1]s.id
							AND (
								g.user_id = $1::uuid
								OR g.all_users
								OR g.group_id IN (
									SELECT gu.group_id
									FROM group_users gu
									WHERE gu.user_id = $1::uuid AND gu.removed_at IS NULL
								)
								-- 按角色授权：组管理员由「是否某分组的 supervisor」推导，
								-- 与 identity.effectiveRole 同口径。
								OR g.role = (
									SELECT CASE
										WHEN u.role = 'admin' THEN 'admin'
										WHEN EXISTS (
											SELECT 1 FROM group_users gu2
											WHERE gu2.user_id = u.id AND gu2.is_supervisor AND gu2.removed_at IS NULL
										) THEN 'group_admin'
										ELSE 'user'
									END
									FROM users u WHERE u.id = $1::uuid
								)
							)
					))
				)
			)
		))`, alias)
}

const skillColumns = `s.id::text, s.name, s.description,
	COALESCE((
		SELECT array_agg(t.name ORDER BY lower(t.name), t.name)
		FROM resource_tags rt
		JOIN tags t ON t.id = rt.tag_id
		WHERE rt.resource_type = $3 AND rt.resource_id = s.id AND t.deleted_at IS NULL
	), '{}'::text[]),
	s.enabled,
	COALESCE(st.installed, false), COALESCE(st.enabled, true),
	COALESCE(st.favorited, false), COALESCE(st.dismissed_at IS NOT NULL, false), st.used_at,
	st.installed_at, s.updated_at,
	COALESCE(sc.featured, false), COALESCE(sc.weight, 0), COALESCE(sc.auto_install, false),
	sc.category, sc.author, sc.version, sc.icon, sc.updated_at,
	COALESCE((SELECT count(*) FROM user_skill_state st2 WHERE st2.skill_id = s.id AND st2.installed), 0),
	COALESCE((SELECT count(*) FROM resource_usage ru WHERE ru.kind = 'skill' AND ru.resource_name = s.name), 0),
	COALESCE(s.name_i18n, '{}'::jsonb)::text,
	COALESCE(s.package_kind, 'single'),
	COALESCE((s.package_contents ->> 'count')::int, 0)`

const expertColumns = `e.id::text, e.name, e.description,
	COALESCE((
		SELECT array_agg(t.name ORDER BY lower(t.name), t.name)
		FROM resource_tags rt
		JOIN tags t ON t.id = rt.tag_id
		WHERE rt.resource_type = $3 AND rt.resource_id = e.id AND t.deleted_at IS NULL
	), '{}'::text[]),
	e.enabled,
	COALESCE(st.installed, false), COALESCE(st.enabled, true),
	COALESCE(st.favorited, false), st.used_at,
	ep.model_id::text, ep.session_type, ep.policy_mode, ep.thinking_level, ep.starters,
	COALESCE(ep.official, false), ep.author, ep.category, ep.published_at,
	COALESCE(e.avatar_s3_key, ''),
	COALESCE(e.name_i18n, '{}'::jsonb)::text`

type resourceFilter struct {
	Search        string
	InstalledOnly bool
	FeaturedOnly  bool
}

func (s *Service) listSkillsPage(ctx context.Context, v viewer, filter resourceFilter, page, pageSize int) ([]SkillItem, int64, error) {
	args := []any{v.UserID, v.Admin, "skill", searchPattern(filter.Search)}
	where := visibleResourceSQL("s") + " AND " + resourceSearchSQL("s", 4)
	if filter.InstalledOnly {
		where += " AND COALESCE(st.installed, false) = true"
	}
	if filter.FeaturedOnly {
		where += " AND COALESCE(sc.featured, false) = true"
	}
	from := ` FROM skills s
		LEFT JOIN user_skill_state st ON st.user_id = $1::uuid AND st.skill_id = s.id
		LEFT JOIN skill_curation sc ON sc.skill_id = s.id
		WHERE ` + where
	var total int64
	if err := s.pool.QueryRow(ctx, `SELECT count(*)`+from, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	queryArgs := append(append([]any{}, args...), pageSize, (page-1)*pageSize)
	orderBy := "lower(s.name) ASC, s.name ASC, s.id ASC"
	if filter.FeaturedOnly {
		orderBy = "COALESCE(sc.weight, 0) DESC, lower(s.name) ASC, s.name ASC, s.id ASC"
	}
	rows, err := s.pool.Query(ctx, `SELECT `+skillColumns+from+`
		ORDER BY `+orderBy+`
		LIMIT $5 OFFSET $6`, queryArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]SkillItem, 0, pageSize)
	for rows.Next() {
		item, err := scanSkillItem(rows)
		if err != nil {
			return nil, 0, err
		}
		s.absolutizeIcon(&item)
		items = append(items, item)
	}
	return items, total, rows.Err()
}

func (s *Service) listSkillItems(ctx context.Context, v viewer, filter resourceFilter) ([]SkillItem, error) {
	args := []any{v.UserID, v.Admin, "skill", searchPattern(filter.Search)}
	where := visibleResourceSQL("s") + " AND " + resourceSearchSQL("s", 4)
	if filter.InstalledOnly {
		where += " AND COALESCE(st.installed, false) = true"
	}
	if filter.FeaturedOnly {
		where += " AND COALESCE(sc.featured, false) = true"
	}
	orderBy := "lower(s.name) ASC, s.name ASC, s.id ASC"
	if filter.FeaturedOnly {
		orderBy = "COALESCE(sc.weight, 0) DESC, lower(s.name) ASC, s.name ASC, s.id ASC"
	}
	rows, err := s.pool.Query(ctx, `SELECT `+skillColumns+`
		FROM skills s
		LEFT JOIN user_skill_state st ON st.user_id = $1::uuid AND st.skill_id = s.id
		LEFT JOIN skill_curation sc ON sc.skill_id = s.id
		WHERE `+where+`
		ORDER BY `+orderBy, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]SkillItem, 0)
	for rows.Next() {
		item, err := scanSkillItem(rows)
		if err != nil {
			return nil, err
		}
		s.absolutizeIcon(&item)
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Service) listExpertItems(ctx context.Context, v viewer, filter resourceFilter) ([]ExpertItem, error) {
	args := []any{v.UserID, v.Admin, "expert", searchPattern(filter.Search)}
	where := visibleResourceSQL("e") + " AND " + resourceSearchSQL("e", 4)
	if filter.InstalledOnly {
		where += " AND COALESCE(st.installed, false) = true"
	}
	if filter.FeaturedOnly {
		where += " AND COALESCE(st.favorited, false) = true"
	}
	rows, err := s.pool.Query(ctx, `SELECT `+expertColumns+`
		FROM experts e
		LEFT JOIN user_expert_state st ON st.user_id = $1::uuid AND st.expert_id = e.id
		LEFT JOIN expert_preset ep ON ep.expert_id = e.id
		WHERE `+where+`
		ORDER BY lower(e.name) ASC, e.name ASC, e.id ASC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]ExpertItem, 0)
	for rows.Next() {
		item, err := s.scanExpertItem(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func resourceSearchSQL(alias string, arg int) string {
	return fmt.Sprintf(`($%[1]d::text IS NULL
		OR %[2]s.name ILIKE $%[1]d
		OR %[2]s.description ILIKE $%[1]d
		OR EXISTS (
			SELECT 1
			FROM resource_tags rt_s
			JOIN tags t_s ON t_s.id = rt_s.tag_id
			WHERE rt_s.resource_type = $3
				AND rt_s.resource_id = %[2]s.id
				AND t_s.deleted_at IS NULL
				AND t_s.name ILIKE $%[1]d
		))`, arg, alias)
}

// localizedTitle 取 name_i18n 的展示名：中文优先、其次英文，都缺时回退 name。
// 只服务展示（市场卡片/详情）；name 是安装目录与 URL 标识，不参与本地化。
func localizedTitle(name, translations string) string {
	var values map[string]string
	if json.Unmarshal([]byte(translations), &values) != nil {
		return name
	}
	for _, key := range []string{"zh-CN", "en-US"} {
		if value := strings.TrimSpace(values[key]); value != "" {
			return value
		}
	}
	return name
}

func scanSkillItem(row pgx.Row) (SkillItem, error) {
	var item SkillItem
	var usedAt *time.Time
	var installedAt *time.Time
	var contentUpdatedAt *time.Time
	var updatedAt *time.Time
	var translations string
	err := row.Scan(
		&item.ID, &item.Name, &item.Description, &item.Tags, &item.Enabled,
		&item.State.Installed, &item.State.Enabled, &item.State.Favorited,
		&item.State.Dismissed, &usedAt,
		&installedAt, &contentUpdatedAt,
		&item.Curation.Featured, &item.Curation.Weight, &item.Curation.AutoInstall,
		&item.Curation.Category, &item.Curation.Author, &item.Curation.Version,
		&item.Curation.Icon, &updatedAt,
		&item.Hot, &item.Uses,
		&translations,
		&item.PackageKind, &item.SubSkillCount,
	)
	item.Title = localizedTitle(item.Name, translations)
	item.State.UsedAt = usedAt
	item.State.InstalledAt = installedAt
	item.ContentUpdatedAt = contentUpdatedAt
	item.Curation.SkillID = item.ID
	item.Curation.UpdatedAt = updatedAt
	if item.Tags == nil {
		item.Tags = []string{}
	}
	return item, err
}

// absolutizeIcon 把 curation.icon 的相对路径拼成绝对地址。
//
// icon 有两种合法形态：emoji/短文本（≤8 字符，客户端当文本渲染）与服务端图标
// 相对路径（/api/v1/skill-market/icons/{id}，客户端当图片渲染）。只有后者需要
// 拼 origin；已带协议的地址原样返回，避免二次拼接。
func (s *Service) absolutizeIcon(item *SkillItem) {
	icon := item.Curation.Icon
	if icon == nil || s.publicURL == "" {
		return
	}
	value := strings.TrimSpace(*icon)
	if !strings.HasPrefix(value, "/") {
		return
	}
	absolute := s.publicURL + value
	item.Curation.Icon = &absolute
}

func (s *Service) scanExpertItem(row pgx.Row) (ExpertItem, error) {
	var item ExpertItem
	var usedAt *time.Time
	var starters []byte
	var avatarKey string
	var translations string
	err := row.Scan(
		&item.ID, &item.Name, &item.Description, &item.Tags, &item.Enabled,
		&item.State.Installed, &item.State.Enabled, &item.State.Favorited, &usedAt,
		&item.Preset.ModelID, &item.Preset.SessionType, &item.Preset.PolicyMode,
		&item.Preset.ThinkingLevel, &starters, &item.Preset.Official,
		&item.Preset.Author, &item.Preset.Category, &item.Preset.PublishedAt,
		&avatarKey,
		&translations,
	)
	item.Title = localizedTitle(item.Name, translations)
	if err == nil && len(starters) > 0 {
		err = json.Unmarshal(starters, &item.Preset.Starters)
	}
	if item.Preset.Starters == nil {
		item.Preset.Starters = []string{}
	}
	item.Preset.Published = item.Preset.PublishedAt != nil
	item.State.UsedAt = usedAt
	if item.Tags == nil {
		item.Tags = []string{}
	}
	if avatarKey != "" {
		item.Avatar = s.expertAvatarURL(item.ID, avatarKey)
	}
	return item, err
}

// expertAvatarURL 拼专家头像的公开地址；?v= 让换头像后 URL 变化，避免客户端复用旧图。
func (s *Service) expertAvatarURL(id, key string) string {
	path := "/api/v1/expert-avatars/" + id + "?v=" + resource.Hash(key)
	if s.publicURL == "" {
		return path
	}
	return s.publicURL + path
}

type skillStateChange struct {
	columns string
	values  string
	update  string
	extra   []any
}

func (s *Service) mutateSkillState(ctx context.Context, v viewer, id string, change skillStateChange) (SkillState, error) {
	args := []any{v.UserID, v.Admin, "skill", id}
	args = append(args, change.extra...)
	var state SkillState
	var usedAt *time.Time
	var installedAt *time.Time
	err := s.pool.QueryRow(ctx, `
		INSERT INTO user_skill_state (user_id, skill_id, `+change.columns+`)
		SELECT $1::uuid, s.id, `+change.values+`
		FROM skills s
		WHERE s.id = $4::uuid AND `+visibleResourceSQL("s")+`
		ON CONFLICT (user_id, skill_id) DO UPDATE SET `+change.update+`, updated_at = now()
		RETURNING installed, enabled, favorited, dismissed_at IS NOT NULL, used_at, installed_at`, args...).Scan(
		&state.Installed, &state.Enabled, &state.Favorited, &state.Dismissed, &usedAt, &installedAt,
	)
	state.UsedAt = usedAt
	state.InstalledAt = installedAt
	if errors.Is(err, pgx.ErrNoRows) {
		return SkillState{}, errSkillNotFound
	}
	return state, err
}

func (s *Service) installSkill(ctx context.Context, v viewer, id string) (SkillState, error) {
	// Reactor：重装（含旧 /refresh 的"归位"语义）会刷新 installed_at，
	// 让桌面端 hasUpdate 徽标复位。
	return s.mutateSkillState(ctx, v, id, skillStateChange{
		columns: "installed, enabled, dismissed_at, installed_at",
		values:  "true, true, NULL, now()",
		update:  "installed = true, enabled = true, dismissed_at = NULL, installed_at = now()",
	})
}

func (s *Service) uninstallSkill(ctx context.Context, v viewer, id string) (SkillState, error) {
	return s.mutateSkillState(ctx, v, id, skillStateChange{
		columns: "installed, enabled, dismissed_at",
		values:  "false, true, now()",
		update:  "installed = false, dismissed_at = now()",
	})
}

func (s *Service) setSkillFavorite(ctx context.Context, v viewer, id string, favorited bool) (SkillState, error) {
	return s.mutateSkillState(ctx, v, id, skillStateChange{
		columns: "favorited", values: "$5::boolean", update: "favorited = $5::boolean",
		extra: []any{favorited},
	})
}

func (s *Service) setSkillEnabled(ctx context.Context, v viewer, id string, enabled bool) (SkillState, error) {
	return s.mutateSkillState(ctx, v, id, skillStateChange{
		columns: "enabled", values: "$5::boolean", update: "enabled = $5::boolean",
		extra: []any{enabled},
	})
}

func (s *Service) useSkill(ctx context.Context, v viewer, id string) (SkillState, error) {
	return s.mutateSkillState(ctx, v, id, skillStateChange{
		columns: "used_at", values: "now()", update: "used_at = now()",
	})
}

type expertStateChange struct {
	columns string
	values  string
	update  string
	extra   []any
}

func (s *Service) mutateExpertState(ctx context.Context, v viewer, id string, change expertStateChange) (ExpertState, error) {
	args := []any{v.UserID, v.Admin, "expert", id}
	args = append(args, change.extra...)
	var state ExpertState
	var usedAt *time.Time
	err := s.pool.QueryRow(ctx, `
		INSERT INTO user_expert_state (user_id, expert_id, `+change.columns+`)
		SELECT $1::uuid, e.id, `+change.values+`
		FROM experts e
		WHERE e.id = $4::uuid AND `+visibleResourceSQL("e")+`
		ON CONFLICT (user_id, expert_id) DO UPDATE SET `+change.update+`, updated_at = now()
		RETURNING installed, enabled, favorited, used_at`, args...).Scan(
		&state.Installed, &state.Enabled, &state.Favorited, &usedAt,
	)
	state.UsedAt = usedAt
	if errors.Is(err, pgx.ErrNoRows) {
		return ExpertState{}, errExpertNotFound
	}
	return state, err
}

func (s *Service) installExpert(ctx context.Context, v viewer, id string) (ExpertState, error) {
	return s.mutateExpertState(ctx, v, id, expertStateChange{
		columns: "installed, enabled", values: "true, true", update: "installed = true, enabled = true",
	})
}

func (s *Service) uninstallExpert(ctx context.Context, v viewer, id string) (ExpertState, error) {
	return s.mutateExpertState(ctx, v, id, expertStateChange{
		columns: "installed", values: "false", update: "installed = false",
	})
}

func (s *Service) setExpertEnabled(ctx context.Context, v viewer, id string, enabled bool) (ExpertState, error) {
	return s.mutateExpertState(ctx, v, id, expertStateChange{
		columns: "enabled", values: "$5::boolean", update: "enabled = $5::boolean",
		extra: []any{enabled},
	})
}

func (s *Service) setExpertFavorite(ctx context.Context, v viewer, id string, favorited bool) (ExpertState, error) {
	return s.mutateExpertState(ctx, v, id, expertStateChange{
		columns: "favorited", values: "$5::boolean", update: "favorited = $5::boolean",
		extra: []any{favorited},
	})
}

func (s *Service) useExpert(ctx context.Context, v viewer, id string) (ExpertState, error) {
	return s.mutateExpertState(ctx, v, id, expertStateChange{
		columns: "used_at", values: "now()", update: "used_at = now()",
	})
}
