package reactornotice

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

type adminNotice struct {
	ID        int64   `json:"id"`
	TitleZh   string  `json:"titleZh"`
	TitleEn   *string `json:"titleEn"`
	BodyZh    string  `json:"bodyZh"`
	BodyEn    *string `json:"bodyEn"`
	Level     string  `json:"level"`
	Display   string  `json:"display"`
	Audience  string  `json:"audience"`
	Published bool    `json:"published"`
	StartsAt  *string `json:"startsAt"`
	EndsAt    *string `json:"endsAt"`
	CreatedBy *string `json:"createdBy"`
	UpdatedBy *string `json:"updatedBy"`
	CreatedAt string  `json:"createdAt"`
	UpdatedAt string  `json:"updatedAt"`
}

func serializeAdminNotice(value *notice) adminNotice {
	return adminNotice{
		ID:        value.ID,
		TitleZh:   value.TitleZh,
		TitleEn:   value.TitleEn,
		BodyZh:    value.BodyZh,
		BodyEn:    value.BodyEn,
		Level:     value.Level,
		Display:   value.Display,
		Audience:  value.Audience,
		Published: value.Published,
		StartsAt:  formatOptionalNoticeTime(value.StartsAt),
		EndsAt:    formatOptionalNoticeTime(value.EndsAt),
		CreatedBy: value.CreatedBy,
		UpdatedBy: value.UpdatedBy,
		CreatedAt: formatNoticeTime(value.CreatedAt),
		UpdatedAt: formatNoticeTime(value.UpdatedAt),
	}
}

func (s *Service) adminListNotices(w http.ResponseWriter, r *http.Request) {
	page, err := parseBoundedInt(r.URL.Query().Get("page"), 1, 1, 100000)
	if err != nil {
		resource.Fail(r.Context(), w, badRequest("invalid_page", "page 必须是正整数"))
		return
	}
	pageSize, err := parseBoundedInt(r.URL.Query().Get("pageSize"), defaultAdminPageSize, 1, maxAdminPageSize)
	if err != nil {
		resource.Fail(r.Context(), w, badRequest("invalid_page_size", "pageSize 需在 1 到 200 之间"))
		return
	}
	filter := noticeListFilter{Page: page, PageSize: pageSize}
	if raw := strings.TrimSpace(r.URL.Query().Get("published")); raw != "" {
		value, err := strconv.ParseBool(raw)
		if err != nil {
			resource.Fail(r.Context(), w, badRequest("invalid_published", "published 需为 true/false"))
			return
		}
		filter.Published = &value
	}
	if !s.ready(w, r) {
		return
	}
	items, total, err := s.store.List(r.Context(), filter)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	notices := make([]adminNotice, 0, len(items))
	for _, item := range items {
		notices = append(notices, serializeAdminNotice(item))
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"notices":  notices,
		"total":    total,
		"page":     filter.Page,
		"pageSize": filter.PageSize,
	})
}

func (s *Service) adminCreateNotice(w http.ResponseWriter, r *http.Request) {
	var input createNoticeInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	fields, err := input.fields()
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.ready(w, r) {
		return
	}
	item, err := s.store.Create(r.Context(), fields, actorID(r))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, serializeAdminNotice(item))
}

func (s *Service) adminGetNotice(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.ready(w, r) {
		return
	}
	item, err := s.store.Get(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if item == nil {
		resource.Fail(r.Context(), w, errNoticeNotFound)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, serializeAdminNotice(item))
}

func (s *Service) adminPatchNotice(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input patchNoticeInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	patch, err := input.patch()
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.ready(w, r) {
		return
	}
	item, err := s.store.Update(r.Context(), id, patch, actorID(r))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if item == nil {
		resource.Fail(r.Context(), w, errNoticeNotFound)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, serializeAdminNotice(item))
}

func (s *Service) adminDeleteNotice(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.ready(w, r) {
		return
	}
	item, err := s.store.Delete(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if item == nil {
		resource.Fail(r.Context(), w, errNoticeNotFound)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"deleted": true, "id": item.ID})
}