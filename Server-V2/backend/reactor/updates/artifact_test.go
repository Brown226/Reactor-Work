package reactorupdates

import (
	"context"
	"crypto/sha512"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSaveArtifactStreamsAndHashes(t *testing.T) {
	dir := t.TempDir()
	service := New().WithStorageDir(dir).WithMaxArtifactBytes(1024)
	filename, suffix, err := normalizeUploadFileName("Reactor Setup.EXE")
	if err != nil {
		t.Fatal(err)
	}
	contentType, err := normalizeUploadContentType("application/octet-stream; charset=binary")
	if err != nil {
		t.Fatal(err)
	}
	body := []byte("artifact-bytes")
	saved, err := service.saveArtifact(t.Context(), strings.NewReader(string(body)), filename, suffix, contentType)
	if err != nil {
		t.Fatal(err)
	}
	if saved.FileName != filename || saved.SizeBytes != int64(len(body)) || saved.ContentType != "application/octet-stream" {
		t.Fatalf("产物元数据错误: %+v", saved)
	}
	wantHash := sha512.Sum512(body)
	if saved.SHA512Base64 != base64.StdEncoding.EncodeToString(wantHash[:]) {
		t.Fatalf("sha512 不是文件内容的 base64: %s", saved.SHA512Base64)
	}
	path := filepath.Join(dir, saved.StoredName)
	written, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(written) != string(body) {
		t.Fatalf("写入内容不一致: %q", written)
	}
	parts, err := filepath.Glob(filepath.Join(dir, "*.part"))
	if err != nil {
		t.Fatal(err)
	}
	if len(parts) != 0 {
		t.Fatalf("完成后不应残留 .part: %v", parts)
	}
}

func TestUpdateServiceConfigFromEnvironment(t *testing.T) {
	dir := t.TempDir()
	t.Setenv(updateFileDirEnv, dir)
	t.Setenv(updateMaxBytesEnv, "2048")
	service := New()
	if service.fileDir != dir || service.maxArtifactBytes != 2048 {
		t.Fatalf("环境变量未生效: dir=%q max=%d", service.fileDir, service.maxArtifactBytes)
	}
	t.Setenv(updateFileDirEnv, "")
	t.Setenv(updateMaxBytesEnv, "")
	defaults := New()
	if defaults.fileDir != defaultUpdateFileDir || defaults.maxArtifactBytes != defaultMaxArtifactLen {
		t.Fatalf("默认配置错误: dir=%q max=%d", defaults.fileDir, defaults.maxArtifactBytes)
	}
}

func TestSaveArtifactRemovesPartialFileOnLimit(t *testing.T) {
	dir := t.TempDir()
	service := New().WithStorageDir(dir).WithMaxArtifactBytes(4)
	_, suffix, err := normalizeUploadFileName("setup.exe")
	if err != nil {
		t.Fatal(err)
	}
	_, err = service.saveArtifact(context.Background(), strings.NewReader("12345"), "setup.exe", suffix, "application/octet-stream")
	var artifactErr *artifactError
	if !errors.As(err, &artifactErr) || artifactErr.status != 400 {
		t.Fatalf("超限应返回 400 产物错误: %v", err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("超限上传不应留下可用产物或 .part: %v", entries)
	}
}

func TestArtifactNameAndContentTypeValidation(t *testing.T) {
	for _, tc := range []struct {
		name      string
		input     string
		wantName  string
		wantError bool
	}{
		{"exe", "Reactor Setup.exe", "Reactor Setup.exe", false},
		{"路径只保留文件名", `..\upside\Reactor.dmg`, "Reactor.dmg", false},
		{"复合后缀", "reactor.pkg.tar.zst", "reactor.pkg.tar.zst", false},
		{"未知后缀", "notes.txt", "", true},
		{"空名称", " ", "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			name, suffix, err := normalizeUploadFileName(tc.input)
			if tc.wantError {
				if err == nil {
					t.Fatalf("应拒绝文件名 %q", tc.input)
				}
				return
			}
			if err != nil || name != tc.wantName || suffix == "" {
				t.Fatalf("文件名归一化错误: name=%q suffix=%q err=%v", name, suffix, err)
			}
		})
	}

	if mediaType, err := normalizeUploadContentType(""); err != nil || mediaType != "application/octet-stream" {
		t.Fatalf("默认 Content-Type 错误: %q %v", mediaType, err)
	}
	if _, err := normalizeUploadContentType("not a media type"); err == nil {
		t.Fatal("非法 Content-Type 应被拒绝")
	}
}

func TestSafeStoredName(t *testing.T) {
	for _, name := range []string{"", ".", "..", "../escape.exe", `..\escape.exe`, "a/b.exe", "release.part"} {
		if safeStoredName(name) {
			t.Fatalf("不安全 stored_name 被接受: %q", name)
		}
	}
	if !safeStoredName("0123456789abcdef.exe") {
		t.Fatal("合法 stored_name 被拒绝")
	}
}

func TestParseSingleRange(t *testing.T) {
	for _, tc := range []struct {
		name      string
		header    string
		size      int64
		start     int64
		end       int64
		partial   bool
		wantError bool
	}{
		{"无 Range", "", 10, 0, 9, false, false},
		{"闭区间", "bytes=2-5", 10, 2, 5, true, false},
		{"开放尾", "bytes=5-", 10, 5, 9, true, false},
		{"后缀", "bytes=-3", 10, 7, 9, true, false},
		{"后缀超过文件", "bytes=-100", 10, 0, 9, true, false},
		{"尾部裁剪", "bytes=0-99", 10, 0, 9, true, false},
		{"起点越界", "bytes=10-11", 10, 0, 0, false, true},
		{"多段", "bytes=0-1,3-4", 10, 0, 0, false, true},
		{"零后缀", "bytes=-0", 10, 0, 0, false, true},
		{"空文件 Range", "bytes=0-0", 0, 0, 0, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := parseSingleRange(tc.header, tc.size)
			if tc.wantError {
				if err == nil {
					t.Fatalf("应拒绝 Range %q", tc.header)
				}
				return
			}
			if err != nil || got.start != tc.start || got.end != tc.end || got.partial != tc.partial {
				t.Fatalf("Range 解析错误: %+v %v", got, err)
			}
		})
	}
}
