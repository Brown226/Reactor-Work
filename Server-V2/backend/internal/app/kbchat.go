package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/kb"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/proxy"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

// knowledgeChat 以调用者身份走内部网关，完成一次知识库 RAG 非流式对话。
// 与图片解析一样，凭据来自已认证用户解析出的模型目标，不额外签发公开 API Key。
type knowledgeChat struct {
	services executionServices
}

func (c knowledgeChat) Chat(ctx context.Context, actor, modelID, system string, messages []kb.ChatMessage) (kb.ChatReply, error) {
	target, err := c.resolveModel(ctx, actor, modelID)
	if err != nil {
		return kb.ChatReply{}, err
	}
	path, body, err := chatRequest(target, system, messages)
	if err != nil {
		return kb.ChatReply{}, err
	}
	resolver := proxy.ResolverFunc(func(run context.Context, _, requested string) (proxy.Target, error) {
		current, err := c.services.modelRepo.Resolve(run, actor, target.ID)
		if err != nil {
			return proxy.Target{}, err
		}
		if current.ID != target.ID || requested != target.ID {
			return proxy.Target{}, resource.NotFound
		}
		proxyURL := ""
		if current.ProxyID != "" {
			proxyURL, err = c.services.settings.ProxyURL(run, current.ProxyID)
			if err != nil {
				return proxy.Target{}, err
			}
		}
		return proxy.Target{ModelID: current.ID, OwnershipType: current.OwnershipType, UpstreamModel: current.ModelID, Protocol: string(current.Protocol), UserID: actor, BaseURL: current.BaseURL, ProxyURL: proxyURL, APIKey: current.APIKey}, nil
	})
	gateway := proxy.NewProxy(resolver, nil).
		WithUserAgentAllowlist([]string{"ohmyagent-kb-chat"}).
		WithTransport(proxy.GatewayTransport(c.services.settings.ModelBlockedCIDRs)).
		WithBilling(modelBilling{service: c.services.charges}).
		WithUsageRecorder(modelUsageRecorder{models: c.services.modelRepo})
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, path, bytes.NewReader(body))
	if err != nil {
		return kb.ChatReply{}, err
	}
	request.Header.Set("Authorization", "Bearer internal-kb-chat")
	request.Header.Set("User-Agent", "ohmyagent-kb-chat")
	request.Header.Set("Content-Type", "application/json")
	response := &visionResponse{header: make(http.Header)}
	gateway.ServeKnowledgeImage(response, request)
	settle, cancel := context.WithTimeout(context.WithoutCancel(ctx), 90*time.Second)
	defer cancel()
	if err = gateway.Wait(settle); err != nil {
		return kb.ChatReply{}, resource.Invalid("知识库对话模型调用失败：" + err.Error())
	}
	if response.status != http.StatusOK || response.overflow {
		return kb.ChatReply{}, resource.Invalid("知识库对话模型调用失败（上游 " + itoaStatus(response.status) + "），请检查模型、额度或重试")
	}
	return chatReply(target.Protocol, target.ID, response.body.Bytes())
}

func (c knowledgeChat) resolveModel(ctx context.Context, actor, modelID string) (model.Model, error) {
	modelID = strings.TrimSpace(modelID)
	if modelID != "" {
		current, err := c.services.modelRepo.Resolve(ctx, actor, modelID)
		if err != nil {
			return model.Model{}, err
		}
		if current.Kind != model.KindText {
			return model.Model{}, resource.Invalid("知识库对话需要文本模型")
		}
		return current, nil
	}
	items, err := c.services.models.AgentModels(ctx, actor)
	if err != nil {
		return model.Model{}, err
	}
	for _, item := range items {
		if item.Kind != model.KindText {
			continue
		}
		return c.services.modelRepo.Resolve(ctx, actor, item.ID)
	}
	return model.Model{}, resource.Invalid("没有可用的文本模型，请先在管理台配置")
}

func chatRequest(m model.Model, system string, messages []kb.ChatMessage) (string, []byte, error) {
	tokens := min(m.AdvancedConfig.MaxOutputTokens, int64(4096))
	if tokens <= 0 {
		tokens = 2048
	}
	history := make([]resource.Object, 0, len(messages))
	for _, message := range messages {
		if message.Role != "user" && message.Role != "assistant" {
			continue
		}
		history = append(history, resource.Object{"role": message.Role, "content": message.Content})
	}
	// 本次提问由调用方追加在历史之后，保持旧版“整段对话”语义。
	var path string
	var payload resource.Object
	switch m.Protocol {
	case model.ProtocolOpenAIChat:
		path = "/v1/chat/completions"
		payload = resource.Object{"model": m.ID, "stream": false, "max_completion_tokens": tokens,
			"messages": append([]any{resource.Object{"role": "system", "content": system}}, toAny(history)...)}
	case model.ProtocolOpenAIResponses:
		path = "/v1/responses"
		payload = resource.Object{"model": m.ID, "stream": false, "max_output_tokens": tokens,
			"instructions": system, "input": toAny(history)}
	case model.ProtocolAnthropic:
		path = "/v1/messages"
		payload = resource.Object{"model": m.ID, "stream": false, "max_tokens": tokens,
			"system": system, "messages": toAny(history)}
	default:
		return "", nil, resource.Invalid("该模型协议不支持知识库对话")
	}
	body, err := json.Marshal(payload)
	return path, body, err
}

func toAny(items []resource.Object) []any {
	out := make([]any, len(items))
	for index, item := range items {
		out[index] = item
	}
	return out
}

func itoaStatus(status int) string {
	if status <= 0 {
		return "unknown"
	}
	digits := ""
	for status > 0 {
		digits = string(rune('0'+status%10)) + digits
		status /= 10
	}
	return digits
}

func chatReply(protocol model.Protocol, modelID string, body []byte) (kb.ChatReply, error) {
	var response struct {
		Choices []struct {
			Finish  string `json:"finish_reason"`
			Message struct {
				Content string `json:"content"`
				Refusal string `json:"refusal"`
			} `json:"message"`
		} `json:"choices"`
		Stop    string `json:"stop_reason"`
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
		Output []struct {
			Type    string `json:"type"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"output"`
		Usage struct {
			InputTokens  int `json:"input_tokens"`
			OutputTokens int `json:"output_tokens"`
			PromptTokens int `json:"prompt_tokens"`
			Completion   int `json:"completion_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return kb.ChatReply{}, resource.Invalid("知识库对话响应无效")
	}
	text := ""
	switch protocol {
	case model.ProtocolOpenAIChat:
		if len(response.Choices) != 1 || response.Choices[0].Message.Refusal != "" {
			return kb.ChatReply{}, resource.Invalid("模型未完整回答问题或拒绝回答")
		}
		text = response.Choices[0].Message.Content
	case model.ProtocolOpenAIResponses:
		for _, out := range response.Output {
			for _, item := range out.Content {
				if item.Type == "output_text" {
					text += item.Text
				}
			}
		}
	case model.ProtocolAnthropic:
		for _, item := range response.Content {
			if item.Type == "text" {
				text += item.Text
			}
		}
	}
	if strings.TrimSpace(text) == "" {
		return kb.ChatReply{}, resource.Invalid("模型返回了空答案")
	}
	inputTokens := response.Usage.InputTokens
	if inputTokens == 0 {
		inputTokens = response.Usage.PromptTokens
	}
	outputTokens := response.Usage.OutputTokens
	if outputTokens == 0 {
		outputTokens = response.Usage.Completion
	}
	return kb.ChatReply{Content: text, ModelID: modelID, InputTokens: inputTokens, OutputTokens: outputTokens}, nil
}

var _ kb.ChatCompleter = knowledgeChat{}
