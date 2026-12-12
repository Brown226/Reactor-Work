package proxy

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

type BillingRequest struct {
	Path, IdempotencyKey, SessionID string
	Body                            []byte
}
type Reservation struct {
	ID string
}
type Billing interface {
	Begin(context.Context, Target, BillingRequest) (Reservation, error)
	Start(context.Context, string) error
	SwitchModel(context.Context, string, string) error
	Finish(context.Context, string, Call) error
}

func (p *Proxy) WithBilling(b Billing) *Proxy { p.billing = b; return p }
func (p *Proxy) finish(ctx context.Context, pc *proxyContext, call Call) {
	if pc == nil {
		return
	}
	if pc.target.OwnershipType == "user" {
		if p.recorder == nil {
			return
		}
	} else if p.billing == nil || pc.reservation.ID == "" {
		return
	}
	pc.settled.Do(func() {
		p.captures.Go(func() {
			c, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
			defer cancel()
			if call.RequestedModelID == "" {
				call.RequestedModelID = pc.requestedTarget.ModelID
			}
			if call.ExecutedModelID == "" {
				call.ExecutedModelID = pc.target.ModelID
			}
			if call.ClientType == "" {
				call.ClientType = pc.clientType
			}
			if pc.target.OwnershipType == "user" {
				call.ModelID, call.UserID = call.ExecutedModelID, pc.target.UserID
				call.SessionID = pc.target.SessionID
				if call.StartedAt.IsZero() {
					call.StartedAt = pc.startedAt
				}
				if call.CompletedAt.IsZero() {
					call.CompletedAt = time.Now()
				}
				if call.Result == "" {
					call.Result = "succeeded"
				}
				if !call.Known && call.ErrorCode == "" {
					call.ErrorCode = "usage_unknown"
				}
				if err := p.recorder.Record(c, call); err != nil {
					logging.Event(c, p.logger, slog.LevelError, "proxy.operation.error", "记录自配模型用量失败", "module", "proxy", "operation", "finish", "model_id", call.ModelID, "error", err)
				}
				return
			}
			if err := finishWithRetry(c, p.billing, pc.reservation.ID, call); err != nil {
				logging.Event(c, p.logger, slog.LevelError, "billing.settlement.pending", "模型计费结算待恢复", "module", "proxy", "operation", "finish", "transaction_id", pc.reservation.ID, "error", err)
			}
		})
	})
}

// finishWithRetry 对结算失败做有限重试。
//
// 结算是一整条事务（写用量 + 写 model_calls + 加锁结算），连接抖动、锁冲突
// 或迁移期间的短暂 schema 不一致都会让整笔账丢失；只打一行日志就放弃，等于
// 用户白用、报表白算。这里按 0.5s/2s/5s 退避重试三次，仍失败才升级为告警日志。
func finishWithRetry(ctx context.Context, billing Billing, transactionID string, call Call) error {
	delays := []time.Duration{500 * time.Millisecond, 2 * time.Second, 5 * time.Second}
	var err error
	for attempt := 0; attempt <= len(delays); attempt++ {
		err = billing.Finish(ctx, transactionID, call)
		if err == nil {
			return nil
		}
		if attempt == len(delays) || ctx.Err() != nil {
			break
		}
		timer := time.NewTimer(delays[attempt])
		select {
		case <-ctx.Done():
			timer.Stop()
			return err
		case <-timer.C:
		}
	}
	return err
}
func billingError(ctx context.Context, w http.ResponseWriter, err error) { resource.Fail(ctx, w, err) }

func (p *Proxy) Wait(ctx context.Context) error {
	done := make(chan struct{})
	go func() { p.captures.Wait(); close(done) }()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
