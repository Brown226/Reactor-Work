// Package secret 为服务端静态凭据提供 AES-256-GCM 信封加密。
//
// 只处理“落库的密钥”这一层：模型 api_key、后续的连接器凭据。未配置
// MONKEYAI_SECRET_KEY 时保持明文并用日志提示，便于本地开发；生产必须配置。
package secret

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"

	"github.com/jackc/pgx/v5/pgxpool"
)

const prefix = "enc:v1:"

var (
	mu  sync.RWMutex
	key []byte
)

// Configure 解析并安装主密钥。空值表示不加密（仅开发）。
func Configure(value string) error {
	value = strings.TrimSpace(value)
	if value == "" {
		mu.Lock()
		key = nil
		mu.Unlock()
		return nil
	}
	decoded, err := decodeKey(value)
	if err != nil {
		return err
	}
	mu.Lock()
	key = decoded
	mu.Unlock()
	return nil
}

func ConfigureFromEnv() error {
	return Configure(os.Getenv("MONKEYAI_SECRET_KEY"))
}

func decodeKey(value string) ([]byte, error) {
	if decoded, err := hex.DecodeString(value); err == nil && len(decoded) == 32 {
		return decoded, nil
	}
	for _, encoding := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding} {
		if decoded, err := encoding.DecodeString(value); err == nil && len(decoded) == 32 {
			return decoded, nil
		}
	}
	return nil, errors.New("MONKEYAI_SECRET_KEY 必须是 32 字节的 hex 或 base64")
}

func Enabled() bool {
	mu.RLock()
	defer mu.RUnlock()
	return len(key) == 32
}

func currentKey() ([]byte, error) {
	mu.RLock()
	defer mu.RUnlock()
	if len(key) != 32 {
		return nil, errors.New("未配置 MONKEYAI_SECRET_KEY")
	}
	return key, nil
}

// Seal 加密明文；空值和已加密值原样返回，避免重复加密。
func Seal(plain string) (string, error) {
	if plain == "" || strings.HasPrefix(plain, prefix) {
		return plain, nil
	}
	if !Enabled() {
		return plain, nil
	}
	secretKey, err := currentKey()
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(secretKey)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	ciphertext := gcm.Seal(nil, nonce, []byte(plain), nil)
	return prefix + base64.RawURLEncoding.EncodeToString(nonce) + ":" +
		base64.RawURLEncoding.EncodeToString(ciphertext), nil
}

// Open 解密落库值；非加密前缀原样返回，兼容尚未迁移的旧数据。
func Open(value string) (string, error) {
	if !strings.HasPrefix(value, prefix) {
		return value, nil
	}
	secretKey, err := currentKey()
	if err != nil {
		return "", err
	}
	parts := strings.Split(strings.TrimPrefix(value, prefix), ":")
	if len(parts) != 2 {
		return "", errors.New("加密凭据格式无效")
	}
	nonce, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", errors.New("加密凭据 nonce 无效")
	}
	ciphertext, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return "", errors.New("加密凭据密文无效")
	}
	block, err := aes.NewCipher(secretKey)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	if len(nonce) != gcm.NonceSize() {
		return "", errors.New("加密凭据 nonce 长度无效")
	}
	plain, err := gcm.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		return "", errors.New("加密凭据解密失败")
	}
	return string(plain), nil
}

// EncryptExisting 把 models.api_key 中尚未加密的旧值就地加密。
// 幂等：已带 enc:v1: 前缀的行跳过。
func EncryptExisting(ctx context.Context, pool *pgxpool.Pool) (int, error) {
	if !Enabled() || pool == nil {
		return 0, nil
	}
	rows, err := pool.Query(ctx, `
		SELECT id, api_key FROM models
		WHERE api_key <> '' AND api_key NOT LIKE $1`, prefix+"%")
	if err != nil {
		return 0, err
	}
	type item struct{ id, value string }
	var items []item
	for rows.Next() {
		var current item
		if err := rows.Scan(&current.id, &current.value); err != nil {
			rows.Close()
			return 0, err
		}
		items = append(items, current)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, err
	}
	rows.Close()
	count := 0
	for _, current := range items {
		sealed, err := Seal(current.value)
		if err != nil {
			return count, fmt.Errorf("加密模型 %s 密钥: %w", current.id, err)
		}
		if _, err := pool.Exec(ctx, `UPDATE models SET api_key = $2, updated_at = now() WHERE id = $1`, current.id, sealed); err != nil {
			return count, err
		}
		count++
	}
	return count, nil
}
