package identity

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestLegacyWebLoginRefreshAndLogout(t *testing.T) {
	pool := emailDatabase(t)
	s := newTestService(pool, authenticationStub{json.RawMessage(`{"password_enabled":true}`)}, "http://localhost")
	const password = "legacy-web-password"
	hash, err := hashPassword(password)
	if err != nil {
		t.Fatal(err)
	}
	user, err := s.insertUser(t.Context(), "Web 用户", "legacy-web@example.test", "user", hash)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(t.Context(), `INSERT INTO reactor_legacy_users(legacy_uid,user_id) VALUES('20000',$1)`, user.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.LoginLegacyWeb(t.Context(), user.Email, "wrong-password"); !errors.Is(err, ErrLegacyWebCredentials) {
		t.Fatalf("错误密码未被拒绝: %v", err)
	}
	login, err := s.LoginLegacyWeb(t.Context(), user.Email, password)
	if err != nil {
		t.Fatal(err)
	}
	if login.User.ID != 20000 || login.User.UID != "20000" || login.User.Email != user.Email {
		t.Fatalf("旧 uid 映射错误: %+v", login.User)
	}
	parts := strings.Split(login.AccessToken, ".")
	if len(parts) != 3 {
		t.Fatalf("access token 不是 JWT 外形: %q", login.AccessToken)
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatal(err)
	}
	var claims struct {
		Subject string `json:"sub"`
		Expiry  int64  `json:"exp"`
	}
	if json.Unmarshal(payload, &claims) != nil || claims.Subject != user.ID || claims.Expiry == 0 {
		t.Fatalf("token payload 错误: %s", payload)
	}
	authenticated, err := s.AuthenticateLegacyWeb(t.Context(), login.AccessToken)
	if err != nil || authenticated.ID != user.ID {
		t.Fatalf("access token 验证失败: %+v %v", authenticated, err)
	}
	refreshed, err := s.RefreshLegacyWeb(t.Context(), login.RefreshToken)
	if err != nil || refreshed.User.ID != login.User.ID {
		t.Fatalf("刷新失败: %+v %v", refreshed, err)
	}
	if _, err := s.RefreshLegacyWeb(t.Context(), login.RefreshToken); !errors.Is(err, ErrLegacyWebCredentials) {
		t.Fatalf("refresh 重放未被拒绝: %v", err)
	}
	if _, err := s.AuthenticateLegacyWeb(t.Context(), refreshed.AccessToken); !errors.Is(err, ErrLegacyWebCredentials) {
		t.Fatalf("重放后新 token 未失效: %v", err)
	}
	latest, err := s.LoginLegacyWeb(t.Context(), user.Email, password)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.LogoutLegacyWeb(t.Context(), latest.AccessToken); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AuthenticateLegacyWeb(t.Context(), latest.AccessToken); !errors.Is(err, ErrLegacyWebCredentials) {
		t.Fatalf("登出后 access 仍有效: %v", err)
	}
}

func TestLegacyWebPasswordChangeRevokesTokens(t *testing.T) {
	pool := emailDatabase(t)
	s := newTestService(pool, authenticationStub{json.RawMessage(`{"password_enabled":true}`)}, "http://localhost")
	const password = "legacy-web-old-password"
	hash, err := hashPassword(password)
	if err != nil {
		t.Fatal(err)
	}
	user, err := s.insertUser(t.Context(), "改密用户", "legacy-change@example.test", "user", hash)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(t.Context(), `INSERT INTO reactor_legacy_users(legacy_uid,user_id) VALUES('20001',$1)`, user.ID); err != nil {
		t.Fatal(err)
	}
	login, err := s.LoginLegacyWeb(t.Context(), user.Email, password)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ChangeLegacyWebPassword(t.Context(), login.AccessToken, password, "short"); err == nil {
		t.Fatal("弱新密码未被拒绝")
	}
	newPassword := password + "aA9!"
	changed, err := s.ChangeLegacyWebPassword(t.Context(), login.AccessToken, password, newPassword)
	if err != nil || changed.UID != "20001" {
		t.Fatalf("改密失败: %+v %v", changed, err)
	}
	if _, err := s.AuthenticateLegacyWeb(t.Context(), login.AccessToken); err == nil {
		t.Fatal("改密后旧 token 仍有效")
	}
	if _, err := s.LoginLegacyWeb(t.Context(), user.Email, password); err == nil {
		t.Fatal("旧密码仍可登录")
	}
	if _, err := s.LoginLegacyWeb(t.Context(), user.Email, newPassword); err != nil {
		t.Fatalf("新密码无法登录: %v", err)
	}
}

func TestLegacyWebRejectsNativeToken(t *testing.T) {
	pool := emailDatabase(t)
	s := NewService(pool, nil, "http://localhost")
	user := grantUser(t, s)
	native := grantToken(t, s, user.ID, "")
	if _, err := s.AuthenticateLegacyWeb(t.Context(), native.AccessToken); !errors.Is(err, ErrLegacyWebCredentials) {
		t.Fatalf("原生 OAuth token 被旧 Web 入口接受: %v", err)
	}
}
