package reactorskillmarket

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type skillMarketFixture struct {
	adminID, aliceID, bobID string
	groupOne, groupTwo      string
	skillA, skillB          string
	skillC, skillD          string
	skillE, skillF          string
	skillG, skillH, skillI  string
	expertA, expertB        string
	expertC, expertD        string
	expertE                 string
}

func newSkillMarketTestPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行技能市场数据库测试")
	}
	ctx := t.Context()
	root, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_skill_market_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	quoted := pgx.Identifier{schema}.Sanitize()
	if _, err := root.Exec(ctx, "CREATE SCHEMA "+quoted); err != nil {
		_ = root.Close(ctx)
		t.Fatal(err)
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		_ = root.Close(ctx)
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		_ = root.Close(ctx)
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		if _, err := root.Exec(context.Background(), "DROP SCHEMA "+quoted+" CASCADE"); err != nil {
			t.Errorf("清理技能市场测试 schema: %v", err)
		}
		_ = root.Close(context.Background())
	})
	for _, file := range []string{
		"../../migrations/000001_initial_create_schema.up.sql",
		// 名称国际化（skills/experts/connectors.name_i18n）与分组主管列，
		// 分析页展示显示名、安装态联表都要用到。
		"../../migrations/000017_resource_import.up.sql",
		"../../migrations/000053_group_supervisors.up.sql",
		"../../migrations/000071_reactor_skill_market.up.sql",
		"../../migrations/000082_reactor_expert_preset.up.sql",
		"../../migrations/000083_reactor_skill_curation.up.sql",
		// 安装分析要用 user_expert_state.enabled 与 user_skill_state.installed_at。
		"../../migrations/000091_reactor_expert_enabled.up.sql",
		"../../migrations/000092_reactor_skill_dismissal.up.sql",
		"../../migrations/000096_reactor_skill_installed_at.up.sql",
		// 打包技能：package_kind / package_contents（子技能 → 父资源映射）。
		"../../migrations/000098_reactor_skill_pack.up.sql",
		// 连接器分析读 connectors.transport（本机 vs 远端）。
		// 不引 000018（resource_origin）：它依赖 resource_import_bindings 等本测试未建的
		// 表，只补它给 connectors 加的那一列即可。
		"../../migrations/000101_reactor_engineering_connector.up.sql",
		// 使用侧聚合读 resource_usage（审计回流的事实表）。
		"../../migrations/000104_reactor_resource_usage.up.sql",
		// 可见人数要把 role 授权展开；000111 给 grants 加 role 列。
		"../../migrations/000111_resource_grant_role.up.sql",
	} {
		applySQLFile(t, pool, file)
	}
	return pool
}

func applySQLFile(t *testing.T, pool *pgxpool.Pool, path string) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(t.Context(), string(data)); err != nil {
		t.Fatalf("执行 %s: %v", path, err)
	}
}

func seedSkillMarket(t *testing.T, pool *pgxpool.Pool) skillMarketFixture {
	t.Helper()
	f := skillMarketFixture{
		adminID: uuid.NewString(), aliceID: uuid.NewString(), bobID: uuid.NewString(),
		groupOne: uuid.NewString(), groupTwo: uuid.NewString(),
		skillA: uuid.NewString(), skillB: uuid.NewString(), skillC: uuid.NewString(),
		skillD: uuid.NewString(), skillE: uuid.NewString(), skillF: uuid.NewString(),
		skillG: uuid.NewString(), skillH: uuid.NewString(), skillI: uuid.NewString(),
		expertA: uuid.NewString(), expertB: uuid.NewString(), expertC: uuid.NewString(),
		expertD: uuid.NewString(), expertE: uuid.NewString(),
	}
	ctx := t.Context()
	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("执行测试 SQL: %v\n%s", err, sql)
		}
	}
	mustExec(`INSERT INTO users (id, name, email, role) VALUES
		($1, '管理员', 'admin@skill-market.test', 'admin'),
		($2, 'Alice', 'alice@skill-market.test', 'user'),
		($3, 'Bob', 'bob@skill-market.test', 'user')`, f.adminID, f.aliceID, f.bobID)
	mustExec(`INSERT INTO groups (id, name, created_by_user_id) VALUES
		($1, '研发一组', $3), ($2, '研发二组', $3)`, f.groupOne, f.groupTwo, f.adminID)
	mustExec(`INSERT INTO group_users (group_id, user_id, assigned_by_user_id) VALUES
		($1, $3, $5), ($2, $4, $5)`, f.groupOne, f.groupTwo, f.aliceID, f.bobID, f.adminID)
	mustExec(`INSERT INTO group_users (group_id, user_id, assigned_by_user_id, removed_at) VALUES
		($1, $2, $3, now())`, f.groupTwo, f.aliceID, f.adminID)

	insertSkill := func(id, owner, name string, userOwned, enabled, deleted bool) {
		t.Helper()
		ownership := "system"
		if userOwned {
			ownership = "user"
		}
		var deletedAt any
		if deleted {
			deletedAt = time.Now().UTC()
		}
		mustExec(`INSERT INTO skills
			(id, ownership_type, owner_user_id, name, description, package_file_name,
			 package_s3_key, package_size_bytes, package_sha256, enabled, deleted_at)
			VALUES ($1, $2, $3, $4, $5, 'skill.zip', 'skills/skill.zip', 1, 'sha256', $6, $7)`,
			id, ownership, owner, name, "测试技能 "+name, enabled, deletedAt)
	}
	insertSkill(f.skillA, f.aliceID, "a-owned", true, true, false)
	insertSkill(f.skillB, f.adminID, "b-user-grant", false, true, false)
	insertSkill(f.skillC, f.adminID, "c-group-grant", false, true, false)
	insertSkill(f.skillD, f.adminID, "d-all-grant", false, true, false)
	insertSkill(f.skillE, f.adminID, "e-no-grant", false, true, false)
	insertSkill(f.skillF, f.adminID, "f-disabled", false, false, false)
	insertSkill(f.skillG, f.adminID, "g-deleted", false, true, true)
	insertSkill(f.skillH, f.bobID, "h-bob-owned", true, true, false)
	insertSkill(f.skillI, f.adminID, "i-left-group", false, true, false)

	insertExpert := func(id, owner, name string, userOwned, enabled, deleted bool) {
		t.Helper()
		ownership := "system"
		if userOwned {
			ownership = "user"
		}
		var deletedAt any
		if deleted {
			deletedAt = time.Now().UTC()
		}
		mustExec(`INSERT INTO experts
			(id, name, description, prompt, enabled, created_by_user_id, ownership_type, owner_user_id, deleted_at)
			VALUES ($1, $2, $3, '测试提示词', $4, $5, $6, $7, $8)`,
			id, name, "测试专家 "+name, enabled, f.adminID, ownership, owner, deletedAt)
	}
	insertExpert(f.expertA, f.aliceID, "a-expert-owned", true, true, false)
	insertExpert(f.expertB, f.adminID, "b-expert-group", false, true, false)
	insertExpert(f.expertC, f.adminID, "c-expert-disabled", false, false, false)
	insertExpert(f.expertD, f.adminID, "d-expert-deleted", false, true, true)
	insertExpert(f.expertE, f.adminID, "e-expert-no-grant", false, true, false)

	grant := func(kind, resourceID string, userID, groupID *string, allUsers bool) {
		t.Helper()
		mustExec(`INSERT INTO resource_access_grants
			(resource_type, resource_id, user_id, group_id, access_level, all_users, granted_by_user_id)
			VALUES ($1, $2, $3, $4, 'read_only', $5, $6)`,
			kind, resourceID, userID, groupID, allUsers, f.adminID)
	}
	grant("skill", f.skillB, &f.aliceID, nil, false)
	grant("skill", f.skillC, nil, &f.groupOne, false)
	grant("skill", f.skillD, nil, nil, true)
	grant("skill", f.skillF, &f.aliceID, nil, false)
	grant("skill", f.skillG, nil, nil, true)
	grant("skill", f.skillI, nil, &f.groupTwo, false)
	grant("expert", f.expertB, nil, &f.groupOne, false)
	grant("expert", f.expertC, &f.aliceID, nil, false)
	grant("expert", f.expertD, nil, nil, true)

	tagAlpha, tagZeta, tagSearch := uuid.NewString(), uuid.NewString(), uuid.NewString()
	mustExec(`INSERT INTO tags (id, name, created_by_user_id) VALUES
		($1, 'Alpha', $4), ($2, 'Zeta', $4), ($3, 'SearchTag', $4)`,
		tagAlpha, tagZeta, tagSearch, f.adminID)
	mustExec(`INSERT INTO resource_tags (resource_type, resource_id, tag_id, assigned_by_user_id) VALUES
		('skill', $1, $2, $5), ('skill', $1, $3, $5), ('skill', $4, $6, $5)`,
		f.skillA, tagAlpha, tagZeta, f.skillB, f.adminID, tagSearch)
	return f
}

func fixtureService(t *testing.T) (*Service, skillMarketFixture) {
	t.Helper()
	pool := newSkillMarketTestPool(t)
	return NewWithPool(pool), seedSkillMarket(t, pool)
}

func skillNames(items []SkillItem) []string {
	names := make([]string, 0, len(items))
	for _, item := range items {
		names = append(names, item.Name)
	}
	return names
}

func expertNames(items []ExpertItem) []string {
	names := make([]string, 0, len(items))
	for _, item := range items {
		names = append(names, item.Name)
	}
	return names
}

func assertNames(t *testing.T, got, want []string) {
	t.Helper()
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("名称顺序不符:\n got=%v\nwant=%v", got, want)
	}
}

func TestSkillMarketVisibilityAndCatalog(t *testing.T) {
	service, f := fixtureService(t)
	ctx := t.Context()
	alice := viewer{UserID: f.aliceID}
	bob := viewer{UserID: f.bobID}
	admin := viewer{UserID: f.adminID, Admin: true}

	items, total, err := service.listSkillsPage(ctx, alice, resourceFilter{}, 1, 100)
	if err != nil {
		t.Fatal(err)
	}
	if total != 4 {
		t.Fatalf("Alice 可见技能总数应为 4，实际 %d: %v", total, skillNames(items))
	}
	assertNames(t, skillNames(items), []string{
		"a-owned", "b-user-grant", "c-group-grant", "d-all-grant",
	})
	if len(items[0].Tags) != 2 || items[0].Tags[0] != "Alpha" || items[0].Tags[1] != "Zeta" {
		t.Fatalf("标签应稳定排序: %v", items[0].Tags)
	}
	if items[0].State.Installed || !items[0].State.Enabled || items[0].State.Favorited || items[0].State.UsedAt != nil {
		t.Fatalf("未写入时 state 默认值不符: %+v", items[0].State)
	}

	pageOne, total, err := service.listSkillsPage(ctx, alice, resourceFilter{}, 1, 2)
	if err != nil || total != 4 || len(pageOne) != 2 {
		t.Fatalf("分页第一页不符: total=%d items=%v err=%v", total, skillNames(pageOne), err)
	}
	pageTwo, _, err := service.listSkillsPage(ctx, alice, resourceFilter{}, 2, 2)
	if err != nil || len(pageTwo) != 2 {
		t.Fatalf("分页第二页不符: items=%v err=%v", skillNames(pageTwo), err)
	}
	search, total, err := service.listSkillsPage(ctx, alice, resourceFilter{Search: "SearchTag"}, 1, 20)
	if err != nil || total != 1 || len(search) != 1 || search[0].Name != "b-user-grant" {
		t.Fatalf("按标签搜索失败: total=%d items=%v err=%v", total, skillNames(search), err)
	}

	bobItems, bobTotal, err := service.listSkillsPage(ctx, bob, resourceFilter{}, 1, 100)
	if err != nil {
		t.Fatal(err)
	}
	if bobTotal != 3 {
		t.Fatalf("Bob 可见技能总数应为 3，实际 %d: %v", bobTotal, skillNames(bobItems))
	}
	assertNames(t, skillNames(bobItems), []string{"d-all-grant", "h-bob-owned", "i-left-group"})

	adminItems, adminTotal, err := service.listSkillsPage(ctx, admin, resourceFilter{}, 1, 100)
	if err != nil {
		t.Fatal(err)
	}
	if adminTotal != 8 {
		t.Fatalf("管理员应看到 8 个未删除技能，实际 %d: %v", adminTotal, skillNames(adminItems))
	}
	assertNames(t, skillNames(adminItems), []string{
		"a-owned", "b-user-grant", "c-group-grant", "d-all-grant",
		"e-no-grant", "f-disabled", "h-bob-owned", "i-left-group",
	})

	experts, err := service.listExpertItems(ctx, alice, resourceFilter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(experts) != 2 {
		t.Fatalf("Alice 可见专家总数应为 2，实际 %d: %v", len(experts), expertNames(experts))
	}
	assertNames(t, expertNames(experts), []string{"a-expert-owned", "b-expert-group"})
	adminExperts, err := service.listExpertItems(ctx, admin, resourceFilter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(adminExperts) != 4 {
		t.Fatalf("管理员应看到 4 个未删除专家，实际 %d: %v", len(adminExperts), expertNames(adminExperts))
	}
}

func TestSkillAndExpertStateWrites(t *testing.T) {
	service, f := fixtureService(t)
	ctx := t.Context()
	alice := viewer{UserID: f.aliceID}
	admin := viewer{UserID: f.adminID, Admin: true}

	state, err := service.installSkill(ctx, alice, f.skillB)
	if err != nil || !state.Installed || !state.Enabled || state.Dismissed {
		t.Fatalf("安装技能失败: state=%+v err=%v", state, err)
	}
	state, err = service.installSkill(ctx, alice, f.skillB)
	if err != nil || !state.Installed || !state.Enabled {
		t.Fatalf("重复安装应幂等: state=%+v err=%v", state, err)
	}
	state, err = service.setSkillFavorite(ctx, alice, f.skillB, true)
	if err != nil || !state.Favorited {
		t.Fatalf("收藏技能失败: state=%+v err=%v", state, err)
	}
	state, err = service.setSkillEnabled(ctx, alice, f.skillB, false)
	if err != nil || state.Enabled {
		t.Fatalf("停用技能失败: state=%+v err=%v", state, err)
	}
	state, err = service.useSkill(ctx, alice, f.skillB)
	if err != nil || state.UsedAt == nil {
		t.Fatalf("技能使用时间未写入: state=%+v err=%v", state, err)
	}
	state, err = service.uninstallSkill(ctx, alice, f.skillB)
	if err != nil || state.Installed || !state.Dismissed {
		t.Fatalf("卸载技能失败: state=%+v err=%v", state, err)
	}

	installed, err := service.listSkillItems(ctx, alice, resourceFilter{InstalledOnly: true})
	if err != nil || len(installed) != 0 {
		t.Fatalf("卸载后不应出现在已安装列表: %v err=%v", skillNames(installed), err)
	}
	if state, err = service.installSkill(ctx, alice, f.skillB); err != nil || state.Dismissed {
		t.Fatalf("重新安装应清除 dismissal: state=%+v err=%v", state, err)
	}
	if state, err = service.uninstallSkill(ctx, alice, f.skillB); err != nil || !state.Dismissed {
		t.Fatalf("再次卸载应重新记录 dismissal: state=%+v err=%v", state, err)
	}
	featured, err := service.listSkillItems(ctx, alice, resourceFilter{FeaturedOnly: true})
	if err != nil || len(featured) != 0 {
		t.Fatalf("用户收藏不能进入管理员推荐位: %v err=%v", skillNames(featured), err)
	}

	for _, action := range []struct {
		name string
		call func() (SkillState, error)
	}{
		{"安装", func() (SkillState, error) { return service.installSkill(ctx, alice, f.skillE) }},
		{"卸载", func() (SkillState, error) { return service.uninstallSkill(ctx, alice, f.skillE) }},
		{"收藏", func() (SkillState, error) { return service.setSkillFavorite(ctx, alice, f.skillE, true) }},
		{"启用", func() (SkillState, error) { return service.setSkillEnabled(ctx, alice, f.skillE, true) }},
		{"使用", func() (SkillState, error) { return service.useSkill(ctx, alice, f.skillE) }},
		{"他人资源", func() (SkillState, error) { return service.installSkill(ctx, alice, f.skillH) }},
	} {
		t.Run(action.name, func(t *testing.T) {
			if _, err := action.call(); !errors.Is(err, errSkillNotFound) {
				t.Fatalf("不可见技能应返回 404 语义，实际 %v", err)
			}
		})
	}
	if state, err = service.installSkill(ctx, admin, f.skillF); err != nil || !state.Installed {
		t.Fatalf("管理员应能安装已停用技能: state=%+v err=%v", state, err)
	}

	expertState, err := service.installExpert(ctx, alice, f.expertB)
	if err != nil || !expertState.Installed {
		t.Fatalf("安装专家失败: state=%+v err=%v", expertState, err)
	}
	expertState, err = service.installExpert(ctx, alice, f.expertB)
	if err != nil || !expertState.Installed {
		t.Fatalf("重复安装专家应幂等: state=%+v err=%v", expertState, err)
	}
	expertState, err = service.setExpertFavorite(ctx, alice, f.expertB, true)
	if err != nil || !expertState.Favorited {
		t.Fatalf("收藏专家失败: state=%+v err=%v", expertState, err)
	}
	expertState, err = service.useExpert(ctx, alice, f.expertB)
	if err != nil || expertState.UsedAt == nil {
		t.Fatalf("专家使用时间未写入: state=%+v err=%v", expertState, err)
	}
	expertState, err = service.uninstallExpert(ctx, alice, f.expertB)
	if err != nil || expertState.Installed {
		t.Fatalf("卸载专家失败: state=%+v err=%v", expertState, err)
	}
	if _, err := service.installExpert(ctx, alice, f.expertE); !errors.Is(err, errExpertNotFound) {
		t.Fatalf("不可见专家应返回 404 语义，实际 %v", err)
	}
	if expertState, err = service.installExpert(ctx, admin, f.expertC); err != nil || !expertState.Installed {
		t.Fatalf("管理员应能安装已停用专家: state=%+v err=%v", expertState, err)
	}
}

func TestSkillCurationIndependentFromFavorite(t *testing.T) {
	service, f := fixtureService(t)
	ctx := t.Context()
	alice := viewer{UserID: f.aliceID}

	if _, err := service.setSkillFavorite(ctx, alice, f.skillB, true); err != nil {
		t.Fatal(err)
	}
	items, err := service.listSkillItems(ctx, alice, resourceFilter{FeaturedOnly: true})
	if err != nil || len(items) != 0 {
		t.Fatalf("用户收藏不应成为后台推荐: %v err=%v", skillNames(items), err)
	}
	defaults, err := service.getSkillCuration(ctx, f.skillB)
	if err != nil || defaults.Featured || defaults.Weight != 0 || defaults.AutoInstall {
		t.Fatalf("无策展行应返回默认值: %+v err=%v", defaults, err)
	}
	category, author, version, icon := "office", "平台团队", "1.2.0", "📊"
	saved, err := service.saveSkillCuration(ctx, f.skillB, f.adminID, SkillCuration{
		Featured: true, Weight: 50, AutoInstall: true,
		Category: &category, Author: &author, Version: &version, Icon: &icon,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !saved.Featured || saved.Weight != 50 || !saved.AutoInstall {
		t.Fatalf("策展保存结果错误: %+v", saved)
	}
	items, err = service.listSkillItems(ctx, alice, resourceFilter{FeaturedOnly: true})
	if err != nil || len(items) != 1 || items[0].ID != f.skillB {
		t.Fatalf("后台推荐列表错误: %v err=%v", skillNames(items), err)
	}
	item := items[0]
	if !item.State.Favorited || !item.Curation.Featured || item.Curation.AutoInstall != true {
		t.Fatalf("用户收藏与后台策展必须独立投影: %+v", item)
	}
	if item.Curation.Category == nil || *item.Curation.Category != category ||
		item.Curation.Author == nil || *item.Curation.Author != author ||
		item.Curation.Version == nil || *item.Curation.Version != version ||
		item.Curation.Icon == nil || *item.Curation.Icon != icon {
		t.Fatalf("catalog curation 字段缺失: %+v", item.Curation)
	}

	category2, author2, version2, icon2 := "dev", "研发团队", "2.0.0", "🛠"
	if _, err := service.saveSkillCuration(ctx, f.skillA, f.adminID, SkillCuration{
		Featured: true, Weight: 90, Category: &category2, Author: &author2,
		Version: &version2, Icon: &icon2,
	}); err != nil {
		t.Fatal(err)
	}
	items, err = service.listSkillItems(ctx, alice, resourceFilter{FeaturedOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	assertNames(t, skillNames(items), []string{"a-owned", "b-user-grant"})
	got, err := service.getSkillCuration(ctx, f.skillA)
	if err != nil || got.Weight != 90 || got.AutoInstall {
		t.Fatalf("策展 GET 结果错误: %+v err=%v", got, err)
	}
	if _, err := service.saveSkillCuration(ctx, f.skillB, f.adminID, SkillCuration{Weight: 101}); err == nil {
		t.Fatal("weight 越界应被数据库约束拒绝")
	}
}

func TestSkillMarketMigrationDown(t *testing.T) {
	pool := newSkillMarketTestPool(t)
	applySQLFile(t, pool, "../../migrations/000071_reactor_skill_market.down.sql")
	for _, table := range []string{"user_skill_state", "user_expert_state", "skill_bundle", "skill_bundle_item"} {
		var found *string
		if err := pool.QueryRow(t.Context(), `SELECT to_regclass($1)::text`, table).Scan(&found); err != nil {
			t.Fatal(err)
		}
		if found != nil {
			t.Fatalf("down 后表仍存在: %s", table)
		}
	}
	applySQLFile(t, pool, "../../migrations/000071_reactor_skill_market.up.sql")
	for _, table := range []string{"user_skill_state", "user_expert_state", "skill_bundle", "skill_bundle_item"} {
		var found *string
		if err := pool.QueryRow(t.Context(), `SELECT to_regclass($1)::text`, table).Scan(&found); err != nil {
			t.Fatal(err)
		}
		if found == nil {
			t.Fatalf("up 后表不存在: %s", table)
		}
	}
	for _, file := range []string{
		"../../migrations/000083_reactor_skill_curation.down.sql",
		"../../migrations/000082_reactor_expert_preset.down.sql",
	} {
		applySQLFile(t, pool, file)
	}
	for _, table := range []string{"expert_preset", "skill_curation"} {
		var found *string
		if err := pool.QueryRow(t.Context(), `SELECT to_regclass($1)::text`, table).Scan(&found); err != nil {
			t.Fatal(err)
		}
		if found != nil {
			t.Fatalf("down 后表仍存在: %s", table)
		}
	}
	for _, file := range []string{
		"../../migrations/000082_reactor_expert_preset.up.sql",
		"../../migrations/000083_reactor_skill_curation.up.sql",
	} {
		applySQLFile(t, pool, file)
	}
}

func queryCount(t *testing.T, pool *pgxpool.Pool, query string, args ...any) int {
	t.Helper()
	var count int
	if err := pool.QueryRow(t.Context(), query, args...).Scan(&count); err != nil {
		t.Fatal(err)
	}
	return count
}

func boolPtr(value bool) *bool { return &value }
