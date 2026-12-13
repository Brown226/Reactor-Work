package reactorskillmarket

import (
	"net/http"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestAgentRoutesRegistered(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAgent(router)
	id := "00000000-0000-0000-0000-000000000001"
	for _, route := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/skills/catalog"},
		{http.MethodGet, "/skills/state"},
		{http.MethodGet, "/skills/installed"},
		{http.MethodGet, "/skills/featured"},
		{http.MethodPost, "/skills/" + id + "/install"},
		{http.MethodDelete, "/skills/" + id + "/install"},
		{http.MethodPut, "/skills/" + id + "/favorite"},
		{http.MethodDelete, "/skills/" + id + "/favorite"},
		{http.MethodPut, "/skills/" + id + "/enabled"},
		{http.MethodDelete, "/skills/" + id + "/enabled"},
		{http.MethodPost, "/skills/" + id + "/use"},
		{http.MethodGet, "/experts/catalog"},
		{http.MethodGet, "/experts/installed"},
		{http.MethodGet, "/experts/featured"},
		{http.MethodPost, "/experts/" + id + "/install"},
		{http.MethodDelete, "/experts/" + id + "/install"},
		{http.MethodPut, "/experts/" + id + "/enabled"},
		{http.MethodDelete, "/experts/" + id + "/enabled"},
		{http.MethodPut, "/experts/" + id + "/favorite"},
		{http.MethodDelete, "/experts/" + id + "/favorite"},
		{http.MethodPost, "/experts/" + id + "/use"},
	} {
		if !router.Match(chi.NewRouteContext(), route.method, route.path) {
			t.Fatalf("Agent 路由未注册: %s %s", route.method, route.path)
		}
	}
}

func TestAdminRoutesRegistered(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	id := "00000000-0000-0000-0000-000000000001"
	for _, route := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/skills/" + id + "/curation"},
		{http.MethodPut, "/skills/" + id + "/curation"},
		{http.MethodGet, "/market/usage"},
		{http.MethodGet, "/market/connector-usage"},
		{http.MethodGet, "/market/plugin-usage"},
	} {
		if !router.Match(chi.NewRouteContext(), route.method, route.path) {
			t.Fatalf("Admin 路由未注册: %s %s", route.method, route.path)
		}
	}
}

func TestPublicRoutesRegistered(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterPublic(router)
	id := "00000000-0000-0000-0000-000000000001"
	for _, path := range []string{
		"/api/v1/skill-market/icons/" + id,
		"/api/v1/expert-avatars/" + id,
	} {
		if !router.Match(chi.NewRouteContext(), http.MethodGet, path) {
			t.Fatalf("public route not registered: %s", path)
		}
	}
}

func TestAgentRoutesCoexistWithExistingResourceRoutes(t *testing.T) {
	router := chi.NewRouter()
	noop := func(http.ResponseWriter, *http.Request) {}
	router.Post("/skills", noop)
	router.Put("/skills/{id}/package", noop)
	router.Get("/skills/{id}/manifest", noop)
	router.Post("/experts", noop)
	router.Put("/experts/{id}", noop)
	router.Get("/experts/{id}/avatar", noop)
	New().RegisterAgent(router)

	id := "00000000-0000-0000-0000-000000000001"
	for _, route := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/skills/catalog"},
		{http.MethodGet, "/skills/" + id + "/manifest"},
		{http.MethodGet, "/experts/catalog"},
		{http.MethodGet, "/experts/" + id + "/avatar"},
	} {
		if !router.Match(chi.NewRouteContext(), route.method, route.path) {
			t.Fatalf("与既有资源路由共存失败: %s %s", route.method, route.path)
		}
	}
}
