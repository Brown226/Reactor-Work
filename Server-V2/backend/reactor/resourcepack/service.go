// Package reactorresourcepack 提供桌面端运行资源包（LibreOffice/Pandoc/Poppler/QPDF 等）
// 的登记、产物上传、发布与客户端无鉴权下载。
package reactorresourcepack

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
	packFileDirEnv  = "REACTOR_RESOURCE_PACK_DIR"
	packMaxBytesEnv = "REACTOR_RESOURCE_PACK_MAX_BYTES"

	defaultPackFileDir   = "data/resource-packs"
	defaultMaxArtifact   = int64(1 << 31)
	maxAdminPageSize     = 200
	defaultAdminPageSize = 20
)

// Service 实现 extension.Module。数据库连接在 Initialize 阶段注入。
type Service struct {
	store            packStore
	fileDir          string
	maxArtifactBytes int64
}

var _ extension.Module = (*Service)(nil)

func New() *Service {
	service := &Service{
		fileDir:          defaultPackFileDir,
		maxArtifactBytes: defaultMaxArtifact,
	}
	if value := strings.TrimSpace(os.Getenv(packFileDirEnv)); value != "" {
		service.fileDir = filepath.Clean(value)
	}
	if value := strings.TrimSpace(os.Getenv(packMaxBytesEnv)); value != "" {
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
		return extension.Bindings{}, errors.New("运行资源包模块初始化失败：数据库连接为空")
	}
	s.store = &postgresStore{pool: services.Pool}
	return extension.Bindings{}, nil
}

// RegisterAdmin 注册管理面路由；传入的 router 已挂载在 /api/admin/v1。
func (s *Service) RegisterAdmin(router chi.Router) {
	router.Get("/resource-packs", s.adminListPacks)
	router.Post("/resource-packs", s.adminCreatePack)
	router.Put("/resource-packs/{id}/file", s.adminUploadArtifact)
	router.Patch("/resource-packs/{id}", s.adminPatchPack)
	router.Delete("/resource-packs/{id}", s.adminDeletePack)
}

// RegisterPublic 注册客户端无鉴权下载路由；传入的是顶层 router，路径必须写全。
func (s *Service) RegisterPublic(router chi.Router) {
	router.Get("/api/v1/resource-packs", s.publicListPacks)
	router.Get("/api/v1/resource-packs/files/{name}", s.publicArtifact)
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
		Code:    "resource_pack_unavailable",
		Message: "运行资源包服务暂不可用",
	})
	return false
}
