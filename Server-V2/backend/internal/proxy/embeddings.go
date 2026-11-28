package proxy

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
)

const (
	embeddingsPath              = "/v1/embeddings"
	maxEmbeddingBodyBytes int64 = 32 << 20
	maxEmbeddingInputs          = 2048
	maxEmbeddingTokenIDs        = 8192
	maxEmbeddingTokenID   int64 = 1<<31 - 1
)

type embeddingRequestError struct {
	Status  int
	Code    string
	Param   string
	Message string
}

func (e *embeddingRequestError) Error() string { return e.Message }

func invalidEmbeddingInput(param, code, message string) *embeddingRequestError {
	return &embeddingRequestError{Status: http.StatusBadRequest, Code: code, Param: param, Message: message}
}

func validateEmbeddingRequest(body []byte, meta requestMeta) *embeddingRequestError {
	if meta.Stream {
		return invalidEmbeddingInput("stream", "embedding_stream_unsupported", "向量请求不支持流式响应")
	}
	request, _, err := rawObject(body)
	if err != nil || request == nil {
		return invalidEmbeddingInput("", "invalid_embeddings_request", "向量请求体必须是 JSON 对象")
	}
	input, ok := request["input"]
	if !ok {
		return invalidEmbeddingInput("input", "embedding_input_required", "缺少 input 字段")
	}
	return validateEmbeddingInput(input)
}

func validateEmbeddingInput(raw json.RawMessage) *embeddingRequestError {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 {
		return invalidEmbeddingInput("input", "embedding_input_required", "缺少 input 字段")
	}
	switch raw[0] {
	case '"':
		return validateEmbeddingString(raw, "input")
	case '[':
		var items []json.RawMessage
		if err := json.Unmarshal(raw, &items); err != nil {
			return invalidEmbeddingInput("input", "embedding_input_invalid", "input 必须是字符串、字符串数组、token 数组或 token 数组的数组")
		}
		if len(items) == 0 {
			return invalidEmbeddingInput("input", "embedding_input_empty", "input 数组不能为空")
		}
		switch embeddingElementKind(items[0]) {
		case '"':
			if len(items) > maxEmbeddingInputs {
				return invalidEmbeddingInput("input", "embedding_batch_too_large",
					fmt.Sprintf("input 最多支持 %d 个文本", maxEmbeddingInputs))
			}
			for index, item := range items {
				if err := validateEmbeddingString(item, fmt.Sprintf("input[%d]", index)); err != nil {
					return err
				}
			}
			return nil
		case '[':
			if len(items) > maxEmbeddingInputs {
				return invalidEmbeddingInput("input", "embedding_batch_too_large",
					fmt.Sprintf("input 最多支持 %d 个 token 数组", maxEmbeddingInputs))
			}
			for index, item := range items {
				if err := validateEmbeddingTokenArray(item, fmt.Sprintf("input[%d]", index)); err != nil {
					return err
				}
			}
			return nil
		case '-', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9':
			if len(items) > maxEmbeddingTokenIDs {
				return invalidEmbeddingInput("input", "embedding_token_array_too_large",
					fmt.Sprintf("单个 token 数组最多支持 %d 个 token", maxEmbeddingTokenIDs))
			}
			return validateEmbeddingTokens(items, "input")
		default:
			return invalidEmbeddingInput("input", "embedding_input_invalid", "input 数组元素类型不一致或不受支持")
		}
	default:
		return invalidEmbeddingInput("input", "embedding_input_invalid", "input 必须是字符串、字符串数组、token 数组或 token 数组的数组")
	}
}

func validateEmbeddingString(raw json.RawMessage, param string) *embeddingRequestError {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || raw[0] != '"' {
		return invalidEmbeddingInput(param, "embedding_input_invalid", "input 中的文本项必须是字符串")
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return invalidEmbeddingInput(param, "embedding_input_invalid", "input 中的文本项必须是合法字符串")
	}
	if strings.TrimSpace(value) == "" {
		return invalidEmbeddingInput(param, "embedding_input_empty", "input 不能包含空文本")
	}
	return nil
}

func validateEmbeddingTokenArray(raw json.RawMessage, param string) *embeddingRequestError {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || raw[0] != '[' {
		return invalidEmbeddingInput(param, "embedding_input_invalid", "input 中的 token 输入必须是数组")
	}
	var tokens []json.RawMessage
	if err := json.Unmarshal(raw, &tokens); err != nil {
		return invalidEmbeddingInput(param, "embedding_input_invalid", "input 中的 token 数组格式无效")
	}
	if len(tokens) == 0 {
		return invalidEmbeddingInput(param, "embedding_input_empty", "token 数组不能为空")
	}
	if len(tokens) > maxEmbeddingTokenIDs {
		return invalidEmbeddingInput(param, "embedding_token_array_too_large",
			fmt.Sprintf("单个 token 数组最多支持 %d 个 token", maxEmbeddingTokenIDs))
	}
	return validateEmbeddingTokens(tokens, param)
}

func validateEmbeddingTokens(tokens []json.RawMessage, param string) *embeddingRequestError {
	for index, raw := range tokens {
		value := strings.TrimSpace(string(raw))
		if value == "" {
			return invalidEmbeddingInput(fmt.Sprintf("%s[%d]", param, index), "embedding_token_invalid", "token 必须是非负整数")
		}
		id, err := strconv.ParseInt(value, 10, 64)
		if err != nil || id < 0 || id > maxEmbeddingTokenID {
			return invalidEmbeddingInput(fmt.Sprintf("%s[%d]", param, index), "embedding_token_invalid",
				"token 必须是 0 到 2147483647 的整数")
		}
	}
	return nil
}

func embeddingElementKind(raw json.RawMessage) byte {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 {
		return 0
	}
	return raw[0]
}

func writeEmbeddingError(w http.ResponseWriter, r *http.Request, status int, code, param, message string) {
	source := "invalid_request"
	if status == http.StatusRequestEntityTooLarge {
		source = "http_413"
	}
	body := struct {
		Error struct {
			Message string `json:"message"`
			Type    string `json:"type"`
			Param   any    `json:"param"`
			Code    string `json:"code,omitempty"`
		} `json:"error"`
	}{}
	body.Error.Message = web.Message(r.Context(), source, message)
	body.Error.Type = "invalid_request_error"
	body.Error.Code = code
	if param != "" {
		body.Error.Param = param
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
