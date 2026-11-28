package reactordesktoppaudit

import (
	"bytes"
	"encoding/json"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerAgent(router chi.Router) {
	router.Post("/desktop/audit/batch", s.agentAuditBatch)
}

func (s *Service) agentAuditBatch(w http.ResponseWriter, r *http.Request) {
	var body map[string]json.RawMessage
	if err := resource.Decode(w, r, &body); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if _, ok := body["uid"]; ok {
		resource.Fail(r.Context(), w, resource.Invalid("uid/deptId 由服务端按身份写入，请勿在请求体中指定"))
		return
	}
	if _, ok := body["deptId"]; ok {
		resource.Fail(r.Context(), w, resource.Invalid("uid/deptId 由服务端按身份写入，请勿在请求体中指定"))
		return
	}
	for key := range body {
		if key != "events" && key != "batchId" {
			resource.Fail(r.Context(), w, resource.Invalid("请求体仅支持 events/batchId"))
			return
		}
	}
	rawEvents, ok := body["events"]
	if !ok {
		resource.Fail(r.Context(), w, resource.Invalid("events 必填且为数组"))
		return
	}
	var events []json.RawMessage
	if err := json.Unmarshal(rawEvents, &events); err != nil || events == nil {
		resource.Fail(r.Context(), w, resource.Invalid("events 必填且为数组"))
		return
	}
	if len(events) > maxBatchEvents {
		resource.Fail(r.Context(), w, resource.Invalid("单批最多 200 条"))
		return
	}
	if rawBatchID, ok := body["batchId"]; ok {
		var batchID string
		if !bytes.Equal(bytes.TrimSpace(rawBatchID), []byte("null")) {
			if err := json.Unmarshal(rawBatchID, &batchID); err != nil {
				resource.Fail(r.Context(), w, resource.Invalid("batchId 必须是字符串"))
				return
			}
		}
	}
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusForbidden, Code: "forbidden", Message: "缺少当前用户身份",
		})
		return
	}
	if len(events) == 0 {
		resource.JSON(r.Context(), w, http.StatusOK, batchResult{Rejected: []rejectedEvent{}})
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	valid, rejected, duplicates := prepareEvents(events)
	accepted := 0
	if len(valid) > 0 {
		inserted, err := s.insertBatch(r.Context(), user.ID, valid)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		accepted = inserted
		duplicates += len(valid) - inserted
	}
	resource.JSON(r.Context(), w, http.StatusOK, batchResult{
		Accepted: accepted, Duplicates: duplicates, Rejected: rejected,
	})
}
