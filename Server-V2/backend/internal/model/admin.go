package model

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/rootgroup"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/go-chi/chi/v5"
)

func (s *Service) RegisterAdmin(router chi.Router) {
	router.Get("/models", s.listModels)
	router.Get("/models/authorization-subjects", func(w http.ResponseWriter, r *http.Request) {
		subjects, err := s.Subjects(r.Context())
		if err != nil {
			logging.Event(r.Context(), slog.Default(), slog.LevelError, "model.operation.error", "读取模型授权对象失败", "module", "model", "operation", "RegisterAdmin", "error", err)
			modelError(r.Context(), w, http.StatusInternalServerError, "读取授权对象失败")
			return
		}
		modelJSON(w, http.StatusOK, subjects)
	})
	router.Get("/models/video-capabilities", func(w http.ResponseWriter, r *http.Request) {
		cap, err := VideoCapabilitiesFor(Provider(r.URL.Query().Get("provider")), r.URL.Query().Get("model_id"))
		if err != nil {
			modelError(r.Context(), w, http.StatusBadRequest, err.Error())
			return
		}
		modelJSON(w, http.StatusOK, cap)
	})
	router.Get("/models/image-capabilities", func(w http.ResponseWriter, r *http.Request) {
		cap, err := s.DescribeImage(Provider(r.URL.Query().Get("provider")), "")
		if err != nil {
			modelError(r.Context(), w, http.StatusBadRequest, err.Error())
			return
		}
		modelJSON(w, http.StatusOK, map[string]any{
			"operations": cap.Operations, "qualities": cap.Qualities,
			"aspect_ratios": cap.AspectRatios, "allowed_aspect_ratios": cap.AllowedAspectRatios,
			"max_images": cap.MaxImages, "max_reference_images": cap.MaxReferenceImages,
			"supports_reference_image": cap.SupportsReference, "supports_mask": cap.SupportsMask,
		})
	})
	router.Post("/models/discover", s.discoverModels)
	// Reactor：按模型名推断上下文/最大输出与能力位，供新增表单自动填写。
	router.Get("/models/profile", s.modelProfile)
	router.Post("/models/{modelID}/probe", s.probeModel)
	router.Post("/models/import", s.importModels)
	router.Patch("/models/bulk", s.bulkPatchModels)
	router.Get("/models/fallback-candidates", s.fallbackCandidates)
	router.Post("/models", s.createModel)
	router.Put("/models/{modelID}", s.updateModel)
	router.Patch("/models/{modelID}/enabled", s.setModelEnabled)
	// Reactor：直连模式开关（行级一键切换，语义见 model.go DirectEnabled 注释）。
	router.Patch("/models/{modelID}/direct", s.setModelDirect)
	// Reactor：从供应商发现的模型列表批量创建会话模型（连接继承供应商）。
	router.Post("/model-providers/{providerID}/import-models", s.importProviderModels)
	router.Delete("/models/{modelID}", s.deleteModel)
}

func (s *Service) fallbackCandidates(w http.ResponseWriter, r *http.Request) {
	protocol := Protocol(strings.TrimSpace(r.URL.Query().Get("protocol")))
	kind := Kind(strings.TrimSpace(r.URL.Query().Get("kind")))
	if kind == "" {
		kind = KindText
	}
	items, err := s.FallbackCandidates(r.Context(), protocol, kind,
		strings.TrimSpace(r.URL.Query().Get("exclude_id")),
		strings.TrimSpace(r.URL.Query().Get("credit_multiplier")))
	if err != nil {
		modelError(r.Context(), w, http.StatusBadRequest, err.Error())
		return
	}
	modelJSON(w, http.StatusOK, map[string]any{"models": items})
}

// modelProfile 按模型名返回推断出的上下文、最大输出与能力位。
// 管理台新增模型时用它在管理员输入模型 id 后自动填写表单。
func (s *Service) modelProfile(w http.ResponseWriter, r *http.Request) {
	modelID := strings.TrimSpace(r.URL.Query().Get("model_id"))
	if modelID == "" || len(modelID) > 512 {
		modelError(r.Context(), w, http.StatusBadRequest, "model_id 不能为空")
		return
	}
	modelJSON(w, http.StatusOK, InferModelProfile(modelID))
}

func (s *Service) importModels(w http.ResponseWriter, r *http.Request) {
	items, err := decodeImportModels(w, r)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			modelError(r.Context(), w, http.StatusRequestEntityTooLarge, fmt.Sprintf("导入内容不能超过 %d MiB", MaxBulkImportBytes>>20))
			return
		}
		modelError(r.Context(), w, http.StatusBadRequest, err.Error())
		return
	}
	user, _ := identity.UserFromContext(r.Context())
	modelJSON(w, http.StatusOK, s.Import(r.Context(), user.ID, items))
}

func (s *Service) bulkPatchModels(w http.ResponseWriter, r *http.Request) {
	var input BulkPatchInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&input); err != nil {
		modelError(r.Context(), w, http.StatusBadRequest, "请求格式无效")
		return
	}
	if len(input.IDs) == 0 {
		modelError(r.Context(), w, http.StatusBadRequest, "ids 不能为空")
		return
	}
	if len(input.IDs) > MaxBulkModels {
		modelError(r.Context(), w, http.StatusBadRequest, fmt.Sprintf("一次最多批量修改 %d 个模型", MaxBulkModels))
		return
	}
	input.IDs = NormalizeModelIDs(input.IDs)
	if len(input.IDs) == 0 {
		modelError(r.Context(), w, http.StatusBadRequest, "ids 不能为空")
		return
	}
	if !input.HasChanges() {
		modelError(r.Context(), w, http.StatusBadRequest, "没有要修改的字段")
		return
	}
	user, _ := identity.UserFromContext(r.Context())
	modelJSON(w, http.StatusOK, s.BulkUpdate(r.Context(), user.ID, input))
}

func decodeImportModels(w http.ResponseWriter, r *http.Request) ([]ImportItem, error) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, MaxBulkImportBytes))
	if err != nil {
		return nil, err
	}
	body = bytes.TrimSpace(body)
	if len(body) == 0 {
		return nil, errors.New("请求体不能为空")
	}
	var items []ImportItem
	if body[0] == '[' {
		if err := json.Unmarshal(body, &items); err != nil {
			return nil, errors.New("请求格式无效")
		}
	} else {
		var payload struct {
			Models []ImportItem `json:"models"`
		}
		if err := json.Unmarshal(body, &payload); err != nil {
			return nil, errors.New("请求格式无效")
		}
		items = payload.Models
	}
	if len(items) == 0 {
		return nil, errors.New("models 不能为空")
	}
	if len(items) > MaxBulkModels {
		return nil, fmt.Errorf("一次最多导入 %d 个模型", MaxBulkModels)
	}
	return items, nil
}

func (s *Service) createModel(w http.ResponseWriter, r *http.Request) {
	var input SaveInput
	if err := decodeModelRequest(w, r, &input); err != nil {
		slog.WarnContext(r.Context(), "操作失败", "module", "model", "operation", "createModel", "error", err)
		modelError(r.Context(), w, http.StatusBadRequest, "请求格式无效")
		return
	}
	user, _ := identity.UserFromContext(r.Context())
	item, err := s.Create(r.Context(), user.ID, input)
	if err != nil {
		modelError(r.Context(), w, http.StatusBadRequest, err.Error())
		return
	}
	modelJSON(w, http.StatusCreated, presentModel(item))
}

func (s *Service) updateModel(w http.ResponseWriter, r *http.Request) {
	var input SaveInput
	if err := decodeModelRequest(w, r, &input); err != nil {
		slog.WarnContext(r.Context(), "操作失败", "module", "model", "operation", "updateModel", "error", err)
		modelError(r.Context(), w, http.StatusBadRequest, "请求格式无效")
		return
	}
	user, _ := identity.UserFromContext(r.Context())
	item, err := s.Update(r.Context(), chi.URLParam(r, "modelID"), user.ID, input)
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, ErrNotFound) {
			status = http.StatusNotFound
		} else {
			logging.Event(r.Context(), slog.Default(), slog.LevelError, "model.operation.error", "操作模型失败", "module", "model", "operation", "updateModel", "model_id", chi.URLParam(r, "modelID"), "error", err)
		}
		modelError(r.Context(), w, status, err.Error())
		return
	}
	modelJSON(w, http.StatusOK, presentModel(item))
}

func (s *Service) setModelEnabled(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Enabled *bool `json:"enabled"`
	}
	if err := decodeModelRequest(w, r, &input); err != nil || input.Enabled == nil {
		if err != nil {
			slog.WarnContext(r.Context(), "操作失败", "module", "model", "operation", "setModelEnabled", "error", err)
		}
		modelError(r.Context(), w, http.StatusBadRequest, "enabled 必须是布尔值")
		return
	}
	item, err := s.SetEnabled(r.Context(), chi.URLParam(r, "modelID"), *input.Enabled)
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, ErrNotFound) {
			status = http.StatusNotFound
		} else {
			logging.Event(r.Context(), slog.Default(), slog.LevelError, "model.operation.error", "操作模型失败", "module", "model", "operation", "setModelEnabled", "model_id", chi.URLParam(r, "modelID"), "error", err)
		}
		modelError(r.Context(), w, status, err.Error())
		return
	}
	modelJSON(w, http.StatusOK, presentModel(item))
}

// setModelDirect 切换直连模式（Reactor）。开启后 /api/v1/models 向授权用户下发
// 该模型的上游地址与解密密钥，桌面端按用户自己的出口 IP 直连上游。
func (s *Service) setModelDirect(w http.ResponseWriter, r *http.Request) {
	var input struct {
		DirectEnabled *bool `json:"direct_enabled"`
	}
	if err := decodeModelRequest(w, r, &input); err != nil || input.DirectEnabled == nil {
		if err != nil {
			slog.WarnContext(r.Context(), "操作失败", "module", "model", "operation", "setModelDirect", "error", err)
		}
		modelError(r.Context(), w, http.StatusBadRequest, "direct_enabled 必须是布尔值")
		return
	}
	modelID := chi.URLParam(r, "modelID")
	if err := s.repository.SetDirectEnabled(r.Context(), modelID, *input.DirectEnabled); err != nil {
		logging.Event(r.Context(), slog.Default(), slog.LevelError, "model.operation.error", "切换直连模式失败", "module", "model", "operation", "setModelDirect", "model_id", modelID, "error", err)
		modelError(r.Context(), w, http.StatusInternalServerError, err.Error())
		return
	}
	item, err := s.repository.Get(r.Context(), modelID)
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, ErrNotFound) {
			status = http.StatusNotFound
		}
		modelError(r.Context(), w, status, err.Error())
		return
	}
	item.DirectEnabled = *input.DirectEnabled
	modelJSON(w, http.StatusOK, presentModel(item))
}

// importProviderModels 从供应商发现的模型 id 列表批量创建会话模型（Reactor）。
// 连接配置继承供应商（base_url/api_key 留空 → Create 时从 provider 取），
// 默认对全员授权（内网统一管控场景，创建后可在管理台逐模型调整授权）。
func (s *Service) importProviderModels(w http.ResponseWriter, r *http.Request) {
	providerID := chi.URLParam(r, "providerID")
	var input struct {
		ModelIDs            []string `json:"model_ids"`
		Protocol            string   `json:"protocol"`
		AllUsers            *bool    `json:"all_users"`
		ContextWindowTokens int64    `json:"context_window_tokens"`
		MaxOutputTokens     int64    `json:"max_output_tokens"`
	}
	if err := decodeModelRequest(w, r, &input); err != nil {
		modelError(r.Context(), w, http.StatusBadRequest, "请求格式无效")
		return
	}
	if len(input.ModelIDs) == 0 || len(input.ModelIDs) > 200 {
		modelError(r.Context(), w, http.StatusBadRequest, "model_ids 必须为 1-200 个")
		return
	}
	protocol := strings.TrimSpace(input.Protocol)
	if protocol == "" {
		protocol = string(ProtocolOpenAIChat)
	}
	switch Protocol(protocol) {
	case ProtocolOpenAIChat, ProtocolOpenAIResponses, ProtocolAnthropic:
	default:
		modelError(r.Context(), w, http.StatusBadRequest, "协议无效")
		return
	}
	allUsers := input.AllUsers == nil || *input.AllUsers
	actor, _ := identity.UserFromContext(r.Context())
	items := make([]map[string]any, 0, len(input.ModelIDs))
	created, failed := 0, 0
	for _, rawID := range input.ModelIDs {
		modelID := strings.TrimSpace(rawID)
		item := map[string]any{"modelId": modelID, "status": "created"}
		if modelID == "" {
			continue
		}
		// text 模型的上下文/输出上限必填：按模型名推断，调用方显式指定时以调用方为准。
		advanced := InferModelProfile(modelID)
		if input.ContextWindowTokens > 0 {
			advanced.ContextWindowTokens = input.ContextWindowTokens
		}
		if input.MaxOutputTokens > 0 {
			advanced.MaxOutputTokens = input.MaxOutputTokens
		}
		_, err := s.Create(r.Context(), actor.ID, SaveInput{
			ModelID:     modelID,
			DisplayName: modelID,
			Protocol:    Protocol(protocol),
			Kind:        KindText,
			ProviderRef: providerID,
			AdvancedConfig: advanced,
			CreditMultiplier: 1,
			Authorization:    Authorization{AllUsers: allUsers},
		})
		if err != nil {
			item["status"] = "failed"
			item["message"] = classifyModelWriteError(err)
			failed++
		} else {
			created++
		}
		items = append(items, item)
	}
	modelJSON(w, http.StatusOK, map[string]any{
		"items": items, "created": created, "failed": failed,
	})
}

func (s *Service) deleteModel(w http.ResponseWriter, r *http.Request) {
	if err := s.Delete(r.Context(), chi.URLParam(r, "modelID")); err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, ErrNotFound) {
			status = http.StatusNotFound
		} else {
			logging.Event(r.Context(), slog.Default(), slog.LevelError, "model.operation.error", "操作模型失败", "module", "model", "operation", "deleteModel", "model_id", chi.URLParam(r, "modelID"), "error", err)
		}
		modelError(r.Context(), w, status, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func presentModel(item Model) Model {
	item.ImagePricing = presentImagePricing(item.ImageConfig, item.ImagePricing)
	if item.Authorization.AllUsers {
		item.Authorization.AllUsers = false
		item.Authorization.GroupIDs = []string{rootgroup.ID}
		item.Authorization.UserIDs = []string{}
	}
	return item
}

func decodeModelRequest(w http.ResponseWriter, r *http.Request, target any) error {
	return json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(target)
}

func modelJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		logging.Event(context.Background(), slog.Default(), slog.LevelError, "model.operation.error", "写入模型 HTTP 响应失败", "module", "model", "operation", "modelJSON", "status", status, "error", err)
	}
}

func modelError(ctx context.Context, w http.ResponseWriter, status int, message string) {
	modelErrorDetail(ctx, w, status, message, nil)
}

// modelErrorDetail 在标准错误结构外附加上游状态码、响应体等排查信息。
func modelErrorDetail(ctx context.Context, w http.ResponseWriter, status int, message string, detail map[string]any) {
	body := web.Body(ctx, "model_error", message)
	for key, value := range detail {
		if _, exists := body[key]; !exists {
			body[key] = value
		}
	}
	modelJSON(w, status, map[string]any{"error": body})
}

// classifyModelWriteError 把模型写入错误翻译成供应商导入逐行结果文案。
func classifyModelWriteError(err error) string {
	var dbError *pgconn.PgError
	switch {
	case errors.As(err, &dbError) && dbError.Code == "23505":
		return "该模型已存在（同标识+协议+地址）"
	case errors.Is(err, ErrProviderUnavailable):
		return "供应商不存在或已停用"
	default:
		return "创建失败: " + err.Error()
	}
}
