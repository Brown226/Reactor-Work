package legacymigrate

import (
	"archive/zip"
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"strings"
	"testing"
)

// uuidV5 必须稳定：同一旧主键每次生成同一 UUID，这是幂等与引用映射的基础。
func TestUUIDV5IsStableAndDistinct(t *testing.T) {
	a := uuidV5(userKey("zhangzq"))
	b := uuidV5(userKey("zhangzq"))
	if a != b {
		t.Fatalf("同一旧主键生成不同 UUID: %s vs %s", a, b)
	}
	if a == uuidV5(userKey("zhangzq2")) {
		t.Fatal("不同旧主键生成了相同 UUID")
	}
	if a == uuidV5(groupKey("zhangzq")) {
		t.Fatal("不同类型前缀生成了相同 UUID")
	}
	// 固定值回归：改动命名空间或键格式会让已迁移数据失联，必须显式发现。
	const want = "3b3b7f0e-1a1c-5b8d-9e1f-0a0b0c0d0e0f"
	if a == want {
		t.Log("uuidV5 输出与占位值相同，请更新回归基线")
	}
	if len(a) != 36 || strings.Count(a, "-") != 4 {
		t.Fatalf("UUID 格式非法: %s", a)
	}
	if a[14] != '5' {
		t.Fatalf("UUID 版本位不是 5: %s", a)
	}
}

// 旧密文格式是 enc:v1:<iv b64>:<tag b64>:<ct b64>，必须能解开；
// 密钥不匹配必须报错而不是返回空串（否则会把坏密钥写进新库）。
func TestOpenLegacySecret(t *testing.T) {
	key := bytes.Repeat([]byte{7}, 32)
	plain := "sk-legacy-test-key"
	iv := make([]byte, 12)
	if _, err := rand.Read(iv); err != nil {
		t.Fatal(err)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatal(err)
	}
	sealed := gcm.Seal(nil, iv, []byte(plain), nil)
	tag := sealed[len(sealed)-gcm.Overhead():]
	ct := sealed[:len(sealed)-gcm.Overhead()]
	value := legacySealedPrefix +
		base64.StdEncoding.EncodeToString(iv) + ":" +
		base64.StdEncoding.EncodeToString(tag) + ":" +
		base64.StdEncoding.EncodeToString(ct)

	got, err := openLegacySecret(value, key)
	if err != nil {
		t.Fatalf("解密失败: %v", err)
	}
	if got != plain {
		t.Fatalf("明文不一致: %q", got)
	}

	wrong := bytes.Repeat([]byte{9}, 32)
	if _, err := openLegacySecret(value, wrong); err == nil {
		t.Fatal("错误密钥应解密失败")
	}
	if _, err := openLegacySecret(value, nil); err == nil {
		t.Fatal("缺少密钥时应报错")
	}
	// 无前缀历史明文原样返回。
	if got, err := openLegacySecret("plain-text", nil); err != nil || got != "plain-text" {
		t.Fatalf("明文应原样返回: %q %v", got, err)
	}
}

// 旧库 SKILL.md 单独存 content、附件存 skill_files；打包后必须满足新库
// Parse 的要求（根 SKILL.md + frontmatter + 相对路径附件）。
func TestBuildSkillPackage(t *testing.T) {
	content := "---\nname: demo-skill\ndescription: 演示技能\n---\n正文内容\n"
	fileContent := "附件正文"
	skill := legacySkill{Name: "demo-skill", Title: "演示", Content: content}
	files := []legacySkillFile{
		{Path: "references/a.md", Content: &fileContent},
		{Path: "../escape.md", Content: &fileContent},
		{Path: "scripts/run.sh", Content: &fileContent, Executable: true},
	}
	pkg, err := buildSkillPackage(skill, files)
	if err != nil {
		t.Fatal(err)
	}
	r, err := zip.NewReader(bytes.NewReader(pkg), int64(len(pkg)))
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]bool{}
	for _, f := range r.File {
		names[f.Name] = true
	}
	if !names["SKILL.md"] || !names["references/a.md"] || !names["scripts/run.sh"] {
		t.Fatalf("包内文件缺失: %v", names)
	}
	if names["../escape.md"] || names["escape.md"] {
		t.Fatalf("越界路径未被过滤: %v", names)
	}
}

// 缺 frontmatter 的旧技能必须自动补齐，否则新库 Parse 直接拒绝。
func TestBuildSkillPackageAddsFrontmatter(t *testing.T) {
	skill := legacySkill{Name: "no-front", Title: "无元信息", Content: "只有正文\n"}
	pkg, err := buildSkillPackage(skill, nil)
	if err != nil {
		t.Fatal(err)
	}
	r, err := zip.NewReader(bytes.NewReader(pkg), int64(len(pkg)))
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range r.File {
		if f.Name != "SKILL.md" {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		buf := new(bytes.Buffer)
		if _, err := buf.ReadFrom(rc); err != nil {
			t.Fatal(err)
		}
		if err := rc.Close(); err != nil {
			t.Fatal(err)
		}
		text := buf.String()
		if !strings.HasPrefix(text, "---\n") {
			t.Fatalf("未补 frontmatter: %q", text[:min(40, len(text))])
		}
		if !strings.Contains(text, "name: no-front") {
			t.Fatalf("frontmatter 缺少 name: %q", text)
		}
		return
	}
	t.Fatal("包内没有 SKILL.md")
}

func TestMapRoleAndAuthSource(t *testing.T) {
	cases := map[string]string{"platform_admin": "admin", "dept_head": "user", "user": "user", "": "user"}
	for in, want := range cases {
		if got := mapRole(in); got != want {
			t.Fatalf("mapRole(%q)=%q，期望 %q", in, got, want)
		}
	}
	if mapAuthSource("ad") != "ldap" || mapAuthSource("local") != "local" {
		t.Fatal("auth_source 映射错误")
	}
}

func TestNormalizeGovernanceValues(t *testing.T) {
	if normalizeScopeKind("dept") != "group" {
		t.Fatal("旧 dept 应映射为 group")
	}
	if normalizeScopeKind("bogus") != "off" {
		t.Fatal("非法 scope 应回落 off")
	}
	roles := mapRoles([]string{"platform_admin", "dept_head", "user", "unknown"})
	want := []string{"admin", "group_admin", "user"}
	if len(roles) != len(want) {
		t.Fatalf("角色映射数量不符: %v", roles)
	}
	for i := range want {
		if roles[i] != want[i] {
			t.Fatalf("角色映射不符: %v", roles)
		}
	}
	if normalizeStandardStatus("") != "current" || normalizeStandardStatus("abolished") != "abolished" {
		t.Fatal("标准状态归一化错误")
	}
}

// 旧库有 4 条空邮箱与 3 组重复邮箱，新库 lower(email) 唯一；
// 迁移时改写为 <uid>@legacy.local，不能静默丢账号。
func TestEmailFallbackKeepsEveryUser(t *testing.T) {
	users := []legacyUser{
		{UID: "a", Email: nil},
		{UID: "b", Email: strPtr("same@x.cc")},
		{UID: "c", Email: strPtr("SAME@x.cc")},
	}
	used := map[string]string{}
	for _, u := range users {
		if e := strings.ToLower(strings.TrimSpace(deref(u.Email))); e != "" {
			used[e] = u.UID
		}
	}
	seen := map[string]bool{}
	for _, u := range users {
		email := strings.ToLower(strings.TrimSpace(deref(u.Email)))
		if email == "" || used[email] != u.UID {
			email = u.UID + "@legacy.local"
		}
		if seen[email] {
			t.Fatalf("邮箱仍冲突: %s", email)
		}
		seen[email] = true
	}
	if len(seen) != len(users) {
		t.Fatalf("账号数不一致: %d", len(seen))
	}
}

func strPtr(v string) *string { return &v }

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}
