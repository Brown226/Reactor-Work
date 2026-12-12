// 一次性补记脚本：把因 model_calls.source 缺失而卡住的模型计费交易补结算。
//
// 背景：migration 000123 之前，billing_activity_mirror 镜像到 model_calls_legacy
// 时 source 为 NULL 导致整条结算事务回滚，交易停在 running/unknown，
// model_calls 与小时统计因此为空。修复 schema 后用审计事件里的 token 补记。
//
// 匹配规则：审计事件的 ts 是调用结束时刻，因此对每条事件选「开始时间不晚于事件、
// 且最贴近事件」的那笔同会话交易；一次用量只配一笔交易。配不上的交易按
// “中断、用量未知”收尾，避免把同一次用量重复记到多条交易上。
//
// 用法（backend 目录，需 MONKEYAI_DATABASE_URL）：
//
//	go run ./cmd/backfill-settlement -dry-run
//	go run ./cmd/backfill-settlement
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"sort"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/billing"
	"github.com/jackc/pgx/v5/pgxpool"
)

type pending struct {
	id        string
	sessionID string
	startedAt time.Time
	status    string
	assigned  *auditUsage
}

type auditUsage struct {
	event   string
	session string
	input   int64
	output  int64
	ts      time.Time
}

func main() {
	dryRun := flag.Bool("dry-run", false, "只打印将要补记的交易，不落库")
	flag.Parse()

	ctx := context.Background()
	dsn := os.Getenv("MONKEYAI_DATABASE_URL")
	if dsn == "" {
		fmt.Fprintln(os.Stderr, "缺少 MONKEYAI_DATABASE_URL")
		os.Exit(1)
	}
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		fmt.Fprintln(os.Stderr, "连接数据库失败:", err)
		os.Exit(1)
	}
	defer pool.Close()

	items, err := loadPending(ctx, pool)
	if err != nil {
		fmt.Fprintln(os.Stderr, "查询待结算交易失败:", err)
		os.Exit(1)
	}
	if len(items) == 0 {
		fmt.Println("没有待补记的交易")
		return
	}
	events, err := loadAuditUsage(ctx, pool)
	if err != nil {
		fmt.Fprintln(os.Stderr, "查询审计用量失败:", err)
		os.Exit(1)
	}
	assign(items, events)

	service := billing.NewService(pool)
	settled, interrupted := 0, 0
	for i := range items {
		item := items[i]
		if item.assigned != nil {
			fmt.Printf("补记 %s (%s, %s)：input=%d output=%d event=%s\n",
				item.id, item.status, item.startedAt.Format(time.RFC3339),
				item.assigned.input, item.assigned.output, item.assigned.event)
		} else {
			fmt.Printf("中断 %s (%s, %s)：无匹配用量，按 execution_interrupted 收尾\n",
				item.id, item.status, item.startedAt.Format(time.RFC3339))
		}
		if *dryRun {
			continue
		}
		usage := billing.Usage{Known: false, Result: "failed", ErrorCode: "execution_interrupted", ClientType: "desktop"}
		if item.assigned != nil {
			firstToken := int32(0)
			usage = billing.Usage{
				Input: item.assigned.input, Output: item.assigned.output, Known: true,
				Result: "succeeded", RequestID: item.assigned.event,
				ClientType: "desktop", FirstTokenDurationMs: &firstToken,
			}
		}
		if err := service.Finish(ctx, item.id, usage); err != nil {
			fmt.Fprintf(os.Stderr, "补记 %s 失败: %v\n", item.id, err)
			continue
		}
		if item.assigned != nil {
			settled++
		} else {
			// 中断的交易没有 request_id，也没有上游用量可查，留在自动对账队列里只会
			// 反复重试到耗尽次数；这里直接停止对账，保留 unknown + 0 费用的审计事实。
			if err := service.StopReconciliation(ctx, item.id); err != nil {
				fmt.Fprintf(os.Stderr, "停止 %s 的对账失败: %v\n", item.id, err)
			}
			interrupted++
		}
	}
	fmt.Printf("完成：补记 %d 条，中断收尾 %d 条\n", settled, interrupted)
}

// assign 给每条审计用量挑一笔交易：同会话、开始时间不晚于事件（容差 2 秒）、
// 10 分钟窗口内、且开始时间最贴近事件。每条用量与每笔交易都只用一次。
func assign(items []*pending, events []*auditUsage) {
	sort.Slice(events, func(i, j int) bool { return events[i].ts.Before(events[j].ts) })
	for _, event := range events {
		var best *pending
		var bestDelta time.Duration
		for _, item := range items {
			if item.assigned != nil {
				continue
			}
			if event.session != "" && item.sessionID != "" &&
				event.session != item.sessionID && event.session != "sess_"+item.sessionID {
				continue
			}
			if item.startedAt.After(event.ts.Add(2 * time.Second)) {
				continue
			}
			delta := event.ts.Sub(item.startedAt)
			if delta > 10*time.Minute {
				continue
			}
			if best == nil || delta < bestDelta {
				best, bestDelta = item, delta
			}
		}
		if best != nil {
			best.assigned = event
		}
	}
}

func loadPending(ctx context.Context, pool *pgxpool.Pool) ([]*pending, error) {
	rows, err := pool.Query(ctx, `
		SELECT id, COALESCE(session_id::text, ''), started_at, status
		FROM billing_transactions
		WHERE category = 'model' AND status IN ('running','unknown')
		ORDER BY started_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []*pending
	for rows.Next() {
		item := &pending{}
		if err := rows.Scan(&item.id, &item.sessionID, &item.startedAt, &item.status); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func loadAuditUsage(ctx context.Context, pool *pgxpool.Pool) ([]*auditUsage, error) {
	rows, err := pool.Query(ctx, `
		SELECT event_id, COALESCE(session_id,''), COALESCE(input_tokens,0),
		       COALESCE(output_tokens,0), ts
		FROM desktop_audit_event
		WHERE action = 'model_call' AND ts > now() - interval '30 days'
		ORDER BY ts`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var events []*auditUsage
	for rows.Next() {
		event := &auditUsage{}
		if err := rows.Scan(&event.event, &event.session, &event.input, &event.output, &event.ts); err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	return events, rows.Err()
}
