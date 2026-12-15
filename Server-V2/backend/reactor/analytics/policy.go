package reactoranalytics

import (
	"context"
	"strings"
)

// loadPlanPolicy 汇总当前用户命中的行列规则；没有命中就返回 nil，编译路径保持零开销。
func (s *Service) loadPlanPolicy(ctx context.Context, datasetID, userID, role string) (*planPolicy, error) {
	rowRules, err := s.queryRowRules(ctx, datasetID)
	if err != nil {
		return nil, err
	}
	columnRules, err := s.queryColumnRules(ctx, datasetID)
	if err != nil {
		return nil, err
	}

	policy := &planPolicy{
		hiddenFields: map[string]bool{},
		nullFields:   map[string]bool{},
	}
	for _, rule := range rowRules {
		if ruleApplies(rule.SubjectType, rule.SubjectID, userID, role) {
			policy.rowRules = append(policy.rowRules, rule)
		}
	}
	for _, rule := range columnRules {
		if !ruleApplies(rule.SubjectType, rule.SubjectID, userID, role) {
			continue
		}
		switch rule.Mask {
		case "hidden":
			policy.hiddenFields[rule.Column] = true
		case "null":
			policy.nullFields[rule.Column] = true
		}
	}
	if len(policy.rowRules) == 0 && len(policy.hiddenFields) == 0 && len(policy.nullFields) == 0 {
		return nil, nil
	}
	return policy, nil
}

// visibleModel 过滤当前用户被隐藏的字段、引用隐藏列的指标以及停用指标。
// 规划器快照与 Agent 模型接口共用，避免把不可用/受限对象交给模型后再被编译器拒绝。
func visibleModel(fields []Field, metrics []Metric, policy *planPolicy) ([]Field, []Metric) {
	visibleFields := make([]Field, 0, len(fields))
	for _, field := range fields {
		if !policy.hides(field.Column) {
			visibleFields = append(visibleFields, field)
		}
	}
	visibleMetrics := make([]Metric, 0, len(metrics))
	for _, metric := range metrics {
		if metric.Status == "disabled" {
			continue
		}
		hidden := false
		for _, field := range fields {
			if policy.hides(field.Column) && referencesColumn(metric.Expression, field.Column) {
				hidden = true
				break
			}
		}
		if !hidden {
			visibleMetrics = append(visibleMetrics, metric)
		}
	}
	return visibleFields, visibleMetrics
}

// applyColumnPolicy 在结果快照落库前裁剪/置空受限列。
func applyColumnPolicy(result QueryResult, fields []Field, policy *planPolicy) QueryResult {
	if policy == nil || (len(policy.hiddenFields) == 0 && len(policy.nullFields) == 0) {
		return result
	}
	fieldByAlias := make(map[string]Field, len(fields)*2)
	for _, f := range fields {
		fieldByAlias[strings.ToLower(f.Column)] = f
		if f.Label != "" {
			fieldByAlias[strings.ToLower(f.Label)] = f
		}
	}

	keep := make([]int, 0, len(result.Columns))
	columns := make([]Column, 0, len(result.Columns))
	nulls := make([]bool, 0, len(result.Columns))
	for i, column := range result.Columns {
		field, ok := fieldByAlias[strings.ToLower(column.Name)]
		if ok && policy.hides(field.Column) {
			continue
		}
		keep = append(keep, i)
		columns = append(columns, column)
		nulls = append(nulls, ok && policy.nulls(field.Column))
	}

	rows := make([][]any, len(result.Rows))
	for r, row := range result.Rows {
		next := make([]any, len(keep))
		for newIndex, oldIndex := range keep {
			value := any(nil)
			if oldIndex < len(row) {
				value = row[oldIndex]
			}
			if nulls[newIndex] {
				value = nil
			}
			next[newIndex] = value
		}
		rows[r] = next
	}
	return QueryResult{Columns: columns, Rows: rows, Truncated: result.Truncated}
}
