package reactornotice

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// noticeListFilter 是管理面列表的查询条件；Published 为 nil 表示不过滤上下线状态。
type noticeListFilter struct {
	Page      int
	PageSize  int
	Published *bool
}

// activeNoticeQuery 是公开面下发的查询条件。
//
// Audience 为空表示未知客户端，只取全量公告；UserID 为空表示无法识别用户，不做已阅过滤；
// Level 非空时只返回该级别（公开旁路用 critical）。
type activeNoticeQuery struct {
	Audience string
	UserID   string
	Level    string
	Now      time.Time
	Limit    int
}

type noticeStore interface {
	Create(context.Context, createNoticeFields, *string) (*notice, error)
	List(context.Context, noticeListFilter) ([]*notice, int64, error)
	Get(context.Context, int64) (*notice, error)
	Update(context.Context, int64, noticePatch, *string) (*notice, error)
	Delete(context.Context, int64) (*notice, error)
	ListActive(context.Context, activeNoticeQuery) ([]*notice, error)
	// MarkRead 记录用户已阅；公告不存在时返回 false。
	MarkRead(context.Context, int64, string, time.Time) (bool, error)
}

type postgresStore struct {
	pool *pgxpool.Pool
}

const noticeColumns = `id, title_zh, title_en, body_zh, body_en, level, display, audience,
	published, starts_at, ends_at, created_by, updated_by, created_at, updated_at`

func scanNotice(row pgx.Row) (*notice, error) {
	var value notice
	if err := row.Scan(
		&value.ID,
		&value.TitleZh,
		&value.TitleEn,
		&value.BodyZh,
		&value.BodyEn,
		&value.Level,
		&value.Display,
		&value.Audience,
		&value.Published,
		&value.StartsAt,
		&value.EndsAt,
		&value.CreatedBy,
		&value.UpdatedBy,
		&value.CreatedAt,
		&value.UpdatedAt,
	); err != nil {
		return nil, err
	}
	return &value, nil
}

func (s *postgresStore) Create(ctx context.Context, fields createNoticeFields, actor *string) (*notice, error) {
	row := s.pool.QueryRow(ctx, `
		INSERT INTO app_notice
			(title_zh, title_en, body_zh, body_en, level, display, audience,
			 published, starts_at, ends_at, created_by, updated_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)
		RETURNING `+noticeColumns,
		fields.TitleZh,
		noticeTextValue(fields.TitleEn),
		fields.BodyZh,
		noticeTextValue(fields.BodyEn),
		fields.Level,
		fields.Display,
		fields.Audience,
		fields.Published,
		fields.StartsAt,
		fields.EndsAt,
		noticeTextValue(actor),
	)
	return scanNotice(row)
}

func (s *postgresStore) List(ctx context.Context, filter noticeListFilter) ([]*notice, int64, error) {
	conditions := make([]string, 0, 1)
	args := make([]any, 0, 3)
	if filter.Published != nil {
		args = append(args, *filter.Published)
		conditions = append(conditions, fmt.Sprintf("published = $%d", len(args)))
	}
	where := ""
	if len(conditions) > 0 {
		where = " WHERE " + strings.Join(conditions, " AND ")
	}
	var total int64
	if err := s.pool.QueryRow(ctx, "SELECT COUNT(*) FROM app_notice"+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	offset := (filter.Page - 1) * filter.PageSize
	queryArgs := append(append([]any{}, args...), filter.PageSize, offset)
	rows, err := s.pool.Query(ctx, fmt.Sprintf(`
		SELECT %s FROM app_notice%s
		ORDER BY created_at DESC, id DESC
		LIMIT $%d OFFSET $%d`,
		noticeColumns, where, len(args)+1, len(args)+2,
	), queryArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]*notice, 0, filter.PageSize)
	for rows.Next() {
		item, err := scanNotice(rows)
		if err != nil {
			return nil, 0, err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

func (s *postgresStore) Get(ctx context.Context, id int64) (*notice, error) {
	value, err := scanNotice(s.pool.QueryRow(ctx,
		"SELECT "+noticeColumns+" FROM app_notice WHERE id = $1", id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return value, err
}

func (s *postgresStore) Update(ctx context.Context, id int64, patch noticePatch, actor *string) (*notice, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	current, err := scanNotice(tx.QueryRow(ctx,
		"SELECT "+noticeColumns+" FROM app_notice WHERE id = $1 FOR UPDATE", id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	fields := make([]string, 0, 11)
	args := make([]any, 0, 12)
	add := func(expression string, value any) {
		args = append(args, value)
		fields = append(fields, fmt.Sprintf(expression, len(args)))
	}
	if patch.SetTitleZh {
		add("title_zh = $%d", patch.TitleZh)
	}
	if patch.SetTitleEn {
		add("title_en = $%d", noticeTextValue(patch.TitleEn))
	}
	if patch.SetBodyZh {
		add("body_zh = $%d", patch.BodyZh)
	}
	if patch.SetBodyEn {
		add("body_en = $%d", noticeTextValue(patch.BodyEn))
	}
	if patch.SetLevel {
		add("level = $%d", patch.Level)
	}
	if patch.SetDisplay {
		add("display = $%d", patch.Display)
	}
	if patch.SetAudience {
		add("audience = $%d", patch.Audience)
	}
	if patch.SetPublished {
		add("published = $%d", patch.Published)
	}
	if patch.SetStartsAt {
		add("starts_at = $%d", patch.StartsAt)
	}
	if patch.SetEndsAt {
		add("ends_at = $%d", patch.EndsAt)
	}
	// 时间窗可能只改一端，校验必须基于合并后的结果，否则能把 ends_at 改到 starts_at 之前。
	nextStartsAt, nextEndsAt := current.StartsAt, current.EndsAt
	if patch.SetStartsAt {
		nextStartsAt = patch.StartsAt
	}
	if patch.SetEndsAt {
		nextEndsAt = patch.EndsAt
	}
	if err := validateNoticeWindow(nextStartsAt, nextEndsAt); err != nil {
		return nil, err
	}
	// 空补丁不刷新 updated_at：客户端的 dedupeKey 带着 updatedAt，无意义的空写会让
	// 用户关掉的公告重新弹出。
	if len(fields) == 0 {
		if err := tx.Commit(ctx); err != nil {
			return nil, err
		}
		return current, nil
	}
	args = append(args, noticeTextValue(actor))
	fields = append(fields, fmt.Sprintf("updated_by = $%d", len(args)))
	args = append(args, id)
	updated, err := scanNotice(tx.QueryRow(ctx, fmt.Sprintf(`
		UPDATE app_notice
		SET %s, updated_at = now()
		WHERE id = $%d
		RETURNING %s`,
		strings.Join(fields, ", "), len(args), noticeColumns,
	), args...))
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return updated, nil
}

func (s *postgresStore) Delete(ctx context.Context, id int64) (*notice, error) {
	value, err := scanNotice(s.pool.QueryRow(ctx,
		"DELETE FROM app_notice WHERE id = $1 RETURNING "+noticeColumns, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return value, err
}

func (s *postgresStore) ListActive(ctx context.Context, query activeNoticeQuery) ([]*notice, error) {
	args := []any{query.Now}
	audience := "audience = 'all'"
	if query.Audience == AudienceDesktop || query.Audience == AudienceWeb {
		args = append(args, query.Audience)
		audience = fmt.Sprintf("(audience = 'all' OR audience = $%d)", len(args))
	}
	readFilter := ""
	if query.UserID != "" {
		// FLOOR 而不是直接 ::bigint：numeric→bigint 会四舍五入，而 Go 侧用 Unix() 截断，
		// 两者差 1 秒就会让“已阅”失效，公告反复弹出。
		args = append(args, query.UserID)
		readFilter = fmt.Sprintf(`
			AND NOT EXISTS (
				SELECT 1 FROM app_notice_read r
				WHERE r.notice_id = app_notice.id
					AND r.user_id = $%d
					AND r.notice_version = FLOOR(EXTRACT(EPOCH FROM app_notice.updated_at))::bigint
			)`, len(args))
	}
	levelFilter := ""
	if query.Level != "" {
		args = append(args, query.Level)
		levelFilter = fmt.Sprintf(" AND level = $%d", len(args))
	}
	args = append(args, query.Limit)
	rows, err := s.pool.Query(ctx, fmt.Sprintf(`
		SELECT %s FROM app_notice
		WHERE published = true
			AND (starts_at IS NULL OR starts_at <= $1)
			AND (ends_at IS NULL OR ends_at > $1)
			AND %s%s%s
		ORDER BY
			CASE level WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
			starts_at DESC NULLS LAST,
			id DESC
		LIMIT $%d`,
		noticeColumns, audience, readFilter, levelFilter, len(args),
	), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]*notice, 0, query.Limit)
	for rows.Next() {
		item, err := scanNotice(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *postgresStore) MarkRead(
	ctx context.Context,
	noticeID int64,
	userID string,
	readAt time.Time,
) (bool, error) {
	// 用 SELECT 带回当前版本号：已阅针对“这一版内容”，管理端改正文后同一条公告会再次下发。
	// ON CONFLICT DO UPDATE 让“改了内容又读一次”能刷新版本，而不是被主键吞掉。
	tag, err := s.pool.Exec(ctx, `
		INSERT INTO app_notice_read (notice_id, user_id, notice_version, read_at)
		SELECT id, $2, FLOOR(EXTRACT(EPOCH FROM updated_at))::bigint, $3
		FROM app_notice
		WHERE id = $1
		ON CONFLICT (notice_id, user_id) DO UPDATE
		SET notice_version = EXCLUDED.notice_version,
			read_at = EXCLUDED.read_at`,
		noticeID, userID, readAt,
	)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}