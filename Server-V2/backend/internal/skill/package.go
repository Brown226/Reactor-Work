package skill

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"path"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"

	"gopkg.in/yaml.v3"
)

const MaxPackage = 500 << 20
const MaxExpanded = 1 << 30

// Reactor：技能包两种形态。single = 单技能（根 SKILL.md）；pack = 打包技能
// （顶层每个子目录一个子技能，客户端解包后平铺为多个本地技能目录——
// CLI 技能扫描只认根目录与一层子目录的 SKILL.md，pack 不能嵌套落盘）。
const PackageKindSingle = "single"
const PackageKindPack = "pack"

var namePattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)

type Package struct {
	Name, Description, Content, SHA string
	Files                           map[string][]byte
	Front                           map[string]any
	Bytes                           []byte
	// NameI18n / DescriptionI18n 来自 SKILL.md 的 display_name/description_zh 等字段，
	// 导入时写入 skills.name_i18n / description_i18n，客户端按语言展示。
	NameI18n        map[string]string
	DescriptionI18n map[string]string
}

func Parse(b []byte) (Package, error) {
	p := Package{Files: map[string][]byte{}, Bytes: b}
	if len(b) > MaxPackage {
		return p, fmt.Errorf("技能包超过 %d MiB", MaxPackage>>20)
	}
	r, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		slog.Warn("操作失败", "module", "skill", "operation", "Parse", "error", err)
		return p, fmt.Errorf("无效 ZIP")
	}
	root := ""
	found := false
	seen := map[string]bool{}
	total := 0
	for _, f := range r.File {
		name := strings.TrimSuffix(f.Name, "/")
		if name == "" || strings.ContainsAny(name, "\\\x00:") || path.IsAbs(name) || path.Clean(name) != name || name == ".." || strings.HasPrefix(name, "../") || (!f.Mode().IsRegular() && !f.FileInfo().IsDir()) {
			return p, fmt.Errorf("技能包存在不安全路径或链接")
		}
		if seen[name] {
			return p, fmt.Errorf("技能包存在重复路径")
		}
		seen[name] = true
		if f.FileInfo().IsDir() {
			continue
		}
		if f.UncompressedSize64 > MaxExpanded {
			return p, fmt.Errorf("解包大小超限")
		}
		rd, err := f.Open()
		if err != nil {
			return p, err
		}
		data, err := io.ReadAll(io.LimitReader(rd, int64(MaxExpanded-total+1)))
		if err := rd.Close(); err != nil {
			slog.Error("关闭资源失败", "module", "skill", "operation", "Parse", "error", err)
		}
		total += len(data)
		if err != nil || total > MaxExpanded {
			if err != nil {
				slog.Warn("操作失败", "module", "skill", "operation", "Parse", "error", err)
			}
			return p, fmt.Errorf("技能包损坏或解包大小超限")
		}
		p.Files[name] = data
		if path.Base(name) == "SKILL.md" && (!found || len(name) < len(root)+len("SKILL.md")) {
			found = true
			root = strings.TrimSuffix(name, "SKILL.md")
		}
	}
	if !found {
		return p, fmt.Errorf("缺少 SKILL.md")
	}
	normalized := map[string][]byte{}
	for name, data := range p.Files {
		if !strings.HasPrefix(name, root) {
			return p, fmt.Errorf("技能包包含根目录外文件")
		}
		normalized[strings.TrimPrefix(name, root)] = data
	}
	p.Files = normalized
	manifest := p.Files["SKILL.md"]
	if !utf8.Valid(manifest) {
		return p, fmt.Errorf("SKILL.md 必须是 UTF-8 文本")
	}
	text := strings.ReplaceAll(string(manifest), "\r\n", "\n")
	if !strings.HasPrefix(text, "---\n") {
		return p, fmt.Errorf("SKILL.md 缺少 YAML 元信息")
	}
	end := strings.Index(text[4:], "\n---\n")
	if end < 0 {
		return p, fmt.Errorf("SKILL.md 元信息未闭合")
	}
	if err = yaml.Unmarshal([]byte(text[4:4+end]), &p.Front); err != nil {
		slog.Warn("操作失败", "module", "skill", "operation", "Parse", "error", err)
		return p, fmt.Errorf("SKILL.md 元信息无效")
	}
	p.Name, _ = p.Front["name"].(string)
	p.Description, _ = p.Front["description"].(string)
	p.NameI18n, p.DescriptionI18n = parsePackageI18n(p)
	p.Content = text[4+end+5:]
	if !namePattern.MatchString(p.Name) || strings.TrimSpace(p.Description) == "" {
		return p, fmt.Errorf("技能名称必须为安全目录名，description 不能为空")
	}
	sum := sha256.Sum256(b)
	p.SHA = hex.EncodeToString(sum[:])
	return p, nil
}

// parsePackageI18n 从 SKILL.md 的展示字段生成 name_i18n / description_i18n。
//
// 源包通常写 display_name/description_zh；部分包的 display_name 直接是英文目录名
// （fullstack-dev、humanizer），此时用 _skillhub_meta.json 里的中文名兜底。
func parsePackageI18n(p Package) (map[string]string, map[string]string) {
	displayName := frontString(p.Front, "display_name")
	displayNameEn := frontString(p.Front, "display_name_en")
	descriptionZh := frontString(p.Front, "description_zh")
	descriptionEn := frontString(p.Front, "description_en")

	var meta struct {
		Name          string `json:"name"`
		DescriptionZh string `json:"description_zh"`
		DescriptionEn string `json:"description_en"`
	}
	if data, ok := p.Files["_skillhub_meta.json"]; ok {
		if err := json.Unmarshal(data, &meta); err != nil {
			slog.Warn("解析技能市场元数据失败", "module", "skill", "operation", "Parse", "error", err)
		}
	}
	if meta.Name != "" && (displayName == "" || displayName == p.Name) {
		displayName = meta.Name
	}
	if descriptionZh == "" {
		descriptionZh = meta.DescriptionZh
	}
	if descriptionEn == "" {
		descriptionEn = meta.DescriptionEn
	}
	return buildI18n(displayName, displayNameEn), buildI18n(descriptionZh, descriptionEn)
}

func frontString(front map[string]any, key string) string {
	value, _ := front[key].(string)
	return strings.TrimSpace(value)
}

func buildI18n(zh, en string) map[string]string {
	out := map[string]string{}
	if zh != "" {
		out["zh-CN"] = zh
	}
	if en != "" {
		out["en-US"] = en
	}
	return out
}

// ParseAny 统一入口：先按打包技能解析，失败再按单技能解析。
//
// 判定必须要求「至少两个子技能目录」：单技能包经常带一层顶层目录
// （`my-skill/SKILL.md`，GitHub release ZIP 的常见形态），这种包也能通过
// ParsePack 的结构校验（一个子目录 + 一个 SKILL.md），若只按"ParsePack 成功"
// 判定，单技能会被误判成打包技能，进而要求管理员额外填名称——上传者看到的是
// 「打包技能需要提供名称」，但他传的明明是普通技能。
func ParseAny(b []byte) (kind string, single Package, pack PackPackage, err error) {
	pack, packErr := ParsePack(b)
	// 两个及以上子技能才是真正的「打包技能」；单子技能交给 Parse 走常规路径。
	if packErr == nil && len(pack.Skills) >= 2 {
		return PackageKindPack, Package{}, pack, nil
	}
	single, err = Parse(b)
	if err != nil {
		return "", Package{}, PackPackage{}, err
	}
	return PackageKindSingle, single, PackPackage{}, nil
}
func (p Package) Rewrite(name, description, content string) (Package, error) {
	if !namePattern.MatchString(name) {
		return Package{}, fmt.Errorf("技能名称必须为字母或数字开头，只允许字母、数字、下划线和短横线（最长 64 字符）")
	}
	if strings.TrimSpace(description) == "" {
		return Package{}, fmt.Errorf("技能描述不能为空")
	}
	p.Front["name"] = name
	p.Front["description"] = description
	front, err := yaml.Marshal(p.Front)
	if err != nil {
		return Package{}, err
	}
	p.Files["SKILL.md"] = []byte("---\n" + string(front) + "---\n" + content)
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	names := []string{}
	for n := range p.Files {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		h := &zip.FileHeader{Name: n, Method: zip.Deflate}
		h.SetMode(0644)
		w, err := z.CreateHeader(h)
		if err != nil {
			return Package{}, err
		}
		if _, err = w.Write(p.Files[n]); err != nil {
			return Package{}, err
		}
	}
	if err = z.Close(); err != nil {
		return Package{}, err
	}
	return Parse(b.Bytes())
}

// PackPackage 是「打包技能」：一个 ZIP 内含多个技能目录（每个子目录一个
// SKILL.md + 附件）。分发仍是单个 ZIP（客户端解包后按子目录平铺成本地技能），
// 服务端只为管理台记录包内技能清单。
type PackPackage struct {
	SHA    string
	Bytes  []byte
	Skills []Package
	Names  []string
}

// ParsePack 解析打包技能：ZIP 顶层每个子目录必须恰好含一个 SKILL.md（技能名
// 即目录名，须与元信息 name 一致），子技能的附件只允许在其自身目录内。
func ParsePack(b []byte) (PackPackage, error) {
	pack := PackPackage{Bytes: b}
	if len(b) > MaxPackage {
		return pack, fmt.Errorf("技能包超过 %d MiB", MaxPackage>>20)
	}
	r, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		return pack, fmt.Errorf("无效 ZIP")
	}
	seen := map[string]bool{}
	total := 0
	perSkill := map[string]map[string][]byte{}
	order := []string{}
	for _, f := range r.File {
		name := strings.TrimSuffix(f.Name, "/")
		if name == "" || strings.ContainsAny(name, "\\\x00:") || path.IsAbs(name) || path.Clean(name) != name || name == ".." || strings.HasPrefix(name, "../") || (!f.Mode().IsRegular() && !f.FileInfo().IsDir()) {
			return pack, fmt.Errorf("技能包存在不安全路径或链接")
		}
		if seen[name] {
			return pack, fmt.Errorf("技能包存在重复路径")
		}
		seen[name] = true
		if f.FileInfo().IsDir() {
			continue
		}
		if f.UncompressedSize64 > MaxExpanded {
			return pack, fmt.Errorf("解包大小超限")
		}
		rd, err := f.Open()
		if err != nil {
			return pack, err
		}
		data, err := io.ReadAll(io.LimitReader(rd, int64(MaxExpanded-total+1)))
		if closeErr := rd.Close(); closeErr != nil {
			slog.Error("关闭资源失败", "module", "skill", "operation", "ParsePack", "error", closeErr)
		}
		total += len(data)
		if err != nil || total > MaxExpanded {
			return pack, fmt.Errorf("技能包损坏或解包大小超限")
		}
		segments := strings.Split(name, "/")
		if len(segments) < 2 {
			return pack, fmt.Errorf("打包技能的文件必须位于子技能目录内")
		}
		skillDir := segments[0]
		relative := strings.Join(segments[1:], "/")
		if relative == "" {
			continue
		}
		if perSkill[skillDir] == nil {
			perSkill[skillDir] = map[string][]byte{}
			order = append(order, skillDir)
		}
		perSkill[skillDir][relative] = data
	}
	if len(order) == 0 {
		return pack, fmt.Errorf("打包技能至少需要一个子技能目录（子目录/SKILL.md）")
	}
	sort.Strings(order)
	for _, dir := range order {
		files := perSkill[dir]
		manifest := files["SKILL.md"]
		if manifest == nil {
			return pack, fmt.Errorf("子技能 %s 缺少 SKILL.md", dir)
		}
		if !utf8.Valid(manifest) {
			return pack, fmt.Errorf("子技能 %s 的 SKILL.md 必须是 UTF-8 文本", dir)
		}
		text := strings.ReplaceAll(string(manifest), "\r\n", "\n")
		if !strings.HasPrefix(text, "---\n") {
			return pack, fmt.Errorf("子技能 %s 的 SKILL.md 缺少 YAML 元信息", dir)
		}
		end := strings.Index(text[4:], "\n---\n")
		if end < 0 {
			return pack, fmt.Errorf("子技能 %s 的 SKILL.md 元信息未闭合", dir)
		}
		var front map[string]any
		if err = yaml.Unmarshal([]byte(text[4:4+end]), &front); err != nil {
			return pack, fmt.Errorf("子技能 %s 的 SKILL.md 元信息无效", dir)
		}
		name, _ := front["name"].(string)
		description, _ := front["description"].(string)
		if name != dir {
			return pack, fmt.Errorf("子技能 %s 的元信息 name 必须与目录名一致", dir)
		}
		if !namePattern.MatchString(name) || strings.TrimSpace(description) == "" {
			return pack, fmt.Errorf("子技能 %s 名称必须为安全目录名，description 不能为空", dir)
		}
		sub := Package{
			Name: name, Description: description,
			Content: text[4+end+5:],
			Files:   files, Front: front,
			Bytes: b,
		}
		pack.Skills = append(pack.Skills, sub)
		pack.Names = append(pack.Names, name)
	}
	sum := sha256.Sum256(b)
	pack.SHA = hex.EncodeToString(sum[:])
	return pack, nil
}
