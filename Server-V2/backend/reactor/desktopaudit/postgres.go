package reactordesktoppaudit

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/billing"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/jackc/pgx/v5/pgtype"
)

const auditColumns = `id, event_id, ts, received_at, user_id, session_id, session_type,
	action, tool_name, target, outcome, approval_decision, policy_mode, duration_ms,
	error_code, summary, model, provider, input_tokens, output_tokens, total_tokens,
	cost, currency, details, direct_base_url`

func (s *Service) insertBatch(ctx context.Context, userID string, events []auditEvent) (int, error) {
	const columns = 23
	args := make([]any, 0, len(events)*columns)
	tuples := make([]string, 0, len(events))
	for _, event := range events {
		start := len(args)
		args = append(args,
			event.EventID,
			event.TS,
			userID,
			nullableString(event.SessionID),
			nullableString(event.SessionType),
			event.Action,
			nullableString(event.ToolName),
			nullableString(event.Target),
			nullableString(event.Outcome),
			nullableString(event.ApprovalDecision),
			nullableString(event.PolicyMode),
			nullableInt64(event.DurationMS),
			nullableString(event.ErrorCode),
			nullableString(event.Summary),
			nullableString(event.Model),
			nullableString(event.Provider),
			nullableInt64(event.InputTokens),
			nullableInt64(event.OutputTokens),
			nullableInt64(event.TotalTokens),
			nullableFloat(event.Cost),
			nullableString(event.Currency),
			nullableJSON(event.Details),
			nullableString(event.DirectBaseURL),
		)
		placeholders := make([]string, columns)
		for index := range placeholders {
			placeholders[index] = "$" + strconv.Itoa(start+index+1)
		}
		tuples = append(tuples, "("+strings.Join(placeholders, ",")+")")
	}
	rows, err := s.pool.Query(ctx, `
		INSERT INTO desktop_audit_event (
			event_id, ts, user_id, session_id, session_type, action, tool_name, target,
			outcome, approval_decision, policy_mode, duration_ms, error_code, summary,
			model, provider, input_tokens, output_tokens, total_tokens, cost, currency, details,
			direct_base_url
		) VALUES `+strings.Join(tuples, ",")+`
		ON CONFLICT (event_id) DO NOTHING
		RETURNING event_id`, args...)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	inserted := 0
	for rows.Next() {
		var eventID string
		if err := rows.Scan(&eventID); err != nil {
			return 0, err
		}
		inserted++
	}
	if err := rows.Err(); err != nil {
		return inserted, err
	}
	// 客户端上报的 model_call 只带 token；耗时与费用服务端本来就有（model_calls + 交易金额），
	// 事件入库后补写，避免审计页出现大片空值。离线重传导致事件晚到也在这里补齐。
	if err := s.enrichModelCallMetrics(ctx, userID); err != nil {
		logging.Event(ctx, slog.Default(), slog.LevelWarn, "desktop_audit.metrics.failed",
			"审计耗时与费用补写失败", "module", "desktop_audit", "operation", "enrichModelCallMetrics", "error", err)
	}
	// 直连调用不经过网关，model_calls 里没有记录，用量报表与额度统计都看不到。
	// 审计事件已带 token 数与 directBaseUrl，这里回流一条用量记录补上。
	// 失败不影响审计入库：用量是补充信息，不能反过来让审计丢数据。
	if err := s.recordDirectUsage(ctx, userID, events); err != nil {
		logging.Event(ctx, slog.Default(), slog.LevelWarn, "desktop_audit.direct_usage.failed",
			"直连用量回流失败", "module", "desktop_audit", "operation", "recordDirectUsage", "error", err)
	}
	if err := s.recordResourceUsage(ctx, userID, events); err != nil {
		logging.Event(ctx, slog.Default(), slog.LevelWarn, "desktop_audit.resource_usage.failed",
			"资源使用回流失败", "module", "desktop_audit", "operation", "recordResourceUsage", "error", err)
	}
	return inserted, nil
}

// enrichModelCallMetrics 用网关侧的真实数据补审计事件的耗时与费用。
//
// 客户端上报的 model_call 只带 token（协议里的 usage.delta 没有耗时字段），
// 但服务端本来就知道：model_calls 有响应耗时，billing_transactions 有实际扣费。
// 按「同会话 + token 数相同 + 时间就近」匹配网关调用；直连调用另有补扣交易，
// 它的 id 与 model_calls 不同，只能靠 request_id（= 审计 event_id）对上。
// 直连模型没有交易时，费用留空而不是写 0。
func (s *Service) enrichModelCallMetrics(ctx context.Context, userID string) error {
	if _, err := s.pool.Exec(ctx, `
		UPDATE desktop_audit_event a
		SET duration_ms = COALESCE(a.duration_ms, m.response_duration_ms),
			cost = COALESCE(a.cost, bt.amount),
			currency = CASE
				WHEN a.cost IS NULL AND bt.amount IS NOT NULL THEN COALESCE(a.currency, 'credit')
				ELSE a.currency
			END
		FROM model_calls m
		LEFT JOIN billing_transactions bt ON bt.id = m.id
		WHERE a.user_id = $1
			AND a.action = 'model_call'
			AND (a.duration_ms IS NULL OR a.cost IS NULL)
			AND m.source <> 'desktop_direct'
			AND a.session_id = 'sess_' || m.session_id::text
			AND m.status <> 'running'
			AND (a.input_tokens IS NULL OR a.input_tokens = m.input_tokens)
			AND (a.output_tokens IS NULL OR a.output_tokens = m.output_tokens)
			AND a.ts BETWEEN m.started_at - interval '2 minutes'
			             AND COALESCE(m.completed_at, m.started_at) + interval '15 minutes'`, userID); err != nil {
		return err
	}
	// 直连：用 request_id（审计 event_id）把明细与补扣交易对上。
	_, err := s.pool.Exec(ctx, `
		UPDATE desktop_audit_event a
		SET duration_ms = COALESCE(a.duration_ms, m.response_duration_ms),
			cost = COALESCE(a.cost, b.amount),
			currency = CASE
				WHEN a.cost IS NULL AND b.amount IS NOT NULL THEN COALESCE(a.currency, 'credit')
				ELSE a.currency
			END
		FROM model_calls m
		JOIN billing_transactions b
			ON b.request_id = m.request_id
			AND b.category = 'model'
			AND b.user_id = m.user_id
		WHERE a.user_id = $1
			AND a.action = 'model_call'
			AND (a.duration_ms IS NULL OR a.cost IS NULL)
			AND m.source = 'desktop_direct'
			AND m.request_id = a.event_id`, userID)
	return err
}

// recordResourceUsage 把技能加载 / 专家拉起的审计事件回流成 resource_usage 记录。
//
// 为什么单独回流而不是查审计表：desktop_audit_event 是行为流水，会按保留策略清理，
// 且按 action 过滤后仍要解析 target。回流成事实表后统计只查一张小表，也便于
// 将来把「网关实测的连接器调用」并进来（source 区分）。
//
// 幂等键用审计 event_id（表上 UNIQUE）：离线重传不会重复计数。
func (s *Service) recordResourceUsage(ctx context.Context, userID string, events []auditEvent) error {
	type usageFact struct {
		eventID        string
		kind           string
		resourceName   string
		resourceSource *string
		usedAt         time.Time
	}
	pending := make([]usageFact, 0, len(events))
	for _, event := range events {
		var kind string
		switch event.Action {
		case "skill_use":
			kind = "skill"
		case "expert_use":
			kind = "expert"
		default:
			continue
		}
		// target 承载资源名（映射层写入，见 auditEventMapping.buildBehaviorAuditEvent）。
		if event.Target == nil || strings.TrimSpace(*event.Target) == "" {
			continue
		}
		fact := usageFact{
			eventID:      event.EventID,
			kind:         kind,
			resourceName: strings.TrimSpace(*event.Target),
			usedAt:       event.TS,
		}
		if kind == "skill" {
			if source := skillSourceOf(event.Details); source != nil {
				fact.resourceSource = source
			}
		}
		pending = append(pending, fact)
	}
	if len(pending) == 0 {
		return nil
	}
	for _, item := range pending {
		// ON CONFLICT 幂等：event_id 上有唯一约束，重复上报直接忽略。
		if _, err := s.pool.Exec(ctx, `
			INSERT INTO resource_usage (event_id, user_id, kind, resource_name, source, resource_source, used_at)
			VALUES ($1, $2::uuid, $3, $4, 'desktop_audit', $5, $6)
			ON CONFLICT (event_id) DO NOTHING`,
			item.eventID, userID, item.kind, item.resourceName, item.resourceSource, item.usedAt,
		); err != nil {
			return err
		}
	}
	return nil
}

// skillSourceOf 从审计事件的 details 取技能来源（remote = 服务端下发）。
// 形状不符或缺失一律返回 nil，不影响主流程。
func skillSourceOf(details json.RawMessage) *string {
	if len(details) == 0 {
		return nil
	}
	var parsed struct {
		SkillSource *string `json:"skillSource"`
	}
	if err := json.Unmarshal(details, &parsed); err != nil {
		return nil
	}
	if parsed.SkillSource == nil || strings.TrimSpace(*parsed.SkillSource) == "" {
		return nil
	}
	source := strings.TrimSpace(*parsed.SkillSource)
	return &source
}

// recordDirectUsage 把直连调用的审计事件回流成 model_calls 记录。
//
// 口径与网关一致：input_tokens 含缓存命中，cached_input_tokens 是其中命中部分。
// 失败调用同样回流（status=failed + error_code、不扣费），否则直连的失败率在报表里
// 永远是 0；只有成功且带 token 的事件才补扣积分。
// 幂等键用审计 event_id（写入 request_id），重复上报不会重复计。
func (s *Service) recordDirectUsage(ctx context.Context, userID string, events []auditEvent) error {
	type directUsage struct {
		eventID      string
		modelID      string
		sessionID    *string
		status       string
		errorCode    *string
		inputTokens  int64
		cachedTokens int64
		outputTokens int64
		startedAt    time.Time
		completedAt  time.Time
		durationMS   *int64
		billable     bool
	}
	pending := make([]directUsage, 0, len(events))
	for _, event := range events {
		if event.Action != "model_call" || event.DirectBaseURL == nil || event.Model == nil {
			continue
		}
		succeeded := event.Outcome == nil || *event.Outcome == "ok"
		if succeeded && event.InputTokens == nil && event.OutputTokens == nil {
			continue
		}
		var input, cached, output int64
		if event.InputTokens != nil {
			input = *event.InputTokens
		}
		if event.CacheReadTokens != nil {
			cached = *event.CacheReadTokens
		}
		if event.OutputTokens != nil {
			output = *event.OutputTokens
		}
		if cached > input {
			cached = input
		}
		// 网关口径：input_tokens 已包含缓存命中，这里保持同一语义。
		if input == 0 && cached > 0 {
			input = cached
		}
		// 失败且没有任何 token 的事件也要落一条明细，用于失败率与排查。
		if succeeded && input == 0 && output == 0 {
			continue
		}
		status := "failed"
		if succeeded {
			status = "succeeded"
		}
		errorCode := event.ErrorCode
		if !succeeded && errorCode == nil && event.Outcome != nil {
			errorCode = event.Outcome
		}
		completed := event.TS
		// 直连的耗时只能信客户端上报：协议里的 durationMs 是整次调用耗时。
		// 有值就回推出开始时间，没值就让起止时间相同（耗时在统计里按“无样本”处理）。
		started := completed
		if event.DurationMS != nil && *event.DurationMS > 0 {
			started = completed.Add(-time.Duration(*event.DurationMS) * time.Millisecond)
		}
		pending = append(pending, directUsage{
			eventID: event.EventID, modelID: *event.Model, sessionID: event.SessionID,
			status: status, errorCode: errorCode,
			inputTokens: input, cachedTokens: cached, outputTokens: output,
			startedAt: started, completedAt: completed, durationMS: event.DurationMS,
			billable: succeeded && (input > 0 || output > 0),
		})
	}
	if len(pending) == 0 {
		return nil
	}
	for _, item := range pending {
		// 幂等：同一审计事件只回流一次。model_calls 是分区表，无法只对
		// request_id 建唯一索引，这里先查后插。
		var exists bool
		if err := s.pool.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM model_calls
				WHERE source = 'desktop_direct' AND request_id = $1
			)`, item.eventID).Scan(&exists); err != nil {
			return err
		}
		if exists {
			continue
		}
		// 模型按 model_id 匹配；查不到（已删除或改名）就跳过，不伪造外键。
		// 会话 id 在审计里带 sess_ 前缀（model_calls 是 uuid 列），这里剥掉再转。
		if _, err := s.pool.Exec(ctx, `
			INSERT INTO model_calls (
				session_id, user_id, model_id, request_id, status, input_tokens,
				cached_input_tokens, output_tokens, cache_hit, error_code,
				started_at, completed_at, response_duration_ms, usage_known, source, client_type
			)
			SELECT NULLIF(regexp_replace($1::text, '^sess_', ''), '')::uuid, $2::uuid, m.id,
			       $3::text, $4::text, $5::bigint, $6::bigint, $7::bigint, $6::bigint > 0,
			       NULLIF($8::text, ''), $9::timestamptz, $10::timestamptz, $11::integer,
			       $12::boolean, 'desktop_direct', 'desktop'
			FROM models m
			WHERE m.model_id = $13::text AND m.deleted_at IS NULL
			ORDER BY m.created_at
			LIMIT 1`,
			nullableString(item.sessionID), userID, item.eventID, item.status,
			item.inputTokens, item.cachedTokens, item.outputTokens,
			nullableString(item.errorCode),
			item.startedAt, item.completedAt, nullableInt64(item.durationMS),
			item.billable, item.modelID,
		); err != nil {
			return err
		}
		if !item.billable {
			continue
		}
		// 直连用量事后补扣积分：直连不经网关，billing.Begin/Finish 不执行，
		// 余额不会自己下降——不补扣就等于额度闸门对直连永久失效。
		// 失败不回滚 model_calls（用量事实已记录），只记日志；下一条事件照常处理。
		if s.credits != nil {
			var sessionID string
			if item.sessionID != nil {
				sessionID = *item.sessionID
			}
			if err := s.credits.ChargeDirectUsage(ctx, billing.DirectUsage{
				UserID: userID, ModelID: item.modelID,
				SessionID: sessionID, Key: item.eventID,
				InputTokens: item.inputTokens, CachedTokens: item.cachedTokens,
				OutputTokens: item.outputTokens, OccurredAt: item.completedAt,
			}); err != nil {
				logging.Event(ctx, slog.Default(), slog.LevelWarn, "desktop_audit.direct_charge.failed",
					"直连用量补扣积分失败", "module", "desktop_audit", "operation", "ChargeDirectUsage",
					"event_id", item.eventID, "error", err)
			}
		}
	}
	return nil
}

type auditRecord struct {
	ID               int64           `json:"id"`
	EventID          string          `json:"eventId"`
	TS               time.Time       `json:"ts"`
	ReceivedAt       time.Time       `json:"receivedAt"`
	UserID           string          `json:"uid"`
	SessionID        *string         `json:"sessionId,omitempty"`
	SessionType      *string         `json:"sessionType,omitempty"`
	Action           string          `json:"action"`
	ToolName         *string         `json:"toolName,omitempty"`
	Target           *string         `json:"target,omitempty"`
	Outcome          *string         `json:"outcome,omitempty"`
	ApprovalDecision *string         `json:"approvalDecision,omitempty"`
	PolicyMode       *string         `json:"policyMode,omitempty"`
	DurationMS       *int64          `json:"durationMs,omitempty"`
	ErrorCode        *string         `json:"errorCode,omitempty"`
	Summary          *string         `json:"summary,omitempty"`
	Model            *string         `json:"model,omitempty"`
	Provider         *string         `json:"provider,omitempty"`
	InputTokens      *int64          `json:"inputTokens,omitempty"`
	OutputTokens     *int64          `json:"outputTokens,omitempty"`
	TotalTokens      *int64          `json:"totalTokens,omitempty"`
	Cost             *float64        `json:"cost,omitempty"`
	Currency         *string         `json:"currency,omitempty"`
	Details          json.RawMessage `json:"details,omitempty"`
	DirectBaseURL    *string         `json:"directBaseUrl,omitempty"`
}

type listParams struct {
	Page     int
	PageSize int
	Action   string
	UID      string
	From     *time.Time
	To       *time.Time
	// nil 表示不限用户范围；空切片表示当前角色没有任何可见成员。
	VisibleUsers []string
}

func (s *Service) listEvents(ctx context.Context, params listParams) ([]auditRecord, int64, error) {
	where, args := auditWhere(params)
	var total int64
	if err := s.pool.QueryRow(ctx, `SELECT count(*)::bigint FROM desktop_audit_event`+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	listArgs := append(append([]any{}, args...), params.PageSize, int64(params.Page-1)*int64(params.PageSize))
	rows, err := s.pool.Query(ctx, `SELECT `+auditColumns+` FROM desktop_audit_event`+where+
		fmt.Sprintf(` ORDER BY ts DESC, id DESC LIMIT $%d OFFSET $%d`, len(args)+1, len(args)+2), listArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]auditRecord, 0, params.PageSize)
	for rows.Next() {
		var (
			item    auditRecord
			cost    pgtype.Numeric
			details []byte
		)
		if err := rows.Scan(
			&item.ID, &item.EventID, &item.TS, &item.ReceivedAt, &item.UserID,
			&item.SessionID, &item.SessionType, &item.Action, &item.ToolName,
			&item.Target, &item.Outcome, &item.ApprovalDecision, &item.PolicyMode,
			&item.DurationMS, &item.ErrorCode, &item.Summary, &item.Model,
			&item.Provider, &item.InputTokens, &item.OutputTokens, &item.TotalTokens,
			&cost, &item.Currency, &details, &item.DirectBaseURL,
		); err != nil {
			return nil, 0, err
		}
		item.TS = item.TS.UTC()
		item.ReceivedAt = item.ReceivedAt.UTC()
		if cost.Valid {
			value, err := cost.Float64Value()
			if err != nil {
				return nil, 0, err
			}
			if value.Valid {
				item.Cost = &value.Float64
			}
		}
		if len(details) > 0 && string(details) != "null" {
			item.Details = json.RawMessage(append([]byte(nil), details...))
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

func auditWhere(params listParams) (string, []any) {
	conditions := make([]string, 0, 5)
	args := make([]any, 0, 5)
	add := func(expression string, value any) {
		args = append(args, value)
		conditions = append(conditions, fmt.Sprintf(expression, len(args)))
	}
	if params.Action != "" {
		add("action = $%d", params.Action)
	}
	if params.UID != "" {
		add("user_id = $%d", params.UID)
	}
	if params.VisibleUsers != nil {
		add("user_id = ANY($%d::text[])", params.VisibleUsers)
	}
	if params.From != nil {
		add("ts >= $%d", *params.From)
	}
	if params.To != nil {
		add("ts <= $%d", *params.To)
	}
	if len(conditions) == 0 {
		return "", args
	}
	return " WHERE " + strings.Join(conditions, " AND "), args
}

type auditCount struct {
	Key   string `json:"key"`
	Count int64  `json:"count"`
}

type auditStats struct {
	ByAction  []auditCount `json:"byAction"`
	ByOutcome []auditCount `json:"byOutcome"`
	ByUID     []auditCount `json:"byUid"`
}

// auditStats 按当前筛选条件聚合，口径与旧版 /desktop/audit?stats=1 一致：
// 事件数而非去重会话数，分组各自取 Top 50。
func (s *Service) auditStats(ctx context.Context, params listParams) (auditStats, error) {
	where, args := auditWhere(params)
	group := func(expression string) ([]auditCount, error) {
		rows, err := s.pool.Query(ctx, `SELECT `+expression+` AS key, count(*)::bigint AS n
			FROM desktop_audit_event`+where+` GROUP BY 1 ORDER BY n DESC, key LIMIT 50`, args...)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		items := make([]auditCount, 0, 8)
		for rows.Next() {
			var key *string
			var count int64
			if err = rows.Scan(&key, &count); err != nil {
				return nil, err
			}
			value := "(未记录)"
			if key != nil && *key != "" {
				value = *key
			}
			items = append(items, auditCount{Key: value, Count: count})
		}
		return items, rows.Err()
	}
	byAction, err := group("action")
	if err != nil {
		return auditStats{}, err
	}
	byOutcome, err := group("coalesce(nullif(outcome,''), '(未记录)')")
	if err != nil {
		return auditStats{}, err
	}
	byUID, err := group("user_id")
	if err != nil {
		return auditStats{}, err
	}
	return auditStats{ByAction: byAction, ByOutcome: byOutcome, ByUID: byUID}, nil
}

func nullableString(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}

func nullableInt64(value *int64) any {
	if value == nil {
		return nil
	}
	return *value
}

func nullableFloat(value *float64) any {
	if value == nil {
		return nil
	}
	return *value
}

func nullableJSON(value json.RawMessage) any {
	if value == nil {
		return nil
	}
	return value
}
