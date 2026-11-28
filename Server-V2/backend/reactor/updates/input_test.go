package reactorupdates

import (
	"encoding/json"
	"testing"
)

func TestCreateReleaseInputValidation(t *testing.T) {
	camelName := "  Reactor 1.2.3  "
	camelNotes := "  ## 中文说明  "
	rollout := 35
	fields, err := (createReleaseInput{
		Platform:       "windows-x86_64",
		Channel:        "1",
		Version:        "1.2.3",
		ReleaseName:    &camelName,
		ReleaseNotesZh: &camelNotes,
		RolloutPercent: &rollout,
	}).fields()
	if err != nil {
		t.Fatal(err)
	}
	if fields.Platform != "windows-x64" || fields.Channel != channelStable || fields.RolloutPercent != 35 {
		t.Fatalf("字段归一化错误: %+v", fields)
	}
	if fields.ReleaseName == nil || *fields.ReleaseName != "Reactor 1.2.3" {
		t.Fatalf("releaseName 未 trim: %+v", fields.ReleaseName)
	}
	if fields.ReleaseNotesZh == nil || *fields.ReleaseNotesZh != "## 中文说明" {
		t.Fatalf("releaseNotesZh 未 trim: %+v", fields.ReleaseNotesZh)
	}

	snakeName := "Snake"
	fields, err = (createReleaseInput{
		Platform:         "darwin-aarch64",
		Channel:          "preview",
		Version:          "2.0.0-beta.1",
		ReleaseNameSnake: &snakeName,
	}).fields()
	if err != nil || fields.ReleaseName == nil || *fields.ReleaseName != snakeName {
		t.Fatalf("snake_case 输入不兼容: %+v %v", fields, err)
	}

	for _, tc := range []struct {
		name  string
		input createReleaseInput
	}{
		{"缺少平台", createReleaseInput{Channel: "stable", Version: "1.0.0"}},
		{"平台非法", createReleaseInput{Platform: "win32-x64", Channel: "stable", Version: "1.0.0"}},
		{"通道非法", createReleaseInput{Platform: "windows-x64", Channel: "beta", Version: "1.0.0"}},
		{"版本非法", createReleaseInput{Platform: "windows-x64", Channel: "stable", Version: "1.0"}},
		{"版本带空格", createReleaseInput{Platform: "windows-x64", Channel: "stable", Version: "1.0.0 beta"}},
		{"灰度负数", createReleaseInput{Platform: "windows-x64", Channel: "stable", Version: "1.0.0", RolloutPercent: intPtr(-1)}},
		{"灰度超限", createReleaseInput{Platform: "windows-x64", Channel: "stable", Version: "1.0.0", RolloutPercent: intPtr(101)}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := tc.input.fields(); err == nil {
				t.Fatal("非法输入应返回错误")
			}
		})
	}
}

func TestPatchReleaseInputValidation(t *testing.T) {
	patch, err := (patchReleaseInput{
		ReleaseName:    json.RawMessage(`" New Name "`),
		ReleaseNotesZh: json.RawMessage(`null`),
		RolloutPercent: json.RawMessage(`0`),
		Published:      json.RawMessage(`true`),
	}).patch()
	if err != nil {
		t.Fatal(err)
	}
	if !patch.SetReleaseName || patch.ReleaseName == nil || *patch.ReleaseName != "New Name" {
		t.Fatalf("releaseName patch 错误: %+v", patch)
	}
	if !patch.SetReleaseNotesZh || patch.ReleaseNotesZh != nil {
		t.Fatalf("releaseNotesZh 清空错误: %+v", patch)
	}
	if !patch.SetRolloutPercent || patch.RolloutPercent != 0 || !patch.SetPublished || !patch.Published {
		t.Fatalf("灰度/发布 patch 错误: %+v", patch)
	}

	for _, tc := range []struct {
		name  string
		input patchReleaseInput
	}{
		{"名称类型错误", patchReleaseInput{ReleaseName: json.RawMessage(`123`)}},
		{"灰度小数", patchReleaseInput{RolloutPercent: json.RawMessage(`12.5`)}},
		{"灰度负数", patchReleaseInput{RolloutPercent: json.RawMessage(`-1`)}},
		{"灰度超限", patchReleaseInput{RolloutPercent: json.RawMessage(`101`)}},
		{"发布状态类型错误", patchReleaseInput{Published: json.RawMessage(`"true"`)}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := tc.input.patch(); err == nil {
				t.Fatal("非法 patch 应返回错误")
			}
		})
	}
}

func intPtr(value int) *int {
	return &value
}
