package config

import (
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const defaultLogLevel = slog.LevelWarn

type HTTP struct {
	Addr            string
	PprofAddr       string
	ShutdownTimeout time.Duration
}

type Database struct {
	URL string
}

type Role string

const (
	RoleControl Role = "control"
	RoleProxy   Role = "proxy"
)

// LDAPConfig 是 Reactor AD/LDAP 登录与组织同步的配置。
// 全部来自环境变量，避免把域控口令写入管理台设置或数据库。
type LDAPConfig struct {
	URL                string
	BaseDN             string
	BindDN             string
	BindPassword       string
	LoginAttr          string
	UserFilter         string
	DisplayAttr        string
	EmailAttr          string
	InsecureSkipVerify bool
	SyncInterval       time.Duration
}

func (c LDAPConfig) Enabled() bool {
	return strings.TrimSpace(c.URL) != "" && strings.TrimSpace(c.BaseDN) != ""
}

type Config struct {
	Role                  Role
	LDAP                  LDAPConfig
	AnyDocURL             string
	AnyDocCallbackBaseURL string
	AnyDocSigningKey      string
	ImageStateDir         string
	ImageImportDir        string
	RuntimeReleaseDir     string
	RuntimeVersion        string
	EngineReleaseDir      string
	EngineVersion         string
	HTTP
	Database
	Design
	RuntimeDesktopOrigins        []string
	OAuthRedirectOrigins         []string
	RuntimeRelay                 bool
	RuntimeStateDir              string
	RuntimeServerID              string
	RuntimeVerificationKeysFile  string
	RuntimeSigningKeyFile        string
	RuntimePreviewOriginTemplate string
	RuntimeFilesOrigin           string
	PublicURL                    string
	// GatewayPublicURL 是模型网关的对外地址（不含 /v1）。生产由 nginx 统一入口，
	// 通常等于 PublicURL；单机开发时 control 与 proxy 分离在不同端口，必须单独指定，
	// 否则下发的 model_gateway.base_url 会指向 control 端口，客户端模型请求必然失败。
	// 缺省回退 PublicURL，保持既有部署行为不变。
	GatewayPublicURL             string
	// ConsolePublicURL 是前端页面的对外基址（OAuth 同意页 /client-login、设备授权 /device）。
	// 生产由 nginx 统一入口，等于 PublicURL；单机开发前端跑在 Vite 端口，必须单独指定。
	// 缺省回退 PublicURL。
	ConsolePublicURL             string
	EndpointMaxConnections       int
	GatewayUserAgents            []string
	InitialAdminName             string
	InitialAdminLoginName        string
	InitialAdminEmail            string
	InitialAdminPassword         string
	LogLevel                     slog.Level

	// SeedBuiltinConnectors 在初始管理员创建后补种内置工程连接器。
	// 全新部署先跑迁移再启动后端，000112 因库中无管理员整段跳过；启动期补跑一次。
	// 默认开启，测试里构造 Config 字面量时为零值，不会插入额外连接器。
	SeedBuiltinConnectors bool
}

func Load(args []string) (Config, error) {
	addr := os.Getenv("MONKEYAI_HTTP_ADDR")
	if addr == "" {
		addr = ":8080"
	}
	pprofAddr := os.Getenv("MONKEYAI_PPROF_ADDR")
	if pprofAddr == "" {
		pprofAddr = "127.0.0.1:6060"
	}

	shutdownTimeout := 10 * time.Second
	if value := os.Getenv("MONKEYAI_SHUTDOWN_TIMEOUT"); value != "" {
		parsed, err := time.ParseDuration(value)
		if err != nil {
			return Config{}, fmt.Errorf("解析 MONKEYAI_SHUTDOWN_TIMEOUT: %w", err)
		}
		shutdownTimeout = parsed
	}

	logLevel := os.Getenv("MONKEYAI_LOG_LEVEL")
	if logLevel == "" {
		logLevel = defaultLogLevel.String()
	}

	endpointMax, err := strconv.Atoi(envOr("MONKEYAI_ENDPOINT_MAX_CONNECTIONS", "1000"))
	if err != nil {
		return Config{}, fmt.Errorf("解析端点连接上限: %w", err)
	}
	runtimeRelay, err := strconv.ParseBool(envOr("MONKEYAI_RUNTIME_RELAY", "true"))
	if err != nil {
		return Config{}, fmt.Errorf("解析远程执行开关: %w", err)
	}
	role := Role(os.Getenv("MONKEYAI_SERVICE_ROLE"))
	if role != "" && role != RoleControl && role != RoleProxy {
		return Config{}, errors.New("未知的百智办公服务角色")
	}
	ldapSyncInterval, err := time.ParseDuration(envOr("MONKEYAI_LDAP_SYNC_INTERVAL", "0"))
	if err != nil {
		return Config{}, fmt.Errorf("解析 MONKEYAI_LDAP_SYNC_INTERVAL: %w", err)
	}
	ldapSkipVerify, err := strconv.ParseBool(envOr("MONKEYAI_LDAP_INSECURE_SKIP_VERIFY", "false"))
	if err != nil {
		return Config{}, fmt.Errorf("解析 MONKEYAI_LDAP_INSECURE_SKIP_VERIFY: %w", err)
	}
	cfg := Config{
		Role: role,
		LDAP: LDAPConfig{
			URL:                strings.TrimSpace(os.Getenv("MONKEYAI_LDAP_URL")),
			BaseDN:             strings.TrimSpace(os.Getenv("MONKEYAI_LDAP_BASE_DN")),
			BindDN:             strings.TrimSpace(os.Getenv("MONKEYAI_LDAP_BIND_DN")),
			BindPassword:       os.Getenv("MONKEYAI_LDAP_BIND_PASSWORD"),
			LoginAttr:          envOr("MONKEYAI_LDAP_LOGIN_ATTR", "sAMAccountName"),
			UserFilter:         envOr("MONKEYAI_LDAP_USER_FILTER", "(&(objectClass=user)(objectCategory=person)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))"),
			DisplayAttr:        envOr("MONKEYAI_LDAP_DISPLAY_ATTR", "displayName"),
			EmailAttr:          envOr("MONKEYAI_LDAP_EMAIL_ATTR", "mail"),
			InsecureSkipVerify: ldapSkipVerify,
			SyncInterval:       ldapSyncInterval,
		},
		AnyDocURL:                    strings.TrimRight(strings.TrimSpace(envOr("MONKEYAI_ANYDOC_URL", "http://anydoc:8080")), "/"),
		AnyDocCallbackBaseURL:        strings.TrimRight(strings.TrimSpace(envOr("MONKEYAI_ANYDOC_CALLBACK_BASE_URL", "http://backend:8080")), "/"),
		AnyDocSigningKey:             os.Getenv("MONKEYAI_ANYDOC_SIGNING_KEY"),
		ImageStateDir:                os.Getenv("MONKEYAI_ENVIRONMENT_IMAGE_STATE_DIR"),
		ImageImportDir:               os.Getenv("MONKEYAI_ENVIRONMENT_IMAGE_IMPORT_DIR"),
		RuntimeReleaseDir:            os.Getenv("MONKEYAI_ENVIRONMENT_RUNTIME_DIR"),
		RuntimeVersion:               os.Getenv("MONKEYAI_ENVIRONMENT_RUNTIME_VERSION"),
		EngineReleaseDir:             os.Getenv("MONKEYAI_ENGINE_RELEASE_DIR"),
		EngineVersion:                os.Getenv("MONKEYAI_ENGINE_VERSION"),
		Design:                       loadDesign(),
		RuntimeDesktopOrigins:        strings.FieldsFunc(os.Getenv("MONKEYAI_RUNTIME_DESKTOP_ORIGINS"), func(r rune) bool { return r == ',' || r == ' ' }),
		RuntimeRelay:                 runtimeRelay,
		RuntimeStateDir:              envOr("MONKEYAI_RUNTIME_STATE_DIR", "data/runtime"),
		RuntimeServerID:              os.Getenv("MONKEYAI_RUNTIME_SERVER_ID"),
		RuntimeVerificationKeysFile:  os.Getenv("MONKEYAI_RUNTIME_VERIFICATION_KEYS_FILE"),
		RuntimeSigningKeyFile:        os.Getenv("MONKEYAI_RUNTIME_SIGNING_KEY_FILE"),
		RuntimePreviewOriginTemplate: os.Getenv("MONKEYAI_RUNTIME_PREVIEW_ORIGIN_TEMPLATE"),
		RuntimeFilesOrigin:           os.Getenv("MONKEYAI_RUNTIME_FILES_ORIGIN"),
		Addr:                         addr,
		EndpointMaxConnections:       endpointMax,
		GatewayUserAgents: strings.FieldsFunc(envOr("MONKEYAI_GATEWAY_USER_AGENTS", "ohmyagent,Reactor,ZCode,zcode"),
			func(r rune) bool { return r == ',' || r == ' ' || r == ';' }),
		PprofAddr:                    pprofAddr,
		ShutdownTimeout:              shutdownTimeout,
		URL:                          os.Getenv("MONKEYAI_DATABASE_URL"),
		PublicURL:                    envOr("MONKEYAI_PUBLIC_URL", "http://localhost:8080"),
		GatewayPublicURL:             os.Getenv("MONKEYAI_GATEWAY_PUBLIC_URL"),
		ConsolePublicURL:             os.Getenv("MONKEYAI_CONSOLE_PUBLIC_URL"),
		InitialAdminName:             envOr("MONKEYAI_INITIAL_ADMIN_NAME", "Reactor Work Admin"),
		// Reactor：内置默认管理员为账号 admin / 密码 Admin@12345（账号模式登录），
		// 邮箱仅作内部标识；均可用环境变量覆盖。
		InitialAdminLoginName:        envOr("MONKEYAI_INITIAL_ADMIN_LOGIN_NAME", "admin"),
		InitialAdminEmail:            envOr("MONKEYAI_INITIAL_ADMIN_EMAIL", "admin@reactor.local"),
		InitialAdminPassword:         envOr("MONKEYAI_INITIAL_ADMIN_PASSWORD", "Admin@12345"),
		SeedBuiltinConnectors:        envOr("MONKEYAI_SEED_BUILTIN_CONNECTORS", "true") != "false",
	}

	if cfg.AnyDocSigningKey != "" && len(cfg.AnyDocSigningKey) < 32 {
		return Config{}, errors.New("MONKEYAI_ANYDOC_SIGNING_KEY 至少需要 32 字节")
	}
	for name, value := range map[string]string{"MONKEYAI_ANYDOC_URL": cfg.AnyDocURL, "MONKEYAI_ANYDOC_CALLBACK_BASE_URL": cfg.AnyDocCallbackBaseURL} {
		if value == "" {
			continue
		}
		u, err := url.Parse(value)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
			return Config{}, fmt.Errorf("%s 必须为无凭据、查询或片段的 HTTP(S) 地址", name)
		}
	}
	if err := parseFlags(args, &cfg, &logLevel); err != nil {
		return Config{}, fmt.Errorf("解析启动参数: %w", err)
	}
	cfg.OAuthRedirectOrigins, err = parseRedirectOrigins(os.Getenv("MONKEYAI_OAUTH_REDIRECT_ORIGINS"))
	if err != nil {
		return Config{}, err
	}

	cfg.Addr = strings.TrimSpace(cfg.Addr)
	if cfg.Addr == "" {
		return Config{}, errors.New("HTTP 监听地址不能为空")
	}
	cfg.PprofAddr = strings.TrimSpace(cfg.PprofAddr)
	if cfg.PprofAddr == "" {
		return Config{}, errors.New("pprof 监听地址不能为空")
	}
	cfg.URL = strings.TrimSpace(cfg.URL)
	if cfg.URL == "" {
		return Config{}, errors.New("MONKEYAI_DATABASE_URL 或 -database-url 不能为空")
	}
	if cfg.LDAP.URL != "" {
		parsed, err := url.Parse(cfg.LDAP.URL)
		if err != nil || (parsed.Scheme != "ldap" && parsed.Scheme != "ldaps") || parsed.Host == "" {
			return Config{}, errors.New("MONKEYAI_LDAP_URL 必须是 ldap:// 或 ldaps:// 地址")
		}
		if cfg.LDAP.BaseDN == "" {
			return Config{}, errors.New("配置 MONKEYAI_LDAP_URL 时必须同时配置 MONKEYAI_LDAP_BASE_DN")
		}
	}
	if cfg.LDAP.SyncInterval < 0 {
		return Config{}, errors.New("MONKEYAI_LDAP_SYNC_INTERVAL 不能为负数")
	}
	cfg.PublicURL = strings.TrimRight(strings.TrimSpace(cfg.PublicURL), "/")
	if cfg.PublicURL == "" {
		return Config{}, errors.New("服务端公网地址不能为空")
	}
	parsed, err := url.Parse(cfg.PublicURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.ForceQuery || parsed.Fragment != "" {
		if err != nil {
			slog.Warn("操作失败", "module", "config", "operation", "Load", "error", err)
		}
		return Config{}, errors.New("public-url 必须是无凭据、查询或片段的绝对 HTTP(S) 地址")
	}
	// Reactor：初始管理员已内置默认（admin/Admin@12345），不再要求显式成对配置；
	// 密码下限放宽到 8 位以容纳内置默认值（旧上限 12 位会拒绝 Admin@12345）。
	if cfg.InitialAdminPassword != "" && len(cfg.InitialAdminPassword) < 8 {
		return Config{}, errors.New("首次管理员密码不能少于 8 个字符")
	}
	if len(cfg.InitialAdminLoginName) > 64 {
		return Config{}, errors.New("首次管理员账号名过长")
	}
	if cfg.InitialAdminPassword == "Admin@12345" {
		slog.Warn("使用内置默认初始管理员密码，部署后请尽快修改", "module", "config")
	}
	cfg.RuntimeFilesOrigin = strings.TrimRight(strings.TrimSpace(cfg.RuntimeFilesOrigin), "/")
	if cfg.RuntimeFilesOrigin == "" {
		cfg.RuntimeFilesOrigin = cfg.PublicURL
	}
	if cfg.EndpointMaxConnections < 1 {
		return Config{}, errors.New("端点连接上限必须大于 0")
	}
	if cfg.ShutdownTimeout <= 0 {
		return Config{}, errors.New("优雅退出超时时间必须大于 0")
	}
	if err := cfg.LogLevel.UnmarshalText([]byte(logLevel)); err != nil {
		return Config{}, fmt.Errorf("解析日志级别: %w", err)
	}

	return cfg, nil
}

var localRedirectOrigin = regexp.MustCompile(`^https?://(localhost|127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})$`)

func parseRedirectOrigins(value string) ([]string, error) {
	if strings.TrimSpace(value) == "" {
		return nil, nil
	}
	var origins []string
	for _, raw := range strings.Split(value, ",") {
		origin := strings.TrimSuffix(strings.TrimSpace(raw), "/")
		match := localRedirectOrigin.FindStringSubmatch(origin)
		if match != nil {
			port, _ := strconv.Atoi(match[2])
			if port <= 65535 {
				origins = append(origins, origin)
				continue
			}
		}
		return nil, errors.New("MONKEYAI_OAUTH_REDIRECT_ORIGINS 必须是以逗号分隔的本机 HTTP(S) 来源，须指定端口 1–65535，不含路径、查询或片段")
	}
	return origins, nil
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
