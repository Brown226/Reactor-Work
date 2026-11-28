package reactorupdates

import (
	"bytes"
	"encoding/json"
	"regexp"
	"strings"
)

var releaseVersionPattern = regexp.MustCompile(`^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)*$`)

type createReleaseInput struct {
	Platform string `json:"platform"`
	Channel  string `json:"channel"`
	Version  string `json:"version"`

	ReleaseName      *string `json:"releaseName"`
	ReleaseNameSnake *string `json:"release_name"`

	ReleaseNotesZh      *string `json:"releaseNotesZh"`
	ReleaseNotesZhSnake *string `json:"release_notes_zh"`
	ReleaseNotesEn      *string `json:"releaseNotesEn"`
	ReleaseNotesEnSnake *string `json:"release_notes_en"`

	RolloutPercent      *int `json:"rolloutPercent"`
	RolloutPercentSnake *int `json:"rollout_percent"`
}

type createReleaseFields struct {
	Platform       string
	Channel        string
	Version        string
	ReleaseName    *string
	ReleaseNotesZh *string
	ReleaseNotesEn *string
	RolloutPercent int
}

func (in createReleaseInput) fields() (createReleaseFields, error) {
	platform, ok := normalizeReleasePlatform(in.Platform)
	if !ok {
		return createReleaseFields{}, badRequest("invalid_platform", "platform 需为 windows/darwin/linux 与 x64/arm64/ia32 的组合")
	}
	channel, ok := parseReleaseChannel(in.Channel)
	if !ok {
		return createReleaseFields{}, badRequest("invalid_channel", "channel 需为 stable/preview 或 1/3")
	}
	version := strings.TrimSpace(in.Version)
	if version == "" {
		return createReleaseFields{}, badRequest("version_required", "请填写版本号")
	}
	if len(version) > 64 || !releaseVersionPattern.MatchString(version) {
		return createReleaseFields{}, badRequest("invalid_version", "版本号需符合语义化写法，如 1.2.3")
	}
	if hasReplacementChar(version) {
		return createReleaseFields{}, badRequest("invalid_encoding", "版本号含乱码字符，拒绝写入")
	}
	rollout := 100
	if value := firstIntPointer(in.RolloutPercent, in.RolloutPercentSnake); value != nil {
		rollout = *value
	}
	if rollout < 0 || rollout > 100 {
		return createReleaseFields{}, badRequest("invalid_rollout_percent", "rolloutPercent 需在 0 到 100 之间")
	}
	return createReleaseFields{
		Platform:       platform,
		Channel:        channel,
		Version:        version,
		ReleaseName:    normalizedOptionalText(firstStringPointer(in.ReleaseName, in.ReleaseNameSnake)),
		ReleaseNotesZh: normalizedOptionalText(firstStringPointer(in.ReleaseNotesZh, in.ReleaseNotesZhSnake)),
		ReleaseNotesEn: normalizedOptionalText(firstStringPointer(in.ReleaseNotesEn, in.ReleaseNotesEnSnake)),
		RolloutPercent: rollout,
	}, nil
}

type patchReleaseInput struct {
	ReleaseName      json.RawMessage `json:"releaseName"`
	ReleaseNameSnake json.RawMessage `json:"release_name"`

	ReleaseNotesZh      json.RawMessage `json:"releaseNotesZh"`
	ReleaseNotesZhSnake json.RawMessage `json:"release_notes_zh"`
	ReleaseNotesEn      json.RawMessage `json:"releaseNotesEn"`
	ReleaseNotesEnSnake json.RawMessage `json:"release_notes_en"`

	RolloutPercent      json.RawMessage `json:"rolloutPercent"`
	RolloutPercentSnake json.RawMessage `json:"rollout_percent"`

	Published json.RawMessage `json:"published"`
}

type releasePatch struct {
	SetReleaseName bool
	ReleaseName    *string

	SetReleaseNotesZh bool
	ReleaseNotesZh    *string

	SetReleaseNotesEn bool
	ReleaseNotesEn    *string

	SetRolloutPercent bool
	RolloutPercent    int

	SetPublished bool
	Published    bool
}

func (in patchReleaseInput) patch() (releasePatch, error) {
	var patch releasePatch
	if raw := firstRaw(in.ReleaseName, in.ReleaseNameSnake); len(raw) > 0 {
		value, err := readOptionalText(raw, "releaseName")
		if err != nil {
			return patch, err
		}
		patch.SetReleaseName = true
		patch.ReleaseName = normalizedOptionalText(value)
	}
	if raw := firstRaw(in.ReleaseNotesZh, in.ReleaseNotesZhSnake); len(raw) > 0 {
		value, err := readOptionalText(raw, "releaseNotesZh")
		if err != nil {
			return patch, err
		}
		patch.SetReleaseNotesZh = true
		patch.ReleaseNotesZh = normalizedOptionalText(value)
	}
	if raw := firstRaw(in.ReleaseNotesEn, in.ReleaseNotesEnSnake); len(raw) > 0 {
		value, err := readOptionalText(raw, "releaseNotesEn")
		if err != nil {
			return patch, err
		}
		patch.SetReleaseNotesEn = true
		patch.ReleaseNotesEn = normalizedOptionalText(value)
	}
	if raw := firstRaw(in.RolloutPercent, in.RolloutPercentSnake); len(raw) > 0 {
		var value int
		if err := json.Unmarshal(raw, &value); err != nil {
			return patch, badRequest("invalid_json", "rolloutPercent 必须是整数")
		}
		if value < 0 || value > 100 {
			return patch, badRequest("invalid_rollout_percent", "rolloutPercent 需在 0 到 100 之间")
		}
		patch.SetRolloutPercent = true
		patch.RolloutPercent = value
	}
	if len(in.Published) > 0 {
		var value bool
		if err := json.Unmarshal(in.Published, &value); err != nil {
			return patch, badRequest("invalid_json", "published 必须是布尔值")
		}
		patch.SetPublished = true
		patch.Published = value
	}
	return patch, nil
}

func firstStringPointer(values ...*string) *string {
	for _, value := range values {
		if value != nil {
			return value
		}
	}
	return nil
}

func firstIntPointer(values ...*int) *int {
	for _, value := range values {
		if value != nil {
			return value
		}
	}
	return nil
}

func firstRaw(values ...json.RawMessage) json.RawMessage {
	for _, value := range values {
		if len(value) > 0 {
			return value
		}
	}
	return nil
}

func readOptionalText(raw json.RawMessage, field string) (*string, error) {
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return nil, nil
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, badRequest("invalid_json", field+" 必须是字符串或 null")
	}
	return &value, nil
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

func hasReplacementChar(value string) bool {
	return strings.ContainsRune(value, '\uFFFD')
}
