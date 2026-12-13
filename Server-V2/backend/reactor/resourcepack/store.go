package reactorresourcepack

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
	errPackConflict = errors.New("运行资源包已存在")
	errPackNotReady = errors.New("运行资源包还没有产物")
)

type packArtifact struct {
	FileName   string
	StoredName string
	SizeBytes  int64
	SHA256Hex  string
}

type packListFilter struct {
	Page      int
	PageSize  int
	Platform  string
	Published *bool
}

type packStore interface {
	Create(context.Context, createPackFields, *string) (*resourcePack, error)
	List(context.Context, packListFilter) ([]*resourcePack, int64, error)
	Get(context.Context, int64) (*resourcePack, error)
	AttachArtifact(context.Context, int64, packArtifact) (*resourcePack, error)
	SetManifestMeta(context.Context, int64, string, *string, *string) (*resourcePack, error)
	Update(context.Context, int64, packPatch) (*resourcePack, error)
	Delete(context.Context, int64) (*resourcePack, error)
	ListPublishedByPlatform(context.Context, string) ([]*resourcePack, error)
	FindByStoredName(context.Context, string) (*resourcePack, error)
}

type postgresStore struct {
	pool *pgxpool.Pool
}

const packColumns = `id, version, platform, notes, file_name, stored_name,
	size_bytes, sha256_hex, published, published_at, created_by, created_at, updated_at,
	component, display_name, description`

func scanPack(row pgx.Row) (*resourcePack, error) {
	var value resourcePack
	if err := row.Scan(
		&value.ID,
		&value.Version,
		&value.Platform,
		&value.Notes,
		&value.FileName,
		&value.StoredName,
		&value.SizeBytes,
		&value.SHA256Hex,
		&value.Published,
		&value.PublishedAt,
		&value.CreatedBy,
		&value.CreatedAt,
		&value.UpdatedAt,
		&value.Component,
		&value.DisplayName,
		&value.Description,
	); err != nil {
		return nil, err
	}
	return &value, nil
}

func (s *postgresStore) Create(ctx context.Context, fields createPackFields, actor *string) (*resourcePack, error) {
	created, err := scanPack(s.pool.QueryRow(ctx, `
		INSERT INTO reactor_resource_pack (version, platform, component, notes, created_by)
		VALUES ($1, $2, $3, $4, $5)
		RETURNING `+packColumns,
		fields.Version,
		fields.Platform,
		fields.Component,
		stringValue(fields.Notes),
		stringValue(actor),
	))
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return nil, errPackConflict
		}
		return nil, err
	}
	return created, nil
}

func (s *postgresStore) List(ctx context.Context, filter packListFilter) ([]*resourcePack, int64, error) {
	conditions := make([]string, 0, 2)
	args := make([]any, 0, 4)
	add := func(condition string, value any) {
		args = append(args, value)
		conditions = append(conditions, fmt.Sprintf(condition, len(args)))
	}
	if filter.Platform != "" {
		add("platform = $%d", filter.Platform)
	}
	if filter.Published != nil {
		add("published = $%d", *filter.Published)
	}
	where := ""
	if len(conditions) > 0 {
		where = " WHERE " + strings.Join(conditions, " AND ")
	}
	var total int64
	if err := s.pool.QueryRow(ctx, "SELECT COUNT(*) FROM reactor_resource_pack"+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	offset := (filter.Page - 1) * filter.PageSize
	queryArgs := append(append([]any{}, args...), filter.PageSize, offset)
	rows, err := s.pool.Query(ctx, fmt.Sprintf(`
		SELECT %s FROM reactor_resource_pack%s
		ORDER BY created_at DESC, id DESC
		LIMIT $%d OFFSET $%d`,
		packColumns, where, len(args)+1, len(args)+2,
	), queryArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]*resourcePack, 0, filter.PageSize)
	for rows.Next() {
		item, err := scanPack(rows)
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

func (s *postgresStore) Get(ctx context.Context, id int64) (*resourcePack, error) {
	value, err := scanPack(s.pool.QueryRow(ctx,
		"SELECT "+packColumns+" FROM reactor_resource_pack WHERE id = $1", id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return value, err
}

func (s *postgresStore) AttachArtifact(ctx context.Context, id int64, artifact packArtifact) (*resourcePack, error) {
	value, err := scanPack(s.pool.QueryRow(ctx, `
		UPDATE reactor_resource_pack
		SET file_name = $2, stored_name = $3, size_bytes = $4, sha256_hex = $5, updated_at = now()
		WHERE id = $1 AND published = false
		RETURNING `+packColumns,
		id,
		artifact.FileName,
		artifact.StoredName,
		artifact.SizeBytes,
		artifact.SHA256Hex,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return value, err
}

// SetManifestMeta 用包内 pack.json 回填组件身份（管理员创建时可留空，上传后以包内清单为准）。
func (s *postgresStore) SetManifestMeta(
	ctx context.Context,
	id int64,
	component string,
	displayName *string,
	description *string,
) (*resourcePack, error) {
	value, err := scanPack(s.pool.QueryRow(ctx, `
		UPDATE reactor_resource_pack
		SET component = CASE WHEN $2 = '' THEN component ELSE $2 END,
		    display_name = COALESCE($3, display_name),
		    description = COALESCE($4, description),
		    updated_at = now()
		WHERE id = $1
		RETURNING `+packColumns,
		id, component, displayName, description,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return value, err
}

func (s *postgresStore) Update(ctx context.Context, id int64, patch packPatch) (*resourcePack, error) {	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	current, err := scanPack(tx.QueryRow(ctx,
		"SELECT "+packColumns+" FROM reactor_resource_pack WHERE id = $1 FOR UPDATE", id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if patch.SetPublished && patch.Published && !current.hasArtifact() {
		return nil, errPackNotReady
	}

	fields := make([]string, 0, 4)
	args := make([]any, 0, 4)
	add := func(expression string, value any) {
		args = append(args, value)
		fields = append(fields, fmt.Sprintf(expression, len(args)))
	}
	if patch.SetNotes {
		add("notes = $%d", stringValue(patch.Notes))
	}
	if patch.SetPublished {
		add("published = $%d", patch.Published)
		if patch.Published {
			fields = append(fields, "published_at = COALESCE(published_at, now())")
		}
	}
	if len(fields) == 0 {
		if err := tx.Commit(ctx); err != nil {
			return nil, err
		}
		return current, nil
	}
	args = append(args, id)
	updated, err := scanPack(tx.QueryRow(ctx, fmt.Sprintf(`
		UPDATE reactor_resource_pack
		SET %s, updated_at = now()
		WHERE id = $%d
		RETURNING %s`,
		strings.Join(fields, ", "), len(args), packColumns,
	), args...))
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return updated, nil
}

func (s *postgresStore) Delete(ctx context.Context, id int64) (*resourcePack, error) {
	value, err := scanPack(s.pool.QueryRow(ctx,
		"DELETE FROM reactor_resource_pack WHERE id = $1 RETURNING "+packColumns, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return value, err
}

func (s *postgresStore) ListPublishedByPlatform(ctx context.Context, platform string) ([]*resourcePack, error) {
	// 每个组件只返回最新一条已发布版本：客户端按组件比对，不需要看到历史版本。
	// 外层再按发布时间倒序，保持「第一条是最近发布」的既有消费习惯（component 为空的历史包同样适用）。
	rows, err := s.pool.Query(ctx, `
		SELECT `+packColumns+` FROM (
			SELECT DISTINCT ON (component) `+packColumns+`
			FROM reactor_resource_pack
			WHERE platform = $1 AND published = true
				AND stored_name IS NOT NULL AND sha256_hex IS NOT NULL
				AND size_bytes IS NOT NULL
			ORDER BY component, published_at DESC NULLS LAST, id DESC
		) AS latest
		ORDER BY published_at DESC NULLS LAST, id DESC`,
		platform,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]*resourcePack, 0)
	for rows.Next() {
		item, err := scanPack(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *postgresStore) FindByStoredName(ctx context.Context, storedName string) (*resourcePack, error) {
	value, err := scanPack(s.pool.QueryRow(ctx,
		"SELECT "+packColumns+" FROM reactor_resource_pack WHERE stored_name = $1 LIMIT 1",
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
