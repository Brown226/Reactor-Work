// Package reactorlicense 为 Reactor 自建部署提供两件上游缺失的东西：
//
//  1. 部署能力位（license.Capabilities）——上游把「自定义品牌」与「宿主机安装」
//     绑在商业 License 上，未导入 License 时能力位恒为 false，管理台「品牌信息」
//     整块禁用、宿主机安装接口直接 403。Reactor 是内部自建部署，没有也不需要
//     上游商业授权文件。
//  2. 品牌信息的写接口——上游开源版只注册了 `GET /api/auth/v1/branding`（只读），
//     写入口随商业模块一起被裁掉了：`PUT /settings/branding` 在 setting 层被
//     硬编码返回 404 / ErrUnknownKey，且 `setting.BrandingReader` 全仓没有任何
//     实现。结果是即使能力位放开，管理员仍然改不了品牌。
//
// 边界：本模块不签发、不校验任何 License；只在没有真实 License 来源时回答
// 「这台部署允许做什么」，并直接读写 settings 表里 key='branding' 的行。
package reactorlicense

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"unicode/utf8"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/license"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// 能力位开关的环境变量名。
//
// 默认全开（Reactor 内网自建，功能应开箱可用）；需要收紧时设成 false。
// 用显式环境变量而不是硬编码 true，是为了让「关掉」成为可表达的运维操作。
const (
	envCustomBranding   = "REACTOR_ALLOW_CUSTOM_BRANDING"
	envHostInstallation = "REACTOR_ALLOW_HOST_INSTALLATION"
	envCloudComputer    = "REACTOR_ALLOW_CLOUD_COMPUTER"
)

const (
	// MaxLogoBytes 限制 Logo 体积。Logo 在登录页和侧边栏各显示一次，
	// 1 MiB 足够一张高分辨率 PNG。
	MaxLogoBytes = 1 << 20
	maxNameRunes = 64
	brandingKey  = "branding"
)

// defaultBranding 与 internal/setting 的默认值保持一致：没有配置时前端看到的
// 就是这套默认文案，避免两处各自维护一份。
const defaultBranding = `{"workspace_name":"Monkey AI","product_name":"MonkeyAI","logo_url":""}`

// Service 实现 extension.Module、license.Reader，并补上品牌写入接口。
type Service struct {
	capabilities license.Capabilities
	pool         *pgxpool.Pool
	storage      resource.Storage
	publicURL    string
}

var (
	_ extension.Module = (*Service)(nil)
	_ license.Reader   = (*Service)(nil)
)

func New() *Service {
	return &Service{capabilities: license.Capabilities{
		AllowCustomBranding:   envFlag(envCustomBranding, true),
		AllowHostInstallation: envFlag(envHostInstallation, true),
		// 云主机在 Reactor 内网部署里不使用（管理台入口已下线，见 #41），
		// 默认关闭，避免误开一个没有入口的功能。
		AllowCloudComputer: envFlag(envCloudComputer, false),
	}}
}

// Capabilities 实现 license.Reader。
//
// 注意：internal/app/license.go 的 licenseReader 只在「注册了至少一个
// extension.Module」时才去找 license.Reader。本模块本身就是一个 Module，
// 因此只要它被注册，能力位就一定生效。
func (s *Service) Capabilities(context.Context) (license.Capabilities, error) {
	return s.capabilities, nil
}

func (s *Service) Initialize(_ context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("品牌与能力位模块初始化失败：数据库连接为空")
	}
	s.pool = services.Pool
	s.storage = services.Storage
	s.publicURL = strings.TrimRight(strings.TrimSpace(services.PublicURL), "/")
	// 把品牌读取能力交给 identity 与 setting 两个核心服务：
	//   - identity 用它渲染 `GET /api/auth/v1/branding`（登录页要显示团队名/Logo）；
	//   - setting 用它渲染管理台「其他设置」页的品牌卡片。
	// 上游的 BrandingReader 接口全仓没有实现，缺了这一步读出来的永远是默认值。
	return extension.Bindings{Branding: s}, nil
}

// PublicValue 实现 extension.Branding：公开可见的品牌信息。
func (s *Service) PublicValue(ctx context.Context) (json.RawMessage, error) {
	value, err := s.readBranding(ctx)
	if err != nil {
		return nil, err
	}
	return json.Marshal(value)
}

// Value 实现 extension.Branding：与 PublicValue 同形（品牌信息本就全部公开）。
func (s *Service) Value(ctx context.Context) (json.RawMessage, error) {
	return s.PublicValue(ctx)
}

// AdminValue 实现 extension.Branding：管理台展示值，无需脱敏。
func (s *Service) AdminValue(ctx context.Context, _ json.RawMessage) (json.RawMessage, error) {
	return s.PublicValue(ctx)
}

// RegisterAdmin 注册品牌写接口；传入的 router 已挂载在 /api/admin/v1。
//
// 上游在 setting 层把 key='branding' 的写入拦掉了，这里提供等价入口；
// 前端本来就调用这个路径（web/src/pages/admin/other-settings-page.tsx）。
func (s *Service) RegisterAdmin(router chi.Router) {
	router.Put("/settings/branding", s.putBranding)
	router.Delete("/settings/branding/logo", s.deleteLogo)
}

// RegisterPublic 提供 Logo 下载。
//
// 必须免登录：登录页、密码重置页都在未认证状态下渲染 Logo。
func (s *Service) RegisterPublic(router chi.Router) {
	router.Get("/api/v1/branding/logo", s.publicLogo)
}

func (s *Service) RegisterAgent(chi.Router) {}
func (s *Service) RegisterAuth(chi.Router)  {}
func (s *Service) Run(context.Context)      {}
func (s *Service) Close() error             { return nil }

// brandingValue 是 settings.value 里 key='branding' 的形状。
type brandingValue struct {
	WorkspaceName string `json:"workspace_name"`
	ProductName   string `json:"product_name"`
	LogoURL       string `json:"logo_url"`
}

func (s *Service) ready(w http.ResponseWriter, r *http.Request) bool {
	if s.pool != nil {
		return true
	}
	resource.Fail(r.Context(), w, &resource.Error{
		Status:  http.StatusInternalServerError,
		Code:    "branding_unavailable",
		Message: "品牌设置服务暂不可用",
	})
	return false
}

// readBranding 读取当前品牌配置；没有记录时返回默认值。
func (s *Service) readBranding(ctx context.Context) (brandingValue, error) {
	var raw []byte
	err := s.pool.QueryRow(ctx, `SELECT value FROM settings WHERE key = $1`, brandingKey).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return fallbackBranding(), nil
	}
	if err != nil {
		return brandingValue{}, err
	}
	var value brandingValue
	if err := json.Unmarshal(raw, &value); err != nil {
		// 历史数据损坏时不要 500：回退默认值，让管理员能通过界面覆盖修复。
		slog.WarnContext(ctx, "品牌配置解析失败，回退默认值", "module", "branding", "error", err)
		return fallbackBranding(), nil
	}
	return value, nil
}

func fallbackBranding() brandingValue {
	var value brandingValue
	if err := json.Unmarshal([]byte(defaultBranding), &value); err != nil {
		// defaultBranding 是编译期常量，解析失败说明代码写错了，直接返回空值。
		return brandingValue{}
	}
	return value
}

// writeBranding 写入品牌配置。
func (s *Service) writeBranding(ctx context.Context, value brandingValue, actor string) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	_, err = s.pool.Exec(ctx, `
		INSERT INTO settings (key, value, schema_version, updated_by_user_id)
		VALUES ($1, $2, 1, $3)
		ON CONFLICT (key) DO UPDATE
		SET value = EXCLUDED.value,
		    schema_version = EXCLUDED.schema_version,
		    updated_by_user_id = EXCLUDED.updated_by_user_id,
		    updated_at = now(),
		    revision = settings.revision + 1`,
		brandingKey, raw, actor)
	return err
}

// putBranding 同时接受 JSON 与 multipart（带 Logo 文件）。
func (s *Service) putBranding(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	if !s.capabilities.AllowCustomBranding {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusForbidden, Code: "branding_locked",
			Message: "当前部署未启用自定义品牌（REACTOR_ALLOW_CUSTOM_BRANDING=false）",
		})
		return
	}
	current, err := s.readBranding(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	next := current

	contentType := r.Header.Get("Content-Type")
	if strings.HasPrefix(contentType, "multipart/form-data") {
		// Logo 最多 1 MiB，留 64 KiB 表单余量。
		r.Body = http.MaxBytesReader(w, r.Body, MaxLogoBytes+(64<<10))
		if err := r.ParseMultipartForm(64 << 10); err != nil {
			resource.Fail(r.Context(), w, resource.InvalidCode("branding_invalid", "品牌设置上传无效或超限"))
			return
		}
		defer func() {
			if err := r.MultipartForm.RemoveAll(); err != nil {
				slog.WarnContext(r.Context(), "清理品牌上传临时文件失败", "module", "branding", "error", err)
			}
		}()
		if err := applyNames(&next, r.FormValue("workspace_name"), r.FormValue("product_name")); err != nil {
			resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
			return
		}
		switch strings.TrimSpace(r.FormValue("logo_action")) {
		case "", "keep":
		case "remove":
			next.LogoURL = ""
			s.discardLogo(r.Context(), current.LogoURL)
		case "replace":
			logoURL, logoErr := s.storeLogo(r.Context(), r)
			if logoErr != nil {
				resource.Fail(r.Context(), w, logoErr)
				return
			}
			next.LogoURL = logoURL
			s.discardLogo(r.Context(), current.LogoURL)
		default:
			resource.Fail(r.Context(), w, resource.Invalid("logo_action 只能是 keep、replace 或 remove"))
			return
		}
	} else {
		// 前端走的是通用设置接口的包装格式 `{value: {...}, schema_version: 1}`
		// （web/src/pages/admin/other-settings-page.tsx 的 saveSetting），
		// 但直接用 curl/脚本调用时也会有人发扁平对象。两种都接受：
		// 顶层有 value 键就取它，否则把整个 body 当作值。
		raw, readErr := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
		if readErr != nil {
			resource.Fail(r.Context(), w, resource.InvalidCode("branding_invalid", "请求体读取失败"))
			return
		}
		payload := raw
		var envelope struct {
			Value         json.RawMessage `json:"value"`
			SchemaVersion int             `json:"schema_version"`
		}
		if json.Unmarshal(raw, &envelope) == nil && len(envelope.Value) > 0 {
			payload = envelope.Value
		}
		var input struct {
			WorkspaceName *string `json:"workspace_name"`
			ProductName   *string `json:"product_name"`
		}
		if err := json.Unmarshal(payload, &input); err != nil {
			resource.Fail(r.Context(), w, resource.InvalidCode("branding_invalid", "请求格式无效"))
			return
		}
		workspaceName, productName := current.WorkspaceName, current.ProductName
		if input.WorkspaceName != nil {
			workspaceName = *input.WorkspaceName
		}
		if input.ProductName != nil {
			productName = *input.ProductName
		}
		if err := applyNames(&next, workspaceName, productName); err != nil {
			resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
			return
		}
	}

	actor := ""
	if user, ok := identity.UserFromContext(r.Context()); ok {
		actor = user.ID
	}
	if actor == "" {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusForbidden, Code: "forbidden", Message: "缺少当前用户身份",
		})
		return
	}
	if err := s.writeBranding(r.Context(), next, actor); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"key":   brandingKey,
		"value": next,
	})
}

// deleteLogo 单独清除 Logo，保留名称。
func (s *Service) deleteLogo(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	current, err := s.readBranding(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	actor := ""
	if user, ok := identity.UserFromContext(r.Context()); ok {
		actor = user.ID
	}
	if actor == "" {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusForbidden, Code: "forbidden", Message: "缺少当前用户身份",
		})
		return
	}
	current.LogoURL = ""
	if err := s.writeBranding(r.Context(), current, actor); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"key": brandingKey, "value": current})
}

// publicLogo 输出 Logo 字节。
//
// 地址形如 `/api/v1/branding/logo?v=<objectKey>`，每次上传产生新键，
// 换图后浏览器不会复用旧缓存。
func (s *Service) publicLogo(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	current, err := s.readBranding(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	key := logoStorageKey(current.LogoURL)
	if key == "" || s.storage == nil {
		resource.Fail(r.Context(), w, resource.NotFound)
		return
	}
	reader, err := s.storage.Get(r.Context(), key)
	if err != nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "branding_storage_unavailable",
			Message: "Logo 读取失败，请稍后重试",
		})
		return
	}
	defer func() {
		if err := reader.Close(); err != nil {
			slog.WarnContext(r.Context(), "关闭 Logo 读取流失败", "module", "branding", "error", err)
		}
	}()
	data, err := io.ReadAll(io.LimitReader(reader, MaxLogoBytes+1))
	if err != nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "branding_storage_unavailable",
			Message: "Logo 读取失败，请稍后重试",
		})
		return
	}
	contentType := http.DetectContentType(data)
	if !strings.HasPrefix(contentType, "image/") && !looksLikeSVG(data) {
		// 存储里不是图片说明数据被换过，按损坏处理而不是把它当图片下发。
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "branding_storage_corrupted",
			Message: "Logo 内容异常，请重新上传",
		})
		return
	}
	if strings.HasPrefix(contentType, "text/") || contentType == "application/octet-stream" {
		contentType = "image/svg+xml"
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Length", fmt.Sprintf("%d", len(data)))
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if _, err := w.Write(data); err != nil {
		slog.WarnContext(r.Context(), "Logo 写入失败", "module", "branding", "error", err)
	}
}

// storeLogo 读取并校验上传的 Logo 文件，写入对象存储，返回可下发的地址。
func (s *Service) storeLogo(ctx context.Context, r *http.Request) (string, error) {
	file, _, err := r.FormFile("logo")
	if err != nil {
		return "", resource.InvalidCode("branding_logo_required", "缺少 logo 文件")
	}
	defer func() {
		if err := file.Close(); err != nil {
			slog.WarnContext(r.Context(), "关闭 Logo 上传文件失败", "module", "branding", "error", err)
		}
	}()
	data, err := io.ReadAll(io.LimitReader(file, MaxLogoBytes+1))
	if err != nil {
		return "", err
	}
	if len(data) == 0 {
		return "", resource.InvalidCode("branding_logo_invalid", "Logo 文件为空")
	}
	if len(data) > MaxLogoBytes {
		return "", resource.InvalidCode("branding_logo_invalid", fmt.Sprintf("Logo 不能超过 %d KiB", MaxLogoBytes>>10))
	}
	contentType := http.DetectContentType(data)
	isSVG := looksLikeSVG(data)
	if !strings.HasPrefix(contentType, "image/") && !isSVG {
		return "", resource.InvalidCode("branding_logo_invalid", "Logo 必须是图片文件")
	}
	if isSVG {
		contentType = "image/svg+xml"
	}
	if s.storage == nil {
		return "", &resource.Error{
			Status: http.StatusInternalServerError, Code: "branding_unavailable",
			Message: "对象存储不可用，无法保存 Logo",
		}
	}
	key := "branding/logo/" + resource.ID()
	if err := s.storage.Put(ctx, key, data, contentType); err != nil {
		return "", err
	}
	return s.publicURL + "/api/v1/branding/logo?v=" + key, nil
}

// discardLogo 尽力回收旧 Logo 对象；失败只记日志，不影响主流程。
func (s *Service) discardLogo(ctx context.Context, logoURL string) {
	key := logoStorageKey(logoURL)
	if key == "" || s.storage == nil {
		return
	}
	if err := s.storage.Delete(ctx, key); err != nil {
		slog.WarnContext(ctx, "回收旧 Logo 对象失败", "module", "branding", "key", key, "error", err)
	}
}

// logoStorageKey 从下发的地址里还原对象键。
//
// 地址形状：{publicURL}/api/v1/branding/logo?v=<key>
// 按 `?v=` 切分而不是截固定长度，publicURL 带路径前缀时也不会切错。
func logoStorageKey(logoURL string) string {
	idx := strings.Index(logoURL, "?v=")
	if idx < 0 {
		return ""
	}
	return logoURL[idx+len("?v="):]
}

// applyNames 校验并写入团队名与工具名。
func applyNames(value *brandingValue, workspaceName, productName string) error {
	workspaceName = strings.TrimSpace(workspaceName)
	productName = strings.TrimSpace(productName)
	if workspaceName == "" {
		return errors.New("团队名称不能为空")
	}
	if productName == "" {
		return errors.New("工具名称不能为空")
	}
	if utf8.RuneCountInString(workspaceName) > maxNameRunes {
		return fmt.Errorf("团队名称不能超过 %d 个字符", maxNameRunes)
	}
	if utf8.RuneCountInString(productName) > maxNameRunes {
		return fmt.Errorf("工具名称不能超过 %d 个字符", maxNameRunes)
	}
	value.WorkspaceName = workspaceName
	value.ProductName = productName
	return nil
}

// looksLikeSVG 按开头判断 SVG。SVG 是文本没有魔数，只能这样识别。
func looksLikeSVG(data []byte) bool {
	trimmed := bytes.TrimLeft(data, " \t\r\n")
	if !bytes.HasPrefix(trimmed, []byte("<")) {
		return false
	}
	head := trimmed
	if len(head) > 1024 {
		head = head[:1024]
	}
	return bytes.Contains(bytes.ToLower(head), []byte("<svg"))
}

// envFlag 读取布尔开关：未设置时取 fallback，设置了但无法解析时也取 fallback
// （宁可保持默认，也不因为一个拼错的值把功能静默关掉）。
func envFlag(name string, fallback bool) bool {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return fallback
	}
	switch strings.ToLower(raw) {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return fallback
	}
}
