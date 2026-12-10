package reactorresourcepack

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSaveArtifactStreamsAndHashes(t *testing.T) {
	dir := t.TempDir()
	service := New().WithStorageDir(dir).WithMaxArtifactBytes(1024)
	fileName, err := normalizePackFileName(`..\upside\LibreOffice-24.8.zip`)
	if err != nil {
		t.Fatal(err)
	}
	if fileName != "LibreOffice-24.8.zip" {
		t.Fatalf("文件名应只保留 basename: %q", fileName)
	}
	body := []byte("resource-pack-bytes")
	saved, err := service.saveArtifact(t.Context(), strings.NewReader(string(body)), fileName)
	if err != nil {
		t.Fatal(err)
	}
	if saved.FileName != fileName || saved.SizeBytes != int64(len(body)) {
		t.Fatalf("产物元数据错误: %+v", saved)
	}
	if !strings.HasSuffix(saved.StoredName, storedNameSuffix) || !safeStoredName(saved.StoredName) {
		t.Fatalf("stored_name 应为安全随机名: %q", saved.StoredName)
	}
	wantHash := sha256.Sum256(body)
	if saved.SHA256Hex != hex.EncodeToString(wantHash[:]) {
		t.Fatalf("sha256 不是文件内容的十六进制摘要: %s", saved.SHA256Hex)
	}
	written, err := os.ReadFile(filepath.Join(dir, saved.StoredName))
	if err != nil {
		t.Fatal(err)
	}
	if string(written) != string(body) {
		t.Fatalf("写入内容不一致: %q", written)
	}
	if parts, _ := filepath.Glob(filepath.Join(dir, "*.part")); len(parts) != 0 {
		t.Fatalf("完成后不应残留 .part: %v", parts)
	}
}

func TestSaveArtifactRemovesPartialFileOnLimit(t *testing.T) {
	dir := t.TempDir()
	service := New().WithStorageDir(dir).WithMaxArtifactBytes(4)
	_, err := service.saveArtifact(context.Background(), strings.NewReader("12345"), "pack.zip")
	var artifactErr *artifactError
	if !errors.As(err, &artifactErr) || artifactErr.status != 400 || artifactErr.code != "artifact_too_large" {
		t.Fatalf("超限应返回 artifact_too_large: %v", err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("超限上传不应留下可用产物或 .part: %v", entries)
	}
}

func TestSaveArtifactRejectsEmptyBody(t *testing.T) {
	dir := t.TempDir()
	service := New().WithStorageDir(dir)
	_, err := service.saveArtifact(t.Context(), strings.NewReader(""), "pack.zip")
	var artifactErr *artifactError
	if !errors.As(err, &artifactErr) || artifactErr.code != "artifact_empty" {
		t.Fatalf("空文件应返回 artifact_empty: %v", err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("空文件不应留下产物: %v", entries)
	}
}

func TestNormalizePackFileName(t *testing.T) {
	for _, tc := range []struct {
		name      string
		input     string
		want      string
		wantError bool
	}{
		{"普通文件名", "LibreOffice-24.8.zip", "LibreOffice-24.8.zip", false},
		{"路径只保留文件名", `..\upside\pandoc.zip`, "pandoc.zip", false},
		{"空名称", " ", "", true},
		{"含控制字符", "pack\x01.zip", "", true},
		{"超长名称", strings.Repeat("a", 256) + ".zip", "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := normalizePackFileName(tc.input)
			if tc.wantError {
				if err == nil {
					t.Fatalf("应拒绝文件名 %q", tc.input)
				}
				return
			}
			if err != nil || got != tc.want {
				t.Fatalf("文件名归一化错误: got=%q err=%v", got, err)
			}
		})
	}
}

func TestSafeStoredName(t *testing.T) {
	for _, name := range []string{"", ".", "..", "../escape.zip", `..\escape.zip`, "a/b.zip", "pack.part"} {
		if safeStoredName(name) {
			t.Fatalf("不安全 stored_name 被接受: %q", name)
		}
	}
	if !safeStoredName("0123456789abcdef.zip") {
		t.Fatal("合法 stored_name 被拒绝")
	}
}
