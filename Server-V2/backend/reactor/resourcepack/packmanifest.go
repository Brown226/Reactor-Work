package reactorresourcepack

import (
	"archive/zip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path"
	"regexp"
	"strings"
)

// 资源包根目录下的可选清单文件。
//
// 为什么需要它：服务端与客户端过去只校验「ZIP 能解开 + sha256 对得上」，因此
// 传错包（例如把只含 office-engines 的包登记成 LibreOffice 版本）也会显示安装成功，
// 直到用户真的去做格式转换才发现缺引擎。清单把「这个包是什么、应该包含哪些文件」
// 写进包内，客户端安装后可自证，管理端上传时也能立刻认出包的身份。
//
// 兼容策略：没有 pack.json 的包按旧逻辑接受（历史包不强制重打）。
const (
	packManifestFileName = "pack.json"
	packManifestMaxBytes = 64 << 10
	packManifestSchema   = 1
)

var packManifestComponentPattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,63}$`)

type packManifest struct {
	SchemaVersion int      `json:"schemaVersion"`
	Component     string   `json:"component"`
	DisplayName   string   `json:"displayName"`
	Description   string   `json:"description"`
	Version       string   `json:"version"`
	Platform      string   `json:"platform"`
	RequiredPaths []string `json:"requiredPaths"`
}

var (
	errPackManifestInvalid  = errors.New("pack manifest invalid")
	errPackManifestTooLarge = errors.New("pack manifest too large")
)

// readPackManifest 读取 ZIP 根目录的 pack.json；返回 (nil, nil) 表示包内没有清单。
func readPackManifest(filePath string) (*packManifest, error) {
	reader, err := zip.OpenReader(filePath)
	if err != nil {
		return nil, errPackManifestInvalid
	}
	defer reader.Close()

	for _, entry := range reader.File {
		// 只认根目录的 pack.json：`./pack.json` 视同根目录，子目录里的同名文件忽略。
		name := path.Clean("/" + strings.TrimPrefix(entry.Name, "./"))
		if name != "/"+packManifestFileName {
			continue
		}
		if entry.FileInfo().IsDir() {
			continue
		}
		if entry.UncompressedSize64 > packManifestMaxBytes {
			return nil, errPackManifestTooLarge
		}
		handle, err := entry.Open()
		if err != nil {
			return nil, errPackManifestInvalid
		}
		// 即使中央目录声明很小，也按上限截断读取，避免解压炸弹。
		raw, readErr := io.ReadAll(io.LimitReader(handle, packManifestMaxBytes+1))
		_ = handle.Close()
		if readErr != nil {
			return nil, errPackManifestInvalid
		}
		if len(raw) > packManifestMaxBytes {
			return nil, errPackManifestTooLarge
		}
		var manifest packManifest
		if err := json.Unmarshal(raw, &manifest); err != nil {
			return nil, fmt.Errorf("%w: %v", errPackManifestInvalid, err)
		}
		if err := manifest.validate(); err != nil {
			return nil, err
		}
		return &manifest, nil
	}
	return nil, nil
}

func optionalManifestText(value string) *string {
	text := strings.TrimSpace(value)
	if text == "" {
		return nil
	}
	return &text
}

func (m *packManifest) validate() error {	if m.SchemaVersion != packManifestSchema {
		return fmt.Errorf("%w: schemaVersion 必须为 %d", errPackManifestInvalid, packManifestSchema)
	}
	if !packManifestComponentPattern.MatchString(strings.TrimSpace(m.Component)) {
		return fmt.Errorf("%w: component 非法（%q）", errPackManifestInvalid, m.Component)
	}
	if strings.TrimSpace(m.Version) == "" || len(m.Version) > 160 {
		return fmt.Errorf("%w: version 缺失或过长", errPackManifestInvalid)
	}
	if _, ok := normalizePackPlatform(m.Platform); !ok {
		return fmt.Errorf("%w: platform 非法（%q）", errPackManifestInvalid, m.Platform)
	}
	if len(m.RequiredPaths) == 0 {
		return fmt.Errorf("%w: requiredPaths 不能为空", errPackManifestInvalid)
	}
	for _, entry := range m.RequiredPaths {
		cleaned := strings.TrimSpace(entry)
		if cleaned == "" || strings.HasPrefix(cleaned, "/") || strings.Contains(cleaned, "..") {
			return fmt.Errorf("%w: requiredPaths 含非法条目（%q）", errPackManifestInvalid, entry)
		}
	}
	return nil
}
