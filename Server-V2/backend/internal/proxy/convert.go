package proxy

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

const (
	protocolChat      = "openai_chat_completions"
	protocolAnthropic = "anthropic"

	anthropicDefaultVersion   = "2023-06-01"
	anthropicDefaultMaxTokens = 4096
)

// protocolConversionError 表示请求字段无法安全映射到另一种协议。
// Field 只暴露字段名，不回显字段值，避免把图片 data URL 或工具参数写进日志/响应。
type protocolConversionError struct {
	Field   string
	Message string
}

func (e *protocolConversionError) Error() string {
	if e.Field == "" {
		return e.Message
	}
	return e.Field + ": " + e.Message
}

func convertibleProtocols(inbound, upstream string) bool {
	return (inbound == protocolChat && upstream == protocolAnthropic) ||
		(inbound == protocolAnthropic && upstream == protocolChat)
}

func upstreamPathForProtocol(protocol string) string {
	switch protocol {
	case protocolChat:
		return "/chat/completions"
	case protocolAnthropic:
		return "/messages"
	default:
		return ""
	}
}

func clientPathForProtocol(protocol string) string {
	switch protocol {
	case protocolChat:
		return "/v1/chat/completions"
	case protocolAnthropic:
		return "/v1/messages"
	default:
		return ""
	}
}

func protocolConversionErrorf(field, format string, args ...any) error {
	return &protocolConversionError{Field: field, Message: fmt.Sprintf(format, args...)}
}

func convertRequest(raw []byte, inbound, upstream string) ([]byte, error) {
	if inbound == upstream {
		return raw, nil
	}
	if !convertibleProtocols(inbound, upstream) {
		return nil, &protocolConversionError{Message: "不支持的跨协议请求转换"}
	}
	fields, _, err := rawObject(raw)
	if err != nil {
		return nil, err
	}
	if fields == nil {
		return nil, errors.New("请求体必须是 JSON 对象")
	}
	switch {
	case inbound == protocolAnthropic && upstream == protocolChat:
		return anthropicRequestToChat(fields)
	case inbound == protocolChat && upstream == protocolAnthropic:
		return chatRequestToAnthropic(fields)
	default:
		return nil, &protocolConversionError{Message: "不支持的跨协议请求转换"}
	}
}

var (
	anthropicRequestFields = map[string]bool{
		"model": true, "system": true, "messages": true, "max_tokens": true,
		"temperature": true, "top_p": true, "stream": true, "stop_sequences": true,
		"tools": true, "tool_choice": true,
	}
	anthropicDroppedRequestFields = map[string]bool{
		"metadata": true,
	}
	anthropicRejectedRequestFields = map[string]string{
		"thinking":    "Anthropic thinking 无法转换为 OpenAI Chat Completions",
		"top_k":       "OpenAI Chat Completions 不支持 top_k",
		"mcp_servers": "OpenAI Chat Completions 不支持 mcp_servers",
		"container":   "OpenAI Chat Completions 不支持 container",
	}

	openAIRequestFields = map[string]bool{
		"model": true, "messages": true, "max_tokens": true, "max_completion_tokens": true,
		"temperature": true, "top_p": true, "stop": true, "stream": true,
		"tools": true, "tool_choice": true, "parallel_tool_calls": true, "n": true,
	}
	openAIDroppedRequestFields = map[string]bool{
		"stream_options": true, "user": true, "metadata": true, "store": true,
		"service_tier": true, "prompt_cache_key": true, "safety_identifier": true,
	}
	openAIRejectedRequestFields = map[string]string{
		"best_of":            "Anthropic Messages 不支持 best_of",
		"logprobs":           "Anthropic Messages 不支持 logprobs",
		"top_logprobs":       "Anthropic Messages 不支持 top_logprobs",
		"response_format":    "Anthropic Messages 不支持 response_format",
		"reasoning_effort":   "Anthropic Messages 不支持 reasoning_effort",
		"presence_penalty":   "Anthropic Messages 不支持 presence_penalty",
		"frequency_penalty":  "Anthropic Messages 不支持 frequency_penalty",
		"seed":               "Anthropic Messages 不支持 seed",
		"audio":              "Anthropic Messages 不支持 audio",
		"modalities":         "Anthropic Messages 不支持非文本 modalities",
		"prediction":         "Anthropic Messages 不支持 prediction",
		"logit_bias":         "Anthropic Messages 不支持 logit_bias",
		"web_search_options": "Anthropic Messages 不支持 web_search_options",
		"functions":          "Anthropic Messages 只支持 tools，不支持旧版 functions",
		"function_call":      "Anthropic Messages 只支持 tool_choice，不支持旧版 function_call",
	}
)

type convertAnthropicImageSource struct {
	Type      string `json:"type"`
	MediaType string `json:"media_type"`
	Data      string `json:"data"`
	URL       string `json:"url"`
}

type convertAnthropicBlock struct {
	Type         string                       `json:"type"`
	Text         string                       `json:"text"`
	Source       *convertAnthropicImageSource `json:"source"`
	ID           string                       `json:"id"`
	Name         string                       `json:"name"`
	Input        json.RawMessage              `json:"input"`
	ToolUseID    string                       `json:"tool_use_id"`
	Content      json.RawMessage              `json:"content"`
	IsError      *bool                        `json:"is_error"`
	CacheControl json.RawMessage              `json:"cache_control"`
}

type convertAnthropicMessage struct {
	Role    string          `json:"role"`
	Content json.RawMessage `json:"content"`
}

type convertAnthropicTool struct {
	Type         string          `json:"type"`
	Name         string          `json:"name"`
	Description  string          `json:"description"`
	InputSchema  json.RawMessage `json:"input_schema"`
	CacheControl json.RawMessage `json:"cache_control"`
}

type convertOpenAIImageURL struct {
	URL    string `json:"url"`
	Detail string `json:"detail"`
}

type convertOpenAIContentPart struct {
	Type     string                 `json:"type"`
	Text     string                 `json:"text"`
	ImageURL *convertOpenAIImageURL `json:"image_url"`
}

type convertOpenAIToolCall struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

type convertOpenAIMessage struct {
	Role       string                  `json:"role"`
	Content    json.RawMessage         `json:"content"`
	ToolCallID string                  `json:"tool_call_id"`
	ToolCalls  []convertOpenAIToolCall `json:"tool_calls"`
	Name       string                  `json:"name"`
}

type convertOpenAITool struct {
	Type     string `json:"type"`
	Function struct {
		Name        string          `json:"name"`
		Description string          `json:"description"`
		Parameters  json.RawMessage `json:"parameters"`
	} `json:"function"`
}

func checkRequestFields(fields map[string]json.RawMessage, allowed, dropped map[string]bool, rejected map[string]string) error {
	for key := range fields {
		if allowed[key] || dropped[key] {
			continue
		}
		if reason, ok := rejected[key]; ok {
			return &protocolConversionError{Field: key, Message: reason}
		}
		return &protocolConversionError{Field: key, Message: "字段不支持跨协议转换"}
	}
	return nil
}

func decodeRaw(raw json.RawMessage, dst any) error {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	return json.Unmarshal(raw, dst)
}

func rawIsNull(raw json.RawMessage) bool {
	return len(raw) == 0 || strings.TrimSpace(string(raw)) == "null"
}

func anthropicRequestToChat(fields map[string]json.RawMessage) ([]byte, error) {
	if err := checkRequestFields(fields, anthropicRequestFields, anthropicDroppedRequestFields, anthropicRejectedRequestFields); err != nil {
		return nil, err
	}
	var model string
	if err := decodeRaw(fields["model"], &model); err != nil {
		return nil, protocolConversionErrorf("model", "必须是字符串")
	}
	var maxTokens *int64
	if err := decodeRaw(fields["max_tokens"], &maxTokens); err != nil {
		return nil, protocolConversionErrorf("max_tokens", "必须是整数")
	}
	if maxTokens != nil && *maxTokens <= 0 {
		return nil, protocolConversionErrorf("max_tokens", "必须为正整数")
	}
	var temperature, topP *float64
	if err := decodeRaw(fields["temperature"], &temperature); err != nil {
		return nil, protocolConversionErrorf("temperature", "必须是数字")
	}
	if err := decodeRaw(fields["top_p"], &topP); err != nil {
		return nil, protocolConversionErrorf("top_p", "必须是数字")
	}
	if temperature != nil && (*temperature < 0 || *temperature > 2) {
		return nil, protocolConversionErrorf("temperature", "超出 OpenAI 允许范围 [0,2]")
	}
	if topP != nil && (*topP < 0 || *topP > 1) {
		return nil, protocolConversionErrorf("top_p", "超出允许范围 [0,1]")
	}
	var stream *bool
	if err := decodeRaw(fields["stream"], &stream); err != nil {
		return nil, protocolConversionErrorf("stream", "必须是布尔值")
	}
	var stop []string
	if err := decodeRaw(fields["stop_sequences"], &stop); err != nil {
		return nil, protocolConversionErrorf("stop_sequences", "必须是非空字符串数组")
	}

	out := map[string]any{}
	if model != "" {
		out["model"] = model
	}
	if maxTokens != nil {
		out["max_tokens"] = *maxTokens
	}
	if temperature != nil {
		out["temperature"] = *temperature
	}
	if topP != nil {
		out["top_p"] = *topP
	}
	if stream != nil {
		out["stream"] = *stream
	}
	if len(stop) > 0 {
		out["stop"] = stop
	}

	messages := make([]map[string]any, 0)
	if text, err := anthropicSystem(fields["system"]); err != nil {
		return nil, err
	} else if text != "" {
		messages = append(messages, map[string]any{"role": "system", "content": text})
	}

	var rawMessages []convertAnthropicMessage
	if err := decodeRaw(fields["messages"], &rawMessages); err != nil {
		return nil, protocolConversionErrorf("messages", "必须是消息数组")
	}
	if len(rawMessages) == 0 {
		return nil, protocolConversionErrorf("messages", "至少需要一条消息")
	}
	for i, message := range rawMessages {
		converted, err := anthropicMessageToChat(message, i)
		if err != nil {
			return nil, err
		}
		messages = append(messages, converted...)
	}
	out["messages"] = messages

	var tools []convertAnthropicTool
	if err := decodeRaw(fields["tools"], &tools); err != nil {
		return nil, protocolConversionErrorf("tools", "必须是工具数组")
	}
	if len(tools) > 0 {
		converted := make([]map[string]any, 0, len(tools))
		for i, tool := range tools {
			if tool.Type != "" && tool.Type != "custom" {
				return nil, protocolConversionErrorf(fmt.Sprintf("tools[%d].type", i), "只支持 custom 工具")
			}
			if strings.TrimSpace(tool.Name) == "" {
				return nil, protocolConversionErrorf(fmt.Sprintf("tools[%d].name", i), "工具名不能为空")
			}
			function := map[string]any{"name": tool.Name}
			if tool.Description != "" {
				function["description"] = tool.Description
			}
			if !rawIsNull(tool.InputSchema) {
				function["parameters"] = tool.InputSchema
			}
			converted = append(converted, map[string]any{"type": "function", "function": function})
		}
		out["tools"] = converted
	}

	choice, disableParallel, err := anthropicToolChoiceToChat(fields["tool_choice"])
	if err != nil {
		return nil, err
	}
	if choice != nil {
		out["tool_choice"] = choice
	}
	if disableParallel {
		out["parallel_tool_calls"] = false
	}
	return json.Marshal(out)
}

func anthropicSystem(raw json.RawMessage) (string, error) {
	if rawIsNull(raw) {
		return "", nil
	}
	trimmed := bytes.TrimSpace(raw)
	if trimmed[0] == '"' {
		var text string
		if err := json.Unmarshal(raw, &text); err != nil {
			return "", protocolConversionErrorf("system", "必须是字符串或文本块数组")
		}
		return text, nil
	}
	var blocks []convertAnthropicBlock
	if err := json.Unmarshal(raw, &blocks); err != nil {
		return "", protocolConversionErrorf("system", "必须是字符串或文本块数组")
	}
	texts := make([]string, 0, len(blocks))
	for i, block := range blocks {
		if block.Type != "text" {
			return "", protocolConversionErrorf(fmt.Sprintf("system[%d]", i), "只支持 text 块")
		}
		if block.Text != "" {
			texts = append(texts, block.Text)
		}
	}
	return strings.Join(texts, "\n"), nil
}

func anthropicMessageToChat(message convertAnthropicMessage, index int) ([]map[string]any, error) {
	switch message.Role {
	case "user", "assistant":
	default:
		return nil, protocolConversionErrorf(fmt.Sprintf("messages[%d].role", index), "只支持 user/assistant")
	}
	if rawIsNull(message.Content) {
		return nil, protocolConversionErrorf(fmt.Sprintf("messages[%d].content", index), "不能为空")
	}
	isString := false
	var text string
	var blocks []convertAnthropicBlock
	trimmed := bytes.TrimSpace(message.Content)
	if trimmed[0] == '"' {
		if err := json.Unmarshal(message.Content, &text); err != nil {
			return nil, protocolConversionErrorf(fmt.Sprintf("messages[%d].content", index), "内容格式无效")
		}
		isString = true
	} else {
		if err := json.Unmarshal(message.Content, &blocks); err != nil {
			return nil, protocolConversionErrorf(fmt.Sprintf("messages[%d].content", index), "必须是字符串或内容块数组")
		}
	}

	out := make([]map[string]any, 0, 1)
	toolUses := make([]convertAnthropicBlock, 0)
	toolResults := make([]convertAnthropicBlock, 0)
	parts := make([]any, 0, len(blocks)+1)
	if isString {
		if text != "" {
			parts = append(parts, map[string]any{"type": "text", "text": text})
		}
	}
	for i, block := range blocks {
		field := fmt.Sprintf("messages[%d].content[%d]", index, i)
		switch block.Type {
		case "text":
			if block.Text != "" {
				parts = append(parts, map[string]any{"type": "text", "text": block.Text})
			}
		case "image":
			if message.Role != "user" {
				return nil, protocolConversionErrorf(field, "图片只允许出现在 user 消息")
			}
			image, err := anthropicImageToChat(block.Source)
			if err != nil {
				return nil, protocolConversionErrorf(field, "%s", err.Error())
			}
			parts = append(parts, image)
		case "tool_use":
			if message.Role != "assistant" {
				return nil, protocolConversionErrorf(field, "tool_use 只允许出现在 assistant 消息")
			}
			if strings.TrimSpace(block.ID) == "" || strings.TrimSpace(block.Name) == "" {
				return nil, protocolConversionErrorf(field, "tool_use 缺少 id 或 name")
			}
			toolUses = append(toolUses, block)
		case "tool_result":
			if message.Role != "user" {
				return nil, protocolConversionErrorf(field, "tool_result 只允许出现在 user 消息")
			}
			if strings.TrimSpace(block.ToolUseID) == "" {
				return nil, protocolConversionErrorf(field, "tool_result 缺少 tool_use_id")
			}
			toolResults = append(toolResults, block)
		default:
			return nil, protocolConversionErrorf(field+".type", "不支持的内容块类型")
		}
	}

	for i, result := range toolResults {
		content, err := anthropicToolResultText(result.Content)
		if err != nil {
			return nil, protocolConversionErrorf(fmt.Sprintf("messages[%d].tool_result", index), "%s", err.Error())
		}
		out = append(out, map[string]any{
			"role":         "tool",
			"tool_call_id": result.ToolUseID,
			"content":      content,
		})
		_ = i
	}
	if len(parts) == 0 && len(toolUses) == 0 {
		if len(toolResults) > 0 {
			return out, nil
		}
		return nil, protocolConversionErrorf(fmt.Sprintf("messages[%d].content", index), "消息内容为空")
	}
	messageOut := map[string]any{"role": message.Role}
	if len(parts) == 0 {
		messageOut["content"] = nil
	} else if len(parts) == 1 {
		if part, ok := parts[0].(map[string]any); ok && part["type"] == "text" {
			messageOut["content"] = part["text"]
		} else {
			messageOut["content"] = parts
		}
	} else {
		messageOut["content"] = parts
	}
	if len(toolUses) > 0 {
		calls := make([]map[string]any, 0, len(toolUses))
		for _, tool := range toolUses {
			input := tool.Input
			if rawIsNull(input) {
				input = json.RawMessage(`{}`)
			}
			if !json.Valid(input) || !bytes.HasPrefix(bytes.TrimSpace(input), []byte("{")) {
				return nil, protocolConversionErrorf(fmt.Sprintf("messages[%d].tool_use.input", index), "工具参数必须是 JSON 对象")
			}
			calls = append(calls, map[string]any{
				"id":   tool.ID,
				"type": "function",
				"function": map[string]any{
					"name":      tool.Name,
					"arguments": string(input),
				},
			})
		}
		messageOut["tool_calls"] = calls
		if len(parts) == 0 {
			messageOut["content"] = nil
		}
	}
	out = append(out, messageOut)
	return out, nil
}

func anthropicImageToChat(source *convertAnthropicImageSource) (map[string]any, error) {
	if source == nil {
		return nil, errors.New("图片缺少 source")
	}
	switch source.Type {
	case "base64":
		if !strings.HasPrefix(source.MediaType, "image/") || source.Data == "" {
			return nil, errors.New("base64 图片缺少 media_type 或 data")
		}
		return map[string]any{
			"type":      "image_url",
			"image_url": map[string]any{"url": "data:" + source.MediaType + ";base64," + source.Data},
		}, nil
	case "url":
		if strings.TrimSpace(source.URL) == "" {
			return nil, errors.New("url 图片缺少 url")
		}
		return map[string]any{
			"type":      "image_url",
			"image_url": map[string]any{"url": source.URL},
		}, nil
	default:
		return nil, errors.New("不支持的图片 source 类型")
	}
}

func anthropicToolResultText(raw json.RawMessage) (string, error) {
	if rawIsNull(raw) {
		return "", nil
	}
	trimmed := bytes.TrimSpace(raw)
	if trimmed[0] == '"' {
		var text string
		if err := json.Unmarshal(raw, &text); err != nil {
			return "", errors.New("tool_result.content 格式无效")
		}
		return text, nil
	}
	var blocks []convertAnthropicBlock
	if err := json.Unmarshal(raw, &blocks); err != nil {
		return "", errors.New("tool_result.content 必须是字符串或文本块数组")
	}
	texts := make([]string, 0, len(blocks))
	for _, block := range blocks {
		if block.Type != "text" {
			return "", errors.New("OpenAI tool 消息不支持非文本 tool_result 内容")
		}
		if block.Text != "" {
			texts = append(texts, block.Text)
		}
	}
	return strings.Join(texts, "\n"), nil
}

func anthropicToolChoiceToChat(raw json.RawMessage) (any, bool, error) {
	if rawIsNull(raw) {
		return nil, false, nil
	}
	var choice struct {
		Type                   string `json:"type"`
		Name                   string `json:"name"`
		DisableParallelToolUse bool   `json:"disable_parallel_tool_use"`
	}
	if err := json.Unmarshal(raw, &choice); err != nil {
		return nil, false, protocolConversionErrorf("tool_choice", "格式无效")
	}
	switch choice.Type {
	case "auto":
		return "auto", choice.DisableParallelToolUse, nil
	case "any":
		return "required", choice.DisableParallelToolUse, nil
	case "none":
		return "none", choice.DisableParallelToolUse, nil
	case "tool":
		if choice.Name == "" {
			return nil, false, protocolConversionErrorf("tool_choice.name", "指定工具时不能为空")
		}
		return map[string]any{"type": "function", "function": map[string]any{"name": choice.Name}}, choice.DisableParallelToolUse, nil
	default:
		return nil, false, protocolConversionErrorf("tool_choice.type", "不支持的工具选择类型")
	}
}

func chatRequestToAnthropic(fields map[string]json.RawMessage) ([]byte, error) {
	if err := checkRequestFields(fields, openAIRequestFields, openAIDroppedRequestFields, openAIRejectedRequestFields); err != nil {
		return nil, err
	}
	if raw, ok := fields["n"]; ok {
		var n int
		if err := json.Unmarshal(raw, &n); err != nil || n != 1 {
			return nil, protocolConversionErrorf("n", "仅支持 n=1")
		}
	}
	var model string
	if err := decodeRaw(fields["model"], &model); err != nil {
		return nil, protocolConversionErrorf("model", "必须是字符串")
	}
	var maxTokens, maxCompletionTokens *int64
	if err := decodeRaw(fields["max_tokens"], &maxTokens); err != nil {
		return nil, protocolConversionErrorf("max_tokens", "必须是整数")
	}
	if err := decodeRaw(fields["max_completion_tokens"], &maxCompletionTokens); err != nil {
		return nil, protocolConversionErrorf("max_completion_tokens", "必须是整数")
	}
	limit := maxTokens
	if limit == nil {
		limit = maxCompletionTokens
	}
	if limit != nil && *limit <= 0 {
		return nil, protocolConversionErrorf("max_tokens", "必须为正整数")
	}
	if limit == nil {
		defaultLimit := int64(anthropicDefaultMaxTokens)
		limit = &defaultLimit
	}
	var temperature, topP *float64
	if err := decodeRaw(fields["temperature"], &temperature); err != nil {
		return nil, protocolConversionErrorf("temperature", "必须是数字")
	}
	if err := decodeRaw(fields["top_p"], &topP); err != nil {
		return nil, protocolConversionErrorf("top_p", "必须是数字")
	}
	if temperature != nil && (*temperature < 0 || *temperature > 1) {
		return nil, protocolConversionErrorf("temperature", "Anthropic 只接受 [0,1]")
	}
	if topP != nil && (*topP < 0 || *topP > 1) {
		return nil, protocolConversionErrorf("top_p", "超出允许范围 [0,1]")
	}
	var stream *bool
	if err := decodeRaw(fields["stream"], &stream); err != nil {
		return nil, protocolConversionErrorf("stream", "必须是布尔值")
	}
	stop, err := openAIStop(fields["stop"])
	if err != nil {
		return nil, err
	}
	var parallel *bool
	if err := decodeRaw(fields["parallel_tool_calls"], &parallel); err != nil {
		return nil, protocolConversionErrorf("parallel_tool_calls", "必须是布尔值")
	}

	out := map[string]any{"max_tokens": *limit}
	if model != "" {
		out["model"] = model
	}
	if temperature != nil {
		out["temperature"] = *temperature
	}
	if topP != nil {
		out["top_p"] = *topP
	}
	if stream != nil {
		out["stream"] = *stream
	}
	if len(stop) > 0 {
		out["stop_sequences"] = stop
	}

	var rawMessages []convertOpenAIMessage
	if err := decodeRaw(fields["messages"], &rawMessages); err != nil {
		return nil, protocolConversionErrorf("messages", "必须是消息数组")
	}
	if len(rawMessages) == 0 {
		return nil, protocolConversionErrorf("messages", "至少需要一条消息")
	}

	systemTexts := make([]string, 0)
	type builtMessage struct {
		Role   string
		Blocks []map[string]any
	}
	messages := make([]builtMessage, 0, len(rawMessages))
	appendMessage := func(role string, blocks []map[string]any) {
		if len(blocks) == 0 {
			return
		}
		if n := len(messages); n > 0 && messages[n-1].Role == role {
			messages[n-1].Blocks = append(messages[n-1].Blocks, blocks...)
			return
		}
		messages = append(messages, builtMessage{Role: role, Blocks: blocks})
	}

	for i, message := range rawMessages {
		field := fmt.Sprintf("messages[%d]", i)
		switch message.Role {
		case "system":
			text, err := openAISystemText(message.Content)
			if err != nil {
				return nil, protocolConversionErrorf(field+".content", "%s", err.Error())
			}
			if text != "" {
				systemTexts = append(systemTexts, text)
			}
		case "user":
			blocks, err := openAIContentToAnthropicBlocks(message.Content, false)
			if err != nil {
				return nil, protocolConversionErrorf(field+".content", "%s", err.Error())
			}
			appendMessage("user", blocks)
		case "assistant":
			blocks, err := openAIContentToAnthropicBlocks(message.Content, true)
			if err != nil {
				return nil, protocolConversionErrorf(field+".content", "%s", err.Error())
			}
			for j, call := range message.ToolCalls {
				if call.Type != "" && call.Type != "function" {
					return nil, protocolConversionErrorf(fmt.Sprintf("%s.tool_calls[%d].type", field, j), "只支持 function 工具调用")
				}
				if call.Function.Name == "" {
					return nil, protocolConversionErrorf(fmt.Sprintf("%s.tool_calls[%d].function.name", field, j), "工具名不能为空")
				}
				if strings.TrimSpace(call.ID) == "" {
					return nil, protocolConversionErrorf(fmt.Sprintf("%s.tool_calls[%d].id", field, j), "工具调用 ID 不能为空")
				}
				input := json.RawMessage(`{}`)
				if strings.TrimSpace(call.Function.Arguments) != "" {
					input = json.RawMessage(call.Function.Arguments)
					if !json.Valid(input) || !bytes.HasPrefix(bytes.TrimSpace(input), []byte("{")) {
						return nil, protocolConversionErrorf(fmt.Sprintf("%s.tool_calls[%d].function.arguments", field, j), "工具参数必须是 JSON 对象")
					}
				}
				blocks = append(blocks, map[string]any{
					"type":  "tool_use",
					"id":    call.ID,
					"name":  call.Function.Name,
					"input": input,
				})
			}
			appendMessage("assistant", blocks)
		case "tool":
			if strings.TrimSpace(message.ToolCallID) == "" {
				return nil, protocolConversionErrorf(field+".tool_call_id", "不能为空")
			}
			content, err := openAIToolContentToAnthropic(message.Content)
			if err != nil {
				return nil, protocolConversionErrorf(field+".content", "%s", err.Error())
			}
			block := map[string]any{
				"type":        "tool_result",
				"tool_use_id": message.ToolCallID,
				"content":     content,
			}
			appendMessage("user", []map[string]any{block})
		default:
			return nil, protocolConversionErrorf(field+".role", "只支持 system/user/assistant/tool")
		}
	}
	if len(messages) == 0 {
		return nil, protocolConversionErrorf("messages", "没有可转换的对话消息")
	}
	if len(systemTexts) > 0 {
		out["system"] = strings.Join(systemTexts, "\n")
	}
	messagesOut := make([]map[string]any, 0, len(messages))
	for _, message := range messages {
		messagesOut = append(messagesOut, map[string]any{"role": message.Role, "content": message.Blocks})
	}
	out["messages"] = messagesOut

	var tools []convertOpenAITool
	if err := decodeRaw(fields["tools"], &tools); err != nil {
		return nil, protocolConversionErrorf("tools", "必须是工具数组")
	}
	if len(tools) > 0 {
		converted := make([]map[string]any, 0, len(tools))
		for i, tool := range tools {
			if tool.Type != "function" {
				return nil, protocolConversionErrorf(fmt.Sprintf("tools[%d].type", i), "只支持 function 工具")
			}
			if strings.TrimSpace(tool.Function.Name) == "" {
				return nil, protocolConversionErrorf(fmt.Sprintf("tools[%d].function.name", i), "工具名不能为空")
			}
			definition := map[string]any{"name": tool.Function.Name}
			if tool.Function.Description != "" {
				definition["description"] = tool.Function.Description
			}
			if !rawIsNull(tool.Function.Parameters) {
				definition["input_schema"] = tool.Function.Parameters
			}
			converted = append(converted, definition)
		}
		out["tools"] = converted
	}

	choice, err := openAIToolChoiceToAnthropic(fields["tool_choice"], parallel)
	if err != nil {
		return nil, err
	}
	if choice != nil {
		out["tool_choice"] = choice
	}
	return json.Marshal(out)
}

func openAIStop(raw json.RawMessage) ([]string, error) {
	if rawIsNull(raw) {
		return nil, nil
	}
	trimmed := bytes.TrimSpace(raw)
	if trimmed[0] == '"' {
		var stop string
		if err := json.Unmarshal(raw, &stop); err != nil {
			return nil, protocolConversionErrorf("stop", "必须是字符串或字符串数组")
		}
		if stop == "" {
			return nil, nil
		}
		return []string{stop}, nil
	}
	var stop []string
	if err := json.Unmarshal(raw, &stop); err != nil {
		return nil, protocolConversionErrorf("stop", "必须是字符串或字符串数组")
	}
	return stop, nil
}

func openAISystemText(raw json.RawMessage) (string, error) {
	if rawIsNull(raw) {
		return "", nil
	}
	trimmed := bytes.TrimSpace(raw)
	if trimmed[0] == '"' {
		var text string
		if err := json.Unmarshal(raw, &text); err != nil {
			return "", errors.New("系统消息必须是字符串或文本部件数组")
		}
		return text, nil
	}
	var parts []convertOpenAIContentPart
	if err := json.Unmarshal(raw, &parts); err != nil {
		return "", errors.New("系统消息必须是字符串或文本部件数组")
	}
	texts := make([]string, 0, len(parts))
	for _, part := range parts {
		if part.Type != "text" {
			return "", errors.New("系统消息只支持 text 部件")
		}
		if part.Text != "" {
			texts = append(texts, part.Text)
		}
	}
	return strings.Join(texts, "\n"), nil
}

func openAIContentToAnthropicBlocks(raw json.RawMessage, assistant bool) ([]map[string]any, error) {
	if rawIsNull(raw) {
		return nil, nil
	}
	trimmed := bytes.TrimSpace(raw)
	if trimmed[0] == '"' {
		var text string
		if err := json.Unmarshal(raw, &text); err != nil {
			return nil, errors.New("内容必须是字符串或部件数组")
		}
		if text == "" {
			return nil, nil
		}
		return []map[string]any{{"type": "text", "text": text}}, nil
	}
	var parts []convertOpenAIContentPart
	if err := json.Unmarshal(raw, &parts); err != nil {
		return nil, errors.New("内容必须是字符串或部件数组")
	}
	blocks := make([]map[string]any, 0, len(parts))
	for _, part := range parts {
		switch part.Type {
		case "text":
			if part.Text != "" {
				blocks = append(blocks, map[string]any{"type": "text", "text": part.Text})
			}
		case "image_url":
			if assistant {
				return nil, errors.New("assistant 消息不支持图片部件")
			}
			image, err := openAIImageToAnthropic(part.ImageURL)
			if err != nil {
				return nil, err
			}
			blocks = append(blocks, image)
		default:
			return nil, errors.New("只支持 text/image_url 内容部件")
		}
	}
	return blocks, nil
}

func openAIImageToAnthropic(image *convertOpenAIImageURL) (map[string]any, error) {
	if image == nil || strings.TrimSpace(image.URL) == "" {
		return nil, errors.New("图片缺少 url")
	}
	raw := image.URL
	if after, ok := strings.CutPrefix(raw, "data:"); ok {
		marker := ";base64,"
		index := strings.Index(after, marker)
		if index <= 0 {
			return nil, errors.New("只支持 base64 data URL 图片")
		}
		mediaType := after[:index]
		data := after[index+len(marker):]
		if !strings.HasPrefix(mediaType, "image/") || data == "" || strings.Contains(mediaType, ";") {
			return nil, errors.New("data URL 图片的 media_type 无效")
		}
		return map[string]any{
			"type": "image",
			"source": map[string]any{
				"type":       "base64",
				"media_type": mediaType,
				"data":       data,
			},
		}, nil
	}
	return map[string]any{
		"type":   "image",
		"source": map[string]any{"type": "url", "url": raw},
	}, nil
}

func openAIToolContentToAnthropic(raw json.RawMessage) (any, error) {
	if rawIsNull(raw) {
		return "", nil
	}
	trimmed := bytes.TrimSpace(raw)
	if trimmed[0] == '"' {
		var text string
		if err := json.Unmarshal(raw, &text); err != nil {
			return nil, errors.New("工具结果必须是字符串或部件数组")
		}
		return text, nil
	}
	var parts []convertOpenAIContentPart
	if err := json.Unmarshal(raw, &parts); err != nil {
		return nil, errors.New("工具结果必须是字符串或部件数组")
	}
	blocks := make([]map[string]any, 0, len(parts))
	for _, part := range parts {
		switch part.Type {
		case "text":
			if part.Text != "" {
				blocks = append(blocks, map[string]any{"type": "text", "text": part.Text})
			}
		case "image_url":
			image, err := openAIImageToAnthropic(part.ImageURL)
			if err != nil {
				return nil, err
			}
			blocks = append(blocks, image)
		default:
			return nil, errors.New("工具结果只支持 text/image_url 部件")
		}
	}
	return blocks, nil
}

func openAIToolChoiceToAnthropic(raw json.RawMessage, parallel *bool) (map[string]any, error) {
	disableParallel := parallel != nil && !*parallel
	if rawIsNull(raw) {
		if disableParallel {
			return map[string]any{"type": "auto", "disable_parallel_tool_use": true}, nil
		}
		return nil, nil
	}
	trimmed := bytes.TrimSpace(raw)
	if trimmed[0] == '"' {
		var value string
		if err := json.Unmarshal(raw, &value); err != nil {
			return nil, protocolConversionErrorf("tool_choice", "格式无效")
		}
		choice := map[string]any{}
		switch value {
		case "auto":
			choice["type"] = "auto"
		case "none":
			choice["type"] = "none"
		case "required":
			choice["type"] = "any"
		default:
			return nil, protocolConversionErrorf("tool_choice", "不支持的工具选择值")
		}
		if disableParallel {
			choice["disable_parallel_tool_use"] = true
		}
		return choice, nil
	}
	var value struct {
		Type     string `json:"type"`
		Function struct {
			Name string `json:"name"`
		} `json:"function"`
	}
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, protocolConversionErrorf("tool_choice", "格式无效")
	}
	if value.Type != "function" {
		return nil, protocolConversionErrorf("tool_choice.type", "只支持 function")
	}
	if value.Function.Name == "" {
		return nil, protocolConversionErrorf("tool_choice.function.name", "不能为空")
	}
	choice := map[string]any{"type": "tool", "name": value.Function.Name}
	if disableParallel {
		choice["disable_parallel_tool_use"] = true
	}
	return choice, nil
}
