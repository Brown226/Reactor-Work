package identity

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"
)

func TestPasswordHash(t *testing.T) {
	encoded, err := hashPassword("correct horse battery staple")
	if err != nil {
		t.Fatal(err)
	}
	if !verifyPassword("correct horse battery staple", encoded) {
		t.Fatal("正确密码未通过校验")
	}
	if verifyPassword("wrong password", encoded) {
		t.Fatal("错误密码通过了校验")
	}
}

func TestVerifyPasswordRejectsInvalidHash(t *testing.T) {
	for _, encoded := range []string{"", "$bcrypt$hash", "$pbkdf2-sha256$1$bad$bad"} {
		if verifyPassword("password", encoded) {
			t.Fatalf("非法密码摘要通过校验: %q", encoded)
		}
	}
}

// legacyHash 复刻 Reactor 早期服务端写入的 60000 次迭代哈希。
// 这类哈希在升级后必须仍可登录，否则全部存量账号会被锁死。
func legacyHash(t *testing.T, password string) string {
	t.Helper()
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		t.Fatal(err)
	}
	key, err := pbkdf2.Key(sha256.New, password, salt, 60_000, 32)
	if err != nil {
		t.Fatal(err)
	}
	return fmt.Sprintf("$pbkdf2-sha256$%d$%s$%s", 60_000,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(key))
}

func TestVerifyPasswordAcceptsLegacyIterations(t *testing.T) {
	const password = "legacy-password"
	encoded := legacyHash(t, password)
	if !verifyPassword(password, encoded) {
		t.Fatal("60000 次迭代的存量哈希未通过校验")
	}
	if verifyPassword("wrong-password", encoded) {
		t.Fatal("错误密码通过了存量哈希校验")
	}
}

func TestPasswordRehashUpgradesLegacyHash(t *testing.T) {
	const password = "legacy-password"
	encoded := legacyHash(t, password)
	if !needsPasswordRehash(encoded) {
		t.Fatal("60000 次迭代的哈希应被判定为需要升级")
	}
	upgraded := upgradedPasswordHash(password, encoded)
	if upgraded == "" {
		t.Fatal("弱哈希应返回升级后的新哈希")
	}
	if !strings.Contains(upgraded, fmt.Sprintf("$%d$", 600_000)) {
		t.Fatalf("升级后的哈希强度不符合预期: %s", upgraded)
	}
	if !verifyPassword(password, upgraded) {
		t.Fatal("升级后的哈希无法校验原密码")
	}

	current, err := hashPassword(password)
	if err != nil {
		t.Fatal(err)
	}
	if needsPasswordRehash(current) {
		t.Fatal("当前强度的哈希不应被重复升级")
	}
	if upgradedPasswordHash(password, current) != "" {
		t.Fatal("当前强度的哈希不应产生新哈希")
	}
}

// 旧 Reactor 服务端用 bcrypt 落库；迁移后存量账号必须能继续用原密码登录，
// 并在登录成功时升级为 PBKDF2。
func TestVerifyPasswordAcceptsLegacyBcrypt(t *testing.T) {
	const password = "legacy-bcrypt-password"
	encoded, err := bcrypt.GenerateFromPassword([]byte(password), 10)
	if err != nil {
		t.Fatal(err)
	}
	if !isBcryptHash(string(encoded)) {
		t.Fatalf("未识别为 bcrypt 摘要: %s", encoded)
	}
	if !verifyPassword(password, string(encoded)) {
		t.Fatal("bcrypt 存量哈希未通过校验")
	}
	if verifyPassword("wrong-password", string(encoded)) {
		t.Fatal("错误密码通过了 bcrypt 存量哈希校验")
	}
	if !needsPasswordRehash(string(encoded)) {
		t.Fatal("bcrypt 摘要应被判定为需要升级")
	}
	upgraded := upgradedPasswordHash(password, string(encoded))
	if upgraded == "" || !strings.Contains(upgraded, "$pbkdf2-sha256$") {
		t.Fatalf("bcrypt 摘要升级结果不符合预期: %q", upgraded)
	}
	if !verifyPassword(password, upgraded) {
		t.Fatal("升级后的哈希无法校验原密码")
	}
}

// 高 cost 的摘要会让单次登录变成 CPU 放大，必须拒绝。
func TestVerifyPasswordRejectsExcessiveBcryptCost(t *testing.T) {
	const password = "legacy-bcrypt-password"
	encoded, err := bcrypt.GenerateFromPassword([]byte(password), 15)
	if err != nil {
		t.Fatal(err)
	}
	if verifyPassword(password, string(encoded)) {
		t.Fatal("超过 cost 上限的摘要不应通过校验")
	}
}
