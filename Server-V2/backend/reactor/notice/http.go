package reactornotice

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

var errNoticeNotFound = &resource.Error{
	Status:  http.StatusNotFound,
	Code:    "notice_not_found",
	Message: "公告不存在",
}

func badRequest(code, message string) error {
	return &resource.Error{Status: http.StatusBadRequest, Code: code, Message: message}
}

func pathID(r *http.Request) (int64, error) {
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil || id <= 0 {
		return 0, badRequest("invalid_id", "id 非法")
	}
	return id, nil
}

func actorID(r *http.Request) *string {
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		return nil
	}
	value := strings.TrimSpace(user.ID)
	if value == "" {
		return nil
	}
	return &value
}

func parseBoundedInt(raw string, fallback, minimum, maximum int) (int, error) {
	text := strings.TrimSpace(raw)
	if text == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(text)
	if err != nil || value < minimum || value > maximum {
		return 0, badRequest("invalid_range", "取值范围需在 "+strconv.Itoa(minimum)+" 到 "+strconv.Itoa(maximum)+" 之间")
	}
	return value, nil
}