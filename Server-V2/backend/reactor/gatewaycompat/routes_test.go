package reactorgatewaycompat

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/apikey"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"github.com/go-chi/chi/v5"
)

type authStub struct {
	userID     string
	err        error
	calls      int
	credential string
	scope      string
}

func (s *authStub) Authenticate(_ context.Context, credential, scope string) (string, error) {
	s.calls++
	s.credential = credential
	s.scope = scope
	return s.userID, s.err
}

type catalogStub struct {
	items  []model.AgentModel
	err    error
	calls  int
	userID string
}

func (s *catalogStub) AgentModels(_ context.Context, userID string) ([]model.AgentModel, error) {
	s.calls++
	s.userID = userID
	return s.items, s.err
}

func newTestService(auth *authStub, catalog *catalogStub) *Service {
	return &Service{keys: auth, models: catalog}
}

func testRouter(service *Service) http.Handler {
	router := chi.NewRouter()
	service.RegisterPublic(router)
	return router
}

func doRequest(handler http.Handler, method, path string, headers map[string]string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, path, nil)
	for name, value := range headers {
		request.Header.Set(name, value)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response
}

func TestGatewayCompatRoutesRegistered(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterPublic(router)

	for _, route := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/v1/models"},
	} {
		if !router.Match(chi.NewRouteContext(), route.method, route.path) {
			t.Fatalf("兼容路由未注册: %s %s", route.method, route.path)
		}
	}
	if router.Match(chi.NewRouteContext(), http.MethodPost, "/v1/embeddings") {
		t.Fatal("embeddings 已由执行面代理注册，兼容模块不得重复注册")
	}
	if router.Match(chi.NewRouteContext(), http.MethodPost, "/v1/rerank") {
		t.Fatal("rerank 已由执行面代理注册，兼容模块不得重复注册")
	}
}

func TestModelsRejectsMissingAndInvalidKey(t *testing.T) {
	auth := &authStub{err: apikey.ErrInvalidKey}
	catalog := &catalogStub{}
	handler := testRouter(newTestService(auth, catalog))

	missing := doRequest(handler, http.MethodGet, "/v1/models", nil)
	if missing.Code != http.StatusUnauthorized || auth.calls != 0 {
		t.Fatalf("缺少密钥 status=%d auth_calls=%d body=%s", missing.Code, auth.calls, missing.Body.String())
	}
	assertAuthError(t, missing)

	invalid := doRequest(handler, http.MethodGet, "/v1/models", map[string]string{
		"Authorization": "Bearer dummy-gateway-key",
	})
	if invalid.Code != http.StatusUnauthorized || auth.calls != 1 || catalog.calls != 0 {
		t.Fatalf("无效密钥 status=%d auth_calls=%d catalog_calls=%d body=%s", invalid.Code, auth.calls, catalog.calls, invalid.Body.String())
	}
	if auth.scope != apikey.ScopeModelInvoke || auth.credential != "dummy-gateway-key" {
		t.Fatalf("未复用模型网关 key 校验: credential=%q scope=%q", auth.credential, auth.scope)
	}
	assertAuthError(t, invalid)
}

func TestModelsUsesGatewayCredentialPrecedence(t *testing.T) {
	auth := &authStub{userID: "user-1"}
	catalog := &catalogStub{}
	handler := testRouter(newTestService(auth, catalog))

	response := doRequest(handler, http.MethodGet, "/v1/models", map[string]string{
		"X-Api-Key":     "dummy-x-api-key",
		"Authorization": "Bearer dummy-bearer",
	})
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if auth.credential != "dummy-x-api-key" || catalog.userID != "user-1" {
		t.Fatalf("凭据优先级或用户透传错误: credential=%q user_id=%q", auth.credential, catalog.userID)
	}
}

func TestModelsReturnsOpenAIListShape(t *testing.T) {
	auth := &authStub{userID: "user-1"}
	catalog := &catalogStub{items: []model.AgentModel{
		{
			ID: "model-uuid-1", Model: "gpt-5@model-uuid-1", DisplayName: "GPT-5",
			Kind: model.KindText, ContextWindowTokens: 400000, MaxOutputTokens: 128000,
			SupportsVision: true, SupportsReasoning: true,
		},
		{
			ID: "model-uuid-2", Model: "text-embedding-3-large@model-uuid-2", DisplayName: "Embedding",
			Kind: model.KindEmbedding,
		},
		{
			ID: "model-uuid-3", Model: "bge-reranker@model-uuid-3", DisplayName: "Reranker",
			Kind: model.KindRerank,
		},
	}}
	response := doRequest(testRouter(newTestService(auth, catalog)), http.MethodGet, "/v1/models", map[string]string{
		"Authorization": "Bearer dummy-gateway-key",
	})
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if got := response.Header().Get("Content-Type"); !strings.HasPrefix(got, "application/json") {
		t.Fatalf("Content-Type=%q", got)
	}
	if got := response.Header().Get("Cache-Control"); got != "private, no-store" {
		t.Fatalf("Cache-Control=%q", got)
	}

	var body openAIModelList
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("解析响应失败: %v body=%s", err, response.Body.String())
	}
	if body.Object != "list" || len(body.Data) != 3 {
		t.Fatalf("响应形状错误: %+v", body)
	}
	first := body.Data[0]
	if first.ID != "gpt-5@model-uuid-1" || first.Object != "model" || first.Created != 0 || first.OwnedBy != "reactor" {
		t.Fatalf("OpenAI 必填字段错误: %+v", first)
	}
	if first.ModelType != "chat" || first.DisplayName != "GPT-5" || first.Kind != "text" ||
		first.ContextLength != 400000 || first.MaxCompletionTokens != 128000 ||
		!first.SupportsVision || !first.SupportsReasoning {
		t.Fatalf("兼容扩展字段错误: %+v", first)
	}
	second := body.Data[1]
	if second.ID != "text-embedding-3-large@model-uuid-2" || second.ModelType != "embedding" || second.Kind != "embedding" {
		t.Fatalf("非对话模型未保留目录信息: %+v", second)
	}
	third := body.Data[2]
	if third.ID != "bge-reranker@model-uuid-3" || third.ModelType != "rerank" || third.Kind != "rerank" {
		t.Fatalf("重排模型未保留目录信息: %+v", third)
	}
	encoded := response.Body.String()
	for _, forbidden := range []string{"api_key", "base_url", "direct_api_key"} {
		if strings.Contains(encoded, forbidden) {
			t.Fatalf("模型目录泄露敏感字段 %q: %s", forbidden, encoded)
		}
	}
}

func TestModelsEmptyCatalogReturnsEmptyArray(t *testing.T) {
	auth := &authStub{userID: "user-1"}
	catalog := &catalogStub{items: nil}
	response := doRequest(testRouter(newTestService(auth, catalog)), http.MethodGet, "/v1/models", map[string]string{
		"Authorization": "Bearer dummy-gateway-key",
	})
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if !strings.Contains(response.Body.String(), `"data":[]`) || strings.Contains(response.Body.String(), `"data":null`) {
		t.Fatalf("空目录必须返回 []: %s", response.Body.String())
	}
	var body openAIModelList
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Object != "list" || body.Data == nil || len(body.Data) != 0 {
		t.Fatalf("空目录响应错误: %+v", body)
	}
}

func TestModelsCatalogFailureDoesNotBecomeEmptySuccess(t *testing.T) {
	auth := &authStub{userID: "user-1"}
	catalog := &catalogStub{err: errors.New("database unavailable")}
	response := doRequest(testRouter(newTestService(auth, catalog)), http.MethodGet, "/v1/models", map[string]string{
		"Authorization": "Bearer dummy-gateway-key",
	})
	if response.Code != http.StatusInternalServerError {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var body openAIError
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Error.Type != "server_error" || body.Error.Code != "catalog_unavailable" {
		t.Fatalf("错误响应错误: %+v", body)
	}
}

func TestRerankIsOwnedByExecutionProxy(t *testing.T) {
	response := doRequest(testRouter(newTestService(&authStub{}, &catalogStub{})), http.MethodPost, "/v1/rerank", map[string]string{
		"Authorization": "Bearer dummy-gateway-key",
		"Content-Type":  "application/json",
	})
	if response.Code != http.StatusNotFound {
		t.Fatalf("兼容模块不应再注册 rerank: status=%d body=%s", response.Code, response.Body.String())
	}
	if strings.Contains(response.Body.String(), "backend_capability_missing") {
		t.Fatalf("rerank 501 占位必须删除: %s", response.Body.String())
	}
}

func assertAuthError(t *testing.T, response *httptest.ResponseRecorder) {
	t.Helper()
	var body openAIError
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("解析认证错误失败: %v body=%s", err, response.Body.String())
	}
	if body.Error.Type != "authentication_error" || body.Error.Code != "invalid_api_key" {
		t.Fatalf("认证错误响应错误: %+v", body)
	}
	if response.Header().Get("WWW-Authenticate") != "Bearer" {
		t.Fatalf("缺少 WWW-Authenticate: %v", response.Header())
	}
}
