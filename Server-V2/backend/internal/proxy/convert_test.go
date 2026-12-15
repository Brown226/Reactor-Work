package proxy

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func mustJSON(t *testing.T, raw []byte) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("JSON 无效: %v\n%s", err, raw)
	}
	return out
}

func TestConvertAnthropicRequestToChat(t *testing.T) {
	raw := []byte(`{
		"model":"m","max_tokens":123,"temperature":0.5,"top_p":0.9,"stream":true,
		"stop_sequences":["END"],
		"system":[{"type":"text","text":"sys1"},{"type":"text","text":"sys2"}],
		"messages":[
			{"role":"user","content":[
				{"type":"text","text":"hi"},
				{"type":"image","source":{"type":"base64","media_type":"image/png","data":"AAA"}},
				{"type":"image","source":{"type":"url","url":"https://img.example/x.png"}}
			]},
			{"role":"assistant","content":[
				{"type":"text","text":"call"},
				{"type":"tool_use","id":"t1","name":"f","input":{"a":1}}
			]},
			{"role":"user","content":[
				{"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":"ok"}]},
				{"type":"text","text":"done"}
			]}
		],
		"tools":[{"name":"f","description":"d","input_schema":{"type":"object"}}],
		"tool_choice":{"type":"tool","name":"f","disable_parallel_tool_use":true}
	}`)
	converted, err := convertRequest(raw, protocolAnthropic, protocolChat)
	if err != nil {
		t.Fatal(err)
	}
	out := mustJSON(t, converted)
	if out["max_tokens"] != float64(123) || out["stream"] != true || out["parallel_tool_calls"] != false {
		t.Fatalf("基础字段转换错误: %#v", out)
	}
	messages := out["messages"].([]any)
	if len(messages) != 5 {
		t.Fatalf("消息数 = %d: %#v", len(messages), messages)
	}
	system := messages[0].(map[string]any)
	if system["role"] != "system" || system["content"] != "sys1\nsys2" {
		t.Fatalf("system 转换错误: %#v", system)
	}
	user := messages[1].(map[string]any)
	parts := user["content"].([]any)
	if parts[0].(map[string]any)["text"] != "hi" ||
		parts[1].(map[string]any)["image_url"].(map[string]any)["url"] != "data:image/png;base64,AAA" ||
		parts[2].(map[string]any)["image_url"].(map[string]any)["url"] != "https://img.example/x.png" {
		t.Fatalf("user 多模态转换错误: %#v", parts)
	}
	assistant := messages[2].(map[string]any)
	if assistant["content"] != "call" {
		t.Fatalf("assistant 文本 = %#v", assistant["content"])
	}
	call := assistant["tool_calls"].([]any)[0].(map[string]any)
	if call["id"] != "t1" || call["function"].(map[string]any)["arguments"] != `{"a":1}` {
		t.Fatalf("tool_use 转换错误: %#v", call)
	}
	tool := messages[3].(map[string]any)
	if tool["role"] != "tool" || tool["tool_call_id"] != "t1" || tool["content"] != "ok" {
		t.Fatalf("tool_result 转换错误: %#v", tool)
	}
	finalUser := messages[4].(map[string]any)
	if finalUser["role"] != "user" || finalUser["content"] != "done" {
		t.Fatalf("tool_result 后的 user 文本丢失: %#v", finalUser)
	}
}

func TestConvertOpenAIRequestToAnthropic(t *testing.T) {
	raw := []byte(`{
		"model":"m","max_completion_tokens":77,"temperature":0.6,"top_p":0.8,"stream":true,
		"stop":["X","Y"],
		"messages":[
			{"role":"system","content":"sys"},
			{"role":"user","content":[
				{"type":"text","text":"hi"},
				{"type":"image_url","image_url":{"url":"data:image/jpeg;base64,BB","detail":"high"}}
			]},
			{"role":"assistant","content":null,"tool_calls":[
				{"id":"c1","type":"function","function":{"name":"f","arguments":"{\"x\":2}"}}
			]},
			{"role":"tool","tool_call_id":"c1","content":[{"type":"text","text":"res"}]}
		],
		"tools":[{"type":"function","function":{"name":"f","parameters":{"type":"object"}}}],
		"tool_choice":"required","parallel_tool_calls":false
	}`)
	converted, err := convertRequest(raw, protocolChat, protocolAnthropic)
	if err != nil {
		t.Fatal(err)
	}
	out := mustJSON(t, converted)
	if out["max_tokens"] != float64(77) || out["system"] != "sys" || out["stream"] != true {
		t.Fatalf("基础字段转换错误: %#v", out)
	}
	choice := out["tool_choice"].(map[string]any)
	if choice["type"] != "any" || choice["disable_parallel_tool_use"] != true {
		t.Fatalf("tool_choice 转换错误: %#v", choice)
	}
	messages := out["messages"].([]any)
	userBlocks := messages[0].(map[string]any)["content"].([]any)
	image := userBlocks[1].(map[string]any)["source"].(map[string]any)
	if image["type"] != "base64" || image["media_type"] != "image/jpeg" || image["data"] != "BB" {
		t.Fatalf("图片转换错误: %#v", image)
	}
	assistantBlocks := messages[1].(map[string]any)["content"].([]any)
	toolUse := assistantBlocks[0].(map[string]any)
	if toolUse["type"] != "tool_use" || toolUse["input"].(map[string]any)["x"] != float64(2) {
		t.Fatalf("tool_use 转换错误: %#v", toolUse)
	}
	toolResult := messages[2].(map[string]any)["content"].([]any)[0].(map[string]any)
	if toolResult["type"] != "tool_result" || toolResult["tool_use_id"] != "c1" {
		t.Fatalf("tool_result 转换错误: %#v", toolResult)
	}
}

func TestConvertRequestRejectsUnsupportedFields(t *testing.T) {
	tests := []struct {
		name     string
		inbound  string
		upstream string
		body     string
		field    string
	}{
		{"anthropic thinking", protocolAnthropic, protocolChat, `{"messages":[{"role":"user","content":"hi"}],"thinking":{"type":"enabled"}}`, "thinking"},
		{"anthropic top_k", protocolAnthropic, protocolChat, `{"messages":[{"role":"user","content":"hi"}],"top_k":5}`, "top_k"},
		{"anthropic unknown", protocolAnthropic, protocolChat, `{"messages":[{"role":"user","content":"hi"}],"foo":1}`, "foo"},
		{"anthropic image tool_result", protocolAnthropic, protocolChat, `{"messages":[{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","content":[{"type":"image","source":{"type":"url","url":"https://x"}}]}]}]}`, "messages[0].tool_result"},
		{"openai n", protocolChat, protocolAnthropic, `{"messages":[{"role":"user","content":"hi"}],"n":2}`, "n"},
		{"openai response_format", protocolChat, protocolAnthropic, `{"messages":[{"role":"user","content":"hi"}],"response_format":{"type":"json_object"}}`, "response_format"},
		{"openai unknown", protocolChat, protocolAnthropic, `{"messages":[{"role":"user","content":"hi"}],"foo":1}`, "foo"},
		{"openai developer role", protocolChat, protocolAnthropic, `{"messages":[{"role":"developer","content":"hi"}]}`, "messages[0].role"},
		{"openai bad tool args", protocolChat, protocolAnthropic, `{"messages":[{"role":"assistant","tool_calls":[{"id":"c","type":"function","function":{"name":"f","arguments":"not-json"}}]}]}`, "messages[0].tool_calls[0].function.arguments"},
		{"openai temperature", protocolChat, protocolAnthropic, `{"messages":[{"role":"user","content":"hi"}],"temperature":1.5}`, "temperature"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			_, err := convertRequest([]byte(test.body), test.inbound, test.upstream)
			if err == nil || !strings.Contains(err.Error(), test.field) {
				t.Fatalf("err = %v, want field %q", err, test.field)
			}
		})
	}
}

func TestConvertRequestDefaultsAnthropicMaxTokens(t *testing.T) {
	converted, err := convertRequest([]byte(`{"messages":[{"role":"user","content":"hi"}]}`), protocolChat, protocolAnthropic)
	if err != nil {
		t.Fatal(err)
	}
	if mustJSON(t, converted)["max_tokens"] != float64(anthropicDefaultMaxTokens) {
		t.Fatalf("未使用默认 max_tokens: %s", converted)
	}
}

func TestConvertNonStreamResponses(t *testing.T) {
	anthropic := []byte(`{"id":"msg_1","model":"claude","content":[{"type":"text","text":"hello "},{"type":"text","text":"world"},{"type":"tool_use","id":"tu1","name":"f","input":{"q":1}}],"stop_reason":"tool_use","usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":3,"cache_creation_input_tokens":2}}`)
	converted, err := convertResponse(anthropic, protocolAnthropic, protocolChat, "fallback")
	if err != nil {
		t.Fatal(err)
	}
	out := mustJSON(t, converted)
	choice := out["choices"].([]any)[0].(map[string]any)
	if choice["finish_reason"] != "tool_calls" {
		t.Fatalf("finish_reason = %#v", choice["finish_reason"])
	}
	message := choice["message"].(map[string]any)
	if message["content"] != "hello world" {
		t.Fatalf("content = %#v", message["content"])
	}
	usage := out["usage"].(map[string]any)
	if usage["prompt_tokens"] != float64(15) || usage["completion_tokens"] != float64(5) || usage["total_tokens"] != float64(20) {
		t.Fatalf("usage = %#v", usage)
	}
	if usage["prompt_tokens_details"].(map[string]any)["cached_tokens"] != float64(3) {
		t.Fatalf("cached usage = %#v", usage)
	}

	chat := []byte(`{"id":"chat_1","model":"gpt","choices":[{"message":{"role":"assistant","content":"hi","tool_calls":[{"id":"c","type":"function","function":{"name":"f","arguments":"{\"a\":1}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":20,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":8}}}`)
	converted, err = convertResponse(chat, protocolChat, protocolAnthropic, "fallback")
	if err != nil {
		t.Fatal(err)
	}
	out = mustJSON(t, converted)
	if out["type"] != "message" || out["role"] != "assistant" || out["stop_reason"] != "tool_use" {
		t.Fatalf("Anthropic 回执字段错误: %#v", out)
	}
	blocks := out["content"].([]any)
	if len(blocks) != 2 || blocks[0].(map[string]any)["type"] != "text" || blocks[1].(map[string]any)["type"] != "tool_use" {
		t.Fatalf("content 转换错误: %#v", blocks)
	}
	usage = out["usage"].(map[string]any)
	if usage["input_tokens"] != float64(12) || usage["output_tokens"] != float64(5) || usage["cache_read_input_tokens"] != float64(8) {
		t.Fatalf("usage = %#v", usage)
	}
}

func TestConvertStreamOpenAIToAnthropic(t *testing.T) {
	converter, err := newStreamConverter(context.Background(), protocolChat, protocolAnthropic, "fallback")
	if err != nil {
		t.Fatal(err)
	}
	events := []sseEvent{
		{Data: []byte(`{"id":"chat_1","model":"gpt","choices":[{"delta":{"role":"assistant"},"finish_reason":null}]}`)},
		{Data: []byte(`{"choices":[{"delta":{"content":"Hel"}}]}`)},
		{Data: []byte(`{"choices":[{"delta":{"content":"lo"}}]}`)},
		{Data: []byte(`{"choices":[{"delta":{},"finish_reason":"stop"}]}`)},
		{Data: []byte(`{"usage":{"prompt_tokens":10,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":4}}}`)},
		{Type: "done"},
	}
	var out strings.Builder
	for _, event := range events {
		out.Write(converter.Convert(event))
	}
	out.Write(converter.Finish())
	text := out.String()
	for _, want := range []string{"event: message_start", `"input_tokens":0`, "event: content_block_start", "event: content_block_delta", `"text":"Hel"`, "event: content_block_stop", `"stop_reason":"end_turn"`, `"input_tokens":6`, "event: message_stop"} {
		if !strings.Contains(text, want) {
			t.Fatalf("流式输出缺少 %q:\n%s", want, text)
		}
	}
	if strings.Count(text, "event: message_start") != 1 || strings.Count(text, "event: message_stop") != 1 {
		t.Fatalf("终止事件数量错误:\n%s", text)
	}
	for _, frame := range strings.Split(text, "\n\n") {
		if strings.TrimSpace(frame) != "" && !strings.HasPrefix(frame, "event: ") {
			t.Fatalf("出现不完整帧: %q", frame)
		}
	}
}

func TestConvertStreamOpenAIToolAndError(t *testing.T) {
	converter, err := newStreamConverter(context.Background(), protocolChat, protocolAnthropic, "")
	if err != nil {
		t.Fatal(err)
	}
	events := []sseEvent{
		{Data: []byte(`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"f","arguments":"{\"a\":"}}]}}]}`)},
		{Data: []byte(`{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]}}]}`)},
		{Data: []byte(`{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}`)},
		{Type: "done"},
	}
	var out strings.Builder
	for _, event := range events {
		out.Write(converter.Convert(event))
	}
	text := out.String()
	for _, want := range []string{`"type":"tool_use"`, `"id":"call_1"`, `"partial_json":"{\"a\":"`, `"partial_json":"1}"`, `"stop_reason":"tool_use"`} {
		if !strings.Contains(text, want) {
			t.Fatalf("工具流转换缺少 %q:\n%s", want, text)
		}
	}

	converter, _ = newStreamConverter(context.Background(), protocolChat, protocolAnthropic, "")
	text = string(converter.Convert(sseEvent{Data: []byte(`{"error":{"type":"rate_limit_error","message":"slow"}}`)}))
	if !strings.Contains(text, "event: error") || !strings.Contains(text, `"code":"rate_limit_error"`) || strings.Contains(text, "message_stop") {
		t.Fatalf("上游错误转换错误:\n%s", text)
	}
}

func TestConvertStreamAnthropicToOpenAI(t *testing.T) {
	converter, err := newStreamConverter(context.Background(), protocolAnthropic, protocolChat, "fallback")
	if err != nil {
		t.Fatal(err)
	}
	events := []sseEvent{
		{Type: "message_start", Data: []byte(`{"message":{"id":"msg_1","model":"claude","usage":{"input_tokens":10,"cache_read_input_tokens":2}}}`)},
		{Type: "content_block_start", Data: []byte(`{"index":0,"content_block":{"type":"text","text":""}}`)},
		{Type: "content_block_delta", Data: []byte(`{"index":0,"delta":{"type":"text_delta","text":"Hi"}}`)},
		{Type: "content_block_stop", Data: []byte(`{"index":0}`)},
		{Type: "message_delta", Data: []byte(`{"delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":3}}`)},
		{Type: "message_stop", Data: []byte(`{"type":"message_stop"}`)},
	}
	var out strings.Builder
	for _, event := range events {
		out.Write(converter.Convert(event))
	}
	text := out.String()
	for _, want := range []string{`"role":"assistant"`, `"content":"Hi"`, `"finish_reason":"stop"`, `"prompt_tokens":12`, `"completion_tokens":3`, `"total_tokens":15`, "data: [DONE]"} {
		if !strings.Contains(text, want) {
			t.Fatalf("OpenAI 流式输出缺少 %q:\n%s", want, text)
		}
	}

	converter, _ = newStreamConverter(context.Background(), protocolAnthropic, protocolChat, "")
	events = []sseEvent{
		{Type: "message_start", Data: []byte(`{"message":{"id":"msg_2","usage":{"input_tokens":1}}}`)},
		{Type: "content_block_start", Data: []byte(`{"index":0,"content_block":{"type":"tool_use","id":"tu_1","name":"f"}}`)},
		{Type: "content_block_delta", Data: []byte(`{"index":0,"delta":{"type":"input_json_delta","partial_json":"{\"a\":1}"}}`)},
		{Type: "message_delta", Data: []byte(`{"delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":2}}`)},
		{Type: "message_stop", Data: []byte(`{"type":"message_stop"}`)},
	}
	out.Reset()
	for _, event := range events {
		out.Write(converter.Convert(event))
	}
	text = out.String()
	for _, want := range []string{`"tool_calls":[{"function":{"arguments":"","name":"f"},"id":"tu_1","index":0,"type":"function"}]`, `"arguments":"{\"a\":1}"`, `"finish_reason":"tool_calls"`, "data: [DONE]"} {
		if !strings.Contains(text, want) {
			t.Fatalf("工具流输出缺少 %q:\n%s", want, text)
		}
	}
}

func TestConvertStreamAnthropicErrorAndMissingStop(t *testing.T) {
	converter, _ := newStreamConverter(context.Background(), protocolAnthropic, protocolChat, "")
	text := string(converter.Convert(sseEvent{Type: "error", Data: []byte(`{"error":{"type":"overloaded_error","message":"busy"}}`)}))
	// 错误文案统一走公共翻译：未知的上游原文按 upstream_error 的默认文案返回。
	if !strings.Contains(text, `"code":"upstream_error"`) || !strings.Contains(text, `"message":"上游服务请求失败，请检查服务配置后重试。"`) || strings.Contains(text, "[DONE]") {
		t.Fatalf("错误事件转换错误:\n%s", text)
	}

	converter, _ = newStreamConverter(context.Background(), protocolAnthropic, protocolChat, "")
	_ = converter.Convert(sseEvent{Type: "message_start", Data: []byte(`{"message":{"id":"m","usage":{"input_tokens":1}}}`)})
	text = string(converter.Finish())
	if !strings.Contains(text, `"error"`) || strings.Contains(text, "[DONE]") {
		t.Fatalf("缺失 message_stop 时未明确失败:\n%s", text)
	}
}
