package reactorpluginmarket

import (
	"bytes"
	"strings"
	"testing"
)

// 最小 PNG 头：魔数 + IHDR 起始，足够让嗅探识别为 PNG。
var pngHeader = []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")

func TestSniffIconDetectsPNG(t *testing.T) {
	image, err := sniffIcon(append(append([]byte{}, pngHeader...), make([]byte, 64)...))
	if err != nil {
		t.Fatalf("PNG 应被接受: %v", err)
	}
	if image.ContentType != "image/png" || image.Extension != "png" {
		t.Fatalf("PNG 类型识别不符: %+v", image)
	}
}

func TestSniffIconDetectsJPEG(t *testing.T) {
	data := append([]byte{0xFF, 0xD8, 0xFF, 0xE0}, make([]byte, 32)...)
	image, err := sniffIcon(data)
	if err != nil {
		t.Fatalf("JPEG 应被接受: %v", err)
	}
	if image.ContentType != "image/jpeg" {
		t.Fatalf("JPEG 类型识别不符: %q", image.ContentType)
	}
}

func TestSniffIconDetectsWebP(t *testing.T) {
	data := append([]byte("RIFF\x00\x00\x00\x00WEBPVP8 "), make([]byte, 32)...)
	image, err := sniffIcon(data)
	if err != nil {
		t.Fatalf("WebP 应被接受: %v", err)
	}
	if image.ContentType != "image/webp" {
		t.Fatalf("WebP 类型识别不符: %q", image.ContentType)
	}
}

func TestSniffIconDetectsSVG(t *testing.T) {
	cases := []string{
		`<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>`,
		"<?xml version=\"1.0\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>",
		"  \n<SVG></SVG>",
	}
	for _, content := range cases {
		image, err := sniffIcon([]byte(content))
		if err != nil {
			t.Fatalf("SVG 应被接受: %q -> %v", content, err)
		}
		if image.ContentType != "image/svg+xml" {
			t.Fatalf("SVG 类型识别不符: %q", image.ContentType)
		}
	}
}

func TestSniffIconRejectsUnsupported(t *testing.T) {
	cases := map[string][]byte{
		"空文件":    {},
		"GIF":    []byte("GIF89a\x00\x00"),
		"纯文本":    []byte("not an image"),
		"HTML":   []byte("<html><body>x</body></html>"),
		"截断RIFF": []byte("RIFF\x00\x00\x00\x00NOPE"),
	}
	for name, data := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := sniffIcon(data); err == nil {
				t.Fatalf("%s 应被拒绝", name)
			}
		})
	}
}

func TestSniffIconRejectsOversize(t *testing.T) {
	// 超过上限必须拒绝，否则 1 MiB 的限制形同虚设。
	data := append(append([]byte{}, pngHeader...), make([]byte, MaxIconBytes)...)
	if _, err := sniffIcon(data); err == nil {
		t.Fatal("超过上限的图标应被拒绝")
	}
}

// TestIconURLFor 钉住图标地址的拼装规则。
//
// 地址必须在读路径按当前 PublicURL 现算：换域名或上 TLS 后所有图标立刻跟着变。
// 带 ?v=revision 保证换图后浏览器不复用旧缓存。
func TestIconURLFor(t *testing.T) {
	withoutIcon := &plugin{ID: "abc", Revision: 3}
	if got := iconURLFor("https://intranet.example", withoutIcon); got != "" {
		t.Fatalf("没有图标时应返回空串，实际 %q", got)
	}
	withIcon := &plugin{ID: "abc", Revision: 3, IconS3Key: "plugins/x/icons/y.png"}
	got := iconURLFor("https://intranet.example", withIcon)
	want := "https://intranet.example/api/v1/plugin-marketplace/icons/abc?v=3"
	if got != want {
		t.Fatalf("图标地址不符:\n got %q\nwant %q", got, want)
	}
	// 客户端只渲染 https:// 图标（trustedImageUrl.ts），地址必须以 https 开头。
	if !strings.HasPrefix(got, "https://") {
		t.Fatalf("图标地址必须是 https: %q", got)
	}
}

func TestDetectIconContentTypeFallsBack(t *testing.T) {
	// 老数据没记录类型时按内容嗅探，不能退化成 octet-stream。
	if got := detectIconContentType(pngHeader); got != "image/png" {
		t.Fatalf("PNG 嗅探失败: %q", got)
	}
	if got := detectIconContentType([]byte("garbage")); got == "" {
		t.Fatal("未知内容也应给出一个类型")
	}
}

func TestLooksLikeSVGDoesNotMatchArbitraryText(t *testing.T) {
	if looksLikeSVG(bytes.Repeat([]byte("x"), 100)) {
		t.Fatal("普通文本不应被识别为 SVG")
	}
	// <svg 出现在前 1 KiB 窗口之外不应命中：避免把大文件里偶然出现的字符串
	// 误判成 SVG（那样会把二进制当图片下发）。
	comment := "<!-- " + strings.Repeat("a", 1100) + " -->"
	if looksLikeSVG([]byte(comment + "<svg></svg>")) {
		t.Fatal("超出窗口范围的 <svg 不应命中")
	}
	// 窗口内的 XML 声明 + 注释仍然应该被接受。
	if !looksLikeSVG([]byte("<?xml version=\"1.0\"?><!-- x --><svg></svg>")) {
		t.Fatal("窗口内的 SVG 应被接受")
	}
}
