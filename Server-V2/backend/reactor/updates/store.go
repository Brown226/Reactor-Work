package reactorupdates

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	errReleaseConflict = errors.New("发布记录已存在")
	errReleaseNotReady = errors.New("发布记录还没有产物")
)

type releaseArtifact struct {
	FileName     string
	StoredName   string
	SizeBytes    int64
	SHA512Base64 string
	ContentType  string
}

type releaseListFilter struct {
	Page      int
	PageSize  int
	Platform  string
	Channel   string
	Published *bool
}

type releaseStore interface {
	Create(context.Context, createReleaseFields, *string) (*release, error)
	List(context.Context, releaseListFilter) ([]*release, int64, error)
	Get(context.Context, int64) (*release, error)
	AttachArtifact(context.Context, int64, releaseArtifact) (*release, error)
	Update(context.Context, int64, releasePatch, *string) (*release, error)
	Delete(context.Context, int64) (*release, error)
	FindPublished(context.Context, string, string) (*release, error)
	ListLatestPublished(context.Context) ([]*release, error)
	ListPublishedChangelog(context.Context, int) ([]*release, error)
	FindByStoredName(context.Context, string) (*release, error)
}

type postgresStore struct {
	pool *pgxpool.Pool
}

const releaseColumns = `id, platform, channel, version, release_name,
	release_notes_zh, release_notes_en, rollout_percent, published,
	published_at, published_by, file_name, stored_name, size_bytes,
	sha512_base64, content_type, created_by, created_at, updated_at`

func scanRelease(row pgx.Row) (*release, error) {
	var value release
	if err := row.Scan(
		&value.ID,
		&value.Platform,
		&value.Channel,
		&value.Version,
		&value.ReleaseName,
		&value.ReleaseNotesZh,
		&value.ReleaseNotesEn,
		&value.RolloutPercent,
		&value.Published,
		&value.PublishedAt,
		&value.PublishedBy,
		&value.FileName,
		&value.StoredName,
		&value.SizeBytes,
		&value.SHA512Base64,
		&value.ContentType,
		&value.CreatedBy,
		&value.CreatedAt,
		&value.UpdatedAt,
	); err != nil {
		return nil, err
	}
	return &value, nil
}

func (s *postgresStore) Create(ctx context.Context, fields createReleaseFields, actor *string) (*release, error) {
	row := s.pool.QueryRow(ctx, `
		INSERT INTO app_release
			(platform, channel, version, release_name, release_notes_zh,
			 release_notes_en, rollout_percent, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		RETURNING `+releaseColumns,
		fields.Platform,
		fields.Channel,
		fields.Version,
		stringValue(fields.ReleaseName),
		stringValue(fields.ReleaseNotesZh),
		stringValue(fields.ReleaseNotesEn),
		fields.RolloutPercent,
		stringValue(actor),
	)
	created, err := scanRelease(row)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return nil, errReleaseConflict
		}
		return nil, err
	}
	return created, nil
}

func (s *postgresStore) List(ctx context.Context, filter releaseListFilter) ([]*release, int64, error) {
	conditions := make([]string, 0, 3)
	args := make([]any, 0, 5)
	add := func(condition string, value any) {
		args = append(args, value)
		conditions = append(conditions, fmt.Sprintf(condition, len(args)))
	}
	if filter.Platform != "" {
		add("platform = $%d", filter.Platform)
	}
	if filter.Channel != "" {
		add("channel = $%d", filter.Channel)
	}
	if filter.Published != nil {
		add("published = $%d", *filter.Published)
	}
	where := ""
	if len(conditions) > 0 {
		where = " WHERE " + strings.Join(conditions, " AND ")
	}
	var total int64
	if err := s.pool.QueryRow(ctx, "SELECT COUNT(*) FROM app_release"+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	offset := (filter.Page - 1) * filter.PageSize
	queryArgs := append(append([]any{}, args...), filter.PageSize, offset)
	rows, err := s.pool.Query(ctx, fmt.Sprintf(`
		SELECT %s FROM app_release%s
		ORDER BY created_at DESC, id DESC
		LIMIT $%d OFFSET $%d`,
		releaseColumns, where, len(args)+1, len(args)+2,
	), queryArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]*release, 0, filter.PageSize)
	for rows.Next() {
		item, err := scanRelease(rows)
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

func (s *postgresStore) Get(ctx context.Context, id int64) (*release, error) {
	value, err := scanRelease(s.pool.QueryRow(ctx,
		"SELECT "+releaseColumns+" FROM app_release WHERE id = $1", id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return value, err
}

func (s *postgresStore) AttachArtifact(ctx context.Context, id int64, artifact releaseArtifact) (*release, error) {
	value, err := scanRelease(s.pool.QueryRow(ctx, `
		UPDATE app_release
		SET file_name = $2, stored_name = $3, size_bytes = $4,
			sha512_base64 = $5, content_type = $6, updated_at = now()
		WHERE id = $1 AND published = false
		RETURNING `+releaseColumns,
		id,
		artifact.FileName,
		artifact.StoredName,
		artifact.SizeBytes,
		artifact.SHA512Base64,
		artifact.ContentType,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return value, err
}

func (s *postgresStore) Update(ctx context.Context, id int64, patch releasePatch, actor *string) (*release, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	current, err := scanRelease(tx.QueryRow(ctx,
		"SELECT "+releaseColumns+" FROM app_release WHERE id = $1 FOR UPDATE", id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if patch.SetPublished && patch.Published && !current.hasArtifact() {
		return nil, errReleaseNotReady
	}

	fields := make([]string, 0, 6)
	args := make([]any, 0, 7)
	add := func(expression string, value any) {
		args = append(args, value)
		fields = append(fields, fmt.Sprintf(expression, len(args)))
	}
	if patch.SetReleaseName {
		add("release_name = $%d", stringValue(patch.ReleaseName))
	}
	if patch.SetReleaseNotesZh {
		add("release_notes_zh = $%d", stringValue(patch.ReleaseNotesZh))
	}
	if patch.SetReleaseNotesEn {
		add("release_notes_en = $%d", stringValue(patch.ReleaseNotesEn))
	}
	if patch.SetRolloutPercent {
		add("rollout_percent = $%d", patch.RolloutPercent)
	}
	if patch.SetPublished {
		add("published = $%d", patch.Published)
		if patch.Published {
			fields = append(fields, "published_at = COALESCE(published_at, now())")
			add("published_by = $%d", stringValue(actor))
		}
	}
	if len(fields) == 0 {
		if err := tx.Commit(ctx); err != nil {
			return nil, err
		}
		return current, nil
	}
	args = append(args, id)
	updated, err := scanRelease(tx.QueryRow(ctx, fmt.Sprintf(`
		UPDATE app_release
		SET %s, updated_at = now()
		WHERE id = $%d
		RETURNING %s`,
		strings.Join(fields, ", "), len(args), releaseColumns,
	), args...))
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return updated, nil
}

func (s *postgresStore) Delete(ctx context.Context, id int64) (*release, error) {
	value, err := scanRelease(s.pool.QueryRow(ctx,
		"DELETE FROM app_release WHERE id = $1 RETURNING "+releaseColumns, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return value, err
}

func (s *postgresStore) FindPublished(ctx context.Context, platform, channel string) (*release, error) {
	value, err := scanRelease(s.pool.QueryRow(ctx, `
		SELECT `+releaseColumns+`
		FROM app_release
		WHERE platform = $1 AND channel = $2 AND published = true
			AND stored_name IS NOT NULL AND sha512_base64 IS NOT NULL
			AND size_bytes IS NOT NULL
		ORDER BY published_at DESC NULLS LAST, id DESC
		LIMIT 1`,
		platform, channel,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return value, err
}

func (s *postgresStore) ListLatestPublished(ctx context.Context) ([]*release, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT DISTINCT ON (platform, channel) `+releaseColumns+`
		FROM app_release
		WHERE published = true
			AND stored_name IS NOT NULL AND sha512_base64 IS NOT NULL
			AND size_bytes IS NOT NULL
		ORDER BY platform, channel, published_at DESC NULLS LAST, id DESC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]*release, 0)
	for rows.Next() {
		item, err := scanRelease(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *postgresStore) ListPublishedChangelog(ctx context.Context, limit int) ([]*release, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT `+releaseColumns+`
		FROM (
			SELECT DISTINCT ON (version) `+releaseColumns+`
			FROM app_release
			WHERE published = true
				AND stored_name IS NOT NULL AND sha512_base64 IS NOT NULL
				AND size_bytes IS NOT NULL
			ORDER BY version, published_at DESC NULLS LAST, id DESC
		) AS per_version
		ORDER BY published_at DESC NULLS LAST, id DESC
		LIMIT $1`,
		limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]*release, 0, limit)
	for rows.Next() {
		item, err := scanRelease(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *postgresStore) FindByStoredName(ctx context.Context, storedName string) (*release, error) {
	value, err := scanRelease(s.pool.QueryRow(ctx,
		"SELECT "+releaseColumns+" FROM app_release WHERE stored_name = $1 LIMIT 1",
		storedName,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return value, err
}

func stringValue(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}
