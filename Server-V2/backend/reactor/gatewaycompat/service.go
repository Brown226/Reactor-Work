// Package reactorgatewaycompat 提供旧版模型网关的 OpenAI 兼容入口。
//
// 该模块只读取 V2 已有的模型目录和调用密钥，不复制模型状态，也不直接访问
// 上游服务。Embeddings 与 Rerank 均由 internal/proxy 执行；本模块只保留目录。
package reactorgatewaycompat

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/apikey"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/proxy"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/go-chi/chi/v5"
)

type gatewayKeyAuthenticator interface {
	Authenticate(context.Context, string, string) (string, error)
}

type modelCatalog interface {
	AgentModels(context.Context, string) ([]model.AgentModel, error)
}

// Service 实现 extension.Module。依赖在 Initialize 阶段注入，便于路由测试使用
// 假实现，不要求真实数据库或密钥。
type Service struct {
	keys   gatewayKeyAuthenticator
	models modelCatalog
}

var _ extension.Module = (*Service)(nil)

func New() *Service {
	return &Service{}
}

func (s *Service) Initialize(_ context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("模型网关兼容模块初始化失败：数据库连接为空")
	}
	keys := apikey.NewService(apikey.NewPostgres(services.Pool))
	s.keys = keys
	s.models = model.NewService(model.NewPostgres(services.Pool)).WithKeyAuthenticator(keys)
	return extension.Bindings{}, nil
}

func (s *Service) RegisterPublic(router chi.Router) {
	router.Get("/v1/models", s.listModels)
}

func (s *Service) RegisterAdmin(chi.Router) {}
func (s *Service) RegisterAgent(chi.Router) {}
func (s *Service) RegisterAuth(chi.Router)  {}
func (s *Service) Run(context.Context)      {}
func (s *Service) Close() error             { return nil }

func (s *Service) listModels(w http.ResponseWriter, r *http.Request) {
	userID, ok := s.authenticate(w, r)
	if !ok {
		return
	}
	if s == nil || s.models == nil {
		writeOpenAIError(w, http.StatusServiceUnavailable, "service_unavailable", "gateway_unavailable", "模型网关兼容服务暂不可用")
		return
	}

	items, err := s.models.AgentModels(r.Context(), userID)
	if err != nil {
		logging.Event(r.Context(), slog.Default(), slog.LevelError, "gatewaycompat.catalog.failed",
			"读取模型目录失败", "module", "gatewaycompat", "operation", "listModels", "user_id", userID, "error", err)
		writeOpenAIError(w, http.StatusInternalServerError, "server_error", "catalog_unavailable", "模型目录暂不可用")
		return
	}

	data := make([]openAIModel, 0, len(items))
	for _, item := range items {
		data = append(data, newOpenAIModel(item))
	}
	writeJSON(w, http.StatusOK, openAIModelList{Object: "list", Data: data})
}

func (s *Service) authenticate(w http.ResponseWriter, r *http.Request) (string, bool) {
	credential, ok := proxy.Credential(r)
	if !ok {
		writeUnauthorized(w)
		return "", false
	}
	if s == nil || s.keys == nil {
		writeOpenAIError(w, http.StatusServiceUnavailable, "service_unavailable", "gateway_unavailable", "模型网关兼容服务暂不可用")
		return "", false
	}
	userID, err := s.keys.Authenticate(r.Context(), credential, apikey.ScopeModelInvoke)
	if err != nil {
		writeUnauthorized(w)
		return "", false
	}
	return userID, true
}

func writeUnauthorized(w http.ResponseWriter) {
	w.Header().Set("WWW-Authenticate", "Bearer")
	writeOpenAIError(w, http.StatusUnauthorized, "authentication_error", "invalid_api_key", "invalid gateway api key")
}
