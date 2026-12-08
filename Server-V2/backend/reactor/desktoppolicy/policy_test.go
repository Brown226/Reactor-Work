package reactordesktoppolicy

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/mcp"
	"github.com/go-chi/chi/v5"
)

func stringPointer(value string) *string { return &value }
func int64Pointer(value int64) *int64    { return &value }
func thresholdsPointer(values []int) *[]int {
	return &values
}

func TestDefaultPolicy(t *testing.T) {
	policy := defaultPolicy()
	if policy.DefaultApprovalMode != "build" {
		t.Fatalf("默认模式=%s", policy.DefaultApprovalMode)
	}
	if policy.CommandBlacklist == nil || policy.EgressAllowlist == nil {
		t.Fatal("默认列表必须是非 nil 空数组")
	}
	if policy.Quota.MonthlyTokenLimit != nil || !slices.Equal(policy.Quota.AlertThresholds, []int{80, 100}) {
		t.Fatalf("默认额度异常: %+v", policy.Quota)
	}
	if policy.ProductDocsURL != nil {
		t.Fatalf("默认文档地址=%v", policy.ProductDocsURL)
	}
	raw, err := json.Marshal(policy)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"defaultApprovalMode":"build","commandBlacklist":[],"egressAllowlist":[],"quota":{"monthlyTokenLimit":null,"alertThresholds":[80,100]},"productDocsUrl":null}`
	if string(raw) != want {
		t.Fatalf("默认 JSON=%s", raw)
	}
}

func TestNormalizePolicy(t *testing.T) {
	policy, err := normalizePolicy(policyInput{
		DefaultApprovalMode: stringPointer(" readonly "),
		CommandBlacklist:    []string{" rm -rf ", "rm -rf", "", "git push"},
		EgressAllowlist:     []string{" example.com ", "example.com"},
		Quota: &quotaInput{
			MonthlyTokenLimit: int64Pointer(1200),
			AlertThresholds:   thresholdsPointer([]int{80, 80, 100}),
		},
		ProductDocsURL: stringPointer("https://docs.example.com/policy"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if policy.DefaultApprovalMode != "plan" {
		t.Fatalf("旧模式未映射: %s", policy.DefaultApprovalMode)
	}
	if !slices.Equal(policy.CommandBlacklist, []string{"rm -rf", "git push"}) {
		t.Fatalf("命令黑名单=%v", policy.CommandBlacklist)
	}
	if !slices.Equal(policy.EgressAllowlist, []string{"example.com"}) {
		t.Fatalf("出网白名单=%v", policy.EgressAllowlist)
	}
	if policy.Quota.MonthlyTokenLimit == nil || *policy.Quota.MonthlyTokenLimit != 1200 {
		t.Fatalf("额度=%+v", policy.Quota)
	}
	if !slices.Equal(policy.Quota.AlertThresholds, []int{80, 100}) {
		t.Fatalf("阈值=%v", policy.Quota.AlertThresholds)
	}
	if policy.ProductDocsURL == nil || *policy.ProductDocsURL != "https://docs.example.com/policy" {
		t.Fatalf("文档地址=%v", policy.ProductDocsURL)
	}

	for input, want := range map[string]string{
		"review":   "plan",
		"balanced": "build",
		"strict":   "edit",
		"trust":    "yolo",
		"YOLO":     "yolo",
	} {
		value, err := normalizeApprovalMode(input)
		if err != nil || value != want {
			t.Fatalf("模式 %s 归一化=%s err=%v", input, value, err)
		}
	}
}

func TestNormalizePolicyRejectsInvalidInput(t *testing.T) {
	longURL := "https://example.com/" + strings.Repeat("a", 501)
	tooManyCommands := make([]string, maxListEntries+1)
	for index := range tooManyCommands {
		tooManyCommands[index] = "command-" + strconv.Itoa(index)
	}
	tooManyThresholds := []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}
	cases := []policyInput{
		{DefaultApprovalMode: stringPointer("")},
		{DefaultApprovalMode: stringPointer("unknown")},
		{CommandBlacklist: tooManyCommands},
		{Quota: &quotaInput{MonthlyTokenLimit: int64Pointer(0)}},
		{Quota: &quotaInput{AlertThresholds: thresholdsPointer([]int{-1})}},
		{Quota: &quotaInput{AlertThresholds: thresholdsPointer([]int{101})}},
		{Quota: &quotaInput{AlertThresholds: thresholdsPointer(tooManyThresholds)}},
		{ProductDocsURL: stringPointer("ftp://example.com/docs")},
		{ProductDocsURL: stringPointer("")},
		{ProductDocsURL: stringPointer(longURL)},
	}
	for index, input := range cases {
		if _, err := normalizePolicy(input); err == nil {
			t.Fatalf("非法策略 %d 未被拒绝", index)
		}
	}
}

func TestNormalizeStoredPolicyFallsBack(t *testing.T) {
	raw := []byte(`{"defaultApprovalMode":"trust","commandBlacklist":[" a ","a",""],"egressAllowlist":null,"quota":{"monthlyTokenLimit":-1,"alertThresholds":[80,101,80,20]},"productDocsUrl":"ftp://example.com"}`)
	policy, err := normalizeStoredPolicy(raw)
	if err != nil {
		t.Fatal(err)
	}
	if policy.DefaultApprovalMode != "yolo" {
		t.Fatalf("模式=%s", policy.DefaultApprovalMode)
	}
	if !slices.Equal(policy.CommandBlacklist, []string{"a"}) {
		t.Fatalf("命令黑名单=%v", policy.CommandBlacklist)
	}
	if !slices.Equal(policy.EgressAllowlist, []string{}) {
		t.Fatalf("出网白名单=%v", policy.EgressAllowlist)
	}
	if policy.Quota.MonthlyTokenLimit != nil {
		t.Fatalf("负额度未被丢弃: %+v", policy.Quota)
	}
	if !slices.Equal(policy.Quota.AlertThresholds, []int{80, 20}) {
		t.Fatalf("阈值=%v", policy.Quota.AlertThresholds)
	}
	if policy.ProductDocsURL != nil {
		t.Fatalf("非法文档地址未丢弃: %v", policy.ProductDocsURL)
	}

	policy, err = normalizeStoredPolicy([]byte(`{"defaultApprovalMode":"bad"}`))
	if err != nil {
		t.Fatal(err)
	}
	if policy.DefaultApprovalMode != "build" || !slices.Equal(policy.Quota.AlertThresholds, []int{80, 100}) {
		t.Fatalf("缺失字段未回落默认: %+v", policy)
	}
}

func TestDerivePolicyVersion(t *testing.T) {
	policy := defaultPolicy()
	if version := derivePolicyVersion(nil, policy); len(version) != 32 {
		t.Fatalf("版本长度=%d", len(version))
	}
	if derivePolicyVersion(nil, policy) != derivePolicyVersion(nil, policy) {
		t.Fatal("无记录时版本必须稳定")
	}
	updatedAt := time.Date(2026, 11, 28, 10, 0, 0, 123456000, time.UTC)
	version := derivePolicyVersion(&updatedAt, policy)
	content, err := json.Marshal(policy)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(updatedAt.Format(time.RFC3339Nano) + "\n" + string(content)))
	want := hex.EncodeToString(sum[:])[:32]
	if version != want {
		t.Fatalf("版本=%s want=%s", version, want)
	}
	changed := policy
	changed.CommandBlacklist = []string{"rm -rf"}
	if derivePolicyVersion(&updatedAt, changed) == version {
		t.Fatal("策略内容变化版本必须变化")
	}
	later := updatedAt.Add(time.Second)
	if derivePolicyVersion(&later, policy) == version {
		t.Fatal("更新时间变化版本必须变化")
	}
}

func TestDerivePolicyVersionIncludesManagedMcp(t *testing.T) {
	policy := defaultPolicy()
	updatedAt := time.Date(2026, 11, 28, 10, 0, 0, 0, time.UTC)
	base := derivePolicyVersionWithManaged(&updatedAt, policy, []mcp.ManagedMcpServer{})
	blocked := derivePolicyVersionWithManaged(&updatedAt, policy, []mcp.ManagedMcpServer{{
		ID: "connector", Name: "crm", DisplayName: "CRM", Type: "http", Enabled: true,
		ToolPolicy:        map[string]mcp.ToolPolicy{"delete": mcp.ToolPolicyBlock},
		DefaultToolPolicy: mcp.ToolPolicyAsk, UpdatedAt: "2026-11-28T10:00:00Z",
	}})
	if base == blocked {
		t.Fatal("托管 MCP 策略变化必须改变 policyVersion")
	}
	if derivePolicyVersionWithManaged(&updatedAt, policy, []mcp.ManagedMcpServer{{
		ID: "connector", Name: "crm", DisplayName: "CRM", Type: "http", Enabled: true,
		ToolPolicy:        map[string]mcp.ToolPolicy{"delete": mcp.ToolPolicyBlock},
		DefaultToolPolicy: mcp.ToolPolicyAsk, UpdatedAt: "2026-11-28T10:00:00Z",
	}}) != blocked {
		t.Fatal("同一托管策略的 policyVersion 必须稳定")
	}
}

func TestDerivePolicyVersionIncludesDevelopmentCapability(t *testing.T) {
	policy := defaultPolicy()
	updatedAt := time.Date(2026, 11, 28, 10, 0, 0, 0, time.UTC)
	developer := derivePolicyVersionWithCapabilities(&updatedAt, policy, nil, true)
	office := derivePolicyVersionWithCapabilities(&updatedAt, policy, nil, false)
	if developer == office {
		t.Fatal("收回开发者权限必须改变 policyVersion，否则已开会话的授权不失效")
	}
	if derivePolicyVersionWithCapabilities(&updatedAt, policy, nil, true) != developer {
		t.Fatal("同一能力的 policyVersion 必须稳定")
	}
}

type interfaceModeStub struct {
	modes          []string
	cuaAllowed     bool
	browserAllowed bool
	blockedPlugins []string
	err            error
}

func (stub interfaceModeStub) AllowedModesFor(context.Context, identity.User) ([]string, bool, error) {
	return stub.modes, slices.Contains(stub.modes, "coding"), stub.err
}

func (stub interfaceModeStub) ComputerUseAllowedFor(context.Context, identity.User) (bool, error) {
	return stub.cuaAllowed, stub.err
}

func (stub interfaceModeStub) BrowserUseAllowedFor(context.Context, identity.User) (bool, error) {
	return stub.browserAllowed, stub.err
}

func (stub interfaceModeStub) BlockedPluginsFor(context.Context, identity.User) ([]string, error) {
	return stub.blockedPlugins, stub.err
}

func TestComputerUseAllowedFor(t *testing.T) {
	service := New()
	// 未注入解析器：fail-closed（默认禁止）。
	allowed, err := service.computerUseAllowedFor(context.Background(), identity.User{ID: "user"})
	if err != nil || allowed {
		t.Fatalf("未注入应按禁止处理: allowed=%v err=%v", allowed, err)
	}
	service.WithInterfaceMode(interfaceModeStub{modes: []string{"office"}, cuaAllowed: true})
	allowed, err = service.computerUseAllowedFor(context.Background(), identity.User{ID: "user"})
	if err != nil || !allowed {
		t.Fatalf("解析器结果=%v err=%v", allowed, err)
	}
}

func TestDevelopmentAllowedFor(t *testing.T) {
	service := New()
	// 未注入解析器：fail-closed，按办公账号处理。
	allowed, err := service.developmentAllowedFor(context.Background(), identity.User{ID: "user"})
	if err != nil || allowed {
		t.Fatalf("未注入应按关闭处理: allowed=%v err=%v", allowed, err)
	}
	service.WithInterfaceMode(interfaceModeStub{modes: []string{"office"}})
	allowed, err = service.developmentAllowedFor(context.Background(), identity.User{ID: "user"})
	if err != nil || allowed {
		t.Fatalf("未命中开发者受众应按关闭处理: allowed=%v err=%v", allowed, err)
	}
	service.WithInterfaceMode(interfaceModeStub{modes: []string{"office", "coding"}})
	allowed, err = service.developmentAllowedFor(context.Background(), identity.User{ID: "user"})
	if err != nil || !allowed {
		t.Fatalf("命中开发者受众应放行: allowed=%v err=%v", allowed, err)
	}
}

func TestAllowedModesFor(t *testing.T) {
	service := New()
	modes, err := service.allowedModesFor(context.Background(), identity.User{ID: "user"})
	if err != nil || !slices.Equal(modes, []string{"office"}) {
		t.Fatalf("未注入兜底=%v err=%v", modes, err)
	}
	service.WithInterfaceMode(interfaceModeStub{modes: []string{"office", "coding"}})
	modes, err = service.allowedModesFor(context.Background(), identity.User{ID: "user"})
	if err != nil || !slices.Equal(modes, []string{"office", "coding"}) {
		t.Fatalf("解析器结果=%v err=%v", modes, err)
	}
	modes[0] = "changed"
	again, _ := service.allowedModesFor(context.Background(), identity.User{ID: "user"})
	if again[0] != "office" {
		t.Fatal("allowedInterfaceModes 不应共享可变数组")
	}
}

func TestRoutesRegistered(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	New().RegisterAgent(router)
	for _, route := range []struct{ method, path string }{
		{http.MethodGet, "/desktop-policy"},
		{http.MethodPut, "/desktop-policy"},
		{http.MethodGet, "/desktop/policy"},
	} {
		if !router.Match(chi.NewRouteContext(), route.method, route.path) {
			t.Fatalf("路由未注册: %s %s", route.method, route.path)
		}
	}
}

func TestPolicyValidationDoesNotRequireDatabase(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	for _, body := range []string{
		`{"defaultApprovalMode":"unknown"}`,
		`{"productDocsUrl":"ftp://example.com"}`,
		`{"quota":{"alertThresholds":[101]}}`,
		`{"commandBlacklist":"not-array"}`,
	} {
		request := httptest.NewRequest(http.MethodPut, "/desktop-policy", strings.NewReader(body))
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, request)
		if recorder.Code != http.StatusBadRequest {
			t.Fatalf("body=%s status=%d %s", body, recorder.Code, recorder.Body.String())
		}
	}
}

func TestBlockedPluginsFor(t *testing.T) {
	service := New()
	// 未注入解析器：不限制（装配缺失不该把所有人的插件关掉）。
	blocked, err := service.blockedPluginsFor(context.Background(), identity.User{ID: "user"})
	if err != nil || len(blocked) != 0 {
		t.Fatalf("未注入应按不限制处理: blocked=%v err=%v", blocked, err)
	}
	service.WithInterfaceMode(interfaceModeStub{blockedPlugins: []string{"jupyter-notebook@x"}})
	blocked, err = service.blockedPluginsFor(context.Background(), identity.User{ID: "user"})
	if err != nil || len(blocked) != 1 || blocked[0] != "jupyter-notebook@x" {
		t.Fatalf("应透传解析器结果: blocked=%v err=%v", blocked, err)
	}
	// nil 要归一成空数组，避免客户端拿到 null。
	service.WithInterfaceMode(interfaceModeStub{blockedPlugins: nil})
	blocked, err = service.blockedPluginsFor(context.Background(), identity.User{ID: "user"})
	if err != nil || blocked == nil {
		t.Fatalf("nil 应归一为空数组: blocked=%v err=%v", blocked, err)
	}
}
