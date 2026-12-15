package reactoranalytics

import (
	"strings"
	"time"
)

type Dataset struct {
	ID           string    `json:"id"`
	DataSourceID string    `json:"dataSourceId"`
	Schema       string    `json:"schema"`
	Table        string    `json:"table"`
	Label        string    `json:"label"`
	Description  string    `json:"description"`
	TimeField    string    `json:"timeField,omitempty"`
	Grain        string    `json:"grain,omitempty"`
	Status       string    `json:"status"`
	CreatedAt    time.Time `json:"createdAt"`
	UpdatedAt    time.Time `json:"updatedAt"`
}

type Field struct {
	ID          string `json:"id"`
	DatasetID   string `json:"datasetId"`
	Column      string `json:"column"`
	Label       string `json:"label"`
	Role        string `json:"role"`
	DataType    string `json:"dataType"`
	Unit        string `json:"unit,omitempty"`
	Description string `json:"description,omitempty"`
	Ordinal     int    `json:"ordinal"`
}

type Metric struct {
	ID          string    `json:"id"`
	DatasetID   string    `json:"datasetId"`
	Name        string    `json:"name"`
	Label       string    `json:"label"`
	Expression  string    `json:"expression"`
	Aggregation string    `json:"aggregation"`
	Unit        string    `json:"unit,omitempty"`
	Description string    `json:"description,omitempty"`
	Status      string    `json:"status"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

type datasetInput struct {
	DataSourceID string `json:"dataSourceId"`
	Schema       string `json:"schema"`
	Table        string `json:"table"`
	Label        string `json:"label"`
	Description  string `json:"description"`
}

type datasetPatch struct {
	Label       *string `json:"label"`
	Description *string `json:"description"`
	TimeField   *string `json:"timeField"`
	Grain       *string `json:"grain"`
	Status      *string `json:"status"`
}

type fieldPatch struct {
	Label       *string `json:"label"`
	Role        *string `json:"role"`
	Unit        *string `json:"unit"`
	Description *string `json:"description"`
}

type metricInput struct {
	Name        string `json:"name"`
	Label       string `json:"label"`
	Expression  string `json:"expression"`
	Aggregation string `json:"aggregation"`
	Unit        string `json:"unit"`
	Description string `json:"description"`
	Status      string `json:"status"`
}

type planInput struct {
	DataSourceID string    `json:"dataSourceId"`
	DatasetID    string    `json:"datasetId"`
	Question     string    `json:"question"`
	Plan         QueryPlan `json:"plan"`
}

// QueryPlan 是模型输出的结构化查询，编译器只认语义层里的名字。
type QueryPlan struct {
	Dataset    string          `json:"dataset,omitempty"`
	Metrics    []PlanMetric    `json:"metrics"`
	Dimensions []PlanDimension `json:"dimensions,omitempty"`
	Filters    []PlanFilter    `json:"filters,omitempty"`
	TimeRange  *PlanTimeRange  `json:"timeRange,omitempty"`
	OrderBy    []PlanOrder     `json:"orderBy,omitempty"`
	Limit      int             `json:"limit,omitempty"`
}

type PlanMetric struct {
	Name string `json:"name"`
}

type PlanDimension struct {
	Name string `json:"name"`
}

type PlanFilter struct {
	Field  string   `json:"field"`
	Op     string   `json:"op"`
	Values []string `json:"values,omitempty"`
}

type PlanTimeRange struct {
	Field string `json:"field"`
	Start string `json:"start,omitempty"`
	End   string `json:"end,omitempty"`
	Grain string `json:"grain,omitempty"`
}

type PlanOrder struct {
	Field string `json:"field"`
	Desc  bool   `json:"desc"`
}

var roleNames = map[string]bool{
	"dimension": true, "identifier": true, "fact": true, "time": true, "filter": true,
}

// inferRole 按列名和类型起草角色，建模人再人工确认。
func inferRole(column, dataType string) string {
	lower := strings.ToLower(strings.TrimSpace(dataType))
	switch {
	case strings.Contains(lower, "timestamp"), lower == "date", strings.HasPrefix(lower, "time"):
		return "time"
	case column == "id", strings.HasSuffix(column, "_id"):
		return "identifier"
	case lower == "smallint", lower == "integer", lower == "bigint", lower == "numeric",
		lower == "decimal", lower == "real", lower == "double precision":
		return "fact"
	default:
		return "dimension"
	}
}
