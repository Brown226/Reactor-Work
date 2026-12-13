package member

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

const RootGroupID = "00000000-0000-0000-0000-000000000000"

var (
	ErrSeatsExceeded      = errors.New("席位不足，请联系管理员导入有效 License 或增加授权席位。")
	ErrSeatsUnavailable   = errors.New("席位授权不可用，请联系管理员导入有效 License。")
	ErrGroupUnavailable   = errors.New("所选分组不存在或已删除")
	ErrUserDisabled       = errors.New("用户已停用")
	ErrAdminRoleRequired  = errors.New("需要管理员角色")
	ErrRegistrationClosed = errors.New("自动注册未开启")
)

type User struct {
	ID          string
	Name        string
	Email       string
	AvatarURL   string
	Role        string
	Status      string
	JoinedAt    time.Time
	LastLoginAt *time.Time
}

type InitialAdmin struct {
	Name      string
	LoginName string
	Email     string
	Password  string
}

type CreateUser struct {
	ActorID string
	Name    string
	// LoginName 是管理台填写的账号（登录名）；Email 可留空，仅用于通知。
	LoginName string
	Email     string
	Role      string
	// Supervisor 为 true 时，成员在所选分组内被设为主管（有效角色 group_admin）。
	Supervisor bool
	Password   string
	GroupIDs   []string
}

type UpdateUser struct {
	ID           string
	Name         string
	Role         string
	Status       string
	PasswordHash string
}

type OAuthIdentity struct {
	Provider                string
	Issuer                  string
	Subject                 string
	Username                string
	Name                    string
	Email                   string
	AvatarURL               string
	AdminOnly               bool
	AutoRegistrationEnabled bool
}

type PasswordReset struct {
	Email        string
	PasswordHash string
}

// ExternalUser 是外部身份源（LDAP/AD）认证通过后的用户资料。
// LoginName 保存域登录名（sAMAccountName/uid），Email 可能为空。
type ExternalUser struct {
	LoginName string
	Name      string
	Email     string
	AvatarURL string
}

// ExternalUserWriter 由本地成员写入实现提供；identity 用它把 LDAP 用户落到 users 表。
// 与 UserWriter 分开是因为它只服务于外部身份源，不参与管理台成员 CRUD。
type ExternalUserWriter interface {
	UpsertExternalUser(context.Context, ExternalUser) (User, error)
}

// 接收 pgx.Tx 的方法参与调用方事务，不自行提交或回滚。
type UserWriter interface {
	EnsureInitialAdmin(context.Context, InitialAdmin) error
	CreateUser(context.Context, CreateUser) (User, error)
	UpdateUser(context.Context, pgx.Tx, UpdateUser) (User, error)
	RegisterEmailUser(context.Context, pgx.Tx, string) (User, error)
	UpsertIdentity(context.Context, OAuthIdentity) (User, error)
	ResetPassword(context.Context, pgx.Tx, PasswordReset) (string, error)
	ResetUserPassword(context.Context, pgx.Tx, string, string) error
	TouchLogin(context.Context, string) error
}

type GroupMembers struct {
	ActorID string
	GroupID string
	UserIDs []string
}

type MoveMember struct {
	ID            string
	SourceGroupID *string
}

type MoveMembers struct {
	ActorID       string
	TargetGroupID *string
	Members       []MoveMember
}

// 接收 pgx.Tx 的方法参与调用方事务，不自行提交或回滚。
type GroupWriter interface {
	SetMembers(context.Context, pgx.Tx, GroupMembers) error
	MoveMembers(context.Context, pgx.Tx, MoveMembers) error
	RemoveAllMembers(context.Context, pgx.Tx, string) error
}
