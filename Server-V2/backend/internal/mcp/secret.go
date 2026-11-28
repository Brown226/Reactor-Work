package mcp

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/secret"
	"github.com/jackc/pgx/v5/pgxpool"
)

func sealSecret(value string) (string, error) {
	sealed, err := secret.Seal(value)
	if err != nil {
		return "", fmt.Errorf("加密 MCP 凭据: %w", err)
	}
	return sealed, nil
}

func openSecret(value string) (string, error) {
	plain, err := secret.Open(value)
	if err != nil {
		return "", fmt.Errorf("解密 MCP 凭据: %w", err)
	}
	return plain, nil
}

func sealHeaderValues(headers map[string]string) (map[string]string, error) {
	out := make(map[string]string, len(headers))
	for name, value := range headers {
		sealed, err := sealSecret(value)
		if err != nil {
			return nil, err
		}
		out[name] = sealed
	}
	return out, nil
}

func headerValues(raw any) (map[string]string, error) {
	b, err := json.Marshal(raw)
	if err != nil {
		return nil, fmt.Errorf("编码认证 Header: %w", err)
	}
	var headers map[string]string
	if err := json.Unmarshal(b, &headers); err != nil {
		return nil, fmt.Errorf("解析认证 Header: %w", err)
	}
	return headers, nil
}

func openHeaderValues(raw any) (map[string]string, error) {
	headers, err := headerValues(raw)
	if err != nil {
		return nil, err
	}
	out := make(map[string]string, len(headers))
	for name, value := range headers {
		plain, err := openSecret(value)
		if err != nil {
			return nil, err
		}
		out[name] = plain
	}
	return out, nil
}

func sealCredentialFields(data resource.Object) error {
	if _, exists := data["http_headers"]; exists {
		headers, err := headerValues(data["http_headers"])
		if err != nil {
			return err
		}
		sealed, err := sealHeaderValues(headers)
		if err != nil {
			return err
		}
		data["http_headers"] = sealed
	}
	for _, key := range []string{"oauth_access_token", "oauth_refresh_token"} {
		value := data.String(key)
		if value == "" {
			continue
		}
		sealed, err := sealSecret(value)
		if err != nil {
			return err
		}
		data[key] = sealed
	}
	return nil
}

func openCredentialHeaders(cred resource.Object) (map[string]string, error) {
	if cred == nil {
		return map[string]string{}, nil
	}
	return openHeaderValues(cred["http_headers"])
}

func openToken(value string) (string, error) {
	if value == "" {
		return "", nil
	}
	return openSecret(value)
}

// EncryptExisting 把 MCP 的历史明文凭据原地加密。
// 只扫描带非空敏感字段且尚未带 enc:v1: 前缀的记录；任何一行失败都终止启动迁移。
func EncryptExisting(ctx context.Context, pool *pgxpool.Pool) (int, error) {
	if !secret.Enabled() || pool == nil {
		return 0, nil
	}
	count := 0
	connectors, err := pool.Query(ctx, `
		SELECT id, oauth_client_secret
		FROM connectors
		WHERE oauth_client_secret <> '' AND oauth_client_secret NOT LIKE 'enc:v1:%'`)
	if err != nil {
		return count, err
	}
	type connectorSecret struct {
		id     string
		secret string
	}
	var connectorSecrets []connectorSecret
	for connectors.Next() {
		var current connectorSecret
		if err := connectors.Scan(&current.id, &current.secret); err != nil {
			connectors.Close()
			return count, err
		}
		connectorSecrets = append(connectorSecrets, current)
	}
	if err := connectors.Err(); err != nil {
		connectors.Close()
		return count, err
	}
	connectors.Close()
	for _, current := range connectorSecrets {
		sealed, err := sealSecret(current.secret)
		if err != nil {
			return count, fmt.Errorf("加密连接器 %s: %w", current.id, err)
		}
		if _, err := pool.Exec(ctx, `UPDATE connectors SET oauth_client_secret=$2, updated_at=now() WHERE id=$1`, current.id, sealed); err != nil {
			return count, err
		}
		count++
	}

	credentials, err := pool.Query(ctx, `
		SELECT id, http_headers, oauth_access_token, oauth_refresh_token
		FROM connector_credentials
		WHERE http_headers <> '{}'::jsonb
		   OR (oauth_access_token <> '' AND oauth_access_token NOT LIKE 'enc:v1:%')
		   OR (oauth_refresh_token <> '' AND oauth_refresh_token NOT LIKE 'enc:v1:%')`)
	if err != nil {
		return count, err
	}
	type credentialSecrets struct {
		id      string
		headers []byte
		access  string
		refresh string
	}
	var credentialRows []credentialSecrets
	for credentials.Next() {
		var current credentialSecrets
		if err := credentials.Scan(&current.id, &current.headers, &current.access, &current.refresh); err != nil {
			credentials.Close()
			return count, err
		}
		credentialRows = append(credentialRows, current)
	}
	if err := credentials.Err(); err != nil {
		credentials.Close()
		return count, err
	}
	credentials.Close()
	for _, current := range credentialRows {
		var headers map[string]string
		if len(current.headers) > 0 {
			if err := json.Unmarshal(current.headers, &headers); err != nil {
				return count, fmt.Errorf("解析凭证 %s 的 Header: %w", current.id, err)
			}
		}
		sealedHeaders, err := sealHeaderValues(headers)
		if err != nil {
			return count, fmt.Errorf("加密凭证 %s 的 Header: %w", current.id, err)
		}
		sealedAccess, err := sealSecret(current.access)
		if err != nil {
			return count, fmt.Errorf("加密凭证 %s 的 access token: %w", current.id, err)
		}
		sealedRefresh, err := sealSecret(current.refresh)
		if err != nil {
			return count, fmt.Errorf("加密凭证 %s 的 refresh token: %w", current.id, err)
		}
		if maps.Equal(headers, sealedHeaders) && sealedAccess == current.access && sealedRefresh == current.refresh {
			continue
		}
		encoded, err := json.Marshal(sealedHeaders)
		if err != nil {
			return count, err
		}
		if _, err := pool.Exec(ctx, `
			UPDATE connector_credentials
			SET http_headers=$2, oauth_access_token=$3, oauth_refresh_token=$4, updated_at=now()
			WHERE id=$1`, current.id, encoded, sealedAccess, sealedRefresh); err != nil {
			return count, err
		}
		count++
	}
	return count, nil
}
