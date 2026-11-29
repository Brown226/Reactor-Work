// Package reactorpluginmarket 提供 Reactor 服务端托管的插件市场。
//
// 背景：客户端插件源默认硬编码官方 CDN，内网部署不可达。客户端「添加插件市场」
// 接受任意市场 JSON 地址，插件条目支持 {source:"url", type:"zip", url, sha256}
// 私有分发。本模块负责：管理员上传插件 ZIP → 落对象存储 → 对外托管
// marketplace.json 与插件 ZIP 下载。
//
// 状态所有权：
//   - plugin_marketplace 只由本模块的管理面维护；
//   - 客户端安装态（installed_plugins.json / enabledPlugins）完全归客户端，
//     服务端不持有每用户安装状态。
package reactorpluginmarket

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"path"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	// MaxPackage 与 internal/skill 的包上限保持一致，避免同一套上传链路出现两套限额。
	MaxPackage = 200 << 20
	// MaxExpanded 限制解包总量，防止 zip bomb。
	MaxExpanded = 512 << 20
	// MaxManifest 是 plugin.json 的体积上限：清单只是元数据。
	MaxManifest = 1 << 20
)

// PluginNamePattern 与客户端 PLUGIN_NAME_PATTERN 完全一致
// （apps/zcode-cli/packages/adapters/src/plugins/manifest.ts:9）。
// 不一致会让服务端放行、客户端拒绝，所以这里复制常量并在测试里钉住。
var PluginNamePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,127}$`)

// manifestDirs 是客户端认可的插件清单目录，按优先级排列
// （apps/zcode-cli/packages/adapters/src/plugins/zip-source.ts:352 hasPluginManifest）。
var manifestDirs = []string{".zcode-plugin", ".claude-plugin", ".codex-plugin"}

// Package 是解析后的插件包：元数据来自包内 plugin.json，字节原样保留供分发。
type Package struct {
	Name        string
	Version     string
	Description string
	Author      string
	Homepage    string
	Keywords    []string
	SHA256      string
	Bytes       []byte
	FileCount   int
	// ManifestDir 记录清单实际所在目录，便于诊断。
	ManifestDir string
}

// pluginManifest 只取分发需要的字段；其余键原样忽略（客户端自己解析完整清单）。
type pluginManifest struct {
	Name        string          `json:"name"`
	Version     string          `json:"version"`
	Description string          `json:"description"`
	Author      json.RawMessage `json:"author"`
	Homepage    string          `json:"homepage"`
	Keywords    []string        `json:"keywords"`
}

// Parse 解析并校验插件 ZIP。
//
// 校验顺序刻意与客户端一致：先路径安全，再大小，最后清单。
// 客户端拒绝的东西服务端也必须拒绝，否则会出现"能上传、装不上"。
func Parse(b []byte) (Package, error) {
	p := Package{Bytes: b}
	if len(b) == 0 {
		return p, fmt.Errorf("插件包为空")
	}
	if len(b) > MaxPackage {
		return p, fmt.Errorf("插件包超过 %d MiB", MaxPackage>>20)
	}
	r, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		return p, fmt.Errorf("无效 ZIP")
	}
	files := map[string][]byte{}
	total := 0
	for _, f := range r.File {
		name := strings.TrimSuffix(f.Name, "/")
		if name == "" {
			continue
		}
		// 与 internal/skill/package.go 同一套路径安全规则：拒绝绝对路径、
		// 反斜杠、盘符、NUL、路径穿越与非普通文件（符号链接/设备等）。
		if strings.ContainsAny(name, "\\\x00:") || path.IsAbs(name) || path.Clean(name) != name ||
			name == ".." || strings.HasPrefix(name, "../") ||
			(!f.Mode().IsRegular() && !f.FileInfo().IsDir()) {
			return p, fmt.Errorf("插件包存在不安全路径或链接：%s", name)
		}
		if f.FileInfo().IsDir() {
			continue
		}
		if f.UncompressedSize64 > MaxExpanded {
			return p, fmt.Errorf("插件包解包大小超限")
		}
		rd, err := f.Open()
		if err != nil {
			return p, fmt.Errorf("插件包条目无法读取：%s", name)
		}
		data, readErr := io.ReadAll(io.LimitReader(rd, int64(MaxExpanded-total+1)))
		closeErr := rd.Close()
		if readErr != nil {
			return p, fmt.Errorf("插件包损坏：%s", name)
		}
		if closeErr != nil {
			return p, fmt.Errorf("插件包条目无法关闭：%s", name)
		}
		total += len(data)
		if total > MaxExpanded {
			return p, fmt.Errorf("插件包解包大小超限")
		}
		files[name] = data
	}
	if len(files) == 0 {
		return p, fmt.Errorf("插件包不包含任何文件")
	}

	manifestPath, manifestBytes := findManifest(files)
	if manifestPath == "" {
		return p, fmt.Errorf("插件包缺少 .zcode-plugin/plugin.json（或 .claude-plugin/.codex-plugin 同名清单）")
	}
	if len(manifestBytes) > MaxManifest {
		return p, fmt.Errorf("plugin.json 超过 %d KiB", MaxManifest>>10)
	}
	if !utf8.Valid(manifestBytes) {
		return p, fmt.Errorf("plugin.json 必须是 UTF-8 文本")
	}
	var manifest pluginManifest
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		return p, fmt.Errorf("plugin.json 格式无效：%v", err)
	}
	name := strings.TrimSpace(manifest.Name)
	if !PluginNamePattern.MatchString(name) {
		return p, fmt.Errorf("插件 name 必须匹配 %s（当前：%q）", PluginNamePattern.String(), name)
	}
	version := strings.TrimSpace(manifest.Version)
	if version == "" {
		// 客户端把缺失版本当作 0.0.0（manifest.ts DEFAULT_PLUGIN_VERSION），
		// 服务端跟随同一口径，否则同一份包两边算出不同缓存目录。
		version = "0.0.0"
	}
	if len(version) > 64 {
		return p, fmt.Errorf("插件 version 不能超过 64 个字符")
	}

	p.Name = name
	p.Version = version
	p.Description = strings.TrimSpace(manifest.Description)
	p.Author = normalizeAuthor(manifest.Author)
	p.Homepage = strings.TrimSpace(manifest.Homepage)
	p.Keywords = normalizeKeywords(manifest.Keywords)
	p.FileCount = len(files)
	p.ManifestDir = path.Dir(manifestPath)
	sum := sha256.Sum256(b)
	p.SHA256 = hex.EncodeToString(sum[:])
	return p, nil
}

// findManifest 按客户端优先级在任意深度查找插件清单。
//
// 客户端接受 zip 里有一层顶层目录（stripRoot 默认开启），因此清单可能位于
// `pkg-1.0.0/.zcode-plugin/plugin.json`。这里不做"唯一顶层目录"的严格判断：
// 客户端 stripRoot 只在恰好一个顶层目录时剥离，服务端接受更宽的范围不会造成
// 安装失败，只是把校验负担留给客户端。
func findManifest(files map[string][]byte) (string, []byte) {
	for _, dir := range manifestDirs {
		suffix := "/" + dir + "/plugin.json"
		best := ""
		for name := range files {
			if name != dir+"/plugin.json" && !strings.HasSuffix(name, suffix) {
				continue
			}
			// 取路径最短的候选：顶层清单优先于嵌套目录里的同名文件。
			if best == "" || len(name) < len(best) {
				best = name
			}
		}
		if best != "" {
			return best, files[best]
		}
	}
	return "", nil
}

// normalizeAuthor 兼容 manifest 里 author 的字符串与对象两种写法
// （客户端 normalizeAuthorValue 的同一口径）。
func normalizeAuthor(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var text string
	if err := json.Unmarshal(raw, &text); err == nil {
		return strings.TrimSpace(text)
	}
	var object struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(raw, &object); err == nil {
		return strings.TrimSpace(object.Name)
	}
	return ""
}

func normalizeKeywords(values []string) []string {
	result := make([]string, 0, len(values))
	seen := make(map[string]struct{}, len(values))
	for _, value := range values {
		text := strings.TrimSpace(value)
		if text == "" {
			continue
		}
		if _, ok := seen[text]; ok {
			continue
		}
		seen[text] = struct{}{}
		result = append(result, text)
		if len(result) >= 32 {
			break
		}
	}
	return result
}
