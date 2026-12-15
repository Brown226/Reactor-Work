package reactoranalytics

import "testing"

func TestInferRole(t *testing.T) {
	cases := []struct {
		column   string
		dataType string
		want     string
	}{
		{"created_at", "timestamp with time zone", "time"},
		{"order_date", "date", "time"},
		{"id", "uuid", "identifier"},
		{"user_id", "uuid", "identifier"},
		{"amount", "numeric", "fact"},
		{"qty", "integer", "fact"},
		{"region", "text", "dimension"},
	}
	for _, tc := range cases {
		if got := inferRole(tc.column, tc.dataType); got != tc.want {
			t.Fatalf("inferRole(%q, %q) = %q, want %q", tc.column, tc.dataType, got, tc.want)
		}
	}
}
