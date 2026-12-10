package reactorpluginmarket

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

const (
	defaultPageSize = 20
	maxPageSize     = 200
	maxKeywordCount = 32
	maxShortText    = 200
	maxLongText     = 2000
)

// adminListPlugins 返回管理台插件列表。
func (s *Service) adminListPlugins(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	page, err := parsePage(r)
	if err != nil {
		resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
		return
	}
	var published *bool
	switch strings.TrimSpace(r.URL.Query().Get("published")) {
	case "":
	case "true":
		value := true
		published = &value
	case "false":
		value := false
		published = &value
	default:
		resource.Fail(r.Context(), w, resource.Invalid("published 必须是 true 或 false"))
		return
	}
	items, total, err := s.store.List(r.Context(), listFilter{
		Page: page.Page, PageSize: page.PageSize, Search: page.Search, Published: published,
		TagID: strings.TrimSpace(r.URL.Query().Get("tag")),
	})
	if err != nil {
		failStore(r.Context(), w, err)
		return
	}
	result := make([]adminPlugin, 0, len(items))
	ids := make([]string, 0, len(items))
	for _, item := range items {
		ids = append(ids, item.ID)
	}
	tags, err := s.store.TagsFor(r.Context(), ids)
	if err != nil {
		failStore(r.Context(), w, err)
		return
	}
	for _, item := range items {
		result = append(result, withTags(serializeAdminPlugin(item, s.publicURL), tags[item.ID]))
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"items": result, "total": total, "page": page.Page, "pageSize": page.PageSize,
	})
}

// adminMarketplaceURL 告诉管理台客户端该添加哪个地址。
//
// 客户端只接受 https://（或 loopback http）的市场地址；若部署方把
// MONKEYAI_PUBLIC_URL 配成非 https 的内网地址，这里会明确告警，
// 而不是让管理员在客户端撞到一句 "must be HTTPS"。
func (s *Service) adminMarketplaceURL(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	url := s.publicURL + "/api/v1/plugin-marketplace/marketplace.json"
	warning := ""
	switch {
	case s.publicURL == "":
		warning = "未配置 MONKEYAI_PUBLIC_URL，客户端无法拼出可用的市场地址"
	case strings.HasPrefix(url, "https://"):
	case strings.HasPrefix(url, "http://127.0.0.1"), strings.HasPrefix(url, "http://localhost"):
	default:
		warning = "客户端插件市场只接受 HTTPS 地址；当前为明文 HTTP，请在反向代理上启用 TLS 并相应调整 MONKEYAI_PUBLIC_URL"
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"marketplace_id": marketplaceID,
		"url":            url,
		"warning":        warning,
	})
}

// adminGetPlugin 返回单个插件详情。
func (s *Service) adminGetPlugin(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	value, err := s.store.Get(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		failStore(r.Context(), w, err)
		return
	}
	tags, err := s.store.Tags(r.Context(), value.ID)
	if err != nil {
		failStore(r.Context(), w, err)
		return
	}
	w.Header().Set("ETag", fmt.Sprintf(`"%d"`, value.Revision))
	w.Header().Set("Cache-Control", "private, no-cache")
	resource.JSON(r.Context(), w, http.StatusOK, withTags(serializeAdminPlugin(value, s.publicURL), tags))
}

// adminUploadPlugin 接收插件 ZIP，解析元数据后落库并写对象存储。
func (s *Service) adminUploadPlugin(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	// 表单本身只是元数据；给 1 MiB 余量，真正的体积上限在 ZIP 读取处控制。
	r.Body = http.MaxBytesReader(w, r.Body, MaxPackage+(1<<20))
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("plugin_package_invalid", "插件包上传无效或超限"))
		return
	}
	defer func() {
		if err := r.MultipartForm.RemoveAll(); err != nil {
			slog.WarnContext(r.Context(), "清理插件包上传临时文件失败", "module", "pluginmarket", "error", err)
		}
	}()
	file, header, err := r.FormFile("package")
	if err != nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("plugin_package_required", "缺少 package"))
		return
	}
	defer func() {
		if err := file.Close(); err != nil {
			slog.WarnContext(r.Context(), "关闭插件包上传文件失败", "module", "pluginmarket", "error", err)
		}
	}()
	data, err := io.ReadAll(io.LimitReader(file, MaxPackage+1))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	pkg, err := Parse(data)
	if err != nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("plugin_package_invalid", err.Error()))
		return
	}

	// 展示元数据：表单显式值优先，其次回落到包内清单。
	displayName, err := optionalText(r.FormValue("display_name"), maxShortText, "display_name")
	if err != nil {
		resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
		return
	}
	category, err := optionalText(r.FormValue("category"), maxShortText, "category")
	if err != nil {
		resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
		return
	}
	description, err := optionalText(r.FormValue("description"), maxLongText, "description")
	if err != nil {
		resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
		return
	}
	author, err := optionalText(r.FormValue("author"), maxShortText, "author")
	if err != nil {
		resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
		return
	}
	if displayName == "" {
		displayName = pkg.Name
	}
	if description == "" {
		description = pkg.Description
	}
	if author == "" {
		author = pkg.Author
	}

	// 图标是可选上传文件；不传就没有图标，客户端回退首字母头像。
	icon, iconErr := readIconFormFile(r)
	if iconErr != nil {
		resource.Fail(r.Context(), w, iconErr)
		return
	}

	// 对象键带随机段，避免同名同版本重传覆盖旧字节。
	key := fmt.Sprintf("plugins/%s/%s/%s/plugin.zip", pkg.Name, pkg.Version, resource.ID())
	if err := s.storage.Put(r.Context(), key, pkg.Bytes, "application/zip"); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	iconKey, iconSize := "", int64(0)
	if icon != nil {
		var putErr error
		iconKey, iconSize, putErr = s.storeIcon(r.Context(), pkg.Name, icon)
		if putErr != nil {
			s.discardObject(r.Context(), key)
			resource.Fail(r.Context(), w, putErr)
			return
		}
	}

	actor := ""
	if user, ok := identity.UserFromContext(r.Context()); ok {
		actor = user.ID
	}
	fileName := pkg.Name + "-" + pkg.Version + ".zip"
	if header != nil && strings.TrimSpace(header.Filename) != "" {
		fileName = header.Filename
	}
	value, err := s.store.Create(r.Context(), createPluginFields{
		Name:            pkg.Name,
		Version:         pkg.Version,
		Description:     description,
		DisplayName:     displayName,
		Category:        category,
		Author:          author,
		IconS3Key:       iconKey,
		IconContentType: iconTypeOf(icon),
		IconSize:        iconSize,
		Keywords:        pkg.Keywords,
		PackageS3Key:    key,
		PackageFileName: fileName,
		PackageSize:     int64(len(pkg.Bytes)),
		PackageSHA256:   pkg.SHA256,
		Published:       true,
		SortWeight:      0,
		CreatedBy:       actor,
	})
	if err != nil {
		// 落库失败时回收刚写入的对象，避免存储里堆孤儿包。
		s.discardObject(r.Context(), key)
		s.discardObject(r.Context(), iconKey)
		failStore(r.Context(), w, err)
		return
	}
	// 新建时可选带标签；失败不回滚插件本身，标签可稍后在编辑里补。
	if raw, ok := r.MultipartForm.Value["tag_ids"]; ok && len(raw) > 0 {
		var ids []string
		if err := json.Unmarshal([]byte(raw[0]), &ids); err != nil {
			resource.Fail(r.Context(), w, resource.InvalidCode("tags_invalid", "tag_ids 必须是标签 ID 数组"))
			return
		}
		if err := s.store.SaveTags(r.Context(), value.ID, actor, ids); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
	}
	tags, err := s.store.Tags(r.Context(), value.ID)
	if err != nil {
		failStore(r.Context(), w, err)
		return
	}
	w.Header().Set("ETag", fmt.Sprintf(`"%d"`, value.Revision))
	resource.JSON(r.Context(), w, http.StatusCreated, withTags(serializeAdminPlugin(value, s.publicURL), tags))
}

// adminUpdatePlugin 更新展示元数据，可选替换插件包。
func (s *Service) adminUpdatePlugin(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	id := chi.URLParam(r, "id")
	revision, err := parseIfMatch(r.Header.Get("If-Match"))
	if err != nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_if_match", err.Error()))
		return
	}
	current, err := s.store.Get(r.Context(), id)
	if err != nil {
		failStore(r.Context(), w, err)
		return
	}

	var patch pluginPatch
	var tagIDs *[]string
	contentType := r.Header.Get("Content-Type")
	if strings.HasPrefix(contentType, "multipart/form-data") {
		r.Body = http.MaxBytesReader(w, r.Body, MaxPackage+(1<<20))
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			resource.Fail(r.Context(), w, resource.InvalidCode("plugin_package_invalid", "插件包上传无效或超限"))
			return
		}
		defer func() {
			if err := r.MultipartForm.RemoveAll(); err != nil {
				slog.WarnContext(r.Context(), "清理插件包上传临时文件失败", "module", "pluginmarket", "error", err)
			}
		}()
		patch, err = s.patchFromMultipart(r, current)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if raw, ok := r.MultipartForm.Value["tag_ids"]; ok {
			var ids []string
			if err := json.Unmarshal([]byte(raw[0]), &ids); err != nil {
				resource.Fail(r.Context(), w, resource.InvalidCode("tags_invalid", "tag_ids 必须是标签 ID 数组"))
				return
			}
			tagIDs = &ids
		}
	} else {
		var input struct {
			Description *string   `json:"description"`
			DisplayName *string   `json:"display_name"`
			Category    *string   `json:"category"`
			Author      *string   `json:"author"`
			Keywords    *[]string `json:"keywords"`
			Published   *bool     `json:"published"`
			SortWeight  *int      `json:"sort_weight"`
			TagIDs      *[]string `json:"tag_ids"`
		}
		if err := resource.Decode(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		tagIDs = input.TagIDs
		if patch, err = buildPatch(input.Description, input.DisplayName, input.Category, input.Author, input.Keywords, input.Published, input.SortWeight); err != nil {
			resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
			return
		}
	}
	value, err := s.store.Update(r.Context(), id, revision, patch)
	if err != nil {
		failStore(r.Context(), w, err)
		return
	}
	if tagIDs != nil {
		actor := ""
		if user, ok := identity.UserFromContext(r.Context()); ok {
			actor = user.ID
		}
		if err := s.store.SaveTags(r.Context(), value.ID, actor, *tagIDs); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
	}
	tags, err := s.store.Tags(r.Context(), value.ID)
	if err != nil {
		failStore(r.Context(), w, err)
		return
	}
	w.Header().Set("ETag", fmt.Sprintf(`"%d"`, value.Revision))
	resource.JSON(r.Context(), w, http.StatusOK, withTags(serializeAdminPlugin(value, s.publicURL), tags))
}

// patchFromMultipart 从 multipart 表单构造 patch；带 package 时同时替换插件包。
func (s *Service) patchFromMultipart(r *http.Request, current *plugin) (pluginPatch, error) {
	readOptional := func(field string, limit int) (*string, error) {
		// 表单里区分"没提交"与"提交空串"：只有显式出现的键才覆盖。
		if _, ok := r.MultipartForm.Value[field]; !ok {
			return nil, nil
		}
		value, err := optionalText(r.FormValue(field), limit, field)
		if err != nil {
			return nil, err
		}
		return &value, nil
	}
	description, err := readOptional("description", maxLongText)
	if err != nil {
		return pluginPatch{}, resource.Invalid(err.Error())
	}
	displayName, err := readOptional("display_name", maxShortText)
	if err != nil {
		return pluginPatch{}, resource.Invalid(err.Error())
	}
	category, err := readOptional("category", maxShortText)
	if err != nil {
		return pluginPatch{}, resource.Invalid(err.Error())
	}
	author, err := readOptional("author", maxShortText)
	if err != nil {
		return pluginPatch{}, resource.Invalid(err.Error())
	}
	// 图标不再接受手填 URL：它由「上传图标文件 / 清除图标」两个独立操作维护，
	// 见 adminUploadIcon / adminDeleteIcon。这里只允许显式清空。
	patch := pluginPatch{
		Description: description, DisplayName: displayName, Category: category,
		Author: author,
	}
	if _, ok := r.MultipartForm.Value["clear_icon"]; ok {
		empty, zero := "", int64(0)
		patch.IconS3Key, patch.IconContentType, patch.IconSize = &empty, &empty, &zero
	}

	file, header, fileErr := r.FormFile("package")
	if fileErr != nil {
		if errors.Is(fileErr, http.ErrMissingFile) {
			return patch, nil
		}
		return pluginPatch{}, resource.InvalidCode("plugin_package_invalid", "插件包读取失败")
	}
	defer func() {
		if err := file.Close(); err != nil {
			slog.WarnContext(r.Context(), "关闭插件包上传文件失败", "module", "pluginmarket", "error", err)
		}
	}()
	data, err := io.ReadAll(io.LimitReader(file, MaxPackage+1))
	if err != nil {
		return pluginPatch{}, err
	}
	pkg, err := Parse(data)
	if err != nil {
		return pluginPatch{}, resource.InvalidCode("plugin_package_invalid", err.Error())
	}
	// 换包等同于换插件身份：name/version 变化会让客户端装成另一个插件，
	// 也会让"同名同版本唯一"约束失效，因此明确拒绝，要求新建记录。
	if pkg.Name != current.Name || pkg.Version != current.Version {
		return pluginPatch{}, resource.InvalidCode("plugin_package_identity_changed",
			fmt.Sprintf("替换包必须保持相同的 name 与 version（当前 %s@%s，新包 %s@%s）；如需发布新版本请重新上传",
				current.Name, current.Version, pkg.Name, pkg.Version))
	}
	key := fmt.Sprintf("plugins/%s/%s/%s/plugin.zip", pkg.Name, pkg.Version, resource.ID())
	if err := s.storage.Put(r.Context(), key, pkg.Bytes, "application/zip"); err != nil {
		return pluginPatch{}, err
	}
	fileName := pkg.Name + "-" + pkg.Version + ".zip"
	if header != nil && strings.TrimSpace(header.Filename) != "" {
		fileName = header.Filename
	}
	size := int64(len(pkg.Bytes))
	patch.PackageS3Key = &key
	patch.PackageFileName = &fileName
	patch.PackageSize = &size
	patch.PackageSHA256 = &pkg.SHA256
	return patch, nil
}

func buildPatch(description, displayName, category, author *string, keywords *[]string, published *bool, sortWeight *int) (pluginPatch, error) {
	patch := pluginPatch{Published: published, SortWeight: sortWeight}
	if description != nil {
		value, err := optionalText(*description, maxLongText, "description")
		if err != nil {
			return pluginPatch{}, err
		}
		patch.Description = &value
	}
	if displayName != nil {
		value, err := optionalText(*displayName, maxShortText, "display_name")
		if err != nil {
			return pluginPatch{}, err
		}
		patch.DisplayName = &value
	}
	if category != nil {
		value, err := optionalText(*category, maxShortText, "category")
		if err != nil {
			return pluginPatch{}, err
		}
		patch.Category = &value
	}
	if author != nil {
		value, err := optionalText(*author, maxShortText, "author")
		if err != nil {
			return pluginPatch{}, err
		}
		patch.Author = &value
	}
	if keywords != nil {
		values := normalizeKeywords(*keywords)
		if len(values) > maxKeywordCount {
			return pluginPatch{}, fmt.Errorf("keywords 不能超过 %d 个", maxKeywordCount)
		}
		patch.Keywords = &values
	}
	return patch, nil
}

// adminUploadIcon 替换插件图标。图标是独立资源：换图标不该要求重传插件包。
func (s *Service) adminUploadIcon(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	revision, err := parseIfMatch(r.Header.Get("If-Match"))
	if err != nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_if_match", err.Error()))
		return
	}
	current, err := s.store.Get(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		failStore(r.Context(), w, err)
		return
	}
	// 图标最多 1 MiB，留 64 KiB 表单余量。
	r.Body = http.MaxBytesReader(w, r.Body, MaxIconBytes+(64<<10))
	if err := r.ParseMultipartForm(64 << 10); err != nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("plugin_icon_invalid", "图标上传无效或超限"))
		return
	}
	defer func() {
		if err := r.MultipartForm.RemoveAll(); err != nil {
			slog.WarnContext(r.Context(), "清理图标上传临时文件失败", "module", "pluginmarket", "error", err)
		}
	}()
	icon, iconErr := readIconFormFile(r)
	if iconErr != nil {
		resource.Fail(r.Context(), w, iconErr)
		return
	}
	if icon == nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("plugin_icon_required", "缺少 icon 文件"))
		return
	}
	key, size, putErr := s.storeIcon(r.Context(), current.Name, icon)
	if putErr != nil {
		resource.Fail(r.Context(), w, putErr)
		return
	}
	contentType := icon.ContentType
	value, err := s.store.Update(r.Context(), current.ID, revision, pluginPatch{
		IconS3Key: &key, IconContentType: &contentType, IconSize: &size,
	})
	if err != nil {
		s.discardObject(r.Context(), key)
		failStore(r.Context(), w, err)
		return
	}
	// 换图成功后回收旧对象；失败只记日志，不影响本次结果。
	if current.IconS3Key != "" && current.IconS3Key != key {
		s.discardObject(r.Context(), current.IconS3Key)
	}
	w.Header().Set("ETag", fmt.Sprintf(`"%d"`, value.Revision))
	resource.JSON(r.Context(), w, http.StatusOK, serializeAdminPlugin(value, s.publicURL))
}

// adminDeleteIcon 清除图标，客户端回退首字母头像。
func (s *Service) adminDeleteIcon(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	revision, err := parseIfMatch(r.Header.Get("If-Match"))
	if err != nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_if_match", err.Error()))
		return
	}
	current, err := s.store.Get(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		failStore(r.Context(), w, err)
		return
	}
	empty, zero := "", int64(0)
	value, err := s.store.Update(r.Context(), current.ID, revision, pluginPatch{
		IconS3Key: &empty, IconContentType: &empty, IconSize: &zero,
	})
	if err != nil {
		failStore(r.Context(), w, err)
		return
	}
	if current.IconS3Key != "" {
		s.discardObject(r.Context(), current.IconS3Key)
	}
	w.Header().Set("ETag", fmt.Sprintf(`"%d"`, value.Revision))
	resource.JSON(r.Context(), w, http.StatusOK, serializeAdminPlugin(value, s.publicURL))
}

// readIconFormFile 读取可选的 icon 文件字段并校验。返回 nil 表示没有上传。
func readIconFormFile(r *http.Request) (*iconImage, error) {
	file, _, err := r.FormFile("icon")
	if err != nil {
		if errors.Is(err, http.ErrMissingFile) {
			return nil, nil
		}
		return nil, resource.InvalidCode("plugin_icon_invalid", "图标文件读取失败")
	}
	defer func() {
		if err := file.Close(); err != nil {
			slog.WarnContext(r.Context(), "关闭图标上传文件失败", "module", "pluginmarket", "error", err)
		}
	}()
	data, err := io.ReadAll(io.LimitReader(file, MaxIconBytes+1))
	if err != nil {
		return nil, err
	}
	icon, err := sniffIcon(data)
	if err != nil {
		return nil, resource.InvalidCode("plugin_icon_invalid", err.Error())
	}
	return &icon, nil
}

// storeIcon 把图标写入对象存储并返回键、客户端可用地址与字节数。
//
// 键带随机段：换图会产生新对象，旧对象在更新成功后由调用方回收，
// 避免同键覆盖导致客户端/CDN 缓存了旧图。
func (s *Service) storeIcon(ctx context.Context, pluginName string, icon *iconImage) (string, int64, error) {
	key := fmt.Sprintf("plugins/%s/icons/%s.%s", pluginName, resource.ID(), icon.Extension)
	if err := s.storage.Put(ctx, key, icon.Bytes, icon.ContentType); err != nil {
		return "", 0, err
	}
	return key, int64(len(icon.Bytes)), nil
}

// discardObject 尽力回收对象；失败只记日志，不影响主流程结果。
func (s *Service) discardObject(ctx context.Context, key string) {
	if key == "" {
		return
	}
	if err := s.storage.Delete(ctx, key); err != nil {
		slog.WarnContext(ctx, "回收对象存储文件失败", "module", "pluginmarket", "key", key, "error", err)
	}
}

// iconTypeOf 返回图标的 Content-Type，nil 安全。
func iconTypeOf(icon *iconImage) string {
	if icon == nil {
		return ""
	}
	return icon.ContentType
}

// adminSetPublished 上下架。
func (s *Service) adminSetPublished(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	var input struct {
		Published *bool `json:"published"`
	}
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if input.Published == nil {
		resource.Fail(r.Context(), w, resource.Invalid("published 必须是布尔值"))
		return
	}
	revision, err := parseIfMatch(r.Header.Get("If-Match"))
	if err != nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_if_match", err.Error()))
		return
	}
	value, err := s.store.Update(r.Context(), chi.URLParam(r, "id"), revision, pluginPatch{Published: input.Published})
	if err != nil {
		failStore(r.Context(), w, err)
		return
	}
	w.Header().Set("ETag", fmt.Sprintf(`"%d"`, value.Revision))
	resource.JSON(r.Context(), w, http.StatusOK, serializeAdminPlugin(value, s.publicURL))
}

// adminDeletePlugin 软删插件记录。对象存储里的包不立刻删除：
// 已安装的客户端可能仍在引用同一 sha256，保留字节更安全。
func (s *Service) adminDeletePlugin(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	revision, err := parseIfMatch(r.Header.Get("If-Match"))
	if err != nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_if_match", err.Error()))
		return
	}
	if err := s.store.Delete(r.Context(), chi.URLParam(r, "id"), revision); err != nil {
		failStore(r.Context(), w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type listPage struct {
	Page     int
	PageSize int
	Search   string
}

func parsePage(r *http.Request) (listPage, error) {
	result := listPage{Page: 1, PageSize: defaultPageSize, Search: strings.TrimSpace(r.URL.Query().Get("q"))}
	if utf8.RuneCountInString(result.Search) > 200 {
		return listPage{}, errors.New("q 不能超过 200 个字符")
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("page")); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > 1_000_000 {
			return listPage{}, errors.New("page 必须是 1-1000000 的整数")
		}
		result.Page = value
	}
	sizeRaw := strings.TrimSpace(r.URL.Query().Get("pageSize"))
	if sizeRaw == "" {
		sizeRaw = strings.TrimSpace(r.URL.Query().Get("page_size"))
	}
	if sizeRaw != "" {
		value, err := strconv.Atoi(sizeRaw)
		if err != nil || value < 1 || value > maxPageSize {
			return listPage{}, fmt.Errorf("pageSize 必须是 1-%d 的整数", maxPageSize)
		}
		result.PageSize = value
	}
	return result, nil
}

// parseIfMatch 解析 If-Match 头的 revision；缺省返回 0 表示"不校验"。
func parseIfMatch(raw string) (int64, error) {
	value := strings.Trim(strings.TrimSpace(raw), `"`)
	if value == "" {
		return 0, nil
	}
	revision, err := strconv.ParseInt(value, 10, 64)
	if err != nil || revision <= 0 {
		return 0, errors.New("If-Match 必须是正整数 revision")
	}
	return revision, nil
}

// optionalText 裁剪并校验一段可选文本。
func optionalText(value string, limit int, field string) (string, error) {
	text := strings.TrimSpace(value)
	if utf8.RuneCountInString(text) > limit {
		return "", fmt.Errorf("%s 不能超过 %d 个字符", field, limit)
	}
	if strings.ContainsRune(text, '\uFFFD') {
		return "", fmt.Errorf("%s 含损坏字符，拒绝写入", field)
	}
	return text, nil
}
