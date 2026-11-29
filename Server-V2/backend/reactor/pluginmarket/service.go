package reactorpluginmarket

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// marketplaceID 是下发给客户端的市场标识。
//
// 客户端要求市场名匹配 ^[a-z0-9][a-z0-9._-]{0,127}$（marketplace.ts
// MARKETPLACE_NAME_PATTERN），且不能占用官方保留 id
// （zcode-plugins-official / claude-plugins-official），否则会被
// addMarketplace 的保留 id 守卫拒绝。
const marketplaceID = "reactor-plugins"

// marketplaceDescription 显示在客户端商店来源列表里。
const marketplaceDescription = "Reactor 内部插件市场"

// Service 实现 extension.Module。依赖在 Initialize 阶段注入。
type Service struct {
	store     store
	storage   resource.Storage
	publicURL string
}

var _ extension.Module = (*Service)(nil)

func New() *Service {
	return &Service{}
}

// NewWithDependencies 供不经过 extension 装配的测试使用。
func NewWithDependencies(pool *pgxpool.Pool, storage resource.Storage, publicURL string) *Service {
	service := &Service{storage: storage, publicURL: strings.TrimRight(publicURL, "/")}
	if pool != nil {
		service.store = &postgresStore{pool: pool}
	}
	return service
}

func (s *Service) Initialize(_ context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("插件市场模块初始化失败：数据库连接为空")
	}
	if services.Storage == nil {
		return extension.Bindings{}, errors.New("插件市场模块初始化失败：对象存储为空")
	}
	s.store = &postgresStore{pool: services.Pool}
	s.storage = services.Storage
	// PublicURL 用于拼装下发给客户端的插件下载地址。
	// 客户端只接受 https://（或 loopback http），因此这里不做协议改写，
	// 由部署方通过 MONKEYAI_PUBLIC_URL 配置正确的对外地址。
	s.publicURL = strings.TrimRight(strings.TrimSpace(services.PublicURL), "/")
	return extension.Bindings{}, nil
}

// RegisterAdmin 注册管理面路由；传入的 router 已挂载在 /api/admin/v1。
func (s *Service) RegisterAdmin(router chi.Router) {
	router.Get("/plugins", s.adminListPlugins)
	router.Post("/plugins", s.adminUploadPlugin)
	router.Get("/plugins/{id}", s.adminGetPlugin)
	router.Put("/plugins/{id}", s.adminUpdatePlugin)
	// 图标是独立资源：换图不该要求重传插件包，所以单独给上传/清除端点。
	router.Put("/plugins/{id}/icon", s.adminUploadIcon)
	router.Delete("/plugins/{id}/icon", s.adminDeleteIcon)
	router.Patch("/plugins/{id}/published", s.adminSetPublished)
	router.Delete("/plugins/{id}", s.adminDeletePlugin)
	// 管理台顶部展示"客户端该填哪个地址"，避免管理员自己拼 URL 拼错。
	router.Get("/plugins/marketplace-url", s.adminMarketplaceURL)
}

// RegisterPublic 注册无鉴权的市场与包下载路由；传入的是顶层 router，路径必须写全。
func (s *Service) RegisterPublic(router chi.Router) {
	router.Get("/api/v1/plugin-marketplace/marketplace.json", s.publicMarketplace)
	router.Get("/api/v1/plugin-marketplace/plugins/{name}/{version}/plugin.zip", s.publicPluginPackage)
	// 图标同样免登录：客户端加载图片时不会带 Authorization，
	// 且客户端只接受 https:// 地址（trustedImageUrl.ts），必须是本服务自己的地址。
	router.Get("/api/v1/plugin-marketplace/icons/{id}", s.publicIcon)
}

func (s *Service) RegisterAgent(chi.Router) {}
func (s *Service) RegisterAuth(chi.Router)  {}
func (s *Service) Run(context.Context)      {}
func (s *Service) Close() error             { return nil }

// ready 检查模块是否完成装配。store 为空说明 Initialize 没跑或依赖缺失。
func (s *Service) ready(w http.ResponseWriter, r *http.Request) bool {
	if s.store != nil && s.storage != nil {
		return true
	}
	resource.Fail(r.Context(), w, &resource.Error{
		Status:  http.StatusInternalServerError,
		Code:    "plugin_market_unavailable",
		Message: "插件市场服务暂不可用",
	})
	return false
}

// failStore 把存储层错误翻译成对外错误码。
//
// 这些错误是"用户输入/并发"问题而非服务端故障，必须给出可操作的提示，
// 否则管理台只能看到一个 500。
func failStore(ctx context.Context, w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errPluginNotFound):
		resource.Fail(ctx, w, resource.NotFound)
	case errors.Is(err, errPluginExists):
		resource.Fail(ctx, w, &resource.Error{
			Status: http.StatusConflict, Code: "plugin_exists",
			Message: "同名同版本的插件已存在，请先删除旧版本或修改插件版本号",
		})
	case errors.Is(err, errPluginRevision):
		resource.Fail(ctx, w, &resource.Error{
			Status: http.StatusPreconditionFailed, Code: "revision_mismatch",
			Message: "插件已被其他操作修改，请刷新后重试",
		})
	default:
		resource.Fail(ctx, w, err)
	}
}
