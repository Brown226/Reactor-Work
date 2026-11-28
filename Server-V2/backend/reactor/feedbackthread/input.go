package reactorfeedbackthread

import (
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

const maxMessageRunes = 4000

type messageInput struct {
	Body string `json:"body"`
}

func normalizeMessageBody(raw string) (string, error) {
	body := strings.TrimSpace(raw)
	if body == "" || !utf8.ValidString(body) || utf8.RuneCountInString(body) > maxMessageRunes {
		return "", resource.Invalid("消息内容不能为空且不能超过 4000 个字符")
	}
	return body, nil
}

func feedbackIDFromPath(r *http.Request) (string, error) {
	id, err := uuid.Parse(strings.TrimSpace(chi.URLParam(r, "id")))
	if err != nil {
		return "", resource.InvalidCode("invalid_feedback_id", "反馈 ID 无效")
	}
	return id.String(), nil
}

func userCanReadFeedback(state string) bool {
	return state != "failed"
}

func userCanAppendFeedback(state string) bool {
	return state != "ignored" && state != "resolved" && state != "failed"
}

func adminCanAppendFeedback(state string) bool {
	return state != "ignored"
}
