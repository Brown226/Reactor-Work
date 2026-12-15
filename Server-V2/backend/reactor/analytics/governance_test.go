package reactoranalytics

import (
	"strings"
	"testing"
)

func TestCompileWithRowRule(t *testing.T) {
	ds, fields, metrics := testModel()
	policy := &planPolicy{
		rowRules:     []RowRule{{Column: "region", Operator: "=", Values: []string{"华东"}}},
		hiddenFields: map[string]bool{},
		nullFields:   map[string]bool{},
	}
	sql, args, err := compilePlanWithPolicy(ds, fields, metrics, QueryPlan{
		Metrics: []PlanMetric{{Name: "sales"}},
	}, policy)
	if err != nil {
		t.Fatalf("compile: %v", err)
	}
	if len(args) != 1 || args[0] != "华东" {
		t.Fatalf("unexpected args: %v", args)
	}
	if !strings.Contains(sql, `("region")::text = $1`) {
		t.Fatalf("row rule missing:\n%s", sql)
	}
}

func TestCompileWithRowRuleIn(t *testing.T) {
	ds, fields, metrics := testModel()
	policy := &planPolicy{
		rowRules:     []RowRule{{Column: "channel", Operator: "in", Values: []string{"线上", "线下"}}},
		hiddenFields: map[string]bool{},
		nullFields:   map[string]bool{},
	}
	sql, args, err := compilePlanWithPolicy(ds, fields, metrics, QueryPlan{
		Metrics: []PlanMetric{{Name: "sales"}},
	}, policy)
	if err != nil {
		t.Fatalf("compile: %v", err)
	}
	if len(args) != 2 {
		t.Fatalf("unexpected args: %v", args)
	}
	if !strings.Contains(sql, `("channel")::text IN ($1, $2)`) {
		t.Fatalf("row rule missing:\n%s", sql)
	}
}

func TestCompileRejectsHiddenDimension(t *testing.T) {
	ds, fields, metrics := testModel()
	policy := &planPolicy{
		hiddenFields: map[string]bool{"region": true},
		nullFields:   map[string]bool{},
	}
	if _, _, err := compilePlanWithPolicy(ds, fields, metrics, QueryPlan{
		Metrics:    []PlanMetric{{Name: "sales"}},
		Dimensions: []PlanDimension{{Name: "region"}},
	}, policy); err == nil {
		t.Fatal("expected hidden dimension error")
	}
}

func TestCompileRejectsMetricOnHiddenField(t *testing.T) {
	ds, fields, metrics := testModel()
	policy := &planPolicy{
		hiddenFields: map[string]bool{"amount": true},
		nullFields:   map[string]bool{},
	}
	if _, _, err := compilePlanWithPolicy(ds, fields, metrics, QueryPlan{
		Metrics: []PlanMetric{{Name: "sales"}},
	}, policy); err == nil {
		t.Fatal("expected hidden metric field error")
	}
}

func TestApplyColumnPolicy(t *testing.T) {
	_, fields, _ := testModel()
	result := QueryResult{
		Columns: []Column{{Name: "区域"}, {Name: "金额"}},
		Rows:    [][]any{{"华东", 100}},
	}
	policy := &planPolicy{
		hiddenFields: map[string]bool{"amount": true},
		nullFields:   map[string]bool{},
	}
	masked := applyColumnPolicy(result, fields, policy)
	if len(masked.Columns) != 1 || masked.Columns[0].Name != "区域" {
		t.Fatalf("unexpected columns: %+v", masked.Columns)
	}
	if len(masked.Rows[0]) != 1 || masked.Rows[0][0] != "华东" {
		t.Fatalf("unexpected rows: %+v", masked.Rows)
	}

	policy = &planPolicy{
		hiddenFields: map[string]bool{},
		nullFields:   map[string]bool{"amount": true},
	}
	masked = applyColumnPolicy(result, fields, policy)
	if masked.Rows[0][1] != nil {
		t.Fatalf("expected null mask, got %+v", masked.Rows[0])
	}
}

func TestSameResultNumericTolerance(t *testing.T) {
	columns := []Column{{Name: "销售额"}}
	if !sameResult(columns, [][]any{{1000.0004}}, QueryResult{
		Columns: columns, Rows: [][]any{{1000.00}},
	}) {
		t.Fatal("expected 1e-3 tolerance to pass")
	}
	if sameResult(columns, [][]any{{1000.002}}, QueryResult{
		Columns: columns, Rows: [][]any{{1000.00}},
	}) {
		t.Fatal("expected difference above tolerance to fail")
	}
}

func TestCanonicalRowsOrderInsensitive(t *testing.T) {
	left := [][]any{{"华东", 1.0}, {"华南", 2.0}}
	right := [][]any{{"华南", 2.0}, {"华东", 1.0}}
	if !sameResult([]Column{{Name: "区域"}, {Name: "数"}}, left, QueryResult{
		Columns: []Column{{Name: "区域"}, {Name: "数"}}, Rows: right,
	}) {
		t.Fatal("expected row order to be ignored")
	}
}
