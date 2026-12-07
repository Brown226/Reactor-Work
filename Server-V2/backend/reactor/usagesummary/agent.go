package reactorusagesummary

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// summaryRow 对齐桌面端旧契约（reactorServerP4Endpoints.ReactorUsageSummaryRow）：
// totalTokens = input + output；cached_input_tokens 是 input 的子集，单列到
// cacheReadTokens，避免分子重复计入。V2 的 model_calls 不记录计费成本，
// cost 恒为 0——桌面端只用 totalTokens，不把其它口径冒充成成本。
type summaryRow struct {
	Model            string  `json:"model"`
	InputTokens      int64   `json:"inputTokens"`
	OutputTokens     int64   `json:"outputTokens"`
	CacheReadTokens  int64   `json:"cacheReadTokens"`
	CacheWriteTokens int64   `json:"cacheWriteTokens"`
	TotalTokens      int64   `json:"totalTokens"`
	Cost             float64 `json:"cost"`
}

func (s *Service) registerAgent(router chi.Router) {
	router.Get("/desktop/usage/summary", s.agentUsageSummary)
	router.Get("/desktop/quota/me", s.agentMyQuota)
}

// myQuotaItem 对齐桌面端 ReactorQuotaItem。V2 的额度是积分制、桌面策略另给
// monthlyTokenLimit；这里只暴露 token 口径（同源的 used/limit），不把积分冒充 token。
type myQuotaItem struct {
	ScopeType       string   `json:"scopeType"`
	ScopeID         *string  `json:"scopeId"`
	LimitTokens     *int64   `json:"limitTokens"`
	LimitCost       *float64 `json:"limitCost"`
	UsedTokens      int64    `json:"usedTokens"`
	UsedCost        float64  `json:"usedCost"`
	TokenPercent    *float64 `json:"tokenPercent"`
	CostPercent     *float64 `json:"costPercent"`
	AlertThresholds []int    `json:"alertThresholds"`
	Action          string   `json:"action"`
	Exceeded        bool     `json:"exceeded"`
}

// agentMyQuota 提供旧服务端 `GET /desktop/quota/me` 的 V2 等价：
// 分母取桌面策略 quota.monthlyTokenLimit，分子取当月 model_calls token 合计。
// V2 没有 block 额度规则，action 恒为 warn、blocked 恒为 false。
func (s *Service) agentMyQuota(w http.ResponseWriter, r *http.Request) {
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusUnauthorized, Code: "unauthorized", Message: "缺少当前用户身份",
		})
		return
	}
	if s.pool == nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusServiceUnavailable, Code: "not_ready", Message: "数据库连接未就绪",
		})
		return
	}
	now := time.Now()
	from := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, now.Location())
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	rows, err := s.summarize(ctx, user.ID, from, now)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var used int64
	for _, row := range rows {
		used += row.TotalTokens
	}
	limit, thresholds, err := s.desktopQuota(ctx)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	item := myQuotaItem{
		ScopeType:       "org",
		LimitTokens:     limit,
		LimitCost:       nil,
		UsedTokens:      used,
		UsedCost:        0,
		CostPercent:     nil,
		AlertThresholds: thresholds,
		Action:          "warn",
	}
	if limit != nil && *limit > 0 {
		percent := float64(used) / float64(*limit) * 100
		item.TokenPercent = &percent
		item.Exceeded = percent >= 100
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"period":  fmt.Sprintf("%04d-%02d", now.Year(), int(now.Month())),
		"items":   []myQuotaItem{item},
		"blocked": false,
	})
}

// desktopQuota 读桌面策略中的 token 上限与告警线；策略表为空时返回 nil（不设上限）。
func (s *Service) desktopQuota(ctx context.Context) (*int64, []int, error) {
	var raw []byte
	err := s.pool.QueryRow(ctx, `SELECT policy FROM desktop_policy WHERE id = 1`).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	var stored struct {
		Quota struct {
			MonthlyTokenLimit *int64 `json:"monthlyTokenLimit"`
			AlertThresholds   []int  `json:"alertThresholds"`
		} `json:"quota"`
	}
	if err := json.Unmarshal(raw, &stored); err != nil {
		return nil, nil, err
	}
	thresholds := stored.Quota.AlertThresholds
	if thresholds == nil {
		thresholds = []int{}
	}
	return stored.Quota.MonthlyTokenLimit, thresholds, nil
}

func (s *Service) agentUsageSummary(w http.ResponseWriter, r *http.Request) {
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusUnauthorized, Code: "unauthorized", Message: "缺少当前用户身份",
		})
		return
	}
	if s.pool == nil {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusServiceUnavailable, Code: "not_ready", Message: "数据库连接未就绪",
		})
		return
	}
	groupBy := strings.TrimSpace(r.URL.Query().Get("groupBy"))
	if groupBy == "" {
		groupBy = "model"
	}
	if groupBy != "model" {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusBadRequest, Code: "invalid_group_by", Message: "仅支持 groupBy=model",
		})
		return
	}
	from, to, err := parseRange(r, time.Now())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	rows, err := s.summarize(ctx, user.ID, from, to)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	totals := summaryRow{Model: "__totals__"}
	for _, row := range rows {
		totals.InputTokens += row.InputTokens
		totals.OutputTokens += row.OutputTokens
		totals.CacheReadTokens += row.CacheReadTokens
		totals.CacheWriteTokens += row.CacheWriteTokens
		totals.TotalTokens += row.TotalTokens
		totals.Cost += row.Cost
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"groupBy": groupBy,
		"from":    from.UTC().Format(time.RFC3339),
		"to":      to.UTC().Format(time.RFC3339),
		"rows":    rows,
		"totals":  totals,
	})
}

// parseRange 解析 from/to（RFC3339）。桌面端总是显式传「本月 1 号 → 现在」；
// 缺省时同样回退本月，保证浏览器或脚本直接访问也有稳定口径。
func parseRange(r *http.Request, now time.Time) (time.Time, time.Time, error) {
	q := r.URL.Query()
	from, err := parseBoundary(q.Get("from"), now, true)
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	to, err := parseBoundary(q.Get("to"), now, false)
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	if !to.After(from) {
		return time.Time{}, time.Time{}, &resource.Error{
			Status: http.StatusBadRequest, Code: "invalid_range", Message: "to 必须晚于 from",
		}
	}
	return from, to, nil
}

func parseBoundary(raw string, now time.Time, isFrom bool) (time.Time, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		if isFrom {
			y, m, _ := now.Date()
			return time.Date(y, m, 1, 0, 0, 0, 0, now.Location()), nil
		}
		return now, nil
	}
	parsed, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return time.Time{}, &resource.Error{
			Status: http.StatusBadRequest, Code: "invalid_time", Message: "from/to 必须是 RFC3339 时间: " + raw,
		}
	}
	return parsed, nil
}

// summarize 按 model 聚合当前用户在 [from,to) 内成功调用的 token 用量。
// model_calls 在 000032 后是分区表之上的视图，按公开关系名查询即可；
// 模型标识取 models.model_id（客户端请求网关时使用的名字）。
func (s *Service) summarize(ctx context.Context, userID string, from, to time.Time) ([]summaryRow, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT m.model_id,
		       COALESCE(SUM(mc.input_tokens), 0)  AS input_tokens,
		       COALESCE(SUM(mc.output_tokens), 0) AS output_tokens,
		       COALESCE(SUM(mc.cached_input_tokens), 0) AS cached_input_tokens
		FROM model_calls mc
		JOIN models m ON m.id = mc.model_id
		WHERE mc.user_id = $1
		  AND mc.status = 'succeeded'
		  AND mc.started_at >= $2
		  AND mc.started_at < $3
		GROUP BY m.model_id
		ORDER BY COALESCE(SUM(mc.input_tokens), 0) + COALESCE(SUM(mc.output_tokens), 0) DESC, m.model_id`,
		userID, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]summaryRow, 0, 8)
	for rows.Next() {
		var row summaryRow
		if err := rows.Scan(&row.Model, &row.InputTokens, &row.OutputTokens, &row.CacheReadTokens); err != nil {
			return nil, err
		}
		row.TotalTokens = row.InputTokens + row.OutputTokens
		out = append(out, row)
	}
	return out, rows.Err()
}
