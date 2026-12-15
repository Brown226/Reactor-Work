package reactoranalytics

import (
	"encoding/json"
	"strings"
	"testing"
)

func findCardNode(node genUINode, kind string) (genUINode, bool) {
	if node.Kind == kind {
		return node, true
	}
	for _, child := range node.Children {
		if found, ok := findCardNode(child, kind); ok {
			return found, true
		}
	}
	return genUINode{}, false
}

func TestBuildAnalyticsCard(t *testing.T) {
	out := queryOutcome{
		QueryID:  "query-1",
		Question: "哪个区域卖得最好",
		Columns:  []Column{{Name: "区域"}, {Name: "销售额"}},
		Rows:     [][]any{{"华东", "30.00"}, {"华南", "7.50"}},
		Plan:     QueryPlan{Metrics: []PlanMetric{{Name: "sales"}}},
		SQL:      "SELECT region, SUM(amount) FROM orders GROUP BY 1",
	}
	dataset := &Dataset{Label: "订单", Schema: "public", Table: "orders"}
	metrics := []Metric{{Name: "sales", Label: "销售额", Expression: "amount", Aggregation: "sum"}}

	card := buildAnalyticsCard(out, dataset, metrics)
	if card.SchemaVersion != "1" || card.Root.Kind != "Stack" || card.Root.NodeID != "root" {
		t.Fatalf("card envelope = %+v", card)
	}
	table, ok := findCardNode(card.Root, "Table")
	if !ok {
		t.Fatalf("table node missing: %+v", card.Root)
	}
	caption := table.Props["caption"].(string)
	if !strings.Contains(caption, "query-1") || !strings.Contains(caption, "2 行") {
		t.Fatalf("caption = %q", caption)
	}
	rows := table.Props["rows"].([][]any)
	if len(rows) != 2 || rows[0][0] != "华东" {
		t.Fatalf("table rows = %+v", rows)
	}

	callout, ok := findCardNode(card.Root, "Callout")
	if !ok {
		t.Fatalf("definition callout missing: %+v", card.Root)
	}
	message := callout.Props["message"].(string)
	for _, want := range []string{"销售额 = SUM(amount)", "订单（public.orders）"} {
		if !strings.Contains(message, want) {
			t.Fatalf("definition %q missing %q", message, want)
		}
	}

	code, ok := findCardNode(card.Root, "CodeBlock")
	if !ok {
		t.Fatalf("sql block missing: %+v", card.Root)
	}
	if code.Props["title"] != "查看 SQL" || code.Props["collapsed"] != true ||
		!strings.Contains(code.Props["code"].(string), "SUM(amount)") {
		t.Fatalf("sql block = %+v", code.Props)
	}

	payload, err := json.Marshal(card)
	if err != nil {
		t.Fatalf("marshal card: %v", err)
	}
	if !strings.Contains(string(payload), `"schemaVersion":"1"`) || !strings.Contains(string(payload), `"kind":"Table"`) {
		t.Fatalf("card json = %s", payload)
	}
}

func TestBuildAnalyticsCardCapsRowsAtFifty(t *testing.T) {
	rows := make([][]any, 60)
	for i := range rows {
		rows[i] = []any{i}
	}
	out := queryOutcome{
		QueryID: "q", Columns: []Column{{Name: "n"}}, Rows: rows,
		Plan: QueryPlan{Metrics: []PlanMetric{{Name: "sales"}}},
	}
	card := buildAnalyticsCard(out, &Dataset{Table: "t"}, []Metric{
		{Name: "sales", Expression: "amount", Aggregation: "sum"},
	})
	table, ok := findCardNode(card.Root, "Table")
	if !ok {
		t.Fatal("table node missing")
	}
	if got := len(table.Props["rows"].([][]any)); got != analyticsCardRowLimit {
		t.Fatalf("table rows = %d, want %d", got, analyticsCardRowLimit)
	}
	if caption := table.Props["caption"].(string); !strings.Contains(caption, "60 行") {
		t.Fatalf("caption = %q", caption)
	}
}
