package expert

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestNormalizePresetCompatibilityAndLimits(t *testing.T) {
	longStarter := strings.Repeat("长", presetStarterChars+20)
	got, err := normalizePreset(defaultPreset(), resource.Object{
		"session_type":   "WORK",
		"policy_mode":    "readonly",
		"thinking_level": "HIGH",
		"starters": []any{
			" 第一条 ", "第一条", 7, "第二条", "第三条", "第四条", "第五条", "第六条",
		},
		"official":     true,
		"author":       " 平台团队 ",
		"category":     "office",
		"published_at": "2026-11-28T12:00:00+08:00",
	})
	if err == nil {
		t.Fatal("starters 包含非字符串时应拒绝")
	}

	got, err = normalizePreset(defaultPreset(), resource.Object{
		"session_type":   "WORK",
		"policy_mode":    "readonly",
		"thinking_level": "HIGH",
		"starters":       []any{" 第一条 ", longStarter, "第二条", "第三条", "第四条", "第五条", "第六条"},
		"official":       true,
		"author":         " 平台团队 ",
		"category":       "office",
		"published_at":   "2026-11-28T12:00:00+08:00",
	})
	if err != nil {
		t.Fatal(err)
	}
	if got["session_type"] != "work" || got["policy_mode"] != "plan" || got["thinking_level"] != "high" {
		t.Fatalf("枚举归一化错误: %#v", got)
	}
	if got["author"] != "平台团队" || got["category"] != "office" || got["official"] != true {
		t.Fatalf("展示字段归一化错误: %#v", got)
	}
	starters, ok := got["starters"].([]string)
	if !ok || len(starters) != presetStarterCount {
		t.Fatalf("starters 数量/类型错误: %#v", got["starters"])
	}
	if len([]rune(starters[1])) != presetStarterChars {
		t.Fatalf("超长 starter 应截断: %q", starters[1])
	}
	if got["published"] != true || got["published_at"] == nil {
		t.Fatalf("published_at 未归一化: %#v", got)
	}
}

func TestNormalizePresetRejectsUnknownValues(t *testing.T) {
	for name, patch := range map[string]resource.Object{
		"session":   {"session_type": "chat"},
		"policy":    {"policy_mode": "admin"},
		"thinking":  {"thinking_level": "extreme"},
		"author":    {"author": strings.Repeat("a", presetAuthorChars+1)},
		"category":  {"category": strings.Repeat("a", presetCategoryChars+1)},
		"official":  {"official": "yes"},
		"published": {"published_at": "not-a-time"},
		"unknown":   {"model": "x"},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := normalizePreset(defaultPreset(), patch); err == nil {
				t.Fatalf("非法预设应被拒绝: %#v", patch)
			}
		})
	}
}

func presetDatabase(t *testing.T) (*Service, string, string, string) {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行专家预设集成测试")
	}
	ctx := context.Background()
	root, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_expert_preset_" + strings.ReplaceAll(resource.ID(), "-", "")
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
	actor := resource.ID()
	if _, err := pool.Exec(ctx, `INSERT INTO users(id,name,email,role) VALUES($1,'预设管理员',$2,'admin')`, actor, actor+"@example.com"); err != nil {
		t.Fatal(err)
	}
	model := resource.ID()
	disabled := resource.ID()
	for _, item := range []struct {
		id      string
		enabled bool
		model   string
	}{{model, true, "preset-model"}, {disabled, false, "preset-disabled"}} {
		if _, err := pool.Exec(ctx, `
			INSERT INTO models(id,ownership_type,owner_user_id,model_id,display_name,protocol,base_url,api_key,advanced_config,enabled)
			VALUES($1,'system',$2,$3,$3,'openai_chat_completions','https://example.com/v1','test','{"context_window_tokens":1,"max_output_tokens":1}', $4)`,
			item.id, actor, item.model, item.enabled); err != nil {
			t.Fatal(err)
		}
	}
	return NewService(resource.NewStore(pool)), actor, model, disabled
}

func TestExpertPresetSaveDecorateCopyAndValidation(t *testing.T) {
	service, actor, model, disabled := presetDatabase(t)
	ctx := context.Background()
	out, err := service.CRUD.Save(ctx, actor, "", "", resource.Object{
		"name": "预设专家", "description": "描述", "prompt": "提示词", "enabled": true,
		"preset": map[string]any{
			"model_id": model, "session_type": "work", "policy_mode": "trust",
			"thinking_level": "high", "starters": []any{"整理材料", "整理材料", "写周报"},
			"official": true, "author": "平台团队", "category": "office",
			"published": true,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	preset, ok := out["preset"].(resource.Object)
	if !ok {
		t.Fatalf("管理 API 未返回 preset: %#v", out["preset"])
	}
	if preset["model_id"] != model || preset["policy_mode"] != "yolo" || preset["session_type"] != "work" {
		t.Fatalf("preset 保存结果错误: %#v", preset)
	}
	if starters := preset["starters"].([]string); len(starters) != 2 {
		t.Fatalf("starters 未去重: %#v", starters)
	}
	revision := fmt.Sprintf(`"%v"`, out["revision"])
	updated, err := service.CRUD.Save(ctx, actor, out.String("id"), revision, resource.Object{
		"name": "预设专家", "description": "描述", "prompt": "提示词", "enabled": true,
		"preset": map[string]any{"session_type": "code", "starters": []any{"继续"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	updatedPreset := updated["preset"].(resource.Object)
	if updatedPreset["session_type"] != "code" || updatedPreset["policy_mode"] != "yolo" || updatedPreset["model_id"] != model {
		t.Fatalf("部分更新未保留旧字段: %#v", updatedPreset)
	}
	if starters := updatedPreset["starters"].([]string); len(starters) != 1 || starters[0] != "继续" {
		t.Fatalf("starters 更新错误: %#v", starters)
	}

	_, err = service.CRUD.Save(ctx, actor, out.String("id"), fmt.Sprintf(`"%v"`, updated["revision"]), resource.Object{
		"name": "预设专家", "description": "描述", "prompt": "提示词", "enabled": true,
		"preset": map[string]any{"model_id": disabled},
	})
	if err == nil || !strings.Contains(err.Error(), "默认模型不存在或未启用") {
		t.Fatalf("停用模型应被拒绝: %v", err)
	}

	copyIn := resource.Object{}
	for key, value := range updated {
		copyIn[key] = value
	}
	copyIn["name"] = "预设专家副本"
	copyIn["enabled"] = false
	copyIn["grants"] = []any{}
	copied, err := service.CRUD.Save(ctx, actor, "", "", copyIn)
	if err != nil {
		t.Fatal(err)
	}
	copiedPreset := copied["preset"].(resource.Object)
	if copiedPreset["model_id"] != model || copiedPreset["session_type"] != "code" {
		t.Fatalf("复制专家未保留 preset: %#v", copiedPreset)
	}
}
