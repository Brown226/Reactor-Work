package reactorfeedbackthread

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerCompatAdmin(router chi.Router) {
	s.registerCompatAdminAt(router, "/feedback")
}

// RegisterLegacyFeedbackAdmin 供 app 挂到旧版 /api/admin/feedback 前缀。
func (s *Service) RegisterLegacyFeedbackAdmin(router chi.Router) {
	s.registerCompatAdminAt(router, "")
}

func (s *Service) registerCompatAdminAt(router chi.Router, prefix string) {
	router.Get(prefix+"/tickets", s.legacyAdminList)
	router.Get(prefix+"/tickets/{id}", s.legacyAdminDetail)
	router.Patch(prefix+"/tickets/{id}", s.legacyAdminPatch)
	router.Post(prefix+"/tickets/{id}/messages", s.legacyAdminAppend)
	router.Get(prefix+"/tickets/{id}/attachments/{aid}/download", s.legacyAdminDownload)
}

func (s *Service) requireCompatAdmin(w http.ResponseWriter, r *http.Request) (*compatUser, bool) {
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		compatUnauthorized(w, r)
		return nil, false
	}
	if user.Role != "admin" {
		compatForbidden(w, r)
		return nil, false
	}
	return &compatUser{ID: user.ID, Name: user.Name, Email: user.Email, Role: user.Role}, true
}

func (s *Service) legacyAdminList(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireCompatAdmin(w, r); !ok {
		return
	}
	if s.pool == nil {
		compatError(w, r, http.StatusServiceUnavailable, "feedback_unavailable", "反馈服务暂不可用")
		return
	}
	limit, offset, err := compatPage(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	status := strings.TrimSpace(r.URL.Query().Get("status"))
	if status != "" && !validLegacyStatus(status) {
		compatError(w, r, http.StatusBadRequest, "invalid_status", "status 需为旧版 9 个状态之一")
		return
	}
	ticketType := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("type")))
	if ticketType != "" && !validLegacyType(ticketType) {
		compatError(w, r, http.StatusBadRequest, "invalid_type", "type 需为 bug / usage / feature / performance 之一")
		return
	}
	severity := strings.TrimSpace(r.URL.Query().Get("severity"))
	if severity != "" {
		normalized, ok := normalizeSeverity(severity)
		if !ok {
			compatError(w, r, http.StatusBadRequest, "invalid_severity", "severity 需为 P1-高 / P2-中 / P3-低")
			return
		}
		severity = normalized
	}
	items, total, err := s.compatAdminList(r.Context(), compatAdminFilter{
		Status: status, Type: ticketType, Severity: severity,
		Query:  strings.TrimSpace(r.URL.Query().Get("q")),
		Unread: r.URL.Query().Get("unread") == "1" || r.URL.Query().Get("unread") == "true",
		Limit:  limit, Offset: offset,
	})
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	wire := make([]adminTicketSummary, 0, len(items))
	for _, item := range items {
		wire = append(wire, adminSummaryWire(item))
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"tickets": wire, "total": total, "limit": limit, "offset": offset,
		"statuses": legacyStatuses, "types": legacyTypes,
	})
}

func (s *Service) legacyAdminDetail(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireCompatAdmin(w, r); !ok {
		return
	}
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
	if err := s.compatMarkRead(r.Context(), ticket.ID); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	ticket.Unread = false
	messages, err := s.compatMessages(r.Context(), ticket.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	events, err := s.compatEvents(r.Context(), ticket.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	attachments, err := s.compatAttachments(r.Context(), ticket.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"ticket": adminDetailWire(ticket, messages, events, attachments),
	})
}

func (s *Service) legacyAdminPatch(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireCompatAdmin(w, r)
	if !ok {
		return
	}
	if s.pool == nil {
		compatError(w, r, http.StatusServiceUnavailable, "feedback_unavailable", "反馈服务暂不可用")
		return
	}
	var raw map[string]json.RawMessage
	if err := resource.Decode(w, r, &raw); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if len(raw) == 0 {
		compatError(w, r, http.StatusBadRequest, "invalid_request", "没有需要更新的字段")
		return
	}
	patch := compatTicketPatch{Actor: admin}
	if value, exists := raw["status"]; exists {
		var status string
		if err := json.Unmarshal(value, &status); err != nil {
			compatError(w, r, http.StatusBadRequest, "invalid_status", "status 需为字符串")
			return
		}
		status = strings.TrimSpace(status)
		if !validLegacyStatus(status) {
			compatError(w, r, http.StatusBadRequest, "invalid_status",
				"status 需为：已提交 / 信息不足 / 已采纳 / 答复关闭 / 已归档 / 已拒绝 / 开发中 / 已解决 / 已上线")
			return
		}
		patch.Status = stringPointer(status)
	}
	if value, exists := raw["severity"]; exists {
		patch.SeveritySet = true
		if !bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
			var severity string
			if err := json.Unmarshal(value, &severity); err != nil {
				compatError(w, r, http.StatusBadRequest, "invalid_severity", "severity 需为字符串或 null")
				return
			}
			normalized, ok := normalizeSeverity(severity)
			if !ok {
				compatError(w, r, http.StatusBadRequest, "invalid_severity", "severity 需为 P1-高 / P2-中 / P3-低")
				return
			}
			if normalized != "" {
				patch.Severity = stringPointer(normalized)
			}
		}
	}
	if value, exists := raw["assignee_id"]; exists {
		patch.AssigneeSet = true
		patch.AssigneeID = decodeNullableString(value)
	}
	if value, exists := raw["assignee_display"]; exists {
		patch.AssigneeDisplaySet = true
		patch.AssigneeDisplay = decodeNullableString(value)
	}
	if patch.Status == nil && !patch.SeveritySet && !patch.AssigneeSet && !patch.AssigneeDisplaySet {
		compatError(w, r, http.StatusBadRequest, "invalid_request", "没有需要更新的字段")
		return
	}
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	ticket, err := s.compatPatchTicket(r.Context(), id, patch)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"ticket": adminSummaryWire(ticket)})
}

func decodeNullableString(raw json.RawMessage) *string {
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return nil
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil
	}
	value = strings.TrimSpace(value)
	if value == "" {
		return nil
	}
	return stringPointer(value)
}

func (s *Service) legacyAdminAppend(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireCompatAdmin(w, r)
	if !ok {
		return
	}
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
		Body string `json:"body"`
	}
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	message, err := s.compatAppendAdminMessage(r.Context(), ticket.ID, admin, input.Body)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"message": adminMessageWire(message)})
}

func (s *Service) legacyAdminDownload(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireCompatAdmin(w, r); !ok {
		return
	}
	s.serveCompatAttachment(w, r, chi.URLParam(r, "id"), chi.URLParam(r, "aid"))
}

func adminMessageWire(message compatMessage) adminMessage {
	var id any
	if message.ID > 0 {
		id = message.ID
	} else {
		id = message.MessageID
	}
	return adminMessage{
		ID:                id,
		MessageID:         message.MessageID,
		SenderType:        message.SenderType,
		AuthorUserID:      message.AuthorUserID,
		AuthorDisplayName: message.AuthorDisplayName,
		Body:              message.Body,
		IsStaff:           message.SenderType == "staff" || message.SenderType == "admin",
		CreatedAt:         formatCompatTime(message.CreatedAt),
	}
}
