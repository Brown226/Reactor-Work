package mcp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/secret"
)

func enableTestSecret(t *testing.T) {
	t.Helper()
	if err := secret.Configure(strings.Repeat("11", 32)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := secret.Configure(""); err != nil {
			t.Error(err)
		}
	})
}

func TestMCPSecretHelpers(t *testing.T) {
	enableTestSecret(t)
	headers := map[string]string{"Authorization": "Bearer header-secret", "X-Api-Key": "api-secret"}
	sealed, err := sealHeaderValues(headers)
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range sealed {
		if !strings.HasPrefix(value, "enc:v1:") || value == headers[name] {
			t.Fatalf("Header %s 未加密", name)
		}
	}
	opened, err := openHeaderValues(sealed)
	if err != nil {
		t.Fatal(err)
	}
	if opened["Authorization"] != headers["Authorization"] || opened["X-Api-Key"] != headers["X-Api-Key"] {
		t.Fatal("Header 解密不一致")
	}

	data := resource.Object{
		"http_headers":        headers,
		"oauth_access_token":  "access-secret",
		"oauth_refresh_token": "refresh-secret",
	}
	if err := sealCredentialFields(data); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(data.String("oauth_access_token"), "enc:v1:") ||
		!strings.HasPrefix(data.String("oauth_refresh_token"), "enc:v1:") {
		t.Fatal("OAuth token 未加密")
	}
	access := data.String("oauth_access_token")
	if err := sealCredentialFields(data); err != nil {
		t.Fatal(err)
	} else if data.String("oauth_access_token") != access {
		t.Fatal("重复加密破坏了 token")
	}
}

func TestEncryptExistingMCPSecrets(t *testing.T) {
	enableTestSecret(t)
	f := setup(t)
	ctx := t.Context()
	var connectorID string
	if err := f.pool.QueryRow(ctx, `
		INSERT INTO connectors(owner_user_id,name,url,authorization_mode,authorization_method,oauth_client_secret)
		VALUES($1,'legacy','https://mcp.example.com','independent','oauth','legacy-client-secret')
		RETURNING id`, f.users["owner"]).Scan(&connectorID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(ctx, `
		INSERT INTO connector_credentials(connector_id,name,http_headers,oauth_access_token,oauth_refresh_token,oauth_expires_at,config_revision)
		VALUES($1,'legacy','{"Authorization":"legacy-header"}','legacy-access','legacy-refresh',now()+interval '1 hour',1)`,
		connectorID); err != nil {
		t.Fatal(err)
	}

	count, err := EncryptExisting(ctx, f.pool)
	if err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("迁移行数=%d want=2", count)
	}
	var clientSecret string
	if err := f.pool.QueryRow(ctx, `SELECT oauth_client_secret FROM connectors WHERE id=$1`, connectorID).Scan(&clientSecret); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(clientSecret, "enc:v1:") {
		t.Fatal("OAuth 客户端密钥未加密")
	}
	if plain, err := openSecret(clientSecret); err != nil || plain != "legacy-client-secret" {
		t.Fatalf("客户端密钥解密失败: %v", err)
	}
	var rawHeaders []byte
	var access, refresh string
	if err := f.pool.QueryRow(ctx, `
		SELECT http_headers, oauth_access_token, oauth_refresh_token
		FROM connector_credentials WHERE connector_id=$1`, connectorID).Scan(&rawHeaders, &access, &refresh); err != nil {
		t.Fatal(err)
	}
	var headers map[string]string
	if err := json.Unmarshal(rawHeaders, &headers); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(headers["Authorization"], "enc:v1:") ||
		!strings.HasPrefix(access, "enc:v1:") ||
		!strings.HasPrefix(refresh, "enc:v1:") {
		t.Fatal("凭据字段未加密")
	}
	if plain, err := openSecret(refresh); err != nil || plain != "legacy-refresh" {
		t.Fatalf("刷新令牌解密失败: %v", err)
	}
	count, err = EncryptExisting(ctx, f.pool)
	if err != nil || count != 0 {
		t.Fatalf("重复迁移不幂等: count=%d err=%v", count, err)
	}
}

func TestMCPCredentialSaveEncryptsHeaders(t *testing.T) {
	enableTestSecret(t)
	f := setup(t)
	c := f.call("POST", "/admin/connectors", resource.Object{
		"name": "encrypted-header", "url": "https://mcp.example.com", "enabled": false,
		"authorization_mode": "centralized", "authorization_method": "http_header",
		"credential": resource.Object{
			"name": "team", "http_headers": resource.Object{"Authorization": "header-secret"},
		},
	}, "owner", "", 200)
	var raw []byte
	if err := f.pool.QueryRow(t.Context(), `
		SELECT http_headers FROM connector_credentials
		WHERE connector_id=$1 AND user_id IS NULL AND revoked_at IS NULL`, c.String("id")).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var headers map[string]string
	if err := json.Unmarshal(raw, &headers); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(headers["Authorization"], "enc:v1:") || headers["Authorization"] == "header-secret" {
		t.Fatal("保存的 Header 未加密")
	}
	opened, err := openHeaderValues(headers)
	if err != nil || opened["Authorization"] != "header-secret" {
		t.Fatalf("保存的 Header 无法还原: %v", err)
	}
}

func TestSealedOAuthClientSecretIsUsedForExchange(t *testing.T) {
	enableTestSecret(t)
	t.Setenv("MONKEYAI_MCP_ALLOWED_CIDRS", "127.0.0.0/8")
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil {
			t.Error(err)
		}
		if r.PostForm.Get("client_secret") != "client-secret" {
			t.Errorf("上游收到错误密钥: %q", r.PostForm.Get("client_secret"))
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"access_token":"access","refresh_token":"refresh","token_type":"Bearer","expires_in":3600}`))
	}))
	t.Cleanup(remote.Close)
	sealed, err := sealSecret("client-secret")
	if err != nil {
		t.Fatal(err)
	}
	got, err := exchange(t.Context(), resource.Object{
		"oauth_config":        oauthConfig{ClientID: "client", TokenURL: remote.URL, TokenAuthMethod: "client_secret_post"},
		"oauth_client_secret": sealed,
	}, url.Values{})
	if err != nil {
		t.Fatal(err)
	}
	if got.Access != "access" || got.Refresh != "refresh" {
		t.Fatalf("token 响应异常: %+v", got)
	}
}
