package reactorplatformops

import "time"

type Coverage struct {
	Since         *time.Time `json:"since"`
	UntaggedRatio float64    `json:"untaggedRatio"`
}

type Bucket struct {
	ActiveUsers       int64   `json:"activeUsers"`
	Logins            int64   `json:"logins"`
	Requests          int64   `json:"requests"`
	Tokens            int64   `json:"tokens"`
	Credits           string  `json:"credits"`
	Sessions          int64   `json:"sessions"`
	AvgSessionMinutes float64 `json:"avgSessionMinutes"`
	SuccessfulCalls   int64   `json:"successfulCalls"`
	CompletedCalls    int64   `json:"completedCalls"`
	SuccessRate       float64 `json:"successRate"`
	UsageUnknownCalls int64   `json:"usageUnknownCalls"`
}

type Approximation struct {
	Active        bool   `json:"active"`
	UsagePlatform string `json:"usagePlatform"`
	Presence      string `json:"presence"`
}

type Overview struct {
	GeneratedAt   time.Time     `json:"generatedAt"`
	Range         string        `json:"range"`
	From          time.Time     `json:"from"`
	To            time.Time     `json:"to"`
	TimeZone      string        `json:"timeZone"`
	Coverage      Coverage      `json:"coverage"`
	Approximation Approximation `json:"approximation"`
	Desktop       Bucket        `json:"desktop"`
	Web           Bucket        `json:"web"`
	Untagged      Bucket        `json:"untagged"`
	Totals        Bucket        `json:"totals"`
}

type SeriesPoint struct {
	Bucket string  `json:"bucket"`
	Label  string  `json:"label"`
	Value  float64 `json:"value"`
}

type Series struct {
	GeneratedAt time.Time     `json:"generatedAt"`
	Range       string        `json:"range"`
	From        time.Time     `json:"from"`
	To          time.Time     `json:"to"`
	Metric      string        `json:"metric"`
	Interval    string        `json:"interval"`
	TimeZone    string        `json:"timeZone"`
	Coverage    Coverage      `json:"coverage"`
	Desktop     []SeriesPoint `json:"desktop"`
	Web         []SeriesPoint `json:"web"`
	Untagged    []SeriesPoint `json:"untagged"`
}

type HeatmapCell struct {
	Weekday int   `json:"weekday"`
	Hour    int   `json:"hour"`
	Value   int64 `json:"value"`
}

type Heatmap struct {
	GeneratedAt time.Time     `json:"generatedAt"`
	Range       string        `json:"range"`
	From        time.Time     `json:"from"`
	To          time.Time     `json:"to"`
	TimeZone    string        `json:"timeZone"`
	Coverage    Coverage      `json:"coverage"`
	Desktop     []HeatmapCell `json:"desktop"`
	Web         []HeatmapCell `json:"web"`
	Untagged    []HeatmapCell `json:"untagged"`
}

type PresenceBasis struct {
	Desktop string `json:"desktop"`
	Web     string `json:"web"`
}

type Presence struct {
	GeneratedAt   time.Time     `json:"generatedAt"`
	AsOf          time.Time     `json:"asOf"`
	Approx        bool          `json:"approx"`
	WindowMinutes int           `json:"windowMinutes"`
	Desktop       int64         `json:"desktop"`
	Web           int64         `json:"web"`
	Basis         PresenceBasis `json:"basis"`
}

type SessionRow struct {
	SessionID     string    `json:"sessionId"`
	UID           string    `json:"uid"`
	UserName      string    `json:"userName"`
	UserEmail     string    `json:"userEmail"`
	DeptPath      *string   `json:"deptPath"`
	Platform      string    `json:"platform"`
	ClientVersion *string   `json:"clientVersion"`
	UserAgent     *string   `json:"userAgent"`
	FirstSeenAt   time.Time `json:"firstSeenAt"`
	LastSeenAt    time.Time `json:"lastSeenAt"`
}

type SessionsPage struct {
	GeneratedAt time.Time    `json:"generatedAt"`
	Range       string       `json:"range"`
	From        time.Time    `json:"from"`
	To          time.Time    `json:"to"`
	TimeZone    string       `json:"timeZone"`
	Coverage    Coverage     `json:"coverage"`
	Total       int64        `json:"total"`
	Limit       int          `json:"limit"`
	Offset      int          `json:"offset"`
	Items       []SessionRow `json:"items"`
}

type ModelRow struct {
	ModelID         string    `json:"modelId"`
	Name            string    `json:"name"`
	Requests        int64     `json:"requests"`
	Tokens          int64     `json:"tokens"`
	Credits         string    `json:"credits"`
	SuccessfulCalls int64     `json:"successfulCalls"`
	CompletedCalls  int64     `json:"completedCalls"`
	SuccessRate     float64   `json:"successRate"`
	LastCallAt      time.Time `json:"lastCallAt"`
}

type ModelsPage struct {
	GeneratedAt time.Time  `json:"generatedAt"`
	Range       string     `json:"range"`
	From        time.Time  `json:"from"`
	To          time.Time  `json:"to"`
	TimeZone    string     `json:"timeZone"`
	Coverage    Coverage   `json:"coverage"`
	Total       int64      `json:"total"`
	Limit       int        `json:"limit"`
	Offset      int        `json:"offset"`
	Items       []ModelRow `json:"items"`
}

type UserRow struct {
	UserID          string    `json:"userId"`
	Name            string    `json:"name"`
	Email           string    `json:"email"`
	Role            string    `json:"role"`
	Requests        int64     `json:"requests"`
	Tokens          int64     `json:"tokens"`
	Credits         string    `json:"credits"`
	Sessions        int64     `json:"sessions"`
	SuccessfulCalls int64     `json:"successfulCalls"`
	CompletedCalls  int64     `json:"completedCalls"`
	SuccessRate     float64   `json:"successRate"`
	LastActiveAt    time.Time `json:"lastActiveAt"`
}

type UsersPage struct {
	GeneratedAt time.Time `json:"generatedAt"`
	Range       string    `json:"range"`
	From        time.Time `json:"from"`
	To          time.Time `json:"to"`
	TimeZone    string    `json:"timeZone"`
	Coverage    Coverage  `json:"coverage"`
	Total       int64     `json:"total"`
	Limit       int       `json:"limit"`
	Offset      int       `json:"offset"`
	Items       []UserRow `json:"items"`
}

type UsageRow struct {
	Key             string     `json:"key"`
	Name            string     `json:"name"`
	Detail          *string    `json:"detail"`
	Requests        int64      `json:"requests"`
	Tokens          int64      `json:"tokens"`
	SettledCredits  string     `json:"settledCredits"`
	ActiveUsers     int64      `json:"activeUsers"`
	SuccessfulCalls int64      `json:"successfulCalls"`
	CompletedCalls  int64      `json:"completedCalls"`
	SuccessRate     float64    `json:"successRate"`
	LastActivityAt  *time.Time `json:"lastActivityAt"`
}

type UsageReport struct {
	GeneratedAt time.Time  `json:"generatedAt"`
	GroupBy     string     `json:"groupBy"`
	Range       string     `json:"range"`
	From        time.Time  `json:"from"`
	To          time.Time  `json:"to"`
	TimeZone    string     `json:"timeZone"`
	Total       int64      `json:"total"`
	Limit       int        `json:"limit"`
	Offset      int        `json:"offset"`
	Items       []UsageRow `json:"items"`
}
