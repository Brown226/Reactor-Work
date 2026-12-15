package reactoranalytics

import (
	"context"
	"database/sql"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-sql-driver/mysql"
	"github.com/jackc/pgx/v5"
)

const (
	kindPostgres = "postgres"
	kindMySQL    = "mysql"
)

func normalizeDataSourceKind(kind string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "", kindPostgres:
		return kindPostgres, nil
	case kindMySQL:
		return kindMySQL, nil
	default:
		return "", resource.InvalidCode("invalid_kind", "数据源类型只能是 postgres 或 mysql")
	}
}

func dataSourceKind(ds DataSource) string {
	kind, err := normalizeDataSourceKind(ds.Kind)
	if err != nil {
		return kindPostgres
	}
	return kind
}

func dataSourceDSN(ds DataSource, password string) string {
	target := &url.URL{
		Scheme: "postgres",
		User:   url.UserPassword(ds.Username, password),
		Host:   net.JoinHostPort(ds.Host, strconv.Itoa(ds.Port)),
		Path:   "/" + ds.Database,
	}
	query := target.Query()
	query.Set("sslmode", ds.SSLMode)
	query.Set("connect_timeout", "5")
	target.RawQuery = query.Encode()
	return target.String()
}

// mysqlDSN 把平台统一的连接字段翻译成 go-sql-driver/mysql 的 DSN。
// sslMode 沿用 postgres 的四档语义：disable 关闭 TLS，require 加密但不校验证书，
// verify-ca / verify-full 走系统根证书校验。
func mysqlDSN(ds DataSource, password string) string {
	cfg := mysql.NewConfig()
	cfg.User = ds.Username
	cfg.Passwd = password
	cfg.Net = "tcp"
	cfg.Addr = net.JoinHostPort(ds.Host, strconv.Itoa(ds.Port))
	cfg.DBName = ds.Database
	cfg.ParseTime = true
	cfg.Timeout = 5 * time.Second
	cfg.ReadTimeout = 15 * time.Second
	cfg.WriteTimeout = 15 * time.Second
	cfg.Params = map[string]string{"charset": "utf8mb4"}
	switch ds.SSLMode {
	case "require":
		cfg.TLSConfig = "skip-verify"
	case "verify-ca", "verify-full":
		cfg.TLSConfig = "true"
	}
	return cfg.FormatDSN()
}

func openMySQL(ctx context.Context, ds DataSource, password string) (*sql.DB, error) {
	kind := dataSourceKind(ds)
	if kind != kindMySQL {
		return nil, resource.InvalidCode("invalid_kind", "不是 MySQL 数据源")
	}
	db, err := sql.Open("mysql", mysqlDSN(ds, password))
	if err != nil {
		return nil, err
	}
	// 每次查询单独建池，最多一条连接，用完即关，避免外部数据源连接堆积。
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

func testDataSourceConnection(ctx context.Context, ds DataSource, password string) error {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	if dataSourceKind(ds) == kindMySQL {
		db, err := openMySQL(ctx, ds, password)
		if err != nil {
			return err
		}
		defer db.Close()
		var one int
		return db.QueryRowContext(ctx, `SELECT 1`).Scan(&one)
	}
	conn, err := pgx.Connect(ctx, dataSourceDSN(ds, password))
	if err != nil {
		return err
	}
	defer conn.Close(context.Background())
	var one int
	return conn.QueryRow(ctx, `SELECT 1`).Scan(&one)
}

func loadSchema(ctx context.Context, ds DataSource, password, schema string) ([]SchemaTable, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if dataSourceKind(ds) == kindMySQL {
		return loadMySQLSchema(ctx, ds, password, schema)
	}
	conn, err := pgx.Connect(ctx, dataSourceDSN(ds, password))
	if err != nil {
		return nil, err
	}
	defer conn.Close(context.Background())
	rows, err := conn.Query(ctx, `SELECT table_name, column_name, data_type, is_nullable = 'YES'
		FROM information_schema.columns
		WHERE table_schema = $1
		ORDER BY table_name, ordinal_position`, schema)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	tables := make([]SchemaTable, 0)
	index := make(map[string]int)
	for rows.Next() {
		var table, column, dataType string
		var nullable bool
		if err := rows.Scan(&table, &column, &dataType, &nullable); err != nil {
			return nil, err
		}
		position, ok := index[table]
		if !ok {
			position = len(tables)
			index[table] = position
			tables = append(tables, SchemaTable{Schema: schema, Name: table})
		}
		tables[position].Columns = append(tables[position].Columns, SchemaColumn{
			Name: column, Type: dataType, Nullable: nullable,
		})
	}
	return tables, rows.Err()
}

func loadMySQLSchema(ctx context.Context, ds DataSource, password, schema string) ([]SchemaTable, error) {
	db, err := openMySQL(ctx, ds, password)
	if err != nil {
		return nil, err
	}
	defer db.Close()
	rows, err := db.QueryContext(ctx, `SELECT table_name, column_name, data_type, is_nullable
		FROM information_schema.columns
		WHERE table_schema = ?
		ORDER BY table_name, ordinal_position`, schema)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	tables := make([]SchemaTable, 0)
	index := make(map[string]int)
	for rows.Next() {
		var table, column, dataType, nullable string
		if err := rows.Scan(&table, &column, &dataType, &nullable); err != nil {
			return nil, err
		}
		position, ok := index[table]
		if !ok {
			position = len(tables)
			index[table] = position
			tables = append(tables, SchemaTable{Schema: schema, Name: table})
		}
		tables[position].Columns = append(tables[position].Columns, SchemaColumn{
			Name: column, Type: dataType, Nullable: nullable == "YES",
		})
	}
	return tables, rows.Err()
}
