package reactoranalytics

import (
	"errors"
	"net/http"
	"regexp"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

var metricNamePattern = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,63}$`)

var metricAggregations = map[string]bool{
	"sum": true, "avg": true, "min": true, "max": true, "count": true, "count_distinct": true,
}

func (s *Service) listDatasets(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	dataSourceID := strings.TrimSpace(r.URL.Query().Get("dataSourceId"))
	if dataSourceID == "" {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_data_source", "请选择数据源"))
		return
	}
	items, err := s.queryDatasets(r.Context(), dataSourceID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items})
}

// createDataset 从物理表一键起草数据集和字段角色，建模人只需再确认口径。
func (s *Service) createDataset(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	var input datasetInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if err := input.normalize(); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	dataSource, err := s.loadDataSource(r.Context(), input.DataSourceID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if input.Schema == "" {
		if dataSourceKind(dataSource) == kindMySQL {
			input.Schema = dataSource.Database
		} else {
			input.Schema = "public"
		}
	}
	password, err := s.openPassword(r.Context(), input.DataSourceID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	tables, err := loadSchema(r.Context(), dataSource, password, input.Schema)
	if err != nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "schema_failed", Message: "读取表结构失败：" + truncate(err.Error(), 300),
		})
		return
	}
	var table *SchemaTable
	for i := range tables {
		if tables[i].Name == input.Table {
			table = &tables[i]
			break
		}
	}
	if table == nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("table_not_found", "数据源里没有这张表："+input.Table))
		return
	}

	ref := input.Schema + "." + input.Table
	if _, err := s.findDataset(r.Context(), input.DataSourceID, ref); err == nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("dataset_exists", "这张表已经建过数据集"))
		return
	} else if !errors.Is(err, pgx.ErrNoRows) {
		resource.Fail(r.Context(), w, err)
		return
	}

	label := input.Label
	if label == "" {
		label = input.Table
	}
	item := &Dataset{
		DataSourceID: input.DataSourceID,
		Schema:       input.Schema,
		Table:        input.Table,
		Label:        label,
		Description:  input.Description,
	}
	fields := make([]Field, 0, len(table.Columns))
	for i, column := range table.Columns {
		role := inferRole(column.Name, column.Type)
		if role == "time" && item.TimeField == "" {
			item.TimeField = column.Name
			item.Grain = "day"
		}
		fields = append(fields, Field{
			Column:   column.Name,
			Label:    column.Name,
			Role:     role,
			DataType: column.Type,
			Ordinal:  i,
		})
	}
	tx, err := s.pool.Begin(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	defer func() { _ = tx.Rollback(r.Context()) }()
	if err := insertDatasetWith(r.Context(), tx, item); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	for i := range fields {
		fields[i].DatasetID = item.ID
	}
	if err := insertFieldsWith(r.Context(), tx, fields); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	// 修复：数据集与字段必须同事务提交，避免字段写入失败留下没有字段的孤儿数据集。
	if err := tx.Commit(r.Context()); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, map[string]any{"dataset": item, "fields": fields})
}

func (s *Service) getDataset(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	id := chi.URLParam(r, "id")
	item, err := s.loadDataset(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	fields, err := s.queryFields(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	metrics, err := s.queryMetrics(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"dataset": item, "fields": fields, "metrics": metrics,
	})
}

func (s *Service) updateDataset(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	id := chi.URLParam(r, "id")
	item, err := s.loadDataset(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var patch datasetPatch
	if err := resource.Decode(w, r, &patch); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if patch.Label != nil {
		item.Label = strings.TrimSpace(*patch.Label)
		if item.Label == "" {
			resource.Fail(r.Context(), w, resource.InvalidCode("invalid_label", "数据集名称不能为空"))
			return
		}
	}
	if patch.Description != nil {
		item.Description = strings.TrimSpace(*patch.Description)
	}
	if patch.Grain != nil {
		grain := strings.ToLower(strings.TrimSpace(*patch.Grain))
		if grain != "" && !planGrains[grain] {
			resource.Fail(r.Context(), w, resource.InvalidCode("invalid_grain", "时间粒度只能是 day/week/month/quarter/year"))
			return
		}
		item.Grain = grain
	}
	if patch.TimeField != nil {
		item.TimeField = strings.TrimSpace(*patch.TimeField)
	}
	if patch.Status != nil {
		status := strings.ToLower(strings.TrimSpace(*patch.Status))
		if status != "draft" {
			resource.Fail(r.Context(), w, resource.InvalidCode("invalid_status", "发布状态只能走提交审核/通过发布流程"))
			return
		}
		item.Status = status
	}
	if item.TimeField != "" {
		fields, err := s.queryFields(r.Context(), id)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		found := false
		for _, f := range fields {
			if f.Column == item.TimeField {
				found = f.Role == "time"
				break
			}
		}
		if !found {
			resource.Fail(r.Context(), w, resource.InvalidCode("invalid_time_field", "时间字段必须是字段列表里的 time 角色列"))
			return
		}
	}
	if err := s.saveDataset(r.Context(), item); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, item)
}

func (s *Service) deleteDataset(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	if err := s.removeDataset(r.Context(), chi.URLParam(r, "id")); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) listFields(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	items, err := s.queryFields(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items})
}

// updateField 只让人改角色、名称、单位，物理列名和类型保持只读。
func (s *Service) updateField(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	item, err := s.loadField(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var patch fieldPatch
	if err := resource.Decode(w, r, &patch); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if patch.Label != nil {
		item.Label = strings.TrimSpace(*patch.Label)
		if item.Label == "" {
			item.Label = item.Column
		}
	}
	if patch.Role != nil {
		role := strings.ToLower(strings.TrimSpace(*patch.Role))
		if !roleNames[role] {
			resource.Fail(r.Context(), w, resource.InvalidCode("invalid_role", "角色只能是 dimension/identifier/fact/time/filter"))
			return
		}
		item.Role = role
	}
	if patch.Unit != nil {
		item.Unit = strings.TrimSpace(*patch.Unit)
	}
	if patch.Description != nil {
		item.Description = strings.TrimSpace(*patch.Description)
	}
	if err := s.saveField(r.Context(), item); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, item)
}

func (s *Service) listMetrics(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	items, err := s.queryMetrics(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items})
}

func (s *Service) createMetric(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	datasetID := chi.URLParam(r, "id")
	if _, err := s.loadDataset(r.Context(), datasetID); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input metricInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if err := input.normalize(); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	item := &Metric{
		DatasetID:   datasetID,
		Name:        input.Name,
		Label:       input.Label,
		Expression:  input.Expression,
		Aggregation: input.Aggregation,
		Unit:        input.Unit,
		Description: input.Description,
		Status:      input.Status,
	}
	if err := s.insertMetric(r.Context(), item); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, item)
}

func (s *Service) updateMetric(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	item, err := s.loadMetric(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input metricInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	input.applyDefaults(*item)
	if err := input.normalize(); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	item.Name = input.Name
	item.Label = input.Label
	item.Expression = input.Expression
	item.Aggregation = input.Aggregation
	item.Unit = input.Unit
	item.Description = input.Description
	item.Status = input.Status
	if err := s.saveMetric(r.Context(), item); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, item)
}

func (s *Service) deleteMetric(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	if err := s.removeMetric(r.Context(), chi.URLParam(r, "id")); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// planQuery 是管理面的问数试跑入口：允许管理员用草稿数据集预览。
func (s *Service) planQuery(w http.ResponseWriter, r *http.Request) {
	s.planQueryMode(w, r, false)
}

// agentPlanQuery 是对话侧入口：只允许已发布数据集，避免草稿被直接执行。
func (s *Service) agentPlanQuery(w http.ResponseWriter, r *http.Request) {
	s.planQueryMode(w, r, true)
}

func (s *Service) planQueryMode(w http.ResponseWriter, r *http.Request, publishedOnly bool) {
	if !s.ready(w, r) {
		return
	}
	var input planInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	input.DatasetID = strings.TrimSpace(input.DatasetID)
	if input.DatasetID == "" {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_dataset", "请选择数据集"))
		return
	}
	if publishedOnly {
		dataset, err := s.loadDataset(r.Context(), input.DatasetID)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if dataset.Status != "published" {
			resource.Fail(r.Context(), w, resource.InvalidCode("dataset_draft", "数据集尚未发布，不能执行查询"))
			return
		}
	}
	user, _ := identity.UserFromContext(r.Context())
	outcome, err := s.runSemanticPlan(r.Context(), user, input.DatasetID, input.DataSourceID, input.Question, input.Plan)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, outcome.payload())
}

func (in *datasetInput) normalize() error {
	in.DataSourceID = strings.TrimSpace(in.DataSourceID)
	in.Schema = strings.TrimSpace(in.Schema)
	in.Table = strings.TrimSpace(in.Table)
	in.Label = strings.TrimSpace(in.Label)
	in.Description = strings.TrimSpace(in.Description)
	if in.DataSourceID == "" {
		return resource.InvalidCode("invalid_data_source", "请选择数据源")
	}
	if in.Table == "" {
		return resource.InvalidCode("invalid_table", "请选择物理表")
	}
	return nil
}

func (in *metricInput) normalize() error {
	in.Name = strings.TrimSpace(in.Name)
	in.Label = strings.TrimSpace(in.Label)
	in.Expression = strings.TrimSpace(in.Expression)
	in.Aggregation = strings.ToLower(strings.TrimSpace(in.Aggregation))
	in.Unit = strings.TrimSpace(in.Unit)
	in.Description = strings.TrimSpace(in.Description)
	in.Status = strings.ToLower(strings.TrimSpace(in.Status))
	if !metricNamePattern.MatchString(in.Name) {
		return resource.InvalidCode("invalid_metric_name", "指标名只能用字母、数字、下划线，且以字母或下划线开头")
	}
	if in.Label == "" {
		in.Label = in.Name
	}
	if in.Expression == "" {
		return resource.InvalidCode("invalid_expression", "指标表达式不能为空")
	}
	if in.Aggregation == "" {
		in.Aggregation = "sum"
	}
	if !metricAggregations[in.Aggregation] {
		return resource.InvalidCode("invalid_aggregation", "聚合方式只能是 sum/avg/min/max/count/count_distinct")
	}
	if in.Status == "" {
		in.Status = "active"
	}
	if in.Status != "active" && in.Status != "disabled" {
		return resource.InvalidCode("invalid_status", "状态只能是 active 或 disabled")
	}
	return nil
}

func (in *metricInput) applyDefaults(existing Metric) {
	if in.Name == "" {
		in.Name = existing.Name
	}
	if in.Label == "" {
		in.Label = existing.Label
	}
	if in.Expression == "" {
		in.Expression = existing.Expression
	}
	if in.Aggregation == "" {
		in.Aggregation = existing.Aggregation
	}
	if in.Unit == "" {
		in.Unit = existing.Unit
	}
	if in.Description == "" {
		in.Description = existing.Description
	}
	if in.Status == "" {
		in.Status = existing.Status
	}
}
