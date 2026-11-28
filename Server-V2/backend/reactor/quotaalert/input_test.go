package reactorquotaalert

import (
	"math/big"
	"net/http/httptest"
	"testing"
	"time"
)

func TestNormalizeScope(t *testing.T) {
	all, err := normalizeScope(" all ", nil)
	if err != nil || all.Type != "all" || all.ID != nil {
		t.Fatalf("全局范围解析错误: %+v %v", all, err)
	}
	empty := ""
	if _, err := normalizeScope("all", &empty); err != nil {
		t.Fatalf("all 的空 scopeId 应归一化为空: %v", err)
	}
	if _, err := normalizeScope("all", stringPointer("11111111-1111-1111-1111-111111111111")); err == nil {
		t.Fatal("all 带 scopeId 应被拒绝")
	}

	groupID := "11111111-1111-1111-1111-111111111111"
	group, err := normalizeScope(" GROUP ", &groupID)
	if err != nil || group.Type != "group" || group.ID == nil || *group.ID != groupID {
		t.Fatalf("分组范围解析错误: %+v %v", group, err)
	}
	user, err := normalizeScope("user", stringPointer("AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE"))
	if err != nil || user.ID == nil || *user.ID != "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" {
		t.Fatalf("用户范围未规范化: %+v %v", user, err)
	}
	for _, tc := range []struct {
		name      string
		scopeType string
		scopeID   *string
	}{
		{"未知类型", "team", nil},
		{"分组缺少 ID", "group", nil},
		{"用户空 ID", "user", stringPointer("")},
		{"非法 UUID", "group", stringPointer("not-a-uuid")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := normalizeScope(tc.scopeType, tc.scopeID); err == nil {
				t.Fatal("非法范围未被拒绝")
			}
		})
	}
}

func TestThresholdDecision(t *testing.T) {
	for _, tc := range []struct {
		name      string
		quota     string
		balance   string
		threshold int
		percent   string
		reached   bool
	}{
		{name: "恰好达标", quota: "100.000000", balance: "20", threshold: 80, percent: "80.00", reached: true},
		{name: "未达阈值", quota: "100", balance: "20", threshold: 81, percent: "80.00", reached: false},
		{name: "按原始精度比较", quota: "200", balance: "199.99", threshold: 1, percent: "0.01", reached: false},
		{name: "四舍五入", quota: "3", balance: "1", threshold: 67, percent: "66.67", reached: false},
		{name: "超过阈值", quota: "3", balance: "2", threshold: 33, percent: "33.33", reached: true},
		{name: "零额度", quota: "0", balance: "0", threshold: 1, percent: "0.00", reached: false},
		{name: "负额度", quota: "-100", balance: "0", threshold: 1, percent: "0.00", reached: false},
		{name: "余额大于额度", quota: "100", balance: "120", threshold: 1, percent: "-20.00", reached: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			percent, reached, err := thresholdDecision(tc.quota, tc.balance, tc.threshold)
			if err != nil {
				t.Fatal(err)
			}
			if percent != tc.percent || reached != tc.reached {
				t.Fatalf("percent=%s reached=%v, want %s/%v", percent, reached, tc.percent, tc.reached)
			}
		})
	}
	if _, _, err := thresholdDecision("bad", "0", 50); err == nil {
		t.Fatal("非法额度应返回错误")
	}
}

func TestFormatPercent(t *testing.T) {
	for value, want := range map[*big.Rat]string{
		big.NewRat(1, 1):      "1.00",
		big.NewRat(1, 200):    "0.01",
		big.NewRat(-1, 200):   "-0.01",
		big.NewRat(9999, 100): "99.99",
	} {
		if got := formatPercent(value); got != want {
			t.Fatalf("formatPercent(%s)=%s, want=%s", value.RatString(), got, want)
		}
	}
}

func TestParseAlertFilter(t *testing.T) {
	ruleID := "11111111-1111-1111-1111-111111111111"
	userID := "22222222-2222-2222-2222-222222222222"
	request := httptest.NewRequest("GET",
		"/quota-alerts?ruleId="+ruleID+"&userId="+userID+"&acknowledged=false&page=2&pageSize=50", nil)
	filter, err := parseAlertFilter(request)
	if err != nil {
		t.Fatal(err)
	}
	if filter.RuleID == nil || *filter.RuleID != ruleID ||
		filter.UserID == nil || *filter.UserID != userID ||
		filter.Acknowledged == nil || *filter.Acknowledged ||
		filter.Page != 2 || filter.PageSize != 50 {
		t.Fatalf("过滤条件解析错误: %+v", filter)
	}
	for _, raw := range []string{
		"/quota-alerts?pageSize=0",
		"/quota-alerts?pageSize=201",
		"/quota-alerts?ruleId=bad",
		"/quota-alerts?acknowledged=maybe",
	} {
		if _, err := parseAlertFilter(httptest.NewRequest("GET", raw, nil)); err == nil {
			t.Fatalf("非法参数未被拒绝: %s", raw)
		}
	}
}

func TestQuotaAlertInterval(t *testing.T) {
	t.Setenv(quotaAlertIntervalEnv, "20s")
	if service := New(); service.interval != 20*time.Second || service.initialDelay != 30*time.Second {
		t.Fatalf("interval=%s initialDelay=%s", service.interval, service.initialDelay)
	}
	t.Setenv(quotaAlertIntervalEnv, "not-a-duration")
	if service := New(); service.interval != defaultQuotaInterval || service.initialDelay != defaultInitialDelay {
		t.Fatalf("非法 interval 应回落默认值，实际 interval=%s initialDelay=%s", service.interval, service.initialDelay)
	}
}

func TestCloseIsIdempotent(t *testing.T) {
	service := New()
	if err := service.Close(); err != nil {
		t.Fatal(err)
	}
	if err := service.Close(); err != nil {
		t.Fatal(err)
	}
}

func stringPointer(value string) *string {
	return &value
}
