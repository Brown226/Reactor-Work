package app

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/proxy"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestModelFallbackAuditRecordsExecutedModel(t *testing.T) {
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行备用模型审计集成测试")
	}
	ctx := t.Context()
	root, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(root.Close)
	schema := "test_fallback_audit_" + strings.ReplaceAll(resource.ID(), "-", "")
	if _, err := root.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = root.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
	})
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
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
			t.Fatalf("迁移 %s: %v", path, err)
		}
	}
	user, primary, fallback := resource.ID(), resource.ID(), resource.ID()
	if _, err := pool.Exec(ctx, `INSERT INTO users(id,name,email,role) VALUES($1,'备用模型调用者','fallback-audit@example.com','user')`, user); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{primary, fallback} {
		if _, err := pool.Exec(ctx, `INSERT INTO models(id,ownership_type,owner_user_id,model_id,display_name,protocol,base_url,api_key,advanced_config)
			VALUES($1,'system',$2,$3,$3,'openai_chat_completions','https://example.com','test','{"context_window_tokens":1000,"max_output_tokens":100}')`,
			id, user, "model-"+id); err != nil {
			t.Fatal(err)
		}
	}
	err = modelFallbackAudit{pool: pool}.RecordFallback(ctx, proxy.FallbackEvent{
		Requested: proxy.Target{ModelID: primary, UserID: user},
		Executed:  proxy.Target{ModelID: fallback},
		UpstreamStatus: 429, FallbackStatus: 200,
	})
	if err != nil {
		t.Fatal(err)
	}
	var action, category, targetID, executedID, requestedID, actorID string
	if err := pool.QueryRow(ctx, `SELECT action, category, target_id, request_params->>'executed_model_id',
		request_params->>'requested_model_id', actor_user_id FROM audits WHERE action='fallback'`).
		Scan(&action, &category, &targetID, &executedID, &requestedID, &actorID); err != nil {
		t.Fatal(err)
	}
	if action != "fallback" || category != "model" || targetID != fallback || executedID != fallback ||
		requestedID != primary || actorID != user {
		t.Fatalf("备用模型审计错误: action=%s category=%s target=%s executed=%s requested=%s actor=%s",
			action, category, targetID, executedID, requestedID, actorID)
	}
}
