package reactornotice

import (
	"bytes"
	"encoding/json"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type createNoticeInput struct {
	TitleZh  string  `json:"titleZh"`
	TitleEn  *string `json:"titleEn"`
	BodyZh   string  `json:"bodyZh"`
	BodyEn   *string `json:"bodyEn"`
	Level    string  `json:"level"`
	Display  string  `json:"display"`
	Audience string  `json:"audience"`
	// Published 为 true 表示创建即上线；草稿走 false，之后 PATCH 上线。
	Published bool    `json:"published"`
	StartsAt  *string `json:"startsAt"`
	EndsAt    *string `json:"endsAt"`
}

type createNoticeFields struct {
	TitleZh   string
	TitleEn   *string
	BodyZh    string
	BodyEn    *string
	Level     string
	Display   string
	Audience  string
	Published bool
	StartsAt  *time.Time
	EndsAt    *time.Time
}

func (in createNoticeInput) fields() (createNoticeFields, error) {
	titleZh, err := requiredNoticeText(in.TitleZh, "标题", maxTitleRunes, "title")
	if err != nil {
		return createNoticeFields{}, err
	}
	bodyZh, err := requiredNoticeText(in.BodyZh, "正文", maxBodyRunes, "body")
	if err != nil {
		return createNoticeFields{}, err
	}
	titleEn, err := optionalNoticeText(in.TitleEn, "英文标题", maxTitleRunes, "titleEn")
	if err != nil {
		return createNoticeFields{}, err
	}
	bodyEn, err := optionalNoticeText(in.BodyEn, "英文正文", maxBodyRunes, "bodyEn")
	if err != nil {
		return createNoticeFields{}, err
	}
	level, err := normalizeLevel(in.Level)
	if err != nil {
		return createNoticeFields{}, err
	}
	display, err := normalizeDisplay(in.Display)
	if err != nil {
		return createNoticeFields{}, err
	}
	audience, err := normalizeAudience(in.Audience)
	if err != nil {
		return createNoticeFields{}, err
	}
	startsAt, err := parseNoticeTime(in.StartsAt, "startsAt")
	if err != nil {
		return createNoticeFields{}, err
	}
	endsAt, err := parseNoticeTime(in.EndsAt, "endsAt")
	if err != nil {
		return createNoticeFields{}, err
	}
	if err := validateNoticeWindow(startsAt, endsAt); err != nil {
		return createNoticeFields{}, err
	}
	return createNoticeFields{
		TitleZh:   titleZh,
		TitleEn:   titleEn,
		BodyZh:    bodyZh,
		BodyEn:    bodyEn,
		Level:     level,
		Display:   display,
		Audience:  audience,
		Published: in.Published,
		StartsAt:  startsAt,
		EndsAt:    endsAt,
	}, nil
}

type patchNoticeInput struct {
	TitleZh  json.RawMessage `json:"titleZh"`
	TitleEn  json.RawMessage `json:"titleEn"`
	BodyZh   json.RawMessage `json:"bodyZh"`
	BodyEn   json.RawMessage `json:"bodyEn"`
	Level    json.RawMessage `json:"level"`
	Display  json.RawMessage `json:"display"`
	Audience json.RawMessage `json:"audience"`

	Published json.RawMessage `json:"published"`
	StartsAt  json.RawMessage `json:"startsAt"`
	EndsAt    json.RawMessage `json:"endsAt"`
}

type noticePatch struct {
	SetTitleZh bool
	TitleZh    string

	SetTitleEn bool
	TitleEn    *string

	SetBodyZh bool
	BodyZh    string

	SetBodyEn bool
	BodyEn    *string

	SetLevel bool
	Level    string

	SetDisplay bool
	Display    string

	SetAudience bool
	Audience    string

	SetPublished bool
	Published    bool

	SetStartsAt bool
	StartsAt    *time.Time

	SetEndsAt bool
	EndsAt    *time.Time
}

func (in patchNoticeInput) patch() (noticePatch, error) {
	var patch noticePatch
	if raw := in.TitleZh; len(raw) > 0 {
		value, err := readRequiredNoticeText(raw, "标题", maxTitleRunes, "titleZh")
		if err != nil {
			return patch, err
		}
		patch.SetTitleZh, patch.TitleZh = true, value
	}
	if raw := in.TitleEn; len(raw) > 0 {
		value, err := readOptionalNoticeText(raw, "英文标题", maxTitleRunes, "titleEn")
		if err != nil {
			return patch, err
		}
		patch.SetTitleEn, patch.TitleEn = true, value
	}
	if raw := in.BodyZh; len(raw) > 0 {
		value, err := readRequiredNoticeText(raw, "正文", maxBodyRunes, "bodyZh")
		if err != nil {
			return patch, err
		}
		patch.SetBodyZh, patch.BodyZh = true, value
	}
	if raw := in.BodyEn; len(raw) > 0 {
		value, err := readOptionalNoticeText(raw, "英文正文", maxBodyRunes, "bodyEn")
		if err != nil {
			return patch, err
		}
		patch.SetBodyEn, patch.BodyEn = true, value
	}
	if raw := in.Level; len(raw) > 0 {
		value, err := readStringField(raw, "level")
		if err != nil {
			return patch, err
		}
		level, err := normalizeLevel(value)
		if err != nil {
			return patch, err
		}
		patch.SetLevel, patch.Level = true, level
	}
	if raw := in.Display; len(raw) > 0 {
		value, err := readStringField(raw, "display")
		if err != nil {
			return patch, err
		}
		display, err := normalizeDisplay(value)
		if err != nil {
			return patch, err
		}
		patch.SetDisplay, patch.Display = true, display
	}
	if raw := in.Audience; len(raw) > 0 {
		value, err := readStringField(raw, "audience")
		if err != nil {
			return patch, err
		}
		audience, err := normalizeAudience(value)
		if err != nil {
			return patch, err
		}
		patch.SetAudience, patch.Audience = true, audience
	}
	if raw := in.Published; len(raw) > 0 {
		var value bool
		if err := json.Unmarshal(raw, &value); err != nil {
			return patch, badRequest("invalid_json", "published 必须是布尔值")
		}
		patch.SetPublished, patch.Published = true, value
	}
	if raw := in.StartsAt; len(raw) > 0 {
		value, err := readOptionalNoticeTime(raw, "startsAt")
		if err != nil {
			return patch, err
		}
		patch.SetStartsAt, patch.StartsAt = true, value
	}
	if raw := in.EndsAt; len(raw) > 0 {
		value, err := readOptionalNoticeTime(raw, "endsAt")
		if err != nil {
			return patch, err
		}
		patch.SetEndsAt, patch.EndsAt = true, value
	}
	return patch, nil
}

func requiredNoticeText(raw, label string, limit int, field string) (string, error) {
	text := strings.TrimSpace(raw)
	if text == "" {
		return "", badRequest(field+"_required", "请填写"+label)
	}
	if utf8.RuneCountInString(text) > limit {
		return "", badRequest("invalid_"+field, label+"最多 "+strconv.Itoa(limit)+" 个字符")
	}
	if hasReplacementChar(text) {
		return "", badRequest("invalid_encoding", label+"含乱码字符，拒绝写入")
	}
	return text, nil
}

func optionalNoticeText(raw *string, label string, limit int, field string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	text := strings.TrimSpace(*raw)
	if text == "" {
		return nil, nil
	}
	if utf8.RuneCountInString(text) > limit {
		return nil, badRequest("invalid_"+field, label+"最多 "+strconv.Itoa(limit)+" 个字符")
	}
	if hasReplacementChar(text) {
		return nil, badRequest("invalid_encoding", label+"含乱码字符，拒绝写入")
	}
	return &text, nil
}

func readRequiredNoticeText(raw json.RawMessage, label string, limit int, field string) (string, error) {
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return "", badRequest(field+"_required", "请填写"+label)
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", badRequest("invalid_json", field+" 必须是字符串")
	}
	return requiredNoticeText(value, label, limit, field)
}

func readOptionalNoticeText(raw json.RawMessage, label string, limit int, field string) (*string, error) {
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return nil, nil
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, badRequest("invalid_json", field+" 必须是字符串或 null")
	}
	return optionalNoticeText(&value, label, limit, field)
}

func readStringField(raw json.RawMessage, field string) (string, error) {
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return "", badRequest("invalid_json", field+" 不能为 null")
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", badRequest("invalid_json", field+" 必须是字符串")
	}
	return value, nil
}

func readOptionalNoticeTime(raw json.RawMessage, field string) (*time.Time, error) {
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return nil, nil
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, badRequest("invalid_json", field+" 必须是 RFC3339 字符串或 null")
	}
	return parseNoticeTime(&value, field)
}

func normalizeLevel(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", LevelInfo:
		return LevelInfo, nil
	case LevelWarning:
		return LevelWarning, nil
	case LevelCritical:
		return LevelCritical, nil
	default:
		return "", badRequest("invalid_level", "level 需为 info/warning/critical")
	}
}

func normalizeDisplay(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", DisplayBanner:
		return DisplayBanner, nil
	case DisplayDialog:
		return DisplayDialog, nil
	default:
		return "", badRequest("invalid_display", "display 需为 banner/dialog")
	}
}

func normalizeAudience(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", AudienceAll:
		return AudienceAll, nil
	case AudienceDesktop:
		return AudienceDesktop, nil
	case AudienceWeb:
		return AudienceWeb, nil
	default:
		return "", badRequest("invalid_audience", "audience 需为 all/desktop/web")
	}
}

func parseNoticeTime(raw *string, field string) (*time.Time, error) {
	if raw == nil {
		return nil, nil
	}
	text := strings.TrimSpace(*raw)
	if text == "" {
		return nil, nil
	}
	value, err := time.Parse(time.RFC3339, text)
	if err != nil {
		return nil, badRequest("invalid_"+field, field+" 需为 RFC3339 时间，如 2026-12-15T09:00:00+08:00")
	}
	utc := value.UTC()
	return &utc, nil
}

func validateNoticeWindow(startsAt, endsAt *time.Time) error {
	if startsAt != nil && endsAt != nil && !endsAt.After(*startsAt) {
		return badRequest("invalid_window", "结束时间必须晚于开始时间")
	}
	return nil
}

func hasReplacementChar(value string) bool {
	return strings.ContainsRune(value, '\uFFFD')
}