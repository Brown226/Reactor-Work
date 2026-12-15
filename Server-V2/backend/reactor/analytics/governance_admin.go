package reactoranalytics

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

var rowRuleOperators = map[string]bool{
	"=": true, "!=": true, "in": true, "not in": true,
	"like": true, "is null": true, "is not null": true,
}

func (s *Service) listRowRules(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	items, err := s.queryRowRules(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items})
}

func (s *Service) createRowRule(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	datasetID := chi.URLParam(r, "id")
	var input rowRuleInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if err := input.normalize(); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	field, err := s.loadField(r.Context(), input.FieldID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if field.DatasetID != datasetID {
		resource.Fail(r.Context(), w, resource.InvalidCode("field_mismatch", "字段不属于该数据集"))
		return
	}
	rule := &RowRule{
		DatasetID:   datasetID,
		FieldID:     input.FieldID,
		SubjectType: input.SubjectType,
		SubjectID:   input.SubjectID,
		Operator:    input.Operator,
		Values:      input.Values,
	}
	if err := s.insertRowRule(r.Context(), rule); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	created, err := s.loadRowRule(r.Context(), rule.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, created)
}

func (s *Service) updateRowRule(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	rule, err := s.loadRowRule(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input rowRuleInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	input.FieldID = rule.FieldID
	input.SubjectType = rule.SubjectType
	input.SubjectID = rule.SubjectID
	if input.Operator == "" {
		input.Operator = rule.Operator
	}
	if len(input.Values) == 0 {
		input.Values = rule.Values
	}
	if err := input.normalize(); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	rule.Operator = input.Operator
	rule.Values = input.Values
	if err := s.saveRowRule(r.Context(), rule); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	updated, err := s.loadRowRule(r.Context(), rule.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, updated)
}

func (s *Service) deleteRowRule(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	if err := s.removeRowRule(r.Context(), chi.URLParam(r, "id")); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) listColumnRules(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	items, err := s.queryColumnRules(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items})
}

func (s *Service) createColumnRule(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	datasetID := chi.URLParam(r, "id")
	var input columnRuleInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if err := input.normalize(); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	field, err := s.loadField(r.Context(), input.FieldID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if field.DatasetID != datasetID {
		resource.Fail(r.Context(), w, resource.InvalidCode("field_mismatch", "字段不属于该数据集"))
		return
	}
	rule := &ColumnRule{
		FieldID:     input.FieldID,
		SubjectType: input.SubjectType,
		SubjectID:   input.SubjectID,
		Mask:        input.Mask,
	}
	if err := s.insertColumnRule(r.Context(), rule); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	created, err := s.loadColumnRule(r.Context(), rule.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, created)
}

func (s *Service) updateColumnRule(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	rule, err := s.loadColumnRule(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input columnRuleInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if input.Mask != "" {
		if input.Mask != "hidden" && input.Mask != "null" {
			resource.Fail(r.Context(), w, resource.InvalidCode("invalid_mask", "脱敏方式只能是 hidden 或 null"))
			return
		}
		rule.Mask = input.Mask
	}
	if err := s.saveColumnRule(r.Context(), rule); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	updated, err := s.loadColumnRule(r.Context(), rule.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, updated)
}

func (s *Service) deleteColumnRule(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	if err := s.removeColumnRule(r.Context(), chi.URLParam(r, "id")); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) listTrustedQueries(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	items, err := s.queryTrustedQueries(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items})
}

// createTrustedQuery 把一次成功试跑的快照固化成回归样本。
func (s *Service) createTrustedQuery(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	datasetID := chi.URLParam(r, "id")
	dataset, err := s.loadDataset(r.Context(), datasetID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input trustedQueryInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	input.QueryID = strings.TrimSpace(input.QueryID)
	if input.QueryID == "" {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_query", "请提供 queryId"))
		return
	}
	record, err := s.loadQuery(r.Context(), input.QueryID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if record.DataSourceID != dataset.DataSourceID {
		resource.Fail(r.Context(), w, resource.InvalidCode("query_mismatch", "查询不属于该数据源"))
		return
	}
	// 修复：同一数据源可能有多个数据集，只比 dataSourceId 会把 B 数据集的计划/基线绑到 A 数据集。
	if record.DatasetID != datasetID {
		resource.Fail(r.Context(), w, resource.InvalidCode("query_mismatch", "查询不属于该数据集"))
		return
	}
	if err := queryAccessError(r, record); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if record.Status != "ok" || record.Result == nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("query_incomplete", "只有成功且带结果的查询能存为可信问题"))
		return
	}
	plan, err := s.loadQueryPlan(r.Context(), input.QueryID)
	if err != nil || len(plan) == 0 {
		resource.Fail(r.Context(), w, resource.InvalidCode("plan_missing", "查询缺少可复现的计划"))
		return
	}
	question := strings.TrimSpace(input.Question)
	if question == "" {
		question = record.Question
	}
	item := &TrustedQuery{
		DatasetID:       datasetID,
		Question:        question,
		Plan:            plan,
		ExpectedColumns: record.Result.Columns,
		ExpectedRows:    record.Result.Rows,
		Status:          "active",
	}
	if err := s.insertTrustedQuery(r.Context(), item); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	created, err := s.loadTrustedQuery(r.Context(), item.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, created)
}

func (s *Service) updateTrustedQuery(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	item, err := s.loadTrustedQuery(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input struct {
		Status string `json:"status"`
	}
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	status := strings.ToLower(strings.TrimSpace(input.Status))
	if status != "active" && status != "disabled" {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_status", "状态只能是 active 或 disabled"))
		return
	}
	if err := s.setTrustedQueryStatus(r.Context(), item.ID, status); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	updated, err := s.loadTrustedQuery(r.Context(), item.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, updated)
}

func (s *Service) deleteTrustedQuery(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	if err := s.removeTrustedQuery(r.Context(), chi.URLParam(r, "id")); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// runRegression 重跑当前数据集所有启用的可信问题，对比列名与结果多重集。
func (s *Service) runRegression(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	// 回归最多串行 50 条，每条受 15s 查询超时约束；加总时限避免单个 HTTP 请求被长尾用例拖住。
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	datasetID := chi.URLParam(r, "id")
	dataset, err := s.loadDataset(ctx, datasetID)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	fields, err := s.queryFields(ctx, datasetID)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	metrics, err := s.queryMetrics(ctx, datasetID)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	trusted, err := s.queryTrustedQueries(ctx, datasetID)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	dataSource, err := s.loadDataSource(ctx, dataset.DataSourceID)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	password, err := s.openPassword(ctx, dataset.DataSourceID)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	user, _ := identity.UserFromContext(r.Context())
	policy, err := s.loadPlanPolicy(ctx, datasetID, user.ID, user.Role)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}

	report := RegressionReport{Items: []RegressionItem{}}
	for _, item := range trusted {
		if item.Status != "active" {
			continue
		}
		if report.Total >= 50 {
			break
		}
		report.Total++
		if ctx.Err() != nil {
			report.Failed++
			report.Items = append(report.Items, RegressionItem{
				ID: item.ID, Question: item.Question, Status: "failed", Error: "回归超过总时限，未执行",
			})
			continue
		}
		var plan QueryPlan
		if err := json.Unmarshal(item.Plan, &plan); err != nil {
			report.Items = append(report.Items, RegressionItem{
				ID: item.ID, Question: item.Question, Status: "failed", Error: "计划无法解析",
			})
			report.Failed++
			continue
		}
		sqlText, args, err := compilePlanForKind(dataset, fields, metrics, plan, policy, dataSourceKind(dataSource))
		if err != nil {
			report.Items = append(report.Items, RegressionItem{
				ID: item.ID, Question: item.Question, Status: "failed", Error: truncate(err.Error(), 300),
			})
			report.Failed++
			continue
		}
		result, runErr := s.executeQuery(ctx, dataSource, password, sqlText, args)
		if runErr != nil {
			report.Items = append(report.Items, RegressionItem{
				ID: item.ID, Question: item.Question, Status: "failed", Error: truncate(runErr.Error(), 300),
			})
			report.Failed++
			continue
		}
		result = applyColumnPolicy(result, fields, policy)
		if !sameResult(item.ExpectedColumns, item.ExpectedRows, result) {
			report.Items = append(report.Items, RegressionItem{
				ID: item.ID, Question: item.Question, Status: "failed", Error: "结果与基线不一致",
				RowCount: len(result.Rows),
			})
			report.Failed++
			continue
		}
		report.Items = append(report.Items, RegressionItem{
			ID: item.ID, Question: item.Question, Status: "passed", RowCount: len(result.Rows),
		})
		report.Passed++
	}
	resource.JSON(ctx, w, http.StatusOK, report)
}

// exportQueryCSV 导出已落库的结果快照，导出内容与用户当时看到的完全一致。
func (s *Service) exportQueryCSV(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	record, err := s.loadQuery(r.Context(), chi.URLParam(r, "id"))
	if err == nil {
		err = queryAccessError(r, record)
	}
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if record.Result == nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("result_missing", "这条查询没有可导出的结果"))
		return
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition",
		fmt.Sprintf(`attachment; filename="analytics-%s.csv"`, record.ID))
	_, _ = w.Write([]byte{0xEF, 0xBB, 0xBF})

	writer := csv.NewWriter(w)
	header := make([]string, len(record.Result.Columns))
	for i, column := range record.Result.Columns {
		header[i] = column.Name
	}
	_ = writer.Write(header)
	for _, row := range record.Result.Rows {
		line := make([]string, len(row))
		for i, value := range row {
			line[i] = csvCell(value)
		}
		_ = writer.Write(line)
	}
	writer.Flush()
}

func (in *rowRuleInput) normalize() error {
	in.FieldID = strings.TrimSpace(in.FieldID)
	in.SubjectType = strings.ToLower(strings.TrimSpace(in.SubjectType))
	in.SubjectID = strings.TrimSpace(in.SubjectID)
	in.Operator = strings.ToLower(strings.TrimSpace(in.Operator))
	if in.Operator == "" {
		in.Operator = "="
	}
	if in.FieldID == "" {
		return resource.InvalidCode("invalid_field", "请选择规则字段")
	}
	if in.SubjectType != "user" && in.SubjectType != "role" {
		return resource.InvalidCode("invalid_subject", "主体只能是 user 或 role")
	}
	if in.SubjectID == "" {
		return resource.InvalidCode("invalid_subject", "主体不能为空")
	}
	if !rowRuleOperators[in.Operator] {
		return resource.InvalidCode("invalid_operator", "行级规则操作符不支持")
	}
	switch in.Operator {
	case "is null", "is not null":
		in.Values = nil
	case "in", "not in":
		if len(in.Values) == 0 || len(in.Values) > 100 {
			return resource.InvalidCode("invalid_values", "in 规则的取值数量必须在 1-100 之间")
		}
	default:
		if len(in.Values) != 1 {
			return resource.InvalidCode("invalid_values", "该操作符需要且只能有一个取值")
		}
	}
	return nil
}

func (in *columnRuleInput) normalize() error {
	in.FieldID = strings.TrimSpace(in.FieldID)
	in.SubjectType = strings.ToLower(strings.TrimSpace(in.SubjectType))
	in.SubjectID = strings.TrimSpace(in.SubjectID)
	in.Mask = strings.ToLower(strings.TrimSpace(in.Mask))
	if in.FieldID == "" {
		return resource.InvalidCode("invalid_field", "请选择规则字段")
	}
	if in.SubjectType != "user" && in.SubjectType != "role" {
		return resource.InvalidCode("invalid_subject", "主体只能是 user 或 role")
	}
	if in.SubjectID == "" {
		return resource.InvalidCode("invalid_subject", "主体不能为空")
	}
	if in.Mask == "" {
		in.Mask = "hidden"
	}
	if in.Mask != "hidden" && in.Mask != "null" {
		return resource.InvalidCode("invalid_mask", "脱敏方式只能是 hidden 或 null")
	}
	return nil
}

func sameResult(expectedColumns []Column, expectedRows [][]any, actual QueryResult) bool {
	if len(expectedColumns) != len(actual.Columns) {
		return false
	}
	for i := range expectedColumns {
		if expectedColumns[i].Name != actual.Columns[i].Name {
			return false
		}
	}
	return reflect.DeepEqual(canonicalRows(expectedRows), canonicalRows(actual.Rows))
}

// canonicalRows 把行转成可排序字符串，数值按 1e-3 精度归一，顺序不敏感。
func canonicalRows(rows [][]any) []string {
	out := make([]string, len(rows))
	for i, row := range rows {
		parts := make([]string, len(row))
		for j, value := range row {
			parts[j] = canonicalValue(value)
		}
		out[i] = strings.Join(parts, "\x1f")
	}
	sort.Strings(out)
	return out
}

func canonicalValue(value any) string {
	if value == nil {
		return ""
	}
	switch typed := value.(type) {
	case string:
		return typed
	case bool:
		return strconv.FormatBool(typed)
	case float64:
		return strconv.FormatFloat(typed, 'f', 3, 64)
	case float32:
		return strconv.FormatFloat(float64(typed), 'f', 3, 64)
	case json.Number:
		number, err := typed.Float64()
		if err == nil {
			return strconv.FormatFloat(number, 'f', 3, 64)
		}
		return typed.String()
	}
	rv := reflect.ValueOf(value)
	switch rv.Kind() {
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		return strconv.FormatFloat(float64(rv.Int()), 'f', 3, 64)
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return strconv.FormatFloat(float64(rv.Uint()), 'f', 3, 64)
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return fmt.Sprint(value)
	}
	return string(encoded)
}

func csvCell(value any) string {
	if value == nil {
		return ""
	}
	switch typed := value.(type) {
	case string:
		return typed
	case float64:
		return strconv.FormatFloat(typed, 'f', -1, 64)
	case bool:
		return strconv.FormatBool(typed)
	}
	return fmt.Sprint(value)
}
