package reactorfeedbackthread

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

const (
	compatMaxContentRunes = 5000
	compatMaxTitleRunes   = 500
	compatMaxMessageRunes = 4000
	compatMaxModuleRunes  = 200
	compatMaxContactRunes = 200
	compatMaxVersionRunes = 64
	compatMaxRequestBody  = 2 << 20
	compatMaxImageBytes   = 20 << 20
	compatMaxImagePixels  = 25_000_000
	compatMaxAttachBytes  = 100 << 20
)

var legacyStatuses = []string{
	"已提交", "信息不足", "已采纳", "答复关闭", "已归档",
	"已拒绝", "开发中", "已解决", "已上线",
}

var legacyTypes = []string{"bug", "usage", "feature", "performance"}
var legacySeverities = []string{"P1-高", "P2-中", "P3-低"}
var legacyKinds = []string{"log", "image", "other"}

var legacyStatusInternal = map[string]string{
	"已提交":  "new",
	"信息不足": "new",
	"已采纳":  "new",
	"开发中":  "new",
	"已解决":  "resolved",
	"已上线":  "resolved",
	"答复关闭": "resolved",
	"已拒绝":  "ignored",
	"已归档":  "ignored",
}

func legacyStatusToInternal(status string) (string, bool) {
	state, ok := legacyStatusInternal[strings.TrimSpace(status)]
	return state, ok
}

func internalToLegacyStatus(state string) string {
	switch state {
	case "resolved":
		return "已解决"
	case "ignored":
		return "已拒绝"
	default:
		return "已提交"
	}
}

func legacyTypeToCategory(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "bug":
		return "bug"
	case "feature":
		return "feature"
	case "performance":
		return "bug"
	case "usage":
		return "experience"
	default:
		return ""
	}
}

func categoryToLegacyType(category string) string {
	switch category {
	case "bug":
		return "bug"
	case "feature":
		return "feature"
	case "experience", "other":
		return "usage"
	default:
		return "bug"
	}
}

func normalizeSeverity(raw string) (string, bool) {
	value := strings.ToUpper(strings.TrimSpace(raw))
	switch value {
	case "", "P1-高", "P1":
		if value == "" {
			return "", true
		}
		return "P1-高", true
	case "P2-中", "P2":
		return "P2-中", true
	case "P3-低", "P3":
		return "P3-低", true
	default:
		return "", false
	}
}

func validLegacyStatus(value string) bool {
	for _, status := range legacyStatuses {
		if value == status {
			return true
		}
	}
	return false
}

func validLegacyType(value string) bool {
	for _, kind := range legacyTypes {
		if value == kind {
			return true
		}
	}
	return false
}

func validLegacyKind(value string) bool {
	for _, kind := range legacyKinds {
		if value == kind {
			return true
		}
	}
	return false
}

type compatUser struct {
	ID    string
	Name  string
	Email string
	Role  string
}

func (u *compatUser) isAdmin() bool {
	return u != nil && u.Role == "admin"
}

type compatTicket struct {
	ID                 string
	UserID             *string
	Title              string
	Content            string
	Category           string
	LegacyType         *string
	LegacyStatus       *string
	Severity           *string
	Module             *string
	Contact            *string
	EnvironmentJSON    string
	ReporterUID        *string
	ReporterDisplay    *string
	ReporterDept       *string
	DeviceMID          *string
	AssigneeID         *string
	AssigneeDisplay    *string
	Unread             bool
	LastUserActivityAt *time.Time
	Locale             *string
	Source             *string
	Rating             *int32
	Platform           string
	ClientVersion      string
	State              string
	CreatedAt          time.Time
	UpdatedAt          time.Time
}

func (t compatTicket) displayStatus() string {
	if t.LegacyStatus != nil && validLegacyStatus(*t.LegacyStatus) {
		return *t.LegacyStatus
	}
	return internalToLegacyStatus(t.State)
}

func (t compatTicket) displayType() string {
	if t.LegacyType != nil && validLegacyType(*t.LegacyType) {
		return *t.LegacyType
	}
	return categoryToLegacyType(t.Category)
}

func (t compatTicket) displayTitle() string {
	title := strings.TrimSpace(t.Title)
	if title != "" {
		return title
	}
	return deriveTitle(t.Content)
}

type compatMessage struct {
	ID                int64
	MessageID         string
	FeedbackID        string
	SenderType        string
	AuthorUserID      *string
	AuthorDisplayName *string
	Body              string
	CreatedAt         time.Time
}

type compatEvent struct {
	ID               int64
	Type             string
	Summary          string
	ActorDisplayName *string
	Payload          json.RawMessage
	CreatedAt        time.Time
}

type compatAttachment struct {
	ID                 string
	FeedbackID         string
	ObjectKey          string
	MIMEType           string
	ByteSize           int64
	Width              int32
	Height             int32
	SHA256             string
	State              string
	Kind               string
	FileName           string
	MessageID          *string
	LegacyAttachmentID *string
	LegacyPayload      json.RawMessage
	CreatedAt          time.Time
}

func deriveTitle(content string) string {
	value := strings.TrimSpace(content)
	if value == "" {
		return "未命名反馈"
	}
	line := value
	if index := strings.IndexAny(line, "\r\n"); index >= 0 {
		line = line[:index]
	}
	line = strings.TrimSpace(line)
	runes := []rune(line)
	if len(runes) > 80 {
		line = string(runes[:80])
	}
	if strings.TrimSpace(line) == "" {
		return "未命名反馈"
	}
	return line
}

func validateText(value string, maxRunes int, message string) error {
	if !utf8.ValidString(value) || utf8.RuneCountInString(value) > maxRunes {
		return resource.Invalid(message)
	}
	return nil
}

func compatError(w http.ResponseWriter, r *http.Request, status int, code, message string) {
	payload := map[string]any{
		"error": map[string]any{"code": code, "message": message},
		"msg":   message,
	}
	resource.JSON(r.Context(), w, status, payload)
}

func compatUnauthorized(w http.ResponseWriter, r *http.Request) {
	compatError(w, r, http.StatusUnauthorized, "unauthorized", "缺少当前管理员身份")
}

func compatForbidden(w http.ResponseWriter, r *http.Request) {
	compatError(w, r, http.StatusForbidden, "forbidden", "仅平台管理员可操作")
}

func formatCompatTime(value time.Time) string {
	return value.UTC().Format(time.RFC3339Nano)
}

func formatOptionalCompatTime(value *time.Time) *string {
	if value == nil {
		return nil
	}
	formatted := formatCompatTime(*value)
	return &formatted
}

func stringOrEmpty(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func cloneStringPointer(value *string) *string {
	if value == nil {
		return nil
	}
	cloned := *value
	return &cloned
}

func deref(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func invalidField(field, message string) error {
	return resource.Invalid(fmt.Sprintf("%s%s", field, message))
}
