package reactorupdates

import (
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

type publicRelease struct {
	Platform       string  `json:"platform"`
	Channel        string  `json:"channel"`
	Version        string  `json:"version"`
	ReleaseName    *string `json:"releaseName"`
	ReleaseNotesZh *string `json:"releaseNotesZh"`
	ReleaseNotesEn *string `json:"releaseNotesEn"`
	FileName       *string `json:"fileName"`
	SizeBytes      *int64  `json:"sizeBytes"`
	PublishedAt    *string `json:"publishedAt"`
	DownloadPath   *string `json:"downloadPath"`
}

func serializePublicRelease(value *release) publicRelease {
	return publicRelease{
		Platform:       value.Platform,
		Channel:        value.Channel,
		Version:        value.Version,
		ReleaseName:    value.ReleaseName,
		ReleaseNotesZh: value.ReleaseNotesZh,
		ReleaseNotesEn: value.ReleaseNotesEn,
		FileName:       value.FileName,
		SizeBytes:      value.SizeBytes,
		PublishedAt:    formatOptionalReleaseTime(value.PublishedAt),
		DownloadPath:   downloadPath(value.StoredName),
	}
}

func (s *Service) publicManifest(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	platform, ok := normalizeReleasePlatform(query.Get("platform"))
	if !ok {
		resource.Fail(r.Context(), w, badRequest("invalid_platform", "缺少或非法的 platform 参数"))
		return
	}
	channelRaw := strings.TrimSpace(query.Get("channel"))
	if channelRaw == "" {
		channelRaw = strings.TrimSpace(r.Header.Get("X-Release-Channel"))
	}
	channel, ok := parseReleaseChannel(channelRaw)
	if !ok {
		resource.Fail(r.Context(), w, badRequest("invalid_channel", "缺少或非法的 channel 参数"))
		return
	}
	deviceMID := strings.TrimSpace(query.Get("device_mid"))
	if deviceMID == "" {
		deviceMID = strings.TrimSpace(r.Header.Get("X-Device-Mid"))
	}
	if !s.ready(w, r) {
		return
	}
	value, err := s.store.FindPublished(r.Context(), platform, channel)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if value == nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status:  http.StatusNotFound,
			Code:    "release_not_found",
			Message: fmt.Sprintf("该平台/通道暂无已发布的更新：%s / %s", platform, channel),
		})
		return
	}
	if !isDeviceInRollout(deviceMID, value) {
		resource.Fail(r.Context(), w, &resource.Error{
			Status:  http.StatusNotFound,
			Code:    "release_not_in_rollout",
			Message: fmt.Sprintf("该设备当前不在灰度范围内：%s", value.Version),
		})
		return
	}
	manifest, err := buildElectronManifest(value)
	if err != nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status:  http.StatusInternalServerError,
			Code:    "invalid_release_manifest",
			Message: "发布记录缺少生成 manifest 所需的数据",
			Cause:   err,
		})
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	resource.JSON(r.Context(), w, http.StatusOK, manifest)
}

func (s *Service) publicArtifact(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	if !safeStoredName(name) {
		resource.Fail(r.Context(), w, errArtifactNotFound)
		return
	}
	if !s.ready(w, r) {
		return
	}
	value, err := s.store.FindByStoredName(r.Context(), name)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if value == nil || value.StoredName == nil || *value.StoredName != name {
		resource.Fail(r.Context(), w, errArtifactNotFound)
		return
	}
	filePath, err := s.artifactPath(name)
	if err != nil {
		resource.Fail(r.Context(), w, errArtifactNotFound)
		return
	}
	file, err := os.Open(filePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			resource.Fail(r.Context(), w, errArtifactFileMissing)
			return
		}
		resource.Fail(r.Context(), w, &resource.Error{
			Status:  http.StatusInternalServerError,
			Code:    "release_artifact_unavailable",
			Message: "产物文件无法读取",
			Cause:   err,
		})
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || info.IsDir() {
		resource.Fail(r.Context(), w, errArtifactFileMissing)
		return
	}
	total := info.Size()
	selected, err := parseSingleRange(r.Header.Get("Range"), total)
	if err != nil {
		w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", total))
		resource.Fail(r.Context(), w, &resource.Error{
			Status:  http.StatusRequestedRangeNotSatisfiable,
			Code:    "invalid_range",
			Message: "Range 仅支持单个有效字节区间",
		})
		return
	}

	contentType := "application/octet-stream"
	if value.ContentType != nil {
		if parsed, _, err := mime.ParseMediaType(*value.ContentType); err == nil && parsed != "" {
			contentType = parsed
		}
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if value.SHA512Base64 != nil && strings.TrimSpace(*value.SHA512Base64) != "" {
		w.Header().Set("X-Checksum-Sha512", *value.SHA512Base64)
	}
	if value.FileName != nil && strings.TrimSpace(*value.FileName) != "" {
		if disposition := mime.FormatMediaType("attachment", map[string]string{"filename": *value.FileName}); disposition != "" {
			w.Header().Set("Content-Disposition", disposition)
		}
	}
	status := http.StatusOK
	if selected.partial {
		status = http.StatusPartialContent
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", selected.start, selected.end, total))
	}
	length := selected.length()
	w.Header().Set("Content-Length", strconv.FormatInt(length, 10))
	w.WriteHeader(status)
	if length == 0 {
		return
	}
	if _, err := io.CopyN(w, file, length); err != nil && r.Context().Err() == nil {
		return
	}
}

func (s *Service) publicPublished(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	items, err := s.store.ListLatestPublished(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	releases := make([]publicRelease, 0, len(items))
	for _, item := range items {
		releases = append(releases, serializePublicRelease(item))
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"releases": releases})
}

func (s *Service) publicChangelog(w http.ResponseWriter, r *http.Request) {
	limit, err := parseBoundedInt(strings.TrimSpace(r.URL.Query().Get("limit")), 50, 1, 200)
	if err != nil {
		resource.Fail(r.Context(), w, badRequest("invalid_limit", "limit 需在 1 到 200 之间"))
		return
	}
	if !s.ready(w, r) {
		return
	}
	items, err := s.store.ListPublishedChangelog(r.Context(), limit)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	releases := make([]map[string]any, 0, len(items))
	for _, item := range items {
		if strings.TrimSpace(derefString(item.ReleaseNotesZh)) == "" &&
			strings.TrimSpace(derefString(item.ReleaseNotesEn)) == "" {
			continue
		}
		releases = append(releases, map[string]any{
			"version":        item.Version,
			"channel":        item.Channel,
			"releaseName":    item.ReleaseName,
			"releaseNotesZh": item.ReleaseNotesZh,
			"releaseNotesEn": item.ReleaseNotesEn,
			"publishedAt":    formatOptionalReleaseTime(item.PublishedAt),
		})
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"releases": releases})
}

type byteRange struct {
	start   int64
	end     int64
	partial bool
}

func (r byteRange) length() int64 {
	if r.end < r.start {
		return 0
	}
	return r.end - r.start + 1
}

func parseSingleRange(raw string, size int64) (byteRange, error) {
	full := byteRange{start: 0, end: size - 1}
	value := strings.TrimSpace(raw)
	if value == "" {
		return full, nil
	}
	if !strings.HasPrefix(strings.ToLower(value), "bytes=") {
		return byteRange{}, errors.New("range unit invalid")
	}
	spec := strings.TrimSpace(value[len("bytes="):])
	if spec == "" || strings.Contains(spec, ",") {
		return byteRange{}, errors.New("only one range is supported")
	}
	startRaw, endRaw, ok := strings.Cut(spec, "-")
	if !ok || size <= 0 {
		return byteRange{}, errors.New("range invalid")
	}
	if startRaw == "" {
		suffix, err := strconv.ParseInt(strings.TrimSpace(endRaw), 10, 64)
		if err != nil || suffix <= 0 {
			return byteRange{}, errors.New("suffix range invalid")
		}
		start := size - suffix
		if start < 0 {
			start = 0
		}
		return byteRange{start: start, end: size - 1, partial: true}, nil
	}
	start, err := strconv.ParseInt(strings.TrimSpace(startRaw), 10, 64)
	if err != nil || start < 0 || start >= size {
		return byteRange{}, errors.New("range start invalid")
	}
	end := size - 1
	if strings.TrimSpace(endRaw) != "" {
		end, err = strconv.ParseInt(strings.TrimSpace(endRaw), 10, 64)
		if err != nil || end < start {
			return byteRange{}, errors.New("range end invalid")
		}
		if end >= size {
			end = size - 1
		}
	}
	return byteRange{start: start, end: end, partial: true}, nil
}
