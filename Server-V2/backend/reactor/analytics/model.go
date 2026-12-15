package reactoranalytics

import (
	"encoding/json"
	"time"
)

type DataSource struct {
	ID            string     `json:"id"`
	Name          string     `json:"name"`
	Kind          string     `json:"kind"`
	Host          string     `json:"host"`
	Port          int        `json:"port"`
	Database      string     `json:"database"`
	Username      string     `json:"username"`
	SSLMode       string     `json:"sslMode"`
	Status        string     `json:"status"`
	PasswordSet   bool       `json:"passwordSet"`
	LastCheckedAt *time.Time `json:"lastCheckedAt,omitempty"`
	LastError     string     `json:"lastError,omitempty"`
	CreatedAt     time.Time  `json:"createdAt"`
	UpdatedAt     time.Time  `json:"updatedAt"`
}

type dataSourceInput struct {
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Database string `json:"database"`
	Username string `json:"username"`
	Password string `json:"password"`
	SSLMode  string `json:"sslMode"`
	Status   string `json:"status"`
}

type queryInput struct {
	DataSourceID string `json:"dataSourceId"`
	Question     string `json:"question"`
	SQL          string `json:"sql"`
}

type Column struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

type QueryResult struct {
	Columns   []Column `json:"columns"`
	Rows      [][]any  `json:"rows"`
	Truncated bool     `json:"truncated"`
}

type QueryRecord struct {
	ID           string          `json:"id"`
	DataSourceID string          `json:"dataSourceId"`
	DatasetID    string          `json:"datasetId,omitempty"`
	UserID       string          `json:"-"`
	Question     string          `json:"question,omitempty"`
	Plan         json.RawMessage `json:"plan,omitempty"`
	SQL          string          `json:"sql"`
	Status       string          `json:"status"`
	Error        string          `json:"error,omitempty"`
	RowCount     int             `json:"rowCount"`
	ElapsedMS    int             `json:"elapsedMs"`
	CreatedAt    time.Time       `json:"createdAt"`
	Result       *QueryResult    `json:"result,omitempty"`
}

type SchemaColumn struct {
	Name     string `json:"name"`
	Type     string `json:"type"`
	Nullable bool   `json:"nullable"`
}

type SchemaTable struct {
	Schema  string         `json:"schema"`
	Name    string         `json:"name"`
	Columns []SchemaColumn `json:"columns"`
}
