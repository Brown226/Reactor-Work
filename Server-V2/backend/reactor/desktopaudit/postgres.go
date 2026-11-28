package reactordesktoppaudit

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
)

const auditColumns = `id, event_id, ts, received_at, user_id, session_id, session_type,
	action, tool_name, target, outcome, approval_decision, policy_mode, duration_ms,
	error_code, summary, model, provider, input_tokens, output_tokens, total_tokens,
	cost, currency, details`

func (s *Service) insertBatch(ctx context.Context, userID string, events []auditEvent) (int, error) {
	args := make([]any, 0, len(events)*22)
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
		)
		placeholders := make([]string, 22)
		for index := range placeholders {
			placeholders[index] = "$" + strconv.Itoa(start+index+1)
		}
		tuples = append(tuples, "("+strings.Join(placeholders, ",")+")")
	}
	rows, err := s.pool.Query(ctx, `
		INSERT INTO desktop_audit_event (
			event_id, ts, user_id, session_id, session_type, action, tool_name, target,
			outcome, approval_decision, policy_mode, duration_ms, error_code, summary,
			model, provider, input_tokens, output_tokens, total_tokens, cost, currency, details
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
	return inserted, rows.Err()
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
			&cost, &item.Currency, &details,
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
