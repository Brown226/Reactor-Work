package kb

import (
	"context"
	"errors"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/kb/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"

	"github.com/jackc/pgx/v5"
)

// CopyDocuments 把文档（含文件夹子树）复制到另一个知识库。
// 复制件保留标题、正文、文件元数据与标签，但重新排队学习，避免复用源库向量。
// 跨库复制要求对源库和目标库都有写权限，与旧版 batch-copy 语义一致。
func (s *Service) CopyDocuments(ctx context.Context, sourceKB, targetKB string, ids []string, actor string) (BatchDocumentResult, error) {
	sourceKB = strings.TrimSpace(sourceKB)
	targetKB = strings.TrimSpace(targetKB)
	if sourceKB == "" || targetKB == "" {
		return BatchDocumentResult{}, resource.Invalid("源知识库和目标知识库不能为空")
	}
	if sourceKB == targetKB {
		return BatchDocumentResult{}, resource.Invalid("目标知识库不能与源知识库相同")
	}
	ids, err := normalizeBatchIDs(ids)
	if err != nil {
		return BatchDocumentResult{}, err
	}
	tx, err := s.store.Pool.Begin(ctx)
	if err != nil {
		return BatchDocumentResult{}, err
	}
	defer rollback(ctx, tx, strings.Join(ids, ","))
	queries := sqlc.New(tx)
	for _, kbID := range []string{sourceKB, targetKB} {
		if _, err = queries.LockKbResource(ctx, kbID); err != nil {
			return BatchDocumentResult{}, err
		}
		if err = requireContentWrite(ctx, tx, kbID, actor); err != nil {
			return BatchDocumentResult{}, err
		}
	}
	binding, err := queries.GetKbEmbedding(ctx, targetKB)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return BatchDocumentResult{}, resource.NotFound
		}
		return BatchDocumentResult{}, err
	}
	sourceNodes, err := resource.DecodeObjects(queries.ListKbDocuments(ctx, sourceKB))
	if err != nil {
		return BatchDocumentResult{}, err
	}
	byID := make(map[string]resource.Object, len(sourceNodes))
	children := map[string][]resource.Object{}
	for _, node := range sourceNodes {
		byID[node.String("id")] = node
		children[node.String("parent_id")] = append(children[node.String("parent_id")], node)
	}
	result := BatchDocumentResult{Succeeded: []string{}, Failed: []BatchDocumentFailure{}}
	targetModel, targetDimension := embeddingBindingTarget(binding.EmbeddingModelID, binding.EmbeddingDimension)
	var copyNode func(node resource.Object, parentID *string) error
	copyNode = func(node resource.Object, parentID *string) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		position, err := queries.NextKbDocumentPosition(ctx, sqlc.NextKbDocumentPositionParams{KbID: targetKB, ParentID: parentID})
		if err != nil {
			return err
		}
		nodeType := node.String("node_type")
		id := resource.ID()
		status := "pending"
		if nodeType == "folder" {
			status = "learned"
		}
		var storageKey *string
		if node.String("storage_key") != "" {
			key := node.String("storage_key")
			storageKey = &key
		}
		if err = queries.CreateKbDocument(ctx, sqlc.CreateKbDocumentParams{
			ID:              id,
			FileType:        optionalString(node.String("file_type")),
			StorageKey:      storageKey,
			KbID:            targetKB,
			Title:           node.String("title"),
			SourceType:      node.String("source_type"),
			Content:         node.String("content"),
			FileName:        optionalString(node.String("file_name")),
			MimeType:        optionalString(node.String("mime_type")),
			SizeBytes:       objectInt64(node["size_bytes"]),
			Status:          status,
			CreatedByUserID: actor,
			ParentID:        parentID,
			NodeType:        nodeType,
			Position:        position,
		}); err != nil {
			return err
		}
		tags := resource.Strings(node["tags"])
		if len(tags) > 0 {
			if _, err = tx.Exec(ctx, `UPDATE knowledge_base_documents SET tags=$2 WHERE id=$1`, id, tags); err != nil {
				return err
			}
		}
		if nodeType != "folder" {
			revision, err := queries.GetKbDocumentRevision(ctx, id)
			if err != nil {
				return err
			}
			if err = createKbDocumentJob(ctx, queries, targetKB, id, OperationLearn, revision, targetModel, targetDimension); err != nil {
				return err
			}
		}
		if err = recordContentChange(ctx, tx, actor, targetKB, id, "copy"); err != nil {
			return err
		}
		result.Succeeded = append(result.Succeeded, id)
		childParent := id
		for _, child := range children[node.String("id")] {
			if err = copyNode(child, &childParent); err != nil {
				return err
			}
		}
		return nil
	}
	for _, id := range ids {
		node, ok := byID[id]
		if !ok || node.String("kb_id") != sourceKB {
			result.Failed = append(result.Failed, BatchDocumentFailure{ID: id, Reason: "内容不存在"})
			continue
		}
		if err = copyNode(node, nil); err != nil {
			return BatchDocumentResult{}, err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return BatchDocumentResult{}, err
	}
	return result, nil
}
