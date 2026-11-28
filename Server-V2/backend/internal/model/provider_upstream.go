package model

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// providerModelsURL 按上游协议拼 /models 端点。
//
// anthropic 的模型列表在 /v1/models（需要 x-api-key + anthropic-version），
// 其余按 OpenAI 兼容约定拼在 base_url 之后。
func providerModelsURL(baseURL, api string) (string, error) {
	parsed, err := url.Parse(strings.TrimRight(strings.TrimSpace(baseURL), "/"))
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" {
		return "", errors.New("Base URL 必须是有效的 HTTP(S) 地址")
	}
	path := strings.TrimRight(parsed.Path, "/")
	if !strings.HasSuffix(path, "/models") {
		path += "/models"
	}
	parsed.Path = path
	parsed.RawPath = ""
	if api == "anthropic-messages" {
		query := parsed.Query()
		query.Set("limit", "1000")
		parsed.RawQuery = query.Encode()
	}
	return parsed.String(), nil
}

func providerHeaders(api, apiKey string, custom map[string]string) http.Header {
	headers := http.Header{}
	for key, value := range custom {
		headers.Set(key, value)
	}
	headers.Set("Accept", "application/json")
	switch api {
	case "anthropic-messages":
		headers.Set("X-Api-Key", apiKey)
		headers.Set("Anthropic-Version", "2023-06-01")
	default:
		headers.Set("Authorization", "Bearer "+apiKey)
	}
	return headers
}

func providerHTTPClient() *http.Client {
	transport := &http.Transport{
		DialContext:           (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		ForceAttemptHTTP2:     true,
		TLSHandshakeTimeout:   5 * time.Second,
		ResponseHeaderTimeout: 10 * time.Second,
	}
	return &http.Client{
		Transport: transport,
		// 禁止重定向：避免把 Authorization 带到另一台主机。
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func readProviderModelIDs(body io.Reader, limit int64) ([]DiscoveredModel, error) {
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, errors.New("上游响应无法读取或超过大小限制")
	}
	var result struct {
		Data []DiscoveredModel `json:"data"`
	}
	if err := json.Unmarshal(data, &result); err != nil || result.Data == nil {
		return nil, errors.New("上游模型列表响应格式无效")
	}
	seen := make(map[string]bool, len(result.Data))
	out := make([]DiscoveredModel, 0, len(result.Data))
	for _, item := range result.Data {
		id := strings.TrimSpace(item.ID)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, DiscoveredModel{ID: id})
	}
	return out, nil
}

func discoverProviderModels(
	ctx context.Context,
	baseURL, api, apiKey string,
	custom map[string]string,
) ([]DiscoveredModel, error) {
	endpoint, err := providerModelsURL(baseURL, api)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(apiKey) == "" {
		return nil, errors.New("供应商未配置密钥")
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, errors.New("Base URL 无效")
	}
	req.Header = providerHeaders(api, apiKey, custom)
	resp, err := providerHTTPClient().Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, errors.New("获取上游模型列表超时")
		}
		return nil, errors.New("获取上游模型列表失败，请检查 Base URL 与网络")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("上游返回 HTTP %d，请检查协议类型与密钥", resp.StatusCode)
	}
	return readProviderModelIDs(resp.Body, 2<<20)
}

func probeProviderModels(
	ctx context.Context,
	baseURL, api, apiKey string,
	custom map[string]string,
) (count int, status int, err error) {
	models, err := discoverProviderModels(ctx, baseURL, api, apiKey, custom)
	if err != nil {
		return 0, 0, err
	}
	return len(models), http.StatusOK, nil
}
