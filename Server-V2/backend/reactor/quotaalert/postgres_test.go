package reactorquotaalert

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func newQuotaAlertTest(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行额度预警数据库测试")
	}
	ctx := t.Context()
	root, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_quota_alert_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	quoted := pgx.Identifier{schema}.Sanitize()
	if _, err := root.Exec(ctx, "CREATE SCHEMA "+quoted); err != nil {
		root.Close(ctx)
		t.Fatal(err)
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		root.Close(ctx)
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		root.Close(ctx)
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		CREATE TABLE users (
			id uuid PRIMARY KEY,
			name text NOT NULL DEFAULT '',
			email text NOT NULL DEFAULT '',
			deleted_at timestamptz
		);
		CREATE TABLE groups (
			id uuid PRIMARY KEY,
			parent_id uuid REFERENCES groups (id),
			name text NOT NULL DEFAULT '',
			deleted_at timestamptz
		);
		CREATE TABLE group_users (
			id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
			group_id uuid NOT NULL REFERENCES groups (id),
			user_id uuid NOT NULL REFERENCES users (id),
			removed_at timestamptz
		);
		CREATE TABLE credit_accounts (
			id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
			user_id uuid NOT NULL REFERENCES users (id),
			balance numeric(24, 6) NOT NULL DEFAULT 0,
			quota numeric(24, 6) NOT NULL DEFAULT 0,
			period_start_at timestamptz NOT NULL,
			period_end_at timestamptz NOT NULL,
			group_id uuid
		)`); err != nil {
		pool.Close()
		root.Close(ctx)
		t.Fatal(err)
	}
	up, err := os.ReadFile("../../migrations/000073_reactor_quota_alerts.up.sql")
	if err != nil {
		pool.Close()
		root.Close(ctx)
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(up)); err != nil {
		pool.Close()
		root.Close(ctx)
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if down, readErr := os.ReadFile("../../migrations/000073_reactor_quota_alerts.down.sql"); readErr == nil {
			if _, execErr := pool.Exec(context.Background(), string(down)); execErr != nil {
				t.Errorf("执行额度预警 down 迁移: %v", execErr)
			}
		}
		pool.Close()
		if _, err := root.Exec(context.Background(), "DROP SCHEMA "+quoted+" CASCADE"); err != nil {
			t.Errorf("清理测试 schema: %v", err)
		}
		root.Close(context.Background())
	})
	return NewWithPool(pool), pool
}

func quotaExec(t *testing.T, pool *pgxpool.Pool, query string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), query, args...); err != nil {
		t.Fatal(err)
	}
}

func createQuotaUser(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	id := uuid.NewString()
	quotaExec(t, pool,
		`INSERT INTO users (id, name, email) VALUES ($1::uuid, $1::text, $1::text || '@example.test')`, id)
	return id
}

func createQuotaGroup(t *testing.T, pool *pgxpool.Pool, parent *string) string {
	t.Helper()
	id := uuid.NewString()
	quotaExec(t, pool,
		`INSERT INTO groups (id, parent_id, name) VALUES ($1::uuid, $2::uuid, $1::text)`,
		id, nullableString(parent))
	return id
}

func addQuotaMember(t *testing.T, pool *pgxpool.Pool, groupID, userID string) {
	t.Helper()
	quotaExec(t, pool,
		`INSERT INTO group_users (group_id, user_id) VALUES ($1::uuid, $2::uuid)`,
		groupID, userID)
}

func createQuotaAccount(t *testing.T, pool *pgxpool.Pool, userID string, quota, balance string, start, end time.Time) {
	t.Helper()
	quotaExec(t, pool, `
		INSERT INTO credit_accounts (user_id, quota, balance, period_start_at, period_end_at)
		VALUES ($1::uuid, $2::numeric, $3::numeric, $4, $5)`,
		userID, quota, balance, start, end)
}

func eventCount(t *testing.T, pool *pgxpool.Pool, ruleID string) int64 {
	t.Helper()
	var count int64
	if err := pool.QueryRow(t.Context(),
		`SELECT count(*) FROM quota_alert_event WHERE rule_id = $1::uuid`,
		ruleID,
	).Scan(&count); err != nil {
		t.Fatal(err)
	}
	return count
}

func TestQuotaAlertEvaluationPostgres(t *testing.T) {
	service, pool := newQuotaAlertTest(t)
	ctx := t.Context()
	at := time.Now().UTC()
	service.WithNow(func() time.Time { return at })
	start, end := at.Add(-time.Hour), at.Add(time.Hour)

	rootGroup := createQuotaGroup(t, pool, nil)
	childGroup := createQuotaGroup(t, pool, &rootGroup)
	grandGroup := createQuotaGroup(t, pool, &childGroup)
	rootUser := createQuotaUser(t, pool)
	childUser := createQuotaUser(t, pool)
	grandUser := createQuotaUser(t, pool)
	outsideUser := createQuotaUser(t, pool)
	zeroUser := createQuotaUser(t, pool)
	overlapUser := createQuotaUser(t, pool)
	addQuotaMember(t, pool, rootGroup, rootUser)
	addQuotaMember(t, pool, childGroup, childUser)
	addQuotaMember(t, pool, grandGroup, grandUser)

	createQuotaAccount(t, pool, rootUser, "100", "30", start, end)
	createQuotaAccount(t, pool, childUser, "100", "50", start, end)
	createQuotaAccount(t, pool, grandUser, "100", "10", start, end)
	createQuotaAccount(t, pool, outsideUser, "100", "10", start, end)
	createQuotaAccount(t, pool, zeroUser, "0", "0", start, end)
	// 同一用户重叠周期时只取 period_start_at 最新的一条。
	createQuotaAccount(t, pool, overlapUser, "100", "0", start.Add(-time.Hour), end)
	createQuotaAccount(t, pool, overlapUser, "100", "90", start, end)

	allScope, _ := normalizeScope("all", nil)
	groupScope, _ := normalizeScope("group", &rootGroup)
	userScope, _ := normalizeScope("user", &childUser)
	allRule, err := service.createRule(ctx, allScope, 80, true, nil)
	if err != nil {
		t.Fatal(err)
	}
	groupRule, err := service.createRule(ctx, groupScope, 60, true, nil)
	if err != nil {
		t.Fatal(err)
	}
	userRule, err := service.createRule(ctx, userScope, 50, true, nil)
	if err != nil {
		t.Fatal(err)
	}
	disabledRule, err := service.createRule(ctx, allScope, 1, false, nil)
	if err != nil {
		t.Fatal(err)
	}

	result, err := service.evaluate(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if result.Matched != 10 || result.Inserted != 5 {
		t.Fatalf("首次评估 matched=%d inserted=%d", result.Matched, result.Inserted)
	}
	if count := eventCount(t, pool, allRule.ID); count != 2 {
		t.Fatalf("all 规则事件=%d", count)
	}
	if count := eventCount(t, pool, groupRule.ID); count != 2 {
		t.Fatalf("group 规则事件=%d", count)
	}
	if count := eventCount(t, pool, userRule.ID); count != 1 {
		t.Fatalf("user 规则事件=%d", count)
	}
	if count := eventCount(t, pool, disabledRule.ID); count != 0 {
		t.Fatalf("禁用规则不应生成事件: %d", count)
	}
	var percent string
	if err := pool.QueryRow(ctx, `
		SELECT percent::text
		FROM quota_alert_event
		WHERE rule_id = $1::uuid AND user_id = $2::uuid`,
		allRule.ID, grandUser,
	).Scan(&percent); err != nil {
		t.Fatal(err)
	}
	if percent != "90.00" {
		t.Fatalf("percent=%s", percent)
	}
	var overlapEvents int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM quota_alert_event
		WHERE rule_id = $1::uuid AND user_id = $2::uuid`,
		allRule.ID, overlapUser,
	).Scan(&overlapEvents); err != nil {
		t.Fatal(err)
	}
	if overlapEvents != 0 {
		t.Fatalf("重叠周期应取最新账户，实际事件=%d", overlapEvents)
	}

	result, err = service.evaluate(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if result.Inserted != 0 {
		t.Fatalf("重复评估应幂等，inserted=%d", result.Inserted)
	}

	items, total, err := service.listAlerts(ctx, alertFilter{Page: 1, PageSize: 2})
	if err != nil || len(items) != 2 || total != 5 {
		t.Fatalf("分页事件=%d total=%d err=%v", len(items), total, err)
	}
	unack := false
	_, total, err = service.listAlerts(ctx, alertFilter{Page: 1, PageSize: 20, Acknowledged: &unack})
	if err != nil || total != 5 {
		t.Fatalf("未确认事件 total=%d err=%v", total, err)
	}
	userAlerts, err := service.listUserAlerts(ctx, grandUser)
	if err != nil || len(userAlerts) != 2 {
		t.Fatalf("用户未确认事件=%d err=%v", len(userAlerts), err)
	}
	acknowledged, err := service.acknowledgeAlert(ctx, userAlerts[0].ID)
	if err != nil || acknowledged.AcknowledgedAt == nil {
		t.Fatalf("确认事件失败: %+v %v", acknowledged, err)
	}
	again, err := service.acknowledgeAlert(ctx, userAlerts[0].ID)
	if err != nil || again.AcknowledgedAt == nil ||
		!again.AcknowledgedAt.Equal(*acknowledged.AcknowledgedAt) {
		t.Fatalf("重复确认应保持幂等: %+v %v", again, err)
	}
	userAlerts, err = service.listUserAlerts(ctx, grandUser)
	if err != nil || len(userAlerts) != 1 {
		t.Fatalf("确认后未确认事件=%d err=%v", len(userAlerts), err)
	}

	if _, err := service.deleteRule(ctx, groupRule.ID); err != nil {
		t.Fatal(err)
	}
	if count := eventCount(t, pool, groupRule.ID); count != 0 {
		t.Fatalf("删除规则应级联事件: %d", count)
	}
}

func TestQuotaAlertAdminRoutesPostgres(t *testing.T) {
	service, pool := newQuotaAlertTest(t)
	groupID := createQuotaGroup(t, pool, nil)
	userID := createQuotaUser(t, pool)
	router := chi.NewRouter()
	service.RegisterAdmin(router)

	response := quotaRequest(router, "POST", "/quota-alert-rules",
		`{"scopeType":"group","scopeId":"`+groupID+`","thresholdPercent":75}`)
	if response.Code != 201 {
		t.Fatalf("创建规则 status=%d body=%s", response.Code, response.Body.String())
	}
	var rule Rule
	if err := json.Unmarshal(response.Body.Bytes(), &rule); err != nil {
		t.Fatal(err)
	}
	if rule.ScopeID == nil || *rule.ScopeID != groupID || !rule.Enabled {
		t.Fatalf("规则响应异常: %+v", rule)
	}
	duplicate := quotaRequest(router, "POST", "/quota-alert-rules",
		`{"scopeType":"group","scopeId":"`+groupID+`","thresholdPercent":75}`)
	if duplicate.Code != 409 {
		t.Fatalf("重复规则 status=%d body=%s", duplicate.Code, duplicate.Body.String())
	}
	missing := quotaRequest(router, "POST", "/quota-alert-rules",
		`{"scopeType":"group","scopeId":"`+uuid.NewString()+`","thresholdPercent":80}`)
	if missing.Code != 400 {
		t.Fatalf("不存在分组 status=%d body=%s", missing.Code, missing.Body.String())
	}

	list := quotaRequest(router, "GET", "/quota-alert-rules", "")
	if list.Code != 200 || !strings.Contains(list.Body.String(), `"total":1`) {
		t.Fatalf("规则列表 status=%d body=%s", list.Code, list.Body.String())
	}
	patch := quotaRequest(router, "PATCH", "/quota-alert-rules/"+rule.ID,
		`{"thresholdPercent":76,"enabled":false}`)
	if patch.Code != 200 {
		t.Fatalf("更新规则 status=%d body=%s", patch.Code, patch.Body.String())
	}
	if err := json.Unmarshal(patch.Body.Bytes(), &rule); err != nil {
		t.Fatal(err)
	}
	if rule.ThresholdPercent != 76 || rule.Enabled {
		t.Fatalf("规则未更新: %+v", rule)
	}

	periodStart := time.Now().UTC().Add(-time.Hour)
	alertID := uuid.NewString()
	quotaExec(t, pool, `
		INSERT INTO quota_alert_event
			(id, rule_id, user_id, period_start, threshold_percent, percent, quota, balance)
		VALUES ($1, $2::uuid, $3::uuid, $4, 75, 80, 100, 20)`,
		alertID, rule.ID, userID, periodStart)
	agentAlerts, err := service.listUserAlerts(t.Context(), userID)
	if err != nil || len(agentAlerts) != 1 {
		t.Fatalf("Agent 未确认事件=%d err=%v", len(agentAlerts), err)
	}
	alerts := quotaRequest(router, "GET",
		"/quota-alerts?ruleId="+rule.ID+"&userId="+userID+"&acknowledged=false&page=1&pageSize=10", "")
	if alerts.Code != 200 || !strings.Contains(alerts.Body.String(), `"total":1`) {
		t.Fatalf("事件列表 status=%d body=%s", alerts.Code, alerts.Body.String())
	}
	ack := quotaRequest(router, "POST", "/quota-alerts/"+alertID+"/ack", "")
	if ack.Code != 200 || !strings.Contains(ack.Body.String(), `"acknowledgedAt":`) {
		t.Fatalf("确认事件 status=%d body=%s", ack.Code, ack.Body.String())
	}
	acknowledged := true
	_, total, err := service.listAlerts(t.Context(), alertFilter{
		Page: 1, PageSize: 10, RuleID: &rule.ID, Acknowledged: &acknowledged,
	})
	if err != nil || total != 1 {
		t.Fatalf("已确认事件 total=%d err=%v", total, err)
	}
	missingAlert := quotaRequest(router, "POST", "/quota-alerts/"+uuid.NewString()+"/ack", "")
	if missingAlert.Code != 404 {
		t.Fatalf("不存在事件 status=%d body=%s", missingAlert.Code, missingAlert.Body.String())
	}

	patch = quotaRequest(router, "PATCH", "/quota-alert-rules/"+rule.ID, `{"scopeType":"all"}`)
	if patch.Code != 200 || !strings.Contains(patch.Body.String(), `"scopeId":null`) {
		t.Fatalf("切换全局范围 status=%d body=%s", patch.Code, patch.Body.String())
	}
	deleted := quotaRequest(router, "DELETE", "/quota-alert-rules/"+rule.ID, "")
	if deleted.Code != 200 {
		t.Fatalf("删除规则 status=%d body=%s", deleted.Code, deleted.Body.String())
	}
	deleted = quotaRequest(router, "DELETE", "/quota-alert-rules/"+rule.ID, "")
	if deleted.Code != 404 {
		t.Fatalf("重复删除 status=%d body=%s", deleted.Code, deleted.Body.String())
	}
}

func TestQuotaAlertRunSchedulesAndStopsPostgres(t *testing.T) {
	service, pool := newQuotaAlertTest(t)
	userID := createQuotaUser(t, pool)
	at := time.Now().UTC()
	createQuotaAccount(t, pool, userID, "100", "40", at.Add(-time.Hour), at.Add(time.Hour))
	allScope, _ := normalizeScope("all", nil)
	rule, err := service.createRule(t.Context(), allScope, 50, true, nil)
	if err != nil {
		t.Fatal(err)
	}
	service.WithSchedule(10*time.Millisecond, 20*time.Millisecond)

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		service.Run(ctx)
	}()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if eventCount(t, pool, rule.ID) == 1 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if count := eventCount(t, pool, rule.ID); count != 1 {
		t.Fatalf("定时评估未生成事件: %d", count)
	}
	if err := service.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("Close 后 Run 未停止")
	}
}
