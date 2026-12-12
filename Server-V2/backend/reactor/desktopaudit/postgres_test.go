package reactordesktoppaudit

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func newAuditTestPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行桌面审计数据库测试")
	}
	ctx := t.Context()
	root, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_desktop_audit_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	quoted := pgx.Identifier{schema}.Sanitize()
	if _, err := root.Exec(ctx, "CREATE SCHEMA "+quoted); err != nil {
		root.Close()
		t.Fatal(err)
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		root.Close()
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		root.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		if _, err := root.Exec(context.Background(), "DROP SCHEMA "+quoted+" CASCADE"); err != nil {
			t.Errorf("删除测试 schema: %v", err)
		}
		root.Close()
	})
	data, err := os.ReadFile("../../migrations/000070_reactor_desktop_audit.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(data)); err != nil {
		t.Fatal(err)
	}
	// 000103 给审计表加 direct_base_url、给 model_calls 加 source。
	// 测试 schema 里没有完整业务表，这里先建最小模型与用量表再应用迁移。
	if _, err := pool.Exec(ctx, `
		CREATE TABLE models (
			id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
			model_id text NOT NULL,
			created_at timestamptz NOT NULL DEFAULT now(),
			deleted_at timestamptz
		);
		CREATE TABLE model_calls (
			id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
			session_id uuid,
			user_id uuid NOT NULL,
			model_id uuid NOT NULL,
			request_id text,
			status text NOT NULL,
			input_tokens bigint NOT NULL DEFAULT 0,
			cached_input_tokens bigint NOT NULL DEFAULT 0,
			output_tokens bigint NOT NULL DEFAULT 0,
			cache_hit boolean NOT NULL DEFAULT false,
			error_code text,
			started_at timestamptz NOT NULL DEFAULT now(),
			completed_at timestamptz,
			response_duration_ms integer,
			first_token_duration_ms integer,
			usage_known boolean NOT NULL DEFAULT true,
			client_type text
		);
		CREATE TABLE billing_transactions (
			id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
			user_id uuid NOT NULL,
			request_id text,
			category text NOT NULL,
			amount numeric
		);`); err != nil {
		t.Fatal(err)
	}
	direct, err := os.ReadFile("../../migrations/000103_reactor_direct_usage_source.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(direct)); err != nil {
		t.Fatal(err)
	}
	// 000104 建 resource_usage（技能/专家使用事实），它外键引用 users。
	if _, err := pool.Exec(ctx, `
		CREATE TABLE users (
			id uuid PRIMARY KEY DEFAULT gen_random_uuid()
		);`); err != nil {
		t.Fatal(err)
	}
	resourceUsage, err := os.ReadFile("../../migrations/000104_reactor_resource_usage.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(resourceUsage)); err != nil {
		t.Fatal(err)
	}
	return pool
}

func TestDesktopAuditPostgres(t *testing.T) {
	pool := newAuditTestPool(t)
	service := NewWithPool(pool)
	ctx := t.Context()
	ts := time.Now().UTC().Truncate(time.Microsecond)
	event := auditEvent{
		EventID:          "evt-1",
		TS:               ts,
		SessionID:        stringPointer("session-1"),
		SessionType:      stringPointer("code"),
		Action:           "tool_call",
		ToolName:         stringPointer("shell"),
		Target:           stringPointer("workspace"),
		Outcome:          stringPointer("ok"),
		ApprovalDecision: stringPointer("allow"),
		PolicyMode:       stringPointer("build"),
		DurationMS:       int64Pointer(12),
		ErrorCode:        nil,
		Summary:          stringPointer("执行命令"),
		Model:            stringPointer("model-a"),
		Provider:         stringPointer("provider-a"),
		InputTokens:      int64Pointer(10),
		OutputTokens:     int64Pointer(20),
		TotalTokens:      int64Pointer(30),
		Cost:             float64Pointer(0.25),
		Currency:         stringPointer("CNY"),
		Details:          json.RawMessage(`{"tool":"shell"}`),
	}
	inserted, err := service.insertBatch(ctx, "user-1", []auditEvent{event})
	if err != nil {
		t.Fatal(err)
	}
	if inserted != 1 {
		t.Fatalf("首次写入=%d", inserted)
	}
	inserted, err = service.insertBatch(ctx, "user-1", []auditEvent{event})
	if err != nil {
		t.Fatal(err)
	}
	if inserted != 0 {
		t.Fatalf("重复 event_id 不应写入: %d", inserted)
	}

	items, total, err := service.listEvents(ctx, listParams{
		Page: 1, PageSize: 10, Action: "tool_call", UID: "user-1",
		From: timePointer(ts.Add(-time.Second)), To: timePointer(ts.Add(time.Second)),
	})
	if err != nil {
		t.Fatal(err)
	}
	if total != 1 || len(items) != 1 {
		t.Fatalf("查询结果 total=%d items=%d", total, len(items))
	}
	item := items[0]
	if item.EventID != "evt-1" || item.UserID != "user-1" || item.Action != "tool_call" {
		t.Fatalf("记录异常: %+v", item)
	}
	if item.Cost == nil || *item.Cost != 0.25 || item.InputTokens == nil || *item.InputTokens != 10 {
		t.Fatalf("用量字段异常: %+v", item)
	}
	var details map[string]string
	if err := json.Unmarshal(item.Details, &details); err != nil {
		t.Fatal(err)
	}
	if details["tool"] != "shell" {
		t.Fatalf("details=%s", item.Details)
	}

	items, total, err = service.listEvents(ctx, listParams{Page: 1, PageSize: 10, Action: "missing"})
	if err != nil {
		t.Fatal(err)
	}
	if total != 0 || len(items) != 0 {
		t.Fatalf("筛选未命中 total=%d items=%d", total, len(items))
	}

	stats, err := service.auditStats(ctx, listParams{UID: "user-1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(stats.ByAction) != 1 || stats.ByAction[0].Key != "tool_call" || stats.ByAction[0].Count != 1 {
		t.Fatalf("动作统计异常: %+v", stats.ByAction)
	}
	if len(stats.ByOutcome) != 1 || stats.ByOutcome[0].Key != "ok" || stats.ByOutcome[0].Count != 1 {
		t.Fatalf("结果统计异常: %+v", stats.ByOutcome)
	}
	if len(stats.ByUID) != 1 || stats.ByUID[0].Key != "user-1" {
		t.Fatalf("用户统计异常: %+v", stats.ByUID)
	}
	empty, err := service.auditStats(ctx, listParams{UID: "missing"})
	if err != nil {
		t.Fatal(err)
	}
	if len(empty.ByAction) != 0 || len(empty.ByOutcome) != 0 || len(empty.ByUID) != 0 {
		t.Fatalf("空筛选统计应为空: %+v", empty)
	}
}

func timePointer(value time.Time) *time.Time { return &value }

// 直连调用不经过网关，用量靠审计事件回流；这里覆盖口径与幂等。
func TestDirectUsageBackfill(t *testing.T) {
	pool := newAuditTestPool(t)
	service := NewWithPool(pool)
	ctx := t.Context()
	userID := uuid.NewString()
	modelName := "direct-model-" + uuid.NewString()[:8]
	if _, err := pool.Exec(ctx, `INSERT INTO models(id, model_id) VALUES($1,$2)`, uuid.NewString(), modelName); err != nil {
		t.Fatal(err)
	}
	ts := time.Now().UTC()
	sessionID := "sess_" + uuid.NewString()
	event := auditEvent{
		EventID:         "direct-evt-1",
		TS:              ts,
		SessionID:       &sessionID,
		Action:          "model_call",
		Outcome:         stringPointer("ok"),
		Model:           &modelName,
		InputTokens:     int64Pointer(5000),
		OutputTokens:    int64Pointer(700),
		DirectBaseURL:   stringPointer("https://api.example.com/v1"),
		CacheReadTokens: int64Pointer(3000),
		DurationMS:      int64Pointer(1500),
	}
	// 直连补扣生成的交易与 model_calls 不同 id，只能靠 request_id（= 审计 event_id）对上；
	// 审计里的费用就是这样补出来的。
	if _, err := pool.Exec(ctx, `
		INSERT INTO billing_transactions(user_id, request_id, category, amount)
		VALUES($1,$2,'model',1.25)`, userID, event.EventID); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if _, err := service.insertBatch(ctx, userID, []auditEvent{event}); err != nil {
			t.Fatal(err)
		}
	}
	var source, gotSession string
	var input, cached, output int64
	var duration *int32
	if err := pool.QueryRow(ctx, `
		SELECT source, input_tokens, cached_input_tokens, output_tokens, session_id::text, response_duration_ms
		FROM model_calls WHERE request_id = $1`, event.EventID).Scan(
		&source, &input, &cached, &output, &gotSession, &duration); err != nil {
		t.Fatal(err)
	}
	if source != "desktop_direct" || input != 5000 || cached != 3000 || output != 700 {
		t.Fatalf("回流口径错误: source=%s input=%d cached=%d output=%d", source, input, cached, output)
	}
	// 审计里的会话带 sess_ 前缀，落 model_calls 时要转成裸 uuid。
	if gotSession != strings.TrimPrefix(sessionID, "sess_") {
		t.Fatalf("会话 id 未正确转换: %s", gotSession)
	}
	if duration == nil || *duration != 1500 {
		t.Fatalf("直连耗时未落库: %v", duration)
	}
	var auditCost float64
	var auditCurrency *string
	if err := pool.QueryRow(ctx, `
		SELECT cost::float8, currency FROM desktop_audit_event WHERE event_id = $1`, event.EventID).Scan(&auditCost, &auditCurrency); err != nil {
		t.Fatal(err)
	}
	if auditCost != 1.25 || auditCurrency == nil || *auditCurrency != "credit" {
		t.Fatalf("审计费用未按直连交易补齐: cost=%v currency=%v", auditCost, auditCurrency)
	}
	// 失败的直连调用也要留明细：status=failed、error_code 有值、不产生扣费。
	failed := event
	failed.EventID = "direct-evt-failed"
	failed.Outcome = stringPointer("error")
	failed.ErrorCode = stringPointer("stream_interrupted")
	failed.InputTokens = nil
	failed.OutputTokens = nil
	failed.CacheReadTokens = nil
	if _, err := service.insertBatch(ctx, userID, []auditEvent{failed}); err != nil {
		t.Fatal(err)
	}
	var status string
	var errorCode *string
	var usageKnown bool
	if err := pool.QueryRow(ctx, `
		SELECT status, error_code, usage_known FROM model_calls WHERE request_id = $1`, failed.EventID).Scan(&status, &errorCode, &usageKnown); err != nil {
		t.Fatal(err)
	}
	if status != "failed" || errorCode == nil || *errorCode != "stream_interrupted" || usageKnown {
		t.Fatalf("失败直连未正确落库: status=%s error_code=%v usage_known=%v", status, errorCode, usageKnown)
	}
	var count int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM model_calls WHERE request_id = $1`, event.EventID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("重复上报应只回流一次，实际 %d 条", count)
	}
	// 非直连事件（无 directBaseUrl）不得回流。
	plain := event
	plain.EventID = "gateway-evt-1"
	plain.DirectBaseURL = nil
	if _, err := service.insertBatch(ctx, userID, []auditEvent{plain}); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM model_calls WHERE request_id = $1`, plain.EventID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("非直连事件不应回流，实际 %d 条", count)
	}
}

// 资源使用回流：skill_use / expert_use 审计事件回流成 resource_usage 行。
// 契约见 docs/specs/resource-analysis-tab.md §4.2。
func TestResourceUsageBackfill(t *testing.T) {
	pool := newAuditTestPool(t)
	service := NewWithPool(pool)
	ctx := t.Context()
	userID := uuid.NewString()
	if _, err := pool.Exec(ctx, `INSERT INTO users(id) VALUES($1)`, userID); err != nil {
		t.Fatal(err)
	}
	ts := time.Now().UTC().Truncate(time.Microsecond)
	skillEvent := auditEvent{
		EventID: "skill-evt-1",
		TS:      ts,
		Action:  "skill_use",
		Target:  stringPointer("docx"),
		Details: json.RawMessage(`{"skillSource":"remote"}`),
	}
	expertEvent := auditEvent{
		EventID: "expert-evt-1",
		TS:      ts,
		Action:  "expert_use",
		Target:  stringPointer("code-reviewer"),
	}
	// 非资源使用事件不得回流。
	plain := auditEvent{EventID: "plain-evt-1", TS: ts, Action: "tool_call", Target: stringPointer("docx")}

	for i := 0; i < 2; i++ {
		if _, err := service.insertBatch(ctx, userID, []auditEvent{skillEvent, expertEvent, plain}); err != nil {
			t.Fatal(err)
		}
	}

	var kind, name, source string
	var resourceSource *string
	if err := pool.QueryRow(ctx, `
		SELECT kind, resource_name, source, resource_source
		FROM resource_usage WHERE event_id = $1`, skillEvent.EventID).Scan(
		&kind, &name, &source, &resourceSource); err != nil {
		t.Fatal(err)
	}
	if kind != "skill" || name != "docx" || source != "desktop_audit" {
		t.Fatalf("技能回流口径错误: kind=%s name=%s source=%s", kind, name, source)
	}
	if resourceSource == nil || *resourceSource != "remote" {
		t.Fatalf("技能来源应保留 remote，实得 %v", resourceSource)
	}

	if err := pool.QueryRow(ctx, `
		SELECT kind, resource_name FROM resource_usage WHERE event_id = $1`,
		expertEvent.EventID).Scan(&kind, &name); err != nil {
		t.Fatal(err)
	}
	if kind != "expert" || name != "code-reviewer" {
		t.Fatalf("专家回流口径错误: kind=%s name=%s", kind, name)
	}

	// 幂等：重复上报两次仍只有 2 行。
	var count int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM resource_usage`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("重复上报应只回流一次，实际 %d 行", count)
	}

	// 非资源使用事件不回流。
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM resource_usage WHERE event_id = $1`,
		plain.EventID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("tool_call 不应回流成资源使用，实际 %d 行", count)
	}
}
