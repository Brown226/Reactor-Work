package reactorpluginmarket

import (
	"bytes"
	"fmt"
	"net/http"
)

const (
	// MaxIconBytes 限制图标体积。图标只在商店卡片和详情页显示，1 MiB 足够
	// 一张 512px 的 PNG；再大对客户端没有收益，只是浪费带宽。
	MaxIconBytes = 1 << 20
)

// iconImage 是校验通过的图标。
type iconImage struct {
	ContentType string
	Bytes       []byte
	// Extension 由真实类型推导，不采信上传文件名——扩展名可随意伪造。
	Extension string
}

// sniffIcon 按文件魔数识别图标类型。
//
// 只接受 PNG / JPEG / WebP / SVG：这四种是所有 Electron 渲染器都支持的格式。
// 拒绝 GIF（动图在卡片里会闪）与 ICO（尺寸不可控）。
// 不能用扩展名判断：客户端会按 Content-Type 渲染，类型错了就是一张破图。
func sniffIcon(data []byte) (iconImage, error) {
	if len(data) == 0 {
		return iconImage{}, fmt.Errorf("图标文件为空")
	}
	if len(data) > MaxIconBytes {
		return iconImage{}, fmt.Errorf("图标文件超过 %d KiB", MaxIconBytes>>10)
	}
	switch {
	case bytes.HasPrefix(data, []byte("\x89PNG\r\n\x1a\n")):
		return iconImage{ContentType: "image/png", Bytes: data, Extension: "png"}, nil
	case bytes.HasPrefix(data, []byte{0xFF, 0xD8, 0xFF}):
		return iconImage{ContentType: "image/jpeg", Bytes: data, Extension: "jpg"}, nil
	case len(data) >= 12 && bytes.HasPrefix(data, []byte("RIFF")) && bytes.Equal(data[8:12], []byte("WEBP")):
		return iconImage{ContentType: "image/webp", Bytes: data, Extension: "webp"}, nil
	case looksLikeSVG(data):
		return iconImage{ContentType: "image/svg+xml", Bytes: data, Extension: "svg"}, nil
	}
	return iconImage{}, fmt.Errorf("图标必须是 PNG、JPEG、WebP 或 SVG")
}

// looksLikeSVG 接受带 XML 声明或直接以 <svg 开头的文本。
//
// SVG 是文本格式没有魔数，只能按开头判断；这里只做「看起来像 SVG」的宽松检查，
// 真正的安全边界是客户端不会执行外部资源（img 标签加载 SVG 不执行脚本）。
func looksLikeSVG(data []byte) bool {
	trimmed := bytes.TrimLeft(data, " \t\r\n")
	if !bytes.HasPrefix(trimmed, []byte("<")) {
		return false
	}
	// 前 1 KiB 内出现 <svg 即认定（允许前面有 XML 声明、注释、DOCTYPE）。
	head := trimmed
	if len(head) > 1024 {
		head = head[:1024]
	}
	return bytes.Contains(bytes.ToLower(head), []byte("<svg"))
}

// detectIconContentType 供公开端点按存储键判断响应类型。
// 存储层不保存类型时用它兜底，避免把图片当 octet-stream 下发导致客户端不渲染。
func detectIconContentType(data []byte) string {
	if image, err := sniffIcon(data); err == nil {
		return image.ContentType
	}
	return http.DetectContentType(data)
}
