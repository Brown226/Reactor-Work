package reactorskillmarket

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

const (
	maxCurationWeight   = 100
	maxCurationAuthor   = 64
	maxCurationCategory = 64
	maxCurationVersion  = 32
	maxCurationIcon     = 8
	maxCurationIconURL  = 512
)

type curationInput struct {
	Featured    bool    `json:"featured"`
	Weight      int     `json:"weight"`
	AutoInstall bool    `json:"autoInstall"`
	Category    *string `json:"category"`
	Author      *string `json:"author"`
	Version     *string `json:"version"`
	Icon        *string `json:"icon"`
}

func (s *Service) adminGetSkillCuration(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	item, err := s.getSkillCuration(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, item)
}

func (s *Service) adminPutSkillCuration(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	id, err := parseUUIDParam(r, "id")
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input curationInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	category, err := normalizeCurationText(input.Category, maxCurationCategory, "category")
	if err != nil {
		resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
		return
	}
	author, err := normalizeCurationText(input.Author, maxCurationAuthor, "author")
	if err != nil {
		resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
		return
	}
	version, err := normalizeCurationText(input.Version, maxCurationVersion, "version")
	if err != nil {
		resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
		return
	}
	icon, err := normalizeCurationIcon(input.Icon)
	if err != nil {
		resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
		return
	}
	if input.Weight < 0 || input.Weight > maxCurationWeight {
		resource.Fail(r.Context(), w, resource.Invalid("weight 必须是 0-100 的整数"))
		return
	}
	v, err := currentViewer(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	item, err := s.saveSkillCuration(r.Context(), id, v.UserID, SkillCuration{
		Featured: input.Featured, Weight: input.Weight, AutoInstall: input.AutoInstall,
		Category: category, Author: author, Version: version, Icon: icon,
	})
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, item)
}

func normalizeCurationText(value *string, limit int, field string) (*string, error) {
	return normalizeOptionalText(value, limit, field)
}

func normalizeCurationIcon(value *string) (*string, error) {
	if value == nil {
		return nil, nil
	}
	icon := strings.TrimSpace(*value)
	if icon == "" {
		return nil, nil
	}
	if hasBrokenChar(icon) {
		return nil, errors.New("icon 含损坏字符，拒绝写入")
	}
	limit := maxCurationIcon
	lower := strings.ToLower(icon)
	// 服务端图标是相对路径（/api/v1/skill-market/icons/{id}?v=...），
	// 与绝对地址共用 512 字符上限；否则上传成功后保存策展会被 8 字符限制拒掉。
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") || strings.HasPrefix(icon, "/") {
		limit = maxCurationIconURL
	}
	if utf8.RuneCountInString(icon) > limit {
		return nil, errors.New("icon 超过长度限制")
	}
	return &icon, nil
}

func (s *Service) getSkillCuration(ctx context.Context, id string) (SkillCuration, error) {
	var item SkillCuration
	var updatedAt *time.Time
	err := s.pool.QueryRow(ctx, `
		SELECT s.id::text, COALESCE(sc.featured, false), COALESCE(sc.weight, 0),
			COALESCE(sc.auto_install, false), sc.category, sc.author, sc.version,
			sc.icon, sc.updated_at
		FROM skills s
		LEFT JOIN skill_curation sc ON sc.skill_id = s.id
		WHERE s.id = $1::uuid AND s.deleted_at IS NULL`, id).Scan(
		&item.SkillID, &item.Featured, &item.Weight, &item.AutoInstall,
		&item.Category, &item.Author, &item.Version, &item.Icon, &updatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return SkillCuration{}, errSkillNotFound
	}
	item.UpdatedAt = updatedAt
	return item, err
}

func (s *Service) saveSkillCuration(ctx context.Context, id, actor string, input SkillCuration) (SkillCuration, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return SkillCuration{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var skillID string
	if err := tx.QueryRow(ctx, `SELECT id::text FROM skills WHERE id = $1::uuid AND deleted_at IS NULL FOR SHARE`, id).Scan(&skillID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SkillCuration{}, errSkillNotFound
		}
		return SkillCuration{}, err
	}
	var updatedAt time.Time
	if err := tx.QueryRow(ctx, `
		INSERT INTO skill_curation (
			skill_id, featured, weight, auto_install, category, author, version, icon,
			updated_by_user_id, updated_at
		) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9::uuid, now())
		ON CONFLICT (skill_id) DO UPDATE SET
			featured = EXCLUDED.featured,
			weight = EXCLUDED.weight,
			auto_install = EXCLUDED.auto_install,
			category = EXCLUDED.category,
			author = EXCLUDED.author,
			version = EXCLUDED.version,
			icon = EXCLUDED.icon,
			updated_by_user_id = EXCLUDED.updated_by_user_id,
			updated_at = now()
		RETURNING updated_at`,
		id, input.Featured, input.Weight, input.AutoInstall,
		input.Category, input.Author, input.Version, input.Icon, actor,
	).Scan(&updatedAt); err != nil {
		return SkillCuration{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return SkillCuration{}, err
	}
	input.SkillID = skillID
	input.UpdatedAt = &updatedAt
	return input, nil
}
