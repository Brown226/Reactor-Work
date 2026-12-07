package identity

import "testing"

func TestValidSelfEmail(t *testing.T) {
	cases := []struct {
		input string
		want  bool
	}{
		{"admin@reactor.local", true},
		{"a@b", true},
		{"user.name+tag@example.com", true},
		{"", false},
		{"not-an-email", false},
		{"Foo <foo@example.com>", false},
		{"foo@example.com\n", false},
		{"foo bar@example.com", false},
	}
	for _, test := range cases {
		if got := validSelfEmail(test.input); got != test.want {
			t.Errorf("validSelfEmail(%q)=%v want=%v", test.input, got, test.want)
		}
	}
}

func TestContainsControl(t *testing.T) {
	cases := []struct {
		input string
		want  bool
	}{
		{"张三", false},
		{"Zhang San", false},
		{"a\nb", true},
		{"a\tb", true},
		{"\x00", true},
	}
	for _, test := range cases {
		if got := containsControl(test.input); got != test.want {
			t.Errorf("containsControl(%q)=%v want=%v", test.input, got, test.want)
		}
	}
}
