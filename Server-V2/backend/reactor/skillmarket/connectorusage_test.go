package reactorskillmarket

import (
	"testing"

	"github.com/google/uuid"
)

// 连接器分析的口径回归。核心不变式：只有远端 MCP 的调用数据可信，
// 本机工程连接器（transport=local）不经网关，调用字段必须清零。
// 契约见 docs/specs/resource-analysis-tab.md §3。

func TestListConnectorUsageSeparatesLocalFromRemote(t *testing.T) {
	s, f := fixtureService(t)
	ctx := t.Context()
	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := s.pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("执行测试 SQL: %v\n%s", err, sql)
		}
	}
	// 远端 MCP：url 非空、走网关。
	remoteID := uuid.NewString()
	mustExec(`INSERT INTO connectors (id, owner_user_id, name, url, authorization_mode, enabled, transport)
		VALUES ($1, $2, 'remote-mcp', 'https://mcp.example.test', 'none', true, 'remote')`,
		remoteID, f.adminID)
	// 本机工程软件：url 必须为空（migration 000101 的约束）。
	localID := uuid.NewString()
	mustExec(`INSERT INTO connectors (id, owner_user_id, name, url, authorization_mode, enabled, transport)
		VALUES ($1, $2, 'autocad', '', 'none', true, 'local')`,
		localID, f.adminID)

	// 远端连接器有 2 次成功、1 次失败，来自 2 个用户。
	toolID := uuid.NewString()
	mustExec(`INSERT INTO mcp_tools (id, connector_id, name, config_revision) VALUES ($1, $2, 'draw', 1)`, toolID, remoteID)
	for _, row := range []struct {
		user, status string
	}{
		{f.aliceID, "succeeded"}, {f.aliceID, "succeeded"}, {f.bobID, "failed"},
	} {
		mustExec(`INSERT INTO mcp_tool_calls (user_id, connector_id, tool_id, status, started_at)
			VALUES ($1, $2, $3, $4, now())`, row.user, remoteID, toolID, row.status)
	}
	// 本机连接器即使被人为塞了调用记录（不该发生），也必须被清零。
	mustExec(`INSERT INTO mcp_tool_calls (user_id, connector_id, tool_id, status, started_at)
		VALUES ($1, $2, $3, 'succeeded', now())`, f.aliceID, localID, toolID)

	items, err := s.listConnectorUsage(ctx)
	if err != nil {
		t.Fatal(err)
	}
	byName := map[string]connectorUsage{}
	for _, item := range items {
		byName[item.Name] = item
	}

	remote, ok := byName["remote-mcp"]
	if !ok {
		t.Fatal("未返回 remote-mcp")
	}
	if !remote.CountsCalls {
		t.Error("远端 MCP 的 counts_calls 应为 true")
	}
	if remote.Calls != 3 {
		t.Errorf("远端 calls = %d, want 3", remote.Calls)
	}
	if remote.FailedCalls != 1 {
		t.Errorf("远端 failed_calls = %d, want 1", remote.FailedCalls)
	}
	if remote.UsedUsers != 2 {
		t.Errorf("远端 used_users = %d, want 2", remote.UsedUsers)
	}
	if remote.LastUsedAt == nil {
		t.Error("远端 last_used_at 不应为 NULL")
	}

	local, ok := byName["autocad"]
	if !ok {
		t.Fatal("未返回 autocad")
	}
	if local.CountsCalls {
		t.Error("本机连接器的 counts_calls 必须为 false")
	}
	if local.Calls != 0 || local.FailedCalls != 0 || local.UsedUsers != 0 {
		t.Errorf("本机连接器调用字段必须清零，实得 %+v", local)
	}
	if local.LastUsedAt != nil {
		t.Error("本机连接器 last_used_at 必须为 NULL")
	}

	// 排序：有调用的远端排在前。
	if items[0].Name != "remote-mcp" {
		t.Errorf("首项 = %q, want remote-mcp（调用次数最多）", items[0].Name)
	}
}
