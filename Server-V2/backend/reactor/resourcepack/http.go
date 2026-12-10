package reactorresourcepack

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

var (
	errPackNotFound = &resource.Error{
		Status:  http.StatusNotFound,
		Code:    "resource_pack_not_found",
		Message: "运行资源包不存在",
	}
	errPackFileMissing = &resource.Error{
		Status:  http.StatusNotFound,
		Code:    "resource_pack_file_missing",
		Message: "资源包文件缺失，请检查 REACTOR_RESOURCE_PACK_DIR 数据卷",
	}
)

func badRequest(code, message string) error {
	return &resource.Error{Status: http.StatusBadRequest, Code: code, Message: message}
}

func conflict(code, message string) error {
	return &resource.Error{Status: http.StatusConflict, Code: code, Message: message}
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

func isPackConflict(err error) bool {
	return errors.Is(err, errPackConflict)
}

func isPackNotReady(err error) bool {
	return errors.Is(err, errPackNotReady)
}
