package expert

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	presetStarterCount  = 6
	presetStarterChars  = 200
	presetAuthorChars   = 64
	presetCategoryChars = 64
)

var (
	presetSessionTypes   = map[string]bool{"code": true, "work": true, "general": true}
	presetThinkingLevels = map[string]bool{
		"auto": true, "off": true, "minimal": true, "low": true,
		"medium": true, "high": true, "xhigh": true, "max": true,
	}
	legacyPolicyModes = map[string]string{
		"readonly": "plan",
		"balanced": "build",
		"strict":   "edit",
		"trust":    "yolo",
	}
	presetPolicyModes = map[string]bool{"plan": true, "build": true, "edit": true, "yolo": true}
	presetFields      = map[string]bool{
		"model_id": true, "session_type": true, "policy_mode": true,
		"thinking_level": true, "starters": true, "official": true,
		"author": true, "category": true, "published_at": true, "published": true,
	}
)

func defaultPreset() resource.Object {
	return resource.Object{
		"model_id":       nil,
		"session_type":   nil,
		"policy_mode":    nil,
		"thinking_level": nil,
		"starters":       []string{},
		"official":       false,
		"author":         nil,
		"category":       nil,
		"published_at":   nil,
		"published":      false,
	}
}

func presetObject(modelID, sessionType, policyMode, thinkingLevel *string, starters []string, official bool, author, category *string, publishedAt *time.Time) resource.Object {
	if starters == nil {
		starters = []string{}
	}
	out := resource.Object{
		"model_id":       nil,
		"session_type":   nil,
		"policy_mode":    nil,
		"thinking_level": nil,
		"starters":       starters,
		"official":       official,
		"author":         nil,
		"category":       nil,
		"published_at":   nil,
		"published":      publishedAt != nil,
	}
	if modelID != nil && *modelID != "" {
		out["model_id"] = *modelID
	}
	if sessionType != nil && *sessionType != "" {
		out["session_type"] = *sessionType
	}
	if policyMode != nil && *policyMode != "" {
		out["policy_mode"] = *policyMode
	}
	if thinkingLevel != nil && *thinkingLevel != "" {
		out["thinking_level"] = *thinkingLevel
	}
	if author != nil && *author != "" {
		out["author"] = *author
	}
	if category != nil && *category != "" {
		out["category"] = *category
	}
	if publishedAt != nil {
		out["published_at"] = publishedAt.UTC()
	}
	return out
}

func (s *Service) loadPreset(ctx context.Context, q resource.Queryer, expertID string) (resource.Object, error) {
	if strings.TrimSpace(expertID) == "" {
		return defaultPreset(), nil
	}
	var modelID, sessionType, policyMode, thinkingLevel, author, category *string
	var starters []byte
	var official bool
	var publishedAt *time.Time
	err := q.QueryRow(ctx, `
		SELECT model_id::text, session_type, policy_mode, thinking_level,
			starters, official, author, category, published_at
		FROM expert_preset
		WHERE expert_id = $1::uuid`, expertID).Scan(
		&modelID, &sessionType, &policyMode, &thinkingLevel, &starters,
		&official, &author, &category, &publishedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return defaultPreset(), nil
	}
	if err != nil {
		return nil, err
	}
	var list []string
	if len(starters) > 0 {
		if err := json.Unmarshal(starters, &list); err != nil {
			return nil, err
		}
	}
	return presetObject(modelID, sessionType, policyMode, thinkingLevel, list, official, author, category, publishedAt), nil
}

func (s *Service) validatePreset(ctx context.Context, tx pgx.Tx, in, old resource.Object) error {
	raw, exists := in["preset"]
	if !exists {
		return nil
	}
	var inputMap map[string]any
	switch value := raw.(type) {
	case map[string]any:
		inputMap = value
	case resource.Object:
		inputMap = map[string]any(value)
	default:
		return resource.InvalidCode("expert_preset_invalid", "preset 必须是对象")
	}
	input := resource.Object(inputMap)
	for key := range input {
		if !presetFields[key] {
			return resource.InvalidCode("expert_preset_invalid", "不支持的预设字段："+key)
		}
	}
	current, err := s.loadPreset(ctx, tx, old.String("id"))
	if err != nil {
		return err
	}
	merged := maps.Clone(current)
	for key, value := range input {
		merged[key] = value
	}
	preset, err := normalizePreset(merged, input)
	if err != nil {
		return err
	}
	if modelID := stringValue(preset["model_id"]); modelID != "" {
		if _, err := uuid.Parse(modelID); err != nil {
			return resource.InvalidCode("expert_preset_model_invalid", "默认模型 ID 必须是 UUID")
		}
		var enabled bool
		err := tx.QueryRow(ctx, `SELECT enabled AND deleted_at IS NULL FROM models WHERE id = $1::uuid FOR SHARE`, modelID).Scan(&enabled)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && !enabled) {
			return resource.InvalidCode("expert_preset_model_unavailable", "默认模型不存在或未启用")
		}
		if err != nil {
			return err
		}
	}
	in["preset"] = preset
	return nil
}

func normalizePreset(current, patch resource.Object) (resource.Object, error) {
	for key := range patch {
		if !presetFields[key] {
			return nil, resource.InvalidCode("expert_preset_invalid", "不支持的预设字段："+key)
		}
	}
	out := maps.Clone(current)
	if out == nil {
		out = defaultPreset()
	}
	if raw, ok := patch["model_id"]; ok {
		value, err := nullableText(raw, "默认模型")
		if err != nil {
			return nil, err
		}
		out["model_id"] = nullableValue(value)
	}
	if raw, ok := patch["session_type"]; ok {
		value, err := nullableEnum(raw, presetSessionTypes, "会话类型必须是 code、work 或 general")
		if err != nil {
			return nil, err
		}
		out["session_type"] = nullableValue(value)
	}
	if raw, ok := patch["policy_mode"]; ok {
		value, err := nullableText(raw, "权限模式")
		if err != nil {
			return nil, err
		}
		if value != nil {
			normalized := strings.ToLower(*value)
			if mapped, legacy := legacyPolicyModes[normalized]; legacy {
				normalized = mapped
			}
			if !presetPolicyModes[normalized] {
				return nil, resource.InvalidCode("expert_preset_policy_invalid", "权限模式必须是 plan、build、edit 或 yolo")
			}
			value = &normalized
		}
		out["policy_mode"] = nullableValue(value)
	}
	if raw, ok := patch["thinking_level"]; ok {
		value, err := nullableText(raw, "思考等级")
		if err != nil {
			return nil, err
		}
		if value != nil {
			normalized := strings.ToLower(*value)
			if !presetThinkingLevels[normalized] {
				return nil, resource.InvalidCode("expert_preset_thinking_invalid", "思考等级不在共享契约允许范围内")
			}
			value = &normalized
		}
		out["thinking_level"] = nullableValue(value)
	}
	if raw, ok := patch["starters"]; ok {
		starters, err := normalizeStarters(raw)
		if err != nil {
			return nil, err
		}
		out["starters"] = starters
	}
	if raw, ok := patch["official"]; ok {
		value, ok := raw.(bool)
		if !ok {
			return nil, resource.InvalidCode("expert_preset_invalid", "official 必须是布尔值")
		}
		out["official"] = value
	}
	for key, limit := range map[string]int{"author": presetAuthorChars, "category": presetCategoryChars} {
		raw, ok := patch[key]
		if !ok {
			continue
		}
		label := "作者"
		if key == "category" {
			label = "分类"
		}
		value, err := nullableLimitedText(raw, label, limit)
		if err != nil {
			return nil, err
		}
		out[key] = nullableValue(value)
	}
	if raw, ok := patch["published_at"]; ok {
		value, err := parsePublishedAt(raw)
		if err != nil {
			return nil, err
		}
		out["published_at"] = nullableTime(value)
	} else if raw, ok := patch["published"]; ok {
		value, ok := raw.(bool)
		if !ok {
			return nil, resource.InvalidCode("expert_preset_invalid", "published 必须是布尔值")
		}
		if value {
			out["published_at"] = time.Now().UTC()
		} else {
			out["published_at"] = nil
		}
	}
	out["published"] = out["published_at"] != nil
	if out["starters"] == nil {
		out["starters"] = []string{}
	}
	for _, key := range []string{"model_id", "session_type", "policy_mode", "thinking_level", "author", "category", "published_at"} {
		if _, ok := out[key]; !ok {
			out[key] = nil
		}
	}
	return out, nil
}

func normalizeStarters(raw any) ([]string, error) {
	if raw == nil {
		return []string{}, nil
	}
	values, ok := raw.([]any)
	if !ok {
		if strings, ok := raw.([]string); ok {
			values = make([]any, len(strings))
			for i, value := range strings {
				values[i] = value
			}
		} else {
			return nil, resource.InvalidCode("expert_preset_starters_invalid", "starters 必须是字符串数组")
		}
	}
	out := make([]string, 0, len(values))
	seen := make(map[string]bool, len(values))
	for _, rawValue := range values {
		value, ok := rawValue.(string)
		if !ok {
			return nil, resource.InvalidCode("expert_preset_starters_invalid", "starters 必须是字符串数组")
		}
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if utf8.RuneCountInString(value) > presetStarterChars {
			value = string([]rune(value)[:presetStarterChars])
		}
		if seen[value] {
			continue
		}
		seen[value] = true
		out = append(out, value)
		if len(out) == presetStarterCount {
			break
		}
	}
	return out, nil
}

func nullableText(raw any, field string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	value, ok := raw.(string)
	if !ok {
		return nil, resource.InvalidCode("expert_preset_invalid", field+"必须是字符串或 null")
	}
	value = strings.TrimSpace(value)
	if value == "" {
		return nil, nil
	}
	return &value, nil
}

func nullableLimitedText(raw any, field string, limit int) (*string, error) {
	value, err := nullableText(raw, field)
	if err != nil || value == nil {
		return value, err
	}
	if utf8.RuneCountInString(*value) > limit {
		return nil, resource.InvalidCode("expert_preset_invalid", field+"超过长度限制")
	}
	return value, nil
}

func nullableEnum(raw any, allowed map[string]bool, message string) (*string, error) {
	value, err := nullableText(raw, message)
	if err != nil || value == nil {
		return value, err
	}
	valueNormalized := strings.ToLower(*value)
	if !allowed[valueNormalized] {
		return nil, resource.InvalidCode("expert_preset_invalid", message)
	}
	return &valueNormalized, nil
}

func parsePublishedAt(raw any) (*time.Time, error) {
	if raw == nil {
		return nil, nil
	}
	switch value := raw.(type) {
	case time.Time:
		value = value.UTC()
		return &value, nil
	case string:
		value = strings.TrimSpace(value)
		if value == "" {
			return nil, nil
		}
		parsed, err := time.Parse(time.RFC3339, value)
		if err != nil {
			return nil, resource.InvalidCode("expert_preset_invalid", "published_at 必须是 RFC3339 时间")
		}
		parsed = parsed.UTC()
		return &parsed, nil
	default:
		return nil, resource.InvalidCode("expert_preset_invalid", "published_at 必须是时间字符串或 null")
	}
}

func nullableValue(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}

func nullableTime(value *time.Time) any {
	if value == nil {
		return nil
	}
	return value.UTC()
}

func stringValue(raw any) string {
	value, _ := raw.(string)
	return value
}

func (s *Service) persistPreset(ctx context.Context, tx pgx.Tx, in resource.Object) error {
	raw, ok := in["preset"]
	if !ok {
		return nil
	}
	var preset resource.Object
	switch value := raw.(type) {
	case resource.Object:
		preset = value
	case map[string]any:
		preset = value
	default:
		return resource.InvalidCode("expert_preset_invalid", "preset 必须是对象")
	}
	starters, err := json.Marshal(resource.Strings(preset["starters"]))
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO expert_preset (
			expert_id, model_id, session_type, policy_mode, thinking_level,
			starters, official, author, category, published_at, updated_at
		) VALUES (
			$1::uuid, $2::uuid, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, now()
		)
		ON CONFLICT (expert_id) DO UPDATE SET
			model_id = EXCLUDED.model_id,
			session_type = EXCLUDED.session_type,
			policy_mode = EXCLUDED.policy_mode,
			thinking_level = EXCLUDED.thinking_level,
			starters = EXCLUDED.starters,
			official = EXCLUDED.official,
			author = EXCLUDED.author,
			category = EXCLUDED.category,
			published_at = EXCLUDED.published_at,
			updated_at = now()`,
		in.String("id"), nullableUUID(preset["model_id"]),
		nullableString(preset["session_type"]), nullableString(preset["policy_mode"]),
		nullableString(preset["thinking_level"]), starters, boolValue(preset["official"]),
		nullableString(preset["author"]), nullableString(preset["category"]),
		preset["published_at"],
	)
	return err
}

func nullableUUID(raw any) any {
	value := stringValue(raw)
	if value == "" {
		return nil
	}
	return value
}

func nullableString(raw any) any {
	value := stringValue(raw)
	if value == "" {
		return nil
	}
	return value
}

func boolValue(raw any) bool {
	value, _ := raw.(bool)
	return value
}
