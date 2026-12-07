package proxy

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"math"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/llmurl"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
)

type FallbackEvent struct {
	Requested      Target
	Executed       Target
	UpstreamStatus int
	FallbackStatus int
}

type FallbackObserver interface {
	RecordFallback(context.Context, FallbackEvent) error
}

func (p *Proxy) WithFallbackObserver(observer FallbackObserver) *Proxy {
	p.fallbackObserver = observer
	return p
}

func (p *Proxy) shouldFailover(response *http.Response, pc *proxyContext) bool {
	if response == nil || pc == nil || pc.fallback == nil || pc.fallbackAttempted {
		return false
	}
	if p.resolver == nil {
		return false
	}
	if response.StatusCode != http.StatusTooManyRequests &&
		(response.StatusCode < http.StatusInternalServerError || response.StatusCode >= 600) {
		return false
	}
	return fallbackCompatible(pc.requestedTarget, *pc.fallback)
}

func fallbackCompatible(primary, fallback Target) bool {
	if primary.OwnershipType != "system" || fallback.OwnershipType != "system" {
		return false
	}
	if fallback.ModelID == "" || fallback.ModelID == primary.ModelID {
		return false
	}
	if primary.Protocol != fallback.Protocol || primary.Kind != fallback.Kind {
		return false
	}
	return math.Abs(primary.CreditMultiplier-fallback.CreditMultiplier) <= 1e-9
}

func (p *Proxy) tryFailover(response *http.Response, pc *proxyContext) error {
	pc.fallbackAttempted = true
	ctx := response.Request.Context()
	primaryStatus := response.StatusCode
	configured := *pc.fallback
	// 切换前用同一调用者重新解析一次备用模型，确保此刻仍可见、启用且未被改配。
	fresh, err := p.resolver.Resolve(ctx, pc.credential, configured.ModelID)
	if err != nil || !fallbackCompatible(pc.requestedTarget, fresh) || fresh.ModelID != configured.ModelID {
		logging.Event(ctx, p.logger, slog.LevelWarn, "model.fallback.skipped", "备用模型重新校验失败，保留主模型错误",
			"module", "proxy", "operation", "failover", "model_id", pc.requestedTarget.ModelID,
			"fallback_model_id", configured.ModelID, "status", primaryStatus, "error", err)
		p.recordFallbackSkip(ctx, pc, configured, primaryStatus, "fallback_unavailable")
		return nil
	}
	if p.billing != nil && pc.requestedTarget.OwnershipType == "system" && pc.reservation.ID != "" {
		if err := p.billing.SwitchModel(ctx, pc.reservation.ID, fresh.ModelID); err != nil {
			logging.Event(ctx, p.logger, slog.LevelError, "model.fallback.skipped", "备用模型计费切换失败，保留主模型错误",
				"module", "proxy", "operation", "failover", "model_id", pc.requestedTarget.ModelID,
				"fallback_model_id", fresh.ModelID, "transaction_id", pc.reservation.ID, "error", err)
			p.recordFallbackSkip(ctx, pc, fresh, primaryStatus, "billing_switch_failed")
			return nil
		}
	}
	pc.target = fresh
	fallbackReq, err := p.fallbackRequest(response.Request, pc, fresh)
	if err != nil {
		pc.fallbackTransportFailed = true
		_ = response.Body.Close()
		return err
	}
	client := &http.Client{
		Transport: p.reverse.Transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	fallbackResponse, err := client.Do(fallbackReq)
	if err != nil {
		pc.fallbackTransportFailed = true
		_ = response.Body.Close()
		return err
	}
	if err := response.Body.Close(); err != nil {
		logging.Event(ctx, p.logger, slog.LevelDebug, "model.fallback.warn", "关闭主模型失败响应失败",
			"module", "proxy", "operation", "failover", "model_id", pc.requestedTarget.ModelID, "error", err)
	}
	*response = *fallbackResponse
	response.Request = fallbackReq
	pc.upstreamStatus = fallbackResponse.StatusCode
	pc.upstreamRequestID = fallbackResponse.Header.Get("X-Request-ID")
	if id := logging.RequestID(ctx); id != "" {
		response.Header.Set("X-Request-ID", id)
	}
	logging.Event(ctx, p.logger, slog.LevelInfo, "model.fallback.used", "主模型失败后已切换到备用模型",
		"module", "proxy", "operation", "failover", "model_id", pc.requestedTarget.ModelID,
		"fallback_model_id", fresh.ModelID, "transaction_id", pc.reservation.ID,
		"primary_status", primaryStatus, "fallback_status", fallbackResponse.StatusCode)
	p.recordFallback(ctx, pc, FallbackEvent{
		Requested: pc.requestedTarget, Executed: fresh,
		UpstreamStatus: primaryStatus, FallbackStatus: fallbackResponse.StatusCode,
	})
	return nil
}

func (p *Proxy) fallbackRequest(primary *http.Request, pc *proxyContext, target Target) (*http.Request, error) {
	upstream, err := parseBaseURL(target.BaseURL)
	if err != nil {
		return nil, err
	}
	body := pc.requestBody
	if target.UpstreamModel != "" {
		body, err = rewriteModel(body, target.UpstreamModel)
		if err != nil {
			return nil, err
		}
	}
	targetURL := *upstream
	targetURL.Path = llmurl.JoinPath(upstream.Path, pc.upstreamPath, protocolForPath(pc.clientPath) == "anthropic")
	targetURL.RawPath = ""
	targetURL.RawQuery = upstream.RawQuery
	if pc.clientQuery != "" {
		if targetURL.RawQuery != "" {
			targetURL.RawQuery += "&"
		}
		targetURL.RawQuery += pc.clientQuery
	}
	request := primary.Clone(primary.Context())
	request.URL = &targetURL
	request.Host = targetURL.Host
	request.RequestURI = ""
	request.Body = io.NopCloser(bytes.NewReader(body))
	request.ContentLength = int64(len(body))
	request.GetBody = func() (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader(body)), nil
	}
	request.Header.Del("Authorization")
	request.Header.Del("X-Api-Key")
	request.Header.Del("Idempotency-Key")
	for _, header := range []string{maiSessionHeader, parentSessionHeader, machineSessionHeader, clientTypeHeader} {
		request.Header.Del(header)
	}
	if target.APIKey != "" {
		request.Header.Set("Authorization", "Bearer "+target.APIKey)
		request.Header.Set("X-Api-Key", target.APIKey)
	}
	request.Header.Del("X-Forwarded-For")
	return request, nil
}

func (p *Proxy) recordFallback(ctx context.Context, pc *proxyContext, event FallbackEvent) {
	if p.fallbackObserver == nil {
		return
	}
	auditCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := p.fallbackObserver.RecordFallback(auditCtx, event); err != nil {
		logging.Event(ctx, p.logger, slog.LevelError, "model.fallback.audit_failed", "记录备用模型审计失败",
			"module", "proxy", "operation", "failover", "model_id", pc.requestedTarget.ModelID,
			"fallback_model_id", event.Executed.ModelID, "transaction_id", pc.reservation.ID, "error", err)
	}
}

func (p *Proxy) recordFallbackSkip(ctx context.Context, pc *proxyContext, fallback Target, status int, reason string) {
	if p.fallbackObserver == nil {
		return
	}
	auditCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	event := FallbackEvent{Requested: pc.requestedTarget, Executed: fallback, UpstreamStatus: status}
	if recorder, ok := p.fallbackObserver.(interface {
		RecordFallbackSkip(context.Context, FallbackEvent, string) error
	}); ok {
		if err := recorder.RecordFallbackSkip(auditCtx, event, reason); err != nil {
			logging.Event(ctx, p.logger, slog.LevelWarn, "model.fallback.audit_failed", "记录备用模型跳过审计失败",
				"module", "proxy", "operation", "failover", "model_id", pc.requestedTarget.ModelID,
				"fallback_model_id", fallback.ModelID, "reason", reason, "error", err)
		}
	}
}
