package audit

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestModelDiscoveryAuditAction(t *testing.T) {
	for _, tc := range []struct {
		method, path, action string
	}{
		{"POST", "/api/admin/v1/models/discover", "discover"},
		{"POST", "/api/admin/v1/models/import", "import"},
		{"PATCH", "/api/admin/v1/models/bulk", "bulk_update"},
		{"POST", "/api/admin/v1/models", "create"},
	} {
		t.Run(tc.action, func(t *testing.T) {
			router := chi.NewRouter()
			handler := func(w http.ResponseWriter, r *http.Request) {
				event := routeEvent(r)
				if event.Action != tc.action || event.Category != "model" || event.TargetType != "model" {
					t.Fatalf("模型批量操作审计动作错误: %+v", event)
				}
			}
			router.Method(tc.method, tc.path, http.HandlerFunc(handler))
			router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(tc.method, tc.path, nil))
		})
	}
}
