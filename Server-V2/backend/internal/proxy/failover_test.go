package proxy

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
)

type failoverBilling struct {
	mu         sync.Mutex
	switchErr  error
	switched   []string
	finished   []Call
	beginCount int
}

func (b *failoverBilling) Begin(context.Context, Target, BillingRequest) (Reservation, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.beginCount++
	return Reservation{ID: "transaction-1"}, nil
}
func (b *failoverBilling) Start(context.Context, string) error { return nil }
func (b *failoverBilling) SwitchModel(_ context.Context, _ string, executed string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.switchErr != nil {
		return b.switchErr
	}
	b.switched = append(b.switched, executed)
	return nil
}
func (b *failoverBilling) Finish(_ context.Context, _ string, call Call) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.finished = append(b.finished, call)
	return nil
}
func (b *failoverBilling) snapshot() (int, []string, []Call) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.beginCount, append([]string(nil), b.switched...), append([]Call(nil), b.finished...)
}

type fallbackAudit struct {
	mu     sync.Mutex
	events []FallbackEvent
}

func (a *fallbackAudit) RecordFallback(_ context.Context, event FallbackEvent) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.events = append(a.events, event)
	return nil
}

func systemTarget(id, baseURL, protocol, kind string) Target {
	return Target{
		ModelID:          id,
		UserID:           "user-1",
		OwnershipType:    "system",
		Protocol:         protocol,
		Kind:             kind,
		CreditMultiplier: 1,
		UpstreamModel:    "upstream-" + id,
		BaseURL:          baseURL,
		APIKey:           "key-" + id,
	}
}

func runFailover(t *testing.T, primary, fallback Target, primaryHandler, fallbackHandler http.HandlerFunc, billing Billing) (*httptest.ResponseRecorder, *Proxy, *int32, *int32, *fallbackAudit) {
	t.Helper()
	var primaryCalls, fallbackCalls int32
	primaryServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&primaryCalls, 1)
		primaryHandler(w, r)
	}))
	t.Cleanup(primaryServer.Close)
	fallbackServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&fallbackCalls, 1)
		fallbackHandler(w, r)
	}))
	t.Cleanup(fallbackServer.Close)
	primary.BaseURL = primaryServer.URL + "/v1"
	fallback.BaseURL = fallbackServer.URL + "/v1"
	primary.Fallback = &fallback
	audit := &fallbackAudit{}
	var logs bytes.Buffer
	p := NewProxy(ResolverFunc(func(_ context.Context, _ string, requested string) (Target, error) {
		if requested == fallback.ModelID {
			if fallback.APIKey == "" {
				return Target{}, errors.New("fallback hidden")
			}
			return fallback, nil
		}
		return primary, nil
	}), logging.New(&logs, slog.LevelDebug)).WithBilling(billing).WithFallbackObserver(audit)
	body := `{"model":"requested","messages":[{"role":"user","content":"hi"}]}`
	req := newProxyRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer runtime-secret")
	recorder := httptest.NewRecorder()
	p.ServeHTTP(recorder, req)
	if recorder.Code == http.StatusBadGateway {
		t.Logf("proxy logs: %s", logs.String())
	}
	if err := p.Wait(context.Background()); err != nil {
		t.Fatal(err)
	}
	return recorder, p, &primaryCalls, &fallbackCalls, audit
}

func okFallback(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	if !strings.Contains(string(body), `"model":"upstream-fallback-id"`) {
		http.Error(w, "fallback model not rewritten", http.StatusInternalServerError)
		return
	}
	if r.Header.Get("Authorization") != "Bearer key-fallback-id" {
		http.Error(w, "fallback key missing", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = io.WriteString(w, `{"id":"fallback-call","usage":{"prompt_tokens":4,"completion_tokens":2}}`)
}

func TestProxyFailoverOn429RecordsExecutedModel(t *testing.T) {
	billing := &failoverBilling{}
	primary := systemTarget("primary-id", "", "openai_chat_completions", "text")
	fallback := systemTarget("fallback-id", "", "openai_chat_completions", "text")
	recorder, _, primaryCalls, fallbackCalls, audit := runFailover(t, primary, fallback,
		func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = io.WriteString(w, "primary limited")
		}, okFallback, billing)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), "fallback-call") {
		t.Fatalf("客户端未收到备用响应: %d %s", recorder.Code, recorder.Body.String())
	}
	if atomic.LoadInt32(primaryCalls) != 1 || atomic.LoadInt32(fallbackCalls) != 1 {
		t.Fatalf("上游次数 primary=%d fallback=%d", atomic.LoadInt32(primaryCalls), atomic.LoadInt32(fallbackCalls))
	}
	beginCount, switched, finished := billing.snapshot()
	if beginCount != 1 || len(switched) != 1 || switched[0] != "fallback-id" {
		t.Fatalf("计费切换异常: begin=%d switched=%v", beginCount, switched)
	}
	if len(finished) != 1 || finished[0].RequestedModelID != "primary-id" || finished[0].ExecutedModelID != "fallback-id" {
		t.Fatalf("结算未记录实际模型: %+v", finished)
	}
	if len(audit.events) != 1 || audit.events[0].Executed.ModelID != "fallback-id" || audit.events[0].UpstreamStatus != http.StatusTooManyRequests {
		t.Fatalf("审计未记录实际模型: %+v", audit.events)
	}
}

func TestProxyFailoverOn5xx(t *testing.T) {
	billing := &failoverBilling{}
	primary := systemTarget("primary-id", "", "openai_chat_completions", "text")
	fallback := systemTarget("fallback-id", "", "openai_chat_completions", "text")
	recorder, _, _, fallbackCalls, _ := runFailover(t, primary, fallback,
		func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusBadGateway)
		}, okFallback, billing)
	if recorder.Code != http.StatusOK || atomic.LoadInt32(fallbackCalls) != 1 {
		t.Fatalf("5xx 未切换: %d %s", recorder.Code, recorder.Body.String())
	}
}

func TestProxyDoesNotFailoverOn4xx(t *testing.T) {
	billing := &failoverBilling{}
	primary := systemTarget("primary-id", "", "openai_chat_completions", "text")
	fallback := systemTarget("fallback-id", "", "openai_chat_completions", "text")
	recorder, _, _, fallbackCalls, _ := runFailover(t, primary, fallback,
		func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "bad request", http.StatusBadRequest)
		}, okFallback, billing)
	if recorder.Code != http.StatusBadRequest || atomic.LoadInt32(fallbackCalls) != 0 {
		t.Fatalf("4xx 不应切换: %d %s", recorder.Code, recorder.Body.String())
	}
	_, switched, _ := billing.snapshot()
	if len(switched) != 0 {
		t.Fatalf("4xx 不应切换计费: %v", switched)
	}
}

func TestProxyDoesNotFailoverAfterStreamOutput(t *testing.T) {
	billing := &failoverBilling{}
	primary := systemTarget("primary-id", "", "openai_chat_completions", "text")
	fallback := systemTarget("fallback-id", "", "openai_chat_completions", "text")
	recorder, _, _, fallbackCalls, _ := runFailover(t, primary, fallback,
		func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: {\"id\":\"primary-stream\",\"choices\":[{\"delta\":{\"content\":\"hello\"}}]}\n\n")
		}, okFallback, billing)
	if !strings.Contains(recorder.Body.String(), "primary-stream") || atomic.LoadInt32(fallbackCalls) != 0 {
		t.Fatalf("流式已输出仍发生切换: %d %s", recorder.Code, recorder.Body.String())
	}
}

func TestProxyDoesNotFailoverWhenFallbackInvisible(t *testing.T) {
	billing := &failoverBilling{}
	primary := systemTarget("primary-id", "", "openai_chat_completions", "text")
	fallback := systemTarget("fallback-id", "", "openai_chat_completions", "text")
	fallback.APIKey = ""
	primary.Fallback = &fallback
	primaryServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	t.Cleanup(primaryServer.Close)
	fallbackServer := httptest.NewServer(http.HandlerFunc(okFallback))
	t.Cleanup(fallbackServer.Close)
	primary.BaseURL = primaryServer.URL + "/v1"
	fallback.BaseURL = fallbackServer.URL + "/v1"
	p := NewProxy(ResolverFunc(func(_ context.Context, _ string, requested string) (Target, error) {
		if requested == fallback.ModelID {
			return Target{}, errors.New("fallback hidden")
		}
		return primary, nil
	}), discardLogger()).WithBilling(billing)
	req := newProxyRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(`{"model":"x"}`))
	req.Header.Set("Authorization", "Bearer key")
	recorder := httptest.NewRecorder()
	p.ServeHTTP(recorder, req)
	if err := p.Wait(context.Background()); err != nil {
		t.Fatal(err)
	}
	if recorder.Code != http.StatusTooManyRequests {
		t.Fatalf("备用不可见应返回主错误: %d %s", recorder.Code, recorder.Body.String())
	}
	_, switched, _ := billing.snapshot()
	if len(switched) != 0 {
		t.Fatalf("备用不可见仍切换: %v", switched)
	}
}

func TestProxyDoesNotFailoverToDifferentProtocol(t *testing.T) {
	billing := &failoverBilling{}
	primary := systemTarget("primary-id", "", "openai_chat_completions", "text")
	fallback := systemTarget("fallback-id", "", "anthropic", "text")
	recorder, _, _, fallbackCalls, _ := runFailover(t, primary, fallback,
		func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusTooManyRequests)
		}, okFallback, billing)
	if recorder.Code != http.StatusTooManyRequests || atomic.LoadInt32(fallbackCalls) != 0 {
		t.Fatalf("跨协议不应切换: %d %s", recorder.Code, recorder.Body.String())
	}
}

func TestProxyDoesNotFailoverWithoutConfiguration(t *testing.T) {
	billing := &failoverBilling{}
	primary := systemTarget("primary-id", "", "openai_chat_completions", "text")
	primaryServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	t.Cleanup(primaryServer.Close)
	primary.BaseURL = primaryServer.URL + "/v1"
	p := NewProxy(ResolverFunc(func(context.Context, string, string) (Target, error) {
		return primary, nil
	}), discardLogger()).WithBilling(billing)
	req := newProxyRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(`{"model":"x"}`))
	req.Header.Set("Authorization", "Bearer key")
	recorder := httptest.NewRecorder()
	p.ServeHTTP(recorder, req)
	if err := p.Wait(context.Background()); err != nil {
		t.Fatal(err)
	}
	if recorder.Code != http.StatusTooManyRequests {
		t.Fatalf("未配置 fallback 应保持原行为: %d %s", recorder.Code, recorder.Body.String())
	}
	_, switched, _ := billing.snapshot()
	if len(switched) != 0 {
		t.Fatalf("未配置 fallback 仍切换: %v", switched)
	}
}

func TestProxyFallbackOnlyOnce(t *testing.T) {
	billing := &failoverBilling{}
	primary := systemTarget("primary-id", "", "openai_chat_completions", "text")
	fallback := systemTarget("fallback-id", "", "openai_chat_completions", "text")
	recorder, _, _, fallbackCalls, _ := runFailover(t, primary, fallback,
		func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusTooManyRequests)
		},
		func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = io.WriteString(w, "fallback unavailable")
		}, billing)
	if recorder.Code != http.StatusServiceUnavailable || atomic.LoadInt32(fallbackCalls) != 1 {
		t.Fatalf("备用再次失败只应尝试一次: %d %s", recorder.Code, recorder.Body.String())
	}
	_, switched, _ := billing.snapshot()
	if len(switched) != 1 {
		t.Fatalf("只应切换一次: %v", switched)
	}
	_, _, finished := billing.snapshot()
	if len(finished) != 1 || !finished[0].Known || finished[0].ExecutedModelID != "fallback-id" {
		t.Fatalf("备用 5xx 应按零用量释放并记录实际模型: %+v", finished)
	}
}

func TestProxyDoesNotExecuteFallbackWhenBillingSwitchFails(t *testing.T) {
	billing := &failoverBilling{switchErr: errors.New("billing unavailable")}
	primary := systemTarget("primary-id", "", "openai_chat_completions", "text")
	fallback := systemTarget("fallback-id", "", "openai_chat_completions", "text")
	recorder, _, _, fallbackCalls, _ := runFailover(t, primary, fallback,
		func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusTooManyRequests)
		}, okFallback, billing)
	if recorder.Code != http.StatusTooManyRequests || atomic.LoadInt32(fallbackCalls) != 0 {
		t.Fatalf("计费切换失败时不应执行备用模型: %d %s", recorder.Code, recorder.Body.String())
	}
	beginCount, switched, finished := billing.snapshot()
	if beginCount != 1 || len(switched) != 0 || len(finished) != 1 || finished[0].ExecutedModelID != "primary-id" {
		t.Fatalf("计费切换失败后的账务异常: begin=%d switched=%v finished=%+v", beginCount, switched, finished)
	}
}
