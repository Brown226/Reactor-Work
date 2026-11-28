package reactorquotaalert

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

const maxAlertPageSize = 200

type scope struct {
	Type string
	ID   *string
}

type ruleInput struct {
	ScopeType        string  `json:"scopeType"`
	ScopeID          *string `json:"scopeId"`
	ThresholdPercent *int    `json:"thresholdPercent"`
	Enabled          *bool   `json:"enabled"`
}

type optionalString struct {
	set   bool
	value *string
}

func (o *optionalString) UnmarshalJSON(data []byte) error {
	o.set = true
	if bytes.Equal(bytes.TrimSpace(data), []byte("null")) {
		o.value = nil
		return nil
	}
	var value string
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	o.value = &value
	return nil
}

type rulePatchInput struct {
	ScopeType        *string        `json:"scopeType"`
	ScopeID          optionalString `json:"scopeId"`
	ThresholdPercent *int           `json:"thresholdPercent"`
	Enabled          *bool          `json:"enabled"`
}

func (in rulePatchInput) empty() bool {
	return in.ScopeType == nil && !in.ScopeID.set && in.ThresholdPercent == nil && in.Enabled == nil
}

func normalizeScope(scopeType string, scopeID *string) (scope, error) {
	scopeType = strings.ToLower(strings.TrimSpace(scopeType))
	switch scopeType {
	case "all":
		if scopeID != nil && strings.TrimSpace(*scopeID) != "" {
			return scope{}, resource.Invalid("scopeType=all 时不能提供 scopeId")
		}
		return scope{Type: "all"}, nil
	case "group", "user":
		if scopeID == nil || strings.TrimSpace(*scopeID) == "" {
			return scope{}, resource.Invalid("group/user 范围必须提供 scopeId")
		}
		id, err := uuid.Parse(strings.TrimSpace(*scopeID))
		if err != nil {
			return scope{}, resource.Invalid("scopeId 必须是合法 UUID")
		}
		value := id.String()
		return scope{Type: scopeType, ID: &value}, nil
	default:
		return scope{}, resource.Invalid("scopeType 仅支持 all、group、user")
	}
}

func validateThreshold(value int) error {
	if value < 1 || value > 100 {
		return resource.Invalid("thresholdPercent 必须在 1 到 100 之间")
	}
	return nil
}

func pathUUID(r *http.Request, name string) (string, error) {
	value, err := uuid.Parse(strings.TrimSpace(chi.URLParam(r, name)))
	if err != nil {
		return "", resource.Invalid(name + " 无效")
	}
	return value.String(), nil
}

type alertFilter struct {
	RuleID       *string
	UserID       *string
	Acknowledged *bool
	Page         int
	PageSize     int
}

func parseAlertFilter(r *http.Request) (alertFilter, error) {
	query := r.URL.Query()
	filter := alertFilter{Page: 1, PageSize: 20}
	if raw := strings.TrimSpace(query.Get("ruleId")); raw != "" {
		id, err := uuid.Parse(raw)
		if err != nil {
			return filter, resource.Invalid("ruleId 无效")
		}
		value := id.String()
		filter.RuleID = &value
	}
	if raw := strings.TrimSpace(query.Get("userId")); raw != "" {
		id, err := uuid.Parse(raw)
		if err != nil {
			return filter, resource.Invalid("userId 无效")
		}
		value := id.String()
		filter.UserID = &value
	}
	if raw := strings.TrimSpace(query.Get("acknowledged")); raw != "" {
		value, err := parseQueryBool(raw)
		if err != nil {
			return filter, resource.Invalid("acknowledged 需为 true/false 或 1/0")
		}
		filter.Acknowledged = &value
	}
	if raw := strings.TrimSpace(query.Get("page")); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > 1_000_000 {
			return filter, resource.Invalid("page 无效")
		}
		filter.Page = value
	}
	pageSizeRaw := strings.TrimSpace(query.Get("pageSize"))
	if pageSizeRaw == "" {
		pageSizeRaw = strings.TrimSpace(query.Get("page_size"))
	}
	if pageSizeRaw != "" {
		value, err := strconv.Atoi(pageSizeRaw)
		if err != nil || value < 1 || value > maxAlertPageSize {
			return filter, resource.Invalid("pageSize 无效")
		}
		filter.PageSize = value
	}
	return filter, nil
}

func parseQueryBool(raw string) (bool, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "true", "1":
		return true, nil
	case "false", "0":
		return false, nil
	default:
		return false, errors.New("布尔值无效")
	}
}
