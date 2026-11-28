package reactordesktoppaudit

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func stringPointer(value string) *string { return &value }
func int64Pointer(value int64) *int64    { return &value }
func float64Pointer(value float64) *float64 {
	return &value
}

func TestNormalizeEventUsage(t *testing.T) {
	raw := json.RawMessage(`{
		"eventId":"evt-1",
		"ts":"2026-11-28T10:00:00+08:00",
		"sessionId":" session ",
		"sessionType":"code",
		"action":"tool_call",
		"toolName":"shell",
		"target":"workspace",
		"outcome":"ok",
		"approvalDecision":"allow",
		"policyMode":"build",
		"durationMs":12,
		"errorCode":"",
		"summary":" 执行命令 ",
		"usage":{"model":"model-a","provider":"provider-a","inputTokens":10,"outputTokens":20,"totalTokens":30,"cost":0.25,"currency":"CNY"},
		"details":{"tool":"shell"}
	}`)
	event, err := normalizeEvent(raw)
	if err != nil {
		t.Fatal(err)
	}
	if event.EventID != "evt-1" || event.Action != "tool_call" {
		t.Fatalf("基础字段异常: %+v", event)
	}
	if event.TS.Format(time.RFC3339) != "2026-11-28T02:00:00Z" {
		t.Fatalf("时间未转为 UTC: %s", event.TS)
	}
	if event.SessionID == nil || *event.SessionID != "session" {
		t.Fatalf("sessionId=%v", event.SessionID)
	}
	if event.ErrorCode != nil {
		t.Fatalf("空错误码应归一化为 nil: %v", event.ErrorCode)
	}
	if event.Summary == nil || *event.Summary != "执行命令" {
		t.Fatalf("summary=%v", event.Summary)
	}
	if event.Model == nil || *event.Model != "model-a" || event.Provider == nil || *event.Provider != "provider-a" {
		t.Fatalf("usage 模型字段未展开: %+v", event)
	}
	if event.InputTokens == nil || *event.InputTokens != 10 || event.OutputTokens == nil || *event.OutputTokens != 20 {
		t.Fatalf("usage token 未展开: %+v", event)
	}
	if event.Cost == nil || *event.Cost != 0.25 || event.Currency == nil || *event.Currency != "CNY" {
		t.Fatalf("usage 费用未展开: %+v", event)
	}
	if string(event.Details) != `{"tool":"shell"}` {
		t.Fatalf("details=%s", event.Details)
	}
}

func TestNormalizeEventFlatFieldsTakePrecedence(t *testing.T) {
	raw := json.RawMessage(`{
		"eventId":"evt-2",
		"ts":"2026-11-28T02:00:00Z",
		"action":"model_call",
		"model":"flat-model",
		"provider":"flat-provider",
		"inputTokens":1,
		"outputTokens":2,
		"totalTokens":3,
		"cost":0.5,
		"currency":"USD",
		"usage":{"model":"usage-model","provider":"usage-provider","inputTokens":9,"outputTokens":9,"totalTokens":9,"cost":9,"currency":"CNY"}
	}`)
	event, err := normalizeEvent(raw)
	if err != nil {
		t.Fatal(err)
	}
	if event.Model == nil || *event.Model != "flat-model" || event.Provider == nil || *event.Provider != "flat-provider" {
		t.Fatalf("扁平字段未优先: %+v", event)
	}
	if event.InputTokens == nil || *event.InputTokens != 1 || event.TotalTokens == nil || *event.TotalTokens != 3 {
		t.Fatalf("扁平 token 未优先: %+v", event)
	}
	if event.Cost == nil || *event.Cost != 0.5 || event.Currency == nil || *event.Currency != "USD" {
		t.Fatalf("扁平费用未优先: %+v", event)
	}
}

func TestNormalizeEventRejectsInvalid(t *testing.T) {
	validTS := `"2026-11-28T02:00:00Z"`
	invalid := []string{
		`null`,
		`[]`,
		`{"ts":` + validTS + `,"action":"tool_call"}`,
		`{"eventId":"` + strings.Repeat("x", maxEventIDLength+1) + `","ts":` + validTS + `,"action":"tool_call"}`,
		`{"eventId":"e1","ts":"bad","action":"tool_call"}`,
		`{"eventId":"e1","ts":` + validTS + `}`,
		`{"eventId":"e1","ts":` + validTS + `,"action":"tool_call","durationMs":-1}`,
		`{"eventId":"e1","ts":` + validTS + `,"action":"tool_call","durationMs":2147483648}`,
		`{"eventId":"e1","ts":` + validTS + `,"action":"tool_call","inputTokens":-1}`,
		`{"eventId":"e1","ts":` + validTS + `,"action":"tool_call","cost":-0.1}`,
		`{"eventId":"e1","ts":` + validTS + `,"action":"tool_call","cost":10000000000}`,
		`{"eventId":"e1","ts":` + validTS + `,"action":"tool_call","summary":"` + strings.Repeat("a", maxSummaryRunes+1) + `"}`,
	}
	for index, raw := range invalid {
		if _, err := normalizeEvent(json.RawMessage(raw)); err == nil {
			t.Fatalf("非法事件 %d 未被拒绝: %s", index, raw)
		}
	}

	valid := `{"eventId":"e1","ts":` + validTS + `,"action":"tool_call","summary":"` + strings.Repeat("a", maxSummaryRunes) + `"}`
	if _, err := normalizeEvent(json.RawMessage(valid)); err != nil {
		t.Fatalf("500 字 summary 应通过: %v", err)
	}
}

func TestPrepareEventsDeduplicates(t *testing.T) {
	rawEvents := []json.RawMessage{
		json.RawMessage(`{"eventId":"e1","ts":"2026-11-28T02:00:00Z","action":"tool_call"}`),
		json.RawMessage(`{"eventId":"e1","ts":"2026-11-28T02:00:01Z","action":"tool_call"}`),
		json.RawMessage(`{"eventId":"","ts":"2026-11-28T02:00:00Z","action":"tool_call"}`),
		json.RawMessage(`{"eventId":"e3","ts":"2026-11-28T02:00:00Z","action":"tool_call"}`),
	}
	valid, rejected, duplicates := prepareEvents(rawEvents)
	if len(valid) != 2 || len(rejected) != 1 || duplicates != 1 {
		t.Fatalf("valid=%d rejected=%d duplicates=%d", len(valid), len(rejected), duplicates)
	}
	if rejected[0].EventID != "(missing)" {
		t.Fatalf("rejected=%+v", rejected[0])
	}
}

func TestEventIDForError(t *testing.T) {
	if got := eventIDForError(json.RawMessage(`{"eventId":" e1 "}`)); got != "e1" {
		t.Fatalf("eventId=%q", got)
	}
	if got := eventIDForError(json.RawMessage(`null`)); got != "(missing)" {
		t.Fatalf("eventId=%q", got)
	}
}
