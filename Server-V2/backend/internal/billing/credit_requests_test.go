package billing

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func TestCreditRequestLifecycle(t *testing.T) {
	s, user, _ := fixture(t)
	ctx := t.Context()
	access := "credit-request-token"
	accessHash := sha256.Sum256([]byte(access))
	if _, err := s.pool.Exec(ctx,
		`INSERT INTO oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at)
		 VALUES($1,'test',$2,'refresh',now()+interval '1 hour',now()+interval '2 hours')`,
		user, hex.EncodeToString(accessHash[:])); err != nil {
		t.Fatal(err)
	}
	session := "credit-request-session"
	sessionHash := sha256.Sum256([]byte(session))
	if _, err := s.pool.Exec(ctx,
		`INSERT INTO browser_sessions(token_hash,user_id,authentication_method,expires_at)
		 VALUES($1,$2,'password',now()+interval '1 hour')`,
		hex.EncodeToString(sessionHash[:]), user); err != nil {
		t.Fatal(err)
	}

	identities := identity.NewService(s.pool, nil, "http://example.test")
	router := chi.NewRouter()
	agent := chi.NewRouter()
	agent.Use(identities.RequireAgent)
	s.RegisterAgent(agent)
	router.Mount("/api/v1", agent)
	admin := chi.NewRouter()
	s.RegisterAdmin(admin, memberscope.AdminOnly(admin.Get))
	router.Mount("/api/admin/v1", identities.RequireAdmin(admin))

	call := func(method, path, body string, asAdmin bool, want int) resource.Object {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if asAdmin {
			req.AddCookie(&http.Cookie{Name: "monkeyai_session", Value: session})
		} else {
			req.Header.Set("Authorization", "Bearer "+access)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body.String())
		}
		var out resource.Object
		if w.Body.Len() > 0 {
			if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
				t.Fatal(err)
			}
		}
		return out
	}

	created := call(http.MethodPost, "/api/v1/billing/credit-requests", `{"amount":"3000","reason":"额度用完"}`, false, http.StatusCreated)
	id := created.String("id")
	if id == "" || created.String("status") != "pending" || created.String("amount") != "3000" {
		t.Fatalf("申请未按预期创建: %v", created)
	}
	call(http.MethodPost, "/api/v1/billing/credit-requests", `{"amount":"0","reason":"零"}`, false, http.StatusBadRequest)
	call(http.MethodPost, "/api/v1/billing/credit-requests", `{"amount":"100","reason":""}`, false, http.StatusBadRequest)

	mine := call(http.MethodGet, "/api/v1/billing/credit-requests", "", false, http.StatusOK)
	if mine.Int("total") != 1 {
		t.Fatalf("用户申请列表应只有本次申请: %v", mine)
	}

	approved := call(http.MethodPost, "/api/admin/v1/billing/credit-requests/"+id+"/approve", `{}`, true, http.StatusOK)
	if approved.String("status") != "approved" || approved["reviewed_at"] == nil {
		t.Fatalf("审批结果不正确: %v", approved)
	}
	account := call(http.MethodGet, "/api/v1/billing/account", "", false, http.StatusOK)
	if account.String("balance") != "13000" {
		t.Fatalf("审批通过后余额应为 13000，实际 %s", account.String("balance"))
	}
	var grants int
	if err := s.pool.QueryRow(ctx,
		`SELECT count(*) FROM credit_ledger_entries WHERE user_id=$1 AND entry_type='grant' AND metadata->>'request_id'=$2`,
		user, id).Scan(&grants); err != nil || grants != 1 {
		t.Fatalf("应写一条额度申请发放流水: %d %v", grants, err)
	}

	call(http.MethodPost, "/api/admin/v1/billing/credit-requests/"+id+"/approve", `{}`, true, http.StatusConflict)
	if again := call(http.MethodGet, "/api/v1/billing/account", "", false, http.StatusOK); again.String("balance") != "13000" {
		t.Fatalf("重复审批不能重复加余额: %s", again.String("balance"))
	}

	rejected := call(http.MethodPost, "/api/v1/billing/credit-requests", `{"amount":"500","reason":"再申请一次"}`, false, http.StatusCreated)
	call(http.MethodPost, "/api/admin/v1/billing/credit-requests/"+rejected.String("id")+"/reject",
		`{"note":"本月额度已满"}`, true, http.StatusOK)
	if final := call(http.MethodGet, "/api/v1/billing/account", "", false, http.StatusOK); final.String("balance") != "13000" {
		t.Fatalf("拒绝申请不应改变余额: %s", final.String("balance"))
	}
}
