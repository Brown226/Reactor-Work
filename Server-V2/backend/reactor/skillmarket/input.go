package reactorskillmarket

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

const (
	defaultPageSize = 20
	maxPageSize     = 200
)

type listPage struct {
	Page     int
	PageSize int
	Search   string
}

func parsePage(r *http.Request) (listPage, error) {
	result := listPage{Page: 1, PageSize: defaultPageSize, Search: strings.TrimSpace(r.URL.Query().Get("search"))}
	if utf8.RuneCountInString(result.Search) > 200 {
		return listPage{}, errors.New("search 不能超过 200 个字符")
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("page")); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > 1_000_000 {
			return listPage{}, errors.New("page 必须是 1-1000000 的整数")
		}
		result.Page = value
	}
	sizeRaw := strings.TrimSpace(r.URL.Query().Get("pageSize"))
	if sizeRaw == "" {
		sizeRaw = strings.TrimSpace(r.URL.Query().Get("page_size"))
	}
	if sizeRaw != "" {
		value, err := strconv.Atoi(sizeRaw)
		if err != nil || value < 1 || value > maxPageSize {
			return listPage{}, errors.New("pageSize 必须是 1-200 的整数")
		}
		result.PageSize = value
	}
	return result, nil
}

func parseUUIDParam(r *http.Request, name string) (string, error) {
	raw := strings.TrimSpace(chi.URLParam(r, name))
	parsed, err := uuid.Parse(raw)
	if err != nil {
		return "", resource.InvalidCode("invalid_id", "id 非法")
	}
	return parsed.String(), nil
}

func normalizeUUIDs(values []string, field string) ([]string, error) {
	result := make([]string, 0, len(values))
	seen := make(map[string]struct{}, len(values))
	for _, raw := range values {
		parsed, err := uuid.Parse(strings.TrimSpace(raw))
		if err != nil {
			return nil, errors.New(field + " 包含非法 UUID")
		}
		id := parsed.String()
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		result = append(result, id)
	}
	return result, nil
}

type NullableString struct {
	Set   bool
	Value *string
}

func (n *NullableString) UnmarshalJSON(data []byte) error {
	n.Set = true
	if string(data) == "null" {
		n.Value = nil
		return nil
	}
	var value string
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	n.Value = &value
	return nil
}

func normalizeOptionalText(value *string, maxLength int, field string) (*string, error) {
	if value == nil {
		return nil, nil
	}
	text := strings.TrimSpace(*value)
	if text == "" {
		return nil, nil
	}
	if utf8.RuneCountInString(text) > maxLength {
		return nil, errors.New(field + " 不能超过 " + strconv.Itoa(maxLength) + " 个字符")
	}
	if hasBrokenChar(text) {
		return nil, errors.New(field + " 含损坏字符，拒绝写入")
	}
	return &text, nil
}

func hasBrokenChar(value string) bool {
	return strings.ContainsRune(value, '\uFFFD')
}

func searchPattern(value string) any {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil
	}
	return "%" + value + "%"
}
