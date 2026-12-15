package reactoranalytics

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

// TestAnalyticsPostgresIntegration 需要真实 PostgreSQL：
//
//	$env:ANALYTICS_TEST_DSN="postgres://postgres@127.0.0.1:55432/postgres?sslmode=disable"
//	go test ./reactor/analytics -run TestAnalyticsPostgresIntegration -v
//
// 测试会新建（或复用）analytics_it 库，每次先 DROP SCHEMA public 再跑 000127–000130。
func TestAnalyticsPostgresIntegration(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	const testDatabase = "analytics_it"
	pool := openTestPool(t, testDatabase)
	applyTestMigrations(t, pool)

	s := &Service{pool: pool}
	if _, err := pool.Exec(ctx, `CREATE TABLE analytics_it_orders (
		id bigserial PRIMARY KEY,
		region text NOT NULL,
		channel text NOT NULL,
		amount numeric(12,2) NOT NULL,
		created_at timestamptz NOT NULL
	)`); err != nil {
		t.Fatalf("建物理表失败：%v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO analytics_it_orders (region, channel, amount, created_at) VALUES
		('华东', '线上', 100, '2026-12-01 10:00:00+08'),
		('华东', '线下', 50, '2026-12-02 11:00:00+08'),
		('华南', '线上', 200, '2026-12-01 12:00:00+08'),
		('华南', '线上', 30, '2026-12-03 13:00:00+08')`); err != nil {
		t.Fatalf("灌入测试数据失败：%v", err)
	}

	source, err := s.insertDataSource(ctx, dataSourceInput{
		Name: "集成测试", Host: "127.0.0.1", Port: 55432, Database: testDatabase,
		Username: "postgres", SSLMode: "disable", Status: "active",
	}, "", "")
	if err != nil {
		t.Fatalf("写入数据源失败：%v", err)
	}

	dataset := &Dataset{
		DataSourceID: source.ID, Schema: "public", Table: "analytics_it_orders",
		Label: "测试订单", TimeField: "created_at", Grain: "day",
	}
	if err := s.insertDataset(ctx, dataset); err != nil {
		t.Fatalf("写入数据集失败：%v", err)
	}
	if err := s.insertFields(ctx, []Field{
		{DatasetID: dataset.ID, Column: "id", Label: "ID", Role: "identifier", DataType: "bigint", Ordinal: 1},
		{DatasetID: dataset.ID, Column: "region", Label: "区域", Role: "dimension", DataType: "text", Ordinal: 2},
		{DatasetID: dataset.ID, Column: "channel", Label: "渠道", Role: "dimension", DataType: "text", Ordinal: 3},
		{DatasetID: dataset.ID, Column: "amount", Label: "金额", Role: "fact", DataType: "numeric", Ordinal: 4},
		{DatasetID: dataset.ID, Column: "created_at", Label: "下单时间", Role: "time", DataType: "timestamptz", Ordinal: 5},
	}); err != nil {
		t.Fatalf("写入字段失败：%v", err)
	}
	if err := s.insertMetric(ctx, &Metric{
		DatasetID: dataset.ID, Name: "gmv", Label: "销售额", Expression: "amount",
		Aggregation: "sum", Status: "active",
	}); err != nil {
		t.Fatalf("写入指标失败：%v", err)
	}

	fields, err := s.queryFields(ctx, dataset.ID)
	if err != nil {
		t.Fatalf("读取字段失败：%v", err)
	}
	metrics, err := s.queryMetrics(ctx, dataset.ID)
	if err != nil {
		t.Fatalf("读取指标失败：%v", err)
	}
	fieldByColumn := make(map[string]Field, len(fields))
	for _, field := range fields {
		fieldByColumn[field.Column] = field
	}

	plan := QueryPlan{
		Metrics:    []PlanMetric{{Name: "gmv"}},
		Dimensions: []PlanDimension{{Name: "region"}},
		OrderBy:    []PlanOrder{{Field: "region"}},
		Limit:      100,
	}
	sqlText, args, err := compilePlanWithPolicy(dataset, fields, metrics, plan, nil)
	if err != nil {
		t.Fatalf("编译计划失败：%v", err)
	}
	if _, err := validateSelect(sqlText); err != nil {
		t.Fatalf("SQL 守卫拒绝了自己的编译结果：%v", err)
	}
	result, err := s.executeQuery(ctx, source, "", sqlText, args)
	if err != nil {
		t.Fatalf("执行查询失败：%v", err)
	}
	if len(result.Rows) != 2 {
		t.Fatalf("期望 2 行，得到 %d 行：%v", len(result.Rows), result.Rows)
	}
	if got := canonicalValue(result.Rows[0][1]); got != "150.00" {
		t.Fatalf("华东销售额期望 150.00，得到 %s（行：%v）", got, result.Rows[0])
	}
	if got := canonicalValue(result.Rows[1][1]); got != "230.00" {
		t.Fatalf("华南销售额期望 230，得到 %s（行：%v）", got, result.Rows[1])
	}

	regionField := fieldByColumn["region"]
	if err := s.insertRowRule(ctx, &RowRule{
		DatasetID: dataset.ID, FieldID: regionField.ID, SubjectType: "role",
		SubjectID: "user", Operator: "=", Values: []string{"华东"},
	}); err != nil {
		t.Fatalf("写入行级规则失败：%v", err)
	}
	policy, err := s.loadPlanPolicy(ctx, dataset.ID, "", "user")
	if err != nil {
		t.Fatalf("加载行级策略失败：%v", err)
	}
	if policy == nil || len(policy.rowRules) != 1 {
		t.Fatalf("期望命中 1 条行级规则，得到 %+v", policy)
	}
	sqlText, args, err = compilePlanWithPolicy(dataset, fields, metrics, plan, policy)
	if err != nil {
		t.Fatalf("带行级规则编译失败：%v", err)
	}
	result, err = s.executeQuery(ctx, source, "", sqlText, args)
	if err != nil {
		t.Fatalf("带行级规则执行失败：%v", err)
	}
	if len(result.Rows) != 1 || canonicalValue(result.Rows[0][1]) != "150.00" {
		t.Fatalf("行级规则未生效，结果：%v", result.Rows)
	}

	if err := s.insertColumnRule(ctx, &ColumnRule{
		DatasetID: dataset.ID, FieldID: fieldByColumn["channel"].ID,
		SubjectType: "role", SubjectID: "user", Mask: "hidden",
	}); err != nil {
		t.Fatalf("写入隐藏列规则失败：%v", err)
	}
	if err := s.insertColumnRule(ctx, &ColumnRule{
		DatasetID: dataset.ID, FieldID: regionField.ID,
		SubjectType: "role", SubjectID: "user", Mask: "null",
	}); err != nil {
		t.Fatalf("写入置空列规则失败：%v", err)
	}
	policy, err = s.loadPlanPolicy(ctx, dataset.ID, "", "user")
	if err != nil {
		t.Fatalf("加载列级策略失败：%v", err)
	}
	if !policy.hides("channel") || !policy.nulls("region") {
		t.Fatalf("列级策略不完整：%+v", policy)
	}
	hiddenPlan := QueryPlan{
		Metrics:    []PlanMetric{{Name: "gmv"}},
		Dimensions: []PlanDimension{{Name: "channel"}},
		Limit:      100,
	}
	if _, _, err := compilePlanWithPolicy(dataset, fields, metrics, hiddenPlan, policy); err == nil {
		t.Fatal("隐藏列仍能被选为维度，编译期校验失效")
	}
	masked := applyColumnPolicy(result, fields, policy)
	if masked.Rows[0][0] != nil {
		t.Fatalf("置空列未生效：%v", masked.Rows[0])
	}

	planJSON, err := json.Marshal(plan)
	if err != nil {
		t.Fatalf("序列化计划失败：%v", err)
	}
	queryID, err := s.insertQuery(ctx, source.ID, dataset.ID, "", "各区域销售额", planJSON, sqlText, "ok", "", len(result.Rows), 12)
	if err != nil {
		t.Fatalf("写入查询记录失败：%v", err)
	}
	if err := s.insertQueryResult(ctx, queryID, result); err != nil {
		t.Fatalf("写入结果快照失败：%v", err)
	}
	record, err := s.loadQuery(ctx, queryID)
	if err != nil {
		t.Fatalf("读取查询记录失败：%v", err)
	}
	if record.DatasetID != dataset.ID || len(record.Plan) == 0 || record.Result == nil {
		t.Fatalf("查询记录缺少数据集/计划/结果：%+v", record)
	}

	feedback := &Feedback{
		DatasetID: dataset.ID, QueryID: queryID, Question: record.Question,
		Expected: "华东 150", Note: "集成测试", Status: "open",
	}
	if err := s.insertFeedback(ctx, feedback); err != nil {
		t.Fatalf("写入反馈失败：%v", err)
	}
	items, err := s.queryFeedback(ctx, dataset.ID, "open")
	if err != nil {
		t.Fatalf("读取反馈失败：%v", err)
	}
	if len(items) != 1 {
		t.Fatalf("期望 1 条反馈，得到 %d 条", len(items))
	}
	if err := s.setFeedbackStatus(ctx, feedback.ID, "fixed"); err != nil {
		t.Fatalf("更新反馈状态失败：%v", err)
	}
	loaded, err := s.loadFeedback(ctx, feedback.ID)
	if err != nil || loaded.Status != "fixed" {
		t.Fatalf("反馈状态未更新：%+v, %v", loaded, err)
	}

	hints := diagnose(record, dataset)
	if len(hints) == 0 {
		t.Fatal("诊断没有给出任何提示")
	}
	foundNoTimeRange := false
	for _, hint := range hints {
		if hint.Code == "no_time_range" {
			foundNoTimeRange = true
		}
	}
	if !foundNoTimeRange {
		t.Fatalf("未命中 no_time_range：%+v", hints)
	}
	if diff := diffQueryResults(record, record); !diff.Identical {
		t.Fatalf("同一份结果对比应完全一致：%+v", diff)
	}

	t.Logf("迁移 000127–000130 执行成功；查询 %d 行；行级规则命中 %d 条；反馈 %d 条；诊断 %d 条",
		len(result.Rows), len(policy.rowRules), len(items), len(hints))
}
