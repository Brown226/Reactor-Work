package reactoranalytics

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
)

func TestQueryAccessError(t *testing.T) {
	record := QueryRecord{UserID: "u1"}
	request := func(user *identity.User) *http.Request {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		if user != nil {
			r = r.WithContext(identity.WithUser(r.Context(), *user))
		}
		return r
	}
	if err := queryAccessError(request(nil), record); err == nil {
		t.Fatal("missing identity must be rejected")
	}
	if err := queryAccessError(request(&identity.User{ID: "u2", Role: "user"}), record); err == nil {
		t.Fatal("other user must be rejected")
	}
	if err := queryAccessError(request(&identity.User{ID: "u1", Role: "user"}), record); err != nil {
		t.Fatalf("owner should read own query: %v", err)
	}
	if err := queryAccessError(request(&identity.User{ID: "root", Role: "admin"}), record); err != nil {
		t.Fatalf("platform admin should read any query: %v", err)
	}
}
