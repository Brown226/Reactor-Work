package reactorplatformops

import (
	"context"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func newPlatformOpsTest(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行平台运营数据库测试")
	}
	ctx := t.Context()
	root, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_platform_ops_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	quoted := pgx.Identifier{schema}.Sanitize()
	if _, err := root.Exec(ctx, "CREATE SCHEMA "+quoted); err != nil {
		_ = root.Close(ctx)
		t.Fatal(err)
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		_ = root.Close(ctx)
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		_ = root.Close(ctx)
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		if _, err := root.Exec(context.Background(), "DROP SCHEMA "+quoted+" CASCADE"); err != nil {
			t.Errorf("清理测试 schema: %v", err)
		}
		_ = root.Close(context.Background())
	})

	if _, err := pool.Exec(ctx, `
		CREATE TABLE users (
			id uuid PRIMARY KEY,
			name text NOT NULL DEFAULT '',
			email text NOT NULL DEFAULT '',
			role text NOT NULL DEFAULT 'user'
		);
		CREATE TABLE groups (
			id uuid PRIMARY KEY,
			parent_id uuid,
			name text NOT NULL DEFAULT '',
			created_at timestamptz NOT NULL DEFAULT now(),
			deleted_at timestamptz
		);
		CREATE TABLE group_users (
			group_id uuid NOT NULL,
			user_id uuid NOT NULL,
			created_at timestamptz NOT NULL DEFAULT now(),
			removed_at timestamptz
		);
		CREATE TABLE sessions (
			id uuid PRIMARY KEY,
			owner_user_id uuid NOT NULL,
			client_type text NOT NULL,
			group_id uuid,
			client_version text,
			started_at timestamptz NOT NULL,
			last_active_at timestamptz,
			last_live_report_at timestamptz,
			deleted_at timestamptz,
			purged_at timestamptz,
			placeholder boolean NOT NULL DEFAULT false
		);
		CREATE TABLE models (
			id uuid PRIMARY KEY,
			model_id text NOT NULL,
			display_name text NOT NULL DEFAULT ''
		);
		CREATE TABLE model_calls (
			id uuid PRIMARY KEY,
			user_id uuid NOT NULL,
			model_id uuid NOT NULL,
			session_id uuid,
			status text NOT NULL,
			input_tokens bigint NOT NULL DEFAULT 0,
			output_tokens bigint NOT NULL DEFAULT 0,
			usage_known boolean NOT NULL DEFAULT true,
			client_type text,
			started_at timestamptz NOT NULL
		);
		CREATE TABLE billing_transactions (
			id uuid NOT NULL,
			user_id uuid,
			session_id uuid,
			category text NOT NULL,
			resource_id uuid,
			item_name text NOT NULL DEFAULT '',
			status text NOT NULL,
			amount numeric(24,6),
			usage jsonb,
			started_at timestamptz NOT NULL,
			completed_at timestamptz,
			PRIMARY KEY (id, started_at)
		) PARTITION BY RANGE (started_at);
		CREATE TABLE billing_transactions_default PARTITION OF billing_transactions DEFAULT;
		CREATE TABLE audits (
			id uuid PRIMARY KEY,
			actor_user_id uuid,
			occurred_at timestamptz NOT NULL
		);
		CREATE TABLE browser_sessions (
			id uuid PRIMARY KEY,
			user_id uuid NOT NULL,
			created_at timestamptz NOT NULL,
			expires_at timestamptz NOT NULL,
			revoked_at timestamptz
		);
		CREATE TABLE oauth_grants (
			id uuid PRIMARY KEY,
			user_id uuid NOT NULL,
			client_id text NOT NULL,
			purpose text NOT NULL DEFAULT 'user',
			created_at timestamptz NOT NULL
		);
		CREATE TABLE endpoints (
			id uuid PRIMARY KEY,
			user_id uuid NOT NULL,
			status text NOT NULL,
			created_at timestamptz NOT NULL,
			last_seen_at timestamptz,
			last_reported_at timestamptz
		)`); err != nil {
		t.Fatal(err)
	}
	up, err := os.ReadFile("../../migrations/000075_reactor_platform_ops_indexes.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(up)); err != nil {
		t.Fatal(err)
	}
	service := NewWithPool(pool).
		WithNow(func() time.Time { return time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC) }).
		WithLocation(time.FixedZone("Asia/Shanghai", 8*60*60))
	return service, pool
}

func platformExec(t *testing.T, pool *pgxpool.Pool, query string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), query, args...); err != nil {
		t.Fatal(err)
	}
}

func TestPlatformOpsPostgres(t *testing.T) {
	service, pool := newPlatformOpsTest(t)
	ctx := t.Context()
	user1 := uuid.NewString()
	user2 := uuid.NewString()
	rootGroup := uuid.NewString()
	childGroup := uuid.NewString()
	sessionDesktop := uuid.NewString()
	sessionWeb := uuid.NewString()
	model1 := uuid.NewString()
	model2 := uuid.NewString()

	platformExec(t, pool, `INSERT INTO users (id,name,email,role) VALUES ($1,'张三','zhang@example.test','user')`, user1)
	platformExec(t, pool, `INSERT INTO users (id,name,email,role) VALUES ($1,'李四','li@example.test','admin')`, user2)
	platformExec(t, pool, `INSERT INTO groups (id,name) VALUES ($1,'总部')`, rootGroup)
	platformExec(t, pool, `INSERT INTO groups (id,parent_id,name) VALUES ($1,$2,'研发部')`, childGroup, rootGroup)
	platformExec(t, pool, `INSERT INTO models (id,model_id,display_name) VALUES ($1,'upstream-one','模型一')`, model1)
	platformExec(t, pool, `INSERT INTO models (id,model_id,display_name) VALUES ($1,'upstream-two','模型二')`, model2)

	at := func(hour, minute int) time.Time {
		return time.Date(2026, 11, 28, hour, minute, 0, 0, time.UTC)
	}
	platformExec(t, pool, `INSERT INTO sessions
		(id,owner_user_id,client_type,group_id,client_version,started_at,last_active_at)
		VALUES ($1,$2,'desktop',$3,'1.2.3',$4,$5)`,
		sessionDesktop, user1, childGroup, at(10, 0), at(10, 30))
	platformExec(t, pool, `INSERT INTO sessions
		(id,owner_user_id,client_type,group_id,client_version,started_at,last_active_at)
		VALUES ($1,$2,'web',$3,'web-1',$4,$5)`,
		sessionWeb, user2, rootGroup, at(11, 0), at(11, 10))

	insertCall := func(id string, user, model string, session *string, status string, input, output int64, started time.Time) {
		platformExec(t, pool, `INSERT INTO model_calls
			(id,user_id,model_id,session_id,status,input_tokens,output_tokens,usage_known,started_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8)`,
			id, user, model, session, status, input, output, started)
	}
	desktopSession := sessionDesktop
	webSession := sessionWeb
	insertCall(uuid.NewString(), user1, model1, &desktopSession, "succeeded", 100, 50, at(10, 5))
	insertCall(uuid.NewString(), user1, model1, &desktopSession, "failed", 20, 10, at(10, 10))
	insertCall(uuid.NewString(), user1, model1, &desktopSession, "running", 0, 0, at(10, 50))
	insertCall(uuid.NewString(), user2, model2, &webSession, "succeeded", 30, 0, at(11, 5))
	insertCall(uuid.NewString(), user1, model2, nil, "succeeded", 10, 5, at(9, 30))

	insertCharge := func(user, model string, session *string, category, status, amount string, occurred time.Time) {
		platformExec(t, pool, `INSERT INTO billing_transactions
			(id,user_id,session_id,category,resource_id,status,amount,started_at,completed_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)`,
			uuid.NewString(), user, session, category, model, status, amount, occurred)
	}
	insertCharge(user1, model1, &desktopSession, "model", "settled", "10", at(10, 6))
	insertCharge(user2, model2, &webSession, "model", "settled", "5", at(11, 6))
	insertCharge(user1, model2, nil, "model", "settled", "2", at(9, 31))
	insertCharge(user1, model1, &desktopSession, "tool", "settled", "100", at(10, 7))
	insertCharge(user1, model1, &desktopSession, "model", "released", "999", at(10, 8))
	platformExec(t, pool, `INSERT INTO audits (id,actor_user_id,occurred_at) VALUES ($1,$2,$3)`,
		uuid.NewString(), user2, at(11, 20))
	platformExec(t, pool, `INSERT INTO browser_sessions (id,user_id,created_at,expires_at) VALUES ($1,$2,$3,$4)`,
		uuid.NewString(), user2, at(11, 0), at(23, 0))
	platformExec(t, pool, `INSERT INTO oauth_grants (id,user_id,client_id,purpose,created_at) VALUES ($1,$2,'monkeyai-desktop','user',$3)`,
		uuid.NewString(), user1, at(10, 0))
	platformExec(t, pool, `INSERT INTO oauth_grants (id,user_id,client_id,purpose,created_at) VALUES ($1,$2,'monkeyai-mobile','user',$3)`,
		uuid.NewString(), user2, at(11, 0))

	window := window{Range: "24h", From: at(0, 0), To: at(12, 0)}
	overview, err := service.loadOverview(ctx, window)
	if err != nil {
		t.Fatal(err)
	}
	for name, bucket := range map[string]Bucket{
		"desktop":  overview.Desktop,
		"web":      overview.Web,
		"untagged": overview.Untagged,
	} {
		t.Logf("%s: %+v", name, bucket)
	}
	if overview.Desktop.Requests != 3 || overview.Desktop.Tokens != 180 || overview.Desktop.SuccessfulCalls != 1 ||
		overview.Desktop.CompletedCalls != 2 || overview.Desktop.SuccessRate != 0.5 ||
		overview.Desktop.Sessions != 1 || overview.Desktop.Credits != "10.000000" ||
		overview.Desktop.ActiveUsers != 1 || overview.Desktop.Logins != 1 {
		t.Fatalf("desktop 聚合异常: %+v", overview.Desktop)
	}
	if overview.Web.Requests != 1 || overview.Web.Tokens != 30 || overview.Web.SuccessRate != 1 ||
		overview.Web.Sessions != 1 || overview.Web.Credits != "5.000000" ||
		overview.Web.ActiveUsers != 1 || overview.Web.Logins != 1 {
		t.Fatalf("web 聚合异常: %+v", overview.Web)
	}
	if overview.Untagged.Requests != 1 || overview.Untagged.Tokens != 15 || overview.Untagged.SuccessRate != 1 ||
		overview.Untagged.Sessions != 0 || overview.Untagged.Credits != "2.000000" ||
		overview.Untagged.ActiveUsers != 0 || overview.Untagged.Logins != 1 {
		t.Fatalf("untagged 聚合异常: %+v", overview.Untagged)
	}
	if overview.Totals.Requests != 5 || overview.Totals.Tokens != 225 ||
		overview.Totals.SuccessfulCalls != 3 || overview.Totals.CompletedCalls != 4 ||
		overview.Totals.SuccessRate != 0.75 || overview.Totals.Credits != "17.000000" ||
		overview.Totals.ActiveUsers != 2 || overview.Totals.Logins != 3 || overview.Totals.Sessions != 2 {
		t.Fatalf("总计聚合异常: %+v", overview.Totals)
	}
	if overview.Coverage.UntaggedRatio != 0.2 {
		t.Fatalf("未打标占比异常: %+v", overview.Coverage)
	}
	if overview.Coverage.Since == nil || !overview.Coverage.Since.Equal(at(9, 30)) {
		t.Fatalf("覆盖起点异常: %+v", overview.Coverage)
	}

	series, err := service.loadSeries(ctx, window, "requests", "day")
	if err != nil {
		t.Fatal(err)
	}
	expected := map[string]float64{"desktop": 3, "web": 1, "untagged": 1}
	for platform, want := range expected {
		points := series[platform]
		if len(points) != 1 || points[0].Value != want {
			t.Fatalf("%s 日序列异常: %+v", platform, points)
		}
		if points[0].Bucket != "2026-11-27T16:00:00Z" || points[0].Label != "2026-11-28" {
			t.Fatalf("%s 日桶时区异常: %+v", platform, points[0])
		}
	}
	tokenSeries, err := service.loadSeries(ctx, window, "tokens", "day")
	if err != nil {
		t.Fatal(err)
	}
	for platform, want := range map[string]float64{"desktop": 180, "web": 30, "untagged": 15} {
		if points := tokenSeries[platform]; len(points) != 1 || points[0].Value != want {
			t.Fatalf("%s Token 序列异常: %+v", platform, points)
		}
	}
	creditSeries, err := service.loadSeries(ctx, window, "credits", "day")
	if err != nil {
		t.Fatal(err)
	}
	for platform, want := range map[string]float64{"desktop": 10, "web": 5, "untagged": 2} {
		if points := creditSeries[platform]; len(points) != 1 || points[0].Value != want {
			t.Fatalf("%s 费用序列异常: %+v", platform, points)
		}
	}
	activeSeries, err := service.loadSeries(ctx, window, "active", "hour")
	if err != nil {
		t.Fatal(err)
	}
	if len(activeSeries["desktop"]) == 0 || activeSeries["desktop"][0].Value != 1 ||
		activeSeries["desktop"][0].Label != "2026-11-28 18:00" {
		t.Fatalf("活跃小时序列异常: %+v", activeSeries["desktop"])
	}

	heatmap, err := service.loadHeatmap(ctx, window)
	if err != nil {
		t.Fatal(err)
	}
	if cell := findHeatmapCell(t, heatmap["desktop"], 5, 18); cell != 3 {
		t.Fatalf("desktop 热力图异常: %+v", heatmap["desktop"])
	}
	if cell := findHeatmapCell(t, heatmap["web"], 5, 19); cell != 1 {
		t.Fatalf("web 热力图异常: %+v", heatmap["web"])
	}
	if cell := findHeatmapCell(t, heatmap["untagged"], 5, 17); cell != 1 {
		t.Fatalf("untagged 热力图异常: %+v", heatmap["untagged"])
	}

	sessions, total, err := service.loadSessionRows(ctx, window, "desktop", nil, 50, 0)
	if err != nil || total != 1 || len(sessions) != 1 {
		t.Fatalf("desktop 会话异常: total=%d items=%+v err=%v", total, sessions, err)
	}
	if sessions[0].DeptPath == nil || *sessions[0].DeptPath != "总部 / 研发部" ||
		sessions[0].ClientVersion == nil || *sessions[0].ClientVersion != "1.2.3" ||
		sessions[0].UserAgent != nil {
		t.Fatalf("会话字段异常: %+v", sessions[0])
	}
	webRows, webTotal, err := service.loadSessionRows(ctx, window, "web", nil, 50, 0)
	if err != nil || webTotal != 1 || len(webRows) != 1 {
		t.Fatalf("web 会话异常: total=%d items=%+v err=%v", webTotal, webRows, err)
	}
	userRows, userTotal, err := service.loadSessionRows(ctx, window, "desktop", &user1, 50, 0)
	if err != nil || userTotal != 1 || len(userRows) != 1 {
		t.Fatalf("uid 过滤异常: total=%d items=%+v err=%v", userTotal, userRows, err)
	}
	pagedSessions, pagedTotal, err := service.loadSessionRows(ctx, window, "", nil, 1, 1)
	if err != nil || pagedTotal != 2 || len(pagedSessions) != 1 {
		t.Fatalf("会话分页异常: total=%d items=%+v err=%v", pagedTotal, pagedSessions, err)
	}

	models, modelTotal, err := service.loadModelRows(ctx, window, "", 50, 0)
	if err != nil || modelTotal != 2 || len(models) != 2 {
		t.Fatalf("模型聚合异常: total=%d items=%+v err=%v", modelTotal, models, err)
	}
	if models[0].Name != "模型一" || models[0].Requests != 3 || models[0].Tokens != 180 ||
		models[0].Credits != "10.000000" || models[0].SuccessRate != 0.5 {
		t.Fatalf("模型一聚合异常: %+v", models[0])
	}
	if models[1].Name != "模型二" || models[1].Requests != 2 || models[1].Tokens != 45 ||
		models[1].Credits != "7.000000" || models[1].SuccessRate != 1 {
		t.Fatalf("模型二聚合异常: %+v", models[1])
	}
	desktopModels, desktopModelTotal, err := service.loadModelRows(ctx, window, "desktop", 50, 0)
	if err != nil || desktopModelTotal != 1 || len(desktopModels) != 1 || desktopModels[0].ModelID != model1 {
		t.Fatalf("模型平台过滤异常: total=%d items=%+v err=%v", desktopModelTotal, desktopModels, err)
	}

	users, userTotal2, err := service.loadUserRows(ctx, window, "", "", 50, 0)
	if err != nil || userTotal2 != 2 || len(users) != 2 {
		t.Fatalf("用户聚合异常: total=%d items=%+v err=%v", userTotal2, users, err)
	}
	if users[0].UserID != user2 && users[0].UserID != user1 {
		t.Fatalf("用户聚合返回未知用户: %+v", users)
	}
	var first, second UserRow
	for _, user := range users {
		if user.UserID == user1 {
			first = user
		} else {
			second = user
		}
	}
	if first.Requests != 4 || first.Tokens != 195 || first.Credits != "12.000000" ||
		first.Sessions != 1 || first.SuccessRate != 0.6667 {
		t.Fatalf("用户一聚合异常: %+v", first)
	}
	if second.Requests != 1 || second.Tokens != 30 || second.Credits != "5.000000" ||
		second.Sessions != 1 || second.SuccessRate != 1 {
		t.Fatalf("用户二聚合异常: %+v", second)
	}
	webUsers, webUserTotal, err := service.loadUserRows(ctx, window, "web", "", 50, 0)
	if err != nil || webUserTotal != 1 || len(webUsers) != 1 || webUsers[0].UserID != user2 {
		t.Fatalf("用户平台过滤异常: total=%d items=%+v err=%v", webUserTotal, webUsers, err)
	}

	now := time.Now().UTC()
	platformExec(t, pool, `INSERT INTO endpoints (id,user_id,status,created_at,last_seen_at) VALUES ($1,$2,'active',$3,$4)`,
		uuid.NewString(), user1, now.Add(-time.Hour), now.Add(-time.Minute))
	platformExec(t, pool, `INSERT INTO browser_sessions (id,user_id,created_at,expires_at) VALUES ($1,$2,$3,$4)`,
		uuid.NewString(), user2, now.Add(-time.Minute), now.Add(time.Hour))
	platformExec(t, pool, `INSERT INTO audits (id,actor_user_id,occurred_at) VALUES ($1,$2,$3)`,
		uuid.NewString(), user2, now.Add(-time.Minute))
	desktopPresence, webPresence, err := service.loadPresence(ctx, 15)
	if err != nil || desktopPresence < 1 || webPresence < 1 {
		t.Fatalf("presence 异常: desktop=%d web=%d err=%v", desktopPresence, webPresence, err)
	}

	down, err := os.ReadFile("../../migrations/000075_reactor_platform_ops_indexes.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(down)); err != nil {
		t.Fatal(err)
	}
	var remaining *string
	if err := pool.QueryRow(ctx, `SELECT to_regclass('billing_transactions_model_settled_idx')::text`).Scan(&remaining); err != nil {
		t.Fatal(err)
	}
	if remaining != nil {
		t.Fatalf("down 后索引仍存在: %v", *remaining)
	}
}

// 调用自带的 client_type 优先于会话归属：新数据不再依赖会话上报。
func TestPlatformOpsCallClientTypeWins(t *testing.T) {
	service, pool := newPlatformOpsTest(t)
	ctx := t.Context()
	user := uuid.NewString()
	desktopSession := uuid.NewString()
	webSession := uuid.NewString()
	model := uuid.NewString()
	at := time.Date(2026, 11, 28, 10, 0, 0, 0, time.UTC)

	platformExec(t, pool, `INSERT INTO users (id,name,email,role) VALUES ($1,'张三','zhang@example.test','user')`, user)
	platformExec(t, pool, `INSERT INTO models (id,model_id,display_name) VALUES ($1,'upstream','模型')`, model)
	// 两个会话的 client_type 与实际调用来源故意相反，只有 model_calls.client_type 说了算。
	platformExec(t, pool, `INSERT INTO sessions (id,owner_user_id,client_type,started_at,last_active_at)
		VALUES ($1,$2,'desktop',$3,$3)`, desktopSession, user, at)
	platformExec(t, pool, `INSERT INTO sessions (id,owner_user_id,client_type,started_at,last_active_at)
		VALUES ($1,$2,'web',$3,$3)`, webSession, user, at)

	insertCall := func(clientType *string, session *string) {
		platformExec(t, pool, `INSERT INTO model_calls
			(id,user_id,model_id,session_id,status,input_tokens,output_tokens,usage_known,client_type,started_at)
			VALUES ($1,$2,$3,$4,'succeeded',10,0,true,$5,$6)`,
			uuid.NewString(), user, model, session, clientType, at)
	}
	web, desktop, mobile, legacy := "web", "desktop", "mobile", (*string)(nil)
	insertCall(&web, &desktopSession)    // 会话说 desktop，调用说 web → web
	insertCall(&desktop, &webSession)    // 会话说 web，调用说 desktop → desktop
	insertCall(&mobile, &desktopSession) // 非两端 → untagged
	insertCall(legacy, &desktopSession)  // 历史数据 → 回退会话 desktop

	window := window{Range: "24h", From: at.Add(-time.Hour), To: at.Add(time.Hour)}
	overview, err := service.loadOverview(ctx, window)
	if err != nil {
		t.Fatal(err)
	}
	if overview.Desktop.Requests != 2 || overview.Web.Requests != 1 || overview.Untagged.Requests != 1 {
		t.Fatalf("按调用来源归类异常: desktop=%+v web=%+v untagged=%+v",
			overview.Desktop, overview.Web, overview.Untagged)
	}
	if overview.Approximation.UsagePlatform != "model-call-client-type" {
		t.Fatalf("口径标识异常: %q", overview.Approximation.UsagePlatform)
	}
	if overview.Coverage.UntaggedRatio != 0.25 {
		t.Fatalf("未打标占比异常: %+v", overview.Coverage)
	}
}

func TestUsageReportPostgres(t *testing.T) {
	service, pool := newPlatformOpsTest(t)
	ctx := t.Context()
	user1 := uuid.NewString()
	user2 := uuid.NewString()
	user3 := uuid.NewString()
	group1 := uuid.NewString()
	group2 := uuid.NewString()
	sessionDesktop := uuid.NewString()
	sessionWeb := uuid.NewString()
	model1 := uuid.NewString()
	model2 := uuid.NewString()

	platformExec(t, pool, `INSERT INTO users (id,name,email,role) VALUES
		($1,'张三','zhang@example.test','user'),
		($2,'李四','li@example.test','user'),
		($3,'王五','wang@example.test','user')`, user1, user2, user3)
	platformExec(t, pool, `INSERT INTO groups (id,name,created_at) VALUES
		($1,'研发部','2026-01-01T00:00:00Z'),
		($2,'平台部','2026-02-01T00:00:00Z')`, group1, group2)
	platformExec(t, pool, `INSERT INTO group_users (group_id,user_id,created_at) VALUES
		($1,$3,'2026-01-01T00:00:00Z'),
		($2,$3,'2026-02-01T00:00:00Z'),
		($2,$4,'2026-02-02T00:00:00Z')`, group1, group2, user1, user2)
	platformExec(t, pool, `INSERT INTO sessions
		(id,owner_user_id,client_type,group_id,client_version,started_at,last_active_at)
		VALUES
		($1,$3,'desktop',$5,'1.0.0','2026-11-27T15:30:00Z','2026-11-27T15:40:00Z'),
		($2,$4,'web',$6,'web','2026-11-27T16:10:00Z','2026-11-27T16:10:00Z')`,
		sessionDesktop, sessionWeb, user1, user2, group1, group2)

	insertCall := func(user, model string, session *string, status string, input, output int, started string) {
		platformExec(t, pool, `INSERT INTO model_calls
			(id,user_id,model_id,session_id,status,input_tokens,output_tokens,usage_known,started_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8)`,
			uuid.NewString(), user, model, session, status, input, output, started)
	}
	insertCall(user1, model1, &sessionDesktop, "succeeded", 100, 50, "2026-11-27T15:30:00Z")
	insertCall(user1, model2, &sessionDesktop, "failed", 20, 10, "2026-11-27T15:40:00Z")
	insertCall(user2, model2, &sessionWeb, "succeeded", 30, 0, "2026-11-27T16:10:00Z")
	insertCall(user3, model1, nil, "succeeded", 10, 5, "2026-11-27T16:20:00Z")
	insertCall(user1, model1, &sessionDesktop, "succeeded", 999, 999, "2026-11-26T10:00:00Z")

	insertCharge := func(user, model string, session *string, category, status, amount, itemName, occurred string) {
		platformExec(t, pool, `INSERT INTO billing_transactions
			(id,user_id,session_id,category,resource_id,status,amount,item_name,started_at,completed_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)`,
			uuid.NewString(), user, session, category, model, status, amount, itemName, occurred)
	}
	insertCharge(user1, model1, &sessionDesktop, "model", "settled", "10", "模型一", "2026-11-27T15:31:00Z")
	insertCharge(user1, model2, &sessionDesktop, "model", "settled", "2.5", "模型二", "2026-11-27T15:41:00Z")
	insertCharge(user2, model2, &sessionWeb, "model", "settled", "5", "模型二", "2026-11-27T16:11:00Z")
	insertCharge(user3, model1, nil, "model", "settled", "1", "模型一", "2026-11-27T16:21:00Z")
	insertCharge(user1, model1, &sessionDesktop, "tool", "settled", "100", "工具", "2026-11-27T15:42:00Z")

	window := window{
		Range: "custom",
		From:  time.Date(2026, 11, 26, 16, 0, 0, 0, time.UTC),
		To:    time.Date(2026, 11, 28, 16, 0, 0, 0, time.UTC),
	}

	groupReport, err := service.loadUsageReport(ctx, window, "group", "", "", 20, 0)
	if err != nil {
		t.Fatal(err)
	}
	if groupReport.Total != 3 || len(groupReport.Items) != 3 {
		t.Fatalf("分组数量异常: %+v", groupReport)
	}
	group1Row := usageRowByKey(t, groupReport.Items, group1)
	if group1Row.Name != "研发部" || group1Row.Requests != 2 || group1Row.Tokens != 180 ||
		group1Row.SettledCredits != "12.500000" || group1Row.ActiveUsers != 1 ||
		group1Row.SuccessRate != 0.5 {
		t.Fatalf("主分组聚合异常: %+v", group1Row)
	}
	group2Row := usageRowByKey(t, groupReport.Items, group2)
	if group2Row.Requests != 1 || group2Row.Tokens != 30 || group2Row.SettledCredits != "5.000000" {
		t.Fatalf("第二分组聚合异常: %+v", group2Row)
	}
	rootRow := usageRowByKey(t, groupReport.Items, usageRootGroupKey)
	if rootRow.Requests != 1 || rootRow.Tokens != 15 || rootRow.SettledCredits != "1.000000" {
		t.Fatalf("未分组聚合异常: %+v", rootRow)
	}
	var groupRequests, groupTokens int64
	groupCredits := new(big.Rat)
	for _, row := range groupReport.Items {
		groupRequests += row.Requests
		groupTokens += row.Tokens
		if err := addCredits(groupCredits, row.SettledCredits); err != nil {
			t.Fatal(err)
		}
	}
	if groupRequests != 4 || groupTokens != 225 || formatCredits(groupCredits) != "18.500000" {
		t.Fatalf("分组总额重复或丢失: requests=%d tokens=%d credits=%s", groupRequests, groupTokens, formatCredits(groupCredits))
	}

	modelReport, err := service.loadUsageReport(ctx, window, "model", "", "", 20, 0)
	if err != nil {
		t.Fatal(err)
	}
	model1Row := usageRowByKey(t, modelReport.Items, model1)
	if model1Row.Name != "模型一" || model1Row.Requests != 2 || model1Row.Tokens != 165 || model1Row.SettledCredits != "11.000000" ||
		model1Row.ActiveUsers != 2 || model1Row.Detail == nil || *model1Row.Detail != model1 {
		t.Fatalf("模型聚合异常: %+v", model1Row)
	}
	model2Row := usageRowByKey(t, modelReport.Items, model2)
	if model2Row.Requests != 2 || model2Row.Tokens != 60 || model2Row.SettledCredits != "7.500000" {
		t.Fatalf("模型二聚合异常: %+v", model2Row)
	}

	userReport, err := service.loadUsageReport(ctx, window, "user", "", "", 20, 0)
	if err != nil {
		t.Fatal(err)
	}
	user1Row := usageRowByKey(t, userReport.Items, user1)
	if user1Row.Name != "张三" || user1Row.Requests != 2 || user1Row.Tokens != 180 ||
		user1Row.SettledCredits != "12.500000" || user1Row.ActiveUsers != 1 ||
		user1Row.Detail == nil || *user1Row.Detail != "zhang@example.test" {
		t.Fatalf("用户聚合异常: %+v", user1Row)
	}
	searchReport, err := service.loadUsageReport(ctx, window, "user", "", "li@example", 20, 0)
	if err != nil || searchReport.Total != 1 || len(searchReport.Items) != 1 || searchReport.Items[0].Key != user2 {
		t.Fatalf("搜索/分页异常: %+v %v", searchReport, err)
	}

	dateReport, err := service.loadUsageReport(ctx, window, "date", "", "", 20, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(dateReport.Items) != 2 || dateReport.Items[0].Key != "2026-11-27" ||
		dateReport.Items[0].Requests != 2 || dateReport.Items[0].Tokens != 180 ||
		dateReport.Items[1].Key != "2026-11-28" || dateReport.Items[1].Tokens != 45 {
		t.Fatalf("本地日期分桶异常: %+v", dateReport.Items)
	}

	desktopReport, err := service.loadUsageReport(ctx, window, "user", "desktop", "", 20, 0)
	if err != nil || desktopReport.Total != 1 || len(desktopReport.Items) != 1 ||
		desktopReport.Items[0].Key != user1 || desktopReport.Items[0].SettledCredits != "12.500000" {
		t.Fatalf("平台过滤异常: %+v %v", desktopReport, err)
	}
	pageReport, err := service.loadUsageReport(ctx, window, "group", "", "", 1, 1)
	if err != nil || pageReport.Total != 3 || len(pageReport.Items) != 1 ||
		pageReport.Items[0].Key != group2 {
		t.Fatalf("分页异常: %+v %v", pageReport, err)
	}
	emptyPage, err := service.loadUsageReport(ctx, window, "group", "", "", 20, 10)
	if err != nil || emptyPage.Total != 3 || len(emptyPage.Items) != 0 {
		t.Fatalf("越界分页异常: %+v %v", emptyPage, err)
	}

	httpWindow, err := parseUsageWindow(
		httptest.NewRequest(http.MethodGet, "/?from=2026-11-27&to=2026-11-28", nil),
		service.generatedAt(),
		service.location(),
	)
	if err != nil || !httpWindow.From.Equal(window.From) || !httpWindow.To.Equal(window.To) {
		t.Fatalf("日期查询参数与分组时区不一致: %+v %v", httpWindow, err)
	}

	router := chi.NewRouter()
	service.RegisterAdmin(router)
	response := httptest.NewRecorder()
	router.ServeHTTP(
		response,
		httptest.NewRequest(http.MethodGet, "/metrics/usage?group_by=date&from=2026-11-27&to=2026-11-28&limit=20", nil),
	)
	if response.Code != http.StatusOK {
		t.Fatalf("用量 API 状态异常: %d %s", response.Code, response.Body.String())
	}
	var apiReport UsageReport
	if err := json.Unmarshal(response.Body.Bytes(), &apiReport); err != nil {
		t.Fatal(err)
	}
	if apiReport.GroupBy != "date" || apiReport.Range != "custom" ||
		apiReport.TimeZone != "Asia/Shanghai" || apiReport.Total != 2 ||
		len(apiReport.Items) != 2 {
		t.Fatalf("用量 API 响应异常: %+v", apiReport)
	}
}

func usageRowByKey(t *testing.T, rows []UsageRow, key string) UsageRow {
	t.Helper()
	for _, row := range rows {
		if row.Key == key {
			return row
		}
	}
	t.Fatalf("缺少用量分组 %s: %+v", key, rows)
	return UsageRow{}
}

func TestPlatformOpsEmpty(t *testing.T) {
	service, _ := newPlatformOpsTest(t)
	now := service.generatedAt()
	window, err := parseWindow(httptest.NewRequest(http.MethodGet, "/?range=7d", nil), now)
	if err != nil {
		t.Fatal(err)
	}
	overview, err := service.loadOverview(t.Context(), window)
	if err != nil {
		t.Fatal(err)
	}
	if overview.Coverage.Since != nil || overview.Coverage.UntaggedRatio != 0 {
		t.Fatalf("空库覆盖信息异常: %+v", overview.Coverage)
	}
	for name, bucket := range map[string]Bucket{
		"desktop": overview.Desktop, "web": overview.Web,
		"untagged": overview.Untagged, "totals": overview.Totals,
	} {
		if bucket.Credits != "0.000000" || bucket.Requests != 0 || bucket.Tokens != 0 ||
			bucket.ActiveUsers != 0 || bucket.Sessions != 0 || bucket.SuccessRate != 0 {
			t.Fatalf("%s 空桶异常: %+v", name, bucket)
		}
	}
	series, err := service.loadSeries(t.Context(), window, "requests", "day")
	if err != nil {
		t.Fatal(err)
	}
	heatmap, err := service.loadHeatmap(t.Context(), window)
	if err != nil {
		t.Fatal(err)
	}
	for _, platform := range []string{"desktop", "web", "untagged"} {
		if series[platform] == nil || len(series[platform]) != 0 {
			t.Fatalf("%s 空序列不是 []: %#v", platform, series[platform])
		}
		if heatmap[platform] == nil || len(heatmap[platform]) != 0 {
			t.Fatalf("%s 空热力图不是 []: %#v", platform, heatmap[platform])
		}
	}
	sessions, total, err := service.loadSessionRows(t.Context(), window, "", nil, 50, 0)
	if err != nil || total != 0 || sessions == nil || len(sessions) != 0 {
		t.Fatalf("空会话异常: total=%d items=%#v err=%v", total, sessions, err)
	}
	models, modelTotal, err := service.loadModelRows(t.Context(), window, "", 50, 0)
	if err != nil || modelTotal != 0 || models == nil || len(models) != 0 {
		t.Fatalf("空模型异常: total=%d items=%#v err=%v", modelTotal, models, err)
	}
	users, userTotal, err := service.loadUserRows(t.Context(), window, "", "", 50, 0)
	if err != nil || userTotal != 0 || users == nil || len(users) != 0 {
		t.Fatalf("空用户异常: total=%d items=%#v err=%v", userTotal, users, err)
	}
	desktop, web, err := service.loadPresence(t.Context(), 15)
	if err != nil || desktop != 0 || web != 0 {
		t.Fatalf("空在线快照异常: desktop=%d web=%d err=%v", desktop, web, err)
	}
}

func findHeatmapCell(t *testing.T, cells []HeatmapCell, weekday, hour int) int64 {
	t.Helper()
	for _, cell := range cells {
		if cell.Weekday == weekday && cell.Hour == hour {
			return cell.Value
		}
	}
	return 0
}
