// Package reactorquotaalert 提供额度阈值规则、周期预警事件与后台评估。
package reactorquotaalert

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	quotaAlertIntervalEnv = "MONKEYAI_QUOTA_ALERT_INTERVAL"
	defaultQuotaInterval  = 5 * time.Minute
	defaultInitialDelay   = 30 * time.Second
)

// Service 实现 extension.Module。
type Service struct {
	pool         *pgxpool.Pool
	now          func() time.Time
	initialDelay time.Duration
	interval     time.Duration

	mu        sync.Mutex
	cancel    context.CancelFunc
	closed    chan struct{}
	closeOnce sync.Once
}

var _ extension.Module = (*Service)(nil)

func New() *Service {
	service := &Service{
		now:          time.Now,
		initialDelay: defaultInitialDelay,
		interval:     defaultQuotaInterval,
		closed:       make(chan struct{}),
	}
	if raw := strings.TrimSpace(os.Getenv(quotaAlertIntervalEnv)); raw != "" {
		if value, err := time.ParseDuration(raw); err == nil && value > 0 {
			service.interval = value
		}
	}
	return service
}

// NewWithPool 供不经过 extension 装配的测试或脚本使用。
func NewWithPool(pool *pgxpool.Pool) *Service {
	service := New()
	service.pool = pool
	return service
}

// WithSchedule 覆盖启动延迟和评估间隔，供测试或运维调试使用。
func (s *Service) WithSchedule(initialDelay, interval time.Duration) *Service {
	if initialDelay >= 0 {
		s.initialDelay = initialDelay
	}
	if interval > 0 {
		s.interval = interval
	}
	return s
}

// WithNow 覆盖评估时钟，主要供确定性测试使用。
func (s *Service) WithNow(now func() time.Time) *Service {
	if now != nil {
		s.now = now
	}
	return s
}

func (s *Service) Initialize(_ context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("额度预警模块初始化失败：数据库连接为空")
	}
	s.pool = services.Pool
	return extension.Bindings{}, nil
}

func (s *Service) RegisterAdmin(router chi.Router) {
	s.registerAdmin(router)
}

func (s *Service) RegisterAgent(router chi.Router) {
	s.registerAgent(router)
}

func (s *Service) RegisterPublic(chi.Router) {}
func (s *Service) RegisterAuth(chi.Router)   {}

// Run 在启动延迟后执行首次评估，随后按环境变量配置的间隔循环。
func (s *Service) Run(ctx context.Context) {
	if s.pool == nil {
		return
	}
	s.mu.Lock()
	if s.cancel != nil {
		s.mu.Unlock()
		return
	}
	runCtx, cancel := context.WithCancel(ctx)
	s.cancel = cancel
	s.mu.Unlock()
	defer func() {
		cancel()
		s.mu.Lock()
		s.cancel = nil
		s.mu.Unlock()
	}()

	timer := time.NewTimer(s.initialDelay)
	defer timer.Stop()
	select {
	case <-runCtx.Done():
		return
	case <-s.closed:
		return
	case <-timer.C:
	}
	s.evaluateAndLog(runCtx)

	ticker := time.NewTicker(s.interval)
	defer ticker.Stop()
	for {
		select {
		case <-runCtx.Done():
			return
		case <-s.closed:
			return
		case <-ticker.C:
			s.evaluateAndLog(runCtx)
		}
	}
}

func (s *Service) evaluateAndLog(ctx context.Context) {
	if _, err := s.evaluate(ctx); err != nil && ctx.Err() == nil {
		slog.WarnContext(ctx, "额度预警评估失败",
			"module", "reactor.quotaalert", "operation", "evaluate", "error", err)
	}
}

// Close 停止定时器并取消正在执行的评估。
func (s *Service) Close() error {
	s.closeOnce.Do(func() {
		close(s.closed)
	})
	s.mu.Lock()
	cancel := s.cancel
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return nil
}

func (s *Service) requirePool(w http.ResponseWriter, r *http.Request) bool {
	if s.pool != nil {
		return true
	}
	resource.Fail(r.Context(), w, &resource.Error{
		Status:  http.StatusInternalServerError,
		Code:    "quota_alert_unavailable",
		Message: "额度预警服务暂不可用",
	})
	return false
}
