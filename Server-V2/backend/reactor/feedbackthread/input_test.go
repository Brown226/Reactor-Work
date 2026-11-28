package reactorfeedbackthread

import (
	"strings"
	"testing"
)

func TestNormalizeMessageBody(t *testing.T) {
	body, err := normalizeMessageBody("  已补充复现步骤  ")
	if err != nil || body != "已补充复现步骤" {
		t.Fatalf("body=%q err=%v", body, err)
	}
	for _, value := range []string{"", "   ", strings.Repeat("中", maxMessageRunes+1)} {
		if _, err := normalizeMessageBody(value); err == nil {
			t.Fatalf("非法正文未被拒绝: %q", value)
		}
	}
	if _, err := normalizeMessageBody(strings.Repeat("中", maxMessageRunes)); err != nil {
		t.Fatalf("4000 字正文应允许: %v", err)
	}
}

func TestFeedbackStateRules(t *testing.T) {
	for _, state := range []string{"uploading", "new", "resolved", "ignored"} {
		if !userCanReadFeedback(state) {
			t.Fatalf("状态 %s 应可读", state)
		}
	}
	if userCanReadFeedback("failed") {
		t.Fatal("failed 不应可读")
	}
	for _, state := range []string{"uploading", "new"} {
		if !userCanAppendFeedback(state) {
			t.Fatalf("状态 %s 应允许用户追加消息", state)
		}
	}
	for _, state := range []string{"resolved", "ignored", "failed"} {
		if userCanAppendFeedback(state) {
			t.Fatalf("状态 %s 不应允许用户追加消息", state)
		}
	}
	for _, state := range []string{"uploading", "new", "resolved", "failed"} {
		if !adminCanAppendFeedback(state) {
			t.Fatalf("状态 %s 应允许管理员回复", state)
		}
	}
	if adminCanAppendFeedback("ignored") {
		t.Fatal("ignored 不应允许管理员回复")
	}
}
