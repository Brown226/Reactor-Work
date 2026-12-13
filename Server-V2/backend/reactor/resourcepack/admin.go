package reactorresourcepack

import (
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

type adminPack struct {
	ID           int64   `json:"id"`
	Version      string  `json:"version"`
	Platform     string  `json:"platform"`
	Component    string  `json:"component"`
	DisplayName  *string `json:"displayName"`
	Description  *string `json:"description"`
	Notes        *string `json:"notes"`
	FileName     *string `json:"fileName"`
	SizeBytes    *int64  `json:"sizeBytes"`
	SHA256       *string `json:"sha256"`
	Published    bool    `json:"published"`
	PublishedAt  *string `json:"publishedAt"`
	HasArtifact  bool    `json:"hasArtifact"`
	DownloadPath *string `json:"downloadPath"`
	CreatedBy    *string `json:"createdBy"`
	CreatedAt    string  `json:"createdAt"`
	UpdatedAt    string  `json:"updatedAt"`
}

func serializePack(value *resourcePack) adminPack {
	return adminPack{
		ID:           value.ID,
		Version:      value.Version,
		Platform:     value.Platform,
		Component:    value.Component,
		DisplayName:  value.DisplayName,
		Description:  value.Description,
		Notes:        value.Notes,
		FileName:     value.FileName,
		SizeBytes:    value.SizeBytes,
		SHA256:       value.SHA256Hex,
		Published:    value.Published,
		PublishedAt:  formatOptionalPackTime(value.PublishedAt),
		HasArtifact:  value.hasArtifact(),
		DownloadPath: packDownloadPath(value.StoredName),
		CreatedBy:    value.CreatedBy,
		CreatedAt:    formatPackTime(value.CreatedAt),
		UpdatedAt:    formatPackTime(value.UpdatedAt),
	}
}

func packDownloadPath(storedName *string) *string {
	if storedName == nil || strings.TrimSpace(*storedName) == "" {
		return nil
	}
	value := packFilePrefix + url.PathEscape(*storedName)
	return &value
}

func (s *Service) adminListPacks(w http.ResponseWriter, r *http.Request) {
	filter, err := parsePackListFilter(r)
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
	packs := make([]adminPack, 0, len(items))
	for _, item := range items {
		packs = append(packs, serializePack(item))
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"items":    packs,
		"total":    total,
		"page":     filter.Page,
		"pageSize": filter.PageSize,
	})
}

func (s *Service) adminCreatePack(w http.ResponseWriter, r *http.Request) {
	var input createPackInput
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
		if isPackConflict(err) {
			resource.Fail(r.Context(), w, conflict(
				"resource_pack_exists",
				"该平台下已存在版本 "+fields.Version,
			))
			return
		}
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, map[string]any{"pack": serializePack(item)})
}

func (s *Service) adminPatchPack(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input patchPackInput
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
	item, err := s.store.Update(r.Context(), id, patch)
	if err != nil {
		if isPackNotReady(err) {
			resource.Fail(r.Context(), w, conflict("resource_pack_artifact_required", "还没有产物，不能发布"))
			return
		}
		resource.Fail(r.Context(), w, err)
		return
	}
	if item == nil {
		resource.Fail(r.Context(), w, errPackNotFound)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"pack": serializePack(item)})
}

func (s *Service) adminDeletePack(w http.ResponseWriter, r *http.Request) {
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
		resource.Fail(r.Context(), w, errPackNotFound)
		return
	}
	if item.StoredName != nil {
		if err := s.deleteArtifactFile(*item.StoredName); err != nil {
			slog.WarnContext(r.Context(), "运行资源包产物文件删除失败",
				"module", "reactor.resourcepack",
				"operation", "delete_resource_pack",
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
	fileName, err := normalizePackFileName(r.Header.Get("X-File-Name"))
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
		resource.Fail(r.Context(), w, errPackNotFound)
		return
	}
	if current.Published {
		resource.Fail(r.Context(), w, conflict("resource_pack_published", "已发布的资源包不能替换产物，请先下线"))
		return
	}
	saved, err := s.saveArtifact(r.Context(), r.Body, fileName)
	if err != nil {
		writeArtifactError(r, w, err)
		return
	}
	// 上传即验包身份：带 pack.json 的包，其 platform/version 必须与登记记录一致，
	// 否则就是「传错包」——过去这种错误只在用户真的用某个能力时才暴露。
	artifactPath, pathErr := s.artifactPath(saved.StoredName)
	if pathErr != nil {
		s.discardArtifact(r, saved.StoredName)
		resource.Fail(r.Context(), w, errPackFileMissing)
		return
	}
	manifest, manifestErr := readPackManifest(artifactPath)
	if manifestErr != nil {
		s.discardArtifact(r, saved.StoredName)
		resource.Fail(r.Context(), w, badRequest(
			"pack_manifest_invalid",
			"包内 pack.json 无法解析或不合规："+manifestErr.Error(),
		))
		return
	}
	if manifest != nil {
		if normalized, ok := normalizePackPlatform(manifest.Platform); !ok || normalized != current.Platform {
			s.discardArtifact(r, saved.StoredName)
			resource.Fail(r.Context(), w, badRequest(
				"pack_manifest_platform_mismatch",
				"包内 pack.json 的平台（"+manifest.Platform+"）与登记的 "+current.Platform+" 不一致",
			))
			return
		}
		if manifest.Version != current.Version {
			s.discardArtifact(r, saved.StoredName)
			resource.Fail(r.Context(), w, badRequest(
				"pack_manifest_version_mismatch",
				"包内 pack.json 的版本（"+manifest.Version+"）与登记的 "+current.Version+" 不一致",
			))
			return
		}
	}
	updated, err := s.store.AttachArtifact(r.Context(), id, saved)
	if err != nil {
		s.discardArtifact(r, saved.StoredName)
		resource.Fail(r.Context(), w, err)
		return
	}
	if updated == nil {
		s.discardArtifact(r, saved.StoredName)
		resource.Fail(r.Context(), w, conflict("resource_pack_state_changed", "记录状态已变化，产物未登记（请重试）"))
		return
	}
	// 包内清单存在时回填组件身份（component/displayName/description），供管理端与客户端展示。
	if manifest != nil {
		withMeta, metaErr := s.store.SetManifestMeta(
			r.Context(),
			id,
			manifest.Component,
			optionalManifestText(manifest.DisplayName),
			optionalManifestText(manifest.Description),
		)
		if metaErr != nil {
			slog.WarnContext(r.Context(), "运行资源包组件身份回填失败",
				"module", "reactor.resourcepack",
				"operation", "set_manifest_meta",
				"pack_id", id,
				"error", metaErr,
			)
		} else if withMeta != nil {
			updated = withMeta
		}
	}
	if current.StoredName != nil && *current.StoredName != saved.StoredName {
		if err := s.deleteArtifactFile(*current.StoredName); err != nil {
			slog.WarnContext(r.Context(), "替换前的运行资源包产物删除失败",
				"module", "reactor.resourcepack",
				"operation", "replace_resource_pack_artifact",
				"stored_name", *current.StoredName,
				"error", err,
			)
		}
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"pack": serializePack(updated)})
}

func (s *Service) discardArtifact(r *http.Request, storedName string) {
	if err := s.deleteArtifactFile(storedName); err != nil {
		slog.WarnContext(r.Context(), "未登记的运行资源包产物清理失败",
			"module", "reactor.resourcepack",
			"operation", "discard_resource_pack_artifact",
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

func parsePackListFilter(r *http.Request) (packListFilter, error) {
	query := r.URL.Query()
	filter := packListFilter{Page: 1, PageSize: defaultAdminPageSize}
	if raw := strings.TrimSpace(query.Get("platform")); raw != "" {
		platform, ok := normalizePackPlatform(raw)
		if !ok {
			return filter, badRequest("invalid_platform", "platform 参数非法")
		}
		filter.Platform = platform
	}
	if raw := strings.TrimSpace(query.Get("published")); raw != "" {
		value, err := parseQueryBool(raw)
		if err != nil {
			return filter, badRequest("invalid_published", "published 需为 true/false 或 1/0")
		}
		filter.Published = &value
	}
	page, err := parseBoundedInt(strings.TrimSpace(query.Get("page")), 1, 1, 1_000_000)
	if err != nil {
		return filter, badRequest("invalid_page", "page 非法")
	}
	pageSize, err := parseBoundedInt(strings.TrimSpace(query.Get("pageSize")), defaultAdminPageSize, 1, maxAdminPageSize)
	if err != nil {
		return filter, badRequest("invalid_page_size", "pageSize 非法")
	}
	filter.Page = page
	filter.PageSize = pageSize
	return filter, nil
}

func parseBoundedInt(raw string, fallback, minValue, maxValue int) (int, error) {
	if raw == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < minValue || value > maxValue {
		return 0, fmt.Errorf("整数超出范围：%s", raw)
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
