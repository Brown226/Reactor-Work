package identity

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
)

func TestPasswordChangeStateAndMiddleware(t *testing.T) {
	pool := emailDatabase(t)
	s := NewService(pool, nil, "http://localhost")
	user := grantUser(t, s)
	ctx := context.Background()
	if err := s.markPasswordChangeRequired(ctx, user.ID); err != nil {
		t.Fatal(err)
	}
	required, err := s.passwordChangeRequired(ctx, user.ID)
	if err != nil || !required {
		t.Fatalf("标记未生效: required=%v err=%v", required, err)
	}
	enriched, err := s.webUser(ctx, user)
	if err != nil || !enriched.MustChangePassword {
		t.Fatalf("webUser 未返回改密标记: %+v %v", enriched, err)
	}

	cookie := &http.Cookie{Name: sessionCookie, Value: "password-change-browser"}
	if err := s.createBrowserSession(ctx, user.ID, tokenHash(cookie.Value), "password", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	router.With(s.RequireBrowser).Get("/api/admin/v1/users", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	router.With(s.RequireBrowser).Get("/api/auth/v1/profile", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	call := func(path string, want int) {
		t.Helper()
		request := httptest.NewRequest(http.MethodGet, path, nil)
		request.AddCookie(cookie)
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		if response.Code != want {
			t.Fatalf("%s status=%d want=%d body=%s", path, response.Code, want, response.Body.String())
		}
	}
	call("/api/admin/v1/users", http.StatusForbidden)
	call("/api/auth/v1/profile", http.StatusNoContent)

	if _, err := pool.Exec(ctx, `
		INSERT INTO user_password_change_state (user_id, must_change_password)
		VALUES ($1, false)
		ON CONFLICT (user_id) DO UPDATE SET must_change_password = false`, user.ID); err != nil {
		t.Fatal(err)
	}
	call("/api/admin/v1/users", http.StatusNoContent)

	token := grantToken(t, s, user.ID, "")
	if err := s.markPasswordChangeRequired(ctx, user.ID); err != nil {
		t.Fatal(err)
	}
	agentRouter := chi.NewRouter()
	agentRouter.Use(s.RequireAgent)
	agentRouter.Get("/api/v1/me", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	agentRouter.Get("/api/v1/other", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	agentCall := func(path string, want int) {
		t.Helper()
		request := httptest.NewRequest(http.MethodGet, path, nil)
		request.Header.Set("Authorization", "Bearer "+token.AccessToken)
		response := httptest.NewRecorder()
		agentRouter.ServeHTTP(response, request)
		if response.Code != want {
			t.Fatalf("%s status=%d want=%d body=%s", path, response.Code, want, response.Body.String())
		}
	}
	agentCall("/api/v1/me", http.StatusNoContent)
	agentCall("/api/v1/other", http.StatusForbidden)
}
