package reactorresourcepack

import (
	"strings"
	"time"
)

const packFilePrefix = "/api/v1/resource-packs/files/"

type resourcePack struct {
	ID          int64
	Version     string
	Platform    string
	Notes       *string
	FileName    *string
	StoredName  *string
	SizeBytes   *int64
	SHA256Hex   *string
	Published   bool
	PublishedAt *time.Time
	CreatedBy   *string
	CreatedAt   time.Time
	UpdatedAt   time.Time
	// 组件维度：一个平台可并存多个组件（docs / office / dwg）。历史数据为空串，
	// 表示「一个平台一个包」的旧语义。
	Component   string
	DisplayName *string
	Description *string
}

func (p *resourcePack) hasArtifact() bool {
	return p != nil &&
		p.StoredName != nil && strings.TrimSpace(*p.StoredName) != "" &&
		p.SHA256Hex != nil && strings.TrimSpace(*p.SHA256Hex) != "" &&
		p.SizeBytes != nil && *p.SizeBytes > 0
}

// normalizePackPlatform 与软件更新的平台口径一致：win/darwin/linux 与 x64/arm64/ia32 组合。
func normalizePackPlatform(raw string) (string, bool) {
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
	normalizedArch, ok := normalizePackArch(arch)
	if !ok {
		return "", false
	}
	return osName + "-" + normalizedArch, true
}

func normalizePackArch(raw string) (string, bool) {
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

func formatPackTime(value time.Time) string {
	return value.UTC().Format("2006-01-02T15:04:05.000Z")
}

func formatOptionalPackTime(value *time.Time) *string {
	if value == nil {
		return nil
	}
	formatted := formatPackTime(*value)
	return &formatted
}
