package model

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func rerankInput() SaveInput {
	return SaveInput{
		ModelID:          "BAAI/bge-reranker-v2-m3",
		DisplayName:      "BGE Reranker",
		Kind:             KindRerank,
		Protocol:         ProtocolRerank,
		Provider:         ProviderPassthrough,
		BaseURL:          "https://api.example.com/v1",
		APIKey:           "secret",
		CreditMultiplier: 2,
		Authorization:    Authorization{AllUsers: true},
	}
}

func TestCreateRerankModelAndCatalog(t *testing.T) {
	service := NewService(&repositoryStub{}).WithKeyAuthenticator(keyAuthenticatorStub{userID: "user-1"})
	item, err := service.Create(t.Context(), "admin-1", rerankInput())
	if err != nil {
		t.Fatal(err)
	}
	if item.Kind != KindRerank || item.Protocol != ProtocolRerank || item.Provider != ProviderPassthrough || item.CreditMultiplier != 2 {
		t.Fatalf("重排模型信息错误: %+v", item)
	}
	models, err := service.AgentModels(t.Context(), "user-1")
	if err != nil || len(models) != 1 || models[0].Kind != KindRerank {
		t.Fatalf("重排模型目录错误: %+v, %v", models, err)
	}
	target, err := service.Resolve(t.Context(), "invoke-key", item.ID)
	if err != nil || target.Kind != KindRerank || target.Protocol != ProtocolRerank {
		t.Fatalf("重排模型目标错误: %+v, %v", target, err)
	}
}

func TestCreateRerankModelDefaults(t *testing.T) {
	input := rerankInput()
	input.Provider = ""
	input.CreditMultiplier = 0
	item, err := NewService(&repositoryStub{}).Create(t.Context(), "admin-1", input)
	if err != nil || item.Provider != ProviderPassthrough || item.CreditMultiplier != 1 {
		t.Fatalf("重排模型默认值错误: %+v, %v", item, err)
	}
}

func TestRejectInvalidRerankModel(t *testing.T) {
	cases := []struct {
		name   string
		change func(*SaveInput)
	}{
		{"协议不匹配", func(input *SaveInput) { input.Protocol = ProtocolOpenAIResponses }},
		{"供应商不匹配", func(input *SaveInput) { input.Provider = ProviderOpenAIImages }},
		{"混用文本配置", func(input *SaveInput) { input.AdvancedConfig.ContextWindowTokens = 1024 }},
		{"混用生图配置", func(input *SaveInput) { input.ImageConfig = &ImageConfig{} }},
		{"混用视频配置", func(input *SaveInput) { input.VideoConfig = &VideoConfig{} }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			input := rerankInput()
			tc.change(&input)
			if _, err := NewService(&repositoryStub{}).Create(t.Context(), "admin-1", input); err == nil {
				t.Fatalf("无效重排模型未被拒绝: %+v", input)
			}
		})
	}
}

func TestRerankProbeRequestAndContent(t *testing.T) {
	upstream, err := probeRequest(Model{
		ModelID:  "BAAI/bge-reranker-v2-m3",
		Protocol: ProtocolRerank,
		BaseURL:  "https://api.example.com/v1",
		APIKey:   "secret",
	}, "hello")
	if err != nil {
		t.Fatal(err)
	}
	if upstream.URL != "https://api.example.com/v1/rerank" {
		t.Fatalf("probe url = %q", upstream.URL)
	}
	if upstream.Header.Get("Authorization") != "Bearer secret" {
		t.Fatalf("probe authorization = %q", upstream.Header.Get("Authorization"))
	}
	var body map[string]json.RawMessage
	if err := json.Unmarshal(upstream.Body, &body); err != nil {
		t.Fatal(err)
	}
	if string(body["query"]) != `"hello"` || string(body["top_n"]) != "1" || !strings.Contains(string(body["documents"]), `"pong"`) {
		t.Fatalf("probe body = %s", upstream.Body)
	}

	content, valid := probeContent(ProtocolRerank, []byte(`{"results":[{"index":0,"relevance_score":0.9}]}`))
	if !valid || !strings.Contains(content, "1") {
		t.Fatalf("rerank probe content = %q, valid=%t", content, valid)
	}
	if _, valid := probeContent(ProtocolRerank, []byte(`{"results":[]}`)); valid {
		t.Fatal("空重排结果不应判定为有效")
	}
}

func TestProbeRerankModel(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/rerank" {
			t.Errorf("probe path = %q", r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer secret" {
			t.Errorf("probe authorization = %q", r.Header.Get("Authorization"))
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"results":[{"index":0,"relevance_score":0.9}]}`)
	}))
	defer upstream.Close()

	request := httptest.NewRequest(http.MethodPost, "/api/admin/v1/models/model-rerank/probe", bytes.NewBufferString(`{"message":"ping"}`))
	routeContext := chi.NewRouteContext()
	routeContext.URLParams.Add("modelID", "model-rerank")
	request = request.WithContext(context.WithValue(request.Context(), chi.RouteCtxKey, routeContext))
	response := httptest.NewRecorder()
	service := NewService(&repositoryStub{models: []Model{{
		ID: "model-rerank", OwnershipType: "system", Kind: KindRerank,
		Protocol: ProtocolRerank, Provider: ProviderPassthrough,
		ModelID: "BAAI/bge-reranker-v2-m3", BaseURL: upstream.URL + "/v1",
		APIKey: "secret", Enabled: true,
	}}})

	service.probeModel(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var payload struct {
		Content string `json:"content"`
		Valid   bool   `json:"valid"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if !payload.Valid || !strings.Contains(payload.Content, "重排成功") {
		t.Fatalf("probe payload = %+v", payload)
	}
}
