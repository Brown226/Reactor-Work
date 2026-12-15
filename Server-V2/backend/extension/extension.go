package extension

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/billing"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Branding interface {
	PublicValue(context.Context) (json.RawMessage, error)
	Value(context.Context) (json.RawMessage, error)
	AdminValue(context.Context, json.RawMessage) (json.RawMessage, error)
}
type RuntimeAccess interface {
	RuntimeAllowed(context.Context, pgx.Tx, string, string) (bool, error)
}
type Commands interface {
	ExchangeAt(context.Context, string, json.RawMessage, time.Time) (any, error)
}
type RuntimeAuthorizer interface {
	ApproveRuntime(context.Context, pgx.Tx, string, string, []byte, string) (string, error)
	CheckRuntime(context.Context, pgx.Tx, string, string, []byte) error
	RevokeRuntime(context.Context, pgx.Tx, string, string) ([]string, error)
	NotifyGrantRevoked(string)
}
type RuntimeReadiness interface {
	RuntimeReady(context.Context, string, string) (bool, error)
}

// ChatFunc 让扩展以指定用户身份调用宿主已配置的文本模型。
// modelID 为空时由宿主选择第一个可用的文本模型。
type ChatFunc func(ctx context.Context, actor, modelID, system, prompt string) (string, error)
type Credits interface {
	CheckComputeMode(context.Context, pgx.Tx) error
	ComputeAccount(context.Context, pgx.Tx, string, time.Time) (billing.Account, error)
	ChargeCompute(context.Context, pgx.Tx, billing.ComputeCharge) error
	// ChargeDirectUsage 为客户端直连上游的调用事后补扣积分（直连不经网关，
	// 网关侧 billing.Begin/Finish 整条链路都不执行）。
	ChargeDirectUsage(context.Context, billing.DirectUsage) error
}
type Runtime struct {
	ServerID   func() (string, error)
	Authorizer RuntimeAuthorizer
	Readiness  RuntimeReadiness
	Disconnect func(string, string)
}
type Services struct {
	Pool                                                             *pgxpool.Pool
	Storage                                                          resource.Storage
	Credits                                                          Credits
	PublicURL                                                        string
	Runtime                                                          Runtime
	ImageStateDir, ImageImportDir, RuntimeReleaseDir, RuntimeVersion string
	RegistryAuthorized                                               func(*http.Request) bool
	Chat                                                             ChatFunc
}
type Bindings struct {
	HostCounts    func(context.Context, resource.Queryer, []string) (map[string]int64, error)
	DeviceNames   func(context.Context, resource.Queryer, string, []string) (map[string]string, error)
	Pricing       billing.Pricing
	Branding      Branding
	RuntimeAccess RuntimeAccess
	Commands      Commands
}

// SharedAdminReads is optional. Register only GET handlers that may return the
// same data to global administrators and current group supervisors.
type SharedAdminReads interface {
	RegisterSharedAdminReads(get func(string, http.HandlerFunc))
}

type Module interface {
	Initialize(context.Context, Services) (Bindings, error)
	RegisterAdmin(chi.Router)
	RegisterAgent(chi.Router)
	RegisterPublic(chi.Router)
	RegisterAuth(chi.Router)
	Run(context.Context)
	Close() error
}
