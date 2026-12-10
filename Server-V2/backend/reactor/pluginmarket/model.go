package reactorpluginmarket

import (
	"strconv"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

// plugin 是 plugin_marketplace 的一行。
type plugin struct {
	ID              string
	Name            string
	Version         string
	Description     string
	DisplayName     string
	Category        string
	Author          string
	IconS3Key       string
	IconContentType string
	IconSize        int64
	Keywords        []string
	PackageS3Key    string
	PackageFileName string
	PackageSize     int64
	PackageSHA256   string
	Published       bool
	SortWeight      int
	DownloadCount   int64
	Revision        int64
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

// adminPlugin 是管理台列表/详情的输出形状。
type adminPlugin struct {
	ID              string   `json:"id"`
	Name            string   `json:"name"`
	Version         string   `json:"version"`
	Description     string   `json:"description"`
	DisplayName     string   `json:"display_name"`
	Category        string   `json:"category"`
	Author          string   `json:"author"`
	Icon            string   `json:"icon"`
	IconContentType string   `json:"icon_content_type"`
	IconSize        int64    `json:"icon_size_bytes"`
	Keywords        []string `json:"keywords"`
	PackageFileName string   `json:"package_file_name"`
	PackageSize     int64    `json:"package_size_bytes"`
	PackageSHA256   string   `json:"package_sha256"`
	Published       bool     `json:"published"`
	SortWeight      int      `json:"sort_weight"`
	DownloadCount   int64    `json:"download_count"`
	CreatedAt       string   `json:"created_at"`
	UpdatedAt       string   `json:"updated_at"`
	Revision        int64    `json:"revision"`
	// Tags 是管理台维护的插件标签，与 category（客户端商店分组）互相独立。
	Tags []resource.Object `json:"tags"`
}

func serializeAdminPlugin(value *plugin, publicURL string) adminPlugin {
	keywords := value.Keywords
	if keywords == nil {
		keywords = []string{}
	}
	return adminPlugin{
		ID:              value.ID,
		Name:            value.Name,
		Version:         value.Version,
		Description:     value.Description,
		DisplayName:     value.DisplayName,
		Category:        value.Category,
		Author:          value.Author,
		Icon:            iconURLFor(publicURL, value),
		IconContentType: value.IconContentType,
		IconSize:        value.IconSize,
		Keywords:        keywords,
		PackageFileName: value.PackageFileName,
		PackageSize:     value.PackageSize,
		PackageSHA256:   value.PackageSHA256,
		Published:       value.Published,
		SortWeight:      value.SortWeight,
		DownloadCount:   value.DownloadCount,
		CreatedAt:       value.CreatedAt.UTC().Format(time.RFC3339),
		UpdatedAt:       value.UpdatedAt.UTC().Format(time.RFC3339),
		Revision:        value.Revision,
		Tags:            []resource.Object{},
	}
}

// withTags 补上插件标签；标签单独查询，避免主查询出现聚合子查询。
func withTags(value adminPlugin, tags []resource.Object) adminPlugin {
	if tags != nil {
		value.Tags = tags
	}
	return value
}

// iconURLFor 计算客户端可用的图标地址。
//
// 在读路径上按当前 PublicURL 现算，而不是落库时固化：换域名/上 TLS 后
// 所有插件图标应立刻跟着变，不需要逐条重写数据库。
// 带 ?v=revision 让换图后浏览器不会复用旧缓存。
func iconURLFor(publicURL string, value *plugin) string {
	if value.IconS3Key == "" {
		return ""
	}
	return publicURL + "/api/v1/plugin-marketplace/icons/" + value.ID +
		"?v=" + strconv.FormatInt(value.Revision, 10)
}

// marketplaceManifest 是客户端读取的市场 JSON（PluginMarketplaceManifest）。
type marketplaceManifest struct {
	Name        string                   `json:"name"`
	Description string                   `json:"description,omitempty"`
	Plugins     []marketplacePluginEntry `json:"plugins"`
}

// marketplacePluginEntry 是市场 JSON 里的插件条目。
//
// 字段名必须与客户端 parseEntryStoreListing 对齐：商店展示信息
// （displayName/icon/category/author/keywords）是条目顶层字段，不是嵌套对象。
type marketplacePluginEntry struct {
	Name        string            `json:"name"`
	Version     string            `json:"version"`
	Description string            `json:"description,omitempty"`
	DisplayName string            `json:"displayName,omitempty"`
	Category    string            `json:"category,omitempty"`
	Author      string            `json:"author,omitempty"`
	Icon        string            `json:"icon,omitempty"`
	Keywords    []string          `json:"keywords,omitempty"`
	Source      marketplaceSource `json:"source"`
}

// marketplaceSource 是 zip 私有分发源。
//
// type 必须显式为 "zip"：客户端的 {source:"url"} 不带 type 时走 git clone，
// 不能靠 .zip 后缀推断（docs/plugins/plugin-cdn-zip-source.md §2）。
type marketplaceSource struct {
	Source string `json:"source"`
	Type   string `json:"type"`
	URL    string `json:"url"`
	SHA256 string `json:"sha256"`
}
