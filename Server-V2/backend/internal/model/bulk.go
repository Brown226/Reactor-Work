package model

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"
)

const (
	MaxBulkModels      = 500
	MaxBulkImportBytes = 2 << 20

	bulkStatusCreated = "created"
	bulkStatusUpdated = "updated"
	bulkStatusSkipped = "skipped"
	bulkStatusError   = "error"
)

// ImportItem 是导入请求的单条模型；指针字段用于区分“未提交”和零值。
type ImportItem struct {
	ModelID          string          `json:"model_id"`
	DisplayName      *string         `json:"display_name"`
	Protocol         Protocol        `json:"protocol"`
	Kind             *Kind           `json:"kind"`
	Provider         *Provider       `json:"provider"`
	ProviderOptions  json.RawMessage `json:"provider_options,omitempty"`
	ImageConfig      *ImageConfig    `json:"image_config,omitempty"`
	ImagePricing     *ImagePricing   `json:"image_pricing,omitempty"`
	VideoConfig      *VideoConfig    `json:"video_config,omitempty"`
	VideoPricing     *VideoPricing   `json:"video_pricing,omitempty"`
	FallbackModelID  *string         `json:"fallback_model_id,omitempty"`
	BaseURL          string          `json:"base_url"`
	ProxyID          *string         `json:"proxy_id,omitempty"`
	APIKey           *string         `json:"api_key,omitempty"`
	AdvancedConfig   *AdvancedConfig `json:"advanced_config,omitempty"`
	Capabilities     *CapabilityInput `json:"capabilities,omitempty"`
	CreditMultiplier *float64        `json:"credit_multiplier,omitempty"`
	Authorization    *Authorization  `json:"authorization,omitempty"`
	TagIDs           *[]string       `json:"tag_ids,omitempty"`
}

// BulkPatchInput 是批量浅更新请求；未提交字段保持原值。
type BulkPatchInput struct {
	IDs              []string       `json:"ids"`
	DisplayName      *string        `json:"display_name"`
	Enabled          *bool          `json:"enabled"`
	AdvancedConfig   *AdvancedPatch `json:"advanced_config"`
	CreditMultiplier *float64       `json:"credit_multiplier"`
	Protocol         *Protocol      `json:"protocol"`
	Kind             *Kind          `json:"kind"`
	Provider         *Provider      `json:"provider"`
	BaseURL          *string        `json:"base_url"`
	ProxyID          *string        `json:"proxy_id"`
	ImageConfig      *ImageConfig   `json:"image_config"`
	ImagePricing     *ImagePricing  `json:"image_pricing"`
	VideoConfig      *VideoConfig   `json:"video_config"`
	VideoPricing     *VideoPricing  `json:"video_pricing"`
	FallbackModelID  *string        `json:"fallback_model_id"`
	TagIDs           *[]string      `json:"tag_ids"`
	Authorization    *Authorization `json:"authorization"`
}

type AdvancedPatch struct {
	ContextWindowTokens *int64 `json:"context_window_tokens"`
	MaxOutputTokens     *int64 `json:"max_output_tokens"`
	SupportsVision      *bool  `json:"supports_vision"`
	SupportsReasoning   *bool  `json:"supports_reasoning"`
	SupportsTools                 *bool    `json:"supports_tools"`
	SupportsJsonSchemaOutput      *bool    `json:"supports_json_schema_output"`
	SupportsNativeWebSearch       *bool    `json:"supports_native_web_search"`
	SupportsMidConversationSystem *bool    `json:"supports_mid_conversation_system"`
	SupportsVideo                 *bool    `json:"supports_video"`
	SupportsAudio                 *bool    `json:"supports_audio"`
	SupportsPdf                   *bool    `json:"supports_pdf"`
	ReasoningLevels               []string `json:"reasoning_levels"`
	ReasoningMap                  *string  `json:"reasoning_map"`
}

type BatchItemResult struct {
	Index    int      `json:"index"`
	ID       string   `json:"id,omitempty"`
	ModelID  string   `json:"model_id,omitempty"`
	Protocol Protocol `json:"protocol,omitempty"`
	BaseURL  string   `json:"base_url,omitempty"`
	Status   string   `json:"status"`
	Error    string   `json:"error,omitempty"`
}

type BatchResult struct {
	Total   int               `json:"total"`
	Created int               `json:"created"`
	Updated int               `json:"updated"`
	Skipped int               `json:"skipped"`
	Failed  int               `json:"failed"`
	Items   []BatchItemResult `json:"items"`
}

func (p BulkPatchInput) HasChanges() bool {
	if p.DisplayName != nil || p.Enabled != nil || p.CreditMultiplier != nil ||
		p.Protocol != nil || p.Kind != nil || p.Provider != nil || p.BaseURL != nil ||
		p.ProxyID != nil || p.ImageConfig != nil || p.ImagePricing != nil ||
		p.VideoConfig != nil || p.VideoPricing != nil || p.FallbackModelID != nil ||
		p.TagIDs != nil || p.Authorization != nil {
		return true
	}
	return p.AdvancedConfig != nil && (p.AdvancedConfig.ContextWindowTokens != nil ||
		p.AdvancedConfig.MaxOutputTokens != nil || p.AdvancedConfig.SupportsVision != nil ||
		p.AdvancedConfig.SupportsReasoning != nil ||
		p.AdvancedConfig.SupportsTools != nil ||
		p.AdvancedConfig.SupportsJsonSchemaOutput != nil ||
		p.AdvancedConfig.SupportsNativeWebSearch != nil ||
		p.AdvancedConfig.SupportsMidConversationSystem != nil ||
		p.AdvancedConfig.SupportsVideo != nil ||
		p.AdvancedConfig.SupportsAudio != nil ||
		p.AdvancedConfig.SupportsPdf != nil ||
		p.AdvancedConfig.ReasoningLevels != nil ||
		p.AdvancedConfig.ReasoningMap != nil)
}

func NormalizeModelIDs(ids []string) []string {
	seen := make(map[string]bool, len(ids))
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out
}

// Import 逐条验证并写入。已成功条目不会因后续失败回滚。
func (s *Service) Import(ctx context.Context, actorUserID string, inputs []ImportItem) BatchResult {
	result := newBatchResult(len(inputs))
	seen := make(map[string]int, len(inputs))
	for index, input := range inputs {
		result.Items[index] = BatchItemResult{
			Index: index, ModelID: strings.TrimSpace(input.ModelID),
			Protocol: input.Protocol, BaseURL: normalizeModelBaseURL(input.BaseURL),
		}
		if err := ctx.Err(); err != nil {
			result.fail(index, err)
			continue
		}
		key := modelIdentityKey(input.ModelID, input.Protocol, input.BaseURL)
		if first, duplicate := seen[key]; duplicate {
			result.fail(index, fmt.Errorf("duplicate_key: 与第 %d 条使用相同的 model_id、protocol 和 base_url", first+1))
			continue
		}
		seen[key] = index

		existing, err := s.repository.GetByIdentity(ctx, strings.TrimSpace(input.ModelID), input.Protocol, normalizeModelBaseURL(input.BaseURL))
		if err != nil && !errors.Is(err, ErrNotFound) {
			result.fail(index, err)
			continue
		}
		if err == nil {
			updated, skipped, err := s.importExisting(ctx, actorUserID, existing, input)
			if err != nil {
				result.fail(index, friendlyModelWriteError(err))
				continue
			}
			result.Items[index].ID = updated.ID
			if skipped {
				result.Items[index].Status = bulkStatusSkipped
			} else {
				result.Items[index].Status = bulkStatusUpdated
			}
			continue
		}

		created, err := s.Create(ctx, actorUserID, importSaveInput(input, nil))
		if err != nil && isModelIdentityConflict(err) {
			// 并发导入同一业务键时，唯一索引会让后到者失败；改为读取后更新一次。
			existing, getErr := s.repository.GetByIdentity(ctx, strings.TrimSpace(input.ModelID), input.Protocol, normalizeModelBaseURL(input.BaseURL))
			if getErr == nil {
				updated, skipped, updateErr := s.importExisting(ctx, actorUserID, existing, input)
				if updateErr == nil {
					result.Items[index].ID = updated.ID
					if skipped {
						result.Items[index].Status = bulkStatusSkipped
					} else {
						result.Items[index].Status = bulkStatusUpdated
					}
					continue
				}
				err = updateErr
			}
		}
		if err != nil {
			result.fail(index, friendlyModelWriteError(err))
			continue
		}
		result.Items[index].ID = created.ID
		result.Items[index].Status = bulkStatusCreated
	}
	result.finish()
	return result
}

func (s *Service) importExisting(ctx context.Context, actorUserID string, existing Model, input ImportItem) (Model, bool, error) {
	return s.updateWithMerge(ctx, existing.ID, actorUserID, func(current Model) (SaveInput, *bool, bool, error) {
		save := importSaveInput(input, &current)
		candidate, err := systemModelFromInput(save)
		if err != nil {
			return SaveInput{}, nil, false, err
		}
		if current.Kind == KindEmbedding && candidate.Kind == KindEmbedding {
			candidate.EmbeddingConfig = current.EmbeddingConfig
		}
		if sameModelConfig(current, candidate) {
			return save, nil, true, nil
		}
		return save, nil, false, nil
	})
}

// BulkUpdate 按 id 逐条浅更新；unsubmitted 字段保持现有值。
func (s *Service) BulkUpdate(ctx context.Context, actorUserID string, input BulkPatchInput) BatchResult {
	ids := NormalizeModelIDs(input.IDs)
	result := newBatchResult(len(ids))
	for index, id := range ids {
		result.Items[index] = BatchItemResult{Index: index, ID: id}
		if err := ctx.Err(); err != nil {
			result.fail(index, err)
			continue
		}
		updated, skipped, err := s.updateWithMerge(ctx, id, actorUserID, func(existing Model) (SaveInput, *bool, bool, error) {
			result.Items[index].ModelID = existing.ModelID
			result.Items[index].Protocol = existing.Protocol
			result.Items[index].BaseURL = existing.BaseURL
			save := bulkSaveInput(existing, input)
			candidate, err := systemModelFromInput(save)
			if err != nil {
				return SaveInput{}, nil, false, err
			}
			if existing.Kind == KindEmbedding && candidate.Kind == KindEmbedding {
				candidate.EmbeddingConfig = existing.EmbeddingConfig
			}
			skip := sameModelConfig(existing, candidate) &&
				(input.Enabled == nil || *input.Enabled == existing.Enabled)
			return save, input.Enabled, skip, nil
		})
		if err != nil {
			result.fail(index, friendlyModelWriteError(err))
			continue
		}
		result.Items[index].ID = updated.ID
		if skipped {
			result.Items[index].Status = bulkStatusSkipped
		} else {
			result.Items[index].Status = bulkStatusUpdated
		}
	}
	result.finish()
	return result
}

func importSaveInput(input ImportItem, existing *Model) SaveInput {
	displayName := strings.TrimSpace(input.ModelID)
	if input.DisplayName != nil {
		displayName = strings.TrimSpace(*input.DisplayName)
	} else if existing != nil {
		displayName = existing.DisplayName
	}
	kind := Kind("")
	if input.Kind != nil {
		kind = *input.Kind
	} else if existing != nil {
		kind = existing.Kind
	}
	provider := Provider("")
	if input.Provider != nil {
		provider = *input.Provider
	} else if existing != nil {
		provider = existing.Provider
	}
	options := input.ProviderOptions
	if len(bytes.TrimSpace(options)) == 0 && existing != nil {
		options = existing.ProviderOptions
	}
	save := SaveInput{
		ModelID: strings.TrimSpace(input.ModelID), DisplayName: displayName,
		Protocol: input.Protocol, Kind: kind, Provider: provider, ProviderOptions: options,
		BaseURL: normalizeModelBaseURL(input.BaseURL),
	}
	if input.ImageConfig != nil {
		save.ImageConfig = input.ImageConfig
	} else if existing != nil {
		save.ImageConfig = existing.ImageConfig
	}
	if input.ImagePricing != nil {
		save.ImagePricing = input.ImagePricing
	} else if existing != nil {
		save.ImagePricing = existing.ImagePricing
	}
	if input.VideoConfig != nil {
		save.VideoConfig = input.VideoConfig
	} else if existing != nil {
		save.VideoConfig = existing.VideoConfig
	}
	if input.VideoPricing != nil {
		save.VideoPricing = input.VideoPricing
	} else if existing != nil {
		save.VideoPricing = existing.VideoPricing
	}
	if input.FallbackModelID != nil {
		save.FallbackModelID = strings.TrimSpace(*input.FallbackModelID)
	} else if existing != nil {
		save.FallbackModelID = existing.FallbackModelID
	}
	if input.ProxyID != nil {
		save.ProxyID = strings.TrimSpace(*input.ProxyID)
	} else if existing != nil {
		save.ProxyID = existing.ProxyID
	}
	if input.APIKey != nil {
		save.APIKey = strings.TrimSpace(*input.APIKey)
	} else if existing != nil {
		save.APIKey = existing.APIKey
	}
	if input.AdvancedConfig != nil {
		save.AdvancedConfig = *input.AdvancedConfig
	} else if existing != nil {
		save.AdvancedConfig = existing.AdvancedConfig
	}
	// 导入/新建时若未显式声明能力，按模型名推断兜底；已有记录保持原值，
	// 避免批量导入把管理员手工调整过的能力改回去。
	if input.Capabilities != nil {
		input.Capabilities.apply(&save.AdvancedConfig)
		save.Capabilities = input.Capabilities
	} else if existing == nil {
		ApplyInferredFeatures(&save.AdvancedConfig, save.ModelID)
	}
	if input.CreditMultiplier != nil {
		save.CreditMultiplier = *input.CreditMultiplier
	} else if existing != nil {
		save.CreditMultiplier = existing.CreditMultiplier
	} else {
		save.CreditMultiplier = 1
	}
	if input.Authorization != nil {
		save.Authorization = *input.Authorization
	} else if existing != nil {
		save.Authorization = existing.Authorization
	}
	if input.TagIDs != nil {
		save.TagIDs = append([]string(nil), (*input.TagIDs)...)
	} else if existing != nil {
		save.TagIDs = tagIDs(existing.Tags)
	}
	return save
}

func bulkSaveInput(existing Model, patch BulkPatchInput) SaveInput {
	save := SaveInput{
		ModelID: existing.ModelID, DisplayName: existing.DisplayName, Protocol: existing.Protocol,
		Kind: existing.Kind, Provider: existing.Provider, ProviderOptions: existing.ProviderOptions,
		ImageConfig: existing.ImageConfig, ImagePricing: existing.ImagePricing,
		VideoConfig: existing.VideoConfig, VideoPricing: existing.VideoPricing,
		FallbackModelID: existing.FallbackModelID,
		BaseURL:         existing.BaseURL, ProxyID: existing.ProxyID, APIKey: existing.APIKey,
		AdvancedConfig: existing.AdvancedConfig, CreditMultiplier: existing.CreditMultiplier,
		Authorization: existing.Authorization, TagIDs: tagIDs(existing.Tags),
	}
	if patch.DisplayName != nil {
		save.DisplayName = strings.TrimSpace(*patch.DisplayName)
	}
	if patch.Protocol != nil {
		save.Protocol = *patch.Protocol
	}
	if patch.Kind != nil {
		save.Kind = *patch.Kind
	}
	if patch.Provider != nil {
		save.Provider = *patch.Provider
	}
	if patch.BaseURL != nil {
		save.BaseURL = normalizeModelBaseURL(*patch.BaseURL)
	}
	if patch.ProxyID != nil {
		save.ProxyID = strings.TrimSpace(*patch.ProxyID)
	}
	if patch.CreditMultiplier != nil {
		save.CreditMultiplier = *patch.CreditMultiplier
	}
	if patch.ImageConfig != nil {
		save.ImageConfig = patch.ImageConfig
	}
	if patch.ImagePricing != nil {
		save.ImagePricing = patch.ImagePricing
	}
	if patch.VideoConfig != nil {
		save.VideoConfig = patch.VideoConfig
	}
	if patch.VideoPricing != nil {
		save.VideoPricing = patch.VideoPricing
	}
	if patch.FallbackModelID != nil {
		save.FallbackModelID = strings.TrimSpace(*patch.FallbackModelID)
	}
	if patch.AdvancedConfig != nil {
		if patch.AdvancedConfig.ContextWindowTokens != nil {
			save.AdvancedConfig.ContextWindowTokens = *patch.AdvancedConfig.ContextWindowTokens
		}
		if patch.AdvancedConfig.MaxOutputTokens != nil {
			save.AdvancedConfig.MaxOutputTokens = *patch.AdvancedConfig.MaxOutputTokens
		}
		if patch.AdvancedConfig.SupportsVision != nil {
			save.AdvancedConfig.SupportsVision = *patch.AdvancedConfig.SupportsVision
		}
		if patch.AdvancedConfig.SupportsReasoning != nil {
			save.AdvancedConfig.SupportsReasoning = *patch.AdvancedConfig.SupportsReasoning
		}
		if patch.AdvancedConfig.SupportsTools != nil {
			save.AdvancedConfig.SupportsTools = *patch.AdvancedConfig.SupportsTools
		}
		if patch.AdvancedConfig.SupportsJsonSchemaOutput != nil {
			save.AdvancedConfig.SupportsJsonSchemaOutput = *patch.AdvancedConfig.SupportsJsonSchemaOutput
		}
		if patch.AdvancedConfig.SupportsNativeWebSearch != nil {
			save.AdvancedConfig.SupportsNativeWebSearch = *patch.AdvancedConfig.SupportsNativeWebSearch
		}
		if patch.AdvancedConfig.SupportsMidConversationSystem != nil {
			save.AdvancedConfig.SupportsMidConversationSystem = *patch.AdvancedConfig.SupportsMidConversationSystem
		}
		if patch.AdvancedConfig.SupportsVideo != nil {
			save.AdvancedConfig.SupportsVideo = *patch.AdvancedConfig.SupportsVideo
		}
		if patch.AdvancedConfig.SupportsAudio != nil {
			save.AdvancedConfig.SupportsAudio = *patch.AdvancedConfig.SupportsAudio
		}
		if patch.AdvancedConfig.SupportsPdf != nil {
			save.AdvancedConfig.SupportsPdf = *patch.AdvancedConfig.SupportsPdf
		}
		if patch.AdvancedConfig.ReasoningLevels != nil {
			save.AdvancedConfig.ReasoningLevels = append([]string(nil), patch.AdvancedConfig.ReasoningLevels...)
		}
		if patch.AdvancedConfig.ReasoningMap != nil {
			save.AdvancedConfig.ReasoningMap = *patch.AdvancedConfig.ReasoningMap
		}
	}
	if patch.Authorization != nil {
		save.Authorization = *patch.Authorization
	}
	if patch.TagIDs != nil {
		save.TagIDs = append([]string(nil), (*patch.TagIDs)...)
	}
	return save
}

func sameModelConfig(a, b Model) bool {
	return a.ModelID == b.ModelID && a.DisplayName == b.DisplayName &&
		a.Protocol == b.Protocol && a.Kind == b.Kind && a.Provider == b.Provider &&
		a.BaseURL == b.BaseURL && a.ProxyID == b.ProxyID && a.APIKey == b.APIKey &&
		reflect.DeepEqual(a.AdvancedConfig, b.AdvancedConfig) && a.CreditMultiplier == b.CreditMultiplier &&
		sameJSON(a.ProviderOptions, b.ProviderOptions) &&
		reflect.DeepEqual(a.ImageConfig, b.ImageConfig) &&
		reflect.DeepEqual(a.ImagePricing, b.ImagePricing) &&
		reflect.DeepEqual(a.VideoConfig, b.VideoConfig) &&
		reflect.DeepEqual(a.VideoPricing, b.VideoPricing) &&
		a.FallbackModelID == b.FallbackModelID &&
		reflect.DeepEqual(a.EmbeddingConfig, b.EmbeddingConfig) &&
		sameAuthorization(a.Authorization, b.Authorization) &&
		sameStringSet(tagIDs(a.Tags), b.TagIDs)
}

func sameAuthorization(a, b Authorization) bool {
	a, b = normalizeAuthorization(a), normalizeAuthorization(b)
	return a.AllUsers == b.AllUsers && sameStringSet(a.UserIDs, b.UserIDs) &&
		sameStringSet(a.GroupIDs, b.GroupIDs)
}

func sameStringSet(a, b []string) bool {
	normalize := func(values []string) []string {
		out := make([]string, 0, len(values))
		for _, value := range values {
			value = strings.TrimSpace(value)
			if value != "" {
				out = append(out, value)
			}
		}
		slices.Sort(out)
		return slices.Compact(out)
	}
	return slices.Equal(normalize(a), normalize(b))
}

func sameJSON(a, b json.RawMessage) bool {
	if len(bytes.TrimSpace(a)) == 0 || len(bytes.TrimSpace(b)) == 0 {
		return len(bytes.TrimSpace(a)) == len(bytes.TrimSpace(b))
	}
	var av, bv any
	if json.Unmarshal(a, &av) != nil || json.Unmarshal(b, &bv) != nil {
		return bytes.Equal(bytes.TrimSpace(a), bytes.TrimSpace(b))
	}
	return reflect.DeepEqual(av, bv)
}

func normalizeModelBaseURL(value string) string {
	return strings.TrimRight(strings.TrimSpace(value), "/")
}

func modelIdentityKey(modelID string, protocol Protocol, baseURL string) string {
	return strings.TrimSpace(modelID) + "\x00" + string(protocol) + "\x00" + normalizeModelBaseURL(baseURL)
}

func isModelIdentityConflict(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "models_system_identity_key"
}

func friendlyModelWriteError(err error) error {
	if isModelIdentityConflict(err) {
		return errors.New("已存在相同 model_id、protocol 和 base_url 的系统模型")
	}
	return err
}

func newBatchResult(total int) BatchResult {
	return BatchResult{Total: total, Items: make([]BatchItemResult, total)}
}

func (r *BatchResult) fail(index int, err error) {
	r.Items[index].Status = bulkStatusError
	r.Items[index].Error = err.Error()
}

func (r *BatchResult) finish() {
	r.Created, r.Updated, r.Skipped, r.Failed = 0, 0, 0, 0
	for _, item := range r.Items {
		switch item.Status {
		case bulkStatusCreated:
			r.Created++
		case bulkStatusUpdated:
			r.Updated++
		case bulkStatusSkipped:
			r.Skipped++
		case bulkStatusError:
			r.Failed++
		}
	}
}
