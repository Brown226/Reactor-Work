package legacymigrate

import (
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"strings"
)

// legacyNamespace 是 uuidv5 的命名空间。固定值保证同一旧主键每次生成同一 UUID，
// 这是幂等与引用映射的基础，改动会让已迁移数据无法再被识别。
const legacyNamespace = "c1f0b8a2-3d6e-5f7a-9b1c-0d2e3f4a5b6c"

// uuidV5 计算 RFC 4122 版本 5（SHA-1）UUID。
// 只用标准库实现，避免为迁移工具引入额外依赖。
func uuidV5(key string) string {
	ns := parseUUID(legacyNamespace)
	h := sha1.New()
	h.Write(ns[:])
	h.Write([]byte(key))
	sum := h.Sum(nil)
	var u [16]byte
	copy(u[:], sum[:16])
	u[6] = (u[6] & 0x0f) | 0x50 // version 5
	u[8] = (u[8] & 0x3f) | 0x80 // RFC 4122 variant
	return formatUUID(u)
}

func parseUUID(value string) [16]byte {
	var out [16]byte
	clean := strings.ReplaceAll(value, "-", "")
	raw, err := hex.DecodeString(clean)
	if err != nil || len(raw) != 16 {
		panic("legacyNamespace 不是合法 UUID")
	}
	copy(out[:], raw)
	return out
}

func formatUUID(u [16]byte) string {
	return fmt.Sprintf("%x-%x-%x-%x-%x", u[0:4], u[4:6], u[6:8], u[8:10], u[10:16])
}

func userKey(uid string) string      { return "user:" + uid }
func groupKey(path string) string    { return "group:" + path }
func providerKey(code string) string { return "provider:" + code }
func modelKey(provider, model string) string {
	return "model:" + provider + ":" + model
}
func skillKey(name string) string      { return "skill:" + name }
func expertKey(name string) string     { return "expert:" + name }
func feedbackKey(ticket string) string { return "feedback:" + ticket }
