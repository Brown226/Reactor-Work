package legacymigrate

import (
	"context"
	"crypto/sha512"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"mime"
	"os"
	"path/filepath"
	"strings"

	"github.com/jackc/pgx/v5"
)

type legacyRelease struct {
	ID           int
	Platform     string
	Channel      string
	Version      string
	ReleaseName  *string
	NotesZh      *string
	NotesEn      *string
	Rollout      int
	Published    bool
	PublishedAt  any
	PublishedBy  *string
	FileName     *string
	StoredName   *string
	SizeBytes    *int64
	SHA512Base64 *string
	CreatedBy    *string
	CreatedAt    any
	UpdatedAt    any
}

// migrateReleases 迁移软件更新记录，并把安装包文件复制到新服务端的更新目录。
//
// 新服务端从 REACTOR_UPDATE_FILE_DIR（默认 data/updates）按 stored_name 读文件，
// 所以文件必须落到该目录，库里只存相对文件名。
func (r *Runner) migrateReleases(ctx context.Context) (StepResult, error) {
	result := StepResult{Name: StepReleases}
	releases := []legacyRelease{}
	err := r.queryLegacy(ctx, `
		SELECT id, platform, channel, version, release_name, release_notes_zh, release_notes_en,
		       coalesce(rollout_percent,100), coalesce(published,false), published_at, published_by,
		       file_name, stored_name, size_bytes, sha512_base64, created_by, created_at, updated_at
		FROM app_release ORDER BY id`, nil, func(rows pgx.Rows) error {
		var rel legacyRelease
		if err := rows.Scan(&rel.ID, &rel.Platform, &rel.Channel, &rel.Version, &rel.ReleaseName,
			&rel.NotesZh, &rel.NotesEn, &rel.Rollout, &rel.Published, &rel.PublishedAt,
			&rel.PublishedBy, &rel.FileName, &rel.StoredName, &rel.SizeBytes, &rel.SHA512Base64,
			&rel.CreatedBy, &rel.CreatedAt, &rel.UpdatedAt); err != nil {
			return err
		}
		releases = append(releases, rel)
		return nil
	})
	if err != nil {
		return result, err
	}
	for _, rel := range releases {
		storedName := deref(rel.StoredName)
		if storedName == "" {
			result.Skipped++
			result.Notes = append(result.Notes, fmt.Sprintf("版本 %s 没有产物文件名，跳过", rel.Version))
			continue
		}
		size := int64(0)
		if rel.SizeBytes != nil {
			size = *rel.SizeBytes
		}
		sha := deref(rel.SHA512Base64)
		if r.opts.DryRun {
			result.Migrated++
			continue
		}
		// 复制产物：目标目录已有同 size 的文件就不重复写（幂等）。
		copied, actualSize, actualSHA, err := r.copyReleaseArtifact(storedName, size, sha)
		if err != nil {
			result.Skipped++
			result.Notes = append(result.Notes, fmt.Sprintf("版本 %s 产物复制失败：%v", rel.Version, err))
			continue
		}
		if copied {
			size = actualSize
			sha = actualSHA
		}
		inserted, err := r.upsert(ctx, `
			INSERT INTO app_release (platform, channel, version, release_name, release_notes_zh,
				release_notes_en, rollout_percent, published, published_at, published_by,
				file_name, stored_name, size_bytes, sha512_base64, content_type, created_by,
				created_at, updated_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
			ON CONFLICT (platform, channel, version) DO UPDATE SET
				release_name = EXCLUDED.release_name,
				release_notes_zh = EXCLUDED.release_notes_zh,
				release_notes_en = EXCLUDED.release_notes_en,
				rollout_percent = EXCLUDED.rollout_percent,
				published = EXCLUDED.published,
				published_at = EXCLUDED.published_at,
				published_by = EXCLUDED.published_by,
				file_name = EXCLUDED.file_name,
				stored_name = EXCLUDED.stored_name,
				size_bytes = EXCLUDED.size_bytes,
				sha512_base64 = EXCLUDED.sha512_base64,
				content_type = EXCLUDED.content_type,
				updated_at = now()`,
			rel.Platform, normalizeChannel(rel.Channel), rel.Version, rel.ReleaseName, rel.NotesZh,
			rel.NotesEn, clampRollout(rel.Rollout), rel.Published, rel.PublishedAt, rel.PublishedBy,
			rel.FileName, storedName, size, sha, contentTypeFor(deref(rel.FileName)), rel.CreatedBy,
			rel.CreatedAt, rel.UpdatedAt)
		if err != nil {
			return result, fmt.Errorf("写入版本 %s: %w", rel.Version, err)
		}
		countUpsert(&result, inserted)
	}
	return result, nil
}

// copyReleaseArtifact 把旧产物复制到新目录；返回是否真的写入了新文件。
func (r *Runner) copyReleaseArtifact(storedName string, size int64, sha string) (bool, int64, string, error) {
	if r.opts.UpdatesDir == "" {
		return false, size, sha, errors.New("未提供 --updates-dir")
	}
	if !safeFileName(storedName) {
		return false, size, sha, errors.New("产物文件名不安全")
	}
	target := filepath.Join(r.opts.UpdatesDir, storedName)
	if info, err := os.Stat(target); err == nil && size > 0 && info.Size() == size && sha != "" {
		return false, size, sha, nil
	}
	source := ""
	if r.opts.LegacyUpdateDir != "" {
		source = filepath.Join(r.opts.LegacyUpdateDir, storedName)
	}
	if source == "" {
		return false, size, sha, errors.New("未提供 --legacy-updates-dir")
	}
	in, err := os.Open(source)
	if err != nil {
		return false, size, sha, err
	}
	defer in.Close()
	if err := os.MkdirAll(r.opts.UpdatesDir, 0o750); err != nil {
		return false, size, sha, err
	}
	tmp := target + ".part"
	out, err := os.Create(tmp)
	if err != nil {
		return false, size, sha, err
	}
	hasher := sha512.New()
	written, copyErr := io.Copy(io.MultiWriter(out, hasher), in)
	closeErr := out.Close()
	if copyErr != nil || closeErr != nil {
		_ = os.Remove(tmp)
		if copyErr != nil {
			return false, size, sha, copyErr
		}
		return false, size, sha, closeErr
	}
	if err := os.Rename(tmp, target); err != nil {
		_ = os.Remove(tmp)
		return false, size, sha, err
	}
	return true, written, base64.StdEncoding.EncodeToString(hasher.Sum(nil)), nil
}

func safeFileName(name string) bool {
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `/\`) {
		return false
	}
	if strings.HasSuffix(strings.ToLower(name), ".part") {
		return false
	}
	return filepath.Base(name) == name
}

func normalizeChannel(channel string) string {
	if strings.EqualFold(strings.TrimSpace(channel), "preview") {
		return "preview"
	}
	return "stable"
}

func clampRollout(value int) int {
	if value < 0 {
		return 0
	}
	if value > 100 {
		return 100
	}
	return value
}

// contentTypeFor 优先按扩展名推断，兜底 octet-stream。
func contentTypeFor(fileName string) string {
	if fileName == "" {
		return "application/octet-stream"
	}
	if guess := mime.TypeByExtension(strings.ToLower(filepath.Ext(fileName))); guess != "" {
		return guess
	}
	return "application/octet-stream"
}

var _ = pgx.ErrNoRows
