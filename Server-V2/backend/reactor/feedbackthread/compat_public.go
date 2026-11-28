package reactorfeedbackthread

import (
	"encoding/json"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

const legacyTicketPath = "/api/v1/feedback/ticket"

func (s *Service) registerLegacyPublic(router chi.Router) {
	router.Post(legacyTicketPath, s.legacySubmit)
	router.Get(legacyTicketPath, s.legacyList)
	router.Get(legacyTicketPath+"/{id}", s.legacyDetail)
	router.Post(legacyTicketPath+"/{id}/message", s.legacyAppendMessage)
	router.Put(legacyTicketPath+"/{id}/attachment", s.legacyUploadAttachment)
	router.Get(legacyTicketPath+"/{id}/attachments/{aid}", s.legacyDownloadAttachment)
	router.Post("/api/v1/feedback/attachment/upload-credential", s.legacyUploadCredentialUnsupported)
}

type legacySubmitRequest struct {
	Title         string          `json:"title"`
	Content       json.RawMessage `json:"content"`
	Category      string          `json:"category"`
	Description   string          `json:"description"`
	Rating        *int32          `json:"rating"`
	Platform      string          `json:"platform"`
	ClientVersion string          `json:"client_version"`
	Severity      string          `json:"severity"`
	Module        string          `json:"module"`
	Contact       string          `json:"contact"`
	Environment   json.RawMessage `json:"environment"`
	DeviceMID     string          `json:"device_mid"`
}

type legacyContentRequest struct {
	Description string `json:"description"`
	Category    string `json:"category"`
	Function    string `json:"function"`
	Severity    string `json:"severity"`
}

func (s *Service) legacySubmit(w http.ResponseWriter, r *http.Request) {
	if s.pool == nil {
		compatError(w, r, http.StatusServiceUnavailable, "feedback_unavailable", "反馈服务暂不可用")
		return
	}
	user := s.resolveOptionalUser(r.Context(), r)
	r.Body = http.MaxBytesReader(w, r.Body, compatMaxRequestBody)
	var body legacySubmitRequest
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(&body); err != nil {
		compatError(w, r, http.StatusBadRequest, "invalid_request", "请求体非法")
		return
	}
	in, err := normalizeLegacySubmit(r, body, user)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	ticket, err := s.compatCreateTicket(r.Context(), in)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	messages, err := s.compatMessages(r.Context(), ticket.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	attachments, err := s.compatAttachments(r.Context(), ticket.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, detailWire(ticket, messages, attachments))
}

func normalizeLegacySubmit(r *http.Request, body legacySubmitRequest, user *compatUser) (compatSubmitInput, error) {
	content := strings.TrimSpace(body.Description)
	var nested legacyContentRequest
	if len(body.Content) > 0 {
		trimmed := strings.TrimSpace(string(body.Content))
		if trimmed != "" && trimmed != "null" {
			if strings.HasPrefix(trimmed, "\"") {
				var value string
				if err := json.Unmarshal(body.Content, &value); err != nil {
					return compatSubmitInput{}, resource.Invalid("content 必须是字符串或对象")
				}
				if content == "" {
					content = strings.TrimSpace(value)
				}
			} else {
				if err := json.Unmarshal(body.Content, &nested); err != nil {
					return compatSubmitInput{}, resource.Invalid("content 必须是字符串或对象")
				}
				if content == "" {
					content = strings.TrimSpace(nested.Description)
				}
			}
		}
	}
	if !utf8.ValidString(content) || utf8.RuneCountInString(content) > compatMaxContentRunes {
		return compatSubmitInput{}, resource.Invalid("反馈内容不能超过 5000 个字符")
	}
	if content == "" {
		return compatSubmitInput{}, resource.Invalid("请填写问题描述")
	}

	categoryRaw := strings.TrimSpace(body.Category)
	if categoryRaw == "" {
		categoryRaw = strings.TrimSpace(nested.Category)
	}
	category, legacyType, err := normalizeCompatCategory(categoryRaw)
	if err != nil {
		return compatSubmitInput{}, err
	}

	title := strings.TrimSpace(body.Title)
	if title == "" {
		title = deriveTitle(content)
	}
	if err := validateText(title, compatMaxTitleRunes, "标题不能超过 500 个字符"); err != nil {
		return compatSubmitInput{}, err
	}

	severityRaw := strings.TrimSpace(body.Severity)
	if severityRaw == "" {
		severityRaw = strings.TrimSpace(nested.Severity)
	}
	severity, ok := normalizeSeverity(severityRaw)
	if !ok {
		return compatSubmitInput{}, resource.Invalid("severity 需为 P1-高 / P2-中 / P3-低（或 P1/P2/P3）")
	}
	var severityPtr *string
	if severity != "" {
		severityPtr = stringPointer(severity)
	}

	moduleRaw := strings.TrimSpace(body.Module)
	if moduleRaw == "" {
		moduleRaw = strings.TrimSpace(nested.Function)
	}
	if err := validateText(moduleRaw, compatMaxModuleRunes, "模块不能超过 200 个字符"); err != nil {
		return compatSubmitInput{}, err
	}
	var module *string
	if moduleRaw != "" {
		module = stringPointer(moduleRaw)
	}
	contact := strings.TrimSpace(body.Contact)
	if err := validateText(contact, compatMaxContactRunes, "联系方式不能超过 200 个字符"); err != nil {
		return compatSubmitInput{}, err
	}
	var contactPtr *string
	if contact != "" {
		contactPtr = stringPointer(contact)
	}

	if body.Rating != nil && (*body.Rating < 1 || *body.Rating > 5) {
		return compatSubmitInput{}, resource.Invalid("评分必须为 1 至 5")
	}

	environment, environmentRaw, err := normalizeCompatEnvironment(body.Environment)
	if err != nil {
		return compatSubmitInput{}, err
	}
	platform := normalizeCompatPlatform(body.Platform)
	if platform == "" {
		platform = inferCompatPlatform(environment)
	}
	clientVersion := strings.TrimSpace(body.ClientVersion)
	if clientVersion == "" {
		clientVersion = environmentString(environment, "appVersion", "version")
	}
	if len([]rune(clientVersion)) > compatMaxVersionRunes {
		clientVersion = string([]rune(clientVersion)[:compatMaxVersionRunes])
	}
	deviceMID := strings.TrimSpace(body.DeviceMID)
	if deviceMID == "" {
		deviceMID = strings.TrimSpace(r.Header.Get("X-Device-Mid"))
	}
	if deviceMID == "" {
		deviceMID = environmentString(environment, "deviceMid", "device_mid")
	}
	var devicePtr *string
	if deviceMID != "" {
		devicePtr = stringPointer(deviceMID)
	}
	var environmentPtr *string
	if environmentRaw != "" {
		environmentPtr = stringPointer(environmentRaw)
	}
	var source *string
	if value := environmentString(environment, "source"); value != "" {
		source = stringPointer(value)
	}
	var locale *string
	if value := strings.TrimSpace(r.Header.Get("Accept-Language")); value != "" {
		locale = stringPointer(value)
	}
	return compatSubmitInput{
		Title: title, Category: category, Content: content, LegacyType: legacyType,
		Severity: severityPtr, Module: module, Contact: contactPtr,
		Environment: environmentPtr, Rating: body.Rating, Platform: platform,
		ClientVersion: clientVersion, DeviceMID: devicePtr, Locale: locale,
		Source: source, IdempotencyKey: strings.TrimSpace(r.Header.Get("Idempotency-Key")),
		User: user,
	}, nil
}

func normalizeCompatCategory(raw string) (string, *string, error) {
	value := strings.ToLower(strings.TrimSpace(raw))
	if value == "" {
		return "other", nil, nil
	}
	if category := legacyTypeToCategory(value); category != "" {
		legacy := value
		return category, &legacy, nil
	}
	switch value {
	case "experience", "other":
		return value, nil, nil
	default:
		return "", nil, resource.Invalid("type/category 需为 bug / usage / feature / performance 或 V2 的 bug / feature / experience / other")
	}
}

func normalizeCompatPlatform(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "desktop", "mobile", "web", "other":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return ""
	}
}

func inferCompatPlatform(environment map[string]any) string {
	if platform := normalizeCompatPlatform(environmentString(environment, "platform")); platform != "" {
		return platform
	}
	osPlatform := strings.ToLower(environmentString(environment, "osPlatform", "platform"))
	switch {
	case strings.Contains(osPlatform, "win"), strings.Contains(osPlatform, "darwin"),
		strings.Contains(osPlatform, "linux"), strings.Contains(osPlatform, "mac"):
		return "desktop"
	case strings.Contains(osPlatform, "android"), strings.Contains(osPlatform, "ios"):
		return "mobile"
	default:
		return "other"
	}
}

func normalizeCompatEnvironment(raw json.RawMessage) (map[string]any, string, error) {
	if len(raw) == 0 || strings.TrimSpace(string(raw)) == "null" {
		return nil, "", nil
	}
	var environment map[string]any
	if err := json.Unmarshal(raw, &environment); err != nil {
		return nil, "", resource.Invalid("environment 必须是 JSON 对象")
	}
	encoded, err := json.Marshal(environment)
	if err != nil {
		return nil, "", resource.Invalid("environment 无法序列化")
	}
	return environment, string(encoded), nil
}

func environmentString(environment map[string]any, keys ...string) string {
	for _, key := range keys {
		value, ok := environment[key]
		if !ok {
			continue
		}
		if text, ok := value.(string); ok {
			if trimmed := strings.TrimSpace(text); trimmed != "" {
				return trimmed
			}
		}
	}
	return ""
}

func (s *Service) legacyList(w http.ResponseWriter, r *http.Request) {
	if s.pool == nil {
		compatError(w, r, http.StatusServiceUnavailable, "feedback_unavailable", "反馈服务暂不可用")
		return
	}
	user := s.resolveOptionalUser(r.Context(), r)
	mine := r.URL.Query().Get("mine")
	limit, offset, err := compatPage(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	// 旧客户端可能不传 mine；普通用户按自己的 token/设备过滤，管理员才允许全量列表。
	if mine != "1" && mine != "true" && user.isAdmin() {
		filter := compatAdminFilter{
			Status: strings.TrimSpace(r.URL.Query().Get("status")),
			Type:   strings.TrimSpace(r.URL.Query().Get("type")), Limit: limit, Offset: offset,
		}
		items, total, err := s.compatAdminList(r.Context(), filter)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		wire := make([]legacyTicketSummary, 0, len(items))
		for _, item := range items {
			wire = append(wire, summaryWire(item))
		}
		resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": wire, "total": total})
		return
	}
	deviceMID := strings.TrimSpace(r.Header.Get("X-Device-Mid"))
	if deviceMID == "" {
		deviceMID = strings.TrimSpace(r.URL.Query().Get("device_mid"))
	}
	items, total, err := s.compatListMine(r.Context(), user, deviceMID, limit, offset)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	wire := make([]legacyTicketSummary, 0, len(items))
	for _, item := range items {
		wire = append(wire, summaryWire(item))
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": wire, "total": total})
}

func compatPage(r *http.Request) (int32, int32, error) {
	limit := parseIntDefault(r.URL.Query().Get("limit"), 50)
	if limit < 1 || limit > 200 {
		return 0, 0, resource.Invalid("limit 需在 1 到 200 之间")
	}
	offset := parseIntDefault(r.URL.Query().Get("offset"), 1)
	if offset < 1 || offset > 100000 {
		return 0, 0, resource.Invalid("offset 需在 1 到 100000 之间")
	}
	return int32(limit), int32(offset - 1), nil
}

func parseIntDefault(raw string, fallback int) int {
	value := strings.TrimSpace(raw)
	if value == "" {
		return fallback
	}
	var parsed int
	for _, r := range value {
		if r < '0' || r > '9' {
			return -1
		}
		parsed = parsed*10 + int(r-'0')
		if parsed > 1000000 {
			return -1
		}
	}
	return parsed
}

func (s *Service) legacyDetail(w http.ResponseWriter, r *http.Request) {
	if s.pool == nil {
		compatError(w, r, http.StatusServiceUnavailable, "feedback_unavailable", "反馈服务暂不可用")
		return
	}
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	ticket, found, err := s.compatFindTicket(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !found {
		resource.Fail(r.Context(), w, resource.NotFound)
		return
	}
	messages, err := s.compatMessages(r.Context(), ticket.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	attachments, err := s.compatAttachments(r.Context(), ticket.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, detailWire(ticket, messages, attachments))
}

func (s *Service) legacyAppendMessage(w http.ResponseWriter, r *http.Request) {
	if s.pool == nil {
		compatError(w, r, http.StatusServiceUnavailable, "feedback_unavailable", "反馈服务暂不可用")
		return
	}
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	ticket, found, err := s.compatFindTicket(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !found {
		resource.Fail(r.Context(), w, resource.NotFound)
		return
	}
	var input struct {
		Content struct {
			Text string `json:"text"`
		} `json:"content"`
	}
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	user := s.resolveOptionalUser(r.Context(), r)
	message, err := s.compatAppendUserMessage(r.Context(), ticket.ID, user, input.Content.Text)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, legalMessageWire(message))
}

func legalMessageWire(message compatMessage) legacyMessage {
	createdAt := formatCompatTime(message.CreatedAt)
	return legacyMessage{
		MessageID:         message.MessageID,
		TicketID:          message.FeedbackID,
		SenderType:        message.SenderType,
		AuthorDisplayName: deref(message.AuthorDisplayName),
		Content:           legacyMessageContent{Text: message.Body},
		Attachments:       []legacyAttachment{},
		CreatedAt:         createdAt,
	}
}

func (s *Service) legacyUploadCredentialUnsupported(w http.ResponseWriter, r *http.Request) {
	compatError(w, r, http.StatusBadRequest, "attachments_unsupported",
		"OSS 直传凭证仅官方后端提供；自建服务端请使用 PUT /api/v1/feedback/ticket/:id/attachment 上传原始字节")
}
