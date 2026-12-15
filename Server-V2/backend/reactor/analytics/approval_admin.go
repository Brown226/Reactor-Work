package reactoranalytics

import (
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

type reviewInput struct {
	Note string `json:"note"`
}

func noteOf(w http.ResponseWriter, r *http.Request) (string, bool) {
	var input reviewInput
	if r.Body == nil || r.ContentLength == 0 {
		return "", true
	}
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return "", false
	}
	return strings.TrimSpace(input.Note), true
}

func (s *Service) submitDataset(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	dataset, err := s.loadDataset(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	fields, err := s.queryFields(r.Context(), dataset.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	metrics, err := s.queryMetrics(r.Context(), dataset.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if len(fields) == 0 {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_dataset", "数据集没有字段，不能提交审核"))
		return
	}
	if activeMetricCount(metrics) == 0 {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_dataset", "数据集没有启用的指标，不能提交审核"))
		return
	}
	user, _ := identity.UserFromContext(r.Context())
	if err := s.submitDatasetForReview(r.Context(), dataset.ID, user.ID); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	review, err := s.loadDatasetReview(r.Context(), dataset.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, review)
}

func (s *Service) approveDataset(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	note, ok := noteOf(w, r)
	if !ok {
		return
	}
	dataset, err := s.loadDataset(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	fields, err := s.queryFields(r.Context(), dataset.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	metrics, err := s.queryMetrics(r.Context(), dataset.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if len(fields) == 0 || activeMetricCount(metrics) == 0 {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_dataset", "数据集缺少字段或启用指标，不能发布"))
		return
	}
	user, _ := identity.UserFromContext(r.Context())
	version, err := s.publishDataset(r.Context(), dataset, fields, metrics, user.ID, note)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	review, err := s.loadDatasetReview(r.Context(), dataset.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"version": version, "review": review})
}

func (s *Service) rejectDataset(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	note, ok := noteOf(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "id")
	if _, err := s.loadDataset(r.Context(), id); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if err := s.rejectDatasetReview(r.Context(), id, note); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	review, err := s.loadDatasetReview(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, review)
}

func (s *Service) unpublishDataset(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	id := chi.URLParam(r, "id")
	if _, err := s.loadDataset(r.Context(), id); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if err := s.unpublishDatasetReview(r.Context(), id); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	review, err := s.loadDatasetReview(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, review)
}

func (s *Service) getDatasetReview(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	id := chi.URLParam(r, "id")
	if _, err := s.loadDataset(r.Context(), id); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	review, err := s.loadDatasetReview(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, review)
}

func (s *Service) listDatasetVersions(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	id := chi.URLParam(r, "id")
	if _, err := s.loadDataset(r.Context(), id); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	items, err := s.queryDatasetVersions(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items})
}

// datasetDrift 对比语义模型与数据源真实表结构，暴露字段漂移而不是等查询报错。
func (s *Service) datasetDrift(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	dataset, err := s.loadDataset(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	fields, err := s.queryFields(r.Context(), dataset.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	source, err := s.loadDataSource(r.Context(), dataset.DataSourceID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	password, err := s.openPassword(r.Context(), dataset.DataSourceID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	tables, err := loadSchema(r.Context(), source, password, dataset.Schema)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	report := DriftReport{
		DatasetID: dataset.ID, Table: dataset.Schema + "." + dataset.Table,
		CheckedAt:         time.Now(),
		MissingInDatabase: []DriftColumn{}, MissingInModel: []SchemaColumn{}, TypeMismatch: []DriftColumn{},
	}
	var table *SchemaTable
	for i := range tables {
		if tables[i].Name == dataset.Table {
			table = &tables[i]
			break
		}
	}
	report.TableExists = table != nil
	databaseColumns := map[string]SchemaColumn{}
	if table != nil {
		for _, column := range table.Columns {
			databaseColumns[column.Name] = column
		}
	}
	modelColumns := map[string]Field{}
	for _, field := range fields {
		modelColumns[field.Column] = field
		if column, ok := databaseColumns[field.Column]; !ok {
			report.MissingInDatabase = append(report.MissingInDatabase, DriftColumn{
				Column: field.Column, Label: field.Label, ModelType: field.DataType,
			})
		} else if field.DataType != "" && !strings.EqualFold(strings.TrimSpace(field.DataType), strings.TrimSpace(column.Type)) {
			report.TypeMismatch = append(report.TypeMismatch, DriftColumn{
				Column: field.Column, Label: field.Label, ModelType: field.DataType, DatabaseType: column.Type,
			})
		}
	}
	if table != nil {
		for _, column := range table.Columns {
			if _, ok := modelColumns[column.Name]; !ok {
				report.MissingInModel = append(report.MissingInModel, column)
			}
		}
	}
	sort.Slice(report.MissingInDatabase, func(i, j int) bool { return report.MissingInDatabase[i].Column < report.MissingInDatabase[j].Column })
	sort.Slice(report.TypeMismatch, func(i, j int) bool { return report.TypeMismatch[i].Column < report.TypeMismatch[j].Column })
	resource.JSON(r.Context(), w, http.StatusOK, report)
}

func activeMetricCount(metrics []Metric) int {
	count := 0
	for _, metric := range metrics {
		if metric.Status == "" || metric.Status == "active" {
			count++
		}
	}
	return count
}
