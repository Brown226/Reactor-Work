package reactoranalytics

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

// plannerDataset 是喂给模型的语义模型快照：只暴露业务名与口径，不暴露物理 SQL。
type plannerDataset struct {
	ID           string          `json:"id"`
	DataSourceID string          `json:"dataSourceId,omitempty"`
	Label        string          `json:"label"`
	Table        string          `json:"table"`
	Description  string          `json:"description,omitempty"`
	TimeField    string          `json:"timeField,omitempty"`
	Fields       []plannerField  `json:"fields"`
	Metrics      []plannerMetric `json:"metrics"`
}

type plannerField struct {
	Column      string `json:"column"`
	Label       string `json:"label"`
	Role        string `json:"role"`
	Unit        string `json:"unit,omitempty"`
	Description string `json:"description,omitempty"`
}

type plannerMetric struct {
	Name        string `json:"name"`
	Label       string `json:"label"`
	Unit        string `json:"unit,omitempty"`
	Description string `json:"description,omitempty"`
}

const planSystemPrompt = `你是企业数据查询规划器。根据用户问题，从给定的语义模型中选择一个数据集，输出一个 QueryPlan JSON。

规则：
1. 只能使用给定数据集里的字段 column/label 和指标 name/label，禁止编造字段名或指标名。
2. 指标必须来自 metrics；维度来自 role 为 dimension 或 time 的字段。
3. 相对时间请换算成具体日期（YYYY-MM-DD），today 由用户消息给出。
4. 只输出一个 JSON 对象，不要 Markdown 代码块，不要解释。
5. 无法回答时输出 {"error":"原因"}。

JSON 结构：
{"dataset":"数据集 id 或名称","metrics":[{"name":"指标名"}],"dimensions":[{"name":"字段"}],"filters":[{"field":"字段","op":"in","values":["值"]}],"timeRange":{"field":"时间字段","start":"2026-01-01","end":"2026-12-31","grain":"month"},"orderBy":[{"field":"指标或字段","desc":true}],"limit":1000}`

// generatePlan 调用一次文本模型并解析 QueryPlan。priorError 非空时做一次带错误信息的修正。
func generatePlan(ctx context.Context, chat extension.ChatFunc, actor, modelID, question string, scope []plannerDataset, priorError error) (QueryPlan, error) {
	if chat == nil {
		return QueryPlan{}, resource.InvalidCode("model_unavailable", "未配置可用的文本模型，无法解析自然语言问题")
	}
	snapshot, err := json.Marshal(scope)
	if err != nil {
		return QueryPlan{}, err
	}
	var prompt strings.Builder
	fmt.Fprintf(&prompt, "today: %s\n", time.Now().Format("2006-01-02"))
	fmt.Fprintf(&prompt, "用户问题：%s\n", strings.TrimSpace(question))
	fmt.Fprintf(&prompt, "语义模型：%s\n", snapshot)
	if priorError != nil {
		fmt.Fprintf(&prompt, "\n上一次生成的计划不可用，错误：%s\n请修正后只输出新的 JSON。", priorError.Error())
	}
	raw, err := chat(ctx, actor, modelID, planSystemPrompt, prompt.String())
	if err != nil {
		return QueryPlan{}, resource.InvalidCode("plan_failed", "模型调用失败："+err.Error())
	}
	return parsePlanReply(raw)
}

func parsePlanReply(raw string) (QueryPlan, error) {
	start := strings.Index(raw, "{")
	if start < 0 {
		return QueryPlan{}, resource.InvalidCode("plan_failed", "模型没有返回 JSON 计划")
	}
	var reply struct {
		QueryPlan
		Error string `json:"error"`
	}
	if err := json.NewDecoder(strings.NewReader(raw[start:])).Decode(&reply); err != nil {
		return QueryPlan{}, resource.InvalidCode("plan_failed", "模型返回的计划不是合法 JSON："+truncate(err.Error(), 200))
	}
	if strings.TrimSpace(reply.Error) != "" {
		return QueryPlan{}, resource.InvalidCode("plan_failed", strings.TrimSpace(reply.Error))
	}
	plan := reply.QueryPlan
	plan.Dataset = strings.TrimSpace(plan.Dataset)
	plan.Metrics = trimPlanMetrics(plan.Metrics)
	if len(plan.Metrics) == 0 {
		return QueryPlan{}, resource.InvalidCode("plan_failed", "模型没有给出任何指标")
	}
	if plan.Limit <= 0 {
		plan.Limit = 1000
	}
	if plan.Limit > 5000 {
		plan.Limit = 5000
	}
	return plan, nil
}

func trimPlanMetrics(items []PlanMetric) []PlanMetric {
	out := make([]PlanMetric, 0, len(items))
	for _, item := range items {
		name := strings.TrimSpace(item.Name)
		if name == "" {
			continue
		}
		out = append(out, PlanMetric{Name: name})
	}
	return out
}

// resolvePlannerDataset 把模型返回的 id/表名/业务名解析成唯一数据集。
func resolvePlannerDataset(scope []plannerDataset, ref, fallbackID string) (plannerDataset, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		if fallbackID != "" {
			for _, item := range scope {
				if item.ID == fallbackID {
					return item, nil
				}
			}
		}
		if len(scope) == 1 {
			return scope[0], nil
		}
		return plannerDataset{}, resource.InvalidCode("plan_failed", "问题涉及多个数据集，模型没有指定用哪一个")
	}
	want := strings.ToLower(ref)
	for _, item := range scope {
		if strings.ToLower(item.ID) == want {
			return item, nil
		}
	}
	// 修复：表名/业务名可能跨数据源重名，只认唯一匹配，不能静默取第一个。
	matched := -1
	for index, item := range scope {
		if strings.ToLower(item.Table) == want || strings.ToLower(item.Label) == want {
			if matched >= 0 {
				return plannerDataset{}, resource.InvalidCode("plan_failed", "数据集名称存在歧义，请指定数据集 id："+ref)
			}
			matched = index
		}
	}
	if matched >= 0 {
		return scope[matched], nil
	}
	return plannerDataset{}, resource.InvalidCode("plan_failed", "模型选择了不存在的数据集："+ref)
}

// plannerScope 加载已发布且配置了启用指标的数据集，作为模型的候选范围；
// 同时按提问人的行列策略过滤隐藏字段/指标，避免把用户不可见的语义对象喂给模型。
func (s *Service) plannerScope(ctx context.Context, user identity.User, dataSourceID, datasetID string) ([]plannerDataset, error) {
	var datasets []Dataset
	if datasetID != "" {
		dataset, err := s.loadDataset(ctx, datasetID)
		if err != nil {
			return nil, err
		}
		if dataSourceID != "" && dataset.DataSourceID != dataSourceID {
			return nil, resource.InvalidCode("dataset_mismatch", "数据集不属于该数据源")
		}
		if dataset.Status != "published" {
			return nil, resource.InvalidCode("dataset_draft", "数据集尚未发布，不能用于自然语言提问")
		}
		datasets = []Dataset{*dataset}
	} else {
		items, err := s.queryDatasets(ctx, dataSourceID)
		if err != nil {
			return nil, err
		}
		for _, item := range items {
			if item.Status == "published" {
				datasets = append(datasets, item)
			}
		}
	}
	scope := make([]plannerDataset, 0, len(datasets))
	for _, dataset := range datasets {
		fields, err := s.queryFields(ctx, dataset.ID)
		if err != nil {
			return nil, err
		}
		metrics, err := s.queryMetrics(ctx, dataset.ID)
		if err != nil {
			return nil, err
		}
		policy, err := s.loadPlanPolicy(ctx, dataset.ID, user.ID, user.Role)
		if err != nil {
			return nil, err
		}
		fields, metrics = visibleModel(fields, metrics, policy)
		if len(metrics) == 0 {
			continue
		}
		item := plannerDataset{
			ID: dataset.ID, DataSourceID: dataset.DataSourceID, Label: dataset.Label, Table: dataset.Table,
			Description: dataset.Description, TimeField: dataset.TimeField,
			Fields:  make([]plannerField, 0, len(fields)),
			Metrics: make([]plannerMetric, 0, len(metrics)),
		}
		for _, field := range fields {
			item.Fields = append(item.Fields, plannerField{
				Column: field.Column, Label: field.Label, Role: field.Role,
				Unit: field.Unit, Description: field.Description,
			})
		}
		for _, metric := range metrics {
			item.Metrics = append(item.Metrics, plannerMetric{
				Name: metric.Name, Label: metric.Label, Unit: metric.Unit, Description: metric.Description,
			})
		}
		scope = append(scope, item)
	}
	if len(scope) == 0 {
		return nil, resource.InvalidCode("no_dataset", "没有可用的数据集：请先发布数据集并配置指标")
	}
	return scope, nil
}

func retryablePlanError(err error) bool {
	var rerr *resource.Error
	if !errors.As(err, &rerr) {
		return false
	}
	return rerr.Code == "plan_failed" || rerr.Code == "invalid_plan"
}
