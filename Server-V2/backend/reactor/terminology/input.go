package reactorterminology

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

type createInput struct {
	Term     string          `json:"term"`
	Category *string         `json:"category"`
	Aliases  json.RawMessage `json:"aliases"`
}

type patchInput struct {
	Term     json.RawMessage `json:"term"`
	Category json.RawMessage `json:"category"`
	Aliases  json.RawMessage `json:"aliases"`
}

type termFields struct {
	Term     string
	Category string
	Aliases  *string
}

type termPatch struct {
	SetTerm     bool
	Term        string
	SetCategory bool
	Category    string
	SetAliases  bool
	Aliases     *string
}

func (in createInput) fields() (termFields, error) {
	term := strings.TrimSpace(in.Term)
	if term == "" {
		return termFields{}, badRequest("term_required", "term 不能为空")
	}
	if hasReplacementChar(term) {
		return termFields{}, badRequest("invalid_encoding", "term 含乱码字符，拒绝写入")
	}
	category := defaultCategory
	if in.Category != nil && strings.TrimSpace(*in.Category) != "" {
		category = strings.TrimSpace(*in.Category)
	}
	aliases, err := aliasesValue(in.Aliases)
	if err != nil {
		return termFields{}, err
	}
	return termFields{Term: term, Category: category, Aliases: aliases}, nil
}

func (in patchInput) patch() (termPatch, error) {
	var patch termPatch
	if value, present, null, err := readOptionalString(in.Term); err != nil {
		return patch, badRequest("invalid_json", "term 必须是字符串")
	} else if present {
		value = strings.TrimSpace(value)
		if null || value == "" {
			return patch, badRequest("term_required", "term 不能为空")
		}
		if hasReplacementChar(value) {
			return patch, badRequest("invalid_encoding", "term 含乱码字符，拒绝写入")
		}
		patch.SetTerm, patch.Term = true, value
	}
	if value, present, null, err := readOptionalString(in.Category); err != nil {
		return patch, badRequest("invalid_json", "category 必须是字符串")
	} else if present {
		value = strings.TrimSpace(value)
		if null || value == "" {
			return patch, badRequest("category_required", "category 不能为空")
		}
		patch.SetCategory, patch.Category = true, value
	}
	if len(in.Aliases) > 0 {
		aliases, err := aliasesValue(in.Aliases)
		if err != nil {
			return patch, err
		}
		patch.SetAliases, patch.Aliases = true, aliases
	}
	return patch, nil
}

func aliasesValue(raw json.RawMessage) (*string, error) {
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return nil, nil
	}
	var parts []string
	if bytes.HasPrefix(bytes.TrimSpace(raw), []byte("[")) {
		if err := json.Unmarshal(raw, &parts); err != nil {
			return nil, badRequest("invalid_aliases", "aliases 必须是字符串数组、逗号分隔字符串或 null")
		}
	} else {
		var text string
		if err := json.Unmarshal(raw, &text); err != nil {
			return nil, badRequest("invalid_aliases", "aliases 必须是字符串数组、逗号分隔字符串或 null")
		}
		parts = strings.Split(text, ",")
	}
	cleaned := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if hasReplacementChar(part) {
			return nil, badRequest("invalid_encoding", "aliases 含乱码字符，拒绝写入")
		}
		cleaned = append(cleaned, part)
	}
	if len(cleaned) == 0 {
		return nil, nil
	}
	joined := strings.Join(cleaned, ",")
	return &joined, nil
}

func parseAliases(value *string) []string {
	if value == nil || strings.TrimSpace(*value) == "" {
		return []string{}
	}
	parts := strings.Split(*value, ",")
	result := make([]string, 0, len(parts))
	for _, part := range parts {
		if part = strings.TrimSpace(part); part != "" {
			result = append(result, part)
		}
	}
	return result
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

func hasReplacementChar(value string) bool {
	return strings.ContainsRune(value, '\uFFFD')
}

func badRequest(code, message string) error {
	return &resource.Error{Status: http.StatusBadRequest, Code: code, Message: message}
}
