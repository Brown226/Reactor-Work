package reactorskillmarket

import (
	"io"
	"log/slog"
	"net/http"
	"strconv"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

// publicExpertAvatar 免登录下发专家头像。
//
// 与技能图标同口径：客户端用 <img> 加载，不会带 Authorization；只返回启用中的
// 专家，下架或删除的专家不应还能拉到资源。地址带 ?v= 头像键哈希，换图即换 URL。
func (s *Service) publicExpertAvatar(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	if s.storage == nil {
		resource.Fail(r.Context(), w, resource.NotFound)
		return
	}
	id := chi.URLParam(r, "id")
	var key string
	err := s.pool.QueryRow(r.Context(), `
		SELECT COALESCE(avatar_s3_key, '')
		FROM experts
		WHERE id = $1::uuid AND deleted_at IS NULL AND enabled`, id).Scan(&key)
	if err != nil || key == "" {
		resource.Fail(r.Context(), w, resource.NotFound)
		return
	}
	reader, err := s.storage.Get(r.Context(), key)
	if err != nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "expert_storage_unavailable",
			Message: "头像读取失败，请稍后重试",
		})
		return
	}
	defer func() {
		if err := reader.Close(); err != nil {
			slog.WarnContext(r.Context(), "关闭专家头像读取流失败", "module", "skillmarket", "id", id, "error", err)
		}
	}()
	data, err := io.ReadAll(io.LimitReader(reader, maxSkillIconBytes+1))
	if err != nil || len(data) > maxSkillIconBytes {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "expert_storage_unavailable",
			Message: "头像读取失败，请稍后重试",
		})
		return
	}
	contentType := "application/octet-stream"
	if image, sniffErr := sniffSkillIcon(data); sniffErr == nil {
		contentType = image.contentType
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	// 地址带 ?v= 头像键哈希，换图即换 URL，因此可以长缓存。
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
	if _, err := w.Write(data); err != nil {
		slog.WarnContext(r.Context(), "专家头像写入响应失败", "module", "skillmarket", "id", id, "error", err)
	}
}
