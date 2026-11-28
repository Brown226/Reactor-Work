// Package reactorupdates 提供 Reactor 桌面端安装包的登记、发布与公开下载。
package reactorupdates

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

const (
	updateFileDirEnv  = "REACTOR_UPDATE_FILE_DIR"
	updateMaxBytesEnv = "REACTOR_UPDATE_MAX_BYTES"

	defaultUpdateFileDir  = "data/updates"
	defaultMaxArtifactLen = int64(1 << 30)
	maxAdminPageSize      = 200
)

// Service 实现 extension.Module。数据库连接在 Initialize 阶段注入。
type Service struct {
	store            releaseStore
	fileDir          string
	maxArtifactBytes int64
}

var _ extension.Module = (*Service)(nil)

func New() *Service {
	service := &Service{
		fileDir:          defaultUpdateFileDir,
		maxArtifactBytes: defaultMaxArtifactLen,
	}
	if value := strings.TrimSpace(os.Getenv(updateFileDirEnv)); value != "" {
		service.fileDir = filepath.Clean(value)
	}
	if value := strings.TrimSpace(os.Getenv(updateMaxBytesEnv)); value != "" {
		if parsed, err := strconv.ParseInt(value, 10, 64); err == nil && parsed > 0 {
			service.maxArtifactBytes = parsed
		}
	}
	return service
}

// WithStorageDir 覆盖产物目录，供测试或非标准部署使用。
func (s *Service) WithStorageDir(dir string) *Service {
	if value := strings.TrimSpace(dir); value != "" {
		s.fileDir = filepath.Clean(value)
	}
	return s
}

// WithMaxArtifactBytes 覆盖单个产物的大小上限。
func (s *Service) WithMaxArtifactBytes(limit int64) *Service {
	if limit > 0 {
		s.maxArtifactBytes = limit
	}
	return s
}

func (s *Service) Initialize(_ context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("软件更新模块初始化失败：数据库连接为空")
	}
	s.store = &postgresStore{pool: services.Pool}
	return extension.Bindings{}, nil
}

// RegisterAdmin 注册管理面路由；传入的 router 已挂载在 /api/admin/v1。
func (s *Service) RegisterAdmin(router chi.Router) {
	router.Get("/updates/releases", s.adminListReleases)
	router.Post("/updates/releases", s.adminCreateRelease)
	router.Get("/updates/releases/{id}", s.adminGetRelease)
	router.Patch("/updates/releases/{id}", s.adminPatchRelease)
	router.Delete("/updates/releases/{id}", s.adminDeleteRelease)
	router.Put("/updates/releases/{id}/file", s.adminUploadArtifact)
}

// RegisterPublic 注册无鉴权下载与更新路由；传入的是顶层 router，路径必须写全。
func (s *Service) RegisterPublic(router chi.Router) {
	router.Get("/download", s.publicDownloadPage)
	router.Get("/api/v1/releases/electron/manifest", s.publicManifest)
	router.Get("/api/v1/releases/electron/files/{name}", s.publicArtifact)
	router.Get("/api/v1/releases/published", s.publicPublished)
	router.Get("/api/v1/releases/changelog", s.publicChangelog)
}

func (s *Service) RegisterAgent(chi.Router) {}
func (s *Service) RegisterAuth(chi.Router)  {}
func (s *Service) Run(context.Context)      {}
func (s *Service) Close() error             { return nil }

func (s *Service) ready(w http.ResponseWriter, r *http.Request) bool {
	if s.store != nil {
		return true
	}
	resource.Fail(r.Context(), w, &resource.Error{
		Status:  http.StatusInternalServerError,
		Code:    "updates_unavailable",
		Message: "软件更新服务暂不可用",
	})
	return false
}
