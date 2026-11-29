package reactorpluginmarket

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
	"testing"
)

// buildZip 构造测试用 ZIP。files 的 key 是包内相对路径。
func buildZip(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	writer := zip.NewWriter(&buf)
	// 用有序切片保证输出稳定，避免 map 遍历顺序影响断言。
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	for i := 0; i < len(names); i++ {
		for j := i + 1; j < len(names); j++ {
			if names[j] < names[i] {
				names[i], names[j] = names[j], names[i]
			}
		}
	}
	for _, name := range names {
		header := &zip.FileHeader{Name: name, Method: zip.Deflate}
		header.SetMode(0o644)
		w, err := writer.CreateHeader(header)
		if err != nil {
			t.Fatalf("写入 zip 条目 %s 失败: %v", name, err)
		}
		if _, err := w.Write([]byte(files[name])); err != nil {
			t.Fatalf("写入 zip 内容 %s 失败: %v", name, err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("关闭 zip 失败: %v", err)
	}
	return buf.Bytes()
}

const validManifest = `{
  "name": "demo-plugin",
  "version": "1.2.3",
  "description": "演示插件",
  "author": {"name": "Reactor"},
  "homepage": "https://example.com/demo",
  "keywords": ["demo", " demo ", ""]
}`

func TestParseAcceptsTopLevelManifest(t *testing.T) {
	data := buildZip(t, map[string]string{
		".zcode-plugin/plugin.json": validManifest,
		"commands/run.md":           "# run\n",
	})
	pkg, err := Parse(data)
	if err != nil {
		t.Fatalf("解析失败: %v", err)
	}
	if pkg.Name != "demo-plugin" || pkg.Version != "1.2.3" {
		t.Fatalf("元数据不符: %+v", pkg)
	}
	if pkg.Author != "Reactor" {
		t.Fatalf("author 解析失败: %q", pkg.Author)
	}
	// keywords 去空白、去重、去空串。
	if len(pkg.Keywords) != 1 || pkg.Keywords[0] != "demo" {
		t.Fatalf("keywords 归一化不符: %v", pkg.Keywords)
	}
	sum := sha256.Sum256(data)
	if pkg.SHA256 != hex.EncodeToString(sum[:]) {
		t.Fatalf("sha256 不符")
	}
	if pkg.FileCount != 2 {
		t.Fatalf("文件数不符: %d", pkg.FileCount)
	}
}

func TestParseAcceptsWrappedRootDirectory(t *testing.T) {
	// 客户端 stripRoot 默认开启：单顶层目录的包必须能被服务端接受，
	// 否则发布者打的标准 GitHub release 包会被拒。
	data := buildZip(t, map[string]string{
		"demo-plugin-1.2.3/.zcode-plugin/plugin.json": validManifest,
		"demo-plugin-1.2.3/README.md":                 "# demo\n",
	})
	pkg, err := Parse(data)
	if err != nil {
		t.Fatalf("单顶层目录的包应被接受: %v", err)
	}
	if pkg.ManifestDir != "demo-plugin-1.2.3/.zcode-plugin" {
		t.Fatalf("清单目录记录不符: %q", pkg.ManifestDir)
	}
}

func TestParseAcceptsClaudeManifestDir(t *testing.T) {
	data := buildZip(t, map[string]string{".claude-plugin/plugin.json": validManifest})
	if _, err := Parse(data); err != nil {
		t.Fatalf("应接受 .claude-plugin 清单: %v", err)
	}
}

func TestParseDefaultsMissingVersion(t *testing.T) {
	// 客户端把缺失版本当 0.0.0；服务端必须同口径，否则两边算出不同缓存目录。
	data := buildZip(t, map[string]string{
		".zcode-plugin/plugin.json": `{"name":"no-version"}`,
	})
	pkg, err := Parse(data)
	if err != nil {
		t.Fatalf("解析失败: %v", err)
	}
	if pkg.Version != "0.0.0" {
		t.Fatalf("缺省版本应为 0.0.0，实际 %q", pkg.Version)
	}
}

func TestParseRejectsMissingManifest(t *testing.T) {
	data := buildZip(t, map[string]string{"README.md": "# 没有清单\n"})
	if _, err := Parse(data); err == nil {
		t.Fatal("缺少 plugin.json 应被拒绝")
	} else if !strings.Contains(err.Error(), ".zcode-plugin/plugin.json") {
		t.Fatalf("错误信息应指明缺失的清单路径: %v", err)
	}
}

func TestParseRejectsUnsafePaths(t *testing.T) {
	cases := map[string]string{
		"路径穿越":      "../escape.txt",
		"绝对路径":      "/etc/passwd",
		"反斜杠":       `dir\file.txt`,
		"Windows盘符": `C:/file.txt`,
	}
	for name, unsafePath := range cases {
		t.Run(name, func(t *testing.T) {
			data := buildZip(t, map[string]string{
				".zcode-plugin/plugin.json": validManifest,
				unsafePath:                  "x",
			})
			if _, err := Parse(data); err == nil {
				t.Fatalf("不安全路径 %q 应被拒绝", unsafePath)
			}
		})
	}
}

func TestParseRejectsInvalidPluginName(t *testing.T) {
	cases := []string{
		`{"name":"Demo-Plugin"}`,                       // 大写
		`{"name":"-leading"}`,                          // 以连字符开头
		`{"name":""}`,                                  // 空
		`{"name":"has space"}`,                         // 空格
		`{"name":"中文名"}`,                               // 非 ASCII
		`{"name":"a` + strings.Repeat("b", 200) + `"}`, // 超长
	}
	for _, manifest := range cases {
		data := buildZip(t, map[string]string{".zcode-plugin/plugin.json": manifest})
		if _, err := Parse(data); err == nil {
			t.Fatalf("非法插件名应被拒绝: %s", manifest)
		}
	}
}

func TestParseRejectsMalformedJSON(t *testing.T) {
	data := buildZip(t, map[string]string{".zcode-plugin/plugin.json": "{not json"})
	if _, err := Parse(data); err == nil {
		t.Fatal("非法 JSON 应被拒绝")
	}
}

func TestParseRejectsEmptyArchive(t *testing.T) {
	if _, err := Parse(nil); err == nil {
		t.Fatal("空包应被拒绝")
	}
	if _, err := Parse([]byte("not a zip")); err == nil {
		t.Fatal("非 ZIP 应被拒绝")
	}
}

func TestParseNormalizesStringAuthor(t *testing.T) {
	data := buildZip(t, map[string]string{
		".zcode-plugin/plugin.json": `{"name":"demo","author":"  某团队  "}`,
	})
	pkg, err := Parse(data)
	if err != nil {
		t.Fatalf("解析失败: %v", err)
	}
	if pkg.Author != "某团队" {
		t.Fatalf("字符串 author 应被裁剪: %q", pkg.Author)
	}
}

// TestMarketplaceEntryContract 钉住下发给客户端的 JSON 形状。
//
// 客户端用 parseEntryStoreListing 从条目顶层读 displayName/icon/category/author，
// 用 source.type 区分 zip 与 git。任何一处改名都会让插件在商店里静默消失，
// 所以这里逐字段断言。
func TestMarketplaceEntryContract(t *testing.T) {
	value := &plugin{
		ID:   "11111111-2222-3333-4444-555555555555",
		Name: "demo-plugin", Version: "1.2.3", Description: "演示插件",
		DisplayName: "演示插件", Category: "开发工具", Author: "Reactor",
		IconS3Key: "plugins/demo/icons/x.png", IconContentType: "image/png",
		Keywords: []string{"demo"}, Revision: 7,
		PackageSHA256: strings.Repeat("a", 64),
	}
	service := &Service{publicURL: "https://intranet.example"}
	entry := marketplacePluginEntry{
		Name: value.Name, Version: value.Version, Description: value.Description,
		DisplayName: value.DisplayName, Category: value.Category, Author: value.Author,
		Icon: iconURLFor(service.publicURL, value), Keywords: value.Keywords,
		Source: marketplaceSource{Source: "url", Type: "zip", URL: service.pluginPackageURL(value), SHA256: value.PackageSHA256},
	}
	manifest := marketplaceManifest{Name: marketplaceID, Description: marketplaceDescription, Plugins: []marketplacePluginEntry{entry}}
	raw, err := json.Marshal(manifest)
	if err != nil {
		t.Fatalf("序列化失败: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("反序列化失败: %v", err)
	}
	if decoded["name"] != marketplaceID {
		t.Fatalf("市场名不符: %v", decoded["name"])
	}
	plugins := decoded["plugins"].([]any)
	if len(plugins) != 1 {
		t.Fatalf("插件数量不符: %d", len(plugins))
	}
	item := plugins[0].(map[string]any)
	for _, key := range []string{"name", "version", "description", "displayName", "category", "author", "icon", "keywords", "source"} {
		if _, ok := item[key]; !ok {
			t.Fatalf("条目缺少客户端必需字段 %q", key)
		}
	}
	source := item["source"].(map[string]any)
	if source["source"] != "url" || source["type"] != "zip" {
		t.Fatalf("source 必须显式为 url+zip: %v", source)
	}
	url, _ := source["url"].(string)
	wantURL := "https://intranet.example/api/v1/plugin-marketplace/plugins/demo-plugin/1.2.3/plugin.zip"
	if url != wantURL {
		t.Fatalf("下载地址不符:\n got %q\nwant %q", url, wantURL)
	}
	sha, _ := source["sha256"].(string)
	if len(sha) != 64 {
		t.Fatalf("sha256 必须是 64 位 hex: %q", sha)
	}
}

// TestMarketplaceIDIsClientSafe 钉住市场 id 满足客户端命名与保留 id 规则。
func TestMarketplaceIDIsClientSafe(t *testing.T) {
	clientPattern := regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,127}$`)
	if !clientPattern.MatchString(marketplaceID) {
		t.Fatalf("市场 id %q 不满足客户端命名规则", marketplaceID)
	}
	// 客户端 addMarketplace 的保留 id 守卫会拒绝冒用官方 id。
	for _, reserved := range []string{"zcode-plugins-official", "claude-plugins-official"} {
		if marketplaceID == reserved {
			t.Fatalf("市场 id 不得占用客户端保留 id: %s", reserved)
		}
	}
}

func TestPluginPackageURLRejectsAmbiguousVersion(t *testing.T) {
	// 版本里出现 '?' 或 '#' 会让 URL 把后半段解析成 query / fragment，
	// 必须转义，否则下载地址会指向错误路径。
	value := &plugin{Name: "demo", Version: "1.0.0?x=1#frag"}
	service := &Service{publicURL: "https://intranet.example"}
	got := service.pluginPackageURL(value)
	parsed, err := url.Parse(got)
	if err != nil {
		t.Fatalf("地址应可解析: %v", err)
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" {
		t.Fatalf("转义后不应残留 query/fragment: %q", got)
	}
	if !strings.HasSuffix(parsed.Path, "/plugin.zip") {
		t.Fatalf("路径应以 /plugin.zip 结尾: %q", parsed.Path)
	}
}
