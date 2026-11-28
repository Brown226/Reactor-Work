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

func TestEmbeddingInputValidation(t *testing.T) {
	valid := []string{
		`{"model":"embed","input":"hello"}`,
		`{"model":"embed","input":["hello","world"]}`,
		`{"model":"embed","input":[1,2,3]}`,
		`{"model":"embed","input":[[1,2],[3]]}`,
	}
	for _, body := range valid {
		meta, err := readRequestMeta([]byte(body))
		if err != nil {
			t.Fatal(err)
		}
		if err := validateEmbeddingRequest([]byte(body), meta); err != nil {
			t.Errorf("合法输入被拒绝: %s: %v", body, err)
		}
	}

	tooManyTexts := make([]string, maxEmbeddingInputs+1)
	for i := range tooManyTexts {
		tooManyTexts[i] = `"x"`
	}
	tooManyTokens := make([]string, maxEmbeddingTokenIDs+1)
	for i := range tooManyTokens {
		tooManyTokens[i] = "1"
	}
	invalid := []struct {
		name, body, code, param string
	}{
		{"missing", `{"model":"embed"}`, "embedding_input_required", "input"},
		{"empty string", `{"model":"embed","input":""}`, "embedding_input_empty", "input"},
		{"empty array", `{"model":"embed","input":[]}`, "embedding_input_empty", "input"},
		{"null", `{"model":"embed","input":null}`, "embedding_input_invalid", "input"},
		{"number", `{"model":"embed","input":7}`, "embedding_input_invalid", "input"},
		{"mixed", `{"model":"embed","input":["x",1]}`, "embedding_input_invalid", "input[1]"},
		{"float token", `{"model":"embed","input":[1.5]}`, "embedding_token_invalid", "input[0]"},
		{"negative token", `{"model":"embed","input":[-1]}`, "embedding_token_invalid", "input[0]"},
		{"too many texts", `{"model":"embed","input":[` + strings.Join(tooManyTexts, ",") + `]}`, "embedding_batch_too_large", "input"},
		{"too many tokens", `{"model":"embed","input":[` + strings.Join(tooManyTokens, ",") + `]}`, "embedding_token_array_too_large", "input"},
		{"stream", `{"model":"embed","stream":true,"input":"hello"}`, "embedding_stream_unsupported", "stream"},
	}
	for _, tc := range invalid {
		t.Run(tc.name, func(t *testing.T) {
			meta, err := readRequestMeta([]byte(tc.body))
			if err != nil {
				t.Fatal(err)
			}
			got := validateEmbeddingRequest([]byte(tc.body), meta)
			if got == nil || got.Code != tc.code || got.Param != tc.param {
				t.Fatalf("validation = %+v, want code=%s param=%s", got, tc.code, tc.param)
			}
		})
	}
}

func TestEmbeddingProxyRouteForwardsAndRecordsUsage(t *testing.T) {
	var gotPath, gotModel, gotAuthorization string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuthorization = r.Header.Get("Authorization")
		var body map[string]json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			return
		}
		gotModel = string(body["model"])
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"object":"list","data":[{"object":"embedding","index":0,"embedding":[0.1,0.2]},{"object":"embedding","index":1,"embedding":[0.3,0.4]}],"model":"upstream-embed","usage":{"prompt_tokens":7,"total_tokens":7}}`)
	}))
	t.Cleanup(upstream.Close)

	usage := &usageRecorderStub{calls: make(chan Call, 1)}
	p := NewProxy(ResolverFunc(func(context.Context, string, string) (Target, error) {
		return Target{
			ModelID:       "model-embedding",
			Kind:          "embedding",
			UserID:        "user-1",
			UpstreamModel: "upstream-embed",
			Protocol:      "openai_embeddings",
			BaseURL:       upstream.URL + "/v1",
			APIKey:        "upstream-secret",
		}, nil
	}), discardLogger()).WithUsageRecorder(usage)
	router := chi.NewRouter()
	p.Register(router)

	body := `{"model":"client-embed@model-embedding","input":["a","b"],"encoding_format":"float"}`
	req := newProxyRequest(http.MethodPost, "/v1/embeddings", strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer client-key")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if gotPath != "/v1/embeddings" || gotModel != `"upstream-embed"` || gotAuthorization != "Bearer upstream-secret" {
		t.Fatalf("upstream path=%q model=%q authorization=%q", gotPath, gotModel, gotAuthorization)
	}
	if !strings.Contains(rec.Body.String(), `"index":1`) || !strings.Contains(rec.Body.String(), `"total_tokens":7`) {
		t.Fatalf("上游响应未被保留: %s", rec.Body.String())
	}
	if err := p.Wait(t.Context()); err != nil {
		t.Fatal(err)
	}
	select {
	case call := <-usage.calls:
		if call.ModelID != "model-embedding" || call.InputTokens != 7 || call.OutputTokens != 0 || !call.Known || call.Result != "succeeded" {
			t.Fatalf("usage = %+v", call)
		}
	case <-time.After(time.Second):
		t.Fatal("未记录 embeddings 用量")
	}
}

func TestEmbeddingProxyRetainsProtocolMismatch(t *testing.T) {
	called := false
	upstream := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		called = true
	}))
	t.Cleanup(upstream.Close)
	p := NewProxy(ResolverFunc(func(context.Context, string, string) (Target, error) {
		return Target{Protocol: "openai_chat_completions", BaseURL: upstream.URL}, nil
	}), discardLogger())
	req := newProxyRequest(http.MethodPost, "/v1/embeddings", strings.NewReader(`{"model":"chat","input":"hello"}`))
	req.Header.Set("Authorization", "Bearer key")
	rec := httptest.NewRecorder()
	p.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest || called {
		t.Fatalf("status=%d upstream_called=%t body=%s", rec.Code, called, rec.Body.String())
	}
}

func TestEmbeddingBodyLimit(t *testing.T) {
	resolved := false
	p := NewProxy(ResolverFunc(func(context.Context, string, string) (Target, error) {
		resolved = true
		return Target{Protocol: "openai_embeddings"}, nil
	}), discardLogger())
	body := `{"model":"embed","input":"` + strings.Repeat("x", int(maxEmbeddingBodyBytes)) + `"}`
	req := newProxyRequest(http.MethodPost, "/v1/embeddings", strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer key")
	rec := httptest.NewRecorder()
	p.ServeHTTP(rec, req)
	if rec.Code != http.StatusRequestEntityTooLarge || resolved {
		t.Fatalf("status=%d resolved=%t body=%s", rec.Code, resolved, rec.Body.String())
	}
}

func TestEmbeddingProxyPreservesUpstreamErrors(t *testing.T) {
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
				return Target{Protocol: "openai_embeddings", BaseURL: upstream.URL}, nil
			}), discardLogger())
			req := newProxyRequest(http.MethodPost, "/v1/embeddings", strings.NewReader(`{"model":"embed","input":"hello"}`))
			req.Header.Set("Authorization", "Bearer key")
			rec := httptest.NewRecorder()
			p.ServeHTTP(rec, req)
			if rec.Code != status || rec.Body.String() != responseBody {
				t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
			}
		})
	}
}

func TestEmbeddingUsageParsingAndEstimate(t *testing.T) {
	valid := newUsageCaptureForTest("/v1/embeddings", false,
		`{"object":"list","data":[{"index":0,"embedding":[0.1]}],"usage":{"prompt_tokens":9,"total_tokens":9}}`).handleNonStream()
	if !valid.Known || valid.InputTokens != 9 || valid.OutputTokens != 0 || valid.ErrorCode != "" {
		t.Fatalf("valid usage = %+v", valid)
	}

	mismatch := newUsageCaptureForTest("/v1/embeddings", false,
		`{"data":[{"index":0}],"usage":{"prompt_tokens":9,"total_tokens":10}}`).handleNonStream()
	if mismatch.Known || mismatch.ErrorCode != "usage_inconsistent" {
		t.Fatalf("mismatched usage = %+v", mismatch)
	}

	capture := newUsageCaptureForTest("/v1/embeddings", false,
		`{"object":"list","data":[{"index":0,"embedding":[0.1]}],"model":"text-embedding-3-small"}`)
	capture.ctx.proxyCtx = &proxyContext{
		target:      Target{UpstreamModel: "text-embedding-3-small", Protocol: "openai_embeddings"},
		requestBody: []byte(`{"model":"alias","input":["hello world"]}`),
	}
	estimated := capture.handleNonStream()
	if !estimated.Known || estimated.InputTokens == 0 || estimated.OutputTokens != 0 || estimated.InputSource == "" {
		t.Fatalf("estimated usage = %+v", estimated)
	}

	tokenCapture := newUsageCaptureForTest("/v1/embeddings", false,
		`{"object":"list","data":[{"index":0,"embedding":[0.1]},{"index":1,"embedding":[0.2]}]}`)
	tokenCapture.ctx.proxyCtx = &proxyContext{
		target:      Target{UpstreamModel: "text-embedding-3-small", Protocol: "openai_embeddings"},
		requestBody: []byte(`{"model":"alias","input":[[1,2,3],[4]]}`),
	}
	tokenEstimated := tokenCapture.handleNonStream()
	if !tokenEstimated.Known || tokenEstimated.InputTokens != 7 || tokenEstimated.OutputTokens != 0 {
		t.Fatalf("token array estimate = %+v", tokenEstimated)
	}
}

func TestEmbeddingValidationErrorShape(t *testing.T) {
	rec := httptest.NewRecorder()
	req := newProxyRequest(http.MethodPost, "/v1/embeddings", nil)
	writeEmbeddingError(rec, req, http.StatusBadRequest, "embedding_input_invalid", "input", "input 无效")
	if rec.Code != http.StatusBadRequest || rec.Header().Get("Content-Type") != "application/json; charset=utf-8" {
		t.Fatalf("status=%d headers=%v", rec.Code, rec.Header())
	}
	var body struct {
		Error struct {
			Type  string `json:"type"`
			Code  string `json:"code"`
			Param any    `json:"param"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Error.Type != "invalid_request_error" || body.Error.Code != "embedding_input_invalid" || body.Error.Param != "input" {
		t.Fatalf("error body = %+v", body)
	}
	if !strings.Contains(rec.Body.String(), `"message"`) {
		t.Fatalf("missing message: %s", rec.Body.String())
	}
}
