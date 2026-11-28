package reactorupdates

import (
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	channelStable  = "stable"
	channelPreview = "preview"

	electronFilePrefix = "/api/v1/releases/electron/files/"
)

type release struct {
	ID             int64
	Platform       string
	Channel        string
	Version        string
	ReleaseName    *string
	ReleaseNotesZh *string
	ReleaseNotesEn *string
	RolloutPercent int
	Published      bool
	PublishedAt    *time.Time
	PublishedBy    *string
	FileName       *string
	StoredName     *string
	SizeBytes      *int64
	SHA512Base64   *string
	ContentType    *string
	CreatedBy      *string
	CreatedAt      time.Time
	UpdatedAt      time.Time
}

func (r *release) hasArtifact() bool {
	return r != nil &&
		r.StoredName != nil && strings.TrimSpace(*r.StoredName) != "" &&
		r.SHA512Base64 != nil && strings.TrimSpace(*r.SHA512Base64) != "" &&
		r.SizeBytes != nil && *r.SizeBytes > 0
}

func normalizeReleasePlatform(raw string) (string, bool) {
	value := strings.ToLower(strings.TrimSpace(raw))
	osName, arch, ok := strings.Cut(value, "-")
	if !ok || arch == "" || strings.Contains(arch, "-") {
		return "", false
	}
	switch osName {
	case "windows", "darwin", "linux":
	default:
		return "", false
	}
	normalizedArch, ok := normalizeReleaseArch(arch)
	if !ok {
		return "", false
	}
	return osName + "-" + normalizedArch, true
}

func normalizeReleaseArch(raw string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "x86_64", "x64":
		return "x64", true
	case "aarch64", "arm64":
		return "arm64", true
	case "x86", "ia32":
		return "ia32", true
	default:
		return "", false
	}
}

func parseReleaseChannel(raw string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "1", channelStable:
		return channelStable, true
	case "3", channelPreview:
		return channelPreview, true
	default:
		return "", false
	}
}

// isDeviceInRollout 与旧服务端保持同一分桶口径：sha256(device_mid:release_id)
// 前四个字节按大端取模。同一设备对同一发布始终得到相同结果。
func isDeviceInRollout(deviceMID string, value *release) bool {
	if value == nil {
		return false
	}
	percent := value.RolloutPercent
	if percent >= 100 {
		return true
	}
	if percent <= 0 {
		return false
	}
	mid := strings.TrimSpace(deviceMID)
	if mid == "" {
		return true
	}
	digest := sha256.Sum256([]byte(mid + ":" + strconv.FormatInt(value.ID, 10)))
	return binary.BigEndian.Uint32(digest[:4])%100 < uint32(percent)
}

type electronManifest struct {
	Version              string                          `json:"version"`
	ReleaseName          string                          `json:"releaseName"`
	ReleaseDate          string                          `json:"releaseDate"`
	ReleaseNotes         string                          `json:"releaseNotes"`
	ReleaseNotesByLocale map[string]electronManifestNote `json:"releaseNotesByLocale"`
	Files                []electronManifestFile          `json:"files"`
}

type electronManifestNote struct {
	Version  string `json:"version"`
	Markdown string `json:"markdown"`
}

type electronManifestFile struct {
	URL    string `json:"url"`
	SHA512 string `json:"sha512"`
	Size   int64  `json:"size"`
}

var errReleaseArtifactMissing = errors.New("发布记录缺少产物")

func buildElectronManifest(value *release) (electronManifest, error) {
	if !value.hasArtifact() {
		return electronManifest{}, errReleaseArtifactMissing
	}
	notesByLocale := make(map[string]electronManifestNote)
	notesZh := strings.TrimSpace(derefString(value.ReleaseNotesZh))
	notesEn := strings.TrimSpace(derefString(value.ReleaseNotesEn))
	if notesZh != "" {
		notesByLocale["zh-CN"] = electronManifestNote{Version: value.Version, Markdown: notesZh}
	}
	if notesEn != "" {
		notesByLocale["en-US"] = electronManifestNote{Version: value.Version, Markdown: notesEn}
	}
	fallbackNotes := notesZh
	if fallbackNotes == "" {
		fallbackNotes = notesEn
	}
	if fallbackNotes == "" {
		fallbackNotes = value.Version
	}
	releaseName := strings.TrimSpace(derefString(value.ReleaseName))
	if releaseName == "" {
		releaseName = "Reactor " + value.Version
	}
	publishedAt := value.PublishedAt
	if publishedAt == nil {
		timestamp := value.CreatedAt
		publishedAt = &timestamp
	}
	size := int64(0)
	if value.SizeBytes != nil {
		size = *value.SizeBytes
	}
	return electronManifest{
		Version:              value.Version,
		ReleaseName:          releaseName,
		ReleaseDate:          formatReleaseTime(*publishedAt),
		ReleaseNotes:         fallbackNotes,
		ReleaseNotesByLocale: notesByLocale,
		Files: []electronManifestFile{{
			URL:    electronFilePrefix + url.PathEscape(derefString(value.StoredName)),
			SHA512: derefString(value.SHA512Base64),
			Size:   size,
		}},
	}, nil
}

func formatReleaseTime(value time.Time) string {
	return value.UTC().Format("2006-01-02T15:04:05.000Z")
}

func formatOptionalReleaseTime(value *time.Time) *string {
	if value == nil {
		return nil
	}
	formatted := formatReleaseTime(*value)
	return &formatted
}

func derefString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}
