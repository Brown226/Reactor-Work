package proxy

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestProxyConvertsAnthropicRequestToOpenAIUpstream(t *testing.T) {
	var gotPath, gotBody, gotAPIKey string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAPIKey = r.Header.Get("X-Api-Key")
		body, _ := io.ReadAll(r.Body)
		gotBody = string(body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id":"chat_1","model":"up-model","choices":[{"index":0,"message":{"role":"assistant","content":"hello"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}`)
	}))
	defer upstream.Close()

	usage := &usageRecorderStub{calls: make(chan Call, 1)}
	p := NewProxy(ResolverFunc(func(context.Context, string, string) (Target, error) {
		target := testTarget(upstream.URL + "/v1")
		target.Protocol = protocolChat
		target.UpstreamModel = "up-model"
		return target, nil
	}), discardLogger()).WithUsageRecorder(usage)

	req := newProxyRequest(http.MethodPost, "/v1/messages", strings.NewReader(`{
		"model":"model-1","max_tokens":64,"system":"sys",
		"messages":[{"role":"user","content":[{"type":"text","text":"hi"},{"type":"image","source":{"type":"url","url":"https://img.example/x.png"}}]}]
	}`))
	req.Header.Set("Authorization", "Bearer runtime-secret")
	recorder := httptest.NewRecorder()
	p.ServeHTTP(recorder, req)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", recorder.Code, recorder.Body.String())
	}
	if gotPath != "/v1/chat/completions" {
		t.Fatalf("upstream path = %q", gotPath)
	}
	if !strings.Contains(gotBody, `"model":"up-model"`) || !strings.Contains(gotBody, `"role":"system"`) || !strings.Contains(gotBody, `"image_url"`) {
		t.Fatalf("upstream 未收到转换后的请求: %s", gotBody)
	}
	if gotAPIKey == "" {
		t.Fatal("未向上游注入 Target 鉴权")
	}
	var response map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response["type"] != "message" || response["role"] != "assistant" {
		t.Fatalf("客户端回执未转换为 Anthropic: %s", recorder.Body.String())
	}
	content := response["content"].([]any)
	if content[0].(map[string]any)["text"] != "hello" {
		t.Fatalf("content = %#v", content)
	}
	select {
	case call := <-usage.calls:
		if !call.Known || call.InputTokens != 10 || call.OutputTokens != 2 || call.RequestID != "chat_1" {
			t.Fatalf("usage = %#v", call)
		}
	case <-time.After(time.Second):
		t.Fatal("未记录 usage")
	}
}

func TestProxyConvertsOpenAIStreamToAnthropicUpstream(t *testing.T) {
	var gotPath, gotBody, gotVersion string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotVersion = r.Header.Get("anthropic-version")
		body, _ := io.ReadAll(r.Body)
		gotBody = string(body)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w,
			"event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_1\",\"model\":\"claude\",\"usage\":{\"input_tokens\":5}}}\n\n"+
				"event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n"+
				"event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"hi\"}}\n\n"+
				"event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n"+
				"event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\",\"stop_sequence\":null},\"usage\":{\"output_tokens\":2}}\n\n"+
				"event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
	}))
	defer upstream.Close()

	usage := &usageRecorderStub{calls: make(chan Call, 1)}
	p := NewProxy(ResolverFunc(func(context.Context, string, string) (Target, error) {
		target := testTarget(upstream.URL + "/v1")
		target.Protocol = protocolAnthropic
		return target, nil
	}), discardLogger()).WithUsageRecorder(usage)

	req := newProxyRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(`{"model":"model-1","stream":true,"messages":[{"role":"system","content":"sys"},{"role":"user","content":"hi"}]}`))
	req.Header.Set("Authorization", "Bearer runtime-secret")
	recorder := httptest.NewRecorder()
	p.ServeHTTP(recorder, req)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", recorder.Code, recorder.Body.String())
	}
	if gotPath != "/v1/messages" || gotVersion != anthropicDefaultVersion {
		t.Fatalf("upstream path/version = %q/%q", gotPath, gotVersion)
	}
	if !strings.Contains(gotBody, `"max_tokens":4096`) || !strings.Contains(gotBody, `"system":"sys"`) {
		t.Fatalf("upstream 请求转换错误: %s", gotBody)
	}
	text := recorder.Body.String()
	for _, want := range []string{`"role":"assistant"`, `"content":"hi"`, `"finish_reason":"stop"`, "data: [DONE]"} {
		if !strings.Contains(text, want) {
			t.Fatalf("客户端流缺少 %q:\n%s", want, text)
		}
	}
	if err := p.Wait(t.Context()); err != nil {
		t.Fatal(err)
	}
	select {
	case call := <-usage.calls:
		if !call.Known || call.InputTokens != 5 || call.OutputTokens != 2 || call.TerminalEvent != "message_stop" || call.RequestID != "msg_1" {
			t.Fatalf("usage = %#v", call)
		}
	case <-time.After(time.Second):
		t.Fatal("未记录流式 usage")
	}
}

func TestProxySameProtocolDoesNotConvert(t *testing.T) {
	const requestBody = `{"model":"model-1","messages":[{"role":"user","content":"hi"}]}`
	const responseBody = `{"id":"m","usage":{"input_tokens":1,"output_tokens":2}}`
	var gotBody string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		gotBody = string(body)
		_, _ = io.WriteString(w, responseBody)
	}))
	defer upstream.Close()
	p := NewProxy(ResolverFunc(func(context.Context, string, string) (Target, error) {
		target := testTarget(upstream.URL + "/v1")
		target.Protocol = protocolAnthropic
		return target, nil
	}), discardLogger())
	req := newProxyRequest(http.MethodPost, "/v1/messages", strings.NewReader(requestBody))
	req.Header.Set("Authorization", "Bearer runtime-secret")
	recorder := httptest.NewRecorder()
	p.ServeHTTP(recorder, req)
	if recorder.Code != http.StatusOK || gotBody != requestBody || recorder.Body.String() != responseBody {
		t.Fatalf("同协议发生了转换: status=%d upstream=%q client=%q", recorder.Code, gotBody, recorder.Body.String())
	}
}

func TestProxyRejectsUnconvertibleFieldBeforeUpstream(t *testing.T) {
	var calls atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		_, _ = io.WriteString(w, `{}`)
	}))
	defer upstream.Close()
	p := NewProxy(ResolverFunc(func(context.Context, string, string) (Target, error) {
		target := testTarget(upstream.URL + "/v1")
		target.Protocol = protocolChat
		return target, nil
	}), discardLogger())
	req := newProxyRequest(http.MethodPost, "/v1/messages", strings.NewReader(`{"model":"model-1","max_tokens":1,"thinking":{"type":"enabled"},"messages":[{"role":"user","content":"hi"}]}`))
	req.Header.Set("Authorization", "Bearer runtime-secret")
	recorder := httptest.NewRecorder()
	p.ServeHTTP(recorder, req)
	if recorder.Code != http.StatusBadRequest || !strings.Contains(recorder.Body.String(), `"invalid_request_error"`) || !strings.Contains(recorder.Body.String(), "thinking") {
		t.Fatalf("status=%d body=%s", recorder.Code, recorder.Body.String())
	}
	if calls.Load() != 0 {
		t.Fatal("不支持的字段不应打到上游")
	}
}

func TestProxyPassesThroughUpstreamError(t *testing.T) {
	const errorBody = `{"error":{"type":"rate_limit_error","message":"slow down"}}`
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = io.WriteString(w, errorBody)
	}))
	defer upstream.Close()
	p := NewProxy(ResolverFunc(func(context.Context, string, string) (Target, error) {
		target := testTarget(upstream.URL + "/v1")
		target.Protocol = protocolChat
		return target, nil
	}), discardLogger())
	req := newProxyRequest(http.MethodPost, "/v1/messages", strings.NewReader(`{"model":"model-1","max_tokens":1,"messages":[{"role":"user","content":"hi"}]}`))
	req.Header.Set("Authorization", "Bearer runtime-secret")
	recorder := httptest.NewRecorder()
	p.ServeHTTP(recorder, req)
	if recorder.Code != http.StatusTooManyRequests || recorder.Body.String() != errorBody {
		t.Fatalf("上游错误未透传: status=%d body=%s", recorder.Code, recorder.Body.String())
	}
}

func TestProxyReportsNonStreamConversionFailure(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{"id":"x","choices":[{"message":{"role":"assistant","content":[{"type":"image_url","image_url":{"url":"https://x"}}]},"finish_reason":"stop"}]}`)
	}))
	defer upstream.Close()
	p := NewProxy(ResolverFunc(func(context.Context, string, string) (Target, error) {
		target := testTarget(upstream.URL + "/v1")
		target.Protocol = protocolChat
		return target, nil
	}), discardLogger())
	req := newProxyRequest(http.MethodPost, "/v1/messages", strings.NewReader(`{"model":"model-1","max_tokens":1,"messages":[{"role":"user","content":"hi"}]}`))
	req.Header.Set("Authorization", "Bearer runtime-secret")
	recorder := httptest.NewRecorder()
	p.ServeHTTP(recorder, req)
	if recorder.Code != http.StatusBadGateway || !strings.Contains(recorder.Body.String(), `"api_error"`) || !strings.Contains(recorder.Body.String(), "无法转换") {
		t.Fatalf("status=%d body=%s", recorder.Code, recorder.Body.String())
	}
}
