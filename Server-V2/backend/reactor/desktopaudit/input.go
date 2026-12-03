package reactordesktoppaudit

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxBatchEvents   = 200
	maxEventIDLength = 128
	maxSummaryRunes  = 500
	maxCostValue     = 10_000_000_000
)

type usageInput struct {
	Model        *string  `json:"model"`
	Provider     *string  `json:"provider"`
	InputTokens  *int64   `json:"inputTokens"`
	OutputTokens *int64   `json:"outputTokens"`
	TotalTokens  *int64   `json:"totalTokens"`
	Cost         *float64 `json:"cost"`
	Currency     *string  `json:"currency"`
	// DirectBaseURL 只在直连调用时出现；服务端据此把用量回流成 model_calls。
	DirectBaseURL *string `json:"directBaseUrl"`
	// CacheReadTokens 供回流时还原缓存命中数（网关口径的 cached_input_tokens）。
	CacheReadTokens *int64 `json:"cacheReadTokens"`
}

type eventInput struct {
	EventID          string          `json:"eventId"`
	TS               string          `json:"ts"`
	SessionID        *string         `json:"sessionId"`
	SessionType      *string         `json:"sessionType"`
	Action           string          `json:"action"`
	ToolName         *string         `json:"toolName"`
	Target           *string         `json:"target"`
	Outcome          *string         `json:"outcome"`
	ApprovalDecision *string         `json:"approvalDecision"`
	PolicyMode       *string         `json:"policyMode"`
	DurationMS       *int64          `json:"durationMs"`
	ErrorCode        *string         `json:"errorCode"`
	Summary          *string         `json:"summary"`
	Model            *string         `json:"model"`
	Provider         *string         `json:"provider"`
	InputTokens      *int64          `json:"inputTokens"`
	OutputTokens     *int64          `json:"outputTokens"`
	TotalTokens      *int64          `json:"totalTokens"`
	Cost             *float64        `json:"cost"`
	Currency         *string         `json:"currency"`
	Details          json.RawMessage `json:"details"`
	Usage            *usageInput     `json:"usage"`
}

type auditEvent struct {
	EventID          string
	TS               time.Time
	SessionID        *string
	SessionType      *string
	Action           string
	ToolName         *string
	Target           *string
	Outcome          *string
	ApprovalDecision *string
	PolicyMode       *string
	DurationMS       *int64
	ErrorCode        *string
	Summary          *string
	Model            *string
	Provider         *string
	InputTokens      *int64
	OutputTokens     *int64
	TotalTokens      *int64
	Cost             *float64
	Currency         *string
	Details          json.RawMessage
	// DirectBaseURL 非空表示这条 model_call 走的是客户端直连，服务端需要回流用量。
	DirectBaseURL *string
	// CacheReadTokens 直连回流的缓存命中 token 数。
	CacheReadTokens *int64
}

type rejectedEvent struct {
	EventID string `json:"eventId"`
	Reason  string `json:"reason"`
}

type batchResult struct {
	Accepted   int             `json:"accepted"`
	Duplicates int             `json:"duplicates"`
	Rejected   []rejectedEvent `json:"rejected"`
}

func normalizeEvent(raw json.RawMessage) (auditEvent, error) {
	var input eventInput
	if err := json.Unmarshal(raw, &input); err != nil {
		return auditEvent{}, errors.New("事件格式非法")
	}
	eventID := input.EventID
	if eventID == "" {
		return auditEvent{}, errors.New("eventId 必填")
	}
	if len(eventID) > maxEventIDLength {
		return auditEvent{}, fmt.Errorf("eventId 最多 %d 个字符", maxEventIDLength)
	}
	ts, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(input.TS))
	if err != nil {
		return auditEvent{}, errors.New("ts 必须是 RFC3339 时间")
	}
	action := strings.TrimSpace(input.Action)
	if action == "" {
		return auditEvent{}, errors.New("action 必填")
	}
	if len(action) > 128 {
		return auditEvent{}, errors.New("action 过长")
	}
	duration, err := normalizeCount(input.DurationMS, "durationMs")
	if err != nil {
		return auditEvent{}, err
	}
	if duration != nil && *duration > math.MaxInt32 {
		return auditEvent{}, errors.New("durationMs 超出范围")
	}

	event := auditEvent{
		EventID:          eventID,
		TS:               ts.UTC(),
		SessionID:        optionalString(input.SessionID),
		SessionType:      optionalString(input.SessionType),
		Action:           action,
		ToolName:         optionalString(input.ToolName),
		Target:           optionalString(input.Target),
		Outcome:          optionalString(input.Outcome),
		ApprovalDecision: optionalString(input.ApprovalDecision),
		PolicyMode:       optionalString(input.PolicyMode),
		DurationMS:       duration,
		ErrorCode:        optionalString(input.ErrorCode),
		Details:          normalizeDetails(input.Details),
	}
	if input.Summary != nil {
		summary := strings.TrimSpace(*input.Summary)
		if utf8.RuneCountInString(summary) > maxSummaryRunes {
			return auditEvent{}, fmt.Errorf("summary 最多 %d 个字符", maxSummaryRunes)
		}
		if summary != "" {
			event.Summary = &summary
		}
	}

	event.Model = firstString(input.Model, usageString(input.Usage, func(usage *usageInput) *string { return usage.Model }))
	event.Provider = firstString(input.Provider, usageString(input.Usage, func(usage *usageInput) *string { return usage.Provider }))
	event.InputTokens, err = normalizeCount(firstInt(input.InputTokens, usageInt(input.Usage, func(usage *usageInput) *int64 { return usage.InputTokens })), "inputTokens")
	if err != nil {
		return auditEvent{}, err
	}
	event.OutputTokens, err = normalizeCount(firstInt(input.OutputTokens, usageInt(input.Usage, func(usage *usageInput) *int64 { return usage.OutputTokens })), "outputTokens")
	if err != nil {
		return auditEvent{}, err
	}
	event.TotalTokens, err = normalizeCount(firstInt(input.TotalTokens, usageInt(input.Usage, func(usage *usageInput) *int64 { return usage.TotalTokens })), "totalTokens")
	if err != nil {
		return auditEvent{}, err
	}
	cost := firstFloat(input.Cost, usageFloat(input.Usage, func(usage *usageInput) *float64 { return usage.Cost }))
	if cost != nil {
		if math.IsNaN(*cost) || math.IsInf(*cost, 0) || *cost < 0 || *cost >= maxCostValue {
			return auditEvent{}, errors.New("cost 非法")
		}
	}
	event.Cost = cost
	event.Currency = firstString(input.Currency, usageString(input.Usage, func(usage *usageInput) *string { return usage.Currency }))
	// 直连回流字段：只从 usage 里取，不接受事件顶层注入，避免伪造。
	event.DirectBaseURL = usageString(input.Usage, func(usage *usageInput) *string { return usage.DirectBaseURL })
	event.CacheReadTokens, err = normalizeCount(usageInt(input.Usage, func(usage *usageInput) *int64 { return usage.CacheReadTokens }), "cacheReadTokens")
	if err != nil {
		return auditEvent{}, err
	}
	return event, nil
}

func prepareEvents(rawEvents []json.RawMessage) ([]auditEvent, []rejectedEvent, int) {
	valid := make([]auditEvent, 0, len(rawEvents))
	rejected := make([]rejectedEvent, 0)
	seen := make(map[string]struct{}, len(rawEvents))
	duplicates := 0
	for _, raw := range rawEvents {
		event, err := normalizeEvent(raw)
		if err != nil {
			rejected = append(rejected, rejectedEvent{
				EventID: eventIDForError(raw),
				Reason:  err.Error(),
			})
			continue
		}
		if _, ok := seen[event.EventID]; ok {
			duplicates++
			continue
		}
		seen[event.EventID] = struct{}{}
		valid = append(valid, event)
	}
	return valid, rejected, duplicates
}

func eventIDForError(raw json.RawMessage) string {
	var probe struct {
		EventID string `json:"eventId"`
	}
	if err := json.Unmarshal(raw, &probe); err == nil && strings.TrimSpace(probe.EventID) != "" {
		return strings.TrimSpace(probe.EventID)
	}
	return "(missing)"
}

func optionalString(value *string) *string {
	if value == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*value)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func normalizeCount(value *int64, label string) (*int64, error) {
	if value == nil {
		return nil, nil
	}
	if *value < 0 {
		return nil, fmt.Errorf("%s 不能为负数", label)
	}
	count := *value
	return &count, nil
}

func normalizeDetails(value json.RawMessage) json.RawMessage {
	trimmed := bytes.TrimSpace(value)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil
	}
	return append(json.RawMessage(nil), trimmed...)
}

func firstString(primary, fallback *string) *string {
	if primary != nil {
		return optionalString(primary)
	}
	return optionalString(fallback)
}

func firstInt(primary, fallback *int64) *int64 {
	if primary != nil {
		return primary
	}
	return fallback
}

func firstFloat(primary, fallback *float64) *float64 {
	if primary != nil {
		return primary
	}
	return fallback
}

func usageString(usage *usageInput, pick func(*usageInput) *string) *string {
	if usage == nil {
		return nil
	}
	return pick(usage)
}

func usageInt(usage *usageInput, pick func(*usageInput) *int64) *int64 {
	if usage == nil {
		return nil
	}
	return pick(usage)
}

func usageFloat(usage *usageInput, pick func(*usageInput) *float64) *float64 {
	if usage == nil {
		return nil
	}
	return pick(usage)
}
