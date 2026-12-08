package reactordesktoppolicy

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/mcp"
)

const (
	maxListEntries                = 200
	maxAlertThresholds            = 10
	maxProductDocsURLLength       = 500
	defaultDesktopApprovalMode    = "build"
	defaultAlertThresholdValueOne = 80
	defaultAlertThresholdValueTwo = 100
)

var canonicalApprovalModes = map[string]struct{}{
	"plan":  {},
	"build": {},
	"edit":  {},
	"yolo":  {},
}

var legacyApprovalModes = map[string]string{
	"readonly": "plan",
	"strict":   "edit",
	"balanced": "build",
	"trust":    "yolo",
	"review":   "plan",
}

// Quota 是桌面策略中的额度展示/告警配置；这里不承担额度计算。
type Quota struct {
	MonthlyTokenLimit *int64 `json:"monthlyTokenLimit"`
	AlertThresholds   []int  `json:"alertThresholds"`
}

// Policy 是 desktop_policy.policy 的稳定业务对象，不包含管理审计字段。
type Policy struct {
	DefaultApprovalMode string   `json:"defaultApprovalMode"`
	CommandBlacklist    []string `json:"commandBlacklist"`
	EgressAllowlist     []string `json:"egressAllowlist"`
	Quota               Quota    `json:"quota"`
	ProductDocsURL      *string  `json:"productDocsUrl"`
}

type quotaInput struct {
	MonthlyTokenLimit *int64 `json:"monthlyTokenLimit"`
	AlertThresholds   *[]int `json:"alertThresholds"`
}

type policyInput struct {
	DefaultApprovalMode *string     `json:"defaultApprovalMode"`
	CommandBlacklist    []string    `json:"commandBlacklist"`
	EgressAllowlist     []string    `json:"egressAllowlist"`
	Quota               *quotaInput `json:"quota"`
	ProductDocsURL      *string     `json:"productDocsUrl"`
}

type storedPolicy struct {
	Policy    Policy
	UpdatedAt *time.Time
	UpdatedBy *string
}

func defaultPolicy() Policy {
	return Policy{
		DefaultApprovalMode: defaultDesktopApprovalMode,
		CommandBlacklist:    []string{},
		EgressAllowlist:     []string{},
		Quota: Quota{
			MonthlyTokenLimit: nil,
			AlertThresholds:   []int{defaultAlertThresholdValueOne, defaultAlertThresholdValueTwo},
		},
		ProductDocsURL: nil,
	}
}

func normalizeApprovalMode(value string) (string, error) {
	mode := strings.ToLower(strings.TrimSpace(value))
	if _, ok := canonicalApprovalModes[mode]; ok {
		return mode, nil
	}
	if mapped, ok := legacyApprovalModes[mode]; ok {
		return mapped, nil
	}
	return "", errors.New("defaultApprovalMode 仅支持 plan / build / edit / yolo（兼容旧模式词）")
}

func normalizeStringList(values []string, label string) ([]string, error) {
	seen := make(map[string]struct{}, len(values))
	result := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		result = append(result, value)
	}
	if len(result) > maxListEntries {
		return nil, fmt.Errorf("%s 最多 %d 条", label, maxListEntries)
	}
	return result, nil
}

func normalizeThresholds(values []int) ([]int, error) {
	seen := make(map[int]struct{}, len(values))
	result := make([]int, 0, len(values))
	for _, value := range values {
		if value < 0 || value > 100 {
			return nil, errors.New("quota.alertThresholds 仅支持 0-100")
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		result = append(result, value)
	}
	if len(result) > maxAlertThresholds {
		return nil, fmt.Errorf("quota.alertThresholds 最多 %d 个", maxAlertThresholds)
	}
	return result, nil
}

func normalizeProductDocsURL(value string) (*string, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return nil, errors.New("productDocsUrl 不能为空字符串")
	}
	if utf8.RuneCountInString(trimmed) > maxProductDocsURLLength {
		return nil, fmt.Errorf("productDocsUrl 最多 %d 个字符", maxProductDocsURLLength)
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" {
		return nil, errors.New("productDocsUrl 必须是合法的 http/https 地址")
	}
	if !strings.EqualFold(parsed.Scheme, "http") && !strings.EqualFold(parsed.Scheme, "https") {
		return nil, errors.New("productDocsUrl 仅支持 http/https")
	}
	return &trimmed, nil
}

func normalizePolicy(input policyInput) (Policy, error) {
	policy := defaultPolicy()
	if input.DefaultApprovalMode != nil {
		mode, err := normalizeApprovalMode(*input.DefaultApprovalMode)
		if err != nil {
			return Policy{}, err
		}
		policy.DefaultApprovalMode = mode
	}
	if input.CommandBlacklist != nil {
		list, err := normalizeStringList(input.CommandBlacklist, "commandBlacklist")
		if err != nil {
			return Policy{}, err
		}
		policy.CommandBlacklist = list
	}
	if input.EgressAllowlist != nil {
		list, err := normalizeStringList(input.EgressAllowlist, "egressAllowlist")
		if err != nil {
			return Policy{}, err
		}
		policy.EgressAllowlist = list
	}
	if input.Quota != nil {
		if input.Quota.MonthlyTokenLimit != nil {
			if *input.Quota.MonthlyTokenLimit <= 0 {
				return Policy{}, errors.New("quota.monthlyTokenLimit 必须大于 0 或为 null")
			}
			limit := *input.Quota.MonthlyTokenLimit
			policy.Quota.MonthlyTokenLimit = &limit
		}
		if input.Quota.AlertThresholds != nil {
			thresholds, err := normalizeThresholds(*input.Quota.AlertThresholds)
			if err != nil {
				return Policy{}, err
			}
			policy.Quota.AlertThresholds = thresholds
		}
	}
	if input.ProductDocsURL != nil {
		docsURL, err := normalizeProductDocsURL(*input.ProductDocsURL)
		if err != nil {
			return Policy{}, err
		}
		policy.ProductDocsURL = docsURL
	}
	return policy, nil
}

func normalizeStoredPolicy(raw []byte) (Policy, error) {
	policy := defaultPolicy()
	if len(raw) == 0 {
		return policy, nil
	}
	var stored Policy
	if err := json.Unmarshal(raw, &stored); err != nil {
		return Policy{}, fmt.Errorf("桌面策略内容不是合法 JSON: %w", err)
	}
	if mode, err := normalizeApprovalMode(stored.DefaultApprovalMode); err == nil {
		policy.DefaultApprovalMode = mode
	}
	policy.CommandBlacklist = normalizeStoredList(stored.CommandBlacklist)
	policy.EgressAllowlist = normalizeStoredList(stored.EgressAllowlist)
	if stored.Quota.MonthlyTokenLimit != nil && *stored.Quota.MonthlyTokenLimit > 0 {
		limit := *stored.Quota.MonthlyTokenLimit
		policy.Quota.MonthlyTokenLimit = &limit
	}
	if stored.Quota.AlertThresholds != nil {
		policy.Quota.AlertThresholds = normalizeStoredThresholds(stored.Quota.AlertThresholds)
	}
	if stored.ProductDocsURL != nil {
		if docsURL, err := normalizeProductDocsURL(*stored.ProductDocsURL); err == nil {
			policy.ProductDocsURL = docsURL
		}
	}
	return policy, nil
}

func normalizeStoredList(values []string) []string {
	list, err := normalizeStringList(values, "")
	if err != nil {
		seen := make(map[string]struct{}, len(values))
		list = make([]string, 0, min(len(values), maxListEntries))
		for _, value := range values {
			value = strings.TrimSpace(value)
			if value == "" {
				continue
			}
			if _, ok := seen[value]; ok {
				continue
			}
			seen[value] = struct{}{}
			list = append(list, value)
			if len(list) == maxListEntries {
				break
			}
		}
	}
	if list == nil {
		return []string{}
	}
	return list
}

func normalizeStoredThresholds(values []int) []int {
	seen := make(map[int]struct{}, len(values))
	result := make([]int, 0, len(values))
	for _, value := range values {
		if value < 0 || value > 100 {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		result = append(result, value)
		if len(result) == maxAlertThresholds {
			break
		}
	}
	if result == nil {
		return []int{}
	}
	return result
}

// derivePolicyVersion 使用策略更新时间与归一化后的策略内容生成稳定版本。
func derivePolicyVersion(updatedAt *time.Time, policy Policy) string {
	timestamp := ""
	if updatedAt != nil {
		timestamp = updatedAt.UTC().Format(time.RFC3339Nano)
	}
	content, _ := json.Marshal(policy)
	sum := sha256.Sum256([]byte(timestamp + "\n" + string(content)))
	return hex.EncodeToString(sum[:])[:32]
}

// derivePolicyVersionWithManaged 把托管 MCP 面纳入内容版本：工具策略变化后，
// 端侧 PermissionService 必须使会话级「不再询问」授权失效，否则旧 allow 会覆盖新 block/ask。
func derivePolicyVersionWithManaged(updatedAt *time.Time, policy Policy, managed []mcp.ManagedMcpServer) string {
	return derivePolicyVersionWithCapabilities(updatedAt, policy, managed, false)
}

// derivePolicyVersionWithCapabilities 在托管 MCP 之外再纳入按 viewer 计算的开发能力。
//
// 为什么必须纳入：`developmentAllowed` 来自 interface_mode_policy 表，不参与
// `desktop_policy.updated_at`，管理员收回开发者权限时版本号否则不变，端侧已开的会话
// 会继续保留旧的会话级授权与宽工具面。把能力值一起哈希，收回即换版本。
func derivePolicyVersionWithCapabilities(
	updatedAt *time.Time,
	policy Policy,
	managed []mcp.ManagedMcpServer,
	developmentAllowed bool,
) string {
	timestamp := ""
	if updatedAt != nil {
		timestamp = updatedAt.UTC().Format(time.RFC3339Nano)
	}
	content, _ := json.Marshal(struct {
		Policy             Policy                 `json:"policy"`
		Managed            []mcp.ManagedMcpServer `json:"managedMcp"`
		DevelopmentAllowed bool                   `json:"developmentAllowed"`
	}{Policy: policy, Managed: managed, DevelopmentAllowed: developmentAllowed})
	sum := sha256.Sum256([]byte(timestamp + "\n" + string(content)))
	return hex.EncodeToString(sum[:])[:32]
}
