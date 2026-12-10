package model

import "strings"

// chatModelFamily 是内置知识库中的一族模型规格。
// 上游 /models 只返回模型 id，拿不到上下文、最大输出和能力位；
// 管理台批量导入时按家族填写，避免全部落到同一份凑合值。
type chatModelFamily struct {
	tokens    []string
	context   int64
	maxOutput int64
	vision    bool
	reasoning bool
}

// 顺序即优先级，命中第一条即返回。
var chatModelFamilies = []chatModelFamily{
	{tokens: []string{"claude"}, context: 200_000, maxOutput: 64_000, vision: true, reasoning: true},
	{tokens: []string{"gemini"}, context: 1_000_000, maxOutput: 65_536, vision: true, reasoning: true},
	{tokens: []string{"gpt", "chatgpt", "o1", "o3", "o4"}, context: 400_000, maxOutput: 128_000, vision: true, reasoning: true},
	{tokens: []string{"grok"}, context: 256_000, maxOutput: 32_000, vision: true, reasoning: true},
	{tokens: []string{"kimi", "moonshot"}, context: 256_000, maxOutput: 32_000, reasoning: true},
	{tokens: []string{"minimax", "abab"}, context: 256_000, maxOutput: 32_000, reasoning: true},
	{tokens: []string{"mimo"}, context: 256_000, maxOutput: 32_000, reasoning: true},
	{tokens: []string{"glm", "chatglm"}, context: 128_000, maxOutput: 16_384, reasoning: true},
	{tokens: []string{"qwen", "qwq"}, context: 131_072, maxOutput: 32_768, reasoning: true},
	{tokens: []string{"doubao"}, context: 131_072, maxOutput: 16_384, reasoning: true},
	{tokens: []string{"deepseek"}, context: 128_000, maxOutput: 8_192},
	{tokens: []string{"llama", "gemma"}, context: 131_072, maxOutput: 8_192},
	{tokens: []string{"mistral", "mixtral"}, context: 131_072, maxOutput: 8_192},
	{tokens: []string{"hunyuan"}, context: 32_768, maxOutput: 8_192},
}

const (
	defaultContextWindowTokens = 128_000
	defaultMaxOutputTokens     = 8_192
)

// InferModelProfile 按模型 id 推断上下文、最大输出与能力位。
// 未知家族落到保守默认值：128K 上下文、8K 输出、支持工具调用、不支持视觉与推理。
// 识别结果只是导入初值，管理员可在模型列表里逐条调整。
func InferModelProfile(modelID string) AdvancedConfig {
	id := strings.ToLower(strings.TrimSpace(modelID))
	segments := modelIDSegments(id)
	context, maxOutput := int64(defaultContextWindowTokens), int64(defaultMaxOutputTokens)
	vision, reasoning := false, false
	for _, family := range chatModelFamilies {
		if family.matches(id, segments) {
			context, maxOutput = family.context, family.maxOutput
			vision, reasoning = family.vision, family.reasoning
			break
		}
	}
	// 名称带的模态/推理标记优先于家族默认值，例如 deepseek-v4-flash-vision-exp。
	if hasSegment(segments, "vision", "vl", "omni", "multimodal") || strings.Contains(id, "vision") {
		vision = true
	}
	if hasSegment(segments, "reasoning", "reasoner", "thinking", "r1") {
		reasoning = true
	}
	return AdvancedConfig{
		ContextWindowTokens: context,
		MaxOutputTokens:     maxOutput,
		SupportsVision:      vision,
		SupportsReasoning:   reasoning,
		SupportsTools:       true,
	}
}

func (f chatModelFamily) matches(id string, segments []string) bool {
	for _, token := range f.tokens {
		if strings.HasPrefix(id, token) {
			return true
		}
		for _, segment := range segments {
			if strings.HasPrefix(segment, token) {
				return true
			}
		}
	}
	return false
}

// modelIDSegments 按非字母数字切分模型 id，用于按词判断 vl、r1 这类短标记。
func modelIDSegments(id string) []string {
	return strings.FieldsFunc(id, func(r rune) bool {
		return (r < 'a' || r > 'z') && (r < '0' || r > '9')
	})
}

func hasSegment(segments []string, want ...string) bool {
	for _, segment := range segments {
		for _, token := range want {
			if segment == token {
				return true
			}
		}
	}
	return false
}
