package reactoranalytics

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func TestParsePlanReplyAcceptsFencedJSON(t *testing.T) {
	raw := "```json\n{\"dataset\":\"订单\",\"metrics\":[{\"name\":\" gmv \"}],\"dimensions\":[{\"name\":\"region\"}],\"limit\":0}\n```"
	plan, err := parsePlanReply(raw)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if plan.Dataset != "订单" || len(plan.Metrics) != 1 || plan.Metrics[0].Name != "gmv" {
		t.Fatalf("unexpected plan: %+v", plan)
	}
	if plan.Limit != 1000 {
		t.Fatalf("default limit = %d, want 1000", plan.Limit)
	}
}

func TestParsePlanReplyRejectsErrorAndEmptyMetrics(t *testing.T) {
	if _, err := parsePlanReply(`{"error":"缺少销售额指标"}`); err == nil || !strings.Contains(err.Error(), "缺少销售额指标") {
		t.Fatalf("want model error, got %v", err)
	}
	if _, err := parsePlanReply(`{"metrics":[]}`); err == nil || !strings.Contains(err.Error(), "没有给出任何指标") {
		t.Fatalf("want empty metrics error, got %v", err)
	}
	if _, err := parsePlanReply(`not json`); err == nil {
		t.Fatal("want error for non-JSON reply")
	}
}

func TestResolvePlannerDataset(t *testing.T) {
	scope := []plannerDataset{
		{ID: "d1", Table: "orders", Label: "订单"},
		{ID: "d2", Table: "users", Label: "用户"},
	}
	cases := []struct {
		ref, fallback, want string
	}{
		{"d2", "", "d2"},
		{"orders", "", "d1"},
		{"订单", "", "d1"},
		{"", "d2", "d2"},
	}
	for _, tc := range cases {
		got, err := resolvePlannerDataset(scope, tc.ref, tc.fallback)
		if err != nil {
			t.Fatalf("resolve %q: %v", tc.ref, err)
		}
		if got.ID != tc.want {
			t.Fatalf("resolve %q = %s, want %s", tc.ref, got.ID, tc.want)
		}
	}
	if _, err := resolvePlannerDataset(scope, "", ""); err == nil {
		t.Fatal("want ambiguous dataset error")
	}
	if _, err := resolvePlannerDataset(scope, "missing", ""); err == nil {
		t.Fatal("want unknown dataset error")
	}
	duplicated := []plannerDataset{
		{ID: "d1", Table: "orders", Label: "订单"},
		{ID: "d2", Table: "orders_copy", Label: "订单"},
	}
	if _, err := resolvePlannerDataset(duplicated, "订单", ""); err == nil {
		t.Fatal("want duplicate dataset label error")
	}
	if got, err := resolvePlannerDataset(duplicated, "d2", ""); err != nil || got.ID != "d2" {
		t.Fatalf("explicit id should resolve, got %+v err=%v", got, err)
	}
}

func TestVisibleModelFiltersDisabledAndHidden(t *testing.T) {
	fields := []Field{
		{Column: "region", Label: "区域", Role: "dimension"},
		{Column: "amount", Label: "金额", Role: "fact"},
	}
	metrics := []Metric{
		{Name: "gmv", Label: "销售额", Expression: "amount", Status: "active"},
		{Name: "old", Label: "停用指标", Expression: "amount", Status: "disabled"},
	}
	policy := &planPolicy{hiddenFields: map[string]bool{"amount": true}}
	visibleFields, visibleMetrics := visibleModel(fields, metrics, policy)
	if len(visibleFields) != 1 || visibleFields[0].Column != "region" {
		t.Fatalf("visible fields = %+v", visibleFields)
	}
	if len(visibleMetrics) != 0 {
		t.Fatalf("hidden-column metric and disabled metric must be filtered: %+v", visibleMetrics)
	}
	visibleFields, visibleMetrics = visibleModel(fields, metrics, nil)
	if len(visibleFields) != 2 || len(visibleMetrics) != 1 || visibleMetrics[0].Name != "gmv" {
		t.Fatalf("disabled metric must be filtered: fields=%+v metrics=%+v", visibleFields, visibleMetrics)
	}
}

func TestGeneratePlanPassesQuestionAndRepairHint(t *testing.T) {
	var gotPrompt string
	chat := func(_ context.Context, _, _, _, prompt string) (string, error) {
		gotPrompt = prompt
		return `{"metrics":[{"name":"gmv"}]}`, nil
	}
	scope := []plannerDataset{{ID: "d1", Label: "订单"}}
	if _, err := generatePlan(context.Background(), chat, "u1", "", "上个月卖了多少", scope, nil); err != nil {
		t.Fatalf("generate: %v", err)
	}
	if !strings.Contains(gotPrompt, "上个月卖了多少") || !strings.Contains(gotPrompt, `"id":"d1"`) {
		t.Fatalf("prompt missing question or scope: %s", gotPrompt)
	}
	prior := resource.InvalidCode("invalid_plan", "指标 gmv 不存在")
	if _, err := generatePlan(context.Background(), chat, "u1", "", "再试一次", scope, prior); err != nil {
		t.Fatalf("generate with repair: %v", err)
	}
	if !strings.Contains(gotPrompt, "指标 gmv 不存在") {
		t.Fatalf("prompt missing repair hint: %s", gotPrompt)
	}
}

func TestGeneratePlanRequiresChat(t *testing.T) {
	_, err := generatePlan(context.Background(), nil, "u1", "", "问题", nil, nil)
	var rerr *resource.Error
	if !errors.As(err, &rerr) || rerr.Code != "model_unavailable" {
		t.Fatalf("want model_unavailable, got %v", err)
	}
}

func TestRetryablePlanError(t *testing.T) {
	if !retryablePlanError(resource.InvalidCode("invalid_plan", "bad")) {
		t.Fatal("invalid_plan should retry")
	}
	if retryablePlanError(errors.New("db down")) {
		t.Fatal("plain error should not retry")
	}
}
