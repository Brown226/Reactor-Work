package reactorfeedbackthread

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"hash"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	_ "golang.org/x/image/webp"
)

const (
	feedbackFileDirEnv         = "REACTOR_FEEDBACK_FILE_DIR"
	feedbackMaxBytesEnv        = "REACTOR_FEEDBACK_MAX_BYTES"
	legacyAttachmentPrefix     = "legacy-file:"
	defaultCompatAttachmentMax = int64(100 << 20)
)

var errCompatAttachmentTooLarge = errors.New("附件超过大小上限")

type compatibleAttachmentSuffix struct {
	mime   string
	format string
}

var imageAttachmentSuffixes = map[string]compatibleAttachmentSuffix{
	".png":  {mime: "image/png", format: "png"},
	".jpg":  {mime: "image/jpeg", format: "jpeg"},
	".jpeg": {mime: "image/jpeg", format: "jpeg"},
	".webp": {mime: "image/webp", format: "webp"},
	".gif":  {mime: "image/gif", format: "gif"},
}

var nonImageAttachmentSuffixes = map[string]string{
	".txt":  "text/plain",
	".log":  "text/plain",
	".json": "application/json",
	".md":   "text/markdown",
	".csv":  "text/csv",
	".zip":  "application/zip",
	".gz":   "application/gzip",
	".pdf":  "application/pdf",
}

func (s *Service) legacyUploadAttachment(w http.ResponseWriter, r *http.Request) {
	if s.pool == nil {
		compatError(w, r, http.StatusServiceUnavailable, "feedback_unavailable", "反馈服务暂不可用")
		return
	}
	if s.storage == nil {
		compatError(w, r, http.StatusNotImplemented, "feedback_attachment_storage_unavailable",
			"附件对象存储未配置，无法保存日志/图片/其他附件")
		return
	}
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	ticket, found, err := s.compatFindTicket(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !found {
		resource.Fail(r.Context(), w, resource.NotFound)
		return
	}
	kind := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("kind")))
	if kind == "" {
		kind = "other"
	}
	if !validLegacyKind(kind) {
		compatError(w, r, http.StatusBadRequest, "invalid_attachment_kind", "kind 需为 log / image / other 之一")
		return
	}
	fileName, suffix, mimeType, format, err := sanitizeCompatAttachmentName(r.Header.Get("x-file-name"), kind)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	messageID := strings.TrimSpace(r.URL.Query().Get("message_id"))
	if messageID != "" {
		exists, err := s.compatMessageExists(r.Context(), ticket.ID, messageID)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if !exists {
			compatError(w, r, http.StatusNotFound, "message_not_found", "消息不存在，附件无处挂靠")
			return
		}
	}

	limit := compatAttachmentLimit(kind)
	temp, err := os.CreateTemp("", "reactor-feedback-upload-*")
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	tempPath := temp.Name()
	defer func() {
		_ = temp.Close()
		_ = os.Remove(tempPath)
	}()
	hasher := sha256.New()
	writer := &compatUploadWriter{file: temp, hash: hasher, limit: limit}
	r.Body = http.MaxBytesReader(w, r.Body, limit+1)
	_, copyErr := io.Copy(writer, r.Body)
	if copyErr != nil {
		if errors.Is(copyErr, errCompatAttachmentTooLarge) || writer.written > limit {
			compatError(w, r, http.StatusRequestEntityTooLarge, "attachment_too_large",
				"附件超过上限（"+strconv.FormatInt(limit>>20, 10)+" MiB）")
			return
		}
		compatError(w, r, http.StatusBadRequest, "attachment_upload_failed", "附件读取失败")
		return
	}
	if writer.written <= 0 {
		compatError(w, r, http.StatusBadRequest, "empty_attachment", "附件为空")
		return
	}
	width, height := 0, 0
	if kind == "image" {
		width, height, err = validateCompatImage(temp, format)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
	}
	digest := hex.EncodeToString(hasher.Sum(nil))
	attachmentID := resource.ID()
	objectKey := "feedback/" + ticket.ID + "/" + attachmentID + suffix
	if _, err := s.pool.Exec(r.Context(), `
		INSERT INTO feedback_attachments (
			id, feedback_id, object_key, mime_type, byte_size, width, height,
			sha256, state, kind, file_name, message_id
		) VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, $8, 'pending', $9, $10, NULLIF($11, ''))`,
		attachmentID, ticket.ID, objectKey, mimeType, writer.written, width, height,
		digest, kind, fileName, messageID,
	); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if err := s.putCompatObject(r.Context(), objectKey, temp, writer.written, mimeType); err != nil {
		_, _ = s.pool.Exec(r.Context(), `UPDATE feedback_attachments SET state = 'failed' WHERE id = $1`, attachmentID)
		_ = s.storage.Delete(r.Context(), objectKey)
		resource.Fail(r.Context(), w, storageFailure())
		return
	}
	if _, err := s.pool.Exec(r.Context(), `UPDATE feedback_attachments SET state = 'ready' WHERE id = $1`, attachmentID); err != nil {
		_, _ = s.pool.Exec(r.Context(), `UPDATE feedback_attachments SET state = 'failed' WHERE id = $1`, attachmentID)
		_ = s.storage.Delete(r.Context(), objectKey)
		resource.Fail(r.Context(), w, err)
		return
	}
	if _, err := s.pool.Exec(r.Context(), `
		UPDATE feedbacks
		SET unread = true, last_user_activity_at = now(), updated_at = now()
		WHERE id::text = $1`, ticket.ID); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if err := s.insertEvent(r.Context(), ticket.ID, "user_replied",
		"用户上传了附件（"+kind+"）："+fileName, nil,
		map[string]any{"attachment_id": attachmentID, "kind": kind, "size": writer.written}); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, map[string]any{
		"attachment_id": attachmentID,
		"ticket_id":     ticket.ID,
		"file_name":     fileName,
		"kind":          kind,
		"size":          writer.written,
		"sha256":        digest,
		"created_at":    formatCompatTime(s.now()),
	})
}

type compatUploadWriter struct {
	file    *os.File
	hash    hash.Hash
	limit   int64
	written int64
}

func (w *compatUploadWriter) Write(p []byte) (int, error) {
	if w.written+int64(len(p)) > w.limit {
		return 0, errCompatAttachmentTooLarge
	}
	written, err := w.file.Write(p)
	if written > 0 {
		_, _ = w.hash.Write(p[:written])
		w.written += int64(written)
	}
	return written, err
}

func validateCompatImage(file *os.File, expectedFormat string) (int, int, error) {
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return 0, 0, err
	}
	config, format, err := image.DecodeConfig(file)
	if err != nil || config.Width <= 0 || config.Height <= 0 ||
		int64(config.Width)*int64(config.Height) > compatMaxImagePixels {
		return 0, 0, resource.Invalid("图片格式、尺寸或像素数无效")
	}
	if format != expectedFormat {
		return 0, 0, resource.Invalid("图片内容与文件后缀不一致")
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return 0, 0, err
	}
	decoded, decodedFormat, err := image.Decode(file)
	if err != nil || decodedFormat != expectedFormat ||
		decoded.Bounds().Dx() != config.Width || decoded.Bounds().Dy() != config.Height {
		return 0, 0, resource.Invalid("图片内容无效")
	}
	return config.Width, config.Height, nil
}

func sanitizeCompatAttachmentName(raw, kind string) (string, string, string, string, error) {
	name := strings.TrimSpace(raw)
	if name != "" {
		if decoded, err := url.PathUnescape(name); err == nil {
			name = decoded
		}
	}
	name = strings.ReplaceAll(name, "\\", "/")
	name = strings.TrimSpace(path.Base(name))
	if name == "" || name == "." || name == ".." {
		return "", "", "", "", resource.Invalid("缺少有效的附件文件名（x-file-name）")
	}
	runes := []rune(name)
	if len(runes) > 200 {
		name = string(runes[:200])
	}
	suffix := strings.ToLower(filepath.Ext(name))
	switch kind {
	case "image":
		value, ok := imageAttachmentSuffixes[suffix]
		if !ok {
			return "", "", "", "", resource.Invalid("图片附件仅支持 png/jpg/jpeg/webp/gif")
		}
		return name, suffix, value.mime, value.format, nil
	case "log", "other":
		value, ok := nonImageAttachmentSuffixes[suffix]
		if !ok {
			return "", "", "", "", resource.Invalid("日志/其他附件仅支持 txt/log/json/md/csv/zip/gz/pdf")
		}
		return name, suffix, value, "", nil
	default:
		return "", "", "", "", resource.Invalid("附件 kind 无效")
	}
}

func compatAttachmentLimit(kind string) int64 {
	if kind == "image" {
		return compatMaxImageBytes
	}
	limit := defaultCompatAttachmentMax
	if raw := strings.TrimSpace(os.Getenv(feedbackMaxBytesEnv)); raw != "" {
		if parsed, err := strconv.ParseInt(raw, 10, 64); err == nil && parsed > 0 {
			limit = parsed
		}
	}
	return limit
}

func (s *Service) compatMessageExists(ctx context.Context, feedbackID, messageID string) (bool, error) {
	var exists bool
	if err := s.pool.QueryRow(ctx, `
		SELECT EXISTS(
			SELECT 1 FROM feedback_messages
			WHERE feedback_id::text = $1 AND id::text = $2
		) OR EXISTS(
			SELECT 1 FROM feedback_compat_messages
			WHERE feedback_id::text = $1 AND (id::text = $2 OR legacy_message_id = $2)
		)`, feedbackID, messageID).Scan(&exists); err != nil {
		return false, err
	}
	return exists, nil
}

func (s *Service) putCompatObject(ctx context.Context, key string, file *os.File, size int64, mimeType string) error {
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return err
	}
	if writer, ok := s.storage.(interface {
		PutReader(context.Context, string, io.ReadSeeker, int64, string) error
	}); ok {
		return writer.PutReader(ctx, key, file, size, mimeType)
	}
	data, err := io.ReadAll(io.LimitReader(file, size+1))
	if err != nil {
		return err
	}
	if int64(len(data)) != size {
		return errors.New("附件读取长度不一致")
	}
	return s.storage.Put(ctx, key, data, mimeType)
}

func (s *Service) legacyDownloadAttachment(w http.ResponseWriter, r *http.Request) {
	s.serveCompatAttachment(w, r, chi.URLParam(r, "id"), chi.URLParam(r, "aid"))
}

func (s *Service) serveCompatAttachment(w http.ResponseWriter, r *http.Request, feedbackID, attachmentID string) {
	if s.pool == nil {
		compatError(w, r, http.StatusServiceUnavailable, "feedback_unavailable", "反馈服务暂不可用")
		return
	}
	attachment, found, err := s.compatFindAttachment(r.Context(), feedbackID, attachmentID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !found {
		resource.Fail(r.Context(), w, resource.NotFound)
		return
	}
	var body io.ReadCloser
	size := attachment.ByteSize
	if strings.HasPrefix(attachment.ObjectKey, legacyAttachmentPrefix) {
		body, size, err = openLegacyAttachment(attachment.ObjectKey)
	} else {
		if s.storage == nil {
			compatError(w, r, http.StatusNotImplemented, "feedback_attachment_storage_unavailable",
				"附件对象存储未配置，无法读取附件")
			return
		}
		body, err = s.storage.Get(r.Context(), attachment.ObjectKey)
	}
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			compatError(w, r, http.StatusNotFound, "attachment_not_found", "附件文件已不存在")
			return
		}
		resource.Fail(r.Context(), w, storageFailure())
		return
	}
	defer func() { _ = body.Close() }()
	contentType := "application/octet-stream"
	if parsed, _, parseErr := mime.ParseMediaType(attachment.MIMEType); parseErr == nil && parsed != "" {
		contentType = parsed
	}
	fileName := strings.TrimSpace(attachment.FileName)
	if fileName == "" {
		fileName = "feedback-attachment" + filepath.Ext(attachment.ObjectKey)
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(fileName))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Checksum-Sha256", attachment.SHA256)
	w.Header().Set("Cache-Control", "private, no-store")
	if _, err := io.Copy(w, body); err != nil && r.Context().Err() == nil {
		return
	}
}

func openLegacyAttachment(objectKey string) (io.ReadCloser, int64, error) {
	stored := strings.TrimPrefix(objectKey, legacyAttachmentPrefix)
	stored = strings.ReplaceAll(stored, "\\", "/")
	stored = path.Base(strings.TrimSpace(stored))
	if stored == "" || stored == "." || stored == ".." {
		return nil, 0, os.ErrNotExist
	}
	dir := strings.TrimSpace(os.Getenv(feedbackFileDirEnv))
	if dir == "" {
		cwd, err := os.Getwd()
		if err != nil {
			return nil, 0, err
		}
		dir = filepath.Join(cwd, "data", "feedback")
	}
	dir = filepath.Clean(dir)
	fullPath := filepath.Join(dir, stored)
	if fullPath != dir && !strings.HasPrefix(fullPath, dir+string(os.PathSeparator)) {
		return nil, 0, os.ErrNotExist
	}
	file, err := os.Open(fullPath)
	if err != nil {
		return nil, 0, err
	}
	info, err := file.Stat()
	if err != nil || info.IsDir() || info.Size() <= 0 {
		_ = file.Close()
		return nil, 0, os.ErrNotExist
	}
	return file, info.Size(), nil
}

func storageFailure() error {
	return &resource.Error{Status: http.StatusInternalServerError, Code: "feedback_storage_failed", Message: "反馈附件存储操作失败"}
}
