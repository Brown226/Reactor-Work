package reactorgatewaycompat

import (
	"encoding/json"
	"log/slog"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
)

const modelOwner = "reactor"

type openAIModelList struct {
	Object string        `json:"object"`
	Data   []openAIModel `json:"data"`
}

type openAIModel struct {
	ID                  string `json:"id"`
	Object              string `json:"object"`
	Created             int64  `json:"created"`
	OwnedBy             string `json:"owned_by"`
	ModelType           string `json:"model_type,omitempty"`
	DisplayName         string `json:"display_name,omitempty"`
	Kind                string `json:"kind,omitempty"`
	ContextLength       int64  `json:"context_length,omitempty"`
	MaxCompletionTokens int64  `json:"max_completion_tokens,omitempty"`
	SupportsVision      bool   `json:"supports_vision"`
	SupportsReasoning   bool   `json:"supports_reasoning"`
	SupportsTools                 bool     `json:"supports_tools"`
	SupportsJsonSchemaOutput      bool     `json:"supports_json_schema_output"`
	SupportsNativeWebSearch       bool     `json:"supports_native_web_search"`
	SupportsMidConversationSystem bool     `json:"supports_mid_conversation_system"`
	SupportsVideo                 bool     `json:"supports_video"`
	SupportsAudio                 bool     `json:"supports_audio"`
	SupportsPdf                   bool     `json:"supports_pdf"`
	ReasoningLevels               []string `json:"reasoning_levels,omitempty"`
	ReasoningMap                  string   `json:"reasoning_map,omitempty"`
}

// 旧版 direct_base_url/direct_api_key/provider_name 有意不下发：
// model:invoke 只能证明“可调用网关”，不能证明“可持有上游凭据”。恢复直连需要
// 独立的 direct_access 授权、短期凭据和轮换审计；当前客户端统一走 model_gateway。

type openAIError struct {
	Error openAIErrorBody `json:"error"`
}

type openAIErrorBody struct {
	Type    string `json:"type"`
	Code    string `json:"code,omitempty"`
	Message string `json:"message"`
}

func newOpenAIModel(item model.AgentModel) openAIModel {
	id := item.Model
	if id == "" {
		id = item.ID
	}
	return openAIModel{
		ID:                  id,
		Object:              "model",
		Created:             0,
		OwnedBy:             modelOwner,
		ModelType:           legacyModelType(item.Kind),
		DisplayName:         item.DisplayName,
		Kind:                string(item.Kind),
		ContextLength:       item.ContextWindowTokens,
		MaxCompletionTokens: item.MaxOutputTokens,
		SupportsVision:      item.SupportsVision,
		SupportsReasoning:   item.SupportsReasoning,
		SupportsTools:       item.SupportsTools,
		SupportsJsonSchemaOutput:      item.SupportsJsonSchemaOutput,
		SupportsNativeWebSearch:       item.SupportsNativeWebSearch,
		SupportsMidConversationSystem: item.SupportsMidConversationSystem,
		SupportsVideo:       item.SupportsVideo,
		SupportsAudio:       item.SupportsAudio,
		SupportsPdf:         item.SupportsPdf,
		ReasoningLevels:     item.ReasoningLevels,
		ReasoningMap:        item.ReasoningMap,
	}
}

func legacyModelType(kind model.Kind) string {
	switch kind {
	case model.KindText:
		return "chat"
	case model.KindEmbedding:
		return "embedding"
	case model.KindRerank:
		return "rerank"
	case model.KindImage:
		return "image"
	case model.KindVideo:
		return "video"
	default:
		return ""
	}
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Vary", "Authorization, X-Api-Key")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		slog.Warn("写入模型网关兼容响应失败", "module", "gatewaycompat", "operation", "writeJSON", "error", err)
	}
}

func writeOpenAIError(w http.ResponseWriter, status int, errorType, code, message string) {
	writeJSON(w, status, openAIError{Error: openAIErrorBody{Type: errorType, Code: code, Message: message}})
}
