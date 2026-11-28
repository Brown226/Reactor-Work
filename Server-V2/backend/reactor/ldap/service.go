// Package reactorldap 实现 Reactor 的 AD/LDAP 登录与组织同步。
//
// 设计约束：
//   - 只在本地密码校验失败后调用，不改变本地账号登录语义。
//   - 外部账号不写 password_hash；通过 users.auth_source='ldap' 与 login_name 标记。
//   - 同步失败绝不批量停用用户：只有一次完整搜索成功后才对比缺失账号。
package reactorldap

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/config"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/member"
	reactormember "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/member"
	"github.com/go-chi/chi/v5"
	"github.com/go-ldap/ldap/v3"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrInvalidCredentials = errors.New("LDAP 凭据无效")
	ErrLoginRequired      = errors.New("LDAP 登录名不能为空")
)

type Service struct {
	cfg    config.LDAPConfig
	pool   *pgxpool.Pool
	logger *slog.Logger
	now    func() time.Time
}

func New(cfg config.LDAPConfig, pool *pgxpool.Pool) *Service {
	return &Service{
		cfg:    cfg,
		pool:   pool,
		logger: slog.Default().With("module", "reactor.ldap"),
		now:    time.Now,
	}
}

func (s *Service) Enabled() bool { return s.cfg.Enabled() }

// Run 按配置的间隔执行组织同步；首次延迟 30 秒，避免拖慢进程启动。
func (s *Service) Run(ctx context.Context) {
	if !s.Enabled() || s.cfg.SyncInterval <= 0 {
		return
	}
	timer := time.NewTimer(30 * time.Second)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		if err := s.Sync(ctx); err != nil {
			s.logger.WarnContext(ctx, "LDAP 组织同步失败", "error", err)
		}
		timer.Reset(s.cfg.SyncInterval)
	}
}

func normalizeLogin(value string) string {
	value = strings.TrimSpace(value)
	if index := strings.LastIndex(value, `\`); index >= 0 {
		value = value[index+1:]
	}
	return strings.TrimSpace(value)
}

func (s *Service) dial() (*ldap.Conn, error) {
	options := []ldap.DialOpt{ldap.DialWithDialer(&net.Dialer{Timeout: 10 * time.Second})}
	if strings.HasPrefix(strings.ToLower(s.cfg.URL), "ldaps://") {
		options = append(options, ldap.DialWithTLSConfig(&tls.Config{
			MinVersion:         tls.VersionTLS12,
			InsecureSkipVerify: s.cfg.InsecureSkipVerify, // 内网自签证书可显式放开，默认校验证书
		}))
	}
	conn, err := ldap.DialURL(s.cfg.URL, options...)
	if err != nil {
		return nil, err
	}
	conn.SetTimeout(15 * time.Second)
	return conn, nil
}

func (s *Service) bindService(conn *ldap.Conn) error {
	if strings.TrimSpace(s.cfg.BindDN) == "" {
		return nil
	}
	return conn.Bind(s.cfg.BindDN, s.cfg.BindPassword)
}

func (s *Service) loginFilter(login string) string {
	escaped := ldap.EscapeFilter(login)
	parts := []string{
		fmt.Sprintf("(%s=%s)", s.cfg.LoginAttr, escaped),
		fmt.Sprintf("(userPrincipalName=%s)", escaped),
		fmt.Sprintf("(%s=%s)", s.cfg.EmailAttr, escaped),
	}
	userFilter := strings.TrimSpace(s.cfg.UserFilter)
	if userFilter == "" {
		userFilter = "(objectClass=*)"
	}
	return fmt.Sprintf("(&%s(|%s))", userFilter, strings.Join(parts, ""))
}

func (s *Service) searchAttributes() []string {
	attributes := []string{"dn", "cn", "displayName", "userPrincipalName", s.cfg.LoginAttr, s.cfg.EmailAttr}
	seen := make(map[string]struct{}, len(attributes))
	result := make([]string, 0, len(attributes))
	for _, attribute := range attributes {
		if attribute == "" || strings.EqualFold(attribute, "dn") {
			continue
		}
		if _, ok := seen[strings.ToLower(attribute)]; ok {
			continue
		}
		seen[strings.ToLower(attribute)] = struct{}{}
		result = append(result, attribute)
	}
	return result
}

// Authenticate 先以服务账号搜索用户 DN，再以用户 DN + 密码重新 bind。
func (s *Service) Authenticate(ctx context.Context, login, password string) (member.ExternalUser, error) {
	if !s.Enabled() {
		return member.ExternalUser{}, ErrInvalidCredentials
	}
	login = normalizeLogin(login)
	if login == "" || password == "" {
		return member.ExternalUser{}, ErrLoginRequired
	}

	conn, err := s.dial()
	if err != nil {
		return member.ExternalUser{}, fmt.Errorf("连接 LDAP: %w", err)
	}
	defer conn.Close()
	if err := s.bindService(conn); err != nil {
		return member.ExternalUser{}, fmt.Errorf("LDAP 服务账号绑定失败: %w", err)
	}
	request := ldap.NewSearchRequest(
		s.cfg.BaseDN, ldap.ScopeWholeSubtree, ldap.NeverDerefAliases, 2, 10, false,
		s.loginFilter(login), s.searchAttributes(), nil,
	)
	result, err := conn.Search(request)
	if err != nil {
		return member.ExternalUser{}, fmt.Errorf("LDAP 搜索用户失败: %w", err)
	}
	if len(result.Entries) == 0 {
		return member.ExternalUser{}, ErrInvalidCredentials
	}

	entry := result.Entries[0]
	userConn, err := s.dial()
	if err != nil {
		return member.ExternalUser{}, fmt.Errorf("连接 LDAP: %w", err)
	}
	defer userConn.Close()
	if err := userConn.Bind(entry.DN, password); err != nil {
		var ldapErr *ldap.Error
		if errors.As(err, &ldapErr) && ldapErr.ResultCode == ldap.LDAPResultInvalidCredentials {
			return member.ExternalUser{}, ErrInvalidCredentials
		}
		return member.ExternalUser{}, fmt.Errorf("LDAP 用户绑定失败: %w", err)
	}

	name := firstNonEmpty(entry.GetAttributeValue(s.cfg.DisplayAttr), entry.GetAttributeValue("cn"), login)
	email := firstNonEmpty(entry.GetAttributeValue(s.cfg.EmailAttr), entry.GetAttributeValue("userPrincipalName"))
	loginName := firstNonEmpty(entry.GetAttributeValue(s.cfg.LoginAttr), login)
	return member.ExternalUser{LoginName: loginName, Name: name, Email: email}, nil
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

type SyncResult struct {
	Total    int `json:"total"`
	Created  int `json:"created"`
	Updated  int `json:"updated"`
	Disabled int `json:"disabled"`
}

type SyncLog struct {
	ID         int64      `json:"id"`
	Status     string     `json:"status"`
	Total      int        `json:"total"`
	Created    int        `json:"created"`
	Updated    int        `json:"updated"`
	Disabled   int        `json:"disabled"`
	StartedAt  time.Time  `json:"started_at"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
	Message    string     `json:"message,omitempty"`
}

// RegisterAdmin 暴露管理台所需的 LDAP 状态、配置、最近同步日志和手动同步入口。
// 绑定口令永远不返回。
func (s *Service) RegisterAdmin(router chi.Router) {
	router.Get("/ldap/config", func(w http.ResponseWriter, r *http.Request) {
		resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
			"enabled":               s.cfg.Enabled(),
			"url":                   s.cfg.URL,
			"base_dn":               s.cfg.BaseDN,
			"login_attr":            s.cfg.LoginAttr,
			"user_filter":           s.cfg.UserFilter,
			"display_attr":          s.cfg.DisplayAttr,
			"email_attr":            s.cfg.EmailAttr,
			"sync_interval_seconds": int64(s.cfg.SyncInterval / time.Second),
		})
	})
	router.Get("/ldap/status", func(w http.ResponseWriter, r *http.Request) {
		var log SyncLog
		err := s.pool.QueryRow(r.Context(), `
			SELECT id, status, total, created, updated, disabled, started_at, finished_at, message
			FROM ldap_sync_logs ORDER BY id DESC LIMIT 1`).Scan(
			&log.ID, &log.Status, &log.Total, &log.Created, &log.Updated, &log.Disabled,
			&log.StartedAt, &log.FinishedAt, &log.Message)
		if errors.Is(err, pgx.ErrNoRows) {
			resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
				"enabled":               s.cfg.Enabled(),
				"sync_interval_seconds": int64(s.cfg.SyncInterval / time.Second),
				"last_sync":             nil,
			})
			return
		}
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
			"enabled":               s.cfg.Enabled(),
			"sync_interval_seconds": int64(s.cfg.SyncInterval / time.Second),
			"last_sync":             log,
		})
	})
	router.Get("/ldap/logs", func(w http.ResponseWriter, r *http.Request) {
		limit := 20
		if value := r.URL.Query().Get("limit"); value != "" {
			if parsed, err := strconv.Atoi(value); err == nil && parsed > 0 && parsed <= 100 {
				limit = parsed
			}
		}
		rows, err := s.pool.Query(r.Context(), `
			SELECT id, status, total, created, updated, disabled, started_at, finished_at, message
			FROM ldap_sync_logs ORDER BY id DESC LIMIT $1`, limit)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		defer rows.Close()
		logs := make([]SyncLog, 0, limit)
		for rows.Next() {
			var log SyncLog
			if err := rows.Scan(&log.ID, &log.Status, &log.Total, &log.Created, &log.Updated, &log.Disabled,
				&log.StartedAt, &log.FinishedAt, &log.Message); err != nil {
				resource.Fail(r.Context(), w, err)
				return
			}
			logs = append(logs, log)
		}
		if err := rows.Err(); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"logs": logs})
	})
	router.Post("/ldap/sync", func(w http.ResponseWriter, r *http.Request) {
		if !s.cfg.Enabled() {
			resource.Fail(r.Context(), w, &resource.Error{Status: http.StatusBadRequest, Code: "ldap_disabled", Message: "LDAP 未配置"})
			return
		}
		result, err := s.SyncNow(r.Context())
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, result)
	})
}

// Sync 拉取 baseDN 下的用户，按 OU 建立分组树并更新本地账号。
// 只有完整搜索成功后才停用本轮未出现的 LDAP 账号，避免域控故障导致全员停用。
func (s *Service) Sync(ctx context.Context) error {
	_, err := s.SyncNow(ctx)
	return err
}

// SyncNow 执行一次同步并返回计数；管理台手动同步与定时任务共用同一路径。
func (s *Service) SyncNow(ctx context.Context) (SyncResult, error) {
	var result SyncResult
	if !s.Enabled() {
		return result, nil
	}
	startedAt := s.now().UTC()
	var logID int64
	if err := s.pool.QueryRow(ctx, `
		INSERT INTO ldap_sync_logs (started_at, status) VALUES ($1, 'running') RETURNING id`,
		startedAt).Scan(&logID); err != nil {
		return result, fmt.Errorf("写入 LDAP 同步日志: %w", err)
	}
	result, err := s.sync(ctx)
	status := "success"
	message := ""
	if err != nil {
		status = "failed"
		message = err.Error()
	}
	if _, updateErr := s.pool.Exec(ctx, `
		UPDATE ldap_sync_logs SET finished_at = $2, status = $3, total = $4, created = $5, updated = $6, disabled = $7, message = $8
		WHERE id = $1`,
		logID, s.now().UTC(), status, result.Total, result.Created, result.Updated, result.Disabled, message); updateErr != nil {
		s.logger.WarnContext(ctx, "更新 LDAP 同步日志失败", "error", updateErr)
	}
	return result, err
}

func (s *Service) sync(ctx context.Context) (SyncResult, error) {
	var result SyncResult
	conn, err := s.dial()
	if err != nil {
		return result, fmt.Errorf("连接 LDAP: %w", err)
	}
	defer conn.Close()
	if err := s.bindService(conn); err != nil {
		return result, fmt.Errorf("LDAP 服务账号绑定失败: %w", err)
	}
	userFilter := strings.TrimSpace(s.cfg.UserFilter)
	if userFilter == "" {
		userFilter = "(objectClass=*)"
	}
	request := ldap.NewSearchRequest(
		s.cfg.BaseDN, ldap.ScopeWholeSubtree, ldap.NeverDerefAliases, 0, 0, false,
		userFilter, s.searchAttributes(), nil,
	)
	search, err := conn.Search(request)
	if err != nil {
		return result, fmt.Errorf("LDAP 搜索用户失败: %w", err)
	}

	writers, groupWriter, err := reactormember.NewWriters(s.pool)
	if err != nil {
		return result, err
	}
	externalWriter, ok := writers.(member.ExternalUserWriter)
	if !ok {
		return result, errors.New("成员写入实现不支持外部用户")
	}
	actorID, err := s.adminID(ctx)
	if err != nil {
		return result, err
	}

	type groupMembers struct {
		id      string
		members []string
	}
	groups := make(map[string]*groupMembers) // path -> group
	groupIDs := make(map[string]string)      // path -> id
	seen := make(map[string]struct{}, len(search.Entries))
	result.Total = len(search.Entries)
	for _, entry := range search.Entries {
		loginName := firstNonEmpty(entry.GetAttributeValue(s.cfg.LoginAttr), normalizeLogin(entry.DN))
		email := firstNonEmpty(entry.GetAttributeValue(s.cfg.EmailAttr), entry.GetAttributeValue("userPrincipalName"))
		name := firstNonEmpty(entry.GetAttributeValue(s.cfg.DisplayAttr), entry.GetAttributeValue("cn"), loginName)
		if loginName == "" {
			continue
		}
		var existed bool
		if err := s.pool.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM users WHERE lower(login_name) = lower($1) AND deleted_at IS NULL)`,
			loginName).Scan(&existed); err != nil {
			return result, err
		}
		user, err := externalWriter.UpsertExternalUser(ctx, member.ExternalUser{LoginName: loginName, Name: name, Email: email})
		if err != nil {
			return result, fmt.Errorf("同步用户 %s: %w", loginName, err)
		}
		if existed {
			result.Updated++
		} else {
			result.Created++
		}
		seen[strings.ToLower(loginName)] = struct{}{}

		path := ouPath(entry.DN)
		if len(path) == 0 || actorID == "" {
			continue
		}
		tx, err := s.pool.Begin(ctx)
		if err != nil {
			return result, err
		}
		groupID, err := ensureGroupPath(ctx, tx, path, groupIDs)
		if err != nil {
			_ = tx.Rollback(ctx)
			return result, err
		}
		if err := tx.Commit(ctx); err != nil {
			return result, err
		}
		key := strings.Join(path, "/")
		if _, ok := groups[key]; !ok {
			groups[key] = &groupMembers{id: groupID}
		}
		groups[key].members = append(groups[key].members, user.ID)
	}

	// 以本轮搜索结果为准重建每个 OU 的成员；SetMembers 会移除未列出的成员。
	for _, group := range groups {
		tx, err := s.pool.Begin(ctx)
		if err != nil {
			return result, err
		}
		if err := groupWriter.SetMembers(ctx, tx, member.GroupMembers{ActorID: actorID, GroupID: group.id, UserIDs: group.members}); err != nil {
			_ = tx.Rollback(ctx)
			return result, err
		}
		if err := tx.Commit(ctx); err != nil {
			return result, err
		}
	}

	disabled, err := s.disableMissing(ctx, seen)
	if err != nil {
		return result, err
	}
	result.Disabled = disabled
	return result, nil
}

func (s *Service) adminID(ctx context.Context) (string, error) {
	var id string
	err := s.pool.QueryRow(ctx, `
		SELECT id FROM users
		WHERE role = 'admin' AND status = 'active' AND deleted_at IS NULL
		ORDER BY joined_at ASC LIMIT 1`).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return id, err
}

func (s *Service) disableMissing(ctx context.Context, seen map[string]struct{}) (int, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, login_name FROM users
		WHERE auth_source = 'ldap' AND status = 'active' AND deleted_at IS NULL AND login_name IS NOT NULL`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	disabled := 0
	for rows.Next() {
		var id, loginName string
		if err := rows.Scan(&id, &loginName); err != nil {
			return disabled, err
		}
		if _, ok := seen[strings.ToLower(loginName)]; ok {
			continue
		}
		if _, err := s.pool.Exec(ctx, `
			UPDATE users SET status = 'disabled', disabled_at = now(), updated_at = now()
			WHERE id = $1 AND deleted_at IS NULL`, id); err != nil {
			return disabled, err
		}
		disabled++
	}
	return disabled, rows.Err()
}

// ouPath 从 DN 还原 OU 层级（根在前），忽略 CN/DC。
// 例：CN=张三,OU=设计部,OU=河北分公司,OU=cnpe,DC=cnpe,DC=cc
// → ["cnpe", "河北分公司", "设计部"]
func ouPath(dn string) []string {
	parsed, err := ldap.ParseDN(dn)
	if err != nil {
		return nil
	}
	// DN 的 RDN 从叶子到根排列，逆序后得到根到叶子的 OU 路径。
	var reversed []string
	for _, rdn := range parsed.RDNs {
		for _, attribute := range rdn.Attributes {
			if strings.EqualFold(attribute.Type, "OU") && strings.TrimSpace(attribute.Value) != "" {
				reversed = append(reversed, strings.TrimSpace(attribute.Value))
			}
		}
	}
	path := make([]string, 0, len(reversed))
	for i := len(reversed) - 1; i >= 0; i-- {
		path = append(path, reversed[i])
	}
	return path
}

func ensureGroupPath(ctx context.Context, tx pgx.Tx, path []string, cache map[string]string) (string, error) {
	var parentID *string
	currentPath := make([]string, 0, len(path))
	var groupID string
	for _, name := range path {
		currentPath = append(currentPath, name)
		key := strings.Join(currentPath, "/")
		if cached, ok := cache[key]; ok {
			groupID = cached
			parentID = &groupID
			continue
		}
		var id string
		err := tx.QueryRow(ctx, `
			SELECT id FROM groups
			WHERE deleted_at IS NULL AND lower(name) = lower($1)
				AND parent_id IS NOT DISTINCT FROM $2
			LIMIT 1`, name, parentID).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			err = tx.QueryRow(ctx, `
				INSERT INTO groups (name, parent_id) VALUES ($1, $2) RETURNING id`,
				name, parentID).Scan(&id)
		}
		if err != nil {
			return "", err
		}
		cache[key] = id
		groupID = id
		parentID = &groupID
	}
	return groupID, nil
}
