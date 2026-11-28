package model

import (
	"encoding/json"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

type Kind string

const (
	KindText      Kind = "text"
	KindImage     Kind = "image"
	KindVideo     Kind = "video"
	KindEmbedding Kind = "embedding"
	KindRerank    Kind = "rerank"

	ImageQuality1K = "1K"
	ImageQuality2K = "2K"
	ImageQuality4K = "4K"
)

type Provider string

const (
	ProviderPassthrough     Provider = "passthrough"
	ProviderOpenAIImages    Provider = "openai_images"
	ProviderOpenAIResponses Provider = "openai_responses_image"
	ProviderVolcengine      Provider = "volcengine"
	ProviderXAI             Provider = "xai"
	ProviderMiniMax         Provider = "minimax"
	ProviderAgnes           Provider = "agnes"
)

type Protocol string

const (
	ProtocolOpenAIChat      Protocol = "openai_chat_completions"
	ProtocolOpenAIResponses Protocol = "openai_responses"
	ProtocolAnthropic       Protocol = "anthropic"
	ProtocolImage           Protocol = "image_generation"
	ProtocolVideo           Protocol = "video_generation"
	ProtocolEmbedding       Protocol = "openai_embeddings"
	ProtocolRerank          Protocol = "cohere_rerank"
)

type AdvancedConfig struct {
	ContextWindowTokens int64 `json:"context_window_tokens"`
	MaxOutputTokens     int64 `json:"max_output_tokens"`
	SupportsVision      bool  `json:"supports_vision"`
	SupportsReasoning   bool  `json:"supports_reasoning"`
	// 旧版网关用 features 数组表达能力；V2 曾只保留 vision/reasoning 两项，
	// 结果 /api/v1/models 不下发 supports_tools，桌面端据此判定"模型不支持工具调用"
	// 并在本地直接拒绝请求（请求根本没到网关）。这里补齐同一组能力位。
	SupportsTools                 bool     `json:"supports_tools"`
	SupportsJsonSchemaOutput      bool     `json:"supports_json_schema_output"`
	SupportsNativeWebSearch       bool     `json:"supports_native_web_search"`
	SupportsMidConversationSystem bool     `json:"supports_mid_conversation_system"`
	SupportsVideo                 bool     `json:"supports_video"`
	SupportsAudio                 bool     `json:"supports_audio"`
	SupportsPdf                   bool     `json:"supports_pdf"`
	ReasoningLevels               []string `json:"reasoning_levels,omitempty"`
	ReasoningMap                  string   `json:"reasoning_map,omitempty"`
}

// IsZero 供非文本模型校验使用：带切片字段后 AdvancedConfig 不再可比较，
// 用显式判空替代原来的 `!= (AdvancedConfig{})`。
func (c AdvancedConfig) IsZero() bool {
	return c.ContextWindowTokens == 0 && c.MaxOutputTokens == 0 &&
		!c.SupportsVision && !c.SupportsReasoning && !c.SupportsTools &&
		!c.SupportsJsonSchemaOutput && !c.SupportsNativeWebSearch &&
		!c.SupportsMidConversationSystem && !c.SupportsVideo &&
		!c.SupportsAudio && !c.SupportsPdf &&
		len(c.ReasoningLevels) == 0 && c.ReasoningMap == ""
}

type ImageConfig struct {
	Qualities          []string `json:"qualities"`
	AspectRatios       []string `json:"aspect_ratios"`
	DefaultQuality     string   `json:"default_quality"`
	DefaultAspectRatio string   `json:"default_aspect_ratio"`
}

type ImageCapabilities struct {
	Operations          []string            `json:"operations"`
	AllowedAspectRatios map[string][]string `json:"allowed_aspect_ratios,omitempty"`
	MaxImages           uint32              `json:"max_images"`
	MaxReferenceImages  int                 `json:"max_reference_images"`
	SupportsReference   bool                `json:"supports_reference_image"`
	SupportsMask        bool                `json:"supports_mask"`
	Qualities           []string            `json:"-"`
	AspectRatios        []string            `json:"-"`
}

type AgentImageConfig struct {
	ImageConfig
	ImageCapabilities
}

type ImageMultiplier struct {
	Name       string `json:"name"`
	Multiplier string `json:"multiplier"`
}

type ImageRate struct {
	Quality         string `json:"quality"`
	CreditsPerImage string `json:"credits_per_image"`
}

type ImagePricing struct {
	Rates []ImageRate `json:"rates,omitempty"`
	// Legacy fields are accepted for older clients and stored configurations.
	BaseCreditsPerImage string            `json:"base_credits_per_image,omitempty"`
	QualityMultipliers  []ImageMultiplier `json:"quality_multipliers,omitempty"`
}

type VideoMode string

const (
	VideoTextToVideo           VideoMode = "text_to_video"
	VideoImageToVideo          VideoMode = "image_to_video"
	VideoLastFrameToVideo      VideoMode = "last_frame_to_video"
	VideoFirstLastToVideo      VideoMode = "first_last_to_video"
	VideoReferenceImageToVideo VideoMode = "reference_image_to_video"
)

type VideoParamSpec struct {
	Name    string            `json:"name"`
	Type    string            `json:"type"`
	Choices []json.RawMessage `json:"choices,omitempty"`
	Min     *int64            `json:"min,omitempty"`
	Max     *int64            `json:"max,omitempty"`
	Step    *int64            `json:"step,omitempty"`
}

type VideoCondition struct {
	Modes       []VideoMode                `json:"modes,omitempty"`
	ParamEquals map[string]json.RawMessage `json:"param_equals,omitempty"`
}

type VideoParamRule struct {
	When    VideoCondition    `json:"when"`
	Name    string            `json:"name"`
	Choices []json.RawMessage `json:"choices,omitempty"`
	Min     *int64            `json:"min,omitempty"`
	Max     *int64            `json:"max,omitempty"`
	Step    *int64            `json:"step,omitempty"`
}

type VideoReferenceSpec struct {
	Role           string   `json:"role"`
	MediaType      string   `json:"media_type"`
	MaxCount       uint32   `json:"max_count"`
	MIME           []string `json:"mime"`
	MaxBytes       uint64   `json:"max_bytes"`
	MinWidth       uint32   `json:"min_width,omitempty"`
	MaxWidth       uint32   `json:"max_width,omitempty"`
	MinHeight      uint32   `json:"min_height,omitempty"`
	MaxHeight      uint32   `json:"max_height,omitempty"`
	MinAspectRatio string   `json:"min_aspect_ratio,omitempty"`
	MaxAspectRatio string   `json:"max_aspect_ratio,omitempty"`
}

type VideoModeReferences struct {
	Mode          VideoMode `json:"mode"`
	RequiredRoles []string  `json:"required_roles"`
	OptionalRoles []string  `json:"optional_roles"`
}

type VideoParamLimit struct {
	Choices []json.RawMessage `json:"choices,omitempty"`
	Min     *int64            `json:"min,omitempty"`
	Max     *int64            `json:"max,omitempty"`
	Step    *int64            `json:"step,omitempty"`
}

type VideoConfig struct {
	Modes    []VideoMode                              `json:"modes"`
	Limits   map[VideoMode]map[string]VideoParamLimit `json:"limits,omitempty"`
	Defaults map[VideoMode]map[string]json.RawMessage `json:"defaults"`
}

type VideoCapabilities struct {
	Modes               []VideoMode           `json:"modes"`
	Params              []VideoParamSpec      `json:"params"`
	ParamRules          []VideoParamRule      `json:"param_rules,omitempty"`
	References          []VideoReferenceSpec  `json:"references"`
	ReferenceModes      []VideoModeReferences `json:"reference_modes"`
	PromptMaxCharacters uint32                `json:"prompt_max_characters"`
	PromptRequiredWhen  []VideoCondition      `json:"prompt_required_when,omitempty"`
}

type AgentVideoConfig struct {
	VideoConfig
	Params              []VideoParamSpec      `json:"params"`
	ParamRules          []VideoParamRule      `json:"param_rules,omitempty"`
	References          []VideoReferenceSpec  `json:"references"`
	ReferenceModes      []VideoModeReferences `json:"reference_modes"`
	PromptMaxCharacters uint32                `json:"prompt_max_characters"`
	PromptRequiredWhen  []VideoCondition      `json:"prompt_required_when,omitempty"`
}

type VideoResolutionRate struct {
	Resolution       string `json:"resolution"`
	CreditsPerSecond string `json:"credits_per_second"`
}

type VideoPricing struct {
	Rates []VideoResolutionRate `json:"rates"`
}

type EmbeddingConfig struct {
	Dimension int `json:"dimension"`
}

type Authorization struct {
	AllUsers bool     `json:"all_users"`
	UserIDs  []string `json:"user_ids"`
	GroupIDs []string `json:"group_ids"`
}

type Model struct {
	Creator          *Subject           `json:"-"`
	SharedUsers      []Subject          `json:"-"`
	SharedGroups     *[]resource.Object `json:"shared_groups,omitempty"`
	ID               string             `json:"id"`
	OwnershipType    string             `json:"ownership_type"`
	OwnerUserID      string             `json:"-"`
	User             resource.User      `json:"user"`
	ModelID          string             `json:"model_id"`
	DisplayName      string             `json:"display_name"`
	Protocol         Protocol           `json:"protocol"`
	Kind             Kind               `json:"kind"`
	Provider         Provider           `json:"provider"`
	ProviderOptions  json.RawMessage    `json:"-"`
	ImageConfig      *ImageConfig       `json:"image_config,omitempty"`
	ImagePricing     *ImagePricing      `json:"image_pricing,omitempty"`
	VideoConfig      *VideoConfig       `json:"video_config,omitempty"`
	VideoPricing     *VideoPricing      `json:"video_pricing,omitempty"`
	EmbeddingConfig  *EmbeddingConfig   `json:"embedding_config,omitempty"`
	FallbackModelID  string             `json:"fallback_model_id"`
	BaseURL          string             `json:"base_url"`
	ProxyID          string             `json:"proxy_id"`
	APIKey           string             `json:"-"`
	GrantorUserID    string             `json:"-"`
	APIKeyConfigured bool               `json:"api_key_configured"`
	AdvancedConfig   AdvancedConfig     `json:"advanced_config"`
	CreditMultiplier float64            `json:"credit_multiplier"`
	Authorization    Authorization      `json:"authorization"`
	Tags             []resource.Object  `json:"tags"`
	TagIDs           []string           `json:"-"`
	Enabled          bool               `json:"enabled"`
	// Reactor：直连模式开关。开启后 /api/v1/models 向授权用户下发该模型自身的
	// 上游地址与解密密钥，桌面端直连上游（不经网关，出口 IP 为用户本机）。
	DirectEnabled    bool               `json:"direct_enabled"`
	// Reactor：引用的供应商（model_providers）。base_url/api_key 为空时运行时与
	// 管理台按 provider_ref 继承供应商连接配置。
	ProviderRef      string             `json:"provider_ref,omitempty"`
	CreatedAt        time.Time          `json:"created_at"`
	UpdatedAt        time.Time          `json:"updated_at"`
}

type AgentModel struct {
	OwnershipType       string             `json:"ownership_type"`
	User                resource.User      `json:"user"`
	Creator             *Subject           `json:"creator,omitempty"`
	SharedUsers         *[]Subject         `json:"shared_users,omitempty"`
	SharedGroups        *[]resource.Object `json:"shared_groups,omitempty"`
	ID                  string             `json:"id"`
	Model               string             `json:"model"`
	DisplayName         string             `json:"display_name"`
	Protocol            Protocol           `json:"protocol"`
	Kind                Kind               `json:"kind"`
	ImageConfig         *AgentImageConfig  `json:"image_config,omitempty"`
	ImagePricing        *ImagePricing      `json:"image_pricing,omitempty"`
	VideoConfig         *AgentVideoConfig  `json:"video_config,omitempty"`
	VideoPricing        *VideoPricing      `json:"video_pricing,omitempty"`
	EmbeddingConfig     *EmbeddingConfig   `json:"embedding_config,omitempty"`
	ContextWindowTokens int64              `json:"context_window_tokens"`
	MaxOutputTokens     int64              `json:"max_output_tokens"`
	SupportsVision      bool               `json:"supports_vision"`
	SupportsReasoning   bool               `json:"supports_reasoning"`
	SupportsTools       bool               `json:"supports_tools"`
	SupportsJsonSchemaOutput      bool     `json:"supports_json_schema_output"`
	SupportsNativeWebSearch       bool     `json:"supports_native_web_search"`
	SupportsMidConversationSystem bool     `json:"supports_mid_conversation_system"`
	SupportsVideo       bool               `json:"supports_video"`
	SupportsAudio       bool               `json:"supports_audio"`
	SupportsPdf         bool               `json:"supports_pdf"`
	ReasoningLevels     []string           `json:"reasoning_levels,omitempty"`
	ReasoningMap        string             `json:"reasoning_map,omitempty"`
	CreditMultiplier    float64            `json:"credit_multiplier"`
	// Reactor：直连模式字段。仅在模型开启 direct_enabled 且为会话模型时下发；
	// 桌面端按 direct_base_url 分组建直连 provider，出口 IP 为用户本机。
	DirectBaseURL       string             `json:"direct_base_url,omitempty"`
	DirectAPIKey        string             `json:"direct_api_key,omitempty"`
	ProviderName        string             `json:"provider_name,omitempty"`
	Tags                []resource.Object  `json:"tags"`
	UpdatedAt           time.Time          `json:"-"`
}

type Target struct {
	ID               string
	UserID           string
	OwnershipType    string
	UpstreamModelID  string
	Protocol         Protocol
	Kind             Kind
	Provider         Provider
	ProviderOptions  json.RawMessage
	EmbeddingConfig  *EmbeddingConfig
	Fallback         *Target
	CreditMultiplier float64
	BaseURL          string
	ProxyURL         string
	APIKey           string
}

type Subject struct {
	ID        string  `json:"id"`
	ParentID  *string `json:"parent_id,omitempty"`
	Name      string  `json:"name"`
	Email     string  `json:"email,omitempty"`
	AvatarURL string  `json:"avatar_url,omitempty"`
	GroupID   string  `json:"group_id,omitempty"`
}

type Subjects struct {
	Groups []Subject `json:"groups"`
	Users  []Subject `json:"users"`
}

type SaveInput struct {
	ModelID          string          `json:"model_id"`
	DisplayName      string          `json:"display_name"`
	Protocol         Protocol        `json:"protocol"`
	Kind             Kind            `json:"kind,omitempty"`
	Provider         Provider        `json:"provider,omitempty"`
	ProviderOptions  json.RawMessage `json:"provider_options,omitempty"`
	ImageConfig      *ImageConfig    `json:"image_config,omitempty"`
	ImagePricing     *ImagePricing   `json:"image_pricing,omitempty"`
	VideoConfig      *VideoConfig    `json:"video_config,omitempty"`
	VideoPricing     *VideoPricing   `json:"video_pricing,omitempty"`
	FallbackModelID  string          `json:"fallback_model_id"`
	BaseURL          string          `json:"base_url"`
	ProxyID          string          `json:"proxy_id"`
	APIKey           string          `json:"api_key"`
	AdvancedConfig   AdvancedConfig  `json:"advanced_config"`
	Capabilities     *CapabilityInput `json:"capabilities,omitempty"`
	CreditMultiplier float64         `json:"credit_multiplier"`
	Authorization    Authorization   `json:"authorization"`
	// Reactor：直连模式开关（仅管理员可设；个人模型强制 false）。
	DirectEnabled    bool            `json:"direct_enabled"`
	// Reactor：引用供应商——base_url/api_key 留空时继承供应商连接配置。
	ProviderRef      string          `json:"provider_ref"`
	TagIDs           []string        `json:"tag_ids,omitempty"`
}

// 用户不能设置积分倍率或通过模型编辑修改分享范围。
type UserInput struct {
	ModelID        string         `json:"model_id"`
	DisplayName    string         `json:"display_name"`
	Protocol       Protocol       `json:"protocol"`
	Kind           Kind           `json:"kind,omitempty"`
	Provider       Provider       `json:"provider,omitempty"`
	ImageConfig    *ImageConfig   `json:"image_config,omitempty"`
	VideoConfig    *VideoConfig   `json:"video_config,omitempty"`
	BaseURL        string         `json:"base_url"`
	APIKey         string         `json:"api_key"`
	AdvancedConfig AdvancedConfig `json:"advanced_config"`
	Capabilities   *CapabilityInput `json:"capabilities,omitempty"`
	TagIDs         []string       `json:"tag_ids,omitempty"`
}
