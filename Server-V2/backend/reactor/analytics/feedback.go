package reactoranalytics

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"
)

type Feedback struct {
	ID        string    `json:"id"`
	DatasetID string    `json:"datasetId,omitempty"`
	QueryID   string    `json:"queryId"`
	Question  string    `json:"question"`
	Expected  string    `json:"expected"`
	Note      string    `json:"note"`
	Status    string    `json:"status"`
	CreatedBy string    `json:"createdBy,omitempty"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type feedbackInput struct {
	Expected string `json:"expected"`
	Note     string `json:"note"`
}

type DiagnosisHint struct {
	Code    string `json:"code"`
	Level   string `json:"level"`
	Message string `json:"message"`
}

type Diagnosis struct {
	Query        QueryRecord     `json:"query"`
	DatasetLabel string          `json:"datasetLabel,omitempty"`
	Hints        []DiagnosisHint `json:"hints"`
}

type CellDiff struct {
	Row    int    `json:"row"`
	Column string `json:"column"`
	Base   any    `json:"base"`
	Target any    `json:"target"`
}

type QueryDiff struct {
	BaseQueryID    string     `json:"baseQueryId"`
	TargetQueryID  string     `json:"targetQueryId"`
	ColumnsAdded   []string   `json:"columnsAdded"`
	ColumnsRemoved []string   `json:"columnsRemoved"`
	RowCountBase   int        `json:"rowCountBase"`
	RowCountTarget int        `json:"rowCountTarget"`
	ChangedCells   int        `json:"changedCells"`
	Sample         []CellDiff `json:"sample"`
	Identical      bool       `json:"identical"`
}

// diagnose 是确定性的排障提示，不调用模型：只看查询记录、计划和结果形状。
func diagnose(record QueryRecord, dataset *Dataset) []DiagnosisHint {
	hints := make([]DiagnosisHint, 0, 6)
	if record.Status != "ok" {
		hints = append(hints, DiagnosisHint{
			Code: "query_failed", Level: "error",
			Message: "查询执行失败：" + strings.TrimSpace(record.Error),
		})
	}
	if record.Result == nil {
		hints = append(hints, DiagnosisHint{
			Code: "missing_result", Level: "warn",
			Message: "这次查询没有结果快照，无法判断数据形状。",
		})
	}
	if record.Status == "ok" && record.RowCount == 0 {
		hints = append(hints, DiagnosisHint{
			Code: "empty_result", Level: "warn",
			Message: "结果为空：先放宽时间范围，再逐个去掉过滤条件，确认数据集本身有数据。",
		})
	}
	if record.Result != nil && record.Result.Truncated {
		hints = append(hints, DiagnosisHint{
			Code: "truncated", Level: "warn",
			Message: "结果被截断：收窄时间范围或增加过滤条件，再看完整口径。",
		})
	}
	if record.ElapsedMS > 5000 {
		hints = append(hints, DiagnosisHint{
			Code: "slow_query", Level: "info",
			Message: fmt.Sprintf("查询耗时 %d ms：考虑给时间字段加索引，或先按天聚合。", record.ElapsedMS),
		})
	}

	var plan QueryPlan
	planOK := len(record.Plan) > 0 && json.Unmarshal(record.Plan, &plan) == nil
	if planOK {
		if dataset != nil && dataset.TimeField != "" && plan.TimeRange == nil {
			hints = append(hints, DiagnosisHint{
				Code: "no_time_range", Level: "info",
				Message: "没有限定时间范围，可能扫了全表；补上起止日期结果会更稳。",
			})
		}
		if plan.TimeRange != nil && (plan.TimeRange.Start == "" || plan.TimeRange.End == "") {
			hints = append(hints, DiagnosisHint{
				Code: "open_time_range", Level: "info",
				Message: "时间范围只给了一端，边界口径可能和预期不一致。",
			})
		}
		for _, filter := range plan.Filters {
			if filter.Op != "like" {
				continue
			}
			for _, value := range filter.Values {
				if strings.HasPrefix(strings.TrimSpace(value), "%") {
					hints = append(hints, DiagnosisHint{
						Code: "leading_wildcard", Level: "info",
						Message: fmt.Sprintf("过滤「%s」以 %% 开头，索引用不上，数据量大时会慢。", filter.Field),
					})
					break
				}
			}
		}
	} else if len(record.Plan) > 0 {
		hints = append(hints, DiagnosisHint{
			Code: "invalid_plan", Level: "warn",
			Message: "留痕的计划解析失败，模型可能被改过；建议对照当前语义模型复核。",
		})
	}

	if record.Result != nil && len(record.Result.Rows) > 0 {
		for index, column := range record.Result.Columns {
			allNull := true
			for _, row := range record.Result.Rows {
				if index < len(row) && row[index] != nil {
					allNull = false
					break
				}
			}
			if allNull {
				hints = append(hints, DiagnosisHint{
					Code: "all_null_column", Level: "warn",
					Message: fmt.Sprintf("列「%s」全为空，检查字段映射或关联条件。", column.Name),
				})
			}
		}
	}

	rank := map[string]int{"error": 0, "warn": 1, "info": 2}
	sort.SliceStable(hints, func(i, j int) bool {
		return rank[hints[i].Level] < rank[hints[j].Level]
	})
	return hints
}

// diffQueryResults 按列名对齐、按行号逐格比较，只用于同口径的两次执行。
func diffQueryResults(base, target QueryRecord) QueryDiff {
	diff := QueryDiff{
		BaseQueryID:    base.ID,
		TargetQueryID:  target.ID,
		RowCountBase:   base.RowCount,
		RowCountTarget: target.RowCount,
		ColumnsAdded:   []string{},
		ColumnsRemoved: []string{},
		Sample:         []CellDiff{},
	}
	if base.Result == nil || target.Result == nil {
		return diff
	}

	baseIndex := make(map[string]int, len(base.Result.Columns))
	for index, column := range base.Result.Columns {
		baseIndex[column.Name] = index
	}
	targetIndex := make(map[string]int, len(target.Result.Columns))
	for index, column := range target.Result.Columns {
		targetIndex[column.Name] = index
	}
	for _, column := range target.Result.Columns {
		if _, ok := baseIndex[column.Name]; !ok {
			diff.ColumnsAdded = append(diff.ColumnsAdded, column.Name)
		}
	}
	for _, column := range base.Result.Columns {
		if _, ok := targetIndex[column.Name]; !ok {
			diff.ColumnsRemoved = append(diff.ColumnsRemoved, column.Name)
		}
	}

	rows := len(base.Result.Rows)
	if len(target.Result.Rows) < rows {
		rows = len(target.Result.Rows)
	}
	for row := 0; row < rows; row++ {
		for _, column := range base.Result.Columns {
			targetCol, ok := targetIndex[column.Name]
			if !ok {
				continue
			}
			baseCol := baseIndex[column.Name]
			if baseCol >= len(base.Result.Rows[row]) || targetCol >= len(target.Result.Rows[row]) {
				continue
			}
			baseValue := base.Result.Rows[row][baseCol]
			targetValue := target.Result.Rows[row][targetCol]
			if canonicalValue(baseValue) == canonicalValue(targetValue) {
				continue
			}
			diff.ChangedCells++
			if len(diff.Sample) < 20 {
				diff.Sample = append(diff.Sample, CellDiff{
					Row: row, Column: column.Name, Base: baseValue, Target: targetValue,
				})
			}
		}
	}

	diff.Identical = len(diff.ColumnsAdded) == 0 && len(diff.ColumnsRemoved) == 0 &&
		diff.RowCountBase == diff.RowCountTarget && diff.ChangedCells == 0
	return diff
}
