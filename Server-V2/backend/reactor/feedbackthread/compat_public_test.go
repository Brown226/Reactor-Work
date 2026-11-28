package reactorfeedbackthread

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type compatMemoryStorage struct {
	mu   sync.Mutex
	data map[string][]byte
}

func newCompatMemoryStorage() *compatMemoryStorage {
	return &compatMemoryStorage{data: make(map[string][]byte)}
}

func (s *compatMemoryStorage) Put(_ context.Context, key string, data []byte, _ string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data[key] = bytes.Clone(data)
	return nil
}

func (s *compatMemoryStorage) Get(_ context.Context, key string) (io.ReadCloser, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	data, ok := s.data[key]
	if !ok {
		return nil, os.ErrNotExist
	}
	return io.NopCloser(bytes.NewReader(bytes.Clone(data))), nil
}

func (s *compatMemoryStorage) Delete(_ context.Context, key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.data, key)
	return nil
}

func (s *compatMemoryStorage) Ping(context.Context) error { return nil }

func newFeedbackCompatTest(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行反馈兼容数据库测试")
	}
	ctx := t.Context()
	root, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_feedback_compat_" + strings.ReplaceAll(uuid.NewString(), "-", "")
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
			role text NOT NULL DEFAULT 'user',
			status text NOT NULL DEFAULT 'active',
			deleted_at timestamptz
		)`); err != nil {
		t.Fatal(err)
	}
	for _, migration := range []string{
		"../../migrations/000009_feedbacks.up.sql",
		"../../migrations/000072_reactor_feedback_messages.up.sql",
		"../../migrations/000079_reactor_feedback_compat_schema.up.sql",
		"../../migrations/000080_reactor_feedback_compat_backfill.up.sql",
	} {
		sql, err := os.ReadFile(migration)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, string(sql)); err != nil {
			t.Fatalf("执行迁移 %s: %v", migration, err)
		}
	}
	if _, err := pool.Exec(ctx, `
		CREATE TABLE oauth_grants (
			id uuid PRIMARY KEY,
			user_id uuid NOT NULL REFERENCES users (id),
			client_id text NOT NULL,
			revoked_at timestamptz,
			expires_at timestamptz NOT NULL
		);
		CREATE TABLE oauth_tokens (
			id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
			user_id uuid NOT NULL REFERENCES users (id),
			client_id text NOT NULL,
			access_token_hash text NOT NULL UNIQUE,
			refresh_token_hash text NOT NULL UNIQUE,
			access_expires_at timestamptz NOT NULL,
			refresh_expires_at timestamptz NOT NULL,
			revoked_at timestamptz,
			grant_id uuid NOT NULL REFERENCES oauth_grants (id)
		)`); err != nil {
		t.Fatal(err)
	}
	service := NewWithPool(pool)
	service.storage = newCompatMemoryStorage()
	return service, pool
}

func compatRequest(t *testing.T, handler http.Handler, method, path string, body any, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var reader io.Reader
	switch value := body.(type) {
	case nil:
		reader = nil
	case []byte:
		reader = bytes.NewReader(value)
	case string:
		reader = strings.NewReader(value)
	default:
		data, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(data)
	}
	request := httptest.NewRequest(method, path, reader)
	request.Header.Set("Content-Type", "application/json")
	for key, value := range headers {
		request.Header.Set(key, value)
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	return recorder
}

func seedCompatToken(t *testing.T, pool *pgxpool.Pool) (userID, token string) {
	t.Helper()
	ctx := t.Context()
	userID = uuid.NewString()
	token = "compat-token-" + uuid.NewString()
	if _, err := pool.Exec(ctx, `INSERT INTO users (id, name, email) VALUES ($1, '令牌用户', $2)`,
		userID, userID+"@example.test"); err != nil {
		t.Fatal(err)
	}
	grantID := uuid.NewString()
	if _, err := pool.Exec(ctx, `INSERT INTO oauth_grants (id, user_id, client_id, expires_at)
		VALUES ($1, $2, 'monkeyai-desktop', now() + interval '2 hours')`, grantID, userID); err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256([]byte(token))
	if _, err := pool.Exec(ctx, `INSERT INTO oauth_tokens (
		user_id, client_id, access_token_hash, refresh_token_hash,
		access_expires_at, refresh_expires_at, grant_id)
		VALUES ($1, 'monkeyai-desktop', $2, $3, now() + interval '1 hour', now() + interval '2 hours', $4)`,
		userID, hex.EncodeToString(digest[:]), "refresh-"+uuid.NewString(), grantID); err != nil {
		t.Fatal(err)
	}
	return userID, token
}

func TestAnonymousLegacyFeedbackSubmitAndHistory(t *testing.T) {
	service, pool := newFeedbackCompatTest(t)
	router := newCompatRouter(service)
	body := map[string]any{
		"title":      "匿名问题",
		"device_mid": "device-anonymous-1",
		"content": map[string]any{
			"description": "匿名提交的复现步骤",
			"category":    "usage",
			"function":    "UI布局 / 交互",
			"severity":    "P2",
		},
		"contact": "anonymous@example.test",
		"environment": map[string]any{
			"appVersion": "1.2.3",
			"osPlatform": "win32",
			"source":     "desktop",
		},
	}
	response := compatRequest(t, router, http.MethodPost, "/api/v1/feedback/ticket", body,
		map[string]string{"X-Device-Mid": "device-anonymous-1"})
	if response.Code != http.StatusCreated {
		t.Fatalf("匿名提交 status=%d body=%s", response.Code, response.Body.String())
	}
	var detail legacyTicketDetail
	if err := json.Unmarshal(response.Body.Bytes(), &detail); err != nil {
		t.Fatal(err)
	}
	if detail.Status != "已提交" || detail.Content.Category != "usage" || detail.Content.Severity != "P2-中" {
		t.Fatalf("匿名提交响应错误: %+v", detail)
	}
	var userID *string
	var category, state, legacyType, legacyStatus, severity, deviceMID, title string
	if err := pool.QueryRow(t.Context(), `SELECT user_id::text, category, state, legacy_type,
		legacy_status, severity, device_mid, title FROM feedbacks WHERE id = $1`,
		detail.TicketID).Scan(&userID, &category, &state, &legacyType, &legacyStatus, &severity, &deviceMID, &title); err != nil {
		t.Fatal(err)
	}
	if userID != nil || category != "experience" || state != "new" || legacyType != "usage" ||
		legacyStatus != "已提交" || severity != "P2-中" || deviceMID != "device-anonymous-1" || title != "匿名问题" {
		t.Fatalf("匿名落库错误: user=%v category=%s state=%s type=%s status=%s severity=%s device=%s title=%s",
			userID, category, state, legacyType, legacyStatus, severity, deviceMID, title)
	}

	history := compatRequest(t, router, http.MethodGet, "/api/v1/feedback/ticket?mine=1", nil,
		map[string]string{"X-Device-Mid": "device-anonymous-1"})
	if history.Code != http.StatusOK {
		t.Fatalf("历史列表 status=%d body=%s", history.Code, history.Body.String())
	}
	var listed struct {
		Items []legacyTicketSummary `json:"items"`
	}
	if err := json.Unmarshal(history.Body.Bytes(), &listed); err != nil {
		t.Fatal(err)
	}
	if len(listed.Items) != 1 || listed.Items[0].TicketID != detail.TicketID {
		t.Fatalf("匿名历史不可见: %s", history.Body.String())
	}
	otherDevice := compatRequest(t, router, http.MethodGet, "/api/v1/feedback/ticket?mine=1", nil,
		map[string]string{"X-Device-Mid": "device-other"})
	var otherList struct {
		Items []legacyTicketSummary `json:"items"`
	}
	if err := json.Unmarshal(otherDevice.Body.Bytes(), &otherList); err != nil {
		t.Fatal(err)
	}
	if len(otherList.Items) != 0 {
		t.Fatalf("其他设备看到了匿名历史: %s", otherDevice.Body.String())
	}
}

func TestLegacyFeedbackTokenAttribution(t *testing.T) {
	service, pool := newFeedbackCompatTest(t)
	router := newCompatRouter(service)
	userID, token := seedCompatToken(t, pool)
	body := map[string]any{
		"title":   "登录用户问题",
		"content": map[string]any{"description": "带令牌提交", "category": "bug"},
	}
	response := compatRequest(t, router, http.MethodPost, "/api/v1/feedback/ticket", body,
		map[string]string{"Authorization": "Bearer " + token})
	if response.Code != http.StatusCreated {
		t.Fatalf("令牌提交 status=%d body=%s", response.Code, response.Body.String())
	}
	var detail legacyTicketDetail
	if err := json.Unmarshal(response.Body.Bytes(), &detail); err != nil {
		t.Fatal(err)
	}
	var storedUserID, reporterUID, reporterDisplay *string
	if err := pool.QueryRow(t.Context(), `SELECT user_id::text, reporter_uid, reporter_display
		FROM feedbacks WHERE id = $1`, detail.TicketID).Scan(&storedUserID, &reporterUID, &reporterDisplay); err != nil {
		t.Fatal(err)
	}
	if storedUserID == nil || *storedUserID != userID || reporterUID == nil || *reporterUID != userID ||
		reporterDisplay == nil || *reporterDisplay != "令牌用户" {
		t.Fatalf("令牌归属错误: user=%v reporter=%v display=%v", storedUserID, reporterUID, reporterDisplay)
	}
	history := compatRequest(t, router, http.MethodGet, "/api/v1/feedback/ticket?mine=1", nil,
		map[string]string{"Authorization": "Bearer " + token})
	if history.Code != http.StatusOK || !strings.Contains(history.Body.String(), detail.TicketID) {
		t.Fatalf("令牌历史不可见: %d %s", history.Code, history.Body.String())
	}
}

func TestLegacyAdminNineStatusTransitionsAndEvents(t *testing.T) {
	service, pool := newFeedbackCompatTest(t)
	router := newCompatRouter(service)
	response := compatRequest(t, router, http.MethodPost, "/api/v1/feedback/ticket", map[string]any{
		"title": "状态流转", "content": map[string]any{"description": "状态流转测试", "category": "bug"},
	}, nil)
	if response.Code != http.StatusCreated {
		t.Fatalf("创建工单 status=%d body=%s", response.Code, response.Body.String())
	}
	var detail legacyTicketDetail
	if err := json.Unmarshal(response.Body.Bytes(), &detail); err != nil {
		t.Fatal(err)
	}
	actor := &compatUser{ID: uuid.NewString(), Name: "管理员", Role: "admin"}
	for _, status := range legacyStatuses {
		target := status
		ticket, err := service.compatPatchTicket(t.Context(), detail.TicketID, compatTicketPatch{
			Status: &target, Actor: actor,
		})
		if err != nil {
			t.Fatalf("流转到 %s: %v", status, err)
		}
		wantState, _ := legacyStatusToInternal(status)
		if ticket.displayStatus() != status || ticket.State != wantState {
			t.Fatalf("状态 %s 落库=%s/%s", status, ticket.displayStatus(), ticket.State)
		}
	}
	var eventCount int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM feedback_events
		WHERE feedback_id = $1 AND type = 'status_changed'`, detail.TicketID).Scan(&eventCount); err != nil {
		t.Fatal(err)
	}
	// 初始状态就是「已提交」，第一次流转到同一状态不应写变更事件。
	if eventCount != len(legacyStatuses)-1 {
		t.Fatalf("状态事件数=%d，期望 %d", eventCount, len(legacyStatuses)-1)
	}
}

func TestLegacyAttachmentUploadAndDownload(t *testing.T) {
	service, _ := newFeedbackCompatTest(t)
	router := newCompatRouter(service)
	response := compatRequest(t, router, http.MethodPost, "/api/v1/feedback/ticket", map[string]any{
		"title": "附件测试", "content": map[string]any{"description": "上传日志", "category": "bug"},
	}, nil)
	var detail legacyTicketDetail
	if err := json.Unmarshal(response.Body.Bytes(), &detail); err != nil {
		t.Fatal(err)
	}
	upload := compatRequest(t, router, http.MethodPut,
		"/api/v1/feedback/ticket/"+detail.TicketID+"/attachment?kind=log",
		[]byte("compat log content"),
		map[string]string{"X-File-Name": "reactor.log", "Content-Type": "text/plain"})
	if upload.Code != http.StatusCreated {
		t.Fatalf("日志上传 status=%d body=%s", upload.Code, upload.Body.String())
	}
	var uploaded struct {
		AttachmentID string `json:"attachment_id"`
	}
	if err := json.Unmarshal(upload.Body.Bytes(), &uploaded); err != nil {
		t.Fatal(err)
	}
	download := compatRequest(t, router, http.MethodGet,
		"/api/v1/feedback/ticket/"+detail.TicketID+"/attachments/"+uploaded.AttachmentID, nil, nil)
	if download.Code != http.StatusOK || download.Body.String() != "compat log content" {
		t.Fatalf("日志下载 status=%d body=%q", download.Code, download.Body.String())
	}
	if download.Header().Get("Content-Type") != "text/plain" ||
		!strings.Contains(download.Header().Get("Content-Disposition"), "reactor.log") {
		t.Fatalf("日志下载头错误: %v", download.Header())
	}
	rejected := compatRequest(t, router, http.MethodPut,
		"/api/v1/feedback/ticket/"+detail.TicketID+"/attachment?kind=other",
		[]byte("exe"), map[string]string{"X-File-Name": "bad.exe"})
	if rejected.Code != http.StatusBadRequest {
		t.Fatalf("非法后缀 status=%d body=%s", rejected.Code, rejected.Body.String())
	}
}

func TestLegacyStatusTriggerFollowsV2StateChanges(t *testing.T) {
	service, pool := newFeedbackCompatTest(t)
	router := newCompatRouter(service)
	response := compatRequest(t, router, http.MethodPost, "/api/v1/feedback/ticket", map[string]any{
		"title": "触发器测试", "content": map[string]any{"description": "触发器", "category": "bug"},
	}, nil)
	var detail legacyTicketDetail
	if err := json.Unmarshal(response.Body.Bytes(), &detail); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(t.Context(), `UPDATE feedbacks SET state = 'resolved' WHERE id = $1`, detail.TicketID); err != nil {
		t.Fatal(err)
	}
	var legacyStatus string
	if err := pool.QueryRow(t.Context(), `SELECT legacy_status FROM feedbacks WHERE id = $1`, detail.TicketID).Scan(&legacyStatus); err != nil {
		t.Fatal(err)
	}
	if legacyStatus != "已解决" {
		t.Fatalf("V2 state 变化未同步旧状态: %s", legacyStatus)
	}
	if _, err := pool.Exec(t.Context(), `UPDATE feedbacks SET state = 'new', legacy_status = '开发中' WHERE id = $1`, detail.TicketID); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(t.Context(), `SELECT legacy_status FROM feedbacks WHERE id = $1`, detail.TicketID).Scan(&legacyStatus); err != nil {
		t.Fatal(err)
	}
	if legacyStatus != "开发中" {
		t.Fatalf("显式旧状态被触发器覆盖: %s", legacyStatus)
	}
}

func newCompatRouter(service *Service) http.Handler {
	router := chi.NewRouter()
	service.RegisterPublic(router)
	service.RegisterAdmin(router)
	return router
}
