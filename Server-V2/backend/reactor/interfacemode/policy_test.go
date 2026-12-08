package reactorinterfacemode

import (
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

const testUserID = "11111111-1111-1111-1111-111111111111"
const testGroupID = "22222222-2222-2222-2222-222222222222"

func TestNormalizePolicy(t *testing.T) {
	policy, err := normalizePolicy(policyInput{
		Kind: scopeRole, Roles: []string{" user ", "group_admin", "user"}, GroupIDs: []string{testGroupID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(policy.Roles, []string{"group_admin", "user"}) {
		t.Fatalf("roles=%v", policy.Roles)
	}
	if len(policy.GroupIDs) != 0 || len(policy.UIDs) != 0 {
		t.Fatalf("非当前 kind 的受众应清空: %+v", policy)
	}

	policy, err = normalizePolicy(policyInput{
		Kind: scopeGroup, GroupIDsSnake: []string{testGroupID, testGroupID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(policy.GroupIDs, []string{testGroupID}) {
		t.Fatalf("groupIds=%v", policy.GroupIDs)
	}

	policy, err = normalizePolicy(policyInput{
		ScopeKind: scopeGroup, ScopeGroupIDs: []string{testGroupID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(policy.GroupIDs, []string{testGroupID}) {
		t.Fatalf("scope_group_ids=%v", policy.GroupIDs)
	}

	policy, err = normalizePolicy(policyInput{
		ScopeKind: scopeRole, ScopeRoles: []string{"user"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(policy.Roles, []string{"user"}) {
		t.Fatalf("scope_roles=%v", policy.Roles)
	}

	policy, err = normalizePolicy(policyInput{
		Kind: scopeUser, UIDs: []string{testUserID}, Roles: []string{"user"}, GroupIDs: []string{testGroupID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(policy.UIDs, []string{testUserID}) || len(policy.Roles) != 0 || len(policy.GroupIDs) != 0 {
		t.Fatalf("user 策略残留其它受众: %+v", policy)
	}

	for _, input := range []policyInput{
		{Kind: "invalid"},
		{Kind: scopeRole},
		{Kind: scopeRole, Roles: []string{"platform_admin"}},
		{Kind: scopeGroup},
		{Kind: scopeGroup, GroupIDs: []string{"not-a-uuid"}},
		{Kind: scopeUser},
		{Kind: scopeUser, UIDs: []string{"not-a-uuid"}},
	} {
		if _, err := normalizePolicy(input); err == nil {
			t.Fatalf("非法策略未拒绝: %+v", input)
		}
	}
}

func TestComputerUseNormalize(t *testing.T) {
	// 缺 computerUse = 默认 off（默认禁止），不能继承界面模式的受众。
	policy, err := normalizePolicy(policyInput{Kind: scopeAll})
	if err != nil {
		t.Fatal(err)
	}
	if policy.ComputerUse.Kind != scopeOff || !slices.Equal(policy.ComputerUse.Roles, []string{}) {
		t.Fatalf("缺省电脑控制应 off: %+v", policy.ComputerUse)
	}

	policy, err = normalizePolicy(policyInput{
		Kind: scopeOff,
		ComputerUse: &computerUseInput{
			Kind:     scopeGroup,
			Roles:    []string{"admin"},
			GroupIDs: []string{testGroupID},
			UIDs:     []string{testUserID},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if policy.ComputerUse.Kind != scopeGroup ||
		!slices.Equal(policy.ComputerUse.GroupIDs, []string{testGroupID}) ||
		len(policy.ComputerUse.Roles) != 0 ||
		len(policy.ComputerUse.UIDs) != 0 {
		t.Fatalf("电脑控制受众异常: %+v", policy.ComputerUse)
	}

	if _, err := normalizePolicy(policyInput{
		Kind:        scopeOff,
		ComputerUse: &computerUseInput{Kind: scopeUser},
	}); err == nil {
		t.Fatal("电脑控制按用户开放但未选用户应拒绝")
	}
}

func TestComputerUseAllowed(t *testing.T) {
	cases := []struct {
		name   string
		policy Policy
		viewer Viewer
		want   bool
	}{
		{"管理员 off 恒可用", Policy{ComputerUse: ComputerUsePolicy{Kind: scopeOff}}, Viewer{Role: RoleAdmin}, true},
		{"普通用户 off", Policy{ComputerUse: ComputerUsePolicy{Kind: scopeOff}}, Viewer{Role: RoleUser}, false},
		{"all", Policy{ComputerUse: ComputerUsePolicy{Kind: scopeAll}}, Viewer{Role: RoleUser}, true},
		{"role 命中", Policy{ComputerUse: ComputerUsePolicy{Kind: scopeRole, Roles: []string{RoleUser}}}, Viewer{Role: RoleUser}, true},
		{"role 未命中", Policy{ComputerUse: ComputerUsePolicy{Kind: scopeRole, Roles: []string{RoleGroupAdmin}}}, Viewer{Role: RoleUser}, false},
		{"group 命中", Policy{ComputerUse: ComputerUsePolicy{Kind: scopeGroup, GroupIDs: []string{testGroupID}}}, Viewer{Role: RoleUser, GroupIDs: []string{testGroupID}}, true},
		{"group 未命中", Policy{ComputerUse: ComputerUsePolicy{Kind: scopeGroup, GroupIDs: []string{testGroupID}}}, Viewer{Role: RoleUser}, false},
		{"user 命中", Policy{ComputerUse: ComputerUsePolicy{Kind: scopeUser, UIDs: []string{testUserID}}}, Viewer{UserID: testUserID, Role: RoleUser}, true},
		{"user 未命中", Policy{ComputerUse: ComputerUsePolicy{Kind: scopeUser, UIDs: []string{testUserID}}}, Viewer{UserID: "33333333-3333-3333-3333-333333333333", Role: RoleUser}, false},
		{"脏 kind fail closed", Policy{ComputerUse: ComputerUsePolicy{Kind: "dept"}}, Viewer{Role: RoleUser}, false},
		// 界面模式受众与电脑控制受众互不影响。
		{"界面模式 all 不放大电脑控制", Policy{Kind: scopeAll, ComputerUse: ComputerUsePolicy{Kind: scopeOff}}, Viewer{Role: RoleUser}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ComputerUseAllowed(tc.policy, tc.viewer); got != tc.want {
				t.Fatalf("ComputerUseAllowed=%v, want %v", got, tc.want)
			}
		})
	}
}

func TestWebAccessAllowed(t *testing.T) {
	cases := []struct {
		name   string
		policy Policy
		viewer Viewer
		want   bool
	}{
		// 与桌面能力相反：off 在 Web 侧表示「不限制」，保证升级后存量 Web 用户不被锁。
		{"普通用户 off = 不限制", Policy{WebAccess: WebAccessPolicy{Kind: scopeOff}}, Viewer{Role: RoleUser}, true},
		{"零值 WebAccess 也不限制", Policy{}, Viewer{Role: RoleUser}, true},
		{"管理员恒可用", Policy{WebAccess: WebAccessPolicy{Kind: scopeUser}}, Viewer{Role: RoleAdmin}, true},
		{"all", Policy{WebAccess: WebAccessPolicy{Kind: scopeAll}}, Viewer{Role: RoleUser}, true},
		{"role 命中", Policy{WebAccess: WebAccessPolicy{Kind: scopeRole, Roles: []string{RoleUser}}}, Viewer{Role: RoleUser}, true},
		{"role 未命中", Policy{WebAccess: WebAccessPolicy{Kind: scopeRole, Roles: []string{RoleGroupAdmin}}}, Viewer{Role: RoleUser}, false},
		{"group 命中", Policy{WebAccess: WebAccessPolicy{Kind: scopeGroup, GroupIDs: []string{testGroupID}}}, Viewer{Role: RoleUser, GroupIDs: []string{testGroupID}}, true},
		{"group 未命中", Policy{WebAccess: WebAccessPolicy{Kind: scopeGroup, GroupIDs: []string{testGroupID}}}, Viewer{Role: RoleUser}, false},
		{"user 命中", Policy{WebAccess: WebAccessPolicy{Kind: scopeUser, UIDs: []string{testUserID}}}, Viewer{UserID: testUserID, Role: RoleUser}, true},
		{"user 未命中", Policy{WebAccess: WebAccessPolicy{Kind: scopeUser, UIDs: []string{testUserID}}}, Viewer{UserID: "33333333-3333-3333-3333-333333333333", Role: RoleUser}, false},
		// 三个受众互不影响：开放开发能力不等于开放 Web。
		{"界面模式 all 不放大 Web", Policy{Kind: scopeAll, WebAccess: WebAccessPolicy{Kind: scopeUser, UIDs: []string{testUserID}}}, Viewer{UserID: "33333333-3333-3333-3333-333333333333", Role: RoleUser}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := WebAccessAllowed(tc.policy, tc.viewer); got != tc.want {
				t.Fatalf("WebAccessAllowed=%v, want %v", got, tc.want)
			}
		})
	}
}

func TestCodingAllowed(t *testing.T) {
	cases := []struct {
		name   string
		policy Policy
		viewer Viewer
		want   bool
	}{
		{"管理员 off 恒可用", Policy{Kind: scopeOff}, Viewer{Role: RoleAdmin}, true},
		{"普通用户 off", Policy{Kind: scopeOff}, Viewer{Role: RoleUser}, false},
		{"all", Policy{Kind: scopeAll}, Viewer{Role: RoleUser}, true},
		{"role 命中", Policy{Kind: scopeRole, Roles: []string{RoleGroupAdmin}}, Viewer{Role: RoleGroupAdmin}, true},
		{"role 未命中", Policy{Kind: scopeRole, Roles: []string{RoleAdmin}}, Viewer{Role: RoleUser}, false},
		{"group 命中", Policy{Kind: scopeGroup, GroupIDs: []string{testGroupID}}, Viewer{Role: RoleUser, GroupIDs: []string{testGroupID}}, true},
		{"group 未命中", Policy{Kind: scopeGroup, GroupIDs: []string{testGroupID}}, Viewer{Role: RoleUser, GroupIDs: []string{}}, false},
		{"user 命中", Policy{Kind: scopeUser, UIDs: []string{testUserID}}, Viewer{UserID: testUserID, Role: RoleUser}, true},
		{"user 未命中", Policy{Kind: scopeUser, UIDs: []string{testUserID}}, Viewer{UserID: "33333333-3333-3333-3333-333333333333", Role: RoleUser}, false},
		{"脏 kind fail closed", Policy{Kind: "dept"}, Viewer{Role: RoleUser}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := CodingAllowed(tc.policy, tc.viewer); got != tc.want {
				t.Fatalf("CodingAllowed=%v, want %v", got, tc.want)
			}
		})
	}
}

func TestAllowedModes(t *testing.T) {
	if got := allowedModes(true); !slices.Equal(got, []string{"office", "coding"}) {
		t.Fatalf("全部模式=%v", got)
	}
	if got := allowedModes(false); !slices.Equal(got, []string{"office"}) {
		t.Fatalf("收敛模式=%v", got)
	}
	modes := allowedModes(true)
	modes[0] = "changed"
	if allowedModes(true)[0] != "office" {
		t.Fatal("模式列表不应共享可变底层数组")
	}
}

func TestEffectiveRoleAndUUID(t *testing.T) {
	if got := effectiveRole("", false); got != RoleUser {
		t.Fatalf("空角色=%s", got)
	}
	if got := effectiveRole(RoleUser, true); got != RoleGroupAdmin {
		t.Fatalf("主管角色=%s", got)
	}
	if got := effectiveRole(RoleAdmin, true); got != RoleAdmin {
		t.Fatalf("管理员角色=%s", got)
	}
	if !validUUID("AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE") {
		t.Fatal("大写 UUID 应合法")
	}
	for _, value := range []string{"", "1111", "11111111-1111-1111-1111-11111111111z", "11111111x1111-1111-1111-111111111111"} {
		if validUUID(value) {
			t.Fatalf("非法 UUID 被接受: %q", value)
		}
	}
}

func TestRoutesRegistered(t *testing.T) {
	router := chi.NewRouter()
	New().registerAdmin(router)
	New().registerAgent(router)
	for _, tc := range []struct{ method, path string }{
		{"GET", "/interface-mode-policy"},
		{"PUT", "/interface-mode-policy"},
		{"GET", "/interface-mode"},
	} {
		if !router.Match(chi.NewRouteContext(), tc.method, tc.path) {
			t.Fatalf("路由未注册: %s %s", tc.method, tc.path)
		}
	}
}

func TestPolicyValidationDoesNotRequireDatabase(t *testing.T) {
	router := chi.NewRouter()
	New().registerAdmin(router)
	for _, body := range []string{`{}`, `{"kind":"dept"}`, `{"kind":"role"}`, `{"kind":"group","groupIds":["bad"]}`} {
		request := httptest.NewRequest("PUT", "/interface-mode-policy", strings.NewReader(body))
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, request)
		if recorder.Code != 400 {
			t.Fatalf("body=%s status=%d %s", body, recorder.Code, recorder.Body.String())
		}
	}
}

func TestBrowserUseAllowed(t *testing.T) {
	admin := Viewer{UserID: "a", Role: RoleAdmin}
	if !BrowserUseAllowed(defaultPolicy(), admin) {
		t.Fatal("管理员应恒为 true")
	}
	// 默认 off：普通用户一律禁止。
	if BrowserUseAllowed(defaultPolicy(), Viewer{UserID: "u", Role: RoleUser}) {
		t.Fatal("默认 off 应禁止普通用户")
	}
	byUser := Policy{BrowserUse: BrowserUsePolicy{Kind: scopeUser, UIDs: []string{"u"}}}
	if !BrowserUseAllowed(byUser, Viewer{UserID: "u", Role: RoleUser}) {
		t.Fatal("命中用户名单应放行")
	}
	if BrowserUseAllowed(byUser, Viewer{UserID: "other", Role: RoleUser}) {
		t.Fatal("未命中用户名单应禁止")
	}
}

func TestBrowserUseIndependentOfComputerUse(t *testing.T) {
	viewer := Viewer{UserID: "u", Role: RoleUser}
	// 只开浏览器控制，电脑控制仍禁止。
	p := Policy{
		BrowserUse:  BrowserUsePolicy{Kind: scopeUser, UIDs: []string{"u"}},
		ComputerUse: ComputerUsePolicy{Kind: scopeOff},
	}
	if !BrowserUseAllowed(p, viewer) {
		t.Fatal("浏览器控制应放行")
	}
	if ComputerUseAllowed(p, viewer) {
		t.Fatal("电脑控制应仍禁止")
	}
	// 反过来。
	q := Policy{
		BrowserUse:  BrowserUsePolicy{Kind: scopeOff},
		ComputerUse: ComputerUsePolicy{Kind: scopeUser, UIDs: []string{"u"}},
	}
	if BrowserUseAllowed(q, viewer) {
		t.Fatal("浏览器控制应禁止")
	}
	if !ComputerUseAllowed(q, viewer) {
		t.Fatal("电脑控制应放行")
	}
}

func TestNormalizeBrowserUseDefaultsOff(t *testing.T) {
	// 旧管理台不带 browserUse 字段：保存后必须按默认禁止，绝不放宽。
	p, err := normalizePolicy(policyInput{Kind: scopeAll})
	if err != nil {
		t.Fatalf("归一化失败: %v", err)
	}
	if p.BrowserUse.Kind != scopeOff {
		t.Fatalf("缺省 browserUse 应为 off，实际 %s", p.BrowserUse.Kind)
	}
}
