package reactoranalytics

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

// queryOutcome 是一次问数执行的完整结果，供 HTTP 试跑与自然语言提问共用。
type queryOutcome struct {
	DatasetID string
	Question  string
	Plan      QueryPlan
	QueryID   string
	Columns   []Column
	Rows      [][]any
	Truncated bool
	ElapsedMS int
	SQL       string
	Card      *genUICard
}

// runSemanticPlan 执行“语义模型 → 编译 → 只读执行 → 记录 plan 与结果”的完整链路。
// 调用方负责完成身份解析；失败也会尽量留下查询记录，便于诊断。
func (s *Service) runSemanticPlan(ctx context.Context, user identity.User, datasetID, dataSourceID, question string, plan QueryPlan) (queryOutcome, error) {
	out := queryOutcome{DatasetID: datasetID, Question: strings.TrimSpace(question), Plan: plan}
	dataset, err := s.loadDataset(ctx, datasetID)
	if err != nil {
		return out, err
	}
	if dataSourceID != "" && dataSourceID != dataset.DataSourceID {
		return out, resource.InvalidCode("dataset_mismatch", "数据集不属于该数据源")
	}
	fields, err := s.queryFields(ctx, dataset.ID)
	if err != nil {
		return out, err
	}
	metrics, err := s.queryMetrics(ctx, dataset.ID)
	if err != nil {
		return out, err
	}
	policy, err := s.loadPlanPolicy(ctx, dataset.ID, user.ID, user.Role)
	if err != nil {
		return out, err
	}
	dataSource, err := s.loadDataSource(ctx, dataset.DataSourceID)
	if err != nil {
		return out, err
	}
	sqlText, args, err := compilePlanForKind(dataset, fields, metrics, plan, policy, dataSourceKind(dataSource))
	if err != nil {
		return out, resource.InvalidCode("invalid_plan", err.Error())
	}
	if _, err := validateSelect(sqlText); err != nil {
		return out, err
	}
	password, err := s.openPassword(ctx, dataset.DataSourceID)
	if err != nil {
		return out, err
	}
	planJSON, err := json.Marshal(plan)
	if err != nil {
		return out, err
	}

	started := time.Now()
	result, runErr := s.executeQuery(ctx, dataSource, password, sqlText, args)
	result = applyColumnPolicy(result, fields, policy)
	elapsed := int(time.Since(started).Milliseconds())
	status, errorText := "ok", ""
	if runErr != nil {
		status, errorText = "failed", truncate(runErr.Error(), 1000)
	}
	queryID, err := s.insertQuery(ctx, dataset.DataSourceID, dataset.ID, user.ID, out.Question,
		planJSON, sqlText, status, errorText, len(result.Rows), elapsed)
	if err != nil {
		return out, err
	}
	out.QueryID = queryID
	out.Columns = result.Columns
	out.Rows = result.Rows
	out.Truncated = result.Truncated
	out.ElapsedMS = elapsed
	out.SQL = sqlText
	if runErr != nil {
		var appErr *resource.Error
		if errors.As(runErr, &appErr) && appErr.Code == "query_busy" {
			return out, appErr
		}
		return out, &resource.Error{
			Status: 400, Code: "query_failed", Message: "查询失败：" + errorText,
		}
	}
	if err := s.insertQueryResult(ctx, queryID, result); err != nil {
		return out, err
	}
	out.Card = buildAnalyticsCard(out, dataset, metrics)
	return out, nil
}

func (out queryOutcome) payload() map[string]any {
	return map[string]any{
		"queryId":   out.QueryID,
		"columns":   out.Columns,
		"rows":      out.Rows,
		"truncated": out.Truncated,
		"elapsedMs": out.ElapsedMS,
		"sql":       out.SQL,
		"plan":      out.Plan,
		"card":      out.Card,
	}
}
