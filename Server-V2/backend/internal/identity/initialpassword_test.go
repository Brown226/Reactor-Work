package identity

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/member"
	"github.com/go-chi/chi/v5"
)

func TestCreateUserInitialPassword(t *testing.T) {
	seen := map[string]bool{}
	for _, tc := range []struct {
		name, role, password string
		err                  error
		status               int
	}{
		{name: "默认密码", role: "user", status: http.StatusCreated},
		{name: "显式强密码", role: "user", password: "Strong1!pass", status: http.StatusCreated},
		{name: "弱密码被拒", role: "user", password: "weakpass", status: http.StatusBadRequest},
		{name: "管理员强密码", role: "admin", password: "Strong1!pass", status: http.StatusCreated},
		{name: "管理员短密码", role: "admin", password: "short", status: http.StatusBadRequest},
		{name: "failed user creation", role: "user", err: member.ErrSeatsExceeded, status: http.StatusConflict},
		{name: "failed admin creation", role: "admin", password: "private-admin-password", err: member.ErrSeatsUnavailable, status: http.StatusServiceUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			writer := &createWriter{err: tc.err}
			service := NewService(nil, nil, "").WithUserWriter(writer)
			input, err := json.Marshal(map[string]string{"name": "New member", "login_name": "newmember", "email": "", "role": tc.role, "password": tc.password})
			if err != nil {
				t.Fatal(err)
			}
			response := httptest.NewRecorder()
			service.createUser(response, httptest.NewRequest(http.MethodPost, "/users", bytes.NewReader(input)))
			if response.Code != tc.status || response.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("status=%d cache=%q", response.Code, response.Header().Get("Cache-Control"))
			}
			var result struct {
				User
				InitialPassword string `json:"initial_password"`
			}
			if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			if tc.status != http.StatusCreated {
				if strings.Contains(response.Body.String(), "initial_password") || writer.input.Password != "" && strings.Contains(response.Body.String(), writer.input.Password) {
					t.Fatal("failed creation disclosed a password")
				}
				return
			}
			if result.ID != "created" || result.InitialPassword == "" || result.InitialPassword != writer.input.Password {
				t.Fatal("creation did not return the password sent to the writer with the user")
			}
			want := tc.password
			if want == "" {
				// 未显式给密码时按账号派生：账号@123。
				want = "newmember@123"
			}
			if result.InitialPassword != want {
				t.Fatalf("初始密码=%q 期望=%q", result.InitialPassword, want)
			}
			if seen[result.InitialPassword] {
				t.Fatal("每次创建应使用独立默认密码上下文，这里只验证同账号下重复")
			}
			seen[result.InitialPassword] = true
		})
	}
}

func TestInitialPasswordStoredAsHashAndNotInMemberReads(t *testing.T) {
	pool := emailDatabase(t)
	service := newTestService(pool, authenticationStub{json.RawMessage(`{"password_enabled":true}`)}, "http://localhost")
	router := chi.NewRouter()
	service.RegisterAdmin(router)
	service.RegisterSharedAdminReads(router.Get)
	for _, role := range []string{"user", "admin"} {
		t.Run(role, func(t *testing.T) {
			input, err := json.Marshal(map[string]string{"name": role, "email": role + "@example.com", "role": role, "password": "original-admin-password-123"})
			if err != nil {
				t.Fatal(err)
			}
			response := httptest.NewRecorder()
			router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/users", bytes.NewReader(input)))
			if response.Code != http.StatusCreated {
				t.Fatalf("create status=%d", response.Code)
			}
			var result struct {
				User
				InitialPassword string `json:"initial_password"`
			}
			if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			var hash string
			if err := pool.QueryRow(t.Context(), "SELECT password_hash FROM users WHERE id=$1", result.ID).Scan(&hash); err != nil {
				t.Fatal(err)
			}
			if result.InitialPassword == "" || hash == result.InitialPassword || !verifyPassword(result.InitialPassword, hash) {
				t.Fatal("returned initial password does not match the stored password hash")
			}
			for _, path := range []string{"/users", "/users/" + result.ID} {
				read := httptest.NewRecorder()
				router.ServeHTTP(read, httptest.NewRequest(http.MethodGet, path, nil))
				if read.Code != http.StatusOK || strings.Contains(read.Body.String(), "password") || strings.Contains(read.Body.String(), result.InitialPassword) || strings.Contains(read.Body.String(), hash) {
					t.Fatalf("member read exposed credentials or failed: %s status=%d", path, read.Code)
				}
			}
			path := "/login"
			if role == "admin" {
				path = "/admin/login"
			}
			authCall(t, service, path, map[string]string{"email": result.Email, "password": result.InitialPassword}, http.StatusOK)
		})
	}
}
