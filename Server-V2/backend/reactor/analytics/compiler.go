package reactoranalytics

import (
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var planGrains = map[string]bool{"day": true, "week": true, "month": true, "quarter": true, "year": true}

var planFilterOps = map[string]bool{
	"=": true, "!=": true, ">": true, ">=": true, "<": true, "<=": true,
	"like": true, "in": true, "not in": true, "is null": true, "is not null": true,
}

type compileDialect struct {
	placeholder func(int) string
	quote       func(...string) string
	dateTrunc   func(string, string) string
	textCast    func(string) string
}

func dialectFor(kind string) compileDialect {
	if kind == kindMySQL {
		return compileDialect{
			placeholder: func(int) string { return "?" },
			quote: func(parts ...string) string {
				quoted := make([]string, len(parts))
				for i, part := range parts {
					quoted[i] = "`" + strings.ReplaceAll(part, "`", "``") + "`"
				}
				return strings.Join(quoted, ".")
			},
			dateTrunc: mysqlDateTrunc,
			textCast:  func(expr string) string { return "CAST((" + expr + ") AS CHAR)" },
		}
	}
	return compileDialect{
		placeholder: func(n int) string { return fmt.Sprintf("$%d", n) },
		quote:       func(parts ...string) string { return pgx.Identifier(parts).Sanitize() },
		dateTrunc:   func(grain, col string) string { return fmt.Sprintf("date_trunc('%s', %s)", grain, col) },
		textCast:    func(expr string) string { return "(" + expr + ")::text" },
	}
}

// mysqlDateTrunc 把时间列截到指定粒度的起点，返回 DATETIME，便于驱动按 time.Time 读取。
func mysqlDateTrunc(grain, col string) string {
	switch grain {
	case "week":
		return "CAST(DATE_FORMAT(DATE_SUB(" + col + ", INTERVAL WEEKDAY(" + col + ") DAY), '%Y-%m-%d 00:00:00') AS DATETIME)"
	case "month":
		return "CAST(DATE_FORMAT(" + col + ", '%Y-%m-01 00:00:00') AS DATETIME)"
	case "quarter":
		return "CAST(CONCAT(YEAR(" + col + "), '-', LPAD((QUARTER(" + col + ") - 1) * 3 + 1, 2, '0'), '-01 00:00:00') AS DATETIME)"
	case "year":
		return "CAST(DATE_FORMAT(" + col + ", '%Y-01-01 00:00:00') AS DATETIME)"
	default:
		return "CAST(DATE_FORMAT(" + col + ", '%Y-%m-%d 00:00:00') AS DATETIME)"
	}
}

// compilePlan 把 QueryPlan 编译成参数化 SQL。字段、指标、操作符都必须在语义层里存在。
func compilePlan(ds *Dataset, fields []Field, metrics []Metric, plan QueryPlan) (string, []any, error) {
	return compilePlanWithPolicy(ds, fields, metrics, plan, nil)
}

// compilePlanWithPolicy 保持 PostgreSQL 默认行为，供既有调用方与测试使用。
func compilePlanWithPolicy(ds *Dataset, fields []Field, metrics []Metric, plan QueryPlan, policy *planPolicy) (string, []any, error) {
	return compilePlanForKind(ds, fields, metrics, plan, policy, kindPostgres)
}

// compilePlanForKind 按数据源类型选择占位符、标识符引号和时间分桶写法。
func compilePlanForKind(ds *Dataset, fields []Field, metrics []Metric, plan QueryPlan, policy *planPolicy, kind string) (string, []any, error) {
	dialect := dialectFor(kind)
	if len(plan.Metrics) == 0 {
		return "", nil, fmt.Errorf("至少选择一个指标")
	}

	fieldByKey := make(map[string]Field, len(fields)*2)
	for _, f := range fields {
		fieldByKey[strings.ToLower(f.Column)] = f
		if f.Label != "" {
			fieldByKey[strings.ToLower(f.Label)] = f
		}
	}
	metricByKey := make(map[string]Metric, len(metrics)*2)
	for _, m := range metrics {
		if m.Status == "disabled" {
			continue
		}
		metricByKey[strings.ToLower(m.Name)] = m
		if m.Label != "" {
			metricByKey[strings.ToLower(m.Label)] = m
		}
	}

	resolveField := func(name string) (Field, error) {
		f, ok := fieldByKey[strings.ToLower(strings.TrimSpace(name))]
		if !ok {
			return Field{}, fmt.Errorf("字段不在语义模型中：%s", name)
		}
		if policy.hides(f.Column) {
			return Field{}, fmt.Errorf("字段不可见：%s", f.Label)
		}
		return f, nil
	}

	var hiddenFields []Field
	if policy != nil {
		for _, f := range fields {
			if policy.hides(f.Column) {
				hiddenFields = append(hiddenFields, f)
			}
		}
	}

	var (
		selectParts []string
		groupParts  []string
		whereParts  []string
		args        []any
		aliasByKey  = map[string]string{}
	)

	addArg := func(v any) string {
		args = append(args, v)
		return dialect.placeholder(len(args))
	}
	addSelect := func(expr, alias string, group bool, keys ...string) {
		selectParts = append(selectParts, expr+" AS "+dialect.quote(alias))
		aliasByKey[strings.ToLower(alias)] = alias
		for _, key := range keys {
			if key = strings.TrimSpace(key); key != "" {
				aliasByKey[strings.ToLower(key)] = alias
			}
		}
		if group {
			groupParts = append(groupParts, fmt.Sprintf("%d", len(selectParts)))
		}
	}

	// 时间范围：既做过滤，也按粒度分桶成第一列。
	if plan.TimeRange != nil {
		tf, err := resolveField(plan.TimeRange.Field)
		if err != nil {
			return "", nil, err
		}
		if tf.Role != "time" {
			return "", nil, fmt.Errorf("时间范围字段必须是 time 角色：%s", tf.Column)
		}
		grain := strings.ToLower(strings.TrimSpace(plan.TimeRange.Grain))
		if grain == "" {
			grain = strings.ToLower(strings.TrimSpace(ds.Grain))
		}
		if grain == "" {
			grain = "day"
		}
		if !planGrains[grain] {
			return "", nil, fmt.Errorf("不支持的时间粒度：%s", grain)
		}
		alias := tf.Label
		if alias == "" {
			alias = tf.Column
		}
		addSelect(dialect.dateTrunc(grain, dialect.quote(tf.Column)), alias, true, tf.Column, tf.Label)

		if start := strings.TrimSpace(plan.TimeRange.Start); start != "" {
			t, err := parsePlanTime(start)
			if err != nil {
				return "", nil, err
			}
			whereParts = append(whereParts, dialect.quote(tf.Column)+" >= "+addArg(t))
		}
		if end := strings.TrimSpace(plan.TimeRange.End); end != "" {
			t, err := parsePlanTime(end)
			if err != nil {
				return "", nil, err
			}
			whereParts = append(whereParts, dialect.quote(tf.Column)+" < "+addArg(t))
		}
	}

	seenDim := map[string]bool{}
	for _, d := range plan.Dimensions {
		f, err := resolveField(d.Name)
		if err != nil {
			return "", nil, err
		}
		if f.Role == "fact" {
			return "", nil, fmt.Errorf("数值字段请作为指标，不要直接分组：%s", f.Column)
		}
		if seenDim[f.Column] {
			continue
		}
		seenDim[f.Column] = true
		alias := f.Label
		if alias == "" {
			alias = f.Column
		}
		addSelect(dialect.quote(f.Column), alias, true, f.Column, f.Label)
	}

	seenMetric := map[string]bool{}
	for _, pm := range plan.Metrics {
		m, ok := metricByKey[strings.ToLower(strings.TrimSpace(pm.Name))]
		if !ok {
			return "", nil, fmt.Errorf("指标不在语义模型中：%s", pm.Name)
		}
		if seenMetric[m.Name] {
			continue
		}
		seenMetric[m.Name] = true
		for _, hidden := range hiddenFields {
			if referencesColumn(m.Expression, hidden.Column) {
				return "", nil, fmt.Errorf("指标 %s 依赖不可见字段：%s", m.Label, hidden.Label)
			}
		}
		expr, err := metricSQL(m)
		if err != nil {
			return "", nil, err
		}
		alias := m.Label
		if alias == "" {
			alias = m.Name
		}
		addSelect(expr, alias, false, m.Name, m.Label)
	}

	for _, f := range plan.Filters {
		field, err := resolveField(f.Field)
		if err != nil {
			return "", nil, err
		}
		op := strings.ToLower(strings.TrimSpace(f.Op))
		if op == "" {
			op = "="
		}
		if !planFilterOps[op] {
			return "", nil, fmt.Errorf("不支持的过滤操作符：%s", f.Op)
		}
		col := dialect.quote(field.Column)
		switch op {
		case "is null", "is not null":
			whereParts = append(whereParts, col+" "+strings.ToUpper(op))
		case "in", "not in":
			if len(f.Values) == 0 || len(f.Values) > 100 {
				return "", nil, fmt.Errorf("过滤 %s 的取值数量必须在 1-100 之间", field.Column)
			}
			holders := make([]string, 0, len(f.Values))
			for _, v := range f.Values {
				holders = append(holders, addArg(v))
			}
			whereParts = append(whereParts, col+" "+strings.ToUpper(op)+" ("+strings.Join(holders, ", ")+")")
		default:
			if len(f.Values) != 1 {
				return "", nil, fmt.Errorf("过滤 %s 需要且只能有一个值", field.Column)
			}
			whereParts = append(whereParts, col+" "+op+" "+addArg(f.Values[0]))
		}
	}

	// 行级规则：编译期注入，多个规则取 AND；列统一转 text 比较，避免参数类型推断问题。
	if policy != nil {
		for _, rule := range policy.rowRules {
			col := dialect.textCast(dialect.quote(rule.Column))
			op := strings.ToLower(strings.TrimSpace(rule.Operator))
			switch op {
			case "is null", "is not null":
				whereParts = append(whereParts, col+" "+strings.ToUpper(op))
			case "in", "not in":
				if len(rule.Values) == 0 {
					return "", nil, fmt.Errorf("行级规则 %s 缺少取值", rule.Column)
				}
				holders := make([]string, 0, len(rule.Values))
				for _, value := range rule.Values {
					holders = append(holders, addArg(value))
				}
				whereParts = append(whereParts,
					col+" "+strings.ToUpper(op)+" ("+strings.Join(holders, ", ")+")")
			default:
				if len(rule.Values) != 1 {
					return "", nil, fmt.Errorf("行级规则 %s 需要且只能有一个取值", rule.Column)
				}
				whereParts = append(whereParts, col+" "+op+" "+addArg(rule.Values[0]))
			}
		}
	}

	orderParts := make([]string, 0, len(plan.OrderBy))
	for _, o := range plan.OrderBy {
		alias, ok := aliasByKey[strings.ToLower(strings.TrimSpace(o.Field))]
		if !ok {
			return "", nil, fmt.Errorf("排序字段不在本次查询结果中：%s", o.Field)
		}
		dir := "ASC"
		if o.Desc {
			dir = "DESC"
		}
		orderParts = append(orderParts, dialect.quote(alias)+" "+dir)
	}

	limit := plan.Limit
	if limit <= 0 {
		limit = 1000
	}
	if limit > 5000 {
		limit = 5000
	}

	var b strings.Builder
	b.WriteString("SELECT ")
	b.WriteString(strings.Join(selectParts, ", "))
	b.WriteString("\nFROM ")
	b.WriteString(dialect.quote(ds.Schema, ds.Table))
	if len(whereParts) > 0 {
		b.WriteString("\nWHERE ")
		b.WriteString(strings.Join(whereParts, " AND "))
	}
	if len(groupParts) > 0 {
		b.WriteString("\nGROUP BY ")
		b.WriteString(strings.Join(groupParts, ", "))
	}
	if len(orderParts) > 0 {
		b.WriteString("\nORDER BY ")
		b.WriteString(strings.Join(orderParts, ", "))
	}
	b.WriteString(fmt.Sprintf("\nLIMIT %d", limit))

	return b.String(), args, nil
}

func metricSQL(m Metric) (string, error) {
	expr := strings.TrimSpace(m.Expression)
	if expr == "" {
		return "", fmt.Errorf("指标 %s 缺少表达式", m.Name)
	}
	if len(expr) > 500 {
		return "", fmt.Errorf("指标 %s 的表达式过长", m.Name)
	}
	switch m.Aggregation {
	case "sum", "avg", "min", "max":
		return strings.ToUpper(m.Aggregation) + "(" + expr + ")", nil
	case "count":
		if expr == "*" {
			return "count(*)", nil
		}
		return "count(" + expr + ")", nil
	case "count_distinct":
		return "count(DISTINCT " + expr + ")", nil
	default:
		return "", fmt.Errorf("指标 %s 的聚合方式不支持：%s", m.Name, m.Aggregation)
	}
}

func parsePlanTime(raw string) (time.Time, error) {
	raw = strings.TrimSpace(raw)
	for _, layout := range []string{time.RFC3339, "2006-01-02 15:04:05", "2006-01-02"} {
		if t, err := time.ParseInLocation(layout, raw, time.Local); err == nil {
			return t, nil
		}
	}
	return time.Time{}, fmt.Errorf("时间格式不支持：%s（用 2006-01-02 或 RFC3339）", raw)
}

// referencesColumn 判断指标表达式是否引用了某个物理列，避免列级隐藏被表达式绕过。
func referencesColumn(expr, column string) bool {
	pattern := `(?i)(^|[^a-z0-9_])` + regexp.QuoteMeta(column) + `([^a-z0-9_]|$)`
	matched, err := regexp.MatchString(pattern, expr)
	return err == nil && matched
}
