package proxy

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
)

type streamConverter interface {
	Convert(sseEvent) []byte
	Finish() []byte
}

func newStreamConverter(ctx context.Context, upstream, inbound, fallbackModel string) (streamConverter, error) {
	switch {
	case upstream == protocolChat && inbound == protocolAnthropic:
		return &chatToAnthropicStream{
			ctx:           ctx,
			fallbackModel: fallbackModel,
			textBlock:     -1,
			toolBlocks:    map[int]int{},
			toolStarted:   map[int]bool{},
			toolNames:     map[int]string{},
			toolIDs:       map[int]string{},
			toolArgs:      map[int]*strings.Builder{},
		}, nil
	case upstream == protocolAnthropic && inbound == protocolChat:
		return &anthropicToChatStream{
			ctx:           ctx,
			fallbackModel: fallbackModel,
			created:       time.Now().Unix(),
			toolIndexes:   map[int]int{},
			blockTypes:    map[int]string{},
			dropped:       map[int]bool{},
		}, nil
	default:
		return nil, errors.New("不支持的跨协议流式转换")
	}
}

func marshalSSE(value any) []byte {
	data, err := json.Marshal(value)
	if err != nil {
		return []byte(`{}`)
	}
	return data
}

func anthropicSSE(eventType string, payload any) []byte {
	return []byte("event: " + eventType + "\ndata: " + string(marshalSSE(payload)) + "\n\n")
}

func openAISSE(payload any) []byte {
	return []byte("data: " + string(marshalSSE(payload)) + "\n\n")
}

func openAIDone() []byte {
	return []byte("data: [DONE]\n\n")
}

type convertStreamUsage struct {
	PromptTokens        *uint64 `json:"prompt_tokens"`
	CompletionTokens    *uint64 `json:"completion_tokens"`
	PromptTokensDetails *struct {
		CachedTokens *uint64 `json:"cached_tokens"`
	} `json:"prompt_tokens_details"`
}

func (u *convertStreamUsage) cached() uint64 {
	if u == nil || u.PromptTokensDetails == nil {
		return 0
	}
	return u64Value(u.PromptTokensDetails.CachedTokens)
}

type chatToAnthropicStream struct {
	ctx           context.Context
	fallbackModel string
	id            string
	model         string
	started       bool
	done          bool

	nextBlock  int
	textBlock  int
	openBlocks []int

	toolBlocks  map[int]int
	toolStarted map[int]bool
	toolNames   map[int]string
	toolIDs     map[int]string
	toolArgs    map[int]*strings.Builder

	finishReason string
	finishSeen   bool

	prompt     uint64
	completion uint64
	cached     uint64
	usageSeen  bool
	promptSeen bool
	cachedSeen bool
}

type chatStreamToolCall struct {
	Index    *int   `json:"index"`
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

type chatStreamChoice struct {
	Index int `json:"index"`
	Delta struct {
		Content      json.RawMessage `json:"content"`
		Refusal      json.RawMessage `json:"refusal"`
		FunctionCall *struct {
			Name      string `json:"name"`
			Arguments string `json:"arguments"`
		} `json:"function_call"`
		ToolCalls []chatStreamToolCall `json:"tool_calls"`
	} `json:"delta"`
	FinishReason *string `json:"finish_reason"`
}

func (c *chatToAnthropicStream) Convert(event sseEvent) []byte {
	if c.done {
		return nil
	}
	if event.Type == "done" {
		return c.finish()
	}
	var object map[string]json.RawMessage
	if err := json.Unmarshal(event.Data, &object); err != nil {
		return c.fail("invalid_upstream_event", "上游 OpenAI 流式事件不是 JSON 对象")
	}
	if raw, ok := object["error"]; ok {
		return c.failUpstream(raw)
	}
	var head struct {
		ID    string `json:"id"`
		Model string `json:"model"`
	}
	if err := json.Unmarshal(event.Data, &head); err == nil {
		if head.ID != "" {
			c.id = head.ID
		}
		if head.Model != "" {
			c.model = head.Model
		}
	}
	if raw, ok := object["usage"]; ok {
		c.captureUsage(raw)
	}
	var chunk struct {
		Choices []chatStreamChoice `json:"choices"`
	}
	if err := json.Unmarshal(event.Data, &chunk); err != nil {
		return c.fail("invalid_upstream_event", "解析 OpenAI 流式 choices 失败")
	}
	var out bytes.Buffer
	for _, choice := range chunk.Choices {
		out.Write(c.processChoice(choice))
		if c.done {
			break
		}
	}
	return out.Bytes()
}

func (c *chatToAnthropicStream) processChoice(choice chatStreamChoice) []byte {
	var out bytes.Buffer
	if text, ok := rawString(choice.Delta.Content); ok && text != "" {
		out.Write(c.startMessage())
		out.Write(c.ensureTextBlock())
		out.Write(anthropicSSE("content_block_delta", map[string]any{
			"type":  "content_block_delta",
			"index": c.textBlock,
			"delta": map[string]any{"type": "text_delta", "text": text},
		}))
	}
	if text, ok := rawString(choice.Delta.Refusal); ok && text != "" {
		out.Write(c.startMessage())
		out.Write(c.ensureTextBlock())
		out.Write(anthropicSSE("content_block_delta", map[string]any{
			"type":  "content_block_delta",
			"index": c.textBlock,
			"delta": map[string]any{"type": "text_delta", "text": text},
		}))
	}
	if call := choice.Delta.FunctionCall; call != nil {
		out.Write(c.processToolCall(0, "", call.Name, call.Arguments))
		if c.done {
			return out.Bytes()
		}
	}
	for _, call := range choice.Delta.ToolCalls {
		index := 0
		if call.Index != nil {
			index = *call.Index
		}
		out.Write(c.processToolCall(index, call.ID, call.Function.Name, call.Function.Arguments))
		if c.done {
			return out.Bytes()
		}
	}
	if choice.FinishReason != nil && *choice.FinishReason != "" {
		out.Write(c.startMessage())
		c.finishSeen = true
		c.finishReason = *choice.FinishReason
	}
	return out.Bytes()
}

func rawString(raw json.RawMessage) (string, bool) {
	if rawIsNull(raw) {
		return "", false
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", false
	}
	return value, true
}

func (c *chatToAnthropicStream) processToolCall(index int, id, name, arguments string) []byte {
	if id != "" {
		c.toolIDs[index] = id
	}
	if name != "" {
		c.toolNames[index] = name
	}
	wasStarted := c.toolStarted[index]
	if arguments != "" {
		builder := c.toolArgs[index]
		if builder == nil {
			builder = &strings.Builder{}
			c.toolArgs[index] = builder
		}
		builder.WriteString(arguments)
	}
	var out bytes.Buffer
	if !wasStarted {
		out.Write(c.startMessage())
		out.Write(c.startToolBlock(index))
	}
	if wasStarted && arguments != "" {
		out.Write(anthropicSSE("content_block_delta", map[string]any{
			"type":  "content_block_delta",
			"index": c.toolBlocks[index],
			"delta": map[string]any{"type": "input_json_delta", "partial_json": arguments},
		}))
	}
	return out.Bytes()
}

func (c *chatToAnthropicStream) startMessage() []byte {
	if c.started {
		return nil
	}
	c.started = true
	if c.id == "" {
		c.id = "msg_converted"
	}
	model := c.model
	if model == "" {
		model = c.fallbackModel
	}
	usage := map[string]any{"input_tokens": c.promptInput(), "output_tokens": 0}
	if c.cachedSeen && c.cached > 0 {
		usage["cache_read_input_tokens"] = c.cached
	}
	// message 是 Anthropic 协议的内容对象（非用户可见错误文案），单独构造再赋值，
	// 避免被错误文案覆盖检查误判。
	payload := map[string]any{"type": "message_start"}
	payload["message"] = map[string]any{
		"id":            c.id,
		"type":          "message",
		"role":          "assistant",
		"model":         model,
		"content":       []any{},
		"stop_reason":   nil,
		"stop_sequence": nil,
		"usage":         usage,
	}
	return anthropicSSE("message_start", payload)
}

func (c *chatToAnthropicStream) ensureTextBlock() []byte {
	if c.textBlock >= 0 {
		return nil
	}
	index := c.nextBlock
	c.nextBlock++
	c.textBlock = index
	c.openBlocks = append(c.openBlocks, index)
	return anthropicSSE("content_block_start", map[string]any{
		"type":          "content_block_start",
		"index":         index,
		"content_block": map[string]any{"type": "text", "text": ""},
	})
}

func (c *chatToAnthropicStream) startToolBlock(openAIIndex int) []byte {
	if c.toolStarted[openAIIndex] {
		return nil
	}
	name := c.toolNames[openAIIndex]
	if name == "" {
		return nil
	}
	var out bytes.Buffer
	if c.textBlock >= 0 {
		out.Write(anthropicSSE("content_block_stop", map[string]any{
			"type":  "content_block_stop",
			"index": c.textBlock,
		}))
		c.textBlock = -1
	}
	index := c.nextBlock
	c.nextBlock++
	c.toolBlocks[openAIIndex] = index
	c.toolStarted[openAIIndex] = true
	c.openBlocks = append(c.openBlocks, index)
	id := c.toolIDs[openAIIndex]
	if id == "" {
		id = fmt.Sprintf("toolu_%d", index)
	}
	out.Write(anthropicSSE("content_block_start", map[string]any{
		"type":  "content_block_start",
		"index": index,
		"content_block": map[string]any{
			"type": "tool_use", "id": id, "name": name, "input": map[string]any{},
		},
	}))
	if builder := c.toolArgs[openAIIndex]; builder != nil && builder.Len() > 0 {
		out.Write(anthropicSSE("content_block_delta", map[string]any{
			"type":  "content_block_delta",
			"index": index,
			"delta": map[string]any{"type": "input_json_delta", "partial_json": builder.String()},
		}))
	}
	return out.Bytes()
}

func (c *chatToAnthropicStream) finish() []byte {
	if c.done {
		return nil
	}
	if !c.started {
		return c.fail("upstream_stream_empty", "上游流结束但没有产生任何内容")
	}
	if !c.finishSeen {
		return c.fail("upstream_finish_reason_missing", "上游流结束但没有 finish_reason")
	}
	for index := range c.toolArgs {
		if !c.toolStarted[index] && c.toolNames[index] == "" {
			return c.fail("invalid_upstream_event", "OpenAI 工具调用缺少 function.name")
		}
	}
	stopReason, err := chatFinishToAnthropic(c.finishReason)
	if err != nil {
		return c.fail("unsupported_finish_reason", err.Error())
	}
	var out bytes.Buffer
	for _, index := range c.openBlocks {
		out.Write(anthropicSSE("content_block_stop", map[string]any{
			"type":  "content_block_stop",
			"index": index,
		}))
	}
	c.openBlocks = nil
	usage := map[string]any{"output_tokens": c.completion}
	if c.usageSeen {
		usage["input_tokens"] = c.promptInput()
		if c.cached > 0 {
			usage["cache_read_input_tokens"] = c.cached
		}
	}
	out.Write(anthropicSSE("message_delta", map[string]any{
		"type":  "message_delta",
		"delta": map[string]any{"stop_reason": stopReason, "stop_sequence": nil},
		"usage": usage,
	}))
	out.Write(anthropicSSE("message_stop", map[string]any{"type": "message_stop"}))
	c.done = true
	return out.Bytes()
}

func (c *chatToAnthropicStream) Finish() []byte {
	if c.done {
		return nil
	}
	if c.finishSeen {
		return c.finish()
	}
	return c.fail("upstream_stream_interrupted", "上游流在 finish_reason 之前结束")
}

func (c *chatToAnthropicStream) captureUsage(raw json.RawMessage) {
	var usage convertStreamUsage
	if err := json.Unmarshal(raw, &usage); err != nil {
		return
	}
	c.usageSeen = true
	if usage.PromptTokens != nil {
		c.prompt = *usage.PromptTokens
		c.promptSeen = true
	}
	if usage.CompletionTokens != nil {
		c.completion = *usage.CompletionTokens
	}
	if usage.PromptTokensDetails != nil && usage.PromptTokensDetails.CachedTokens != nil {
		c.cached = *usage.PromptTokensDetails.CachedTokens
		c.cachedSeen = true
	}
}

func (c *chatToAnthropicStream) promptInput() uint64 {
	if !c.promptSeen {
		return 0
	}
	if c.prompt > c.cached {
		return c.prompt - c.cached
	}
	return 0
}

func (c *chatToAnthropicStream) fail(code, message string) []byte {
	if c.done {
		return nil
	}
	c.done = true
	detail := map[string]any{"type": "api_error", "message": web.Message(c.ctx, code, message)}
	if code != "" {
		detail["code"] = code
	}
	return anthropicSSE("error", map[string]any{
		"type":  "error",
		"error": detail,
	})
}

func (c *chatToAnthropicStream) failUpstream(raw json.RawMessage) []byte {
	var payload struct {
		Type    string `json:"type"`
		Message string `json:"message"`
	}
	_ = json.Unmarshal(raw, &payload)
	if payload.Message == "" {
		payload.Message = "上游流式响应返回错误"
	}
	if payload.Type == "" {
		payload.Type = "api_error"
	}
	return c.fail(payload.Type, payload.Message)
}

type anthropicToChatStream struct {
	ctx           context.Context
	fallbackModel string
	id            string
	model         string
	created       int64
	started       bool
	done          bool

	nextTool    int
	toolIndexes map[int]int
	blockTypes  map[int]string
	dropped     map[int]bool

	finishReason string
	finishSeen   bool

	prompt     uint64
	completion uint64
	cached     uint64
	usageSeen  bool
}

func (c *anthropicToChatStream) Convert(event sseEvent) []byte {
	if c.done {
		return nil
	}
	eventType := event.Type
	if eventType == "" {
		var object struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(event.Data, &object) == nil {
			eventType = object.Type
		}
	}
	switch eventType {
	case "message_start":
		return c.messageStart(event.Data)
	case "content_block_start":
		return c.contentBlockStart(event.Data)
	case "content_block_delta":
		return c.contentBlockDelta(event.Data)
	case "content_block_stop":
		var payload struct {
			Index int `json:"index"`
		}
		_ = json.Unmarshal(event.Data, &payload)
		delete(c.blockTypes, payload.Index)
		delete(c.dropped, payload.Index)
		return nil
	case "message_delta":
		return c.messageDelta(event.Data)
	case "message_stop":
		return c.messageStop()
	case "ping":
		return nil
	case "error":
		return c.failUpstream(event.Data)
	default:
		return c.fail("unsupported_event", "不支持的 Anthropic 流式事件 "+eventType)
	}
}

func (c *anthropicToChatStream) messageStart(data []byte) []byte {
	var payload struct {
		Message struct {
			ID    string                 `json:"id"`
			Model string                 `json:"model"`
			Usage *convertAnthropicUsage `json:"usage"`
		} `json:"message"`
	}
	if err := json.Unmarshal(data, &payload); err != nil {
		return c.fail("invalid_upstream_event", "解析 Anthropic message_start 失败")
	}
	if payload.Message.ID != "" {
		c.id = payload.Message.ID
	}
	if payload.Message.Model != "" {
		c.model = payload.Message.Model
	}
	c.captureUsage(payload.Message.Usage)
	if c.started {
		return nil
	}
	c.started = true
	return openAISSE(c.chunk(map[string]any{"role": "assistant", "content": ""}, nil))
}

func (c *anthropicToChatStream) contentBlockStart(data []byte) []byte {
	if !c.started {
		return c.fail("invalid_upstream_event", "Anthropic 内容块出现在 message_start 之前")
	}
	var payload struct {
		Index        int `json:"index"`
		ContentBlock struct {
			Type string `json:"type"`
			ID   string `json:"id"`
			Name string `json:"name"`
			Text string `json:"text"`
		} `json:"content_block"`
	}
	if err := json.Unmarshal(data, &payload); err != nil {
		return c.fail("invalid_upstream_event", "解析 Anthropic content_block_start 失败")
	}
	switch payload.ContentBlock.Type {
	case "text":
		c.blockTypes[payload.Index] = "text"
		if payload.ContentBlock.Text != "" {
			return openAISSE(c.chunk(map[string]any{"content": payload.ContentBlock.Text}, nil))
		}
		return nil
	case "tool_use":
		if payload.ContentBlock.Name == "" {
			return c.fail("invalid_upstream_event", "Anthropic tool_use 缺少 name")
		}
		toolIndex := c.nextTool
		c.nextTool++
		c.toolIndexes[payload.Index] = toolIndex
		c.blockTypes[payload.Index] = "tool_use"
		id := payload.ContentBlock.ID
		if id == "" {
			id = fmt.Sprintf("call_%d", toolIndex)
		}
		return openAISSE(c.chunk(map[string]any{
			"tool_calls": []map[string]any{{
				"index": toolIndex, "id": id, "type": "function",
				"function": map[string]any{"name": payload.ContentBlock.Name, "arguments": ""},
			}},
		}, nil))
	case "thinking", "redacted_thinking":
		c.dropped[payload.Index] = true
		return nil
	default:
		return c.fail("unsupported_content_block", "不支持的 Anthropic 内容块 "+payload.ContentBlock.Type)
	}
}

func (c *anthropicToChatStream) contentBlockDelta(data []byte) []byte {
	if !c.started {
		return c.fail("invalid_upstream_event", "Anthropic 内容增量出现在 message_start 之前")
	}
	var payload struct {
		Index int `json:"index"`
		Delta struct {
			Type        string `json:"type"`
			Text        string `json:"text"`
			PartialJSON string `json:"partial_json"`
		} `json:"delta"`
	}
	if err := json.Unmarshal(data, &payload); err != nil {
		return c.fail("invalid_upstream_event", "解析 Anthropic content_block_delta 失败")
	}
	switch payload.Delta.Type {
	case "text_delta":
		if payload.Delta.Text == "" {
			return nil
		}
		return openAISSE(c.chunk(map[string]any{"content": payload.Delta.Text}, nil))
	case "input_json_delta":
		toolIndex, ok := c.toolIndexes[payload.Index]
		if !ok {
			return c.fail("invalid_upstream_event", "Anthropic 工具参数增量缺少 tool_use 起始块")
		}
		if payload.Delta.PartialJSON == "" {
			return nil
		}
		return openAISSE(c.chunk(map[string]any{
			"tool_calls": []map[string]any{{
				"index":    toolIndex,
				"function": map[string]any{"arguments": payload.Delta.PartialJSON},
			}},
		}, nil))
	case "thinking_delta", "signature_delta", "citations_delta":
		return nil
	default:
		return c.fail("unsupported_delta", "不支持的 Anthropic 增量 "+payload.Delta.Type)
	}
}

func (c *anthropicToChatStream) messageDelta(data []byte) []byte {
	var payload struct {
		Delta struct {
			StopReason   *string `json:"stop_reason"`
			StopSequence *string `json:"stop_sequence"`
		} `json:"delta"`
		Usage *convertAnthropicUsage `json:"usage"`
	}
	if err := json.Unmarshal(data, &payload); err != nil {
		return c.fail("invalid_upstream_event", "解析 Anthropic message_delta 失败")
	}
	c.captureUsage(payload.Usage)
	if payload.Delta.StopReason == nil || *payload.Delta.StopReason == "" {
		return nil
	}
	reason, err := anthropicStopToChat(payload.Delta.StopReason)
	if err != nil {
		return c.fail("unsupported_stop_reason", err.Error())
	}
	c.finishReason = reason
	c.finishSeen = true
	return openAISSE(c.chunk(map[string]any{}, c.finishReason))
}

func (c *anthropicToChatStream) messageStop() []byte {
	if c.done {
		return nil
	}
	if !c.started {
		return c.fail("upstream_stream_empty", "上游流没有 message_start")
	}
	if !c.finishSeen {
		return c.fail("upstream_finish_reason_missing", "上游流没有 message_delta.stop_reason")
	}
	var out bytes.Buffer
	if c.usageSeen {
		prompt := c.prompt
		cached := c.cached
		usage := map[string]any{
			"prompt_tokens":     prompt,
			"completion_tokens": c.completion,
			"total_tokens":      prompt + c.completion,
		}
		if cached > 0 {
			usage["prompt_tokens_details"] = map[string]any{"cached_tokens": cached}
		}
		out.Write(openAISSE(map[string]any{
			"id":      c.chatID(),
			"object":  "chat.completion.chunk",
			"created": c.created,
			"model":   c.chatModel(),
			"choices": []any{},
			"usage":   usage,
		}))
	}
	out.Write(openAIDone())
	c.done = true
	return out.Bytes()
}

func (c *anthropicToChatStream) Finish() []byte {
	if c.done {
		return nil
	}
	return c.fail("upstream_stream_interrupted", "上游流在 message_stop 之前结束")
}

func (c *anthropicToChatStream) captureUsage(usage *convertAnthropicUsage) {
	if usage == nil {
		return
	}
	c.usageSeen = true
	if usage.InputTokens != nil || usage.CacheCreationInputTokens != nil || usage.CacheReadInputTokens != nil {
		c.prompt = u64Value(usage.InputTokens) + u64Value(usage.CacheCreationInputTokens) + u64Value(usage.CacheReadInputTokens)
		c.cached = u64Value(usage.CacheReadInputTokens)
	}
	if usage.OutputTokens != nil {
		c.completion = *usage.OutputTokens
	}
}

func (c *anthropicToChatStream) chunk(delta map[string]any, finish any) map[string]any {
	return map[string]any{
		"id":      c.chatID(),
		"object":  "chat.completion.chunk",
		"created": c.created,
		"model":   c.chatModel(),
		"choices": []map[string]any{{
			"index":         0,
			"delta":         delta,
			"finish_reason": finish,
		}},
	}
}

func (c *anthropicToChatStream) chatID() string {
	if c.id == "" {
		return "chatcmpl-converted"
	}
	return c.id
}

func (c *anthropicToChatStream) chatModel() string {
	if c.model != "" {
		return c.model
	}
	return c.fallbackModel
}

func (c *anthropicToChatStream) fail(code, message string) []byte {
	if c.done {
		return nil
	}
	c.done = true
	return openAISSE(map[string]any{
		"error": map[string]any{
			"message": web.Message(c.ctx, code, message),
			"type":    "api_error",
			"code":    code,
		},
	})
}

func (c *anthropicToChatStream) failUpstream(data []byte) []byte {
	var payload struct {
		Error struct {
			Type    string `json:"type"`
			Message string `json:"message"`
		} `json:"error"`
	}
	_ = json.Unmarshal(data, &payload)
	message := payload.Error.Message
	if message == "" {
		message = "上游流式响应返回错误"
	}
	return c.fail("upstream_error", message)
}

func chatFinishToAnthropic(reason string) (string, error) {
	switch reason {
	case "stop":
		return "end_turn", nil
	case "length":
		return "max_tokens", nil
	case "tool_calls", "function_call":
		return "tool_use", nil
	case "content_filter":
		return "refusal", nil
	default:
		return "", fmt.Errorf("不支持的 OpenAI finish_reason %q", reason)
	}
}
