package reactorstandards

import (
	"bytes"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

var (
	validStandardStatuses = map[string]struct{}{
		"current": {}, "upcoming": {}, "abolished": {}, "unknown": {},
	}
	identPattern = regexp.MustCompile(`^[A-Za-z/]+`)
)

type createInput struct {
	StandardNo    string  `json:"standardNo"`
	StandardName  string  `json:"standardName"`
	Status        string  `json:"status"`
	Category      *string `json:"category"`
	PublishDate   *string `json:"publishDate"`
	ImplementDate *string `json:"implementDate"`
	AbolishDate   *string `json:"abolishDate"`
	ReplaceInfo   *string `json:"replaceInfo"`
}

type patchInput struct {
	StandardNo    json.RawMessage `json:"standardNo"`
	StandardName  json.RawMessage `json:"standardName"`
	Status        json.RawMessage `json:"status"`
	Category      json.RawMessage `json:"category"`
	PublishDate   json.RawMessage `json:"publishDate"`
	ImplementDate json.RawMessage `json:"implementDate"`
	AbolishDate   json.RawMessage `json:"abolishDate"`
	ReplaceInfo   json.RawMessage `json:"replaceInfo"`
}

// standardFields 是写入数据库前的规范化结果；日期统一为 YYYY-MM-DD。
type standardFields struct {
	StandardNo    string
	StandardName  string
	Status        string
	Category      *string
	PublishDate   *string
	ImplementDate *string
	AbolishDate   *string
	ReplaceInfo   *string
}

// standardPatch 用显式 Set 标记区分“未提交该字段”和“清空为 null”。
type standardPatch struct {
	SetStandardNo    bool
	StandardNo       string
	SetStandardName  bool
	StandardName     string
	SetStatus        bool
	Status           string
	SetCategory      bool
	Category         *string
	SetPublishDate   bool
	PublishDate      *string
	SetImplementDate bool
	ImplementDate    *string
	SetAbolishDate   bool
	AbolishDate      *string
	SetReplaceInfo   bool
	ReplaceInfo      *string
}

func (in createInput) fields() (standardFields, error) {
	return in.normalized(false)
}

func (in createInput) importFields() (standardFields, error) {
	return in.normalized(true)
}

func (in createInput) normalized(lenientStatus bool) (standardFields, error) {
	standardNo := strings.TrimSpace(in.StandardNo)
	standardName := strings.TrimSpace(in.StandardName)
	if standardNo == "" {
		return standardFields{}, badRequest("standard_no_required", "standardNo 不能为空")
	}
	if standardName == "" {
		return standardFields{}, badRequest("standard_name_required", "standardName 不能为空")
	}
	if hasReplacementChar(standardNo) || hasReplacementChar(standardName) {
		return standardFields{}, badRequest("invalid_encoding", "标准编号或名称含乱码字符，拒绝写入")
	}
	status := normalizeStatus(in.Status)
	if !lenientStatus {
		var err error
		status, err = parseStatus(in.Status, "current")
		if err != nil {
			return standardFields{}, err
		}
	}
	publishDate, err := optionalDate(in.PublishDate, "publishDate")
	if err != nil {
		return standardFields{}, err
	}
	implementDate, err := optionalDate(in.ImplementDate, "implementDate")
	if err != nil {
		return standardFields{}, err
	}
	abolishDate, err := optionalDate(in.AbolishDate, "abolishDate")
	if err != nil {
		return standardFields{}, err
	}
	return standardFields{
		StandardNo:    standardNo,
		StandardName:  standardName,
		Status:        status,
		Category:      optionalText(in.Category),
		PublishDate:   publishDate,
		ImplementDate: implementDate,
		AbolishDate:   abolishDate,
		ReplaceInfo:   optionalText(in.ReplaceInfo),
	}, nil
}

func (in patchInput) patch() (standardPatch, error) {
	var patch standardPatch
	if value, present, null, err := readOptionalString(in.StandardNo); err != nil {
		return patch, badRequest("invalid_json", "standardNo 必须是字符串")
	} else if present {
		if null || strings.TrimSpace(value) == "" {
			return patch, badRequest("standard_no_required", "standardNo 不能为空")
		}
		value = strings.TrimSpace(value)
		if hasReplacementChar(value) {
			return patch, badRequest("invalid_encoding", "标准编号含乱码字符，拒绝写入")
		}
		patch.SetStandardNo, patch.StandardNo = true, value
	}
	if value, present, null, err := readOptionalString(in.StandardName); err != nil {
		return patch, badRequest("invalid_json", "standardName 必须是字符串")
	} else if present {
		if null || strings.TrimSpace(value) == "" {
			return patch, badRequest("standard_name_required", "standardName 不能为空")
		}
		value = strings.TrimSpace(value)
		if hasReplacementChar(value) {
			return patch, badRequest("invalid_encoding", "标准名称含乱码字符，拒绝写入")
		}
		patch.SetStandardName, patch.StandardName = true, value
	}
	if value, present, null, err := readOptionalString(in.Status); err != nil {
		return patch, badRequest("invalid_json", "status 必须是字符串")
	} else if present {
		if null {
			return patch, badRequest("invalid_status", "status 不能为 null")
		}
		status, err := parseStatus(value, "current")
		if err != nil || strings.TrimSpace(value) == "" {
			if err != nil {
				return patch, err
			}
			return patch, badRequest("invalid_status", "status 不能为空")
		}
		patch.SetStatus, patch.Status = true, status
	}
	if value, present, null, err := readOptionalString(in.Category); err != nil {
		return patch, badRequest("invalid_json", "category 必须是字符串或 null")
	} else if present {
		patch.SetCategory = true
		if !null {
			patch.Category = optionalText(&value)
		}
	}
	for _, field := range []struct {
		name  string
		raw   json.RawMessage
		set   *bool
		value **string
	}{
		{"publishDate", in.PublishDate, &patch.SetPublishDate, &patch.PublishDate},
		{"implementDate", in.ImplementDate, &patch.SetImplementDate, &patch.ImplementDate},
		{"abolishDate", in.AbolishDate, &patch.SetAbolishDate, &patch.AbolishDate},
	} {
		value, present, null, err := readOptionalString(field.raw)
		if err != nil {
			return patch, badRequest("invalid_json", field.name+" 必须是字符串或 null")
		}
		if !present {
			continue
		}
		*field.set = true
		if null || strings.TrimSpace(value) == "" {
			continue
		}
		parsed, err := parseDate(value)
		if err != nil {
			return patch, badRequest("invalid_date", field.name+" 不是可解析的日期（期望 YYYY-MM-DD 或 ISO 日期时间）")
		}
		*field.value = &parsed
	}
	if value, present, null, err := readOptionalString(in.ReplaceInfo); err != nil {
		return patch, badRequest("invalid_json", "replaceInfo 必须是字符串或 null")
	} else if present {
		patch.SetReplaceInfo = true
		if !null {
			patch.ReplaceInfo = optionalText(&value)
		}
	}
	return patch, nil
}

func readOptionalString(raw json.RawMessage) (value string, present, null bool, err error) {
	if len(raw) == 0 {
		return "", false, false, nil
	}
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return "", true, true, nil
	}
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", true, false, err
	}
	return value, true, false, nil
}

func parseStatus(raw, fallback string) (string, error) {
	text := strings.TrimSpace(raw)
	if text == "" {
		return fallback, nil
	}
	if _, ok := validStandardStatuses[text]; ok {
		return text, nil
	}
	lower := strings.ToLower(text)
	switch {
	case strings.Contains(text, "废止") || strings.Contains(lower, "abolish"):
		return "abolished", nil
	case strings.Contains(text, "即将实施") || strings.Contains(lower, "upcoming"):
		return "upcoming", nil
	case strings.Contains(text, "现行") || strings.Contains(text, "有效") || strings.Contains(lower, "current"):
		return "current", nil
	case strings.Contains(text, "未标注") || strings.Contains(lower, "unknown"):
		return "unknown", nil
	}
	return "", badRequest("invalid_status", "status 必须是 current / upcoming / abolished / unknown 之一")
}

func normalizeStatus(raw string) string {
	status, err := parseStatus(raw, "unknown")
	if err != nil {
		return "unknown"
	}
	return status
}

func parseDate(value string) (string, error) {
	text := strings.TrimSpace(value)
	for _, layout := range []string{time.DateOnly, time.RFC3339Nano, time.RFC3339, "2006-01-02 15:04:05"} {
		if parsed, err := time.Parse(layout, text); err == nil {
			return parsed.Format(time.DateOnly), nil
		}
	}
	return "", badRequest("invalid_date", "日期格式无效")
}

func optionalDate(value *string, field string) (*string, error) {
	if value == nil || strings.TrimSpace(*value) == "" {
		return nil, nil
	}
	parsed, err := parseDate(*value)
	if err != nil {
		return nil, badRequest("invalid_date", field+" 不是可解析的日期（期望 YYYY-MM-DD 或 ISO 日期时间）")
	}
	return &parsed, nil
}

func optionalText(value *string) *string {
	if value == nil {
		return nil
	}
	text := strings.TrimSpace(*value)
	if text == "" {
		return nil
	}
	return &text
}

func resolveIdent(standardNo string) *string {
	match := identPattern.FindString(strings.TrimSpace(standardNo))
	if match == "" {
		return nil
	}
	return &match
}

func hasReplacementChar(value string) bool {
	return strings.ContainsRune(value, '\uFFFD')
}

func badRequest(code, message string) error {
	return &resource.Error{Status: http.StatusBadRequest, Code: code, Message: message}
}
