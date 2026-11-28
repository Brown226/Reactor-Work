package kb

import (
	"context"
	"errors"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/kb/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"

	"github.com/jackc/pgx/v5"
)

const (
	maxDocumentTags      = 20
	maxDocumentTagLength = 64
)

type DocumentTagsInput struct {
	IDs  []string `json:"ids,omitempty"`
	Tags []string `json:"tags"`
}

// normalizeDocumentTags 保持旧版语义：去空白、去空值、去重并限制数量与长度。
// 返回 nil 表示调用方未提供合法标签数组（区别于显式清空用的空切片）。
func normalizeDocumentTags(tags []string) ([]string, error) {
	if tags == nil {
		return nil, resource.Invalid("tags 必须为数组，清空标签请传空数组")
	}
	out := make([]string, 0, len(tags))
	seen := map[string]bool{}
	for _, tag := range tags {
		tag = strings.TrimSpace(tag)
		if tag == "" || seen[tag] {
			continue
		}
		if len([]rune(tag)) > maxDocumentTagLength {
			return nil, resource.Invalid("单个标签不能超过 64 个字符")
		}
		seen[tag] = true
		out = append(out, tag)
	}
	if len(out) > maxDocumentTags {
		return nil, resource.Invalid("单个文档最多 20 个标签")
	}
	return out, nil
}

// ReplaceDocumentTags 覆盖单个文档的标签。
func (s *Service) ReplaceDocumentTags(ctx context.Context, kbID, documentID, actor string, tags []string) ([]string, error) {
	normalized, err := normalizeDocumentTags(tags)
	if err != nil {
		return nil, err
	}
	return s.updateDocumentTags(ctx, kbID, []string{documentID}, actor, normalized, false)
}

// AddDocumentTags 给多个文档追加标签，已存在的标签不会重复。
func (s *Service) AddDocumentTags(ctx context.Context, kbID string, ids []string, actor string, tags []string) ([]string, error) {
	normalized, err := normalizeDocumentTags(tags)
	if err != nil {
		return nil, err
	}
	if len(normalized) == 0 {
		return nil, resource.Invalid("请至少提供一个标签")
	}
	ids, err = normalizeBatchIDs(ids)
	if err != nil {
		return nil, err
	}
	return s.updateDocumentTags(ctx, kbID, ids, actor, normalized, true)
}

func (s *Service) updateDocumentTags(ctx context.Context, kbID string, ids []string, actor string, tags []string, appendMode bool) ([]string, error) {
	tx, err := s.store.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer rollback(ctx, tx, strings.Join(ids, ","))
	queries := sqlc.New(tx)
	if _, err = queries.LockKbResource(ctx, kbID); err != nil {
		return nil, err
	}
	if err = requireContentWrite(ctx, tx, kbID, actor); err != nil {
		return nil, err
	}
	for _, id := range ids {
		current, err := lockDocument(ctx, queries, id)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && current.String("kb_id") != kbID) {
			return nil, resource.NotFound
		}
		if err != nil {
			return nil, err
		}
		if appendMode {
			merged := mergeDocumentTags(resource.Strings(current["tags"]), tags)
			_, err = tx.Exec(ctx, `UPDATE knowledge_base_documents SET tags=$2, updated_at=now() WHERE id=$1`, id, merged)
		} else {
			_, err = tx.Exec(ctx, `UPDATE knowledge_base_documents SET tags=$2, updated_at=now() WHERE id=$1`, id, tags)
		}
		if err != nil {
			return nil, err
		}
		if err = bumpDocumentVersion(ctx, tx, current); err != nil {
			return nil, err
		}
		if err = recordContentChange(ctx, tx, actor, kbID, id, "tags"); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	return tags, nil
}

// ListDocumentTags 返回库内出现过的文档标签，供筛选下拉使用。
func (s *Service) ListDocumentTags(ctx context.Context, kbID, actor string) ([]string, error) {
	if actor != "" {
		if _, err := s.accessibleKB(ctx, actor, kbID); err != nil {
			return nil, err
		}
	}
	rows, err := s.store.Pool.Query(ctx, `
		SELECT DISTINCT tag
		FROM knowledge_base_documents d, unnest(d.tags) AS tag
		WHERE d.kb_id = $1
		ORDER BY tag`, kbID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]string, 0, 8)
	for rows.Next() {
		var tag string
		if err = rows.Scan(&tag); err != nil {
			return nil, err
		}
		out = append(out, tag)
	}
	return out, rows.Err()
}

func mergeDocumentTags(existing, added []string) []string {
	out := make([]string, 0, len(existing)+len(added))
	seen := map[string]bool{}
	for _, tag := range append(append([]string{}, existing...), added...) {
		tag = strings.TrimSpace(tag)
		if tag == "" || seen[tag] {
			continue
		}
		seen[tag] = true
		out = append(out, tag)
	}
	if len(out) > maxDocumentTags {
		out = out[:maxDocumentTags]
	}
	return out
}
