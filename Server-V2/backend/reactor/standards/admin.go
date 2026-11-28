package reactorstandards

import (
	"encoding/csv"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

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
	items, total, err := s.listStandards(r.Context(), params)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"items": items, "total": total, "page": params.Page, "pageSize": params.PageSize,
	})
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
	item, err := s.createStandard(r.Context(), fields)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, item)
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
	item, err := s.getStandard(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if item == nil {
		resource.Fail(r.Context(), w, &resource.Error{Status: http.StatusNotFound, Code: "standard_not_found", Message: "标准不存在"})
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, item)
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
	item, err := s.updateStandard(r.Context(), id, patch)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if item == nil {
		resource.Fail(r.Context(), w, &resource.Error{Status: http.StatusNotFound, Code: "standard_not_found", Message: "标准不存在"})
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
	deleted, err := s.deleteStandard(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !deleted {
		resource.Fail(r.Context(), w, &resource.Error{Status: http.StatusNotFound, Code: "standard_not_found", Message: "标准不存在"})
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"deleted": 1})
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
	deleted, err := s.deleteStandards(r.Context(), ids)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"deleted": deleted})
}

func (s *Service) clear(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	cleared, err := s.clearStandards(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"cleared": cleared})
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
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items})
}

func (s *Service) importJSON(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Items []createInput `json:"items"`
	}
	if err := decodeImport(w, r, &body); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	items := make([]standardFields, 0, len(body.Items))
	invalid := 0
	for _, input := range body.Items {
		fields, err := input.importFields()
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
	inserted, err := s.importStandards(r.Context(), items)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"received": len(items), "inserted": inserted,
		"skipped": int64(len(items)) - inserted, "invalid": invalid,
	})
}

func (s *Service) exportCSV(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	params := parseListParams(r)
	rows, truncated, err := s.listForExport(r.Context(), params, 50_000)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="standards-export.csv"`)
	if truncated {
		w.Header().Set("X-Standards-Truncated", "true")
	}
	w.WriteHeader(http.StatusOK)
	if _, err := w.Write([]byte{0xEF, 0xBB, 0xBF}); err != nil {
		return
	}
	writer := csv.NewWriter(w)
	_ = writer.Write([]string{"标准编号", "标准名称", "状态", "分类", "发布日期", "实施日期", "废止日期", "替换信息"})
	for _, row := range rows {
		_ = writer.Write([]string{
			row.StandardNo,
			row.StandardName,
			statusLabel(row.Status),
			textValue(row.Category),
			textValue(row.PublishDate),
			textValue(row.ImplementDate),
			textValue(row.AbolishDate),
			textValue(row.ReplaceInfo),
		})
	}
	writer.Flush()
}

func parseListParams(r *http.Request) listParams {
	query := r.URL.Query()
	status := strings.TrimSpace(query.Get("status"))
	if _, ok := validStandardStatuses[status]; !ok {
		status = ""
	}
	return listParams{
		Page:      positiveInt(query.Get("page"), 1, 100_000),
		PageSize:  positiveInt(query.Get("pageSize"), 20, 200),
		Search:    query.Get("search"),
		Status:    status,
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

func textValue(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func statusLabel(status string) string {
	switch status {
	case "current":
		return "现行"
	case "upcoming":
		return "即将实施"
	case "abolished":
		return "已废止"
	default:
		return "未标注"
	}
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

func (s *Service) template(w http.ResponseWriter, r *http.Request) {
	data, err := buildTemplateWorkbook()
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	writeExcel(w, "standards-template.xlsx", data)
}

func (s *Service) exportXLSX(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	params := parseListParams(r)
	rows, truncated, err := s.listForExport(r.Context(), params, 50_000)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	data, err := buildExportWorkbook(rows)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if truncated {
		w.Header().Set("X-Standards-Truncated", "true")
	}
	writeExcel(w, "standards-export.xlsx", data)
}

func (s *Service) importExcel(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		resource.Fail(r.Context(), w, badRequest("invalid_form", "请使用 multipart/form-data 上传 file"))
		return
	}
	file, _, err := r.FormFile("file")
	if err != nil {
		resource.Fail(r.Context(), w, badRequest("file_required", "file 不能为空"))
		return
	}
	defer func() { _ = file.Close() }()
	data, err := io.ReadAll(io.LimitReader(file, 32<<20+1))
	if err != nil {
		resource.Fail(r.Context(), w, badRequest("file_read_failed", "读取 Excel 失败"))
		return
	}
	if len(data) > 32<<20 {
		resource.Fail(r.Context(), w, badRequest("file_too_large", "Excel 不能超过 32MB"))
		return
	}
	items, invalid, err := parseStandardsWorkbook(data)
	if err != nil {
		resource.Fail(r.Context(), w, badRequest("invalid_excel", err.Error()))
		return
	}
	if len(items) == 0 {
		resource.Fail(r.Context(), w, badRequest("items_required", "Excel 里没有可用条目"))
		return
	}
	inserted, err := s.importStandards(r.Context(), items)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"inserted": inserted, "skipped": len(items) - int(inserted), "invalid": invalid,
	})
}

func writeExcel(w http.ResponseWriter, name string, data []byte) {
	w.Header().Set("Content-Type", excelMIME())
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}
