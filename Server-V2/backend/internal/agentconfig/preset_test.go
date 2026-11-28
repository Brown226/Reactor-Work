package agentconfig

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/mcp"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5/pgxpool"
)

func presetCatalogDatabase(t *testing.T) (*Resources, string, string) {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行 Agent 预设集成测试")
	}
	ctx := context.Background()
	root, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_agent_preset_" + strings.ReplaceAll(resource.ID(), "-", "")
	if _, err := root.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		root.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = root.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
		root.Close()
	})
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	// pgvector 扩展装在 public；测试 schema 只覆盖业务表，不能把扩展对象挡在 search_path 外。
	cfg.ConnConfig.RuntimeParams["search_path"] = schema + ",public"
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	paths, err := filepath.Glob("../../migrations/*.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range paths {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, string(data)); err != nil {
			t.Fatalf("执行 %s: %v", path, err)
		}
	}
	user, other := resource.ID(), resource.ID()
	for _, id := range []string{user, other} {
		if _, err := pool.Exec(ctx, "INSERT INTO users(id,name,email) VALUES($1,$2,$3)", id, id, id); err != nil {
			t.Fatal(err)
		}
	}
	store := resource.NewStore(pool)
	return NewResources(store, mcp.NewService(store, "http://localhost:8080"), nil), user, other
}

func TestExpertPresetCatalogManifestAndVersion(t *testing.T) {
	r, user, other := presetCatalogDatabase(t)
	seedCatalog(t, r, user, other)
	ctx := context.Background()
	id := "10000000-0000-0000-0000-000000000001"
	if _, err := r.store.Pool.Exec(ctx, `
		INSERT INTO expert_preset(expert_id, session_type, policy_mode, thinking_level, starters, official, author, category, published_at)
		VALUES($1::uuid, 'work', 'yolo', 'high', '["整理材料","写周报"]'::jsonb, true, '平台团队', 'office', now())`, id); err != nil {
		t.Fatal(err)
	}
	load := func() (resource.Object, string) {
		t.Helper()
		c, err := r.loadSelected(ctx, r.store.Pool, user, "experts", []string{id})
		if err != nil {
			t.Fatal(err)
		}
		summary, err := r.expertSummary(ctx, r.store.Pool, c, id, user)
		if err != nil {
			t.Fatal(err)
		}
		manifest, err := r.manifest(ctx, r.store.Pool, c, id, user)
		if err != nil {
			t.Fatal(err)
		}
		summaryPreset, ok := summary["preset"].(resource.Object)
		if !ok {
			t.Fatalf("catalog summary 缺少 preset: %#v", summary["preset"])
		}
		manifestPreset, ok := manifest["preset"].(resource.Object)
		if !ok {
			t.Fatalf("manifest 缺少 preset: %#v", manifest["preset"])
		}
		if resource.Hash(summaryPreset) != resource.Hash(manifestPreset) {
			t.Fatalf("catalog/manifest preset 不一致:\n%#v\n%#v", summaryPreset, manifestPreset)
		}
		if summaryPreset["policy_mode"] != "yolo" || summaryPreset["session_type"] != "work" {
			t.Fatalf("preset 字段错误: %#v", summaryPreset)
		}
		return manifestPreset, summary.String("version")
	}
	preset, before := load()
	if preset["official"] != true || preset["category"] != "office" {
		t.Fatalf("preset 展示字段错误: %#v", preset)
	}
	if _, err := r.store.Pool.Exec(ctx, `UPDATE expert_preset SET thinking_level='low', updated_at=now() WHERE expert_id=$1::uuid`, id); err != nil {
		t.Fatal(err)
	}
	_, after := load()
	if before == after {
		t.Fatalf("preset 变化后 catalog 版本未变化: %s", before)
	}
}
