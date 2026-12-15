package reactoranalytics

import (
	"context"
	"net/http"
	"sync"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

const (
	defaultGlobalQueryLimit  = 8
	defaultSourceQueryLimit  = 2
	defaultQueryQueueTimeout = 5 * time.Second
)

var errQueryBusy = &resource.Error{
	Status:  http.StatusTooManyRequests,
	Code:    "query_busy",
	Message: "问数查询排队超时，请稍后重试",
}

// queryLimiter 限制同时打到外部数据源的查询数量：全局一个池，每个数据源一个池。
// 目的不是追求高吞吐，而是避免一次批量回归或多人同时提问把业务库打满。
type queryLimiter struct {
	global       chan struct{}
	sourceLimit  int
	queueTimeout time.Duration

	mu      sync.Mutex
	sources map[string]chan struct{}
}

func newQueryLimiter(global, perSource int, queueTimeout time.Duration) *queryLimiter {
	if global < 1 {
		global = 1
	}
	if perSource < 1 {
		perSource = 1
	}
	return &queryLimiter{
		global:       make(chan struct{}, global),
		sourceLimit:  perSource,
		queueTimeout: queueTimeout,
		sources:      make(map[string]chan struct{}),
	}
}

func newDefaultQueryLimiter() *queryLimiter {
	return newQueryLimiter(defaultGlobalQueryLimit, defaultSourceQueryLimit, defaultQueryQueueTimeout)
}

func (l *queryLimiter) source(sourceID string) chan struct{} {
	l.mu.Lock()
	defer l.mu.Unlock()
	limit, ok := l.sources[sourceID]
	if !ok {
		limit = make(chan struct{}, l.sourceLimit)
		l.sources[sourceID] = limit
	}
	return limit
}

// acquire 先占全局名额，再占数据源名额；任一环节排队超过 queueTimeout 就整体放弃。
// 返回的 release 必须且只能调用一次。
func (l *queryLimiter) acquire(ctx context.Context, sourceID string) (func(), error) {
	if !takeSlot(ctx, l.global, l.queueTimeout) {
		return nil, errQueryBusy
	}
	source := l.source(sourceID)
	if !takeSlot(ctx, source, l.queueTimeout) {
		<-l.global
		return nil, errQueryBusy
	}
	var once sync.Once
	return func() {
		once.Do(func() {
			<-source
			<-l.global
		})
	}, nil
}

func takeSlot(ctx context.Context, slots chan struct{}, timeout time.Duration) bool {
	if timeout <= 0 {
		select {
		case slots <- struct{}{}:
			return true
		case <-ctx.Done():
			return false
		}
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case slots <- struct{}{}:
		return true
	case <-ctx.Done():
		return false
	case <-timer.C:
		return false
	}
}
