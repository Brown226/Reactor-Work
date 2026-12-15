package reactoranalytics

import (
	"math/big"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
)

func TestValidateSelect(t *testing.T) {
	tests := []struct {
		name string
		sql  string
		ok   bool
	}{
		{"plain", "select 1", true},
		{"trailing semicolon", "select 1;", true},
		{"with", "with x as (select 1) select * from x", true},
		{"semicolon in string", "select 'a;b'", true},
		{"line comment", "select 1 -- note", true},
		{"leading block comment", "/* q */ select 1", true},
		{"dollar quote", "select $$delete$$", true},
		{"mysql backtick identifier", "select `update`, `order` from t", true},
		{"mysql backtick string-like", "select `delete` from t", true},
		{"keyword in string", "select 'delete from t'", true},
		{"multiple statements", "select 1; select 2", false},
		{"delete", "delete from t", false},
		{"insert after with", "with x as (select 1) insert into t select * from x", false},
		{"for update", "select * from t for update", false},
		{"select into", "select * into copy_t from t", false},
		{"trailing write", "select 1; drop table t", false},
		{"empty", "   ", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := validateSelect(tt.sql); (err == nil) != tt.ok {
				t.Fatalf("validateSelect(%q) error = %v, want ok=%v", tt.sql, err, tt.ok)
			}
		})
	}
}

func TestValidateSelectStripsTrailingSemicolon(t *testing.T) {
	got, err := validateSelect("select 'a;b'; -- tail")
	if err != nil {
		t.Fatalf("validateSelect: %v", err)
	}
	if got != "select 'a;b'" {
		t.Fatalf("trimmed SQL = %q, want %q", got, "select 'a;b'")
	}
}

func TestNumericTextPreservesPrecision(t *testing.T) {
	cases := []struct {
		digits string
		exp    int32
		want   string
	}{
		{"123456789012345678", -2, "1234567890123456.78"},
		{"1234", -5, "0.01234"},
		{"15000", -2, "150.00"},
		{"12", 3, "12000"},
		{"-150", -2, "-1.50"},
	}
	for _, tc := range cases {
		value, ok := new(big.Int).SetString(tc.digits, 10)
		if !ok {
			t.Fatalf("bad digits %q", tc.digits)
		}
		n := pgtype.Numeric{Int: value, Exp: tc.exp, Valid: true}
		if got, ok := numericText(n); !ok || got != tc.want {
			t.Fatalf("numericText(%s, %d) = %q ok=%v, want %q", tc.digits, tc.exp, got, ok, tc.want)
		}
	}
}
