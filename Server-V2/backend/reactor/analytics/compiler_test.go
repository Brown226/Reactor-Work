package reactoranalytics

import (
	"strings"
	"testing"
)

func testModel() (*Dataset, []Field, []Metric) {
	ds := &Dataset{Schema: "public", Table: "orders", Grain: "day"}
	fields := []Field{
		{Column: "region", Label: "区域", Role: "dimension"},
		{Column: "order_date", Label: "订单日期", Role: "time", DataType: "timestamp"},
		{Column: "amount", Label: "金额", Role: "fact", DataType: "numeric"},
		{Column: "channel", Label: "渠道", Role: "filter"},
	}
	metrics := []Metric{
		{Name: "sales", Label: "销售额", Expression: "amount", Aggregation: "sum", Status: "active"},
		{Name: "orders", Label: "订单数", Expression: "*", Aggregation: "count", Status: "active"},
	}
	return ds, fields, metrics
}

func TestCompileBasic(t *testing.T) {
	ds, fields, metrics := testModel()
	sql, args, err := compilePlan(ds, fields, metrics, QueryPlan{
		Metrics:    []PlanMetric{{Name: "销售额"}},
		Dimensions: []PlanDimension{{Name: "区域"}},
	})
	if err != nil {
		t.Fatalf("compile: %v", err)
	}
	if len(args) != 0 {
		t.Fatalf("expected no args, got %v", args)
	}
	for _, want := range []string{
		`SELECT "region" AS "区域", SUM(amount) AS "销售额"`,
		`FROM "public"."orders"`,
		`GROUP BY 1`,
		`LIMIT 1000`,
	} {
		if !strings.Contains(sql, want) {
			t.Fatalf("sql missing %q:\n%s", want, sql)
		}
	}
}

func TestCompileTimeRangeAndOrder(t *testing.T) {
	ds, fields, metrics := testModel()
	sql, args, err := compilePlan(ds, fields, metrics, QueryPlan{
		Metrics:   []PlanMetric{{Name: "orders"}},
		TimeRange: &PlanTimeRange{Field: "order_date", Start: "2026-01-01", End: "2026-02-01", Grain: "month"},
		OrderBy:   []PlanOrder{{Field: "订单数", Desc: true}},
	})
	if err != nil {
		t.Fatalf("compile: %v", err)
	}
	if len(args) != 2 {
		t.Fatalf("expected 2 args, got %v", args)
	}
	for _, want := range []string{
		`date_trunc('month', "order_date") AS "订单日期"`,
		`"order_date" >= $1`,
		`"order_date" < $2`,
		`count(*) AS "订单数"`,
		`GROUP BY 1`,
		`ORDER BY "订单数" DESC`,
	} {
		if !strings.Contains(sql, want) {
			t.Fatalf("sql missing %q:\n%s", want, sql)
		}
	}
}

func TestCompileFilterIn(t *testing.T) {
	ds, fields, metrics := testModel()
	sql, args, err := compilePlan(ds, fields, metrics, QueryPlan{
		Metrics: []PlanMetric{{Name: "sales"}},
		Filters: []PlanFilter{{Field: "渠道", Op: "in", Values: []string{"线上", "线下"}}},
	})
	if err != nil {
		t.Fatalf("compile: %v", err)
	}
	if len(args) != 2 {
		t.Fatalf("expected 2 args, got %v", args)
	}
	if !strings.Contains(sql, `"channel" IN ($1, $2)`) {
		t.Fatalf("unexpected sql:\n%s", sql)
	}
}

func TestCompileRejectsFactDimension(t *testing.T) {
	ds, fields, metrics := testModel()
	if _, _, err := compilePlan(ds, fields, metrics, QueryPlan{
		Metrics:    []PlanMetric{{Name: "sales"}},
		Dimensions: []PlanDimension{{Name: "amount"}},
	}); err == nil {
		t.Fatal("expected error for fact dimension")
	}
}

func TestCompileRejectsUnknownField(t *testing.T) {
	ds, fields, metrics := testModel()
	if _, _, err := compilePlan(ds, fields, metrics, QueryPlan{
		Metrics: []PlanMetric{{Name: "sales"}},
		Filters: []PlanFilter{{Field: "nope", Op: "=", Values: []string{"x"}}},
	}); err == nil {
		t.Fatal("expected error for unknown field")
	}
}

func TestCompileRejectsBadOperator(t *testing.T) {
	ds, fields, metrics := testModel()
	if _, _, err := compilePlan(ds, fields, metrics, QueryPlan{
		Metrics: []PlanMetric{{Name: "sales"}},
		Filters: []PlanFilter{{Field: "region", Op: "or 1=1", Values: []string{"x"}}},
	}); err == nil {
		t.Fatal("expected error for bad operator")
	}
}

func TestCompileLimitClamp(t *testing.T) {
	ds, fields, metrics := testModel()
	sql, _, err := compilePlan(ds, fields, metrics, QueryPlan{
		Metrics: []PlanMetric{{Name: "sales"}},
		Limit:   99999,
	})
	if err != nil {
		t.Fatalf("compile: %v", err)
	}
	if !strings.Contains(sql, "LIMIT 5000") {
		t.Fatalf("expected clamped limit:\n%s", sql)
	}
}

func TestCompileRejectsEmptyMetrics(t *testing.T) {
	ds, fields, metrics := testModel()
	if _, _, err := compilePlan(ds, fields, metrics, QueryPlan{}); err == nil {
		t.Fatal("expected error for empty metrics")
	}
}

func TestCompileOrderByAcceptsColumnAndMetricName(t *testing.T) {
	ds, fields, metrics := testModel()
	sql, _, err := compilePlan(ds, fields, metrics, QueryPlan{
		Metrics:    []PlanMetric{{Name: "sales"}},
		Dimensions: []PlanDimension{{Name: "region"}},
		OrderBy:    []PlanOrder{{Field: "region"}, {Field: "sales", Desc: true}},
	})
	if err != nil {
		t.Fatalf("compile: %v", err)
	}
	if !strings.Contains(sql, `ORDER BY "区域" ASC, "销售额" DESC`) {
		t.Fatalf("order by should accept column and metric name:\n%s", sql)
	}
}

func TestCompileForMySQL(t *testing.T) {
	ds, fields, metrics := testModel()
	ds.Schema = "analytics_it_my"
	ds.Table = "mysql_orders"
	policy := &planPolicy{
		rowRules:     []RowRule{{Column: "region", Operator: "in", Values: []string{"east", "west"}}},
		hiddenFields: map[string]bool{},
		nullFields:   map[string]bool{},
	}
	sql, args, err := compilePlanForKind(ds, fields, metrics, QueryPlan{
		Metrics:    []PlanMetric{{Name: "sales"}},
		Dimensions: []PlanDimension{{Name: "region"}},
		TimeRange: &PlanTimeRange{
			Field: "order_date", Start: "2026-01-01", End: "2026-02-01", Grain: "month",
		},
		OrderBy: []PlanOrder{{Field: "sales", Desc: true}},
	}, policy, kindMySQL)
	if err != nil {
		t.Fatalf("compile: %v", err)
	}
	// 时间范围两个参数 + 行规则两个参数，全部用 MySQL 的 ? 占位符。
	if len(args) != 4 {
		t.Fatalf("args = %v", args)
	}
	for _, want := range []string{
		"SELECT CAST(DATE_FORMAT(`order_date`, '%Y-%m-01 00:00:00') AS DATETIME) AS `订单日期`",
		"`region` AS `区域`",
		"SUM(amount) AS `销售额`",
		"FROM `analytics_it_my`.`mysql_orders`",
		"`order_date` >= ?",
		"`order_date` < ?",
		"CAST((`region`) AS CHAR) IN (?, ?)",
		"ORDER BY `销售额` DESC",
	} {
		if !strings.Contains(sql, want) {
			t.Fatalf("sql missing %q:\n%s", want, sql)
		}
	}
	for _, bad := range []string{"$1", "::text", `"region"`} {
		if strings.Contains(sql, bad) {
			t.Fatalf("mysql sql should not contain %q:\n%s", bad, sql)
		}
	}
}
