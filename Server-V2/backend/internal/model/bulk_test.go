package model

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/secret"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type bulkTestEnv struct {
	pool  *pgxpool.Pool
	repo  *Postgres
	admin string
	user  string
}

func newBulkTestEnv(t *testing.T) bulkTestEnv {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行模型批量集成测试")
	}
	if err := secret.Configure(strings.Repeat("a1", 32)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = secret.Configure("") })

	ctx := t.Context()
	root, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(root.Close)
	schema := "test_model_bulk_" + strings.ReplaceAll(resource.ID(), "-", "")
	if _, err := root.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := root.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE"); err != nil {
			t.Error(err)
		}
	})
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = schema + ",public"
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	paths, err := filepath.Glob("../../migrations/*.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range paths {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		exec(string(data))
	}
	admin, user := resource.ID(), resource.ID()
	exec(`INSERT INTO users(id,name,email,role) VALUES($1,'批量管理员','bulk-admin@example.com','admin'),($2,'普通成员','bulk-user@example.com','user')`, admin, user)
	return bulkTestEnv{pool: pool, repo: NewPostgres(pool), admin: admin, user: user}
}

func textImportItem(modelID, display, baseURL, apiKey string) ImportItem {
	return ImportItem{
		ModelID: modelID, DisplayName: &display, Protocol: ProtocolOpenAIResponses,
		BaseURL: baseURL, APIKey: &apiKey,
		AdvancedConfig: &AdvancedConfig{ContextWindowTokens: 32000, MaxOutputTokens: 4096},
		Authorization:  &Authorization{AllUsers: true},
	}
}

func TestModelImportIdempotencyAndPartialFailure(t *testing.T) {
	env := newBulkTestEnv(t)
	service := NewService(env.repo)
	ctx := t.Context()
	importKey := "batch-import-test-key"
	input := textImportItem("bulk-import-model", "首次导入", "https://example.com/v1/", importKey)

	first := service.Import(ctx, env.admin, []ImportItem{input})
	if first.Total != 1 || first.Created != 1 || first.Failed != 0 || first.Items[0].ID == "" {
		t.Fatalf("首次导入结果错误: %+v", first)
	}
	id := first.Items[0].ID
	var storedURL, storedKey, display string
	var enabled bool
	if err := env.pool.QueryRow(ctx, `SELECT base_url, api_key, display_name, enabled FROM models WHERE id=$1`, id).Scan(&storedURL, &storedKey, &display, &enabled); err != nil {
		t.Fatal(err)
	}
	if storedURL != "https://example.com/v1" || storedKey == importKey || !strings.HasPrefix(storedKey, "enc:v1:") || display != "首次导入" || !enabled {
		t.Fatalf("导入落库错误: url=%q key=%q display=%q enabled=%v", storedURL, storedKey, display, enabled)
	}

	var before time.Time
	if err := env.pool.QueryRow(ctx, `SELECT updated_at FROM models WHERE id=$1`, id).Scan(&before); err != nil {
		t.Fatal(err)
	}
	second := service.Import(ctx, env.admin, []ImportItem{input})
	if second.Skipped != 1 || second.Created != 0 || second.Updated != 0 {
		t.Fatalf("重复导入应跳过: %+v", second)
	}
	var after time.Time
	if err := env.pool.QueryRow(ctx, `SELECT updated_at FROM models WHERE id=$1`, id).Scan(&after); err != nil {
		t.Fatal(err)
	}
	if !before.Equal(after) {
		t.Fatalf("跳过不应更新 updated_at: %v -> %v", before, after)
	}

	input.DisplayName = new("第二次导入")
	updated := service.Import(ctx, env.admin, []ImportItem{input})
	if updated.Updated != 1 || updated.Items[0].ID != id {
		t.Fatalf("同键导入应更新原记录: %+v", updated)
	}
	if err := env.pool.QueryRow(ctx, `SELECT display_name FROM models WHERE id=$1`, id).Scan(&display); err != nil || display != "第二次导入" {
		t.Fatalf("显示名未更新: %q %v", display, err)
	}

	if _, err := service.SetEnabled(ctx, id, false); err != nil {
		t.Fatal(err)
	}
	disabledImport := service.Import(ctx, env.admin, []ImportItem{input})
	if disabledImport.Skipped != 1 {
		t.Fatalf("已停用模型重复导入应跳过: %+v", disabledImport)
	}
	if err := env.pool.QueryRow(ctx, `SELECT enabled FROM models WHERE id=$1`, id).Scan(&enabled); err != nil || enabled {
		t.Fatalf("导入不应重新启用模型: %v %v", enabled, err)
	}

	// 只提交业务键时，未提交的显示名、密钥和授权都必须保留。
	minimal := ImportItem{ModelID: input.ModelID, Protocol: input.Protocol, BaseURL: input.BaseURL}
	minimalResult := service.Import(ctx, env.admin, []ImportItem{minimal})
	if minimalResult.Skipped != 1 {
		t.Fatalf("最小导入应跳过: %+v", minimalResult)
	}
	var grants int
	if err := env.pool.QueryRow(ctx, `SELECT count(*) FROM resource_access_grants WHERE resource_type='model' AND resource_id=$1`, id).Scan(&grants); err != nil || grants != 1 {
		t.Fatalf("最小导入丢失授权: %d %v", grants, err)
	}

	valid := textImportItem("bulk-partial-valid", "部分成功", "https://example.com/v1", "sk-partial")
	invalid := textImportItem("bulk-partial-invalid", "失败项", "file:///tmp/model", "sk-partial")
	partial := service.Import(ctx, env.admin, []ImportItem{valid, invalid})
	if partial.Created != 1 || partial.Failed != 1 || partial.Items[1].Status != bulkStatusError {
		t.Fatalf("部分失败结果错误: %+v", partial)
	}
	var validCount int
	if err := env.pool.QueryRow(ctx, `SELECT count(*) FROM models WHERE model_id='bulk-partial-valid'`).Scan(&validCount); err != nil || validCount != 1 {
		t.Fatalf("成功项未落库: %d %v", validCount, err)
	}

	duplicate := textImportItem("bulk-duplicate", "重复一", "https://example.com/v1", "sk-dup")
	duplicate2 := textImportItem("bulk-duplicate", "重复二", "https://example.com/v1/", "sk-dup")
	duplicates := service.Import(ctx, env.admin, []ImportItem{duplicate, duplicate2})
	if duplicates.Created != 1 || duplicates.Failed != 1 || !strings.Contains(duplicates.Items[1].Error, "duplicate_key") {
		t.Fatalf("请求内重复键未拒绝: %+v", duplicates)
	}
}

func TestModelBulkPatchPreservesUnsubmittedFields(t *testing.T) {
	env := newBulkTestEnv(t)
	service := NewService(env.repo)
	ctx := t.Context()

	tagID := resource.ID()
	if _, err := env.pool.Exec(ctx, `INSERT INTO tags(id,name,created_by_user_id) VALUES($1,'批量标签',$2)`, tagID, env.admin); err != nil {
		t.Fatal(err)
	}
	input := validInput()
	patchAPIKey := "batch-model-test-key"
	input.ModelID = "bulk-patch-model"
	input.DisplayName = "原始名称"
	input.APIKey = patchAPIKey
	input.CreditMultiplier = 2.5
	input.AdvancedConfig.SupportsReasoning = true
	input.TagIDs = []string{tagID}
	input.Authorization = Authorization{AllUsers: true}
	created, err := service.Create(ctx, env.admin, input)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(ctx, `INSERT INTO models(ownership_type,owner_user_id,model_id,display_name,protocol,base_url,api_key,advanced_config,kind,provider,provider_options) VALUES('user',$1,'personal-model','个人模型','openai_responses','https://personal.example.com/v1','personal-secret','{}','text','passthrough','{}')`, env.user); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(ctx, `INSERT INTO models(ownership_type,owner_user_id,model_id,display_name,protocol,base_url,api_key,advanced_config,kind,provider,provider_options) VALUES('system',$1,'bulk-patch-model','冲突模型','openai_responses','https://conflict.example.com/v1','conflict-secret','{}','text','passthrough','{}')`, env.admin); err != nil {
		t.Fatal(err)
	}

	name := "批量改名"
	result := service.BulkUpdate(ctx, env.admin, BulkPatchInput{IDs: []string{created.ID}, DisplayName: &name})
	if result.Updated != 1 || result.Items[0].Status != bulkStatusUpdated {
		t.Fatalf("批量改名失败: %+v", result)
	}
	stored, err := env.repo.Get(ctx, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.DisplayName != name || stored.BaseURL != created.BaseURL || stored.ProxyID != created.ProxyID ||
		// AdvancedConfig 含切片字段（ReasoningLevels 等）不可用 == 比较，改用深比较。
		!reflect.DeepEqual(stored.AdvancedConfig, created.AdvancedConfig) || stored.CreditMultiplier != created.CreditMultiplier ||
		stored.APIKey != patchAPIKey || !sameAuthorization(stored.Authorization, created.Authorization) ||
		len(stored.Tags) != 1 || stored.Tags[0].String("id") != tagID || !stored.Enabled {
		t.Fatalf("未提交字段被覆盖: %+v", stored)
	}

	enabled := false
	contextTokens := int64(64000)
	result = service.BulkUpdate(ctx, env.admin, BulkPatchInput{
		IDs: []string{created.ID}, Enabled: &enabled,
		AdvancedConfig: &AdvancedPatch{ContextWindowTokens: &contextTokens},
	})
	if result.Updated != 1 {
		t.Fatalf("批量启停失败: %+v", result)
	}
	stored, err = env.repo.Get(ctx, created.ID)
	if err != nil || stored.Enabled || stored.AdvancedConfig.ContextWindowTokens != 64000 ||
		stored.AdvancedConfig.MaxOutputTokens != created.AdvancedConfig.MaxOutputTokens ||
		stored.DisplayName != name {
		t.Fatalf("启停或高级配置合并错误: %+v %v", stored, err)
	}

	name = "批量改名"
	before := stored.UpdatedAt
	skipped := service.BulkUpdate(ctx, env.admin, BulkPatchInput{IDs: []string{created.ID}, DisplayName: &name})
	if skipped.Skipped != 1 {
		t.Fatalf("相同值应跳过: %+v", skipped)
	}
	stored, err = env.repo.Get(ctx, created.ID)
	if err != nil || !stored.UpdatedAt.Equal(before) {
		t.Fatalf("跳过不应更新时间: %v -> %v %v", before, stored.UpdatedAt, err)
	}

	var personalID string
	if err := env.pool.QueryRow(ctx, `SELECT id FROM models WHERE model_id='personal-model'`).Scan(&personalID); err != nil {
		t.Fatal(err)
	}
	personal := service.BulkUpdate(ctx, env.admin, BulkPatchInput{IDs: []string{personalID, "00000000-0000-4000-8000-000000000000"}, DisplayName: &name})
	if personal.Failed != 2 || !strings.Contains(personal.Items[0].Error, "个人模型") {
		t.Fatalf("个人模型或不存在 id 未逐条失败: %+v", personal)
	}

	conflictURL := "https://conflict.example.com/v1"
	conflict := service.BulkUpdate(ctx, env.admin, BulkPatchInput{IDs: []string{created.ID}, BaseURL: &conflictURL})
	if conflict.Failed != 1 || !strings.Contains(conflict.Items[0].Error, "已存在相同") {
		t.Fatalf("业务键冲突未逐条失败: %+v", conflict)
	}
	stored, err = env.repo.Get(ctx, created.ID)
	if err != nil || stored.BaseURL == conflictURL {
		t.Fatalf("冲突条目被写入: %+v %v", stored, err)
	}
}

func TestModelBulkHandlersRejectLimits(t *testing.T) {
	router := chi.NewRouter()
	NewService(&repositoryStub{}).RegisterAdmin(router)
	call := func(method, path string, body []byte) *httptest.ResponseRecorder {
		t.Helper()
		request := httptest.NewRequest(method, path, bytes.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		return response
	}

	items := make([]ImportItem, MaxBulkModels+1)
	for index := range items {
		items[index] = ImportItem{ModelID: fmt.Sprintf("model-%d", index), Protocol: ProtocolOpenAIResponses, BaseURL: "https://example.com/v1"}
	}
	body, err := json.Marshal(items)
	if err != nil {
		t.Fatal(err)
	}
	if response := call(http.MethodPost, "/models/import", body); response.Code != http.StatusBadRequest {
		t.Fatalf("导入数量未拒绝: %d %s", response.Code, response.Body.String())
	}

	oversized := append([]byte("["), bytes.Repeat([]byte(" "), MaxBulkImportBytes)...)
	if response := call(http.MethodPost, "/models/import", oversized); response.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("导入体积未拒绝: %d %s", response.Code, response.Body.String())
	}

	ids := make([]string, MaxBulkModels+1)
	for index := range ids {
		ids[index] = fmt.Sprintf("00000000-0000-4000-8000-%012d", index)
	}
	patch, err := json.Marshal(BulkPatchInput{IDs: ids, DisplayName: new("x")})
	if err != nil {
		t.Fatal(err)
	}
	if response := call(http.MethodPatch, "/models/bulk", patch); response.Code != http.StatusBadRequest {
		t.Fatalf("批量修改数量未拒绝: %d %s", response.Code, response.Body.String())
	}
	emptyFields, err := json.Marshal(BulkPatchInput{IDs: []string{"00000000-0000-4000-8000-000000000001"}})
	if err != nil {
		t.Fatal(err)
	}
	if response := call(http.MethodPatch, "/models/bulk", emptyFields); response.Code != http.StatusBadRequest {
		t.Fatalf("空修改字段未拒绝: %d %s", response.Code, response.Body.String())
	}
}
