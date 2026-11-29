package reactorlicense

import (
	"strings"
	"testing"
)

// TestCapabilitiesDefaults 钉住默认能力位。
//
// 品牌自定义必须默认开启：Reactor 是内部自建部署，上游把它绑在商业 License 上，
// 未导入时管理台「品牌信息」整块禁用，属于功能缺失而不是安全边界。
// 云主机默认关闭：管理台入口已下线（#41），开着只会暴露一个没有入口的能力。
func TestCapabilitiesDefaults(t *testing.T) {
	t.Setenv(envCustomBranding, "")
	t.Setenv(envHostInstallation, "")
	t.Setenv(envCloudComputer, "")
	caps, err := New().Capabilities(t.Context())
	if err != nil {
		t.Fatalf("Capabilities 不应报错: %v", err)
	}
	if !caps.AllowCustomBranding {
		t.Fatal("自定义品牌应默认开启")
	}
	if !caps.AllowHostInstallation {
		t.Fatal("宿主机安装应默认开启")
	}
	if caps.AllowCloudComputer {
		t.Fatal("云主机应默认关闭")
	}
}

func TestCapabilitiesRespectEnvOverrides(t *testing.T) {
	t.Setenv(envCustomBranding, "false")
	t.Setenv(envHostInstallation, "0")
	t.Setenv(envCloudComputer, "true")
	caps, _ := New().Capabilities(t.Context())
	if caps.AllowCustomBranding || caps.AllowHostInstallation {
		t.Fatal("环境变量应能关掉能力位")
	}
	if !caps.AllowCloudComputer {
		t.Fatal("环境变量应能打开云主机能力位")
	}
}

// TestEnvFlagIgnoresGarbage 钉住「拼错的值保持默认」。
//
// 静默关掉一个功能比报错更难排查，所以无法解析时回退 fallback。
func TestEnvFlagIgnoresGarbage(t *testing.T) {
	t.Setenv("REACTOR_TEST_FLAG", "maybe")
	if !envFlag("REACTOR_TEST_FLAG", true) {
		t.Fatal("无法解析时应回退 fallback=true")
	}
	if envFlag("REACTOR_TEST_FLAG", false) {
		t.Fatal("无法解析时应回退 fallback=false")
	}
	t.Setenv("REACTOR_TEST_FLAG", "YES")
	if !envFlag("REACTOR_TEST_FLAG", false) {
		t.Fatal("YES 应被识别为真")
	}
}

// TestApplyNames 钉住名称校验：空值必须拒绝，否则保存后界面会变成一片空白。
func TestApplyNames(t *testing.T) {
	base := brandingValue{WorkspaceName: "A", ProductName: "B", LogoURL: "keep"}

	if err := applyNames(&base, "  ", "B"); err == nil {
		t.Fatal("空团队名应被拒绝")
	}
	if err := applyNames(&base, "A", "  "); err == nil {
		t.Fatal("空工具名应被拒绝")
	}
	if err := applyNames(&base, strings.Repeat("字", maxNameRunes+1), "B"); err == nil {
		t.Fatal("超长团队名应被拒绝")
	}

	value := brandingValue{LogoURL: "keep"}
	if err := applyNames(&value, "  新团队  ", " 新工具 "); err != nil {
		t.Fatalf("合法名称应通过: %v", err)
	}
	if value.WorkspaceName != "新团队" || value.ProductName != "新工具" {
		t.Fatalf("名称应被裁剪: %+v", value)
	}
	if value.LogoURL != "keep" {
		t.Fatal("改名不应影响 Logo")
	}
}

// TestLogoStorageKey 钉住从下发地址还原对象键。
//
// 不能按固定长度截取：publicURL 可能带路径前缀（例如 https://host/monkeyai）。
func TestLogoStorageKey(t *testing.T) {
	cases := map[string]string{
		"http://127.0.0.1:8800/api/v1/branding/logo?v=branding/logo/abc": "branding/logo/abc",
		"https://host/monkeyai/api/v1/branding/logo?v=branding/logo/xyz": "branding/logo/xyz",
		"":                                     "",
		"https://host/api/v1/branding/logo":    "",
		"https://host/other?v=branding/logo/k": "branding/logo/k",
	}
	for input, want := range cases {
		if got := logoStorageKey(input); got != want {
			t.Fatalf("logoStorageKey(%q) = %q, want %q", input, got, want)
		}
	}
}

// TestLooksLikeSVG 钉住 SVG 识别：SVG 是文本没有魔数，只能按开头判断。
func TestLooksLikeSVG(t *testing.T) {
	yes := []string{
		`<svg xmlns="http://www.w3.org/2000/svg"></svg>`,
		"<?xml version=\"1.0\"?>\n<svg></svg>",
		"  \n<SVG></SVG>",
	}
	for _, content := range yes {
		if !looksLikeSVG([]byte(content)) {
			t.Fatalf("应识别为 SVG: %q", content)
		}
	}
	no := []string{
		"not an image",
		"<html><body>x</body></html>",
		"",
	}
	for _, content := range no {
		if looksLikeSVG([]byte(content)) {
			t.Fatalf("不应识别为 SVG: %q", content)
		}
	}
	// 超出 1 KiB 窗口的 <svg 不应命中，避免把大文件误判成图片。
	comment := "<!-- " + strings.Repeat("a", 1100) + " -->"
	if looksLikeSVG([]byte(comment + "<svg></svg>")) {
		t.Fatal("窗口外的 <svg 不应命中")
	}
}

// TestFallbackBrandingMatchesCoreDefault 钉住默认值与 internal/setting 一致。
//
// 两处各自维护一份默认文案时，任何一处改动都会让「未配置」状态显示不同内容。
func TestFallbackBrandingMatchesCoreDefault(t *testing.T) {
	value := fallbackBranding()
	if value.WorkspaceName != "Monkey AI" || value.ProductName != "MonkeyAI" {
		t.Fatalf("默认品牌与 internal/setting 不一致: %+v", value)
	}
	if value.LogoURL != "" {
		t.Fatal("默认 Logo 应为空")
	}
}
