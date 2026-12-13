package reactorresourcepack

import (
	"bytes"
	"encoding/json"
	"strings"
)

type createPackInput struct {
	Version   string  `json:"version"`
	Platform  string  `json:"platform"`
	Component string  `json:"component"`
	Notes     *string `json:"notes"`
}

type createPackFields struct {
	Platform  string
	Version   string
	Component string
	Notes     *string
}

func (in createPackInput) fields() (createPackFields, error) {
	platform, ok := normalizePackPlatform(in.Platform)
	if !ok {
		return createPackFields{}, badRequest("invalid_platform", "platform 需为 windows/darwin/linux 与 x64/arm64/ia32 的组合")
	}
	version := strings.TrimSpace(in.Version)
	if version == "" {
		return createPackFields{}, badRequest("version_required", "请填写版本号")
	}
	if len(version) > 64 || hasControlChar(version) {
		return createPackFields{}, badRequest("invalid_version", "版本号非法（最长 64 字符，不能含控制字符）")
	}
	// 组件可留空：留空时沿用「一个平台一个包」的旧语义，上传带 pack.json 的包后会被包内清单回填。
	component := strings.TrimSpace(in.Component)
	if component != "" && !packManifestComponentPattern.MatchString(component) {
		return createPackFields{}, badRequest("invalid_component", "组件名需为小写字母开头的 kebab-case（如 office、docs、dwg）")
	}
	return createPackFields{
		Platform:  platform,
		Version:   version,
		Component: component,
		Notes:     normalizedOptionalText(in.Notes),
	}, nil
}

type patchPackInput struct {
	Published *bool           `json:"published"`
	Notes     json.RawMessage `json:"notes"`
}

type packPatch struct {
	SetPublished bool
	Published    bool

	SetNotes bool
	Notes    *string
}

func (in patchPackInput) patch() (packPatch, error) {
	var patch packPatch
	if in.Published != nil {
		patch.SetPublished = true
		patch.Published = *in.Published
	}
	if len(in.Notes) > 0 {
		if bytes.Equal(bytes.TrimSpace(in.Notes), []byte("null")) {
			patch.SetNotes = true
			return patch, nil
		}
		var text string
		if err := json.Unmarshal(in.Notes, &text); err != nil {
			return patch, badRequest("invalid_json", "notes 必须是字符串或 null")
		}
		patch.SetNotes = true
		patch.Notes = normalizedOptionalText(&text)
	}
	return patch, nil
}

func normalizedOptionalText(value *string) *string {
	if value == nil {
		return nil
	}
	text := strings.TrimSpace(*value)
	if text == "" {
		return nil
	}
	return &text
}

func hasControlChar(value string) bool {
	for _, char := range value {
		if char < 0x20 || char == 0x7f {
			return true
		}
	}
	return false
}
