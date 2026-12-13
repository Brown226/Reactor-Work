package reactorresourcepack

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

type publicPack struct {
	Version      string  `json:"version"`
	Platform     string  `json:"platform"`
	Component    string  `json:"component"`
	DisplayName  *string `json:"displayName"`
	Description  *string `json:"description"`
	Notes        *string `json:"notes"`
	FileName     *string `json:"fileName"`
	SizeBytes    *int64  `json:"sizeBytes"`
	SHA256       *string `json:"sha256"`
	PublishedAt  *string `json:"publishedAt"`
	DownloadPath *string `json:"downloadPath"`
}

func serializePublicPack(value *resourcePack) publicPack {
	return publicPack{
		Version:      value.Version,
		Platform:     value.Platform,
		Component:    value.Component,
		DisplayName:  value.DisplayName,
		Description:  value.Description,
		Notes:        value.Notes,
		FileName:     value.FileName,
		SizeBytes:    value.SizeBytes,
		SHA256:       value.SHA256Hex,
		PublishedAt:  formatOptionalPackTime(value.PublishedAt),
		DownloadPath: packDownloadPath(value.StoredName),
	}
}

func (s *Service) publicListPacks(w http.ResponseWriter, r *http.Request) {
	platform, ok := normalizePackPlatform(r.URL.Query().Get("platform"))
	if !ok {
		resource.Fail(r.Context(), w, badRequest("invalid_platform", "缺少或非法的 platform 参数"))
		return
	}
	if !s.ready(w, r) {
		return
	}
	items, err := s.store.ListPublishedByPlatform(r.Context(), platform)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	packs := make([]publicPack, 0, len(items))
	for _, item := range items {
		packs = append(packs, serializePublicPack(item))
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"packs": packs})
}

func (s *Service) publicArtifact(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	if !safeStoredName(name) {
		resource.Fail(r.Context(), w, errPackFileMissing)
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
		resource.Fail(r.Context(), w, errPackFileMissing)
		return
	}
	filePath, err := s.artifactPath(name)
	if err != nil {
		resource.Fail(r.Context(), w, errPackFileMissing)
		return
	}
	file, err := os.Open(filePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			resource.Fail(r.Context(), w, errPackFileMissing)
			return
		}
		resource.Fail(r.Context(), w, &resource.Error{
			Status:  http.StatusInternalServerError,
			Code:    "resource_pack_file_unavailable",
			Message: "资源包文件无法读取",
			Cause:   err,
		})
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || info.IsDir() {
		resource.Fail(r.Context(), w, errPackFileMissing)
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

	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if value.SHA256Hex != nil && strings.TrimSpace(*value.SHA256Hex) != "" {
		w.Header().Set("X-Checksum-Sha256", *value.SHA256Hex)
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
	_, _ = io.CopyN(w, file, length)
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
