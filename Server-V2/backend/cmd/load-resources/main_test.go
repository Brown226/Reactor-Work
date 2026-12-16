package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func writeTestFile(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestLoadResourcesIdempotent(t *testing.T) {
	var mu sync.Mutex
	haveSkills := map[string]map[string]any{}
	haveExperts := map[string]map[string]any{}
	havePlugins := map[string]map[string]any{}
	seq := 0
	mux := http.NewServeMux()
	writeJSON := func(w http.ResponseWriter, status int, value any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(value)
	}
	mux.HandleFunc("/api/auth/v1/admin/login", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("login method = %s", r.Method)
		}
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["email"] != "admin" || body["password"] != "Admin@12345" {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "bad credentials"})
			return
		}
		http.SetCookie(w, &http.Cookie{Name: "monkeyai_session", Value: "test-cookie", Path: "/"})
		writeJSON(w, http.StatusOK, map[string]any{"id": "admin"})
	})
	requireCookie := func(w http.ResponseWriter, r *http.Request) bool {
		if r.Header.Get("Cookie") != "monkeyai_session=test-cookie" {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "no cookie"})
			return false
		}
		return true
	}
	mux.HandleFunc("/api/admin/v1/standards/import-excel", func(w http.ResponseWriter, r *http.Request) {
		if !requireCookie(w, r) {
			return
		}
		file, header, err := r.FormFile("file")
		if err != nil {
			t.Errorf("standards file missing: %v", err)
			writeJSON(w, http.StatusBadRequest, map[string]any{})
			return
		}
		defer file.Close()
		if !strings.HasSuffix(header.Filename, ".xlsx") {
			t.Errorf("standards filename = %s", header.Filename)
		}
		writeJSON(w, http.StatusOK, map[string]any{"inserted": 2, "skipped": 0, "invalid": 0})
	})
	mux.HandleFunc("/api/admin/v1/skills", func(w http.ResponseWriter, r *http.Request) {
		if !requireCookie(w, r) {
			return
		}
		switch r.Method {
		case http.MethodGet:
			mu.Lock()
			items := make([]map[string]any, 0, len(haveSkills))
			for _, item := range haveSkills {
				items = append(items, item)
			}
			mu.Unlock()
			writeJSON(w, http.StatusOK, map[string]any{"items": items})
		case http.MethodPost:
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Errorf("skill multipart: %v", err)
				writeJSON(w, http.StatusBadRequest, map[string]any{})
				return
			}
			var meta map[string]any
			_ = json.Unmarshal([]byte(r.FormValue("metadata")), &meta)
			name, _ := meta["name"].(string)
			if _, _, err := r.FormFile("package"); err != nil {
				t.Errorf("skill package missing: %v", err)
			}
			mu.Lock()
			seq++
			id := "skill-" + string(rune('a'+seq))
			haveSkills[name] = map[string]any{"id": id, "name": name, "revision": 1}
			mu.Unlock()
			writeJSON(w, http.StatusCreated, map[string]any{"id": id, "name": name, "revision": 1})
		default:
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{})
		}
	})
	mux.HandleFunc("/api/admin/v1/skills/", func(w http.ResponseWriter, r *http.Request) {
		if !requireCookie(w, r) {
			return
		}
		if strings.HasSuffix(r.URL.Path, "/icon") {
			if r.Method != http.MethodPut {
				t.Errorf("icon method = %s", r.Method)
			}
			if _, _, err := r.FormFile("icon"); err != nil {
				t.Errorf("skill icon missing: %v", err)
			}
			writeJSON(w, http.StatusOK, map[string]any{"icon": "/api/v1/skill-market/icons/x"})
			return
		}
		if !strings.HasSuffix(r.URL.Path, "/package") || r.Header.Get("If-Match") == "" {
			t.Errorf("unexpected skill update %s If-Match=%q", r.URL.Path, r.Header.Get("If-Match"))
		}
		parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
		id := ""
		if len(parts) >= 2 {
			id = parts[len(parts)-2]
		}
		writeJSON(w, http.StatusOK, map[string]any{"id": id})
	})
	mux.HandleFunc("/api/admin/v1/experts", func(w http.ResponseWriter, r *http.Request) {
		if !requireCookie(w, r) {
			return
		}
		switch r.Method {
		case http.MethodGet:
			mu.Lock()
			items := make([]map[string]any, 0, len(haveExperts))
			for _, item := range haveExperts {
				items = append(items, item)
			}
			mu.Unlock()
			writeJSON(w, http.StatusOK, map[string]any{"items": items})
		case http.MethodPost:
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Errorf("expert multipart: %v", err)
				writeJSON(w, http.StatusBadRequest, map[string]any{})
				return
			}
			var meta map[string]any
			_ = json.Unmarshal([]byte(r.FormValue("metadata")), &meta)
			name, _ := meta["name"].(string)
			if _, _, err := r.FormFile("avatar"); err != nil {
				t.Errorf("expert avatar missing: %v", err)
			}
			mu.Lock()
			seq++
			id := "expert-" + string(rune('a'+seq))
			haveExperts[name] = map[string]any{"id": id, "name": name, "revision": 1}
			mu.Unlock()
			writeJSON(w, http.StatusOK, map[string]any{"id": id, "name": name, "revision": 1})
		default:
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{})
		}
	})
	mux.HandleFunc("/api/admin/v1/experts/", func(w http.ResponseWriter, r *http.Request) {
		if !requireCookie(w, r) {
			return
		}
		if r.Method != http.MethodPut || r.Header.Get("If-Match") == "" {
			t.Errorf("unexpected expert update %s If-Match=%q", r.URL.Path, r.Header.Get("If-Match"))
		}
		writeJSON(w, http.StatusOK, map[string]any{"id": filepath.Base(r.URL.Path)})
	})
	mux.HandleFunc("/api/admin/v1/plugins", func(w http.ResponseWriter, r *http.Request) {
		if !requireCookie(w, r) {
			return
		}
		switch r.Method {
		case http.MethodGet:
			mu.Lock()
			items := make([]map[string]any, 0, len(havePlugins))
			for _, item := range havePlugins {
				items = append(items, item)
			}
			mu.Unlock()
			writeJSON(w, http.StatusOK, map[string]any{"items": items})
		case http.MethodPost:
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Errorf("plugin multipart: %v", err)
				writeJSON(w, http.StatusBadRequest, map[string]any{})
				return
			}
			if r.FormValue("display_name") == "" {
				t.Errorf("plugin display_name missing")
			}
			if _, _, err := r.FormFile("package"); err != nil {
				t.Errorf("plugin package missing: %v", err)
			}
			if _, _, err := r.FormFile("icon"); err != nil {
				t.Errorf("plugin icon missing: %v", err)
			}
			mu.Lock()
			seq++
			id := "plugin-" + string(rune('a'+seq))
			havePlugins["demo@1.0.0"] = map[string]any{"id": id, "name": "demo", "version": "1.0.0", "revision": 1}
			mu.Unlock()
			writeJSON(w, http.StatusCreated, map[string]any{"id": id})
		default:
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{})
		}
	})

	server := httptest.NewServer(mux)
	defer server.Close()

	dir := t.TempDir()
	writeTestFile(t, filepath.Join(dir, "standards", "standards.xlsx"), []byte("xlsx"))
	writeTestFile(t, filepath.Join(dir, "skills", "demo.zip"), []byte("zip"))
	writeTestFile(t, filepath.Join(dir, "skill-icons", "demo.png"), []byte("png"))
	writeTestFile(t, filepath.Join(dir, "experts", "avatars", "demo.png"), []byte("png"))
	writeTestFile(t, filepath.Join(dir, "plugins", "demo-1.0.0.zip"), []byte("zip"))
	writeTestFile(t, filepath.Join(dir, "plugins", "icons", "demo.svg"), []byte("<svg/>"))
	writeTestFile(t, filepath.Join(dir, "experts", "experts.json"), []byte(`[{"name":"demo","description":"d","prompt":"p","avatarFile":"demo.png"}]`))
	writeTestFile(t, filepath.Join(dir, "plugins", "plugins.json"), []byte(`[{"name":"demo","version":"1.0.0","file":"demo-1.0.0.zip","displayName":"演示","description":"d","category":"productivity","author":"a","iconFile":"demo.svg"}]`))

	c := &client{base: server.URL, http: http.DefaultClient}
	if err := c.login("admin", "Admin@12345"); err != nil {
		t.Fatal(err)
	}
	run := func() result {
		res := result{}
		loadStandards(c, dir, false, &res)
		loadSkills(c, dir, false, &res)
		loadExperts(c, dir, false, &res)
		loadPlugins(c, dir, false, &res)
		return res
	}
	first := run()
	if first.failed != 0 || first.ok != 4 {
		t.Fatalf("first run ok=%d skip=%d failed=%d", first.ok, first.skip, first.failed)
	}
	second := run()
	if second.failed != 0 || second.skip != 1 || second.ok != 3 {
		t.Fatalf("second run ok=%d skip=%d failed=%d", second.ok, second.skip, second.failed)
	}
}
