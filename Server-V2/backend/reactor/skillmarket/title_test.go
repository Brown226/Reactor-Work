package reactorskillmarket

import "testing"

// localizedTitle 是市场目录 title 的唯一来源：name 是安装目录/URL 标识，不可本地化。
func TestLocalizedTitle(t *testing.T) {
	cases := []struct {
		name         string
		resourceName string
		translations string
		want         string
	}{
		{"有中文优先中文", "stock-partner-team", `{"en-US":"Stock Partner Team","zh-CN":"股票投研专家团"}`, "股票投研专家团"},
		{"缺中文退英文", "code-reviewer", `{"en-US":"Code Reviewer"}`, "Code Reviewer"},
		{"空译文回退 name", "office-doc-helper", `{}`, "office-doc-helper"},
		{"空串译文跳过", "misc", `{"zh-CN":"  ","en-US":"Misc"}`, "Misc"},
		{"非法 JSON 回退 name", "misc", `not-json`, "misc"},
	}
	for _, c := range cases {
		if got := localizedTitle(c.resourceName, c.translations); got != c.want {
			t.Errorf("%s: localizedTitle(%q, %s) = %q, want %q", c.name, c.resourceName, c.translations, got, c.want)
		}
	}
}
