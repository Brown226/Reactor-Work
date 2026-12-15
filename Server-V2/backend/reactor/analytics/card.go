package reactoranalytics

import (
	"fmt"
	"strings"
)

const analyticsCardRowLimit = 50

// genUICard 是给聊天消息体用的声明式 UI 树（GenUI schema v1）。
// 它只描述展示，不参与执行；查询结果仍以 analytics_query / analytics_query_result 为准。
type genUICard struct {
	SchemaVersion string    `json:"schemaVersion"`
	Root          genUINode `json:"root"`
}

type genUINode struct {
	NodeID   string         `json:"nodeId"`
	Kind     string         `json:"kind"`
	Props    map[string]any `json:"props,omitempty"`
	Children []genUINode    `json:"children,omitempty"`
}

// buildAnalyticsCard 把一次成功的语义查询包装成“结论 + 表格 + 口径 + SQL”的卡片。
// 表格最多展示 50 行，完整结果仍在 queryId 对应的快照里。
func buildAnalyticsCard(out queryOutcome, dataset *Dataset, metrics []Metric) *genUICard {
	rows := out.Rows
	if len(rows) > analyticsCardRowLimit {
		rows = rows[:analyticsCardRowLimit]
	}
	header := make([]string, len(out.Columns))
	for i, column := range out.Columns {
		header[i] = column.Name
	}

	caption := fmt.Sprintf("queryId：%s · %d 行", out.QueryID, len(out.Rows))
	if out.Truncated {
		caption += fmt.Sprintf("（结果已截断，卡片最多展示 %d 行）", analyticsCardRowLimit)
	} else if len(out.Rows) > len(rows) {
		caption += fmt.Sprintf("（卡片最多展示 %d 行）", analyticsCardRowLimit)
	}

	children := []genUINode{
		{
			NodeID: "header",
			Kind:   "SectionHeader",
			Props: map[string]any{
				"title":       "问数结果",
				"description": strings.TrimSpace(out.Question),
			},
		},
		{
			NodeID: "result-table",
			Kind:   "Table",
			Props: map[string]any{
				"header":  header,
				"rows":    rows,
				"caption": caption,
			},
		},
	}
	if definition := metricDefinitionText(out.Plan, metrics); definition != "" {
		children = append(children, genUINode{
			NodeID: "definition",
			Kind:   "Callout",
			Props: map[string]any{
				"variant": "note",
				"title":   "口径",
				"message": definition + datasetFootnote(dataset),
			},
		})
	}
	if strings.TrimSpace(out.SQL) != "" {
		children = append(children, genUINode{
			NodeID: "sql",
			Kind:   "CodeBlock",
			Props: map[string]any{
				"title":     "查看 SQL",
				"language":  "sql",
				"code":      out.SQL,
				"collapsed": true,
			},
		})
	}

	return &genUICard{
		SchemaVersion: "1",
		Root: genUINode{
			NodeID:   "root",
			Kind:     "Stack",
			Children: children,
		},
	}
}

func metricDefinitionText(plan QueryPlan, metrics []Metric) string {
	if len(plan.Metrics) == 0 {
		return ""
	}
	byKey := make(map[string]Metric, len(metrics)*2)
	for _, metric := range metrics {
		byKey[strings.ToLower(metric.Name)] = metric
		if metric.Label != "" {
			byKey[strings.ToLower(metric.Label)] = metric
		}
	}
	parts := make([]string, 0, len(plan.Metrics))
	seen := make(map[string]bool, len(plan.Metrics))
	for _, wanted := range plan.Metrics {
		metric, ok := byKey[strings.ToLower(strings.TrimSpace(wanted.Name))]
		if !ok || seen[metric.Name] {
			continue
		}
		seen[metric.Name] = true
		label := metric.Label
		if label == "" {
			label = metric.Name
		}
		parts = append(parts, fmt.Sprintf("%s = %s", label, metricExpression(metric)))
	}
	if len(parts) == 0 {
		return ""
	}
	return "口径：" + strings.Join(parts, "；")
}

func metricExpression(metric Metric) string {
	expr := strings.TrimSpace(metric.Expression)
	switch metric.Aggregation {
	case "count_distinct":
		return "COUNT(DISTINCT " + expr + ")"
	case "count":
		return "COUNT(" + expr + ")"
	default:
		return strings.ToUpper(metric.Aggregation) + "(" + expr + ")"
	}
}

func datasetFootnote(dataset *Dataset) string {
	label := strings.TrimSpace(dataset.Label)
	if label == "" {
		label = dataset.Table
	}
	return fmt.Sprintf("；数据集：%s（%s.%s）", label, dataset.Schema, dataset.Table)
}
