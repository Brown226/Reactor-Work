package reactorresourcepack

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

const storedNameSuffix = ".zip"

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

func normalizePackFileName(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", badRequest("file_name_required", "缺少 X-File-Name 头（原始文件名）")
	}
	value = strings.ReplaceAll(value, `\`, "/")
	name := path.Base(value)
	if name == "" || name == "." || name == "/" {
		return "", badRequest("invalid_file_name", "X-File-Name 非法")
	}
	if len(name) > 255 || !utf8.ValidString(name) {
		return "", badRequest("invalid_file_name", "X-File-Name 过长或编码非法")
	}
	if hasControlChar(name) {
		return "", badRequest("invalid_file_name", "X-File-Name 不能包含控制字符")
	}
	return name, nil
}

func (s *Service) saveArtifact(ctx context.Context, reader io.Reader, fileName string) (packArtifact, error) {
	limit := s.maxArtifactBytes
	if limit <= 0 {
		limit = defaultMaxArtifact
	}
	if reader == nil {
		return packArtifact{}, artifactFailure(http.StatusBadRequest, "artifact_required", "缺少产物内容", nil)
	}
	if err := os.MkdirAll(s.fileDir, 0o750); err != nil {
		return packArtifact{}, artifactFailure(http.StatusInternalServerError, "artifact_storage_failed", "创建产物目录失败", err)
	}
	storedName, err := randomStoredName()
	if err != nil {
		return packArtifact{}, artifactFailure(http.StatusInternalServerError, "artifact_storage_failed", "生成产物文件名失败", err)
	}
	finalPath := filepath.Join(s.fileDir, storedName)
	partPath := finalPath + ".part"
	file, err := os.OpenFile(partPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o640)
	if err != nil {
		return packArtifact{}, artifactFailure(http.StatusInternalServerError, "artifact_storage_failed", "创建产物临时文件失败", err)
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

	hasher := sha256.New()
	written, copyErr := io.Copy(
		io.MultiWriter(file, hasher),
		io.LimitReader(contextReader{ctx: ctx, reader: reader}, limit+1),
	)
	if closeErr := file.Close(); closeErr != nil {
		fileClosed = true
		return packArtifact{}, artifactFailure(http.StatusInternalServerError, "artifact_storage_failed", "写入产物失败", closeErr)
	}
	fileClosed = true
	if copyErr != nil {
		return packArtifact{}, artifactFailure(http.StatusInternalServerError, "artifact_upload_failed", "产物上传失败", copyErr)
	}
	if written == 0 {
		return packArtifact{}, artifactFailure(http.StatusBadRequest, "artifact_empty", "产物为空文件", nil)
	}
	if written > limit {
		return packArtifact{}, artifactFailure(
			http.StatusBadRequest,
			"artifact_too_large",
			fmt.Sprintf("产物超过上限（%d 字节）", limit),
			nil,
		)
	}
	if err := os.Rename(partPath, finalPath); err != nil {
		return packArtifact{}, artifactFailure(http.StatusInternalServerError, "artifact_storage_failed", "保存产物失败", err)
	}
	committed = true
	return packArtifact{
		FileName:   fileName,
		StoredName: storedName,
		SizeBytes:  written,
		SHA256Hex:  hex.EncodeToString(hasher.Sum(nil)),
	}, nil
}

func randomStoredName() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]) + storedNameSuffix, nil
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
		return "", errPackFileMissing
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
