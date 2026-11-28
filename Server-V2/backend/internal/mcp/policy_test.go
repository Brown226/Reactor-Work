package mcp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/apikey"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func TestToolPolicyNormalizationAndProblem(t *testing.T) {
	for raw, want := range map[string]ToolPolicy{
		"allow": ToolPolicyAllow,
		"ask":   ToolPolicyAsk, "invalid": ToolPolicyAsk, "": ToolPolicyAsk, "ALLOW": ToolPolicyAsk,
		"block": ToolPolicyBlock,
	} {
		if got := normalizeToolPolicy(raw); got != want {
			t.Fatalf("normalizeToolPolicy(%q)=%s want=%s", raw, got, want)
		}
	}
	if problem := toolProblemFor("search", map[string]any{"type": "array"}); problem == "" {
		t.Fatal("非 object 根 schema 未标记 problem")
	}
	if problem := toolProblemFor("bad name", map[string]any{"type": "object"}); problem == "" {
		t.Fatal("非法工具名未标记 problem")
	}
	if problem := toolProblemFor("search", map[string]any{"type": "object"}); problem != "" {
		t.Fatalf("合法工具被标记 problem: %s", problem)
	}
}

func TestToolPolicyLifecycleAndManagedMcp(t *testing.T) {
	f := setup(t)
	var calls atomic.Int32
	var extra atomic.Bool
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in request
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
			t.Error(err)
			return
		}
		result := resource.Object{}
		switch in.Method {
		case "initialize":
			result["protocolVersion"] = protocolVersion
		case "notifications/initialized":
			w.WriteHeader(http.StatusAccepted)
			return
		case "tools/list":
			tools := []resource.Object{
				{"name": "read", "inputSchema": resource.Object{"type": "object"}},
				{"name": "write", "inputSchema": resource.Object{"type": "object"}},
				{"name": "bad", "inputSchema": resource.Object{"type": "array"}},
				{"name": "no_schema"},
			}
			if extra.Load() {
				tools = append(tools, resource.Object{"name": "new_tool", "inputSchema": resource.Object{"type": "object"}})
			}
			result["tools"] = tools
		case "tools/call":
			calls.Add(1)
			result["content"] = []resource.Object{{"type": "text", "text": "ok"}}
		}
		resource.JSON(r.Context(), w, http.StatusOK, resource.Object{"jsonrpc": "2.0", "id": in.ID, "result": result})
	}))
	defer remote.Close()

	connector := f.call("POST", "/admin/connectors", resource.Object{
		"name": "policy-test", "url": remote.URL, "authorization_mode": "none",
		"grants": []resource.Object{{"user_id": f.users["owner"]}},
	}, "owner", "", 200)
	adminPath := "/admin/connectors/" + connector.String("id")
	agentPath := "/agent/connectors/" + connector.String("id")
	gateway := "/mcp/connectors/" + connector.String("id")

	items := f.call("GET", adminPath+"/tools", nil, "owner", "", 200)["items"].([]any)
	if len(items) != 3 {
		t.Fatalf("初始工具数=%d", len(items))
	}
	f.call("PUT", adminPath+"/tool-policy", resource.Object{"policy": resource.Object{"unknown": "allow"}}, "owner", "", 400)
	view := f.call("PUT", adminPath+"/tool-policy", resource.Object{"policy": resource.Object{
		"read": "allow", "write": "block", "bad": "ask",
	}}, "owner", "", 200)
	if view.String("default_tool_policy") != "ask" {
		t.Fatalf("默认策略=%s", view.String("default_tool_policy"))
	}

	items = f.call("GET", adminPath+"/tools", nil, "owner", "", 200)["items"].([]any)
	byName := map[string]resource.Object{}
	for _, raw := range items {
		item := resource.Object(raw.(map[string]any))
		byName[item.String("name")] = item
	}
	if byName["write"].String("policy") != "block" || byName["read"].String("policy") != "allow" || byName["bad"].String("problem") == "" {
		t.Fatalf("管理端策略未反映: %v", byName)
	}

	agentTools := f.call("GET", agentPath+"/tools", nil, "owner", "", 200)["items"].([]any)
	if len(agentTools) != 1 || agentTools[0].(map[string]any)["name"] != "read" {
		t.Fatalf("用户目录未过滤 block/problem: %v", agentTools)
	}

	keys := apikey.NewService(apikey.NewPostgres(f.pool))
	key, err := keys.Create(t.Context(), f.users["owner"], apikey.CreateInput{Name: "policy", Scopes: []string{apikey.ScopeMCPInvoke}})
	if err != nil {
		t.Fatal(err)
	}
	f.service.RegisterGateway(f.router.(chi.Router), keys, &liveToolsBilling{})
	rpc := func(method string, params resource.Object) resource.Object {
		t.Helper()
		data, _ := json.Marshal(resource.Object{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
		r := httptest.NewRequest(http.MethodPost, gateway, bytes.NewReader(data))
		r.Header.Set("Authorization", "Bearer "+key.APIKey)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		f.router.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatalf("%s status=%d %s", method, w.Code, w.Body.String())
		}
		out := resource.Object{}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	list := rpc("tools/list", nil)["result"].(map[string]any)["tools"].([]any)
	if len(list) != 1 || list[0].(map[string]any)["name"] != "read" {
		t.Fatalf("网关目录未过滤 block/problem: %v", list)
	}
	for _, name := range []string{"write", "bad"} {
		out := rpc("tools/call", resource.Object{"name": name})
		if out["error"] == nil || calls.Load() != 0 {
			t.Fatalf("block/problem 工具 %s 未被拒绝: %v", name, out)
		}
	}

	extra.Store(true)
	f.call("GET", adminPath+"/tools", nil, "owner", "", 200)
	view = f.call("GET", adminPath+"/tool-policy", nil, "owner", "", 200)
	if view["tool_policy"].(map[string]any)["write"] != "block" {
		t.Fatalf("重新发现丢失管理员策略: %v", view)
	}
	items = f.call("GET", adminPath+"/tools", nil, "owner", "", 200)["items"].([]any)
	var newPolicy string
	for _, raw := range items {
		item := resource.Object(raw.(map[string]any))
		if item.String("name") == "new_tool" {
			newPolicy = item.String("policy")
		}
	}
	if newPolicy != "ask" {
		t.Fatalf("新工具默认策略=%q", newPolicy)
	}
	agentTools = f.call("GET", agentPath+"/tools", nil, "owner", "", 200)["items"].([]any)
	if len(agentTools) != 2 || agentTools[0].(map[string]any)["name"] != "new_tool" || agentTools[1].(map[string]any)["name"] != "read" {
		t.Fatalf("ask/allow 工具应保留在目录: %v", agentTools)
	}

	managed, err := ManagedServersForUser(t.Context(), f.pool, f.users["owner"])
	if err != nil {
		t.Fatal(err)
	}
	if len(managed) != 1 || managed[0].ToolPolicy["read"] != "allow" || managed[0].ToolPolicy["new_tool"] != "ask" {
		t.Fatalf("managedMcp 内容错误: %+v", managed)
	}
	if managed[0].ToolPolicy["write"] != ToolPolicyBlock {
		t.Fatalf("block 策略未下发: %+v", managed[0].ToolPolicy)
	}
	raw, _ := json.Marshal(managed)
	if bytes.Contains(raw, []byte(remote.URL)) || bytes.Contains(raw, []byte("Authorization")) {
		t.Fatalf("managedMcp 泄露上游连接信息: %s", raw)
	}
	other, err := ManagedServersForUser(t.Context(), f.pool, f.users["other"])
	if err != nil {
		t.Fatal(err)
	}
	if len(other) != 0 {
		t.Fatalf("无权用户拿到了托管服务: %+v", other)
	}
}
