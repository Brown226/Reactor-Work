package proxy

import "testing"

func TestAllowsUserAgent(t *testing.T) {
	p := NewProxy(nil, nil)
	if !p.allowsUserAgent("ohmyagent/1.0") {
		t.Fatal("默认应允许 ohmyagent")
	}
	if p.allowsUserAgent("Reactor/3.18") {
		t.Fatal("未配置时不应允许 Reactor")
	}
	p.WithUserAgentAllowlist([]string{"ohmyagent", "Reactor", "ZCode"})
	for _, ua := range []string{"ohmyagent/1.0", "Reactor/3.18.0", "ZCode-CLI/1.0"} {
		if !p.allowsUserAgent(ua) {
			t.Fatalf("配置后应允许 %q", ua)
		}
	}
	if p.allowsUserAgent("OhMyAgent/1.0") {
		t.Fatal("大小写变体不应被允许")
	}
	if p.allowsUserAgent("curl/8.0") {
		t.Fatal("不应允许未配置的 User-Agent")
	}
	if p.allowsUserAgent("") {
		t.Fatal("不应允许空 User-Agent")
	}
}
