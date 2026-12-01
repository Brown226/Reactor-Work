package legacymigrate

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/secret"
)

const legacySealedPrefix = "enc:v1:"

// decodeLegacyKey 解析旧服务端 REACTOR_SECRET_KEY（32 字节 hex 或 base64）。
func decodeLegacyKey(value string) ([]byte, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil, nil
	}
	if raw, err := hex.DecodeString(value); err == nil && len(raw) == 32 {
		return raw, nil
	}
	for _, enc := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding} {
		if raw, err := enc.DecodeString(value); err == nil && len(raw) == 32 {
			return raw, nil
		}
	}
	return nil, errors.New("--legacy-secret-key 必须是 32 字节的 hex 或 base64")
}

// openLegacySecret 解开旧服务端 enc:v1:<iv>:<tag>:<ct> 密文。
// 无前缀的历史明文原样返回（旧实现向后兼容同款语义）。
func openLegacySecret(value string, key []byte) (string, error) {
	if !strings.HasPrefix(value, legacySealedPrefix) {
		return value, nil
	}
	if len(key) != 32 {
		return "", errors.New("旧库存在加密密钥但未提供 --legacy-secret-key")
	}
	parts := strings.Split(strings.TrimPrefix(value, legacySealedPrefix), ":")
	if len(parts) != 3 {
		return "", errors.New("旧密文格式非法")
	}
	iv, err := base64.StdEncoding.DecodeString(parts[0])
	if err != nil {
		return "", fmt.Errorf("旧密文 IV 非法: %w", err)
	}
	tag, err := base64.StdEncoding.DecodeString(parts[1])
	if err != nil {
		return "", fmt.Errorf("旧密文认证标签非法: %w", err)
	}
	ct, err := base64.StdEncoding.DecodeString(parts[2])
	if err != nil {
		return "", fmt.Errorf("旧密文正文非法: %w", err)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	plain, err := gcm.Open(nil, iv, append(ct, tag...), nil)
	if err != nil {
		return "", fmt.Errorf("旧密文校验失败（密钥不匹配？）: %w", err)
	}
	return string(plain), nil
}

type legacyProvider struct {
	ID            int
	Code          string
	Name          *string
	BaseURL       *string
	API           string
	Headers       []byte
	ModelType     string
	Sort          int
	DirectBaseURL *string
	Enabled       bool
	BindSecretID  *int
}

type legacyModel struct {
	ID          int
	ProviderID  *int
	Model       string
	DisplayName *string
	ModelType   string
	Enabled     bool
	Sort        int
	Pricing     []byte
}

// migrateModels 迁移供应商（含解密后的密钥）与模型。
//
// 旧密钥是 AES-GCM 明文信封，新库要求 enc:v1: 信封；迁移时先在内存解密，再用
// secret.Seal 重新加密，明文不落库、不写日志。
func (r *Runner) migrateModels(ctx context.Context) (StepResult, error) {
	result := StepResult{Name: StepModels}

	// 旧 secrets 以 id → apiKey 缓存，供应商通过 bind_secret_id 引用。
	secrets := map[int]string{}
	var secretErrs int
	err := r.queryLegacy(ctx, `SELECT id, coalesce(field_values->>'apiKey','') FROM secrets`, nil, func(rows pgx.Rows) error {
		var id int
		var sealed string
		if err := rows.Scan(&id, &sealed); err != nil {
			return err
		}
		if sealed == "" {
			return nil
		}
		plain, err := openLegacySecret(sealed, r.legacyKey)
		if err != nil {
			secretErrs++
			result.Notes = append(result.Notes, fmt.Sprintf("密钥 %d 解密失败：%v", id, err))
			return nil
		}
		secrets[id] = plain
		return nil
	})
	if err != nil {
		return result, err
	}
	if secretErrs > 0 {
		result.Skipped += secretErrs
	}

	providers := []legacyProvider{}
	err = r.queryLegacy(ctx, `
		SELECT id, coalesce(code,''), name, base_url, api, headers, model_type, sort,
		       direct_base_url, coalesce(enabled,true), bind_secret_id
		FROM ai_providers ORDER BY sort, id`, nil, func(rows pgx.Rows) error {
		var p legacyProvider
		if err := rows.Scan(&p.ID, &p.Code, &p.Name, &p.BaseURL, &p.API, &p.Headers, &p.ModelType,
			&p.Sort, &p.DirectBaseURL, &p.Enabled, &p.BindSecretID); err != nil {
			return err
		}
		providers = append(providers, p)
		return nil
	})
	if err != nil {
		return result, err
	}

	providerIDs := map[int]string{}
	for _, p := range providers {
		if strings.TrimSpace(p.Code) == "" {
			result.Skipped++
			result.Notes = append(result.Notes, fmt.Sprintf("供应商 %d 缺少 code，跳过", p.ID))
			continue
		}
		// 旧库 'auto' 在新库仍是合法值（providerAPIs 含 auto），保持原值即可。
		api := strings.TrimSpace(p.API)
		if api == "" {
			api = "openai-chat"
		}
		modelType := strings.TrimSpace(p.ModelType)
		if modelType == "" {
			modelType = "chat"
		}
		headers := p.Headers
		if len(headers) == 0 {
			headers = []byte("{}")
		}
		id := uuidV5(providerKey(p.Code))
		providerIDs[p.ID] = id
		if r.opts.DryRun {
			result.Migrated++
			continue
		}
		// 密钥：旧库引用 secrets.id；解出的明文重新用目标信封加密。
		sealedKey := ""
		if p.BindSecretID != nil {
			if plain, ok := secrets[*p.BindSecretID]; ok && plain != "" {
				encrypted, err := secret.Seal(plain)
				if err != nil {
					return result, fmt.Errorf("重新加密供应商 %s 密钥: %w", p.Code, err)
				}
				sealedKey = encrypted
			} else {
				result.Notes = append(result.Notes, fmt.Sprintf("供应商 %s 的密钥未迁移（缺失或解密失败）", p.Code))
			}
		}
		inserted, err := r.upsert(ctx, `
			INSERT INTO model_providers (id, code, name, base_url, api_key, api, headers,
				direct_base_url, enabled, model_type, sort)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
			ON CONFLICT (code) WHERE deleted_at IS NULL DO UPDATE SET
				name = EXCLUDED.name,
				base_url = EXCLUDED.base_url,
				api_key = CASE WHEN EXCLUDED.api_key = '' THEN model_providers.api_key ELSE EXCLUDED.api_key END,
				api = EXCLUDED.api,
				headers = EXCLUDED.headers,
				direct_base_url = EXCLUDED.direct_base_url,
				enabled = EXCLUDED.enabled,
				model_type = EXCLUDED.model_type,
				sort = EXCLUDED.sort,
				updated_at = now()`,
			id, p.Code, coalesce(p.Name, p.Code), coalesce(p.BaseURL, ""), sealedKey, api,
			string(headers), p.DirectBaseURL, p.Enabled, modelType, p.Sort)
		if err != nil {
			return result, fmt.Errorf("写入供应商 %s: %w", p.Code, err)
		}
		countUpsert(&result, inserted)
		if _, err := r.target.Exec(ctx, `
			INSERT INTO reactor_legacy_providers (legacy_provider_id, provider_id)
			VALUES ($1, $2)
			ON CONFLICT (legacy_provider_id) DO UPDATE SET provider_id = EXCLUDED.provider_id`,
			p.ID, id); err != nil {
			return result, fmt.Errorf("写入供应商映射 %s: %w", p.Code, err)
		}
	}

	models := []legacyModel{}
	err = r.queryLegacy(ctx, `
		SELECT id, provider_id, coalesce(model,''), display_name, coalesce(model_type,'chat'),
		       coalesce(enabled,true), coalesce(sort,0), coalesce(pricing,'{}'::jsonb)
		FROM ai_models ORDER BY sort, id`, nil, func(rows pgx.Rows) error {
		var m legacyModel
		if err := rows.Scan(&m.ID, &m.ProviderID, &m.Model, &m.DisplayName, &m.ModelType,
			&m.Enabled, &m.Sort, &m.Pricing); err != nil {
			return err
		}
		models = append(models, m)
		return nil
	})
	if err != nil {
		return result, err
	}
	codeByProviderID := map[int]string{}
	for _, p := range providers {
		codeByProviderID[p.ID] = p.Code
	}
	for _, m := range models {
		if strings.TrimSpace(m.Model) == "" {
			result.Skipped++
			result.Notes = append(result.Notes, fmt.Sprintf("模型 %d 缺少 model 标识，跳过", m.ID))
			continue
		}
		// 新库只支持 text 类模型经 openai/anthropic 协议转发；旧库 embedding/rerank
		// 需要单独的 kind 与配置，这里不伪造，交给人工补齐。
		if mt := strings.ToLower(strings.TrimSpace(m.ModelType)); mt != "" && mt != "chat" {
			result.Skipped++
			result.Notes = append(result.Notes, fmt.Sprintf("模型 %s 类型 %s 需人工配置（新库 kind/protocol 不同）", m.Model, mt))
			continue
		}
		var providerCode string
		var providerID *string
		if m.ProviderID != nil {
			providerCode = codeByProviderID[*m.ProviderID]
			if id, ok := providerIDs[*m.ProviderID]; ok {
				providerID = &id
			}
		}
		id := uuidV5(modelKey(providerCode, m.Model))
		if r.opts.DryRun {
			result.Migrated++
			continue
		}
		inserted, err := r.upsert(ctx, `
			INSERT INTO models (id, ownership_type, owner_user_id, model_id, display_name,
				protocol, base_url, api_key, advanced_config, enabled, kind, provider, provider_ref)
			VALUES ($1, 'system', $2, $3, $4, 'openai_chat_completions', '', '', '{}'::jsonb, $5, 'text', 'passthrough', $6)
			ON CONFLICT (id) DO UPDATE SET
				display_name = EXCLUDED.display_name,
				enabled = EXCLUDED.enabled,
				provider_ref = EXCLUDED.provider_ref,
				updated_at = now()`,
			id, r.adminID, m.Model, coalesce(m.DisplayName, m.Model), m.Enabled, providerID)
		if err != nil {
			return result, fmt.Errorf("写入模型 %s: %w", m.Model, err)
		}
		countUpsert(&result, inserted)
		if _, err := r.target.Exec(ctx, `
			INSERT INTO reactor_legacy_models (legacy_model_id, model_id)
			VALUES ($1, $2) ON CONFLICT (legacy_model_id) DO UPDATE SET model_id = EXCLUDED.model_id`,
			m.ID, id); err != nil {
			return result, fmt.Errorf("写入模型映射 %s: %w", m.Model, err)
		}
		// 旧模型 scope_kind='all' 对应新库的系统资源授权。
		if err := r.grantAllUsers(ctx, "model", id); err != nil {
			return result, fmt.Errorf("授权模型 %s: %w", m.Model, err)
		}
	}
	return result, nil
}

// grantAllUsers 给系统资源写 all_users 授权（幂等）。
func (r *Runner) grantAllUsers(ctx context.Context, resourceType, resourceID string) error {
	if r.opts.DryRun {
		return nil
	}
	_, err := r.target.Exec(ctx, `
		INSERT INTO resource_access_grants (resource_type, resource_id, access_level, granted_by_user_id, all_users)
		VALUES ($1, $2, 'read_only', $3, true)
		ON CONFLICT (resource_type, resource_id) WHERE all_users DO NOTHING`,
		resourceType, resourceID, r.adminID)
	return err
}

func coalesce(v *string, fallback string) string {
	if v == nil || strings.TrimSpace(*v) == "" {
		return fallback
	}
	return *v
}

// atoiOr 便于把 text 形式的可选数字列读成 int。
func atoiOr(v string, fallback int) int {
	n, err := strconv.Atoi(strings.TrimSpace(v))
	if err != nil {
		return fallback
	}
	return n
}
