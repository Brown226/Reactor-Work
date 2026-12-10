package model

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
)

// TestModelProfileRoute 覆盖新增表单自动填写走的这条路由。
func TestModelProfileRoute(t *testing.T) {
	router := chi.NewRouter()
	NewService(&repositoryStub{}).RegisterAdmin(router)

	request := httptest.NewRequest(http.MethodGet, "/models/profile?model_id=claude-haiku-5.5", nil)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("状态码 = %d, body = %s", response.Code, response.Body.String())
	}
	var profile AdvancedConfig
	if err := json.Unmarshal(response.Body.Bytes(), &profile); err != nil {
		t.Fatal(err)
	}
	if profile.ContextWindowTokens != 200_000 || profile.MaxOutputTokens != 64_000 ||
		!profile.SupportsVision || !profile.SupportsReasoning || !profile.SupportsTools {
		t.Fatalf("接口返回的规格不正确: %+v", profile)
	}
}

// TestImportProviderModelsInfersProfile 断言导入链路真的把推断结果写进模型，
// 而不是所有模型共用一份凑合值。
func TestImportProviderModelsInfersProfile(t *testing.T) {
	repository := &repositoryStub{providerBaseURL: "https://gateway.example.com/v1/"}
	request := httptest.NewRequest(http.MethodPost, "/api/admin/v1/model-providers/provider-1/import-models",
		bytes.NewBufferString(`{"model_ids":["claude-haiku-5.5","happywan-lite"]}`))
	routeContext := chi.NewRouteContext()
	routeContext.URLParams.Add("providerID", "provider-1")
	request = request.WithContext(context.WithValue(request.Context(), chi.RouteCtxKey, routeContext))
	response := httptest.NewRecorder()

	NewService(repository).importProviderModels(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("状态码 = %d, body = %s", response.Code, response.Body.String())
	}
	var payload struct {
		Created int `json:"created"`
		Failed  int `json:"failed"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Created != 2 || payload.Failed != 0 {
		t.Fatalf("created/failed = %d/%d, want 2/0, body = %s", payload.Created, payload.Failed, response.Body.String())
	}
	if len(repository.models) != 2 {
		t.Fatalf("写入模型数 = %d, want 2", len(repository.models))
	}
	claude, fallback := repository.models[0].AdvancedConfig, repository.models[1].AdvancedConfig
	if claude.ContextWindowTokens != 200_000 || claude.MaxOutputTokens != 64_000 || !claude.SupportsVision || !claude.SupportsTools {
		t.Fatalf("claude 规格未按名称推断: %+v", claude)
	}
	if fallback.ContextWindowTokens != defaultContextWindowTokens || fallback.SupportsVision || !fallback.SupportsTools {
		t.Fatalf("未知模型应落默认规格: %+v", fallback)
	}
}

func TestInferModelProfile(t *testing.T) {
	for _, tc := range []struct {
		name      string
		modelID   string
		context   int64
		maxOutput int64
		vision    bool
		reasoning bool
	}{
		{"claude 家族", "claude-haiku-5.5", 200_000, 64_000, true, true},
		{"gpt 家族", "gpt-6-luna", 400_000, 128_000, true, true},
		{"vendor 前缀", "anthropic/claude-sonnet-4", 200_000, 64_000, true, true},
		{"deepseek 默认不认视觉", "deepseek-v4-flash", 128_000, 8_192, false, false},
		{"deepseek 视觉标记", "deepseek-v4-flash-vision-exp", 128_000, 8_192, true, false},
		{"qwen 视觉标记", "qwen3-vl-30b", 131_072, 32_768, true, true},
		{"mimo 家族", "mimo-v2.6-pro", 256_000, 32_000, false, true},
		{"未知家族落默认值", "happywan-lite", defaultContextWindowTokens, defaultMaxOutputTokens, false, false},
		{"空 id 仍给出可用值", "", defaultContextWindowTokens, defaultMaxOutputTokens, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := InferModelProfile(tc.modelID)
			if got.ContextWindowTokens != tc.context || got.MaxOutputTokens != tc.maxOutput {
				t.Fatalf("上下文/输出 = %d/%d, want %d/%d",
					got.ContextWindowTokens, got.MaxOutputTokens, tc.context, tc.maxOutput)
			}
			if got.SupportsVision != tc.vision || got.SupportsReasoning != tc.reasoning {
				t.Fatalf("能力 = vision:%v reasoning:%v, want vision:%v reasoning:%v",
					got.SupportsVision, got.SupportsReasoning, tc.vision, tc.reasoning)
			}
			// 导入的会话模型必须支持工具调用，否则桌面端会直接拒绝请求。
			if !got.SupportsTools {
				t.Fatal("SupportsTools 必须为 true")
			}
		})
	}
}
