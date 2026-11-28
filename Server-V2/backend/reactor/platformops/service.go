// Package reactorplatformops 提供只读的双平台运营聚合与统计接口。
package reactorplatformops

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	metricsTimeZoneEnv = "REACTOR_METRICS_TZ"
	defaultMetricsZone = "Asia/Shanghai"
)

// Service 实现 extension.Module。本模块只读聚合，不新增事实表，也不后台写入。
type Service struct {
	pool *pgxpool.Pool
	now  func() time.Time
	loc  *time.Location
}

var _ extension.Module = (*Service)(nil)

func New() *Service {
	location := resolveMetricsLocation()
	return &Service{now: time.Now, loc: location}
}

// NewWithPool 供不经过 extension 装配的测试或脚本使用。
func NewWithPool(pool *pgxpool.Pool) *Service {
	service := New()
	service.pool = pool
	return service
}

// WithNow 覆盖服务端时间，主要供确定性测试使用。
func (s *Service) WithNow(now func() time.Time) *Service {
	if now != nil {
		s.now = now
	}
	return s
}

// WithLocation 覆盖聚合时区，主要供确定性测试使用。
func (s *Service) WithLocation(location *time.Location) *Service {
	if location != nil {
		s.loc = location
	}
	return s
}

func resolveMetricsLocation() *time.Location {
	name := strings.TrimSpace(os.Getenv(metricsTimeZoneEnv))
	if name == "" {
		name = defaultMetricsZone
	}
	location, err := time.LoadLocation(name)
	if err != nil {
		slog.Warn("平台运营时区配置无效，回退默认时区",
			"module", "reactor.platformops", "env", metricsTimeZoneEnv, "value", name, "error", err)
		location, err = time.LoadLocation(defaultMetricsZone)
		if err != nil {
			return time.UTC
		}
	}
	return location
}

func (s *Service) Initialize(_ context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("平台运营模块缺少数据库连接池")
	}
	s.pool = services.Pool
	return extension.Bindings{}, nil
}

func (s *Service) RegisterAdmin(router chi.Router) {
	s.registerAdmin(router)
}

func (s *Service) RegisterAgent(chi.Router)  {}
func (s *Service) RegisterPublic(chi.Router) {}
func (s *Service) RegisterAuth(chi.Router)   {}
func (s *Service) Run(context.Context)       {}
func (s *Service) Close() error              { return nil }

func (s *Service) requirePool(w http.ResponseWriter, r *http.Request) bool {
	if s.pool != nil {
		return true
	}
	resource.Fail(r.Context(), w, &resource.Error{
		Status:  http.StatusInternalServerError,
		Code:    "platform_ops_unavailable",
		Message: "平台运营服务暂不可用",
	})
	return false
}

func (s *Service) generatedAt() time.Time {
	if s.now == nil {
		return time.Now().UTC()
	}
	return s.now().UTC()
}

func (s *Service) location() *time.Location {
	if s.loc == nil {
		return time.UTC
	}
	return s.loc
}
