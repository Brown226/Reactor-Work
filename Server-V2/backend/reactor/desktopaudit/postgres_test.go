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
