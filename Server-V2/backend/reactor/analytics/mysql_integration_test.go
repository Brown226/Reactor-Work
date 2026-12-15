package reactoranalytics

import (
	"context"
	"database/sql"
	"net"
	"os"
	"strconv"
	"testing"

	"github.com/go-sql-driver/mysql"
)

func mysqlTestTarget(t *testing.T) (DataSource, string) {
	t.Helper()
	dsn := os.Getenv("ANALYTICS_MYSQL_DSN")
	if dsn == "" {
		t.Skip("set ANALYTICS_MYSQL_DSN to run MySQL integration tests")
	}
	cfg, err := mysql.ParseDSN(dsn)
	if err != nil {
		t.Fatalf("parse ANALYTICS_MYSQL_DSN: %v", err)
	}
	host, portText, err := net.SplitHostPort(cfg.Addr)
	if err != nil {
		t.Fatalf("parse mysql addr %q: %v", cfg.Addr, err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatalf("parse mysql port %q: %v", portText, err)
	}
	return DataSource{
		Kind: kindMySQL, Host: host, Port: port,
		Database: cfg.DBName, Username: cfg.User, SSLMode: "disable",
	}, cfg.Passwd
}

func TestMySQLConnectorIntegration(t *testing.T) {
	ds, password := mysqlTestTarget(t)
	ctx := context.Background()

	if err := testDataSourceConnection(ctx, ds, password); err != nil {
		t.Fatalf("test connection: %v", err)
	}

	admin, err := sql.Open("mysql", mysqlDSN(ds, password))
	if err != nil {
		t.Fatalf("open admin connection: %v", err)
	}
	defer admin.Close()

	setup := []string{
		`DROP TABLE IF EXISTS mysql_orders`,
		`DROP TABLE IF EXISTS mysql_bulk`,
		`CREATE TABLE mysql_orders (
			id INT PRIMARY KEY,
			region VARCHAR(32) NOT NULL,
			amount DECIMAL(10,2) NOT NULL,
			created_at DATETIME NOT NULL
		)`,
		`INSERT INTO mysql_orders (id, region, amount, created_at) VALUES
			(1, 'east', 10.00, '2026-01-01 10:00:00'),
			(2, 'east', 20.00, '2026-01-02 10:00:00'),
			(3, 'west', 7.50, '2026-01-03 10:00:00')`,
	}
	for _, statement := range setup {
		if _, err := admin.ExecContext(ctx, statement); err != nil {
			t.Fatalf("setup %q: %v", statement, err)
		}
	}
	t.Cleanup(func() {
		_, _ = admin.ExecContext(context.Background(), `DROP TABLE IF EXISTS mysql_orders`)
		_, _ = admin.ExecContext(context.Background(), `DROP TABLE IF EXISTS mysql_bulk`)
	})

	tables, err := loadSchema(ctx, ds, password, ds.Database)
	if err != nil {
		t.Fatalf("load schema: %v", err)
	}
	var orderTable *SchemaTable
	for i := range tables {
		if tables[i].Name == "mysql_orders" {
			orderTable = &tables[i]
			break
		}
	}
	if orderTable == nil {
		t.Fatalf("mysql_orders missing from schema: %+v", tables)
	}
	if len(orderTable.Columns) != 4 {
		t.Fatalf("columns = %+v", orderTable.Columns)
	}
	if col := orderTable.Columns[1]; col.Name != "region" || col.Type != "varchar" || col.Nullable {
		// 固定列顺序和类型；region 声明为 NOT NULL，Nullable 必须是 false。
		t.Fatalf("region column = %+v", col)
	}

	query := `SELECT region, SUM(amount) AS total, COUNT(*) AS cnt
		FROM mysql_orders GROUP BY region ORDER BY region`
	if _, err := validateSelect(query); err != nil {
		t.Fatalf("validate generated query: %v", err)
	}
	result, err := executeMySQLQuery(ctx, ds, password, query, nil)
	if err != nil {
		t.Fatalf("execute: %v", err)
	}
	if len(result.Columns) != 3 || result.Columns[0].Name != "region" || result.Columns[1].Name != "total" {
		t.Fatalf("columns = %+v", result.Columns)
	}
	if len(result.Rows) != 2 || result.Truncated {
		t.Fatalf("rows = %+v truncated=%v", result.Rows, result.Truncated)
	}
	if result.Rows[0][0] != "east" || result.Rows[0][1] != "30.00" {
		t.Fatalf("first row = %+v", result.Rows[0])
	}

	dataset := &Dataset{Schema: ds.Database, Table: "mysql_orders", Grain: "day"}
	fields := []Field{
		{Column: "region", Label: "区域", Role: "dimension"},
		{Column: "amount", Label: "金额", Role: "fact", DataType: "decimal"},
		{Column: "created_at", Label: "下单时间", Role: "time", DataType: "datetime"},
	}
	metrics := []Metric{{Name: "sales", Label: "销售额", Expression: "amount", Aggregation: "sum", Status: "active"}}
	policy := &planPolicy{
		rowRules:     []RowRule{{Column: "region", Operator: "in", Values: []string{"east", "west"}}},
		hiddenFields: map[string]bool{},
		nullFields:   map[string]bool{},
	}
	compiled, args, err := compilePlanForKind(dataset, fields, metrics, QueryPlan{
		Metrics:    []PlanMetric{{Name: "sales"}},
		Dimensions: []PlanDimension{{Name: "region"}},
		TimeRange: &PlanTimeRange{
			Field: "created_at", Start: "2026-01-01", End: "2026-02-01", Grain: "month",
		},
		OrderBy: []PlanOrder{{Field: "region"}},
	}, policy, kindMySQL)
	if err != nil {
		t.Fatalf("compile for mysql: %v", err)
	}
	if _, err := validateSelect(compiled); err != nil {
		t.Fatalf("validate compiled mysql sql: %v\n%s", err, compiled)
	}
	semantic, err := executeMySQLQuery(ctx, ds, password, compiled, args)
	if err != nil {
		t.Fatalf("execute compiled mysql sql: %v\n%s", err, compiled)
	}
	if len(semantic.Rows) != 2 {
		t.Fatalf("semantic rows = %+v", semantic.Rows)
	}
	if semantic.Rows[0][2] != "30.00" || semantic.Rows[1][2] != "7.50" {
		t.Fatalf("semantic totals = %+v", semantic.Rows)
	}

	if _, err := admin.ExecContext(ctx, `CREATE TABLE mysql_bulk (id INT PRIMARY KEY)`); err != nil {
		t.Fatalf("create bulk table: %v", err)
	}
	tx, err := admin.Begin()
	if err != nil {
		t.Fatalf("begin bulk insert: %v", err)
	}
	statement, err := tx.PrepareContext(ctx, `INSERT INTO mysql_bulk (id) VALUES (?)`)
	if err != nil {
		t.Fatalf("prepare bulk insert: %v", err)
	}
	for i := 1; i <= maxRows+5; i++ {
		if _, err := statement.ExecContext(ctx, i); err != nil {
			t.Fatalf("insert row %d: %v", i, err)
		}
	}
	_ = statement.Close()
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit bulk insert: %v", err)
	}
	bulk, err := executeMySQLQuery(ctx, ds, password, `SELECT id FROM mysql_bulk ORDER BY id`, nil)
	if err != nil {
		t.Fatalf("execute bulk query: %v", err)
	}
	if !bulk.Truncated || len(bulk.Rows) != maxRows {
		t.Fatalf("bulk rows=%d truncated=%v", len(bulk.Rows), bulk.Truncated)
	}

	readOnly, err := admin.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatalf("begin read-only tx: %v", err)
	}
	if _, err := readOnly.ExecContext(ctx, `DELETE FROM mysql_orders`); err == nil {
		t.Fatal("read-only transaction allowed DELETE")
	}
	_ = readOnly.Rollback()
}
