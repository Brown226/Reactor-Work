package reactorskillmarket

import (
	"strings"
	"testing"
)

// 最小 PNG 头：魔数 + IHDR 起始，足够让嗅探识别为 PNG。
var skillPNGHeader = []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")

func TestSniffSkillIconDetectsFormats(t *testing.T) {
	cases := []struct {
		name        string
		data        []byte
		contentType string
		extension   string
	}{
		{"PNG", append(append([]byte{}, skillPNGHeader...), make([]byte, 64)...), "image/png", "png"},
		{"JPEG", append([]byte{0xFF, 0xD8, 0xFF, 0xE0}, make([]byte, 32)...), "image/jpeg", "jpg"},
		{"WebP", append([]byte("RIFF\x00\x00\x00\x00WEBPVP8 "), make([]byte, 32)...), "image/webp", "webp"},
		{"SVG", []byte(`<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>`), "image/svg+xml", "svg"},
		{"带声明 SVG", []byte("<?xml version=\"1.0\"?>\n<svg></svg>"), "image/svg+xml", "svg"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			image, err := sniffSkillIcon(test.data)
			if err != nil {
				t.Fatalf("%s 应被接受: %v", test.name, err)
			}
			if image.contentType != test.contentType || image.extension != test.extension {
				t.Fatalf("%s 类型识别不符: %+v", test.name, image)
			}
		})
	}
}

func TestSniffSkillIconRejectsUnsupported(t *testing.T) {
	cases := map[string][]byte{
		"空文件":    {},
		"GIF":    []byte("GIF89a\x00\x00"),
		"纯文本":    []byte("not an image"),
		"HTML":   []byte("<html><body>x</body></html>"),
		"截断RIFF": []byte("RIFF\x00\x00\x00\x00NOPE"),
	}
	for name, data := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := sniffSkillIcon(data); err == nil {
				t.Fatalf("%s 应被拒绝", name)
			}
		})
	}
}

func TestSniffSkillIconRejectsOversize(t *testing.T) {
	data := append(append([]byte{}, skillPNGHeader...), make([]byte, maxSkillIconBytes)...)
	if _, err := sniffSkillIcon(data); err == nil {
		t.Fatal("超过上限的图标应被拒绝")
	}
}

func TestLooksLikeSkillSVGWindow(t *testing.T) {
	if looksLikeSkillSVG([]byte(strings.Repeat("x", 100))) {
		t.Fatal("普通文本不应被识别为 SVG")
	}
	// <svg 落在前 1 KiB 窗口之外不命中，避免把二进制里偶然出现的字符串当图片。
	comment := "<!-- " + strings.Repeat("a", 1100) + " -->"
	if looksLikeSkillSVG([]byte(comment + "<svg></svg>")) {
		t.Fatal("超出窗口范围的 <svg 不应命中")
	}
	if !looksLikeSkillSVG([]byte("<?xml version=\"1.0\"?><!-- x --><svg></svg>")) {
		t.Fatal("窗口内的 SVG 应被接受")
	}
}

// TestPublicSkillIconPathCarriesCacheVersion 钉住图标地址：带 ?v= 上传时刻，
// 换图后 URL 变化，浏览器与 CDN 不会复用旧图。
func TestPublicSkillIconPathCarriesCacheVersion(t *testing.T) {
	path := publicSkillIconPath("abc")
	if !strings.HasPrefix(path, "/api/v1/skill-market/icons/abc?v=") {
		t.Fatalf("图标地址缺少缓存版本: %q", path)
	}
	if strings.HasSuffix(path, "?v=") {
		t.Fatalf("缓存版本不能为空: %q", path)
	}
}

func TestAbsolutizeIcon(t *testing.T) {
	service := &Service{publicURL: "https://intranet.example"}
	relative := "/api/v1/skill-market/icons/abc?v=1"
	item := SkillItem{Curation: SkillCuration{Icon: &relative}}
	service.absolutizeIcon(&item)
	if got := *item.Curation.Icon; got != "https://intranet.example/api/v1/skill-market/icons/abc?v=1" {
		t.Fatalf("相对路径拼接不符: %q", got)
	}

	emoji := "📊"
	item = SkillItem{Curation: SkillCuration{Icon: &emoji}}
	service.absolutizeIcon(&item)
	if *item.Curation.Icon != emoji {
		t.Fatalf("emoji 不应被改写: %q", *item.Curation.Icon)
	}

	absolute := "https://cdn.example/icon.png"
	item = SkillItem{Curation: SkillCuration{Icon: &absolute}}
	service.absolutizeIcon(&item)
	if *item.Curation.Icon != absolute {
		t.Fatalf("绝对地址不应二次拼接: %q", *item.Curation.Icon)
	}

	// 未配置 PublicURL 时保持相对路径，由客户端按已登录服务端 origin 拼接。
	empty := &Service{}
	item = SkillItem{Curation: SkillCuration{Icon: &relative}}
	empty.absolutizeIcon(&item)
	if *item.Curation.Icon != relative {
		t.Fatalf("无 PublicURL 时应保持相对路径: %q", *item.Curation.Icon)
	}
}
