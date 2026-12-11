package identity

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/member"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const LegacyWebClientID = "reactor-legacy-web"

var (
	ErrLegacyWebCredentials = errors.New("账号或密码错误")
	ErrLegacyWebDisabled    = errors.New("密码登录未启用")
)

type LegacyWebToken struct {
	AccessToken  string        `json:"accessToken"`
	RefreshToken string        `json:"refreshToken"`
	User         LegacyWebUser `json:"user"`
	// UserID 是 users.id（UUID），仅进程内使用：Web 登录受众按它与策略表比对。
	// json:"-" 保证不下发到浏览器——对外身份仍只有 legacy UID。
	UserID string `json:"-"`
	// Role 是 users.role 的原始值，仅进程内使用。
	// 不能用 User.Role 做策略判定：旧 Web 契约会把 admin 改写成 platform_admin、
	// group_admin 改写成 dept_head，拿改写后的值去比策略角色会永远不命中（管理员也会被拒）。
	Role string `json:"-"`
}

type LegacyWebUser struct {
	ID                 int    `json:"id"`
	UID                string `json:"uid"`
	Name               string `json:"name"`
	Email              string `json:"email,omitempty"`
	Role               string `json:"role"`
	Source             string `json:"source"`
	Status             string `json:"status"`
	MustChangePassword bool   `json:"mustChangePassword"`
}

func legacyWebProfile(ctx context.Context, db *pgxpool.Pool, user User) (LegacyWebUser, error) {
	var profile LegacyWebUser
	var numericID *int
	var authSource string
	var email *string
	err := db.QueryRow(ctx, `
		SELECT CASE
			WHEN btrim(coalesce(m.legacy_uid, '')) ~ '^[0-9]{1,9}$'
			THEN btrim(m.legacy_uid)::integer
		END,
		coalesce(nullif(btrim(m.legacy_uid), ''), nullif(btrim(u.login_name), ''), u.id::text), u.name, u.email, u.role, u.auth_source, u.status
		FROM users u
		LEFT JOIN reactor_legacy_users m ON m.user_id = u.id
		WHERE u.id = $1 AND u.deleted_at IS NULL AND u.status = 'active'`, user.ID).Scan(
		&numericID, &profile.UID, &profile.Name, &email, &profile.Role, &authSource, &profile.Status,
	)
	if err != nil {
		return LegacyWebUser{}, err
	}
	if numericID == nil {
		profile.ID = 0
	} else {
		profile.ID = *numericID
	}
	if email != nil {
		profile.Email = *email
	}
	profile.Role = user.Role
	if profile.Role == "admin" {
		profile.Role = "platform_admin"
	} else if profile.Role == "group_admin" {
		profile.Role = "dept_head"
	}
	if authSource == "ldap" || authSource == "ad" {
		profile.Source = "ad"
	} else {
		profile.Source = "local"
	}
	profile.MustChangePassword = user.MustChangePassword
	return profile, nil
}

// LoginLegacyWeb 复用 V2 口令校验与用户写入边界，为旧 Web 签发独立授权族。
func (s *Service) LoginLegacyWeb(ctx context.Context, username, password string) (LegacyWebToken, error) {
	username = strings.ToLower(strings.TrimSpace(username))
	if username == "" || len(username) > 254 || password == "" || len(password) > 1024 {
		return LegacyWebToken{}, ErrLegacyWebCredentials
	}
	methods, err := s.loginMethods(ctx)
	if err != nil {
		return LegacyWebToken{}, err
	}
	if !methods.PasswordEnabled {
		return LegacyWebToken{}, ErrLegacyWebDisabled
	}

	var user User
	var expectedHash, upgradedHash, method string
	row, err := sqlc.New(s.db).GetPasswordUser(ctx, sqlc.GetPasswordUserParams{Email: username})
	if err == nil && row.PasswordHash == nil {
		err = errPasswordNotSet
	}
	if err == nil {
		user = User{ID: row.ID, Name: row.Name, Email: row.Email, AvatarURL: row.AvatarUrl, Role: row.Role, Status: row.Status, JoinedAt: row.JoinedAt, LastLoginAt: row.LastLoginAt}
		expectedHash = *row.PasswordHash
		if verifyPassword(password, expectedHash) {
			upgradedHash = upgradedPasswordHash(password, expectedHash)
			method = "password"
		}
	}
	if method == "" && s.external != nil {
		external, externalErr := s.external.Authenticate(ctx, username, password)
		if externalErr == nil {
			if writer, ok := s.writer.(member.ExternalUserWriter); ok {
				memberUser, upsertErr := writer.UpsertExternalUser(ctx, external)
				if upsertErr != nil {
					logging.Event(ctx, slog.Default(), slog.LevelError, "identity.request.failed", "写入 LDAP 用户失败", "module", "identity", "operation", "LoginLegacyWeb", "error", upsertErr)
				} else {
					user = userFromMember(memberUser)
					method = "ldap"
				}
			}
		}
	}
	if method == "" {
		if err != nil && !errors.Is(err, pgx.ErrNoRows) && !errors.Is(err, errPasswordNotSet) {
			logging.Event(ctx, slog.Default(), slog.LevelError, "identity.request.failed", "查询旧 Web 登录用户失败", "module", "identity", "operation", "LoginLegacyWeb", "error", err)
		}
		return LegacyWebToken{}, ErrLegacyWebCredentials
	}

	token, err := s.issueLegacyWebToken(ctx, user, method, expectedHash, upgradedHash)
	if err != nil {
		return LegacyWebToken{}, err
	}
	user, err = s.webUser(ctx, user)
	if err != nil {
		return LegacyWebToken{}, err
	}
	profile, err := s.LegacyWebProfile(ctx, user)
	if err != nil {
		return LegacyWebToken{}, err
	}
	token.User = profile
	token.UserID = user.ID
	token.Role = user.Role
	return token, nil
}

func (s *Service) issueLegacyWebToken(ctx context.Context, user User, method, expectedHash, upgradedHash string) (LegacyWebToken, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return LegacyWebToken{}, err
	}
	defer func() {
		if rollbackErr := tx.Rollback(context.WithoutCancel(ctx)); rollbackErr != nil && !errors.Is(rollbackErr, pgx.ErrTxClosed) {
			slog.Error("回滚旧 Web 登录失败", "module", "identity", "operation", "issueLegacyWebToken", "error", rollbackErr)
		}
	}()
	q := sqlc.New(tx)
	if method == "password" {
		credentials, lockErr := q.LockProfileCredentials(ctx, user.ID)
		if lockErr != nil {
			return LegacyWebToken{}, lockErr
		}
		if credentials.PasswordHash == nil || *credentials.PasswordHash != expectedHash {
			return LegacyWebToken{}, ErrLegacyWebCredentials
		}
		if upgradedHash != "" {
			if _, lockErr = q.SetProfilePassword(ctx, sqlc.SetProfilePasswordParams{ID: user.ID, PasswordHash: &upgradedHash}); lockErr != nil {
				return LegacyWebToken{}, lockErr
			}
		}
	}
	if _, err = q.TouchLogin(ctx, user.ID); err != nil {
		return LegacyWebToken{}, err
	}
	now := time.Now().UTC()
	access, err := s.newLegacyWebToken(user.ID, now, now.Add(time.Hour))
	if err != nil {
		return LegacyWebToken{}, err
	}
	refresh, err := randomToken(48)
	if err != nil {
		return LegacyWebToken{}, err
	}
	refreshExpiry := now.Add(30 * 24 * time.Hour)
	grant, err := q.CreateGrant(ctx, sqlc.CreateGrantParams{UserID: user.ID, ClientID: LegacyWebClientID, Scopes: []string{}, Audience: Audience, ExpiresAt: refreshExpiry})
	if err != nil {
		return LegacyWebToken{}, err
	}
	if _, err = q.CreateToken(ctx, sqlc.CreateTokenParams{UserID: user.ID, ClientID: LegacyWebClientID, GrantID: grant.ID, AccessTokenHash: tokenHash(access), RefreshTokenHash: tokenHash(refresh), AccessExpiresAt: now.Add(time.Hour), RefreshExpiresAt: refreshExpiry}); err != nil {
		return LegacyWebToken{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return LegacyWebToken{}, err
	}
	return LegacyWebToken{AccessToken: access, RefreshToken: refresh}, nil
}

func (s *Service) newLegacyWebToken(userID string, issuedAt, expiresAt time.Time) (string, error) {
	random, err := randomToken(32)
	if err != nil {
		return "", err
	}
	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none","typ":"JWT"}`))
	payload, err := json.Marshal(map[string]any{"sub": userID, "iat": issuedAt.Unix(), "exp": expiresAt.Unix()})
	if err != nil {
		return "", err
	}
	return header + "." + base64.RawURLEncoding.EncodeToString(payload) + "." + random, nil
}

func (s *Service) RefreshLegacyWeb(ctx context.Context, refreshToken string) (LegacyWebToken, error) {
	if refreshToken == "" || len(refreshToken) > 4096 {
		return LegacyWebToken{}, ErrLegacyWebCredentials
	}
	_, err := sqlc.New(s.db).GetRefreshToken(ctx, sqlc.GetRefreshTokenParams{RefreshTokenHash: tokenHash(refreshToken), ClientID: LegacyWebClientID})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return LegacyWebToken{}, ErrLegacyWebCredentials
		}
		return LegacyWebToken{}, err
	}
	now := time.Now().UTC()
	refresh, err := randomToken(48)
	if err != nil {
		return LegacyWebToken{}, err
	}
	access := ""
	grant, err := s.rotateTokenWithAccess(ctx, tokenHash(refreshToken), LegacyWebClientID, "", tokenHash(refresh), now.Add(time.Hour), now.Add(30*24*time.Hour), func(userID string) (string, error) {
		access, err = s.newLegacyWebToken(userID, now, now.Add(time.Hour))
		return access, err
	})
	if err != nil {
		if errors.Is(err, errInvalidGrant) {
			return LegacyWebToken{}, ErrLegacyWebCredentials
		}
		return LegacyWebToken{}, err
	}
	user, err := s.userByID(ctx, grant.UserID)
	if err != nil {
		return LegacyWebToken{}, err
	}
	user, err = s.webUser(ctx, user)
	if err != nil {
		return LegacyWebToken{}, err
	}
	profile, err := s.LegacyWebProfile(ctx, user)
	if err != nil {
		return LegacyWebToken{}, err
	}
	return LegacyWebToken{AccessToken: access, RefreshToken: refresh, User: profile}, nil
}

func (s *Service) AuthenticateLegacyWeb(ctx context.Context, accessToken string) (User, error) {
	if accessToken == "" || len(accessToken) > 4096 {
		return User{}, ErrLegacyWebCredentials
	}
	row, err := sqlc.New(s.db).GetTokenUser(ctx, tokenHash(accessToken))
	if err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			return User{}, err
		}
		return User{}, ErrLegacyWebCredentials
	}
	if row.ClientID != LegacyWebClientID {
		return User{}, ErrLegacyWebCredentials
	}
	required, err := s.passwordChangeRequired(ctx, row.ID)
	if err != nil {
		return User{}, err
	}
	user := User{ID: row.ID, Name: row.Name, Email: row.Email, AvatarURL: row.AvatarUrl, Role: row.Role, Status: row.Status, JoinedAt: row.JoinedAt, LastLoginAt: row.LastLoginAt, MustChangePassword: required}
	return s.webUser(ctx, user)
}

func (s *Service) LegacyWebProfile(ctx context.Context, user User) (LegacyWebUser, error) {
	user, err := s.webUser(ctx, user)
	if err != nil {
		return LegacyWebUser{}, err
	}
	return legacyWebProfile(ctx, s.db, user)
}

func legacyWebProjection(profile LegacyWebUser) User {
	return User{ID: profile.UID, Name: profile.Name, Email: profile.Email, Role: profile.Role, Status: profile.Status, MustChangePassword: profile.MustChangePassword}
}

func (s *Service) LogoutLegacyWeb(ctx context.Context, accessToken string) error {
	if accessToken == "" {
		return nil
	}
	return s.revokeToken(ctx, tokenHash(accessToken), LegacyWebClientID)
}

func (s *Service) ChangeLegacyWebPassword(ctx context.Context, accessToken, oldPassword, newPassword string) (LegacyWebUser, error) {
	user, err := s.AuthenticateLegacyWeb(ctx, accessToken)
	if err != nil {
		return LegacyWebUser{}, err
	}
	user, err = s.changePasswordForUser(ctx, user, oldPassword, newPassword)
	if err != nil {
		return LegacyWebUser{}, err
	}
	user, err = s.webUser(ctx, user)
	if err != nil {
		return LegacyWebUser{}, err
	}
	return s.LegacyWebProfile(ctx, user)
}

// ChangePasswordForAgent 供桌面端 Bearer 会话改密：不要求浏览器会话/CSRF，
// 但仍校验原密码、频率限制，并在成功后吊销全部会话与令牌。
func (s *Service) ChangePasswordForAgent(ctx context.Context, user User, oldPassword, newPassword string) (User, error) {
	return s.changePasswordForUser(ctx, user, oldPassword, newPassword)
}

// changePasswordForUser 是浏览器与桌面端共用的改密核心：校验 → 更新 hash → 吊销会话/令牌。
func (s *Service) changePasswordForUser(ctx context.Context, user User, oldPassword, newPassword string) (User, error) {
	if message := legacyWebPasswordError(newPassword); message != "" {
		return User{}, &web.Error{Status: http.StatusBadRequest, Code: "invalid_request", Message: message}
	}
	if oldPassword == newPassword {
		return User{}, &web.Error{Status: http.StatusBadRequest, Code: "unchanged_password", Message: "新密码不能与原密码相同"}
	}
	id := user.ID
	var authSource string
	var hash *string
	if err := s.db.QueryRow(ctx, `
		SELECT id, coalesce(auth_source,'local'), password_hash FROM users
		WHERE id = $1 AND deleted_at IS NULL AND status='active'`, id).Scan(&id, &authSource, &hash); err != nil {
		return User{}, err
	}
	if authSource != "local" || hash == nil || !verifyPassword(oldPassword, *hash) {
		return User{}, ErrLegacyWebCredentials
	}
	var passwordAttempts int
	if err := s.db.QueryRow(ctx, `SELECT count(*) FROM profile_password_attempts WHERE user_id=$1 AND window_started_at > now()-interval '15 minutes' AND attempts >= 10`, id).Scan(&passwordAttempts); err != nil {
		return User{}, err
	}
	if passwordAttempts > 0 {
		return User{}, &web.Error{Status: http.StatusTooManyRequests, Code: "rate_limited", Message: "密码校验过于频繁，请 15 分钟后重试"}
	}
	if _, err := s.db.Exec(ctx, `INSERT INTO profile_password_attempts(user_id,attempts,window_started_at) VALUES($1,1,now()) ON CONFLICT(user_id) DO UPDATE SET attempts=CASE WHEN profile_password_attempts.window_started_at <= now()-interval '15 minutes' THEN 1 ELSE profile_password_attempts.attempts+1 END, window_started_at=CASE WHEN profile_password_attempts.window_started_at <= now()-interval '15 minutes' THEN now() ELSE profile_password_attempts.window_started_at END`, id); err != nil {
		return User{}, err
	}
	newHash, err := hashPassword(newPassword)
	if err != nil {
		return User{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return User{}, err
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	q := sqlc.New(tx)
	credentials, err := q.LockProfileCredentials(ctx, id)
	if err != nil {
		return User{}, err
	}
	if credentials.PasswordHash == nil || *credentials.PasswordHash != *hash {
		return User{}, ErrLegacyWebCredentials
	}
	if err := q.RevokeProfileDeviceApprovals(ctx, &id); err != nil {
		return User{}, err
	}
	if err := q.RevokeProfilePairings(ctx, id); err != nil {
		return User{}, err
	}
	if _, err := q.SetProfilePassword(ctx, sqlc.SetProfilePasswordParams{ID: id, PasswordHash: &newHash}); err != nil {
		return User{}, err
	}
	if err := s.clearPasswordChangeRequiredTx(ctx, tx, id); err != nil {
		return User{}, err
	}
	if err := q.RevokeUserSessions(ctx, id); err != nil {
		return User{}, err
	}
	grants, err := q.RevokeProfileTokens(ctx, id)
	if err != nil {
		return User{}, err
	}
	if err := q.RevokeUserCodes(ctx, id); err != nil {
		return User{}, err
	}
	if err := q.ClearProfilePasswordAttempts(ctx, id); err != nil {
		return User{}, err
	}
	if err := q.DeleteEmailCode(ctx, sqlc.DeleteEmailCodeParams{Email: user.Email, Purpose: "login"}); err != nil {
		return User{}, err
	}
	if err := q.DeleteEmailCode(ctx, sqlc.DeleteEmailCodeParams{Email: user.Email, Purpose: "reset"}); err != nil {
		return User{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return User{}, err
	}
	if s.grantRevoker != nil {
		for _, grantID := range grants {
			s.grantRevoker(grantID)
		}
	}
	return s.userByID(ctx, id)
}

func legacyWebPasswordError(password string) string {
	if len(password) < 8 {
		return "密码至少 8 位"
	}
	if len(password) > 1024 {
		return "新密码不能超过 1024 字节"
	}
	var lower, upper, digit, symbol bool
	for _, char := range password {
		switch {
		case char >= 'a' && char <= 'z':
			lower = true
		case char >= 'A' && char <= 'Z':
			upper = true
		case char >= '0' && char <= '9':
			digit = true
		default:
			symbol = true
		}
	}
	if !lower {
		return "密码需包含小写字母"
	}
	if !upper {
		return "密码需包含大写字母"
	}
	if !digit {
		return "密码需包含数字"
	}
	if !symbol {
		return "密码需包含特殊符号（如 ! @ # $ %）"
	}
	return ""
}
