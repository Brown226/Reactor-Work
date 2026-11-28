package proxy

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
)

func TestRerankRejectsStreaming(t *testing.T) {
	if got := validateRerankRequest(requestMeta{Stream: true}); got == nil || got.Code != "rerank_stream_unsupported" || got.Param != "stream" {
		t.Fatalf("validation = %+v", got)
	}
	if got := validateRerankRequest(requestMeta{Stream: false}); got != nil {
		t.Fatalf("非流式请求被拒绝: %+v", got)
	}
}

func TestRerankProxyForwardAndRecordsUsage(t *testing.T) {
	var gotPath, gotModel, gotAuthorization, gotAPIKey string
	var gotBody map[string]json.RawMessage
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuthorization = r.Header.Get("Authorization")
		gotAPIKey = r.Header.Get("X-Api-Key")
		if err := json.NewDecoder(r.Body).Decode(&gotBody); err != nil {
			t.Error(err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id":"rerank-1","results":[{"index":0,"relevance_score":0.99}],"usage":{"prompt_tokens":42,"total_tokens":42}}`)
	}))
	t.Cleanup(upstream.Close)

	usage := &usageRecorderStub{calls: make(chan Call, 1)}
	var gotCredential, gotRequestedModel string
	p := NewProxy(ResolverFunc(func(_ context.Context, credential, requestedModel string) (Target, error) {
		gotCredential, gotRequestedModel = credential, requestedModel
		return Target{
			ModelID:       "model-rerank",
			Kind:          "rerank",
			UserID:        "user-1",
			UpstreamModel: "BAAI/bge-reranker-v2-m3",
			Protocol:      "cohere_rerank",
			BaseURL:       upstream.URL + "/v1",
			APIKey:        "upstream-secret",
		}, nil
	}), discardLogger()).WithUsageRecorder(usage)
	router := chi.NewRouter()
	p.Register(router)

	body := `{"model":"client-alias@model-rerank","query":"hello","documents":["a","b"],"top_n":1}`
	req := newProxyRequest(http.MethodPost, "/v1/rerank", strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer client-key")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if gotCredential != "client-key" || gotRequestedModel != "client-alias@model-rerank" {
		t.Fatalf("resolver credential=%q model=%q", gotCredential, gotRequestedModel)
	}
	if gotPath != "/v1/rerank" || gotAuthorization != "Bearer upstream-secret" || gotAPIKey != "upstream-secret" {
		t.Fatalf("upstream path=%q authorization=%q x-api-key=%q", gotPath, gotAuthorization, gotAPIKey)
	}
	if gotModel = string(gotBody["model"]); gotModel != `"BAAI/bge-reranker-v2-m3"` {
		t.Fatalf("upstream model=%s", gotModel)
	}
	if string(gotBody["query"]) != `"hello"` || string(gotBody["documents"]) != `["a","b"]` || string(gotBody["top_n"]) != "1" {
		t.Fatalf("请求字段被改写: %+v", gotBody)
	}
	if !strings.Contains(rec.Body.String(), `"relevance_score":0.99`) {
		t.Fatalf("上游响应未被保留: %s", rec.Body.String())
	}
	if err := p.Wait(t.Context()); err != nil {
		t.Fatal(err)
	}
	select {
	case call := <-usage.calls:
		if call.ModelID != "model-rerank" || call.InputTokens != 42 || call.OutputTokens != 0 || !call.Known || call.Result != "succeeded" {
			t.Fatalf("usage = %+v", call)
		}
	case <-time.After(time.Second):
		t.Fatal("未记录 rerank 用量")
	}
}

func TestRerankProxyPreservesUpstreamErrors(t *testing.T) {
	for _, status := range []int{http.StatusTooManyRequests, http.StatusBadGateway} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			const responseBody = `{"error":{"message":"upstream rejected"}}`
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(status)
				_, _ = io.WriteString(w, responseBody)
			}))
			t.Cleanup(upstream.Close)
			p := NewProxy(ResolverFunc(func(context.Context, string, string) (Target, error) {
				return Target{Protocol: "cohere_rerank", BaseURL: upstream.URL}, nil
			}), discardLogger())
			req := newProxyRequest(http.MethodPost, "/v1/rerank", strings.NewReader(`{"model":"rerank","query":"hello","documents":["a"]}`))
			req.Header.Set("Authorization", "Bearer key")
			rec := httptest.NewRecorder()
			p.ServeHTTP(rec, req)
			if rec.Code != status || rec.Body.String() != responseBody {
				t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
			}
		})
	}
}

func TestRerankProxyRejectsProtocolMismatch(t *testing.T) {
	called := false
	upstream := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		called = true
	}))
	t.Cleanup(upstream.Close)
	p := NewProxy(ResolverFunc(func(context.Context, string, string) (Target, error) {
		return Target{Protocol: "openai_chat_completions", BaseURL: upstream.URL}, nil
	}), discardLogger())
	req := newProxyRequest(http.MethodPost, "/v1/rerank", strings.NewReader(`{"model":"chat","query":"hello","documents":["a"]}`))
	req.Header.Set("Authorization", "Bearer key")
	rec := httptest.NewRecorder()
	p.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest || called {
		t.Fatalf("status=%d upstream_called=%t body=%s", rec.Code, called, rec.Body.String())
	}
}

func TestRerankProxyRejectsStreaming(t *testing.T) {
	called := false
	upstream := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		called = true
	}))
	t.Cleanup(upstream.Close)
	p := NewProxy(ResolverFunc(func(context.Context, string, string) (Target, error) {
		return Target{Protocol: "cohere_rerank", BaseURL: upstream.URL}, nil
	}), discardLogger())
	req := newProxyRequest(http.MethodPost, "/v1/rerank", strings.NewReader(`{"model":"rerank","stream":true,"query":"hello","documents":["a"]}`))
	req.Header.Set("Authorization", "Bearer key")
	rec := httptest.NewRecorder()
	p.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest || called {
		t.Fatalf("status=%d upstream_called=%t body=%s", rec.Code, called, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "rerank_stream_unsupported") {
		t.Fatalf("错误响应缺少 code: %s", rec.Body.String())
	}
}

func TestRerankUsageParsingAndEstimate(t *testing.T) {
	valid := newUsageCaptureForTest("/v1/rerank", false,
		`{"results":[{"index":0,"relevance_score":0.8}],"usage":{"prompt_tokens":9,"total_tokens":9}}`).handleNonStream()
	if !valid.Known || valid.InputTokens != 9 || valid.OutputTokens != 0 || valid.ErrorCode != "" {
		t.Fatalf("valid usage = %+v", valid)
	}

	inputUsage := newUsageCaptureForTest("/v1/rerank", false,
		`{"data":[{"index":0}],"usage":{"input_tokens":7}}`).handleNonStream()
	if !inputUsage.Known || inputUsage.InputTokens != 7 || inputUsage.OutputTokens != 0 {
		t.Fatalf("input usage = %+v", inputUsage)
	}

	capture := newUsageCaptureForTest("/v1/rerank", false,
		`{"results":[{"index":0,"relevance_score":0.8}],"model":"rerank-v1"}`)
	capture.ctx.proxyCtx = &proxyContext{
		target:      Target{UpstreamModel: "rerank-v1", Protocol: "cohere_rerank"},
		requestBody: []byte(`{"model":"alias","query":"hello world","documents":["alpha","beta"]}`),
	}
	estimated := capture.handleNonStream()
	if !estimated.Known || estimated.InputTokens == 0 || estimated.OutputTokens != 0 || estimated.InputSource == "" {
		t.Fatalf("estimated usage = %+v", estimated)
	}
}
