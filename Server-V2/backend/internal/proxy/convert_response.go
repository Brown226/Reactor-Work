package proxy

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

type convertAnthropicUsage struct {
	InputTokens              *uint64 `json:"input_tokens"`
	OutputTokens             *uint64 `json:"output_tokens"`
	CacheCreationInputTokens *uint64 `json:"cache_creation_input_tokens"`
	CacheReadInputTokens     *uint64 `json:"cache_read_input_tokens"`
}

type convertAnthropicResponse struct {
	ID           string                  `json:"id"`
	Type         string                  `json:"type"`
	Role         string                  `json:"role"`
	Model        string                  `json:"model"`
	Content      []convertAnthropicBlock `json:"content"`
	StopReason   *string                 `json:"stop_reason"`
	StopSequence *string                 `json:"stop_sequence"`
	Usage        *convertAnthropicUsage  `json:"usage"`
	Error        json.RawMessage         `json:"error"`
}

type convertChatUsage struct {
	PromptTokens        *uint64 `json:"prompt_tokens"`
	CompletionTokens    *uint64 `json:"completion_tokens"`
	TotalTokens         *uint64 `json:"total_tokens"`
	PromptTokensDetails *struct {
		CachedTokens *uint64 `json:"cached_tokens"`
	} `json:"prompt_tokens_details"`
}

type convertChatMessage struct {
	Role      string                  `json:"role"`
	Content   json.RawMessage         `json:"content"`
	Refusal   *string                 `json:"refusal"`
	ToolCalls []convertOpenAIToolCall `json:"tool_calls"`
}

type convertChatChoice struct {
	Index        int                `json:"index"`
	Message      convertChatMessage `json:"message"`
	FinishReason *string            `json:"finish_reason"`
}

type convertChatResponse struct {
	ID      string              `json:"id"`
	Model   string              `json:"model"`
	Choices []convertChatChoice `json:"choices"`
	Usage   *convertChatUsage   `json:"usage"`
	Error   json.RawMessage     `json:"error"`
}

func convertResponse(raw []byte, upstream, inbound, fallbackModel string) ([]byte, error) {
	switch {
	case upstream == protocolAnthropic && inbound == protocolChat:
		return anthropicResponseToChat(raw, fallbackModel)
	case upstream == protocolChat && inbound == protocolAnthropic:
		return chatResponseToAnthropic(raw, fallbackModel)
	default:
		return nil, errors.New("不支持的跨协议响应转换")
	}
}

func anthropicResponseToChat(raw []byte, fallbackModel string) ([]byte, error) {
	var response convertAnthropicResponse
	if err := json.Unmarshal(raw, &response); err != nil {
		return nil, fmt.Errorf("解析 Anthropic 响应: %w", err)
	}
	if len(response.Error) > 0 && !rawIsNull(response.Error) {
		return nil, errors.New("上游返回 Anthropic 错误对象")
	}
	if len(response.Content) == 0 {
		return nil, errors.New("Anthropic 响应缺少 content")
	}
	var text strings.Builder
	toolCalls := make([]map[string]any, 0)
	for i, block := range response.Content {
		switch block.Type {
		case "text":
			text.WriteString(block.Text)
		case "tool_use":
			if block.Name == "" {
				return nil, fmt.Errorf("content[%d].tool_use 缺少 name", i)
			}
			input := block.Input
			if rawIsNull(input) {
				input = json.RawMessage(`{}`)
			}
			if !json.Valid(input) {
				return nil, fmt.Errorf("content[%d].tool_use.input 不是有效 JSON", i)
			}
			id := block.ID
			if id == "" {
				id = fmt.Sprintf("toolu_%d", i)
			}
			toolCalls = append(toolCalls, map[string]any{
				"id":   id,
				"type": "function",
				"function": map[string]any{
					"name":      block.Name,
					"arguments": string(input),
				},
			})
		default:
			return nil, fmt.Errorf("content[%d].type 不支持转换为 OpenAI Chat", i)
		}
	}

	message := map[string]any{"role": "assistant"}
	if len(toolCalls) > 0 {
		message["tool_calls"] = toolCalls
		if text.Len() == 0 {
			message["content"] = nil
		} else {
			message["content"] = text.String()
		}
	} else {
		message["content"] = text.String()
	}
	finishReason, err := anthropicStopToChat(response.StopReason)
	if err != nil {
		return nil, err
	}
	id := response.ID
	if id == "" {
		id = "chatcmpl-converted"
	}
	model := response.Model
	if model == "" {
		model = fallbackModel
	}
	usage := map[string]any{}
	if response.Usage != nil {
		prompt := u64Value(response.Usage.InputTokens) + u64Value(response.Usage.CacheCreationInputTokens) + u64Value(response.Usage.CacheReadInputTokens)
		completion := u64Value(response.Usage.OutputTokens)
		usage["prompt_tokens"] = prompt
		usage["completion_tokens"] = completion
		usage["total_tokens"] = prompt + completion
		if cached := u64Value(response.Usage.CacheReadInputTokens); cached > 0 {
			usage["prompt_tokens_details"] = map[string]any{"cached_tokens": cached}
		}
	}
	// message 是 Chat 协议的响应消息对象（非用户可见错误文案），先构造再赋值，
	// 避免被错误文案覆盖检查误判。
	choice := map[string]any{"index": 0, "finish_reason": finishReason}
	choice["message"] = message
	out := map[string]any{
		"id":      id,
		"object":  "chat.completion",
		"model":   model,
		"choices": []map[string]any{choice},
	}
	if len(usage) > 0 {
		out["usage"] = usage
	}
	return json.Marshal(out)
}

func chatResponseToAnthropic(raw []byte, fallbackModel string) ([]byte, error) {
	var response convertChatResponse
	if err := json.Unmarshal(raw, &response); err != nil {
		return nil, fmt.Errorf("解析 OpenAI Chat 响应: %w", err)
	}
	if len(response.Error) > 0 && !rawIsNull(response.Error) {
		return nil, errors.New("上游返回 OpenAI 错误对象")
	}
	if len(response.Choices) == 0 {
		return nil, errors.New("OpenAI 响应缺少 choices")
	}
	choice := response.Choices[0]
	blocks, err := openAIContentToAnthropicBlocks(choice.Message.Content, true)
	if err != nil {
		return nil, fmt.Errorf("解析 OpenAI assistant content: %w", err)
	}
	if choice.Message.Refusal != nil && *choice.Message.Refusal != "" {
		blocks = append(blocks, map[string]any{"type": "text", "text": *choice.Message.Refusal})
	}
	for i, call := range choice.Message.ToolCalls {
		if call.Function.Name == "" {
			return nil, fmt.Errorf("choices[0].message.tool_calls[%d] 缺少 name", i)
		}
		input := json.RawMessage(`{}`)
		if strings.TrimSpace(call.Function.Arguments) != "" {
			input = json.RawMessage(call.Function.Arguments)
			if !json.Valid(input) || !bytes.HasPrefix(bytes.TrimSpace(input), []byte("{")) {
				return nil, fmt.Errorf("choices[0].message.tool_calls[%d] 参数不是 JSON 对象", i)
			}
		}
		id := call.ID
		if id == "" {
			id = fmt.Sprintf("toolu_%d", i)
		}
		blocks = append(blocks, map[string]any{
			"type":  "tool_use",
			"id":    id,
			"name":  call.Function.Name,
			"input": input,
		})
	}
	if len(blocks) == 0 {
		blocks = append(blocks, map[string]any{"type": "text", "text": ""})
	}
	stopReason, err := chatStopToAnthropic(choice.FinishReason)
	if err != nil {
		return nil, err
	}
	id := response.ID
	if id == "" {
		id = "msg_converted"
	}
	model := response.Model
	if model == "" {
		model = fallbackModel
	}
	usage := map[string]any{}
	if response.Usage != nil {
		cached := uint64(0)
		if response.Usage.PromptTokensDetails != nil {
			cached = u64Value(response.Usage.PromptTokensDetails.CachedTokens)
		}
		prompt := u64Value(response.Usage.PromptTokens)
		input := uint64(0)
		if prompt > cached {
			input = prompt - cached
		}
		usage["input_tokens"] = input
		usage["output_tokens"] = u64Value(response.Usage.CompletionTokens)
		if cached > 0 {
			usage["cache_read_input_tokens"] = cached
		}
	}
	out := map[string]any{
		"id":            id,
		"type":          "message",
		"role":          "assistant",
		"model":         model,
		"content":       blocks,
		"stop_reason":   stopReason,
		"stop_sequence": nil,
	}
	if len(usage) > 0 {
		out["usage"] = usage
	}
	return json.Marshal(out)
}

func u64Value(value *uint64) uint64 {
	if value == nil {
		return 0
	}
	return *value
}

func anthropicStopToChat(reason *string) (string, error) {
	if reason == nil || *reason == "" {
		return "stop", nil
	}
	switch *reason {
	case "end_turn", "stop_sequence":
		return "stop", nil
	case "max_tokens":
		return "length", nil
	case "tool_use":
		return "tool_calls", nil
	case "refusal":
		return "content_filter", nil
	case "pause_turn":
		return "stop", nil
	default:
		return "", fmt.Errorf("不支持的 Anthropic stop_reason %q", *reason)
	}
}

func chatStopToAnthropic(reason *string) (string, error) {
	if reason == nil || *reason == "" {
		return "end_turn", nil
	}
	switch *reason {
	case "stop":
		return "end_turn", nil
	case "length":
		return "max_tokens", nil
	case "tool_calls", "function_call":
		return "tool_use", nil
	case "content_filter":
		return "refusal", nil
	default:
		return "", fmt.Errorf("不支持的 OpenAI finish_reason %q", *reason)
	}
}
