package reactornotice

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

const (
	defaultAdminPageSize = 20
	maxAdminPageSize     = 200
)

// Service 实现 extension.Module。数据库连接在 Initialize 阶段注入。
type Service struct {
	store noticeStore
	now   func() time.Time
}

var _ extension.Module = (*Service)(nil)

func New() *Service {
	return &Service{now: time.Now}
}

func (s *Service) Initialize(_ context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("运营公告模块初始化失败：数据库连接为空")
	}
	s.store = &postgresStore{pool: services.Pool}
	if s.now == nil {
		s.now = time.Now
	}
	return extension.Bindings{}, nil
}

// RegisterAdmin 注册管理面路由；传入的 router 已挂载在 /api/admin/v1。
func (s *Service) RegisterAdmin(router chi.Router) {
	router.Get("/notices", s.adminListNotices)
	router.Post("/notices", s.adminCreateNotice)
	router.Get("/notices/{id}", s.adminGetNotice)
	router.Patch("/notices/{id}", s.adminPatchNotice)
	router.Delete("/notices/{id}", s.adminDeleteNotice)
}

// RegisterAgent 注册下发与已阅路由；传入的 router 已挂载在 /api/v1 且带登录身份。
//
// 公告必须按人下发：已阅状态是用户维度的事实，匿名请求回答不了“这个人读过没有”。
func (s *Service) RegisterAgent(router chi.Router) {
	router.Get("/notices/active", s.agentActiveNotices)
	router.Post("/notices/{id}/read", s.agentMarkNoticeRead)
}

// RegisterPublic 只开一条 critical 旁路：登录态不可用时，客户端仍能知道服务是否在故障。
//
// 其它级别不放出来——它们不紧急，且公开通道无法按人过滤已阅，会让已确认过的通知反复弹出。
func (s *Service) RegisterPublic(router chi.Router) {
	router.Get("/api/v1/notices/critical", s.publicCriticalNotices)
}

func (s *Service) RegisterAuth(chi.Router) {}
func (s *Service) Run(context.Context)      {}
func (s *Service) Close() error             { return nil }

func (s *Service) ready(w http.ResponseWriter, r *http.Request) bool {
	if s.store != nil {
		return true
	}
	resource.Fail(r.Context(), w, &resource.Error{
		Status:  http.StatusInternalServerError,
		Code:    "notices_unavailable",
		Message: "运营公告服务暂不可用",
	})
	return false
}