package reactoranalytics

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/secret"
	"github.com/go-chi/chi/v5"
)

var errDatabaseUnavailable = &resource.Error{
	Status:  http.StatusInternalServerError,
	Code:    "database_unavailable",
	Message: "数据库不可用",
}

func (s *Service) ready(w http.ResponseWriter, r *http.Request) bool {
	if s.pool == nil {
		resource.Fail(r.Context(), w, errDatabaseUnavailable)
		return false
	}
	return true
}

func currentUserID(r *http.Request) string {
	if user, ok := identity.UserFromContext(r.Context()); ok {
		return user.ID
	}
	return ""
}

func (s *Service) listDataSources(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	items, err := s.queryDataSources(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items})
}

func (s *Service) createDataSource(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	var input dataSourceInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if err := input.normalize(); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	password, err := secret.Seal(input.Password)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	item, err := s.insertDataSource(r.Context(), input, password, currentUserID(r))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, item)
}

func (s *Service) getDataSource(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	item, err := s.loadDataSource(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, item)
}

func (s *Service) updateDataSource(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	id := chi.URLParam(r, "id")
	existing, err := s.loadDataSource(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	currentSecret, err := s.getDataSourceSecret(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input dataSourceInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	input.applyDefaults(existing)
	if err := input.normalize(); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	password := currentSecret
	if input.Password != "" {
		password, err = secret.Seal(input.Password)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
	}
	item, err := s.saveDataSource(r.Context(), id, input, password)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, item)
}

func (s *Service) deleteDataSource(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	if err := s.removeDataSource(r.Context(), chi.URLParam(r, "id")); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) testDataSource(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	id := chi.URLParam(r, "id")
	item, err := s.loadDataSource(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	password, err := s.openPassword(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	checked := testDataSourceConnection(r.Context(), item, password)
	message := ""
	if checked != nil {
		message = truncate(checked.Error(), 500)
	}
	if err := s.markDataSourceChecked(r.Context(), id, message); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if checked != nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "connection_failed", Message: "连接失败：" + message,
		})
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Service) dataSourceSchema(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	id := chi.URLParam(r, "id")
	item, err := s.loadDataSource(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	password, err := s.openPassword(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	schema := strings.TrimSpace(r.URL.Query().Get("schema"))
	if schema == "" {
		if dataSourceKind(item) == kindMySQL {
			schema = item.Database
		} else {
			schema = "public"
		}
	}
	tables, err := loadSchema(r.Context(), item, password, schema)
	if err != nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadGateway, Code: "schema_failed", Message: "读取表结构失败：" + truncate(err.Error(), 300),
		})
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"schema": schema, "items": tables})
}

func (s *Service) runQuery(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	var input queryInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if strings.TrimSpace(input.DataSourceID) == "" {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_data_source", "请选择数据源"))
		return
	}
	sqlText, err := validateSelect(input.SQL)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	item, err := s.loadDataSource(r.Context(), input.DataSourceID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	password, err := s.openPassword(r.Context(), input.DataSourceID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}

	started := time.Now()
	result, runErr := s.executeQuery(r.Context(), item, password, sqlText, nil)
	elapsed := int(time.Since(started).Milliseconds())
	status, errorText := "ok", ""
	if runErr != nil {
		status, errorText = "failed", truncate(runErr.Error(), 1000)
	}
	queryID, err := s.insertQuery(r.Context(), item.ID, "", currentUserID(r), strings.TrimSpace(input.Question),
		nil, sqlText, status, errorText, len(result.Rows), elapsed)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if runErr != nil {
		var appErr *resource.Error
		if errors.As(runErr, &appErr) && appErr.Code == "query_busy" {
			resource.Fail(r.Context(), w, appErr)
			return
		}
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadRequest, Code: "query_failed", Message: "查询失败：" + errorText,
		})
		return
	}
	if err := s.insertQueryResult(r.Context(), queryID, result); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"queryId":   queryID,
		"columns":   result.Columns,
		"rows":      result.Rows,
		"truncated": result.Truncated,
		"elapsedMs": elapsed,
	})
}

// queryAccessError 限制查询快照只对执行者本人和平台管理员开放。
// 行列策略在执行时按提问人应用并固化进快照；若拿到 admin:analytics:read 的非管理员
// 能按 query_id 任意读取/导出他人快照，就会绕过其列级 hidden/null 限制。
func queryAccessError(r *http.Request, record QueryRecord) error {
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		return &resource.Error{Status: http.StatusForbidden, Code: "query_forbidden", Message: "缺少当前用户身份"}
	}
	if user.Role == "admin" || (user.ID != "" && user.ID == record.UserID) {
		return nil
	}
	return &resource.Error{Status: http.StatusForbidden, Code: "query_forbidden", Message: "无权访问这条查询记录"}
}

func (s *Service) getQuery(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	record, err := s.loadQuery(r.Context(), chi.URLParam(r, "id"))
	if err == nil {
		err = queryAccessError(r, record)
	}
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, record)
}

func (s *Service) openPassword(ctx context.Context, id string) (string, error) {
	value, err := s.getDataSourceSecret(ctx, id)
	if err != nil {
		return "", err
	}
	return secret.Open(value)
}

func (in *dataSourceInput) normalize() error {
	in.Name = strings.TrimSpace(in.Name)
	in.Kind = strings.TrimSpace(in.Kind)
	in.Host = strings.TrimSpace(in.Host)
	in.Database = strings.TrimSpace(in.Database)
	in.Username = strings.TrimSpace(in.Username)
	in.SSLMode = strings.TrimSpace(in.SSLMode)
	in.Status = strings.TrimSpace(in.Status)
	kind, err := normalizeDataSourceKind(in.Kind)
	if err != nil {
		return err
	}
	in.Kind = kind
	switch {
	case in.Name == "":
		return resource.InvalidCode("invalid_name", "名称不能为空")
	case in.Host == "":
		return resource.InvalidCode("invalid_host", "主机不能为空")
	case in.Database == "":
		return resource.InvalidCode("invalid_database", "数据库名不能为空")
	case in.Username == "":
		return resource.InvalidCode("invalid_username", "用户名不能为空")
	}
	if in.Port == 0 {
		if in.Kind == kindMySQL {
			in.Port = 3306
		} else {
			in.Port = 5432
		}
	}
	if in.Port < 1 || in.Port > 65535 {
		return resource.InvalidCode("invalid_port", "端口必须在 1-65535 之间")
	}
	if in.SSLMode == "" {
		in.SSLMode = "disable"
	}
	switch in.SSLMode {
	case "disable", "require", "verify-ca", "verify-full":
	default:
		return resource.InvalidCode("invalid_ssl_mode", "sslmode 只能是 disable、require、verify-ca、verify-full")
	}
	if in.Status == "" {
		in.Status = "active"
	}
	if in.Status != "active" && in.Status != "disabled" {
		return resource.InvalidCode("invalid_status", "状态只能是 active 或 disabled")
	}
	return nil
}

// applyDefaults 让 PATCH 可以只传要改的字段；密码单独处理，空值表示不修改。
func (in *dataSourceInput) applyDefaults(existing DataSource) {
	if in.Name == "" {
		in.Name = existing.Name
	}
	if in.Kind == "" {
		in.Kind = existing.Kind
	}
	if in.Host == "" {
		in.Host = existing.Host
	}
	if in.Port == 0 {
		in.Port = existing.Port
	}
	if in.Database == "" {
		in.Database = existing.Database
	}
	if in.Username == "" {
		in.Username = existing.Username
	}
	if in.SSLMode == "" {
		in.SSLMode = existing.SSLMode
	}
	if in.Status == "" {
		in.Status = existing.Status
	}
}

func truncate(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	return value[:limit]
}
