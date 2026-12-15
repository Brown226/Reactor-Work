package proxy

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
)

func protocolErrorBody(ctx context.Context, protocol string, status int, code, message, field string) []byte {
	message = strings.TrimSpace(message)
	if message == "" {
		message = "请求无法完成"
	}
	if protocol == protocolAnthropic {
		errorType := "invalid_request_error"
		if status >= http.StatusInternalServerError {
			errorType = "api_error"
		}
		body, _ := json.Marshal(map[string]any{
			"type":  "error",
			"error": map[string]any{"type": errorType, "message": web.Message(ctx, code, message)},
		})
		return body
	}
	errorType := "invalid_request_error"
	if status >= http.StatusInternalServerError {
		errorType = "upstream_error"
	}
	detail := map[string]any{"message": web.Message(ctx, code, message), "type": errorType}
	if code != "" {
		detail["code"] = code
	}
	if field != "" {
		detail["param"] = field
	}
	body, _ := json.Marshal(map[string]any{"error": detail})
	return body
}

func writeProtocolError(w http.ResponseWriter, r *http.Request, protocol string, status int, code, message, field string) {
	body := protocolErrorBody(r.Context(), protocol, status, code, message, field)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

func writeProtocolRequestError(w http.ResponseWriter, r *http.Request, protocol string, err error) {
	field := ""
	message := "请求字段无法转换为上游协议"
	var conversion *protocolConversionError
	if errors.As(err, &conversion) {
		field = conversion.Field
		message = conversion.Message
	}
	writeProtocolError(w, r, protocol, http.StatusBadRequest, "unsupported_protocol_field", message, field)
}

func (p *Proxy) modifyConvertedResponse(response *http.Response, pc *proxyContext) error {
	ctx := response.Request.Context()
	contentType := strings.ToLower(response.Header.Get("Content-Type"))
	isSSE := strings.Contains(contentType, "text/event-stream")
	encoding := strings.ToLower(strings.TrimSpace(response.Header.Get("Content-Encoding")))
	if encoding == "identity" {
		encoding = ""
	}
	if encoding != "" && encoding != "gzip" {
		message := fmt.Sprintf("跨协议转换不支持上游响应编码 %q", encoding)
		p.recordConversionFailure(ctx, pc, nil, errors.New(message))
		return p.failConvertedResponse(response, pc, message)
	}
	if isSSE != pc.stream {
		message := "上游回执形态与客户端 stream 参数不一致"
		p.recordConversionFailure(ctx, pc, nil, errors.New(message))
		return p.failConvertedResponse(response, pc, message)
	}
	fallbackModel := pc.target.UpstreamModel
	if fallbackModel == "" {
		fallbackModel = pc.requestedTarget.UpstreamModel
	}

	if isSSE {
		src := response.Body
		if encoding == "gzip" {
			decoded, err := newGzipReadCloser(src)
			if err != nil {
				p.recordConversionFailure(ctx, pc, nil, err)
				return p.failConvertedResponse(response, pc, "上游 gzip 流式回执解压失败")
			}
			src = decoded
		}
		usage := newUsageCapture(p.logger, src, usageCaptureContext{
			ctx: ctx, path: normalizeUsagePath(response.Request.URL.Path), stream: true,
			proxyCtx: pc, proxy: p,
		})
		converter, err := newStreamConverter(ctx, pc.upstreamProtocol, pc.inboundProtocol, fallbackModel)
		if err != nil {
			_ = usage.Close()
			p.recordConversionFailure(ctx, pc, nil, err)
			return p.failConvertedResponse(response, pc, "流式协议转换未配置")
		}
		response.Body = &streamConversionBody{src: usage, decoder: newSSEDecoder(usage), converter: converter}
		response.Header.Del("Content-Encoding")
		response.Header.Del("Content-Length")
		response.ContentLength = -1
		response.Header.Set("Content-Type", "text/event-stream")
		return nil
	}

	raw, err := io.ReadAll(io.LimitReader(response.Body, maxEstimateBytes+1))
	_ = response.Body.Close()
	if err != nil {
		p.recordConversionFailure(ctx, pc, nil, err)
		return p.failConvertedResponse(response, pc, "读取上游非流式回执失败")
	}
	if len(raw) > maxEstimateBytes {
		p.recordConversionFailure(ctx, pc, nil, errors.New("上游非流式回执超过 32 MiB"))
		return p.failConvertedResponse(response, pc, "上游非流式回执超过 32 MiB")
	}
	decoded := raw
	if encoding == "gzip" {
		decoded, err = gunzipBytes(raw)
		if err != nil {
			p.recordConversionFailure(ctx, pc, nil, err)
			return p.failConvertedResponse(response, pc, "上游 gzip 非流式回执解压失败")
		}
	}
	converted, err := convertResponse(decoded, pc.upstreamProtocol, pc.inboundProtocol, fallbackModel)
	if err != nil {
		p.recordConversionFailure(ctx, pc, decoded, err)
		return p.failConvertedResponse(response, pc, "上游非流式回执无法转换为客户端协议")
	}
	usage := newUsageCapture(p.logger, io.NopCloser(bytes.NewReader(decoded)), usageCaptureContext{
		ctx: ctx, path: normalizeUsagePath(response.Request.URL.Path), stream: false,
		proxyCtx: pc, proxy: p,
	})
	response.Body = &convertedBody{src: usage, out: bytes.NewReader(converted)}
	response.Header.Del("Content-Encoding")
	response.Header.Set("Content-Type", "application/json")
	response.Header.Set("Content-Length", strconv.Itoa(len(converted)))
	response.ContentLength = int64(len(converted))
	return nil
}

func (p *Proxy) failConvertedResponse(response *http.Response, pc *proxyContext, message string) error {
	body := protocolErrorBody(response.Request.Context(), pc.inboundProtocol, http.StatusBadGateway, "protocol_conversion_failed", message, "")
	response.StatusCode = http.StatusBadGateway
	response.Status = "502 Bad Gateway"
	response.Body = io.NopCloser(bytes.NewReader(body))
	response.ContentLength = int64(len(body))
	response.Header.Del("Content-Encoding")
	response.Header.Set("Content-Type", "application/json")
	response.Header.Set("Content-Length", strconv.Itoa(len(body)))
	return nil
}

func (p *Proxy) recordConversionFailure(ctx context.Context, pc *proxyContext, raw []byte, cause error) {
	result := usageResult{Result: "failed", ErrorCode: "protocol_conversion_failed"}
	if usage, ok := conversionUsageResult(pc.upstreamProtocol, raw); ok {
		usage.Result = "failed"
		usage.ErrorCode = "protocol_conversion_failed"
		result = usage
	}
	result.ObservedResult, result.FailureCode = "failed", "protocol_conversion_failed"
	result.FailureAttrs = append(result.FailureAttrs, logging.ErrorAttrs(cause)...)
	p.recordUsage(ctx, pc, result)
}

func conversionUsageResult(protocol string, raw []byte) (usageResult, bool) {
	if len(raw) == 0 {
		return usageResult{}, false
	}
	switch protocol {
	case protocolChat:
		response, err := parseChatCompletion(raw)
		if err != nil || response.Usage == nil {
			return usageResult{}, false
		}
		return usageResult{
			ResponseID:   response.ID,
			Known:        response.Usage.inputKnown && response.Usage.outputKnown,
			inputKnown:   response.Usage.inputKnown,
			outputKnown:  response.Usage.outputKnown,
			InputTokens:  response.Usage.PromptTokens,
			OutputTokens: response.Usage.CompletionTokens,
			CachedTokens: response.Usage.PromptTokensDetails.CachedTokens,
		}, true
	case protocolAnthropic:
		response, err := parseAnthropicResponse(raw)
		if err != nil || response.Usage == nil {
			return usageResult{}, false
		}
		return usageResult{
			ResponseID:               response.ID,
			Known:                    response.Usage.inputKnown && response.Usage.outputKnown,
			inputKnown:               response.Usage.inputKnown,
			outputKnown:              response.Usage.outputKnown,
			InputTokens:              response.Usage.InputTokens,
			OutputTokens:             response.Usage.OutputTokens,
			CacheReadInputTokens:     response.Usage.CacheReadInputTokens,
			CacheCreationInputTokens: response.Usage.CacheCreationInputTokens,
		}, true
	default:
		return usageResult{}, false
	}
}

type convertedBody struct {
	src     io.ReadCloser
	out     *bytes.Reader
	drained bool
}

func (b *convertedBody) Read(p []byte) (int, error) {
	if !b.drained {
		b.drained = true
		if _, err := io.Copy(io.Discard, b.src); err != nil {
			_ = b.src.Close()
			return 0, err
		}
	}
	return b.out.Read(p)
}

func (b *convertedBody) Close() error {
	if !b.drained {
		b.drained = true
		_, _ = io.Copy(io.Discard, b.src)
	}
	return b.src.Close()
}

type streamConversionBody struct {
	src       io.ReadCloser
	decoder   *sseDecoder
	converter streamConverter
	buffer    []byte
	done      bool
}

func (b *streamConversionBody) Read(p []byte) (int, error) {
	for len(b.buffer) == 0 && !b.done {
		if b.decoder.Next() {
			b.buffer = append(b.buffer, b.converter.Convert(b.decoder.Event())...)
		} else {
			b.buffer = append(b.buffer, b.converter.Finish()...)
			b.done = true
		}
	}
	if len(b.buffer) == 0 {
		return 0, io.EOF
	}
	n := copy(p, b.buffer)
	b.buffer = b.buffer[n:]
	return n, nil
}

func (b *streamConversionBody) Close() error {
	return b.src.Close()
}

type gzipReadCloser struct {
	reader *gzip.Reader
	source io.ReadCloser
}

func newGzipReadCloser(source io.ReadCloser) (*gzipReadCloser, error) {
	reader, err := gzip.NewReader(source)
	if err != nil {
		_ = source.Close()
		return nil, err
	}
	return &gzipReadCloser{reader: reader, source: source}, nil
}

func (g *gzipReadCloser) Read(p []byte) (int, error) {
	return g.reader.Read(p)
}

func (g *gzipReadCloser) Close() error {
	return errors.Join(g.reader.Close(), g.source.Close())
}

func gunzipBytes(raw []byte) ([]byte, error) {
	reader, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	defer func() { _ = reader.Close() }()
	decoded, err := io.ReadAll(io.LimitReader(reader, maxEstimateBytes+1))
	if err != nil {
		return nil, err
	}
	if len(decoded) > maxEstimateBytes {
		return nil, errors.New("解压后的上游回执超过 32 MiB")
	}
	return decoded, nil
}
