package reactorupdates

import (
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

type adminRelease struct {
	ID             int64   `json:"id"`
	Platform       string  `json:"platform"`
	Channel        string  `json:"channel"`
	Version        string  `json:"version"`
	ReleaseName    *string `json:"releaseName"`
	ReleaseNotesZh *string `json:"releaseNotesZh"`
	ReleaseNotesEn *string `json:"releaseNotesEn"`
	RolloutPercent int     `json:"rolloutPercent"`
	Published      bool    `json:"published"`
	PublishedAt    *string `json:"publishedAt"`
	PublishedBy    *string `json:"publishedBy"`
	FileName       *string `json:"fileName"`
	SizeBytes      *int64  `json:"sizeBytes"`
	ContentType    *string `json:"contentType"`
	HasArtifact    bool    `json:"hasArtifact"`
	DownloadPath   *string `json:"downloadPath"`
	CreatedBy      *string `json:"createdBy"`
	CreatedAt      string  `json:"createdAt"`
	UpdatedAt      string  `json:"updatedAt"`
}

func serializeRelease(value *release) adminRelease {
	return adminRelease{
		ID:             value.ID,
		Platform:       value.Platform,
		Channel:        value.Channel,
		Version:        value.Version,
		ReleaseName:    value.ReleaseName,
		ReleaseNotesZh: value.ReleaseNotesZh,
		ReleaseNotesEn: value.ReleaseNotesEn,
		RolloutPercent: value.RolloutPercent,
		Published:      value.Published,
		PublishedAt:    formatOptionalReleaseTime(value.PublishedAt),
		PublishedBy:    value.PublishedBy,
		FileName:       value.FileName,
		SizeBytes:      value.SizeBytes,
		ContentType:    value.ContentType,
		HasArtifact:    value.hasArtifact(),
		DownloadPath:   downloadPath(value.StoredName),
		CreatedBy:      value.CreatedBy,
		CreatedAt:      formatReleaseTime(value.CreatedAt),
		UpdatedAt:      formatReleaseTime(value.UpdatedAt),
	}
}

func downloadPath(storedName *string) *string {
	if storedName == nil || strings.TrimSpace(*storedName) == "" {
		return nil
	}
	value := electronFilePrefix + url.PathEscape(*storedName)
	return &value
}

func (s *Service) adminListReleases(w http.ResponseWriter, r *http.Request) {
	filter, err := parseReleaseListFilter(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.ready(w, r) {
		return
	}
	items, total, err := s.store.List(r.Context(), filter)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	releases := make([]adminRelease, 0, len(items))
	for _, item := range items {
		releases = append(releases, serializeRelease(item))
	}
	offset := (filter.Page - 1) * filter.PageSize
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"releases": releases,
		"total":    total,
		"page":     filter.Page,
		"pageSize": filter.PageSize,
		"limit":    filter.PageSize,
		"offset":   offset,
	})
}

func (s *Service) adminCreateRelease(w http.ResponseWriter, r *http.Request) {
	var input createReleaseInput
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
		if isReleaseConflict(err) {
			resource.Fail(r.Context(), w, conflict(
				"release_exists",
				"该平台与通道下已存在版本 "+fields.Version,
			))
			return
		}
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, map[string]any{"release": serializeRelease(item)})
}

func (s *Service) adminGetRelease(w http.ResponseWriter, r *http.Request) {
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
		resource.Fail(r.Context(), w, errReleaseNotFound)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"release": serializeRelease(item)})
}

func (s *Service) adminPatchRelease(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input patchReleaseInput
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
		if isReleaseNotReady(err) {
			resource.Fail(r.Context(), w, conflict("release_artifact_required", "还没有产物，不能上线"))
			return
		}
		resource.Fail(r.Context(), w, err)
		return
	}
	if item == nil {
		resource.Fail(r.Context(), w, errReleaseNotFound)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"release": serializeRelease(item)})
}

func (s *Service) adminDeleteRelease(w http.ResponseWriter, r *http.Request) {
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
		resource.Fail(r.Context(), w, errReleaseNotFound)
		return
	}
	if item.StoredName != nil {
		if err := s.deleteArtifactFile(*item.StoredName); err != nil {
			slog.WarnContext(r.Context(), "软件更新产物文件删除失败",
				"module", "reactor.updates",
				"operation", "delete_release",
				"stored_name", *item.StoredName,
				"error", err,
			)
		}
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Service) adminUploadArtifact(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	fileName, suffix, err := normalizeUploadFileName(r.Header.Get("X-File-Name"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	contentType, err := normalizeUploadContentType(r.Header.Get("Content-Type"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if r.ContentLength == 0 {
		resource.Fail(r.Context(), w, badRequest("artifact_empty", "产物为空文件"))
		return
	}
	if r.ContentLength > s.maxArtifactBytes {
		resource.Fail(r.Context(), w, badRequest(
			"artifact_too_large",
			"产物超过上限（"+strconv.FormatInt(s.maxArtifactBytes, 10)+" 字节）",
		))
		return
	}
	if !s.ready(w, r) {
		return
	}
	current, err := s.store.Get(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if current == nil {
		resource.Fail(r.Context(), w, errReleaseNotFound)
		return
	}
	if current.Published {
		resource.Fail(r.Context(), w, conflict("release_published", "已发布的记录不能替换产物，请先下线"))
		return
	}
	saved, err := s.saveArtifact(r.Context(), r.Body, fileName, suffix, contentType)
	if err != nil {
		writeArtifactError(r, w, err)
		return
	}
	updated, err := s.store.AttachArtifact(r.Context(), id, releaseArtifact{
		FileName:     saved.FileName,
		StoredName:   saved.StoredName,
		SizeBytes:    saved.SizeBytes,
		SHA512Base64: saved.SHA512Base64,
		ContentType:  saved.ContentType,
	})
	if err != nil {
		s.discardArtifact(r, saved.StoredName)
		resource.Fail(r.Context(), w, err)
		return
	}
	if updated == nil {
		s.discardArtifact(r, saved.StoredName)
		resource.Fail(r.Context(), w, conflict("release_state_changed", "记录状态已变化，产物未登记（请重试）"))
		return
	}
	if current.StoredName != nil && *current.StoredName != saved.StoredName {
		if err := s.deleteArtifactFile(*current.StoredName); err != nil {
			slog.WarnContext(r.Context(), "替换前的软件更新产物删除失败",
				"module", "reactor.updates",
				"operation", "replace_release_artifact",
				"stored_name", *current.StoredName,
				"error", err,
			)
		}
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"release": serializeRelease(updated)})
}

func (s *Service) discardArtifact(r *http.Request, storedName string) {
	if err := s.deleteArtifactFile(storedName); err != nil {
		slog.WarnContext(r.Context(), "未登记的软件更新产物清理失败",
			"module", "reactor.updates",
			"operation", "discard_release_artifact",
			"stored_name", storedName,
			"error", err,
		)
	}
}

func writeArtifactError(r *http.Request, w http.ResponseWriter, err error) {
	var artifactErr *artifactError
	if errors.As(err, &artifactErr) {
		resource.Fail(r.Context(), w, &resource.Error{
			Status:  artifactErr.status,
			Code:    artifactErr.code,
			Message: artifactErr.message,
			Cause:   artifactErr.cause,
		})
		return
	}
	resource.Fail(r.Context(), w, err)
}

func parseReleaseListFilter(r *http.Request) (releaseListFilter, error) {
	query := r.URL.Query()
	filter := releaseListFilter{Page: 1, PageSize: 20}
	if raw := strings.TrimSpace(query.Get("platform")); raw != "" {
		platform, ok := normalizeReleasePlatform(raw)
		if !ok {
			return filter, badRequest("invalid_platform", "platform 参数非法")
		}
		filter.Platform = platform
	}
	if raw := strings.TrimSpace(query.Get("channel")); raw != "" {
		channel, ok := parseReleaseChannel(raw)
		if !ok {
			return filter, badRequest("invalid_channel", "channel 参数非法")
		}
		filter.Channel = channel
	}
	if raw := strings.TrimSpace(query.Get("published")); raw != "" {
		value, err := parseQueryBool(raw)
		if err != nil {
			return filter, badRequest("invalid_published", "published 需为 true/false 或 1/0")
		}
		filter.Published = &value
	}

	pageRaw := strings.TrimSpace(query.Get("page"))
	pageSizeRaw := strings.TrimSpace(query.Get("pageSize"))
	limitRaw := strings.TrimSpace(query.Get("limit"))
	offsetRaw := strings.TrimSpace(query.Get("offset"))
	if pageRaw != "" || pageSizeRaw != "" {
		page, err := parseBoundedInt(pageRaw, 1, 1, 1_000_000)
		if err != nil {
			return filter, badRequest("invalid_page", "page 非法")
		}
		pageSize, err := parseBoundedInt(pageSizeRaw, 20, 1, maxAdminPageSize)
		if err != nil {
			return filter, badRequest("invalid_page_size", "pageSize 非法")
		}
		filter.Page = page
		filter.PageSize = pageSize
	} else if limitRaw != "" {
		pageSize, err := parseBoundedInt(limitRaw, 20, 1, maxAdminPageSize)
		if err != nil {
			return filter, badRequest("invalid_limit", "limit 非法")
		}
		filter.PageSize = pageSize
		if offsetRaw != "" {
			offset, err := parseNonNegativeInt(offsetRaw, 0)
			if err != nil {
				return filter, badRequest("invalid_offset", "offset 非法")
			}
			filter.Page = offset/pageSize + 1
		}
	}
	return filter, nil
}

func parseBoundedInt(raw string, fallback, minValue, maxValue int) (int, error) {
	if raw == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < minValue || value > maxValue {
		return 0, errors.New("整数超出范围")
	}
	return value, nil
}

func parseNonNegativeInt(raw string, fallback int) (int, error) {
	if raw == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < 0 {
		return 0, errors.New("整数非法")
	}
	return value, nil
}

func parseQueryBool(raw string) (bool, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "true", "1":
		return true, nil
	case "false", "0":
		return false, nil
	default:
		return false, errors.New("布尔值非法")
	}
}
