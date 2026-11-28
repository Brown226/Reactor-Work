package reactorupdates

import (
	"context"
	"crypto/rand"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

var artifactSuffixes = []string{
	".pkg.tar.zst",
	".appimage",
	".pacman",
	".exe",
	".msi",
	".zip",
	".dmg",
	".pkg",
	".deb",
	".rpm",
}

type artifactError struct {
	status  int
	code    string
	message string
	cause   error
}

func (e *artifactError) Error() string {
	if e.cause != nil {
		return e.message + ": " + e.cause.Error()
	}
	return e.message
}

func (e *artifactError) Unwrap() error { return e.cause }

func artifactFailure(status int, code, message string, cause error) error {
	return &artifactError{status: status, code: code, message: message, cause: cause}
}

type savedArtifact struct {
	FileName     string
	StoredName   string
	SizeBytes    int64
	SHA512Base64 string
	ContentType  string
}

func normalizeUploadFileName(raw string) (string, string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", "", badRequest("file_name_required", "缺少 X-File-Name 头（原始文件名）")
	}
	value = strings.ReplaceAll(value, `\`, "/")
	name := path.Base(value)
	if name == "" || name == "." || name == "/" {
		return "", "", badRequest("invalid_file_name", "X-File-Name 非法")
	}
	if len(name) > 255 || !utf8.ValidString(name) {
		return "", "", badRequest("invalid_file_name", "X-File-Name 过长或编码非法")
	}
	for _, char := range name {
		if char < 0x20 || char == 0x7f {
			return "", "", badRequest("invalid_file_name", "X-File-Name 不能包含控制字符")
		}
	}
	suffix, ok := resolveArtifactSuffix(name)
	if !ok {
		return "", "", badRequest("unsupported_artifact", "不支持的产物类型，需为 "+strings.Join(artifactSuffixes, " / "))
	}
	return name, suffix, nil
}

func resolveArtifactSuffix(fileName string) (string, bool) {
	lower := strings.ToLower(fileName)
	for _, suffix := range artifactSuffixes {
		if strings.HasSuffix(lower, suffix) {
			return suffix, true
		}
	}
	return "", false
}

func normalizeUploadContentType(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "application/octet-stream", nil
	}
	mediaType, _, err := mime.ParseMediaType(value)
	if err != nil || mediaType == "" {
		return "", badRequest("invalid_content_type", "Content-Type 非法")
	}
	mediaType = strings.ToLower(strings.TrimSpace(mediaType))
	if len(mediaType) > 200 {
		return "", badRequest("invalid_content_type", "Content-Type 过长")
	}
	return mediaType, nil
}

func (s *Service) saveArtifact(ctx context.Context, reader io.Reader, filename, suffix, contentType string) (savedArtifact, error) {
	limit := s.maxArtifactBytes
	if limit <= 0 {
		limit = defaultMaxArtifactLen
	}
	if reader == nil {
		return savedArtifact{}, artifactFailure(http.StatusBadRequest, "artifact_required", "缺少产物内容", nil)
	}
	if err := os.MkdirAll(s.fileDir, 0o750); err != nil {
		return savedArtifact{}, artifactFailure(http.StatusInternalServerError, "artifact_storage_failed", "创建产物目录失败", err)
	}
	storedName, err := randomStoredName(suffix)
	if err != nil {
		return savedArtifact{}, artifactFailure(http.StatusInternalServerError, "artifact_storage_failed", "生成产物文件名失败", err)
	}
	finalPath := filepath.Join(s.fileDir, storedName)
	partPath := finalPath + ".part"
	file, err := os.OpenFile(partPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o640)
	if err != nil {
		return savedArtifact{}, artifactFailure(http.StatusInternalServerError, "artifact_storage_failed", "创建产物临时文件失败", err)
	}
	fileClosed := false
	committed := false
	defer func() {
		if !fileClosed {
			_ = file.Close()
		}
		if !committed {
			_ = os.Remove(partPath)
		}
	}()

	hasher := sha512.New()
	written, copyErr := io.Copy(
		io.MultiWriter(file, hasher),
		io.LimitReader(contextReader{ctx: ctx, reader: reader}, limit+1),
	)
	if closeErr := file.Close(); closeErr != nil {
		fileClosed = true
		return savedArtifact{}, artifactFailure(http.StatusInternalServerError, "artifact_storage_failed", "写入产物失败", closeErr)
	}
	fileClosed = true
	if copyErr != nil {
		return savedArtifact{}, artifactFailure(http.StatusInternalServerError, "artifact_upload_failed", "产物上传失败", copyErr)
	}
	if written == 0 {
		return savedArtifact{}, artifactFailure(http.StatusBadRequest, "artifact_empty", "产物为空文件", nil)
	}
	if written > limit {
		return savedArtifact{}, artifactFailure(
			http.StatusBadRequest,
			"artifact_too_large",
			fmt.Sprintf("产物超过上限（%d 字节）", limit),
			nil,
		)
	}
	if err := os.Rename(partPath, finalPath); err != nil {
		return savedArtifact{}, artifactFailure(http.StatusInternalServerError, "artifact_storage_failed", "保存产物失败", err)
	}
	committed = true
	return savedArtifact{
		FileName:     filename,
		StoredName:   storedName,
		SizeBytes:    written,
		SHA512Base64: base64.StdEncoding.EncodeToString(hasher.Sum(nil)),
		ContentType:  contentType,
	}, nil
}

func randomStoredName(suffix string) (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]) + suffix, nil
}

type contextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r contextReader) Read(buffer []byte) (int, error) {
	select {
	case <-r.ctx.Done():
		return 0, r.ctx.Err()
	default:
	}
	return r.reader.Read(buffer)
}

func safeStoredName(name string) bool {
	if name == "" || name == "." || name == ".." {
		return false
	}
	if strings.ContainsAny(name, `/\`) || strings.ContainsRune(name, '\x00') {
		return false
	}
	if strings.HasSuffix(strings.ToLower(name), ".part") {
		return false
	}
	return filepath.Base(name) == name
}

func (s *Service) artifactPath(storedName string) (string, error) {
	if !safeStoredName(storedName) {
		return "", errArtifactNotFound
	}
	return filepath.Join(s.fileDir, storedName), nil
}

func (s *Service) deleteArtifactFile(storedName string) error {
	if strings.TrimSpace(storedName) == "" {
		return nil
	}
	target, err := s.artifactPath(storedName)
	if err != nil {
		return err
	}
	if err := os.Remove(target); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
