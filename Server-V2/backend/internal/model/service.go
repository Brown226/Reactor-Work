package model

import (
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/netpolicy"

	"context"
	"errors"
	"log/slog"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

var (
	ErrNotFound     = errors.New("模型不存在")
	ErrUnauthorized = errors.New("无权使用该模型")
	// Reactor：直连/供应商引用时，供应商不存在或已停用。
	ErrProviderUnavailable = errors.New("模型供应商不存在或已停用")
)

type Repository interface {
	List(context.Context, string) ([]Model, error)
	Page(context.Context, ListFilter) ([]Model, error)
	Get(context.Context, string) (Model, error)
	GetByIdentity(context.Context, string, Protocol, string) (Model, error)
	Create(context.Context, Model) (Model, error)
	Update(context.Context, Model) (Model, error)
	SetEnabled(context.Context, string, bool) (Model, error)
	Delete(context.Context, string) error
	UpdateUser(context.Context, Model) (Model, error)
	DeleteUser(context.Context, string, string) error
	ListAvailable(context.Context, string) ([]Model, error)
	Resolve(context.Context, string, string) (Model, error)
	ResolveFallback(context.Context, string, string) (Model, error)
	ListFallbackCandidates(context.Context, Protocol, Kind, string) ([]Model, error)
	Subjects(context.Context) (Subjects, error)
	// Reactor：直连模式开关（独立于 sqlc 的原生查询，见 postgres.go）。
	ListDirectEnabledIDs(context.Context) (map[string]bool, error)
	SetDirectEnabled(context.Context, string, bool) error
	// Reactor：供应商连接配置（provider_ref 继承语义，见 provider.go）。
	GetProviderConnection(context.Context, string) (baseURL, apiKey string, err error)
	SetProviderRef(context.Context, string, string) error
}

type KeyAuthenticator interface {
	Authenticate(context.Context, string, string) (string, error)
}

type ProxyResolver interface {
	ProxyURL(context.Context, string) (string, error)
}

type FallbackCandidate struct {
	ID               string   `json:"id"`
	ModelID          string   `json:"model_id"`
	DisplayName      string   `json:"display_name"`
	Protocol         Protocol `json:"protocol"`
	Kind             Kind     `json:"kind"`
	CreditMultiplier float64  `json:"credit_multiplier"`
}

type Service struct {
	network                 netpolicy.Reader
	proxies                 ProxyResolver
	repository              Repository
	keys                    KeyAuthenticator
	gatewayURL              string
	imageCapabilities       func(Provider, string) (ImageCapabilities, error)
	embeddingDimensionProbe func(context.Context, Model) (int, error)
	embeddingChangeHook     func(context.Context) error
	creditGate              CreditGate
}

func NewService(repository Repository) *Service {
	return &Service{repository: repository}
}

func (s *Service) WithNetworkSettings(read netpolicy.Reader) *Service { s.network = read; return s }

func (s *Service) WithProxyResolver(proxies ProxyResolver) *Service {
	s.proxies = proxies
	return s
}

func (s *Service) validateProxy(ctx context.Context, id string) error {
	if id == "" {
		return nil
	}
	if s.proxies == nil {
		return errors.New("系统代理不可用")
	}
	_, err := s.proxies.ProxyURL(ctx, id)
	return err
}

func (s *Service) WithKeyAuthenticator(keys KeyAuthenticator) *Service {
	s.keys = keys
	return s
}

func (s *Service) WithGatewayURL(url string) *Service {
	s.gatewayURL = strings.TrimRight(url, "/")
	return s
}

func (s *Service) WithImageCapabilities(describe func(Provider, string) (ImageCapabilities, error)) *Service {
	s.imageCapabilities = describe
	return s
}

// CreditGate 判断用户当前额度是否还能使用直连模型。
//
// 为什么需要它：直连请求不经过网关，服务端无法在请求时拦截；唯一能挡住的是
// 「不下发直连配置」——客户端拿到的是空 direct_base_url，流量自然回到网关，
// 由 billing.Begin 的余额判定兜底。这里只暴露一个只读判定，不把计费细节
// 漏进 model 包（实现方在 internal/app 里接 billing.Account）。
type CreditGate interface {
	// DirectAllowed 返回 false 表示该用户额度已耗尽，本次目录不下发直连字段。
	DirectAllowed(ctx context.Context, userID string) (bool, error)
}

func (s *Service) WithCreditGate(gate CreditGate) *Service {
	s.creditGate = gate
	return s
}

func (s *Service) WithEmbeddingDimensionProbe(probe func(context.Context, Model) (int, error)) *Service {
	s.embeddingDimensionProbe = probe
	return s
}

// WithEmbeddingChangeHook notifies the knowledge base index whenever embedding
// model availability or configuration changes. The hook runs after the model
// transaction commits; periodic reconciliation compensates for hook failures.
func (s *Service) WithEmbeddingChangeHook(hook func(context.Context) error) *Service {
	s.embeddingChangeHook = hook
	return s
}

func (s *Service) notifyEmbeddingChange(ctx context.Context) {
	if s.embeddingChangeHook == nil {
		return
	}
	if err := s.embeddingChangeHook(ctx); err != nil {
		logging.Event(ctx, slog.Default(), slog.LevelError, "model.operation.error", "同步知识库向量模型失败", "module", "model", "operation", "syncEmbeddingChange", "error", err)
	}
}

func (s *Service) DescribeImage(provider Provider, modelID string) (ImageCapabilities, error) {
	if s.imageCapabilities == nil {
		return ImageCapabilities{}, errors.New("生图模型能力不可用")
	}
	return s.imageCapabilities(provider, strings.TrimSpace(modelID))
}

func (s *Service) validateImageCapability(item Model) error {
	if item.Kind != KindImage || s.imageCapabilities == nil {
		return nil
	}
	cap, err := s.imageCapabilities(item.Provider, item.ModelID)
	if err != nil {
		return err
	}
	return validateImageCapabilities(item, cap)
}

func validateImageCapabilities(item Model, cap ImageCapabilities) error {
	for _, quality := range item.ImageConfig.Qualities {
		if !slices.Contains(cap.Qualities, quality) {
			return errors.New("画质档位不被上游模型支持")
		}
		for _, ratio := range item.ImageConfig.AspectRatios {
			if !slices.Contains(cap.AspectRatios, ratio) || (cap.AllowedAspectRatios != nil && !slices.Contains(cap.AllowedAspectRatios[quality], ratio)) {
				return errors.New("画质与比例组合不被上游模型支持")
			}
		}
	}
	return nil
}

func (s *Service) List(ctx context.Context, ownership string) ([]Model, error) {
	if ownership != "" && ownership != "system" && ownership != "user" {
		return nil, errors.New("ownership_type 无效")
	}
	models, err := s.repository.List(ctx, ownership)
	if err != nil {
		return nil, err
	}
	s.applyDirectEnabled(ctx, models)
	return models, nil
}

// applyDirectEnabled 回填直连开关状态（独立查询，不经 sqlc 镜像）。
//
// 为什么单独抽出来：管理台列表走的是 Page（分页）而不是 List，两条路径都要标注，
// 否则分页返回里 direct_enabled 恒为 false，界面永远显示“未开启”。
func (s *Service) applyDirectEnabled(ctx context.Context, models []Model) {
	directIDs, err := s.repository.ListDirectEnabledIDs(ctx)
	if err != nil {
		logging.Event(ctx, slog.Default(), slog.LevelError, "model.operation.error", "读取直连模型列表失败，管理台直连开关显示为关", "module", "model", "operation", "applyDirectEnabled", "error", err)
		directIDs = map[string]bool{}
	}
	for i := range models {
		models[i].DirectEnabled = directIDs[models[i].ID]
	}
}

func (s *Service) Create(ctx context.Context, ownerUserID string, input SaveInput) (Model, error) {
	// Reactor：供应商引用继承——连接字段留空时从 model_providers 取（密钥解密后使用）。
	if err := s.applyProviderConnection(ctx, &input); err != nil {
		return Model{}, err
	}
	item, err := systemModelFromInput(input)
	if err != nil {
		return Model{}, err
	}
	if item.APIKey == "" {
		return Model{}, errors.New("api_key 不能为空")
	}
	if err := s.validateProxy(ctx, item.ProxyID); err != nil {
		return Model{}, err
	}
	if err := s.applyEmbeddingDimension(ctx, &item); err != nil {
		return Model{}, err
	}
	if err := s.validateImageCapability(item); err != nil {
		return Model{}, err
	}
	if err := s.validateVideoCapability(item); err != nil {
		return Model{}, err
	}
	if err := s.validateFallbackConfig(ctx, item); err != nil {
		return Model{}, err
	}
	item.OwnershipType = "system"
	item.OwnerUserID = ownerUserID
	item.GrantorUserID = ownerUserID
	item.Enabled = true
	created, err := s.repository.Create(ctx, item)
	if err != nil {
		return Model{}, err
	}
	// Reactor：直连开关与供应商引用在主体创建后落定（独立查询，不经 sqlc 镜像）。
	if err := s.repository.SetDirectEnabled(ctx, created.ID, input.DirectEnabled); err != nil {
		return Model{}, err
	}
	if err := s.repository.SetProviderRef(ctx, created.ID, input.ProviderRef); err != nil {
		return Model{}, err
	}
	created.DirectEnabled = input.DirectEnabled
	created.ProviderRef = input.ProviderRef
	if created.Kind == KindEmbedding {
		s.notifyEmbeddingChange(ctx)
	}
	return created, nil
}

func (s *Service) Update(ctx context.Context, id, actorUserID string, input SaveInput) (Model, error) {
	// Reactor：供应商引用继承——连接字段留空时从 model_providers 取。
	if err := s.applyProviderConnection(ctx, &input); err != nil {
		return Model{}, err
	}
	item, _, err := s.updateWithMerge(ctx, id, actorUserID, func(Model) (SaveInput, *bool, bool, error) {
		return input, nil, false, nil
	})
	if err != nil {
		return Model{}, err
	}
	// Reactor：单模型管理端更新时同步直连开关与供应商引用（批量补丁不经过这里）。
	if err := s.repository.SetDirectEnabled(ctx, id, input.DirectEnabled); err != nil {
		return Model{}, err
	}
	if err := s.repository.SetProviderRef(ctx, id, input.ProviderRef); err != nil {
		return Model{}, err
	}
	item.DirectEnabled = input.DirectEnabled
	item.ProviderRef = input.ProviderRef
	return item, nil
}

// Reactor：供应商引用继承——模型连接字段留空时从 model_providers 取（密钥解密后使用）。
func (s *Service) applyProviderConnection(ctx context.Context, input *SaveInput) error {
	if strings.TrimSpace(input.ProviderRef) == "" {
		return nil
	}
	baseURL, apiKey, err := s.repository.GetProviderConnection(ctx, input.ProviderRef)
	if err != nil {
		return err
	}
	if strings.TrimSpace(input.BaseURL) == "" {
		input.BaseURL = baseURL
	}
	if strings.TrimSpace(input.APIKey) == "" {
		input.APIKey = apiKey
	}
	return nil
}

// updateWithMerge 只读取一次现有模型，并由调用方决定要提交的字段，避免批量写入用旧快照覆盖并发修改。
func (s *Service) updateWithMerge(ctx context.Context, id, actorUserID string, decide func(Model) (SaveInput, *bool, bool, error)) (Model, bool, error) {
	existing, err := s.repository.Get(ctx, id)
	if err != nil {
		return Model{}, false, err
	}
	if existing.OwnershipType != "system" {
		return Model{}, false, errors.New("个人模型不能由管理员修改")
	}
	input, enabled, skip, err := decide(existing)
	if err != nil {
		return Model{}, false, err
	}
	if skip {
		return existing, true, nil
	}
	item, err := systemModelFromInput(input)
	if err != nil {
		return Model{}, false, err
	}
	if err := s.validateImageCapability(item); err != nil {
		return Model{}, false, err
	}
	if err := s.validateVideoCapability(item); err != nil {
		return Model{}, false, err
	}
	if err := s.validateProxy(ctx, item.ProxyID); err != nil {
		return Model{}, false, err
	}
	item.ID = id
	item.OwnershipType = existing.OwnershipType
	item.OwnerUserID = existing.OwnerUserID
	item.GrantorUserID = actorUserID
	if err := s.validateFallbackConfig(ctx, item); err != nil {
		return Model{}, false, err
	}
	if enabled == nil {
		item.Enabled = existing.Enabled
	} else {
		item.Enabled = *enabled
	}
	if input.TagIDs == nil {
		item.TagIDs = tagIDs(existing.Tags)
	}
	if item.APIKey == "" {
		item.APIKey = existing.APIKey
	}
	if err := s.prepareEmbeddingUpdate(existing, &item); err != nil {
		return Model{}, false, err
	}
	if len(input.ProviderOptions) == 0 {
		item.ProviderOptions = existing.ProviderOptions
	}
	updated, err := s.repository.Update(ctx, item)
	if err != nil {
		return Model{}, false, err
	}
	if existing.Kind == KindEmbedding || updated.Kind == KindEmbedding {
		s.notifyEmbeddingChange(ctx)
	}
	return updated, false, nil
}

func (s *Service) SetEnabled(ctx context.Context, id string, enabled bool) (Model, error) {
	item, err := s.repository.SetEnabled(ctx, id, enabled)
	if err == nil && item.Kind == KindEmbedding {
		s.notifyEmbeddingChange(ctx)
	}
	return item, err
}

func (s *Service) Delete(ctx context.Context, id string) error {
	existing, err := s.repository.Get(ctx, id)
	if err != nil {
		return err
	}
	if err := s.repository.Delete(ctx, id); err != nil {
		return err
	}
	if existing.Kind == KindEmbedding {
		s.notifyEmbeddingChange(ctx)
	}
	return nil
}

func (s *Service) Subjects(ctx context.Context) (Subjects, error) {
	return s.repository.Subjects(ctx)
}

// agentModelName 生成下发给客户端的模型标识。
//
// 默认直接使用 model_id，让客户端下拉里显示可读的名字；只有同名模型
// （同 kind 下 model_id 重复）才追加 @uuid，保证客户端仍能精确选中某一条。
// 解析侧（ResolveModel）同时接受纯 model_id、纯 uuid 与带后缀三种形态。
func agentModelName(item Model, duplicates map[string]bool) string {
	if duplicates[item.ModelID] {
		return item.ModelID + "@" + item.ID
	}
	return item.ModelID
}

func (s *Service) AgentModels(ctx context.Context, userID string) ([]AgentModel, error) {
	models, err := s.repository.ListAvailable(ctx, userID)
	if err != nil {
		return nil, err
	}
	// Reactor：直连模式——开启 direct_enabled 的模型向授权用户下发自身上游地址与
	// 解密密钥，桌面端按用户自己的出口 IP 直连上游（本地部署上游并发受限时绕开网关）。
	// 仅会话模型（kind=text）参与直连；embedding/rerank 等仍走网关以便统一治理。
	directIDs, directErr := s.repository.ListDirectEnabledIDs(ctx)
	if directErr != nil {
		logging.Event(ctx, slog.Default(), slog.LevelError, "model.operation.error", "读取直连模型列表失败，本次目录不下发直连字段", "module", "model", "operation", "AgentModels", "user_id", userID, "error", directErr)
		directIDs = map[string]bool{}
	}
	// 额度耗尽时不下发直连：直连绕过网关，服务端没有请求级拦截点，
	// 唯一能生效的闸门就是这里——撤回 direct_base_url 后客户端只能走网关，
	// 由 billing.Begin 的余额判定返回 402。判定失败按「允许」处理并记日志，
	// 避免一次查询抖动让所有直连模型集体消失。
	if len(directIDs) > 0 && s.creditGate != nil {
		allowed, gateErr := s.creditGate.DirectAllowed(ctx, userID)
		if gateErr != nil {
			logging.Event(ctx, slog.Default(), slog.LevelWarn, "model.operation.error", "读取用户额度失败，本次仍下发直连字段", "module", "model", "operation", "AgentModels", "user_id", userID, "error", gateErr)
		} else if !allowed {
			logging.Event(ctx, slog.Default(), slog.LevelInfo, "model.direct.disabled", "用户额度已耗尽，本次目录不下发直连字段", "module", "model", "operation", "AgentModels", "user_id", userID)
			directIDs = map[string]bool{}
		}
	}
	result := make([]AgentModel, 0, len(models))
	// 下发标识默认就是 model_id，只有同名模型（同 kind）才追加 @uuid 消歧，
	// 避免客户端模型下拉里出现一长串看不出用途的字符。
	duplicateIDs := make(map[string]bool, len(models))
	if len(models) > 1 {
		seen := make(map[string]int, len(models))
		for _, item := range models {
			seen[string(item.Kind)+"|"+item.ModelID]++
		}
		for _, item := range models {
			if seen[string(item.Kind)+"|"+item.ModelID] > 1 {
				duplicateIDs[item.ModelID] = true
			}
		}
	}
	for _, item := range models {
		var imageConfig *AgentImageConfig
		if item.Kind == KindImage && item.ImageConfig != nil {
			cap := ImageCapabilities{}
			if s.imageCapabilities != nil {
				cap, err = s.imageCapabilities(item.Provider, item.ModelID)
				if err != nil {
					logging.Event(ctx, slog.Default(), slog.LevelError, "model.operation.error", "读取模型生图能力失败", "module", "model", "operation", "AgentModels", "model_id", item.ID, "error", err)
					continue
				}
				if validateImageCapabilities(item, cap) != nil {
					continue
				}
			}
			imageConfig = &AgentImageConfig{ImageConfig: *item.ImageConfig, ImageCapabilities: cap}
		}
		var videoConfig *AgentVideoConfig
		if item.Kind == KindVideo && item.VideoConfig != nil {
			cap, err := VideoCapabilitiesFor(item.Provider, item.ModelID)
			if err != nil || ValidateVideoCapabilities(item, cap) != nil {
				if err != nil {
					slog.WarnContext(ctx, "操作失败", "module", "model", "operation", "AgentModels", "error", err)
				}
				continue
			}
			videoConfig = &AgentVideoConfig{VideoConfig: *item.VideoConfig,
				Params: cap.Params, ParamRules: cap.ParamRules, References: cap.References,
				ReferenceModes: cap.ReferenceModes, PromptMaxCharacters: cap.PromptMaxCharacters,
				PromptRequiredWhen: cap.PromptRequiredWhen}
		}
		entry := AgentModel{
			OwnershipType:       item.OwnershipType,
			User:                item.User,
			ID:                  item.ID,
			Model:               agentModelName(item, duplicateIDs),
			DisplayName:         item.DisplayName,
			Protocol:            item.Protocol,
			Kind:                item.Kind,
			ImageConfig:         imageConfig,
			ImagePricing:        presentImagePricing(item.ImageConfig, item.ImagePricing),
			VideoConfig:         videoConfig,
			VideoPricing:        item.VideoPricing,
			EmbeddingConfig:     item.EmbeddingConfig,
			ContextWindowTokens: item.AdvancedConfig.ContextWindowTokens,
			MaxOutputTokens:     item.AdvancedConfig.MaxOutputTokens,
			SupportsVision:      item.AdvancedConfig.SupportsVision,
			SupportsReasoning:   item.AdvancedConfig.SupportsReasoning,
			SupportsTools:       item.AdvancedConfig.SupportsTools,
			SupportsJsonSchemaOutput:      item.AdvancedConfig.SupportsJsonSchemaOutput,
			SupportsNativeWebSearch:       item.AdvancedConfig.SupportsNativeWebSearch,
			SupportsMidConversationSystem: item.AdvancedConfig.SupportsMidConversationSystem,
			SupportsVideo:       item.AdvancedConfig.SupportsVideo,
			SupportsAudio:       item.AdvancedConfig.SupportsAudio,
			SupportsPdf:         item.AdvancedConfig.SupportsPdf,
			ReasoningLevels:     item.AdvancedConfig.ReasoningLevels,
			ReasoningMap:        item.AdvancedConfig.ReasoningMap,
			CreditMultiplier:    item.CreditMultiplier,
			Tags:                item.Tags,
			UpdatedAt:           item.UpdatedAt,
		}
		// Reactor：直连下发的是模型自身配置的上游地址与解密后的密钥（readModel 已解密）。
		// 桌面端据此按用户自己的出口 IP 直连上游，不经网关。
		if directIDs[item.ID] && item.Kind == KindText && item.BaseURL != "" {
			entry.DirectBaseURL = item.BaseURL
			entry.DirectAPIKey = item.APIKey
			entry.ProviderName = item.DisplayName
		}
		if item.OwnershipType == "user" {
			if item.OwnerUserID == userID {
				users := item.SharedUsers
				if users == nil {
					users = []Subject{}
				}
				entry.SharedUsers = &users
				entry.SharedGroups = item.SharedGroups
			} else {
				entry.Creator = item.Creator
			}
		}
		result = append(result, entry)
	}
	return result, nil
}

func (s *Service) Resolve(ctx context.Context, credential, requestedModel string) (Target, error) {
	if s.keys == nil {
		return Target{}, errors.New("模型解析器未配置")
	}
	userID, err := s.keys.Authenticate(ctx, credential, "model:invoke")
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return Target{}, err
		}
		slog.WarnContext(ctx, "操作失败", "module", "model", "operation", "Resolve", "error", err)
		return Target{}, ErrUnauthorized
	}
	item, err := s.repository.Resolve(ctx, userID, requestedModel)
	if err != nil {
		return Target{}, err
	}
	target, err := s.targetForModel(ctx, userID, item)
	if err != nil {
		return Target{}, err
	}
	if item.FallbackModelID != "" {
		fallback, fallbackErr := s.repository.ResolveFallback(ctx, userID, item.FallbackModelID)
		if fallbackErr != nil {
			if !errors.Is(fallbackErr, ErrUnauthorized) && !errors.Is(fallbackErr, ErrNotFound) {
				logging.Event(ctx, slog.Default(), slog.LevelWarn, "model.fallback.unavailable", "备用模型不可用，已忽略", "module", "model", "operation", "Resolve", "model_id", item.ID, "fallback_model_id", item.FallbackModelID, "error", fallbackErr)
			}
		} else if reason := fallbackIncompatibility(item, fallback); reason != "" {
			logging.Event(ctx, slog.Default(), slog.LevelWarn, "model.fallback.incompatible", "备用模型与主模型不兼容，已忽略", "module", "model", "operation", "Resolve", "model_id", item.ID, "fallback_model_id", fallback.ID, "reason", reason)
		} else if fallbackTarget, targetErr := s.targetForModel(ctx, userID, fallback); targetErr != nil {
			logging.Event(ctx, slog.Default(), slog.LevelWarn, "model.fallback.unavailable", "备用模型代理不可用，已忽略", "module", "model", "operation", "Resolve", "model_id", item.ID, "fallback_model_id", fallback.ID, "error", targetErr)
		} else {
			target.Fallback = &fallbackTarget
		}
	}
	return target, nil
}

func (s *Service) targetForModel(ctx context.Context, userID string, item Model) (Target, error) {
	proxyURL := ""
	if item.ProxyID != "" {
		if s.proxies == nil {
			return Target{}, errors.New("系统代理不可用")
		}
		var err error
		proxyURL, err = s.proxies.ProxyURL(ctx, item.ProxyID)
		if err != nil {
			return Target{}, err
		}
	}
	return Target{
		ProxyURL:         proxyURL,
		ID:               item.ID,
		UserID:           userID,
		OwnershipType:    item.OwnershipType,
		UpstreamModelID:  item.ModelID,
		Protocol:         item.Protocol,
		Kind:             item.Kind,
		Provider:         item.Provider,
		ProviderOptions:  item.ProviderOptions,
		EmbeddingConfig:  item.EmbeddingConfig,
		CreditMultiplier: item.CreditMultiplier,
		BaseURL:          item.BaseURL,
		APIKey:           item.APIKey,
	}, nil
}

func (s *Service) FallbackCandidates(ctx context.Context, protocol Protocol, kind Kind, excludeID, multiplier string) ([]FallbackCandidate, error) {
	if !slices.Contains([]Protocol{ProtocolOpenAIChat, ProtocolOpenAIResponses, ProtocolAnthropic, ProtocolEmbedding, ProtocolRerank}, protocol) {
		return nil, errors.New("备用模型协议无效")
	}
	if kind != KindText && kind != KindEmbedding && kind != KindRerank {
		return nil, errors.New("该模型类型不支持备用模型")
	}
	var wanted float64
	if strings.TrimSpace(multiplier) != "" {
		value, err := strconv.ParseFloat(multiplier, 64)
		if err != nil || value <= 0 {
			return nil, errors.New("备用模型计费倍率无效")
		}
		wanted = value
	}
	items, err := s.repository.ListFallbackCandidates(ctx, protocol, kind, excludeID)
	if err != nil {
		return nil, err
	}
	result := make([]FallbackCandidate, 0, len(items))
	for _, item := range items {
		if wanted > 0 && math.Abs(item.CreditMultiplier-wanted) > 1e-9 {
			continue
		}
		result = append(result, FallbackCandidate{
			ID: item.ID, ModelID: item.ModelID, DisplayName: item.DisplayName,
			Protocol: item.Protocol, Kind: item.Kind, CreditMultiplier: item.CreditMultiplier,
		})
	}
	return result, nil
}

func (s *Service) validateFallbackConfig(ctx context.Context, item Model) error {
	if item.FallbackModelID == "" {
		return nil
	}
	if item.Kind == KindImage || item.Kind == KindVideo {
		return errors.New("生图或视频模型不支持备用模型")
	}
	fallback, err := s.repository.Get(ctx, item.FallbackModelID)
	if errors.Is(err, ErrNotFound) {
		return errors.New("备用模型不存在或已删除")
	}
	if err != nil {
		return err
	}
	if reason := fallbackIncompatibility(item, fallback); reason != "" {
		return errors.New(reason)
	}
	return nil
}

func fallbackIncompatibility(primary, fallback Model) string {
	if fallback.ID == primary.ID {
		return "备用模型不能指向自身"
	}
	if fallback.OwnershipType != "system" {
		return "备用模型必须是系统模型"
	}
	if !fallback.Enabled {
		return "备用模型未启用"
	}
	if fallback.Kind != primary.Kind {
		return "备用模型类型必须与主模型一致"
	}
	if fallback.Protocol != primary.Protocol {
		return "备用模型协议必须与主模型一致，跨协议不做隐式转换"
	}
	if math.Abs(fallback.CreditMultiplier-primary.CreditMultiplier) > 1e-9 {
		return "备用模型计费倍率必须与主模型一致"
	}
	if primary.AdvancedConfig.SupportsVision && !fallback.AdvancedConfig.SupportsVision {
		return "主模型支持视觉时，备用模型也必须支持视觉"
	}
	if primary.Kind == KindEmbedding {
		if primary.EmbeddingConfig == nil || fallback.EmbeddingConfig == nil ||
			primary.EmbeddingConfig.Dimension != fallback.EmbeddingConfig.Dimension {
			return "向量模型的备用模型维度必须与主模型一致"
		}
	}
	return ""
}

func modelFromInput(input SaveInput) (Model, error) {
	kind := input.Kind
	if kind == "" {
		kind = KindText
	}
	provider := input.Provider
	if provider == "" && (kind == KindText || kind == KindEmbedding || kind == KindRerank) {
		provider = ProviderPassthrough
	}
	// 先落显式声明，再对「没声明」的能力位做家族推断兜底。
	// 顺序不能反：显式取消（false）必须压过推断，否则管理员关不掉工具调用。
	advanced := input.AdvancedConfig
	input.Capabilities.apply(&advanced)
	if kind == KindText && input.Capabilities == nil {
		ApplyInferredFeatures(&advanced, input.ModelID)
	}
	item := Model{
		ModelID:          strings.TrimSpace(input.ModelID),
		DisplayName:      strings.TrimSpace(input.DisplayName),
		Protocol:         input.Protocol,
		Kind:             kind,
		Provider:         provider,
		ProviderOptions:  input.ProviderOptions,
		ImageConfig:      input.ImageConfig,
		ImagePricing:     input.ImagePricing,
		VideoConfig:      input.VideoConfig,
		VideoPricing:     input.VideoPricing,
		FallbackModelID:  strings.TrimSpace(input.FallbackModelID),
		BaseURL:          strings.TrimRight(strings.TrimSpace(input.BaseURL), "/"),
		ProxyID:          input.ProxyID,
		APIKey:           strings.TrimSpace(input.APIKey),
		AdvancedConfig:   advanced,
		CreditMultiplier: input.CreditMultiplier,
		Authorization:    normalizeAuthorization(input.Authorization),
		TagIDs:           input.TagIDs,
	}
	if item.ModelID == "" || item.DisplayName == "" || item.BaseURL == "" {
		return Model{}, errors.New("model_id、display_name 和 base_url 不能为空")
	}
	if kind == KindText {
		if !slices.Contains([]Protocol{ProtocolOpenAIChat, ProtocolOpenAIResponses, ProtocolAnthropic}, item.Protocol) || provider != ProviderPassthrough || item.ImageConfig != nil || item.ImagePricing != nil || item.VideoConfig != nil || item.VideoPricing != nil {
			return Model{}, errors.New("文本模型配置无效")
		}
	} else if kind == KindImage {
		if item.Protocol != ProtocolImage || item.VideoConfig != nil || item.VideoPricing != nil {
			return Model{}, errors.New("生图模型 protocol 或配置无效")
		}
		if err := validateImageModel(&item); err != nil {
			return Model{}, err
		}
	} else if kind == KindVideo {
		if err := validateVideoModel(&item); err != nil {
			return Model{}, err
		}
	} else if kind == KindEmbedding {
		if err := validateEmbeddingModel(&item); err != nil {
			return Model{}, err
		}
	} else if kind == KindRerank {
		if err := validateRerankModel(&item); err != nil {
			return Model{}, err
		}
	} else {
		return Model{}, errors.New("kind 无效")
	}
	parsed, err := url.Parse(item.BaseURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" || parsed.User != nil {
		if err != nil {
			slog.Warn("操作失败", "module", "model", "operation", "modelFromInput", "error", err)
		}
		return Model{}, errors.New("base_url 必须是有效的 HTTP(S) 地址")
	}
	if kind == KindVideo && (parsed.RawQuery != "" || parsed.Fragment != "") {
		return Model{}, errors.New("视频模型 base_url 必须是无查询参数的 HTTP(S) 地址")
	}
	if kind == KindText && (item.AdvancedConfig.ContextWindowTokens <= 0 || item.AdvancedConfig.MaxOutputTokens <= 0) {
		return Model{}, errors.New("上下文和最大输出 Token 必须大于 0")
	}
	if (kind == KindImage || kind == KindVideo) && item.CreditMultiplier == 0 {
		item.CreditMultiplier = 1
	}
	if item.CreditMultiplier <= 0 {
		return Model{}, errors.New("credit_multiplier 必须大于 0")
	}
	return item, nil
}

func tagIDs(tags []resource.Object) []string {
	ids := make([]string, 0, len(tags))
	for _, tag := range tags {
		ids = append(ids, tag.String("id"))
	}
	return ids
}

func systemModelFromInput(input SaveInput) (Model, error) {
	item, err := modelFromInput(input)
	if err != nil {
		return Model{}, err
	}
	if !item.Authorization.AllUsers && len(item.Authorization.UserIDs)+len(item.Authorization.GroupIDs) == 0 {
		return Model{}, errors.New("至少需要一个资源访问授权")
	}
	return item, nil
}

func unique(values []string) []string {
	result := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value != "" && !slices.Contains(result, value) {
			result = append(result, value)
		}
	}
	slices.Sort(result)
	return result
}
