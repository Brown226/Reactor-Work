package model

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/rootgroup"
)

func TestNormalizeAuthorizationRoot(t *testing.T) {
	got := normalizeAuthorization(Authorization{GroupIDs: []string{rootgroup.ID, "child"}, UserIDs: []string{"user"}})
	if !got.AllUsers || len(got.GroupIDs) != 0 || len(got.UserIDs) != 0 {
		t.Fatalf("根分组应转换为全员授权: %+v", got)
	}
	presented := presentModel(Model{Authorization: got}).Authorization
	if presented.AllUsers || len(presented.GroupIDs) != 1 || presented.GroupIDs[0] != rootgroup.ID {
		t.Fatalf("全员授权回包应返回根分组: %+v", presented)
	}
}

type repositoryStub struct {
	models []Model
	// providerBaseURL 非空时 GetProviderConnection 返回可用连接，供供应商引用链路测试。
	providerBaseURL string
}

func (r *repositoryStub) List(context.Context, string) ([]Model, error)     { return r.models, nil }
func (r *repositoryStub) Page(context.Context, ListFilter) ([]Model, error) { return r.models, nil }
func (r *repositoryStub) Get(_ context.Context, id string) (Model, error) {
	for _, item := range r.models {
		if item.ID == id {
			return item, nil
		}
	}
	return Model{}, ErrNotFound
}
func (r *repositoryStub) GetByIdentity(_ context.Context, modelID string, protocol Protocol, baseURL string) (Model, error) {
	for _, item := range r.models {
		if item.OwnershipType == "system" && item.ModelID == modelID && item.Protocol == protocol && item.BaseURL == baseURL {
			return item, nil
		}
	}
	return Model{}, ErrNotFound
}
func (r *repositoryStub) Create(_ context.Context, item Model) (Model, error) {
	item.ID = "model-1"
	r.models = append(r.models, item)
	return item, nil
}
func (r *repositoryStub) Update(_ context.Context, item Model) (Model, error) {
	for index := range r.models {
		if r.models[index].ID == item.ID {
			r.models[index] = item
			return item, nil
		}
	}
	r.models = append(r.models, item)
	return item, nil
}
func (r *repositoryStub) SetEnabled(_ context.Context, id string, enabled bool) (Model, error) {
	item, err := r.Get(context.Background(), id)
	item.Enabled = enabled
	for index := range r.models {
		if r.models[index].ID == id {
			r.models[index].Enabled = enabled
			break
		}
	}
	return item, err
}
func (r *repositoryStub) Delete(context.Context, string) error { return nil }
func (r *repositoryStub) ListAvailable(context.Context, string) ([]Model, error) {
	return r.models, nil
}
func (r *repositoryStub) Resolve(ctx context.Context, userID, id string) (Model, error) {
	return r.Get(ctx, id)
}
func (r *repositoryStub) ResolveFallback(ctx context.Context, _ string, id string) (Model, error) {
	return r.Get(ctx, id)
}
func (r *repositoryStub) ListFallbackCandidates(_ context.Context, protocol Protocol, kind Kind, excludeID string) ([]Model, error) {
	result := make([]Model, 0)
	for _, item := range r.models {
		if item.OwnershipType == "system" && item.Enabled && item.Protocol == protocol && item.Kind == kind && item.ID != excludeID {
			result = append(result, item)
		}
	}
	return result, nil
}
func (r *repositoryStub) Subjects(context.Context) (Subjects, error) { return Subjects{}, nil }

// Reactor：直连模式开关的桩实现（默认全关，满足 Repository 接口）。
func (r *repositoryStub) ListDirectEnabledIDs(context.Context) (map[string]bool, error) {
	return map[string]bool{}, nil
}
func (r *repositoryStub) SetDirectEnabled(context.Context, string, bool) error { return nil }

// Reactor：供应商引用的桩实现。
func (r *repositoryStub) GetProviderConnection(context.Context, string) (string, string, error) {
	if r.providerBaseURL == "" {
		return "", "", ErrProviderUnavailable
	}
	return r.providerBaseURL, "provider-secret", nil
}
func (r *repositoryStub) SetProviderRef(context.Context, string, string) error {
	return nil
}

func validInput() SaveInput {
	return SaveInput{
		ModelID:     "gpt-5",
		DisplayName: "GPT-5",
		Protocol:    ProtocolOpenAIResponses,
		BaseURL:     "https://api.openai.com/v1/",
		APIKey:      "secret",
		AdvancedConfig: AdvancedConfig{
			ContextWindowTokens: 400000,
			MaxOutputTokens:     128000,
			SupportsVision:      true,
		},
		CreditMultiplier: 1,
		Authorization:    Authorization{UserIDs: []string{"user-1"}},
	}
}

func TestCreateModel(t *testing.T) {
	repository := &repositoryStub{}
	service := NewService(repository)
	item, err := service.Create(t.Context(), "admin-1", validInput())
	if err != nil {
		t.Fatal(err)
	}
	if item.ID != "model-1" || item.OwnershipType != "system" || item.OwnerUserID != "admin-1" || !item.Enabled {
		t.Fatalf("model = %#v", item)
	}
	if item.BaseURL != "https://api.openai.com/v1" {
		t.Fatalf("base_url = %q", item.BaseURL)
	}
}

func TestReasoningCapability(t *testing.T) {
	repository := &repositoryStub{}
	service := NewService(repository)
	input := validInput()
	input.AdvancedConfig.SupportsReasoning = true
	saved, err := service.Create(t.Context(), "admin-1", input)
	if err != nil || !saved.AdvancedConfig.SupportsReasoning {
		t.Fatalf("创建模型未保存推理能力: %+v, %v", saved.AdvancedConfig, err)
	}
	models, err := service.AgentModels(t.Context(), "user-1")
	if err != nil || len(models) != 1 || !models[0].SupportsReasoning {
		t.Fatalf("模型目录未返回推理能力: %+v, %v", models, err)
	}
	encoded, err := json.Marshal(saved.AdvancedConfig)
	if err != nil {
		t.Fatal(err)
	}
	var restored AdvancedConfig
	if err := json.Unmarshal(encoded, &restored); err != nil || !restored.SupportsReasoning {
		t.Fatalf("模型配置未保留推理能力: %+v, %v", restored, err)
	}
	restored = AdvancedConfig{}
	if err := json.Unmarshal([]byte(`{"context_window_tokens":400000,"max_output_tokens":128000,"supports_vision":true}`), &restored); err != nil || restored.SupportsReasoning {
		t.Fatalf("旧模型未按默认关闭处理: %+v, %v", restored, err)
	}
}

func TestModelValidation(t *testing.T) {
	service := NewService(&repositoryStub{})
	tests := []func(*SaveInput){
		func(input *SaveInput) { input.APIKey = "" },
		func(input *SaveInput) { input.Protocol = "unknown" },
		func(input *SaveInput) { input.BaseURL = "file:///tmp/model" },
		func(input *SaveInput) { input.AdvancedConfig.MaxOutputTokens = 0 },
		func(input *SaveInput) { input.CreditMultiplier = 0 },
		func(input *SaveInput) { input.Authorization = Authorization{} },
	}
	for _, change := range tests {
		input := validInput()
		change(&input)
		if _, err := service.Create(t.Context(), "admin-1", input); err == nil {
			t.Fatalf("input %#v should fail", input)
		}
	}
}

func TestCreateModelAllUsers(t *testing.T) {
	input := validInput()
	input.Authorization = Authorization{AllUsers: true}
	item, err := NewService(&repositoryStub{}).Create(t.Context(), "admin-1", input)
	if err != nil || !item.Authorization.AllUsers {
		t.Fatalf("全员授权未保留: %+v, %v", item.Authorization, err)
	}
}

type keyAuthenticatorStub struct {
	userID string
	err    error
}

func (s keyAuthenticatorStub) Authenticate(context.Context, string, string) (string, error) {
	return s.userID, s.err
}

func TestResolveUsesAPIKeyIdentity(t *testing.T) {
	repository := &repositoryStub{models: []Model{{ID: "model-1", ModelID: "gpt-5", Protocol: ProtocolOpenAIResponses, APIKey: "upstream"}}}
	service := NewService(repository).WithKeyAuthenticator(keyAuthenticatorStub{userID: "user-1"})
	target, err := service.Resolve(t.Context(), "mk_key", "model-1")
	if err != nil {
		t.Fatal(err)
	}
	if target.UserID != "user-1" || target.UpstreamModelID != "gpt-5" || target.APIKey != "upstream" {
		t.Fatalf("target = %#v", target)
	}
	service.WithKeyAuthenticator(keyAuthenticatorStub{err: errors.New("invalid")})
	if _, err := service.Resolve(t.Context(), "bad", "model-1"); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("error = %v", err)
	}
}

func (r *repositoryStub) UpdateUser(_ context.Context, item Model) (Model, error) { return item, nil }
func (r *repositoryStub) DeleteUser(context.Context, string, string) error        { return nil }

func TestResolvePreservesCancellation(t *testing.T) {
	for _, cause := range []error{context.Canceled, context.DeadlineExceeded} {
		service := NewService(&repositoryStub{}).WithKeyAuthenticator(keyAuthenticatorStub{err: cause})
		_, err := service.Resolve(t.Context(), "mk_test", "model-1")
		if !errors.Is(err, cause) {
			t.Fatalf("取消被转换为模型无权限: %v", err)
		}
	}
}
