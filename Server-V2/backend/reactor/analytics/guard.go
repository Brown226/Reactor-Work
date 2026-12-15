package reactoranalytics

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

const (
	maxRows          = 1000
	statementTimeout = 15000 // 毫秒
)

var forbiddenKeywords = regexp.MustCompile(`(?i)\b(insert|update|delete|merge|drop|alter|create|truncate|grant|revoke|copy|vacuum|analyze|call|do|set|reset|lock|comment|execute|prepare|deallocate|listen|notify|unlisten|reindex|cluster|refresh|discard|into)\b`)

// validateSelect 只放行单条 SELECT / WITH。真正的只读保证来自只读账号、
// 只读事务和 statement_timeout，这里是最外层的形状校验。
func validateSelect(sql string) (string, error) {
	trimmed := strings.TrimSpace(sql)
	if trimmed == "" {
		return "", resource.InvalidCode("empty_sql", "SQL 不能为空")
	}
	view := keywordView(trimmed)
	word := firstWord(view)
	if word != "select" && word != "with" {
		return "", resource.InvalidCode("not_select", "只允许 SELECT 或 WITH 查询")
	}
	semicolon := strings.Index(view, ";")
	if semicolon >= 0 && strings.TrimSpace(view[semicolon+1:]) != "" {
		return "", resource.InvalidCode("multiple_statements", "只允许单条语句")
	}
	if forbiddenKeywords.MatchString(view) {
		return "", resource.InvalidCode("write_forbidden", "只允许只读查询：包含写操作或危险关键字")
	}
	if semicolon >= 0 {
		// 原因：执行层会把 SQL 包进 SELECT * FROM (<sql>) 再限流截断，尾分号会让包裹后的语句语法错误；
		// keywordView 与原文等长，校验已确保分号后只剩空白/注释，这里连同尾注释一起去掉。
		trimmed = strings.TrimSpace(trimmed[:semicolon])
		if trimmed == "" {
			return "", resource.InvalidCode("empty_sql", "SQL 不能为空")
		}
	}
	return trimmed, nil
}

func firstWord(view string) string {
	view = strings.TrimSpace(view)
	end := 0
	for end < len(view) {
		switch view[end] {
		case ' ', '\n', '\t', '\r', '(':
			return strings.ToLower(view[:end])
		}
		end++
	}
	return strings.ToLower(view[:end])
}

// keywordView 把字符串字面量、引号标识符、注释和美元引用正文替换成空格，
// 只留下能参与关键字判断的骨架；分号原样保留。
func keywordView(sql string) string {
	var b strings.Builder
	b.Grow(len(sql))
	for i := 0; i < len(sql); {
		ch := sql[i]
		start := i
		switch {
		case ch == '-' && i+1 < len(sql) && sql[i+1] == '-':
			for i < len(sql) && sql[i] != '\n' {
				i++
			}
		case ch == '/' && i+1 < len(sql) && sql[i+1] == '*':
			i += 2
			for i+1 < len(sql) && !(sql[i] == '*' && sql[i+1] == '/') {
				i++
			}
			if i+1 < len(sql) {
				i += 2
			}
		case ch == '\'':
			i++
			for i < len(sql) {
				if sql[i] == '\'' {
					if i+1 < len(sql) && sql[i+1] == '\'' {
						i += 2
						continue
					}
					i++
					break
				}
				i++
			}
		case ch == '"':
			i++
			for i < len(sql) && sql[i] != '"' {
				i++
			}
			if i < len(sql) {
				i++
			}
		case ch == '`':
			i++
			for i < len(sql) && sql[i] != '`' {
				i++
			}
			if i < len(sql) {
				i++
			}
		case ch == '$':
			tag, ok := dollarTagAt(sql[i:])
			if !ok {
				b.WriteByte(ch)
				i++
				continue
			}
			i += len(tag)
			for i+len(tag) <= len(sql) && sql[i:i+len(tag)] != tag {
				i++
			}
			if i+len(tag) <= len(sql) {
				i += len(tag)
			}
		default:
			b.WriteByte(ch)
			i++
			continue
		}
		// 与原文等长，validateSelect 可以用 view 中的分号下标切原文。
		b.WriteString(strings.Repeat(" ", i-start))
	}
	return b.String()
}

func dollarTagAt(value string) (string, bool) {
	if len(value) < 2 || value[0] != '$' {
		return "", false
	}
	for i := 1; i < len(value); i++ {
		ch := value[i]
		if ch == '$' {
			return value[:i+1], true
		}
		if ch != '_' && (ch < 'a' || ch > 'z') && (ch < 'A' || ch > 'Z') && (ch < '0' || ch > '9') {
			return "", false
		}
	}
	return "", false
}

func (s *Service) executeQuery(ctx context.Context, ds DataSource, password, sql string, args []any) (QueryResult, error) {
	release, err := s.getLimiter().acquire(ctx, ds.ID)
	if err != nil {
		return QueryResult{}, err
	}
	defer release()
	if dataSourceKind(ds) == kindMySQL {
		return executeMySQLQuery(ctx, ds, password, sql, args)
	}
	return executePostgresQuery(ctx, ds, password, sql, args)
}

func executePostgresQuery(ctx context.Context, ds DataSource, password, sql string, args []any) (QueryResult, error) {
	conn, err := pgx.Connect(ctx, dataSourceDSN(ds, password))
	if err != nil {
		return QueryResult{}, resource.InvalidCode("data_source_unreachable", "连不上数据源")
	}
	defer conn.Close(context.Background())

	tx, err := conn.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if err != nil {
		return QueryResult{}, err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(ctx, fmt.Sprintf("SET LOCAL statement_timeout = %d", statementTimeout)); err != nil {
		return QueryResult{}, err
	}

	wrapped := fmt.Sprintf("SELECT * FROM (\n%s\n) AS _analytics_query LIMIT %d", sql, maxRows+1)
	rows, err := tx.Query(ctx, wrapped, args...)
	if err != nil {
		return QueryResult{}, err
	}
	defer rows.Close()

	fields := rows.FieldDescriptions()
	columns := make([]Column, len(fields))
	typeMap := conn.TypeMap()
	for i, field := range fields {
		name := ""
		if typ, ok := typeMap.TypeForOID(field.DataTypeOID); ok {
			name = typ.Name
		}
		columns[i] = Column{Name: field.Name, Type: name}
	}

	data := make([][]any, 0, maxRows)
	for rows.Next() {
		values, err := rows.Values()
		if err != nil {
			return QueryResult{}, err
		}
		row := make([]any, len(values))
		for i, value := range values {
			row[i] = sanitize(value)
		}
		data = append(data, row)
		if len(data) > maxRows {
			break
		}
	}
	if err := rows.Err(); err != nil {
		return QueryResult{}, err
	}
	truncated := len(data) > maxRows
	if truncated {
		data = data[:maxRows]
	}
	if err := tx.Commit(ctx); err != nil {
		return QueryResult{}, err
	}
	return QueryResult{Columns: columns, Rows: data, Truncated: truncated}, nil
}

func executeMySQLQuery(ctx context.Context, ds DataSource, password, query string, args []any) (QueryResult, error) {
	db, err := openMySQL(ctx, ds, password)
	if err != nil {
		return QueryResult{}, resource.InvalidCode("data_source_unreachable", "连不上数据源")
	}
	defer db.Close()

	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return QueryResult{}, err
	}
	defer func() { _ = tx.Rollback() }()
	// MAX_EXECUTION_TIME 只作用于 SELECT；老版本 MySQL / MariaDB 不认识这个变量时
	// 交给 context 超时和 ReadTimeout 兜底，不因为设置失败而拒绝查询。
	_, _ = tx.ExecContext(ctx, fmt.Sprintf("SET SESSION MAX_EXECUTION_TIME = %d", statementTimeout))

	wrapped := fmt.Sprintf("SELECT * FROM (\n%s\n) AS _analytics_query LIMIT %d", query, maxRows+1)
	rows, err := tx.QueryContext(ctx, wrapped, args...)
	if err != nil {
		return QueryResult{}, err
	}
	defer rows.Close()

	types, err := rows.ColumnTypes()
	if err != nil {
		return QueryResult{}, err
	}
	columns := make([]Column, len(types))
	for i, typ := range types {
		columns[i] = Column{Name: typ.Name(), Type: typ.DatabaseTypeName()}
	}

	data := make([][]any, 0, maxRows)
	for rows.Next() {
		values := make([]any, len(columns))
		targets := make([]any, len(columns))
		for i := range values {
			targets[i] = &values[i]
		}
		if err := rows.Scan(targets...); err != nil {
			return QueryResult{}, err
		}
		row := make([]any, len(values))
		for i, value := range values {
			row[i] = sanitize(value)
		}
		data = append(data, row)
		if len(data) > maxRows {
			break
		}
	}
	if err := rows.Err(); err != nil {
		return QueryResult{}, err
	}
	truncated := len(data) > maxRows
	if truncated {
		data = data[:maxRows]
	}
	if err := tx.Commit(); err != nil {
		return QueryResult{}, err
	}
	return QueryResult{Columns: columns, Rows: data, Truncated: truncated}, nil
}

// numericText 把 PostgreSQL numeric 转成十进制字符串，避免经 float64 丢失金额/高精度小数。
// MySQL DECIMAL 已由驱动返回 []byte 并转字符串，两条方言保持同一输出形态。
func numericText(n pgtype.Numeric) (string, bool) {
	if !n.Valid {
		return "", false
	}
	if n.NaN {
		return "NaN", true
	}
	switch n.InfinityModifier {
	case pgtype.Infinity:
		return "Infinity", true
	case pgtype.NegativeInfinity:
		return "-Infinity", true
	}
	digits := "0"
	if n.Int != nil {
		digits = n.Int.String()
	}
	negative := strings.HasPrefix(digits, "-")
	if negative {
		digits = strings.TrimPrefix(digits, "-")
	}
	exp := int(n.Exp)
	var text string
	if exp >= 0 {
		text = digits + strings.Repeat("0", exp)
	} else {
		scale := -exp
		if len(digits) <= scale {
			text = "0." + strings.Repeat("0", scale-len(digits)) + digits
		} else {
			split := len(digits) - scale
			text = digits[:split] + "." + digits[split:]
		}
	}
	if negative {
		text = "-" + text
	}
	return text, true
}

func sanitize(value any) any {
	switch typed := value.(type) {
	case nil:
		return nil
	case []byte:
		return string(typed)
	case time.Time:
		return typed.Format(time.RFC3339)
	case pgtype.Numeric:
		if text, ok := numericText(typed); ok {
			return text
		}
		return nil
	default:
		if _, err := json.Marshal(typed); err == nil {
			return typed
		}
		return fmt.Sprint(typed)
	}
}
