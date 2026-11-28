package reactorstandards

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

func newStandardsTest(t *testing.T) (*Service, http.Handler) {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行标准清单数据库测试")
	}
	ctx := t.Context()
	root, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := fmt.Sprintf("test_standards_%d", time.Now().UnixNano())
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
	service := New()
	if _, err := service.Initialize(ctx, extension.Services{Pool: pool}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if data, err := os.ReadFile("../../migrations/000064_reactor_standards.down.sql"); err == nil {
			if _, err := pool.Exec(context.Background(), string(data)); err != nil {
				t.Errorf("执行标准清单 down 迁移: %v", err)
			}
		}
		pool.Close()
		if _, err := root.Exec(context.Background(), "DROP SCHEMA "+quoted+" CASCADE"); err != nil {
			t.Errorf("清理测试 schema: %v", err)
		}
		_ = root.Close(context.Background())
	})
	up, err := os.ReadFile("../../migrations/000064_reactor_standards.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(up)); err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	service.RegisterAdmin(router)
	service.RegisterAgent(router)
	return service, router
}

func TestStandardsCRUDIntegration(t *testing.T) {
	_, router := newStandardsTest(t)
	create := standardsRequest(t, router, http.MethodPost, "/standards",
		`{"standardNo":"GB/T 50001-2017","standardName":"钢结构设计标准","status":"current","category":"建筑","publishDate":"2017-01-01"}`)
	if create.Code != http.StatusCreated {
		t.Fatalf("创建失败: %d %s", create.Code, create.Body.String())
	}
	var item Standard
	if err := json.Unmarshal(create.Body.Bytes(), &item); err != nil {
		t.Fatal(err)
	}
	if item.Ident == nil || *item.Ident != "GB/T" {
		t.Fatalf("ident 未解析: %+v", item)
	}
	duplicate := standardsRequest(t, router, http.MethodPost, "/standards",
		`{"standardNo":"GB/T 50001-2017","standardName":"钢结构设计标准"}`)
	if duplicate.Code != http.StatusConflict {
		t.Fatalf("重复标准应返回 409: %d %s", duplicate.Code, duplicate.Body.String())
	}
	for _, body := range []string{
		`{"standardNo":"GB 150-1998","standardName":"压力容器 现行"}`,
		`{"standardNo":"GB 150-1998","standardName":"压力容器 废止","status":"abolished"}`,
	} {
		recorder := standardsRequest(t, router, http.MethodPost, "/standards", body)
		if recorder.Code != http.StatusCreated {
			t.Fatalf("同编号多版本应允许创建: %d %s", recorder.Code, recorder.Body.String())
		}
	}
	list := standardsRequest(t, router, http.MethodGet, "/standards?search=%E5%8E%8B%E5%8A%9B%E5%AE%B9%E5%99%A8&pageSize=10", "")
	if list.Code != http.StatusOK || !strings.Contains(list.Body.String(), `"total":2`) {
		t.Fatalf("搜索分页不符合预期: %d %s", list.Code, list.Body.String())
	}
	update := standardsRequest(t, router, http.MethodPatch, fmt.Sprintf("/standards/%d", item.ID),
		`{"standardName":"钢结构设计标准（修订）","publishDate":null}`)
	if update.Code != http.StatusOK {
		t.Fatalf("更新失败: %d %s", update.Code, update.Body.String())
	}
	var updated Standard
	if err := json.Unmarshal(update.Body.Bytes(), &updated); err != nil {
		t.Fatal(err)
	}
	if updated.PublishDate != nil || updated.StandardName != "钢结构设计标准（修订）" {
		t.Fatalf("更新结果不符合预期: %+v", updated)
	}
	importBody := `{"items":[
		{"standardNo":"GB/T 50001-2017","standardName":"钢结构设计标准（修订）"},
		{"standardNo":"NB/T 20001-2020","standardName":"核岛标准","status":"废止","aliases":[]}
	]}`
	imported := standardsRequest(t, router, http.MethodPost, "/standards/import", importBody)
	if imported.Code != http.StatusOK {
		t.Fatalf("导入失败: %d %s", imported.Code, imported.Body.String())
	}
	if !strings.Contains(imported.Body.String(), `"inserted":1`) || !strings.Contains(imported.Body.String(), `"skipped":1`) {
		t.Fatalf("导入结果不符合预期: %s", imported.Body.String())
	}
	again := standardsRequest(t, router, http.MethodPost, "/standards/import", importBody)
	if again.Code != http.StatusOK || !strings.Contains(again.Body.String(), `"inserted":0`) {
		t.Fatalf("重复导入应幂等: %d %s", again.Code, again.Body.String())
	}
	categories := standardsRequest(t, router, http.MethodGet, "/standards/categories", "")
	if categories.Code != http.StatusOK || !strings.Contains(categories.Body.String(), `"建筑"`) {
		t.Fatalf("分类接口不符合预期: %d %s", categories.Code, categories.Body.String())
	}
	export := standardsRequest(t, router, http.MethodGet, "/standards/export", "")
	if export.Code != http.StatusOK || !strings.HasPrefix(export.Body.String(), "\xEF\xBB\xBF") ||
		!strings.Contains(export.Body.String(), "标准编号") {
		t.Fatalf("CSV 导出不符合预期: %d %q", export.Code, export.Body.String()[:min(32, export.Body.Len())])
	}
	index := standardsRequest(t, router, http.MethodGet, "/standards/index", "")
	if index.Code != http.StatusOK || !strings.Contains(index.Body.String(), `"total":4`) {
		t.Fatalf("Agent 索引不符合预期: %d %s", index.Code, index.Body.String())
	}
	var indexBody struct {
		MaxUpdatedAt *string `json:"maxUpdatedAt"`
	}
	if err := json.Unmarshal(index.Body.Bytes(), &indexBody); err != nil || indexBody.MaxUpdatedAt == nil {
		t.Fatalf("Agent 索引缺少 maxUpdatedAt: %v %s", err, index.Body.String())
	}
	notModified := httptest.NewRequest(http.MethodGet, "/standards/index", nil)
	notModified.Header.Set("If-Modified-Since", *indexBody.MaxUpdatedAt)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, notModified)
	if response.Code != http.StatusNotModified {
		t.Fatalf("条件请求应返回 304: %d %s", response.Code, response.Body.String())
	}
	deleted := standardsRequest(t, router, http.MethodDelete, fmt.Sprintf("/standards/%d", item.ID), "")
	if deleted.Code != http.StatusOK {
		t.Fatalf("删除失败: %d %s", deleted.Code, deleted.Body.String())
	}
	if missing := standardsRequest(t, router, http.MethodGet, fmt.Sprintf("/standards/%d", item.ID), ""); missing.Code != http.StatusNotFound {
		t.Fatalf("删除后应返回 404: %d %s", missing.Code, missing.Body.String())
	}
	cleared := standardsRequest(t, router, http.MethodDelete, "/standards", "")
	if cleared.Code != http.StatusOK || !strings.Contains(cleared.Body.String(), `"cleared":3`) {
		t.Fatalf("清空接口不符合预期: %d %s", cleared.Code, cleared.Body.String())
	}
}
