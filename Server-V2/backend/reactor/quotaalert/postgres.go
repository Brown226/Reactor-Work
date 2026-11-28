package reactorquotaalert

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type Rule struct {
	ID               string    `json:"id"`
	ScopeType        string    `json:"scopeType"`
	ScopeID          *string   `json:"scopeId"`
	ThresholdPercent int       `json:"thresholdPercent"`
	Enabled          bool      `json:"enabled"`
	CreatedByUserID  *string   `json:"createdByUserId"`
	CreatedAt        time.Time `json:"createdAt"`
	UpdatedAt        time.Time `json:"updatedAt"`
}

type AlertEvent struct {
	ID               string     `json:"id"`
	RuleID           string     `json:"ruleId"`
	UserID           string     `json:"userId"`
	PeriodStart      time.Time  `json:"periodStart"`
	ThresholdPercent int        `json:"thresholdPercent"`
	Percent          string     `json:"percent"`
	Quota            string     `json:"quota"`
	Balance          string     `json:"balance"`
	CreatedAt        time.Time  `json:"createdAt"`
	AcknowledgedAt   *time.Time `json:"acknowledgedAt"`
}

type rulePatch struct {
	ScopeType        string
	ScopeID          *string
	ThresholdPercent int
	Enabled          bool
}

type rowScanner interface {
	Scan(...any) error
}

const ruleColumns = `
	id::text,
	scope_type,
	scope_id::text,
	threshold_percent,
	enabled,
	created_by_user_id::text,
	created_at,
	updated_at`

const alertColumns = `
	e.id::text,
	e.rule_id::text,
	e.user_id::text,
	e.period_start,
	e.threshold_percent,
	e.percent::text,
	e.quota::text,
	e.balance::text,
	e.created_at,
	e.acknowledged_at`

func scanRule(row rowScanner) (Rule, error) {
	var item Rule
	err := row.Scan(
		&item.ID,
		&item.ScopeType,
		&item.ScopeID,
		&item.ThresholdPercent,
		&item.Enabled,
		&item.CreatedByUserID,
		&item.CreatedAt,
		&item.UpdatedAt,
	)
	return item, err
}

func scanAlert(row rowScanner) (AlertEvent, error) {
	var item AlertEvent
	err := row.Scan(
		&item.ID,
		&item.RuleID,
		&item.UserID,
		&item.PeriodStart,
		&item.ThresholdPercent,
		&item.Percent,
		&item.Quota,
		&item.Balance,
		&item.CreatedAt,
		&item.AcknowledgedAt,
	)
	return item, err
}

func nullableString(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}

func (s *Service) listRules(ctx context.Context) ([]Rule, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT `+ruleColumns+` FROM quota_alert_rule ORDER BY created_at DESC, id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]Rule, 0)
	for rows.Next() {
		item, err := scanRule(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Service) loadRule(ctx context.Context, id string) (*Rule, error) {
	item, err := scanRule(s.pool.QueryRow(ctx,
		`SELECT `+ruleColumns+` FROM quota_alert_rule WHERE id = $1::uuid`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &item, nil
}

func (s *Service) createRule(ctx context.Context, value scope, threshold int, enabled bool, actor *string) (Rule, error) {
	item, err := scanRule(s.pool.QueryRow(ctx, `
		INSERT INTO quota_alert_rule (
			scope_type, scope_id, threshold_percent, enabled, created_by_user_id
		) VALUES ($1, $2::uuid, $3, $4, $5::uuid)
		RETURNING `+ruleColumns,
		value.Type, nullableString(value.ID), threshold, enabled, nullableString(actor),
	))
	if err != nil {
		return Rule{}, mapRuleError(err)
	}
	return item, nil
}

func (s *Service) updateRule(ctx context.Context, id string, patch rulePatch) (Rule, error) {
	item, err := scanRule(s.pool.QueryRow(ctx, `
		UPDATE quota_alert_rule
		SET scope_type = $2,
		    scope_id = $3::uuid,
		    threshold_percent = $4,
		    enabled = $5,
		    updated_at = clock_timestamp()
		WHERE id = $1::uuid
		RETURNING `+ruleColumns,
		id, patch.ScopeType, nullableString(patch.ScopeID), patch.ThresholdPercent, patch.Enabled,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return Rule{}, resource.NotFound
	}
	if err != nil {
		return Rule{}, mapRuleError(err)
	}
	return item, nil
}

func (s *Service) deleteRule(ctx context.Context, id string) (bool, error) {
	tag, err := s.pool.Exec(ctx, `DELETE FROM quota_alert_rule WHERE id = $1::uuid`, id)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (s *Service) validateScopeTarget(ctx context.Context, value scope) error {
	switch value.Type {
	case "all":
		return nil
	case "group":
		var exists bool
		if err := s.pool.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM groups WHERE id = $1::uuid AND deleted_at IS NULL)`,
			nullableString(value.ID),
		).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return resource.Invalid("scopeId 指向的分组不存在")
		}
	case "user":
		var exists bool
		if err := s.pool.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM users WHERE id = $1::uuid AND deleted_at IS NULL)`,
			nullableString(value.ID),
		).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return resource.Invalid("scopeId 指向的用户不存在")
		}
	}
	return nil
}

func mapRuleError(err error) error {
	var databaseErr *pgconn.PgError
	if errors.As(err, &databaseErr) && databaseErr.Code == "23505" {
		return &resource.Error{
			Status:  409,
			Code:    "quota_alert_rule_exists",
			Message: "相同范围与阈值的预警规则已存在",
		}
	}
	return err
}

func alertWhere(filter alertFilter) (string, []any) {
	clauses := make([]string, 0, 3)
	args := make([]any, 0, 3)
	if filter.RuleID != nil {
		args = append(args, *filter.RuleID)
		clauses = append(clauses, fmt.Sprintf("e.rule_id = $%d::uuid", len(args)))
	}
	if filter.UserID != nil {
		args = append(args, *filter.UserID)
		clauses = append(clauses, fmt.Sprintf("e.user_id = $%d::uuid", len(args)))
	}
	if filter.Acknowledged != nil {
		if *filter.Acknowledged {
			clauses = append(clauses, "e.acknowledged_at IS NOT NULL")
		} else {
			clauses = append(clauses, "e.acknowledged_at IS NULL")
		}
	}
	if len(clauses) == 0 {
		return "", args
	}
	return " WHERE " + strings.Join(clauses, " AND "), args
}

func (s *Service) listAlerts(ctx context.Context, filter alertFilter) ([]AlertEvent, int64, error) {
	where, args := alertWhere(filter)
	var total int64
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM quota_alert_event AS e`+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	queryArgs := append(append([]any{}, args...), filter.PageSize, (filter.Page-1)*filter.PageSize)
	rows, err := s.pool.Query(ctx,
		`SELECT `+alertColumns+` FROM quota_alert_event AS e`+where+
			fmt.Sprintf(` ORDER BY e.created_at DESC, e.id DESC LIMIT $%d OFFSET $%d`, len(args)+1, len(args)+2),
		queryArgs...,
	)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]AlertEvent, 0, filter.PageSize)
	for rows.Next() {
		item, err := scanAlert(rows)
		if err != nil {
			return nil, 0, err
		}
		items = append(items, item)
	}
	return items, total, rows.Err()
}

func (s *Service) listUserAlerts(ctx context.Context, userID string) ([]AlertEvent, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT `+alertColumns+`
		 FROM quota_alert_event AS e
		 WHERE e.user_id = $1::uuid AND e.acknowledged_at IS NULL
		 ORDER BY e.created_at DESC, e.id DESC`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]AlertEvent, 0)
	for rows.Next() {
		item, err := scanAlert(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Service) acknowledgeAlert(ctx context.Context, id string) (AlertEvent, error) {
	item, err := scanAlert(s.pool.QueryRow(ctx, `
		UPDATE quota_alert_event AS e
		SET acknowledged_at = COALESCE(acknowledged_at, clock_timestamp())
		WHERE id = $1::uuid
		RETURNING `+alertColumns,
		id,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return AlertEvent{}, resource.NotFound
	}
	if err != nil {
		return AlertEvent{}, err
	}
	return item, nil
}
