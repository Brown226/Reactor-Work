package reactorterminology

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

var errDatabaseUnavailable = &resource.Error{
	Status:  http.StatusInternalServerError,
	Code:    "database_unavailable",
	Message: "数据库不可用",
}

func (s *Service) ready(w http.ResponseWriter, r *http.Request) bool {
	if s.pool == nil {
		resource.Fail(r.Context(), w, errDatabaseUnavailable)
		return false
	}
	return true
}

func (s *Service) list(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	params := parseListParams(r)
	items, total, err := s.listTerminology(r.Context(), params)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"items": items, "total": total, "page": params.Page, "pageSize": params.PageSize,
	})
}

func (s *Service) categories(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	items, err := s.listCategories(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"items": items, "defaults": terminologyCategories,
	})
}

func (s *Service) get(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.ready(w, r) {
		return
	}
	item, err := s.getTerminology(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if item == nil {
		resource.Fail(r.Context(), w, termNotFound())
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, item)
}

func (s *Service) create(w http.ResponseWriter, r *http.Request) {
	var input createInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	fields, err := input.fields()
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.ready(w, r) {
		return
	}
	item, err := s.createTerminology(r.Context(), fields, actorID(r.Context()))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, item)
}

func (s *Service) update(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input patchInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	patch, err := input.patch()
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.ready(w, r) {
		return
	}
	item, err := s.updateTerminology(r.Context(), id, patch)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if item == nil {
		resource.Fail(r.Context(), w, termNotFound())
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, item)
}

func (s *Service) delete(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.ready(w, r) {
		return
	}
	deleted, builtin, err := s.deleteTerminology(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if builtin {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusForbidden, Code: "terminology_builtin_readonly",
			Message: "内置术语不可删除（可改分类或别名）",
		})
		return
	}
	if !deleted {
		resource.Fail(r.Context(), w, termNotFound())
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"deleted": 1, "skippedBuiltin": 0})
}

func (s *Service) bulkDelete(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDs []int64 `json:"ids"`
	}
	if err := resource.Decode(w, r, &body); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	ids := positiveIDs(body.IDs)
	if len(ids) == 0 {
		resource.Fail(r.Context(), w, badRequest("ids_required", "ids 不能为空"))
		return
	}
	if !s.ready(w, r) {
		return
	}
	deleted, skipped, err := s.bulkDeleteTerminology(r.Context(), ids)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"deleted": deleted, "skippedBuiltin": skipped,
	})
}

func (s *Service) importJSON(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Items []createInput `json:"items"`
	}
	if err := decodeImport(w, r, &body); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	items := make([]termFields, 0, len(body.Items))
	invalid := 0
	for _, input := range body.Items {
		fields, err := input.fields()
		if err != nil {
			invalid++
			continue
		}
		items = append(items, fields)
	}
	if len(items) == 0 {
		resource.Fail(r.Context(), w, badRequest("items_required", "items 里没有可用条目"))
		return
	}
	if !s.ready(w, r) {
		return
	}
	inserted, err := s.importTerminology(r.Context(), items)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"received": len(items), "inserted": inserted,
		"skipped": int64(len(items)) - inserted, "invalid": invalid,
	})
}

func parseListParams(r *http.Request) listParams {
	query := r.URL.Query()
	return listParams{
		Page:      positiveInt(query.Get("page"), 1, 100_000),
		PageSize:  positiveInt(query.Get("pageSize"), 20, 200),
		Search:    query.Get("search"),
		Category:  query.Get("category"),
		SortField: query.Get("sortField"),
		SortOrder: query.Get("sortOrder"),
	}
}

func positiveInt(raw string, fallback, maxValue int) int {
	value, err := strconv.Atoi(raw)
	if err != nil || value <= 0 {
		return fallback
	}
	if value > maxValue {
		return maxValue
	}
	return value
}

func positiveIDs(values []int64) []int64 {
	result := make([]int64, 0, len(values))
	for _, value := range values {
		if value > 0 {
			result = append(result, value)
		}
	}
	return result
}

func pathID(r *http.Request) (int64, error) {
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil || id <= 0 {
		return 0, badRequest("invalid_id", "id 非法")
	}
	return id, nil
}

func actorID(ctx context.Context) *string {
	user, ok := identity.UserFromContext(ctx)
	if !ok {
		return nil
	}
	id := strings.TrimSpace(user.ID)
	if id == "" {
		return nil
	}
	return &id
}

func termNotFound() error {
	return &resource.Error{Status: http.StatusNotFound, Code: "terminology_not_found", Message: "术语不存在"}
}

func decodeImport(w http.ResponseWriter, r *http.Request, target any) error {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<20))
	if err := decoder.Decode(target); err != nil {
		return resource.InvalidCode("invalid_json", "请求格式无效")
	}
	if err := decoder.Decode(new(json.RawMessage)); !errors.Is(err, io.EOF) {
		return resource.InvalidCode("invalid_json", "请求只能包含一个 JSON 对象")
	}
	return nil
}
