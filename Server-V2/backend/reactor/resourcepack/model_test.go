package reactorresourcepack

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func TestNormalizePackPlatform(t *testing.T) {
	for _, tc := range []struct {
		input string
		want  string
		ok    bool
	}{
		{"windows-x64", "windows-x64", true},
		{"Windows-x86_64", "windows-x64", true},
		{"darwin-arm64", "darwin-arm64", true},
		{"darwin-aarch64", "darwin-arm64", true},
		{"linux-x64", "linux-x64", true},
		{" linux-ia32 ", "linux-ia32", true},
		{"win32-x64", "", false},
		{"mac-amd64", "", false},
		{"windows", "", false},
		{"windows-x64-extra", "", false},
		{"", "", false},
	} {
		t.Run(tc.input, func(t *testing.T) {
			got, ok := normalizePackPlatform(tc.input)
			if ok != tc.ok || got != tc.want {
				t.Fatalf("normalizePackPlatform(%q)=%q,%v want %q,%v", tc.input, got, ok, tc.want, tc.ok)
			}
		})
	}
}

func TestCreatePackInputValidation(t *testing.T) {
	for _, tc := range []struct {
		name      string
		input     createPackInput
		wantCode  string
		wantValue string
	}{
		{"正常", createPackInput{Platform: "windows-x86_64", Version: " 1.0.0 "}, "", "windows-x64"},
		{"平台非法", createPackInput{Platform: "win32-x64", Version: "1.0.0"}, "invalid_platform", ""},
		{"版本为空", createPackInput{Platform: "windows-x64", Version: "   "}, "version_required", ""},
		{"版本过长", createPackInput{Platform: "windows-x64", Version: strings.Repeat("1", 65)}, "invalid_version", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fields, err := tc.input.fields()
			if tc.wantCode == "" {
				if err != nil {
					t.Fatalf("应通过校验: %v", err)
				}
				if fields.Platform != tc.wantValue || fields.Version != "1.0.0" {
					t.Fatalf("字段归一化错误: %+v", fields)
				}
				return
			}
			if err == nil {
				t.Fatalf("应返回 %s", tc.wantCode)
			}
			var resourceErr *resource.Error
			if !errors.As(err, &resourceErr) || resourceErr.Code != tc.wantCode {
				t.Fatalf("应返回 %s: %v", tc.wantCode, err)
			}
		})
	}
}

func TestPatchPackInputValidation(t *testing.T) {
	published := true
	patch, err := (patchPackInput{Published: &published, Notes: []byte(`"  说明  "`)}).patch()
	if err != nil {
		t.Fatal(err)
	}
	if !patch.SetPublished || !patch.Published || !patch.SetNotes || patch.Notes == nil || *patch.Notes != "说明" {
		t.Fatalf("patch 归一化错误: %+v", patch)
	}
	cleared, err := (patchPackInput{Notes: []byte("null")}).patch()
	if err != nil {
		t.Fatal(err)
	}
	if !cleared.SetNotes || cleared.Notes != nil {
		t.Fatalf("null 应清空 notes: %+v", cleared)
	}
	if _, err := (patchPackInput{Notes: []byte("123")}).patch(); err == nil {
		t.Fatal("非字符串 notes 应被拒绝")
	}
}

func TestFormatPackTime(t *testing.T) {
	value := time.Date(2026, 12, 10, 6, 53, 4, 123456789, time.UTC)
	if got := formatPackTime(value); got != "2026-12-10T06:53:04.123Z" {
		t.Fatalf("时间格式错误: %s", got)
	}
	if formatOptionalPackTime(nil) != nil {
		t.Fatal("nil 时间应序列化为 null")
	}
}
