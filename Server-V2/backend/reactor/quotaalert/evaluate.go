package reactorquotaalert

import (
	"context"
	"fmt"
	"math/big"
	"time"
)

type evaluationResult struct {
	Matched  int
	Inserted int64
}

type alertCandidate struct {
	RuleID           string
	UserID           string
	PeriodStart      time.Time
	ThresholdPercent int
	Quota            string
	Balance          string
}

const alertCandidateQuery = `
WITH RECURSIVE group_scope AS (
	SELECT r.id AS rule_id, g.id AS group_id, 0 AS depth
	FROM quota_alert_rule AS r
	JOIN groups AS g ON g.id = r.scope_id AND g.deleted_at IS NULL
	WHERE r.enabled AND r.scope_type = 'group'
	UNION ALL
	SELECT gs.rule_id, g.id, gs.depth + 1
	FROM group_scope AS gs
	JOIN groups AS g ON g.parent_id = gs.group_id AND g.deleted_at IS NULL
	WHERE gs.depth < 100
),
current_accounts AS (
	SELECT DISTINCT ON (a.user_id)
		a.user_id,
		a.period_start_at,
		a.quota::text AS quota,
		a.balance::text AS balance
	FROM credit_accounts AS a
	JOIN users AS u ON u.id = a.user_id AND u.deleted_at IS NULL
	WHERE a.period_start_at <= $1 AND a.period_end_at > $1
	ORDER BY a.user_id, a.period_start_at DESC, a.id DESC
)
SELECT r.id::text, a.user_id::text, a.period_start_at, r.threshold_percent, a.quota, a.balance
FROM quota_alert_rule AS r
JOIN current_accounts AS a
  ON r.scope_type = 'all'
  OR (r.scope_type = 'user' AND r.scope_id = a.user_id)
  OR (
		r.scope_type = 'group'
		AND EXISTS (
			SELECT 1
			FROM group_scope AS gs
			JOIN group_users AS gu ON gu.group_id = gs.group_id
			WHERE gs.rule_id = r.id
			  AND gu.user_id = a.user_id
			  AND gu.removed_at IS NULL
		)
	)
WHERE r.enabled
ORDER BY r.id, a.user_id`

func (s *Service) evaluate(ctx context.Context) (evaluationResult, error) {
	if s.pool == nil {
		return evaluationResult{}, nil
	}
	rows, err := s.pool.Query(ctx, alertCandidateQuery, s.now())
	if err != nil {
		return evaluationResult{}, err
	}
	candidates := make([]alertCandidate, 0)
	for rows.Next() {
		var item alertCandidate
		if err := rows.Scan(
			&item.RuleID,
			&item.UserID,
			&item.PeriodStart,
			&item.ThresholdPercent,
			&item.Quota,
			&item.Balance,
		); err != nil {
			rows.Close()
			return evaluationResult{}, err
		}
		candidates = append(candidates, item)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return evaluationResult{}, err
	}
	rows.Close()

	result := evaluationResult{Matched: len(candidates)}
	for _, item := range candidates {
		percent, reached, err := thresholdDecision(item.Quota, item.Balance, item.ThresholdPercent)
		if err != nil {
			return result, err
		}
		if !reached {
			continue
		}
		tag, err := s.pool.Exec(ctx, `
			INSERT INTO quota_alert_event (
				rule_id, user_id, period_start, threshold_percent, percent, quota, balance
			) VALUES ($1::uuid, $2::uuid, $3, $4, $5::numeric, $6::numeric, $7::numeric)
			ON CONFLICT (rule_id, user_id, period_start, threshold_percent) DO NOTHING`,
			item.RuleID,
			item.UserID,
			item.PeriodStart,
			item.ThresholdPercent,
			percent,
			item.Quota,
			item.Balance,
		)
		if err != nil {
			return result, err
		}
		result.Inserted += tag.RowsAffected()
	}
	return result, nil
}

func thresholdDecision(quotaText, balanceText string, threshold int) (string, bool, error) {
	quota, ok := new(big.Rat).SetString(quotaText)
	if !ok {
		return "", false, fmt.Errorf("额度格式无效: %q", quotaText)
	}
	balance, ok := new(big.Rat).SetString(balanceText)
	if !ok {
		return "", false, fmt.Errorf("余额格式无效: %q", balanceText)
	}
	if quota.Sign() <= 0 {
		return "0.00", false, nil
	}
	percent := new(big.Rat).Sub(quota, balance)
	percent.Mul(percent, big.NewRat(100, 1))
	percent.Quo(percent, quota)
	reached := percent.Cmp(new(big.Rat).SetInt64(int64(threshold))) >= 0
	return formatPercent(percent), reached, nil
}

// formatPercent 按四舍五入保留两位小数，避免先把数据库值转成浮点数。
func formatPercent(value *big.Rat) string {
	scaled := new(big.Rat).Mul(value, big.NewRat(100, 1))
	quotient := new(big.Int)
	remainder := new(big.Int)
	quotient.QuoRem(scaled.Num(), scaled.Denom(), remainder)
	absoluteRemainder := new(big.Int).Abs(remainder)
	twiceRemainder := new(big.Int).Lsh(absoluteRemainder, 1)
	if twiceRemainder.Cmp(scaled.Denom()) >= 0 {
		if scaled.Sign() < 0 {
			quotient.Sub(quotient, big.NewInt(1))
		} else {
			quotient.Add(quotient, big.NewInt(1))
		}
	}
	negative := quotient.Sign() < 0
	absolute := new(big.Int).Abs(quotient)
	text := absolute.String()
	for len(text) < 3 {
		text = "0" + text
	}
	text = text[:len(text)-2] + "." + text[len(text)-2:]
	if negative && absolute.Sign() != 0 {
		text = "-" + text
	}
	return text
}
