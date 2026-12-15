package reactoranalytics

import (
	"encoding/json"
	"testing"
)

func mustPlan(t *testing.T, plan QueryPlan) json.RawMessage {
	t.Helper()
	encoded, err := json.Marshal(plan)
	if err != nil {
		t.Fatalf("marshal plan: %v", err)
	}
	return encoded
}

func hintCodes(hints []DiagnosisHint) map[string]bool {
	codes := make(map[string]bool, len(hints))
	for _, hint := range hints {
		codes[hint.Code] = true
	}
	return codes
}

func TestDiagnoseEmptyResultAndNoTimeRange(t *testing.T) {
	record := QueryRecord{
		Status:   "ok",
		RowCount: 0,
		Result:   &QueryResult{Columns: []Column{{Name: "订单数", Type: "int8"}}, Rows: [][]any{}},
		Plan:     mustPlan(t, QueryPlan{Metrics: []PlanMetric{{Name: "订单数"}}}),
	}
	dataset := &Dataset{TimeField: "created_at"}
	codes := hintCodes(diagnose(record, dataset))
	if !codes["empty_result"] {
		t.Fatalf("expected empty_result, got %v", codes)
	}
	if !codes["no_time_range"] {
		t.Fatalf("expected no_time_range, got %v", codes)
	}
}

func TestDiagnoseLeadingWildcard(t *testing.T) {
	record := QueryRecord{
		Status:   "ok",
		RowCount: 1,
		Result: &QueryResult{
			Columns: []Column{{Name: "城市", Type: "text"}},
			Rows:    [][]any{{"上海"}},
		},
		Plan: mustPlan(t, QueryPlan{
			Metrics: []PlanMetric{{Name: "订单数"}},
			Filters: []PlanFilter{{Field: "城市", Op: "like", Values: []string{"%海"}}},
		}),
	}
	codes := hintCodes(diagnose(record, &Dataset{}))
	if !codes["leading_wildcard"] {
		t.Fatalf("expected leading_wildcard, got %v", codes)
	}
}

func TestDiagnoseAllNullColumn(t *testing.T) {
	record := QueryRecord{
		Status:   "ok",
		RowCount: 2,
		Result: &QueryResult{
			Columns: []Column{{Name: "区域"}, {Name: "金额"}},
			Rows:    [][]any{{"华东", nil}, {"华南", nil}},
		},
	}
	codes := hintCodes(diagnose(record, nil))
	if !codes["all_null_column"] {
		t.Fatalf("expected all_null_column, got %v", codes)
	}
}

func TestDiffIdentical(t *testing.T) {
	base := QueryRecord{
		ID: "a", RowCount: 2,
		Result: &QueryResult{
			Columns: []Column{{Name: "区域"}},
			Rows:    [][]any{{"华东"}, {"华南"}},
		},
	}
	target := QueryRecord{
		ID: "b", RowCount: 2,
		Result: &QueryResult{
			Columns: []Column{{Name: "区域"}},
			Rows:    [][]any{{"华东"}, {"华南"}},
		},
	}
	diff := diffQueryResults(base, target)
	if !diff.Identical {
		t.Fatalf("expected identical, got %+v", diff)
	}
	if diff.ChangedCells != 0 {
		t.Fatalf("expected 0 changed cells, got %d", diff.ChangedCells)
	}
}

func TestDiffChangedCellAndColumn(t *testing.T) {
	base := QueryRecord{
		ID: "a", RowCount: 1,
		Result: &QueryResult{
			Columns: []Column{{Name: "区域"}, {Name: "金额"}},
			Rows:    [][]any{{"华东", 100}},
		},
	}
	target := QueryRecord{
		ID: "b", RowCount: 1,
		Result: &QueryResult{
			Columns: []Column{{Name: "区域"}, {Name: "金额"}, {Name: "订单数"}},
			Rows:    [][]any{{"华东", 120, 8}},
		},
	}
	diff := diffQueryResults(base, target)
	if diff.Identical {
		t.Fatal("expected differences")
	}
	if diff.ChangedCells != 1 {
		t.Fatalf("expected 1 changed cell, got %d", diff.ChangedCells)
	}
	if len(diff.Sample) != 1 || diff.Sample[0].Column != "金额" {
		t.Fatalf("unexpected sample: %+v", diff.Sample)
	}
	if len(diff.ColumnsAdded) != 1 || diff.ColumnsAdded[0] != "订单数" {
		t.Fatalf("unexpected added columns: %+v", diff.ColumnsAdded)
	}
}