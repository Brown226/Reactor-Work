package reactoranalytics

import (
	"encoding/json"
	"time"
)

type RowRule struct {
	ID          string    `json:"id"`
	DatasetID   string    `json:"datasetId"`
	FieldID     string    `json:"fieldId"`
	Column      string    `json:"column"`
	SubjectType string    `json:"subjectType"`
	SubjectID   string    `json:"subjectId"`
	Operator    string    `json:"operator"`
	Values      []string  `json:"values"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

type ColumnRule struct {
	ID          string    `json:"id"`
	DatasetID   string    `json:"datasetId"`
	FieldID     string    `json:"fieldId"`
	Column      string    `json:"column"`
	Label       string    `json:"label"`
	SubjectType string    `json:"subjectType"`
	SubjectID   string    `json:"subjectId"`
	Mask        string    `json:"mask"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

type TrustedQuery struct {
	ID              string          `json:"id"`
	DatasetID       string          `json:"datasetId"`
	Question        string          `json:"question"`
	Plan            json.RawMessage `json:"plan"`
	ExpectedColumns []Column        `json:"expectedColumns"`
	ExpectedRows    [][]any         `json:"expectedRows"`
	Status          string          `json:"status"`
	CreatedAt       time.Time       `json:"createdAt"`
	UpdatedAt       time.Time       `json:"updatedAt"`
}

type rowRuleInput struct {
	FieldID     string   `json:"fieldId"`
	SubjectType string   `json:"subjectType"`
	SubjectID   string   `json:"subjectId"`
	Operator    string   `json:"operator"`
	Values      []string `json:"values"`
}

type columnRuleInput struct {
	FieldID     string `json:"fieldId"`
	SubjectType string `json:"subjectType"`
	SubjectID   string `json:"subjectId"`
	Mask        string `json:"mask"`
}

type trustedQueryInput struct {
	QueryID  string `json:"queryId"`
	Question string `json:"question"`
}

type RegressionItem struct {
	ID       string `json:"id"`
	Question string `json:"question"`
	Status   string `json:"status"`
	Error    string `json:"error,omitempty"`
	RowCount int    `json:"rowCount"`
}

type RegressionReport struct {
	Total  int              `json:"total"`
	Passed int              `json:"passed"`
	Failed int              `json:"failed"`
	Items  []RegressionItem `json:"items"`
}

// planPolicy 是编译期和结果层共用的权限视图。
type planPolicy struct {
	rowRules     []RowRule
	hiddenFields map[string]bool
	nullFields   map[string]bool
}

func (p *planPolicy) hides(column string) bool {
	return p != nil && p.hiddenFields[column]
}

func (p *planPolicy) nulls(column string) bool {
	return p != nil && p.nullFields[column]
}

func ruleApplies(subjectType, subjectID, userID, role string) bool {
	if subjectType == "user" {
		return subjectID != "" && subjectID == userID
	}
	if subjectType == "role" {
		return subjectID != "" && subjectID == role
	}
	return false
}
