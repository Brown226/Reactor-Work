package reactorkbcollab

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	maxReasonRunes = 300
	maxSearchRunes = 200
	defaultPage    = 1
	defaultPerPage = 20
	maxPerPage     = 100
)

type publicationReviewInput struct {
	KBID        string `json:"kb_id"`
	DatasetID   string `json:"datasetId"`
	DatasetIDV2 string `json:"dataset_id"`
	Approve     *bool  `json:"approve"`
	Reason      string `json:"reason"`
}

func (in publicationReviewInput) kbID() string {
	for _, value := range []string{in.KBID, in.DatasetID, in.DatasetIDV2} {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

type applicationInput struct {
	Reason string `json:"reason"`
}

type memberInput struct {
	UserID      string `json:"user_id"`
	UID         string `json:"uid"`
	AccessLevel string `json:"access_level"`
	Role        string `json:"role"`
}

func (in memberInput) targetUserID() string {
	if strings.TrimSpace(in.UserID) != "" {
		return in.UserID
	}
	return in.UID
}

func (in memberInput) requestedLevel() string {
	if strings.TrimSpace(in.AccessLevel) != "" {
		return in.AccessLevel
	}
	return in.Role
}

func decodeOptional(w http.ResponseWriter, r *http.Request, target any) error {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		return invalid("请求体读取失败")
	}
	data = bytes.TrimSpace(data)
	if len(data) == 0 {
		return nil
	}
	if data[0] != '{' {
		return invalid("请求必须为 JSON 对象")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	if err = decoder.Decode(target); err != nil {
		return invalid("请求格式无效")
	}
	if err = decoder.Decode(new(json.RawMessage)); err != io.EOF {
		return invalid("请求只能包含一个 JSON 对象")
	}
	return nil
}

func normalizeReason(raw string, requiredFallback bool) (string, error) {
	value := strings.TrimSpace(raw)
	if utf8.RuneCountInString(value) > maxReasonRunes {
		return "", invalid("理由不能超过 300 个字符")
	}
	if value == "" && requiredFallback {
		value = "未通过审核"
	}
	return value, nil
}

func normalizeMemberLevel(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "reader", "read", "read_only":
		return "read_only", nil
	case "writer", "write", "read_write":
		return "read_write", nil
	case "owner":
		return "", invalid("owner 由知识库所有权决定，不能通过成员接口添加")
	default:
		return "", invalid("角色必须为 reader 或 writer")
	}
}

func memberRole(level string) string {
	if level == "read_write" {
		return "writer"
	}
	return "reader"
}

func validApplicationStatus(raw string) bool {
	switch raw {
	case "", "pending", "approved", "rejected":
		return true
	default:
		return false
	}
}

func parseStatus(raw string) (string, error) {
	value := strings.ToLower(strings.TrimSpace(raw))
	if !validApplicationStatus(value) {
		return "", invalid("status 必须为 pending、approved 或 rejected")
	}
	return value, nil
}

func parsePage(r *http.Request) (int, int, error) {
	page, err := parsePositiveQuery(r, "page", defaultPage, false)
	if err != nil {
		return 0, 0, err
	}
	pageSize, err := parsePositiveQuery(r, "page_size", defaultPerPage, true)
	if err != nil {
		return 0, 0, err
	}
	if pageSize > maxPerPage {
		return 0, 0, invalid("page_size 不能超过 100")
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("pageSize")); raw != "" {
		pageSize, err = strconv.Atoi(raw)
		if err != nil || pageSize < 1 || pageSize > maxPerPage {
			return 0, 0, invalid("pageSize 必须在 1—100 之间")
		}
	}
	return page, pageSize, nil
}

func parsePositiveQuery(r *http.Request, key string, fallback int, zeroAllowed bool) (int, error) {
	raw := strings.TrimSpace(r.URL.Query().Get(key))
	if raw == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(raw)
	minimum := 1
	if zeroAllowed {
		minimum = 1
	}
	if err != nil || value < minimum {
		return 0, invalid(key + " 必须是正整数")
	}
	return value, nil
}

func parseSearch(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if utf8.RuneCountInString(value) > maxSearchRunes {
		return "", invalid("搜索词不能超过 200 个字符")
	}
	return value, nil
}
