package reactorupdates

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func newUpdatesPostgresTest(t *testing.T) http.Handler {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行软件更新数据库测试")
	}
	ctx := t.Context()
	root, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := fmt.Sprintf("test_updates_%d", time.Now().UnixNano())
	quoted := pgx.Identifier{schema}.Sanitize()
	if _, err := root.Exec(ctx, "CREATE SCHEMA "+quoted); err != nil {
		t.Fatal(err)
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	up, err := os.ReadFile("../../migrations/000068_reactor_updates.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	down, err := os.ReadFile("../../migrations/000068_reactor_updates.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := pool.Exec(context.Background(), string(down)); err != nil {
			t.Errorf("执行软件更新 down 迁移: %v", err)
		}
		pool.Close()
		if _, err := root.Exec(context.Background(), "DROP SCHEMA "+quoted+" CASCADE"); err != nil {
			t.Errorf("清理测试 schema: %v", err)
		}
		_ = root.Close(context.Background())
	})
	if _, err := pool.Exec(ctx, string(up)); err != nil {
		t.Fatal(err)
	}
	service := New().WithStorageDir(t.TempDir()).WithMaxArtifactBytes(1024)
	if _, err := service.Initialize(ctx, extension.Services{Pool: pool}); err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	service.RegisterAdmin(router)
	service.RegisterPublic(router)
	return router
}

func TestUpdatesPostgresLifecycle(t *testing.T) {
	router := newUpdatesPostgresTest(t)
	create := request(t, router, http.MethodPost, "/updates/releases", `{
		"platform":"windows-x64","channel":"stable","version":"1.2.3",
		"releaseName":"Reactor 1.2.3","releaseNotesZh":"## 修复","rolloutPercent":100
	}`, map[string]string{"Content-Type": "application/json"})
	if create.Code != http.StatusCreated {
		t.Fatalf("创建失败: %d %s", create.Code, create.Body.String())
	}
	upload := request(t, router, http.MethodPut, "/updates/releases/1/file", "postgres-artifact", map[string]string{
		"X-File-Name":  "Reactor Setup.exe",
		"Content-Type": "application/octet-stream",
	})
	if upload.Code != http.StatusOK {
		t.Fatalf("上传失败: %d %s", upload.Code, upload.Body.String())
	}
	duplicate := request(t, router, http.MethodPost, "/updates/releases", `{
		"platform":"windows-x64","channel":"stable","version":"1.2.3"
	}`, map[string]string{"Content-Type": "application/json"})
	if duplicate.Code != http.StatusConflict {
		t.Fatalf("重复版本应返回 409: %d %s", duplicate.Code, duplicate.Body.String())
	}
	publish := request(t, router, http.MethodPatch, "/updates/releases/1", `{"published":true}`, nil)
	if publish.Code != http.StatusOK {
		t.Fatalf("上线失败: %d %s", publish.Code, publish.Body.String())
	}
	manifest := request(t, router, http.MethodGet,
		"/api/v1/releases/electron/manifest?platform=windows-x64&channel=1&device_mid=postgres-device", "", nil)
	if manifest.Code != http.StatusOK {
		t.Fatalf("manifest 失败: %d %s", manifest.Code, manifest.Body.String())
	}
	var parsedManifest electronManifest
	if err := json.Unmarshal(manifest.Body.Bytes(), &parsedManifest); err != nil {
		t.Fatal(err)
	}
	if len(parsedManifest.Files) != 1 {
		t.Fatalf("manifest 文件数错误: %+v", parsedManifest)
	}
	full := request(t, router, http.MethodGet, parsedManifest.Files[0].URL, "", nil)
	if full.Code != http.StatusOK || full.Body.String() != "postgres-artifact" {
		t.Fatalf("数据库产物下载失败: %d %q", full.Code, full.Body.String())
	}
	ranged := request(t, router, http.MethodGet, parsedManifest.Files[0].URL, "", map[string]string{
		"Range": "bytes=0-7",
	})
	if ranged.Code != http.StatusPartialContent || ranged.Body.String() != "postgres" {
		t.Fatalf("数据库产物 Range 下载失败: %d %q", ranged.Code, ranged.Body.String())
	}
	deleted := request(t, router, http.MethodDelete, "/updates/releases/1", "", nil)
	if deleted.Code != http.StatusOK {
		t.Fatalf("删除失败: %d %s", deleted.Code, deleted.Body.String())
	}
}
