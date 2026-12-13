package reactorskillmarket

import (
	"testing"
)

// 资源安装分析的口径回归。数据来自 user_skill_state / user_expert_state，
// 由市场页安装/收藏/启停真实写入；契约见 docs/specs/resource-analysis-tab.md。

func TestListResourceUsageSkill(t *testing.T) {
	s, f := fixtureService(t)
	ctx := t.Context()
	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := s.pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("执行测试 SQL: %v\n%s", err, sql)
		}
	}
	// skillD 被 3 人安装，其中 1 人停用、1 人收藏。
	mustExec(`INSERT INTO user_skill_state (user_id, skill_id, installed, enabled, favorited, installed_at) VALUES
		($1, $4, true, true, true, now() - interval '2 days'),
		($2, $4, true, false, false, now() - interval '1 day'),
		($3, $4, true, true, false, now())`, f.aliceID, f.bobID, f.adminID, f.skillD)
	// skillE 只有 1 人安装，且没写 installed_at（存量数据回填前形态）。
	mustExec(`INSERT INTO user_skill_state (user_id, skill_id, installed, enabled) VALUES
		($1, $2, true, true)`, f.aliceID, f.skillE)

	items, err := s.listResourceUsage(ctx, "skill")
	if err != nil {
		t.Fatal(err)
	}
	byName := map[string]resourceUsage{}
	for _, item := range items {
		byName[item.Name] = item
	}

	d, ok := byName["d-all-grant"]
	if !ok {
		t.Fatal("未返回 skillD")
	}
	if d.InstalledUsers != 3 {
		t.Errorf("installed_users = %d, want 3", d.InstalledUsers)
	}
	// 停用的人仍算安装过，但不计入启用人数。
	if d.EnabledUsers != 2 {
		t.Errorf("enabled_users = %d, want 2（停用不计入）", d.EnabledUsers)
	}
	if d.FavoritedUsers != 1 {
		t.Errorf("favorited_users = %d, want 1", d.FavoritedUsers)
	}
	if d.LastInstalledAt == nil {
		t.Error("last_installed_at 不应为 NULL")
	}
	// 可见人数：all_users 授权展开到 3 个未删除用户。
	if d.VisibleUsers != 3 {
		t.Errorf("visible_users = %d, want 3（all_users 覆盖全部用户）", d.VisibleUsers)
	}
	if b := byName["b-user-grant"]; b.VisibleUsers != 1 {
		t.Errorf("b-user-grant visible_users = %d, want 1（单人授权）", b.VisibleUsers)
	}
	if e := byName["e-no-grant"]; e.VisibleUsers != 0 {
		t.Errorf("e-no-grant visible_users = %d, want 0（上架但没人能用）", e.VisibleUsers)
	}

	e := byName["e-no-grant"]
	if e.InstalledUsers != 1 || e.LastInstalledAt != nil {
		t.Errorf("skillE = %+v, want installed=1 且 last_installed_at=NULL", e)
	}

	// 排序：安装人数多的在前。
	if items[0].Name != "d-all-grant" {
		t.Errorf("首项 = %q, want d-all-grant（安装人数最多）", items[0].Name)
	}
	// 已删除资源不进排行。
	if _, ok := byName["g-deleted"]; ok {
		t.Error("已删除资源不应出现在排行里")
	}
	// 下架（enabled=false）资源仍要能看到历史安装量。
	if _, ok := byName["f-disabled"]; !ok {
		t.Error("已下架资源应仍出现在排行里（看历史安装量）")
	}
}

// 使用侧：resource_usage 由审计回流写入，按 resource_name 关联。
// 安装侧与使用侧必须分开聚合——直接 JOIN 会笛卡尔积把安装人数放大。
func TestListResourceUsageIncludesUsageFacts(t *testing.T) {
	s, f := fixtureService(t)
	ctx := t.Context()
	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := s.pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("执行测试 SQL: %v\n%s", err, sql)
		}
	}
	// skillD 被 2 人安装。
	mustExec(`INSERT INTO user_skill_state (user_id, skill_id, installed, enabled, favorited, installed_at) VALUES
		($1, $3, true, true, false, now()), ($2, $3, true, true, false, now())`,
		f.aliceID, f.bobID, f.skillD)
	// 同时有 3 次使用（alice 2 次、bob 1 次）。若安装侧与使用侧直接 JOIN，
	// installed_users 会被放大成 2×3=6，这里正是回归点。
	mustExec(`INSERT INTO resource_usage (event_id, user_id, kind, resource_name, resource_source, used_at) VALUES
		('e1', $1, 'skill', 'd-all-grant', 'remote', now() - interval '2 hours'),
		('e2', $1, 'skill', 'd-all-grant', 'remote', now() - interval '1 hour'),
		('e3', $2, 'skill', 'd-all-grant', 'remote', now())`, f.aliceID, f.bobID)

	items, err := s.listResourceUsage(ctx, "skill")
	if err != nil {
		t.Fatal(err)
	}
	var got *resourceUsage
	for i := range items {
		if items[i].Name == "d-all-grant" {
			got = &items[i]
		}
	}
	if got == nil {
		t.Fatal("未返回 skillD")
	}
	if got.InstalledUsers != 2 {
		t.Errorf("installed_users = %d, want 2（不能因使用记录被放大）", got.InstalledUsers)
	}
	if got.Calls != 3 {
		t.Errorf("calls = %d, want 3", got.Calls)
	}
	if got.UsedUsers != 2 {
		t.Errorf("used_users = %d, want 2（去重用户）", got.UsedUsers)
	}
	if got.LastUsedAt == nil {
		t.Error("last_used_at 不应为 NULL")
	}
	// 没有使用记录的资源保持 0，不报错。
	if e := func() *resourceUsage {
		for i := range items {
			if items[i].Name == "e-no-grant" {
				return &items[i]
			}
		}
		return nil
	}(); e != nil && (e.Calls != 0 || e.UsedUsers != 0 || e.LastUsedAt != nil) {
		t.Errorf("无使用记录的资源应为 0/null，实得 %+v", *e)
	}
}

// 使用侧只按 kind 过滤：技能使用事实不能被专家查询读到，反之亦然。
func TestListResourceUsageIsolatesKind(t *testing.T) {
	s, f := fixtureService(t)
	ctx := t.Context()
	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := s.pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("执行测试 SQL: %v\n%s", err, sql)
		}
	}
	// 同名但不同 kind：专家的使用事实不能计入技能。
	mustExec(`INSERT INTO resource_usage (event_id, user_id, kind, resource_name, resource_source, used_at) VALUES
		('x1', $1, 'expert', 'b-expert-group', NULL, now()),
		('x2', $1, 'skill', 'b-expert-group', 'remote', now())`, f.aliceID)

	skills, err := s.listResourceUsage(ctx, "skill")
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range skills {
		if item.Name == "b-expert-group" && item.Calls != 1 {
			t.Errorf("技能查询读到了专家使用事实：calls = %d, want 1", item.Calls)
		}
	}
}

// 使用侧只统计服务端下发的技能（resource_source='remote'）。
//
// 审计事件里只有资源名字，本机技能（source=local）与插件技能会和服务端技能重名。
// 不过滤的话，别人本机装的同名技能会把次数算到服务端资源头上。
func TestListResourceUsageIgnoresNonRemoteSkills(t *testing.T) {
	s, f := fixtureService(t)
	ctx := t.Context()
	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := s.pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("执行测试 SQL: %v\n%s", err, sql)
		}
	}
	// 三条使用事实同名 d-all-grant：只有 remote 那条该被统计。
	mustExec(`INSERT INTO resource_usage (event_id, user_id, kind, resource_name, source, resource_source, used_at) VALUES
		('r1', $1, 'skill', 'd-all-grant', 'desktop_audit', 'remote',    now()),
		('l1', $2, 'skill', 'd-all-grant', 'desktop_audit', 'local',     now()),
		('p1', $3, 'skill', 'd-all-grant', 'desktop_audit', 'plugin',    now())`,
		f.aliceID, f.bobID, f.adminID)

	items, err := s.listResourceUsage(ctx, "skill")
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items {
		if item.Name != "d-all-grant" {
			continue
		}
		if item.Calls != 1 {
			t.Errorf("calls = %d, want 1（只算 remote，本机/插件同名技能不计）", item.Calls)
		}
		if item.UsedUsers != 1 {
			t.Errorf("used_users = %d, want 1", item.UsedUsers)
		}
		return
	}
	t.Fatal("未返回 d-all-grant")
}

// 专家全部来自服务端，resource_source 为 NULL；不能被上面那条技能过滤误伤。
func TestListResourceUsageExpertIgnoresResourceSource(t *testing.T) {
	s, f := fixtureService(t)
	ctx := t.Context()
	if _, err := s.pool.Exec(ctx, `
		INSERT INTO resource_usage (event_id, user_id, kind, resource_name, used_at) VALUES
		('e-null-1', $1, 'expert', 'b-expert-group', now()),
		('e-null-2', $2, 'expert', 'b-expert-group', now())`,
		f.aliceID, f.bobID); err != nil {
		t.Fatal(err)
	}
	items, err := s.listResourceUsage(ctx, "expert")
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items {
		if item.Name != "b-expert-group" {
			continue
		}
		if item.Calls != 2 || item.UsedUsers != 2 {
			t.Errorf("专家 calls=%d used_users=%d, want 2/2", item.Calls, item.UsedUsers)
		}
		return
	}
	t.Fatal("未返回 b-expert-group")
}

// 专家表没有 installed_at 列（只有 user_skill_state 有，见 migration 000096），
// 查询必须用 NULL 占位而不是引用不存在的列——否则专家页直接 500。
func TestListResourceUsageExpert(t *testing.T) {
	s, f := fixtureService(t)
	ctx := t.Context()
	if _, err := s.pool.Exec(ctx, `INSERT INTO user_expert_state (user_id, expert_id, installed, enabled, favorited) VALUES
		($1, $3, true, true, true), ($2, $3, true, false, false)`, f.aliceID, f.bobID, f.expertB); err != nil {
		t.Fatal(err)
	}

	items, err := s.listResourceUsage(ctx, "expert")
	if err != nil {
		t.Fatalf("专家聚合失败（很可能引用了不存在的 installed_at 列）: %v", err)
	}
	byName := map[string]resourceUsage{}
	for _, item := range items {
		byName[item.Name] = item
	}
	b, ok := byName["b-expert-group"]
	if !ok {
		t.Fatal("未返回 expertB")
	}
	if b.InstalledUsers != 2 || b.EnabledUsers != 1 || b.FavoritedUsers != 1 {
		t.Errorf("expertB = %+v, want installed=2 enabled=1 favorited=1", b)
	}
	if b.LastInstalledAt != nil {
		t.Errorf("专家没有 installed_at 列，last_installed_at 必须为 NULL，实得 %v", b.LastInstalledAt)
	}
	if _, ok := byName["d-expert-deleted"]; ok {
		t.Error("已删除专家不应出现在排行里")
	}
}

// 打包技能：审计里报的是包内子技能名（如 sub-one），聚合时必须反查到父资源，
// 否则这类使用永远对不上资源、统计恒为 0。
func TestListResourceUsageMapsPackSubSkill(t *testing.T) {
	s, f := fixtureService(t)
	ctx := t.Context()
	packID := f.skillH // 复用 fixture 里的技能行，改成 pack 形态
	if _, err := s.pool.Exec(ctx, `
		UPDATE skills
		SET package_kind = 'pack',
		    package_contents = '{"count":2,"skills":[{"name":"sub-one"},{"name":"sub-two"}]}'::jsonb
		WHERE id = $1`, packID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.pool.Exec(ctx, `
		INSERT INTO resource_usage (event_id, user_id, kind, resource_name, resource_source, used_at) VALUES
		('pack-1', $1, 'skill', 'sub-one', 'remote', now()),
		('pack-2', $2, 'skill', 'sub-one', 'remote', now()),
		('pack-3', $1, 'skill', 'sub-two', 'remote', now())`,
		f.aliceID, f.bobID); err != nil {
		t.Fatal(err)
	}

	items, err := s.listResourceUsage(ctx, "skill")
	if err != nil {
		t.Fatal(err)
	}
	var got *resourceUsage
	for i := range items {
		if items[i].ID == packID {
			got = &items[i]
		}
	}
	if got == nil {
		t.Fatal("未返回打包技能资源")
	}
	if got.Calls != 3 || got.UsedUsers != 2 {
		t.Errorf("打包技能 calls=%d used_users=%d, want 3/2（子技能应归到父资源）",
			got.Calls, got.UsedUsers)
	}
}
