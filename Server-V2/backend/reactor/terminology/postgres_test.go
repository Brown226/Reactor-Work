package reactorterminology

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func newTerminologyTest(t *testing.T) (*Service, http.Handler) {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行术语白名单数据库测试")
	}
	ctx := t.Context()
	root, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := fmt.Sprintf("test_terminology_%d", time.Now().UnixNano())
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
	up, err := os.ReadFile("../../migrations/000065_reactor_terminology.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(up)); err != nil {
		t.Fatal(err)
	}
	service := New()
	if _, err := service.Initialize(ctx, extension.Services{Pool: pool}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if data, err := os.ReadFile("../../migrations/000065_reactor_terminology.down.sql"); err == nil {
			if _, err := pool.Exec(context.Background(), string(data)); err != nil {
				t.Errorf("执行术语白名单 down 迁移: %v", err)
			}
		}
		pool.Close()
		if _, err := root.Exec(context.Background(), "DROP SCHEMA "+quoted+" CASCADE"); err != nil {
			t.Errorf("清理测试 schema: %v", err)
		}
		_ = root.Close(context.Background())
	})
	router := chi.NewRouter()
	service.RegisterAdmin(router)
	service.RegisterAgent(router)
	return service, router
}

func TestTerminologyCRUDIntegration(t *testing.T) {
	service, router := newTerminologyTest(t)
	var count int
	if err := service.pool.QueryRow(t.Context(), "SELECT count(*)::int FROM terminology").Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 112 {
		t.Fatalf("seed 后术语数量=%d, want 112", count)
	}
	if _, err := service.Initialize(t.Context(), extension.Services{Pool: service.pool}); err != nil {
		t.Fatal(err)
	}
	if err := service.pool.QueryRow(t.Context(), "SELECT count(*)::int FROM terminology").Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 112 {
		t.Fatalf("重复 Initialize 后术语数量=%d, want 112", count)
	}
	if search := terminologyRequest(t, router, http.MethodGet, "/terminology?search=%E8%B7%91%E6%B5%81%E9%87%8F", ""); search.Code != http.StatusOK ||
		!strings.Contains(search.Body.String(), `"total":1`) {
		t.Fatalf("按别名搜索失败: %d %s", search.Code, search.Body.String())
	}
	create := terminologyRequest(t, router, http.MethodPost, "/terminology",
		`{"term":"自定义测试术语","aliases":["自定义别名","另一个"],"category":"测试"}`)
	if create.Code != http.StatusCreated {
		t.Fatalf("创建术语失败: %d %s", create.Code, create.Body.String())
	}
	var custom Terminology
	if err := json.Unmarshal(create.Body.Bytes(), &custom); err != nil {
		t.Fatal(err)
	}
	if custom.Aliases == nil || *custom.Aliases != "自定义别名,另一个" || custom.IsBuiltin {
		t.Fatalf("创建结果不符合预期: %+v", custom)
	}
	duplicate := terminologyRequest(t, router, http.MethodPost, "/terminology",
		`{"term":"自定义测试术语","category":"测试"}`)
	if duplicate.Code != http.StatusConflict {
		t.Fatalf("重复术语应返回 409: %d %s", duplicate.Code, duplicate.Body.String())
	}
	update := terminologyRequest(t, router, http.MethodPatch, fmt.Sprintf("/terminology/%d", custom.ID),
		`{"aliases":null,"category":"新分类"}`)
	if update.Code != http.StatusOK {
		t.Fatalf("更新术语失败: %d %s", update.Code, update.Body.String())
	}
	var updated Terminology
	if err := json.Unmarshal(update.Body.Bytes(), &updated); err != nil {
		t.Fatal(err)
	}
	if updated.Aliases != nil || updated.Category != "新分类" {
		t.Fatalf("更新结果不符合预期: %+v", updated)
	}
	var builtinID int64
	if err := service.pool.QueryRow(t.Context(), "SELECT id FROM terminology WHERE is_builtin ORDER BY id LIMIT 1").Scan(&builtinID); err != nil {
		t.Fatal(err)
	}
	builtinDelete := terminologyRequest(t, router, http.MethodDelete, fmt.Sprintf("/terminology/%d", builtinID), "")
	if builtinDelete.Code != http.StatusForbidden {
		t.Fatalf("内置术语删除应返回 403: %d %s", builtinDelete.Code, builtinDelete.Body.String())
	}
	bulk := terminologyRequest(t, router, http.MethodPost, "/terminology/bulk-delete",
		fmt.Sprintf(`{"ids":[%d,%d]}`, custom.ID, builtinID))
	if bulk.Code != http.StatusOK || !strings.Contains(bulk.Body.String(), `"deleted":1`) ||
		!strings.Contains(bulk.Body.String(), `"skippedBuiltin":1`) {
		t.Fatalf("批量删除结果不符合预期: %d %s", bulk.Code, bulk.Body.String())
	}
	importBody := `{"items":[{"term":"导入术语","aliases":"x,y"},{"term":""}]}`
	imported := terminologyRequest(t, router, http.MethodPost, "/terminology/import", importBody)
	if imported.Code != http.StatusOK || !strings.Contains(imported.Body.String(), `"inserted":1`) ||
		!strings.Contains(imported.Body.String(), `"invalid":1`) {
		t.Fatalf("导入结果不符合预期: %d %s", imported.Code, imported.Body.String())
	}
	again := terminologyRequest(t, router, http.MethodPost, "/terminology/import", importBody)
	if again.Code != http.StatusOK || !strings.Contains(again.Body.String(), `"inserted":0`) {
		t.Fatalf("重复导入应幂等: %d %s", again.Code, again.Body.String())
	}
	categories := terminologyRequest(t, router, http.MethodGet, "/terminology/categories", "")
	if categories.Code != http.StatusOK || !strings.Contains(categories.Body.String(), `"defaults"`) {
		t.Fatalf("分类接口不符合预期: %d %s", categories.Code, categories.Body.String())
	}
	index := terminologyRequest(t, router, http.MethodGet, "/terminology/index", "")
	if index.Code != http.StatusOK || !strings.Contains(index.Body.String(), `"isBuiltin":true`) ||
		!strings.Contains(index.Body.String(), `"aliases":["x","y"]`) {
		t.Fatalf("Agent 索引不符合预期: %d %s", index.Code, index.Body.String())
	}
	var indexBody struct {
		MaxUpdatedAt *string `json:"maxUpdatedAt"`
	}
	if err := json.Unmarshal(index.Body.Bytes(), &indexBody); err != nil || indexBody.MaxUpdatedAt == nil {
		t.Fatalf("Agent 索引缺少 maxUpdatedAt: %v %s", err, index.Body.String())
	}
	notModified := httptest.NewRequest(http.MethodGet, "/terminology/index", nil)
	notModified.Header.Set("If-Modified-Since", *indexBody.MaxUpdatedAt)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, notModified)
	if response.Code != http.StatusNotModified {
		t.Fatalf("条件请求应返回 304: %d %s", response.Code, response.Body.String())
	}
}
