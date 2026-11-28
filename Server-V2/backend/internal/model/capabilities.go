package model

import "regexp"

// 模型能力自动推断（对齐旧版 gateway/model-capabilities.ts）。
//
// Bug 背景：V2 原先只能人工勾选能力，新导入的模型默认 supports_tools=false，
// /api/v1/models 因此下发 supports_tools=false，桌面端在本地直接抛
// "Model does not support tool calls"，请求根本到不了网关。
//
// 保守原则：只对**能确认家族**的模型给结论；未知别名一律不猜，保持 false。
// 误标 tools=true 会把「本地明确报错」变成「上游 400」，排查成本更高。

type FeatureKey string

const (
	FeatureTools                 FeatureKey = "tools"
	FeatureReasoning             FeatureKey = "reasoning"
	FeatureVision                FeatureKey = "vision"
	FeatureJsonSchema            FeatureKey = "json_schema"
	FeatureNativeWebSearch       FeatureKey = "native_web_search"
	FeatureMidConversationSystem FeatureKey = "mid_conversation_system"
	FeatureVideo                 FeatureKey = "video"
	FeatureAudio                 FeatureKey = "audio"
	FeaturePdf                   FeatureKey = "pdf"
)

type familyRule struct {
	match    *regexp.Regexp
	features []FeatureKey
	family   string
}

var familyRules = []familyRule{
	{regexp.MustCompile(`^claude`), []FeatureKey{FeatureTools, FeatureReasoning, FeatureVision}, "claude"},
	{regexp.MustCompile(`^(?:gpt-|o1|o3|o4|chatgpt)`), []FeatureKey{FeatureTools, FeatureReasoning, FeatureVision}, "gpt"},
	{regexp.MustCompile(`^gemini`), []FeatureKey{FeatureTools, FeatureReasoning, FeatureVision}, "gemini"},
	{regexp.MustCompile(`^qwen`), []FeatureKey{FeatureTools, FeatureReasoning}, "qwen"},
	{regexp.MustCompile(`^deepseek`), []FeatureKey{FeatureTools, FeatureReasoning}, "deepseek"},
	{regexp.MustCompile(`^(?:glm|chatglm)`), []FeatureKey{FeatureTools, FeatureReasoning}, "glm"},
	{regexp.MustCompile(`^(?:kimi|moonshot)`), []FeatureKey{FeatureTools, FeatureReasoning}, "kimi"},
	{regexp.MustCompile(`^(?:minimax|abab)`), []FeatureKey{FeatureTools, FeatureReasoning}, "minimax"},
	{regexp.MustCompile(`^llama`), []FeatureKey{FeatureTools}, "llama"},
	{regexp.MustCompile(`^(?:mistral|mixtral|codestral)`), []FeatureKey{FeatureTools}, "mistral"},
	{regexp.MustCompile(`^(?:doubao|seed-)`), []FeatureKey{FeatureTools, FeatureReasoning, FeatureVision}, "doubao"},
	{regexp.MustCompile(`^hunyuan`), []FeatureKey{FeatureTools, FeatureReasoning}, "hunyuan"},
	{regexp.MustCompile(`^ernie`), []FeatureKey{FeatureTools, FeatureReasoning}, "ernie"},
	{regexp.MustCompile(`^mimo`), []FeatureKey{FeatureTools, FeatureReasoning}, "mimo"},
	{regexp.MustCompile(`^step-`), []FeatureKey{FeatureTools, FeatureReasoning}, "step"},
	{regexp.MustCompile(`^longcat`), []FeatureKey{FeatureTools, FeatureReasoning}, "longcat"},
}

// 非对话模型（向量 / 重排）不参与能力推断：`qwen3-vl-embedding` 名字里同时有
// qwen 和 vl，不先排除会被标成 tools+vision。
var nonChatPattern = regexp.MustCompile(`(?:^|[-_/])(?:embed|embedding|rerank|reranker|bge|clip|vector)(?:$|[-_/])`)

var (
	visionPattern    = regexp.MustCompile(`(?:^|[-_/])(?:vl|vision|omni|multimodal|4v)(?:[-_/.]|$)`)
	audioPattern     = regexp.MustCompile(`(?:^|[-_/])(?:audio|realtime|voice|speech)(?:[-_/.]|$)`)
	videoPattern     = regexp.MustCompile(`(?:^|[-_/])(?:video)(?:[-_/.]|$)`)
	reasoningPattern = regexp.MustCompile(`(?:^|[-_/])(?:reasoning|thinking|think|r1)(?:[-_/.]|$)`)
)

// InferFeatures 按模型名推断能力。零网络开销，用于创建/导入时的兜底默认值。
// 返回 nil 表示无法确认家族，调用方不应改动任何能力位。
func InferFeatures(modelID string) map[FeatureKey]bool {
	name := modelID
	for i := len(name) - 1; i >= 0; i-- {
		if name[i] == '/' {
			name = name[i+1:]
			break
		}
	}
	name = lowerASCII(name)
	if name == "" || nonChatPattern.MatchString(name) {
		return nil
	}
	var rule *familyRule
	for i := range familyRules {
		if familyRules[i].match.MatchString(name) {
			rule = &familyRules[i]
			break
		}
	}
	if rule == nil {
		return nil
	}
	out := make(map[FeatureKey]bool, len(rule.features)+4)
	for _, f := range rule.features {
		out[f] = true
	}
	if visionPattern.MatchString(name) {
		out[FeatureVision] = true
	}
	if audioPattern.MatchString(name) {
		out[FeatureAudio] = true
	}
	if videoPattern.MatchString(name) {
		out[FeatureVideo] = true
	}
	if reasoningPattern.MatchString(name) {
		out[FeatureReasoning] = true
	}
	return out
}

// ApplyInferredFeatures 把推断结果写入能力位。
//
// 只在调用方**没有显式声明**能力时使用（见 CapabilityInput 的说明）：
// 显式勾选/取消都优先于推断，否则管理员每次保存都会被改回推断结果。
func ApplyInferredFeatures(cfg *AdvancedConfig, modelID string) {
	inferred := InferFeatures(modelID)
	if inferred == nil {
		return
	}
	if inferred[FeatureTools] {
		cfg.SupportsTools = true
	}
	if inferred[FeatureReasoning] {
		cfg.SupportsReasoning = true
	}
	if inferred[FeatureVision] {
		cfg.SupportsVision = true
	}
	if inferred[FeatureAudio] {
		cfg.SupportsAudio = true
	}
	if inferred[FeatureVideo] {
		cfg.SupportsVideo = true
	}
}

// CapabilityInput 是管理台显式声明的能力位。
//
// 为什么需要它：AdvancedConfig 里的能力位是普通 bool，服务端无法区分
// 「管理员取消勾选」与「请求里根本没带这个字段」。没有这个区分，
// 自动推断就会把管理员主动关掉的工具调用又打开。
type CapabilityInput struct {
	Tools                 *bool `json:"tools"`
	Vision                *bool `json:"vision"`
	Reasoning             *bool `json:"reasoning"`
	JsonSchemaOutput      *bool `json:"json_schema_output"`
	NativeWebSearch       *bool `json:"native_web_search"`
	MidConversationSystem *bool `json:"mid_conversation_system"`
	Video                 *bool `json:"video"`
	Audio                 *bool `json:"audio"`
	Pdf                   *bool `json:"pdf"`
}

func (in *CapabilityInput) apply(cfg *AdvancedConfig) {
	if in == nil {
		return
	}
	if in.Tools != nil {
		cfg.SupportsTools = *in.Tools
	}
	if in.Vision != nil {
		cfg.SupportsVision = *in.Vision
	}
	if in.Reasoning != nil {
		cfg.SupportsReasoning = *in.Reasoning
	}
	if in.JsonSchemaOutput != nil {
		cfg.SupportsJsonSchemaOutput = *in.JsonSchemaOutput
	}
	if in.NativeWebSearch != nil {
		cfg.SupportsNativeWebSearch = *in.NativeWebSearch
	}
	if in.MidConversationSystem != nil {
		cfg.SupportsMidConversationSystem = *in.MidConversationSystem
	}
	if in.Video != nil {
		cfg.SupportsVideo = *in.Video
	}
	if in.Audio != nil {
		cfg.SupportsAudio = *in.Audio
	}
	if in.Pdf != nil {
		cfg.SupportsPdf = *in.Pdf
	}
}

func lowerASCII(s string) string {
	b := []byte(s)
	for i := 0; i < len(b); i++ {
		if b[i] >= 'A' && b[i] <= 'Z' {
			b[i] += 'a' - 'A'
		}
	}
	return string(b)
}
