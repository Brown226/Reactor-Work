package reactorpluginmarket

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

// publicMarketplace 输出客户端可直接添加的市场 JSON。
//
// 形状对应客户端 PluginMarketplaceManifest（apps/zcode-cli/packages/adapters/
// src/plugins/marketplace.ts:104）。字段名一旦写错，客户端会静默丢掉整个条目，
// 所以这里逐字段对齐 parseEntryStoreListing 与 normalizeMarketplaceManifest。
func (s *Service) publicMarketplace(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	items, err := s.store.ListPublished(r.Context())
	if err != nil {
		failStore(r.Context(), w, err)
		return
	}
	entries := make([]marketplacePluginEntry, 0, len(items))
	for _, item := range items {
		entries = append(entries, marketplacePluginEntry{
			Name:        item.Name,
			Version:     item.Version,
			Description: item.Description,
			DisplayName: item.DisplayName,
			Category:    item.Category,
			Author:      item.Author,
			Icon:        iconURLFor(s.publicURL, item),
			Keywords:    item.Keywords,
			Source: marketplaceSource{
				Source: "url",
				// type 必须显式为 zip：不带 type 的 {source:"url"} 会被客户端
				// 当作 git clone（docs/plugins/plugin-cdn-zip-source.md §2）。
				Type:   "zip",
				URL:    s.pluginPackageURL(item),
				SHA256: item.PackageSHA256,
			},
		})
	}
	// 市场内容随时可能变（上下架、新版本），不能让中间层长期缓存。
	w.Header().Set("Cache-Control", "no-cache")
	resource.JSON(r.Context(), w, http.StatusOK, marketplaceManifest{
		Name:        marketplaceID,
		Description: marketplaceDescription,
		Plugins:     entries,
	})
}

// publicIcon 输出插件图标。
//
// 免登录：客户端用 <img> 加载图标，不会带 Authorization 头。
// 只返回已上架插件的图标——下架的插件不该还能拉到资源。
func (s *Service) publicIcon(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	id := chi.URLParam(r, "id")
	value, err := s.store.Get(r.Context(), id)
	if err != nil {
		failStore(r.Context(), w, err)
		return
	}
	// 未上架或没有图标时按 404 处理，避免探测插件是否存在。
	if !value.Published || value.IconS3Key == "" {
		resource.Fail(r.Context(), w, resource.NotFound)
		return
	}
	reader, err := s.storage.Get(r.Context(), value.IconS3Key)
	if err != nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "plugin_storage_unavailable",
			Message: "图标读取失败，请稍后重试",
		})
		return
	}
	defer func() {
		if err := reader.Close(); err != nil {
			slog.WarnContext(r.Context(), "关闭图标读取流失败", "module", "pluginmarket", "id", id, "error", err)
		}
	}()
	data, err := io.ReadAll(io.LimitReader(reader, MaxIconBytes+1))
	if err != nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "plugin_storage_unavailable",
			Message: "图标读取失败，请稍后重试",
		})
		return
	}
	contentType := value.IconContentType
	if contentType == "" {
		// 老数据没有记录类型时按内容嗅探，避免当成 octet-stream 下发导致不渲染。
		contentType = detectIconContentType(data)
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	// 地址带 ?v=revision，内容变化会换 URL，因此可以长缓存。
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	// SVG 由 <img> 加载不会执行脚本，但仍禁止被当作顶层文档执行。
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
	if _, err := w.Write(data); err != nil {
		slog.WarnContext(r.Context(), "图标写入失败", "module", "pluginmarket", "id", id, "error", err)
	}
}

// publicPluginPackage 输出插件 ZIP。
//
// 客户端 zip 源校验：下载后先比对 sha256，一致才解压
// （zip-source.ts resolveZipPluginSource）。因此这里必须原样返回上传时的字节，
// 并在响应头带上同一份摘要，便于人工核对。
func (s *Service) publicPluginPackage(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	name := chi.URLParam(r, "name")
	version := chi.URLParam(r, "version")
	// 路径参数来自 URL，先做一次与上传同口径的命名校验，避免把任意字符串当查询条件。
	if !PluginNamePattern.MatchString(name) {
		resource.Fail(r.Context(), w, resource.NotFound)
		return
	}
	value, err := s.store.FindPublished(r.Context(), name, version)
	if err != nil {
		failStore(r.Context(), w, err)
		return
	}
	reader, err := s.storage.Get(r.Context(), value.PackageS3Key)
	if err != nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "plugin_storage_unavailable",
			Message: "插件包读取失败，请稍后重试",
		})
		return
	}
	defer func() {
		if err := reader.Close(); err != nil {
			slog.WarnContext(r.Context(), "关闭插件包读取流失败", "module", "pluginmarket", "id", value.ID, "error", err)
		}
	}()
	data, err := io.ReadAll(io.LimitReader(reader, MaxPackage+1))
	if err != nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "plugin_storage_unavailable",
			Message: "插件包读取失败，请稍后重试",
		})
		return
	}
	sum := sha256.Sum256(data)
	if int64(len(data)) != value.PackageSize || hex.EncodeToString(sum[:]) != value.PackageSHA256 {
		// 字节与库内记录不符：客户端会因 sha256 不匹配拒绝安装，
		// 与其让用户看到一句 digest mismatch，不如明确告知需要重传。
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "plugin_storage_corrupted",
			Message: "插件包大小或摘要与记录不一致，请在管理台重新上传",
		})
		return
	}

	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Length", strconv.FormatInt(int64(len(data)), 10))
	w.Header().Set("ETag", `"`+value.PackageSHA256+`"`)
	w.Header().Set("X-Content-SHA256", value.PackageSHA256)
	// 下载地址由 name@version 定位，同一版本的内容按约定不变，可长缓存。
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if _, err := w.Write(data); err != nil {
		// 写失败通常是客户端断开；不计入下载量，避免统计虚高。
		slog.WarnContext(r.Context(), "插件包下载写入失败", "module", "pluginmarket", "id", value.ID, "error", err)
		return
	}
	// 下载计数失败不影响本次响应。
	if err := s.store.IncrementDownload(r.Context(), value.ID); err != nil {
		slog.WarnContext(r.Context(), "插件下载计数更新失败", "module", "pluginmarket", "id", value.ID, "error", err)
	}
}

// pluginPackageURL 拼装下发给客户端的插件包地址。
//
// name 已通过 PluginNamePattern 校验，只需转义 version：语义化版本里可能
// 出现 +build 元数据，未转义会让 URL 解析出歧义。
func (s *Service) pluginPackageURL(value *plugin) string {
	return s.publicURL + "/api/v1/plugin-marketplace/plugins/" +
		url.PathEscape(value.Name) + "/" + url.PathEscape(value.Version) + "/plugin.zip"
}
