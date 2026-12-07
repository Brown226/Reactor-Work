package billing

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/billing/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5"
)

// DirectUsage 是客户端直连上游时事后补扣的用量。
//
// 为什么需要它：直连请求不经过网关，billing.Begin/Finish 整条链路都不执行，
// 用量只落进 model_calls(source='desktop_direct') 供报表查看，余额不会下降——
// 直连用户因此可以无限使用而不触发额度闸门（见 REACTOR-PATCHES 直连管控条目）。
//
// 幂等：Key 传审计事件 event_id，与 model_calls.request_id 同一个值。
// 重复上报（离线补传、重试）不会重复扣费。
type DirectUsage struct {
	UserID       string
	ModelID      string
	SessionID    string
	Key          string
	InputTokens  int64
	CachedTokens int64
	OutputTokens int64
	OccurredAt   time.Time
}

// ChargeDirectUsage 按当前计费策略为一次直连调用补扣积分。
//
// 口径与网关一致：先按 ModelPricing 取倍率与归属，再 priceTokens 定价，
// 最后写一条 settled 状态的 billing_transaction 并扣减账户余额。
// 账户余额可以为负——直连发生在网关之外，事前无法拦截；事后如实记账，
// 下一次经网关的请求由 billing.Begin 的余额判定拦下。
func (s *Service) ChargeDirectUsage(ctx context.Context, in DirectUsage) error {
	if in.UserID == "" || in.ModelID == "" || in.Key == "" {
		return resource.Invalid("直连用量缺少用户、模型或幂等键")
	}
	if in.InputTokens < 0 || in.CachedTokens < 0 || in.OutputTokens < 0 {
		return resource.Invalid("直连用量 Token 无效")
	}
	if in.CachedTokens > in.InputTokens {
		in.CachedTokens = in.InputTokens
	}
	if in.InputTokens == 0 && in.OutputTokens == 0 {
		return nil
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer rollback(ctx, tx, "charge_direct_usage", "")
	q := sqlc.New(tx)
	p, err := s.policy(ctx, tx, false)
	if err != nil {
		return err
	}
	// 计费关闭时直连也不扣，与网关「!p.Enabled ⇒ price 清零」保持同一语义。
	if !p.Enabled || p.Mode != "local" {
		return nil
	}
	var row sqlc.ModelPricingRow
	row, err = q.ModelPricing(ctx, in.ModelID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// 模型已删除或停用：没有价格就无从计费，跳过而不是编一个价格。
			return nil
		}
		return err
	}
	// 用户自有模型不计费，与网关 Begin 的 ownership == "user" 分支一致。
	if row.OwnershipType == "user" {
		return nil
	}
	price := Price{Input: p.Input, Cached: p.Cached, Output: p.Output}
	if price.Multiplier, err = ParseAmount(row.CreditMultiplier); err != nil {
		return err
	}
	amount, err := priceTokens(in.InputTokens, in.CachedTokens, in.OutputTokens, price)
	if err != nil {
		return err
	}
	if amount == 0 {
		return nil
	}
	hash := resource.Hash(resource.Object{
		"user_id": in.UserID, "model_id": in.ModelID, "key": in.Key,
		"input": in.InputTokens, "cached": in.CachedTokens, "output": in.OutputTokens,
	})
	// 幂等：同一审计事件只扣一次。
	if existing, idErr := q.IdempotentTransaction(ctx, sqlc.IdempotentTransactionParams{
		UserID: in.UserID, Category: "model", IdempotencyKey: new(in.Key),
	}); idErr == nil {
		if existing.RequestHash != hash {
			return fail(409, "idempotency_conflict", "直连用量幂等键对应不同 Token 数")
		}
		return nil
	} else if !errors.Is(idErr, pgx.ErrNoRows) {
		return idErr
	}
	a, err := s.ensureAccount(ctx, tx, in.UserID, p)
	if err != nil {
		return err
	}
	var user sqlc.BillingUserRow
	user, err = q.BillingUser(ctx, in.UserID)
	if err != nil {
		return err
	}
	pricing, err := json.Marshal(price)
	if err != nil {
		return err
	}
	usage, err := json.Marshal(map[string]any{
		"input": in.InputTokens, "cached": in.CachedTokens, "output": in.OutputTokens,
		"source": "desktop_direct", "event_id": in.Key, "client_type": "desktop",
	})
	if err != nil {
		return err
	}
	id := resource.ID()
	_, err = q.CreateTransaction(ctx, sqlc.CreateTransactionParams{
		ID: id, UserID: in.UserID, AccountID: a.ID, SessionID: in.SessionID,
		Category: "model", ResourceID: in.ModelID, ItemName: row.DisplayName,
		UserName: user.Name, UserEmail: user.Email, GroupID: a.GroupID,
		Mode: "local", Status: "settling", Reserve: amount.String(),
		Pricing: pricing, IdempotencyKey: in.Key, RequestHash: hash, StartedAt: in.OccurredAt,
	})
	if err != nil {
		return err
	}
	_, err = q.SaveUsage(ctx, sqlc.SaveUsageParams{
		ID: id, Status: "settled", Amount: new(amount.String()), RawAmount: new(amount.String()),
		Usage: usage, Result: new("succeeded"), RequestID: in.Key, CompletedAt: &in.OccurredAt,
	})
	if err != nil {
		return err
	}
	if _, err = q.ChargeBalance(ctx, sqlc.ChargeBalanceParams{ID: a.ID, Balance: amount.String()}); err != nil {
		return err
	}
	if err = ledger(ctx, tx, a.ID, id, "charge:"+id, "charge", "model", row.DisplayName,
		-amount, "local", resource.Object{
			"transaction_id": id, "model_id": in.ModelID,
			"source": "desktop_direct", "event_id": in.Key,
		}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
