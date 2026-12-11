package audit

import (
	"encoding/csv"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/go-chi/chi/v5"
)

// 权限与策略变更必须能看出改成了什么，凭证仍必须脱敏。
func TestPermissionChangeRedaction(t *testing.T) {
	data, err := params(json.RawMessage(`{
		"kind":"group","roles":["admin","user"],"groupIds":["g-1"],"uids":["u-1"],
		"computerUse":{"kind":"role","roles":["admin"]},
		"browserUse":{"kind":"off","roles":[]},
		"webAccess":{"kind":"group","groupIds":["g-1"]},
		"policies":[{"pluginId":"plugin-a","kind":"user","uids":["u-1"]}],
		"permissions":["admin:roles:read","admin:roles:update"],
		"expectedRevision":7,
		"defaultApprovalMode":"build","commandBlacklist":["rm -rf"],"egressAllowlist":["example.com"],
		"quota":{"monthlyTokenLimit":1000,"alertThresholds":[80,90]},
		"productDocsUrl":"https://example.com/docs",
		"login_name":"operator-a",
		"password":"secret-password","api_key":"secret-key","token":"secret-token"
	}`))
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err = json.Unmarshal(data, &out); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"kind", "roles", "groupIds", "uids", "computerUse", "browserUse", "webAccess", "policies", "permissions", "expectedRevision", "defaultApprovalMode", "commandBlacklist", "egressAllowlist", "quota", "productDocsUrl", "login_name"} {
		if out[key] == "[REDACTED]" {
			t.Errorf("%s 被误脱敏，权限变更内容不可读: %s", key, data)
		}
	}
	if strings.Contains(string(data), "secret-") {
		t.Fatalf("凭证未脱敏: %s", data)
	}
	if out["password"] != "[REDACTED]" || out["api_key"] != "[REDACTED]" || out["token"] != "[REDACTED]" {
		t.Fatalf("凭证字段必须脱敏: %s", data)
	}
}

func TestCSVText(t *testing.T) {
	for _, tc := range []struct {
		value any
		want  string
	}{
		{nil, ""},
		{"模型", "模型"},
		{json.Number("9007199254740993"), "9007199254740993"},
		{true, "true"},
		{map[string]any{"kind": "group"}, `{"kind":"group"}`},
	} {
		if got := text(tc.value); got != tc.want {
			t.Errorf("text(%v) = %q，期望 %q", tc.value, got, tc.want)
		}
	}
}

func TestDecodeItems(t *testing.T) {
	items, err := decodeItems([]byte(`{"total":1,"items":[{"action":"update","request_params":{"value":{"kind":"group"}}}]}`))
	if err != nil || len(items) != 1 || items[0]["action"] != "update" {
		t.Fatalf("解析分页结果错误: %v %v", items, err)
	}
	if items, err = decodeItems([]byte(`{"total":0,"items":[]}`)); err != nil || len(items) != 0 {
		t.Fatalf("空结果错误: %v %v", items, err)
	}
}

func TestExportCSV(t *testing.T) {
	s, actor := fixture(t)
	router := chi.NewRouter()
	router.Use(logging.HTTP(s.logger))
	router.Use(s.Middleware(func(*http.Request) Actor { return actor }))
	s.RegisterMemberReads(memberscope.AdminOnly(router.Get))
	router.Put("/interface-mode-policy", func(w http.ResponseWriter, r *http.Request) {
		// 审计中间件靠 TeeReader 捕获请求体，handler 不读完就拿不到内容。
		_, _ = io.Copy(io.Discard, r.Body)
		w.WriteHeader(204)
	})
	body := `{"kind":"group","groupIds":["g-1"],"password":"secret-password"}`
	r := httptest.NewRequest("PUT", "/interface-mode-policy", strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(httptest.NewRecorder(), r)

	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest("GET", "/audits?format=csv", nil))
	if w.Code != 200 || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/csv") {
		t.Fatalf("导出响应错误: %d %s", w.Code, w.Header().Get("Content-Type"))
	}
	if disposition := w.Header().Get("Content-Disposition"); !strings.Contains(disposition, "audit-logs-") {
		t.Fatalf("导出缺少文件名: %q", disposition)
	}
	if w.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatal("导出必须禁止缓存")
	}
	raw := w.Body.String()
	if !strings.HasPrefix(raw, "\xEF\xBB\xBF") {
		t.Fatal("CSV 缺少 UTF-8 BOM")
	}
	rows, err := csv.NewReader(strings.NewReader(strings.TrimPrefix(raw, "\xEF\xBB\xBF"))).ReadAll()
	if err != nil || len(rows) != 2 {
		t.Fatalf("CSV 解析失败: %v %v", rows, err)
	}
	if len(rows[0]) != len(exportHeader) || rows[0][0] != exportHeader[0] {
		t.Fatalf("表头不一致: %v", rows[0])
	}
	line := strings.Join(rows[1], ",")
	if !strings.Contains(line, "interface-mode-policy") || !strings.Contains(line, "g-1") {
		t.Fatalf("导出应包含权限变更内容: %s", line)
	}
	if strings.Contains(line, "secret-password") {
		t.Fatalf("导出泄露凭证: %s", line)
	}
	w = httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest("GET", "/audits?format=csv&category=unknown", nil))
	if w.Code != 400 {
		t.Fatalf("非法筛选必须拒绝导出: %d", w.Code)
	}
}
