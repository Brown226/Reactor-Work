package identity

import (
	"context"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"math/big"
	"net/http"
	"net/mail"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/audit"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/member"
	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/bcrypt"
)

var errPasswordNotSet = errors.New("未设置密码")

const (
	dummyPasswordHash       = "$pbkdf2-sha256$600000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
	passwordAlphabet        = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
	generatedPasswordLength = 16
	// legacyMinPasswordIterations：Reactor 早期服务端写入的是 60000 次迭代。
	// 校验必须按哈希自带的 cost 复算；拒绝这个区间等于拒绝全部存量账号（升级后集体锁死），
	// 所以这里只挡明显异常的弱哈希，并在登录成功时把存量哈希升级到当前强度。
	legacyMinPasswordIterations = 60_000
	// minPasswordIterations：新哈希的强度下限；低于它的旧哈希仍可校验，但会被升级。
	minPasswordIterations = 100_000
	maxPasswordIterations = 2_000_000
	// maxBcryptCost：旧 Reactor 服务端用 cost=10。这里只接受有限强度，
	// 防止被篡改的高 cost 摘要把登录请求拖成 CPU 放大攻击。
	maxBcryptCost = 14
)

func generatePassword() (string, error) {
	for {
		password := make([]byte, generatedPasswordLength)
		var digit, upper, lower bool
		for i := range password {
			index, err := rand.Int(rand.Reader, big.NewInt(int64(len(passwordAlphabet))))
			if err != nil {
				return "", err
			}
			character := passwordAlphabet[index.Int64()]
			password[i] = character
			digit = digit || character >= '0' && character <= '9'
			upper = upper || character >= 'A' && character <= 'Z'
			lower = lower || character >= 'a' && character <= 'z'
		}
		if digit && upper && lower {
			return string(password), nil
		}
	}
}

func (s *Service) EnsureInitialAdmin(ctx context.Context, name, loginName, email, password string) error {
	return s.writer.EnsureInitialAdmin(ctx, member.InitialAdmin{Name: name, LoginName: loginName, Email: email, Password: password})
}

func (s *Service) passwordLogin(w http.ResponseWriter, r *http.Request) {
	methods, err := s.loginMethods(r.Context())
	if err != nil {
		logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "读取密码认证设置失败", "module", "identity", "operation", "passwordLogin", "error", err)
		writeError(r.Context(), w, 503, "settings_unavailable", "认证配置不可用")
		return
	}
	if !methods.PasswordEnabled {
		writeError(r.Context(), w, 403, "method_disabled", "密码登录未启用")
		return
	}
	adminOnly := strings.HasSuffix(r.URL.Path, "/admin/login")
	var input struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&input); err != nil || len(input.Password) > 1024 {
		if err != nil {
			slog.WarnContext(r.Context(), "操作失败", "module", "identity", "operation", "passwordLogin", "error", err)
		}
		writeError(r.Context(), w, http.StatusBadRequest, "invalid_request", "请求格式无效")
		return
	}
	input.Email = strings.ToLower(strings.TrimSpace(input.Email))
	// Reactor：identifier 兼容邮箱与账号名（login_name），查询见 query.sql GetPasswordUser。
	// login_name 由 AD/LDAP 同步写入，也可由管理员为本地账号指定。
	var user User
	var passwordHash string
	row, err := sqlc.New(s.db).GetPasswordUser(r.Context(), sqlc.GetPasswordUserParams{Email: input.Email, AdminOnly: adminOnly})
	if err == nil && row.PasswordHash == nil {
		err = errPasswordNotSet
	}
	if err == nil {
		user = User{ID: row.ID, Name: row.Name, Email: row.Email, AvatarURL: row.AvatarUrl, Role: row.Role, Status: row.Status, JoinedAt: row.JoinedAt, LastLoginAt: row.LastLoginAt}
		passwordHash = *row.PasswordHash
	}
	if err != nil {
		if !errors.Is(err, pgx.ErrNoRows) && !errors.Is(err, errPasswordNotSet) {
			logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "查询密码登录用户失败", "module", "identity", "operation", "passwordLogin", "error", err)
		}
		passwordHash = dummyPasswordHash
	}
	valid := verifyPassword(input.Password, passwordHash)
	if err == nil && valid {
		// 存量账号可能仍是低迭代哈希：登录成功是唯一能拿到明文的时机，
		// 在会话事务里加锁校验并写回新哈希，避免弱哈希长期留在库里。
		s.loginSession(w, r, user, "password", passwordHash, upgradedPasswordHash(input.Password, passwordHash))
		return
	}
	if err != nil {
		slog.WarnContext(r.Context(), "操作失败", "module", "identity", "operation", "passwordLogin", "error", err)
	}

	// 本地密码不可用（账号不存在、未设密码或密码错误）时，才回退到 AD/LDAP。
	// 两者失败都返回同一错误，避免泄露账号来源。
	if s.external != nil && input.Password != "" {
		external, extErr := s.external.Authenticate(r.Context(), input.Email, input.Password)
		if extErr == nil {
			if writer, ok := s.writer.(member.ExternalUserWriter); ok {
				extUser, upsertErr := writer.UpsertExternalUser(r.Context(), external)
				if upsertErr == nil {
					user := userFromMember(extUser)
					if adminOnly && user.Role != "admin" {
						writeUserFacingError(r.Context(), w, http.StatusUnauthorized, "invalid_credentials", "账号或密码错误")
						return
					}
					s.loginSession(w, r, user, "ldap", "", "")
					return
				}
				logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "写入 LDAP 用户失败", "module", "identity", "operation", "passwordLogin", "error", upsertErr)
			}
		}
	}
	writeUserFacingError(r.Context(), w, http.StatusUnauthorized, "invalid_credentials", "账号或密码错误")
}

func (s *Service) loginSession(w http.ResponseWriter, r *http.Request, user User, method, passwordHash, upgradedHash string) {
	err := s.writer.TouchLogin(r.Context(), user.ID)
	if err != nil {
		logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "更新登录时间失败", "module", "identity", "operation", "loginSession", "user_id", user.ID, "error", err)
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "登录失败")
		return
	}
	token, err := randomToken(32)
	if err != nil {
		logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "生成登录会话令牌失败", "module", "identity", "operation", "loginSession", "user_id", user.ID, "error", err)
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "登录失败")
		return
	}
	if method == "password" {
		user, err = s.createPasswordBrowserSession(r.Context(), user, passwordHash, upgradedHash, tokenHash(token), s.now().Add(s.sessionTTL))
	} else {
		err = s.createBrowserSession(r.Context(), user.ID, tokenHash(token), method, s.now().Add(s.sessionTTL))
	}
	if errors.Is(err, pgx.ErrNoRows) {
		writeUserFacingError(r.Context(), w, http.StatusUnauthorized, "invalid_credentials", "账号或密码错误")
		return
	}
	if err != nil {
		logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "创建登录会话失败", "module", "identity", "operation", "loginSession", "user_id", user.ID, "method", method, "error", err)
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "登录失败")
		return
	}
	user, err = s.webUser(r.Context(), user)
	if err != nil {
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "登录失败")
		return
	}
	audit.Identify(r.Context(), audit.Actor{ID: user.ID, Name: user.Name, Email: user.Email})
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: token, Path: "/", HttpOnly: true,
		Secure: s.secureCookie, SameSite: http.SameSiteLaxMode,
		MaxAge: int(s.sessionTTL.Seconds()),
	})
	writeJSON(r.Context(), w, http.StatusOK, user)
}

func hashPassword(password string) (string, error) {
	return member.HashPassword(password)
}

// needsPasswordRehash 判断哈希是否弱于当前写入强度。
func needsPasswordRehash(encoded string) bool {
	// 旧 Reactor 服务端（Node bcryptjs）的摘要强度低于 PBKDF2 目标，
	// 登录成功后统一升级，避免 bcrypt 长期留在库里。
	if isBcryptHash(encoded) {
		return true
	}
	parts := strings.Split(encoded, "$")
	if len(parts) != 5 || parts[1] != "pbkdf2-sha256" {
		return false
	}
	iterations, err := strconv.Atoi(parts[2])
	if err != nil {
		return false
	}
	return iterations < minPasswordIterations
}

// upgradedPasswordHash 在需要升级时返回新哈希；否则返回空串，表示保持原值。
func upgradedPasswordHash(password, encoded string) string {
	if !needsPasswordRehash(encoded) {
		return ""
	}
	upgraded, err := hashPassword(password)
	if err != nil {
		slog.Warn("操作失败", "module", "identity", "operation", "upgradedPasswordHash", "error", err)
		return ""
	}
	return upgraded
}

// isBcryptHash 识别旧 Reactor 服务端（Node bcryptjs）写入的摘要。
func isBcryptHash(encoded string) bool {
	if len(encoded) != 60 {
		return false
	}
	return strings.HasPrefix(encoded, "$2a$") ||
		strings.HasPrefix(encoded, "$2b$") ||
		strings.HasPrefix(encoded, "$2y$")
}

// verifyBcrypt 按摘要自带的 cost 复算；cost 超限或格式非法一律拒绝。
func verifyBcrypt(password, encoded string) bool {
	cost, err := bcrypt.Cost([]byte(encoded))
	if err != nil || cost > maxBcryptCost {
		return false
	}
	return bcrypt.CompareHashAndPassword([]byte(encoded), []byte(password)) == nil
}

func verifyPassword(password, encoded string) bool {
	// Reactor：旧服务端（Node bcryptjs）写入的是 $2a/$2b/$2y 摘要。
	// 数据迁移必须保留存量口令，先按 bcrypt 校验，成功后再由
	// upgradedPasswordHash 升级为 PBKDF2（见 passwordLogin）。
	if isBcryptHash(encoded) {
		return verifyBcrypt(password, encoded)
	}
	parts := strings.Split(encoded, "$")
	if len(parts) != 5 || parts[1] != "pbkdf2-sha256" {
		return false
	}
	iterations, err := strconv.Atoi(parts[2])
	if err != nil || iterations < legacyMinPasswordIterations || iterations > maxPasswordIterations {
		if err != nil {
			slog.Warn("操作失败", "module", "identity", "operation", "verifyPassword", "error", err)
		}
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[3])
	if err != nil || len(salt) < 16 {
		if err != nil {
			slog.Warn("操作失败", "module", "identity", "operation", "verifyPassword", "error", err)
		}
		return false
	}
	expected, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(expected) != 32 {
		if err != nil {
			slog.Warn("操作失败", "module", "identity", "operation", "verifyPassword", "error", err)
		}
		return false
	}
	actual, err := pbkdf2.Key(sha256.New, password, salt, iterations, len(expected))
	return err == nil && subtle.ConstantTimeCompare(actual, expected) == 1
}

func validEmail(value string) bool {
	address, err := mail.ParseAddress(value)
	return err == nil && strings.EqualFold(address.Address, value)
}
