package reactorplatformops

import (
	"context"
	"fmt"
	"math"
	"math/big"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/rootgroup"
)

func platformBucketSQL(alias string) string {
	return fmt.Sprintf(`CASE
		WHEN %[1]s.client_type = 'desktop' THEN 'desktop'
		WHEN %[1]s.client_type = 'web' THEN 'web'
		ELSE 'untagged'
	END`, alias)
}

// platformSQL 给模型调用归类：优先用调用自带的 client_type（新数据），
// 没有时回退到会话归属（历史数据），都缺失才计未打标。
func platformSQL() string {
	return `CASE
		WHEN mc.client_type = 'desktop' THEN 'desktop'
		WHEN mc.client_type = 'web' THEN 'web'
		WHEN mc.client_type IS NOT NULL THEN 'untagged'
		WHEN s.client_type = 'desktop' THEN 'desktop'
		WHEN s.client_type = 'web' THEN 'web'
		ELSE 'untagged'
	END`
}

// creditPlatformSQL 给已结算模型交易归类。交易本身没有 client_type 列，
// 但结算时写入的 usage 里带有调用来源（见 billing.UpsertModelCall），
// 用它保持交易与调用落在同一个桶，历史交易仍回退到会话归属。
func creditPlatformSQL() string {
	return `CASE
		WHEN bt.usage->>'client_type' = 'desktop' THEN 'desktop'
		WHEN bt.usage->>'client_type' = 'web' THEN 'web'
		WHEN bt.usage->>'client_type' IS NOT NULL THEN 'untagged'
		WHEN s.client_type = 'desktop' THEN 'desktop'
		WHEN s.client_type = 'web' THEN 'web'
		ELSE 'untagged'
	END`
}

func sessionActivitySQL() string {
	return `
	SELECT s.id,
	       s.owner_user_id,
	       s.client_type,
	       s.group_id,
	       s.client_version,
	       s.started_at,
	       COALESCE(s.last_active_at, s.started_at) AS last_active_at,
	       ` + platformBucketSQL("s") + ` AS platform
	FROM sessions AS s
	WHERE s.deleted_at IS NULL
	  AND s.purged_at IS NULL
	  AND NOT s.placeholder
	  AND (
	    (s.started_at >= $1 AND s.started_at < $2)
	    OR (COALESCE(s.last_active_at, s.started_at) >= $1 AND COALESCE(s.last_active_at, s.started_at) < $2)
	    OR EXISTS (
	      SELECT 1 FROM model_calls AS c
	      WHERE c.session_id = s.id AND c.started_at >= $1 AND c.started_at < $2
	    )
	  )`
}

func (s *Service) loadCoverage(ctx context.Context, w window) (Coverage, error) {
	var since *time.Time
	err := s.pool.QueryRow(ctx, `
		SELECT LEAST(
			(SELECT min(started_at) FROM sessions WHERE deleted_at IS NULL AND purged_at IS NULL),
			(SELECT min(started_at) FROM model_calls),
			(SELECT min(occurred_at) FROM audits)
		)`).Scan(&since)
	if err != nil {
		return Coverage{}, err
	}
	if since != nil {
		value := since.UTC()
		since = &value
	}
	var ratio float64
	err = s.pool.QueryRow(ctx, `
		SELECT COALESCE(
			count(*) FILTER (WHERE platform = 'untagged')::float8 / NULLIF(count(*), 0),
			0
		)::float8
		FROM (
			SELECT `+platformSQL()+` AS platform
			FROM model_calls AS mc
			LEFT JOIN sessions AS s ON s.id = mc.session_id
			WHERE mc.started_at >= $1 AND mc.started_at < $2
		) AS tagged`, w.From, w.To).Scan(&ratio)
	if err != nil {
		return Coverage{}, err
	}
	return Coverage{Since: since, UntaggedRatio: round(ratio, 4)}, nil
}

func emptyBuckets() map[string]Bucket {
	return map[string]Bucket{
		"desktop":  {Credits: "0.000000"},
		"web":      {Credits: "0.000000"},
		"untagged": {Credits: "0.000000"},
	}
}

func (s *Service) loadOverviewBuckets(ctx context.Context, w window) (map[string]Bucket, error) {
	// 平台活跃用户按窗口内最后活动归属一个桶，保证三桶相加等去重用户数。
	query := `
		WITH
		call_stats AS (
			SELECT ` + platformSQL() + ` AS platform,
			       count(*)::bigint AS requests,
			       count(*) FILTER (WHERE mc.status = 'succeeded')::bigint AS successful_calls,
			       count(*) FILTER (WHERE mc.status IN ('succeeded', 'failed', 'cancelled'))::bigint AS completed_calls,
			       COALESCE(sum(CASE WHEN mc.usage_known THEN mc.input_tokens + mc.output_tokens ELSE 0 END), 0)::bigint AS tokens,
			       count(*) FILTER (WHERE NOT mc.usage_known)::bigint AS usage_unknown_calls
			FROM model_calls AS mc
			LEFT JOIN sessions AS s ON s.id = mc.session_id
			WHERE mc.started_at >= $1 AND mc.started_at < $2
			GROUP BY 1
		),
		credit_stats AS (
			SELECT ` + creditPlatformSQL() + ` AS platform,
			       COALESCE(sum(COALESCE(bt.amount, 0)), 0)::numeric(24, 6)::text AS credits
			FROM billing_transactions AS bt
			LEFT JOIN sessions AS s ON s.id = bt.session_id
			WHERE bt.category = 'model'
			  AND bt.status = 'settled'
			  AND bt.started_at >= $1::timestamptz - interval '7 days'
			  AND COALESCE(bt.completed_at, bt.started_at) >= $1::timestamptz
			  AND COALESCE(bt.completed_at, bt.started_at) < $2::timestamptz
			GROUP BY 1
		),
		login_stats AS (
			SELECT 'web'::text AS platform, count(*)::bigint AS logins
			FROM browser_sessions AS bs
			WHERE bs.created_at >= $1 AND bs.created_at < $2
			UNION ALL
			SELECT 'desktop'::text, count(*)::bigint
			FROM oauth_grants AS og
			WHERE og.client_id = 'monkeyai-desktop'
			  AND og.purpose = 'user'
			  AND og.created_at >= $1 AND og.created_at < $2
			UNION ALL
			SELECT 'untagged'::text, count(*)::bigint
			FROM oauth_grants AS og
			WHERE og.client_id = 'monkeyai-mobile'
			  AND og.purpose = 'user'
			  AND og.created_at >= $1 AND og.created_at < $2
		),
		session_activity AS (` + sessionActivitySQL() + `),
		session_stats AS (
			SELECT platform,
			       count(*)::bigint AS sessions,
			       COALESCE(avg(EXTRACT(EPOCH FROM (last_active_at - started_at)) / 60.0)
			           FILTER (WHERE last_active_at >= started_at), 0)::float8 AS avg_session_minutes
			FROM session_activity
			GROUP BY platform
		),
		activity AS (
			SELECT owner_user_id AS user_id, platform, last_active_at AS at
			FROM session_activity
			UNION ALL
			SELECT mc.user_id, ` + platformSQL() + `, mc.started_at
			FROM model_calls AS mc
			LEFT JOIN sessions AS s ON s.id = mc.session_id
			WHERE mc.started_at >= $1 AND mc.started_at < $2
			UNION ALL
			SELECT a.actor_user_id, 'web'::text, a.occurred_at
			FROM audits AS a
			WHERE a.actor_user_id IS NOT NULL
			  AND a.occurred_at >= $1 AND a.occurred_at < $2
		),
		active_stats AS (
			SELECT platform, count(*)::bigint AS active_users
			FROM (
				SELECT DISTINCT ON (user_id) user_id, platform
				FROM activity
				ORDER BY user_id, at DESC, platform
			) AS latest
			GROUP BY platform
		)
		SELECT p.platform,
		       COALESCE(a.active_users, 0)::bigint,
		       COALESCE(l.logins, 0)::bigint,
		       COALESCE(c.requests, 0)::bigint,
		       COALESCE(c.tokens, 0)::bigint,
		       COALESCE(c.usage_unknown_calls, 0)::bigint,
		       COALESCE(c.successful_calls, 0)::bigint,
		       COALESCE(c.completed_calls, 0)::bigint,
		       COALESCE(cr.credits, '0.000000') AS credits,
		       COALESCE(ss.sessions, 0)::bigint,
		       COALESCE(ss.avg_session_minutes, 0)::float8
		FROM (VALUES ('desktop'), ('web'), ('untagged')) AS p(platform)
		LEFT JOIN active_stats AS a ON a.platform = p.platform
		LEFT JOIN login_stats AS l ON l.platform = p.platform
		LEFT JOIN call_stats AS c ON c.platform = p.platform
		LEFT JOIN credit_stats AS cr ON cr.platform = p.platform
		LEFT JOIN session_stats AS ss ON ss.platform = p.platform
		ORDER BY CASE p.platform WHEN 'desktop' THEN 1 WHEN 'web' THEN 2 ELSE 3 END`

	rows, err := s.pool.Query(ctx, query, w.From, w.To)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	buckets := emptyBuckets()
	for rows.Next() {
		var (
			item     Bucket
			platform string
		)
		if err := rows.Scan(
			&platform,
			&item.ActiveUsers,
			&item.Logins,
			&item.Requests,
			&item.Tokens,
			&item.UsageUnknownCalls,
			&item.SuccessfulCalls,
			&item.CompletedCalls,
			&item.Credits,
			&item.Sessions,
			&item.AvgSessionMinutes,
		); err != nil {
			return nil, err
		}
		item.SuccessRate = successRate(item.SuccessfulCalls, item.CompletedCalls)
		item.AvgSessionMinutes = round(item.AvgSessionMinutes, 2)
		buckets[platform] = item
	}
	return buckets, rows.Err()
}

func (s *Service) loadOverview(ctx context.Context, w window) (Overview, error) {
	coverage, err := s.loadCoverage(ctx, w)
	if err != nil {
		return Overview{}, err
	}
	buckets, err := s.loadOverviewBuckets(ctx, w)
	if err != nil {
		return Overview{}, err
	}
	totals, err := totalBuckets(buckets)
	if err != nil {
		return Overview{}, err
	}
	return Overview{
		GeneratedAt: s.generatedAt(),
		Range:       w.Range,
		From:        w.From,
		To:          w.To,
		TimeZone:    s.location().String(),
		Coverage:    coverage,
		Approximation: Approximation{
			Active:        true,
			UsagePlatform: "model-call-client-type",
			Presence:      "recent-login-endpoint-or-live-session",
		},
		Desktop:  buckets["desktop"],
		Web:      buckets["web"],
		Untagged: buckets["untagged"],
		Totals:   totals,
	}, nil
}

func totalBuckets(buckets map[string]Bucket) (Bucket, error) {
	total := Bucket{Credits: "0.000000"}
	credits := new(big.Rat)
	weightedMinutes := 0.0
	for _, bucket := range buckets {
		total.ActiveUsers += bucket.ActiveUsers
		total.Logins += bucket.Logins
		total.Requests += bucket.Requests
		total.Tokens += bucket.Tokens
		total.Sessions += bucket.Sessions
		total.SuccessfulCalls += bucket.SuccessfulCalls
		total.CompletedCalls += bucket.CompletedCalls
		total.UsageUnknownCalls += bucket.UsageUnknownCalls
		weightedMinutes += bucket.AvgSessionMinutes * float64(bucket.Sessions)
		if err := addCredits(credits, bucket.Credits); err != nil {
			return Bucket{}, err
		}
	}
	if total.Sessions > 0 {
		total.AvgSessionMinutes = round(weightedMinutes/float64(total.Sessions), 2)
	}
	total.SuccessRate = successRate(total.SuccessfulCalls, total.CompletedCalls)
	total.Credits = formatCredits(credits)
	return total, nil
}

func (s *Service) loadSeries(ctx context.Context, w window, metric, interval string) (map[string][]SeriesPoint, error) {
	var query string
	switch metric {
	case "active":
		query = `
			WITH activity AS (
				SELECT owner_user_id AS user_id, platform, last_active_at AS at
				FROM (` + sessionActivitySQL() + `) AS session_activity
				UNION ALL
				SELECT mc.user_id, ` + platformSQL() + `, mc.started_at
				FROM model_calls AS mc
				LEFT JOIN sessions AS s ON s.id = mc.session_id
				WHERE mc.started_at >= $1 AND mc.started_at < $2
				UNION ALL
				SELECT a.actor_user_id, 'web'::text, a.occurred_at
				FROM audits AS a
				WHERE a.actor_user_id IS NOT NULL
				  AND a.occurred_at >= $1 AND a.occurred_at < $2
			)
			SELECT (date_trunc($3, at AT TIME ZONE $4) AT TIME ZONE $4) AS bucket,
			       platform,
			       count(DISTINCT user_id)::float8 AS value
			FROM activity
			WHERE at >= $1 AND at < $2
			GROUP BY 1, 2
			ORDER BY 1, 2`
	case "requests", "tokens":
		value := "count(*)::float8"
		if metric == "tokens" {
			value = "COALESCE(sum(CASE WHEN mc.usage_known THEN mc.input_tokens + mc.output_tokens ELSE 0 END), 0)::float8"
		}
		query = `
			SELECT (date_trunc($3, mc.started_at AT TIME ZONE $4) AT TIME ZONE $4) AS bucket,
			       ` + platformSQL() + ` AS platform,
			       ` + value + ` AS value
			FROM model_calls AS mc
			LEFT JOIN sessions AS s ON s.id = mc.session_id
			WHERE mc.started_at >= $1 AND mc.started_at < $2
			GROUP BY 1, 2
			ORDER BY 1, 2`
	case "credits":
		query = `
			SELECT (date_trunc($3, COALESCE(bt.completed_at, bt.started_at) AT TIME ZONE $4) AT TIME ZONE $4) AS bucket,
			       ` + creditPlatformSQL() + ` AS platform,
			       COALESCE(sum(COALESCE(bt.amount, 0)), 0)::float8 AS value
			FROM billing_transactions AS bt
			LEFT JOIN sessions AS s ON s.id = bt.session_id
			WHERE bt.category = 'model'
			  AND bt.status = 'settled'
			  AND bt.started_at >= $1::timestamptz - interval '7 days'
			  AND COALESCE(bt.completed_at, bt.started_at) >= $1::timestamptz
			  AND COALESCE(bt.completed_at, bt.started_at) < $2::timestamptz
			GROUP BY 1, 2
			ORDER BY 1, 2`
	default:
		return nil, fmt.Errorf("unsupported metric %s", metric)
	}
	rows, err := s.pool.Query(ctx, query, w.From, w.To, interval, s.location().String())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[string][]SeriesPoint{
		"desktop": []SeriesPoint{}, "web": []SeriesPoint{}, "untagged": []SeriesPoint{},
	}
	for rows.Next() {
		var (
			bucket   time.Time
			platform string
			value    float64
		)
		if err := rows.Scan(&bucket, &platform, &value); err != nil {
			return nil, err
		}
		result[platform] = append(result[platform], SeriesPoint{
			Bucket: bucket.UTC().Format(time.RFC3339),
			Label:  seriesLabel(bucket, s.location(), interval),
			Value:  value,
		})
	}
	return result, rows.Err()
}

func (s *Service) loadHeatmap(ctx context.Context, w window) (map[string][]HeatmapCell, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT (EXTRACT(ISODOW FROM mc.started_at AT TIME ZONE $3)::int - 1) AS weekday,
		       EXTRACT(HOUR FROM mc.started_at AT TIME ZONE $3)::int AS hour,
		       `+platformSQL()+` AS platform,
		       count(*)::bigint AS value
		FROM model_calls AS mc
		LEFT JOIN sessions AS s ON s.id = mc.session_id
		WHERE mc.started_at >= $1 AND mc.started_at < $2
		GROUP BY 1, 2, 3
		ORDER BY 1, 2, 3`, w.From, w.To, s.location().String())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[string][]HeatmapCell{
		"desktop": []HeatmapCell{}, "web": []HeatmapCell{}, "untagged": []HeatmapCell{},
	}
	for rows.Next() {
		var (
			cell     HeatmapCell
			platform string
		)
		if err := rows.Scan(&cell.Weekday, &cell.Hour, &platform, &cell.Value); err != nil {
			return nil, err
		}
		result[platform] = append(result[platform], cell)
	}
	return result, rows.Err()
}

func (s *Service) loadPresence(ctx context.Context, windowMinutes int) (int64, int64, error) {
	var desktop, web int64
	err := s.pool.QueryRow(ctx, `
		WITH web AS (
			SELECT DISTINCT user_id
			FROM (
				SELECT actor_user_id AS user_id
				FROM audits
				WHERE actor_user_id IS NOT NULL
				  AND occurred_at >= now() - ($1::int * interval '1 minute')
				UNION ALL
				SELECT user_id
				FROM browser_sessions
				WHERE created_at >= now() - ($1::int * interval '1 minute')
				  AND revoked_at IS NULL
				  AND expires_at > now()
			) AS web_users
		),
		desktop AS (
			SELECT DISTINCT user_id
			FROM (
				SELECT user_id
				FROM endpoints
				WHERE status = 'active'
				  AND GREATEST(
				    COALESCE(last_seen_at, created_at),
				    COALESCE(last_reported_at, created_at)
				  ) >= now() - ($1::int * interval '1 minute')
				UNION ALL
				SELECT owner_user_id AS user_id
				FROM sessions
				WHERE client_type = 'desktop'
				  AND last_live_report_at >= now() - ($1::int * interval '1 minute')
				  AND deleted_at IS NULL
				  AND purged_at IS NULL
				  AND NOT placeholder
			) AS desktop_users
		)
		SELECT (SELECT count(*) FROM desktop)::bigint, (SELECT count(*) FROM web)::bigint`,
		windowMinutes,
	).Scan(&desktop, &web)
	return desktop, web, err
}

func (s *Service) loadSessionRows(ctx context.Context, w window, platform string, uid *string, limit, offset int) ([]SessionRow, int64, error) {
	rows, err := s.pool.Query(ctx, `
		WITH RECURSIVE group_paths AS (
			SELECT g.id, g.parent_id, g.name::text AS path, 1 AS depth
			FROM groups AS g
			WHERE g.deleted_at IS NULL AND g.parent_id IS NULL
			UNION ALL
			SELECT g.id, g.parent_id, gp.path || ' / ' || g.name, gp.depth + 1
			FROM groups AS g
			JOIN group_paths AS gp ON g.parent_id = gp.id
			WHERE g.deleted_at IS NULL AND gp.depth < 32
		),
		session_activity AS (`+sessionActivitySQL()+`)
		SELECT sa.id::text,
		       sa.owner_user_id::text,
		       u.name,
		       u.email,
		       gp.path,
		       sa.platform,
		       sa.client_version,
		       sa.started_at,
		       sa.last_active_at,
		       count(*) OVER()::bigint AS total
		FROM session_activity AS sa
		JOIN users AS u ON u.id = sa.owner_user_id
		LEFT JOIN group_paths AS gp ON gp.id = sa.group_id
		WHERE ($3::text = '' OR sa.platform = $3::text)
		  AND ($4::uuid IS NULL OR sa.owner_user_id = $4::uuid)
		ORDER BY sa.last_active_at DESC, sa.id DESC
		LIMIT $5 OFFSET $6`,
		w.From, w.To, platform, uid, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]SessionRow, 0, limit)
	var total int64
	for rows.Next() {
		var item SessionRow
		if err := rows.Scan(
			&item.SessionID,
			&item.UID,
			&item.UserName,
			&item.UserEmail,
			&item.DeptPath,
			&item.Platform,
			&item.ClientVersion,
			&item.FirstSeenAt,
			&item.LastSeenAt,
			&total,
		); err != nil {
			return nil, 0, err
		}
		item.UserAgent = nil
		items = append(items, item)
	}
	return items, total, rows.Err()
}

func (s *Service) loadModelRows(ctx context.Context, w window, platform string, limit, offset int) ([]ModelRow, int64, error) {
	rows, err := s.pool.Query(ctx, `
		WITH call_stats AS (
			SELECT mc.model_id,
			       count(*)::bigint AS requests,
			       COALESCE(sum(CASE WHEN mc.usage_known THEN mc.input_tokens + mc.output_tokens ELSE 0 END), 0)::bigint AS tokens,
			       count(*) FILTER (WHERE mc.status = 'succeeded')::bigint AS successful_calls,
			       count(*) FILTER (WHERE mc.status IN ('succeeded', 'failed', 'cancelled'))::bigint AS completed_calls,
			       max(mc.started_at) AS last_call_at
			FROM model_calls AS mc
			LEFT JOIN sessions AS s ON s.id = mc.session_id
			WHERE mc.started_at >= $1 AND mc.started_at < $2
			  AND ($3::text = '' OR `+platformSQL()+` = $3::text)
			GROUP BY mc.model_id
		),
		credits AS (
			SELECT bt.resource_id AS model_id,
			       COALESCE(sum(COALESCE(bt.amount, 0)), 0)::numeric(24, 6)::text AS credits
			FROM billing_transactions AS bt
			LEFT JOIN sessions AS s ON s.id = bt.session_id
			WHERE bt.category = 'model'
			  AND bt.status = 'settled'
			  AND bt.resource_id IS NOT NULL
			  AND bt.started_at >= $1::timestamptz - interval '7 days'
			  AND COALESCE(bt.completed_at, bt.started_at) >= $1::timestamptz
			  AND COALESCE(bt.completed_at, bt.started_at) < $2::timestamptz
			  AND ($3::text = '' OR `+creditPlatformSQL()+` = $3::text)
			GROUP BY bt.resource_id
		)
		SELECT cs.model_id::text,
		       COALESCE(NULLIF(btrim(m.display_name), ''), m.model_id, cs.model_id::text) AS name,
		       cs.requests,
		       cs.tokens,
		       COALESCE(cr.credits, '0.000000') AS credits,
		       cs.successful_calls,
		       cs.completed_calls,
		       cs.last_call_at,
		       count(*) OVER()::bigint AS total
		FROM call_stats AS cs
		LEFT JOIN models AS m ON m.id = cs.model_id
		LEFT JOIN credits AS cr ON cr.model_id = cs.model_id
		ORDER BY cs.requests DESC, cs.tokens DESC, cs.model_id
		LIMIT $4 OFFSET $5`,
		w.From, w.To, platform, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]ModelRow, 0, limit)
	var total int64
	for rows.Next() {
		var item ModelRow
		if err := rows.Scan(
			&item.ModelID,
			&item.Name,
			&item.Requests,
			&item.Tokens,
			&item.Credits,
			&item.SuccessfulCalls,
			&item.CompletedCalls,
			&item.LastCallAt,
			&total,
		); err != nil {
			return nil, 0, err
		}
		item.SuccessRate = successRate(item.SuccessfulCalls, item.CompletedCalls)
		item.LastCallAt = item.LastCallAt.UTC()
		items = append(items, item)
	}
	return items, total, rows.Err()
}

func (s *Service) loadUserRows(ctx context.Context, w window, platform, search string, limit, offset int) ([]UserRow, int64, error) {
	rows, err := s.pool.Query(ctx, `
		WITH activity_users AS (
			SELECT s.owner_user_id AS user_id
			FROM sessions AS s
			WHERE s.deleted_at IS NULL
			  AND s.purged_at IS NULL
			  AND NOT s.placeholder
			  AND (
			    (s.started_at >= $1 AND s.started_at < $2)
			    OR (COALESCE(s.last_active_at, s.started_at) >= $1 AND COALESCE(s.last_active_at, s.started_at) < $2)
			    OR EXISTS (
			      SELECT 1 FROM model_calls AS c
			      WHERE c.session_id = s.id AND c.started_at >= $1 AND c.started_at < $2
			    )
			  )
			  AND ($3::text = '' OR `+platformBucketSQL("s")+` = $3::text)
			UNION
			SELECT mc.user_id
			FROM model_calls AS mc
			LEFT JOIN sessions AS s ON s.id = mc.session_id
			WHERE mc.started_at >= $1 AND mc.started_at < $2
			  AND ($3::text = '' OR `+platformSQL()+` = $3::text)
			UNION
			SELECT a.actor_user_id
			FROM audits AS a
			WHERE a.actor_user_id IS NOT NULL
			  AND a.occurred_at >= $1 AND a.occurred_at < $2
			  AND ($3::text = '' OR $3::text = 'web')
		),
		call_stats AS (
			SELECT mc.user_id,
			       count(*)::bigint AS requests,
			       COALESCE(sum(CASE WHEN mc.usage_known THEN mc.input_tokens + mc.output_tokens ELSE 0 END), 0)::bigint AS tokens,
			       count(*) FILTER (WHERE mc.status = 'succeeded')::bigint AS successful_calls,
			       count(*) FILTER (WHERE mc.status IN ('succeeded', 'failed', 'cancelled'))::bigint AS completed_calls,
			       max(mc.started_at) AS last_call_at
			FROM model_calls AS mc
			LEFT JOIN sessions AS s ON s.id = mc.session_id
			WHERE mc.started_at >= $1 AND mc.started_at < $2
			  AND ($3::text = '' OR `+platformSQL()+` = $3::text)
			GROUP BY mc.user_id
		),
		credit_stats AS (
			SELECT bt.user_id,
			       COALESCE(sum(COALESCE(bt.amount, 0)), 0)::numeric(24, 6)::text AS credits
			FROM billing_transactions AS bt
			LEFT JOIN sessions AS s ON s.id = bt.session_id
			WHERE bt.category = 'model'
			  AND bt.status = 'settled'
			  AND bt.started_at >= $1::timestamptz - interval '7 days'
			  AND COALESCE(bt.completed_at, bt.started_at) >= $1::timestamptz
			  AND COALESCE(bt.completed_at, bt.started_at) < $2::timestamptz
			  AND ($3::text = '' OR `+creditPlatformSQL()+` = $3::text)
			GROUP BY bt.user_id
		),
		session_stats AS (
			SELECT s.owner_user_id AS user_id,
			       count(*)::bigint AS sessions,
			       max(COALESCE(s.last_active_at, s.started_at)) AS last_session_at
			FROM sessions AS s
			WHERE s.deleted_at IS NULL
			  AND s.purged_at IS NULL
			  AND NOT s.placeholder
			  AND (
			    (s.started_at >= $1 AND s.started_at < $2)
			    OR (COALESCE(s.last_active_at, s.started_at) >= $1 AND COALESCE(s.last_active_at, s.started_at) < $2)
			    OR EXISTS (
			      SELECT 1 FROM model_calls AS c
			      WHERE c.session_id = s.id AND c.started_at >= $1 AND c.started_at < $2
			    )
			  )
			  AND ($3::text = '' OR `+platformBucketSQL("s")+` = $3::text)
			GROUP BY s.owner_user_id
		),
		audit_stats AS (
			SELECT a.actor_user_id AS user_id, max(a.occurred_at) AS last_audit_at
			FROM audits AS a
			WHERE a.actor_user_id IS NOT NULL
			  AND a.occurred_at >= $1 AND a.occurred_at < $2
			  AND ($3::text = '' OR $3::text = 'web')
			GROUP BY a.actor_user_id
		)
		SELECT u.id::text,
		       u.name,
		       u.email,
		       u.role,
		       COALESCE(cs.requests, 0)::bigint,
		       COALESCE(cs.tokens, 0)::bigint,
		       COALESCE(cr.credits, '0.000000'),
		       COALESCE(ss.sessions, 0)::bigint,
		       COALESCE(cs.successful_calls, 0)::bigint,
		       COALESCE(cs.completed_calls, 0)::bigint,
		       GREATEST(
		         COALESCE(cs.last_call_at, 'epoch'::timestamptz),
		         COALESCE(ss.last_session_at, 'epoch'::timestamptz),
		         COALESCE(a.last_audit_at, 'epoch'::timestamptz)
		       ) AS last_active_at,
		       count(*) OVER()::bigint AS total
		FROM activity_users AS au
		JOIN users AS u ON u.id = au.user_id
		LEFT JOIN call_stats AS cs ON cs.user_id = au.user_id
		LEFT JOIN credit_stats AS cr ON cr.user_id = au.user_id
		LEFT JOIN session_stats AS ss ON ss.user_id = au.user_id
		LEFT JOIN audit_stats AS a ON a.user_id = au.user_id
		WHERE ($4::text = '' OR strpos(lower(u.name || ' ' || u.email || ' ' || u.id::text), lower($4::text)) > 0)
		ORDER BY last_active_at DESC, u.id
		LIMIT $5 OFFSET $6`,
		w.From, w.To, platform, search, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]UserRow, 0, limit)
	var total int64
	for rows.Next() {
		var item UserRow
		if err := rows.Scan(
			&item.UserID,
			&item.Name,
			&item.Email,
			&item.Role,
			&item.Requests,
			&item.Tokens,
			&item.Credits,
			&item.Sessions,
			&item.SuccessfulCalls,
			&item.CompletedCalls,
			&item.LastActiveAt,
			&total,
		); err != nil {
			return nil, 0, err
		}
		item.SuccessRate = successRate(item.SuccessfulCalls, item.CompletedCalls)
		item.LastActiveAt = item.LastActiveAt.UTC()
		items = append(items, item)
	}
	return items, total, rows.Err()
}

const usageRootGroupKey = rootgroup.ID

// usageGroupedSQL 统一把调用与已结算模型交易折成同一组事实，再按维度聚合。
// 主分组只取 group_users 中最早创建的有效分组，保证分组维度不重复计算。
func usageGroupedSQL(groupBy string) string {
	var keyExpr, nameExpr, detailExpr, searchExpr string
	switch groupBy {
	case "group":
		keyExpr = "COALESCE(pg.group_id::text, '" + usageRootGroupKey + "')"
		nameExpr = "COALESCE(MAX(pg.group_name), '')"
		detailExpr = "NULL::text"
		searchExpr = "concat_ws(' ', COALESCE(pg.group_id::text, '" + usageRootGroupKey + "'), COALESCE(MAX(pg.group_name), ''))"
	case "model":
		keyExpr = "facts.model_id::text"
		nameExpr = "COALESCE(NULLIF(btrim(MAX(facts.item_name) FILTER (WHERE facts.kind = 'credit')), ''), MAX(facts.model_id::text))"
		detailExpr = "facts.model_id::text"
		searchExpr = "concat_ws(' ', MAX(facts.model_id::text), COALESCE(MAX(facts.item_name) FILTER (WHERE facts.kind = 'credit'), ''))"
	case "user":
		keyExpr = "facts.user_id::text"
		nameExpr = "COALESCE(MAX(u.name), '')"
		detailExpr = "NULLIF(MAX(u.email), '')::text"
		searchExpr = "concat_ws(' ', MAX(facts.user_id::text), COALESCE(MAX(u.name), ''), COALESCE(MAX(u.email), ''))"
	case "date":
		keyExpr = "to_char(facts.occurred_at AT TIME ZONE $5, 'YYYY-MM-DD')"
		nameExpr = "MAX(to_char(facts.occurred_at AT TIME ZONE $5, 'YYYY-MM-DD'))"
		detailExpr = "NULL::text"
		searchExpr = "MAX(to_char(facts.occurred_at AT TIME ZONE $5, 'YYYY-MM-DD'))"
	}
	return `
		WITH primary_groups AS (
			SELECT DISTINCT ON (gu.user_id)
			       gu.user_id,
			       g.id AS group_id,
			       g.name::text AS group_name
			FROM group_users AS gu
			JOIN groups AS g ON g.id = gu.group_id AND g.deleted_at IS NULL
			WHERE gu.removed_at IS NULL
			ORDER BY gu.user_id, g.created_at, g.id
		),
		call_facts AS (
			SELECT mc.user_id,
			       mc.model_id,
			       mc.started_at AS occurred_at,
			       ` + platformSQL() + ` AS platform,
			       CASE WHEN mc.usage_known THEN mc.input_tokens + mc.output_tokens ELSE 0 END AS tokens,
			       mc.status,
			       1::bigint AS requests,
			       0::numeric AS credits,
			       NULL::text AS item_name,
			       'call'::text AS kind
			FROM model_calls AS mc
			LEFT JOIN sessions AS s ON s.id = mc.session_id
			WHERE mc.started_at >= $1 AND mc.started_at < $2
		),
		credit_facts AS (
			SELECT bt.user_id,
			       bt.resource_id AS model_id,
			       COALESCE(bt.completed_at, bt.started_at) AS occurred_at,
			       ` + creditPlatformSQL() + ` AS platform,
			       0::bigint AS tokens,
			       NULL::text AS status,
			       0::bigint AS requests,
			       COALESCE(bt.amount, 0)::numeric AS credits,
			       bt.item_name,
			       'credit'::text AS kind
			FROM billing_transactions AS bt
			LEFT JOIN sessions AS s ON s.id = bt.session_id
			WHERE bt.category = 'model'
			  AND bt.status = 'settled'
			  AND bt.started_at >= $1::timestamptz - interval '7 days'
			  AND COALESCE(bt.completed_at, bt.started_at) >= $1
			  AND COALESCE(bt.completed_at, bt.started_at) < $2
		),
		facts AS (
			SELECT * FROM call_facts
			WHERE ($3::text = '' OR platform = $3::text)
			UNION ALL
			SELECT * FROM credit_facts
			WHERE ($3::text = '' OR platform = $3::text)
		),
		grouped AS (
			SELECT ` + keyExpr + ` AS key,
			       ` + nameExpr + ` AS name,
			       ` + detailExpr + ` AS detail,
			       count(*) FILTER (WHERE facts.kind = 'call')::bigint AS requests,
			       COALESCE(sum(facts.tokens) FILTER (WHERE facts.kind = 'call'), 0)::bigint AS tokens,
			       COALESCE(sum(facts.credits) FILTER (WHERE facts.kind = 'credit'), 0)::numeric(24, 6)::text AS settled_credits,
			       count(DISTINCT facts.user_id) FILTER (WHERE facts.kind = 'call')::bigint AS active_users,
			       count(*) FILTER (WHERE facts.kind = 'call' AND facts.status = 'succeeded')::bigint AS successful_calls,
			       count(*) FILTER (WHERE facts.kind = 'call' AND facts.status IN ('succeeded', 'failed', 'cancelled'))::bigint AS completed_calls,
			       max(facts.occurred_at) AS last_activity_at,
			       ` + searchExpr + ` AS search_text
			FROM facts
			LEFT JOIN primary_groups AS pg ON pg.user_id = facts.user_id
			LEFT JOIN users AS u ON u.id = facts.user_id
			GROUP BY 1
		),
		filtered AS (
			SELECT * FROM grouped
			WHERE $4::text = '' OR strpos(lower(search_text), lower($4::text)) > 0
		)
	`
}

func usageQueryArgs(w window, groupBy, platform, search string, location *time.Location, extra ...any) []any {
	args := []any{w.From, w.To, platform, search}
	if groupBy == "date" {
		if location == nil {
			location = time.UTC
		}
		args = append(args, location.String())
	}
	return append(args, extra...)
}

func (s *Service) loadUsageReport(
	ctx context.Context,
	w window,
	groupBy, platform, search string,
	limit, offset int,
) (UsageReport, error) {
	base := usageGroupedSQL(groupBy)
	countArgs := usageQueryArgs(w, groupBy, platform, search, s.location())
	var total int64
	if err := s.pool.QueryRow(ctx, base+" SELECT count(*)::bigint FROM filtered", countArgs...).Scan(&total); err != nil {
		return UsageReport{}, err
	}

	nextParam := 5
	if groupBy == "date" {
		nextParam = 6
	}
	orderBy := "requests DESC, tokens DESC, key"
	if groupBy == "date" {
		orderBy = "key ASC"
	}
	rowsSQL := fmt.Sprintf("%s SELECT key, name, detail, requests, tokens, settled_credits, active_users, successful_calls, completed_calls, last_activity_at FROM filtered ORDER BY %s LIMIT $%d OFFSET $%d", base, orderBy, nextParam, nextParam+1)
	rowArgs := usageQueryArgs(w, groupBy, platform, search, s.location(), limit, offset)
	rows, err := s.pool.Query(ctx, rowsSQL, rowArgs...)
	if err != nil {
		return UsageReport{}, err
	}
	defer rows.Close()

	items := make([]UsageRow, 0, limit)
	for rows.Next() {
		var item UsageRow
		if err := rows.Scan(
			&item.Key,
			&item.Name,
			&item.Detail,
			&item.Requests,
			&item.Tokens,
			&item.SettledCredits,
			&item.ActiveUsers,
			&item.SuccessfulCalls,
			&item.CompletedCalls,
			&item.LastActivityAt,
		); err != nil {
			return UsageReport{}, err
		}
		item.SuccessRate = successRate(item.SuccessfulCalls, item.CompletedCalls)
		if item.LastActivityAt != nil {
			value := item.LastActivityAt.UTC()
			item.LastActivityAt = &value
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return UsageReport{}, err
	}
	return UsageReport{
		GeneratedAt: s.generatedAt(),
		GroupBy:     groupBy,
		Range:       w.Range,
		From:        w.From,
		To:          w.To,
		TimeZone:    s.location().String(),
		Total:       total,
		Limit:       limit,
		Offset:      offset,
		Items:       items,
	}, nil
}

func seriesLabel(bucket time.Time, location *time.Location, interval string) string {
	if interval == "hour" {
		return bucket.In(location).Format("2006-01-02 15:04")
	}
	return bucket.In(location).Format("2006-01-02")
}

func successRate(successful, completed int64) float64 {
	if completed <= 0 {
		return 0
	}
	value := float64(successful) / float64(completed)
	if value > 1 {
		value = 1
	}
	return round(value, 4)
}

func addCredits(total *big.Rat, value string) error {
	parsed, ok := new(big.Rat).SetString(value)
	if !ok {
		return fmt.Errorf("解析费用数值失败: %q", value)
	}
	total.Add(total, parsed)
	return nil
}

func formatCredits(value *big.Rat) string {
	if value == nil {
		return "0.000000"
	}
	return value.FloatString(6)
}

func round(value float64, digits int) float64 {
	if math.IsNaN(value) || math.IsInf(value, 0) {
		return 0
	}
	scale := math.Pow10(digits)
	return math.Round(value*scale) / scale
}
