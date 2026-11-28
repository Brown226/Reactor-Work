package kb

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/httpapi"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"

	"github.com/go-chi/chi/v5"
)

func (s *Service) RegisterAgent(r chi.Router) {
	s.registerFileImports(r, false)
	s.registerPersonalGrants(r)
	s.registerConversations(r)
	if s.storage != nil {
		r.Get("/kb/{id}/avatar", func(w http.ResponseWriter, req *http.Request) { s.serveAvatar(w, req, false) })
	}
	r.Post("/kb/{id}/images/upload", func(w http.ResponseWriter, r *http.Request) { s.uploadContentImage(w, r, false) })

	r.Post("/kb/documents/restudy", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			KbID string   `json:"kb_id"`
			IDs  []string `json:"ids"`
		}
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		result, err := s.restudyDocuments(r.Context(), strings.TrimSpace(input.KbID), input.IDs, user.ID)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusAccepted, result)
	})

	// 文档级标签：与旧版 /v1/kb/datasets/:id/documents/:docId/tags 等价。
	r.Get("/kb/{id}/documents/tags", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		tags, err := s.ListDocumentTags(r.Context(), strings.TrimSpace(chi.URLParam(r, "id")), user.ID)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"tags": tags})
	})
	r.Put("/kb/{id}/documents/{documentId}/tags", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		var input DocumentTagsInput
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		tags, err := s.ReplaceDocumentTags(r.Context(), strings.TrimSpace(chi.URLParam(r, "id")),
			strings.TrimSpace(chi.URLParam(r, "documentId")), user.ID, input.Tags)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"tags": tags})
	})
	r.Post("/kb/{id}/documents/tags", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		var input DocumentTagsInput
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		tags, err := s.AddDocumentTags(r.Context(), strings.TrimSpace(chi.URLParam(r, "id")), input.IDs, user.ID, input.Tags)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"tags": tags, "updated": len(input.IDs)})
	})
	r.Post("/kb/{id}/documents/copy", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		var input struct {
			IDs             []string `json:"ids"`
			TargetKbID      string   `json:"target_kb_id"`
			TargetDatasetID string   `json:"targetDatasetId,omitempty"`
		}
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		target := strings.TrimSpace(input.TargetKbID)
		if target == "" {
			target = strings.TrimSpace(input.TargetDatasetID)
		}
		result, err := s.CopyDocuments(r.Context(), strings.TrimSpace(chi.URLParam(r, "id")), target, input.IDs, user.ID)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, result)
	})
	r.Get("/kb", func(w http.ResponseWriter, r *http.Request) {
		page, size, err := resource.PageParams(r)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		filter, err := resource.ParseCatalogFilter(r)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		payload, err := s.listKnowledgeBasePage(r.Context(), user.ID, filter, resource.QueryTagIDs(r), page, size)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		err = httpapi.CachedJSON(w, r, payload)
		if err != nil {
			resource.Fail(r.Context(), w, err)
		}
	})

	r.Get("/kb/tags", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		items, err := s.listAccessible(r.Context(), user.ID, resource.CatalogFilter{})
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		out := make([]resource.Object, 0, len(items))
		for _, item := range items {
			if item.Bool("enabled") {
				out = append(out, publicKB(item))
			}
		}
		err = httpapi.CachedJSON(w, r, map[string]any{"tags": resource.CollectTags(out)})
		if err != nil {
			resource.Fail(r.Context(), w, err)
		}
	})

	// 个人知识库存储用量：口径与旧版一致，只统计本人创建的知识库下文档体积。
	r.Get("/kb/storage", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		var usedBytes int64
		var documentCount int64
		err := s.store.Pool.QueryRow(r.Context(), `
			SELECT coalesce(sum(d.size_bytes),0)::bigint, count(*)::bigint
			FROM knowledge_base_documents d
			JOIN knowledge_bases k ON k.id = d.kb_id
			WHERE k.created_by_user_id = $1::uuid`, user.ID).Scan(&usedBytes, &documentCount)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
			"usedBytes": usedBytes, "documentCount": documentCount, "quotaBytes": nil,
		})
	})

	// 健康：如实标注向量能力，供旧知识库前端禁用不可用检索模式。
	r.Get("/kb/health", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		items, err := s.listAccessible(r.Context(), user.ID, resource.CatalogFilter{})
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		vectorReady := false
		embeddingModel := ""
		for _, item := range items {
			if embeddingReady(item) {
				vectorReady = true
			}
			if modelID := item.String("embedding_model_id"); modelID != "" && embeddingModel == "" {
				embeddingModel = modelID
			}
		}
		resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
			"vectorReady":            vectorReady,
			"embedderConfigured":     s.models != nil,
			"embeddingModel":         optionalValue(embeddingModel),
			"embeddingModelSource":   optionalValue(embeddingModel),
			"modes":                  map[string]bool{"lexical": true, "vector": vectorReady, "hybrid": true},
		})
	})

	// 我的库 / 团队库：旧版列表辅助端点，按所有权与共享关系拆分。
	r.Get("/kb/my-created", func(w http.ResponseWriter, r *http.Request) {
		s.serveOwnedKBs(w, r, true)
	})
	r.Get("/kb/team", func(w http.ResponseWriter, r *http.Request) {
		s.serveOwnedKBs(w, r, false)
	})

	r.Post("/kb", func(w http.ResponseWriter, r *http.Request) {
		input, avatar, err := parseKbForm(w, r)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		item, err := s.saveAvatar(r.Context(), user.ID, "", "", input, avatar, true)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		out := publicKBDetail(item, user.ID)
		resource.ETag(w, out)
		resource.JSON(r.Context(), w, http.StatusCreated, out)
	})

	r.Post("/kb/search", func(w http.ResponseWriter, r *http.Request) {
		var input SearchInput
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		response, err := s.SearchLearnedWithResponse(r.Context(), user.ID, input)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, response)
	})

	r.Get("/kb/{id}", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		item, err := s.GetAccessible(r.Context(), strings.TrimSpace(chi.URLParam(r, "id")), user.ID)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		out := publicKBDetail(item, user.ID)
		resource.ETag(w, out)
		resource.JSON(r.Context(), w, http.StatusOK, out)
	})

	r.Put("/kb/{id}", func(w http.ResponseWriter, r *http.Request) {
		input, avatar, err := parseKbForm(w, r)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		item, err := s.saveAvatar(r.Context(), user.ID, chi.URLParam(r, "id"), r.Header.Get("If-Match"), input, avatar, true)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		out := publicKBDetail(item, user.ID)
		resource.ETag(w, out)
		resource.JSON(r.Context(), w, http.StatusOK, out)
	})

	r.Delete("/kb/{id}", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		if err := s.DeleteUserKB(r.Context(), user.ID, chi.URLParam(r, "id"), r.Header.Get("If-Match")); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	r.Get("/kb/{id}/documents", func(w http.ResponseWriter, r *http.Request) {
		page, size, err := resource.PageParams(r)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		user, _ := identity.UserFromContext(r.Context())
		result, err := s.ListAccessibleDocuments(r.Context(), user.ID, chi.URLParam(r, "id"), DocumentListFilter{
			Query:      r.URL.Query().Get("q"),
			Status:     r.URL.Query().Get("status"),
			SourceType: r.URL.Query().Get("source_type"),
			Page:       page,
			PageSize:   size,
		})
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, result)
	})

	r.Post("/kb/{id}/documents/delete", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		var input DocumentOperationInput
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		result, err := s.operateDocuments(r.Context(), strings.TrimSpace(chi.URLParam(r, "id")), "delete", input, user.ID)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, result)
	})

	r.Post("/kb/{id}/documents/move", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		var input DocumentOperationInput
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		result, err := s.operateDocuments(r.Context(), strings.TrimSpace(chi.URLParam(r, "id")), "move", input, user.ID)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, result)
	})

	r.Post("/kb/{id}/documents", func(w http.ResponseWriter, r *http.Request) {
		var input DocumentInput
		if err := decodeDocumentRequest(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		input.KbID = strings.TrimSpace(chi.URLParam(r, "id"))
		user, _ := identity.UserFromContext(r.Context())
		item, err := s.CreateUserDocument(r.Context(), user.ID, input)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusAccepted, publicDocument(item))
	})

	r.Get("/kb/{id}/documents/{documentId}", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		item, err := s.GetAccessibleDocumentInKB(r.Context(), user.ID, chi.URLParam(r, "id"), chi.URLParam(r, "documentId"))
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, publicDocument(item))
	})

	r.Put("/kb/{id}/documents/{documentId}", func(w http.ResponseWriter, r *http.Request) {
		user, _ := identity.UserFromContext(r.Context())
		if _, err := s.GetAccessibleDocumentInKB(r.Context(), user.ID, chi.URLParam(r, "id"), chi.URLParam(r, "documentId")); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		var input DocumentInput
		if err := decodeDocumentRequest(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if match := r.Header.Get("If-Match"); match != "" {
			revision, err := strconv.ParseInt(strings.Trim(match, "\""), 10, 64)
			if err != nil || revision <= 0 {
				resource.Fail(r.Context(), w, resource.Invalid("文档版本无效"))
				return
			}
			input.ExpectedRevision = revision
		}
		item, err := s.UpdateUserDocument(r.Context(), user.ID, chi.URLParam(r, "documentId"), input)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusAccepted, publicDocument(item))
	})

}
