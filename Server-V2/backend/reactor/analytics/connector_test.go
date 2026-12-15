package reactoranalytics

import (
	"strings"
	"testing"

	"github.com/go-sql-driver/mysql"
)

func TestNormalizeDataSourceKind(t *testing.T) {
	tests := []struct {
		in   string
		want string
		ok   bool
	}{
		{"", kindPostgres, true},
		{"postgres", kindPostgres, true},
		{" POSTGRES ", kindPostgres, true},
		{"mysql", kindMySQL, true},
		{"MySQL", kindMySQL, true},
		{"doris", "", false},
		{"sqlite", "", false},
	}
	for _, tt := range tests {
		got, err := normalizeDataSourceKind(tt.in)
		if (err == nil) != tt.ok || got != tt.want {
			t.Fatalf("normalizeDataSourceKind(%q) = %q, %v; want %q ok=%v", tt.in, got, err, tt.want, tt.ok)
		}
	}
}

func TestMySQLDSN(t *testing.T) {
	ds := DataSource{
		Kind: kindMySQL, Host: "127.0.0.1", Port: 3307,
		Database: "sales", Username: "reader", SSLMode: "disable",
	}
	cfg, err := mysql.ParseDSN(mysqlDSN(ds, "p@ss:word"))
	if err != nil {
		t.Fatalf("ParseDSN: %v", err)
	}
	if cfg.User != "reader" || cfg.Passwd != "p@ss:word" {
		t.Fatalf("credentials = %q/%q", cfg.User, cfg.Passwd)
	}
	if cfg.Addr != "127.0.0.1:3307" || cfg.DBName != "sales" {
		t.Fatalf("target = %q db=%q", cfg.Addr, cfg.DBName)
	}
	if !cfg.ParseTime {
		t.Fatal("ParseTime should be enabled")
	}
	if !strings.Contains(mysqlDSN(ds, "p@ss:word"), "charset=utf8mb4") {
		t.Fatal("charset should be utf8mb4")
	}
	if cfg.TLSConfig != "" {
		t.Fatalf("TLSConfig = %q, want empty", cfg.TLSConfig)
	}

	ds.SSLMode = "require"
	if cfg, _ = mysql.ParseDSN(mysqlDSN(ds, "")); cfg.TLSConfig != "skip-verify" {
		t.Fatalf("require TLSConfig = %q", cfg.TLSConfig)
	}
	ds.SSLMode = "verify-full"
	if cfg, _ = mysql.ParseDSN(mysqlDSN(ds, "")); cfg.TLSConfig != "true" {
		t.Fatalf("verify-full TLSConfig = %q", cfg.TLSConfig)
	}
}

func TestDataSourceInputDefaultsPortByKind(t *testing.T) {
	base := dataSourceInput{Name: "n", Host: "h", Database: "d", Username: "u"}

	pg := base
	pg.Kind = "postgres"
	if err := pg.normalize(); err != nil || pg.Port != 5432 {
		t.Fatalf("postgres port = %d err=%v", pg.Port, err)
	}

	my := base
	my.Kind = "mysql"
	if err := my.normalize(); err != nil || my.Port != 3306 {
		t.Fatalf("mysql port = %d err=%v", my.Port, err)
	}

	bad := base
	bad.Kind = "oracle"
	if err := bad.normalize(); err == nil {
		t.Fatal("oracle should be rejected")
	}
}
