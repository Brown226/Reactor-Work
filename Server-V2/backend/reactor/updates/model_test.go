package reactorupdates

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"testing"
	"time"
)

func TestNormalizeReleasePlatform(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		want string
		ok   bool
	}{
		{"windows-x64", "windows-x64", true},
		{"windows-x86_64", "windows-x64", true},
		{"Darwin-AArch64", "darwin-arm64", true},
		{"linux-x86", "linux-ia32", true},
		{"linux-arm64", "linux-arm64", true},
		{"win32-x64", "", false},
		{"windows-armv7l", "", false},
		{"windows-x64-extra", "", false},
		{"", "", false},
	} {
		t.Run(tc.raw, func(t *testing.T) {
			got, ok := normalizeReleasePlatform(tc.raw)
			if got != tc.want || ok != tc.ok {
				t.Fatalf("normalizeReleasePlatform(%q)=(%q,%v), want (%q,%v)", tc.raw, got, ok, tc.want, tc.ok)
			}
		})
	}
}

func TestParseReleaseChannel(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		want string
		ok   bool
	}{
		{"1", channelStable, true},
		{"stable", channelStable, true},
		{"3", channelPreview, true},
		{"preview", channelPreview, true},
		{"2", "", false},
		{"beta", "", false},
	} {
		got, ok := parseReleaseChannel(tc.raw)
		if got != tc.want || ok != tc.ok {
			t.Fatalf("parseReleaseChannel(%q)=(%q,%v), want (%q,%v)", tc.raw, got, ok, tc.want, tc.ok)
		}
	}
}

func TestRolloutBucketingIsStable(t *testing.T) {
	value := &release{ID: 42, RolloutPercent: 50}
	digest := sha256.Sum256([]byte("device-1:42"))
	bucket := binary.BigEndian.Uint32(digest[:4]) % 100
	want := bucket < 50
	for i := 0; i < 5; i++ {
		if got := isDeviceInRollout("device-1", value); got != want {
			t.Fatalf("同一设备分桶不稳定: got=%v want=%v bucket=%d", got, want, bucket)
		}
	}
	if !isDeviceInRollout("", &release{ID: 1, RolloutPercent: 1}) {
		t.Fatal("缺少 device_mid 时应按全量下发，避免旧客户端永远收不到更新")
	}
	value.RolloutPercent = 0
	if isDeviceInRollout("device-1", value) {
		t.Fatal("0% 灰度不应命中设备")
	}
	value.RolloutPercent = 100
	if !isDeviceInRollout("device-1", value) {
		t.Fatal("100% 灰度应全量命中")
	}
}

func TestBuildElectronManifest(t *testing.T) {
	publishedAt := time.Date(2026, 11, 28, 10, 11, 12, 345_000_000, time.FixedZone("CST", 8*3600))
	notesZh := "## 修复\n- 更新下载"
	notesEn := "## Fixes\n- Downloader"
	name := "Reactor 1.2.3"
	storedName := "release-1.2.3.exe"
	sha := base64.StdEncoding.EncodeToString(make([]byte, 64))
	size := int64(1234)
	manifest, err := buildElectronManifest(&release{
		ID:             7,
		Platform:       "windows-x64",
		Channel:        channelStable,
		Version:        "1.2.3",
		ReleaseName:    &name,
		ReleaseNotesZh: &notesZh,
		ReleaseNotesEn: &notesEn,
		PublishedAt:    &publishedAt,
		StoredName:     &storedName,
		SHA512Base64:   &sha,
		SizeBytes:      &size,
		CreatedAt:      publishedAt,
	})
	if err != nil {
		t.Fatal(err)
	}
	if manifest.Version != "1.2.3" || manifest.ReleaseName != name {
		t.Fatalf("manifest 基本信息错误: %+v", manifest)
	}
	if manifest.ReleaseDate != "2026-11-28T02:11:12.345Z" {
		t.Fatalf("releaseDate 非 UTC ISO 时间: %s", manifest.ReleaseDate)
	}
	if manifest.ReleaseNotes != notesZh {
		t.Fatalf("releaseNotes 应优先中文: %q", manifest.ReleaseNotes)
	}
	if manifest.ReleaseNotesByLocale["zh-CN"].Markdown != notesZh ||
		manifest.ReleaseNotesByLocale["en-US"].Markdown != notesEn {
		t.Fatalf("本地化发布说明错误: %+v", manifest.ReleaseNotesByLocale)
	}
	if len(manifest.Files) != 1 {
		t.Fatalf("files 数量错误: %+v", manifest.Files)
	}
	file := manifest.Files[0]
	if file.URL != electronFilePrefix+storedName || file.SHA512 != sha || file.Size != size {
		t.Fatalf("files 字段错误: %+v", file)
	}
	if _, err := base64.StdEncoding.DecodeString(file.SHA512); err != nil {
		t.Fatalf("sha512 必须是 base64: %v", err)
	}
}

func TestBuildElectronManifestRejectsIncompleteArtifact(t *testing.T) {
	_, err := buildElectronManifest(&release{ID: 1, Version: "1.0.0", CreatedAt: time.Now()})
	if !errors.Is(err, errReleaseArtifactMissing) {
		t.Fatalf("缺少产物时应拒绝生成 manifest: %v", err)
	}
}
