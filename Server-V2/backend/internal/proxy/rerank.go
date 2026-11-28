package proxy

import (
	"encoding/json"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
)

const rerankPath = "/v1/rerank"

type rerankRequestError struct {
	Status  int
	Code    string
	Param   string
	Message string
}

func (e *rerankRequestError) Error() string { return e.Message }

func validateRerankRequest(meta requestMeta) *rerankRequestError {
	if meta.Stream {
		return &rerankRequestError{
			Status:  http.StatusBadRequest,
			Code:    "rerank_stream_unsupported",
			Param:   "stream",
			Message: "重排请求不支持流式响应",
		}
	}
	return nil
}

func writeRerankError(w http.ResponseWriter, r *http.Request, status int, code, param, message string) {
	body := struct {
		Error struct {
			Message string `json:"message"`
			Type    string `json:"type"`
			Param   any    `json:"param"`
			Code    string `json:"code,omitempty"`
		} `json:"error"`
	}{}
	body.Error.Message = web.Message(r.Context(), "invalid_request", message)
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
