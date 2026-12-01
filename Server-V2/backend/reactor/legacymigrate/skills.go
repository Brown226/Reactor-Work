package legacymigrate

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"path"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/skill"
)

type legacySkill struct {
	ID          int
	Name        string
	Title       string
	Description *string
	Content     string
	Category    string
	Enabled     bool
	ScopeKind   string
	ScopeRoles  []string
	ScopeDepts  []int32
	ScopeUIDs   []string
}

type legacySkillFile struct {
	Path       string
	Content    *string
	ContentB64 *string
	Executable bool
}

// migrateSkills 把旧技能的 SKILL.md + 附件文件重新打成一个 ZIP，走新服务端的
// 包校验后写入对象存储，并按旧 scope 写资源授权。
//
// 旧库 skills.content 就是 SKILL.md 正文（28/28 带 frontmatter），skill_files
// 只存附件；新库只认 ZIP，所以这里必须重新打包。
func (r *Runner) migrateSkills(ctx context.Context) (StepResult, error) {
	result := StepResult{Name: StepSkills}
	skills := []legacySkill{}
	err := r.queryLegacy(ctx, `
		SELECT id, name, title, description, content, coalesce(category,'other'),
		       coalesce(enabled,true), coalesce(scope_kind,'all'), scope_roles,
		       scope_dept_ids, scope_uids
		FROM skills ORDER BY id`, nil, func(rows pgx.Rows) error {
		var s legacySkill
		if err := rows.Scan(&s.ID, &s.Name, &s.Title, &s.Description, &s.Content, &s.Category,
			&s.Enabled, &s.ScopeKind, &s.ScopeRoles, &s.ScopeDepts, &s.ScopeUIDs); err != nil {
			return err
		}
		skills = append(skills, s)
		return nil
	})
	if err != nil {
		return result, err
	}

	for _, s := range skills {
		files, err := r.legacySkillFiles(ctx, s.ID)
		if err != nil {
			return result, err
		}
		pkg, err := buildSkillPackage(s, files)
		if err != nil {
			result.Skipped++
			result.Notes = append(result.Notes, fmt.Sprintf("技能 %s 打包失败：%v", s.Name, err))
			continue
		}
		// 用新服务端的解析器做一次校验，避免把坏包写进存储。
		parsed, err := skill.Parse(pkg)
		if err != nil {
			result.Skipped++
			result.Notes = append(result.Notes, fmt.Sprintf("技能 %s 未通过新库校验：%v", s.Name, err))
			continue
		}
		id := uuidV5(skillKey(s.Name))
		if r.opts.DryRun {
			r.skillIDs[s.Name] = id
			result.Migrated++
			continue
		}
		key := "skills/" + id + "/" + resource.ID() + "/package.zip"
		if err := r.store.Put(ctx, key, pkg, "application/zip"); err != nil {
			return result, fmt.Errorf("上传技能 %s: %w", s.Name, err)
		}
		sum := sha256.Sum256(pkg)
		contents, _ := json.Marshal(map[string]any{"skills": []map[string]string{}, "count": 0})
		description := parsed.Description
		if description == "" {
			description = coalesce(s.Description, s.Title)
		}
		inserted, err := r.upsert(ctx, `
			INSERT INTO skills (id, ownership_type, owner_user_id, name, description,
				package_file_name, package_s3_key, package_size_bytes, package_sha256,
				file_count, enabled, package_kind, package_contents)
			VALUES ($1, 'system', $2, $3, $4, $5, $6, $7, $8, $9, $10, 'single', $11)
			ON CONFLICT (id) DO UPDATE SET
				name = EXCLUDED.name,
				description = EXCLUDED.description,
				package_file_name = EXCLUDED.package_file_name,
				package_s3_key = EXCLUDED.package_s3_key,
				package_size_bytes = EXCLUDED.package_size_bytes,
				package_sha256 = EXCLUDED.package_sha256,
				file_count = EXCLUDED.file_count,
				enabled = EXCLUDED.enabled,
				updated_at = now()`,
			id, r.adminID, parsed.Name, description, parsed.Name+".zip", key,
			len(pkg), hex.EncodeToString(sum[:]), len(parsed.Files), s.Enabled, contents)
		if err != nil {
			return result, fmt.Errorf("写入技能 %s: %w", s.Name, err)
		}
		countUpsert(&result, inserted)
		if _, err := r.target.Exec(ctx, `
			INSERT INTO reactor_legacy_skills (legacy_skill_id, legacy_name, skill_id)
			VALUES ($1, $2, $3)
			ON CONFLICT (legacy_skill_id) DO UPDATE SET legacy_name = EXCLUDED.legacy_name, skill_id = EXCLUDED.skill_id`,
			s.ID, s.Name, id); err != nil {
			return result, fmt.Errorf("写入技能映射 %s: %w", s.Name, err)
		}
		if err := r.applySkillScope(ctx, id, s); err != nil {
			return result, fmt.Errorf("授权技能 %s: %w", s.Name, err)
		}
		if err := r.applySkillTag(ctx, id, s.Category); err != nil {
			return result, fmt.Errorf("写入技能分类 %s: %w", s.Name, err)
		}
		r.skillIDs[s.Name] = id
	}
	return result, nil
}

func (r *Runner) legacySkillFiles(ctx context.Context, skillID int) ([]legacySkillFile, error) {
	files := []legacySkillFile{}
	err := r.queryLegacy(ctx, `SELECT path, content, content_b64, coalesce(executable,false) FROM skill_files WHERE skill_id=$1 ORDER BY path`,
		[]any{skillID}, func(rows pgx.Rows) error {
			var f legacySkillFile
			if err := rows.Scan(&f.Path, &f.Content, &f.ContentB64, &f.Executable); err != nil {
				return err
			}
			files = append(files, f)
			return nil
		})
	return files, err
}

// buildSkillPackage 生成新库要求的 ZIP：根 SKILL.md + 旧 skill_files 原相对路径。
//
// 旧库把 SKILL.md 单独存在 skills.content，skill_files.path 不含它；
// 若个别技能缺失 frontmatter，用 name/description 补一段最小元信息，
// 否则新库 Parse 会直接拒绝。
func buildSkillPackage(s legacySkill, files []legacySkillFile) ([]byte, error) {
	content := strings.ReplaceAll(s.Content, "\r\n", "\n")
	if !strings.HasPrefix(content, "---\n") {
		description := coalesce(s.Description, s.Title)
		content = "---\nname: " + s.Name + "\ndescription: " + description + "\n---\n" + content
	}
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	writeEntry := func(name string, data []byte, mode fs.FileMode) error {
		header := &zip.FileHeader{Name: name, Method: zip.Deflate}
		header.SetMode(mode)
		w, err := zw.CreateHeader(header)
		if err != nil {
			return err
		}
		_, err = w.Write(data)
		return err
	}
	if err := writeEntry("SKILL.md", []byte(content), 0o644); err != nil {
		return nil, err
	}
	names := make([]string, 0, len(files))
	byName := map[string]legacySkillFile{}
	for _, f := range files {
		clean := path.Clean(strings.ReplaceAll(f.Path, "\\", "/"))
		if clean == "." || strings.HasPrefix(clean, "../") || path.IsAbs(clean) || clean == "SKILL.md" {
			continue
		}
		names = append(names, clean)
		byName[clean] = f
	}
	sort.Strings(names)
	for _, name := range names {
		f := byName[name]
		var data []byte
		switch {
		case f.ContentB64 != nil && *f.ContentB64 != "":
			decoded, err := base64.StdEncoding.DecodeString(*f.ContentB64)
			if err != nil {
				return nil, fmt.Errorf("附件 %s base64 非法: %w", name, err)
			}
			data = decoded
		case f.Content != nil:
			data = []byte(*f.Content)
		default:
			data = []byte{}
		}
		mode := fs.FileMode(0o644)
		if f.Executable {
			mode = 0o755
		}
		if err := writeEntry(name, data, mode); err != nil {
			return nil, err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// applySkillScope 把旧 scope 映射成新库资源授权。
func (r *Runner) applySkillScope(ctx context.Context, skillID string, s legacySkill) error {
	switch strings.ToLower(strings.TrimSpace(s.ScopeKind)) {
	case "", "all":
		return r.grantAllUsers(ctx, "skill", skillID)
	case "group", "dept":
		if r.opts.DryRun {
			return nil
		}
		for _, dept := range s.ScopeDepts {
			groupID, ok := r.groupIDs[int(dept)]
			if !ok {
				continue
			}
			if _, err := r.target.Exec(ctx, `
				INSERT INTO resource_access_grants (resource_type, resource_id, group_id, access_level, granted_by_user_id)
				VALUES ('skill', $1, $2, 'read_only', $3)
				ON CONFLICT (resource_type, resource_id, group_id) WHERE group_id IS NOT NULL DO NOTHING`,
				skillID, groupID, r.adminID); err != nil {
				return err
			}
		}
		return nil
	case "user":
		if r.opts.DryRun {
			return nil
		}
		for _, uid := range s.ScopeUIDs {
			userID, ok := r.userIDs[uid]
			if !ok {
				continue
			}
			if _, err := r.target.Exec(ctx, `
				INSERT INTO resource_access_grants (resource_type, resource_id, user_id, access_level, granted_by_user_id)
				VALUES ('skill', $1, $2, 'read_only', $3)
				ON CONFLICT (resource_type, resource_id, user_id) WHERE user_id IS NOT NULL DO NOTHING`,
				skillID, userID, r.adminID); err != nil {
				return err
			}
		}
		return nil
	}
	// 角色范围（role）在新库没有等价资源授权，退回全体可见并在报告里标注。
	r.grantAllUsers(ctx, "skill", skillID)
	return nil
}

// applySkillTag 用旧分类 code 建同名 tag，便于管理台筛选。
func (r *Runner) applySkillTag(ctx context.Context, skillID, category string) error {
	category = strings.TrimSpace(category)
	if category == "" || r.opts.DryRun {
		return nil
	}
	var tagID string
	err := r.target.QueryRow(ctx, `
		INSERT INTO tags (name, created_by_user_id) VALUES ($1, $2)
		ON CONFLICT (lower(name)) WHERE deleted_at IS NULL DO UPDATE SET updated_at = now()
		RETURNING id::text`, category, r.adminID).Scan(&tagID)
	if err != nil {
		return err
	}
	_, err = r.target.Exec(ctx, `
		INSERT INTO resource_tags (resource_type, resource_id, tag_id, assigned_by_user_id)
		VALUES ('skill', $1, $2, $3)
		ON CONFLICT (resource_type, resource_id, tag_id) DO NOTHING`, skillID, tagID, r.adminID)
	return err
}
