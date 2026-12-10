package reactorskillmarket

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

// 技能图标：上传存对象存储，curation.icon 记相对路径，公开端点免登录下发。
//
// 为什么不做成 emoji 字段：技能卡片要跟专家头像视觉一致，纯文字首字在
// 24 个技能里辨识度太低。复用 pluginmarket 的图标口径（PNG/JPEG/WebP/SVG，
// 1 MiB 上限）避免两套校验漂移。
const (
	maxSkillIconBytes = 1 << 20
	// skillIconPrefix 是对象存储里的键前缀，与专家头像 experts/avatars/ 对齐。
	skillIconPrefix = "skills/icons/"
)

type skillIconImage struct {
	contentType string
	data        []byte
	extension   string
}

// sniffSkillIcon 按魔数识别图标类型；不采信文件名扩展名（可伪造）。
func sniffSkillIcon(data []byte) (skillIconImage, error) {
	if len(data) == 0 {
		return skillIconImage{}, fmt.Errorf("图标文件为空")
	}
	if len(data) > maxSkillIconBytes {
		return skillIconImage{}, fmt.Errorf("图标文件超过 %d KiB", maxSkillIconBytes>>10)
	}
	switch {
	case bytes.HasPrefix(data, []byte("\x89PNG\r\n\x1a\n")):
		return skillIconImage{"image/png", data, "png"}, nil
	case bytes.HasPrefix(data, []byte{0xFF, 0xD8, 0xFF}):
		return skillIconImage{"image/jpeg", data, "jpg"}, nil
	case len(data) >= 12 && bytes.HasPrefix(data, []byte("RIFF")) && bytes.Equal(data[8:12], []byte("WEBP")):
		return skillIconImage{"image/webp", data, "webp"}, nil
	case looksLikeSkillSVG(data):
		return skillIconImage{"image/svg+xml", data, "svg"}, nil
	}
	return skillIconImage{}, fmt.Errorf("图标必须是 PNG、JPEG、WebP 或 SVG")
}

func looksLikeSkillSVG(data []byte) bool {
	trimmed := bytes.TrimLeft(data, " \t\r\n")
	if !bytes.HasPrefix(trimmed, []byte("<")) {
		return false
	}
	head := trimmed
	if len(head) > 1024 {
		head = head[:1024]
	}
	return bytes.Contains(bytes.ToLower(head), []byte("<svg"))
}

// adminUploadSkillIcon 接收 multipart 的 icon 字段，写入存储并把 curation.icon
// 置为公开下载路径（相对路径，由客户端按已登录服务端 origin 拼成绝对地址）。
func (s *Service) adminUploadSkillIcon(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	if s.storage == nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusInternalServerError, Code: "skill_market_unavailable",
			Message: "技能市场存储未就绪",
		})
		return
	}
	id, err := parseUUIDParam(r, "id")
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxSkillIconBytes+(1<<20))
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("skill_icon_invalid", "图标上传无效或超限"))
		return
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()
	file, _, err := r.FormFile("icon")
	if err != nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("skill_icon_required", "缺少 icon 文件"))
		return
	}
	defer func() {
		if err := file.Close(); err != nil {
			slog.WarnContext(r.Context(), "关闭技能图标上传流失败", "module", "skillmarket", "id", id, "error", err)
		}
	}()
	data, err := io.ReadAll(io.LimitReader(file, maxSkillIconBytes+1))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	image, err := sniffSkillIcon(data)
	if err != nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("skill_icon_invalid", err.Error()))
		return
	}
	// 键不带扩展名：curation.icon 存的是公开路径，读取时要从 id 反推存储键，
	// 带扩展名就得猜 png/jpg/webp/svg 四种。Content-Type 在读取时按魔数给。
	key := skillIconPrefix + id
	if err := s.storage.Put(r.Context(), key, image.data, image.contentType); err != nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "skill_storage_unavailable",
			Message: "图标写入失败，请稍后重试",
		})
		return
	}
	path := publicSkillIconPath(id)
	if _, err := s.pool.Exec(r.Context(), `
		INSERT INTO skill_curation (skill_id, icon, updated_at)
		VALUES ($1, $2, now())
		ON CONFLICT (skill_id) DO UPDATE SET icon = EXCLUDED.icon, updated_at = now()`,
		id, path); err != nil {
		// 库写失败就把刚写入的对象删掉：否则存储里会留下永远没人引用的图标。
		// 用 WithoutCancel 保证客户端断开时回收仍然执行。
		if deleteErr := s.storage.Delete(context.WithoutCancel(r.Context()), key); deleteErr != nil {
			slog.WarnContext(r.Context(), "回收技能图标对象失败", "module", "skillmarket", "id", id, "error", deleteErr)
		}
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, resource.Object{"icon": path})
}

// publicSkillIconPath 是 curation.icon 存的值：相对路径，客户端拼服务端 origin。
// ?v= 取上传时刻：同一技能换图后 URL 随之变化，浏览器不会复用旧缓存。
func publicSkillIconPath(id string) string {
	return "/api/v1/skill-market/icons/" + id + "?v=" + strconv.FormatInt(time.Now().UnixNano(), 10)
}

// publicSkillIcon 免登录下发技能图标。
//
// 免登录的原因与插件图标一致：客户端用 <img> 加载，不会带 Authorization 头。
// 只返回已上架技能的图标——下架的不该还能拉到资源。
func (s *Service) publicSkillIcon(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	if s.storage == nil {
		resource.Fail(r.Context(), w, resource.NotFound)
		return
	}
	id := chi.URLParam(r, "id")
	var enabled string
	err := s.pool.QueryRow(r.Context(), `
		SELECT CASE WHEN s.enabled AND s.deleted_at IS NULL THEN '1' ELSE '' END
		FROM skills s
		WHERE s.id = $1::uuid AND s.deleted_at IS NULL`, id).Scan(&enabled)
	if err != nil || enabled == "" {
		resource.Fail(r.Context(), w, resource.NotFound)
		return
	}
	reader, err := s.storage.Get(r.Context(), skillIconPrefix+id)
	if err != nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "skill_storage_unavailable",
			Message: "图标读取失败，请稍后重试",
		})
		return
	}
	defer func() {
		if err := reader.Close(); err != nil {
			slog.WarnContext(r.Context(), "关闭技能图标读取流失败", "module", "skillmarket", "id", id, "error", err)
		}
	}()
	data, err := io.ReadAll(io.LimitReader(reader, maxSkillIconBytes+1))
	if err != nil || len(data) > maxSkillIconBytes {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "skill_storage_unavailable",
			Message: "图标读取失败，请稍后重试",
		})
		return
	}
	contentType := "application/octet-stream"
	if image, sniffErr := sniffSkillIcon(data); sniffErr == nil {
		contentType = image.contentType
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	// 地址带 ?v= 上传时刻，换图即换 URL，因此可以长缓存。
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	// SVG 由 <img> 加载不会执行脚本，但仍禁止被当作顶层文档执行。
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
	if _, err := w.Write(data); err != nil {
		slog.WarnContext(r.Context(), "技能图标写入响应失败", "module", "skillmarket", "id", id, "error", err)
	}
}
