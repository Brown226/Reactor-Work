package reactorpluginmarket

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	errPluginExists   = errors.New("同名同版本的插件已存在")
	errPluginNotFound = errors.New("插件不存在")
	// errPluginRevision 表示 If-Match 与库内版本不一致（乐观锁冲突）。
	errPluginRevision = errors.New("插件已被其他操作修改，请刷新后重试")
)

// createPluginFields 是上传时写入的字段。
type createPluginFields struct {
	Name            string
	Version         string
	Description     string
	DisplayName     string
	Category        string
	Author          string
	IconS3Key       string
	IconContentType string
	IconSize        int64
	Keywords        []string
	PackageS3Key    string
	PackageFileName string
	PackageSize     int64
	PackageSHA256   string
	Published       bool
	SortWeight      int
	CreatedBy       string
}

// pluginPatch 是编辑时允许改的字段；nil 表示不改。
type pluginPatch struct {
	Description *string
	DisplayName *string
	Category    *string
	Author      *string
	Keywords    *[]string
	Published   *bool
	SortWeight  *int
	// 替换插件包：四者必须同时出现。
	PackageS3Key    *string
	PackageFileName *string
	PackageSize     *int64
	PackageSHA256   *string
	// 设置/清除图标：三者必须同时出现（清除时都是空/0）。
	IconS3Key       *string
	IconContentType *string
	IconSize        *int64
}

// listFilter 是管理台列表的筛选条件。
type listFilter struct {
	Page      int
	PageSize  int
	Search    string
	Published *bool
	// TagID 非空时只返回挂了这个标签的插件。
	TagID string
}

type store interface {
	Create(context.Context, createPluginFields) (*plugin, error)
	List(context.Context, listFilter) ([]*plugin, int64, error)
	Get(context.Context, string) (*plugin, error)
	Update(context.Context, string, int64, pluginPatch) (*plugin, error)
	Delete(context.Context, string, int64) error
	FindPublished(context.Context, string, string) (*plugin, error)
	ListPublished(context.Context) ([]*plugin, error)
	IncrementDownload(context.Context, string) error
	Tags(context.Context, string) ([]resource.Object, error)
	TagsFor(context.Context, []string) (map[string][]resource.Object, error)
	SaveTags(context.Context, string, string, any) error
}

type postgresStore struct {
	pool *pgxpool.Pool
}

// pluginColumns 与 scanPlugin 的扫描顺序一一对应。
const pluginColumns = `id, name, version, description, display_name, category, author,
	icon_s3_key, icon_content_type, icon_size_bytes,
	keywords, package_s3_key, package_file_name, package_size_bytes, package_sha256,
	published, sort_weight, download_count, revision, created_at, updated_at`

func scanPlugin(row pgx.Row) (*plugin, error) {
	var value plugin
	if err := row.Scan(
		&value.ID,
		&value.Name,
		&value.Version,
		&value.Description,
		&value.DisplayName,
		&value.Category,
		&value.Author,
		&value.IconS3Key,
		&value.IconContentType,
		&value.IconSize,
		&value.Keywords,
		&value.PackageS3Key,
		&value.PackageFileName,
		&value.PackageSize,
		&value.PackageSHA256,
		&value.Published,
		&value.SortWeight,
		&value.DownloadCount,
		&value.Revision,
		&value.CreatedAt,
		&value.UpdatedAt,
	); err != nil {
		return nil, err
	}
	return &value, nil
}

func (s *postgresStore) Create(ctx context.Context, in createPluginFields) (*plugin, error) {
	row := s.pool.QueryRow(ctx, `INSERT INTO plugin_marketplace (
			name, version, description, display_name, category, author,
			icon_s3_key, icon_content_type, icon_size_bytes, keywords,
			package_s3_key, package_file_name, package_size_bytes, package_sha256,
			published, sort_weight, created_by)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
		RETURNING `+pluginColumns,
		in.Name, in.Version, in.Description, in.DisplayName, in.Category, in.Author,
		in.IconS3Key, in.IconContentType, in.IconSize, keywordArray(in.Keywords),
		in.PackageS3Key, in.PackageFileName, in.PackageSize,
		in.PackageSHA256, in.Published, in.SortWeight, nullableUUID(in.CreatedBy))
	value, err := scanPlugin(row)
	if err != nil {
		// 唯一约束冲突是用户可修复的输入问题，不该报 500。
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return nil, errPluginExists
		}
		return nil, err
	}
	return value, nil
}

func (s *postgresStore) List(ctx context.Context, filter listFilter) ([]*plugin, int64, error) {
	// 搜索与发布态过滤共用一个参数化条件，避免拼接 SQL 片段。
	conditions := []string{"deleted_at IS NULL"}
	args := []any{}
	if filter.Search != "" {
		args = append(args, "%"+strings.ToLower(filter.Search)+"%")
		conditions = append(conditions, fmt.Sprintf(
			"(lower(name) LIKE $%d OR lower(description) LIKE $%d OR lower(display_name) LIKE $%d)",
			len(args), len(args), len(args)))
	}
	if filter.Published != nil {
		args = append(args, *filter.Published)
		conditions = append(conditions, fmt.Sprintf("published = $%d", len(args)))
	}
	// 标签筛选走 EXISTS 子查询：插件与标签是多对多，JOIN 会让分页计数重复。
	if filter.TagID != "" {
		args = append(args, filter.TagID)
		conditions = append(conditions, fmt.Sprintf(`EXISTS (
			SELECT 1 FROM resource_tags rt
			WHERE rt.resource_type = 'plugin'
			  AND rt.resource_id = plugin_marketplace.id
			  AND rt.tag_id::text = $%d)`, len(args)))
	}
	where := strings.Join(conditions, " AND ")

	var total int64
	if err := s.pool.QueryRow(ctx,
		"SELECT count(*) FROM plugin_marketplace WHERE "+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}

	offset := (filter.Page - 1) * filter.PageSize
	args = append(args, filter.PageSize, offset)
	rows, err := s.pool.Query(ctx,
		fmt.Sprintf(`SELECT %s FROM plugin_marketplace WHERE %s
			ORDER BY sort_weight DESC, lower(name), created_at DESC
			LIMIT $%d OFFSET $%d`, pluginColumns, where, len(args)-1, len(args)),
		args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]*plugin, 0, filter.PageSize)
	for rows.Next() {
		value, err := scanPlugin(rows)
		if err != nil {
			return nil, 0, err
		}
		items = append(items, value)
	}
	return items, total, rows.Err()
}

func (s *postgresStore) Get(ctx context.Context, id string) (*plugin, error) {
	value, err := scanPlugin(s.pool.QueryRow(ctx,
		"SELECT "+pluginColumns+" FROM plugin_marketplace WHERE id = $1 AND deleted_at IS NULL", id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errPluginNotFound
	}
	return value, err
}

func (s *postgresStore) Update(ctx context.Context, id string, revision int64, patch pluginPatch) (*plugin, error) {
	assignments := []string{}
	args := []any{}
	set := func(column string, value any) {
		args = append(args, value)
		assignments = append(assignments, fmt.Sprintf("%s = $%d", column, len(args)))
	}
	if patch.Description != nil {
		set("description", *patch.Description)
	}
	if patch.DisplayName != nil {
		set("display_name", *patch.DisplayName)
	}
	if patch.Category != nil {
		set("category", *patch.Category)
	}
	if patch.Author != nil {
		set("author", *patch.Author)
	}
	if patch.Keywords != nil {
		set("keywords", keywordArray(*patch.Keywords))
	}
	if patch.Published != nil {
		set("published", *patch.Published)
	}
	if patch.SortWeight != nil {
		set("sort_weight", *patch.SortWeight)
	}
	if patch.PackageS3Key != nil && patch.PackageFileName != nil && patch.PackageSize != nil && patch.PackageSHA256 != nil {
		set("package_s3_key", *patch.PackageS3Key)
		set("package_file_name", *patch.PackageFileName)
		set("package_size_bytes", *patch.PackageSize)
		set("package_sha256", *patch.PackageSHA256)
	}
	if patch.IconS3Key != nil && patch.IconContentType != nil && patch.IconSize != nil {
		set("icon_s3_key", *patch.IconS3Key)
		set("icon_content_type", *patch.IconContentType)
		set("icon_size_bytes", *patch.IconSize)
	}
	if len(assignments) == 0 {
		// 无字段变更：仍然做一次存在性+版本校验，返回当前行，避免管理台误判成功。
		current, err := s.Get(ctx, id)
		if err != nil {
			return nil, err
		}
		if revision != 0 && current.Revision != revision {
			return nil, errPluginRevision
		}
		return current, nil
	}
	// 任何写入都推进 revision，管理台据此做下一次 If-Match。
	assignments = append(assignments, "revision = revision + 1", "updated_at = now()")
	args = append(args, id)
	idPlaceholder := len(args)
	args = append(args, revision)
	revisionPlaceholder := len(args)
	query := fmt.Sprintf(`UPDATE plugin_marketplace SET %s
		WHERE id = $%d AND deleted_at IS NULL AND ($%d = 0 OR revision = $%d)
		RETURNING %s`,
		strings.Join(assignments, ", "), idPlaceholder, revisionPlaceholder, revisionPlaceholder, pluginColumns)
	value, err := scanPlugin(s.pool.QueryRow(ctx, query, args...))
	if errors.Is(err, pgx.ErrNoRows) {
		// 区分"不存在"与"版本冲突"，管理台据此决定提示刷新还是提示已被删。
		if _, getErr := s.Get(ctx, id); getErr != nil {
			return nil, getErr
		}
		return nil, errPluginRevision
	}
	return value, err
}

func (s *postgresStore) Delete(ctx context.Context, id string, revision int64) error {
	args := []any{id}
	query := `UPDATE plugin_marketplace
		SET deleted_at = now(), updated_at = now(), revision = revision + 1
		WHERE id = $1 AND deleted_at IS NULL`
	if revision != 0 {
		args = append(args, revision)
		query += ` AND revision = $2`
	}
	tag, err := s.pool.Exec(ctx, query, args...)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		if _, getErr := s.Get(ctx, id); getErr != nil {
			return getErr
		}
		return errPluginRevision
	}
	return nil
}

func (s *postgresStore) FindPublished(ctx context.Context, name, version string) (*plugin, error) {
	value, err := scanPlugin(s.pool.QueryRow(ctx,
		"SELECT "+pluginColumns+` FROM plugin_marketplace
		 WHERE name = $1 AND version = $2 AND published AND deleted_at IS NULL`, name, version))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errPluginNotFound
	}
	return value, err
}

func (s *postgresStore) ListPublished(ctx context.Context) ([]*plugin, error) {
	rows, err := s.pool.Query(ctx,
		"SELECT "+pluginColumns+` FROM plugin_marketplace
		 WHERE published AND deleted_at IS NULL
		 ORDER BY sort_weight DESC, lower(name), version`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]*plugin, 0, 16)
	for rows.Next() {
		value, err := scanPlugin(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, value)
	}
	return items, rows.Err()
}

func (s *postgresStore) IncrementDownload(ctx context.Context, id string) error {
	// 下载计数不推进 revision：它不是编辑，不该让管理台的 If-Match 失效。
	_, err := s.pool.Exec(ctx,
		"UPDATE plugin_marketplace SET download_count = download_count + 1 WHERE id = $1", id)
	return err
}

// Tags 读取插件挂的标签；插件标签只属于 plugin 分组。
func (s *postgresStore) Tags(ctx context.Context, id string) ([]resource.Object, error) {
	return resource.Tags(ctx, s.pool, "plugin", id)
}

// TagsFor 批量读取多个插件的标签，供列表页一次取回，避免逐行查询。
func (s *postgresStore) TagsFor(ctx context.Context, ids []string) (map[string][]resource.Object, error) {
	out := map[string][]resource.Object{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.pool.Query(ctx, `
		SELECT rt.resource_id, jsonb_build_object('id', t.id, 'name', t.name, 'kind', t.kind)
		FROM resource_tags rt
		JOIN tags t ON t.id = rt.tag_id
		WHERE rt.resource_type = 'plugin'
		  AND rt.resource_id::text = ANY ($1)
		  AND t.deleted_at IS NULL
		ORDER BY lower(t.name), t.id`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var raw []byte
		if err := rows.Scan(&id, &raw); err != nil {
			return nil, err
		}
		object, err := resource.DecodeObject(raw, nil)
		if err != nil {
			return nil, err
		}
		out[id] = append(out[id], object)
	}
	return out, rows.Err()
}

// SaveTags 覆盖插件的标签关联，语义与资源标签保存一致。
func (s *postgresStore) SaveTags(ctx context.Context, id, actor string, raw any) error {
	return resource.SaveTags(ctx, s.pool, "plugin", id, actor, raw)
}

// keywordArray 把 nil 切片转成空数组，避免 pgx 把 nil 当成 NULL 写进 NOT NULL 列。
func keywordArray(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}

// nullableUUID 把空串转成 nil，让 created_by 落 NULL 而不是非法 UUID。
func nullableUUID(value string) any {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil
	}
	return value
}
