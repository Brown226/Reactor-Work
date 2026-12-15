package reactoranalytics

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func TestQueryLimiterRejectsSameSourceBeyondLimit(t *testing.T) {
	limiter := newQueryLimiter(4, 1, 40*time.Millisecond)
	release, err := limiter.acquire(context.Background(), "source-a")
	if err != nil {
		t.Fatalf("first acquire: %v", err)
	}
	if _, err := limiter.acquire(context.Background(), "source-a"); err == nil {
		t.Fatal("second acquire on the same source should time out")
	} else {
		var appErr *resource.Error
		if !errors.As(err, &appErr) || appErr.Code != "query_busy" {
			t.Fatalf("unexpected error: %v", err)
		}
	}
	release()
	again, err := limiter.acquire(context.Background(), "source-a")
	if err != nil {
		t.Fatalf("acquire after release: %v", err)
	}
	again()
}

func TestQueryLimiterGlobalLimit(t *testing.T) {
	limiter := newQueryLimiter(1, 2, 40*time.Millisecond)
	release, err := limiter.acquire(context.Background(), "source-a")
	if err != nil {
		t.Fatalf("first acquire: %v", err)
	}
	defer release()
	if _, err := limiter.acquire(context.Background(), "source-b"); err == nil {
		t.Fatal("global limit should reject a second source")
	}
}

func TestQueryLimiterDifferentSourcesAreIndependent(t *testing.T) {
	limiter := newQueryLimiter(4, 1, 40*time.Millisecond)
	releaseA, err := limiter.acquire(context.Background(), "source-a")
	if err != nil {
		t.Fatalf("acquire a: %v", err)
	}
	defer releaseA()
	releaseB, err := limiter.acquire(context.Background(), "source-b")
	if err != nil {
		t.Fatalf("acquire b: %v", err)
	}
	releaseB()
}

func TestQueryLimiterRespectsCanceledContext(t *testing.T) {
	limiter := newQueryLimiter(1, 1, time.Second)
	release, err := limiter.acquire(context.Background(), "source-a")
	if err != nil {
		t.Fatalf("first acquire: %v", err)
	}
	defer release()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := limiter.acquire(ctx, "source-b"); err == nil {
		t.Fatal("canceled context should not acquire")
	}
}
