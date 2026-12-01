package legacymigrate

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// migrateAudit 迁移桌面审计历史与旧用量/登录归档。
//
// 分工：
//   - audit_event → desktop_audit_event（event_id 唯一，天然幂等）；
//   - usage_ledger → reactor_legacy_usage_ledger（新库没有等价事实表，
//     不伪造 model_calls，避免历史用量进入新计费与看板）；
//   - client_login → reactor_legacy_client_login（新看板登录数来自
//     browser_sessions/oauth_grants，旧记录只归档）。
func (r *Runner) migrateAudit(ctx context.Context) (StepResult, error) {
	result := StepResult{Name: StepAudit}
	audits, err := r.migrateAuditEvents(ctx)
	if err != nil {
		return result, err
	}
	result.Migrated += audits

	usage, err := r.archiveUsageLedger(ctx)
	if err != nil {
		return result, err
	}
	result.Migrated += usage

	logins, err := r.archiveClientLogins(ctx)
	if err != nil {
		return result, err
	}
	result.Migrated += logins
	return result, nil
}

// auditRow 是旧 audit_event 的投影。旧库没有「新库 detail 之外」的字段会被
// 收进 details.legacy，保证追溯信息不丢。
type auditRow struct {
	EventID         string
	TS              any
	UID             string
	SessionID       *string
	SessionType     *string
	Action          string
	ToolName        *string
	Target          *string
	Outcome         *string
	Approval        *string
	PolicyMode      *string
	DurationMS      *int32
	ErrorCode       *string
	Summary         *string
	Model           *string
	Provider        *string
	InputTokens     *int32
	OutputTokens    *int32
	TotalTokens     *int32
	Cost            *float64
	Currency        *string
	Details         []byte
	DeptID          *int32
	DeptPath        *string
	FilesTouched    *int32
	CacheRead       *int32
	CacheWrite      *int32
	CostReported    *float64
	CostSource      *string
	PricingSnapshot []byte
}

func (r *Runner) migrateAuditEvents(ctx context.Context) (int, error) {
	count := 0
	err := r.queryLegacy(ctx, `
		SELECT event_id, ts, uid, session_id, session_type, action, tool_name, target, outcome,
		       approval_decision, policy_mode, duration_ms, error_code, summary, model, provider,
		       input_tokens, output_tokens, total_tokens, cost, currency, details,
		       dept_id, dept_path, files_touched, cache_read_tokens, cache_write_tokens,
		       cost_reported, cost_source, pricing_snapshot
		FROM audit_event ORDER BY ts, id`, nil, func(rows pgx.Rows) error {
		var a auditRow
		if err := rows.Scan(&a.EventID, &a.TS, &a.UID, &a.SessionID, &a.SessionType, &a.Action,
			&a.ToolName, &a.Target, &a.Outcome, &a.Approval, &a.PolicyMode, &a.DurationMS,
			&a.ErrorCode, &a.Summary, &a.Model, &a.Provider, &a.InputTokens, &a.OutputTokens,
			&a.TotalTokens, &a.Cost, &a.Currency, &a.Details, &a.DeptID, &a.DeptPath,
			&a.FilesTouched, &a.CacheRead, &a.CacheWrite, &a.CostReported, &a.CostSource,
			&a.PricingSnapshot); err != nil {
			return err
		}
		if r.opts.DryRun {
			count++
			return nil
		}
		details, err := mergeLegacyDetails(a)
		if err != nil {
			return err
		}
		inserted, err := r.upsert(ctx, `
			INSERT INTO desktop_audit_event (event_id, ts, user_id, session_id, session_type,
				action, tool_name, target, outcome, approval_decision, policy_mode, duration_ms,
				error_code, summary, model, provider, input_tokens, output_tokens, total_tokens,
				cost, currency, details)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
				$17, $18, $19, $20, $21, $22::jsonb)
			ON CONFLICT (event_id) DO NOTHING`,
			a.EventID, a.TS, a.UID, a.SessionID, a.SessionType, a.Action, a.ToolName, a.Target,
			a.Outcome, a.Approval, a.PolicyMode, a.DurationMS, a.ErrorCode,
			truncate(deref(a.Summary), 500), a.Model, a.Provider, a.InputTokens, a.OutputTokens,
			a.TotalTokens, a.Cost, a.Currency, details)
		if err != nil {
			return err
		}
		if inserted {
			count++
		}
		return nil
	})
	return count, err
}

// mergeLegacyDetails 把新库没有独立列、但旧库有的字段并入 details.legacy。
func mergeLegacyDetails(a auditRow) (string, error) {
	base := "{}"
	if len(a.Details) > 0 {
		base = string(a.Details)
	}
	legacy := map[string]any{}
	if a.DeptID != nil {
		legacy["dept_id"] = *a.DeptID
	}
	if a.DeptPath != nil && *a.DeptPath != "" {
		legacy["dept_path"] = *a.DeptPath
	}
	if a.FilesTouched != nil {
		legacy["files_touched"] = *a.FilesTouched
	}
	if a.CacheRead != nil {
		legacy["cache_read_tokens"] = *a.CacheRead
	}
	if a.CacheWrite != nil {
		legacy["cache_write_tokens"] = *a.CacheWrite
	}
	if a.CostReported != nil {
		legacy["cost_reported"] = *a.CostReported
	}
	if a.CostSource != nil && *a.CostSource != "" {
		legacy["cost_source"] = *a.CostSource
	}
	if len(a.PricingSnapshot) > 0 {
		legacy["pricing_snapshot"] = string(a.PricingSnapshot)
	}
	if len(legacy) == 0 {
		return base, nil
	}
	merged, err := mergeJSONObject(base, "legacy", legacy)
	if err != nil {
		return "", err
	}
	return merged, nil
}

func (r *Runner) archiveUsageLedger(ctx context.Context) (int, error) {
	count := 0
	err := r.queryLegacy(ctx, `
		SELECT id, request_id, ts, subject_kind, uid, dept_id, dept_path, model, provider,
		       api_shape, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
		       total_tokens, cost, cost_source, currency, pricing_snapshot, outcome, http_status
		FROM usage_ledger ORDER BY id`, nil, func(rows pgx.Rows) error {
		var (
			id                           int64
			requestID                    string
			ts                           any
			subjectKind, uid, deptPath   *string
			deptID                       *int32
			model, provider, apiShape    *string
			inputTokens, outputTokens    *int32
			cacheRead, cacheWrite, total *int32
			cost                         *float64
			costSource, currency         *string
			pricing                      []byte
			outcome                      *string
			httpStatus                   *int32
		)
		if err := rows.Scan(&id, &requestID, &ts, &subjectKind, &uid, &deptID, &deptPath,
			&model, &provider, &apiShape, &inputTokens, &outputTokens, &cacheRead, &cacheWrite,
			&total, &cost, &costSource, &currency, &pricing, &outcome, &httpStatus); err != nil {
			return err
		}
		if r.opts.DryRun {
			count++
			return nil
		}
		pricingText := "null"
		if len(pricing) > 0 {
			pricingText = string(pricing)
		}
		inserted, err := r.upsert(ctx, `
			INSERT INTO reactor_legacy_usage_ledger (legacy_id, request_id, ts, subject_kind, uid,
				dept_id, dept_path, model, provider, api_shape, input_tokens, output_tokens,
				cache_read_tokens, cache_write_tokens, total_tokens, cost, cost_source, currency,
				pricing_snapshot, outcome, http_status)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17,
				$18, $19::jsonb, $20, $21)
			ON CONFLICT (legacy_id) DO NOTHING`,
			id, requestID, ts, subjectKind, uid, deptID, deptPath, model, provider, apiShape,
			inputTokens, outputTokens, cacheRead, cacheWrite, total, cost, costSource, currency,
			pricingText, outcome, httpStatus)
		if err != nil {
			return err
		}
		if inserted {
			count++
		}
		return nil
	})
	return count, err
}

func (r *Runner) archiveClientLogins(ctx context.Context) (int, error) {
	count := 0
	err := r.queryLegacy(ctx, `
		SELECT id, uid, dept_id, dept_path, platform, client_version, user_agent, ip,
		       logged_in_at, last_seen_at
		FROM client_login ORDER BY id`, nil, func(rows pgx.Rows) error {
		var (
			id                           int64
			uid, deptPath, platform      *string
			deptID                       *int32
			clientVersion, userAgent, ip *string
			loggedInAt, lastSeenAt       any
		)
		if err := rows.Scan(&id, &uid, &deptID, &deptPath, &platform, &clientVersion, &userAgent,
			&ip, &loggedInAt, &lastSeenAt); err != nil {
			return err
		}
		if r.opts.DryRun {
			count++
			return nil
		}
		inserted, err := r.upsert(ctx, `
			INSERT INTO reactor_legacy_client_login (legacy_id, uid, dept_id, dept_path, platform,
				client_version, user_agent, ip, logged_in_at, last_seen_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
			ON CONFLICT (legacy_id) DO NOTHING`,
			id, uid, deptID, deptPath, platform, clientVersion, userAgent, ip, loggedInAt, lastSeenAt)
		if err != nil {
			return err
		}
		if inserted {
			count++
		}
		return nil
	})
	return count, err
}

// mergeJSONObject 把 extra 合并进 base 的顶层键，返回 JSON 文本。
func mergeJSONObject(base, key string, value any) (string, error) {
	decoded := map[string]any{}
	if err := jsonUnmarshalObject(base, &decoded); err != nil {
		return "", err
	}
	decoded[key] = value
	return jsonMarshal(decoded)
}

var _ = fmt.Sprintf
