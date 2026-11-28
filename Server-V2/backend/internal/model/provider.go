package model

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/secret"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Provider 是「可复用的上游连接配置」。
//
// 与旧版 ai_providers 的差异：V2 的模型记录仍自带 base_url/api_key，
// 供应商只做分组、预填与连通性测试；不做运行时路由的唯一事实源，
// 避免出现「改供应商地址，线上模型静默换上游」这类不可见变更。
type ModelProvider struct {
	ID             string            `json:"id"`
	Code           string            `json:"code"`
	Name           string            `json:"name"`
	BaseURL        string            `json:"base_url"`
	API            string            `json:"api"`
	Headers        map[string]string `json:"headers"`
	DirectBaseURL  string            `json:"direct_base_url"`
	Enabled        bool              `json:"enabled"`
	ModelType      string            `json:"model_type"`
	Sort           int               `json:"sort"`
	APIKeySet      bool              `json:"api_key_set"`
	ModelCount     int               `json:"model_count"`
}

type ProviderInput struct {
	Code          string            `json:"code"`
	Name          string            `json:"name"`
	BaseURL       string            `json:"base_url"`
	APIKey        string            `json:"api_key"`
	API           string            `json:"api"`
	Headers       map[string]string `json:"headers"`
	DirectBaseURL string            `json:"direct_base_url"`
	Enabled       *bool             `json:"enabled"`
	ModelType     string            `json:"model_type"`
	Sort          int               `json:"sort"`
}

var providerAPIs = []string{"auto", "openai-chat", "openai-responses", "anthropic-messages"}

type ProviderService struct {
	pool *pgxpool.Pool
}

func NewProviderService(pool *pgxpool.Pool) *ProviderService {
	return &ProviderService{pool: pool}
}

func (s *ProviderService) RegisterAdmin(router chi.Router) {
	router.Get("/model-providers", s.list)
	router.Post("/model-providers", s.create)
	router.Put("/model-providers/{providerID}", s.update)
	router.Delete("/model-providers/{providerID}", s.delete)
	router.Post("/model-providers/{providerID}/test", s.test)
	router.Post("/model-providers/{providerID}/discover", s.discover)
}

func (s *ProviderService) list(w http.ResponseWriter, r *http.Request) {
	rows, err := s.pool.Query(r.Context(), `
		SELECT p.id::text, p.code, p.name, p.base_url, p.api, p.headers,
		       coalesce(p.direct_base_url, ''), p.enabled, p.model_type, p.sort,
		       p.api_key <> '',
		       (SELECT count(*) FROM models m WHERE m.provider_ref = p.id AND m.deleted_at IS NULL)
		FROM model_providers p
		WHERE p.deleted_at IS NULL
		ORDER BY p.model_type, p.sort, p.created_at`)
	if err != nil {
		modelError(r.Context(), w, http.StatusInternalServerError, "读取模型供应商失败")
		return
	}
	defer rows.Close()
	items := make([]ModelProvider, 0)
	for rows.Next() {
		var item ModelProvider
		var headers []byte
		if err := rows.Scan(&item.ID, &item.Code, &item.Name, &item.BaseURL, &item.API, &headers,
			&item.DirectBaseURL, &item.Enabled, &item.ModelType, &item.Sort,
			&item.APIKeySet, &item.ModelCount); err != nil {
			modelError(r.Context(), w, http.StatusInternalServerError, "读取模型供应商失败")
			return
		}
		item.Headers = map[string]string{}
		_ = json.Unmarshal(headers, &item.Headers)
		items = append(items, item)
	}
	modelJSON(w, http.StatusOK, map[string]any{"providers": items})
}

func normalizeProviderInput(input *ProviderInput) error {
	input.Code = strings.TrimSpace(input.Code)
	input.Name = strings.TrimSpace(input.Name)
	input.BaseURL = strings.TrimRight(strings.TrimSpace(input.BaseURL), "/")
	input.API = strings.TrimSpace(input.API)
	input.ModelType = strings.TrimSpace(input.ModelType)
	if input.ModelType == "" {
		input.ModelType = "chat"
	}
	if input.Name == "" || input.BaseURL == "" {
		return errors.New("名称和 Base URL 不能为空")
	}
	if input.Code == "" {
		input.Code = input.Name
	}
	parsed, err := url.Parse(input.BaseURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" {
		return errors.New("Base URL 必须是有效的 HTTP(S) 地址")
	}
	if input.API == "" {
		input.API = "openai-chat"
	}
	if !slices.Contains(providerAPIs, input.API) {
		return errors.New("上游协议类型无效")
	}
	if input.DirectBaseURL != "" {
		direct, err := url.Parse(strings.TrimSpace(input.DirectBaseURL))
		if err != nil || (direct.Scheme != "http" && direct.Scheme != "https") || direct.Hostname() == "" {
			return errors.New("客户端直连地址必须是有效的 HTTP(S) 地址")
		}
	}
	if input.Headers == nil {
		input.Headers = map[string]string{}
	}
	for key := range input.Headers {
		lower := strings.ToLower(strings.TrimSpace(key))
		if lower == "authorization" || lower == "x-api-key" || lower == "host" ||
			lower == "content-length" || lower == "cookie" {
			return errors.New("自定义请求头不能覆盖鉴权或传输类头")
		}
	}
	return nil
}

func (s *ProviderService) create(w http.ResponseWriter, r *http.Request) {
	var input ProviderInput
	if err := decodeModelRequest(w, r, &input); err != nil {
		modelError(r.Context(), w, http.StatusBadRequest, "请求格式无效")
		return
	}
	if err := normalizeProviderInput(&input); err != nil {
		modelError(r.Context(), w, http.StatusBadRequest, err.Error())
		return
	}
	sealed, err := secret.Seal(strings.TrimSpace(input.APIKey))
	if err != nil {
		modelError(r.Context(), w, http.StatusInternalServerError, "加密供应商密钥失败")
		return
	}
	headers, _ := json.Marshal(input.Headers)
	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	var id string
	err = s.pool.QueryRow(r.Context(), `
		INSERT INTO model_providers (code, name, base_url, api_key, api, headers, direct_base_url, enabled, model_type, sort)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id::text`,
		input.Code, input.Name, input.BaseURL, sealed, input.API, headers,
		nullIfEmpty(input.DirectBaseURL), enabled, input.ModelType, input.Sort,
	).Scan(&id)
	if err != nil {
		if strings.Contains(err.Error(), "model_providers_code_key") {
			modelError(r.Context(), w, http.StatusConflict, "供应商编码已存在")
			return
		}
		modelError(r.Context(), w, http.StatusInternalServerError, "创建模型供应商失败")
		return
	}
	modelJSON(w, http.StatusCreated, map[string]any{"id": id})
}

func (s *ProviderService) update(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "providerID")
	var input ProviderInput
	if err := decodeModelRequest(w, r, &input); err != nil {
		modelError(r.Context(), w, http.StatusBadRequest, "请求格式无效")
		return
	}
	if err := normalizeProviderInput(&input); err != nil {
		modelError(r.Context(), w, http.StatusBadRequest, err.Error())
		return
	}
	// 空 api_key 表示"不修改"，与旧版一致：避免编辑其他字段时把密钥清空。
	var sealed any
	if key := strings.TrimSpace(input.APIKey); key != "" {
		value, err := secret.Seal(key)
		if err != nil {
			modelError(r.Context(), w, http.StatusInternalServerError, "加密供应商密钥失败")
			return
		}
		sealed = value
	}
	headers, _ := json.Marshal(input.Headers)
	tag, err := s.pool.Exec(r.Context(), `
		UPDATE model_providers SET
			code = $2, name = $3, base_url = $4,
			api_key = coalesce($5, api_key),
			api = $6, headers = $7, direct_base_url = $8,
			enabled = coalesce($9, enabled), model_type = $10, sort = $11,
			updated_at = now()
		WHERE id = $1 AND deleted_at IS NULL`,
		id, input.Code, input.Name, input.BaseURL, sealed, input.API, headers,
		nullIfEmpty(input.DirectBaseURL), input.Enabled, input.ModelType, input.Sort,
	)
	if err != nil {
		if strings.Contains(err.Error(), "model_providers_code_key") {
			modelError(r.Context(), w, http.StatusConflict, "供应商编码已存在")
			return
		}
		modelError(r.Context(), w, http.StatusInternalServerError, "更新模型供应商失败")
		return
	}
	if tag.RowsAffected() == 0 {
		modelError(r.Context(), w, http.StatusNotFound, "模型供应商不存在")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *ProviderService) delete(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "providerID")
	tag, err := s.pool.Exec(r.Context(),
		`UPDATE model_providers SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL`, id)
	if err != nil {
		modelError(r.Context(), w, http.StatusInternalServerError, "删除模型供应商失败")
		return
	}
	if tag.RowsAffected() == 0 {
		modelError(r.Context(), w, http.StatusNotFound, "模型供应商不存在")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// test 用已保存的凭据请求一次上游 /models，验证连通性与密钥。
// 只回状态码与模型数量，不回传上游响应体，避免把错误详情里的地址/密钥带出。
func (s *ProviderService) test(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "providerID")
	var baseURL, api, sealed string
	var headers []byte
	err := s.pool.QueryRow(r.Context(),
		`SELECT base_url, api, api_key, headers FROM model_providers WHERE id = $1 AND deleted_at IS NULL`,
		id).Scan(&baseURL, &api, &sealed, &headers)
	if errors.Is(err, pgx.ErrNoRows) {
		modelError(r.Context(), w, http.StatusNotFound, "模型供应商不存在")
		return
	}
	if err != nil {
		modelError(r.Context(), w, http.StatusInternalServerError, "读取模型供应商失败")
		return
	}
	apiKey, err := secret.Open(sealed)
	if err != nil {
		modelError(r.Context(), w, http.StatusInternalServerError, "解密供应商密钥失败")
		return
	}
	custom := map[string]string{}
	_ = json.Unmarshal(headers, &custom)
	count, status, err := probeProviderModels(r.Context(), baseURL, api, apiKey, custom)
	if err != nil {
		modelError(r.Context(), w, http.StatusBadGateway, err.Error())
		return
	}
	modelJSON(w, http.StatusOK, map[string]any{"ok": true, "http_status": status, "model_count": count})
}

// discover 返回上游 /models 的模型 id，供管理台"拉取模型"后批量导入。
// 只回 id 列表，不回上游原始响应，避免把供应商侧的额外字段带进管理台。
func (s *ProviderService) discover(w http.ResponseWriter, r *http.Request) {
	models, err := s.Discover(r.Context(), chi.URLParam(r, "providerID"))
	if err != nil {
		modelError(r.Context(), w, http.StatusBadGateway, err.Error())
		return
	}
	ids := make([]string, 0, len(models))
	for _, item := range models {
		ids = append(ids, item.ID)
	}
	modelJSON(w, http.StatusOK, map[string]any{"models": ids})
}

func nullIfEmpty(value string) any {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	return value
}

// ProviderCatalog 供管理台"从供应商拉取模型"使用：返回上游 /models 的 id 列表。
func (s *ProviderService) Discover(ctx context.Context, providerID string) ([]DiscoveredModel, error) {
	var baseURL, api, sealed string
	var headers []byte
	err := s.pool.QueryRow(ctx,
		`SELECT base_url, api, api_key, headers FROM model_providers WHERE id = $1 AND deleted_at IS NULL`,
		providerID).Scan(&baseURL, &api, &sealed, &headers)
	if err != nil {
		return nil, errors.New("模型供应商不存在")
	}
	apiKey, err := secret.Open(sealed)
	if err != nil {
		return nil, errors.New("解密供应商密钥失败")
	}
	custom := map[string]string{}
	_ = json.Unmarshal(headers, &custom)
	return discoverProviderModels(ctx, baseURL, api, apiKey, custom)
}
