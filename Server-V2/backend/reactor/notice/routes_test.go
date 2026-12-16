package reactornotice

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
)

// withRouteParam 让直接调用 handler 的测试也能读到 chi 的路径参数。
func withRouteParam(r *http.Request, key, value string) *http.Request {
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add(key, value)
	return r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rctx))
}

type fakeNoticeStore struct {
	active   []*notice
	query    activeNoticeQuery
	err      error
	markOK   bool
	markedID int64
	markUser string
}

func (f *fakeNoticeStore) Create(context.Context, createNoticeFields, *string) (*notice, error) {
	return nil, f.err
}

func (f *fakeNoticeStore) List(context.Context, noticeListFilter) ([]*notice, int64, error) {
	return nil, 0, f.err
}

func (f *fakeNoticeStore) Get(context.Context, int64) (*notice, error) {
	return nil, f.err
}

func (f *fakeNoticeStore) Update(context.Context, int64, noticePatch, *string) (*notice, error) {
	return nil, f.err
}

func (f *fakeNoticeStore) Delete(context.Context, int64) (*notice, error) {
	return nil, f.err
}

func (f *fakeNoticeStore) ListActive(_ context.Context, query activeNoticeQuery) ([]*notice, error) {
	f.query = query
	return f.active, f.err
}

func (f *fakeNoticeStore) MarkRead(_ context.Context, noticeID int64, userID string, _ time.Time) (bool, error) {
	f.markedID = noticeID
	f.markUser = userID
	return f.markOK, f.err
}

func TestServeActiveNoticesSerializesPayload(t *testing.T) {
	updatedAt := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	store := &fakeNoticeStore{active: []*notice{{
		ID:        9,
		TitleZh:   "服务将在今晚暂停",
		BodyZh:    "请提前保存。",
		Level:     LevelCritical,
		Display:   DisplayDialog,
		Audience:  AudienceAll,
		Published: true,
		UpdatedAt: updatedAt,
	}}}
	service := &Service{store: store, now: func() time.Time { return updatedAt }}

	recorder := httptest.NewRecorder()
	service.serveActiveNotices(
		recorder,
		httptest.NewRequest(http.MethodGet, "/api/v1/notices/active?platform=desktop", nil),
		"user-1",
	)

	if recorder.Code != http.StatusOK {
		t.Fatalf("状态码不符合预期: %d，body=%s", recorder.Code, recorder.Body.String())
	}
	if got := recorder.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("公告必须禁用缓存，实际 %q", got)
	}
	if store.query.Audience != AudienceDesktop {
		t.Fatalf("platform 未透传到查询: %+v", store.query)
	}
	// 已阅过滤依赖这个用户；丢失就会把所有人读过的公告继续下发。
	if store.query.UserID != "user-1" {
		t.Fatalf("未按当前用户查询: %+v", store.query)
	}
	if store.query.Limit != maxActiveNotices {
		t.Fatalf("应使用单次下发上限，实际 %d", store.query.Limit)
	}

	var payload struct {
		Notices  []publicNotice `json:"notices"`
		Revision string         `json:"revision"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatalf("响应不是合法 JSON: %v", err)
	}
	if len(payload.Notices) != 1 {
		t.Fatalf("公告条数不符合预期: %d", len(payload.Notices))
	}
	item := payload.Notices[0]
	if item.DedupeKey != "notice:9:1797328800" {
		t.Fatalf("dedupeKey 不符合预期: %q", item.DedupeKey)
	}
	if item.Level != LevelCritical || item.Display != DisplayDialog {
		t.Fatalf("级别或展示方式丢失: %+v", item)
	}
	if payload.Revision != "1-1797328800" {
		t.Fatalf("revision 不符合预期: %q", payload.Revision)
	}
}

func TestServeActiveNoticesRejectsUnknownPlatform(t *testing.T) {
	service := &Service{store: &fakeNoticeStore{}, now: time.Now}
	recorder := httptest.NewRecorder()
	service.serveActiveNotices(
		recorder,
		httptest.NewRequest(http.MethodGet, "/api/v1/notices/active?platform=mobile", nil),
		"user-1",
	)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("非法 platform 应返回 400，实际 %d", recorder.Code)
	}
}

func TestServeActiveNoticesWithoutStoreFails(t *testing.T) {
	service := &Service{now: time.Now}
	recorder := httptest.NewRecorder()
	service.serveActiveNotices(
		recorder,
		httptest.NewRequest(http.MethodGet, "/api/v1/notices/active", nil),
		"user-1",
	)
	if recorder.Code != http.StatusInternalServerError {
		t.Fatalf("数据库未就绪应返回 500，实际 %d", recorder.Code)
	}
}

func TestServeActiveNoticesEmptyListUsesZeroRevision(t *testing.T) {
	store := &fakeNoticeStore{}
	service := &Service{store: store, now: time.Now}
	recorder := httptest.NewRecorder()
	service.serveActiveNotices(
		recorder,
		httptest.NewRequest(http.MethodGet, "/api/v1/notices/active", nil),
		"user-1",
	)
	if recorder.Code != http.StatusOK {
		t.Fatalf("空列表应返回 200，实际 %d", recorder.Code)
	}
	var payload struct {
		Notices  []publicNotice `json:"notices"`
		Revision string         `json:"revision"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatalf("响应不是合法 JSON: %v", err)
	}
	if payload.Notices == nil || len(payload.Notices) != 0 {
		t.Fatalf("空列表应序列化为 []，实际 %#v", payload.Notices)
	}
	if payload.Revision != "0-0" {
		t.Fatalf("空列表 revision 不符合预期: %q", payload.Revision)
	}
	if store.query.Audience != "" {
		t.Fatalf("未传 platform 时不应按受众过滤，实际 %q", store.query.Audience)
	}
}

func TestServeActiveNoticesStoreErrorSurfaces(t *testing.T) {
	store := &fakeNoticeStore{err: errors.New("db down")}
	service := &Service{store: store, now: time.Now}
	recorder := httptest.NewRecorder()
	service.serveActiveNotices(
		recorder,
		httptest.NewRequest(http.MethodGet, "/api/v1/notices/active", nil),
		"user-1",
	)
	if recorder.Code < http.StatusInternalServerError {
		t.Fatalf("存储错误应映射为 5xx，实际 %d", recorder.Code)
	}
}

func TestAgentHandlersRequireIdentity(t *testing.T) {
	service := &Service{store: &fakeNoticeStore{}, now: time.Now}

	active := httptest.NewRecorder()
	service.agentActiveNotices(active, httptest.NewRequest(http.MethodGet, "/api/v1/notices/active", nil))
	if active.Code != http.StatusUnauthorized {
		t.Fatalf("无身份请求应 401，实际 %d", active.Code)
	}

	read := httptest.NewRecorder()
	service.agentMarkNoticeRead(read, httptest.NewRequest(http.MethodPost, "/api/v1/notices/7/read", nil))
	if read.Code != http.StatusUnauthorized {
		t.Fatalf("无身份已阅上报应 401，实际 %d", read.Code)
	}
}

func TestServeMarkNoticeReadRecordsUser(t *testing.T) {
	store := &fakeNoticeStore{markOK: true}
	service := &Service{store: store, now: time.Now}

	request := httptest.NewRequest(http.MethodPost, "/api/v1/notices/12/read", nil)
	request = withRouteParam(request, "id", "12")
	recorder := httptest.NewRecorder()
	service.serveMarkNoticeRead(recorder, request, "user-9")

	if recorder.Code != http.StatusOK {
		t.Fatalf("状态码不符合预期: %d，body=%s", recorder.Code, recorder.Body.String())
	}
	if store.markedID != 12 || store.markUser != "user-9" {
		t.Fatalf("已阅未记录到正确的公告/用户: id=%d user=%s", store.markedID, store.markUser)
	}
	var payload struct {
		Read     bool  `json:"read"`
		NoticeID int64 `json:"noticeId"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatalf("响应不是合法 JSON: %v", err)
	}
	if !payload.Read || payload.NoticeID != 12 {
		t.Fatalf("响应内容不符合预期: %+v", payload)
	}
}

func TestServeMarkNoticeReadRejectsMissingNotice(t *testing.T) {
	store := &fakeNoticeStore{markOK: false}
	service := &Service{store: store, now: time.Now}

	request := httptest.NewRequest(http.MethodPost, "/api/v1/notices/404/read", nil)
	request = withRouteParam(request, "id", "404")
	recorder := httptest.NewRecorder()
	service.serveMarkNoticeRead(recorder, request, "user-9")

	if recorder.Code != http.StatusNotFound {
		t.Fatalf("公告不存在应 404，实际 %d", recorder.Code)
	}
}

func TestServeMarkNoticeReadRejectsBadID(t *testing.T) {
	service := &Service{store: &fakeNoticeStore{markOK: true}, now: time.Now}
	request := httptest.NewRequest(http.MethodPost, "/api/v1/notices/abc/read", nil)
	request = withRouteParam(request, "id", "abc")
	recorder := httptest.NewRecorder()
	service.serveMarkNoticeRead(recorder, request, "user-9")
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("非法 id 应 400，实际 %d", recorder.Code)
	}
}

// 公开旁路是“登录拿不到令牌”时的兜底，必须只查 critical，且不带用户维度。
func TestPublicCriticalNoticesOnlyQueriesCritical(t *testing.T) {
	updatedAt := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	store := &fakeNoticeStore{active: []*notice{{
		ID:        3,
		TitleZh:   "服务已暂停",
		BodyZh:    "正在抢修。",
		Level:     LevelCritical,
		Display:   DisplayDialog,
		Audience:  AudienceAll,
		Published: true,
		UpdatedAt: updatedAt,
	}}}
	service := &Service{store: store, now: func() time.Time { return updatedAt }}

	recorder := httptest.NewRecorder()
	service.publicCriticalNotices(
		recorder,
		httptest.NewRequest(http.MethodGet, "/api/v1/notices/critical?platform=desktop", nil),
	)

	if recorder.Code != http.StatusOK {
		t.Fatalf("状态码不符合预期: %d，body=%s", recorder.Code, recorder.Body.String())
	}
	if store.query.Level != LevelCritical {
		t.Fatalf("公开旁路只能查 critical，实际 %q", store.query.Level)
	}
	if store.query.UserID != "" {
		t.Fatalf("公开旁路不该带用户维度，实际 %q", store.query.UserID)
	}
	if store.query.Audience != AudienceDesktop {
		t.Fatalf("platform 未透传: %+v", store.query)
	}

	var payload struct {
		Notices []publicNotice `json:"notices"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatalf("响应不是合法 JSON: %v", err)
	}
	if len(payload.Notices) != 1 || payload.Notices[0].ID != 3 {
		t.Fatalf("公开旁路返回内容不符合预期: %+v", payload.Notices)
	}
}

func TestPublicCriticalNoticesRejectsUnknownPlatform(t *testing.T) {
	service := &Service{store: &fakeNoticeStore{}, now: time.Now}
	recorder := httptest.NewRecorder()
	service.publicCriticalNotices(
		recorder,
		httptest.NewRequest(http.MethodGet, "/api/v1/notices/critical?platform=mobile", nil),
	)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("非法 platform 应 400，实际 %d", recorder.Code)
	}
}