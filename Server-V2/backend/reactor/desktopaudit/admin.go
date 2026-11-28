package reactordesktoppaudit

import (
	"encoding/csv"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerAdmin(router chi.Router) {
	router.Get("/desktop-audit", s.adminListEvents)
}

func (s *Service) adminListEvents(w http.ResponseWriter, r *http.Request) {
	s.adminListEventsForUsers(w, r, nil)
}

func (s *Service) adminListEventsForUsers(
	w http.ResponseWriter,
	r *http.Request,
	visibleUsers []string,
) {
	if !s.requirePool(w, r) {
		return
	}
	params, err := parseListParams(r)
	if err != nil {
		resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
		return
	}
	params.VisibleUsers = visibleUsers
	items, total, err := s.listEvents(r.Context(), params)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if strings.EqualFold(r.URL.Query().Get("format"), "csv") {
		writeAuditCSV(w, items)
		return
	}
	payload := map[string]any{
		"items": items, "total": total, "page": params.Page, "pageSize": params.PageSize,
	}
	if truthy(r.URL.Query().Get("stats")) {
		stats, err := s.auditStats(r.Context(), params)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		payload["stats"] = stats
	}
	resource.JSON(r.Context(), w, http.StatusOK, payload)
}

func truthy(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "1", "true", "yes":
		return true
	default:
		return false
	}
}

func parseListParams(r *http.Request) (listParams, error) {
	query := r.URL.Query()
	page, err := queryInt(query.Get("page"), 1, 0)
	if err != nil {
		return listParams{}, err
	}
	pageSize, err := queryInt(query.Get("pageSize"), 20, 1000)
	if err != nil {
		return listParams{}, err
	}
	var from, to *time.Time
	if raw := strings.TrimSpace(query.Get("from")); raw != "" {
		from, err = parseQueryTime(raw, false)
		if err != nil {
			return listParams{}, err
		}
	}
	if raw := strings.TrimSpace(query.Get("to")); raw != "" {
		to, err = parseQueryTime(raw, true)
		if err != nil {
			return listParams{}, err
		}
	}
	if from != nil && to != nil && from.After(*to) {
		return listParams{}, errFromAfterTo
	}
	return listParams{
		Page:     page,
		PageSize: pageSize,
		Action:   strings.TrimSpace(query.Get("action")),
		UID:      strings.TrimSpace(query.Get("uid")),
		From:     from,
		To:       to,
	}, nil
}

var errFromAfterTo = &resource.Error{Status: http.StatusBadRequest, Code: "invalid_request", Message: "from 不能晚于 to"}

func queryInt(raw string, fallback, maxValue int) (int, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value <= 0 {
		return 0, &resource.Error{Status: http.StatusBadRequest, Code: "invalid_request", Message: "分页参数必须是正整数"}
	}
	if maxValue > 0 && value > maxValue {
		return 0, &resource.Error{Status: http.StatusBadRequest, Code: "invalid_request", Message: "pageSize 过大"}
	}
	return value, nil
}

func parseQueryTime(raw string, endOfDay bool) (*time.Time, error) {
	if parsed, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		value := parsed.UTC()
		return &value, nil
	}
	if parsed, err := time.Parse("2006-01-02", raw); err == nil {
		value := parsed.UTC()
		if endOfDay {
			value = value.Add(24*time.Hour - time.Nanosecond)
		}
		return &value, nil
	}
	return nil, &resource.Error{Status: http.StatusBadRequest, Code: "invalid_request", Message: "时间参数必须是 RFC3339 或 YYYY-MM-DD"}
}

func writeAuditCSV(w http.ResponseWriter, items []auditRecord) {
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="desktop-audit-`+strconv.FormatInt(time.Now().Unix(), 10)+`.csv"`)
	_, _ = w.Write([]byte("\xEF\xBB\xBF"))
	writer := csv.NewWriter(w)
	_ = writer.Write([]string{
		"id", "ts", "receivedAt", "uid", "sessionId", "sessionType", "action",
		"toolName", "target", "outcome", "approvalDecision", "policyMode",
		"durationMs", "errorCode", "summary", "model", "provider", "inputTokens",
		"outputTokens", "totalTokens", "cost", "currency", "details",
	})
	for _, item := range items {
		_ = writer.Write([]string{
			strconv.FormatInt(item.ID, 10),
			item.TS.Format(time.RFC3339Nano),
			item.ReceivedAt.Format(time.RFC3339Nano),
			item.UserID,
			stringValue(item.SessionID),
			stringValue(item.SessionType),
			item.Action,
			stringValue(item.ToolName),
			stringValue(item.Target),
			stringValue(item.Outcome),
			stringValue(item.ApprovalDecision),
			stringValue(item.PolicyMode),
			int64Value(item.DurationMS),
			stringValue(item.ErrorCode),
			stringValue(item.Summary),
			stringValue(item.Model),
			stringValue(item.Provider),
			int64Value(item.InputTokens),
			int64Value(item.OutputTokens),
			int64Value(item.TotalTokens),
			floatValue(item.Cost),
			stringValue(item.Currency),
			string(item.Details),
		})
	}
	writer.Flush()
}

func stringValue(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func int64Value(value *int64) string {
	if value == nil {
		return ""
	}
	return strconv.FormatInt(*value, 10)
}

func floatValue(value *float64) string {
	if value == nil {
		return ""
	}
	return strconv.FormatFloat(*value, 'f', -1, 64)
}
