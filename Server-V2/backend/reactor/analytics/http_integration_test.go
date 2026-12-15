package reactoranalytics

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/go-chi/chi/v5"
)

func doJSON(t *testing.T, client *http.Client, method, url string, body any, out any) int {
	t.Helper()
	var reader io.Reader
	if body != nil {
		payload, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("序列化请求失败：%v", err)
		}
		reader = bytes.NewReader(payload)
	}
	request, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatalf("构造请求失败：%v", err)
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("%s %s 请求失败：%v", method, url, err)
	}
	defer response.Body.Close()
	data, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatalf("读取响应失败：%v", err)
	}
	if response.StatusCode >= 400 {
		t.Fatalf("%s %s 返回 %d：%s", method, url, response.StatusCode, string(data))
	}
	if out != nil && len(data) > 0 {
		if err := json.Unmarshal(data, out); err != nil {
			t.Fatalf("解析 %s 响应失败：%v（%s）", url, err, string(data))
		}
	}
	return response.StatusCode
}

func TestAnalyticsHTTPIntegration(t *testing.T) {
	pool := openTestPool(t, "analytics_it_http")
	applyTestMigrations(t, pool)

	if _, err := pool.Exec(t.Context(), `CREATE TABLE analytics_http_orders (
		id bigserial PRIMARY KEY,
		region text NOT NULL,
		channel text NOT NULL,
		amount numeric(12,2) NOT NULL,
		created_at timestamptz NOT NULL
	)`); err != nil {
		t.Fatalf("建物理表失败：%v", err)
	}
	if _, err := pool.Exec(t.Context(), `INSERT INTO analytics_http_orders (region, channel, amount, created_at) VALUES
		('华东', '线上', 100, '2026-12-01 10:00:00+08'),
		('华东', '线下', 50, '2026-12-02 11:00:00+08'),
		('华南', '线上', 200, '2026-12-01 12:00:00+08'),
		('华南', '线上', 30, '2026-12-03 13:00:00+08')`); err != nil {
		t.Fatalf("灌入测试数据失败：%v", err)
	}

	service := &Service{pool: pool}
	// 查询快照仅本人/平台管理员可读，集成测试注入一个管理员身份模拟已认证请求。
	testUser := identity.User{ID: "00000000-0000-0000-0000-0000000000a1", Role: "admin"}
	withUser := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(identity.WithUser(r.Context(), testUser)))
		})
	}
	adminRouter := chi.NewRouter()
	adminRouter.Use(withUser)
	service.RegisterAdmin(adminRouter)
	adminServer := httptest.NewServer(adminRouter)
	defer adminServer.Close()
	client := adminServer.Client()
	base := adminServer.URL + "/analytics"

	agentRouter := chi.NewRouter()
	agentRouter.Use(withUser)
	service.RegisterAgent(agentRouter)
	agentServer := httptest.NewServer(agentRouter)
	defer agentServer.Close()
	agentBase := agentServer.URL + "/analytics"

	var source DataSource
	if status := doJSON(t, client, http.MethodPost, base+"/data-sources", map[string]any{
		"name": "HTTP 集成测试", "host": "127.0.0.1", "port": 55432, "database": "analytics_it_http",
		"username": "postgres", "password": "", "sslMode": "disable", "status": "active",
	}, &source); status != http.StatusCreated {
		t.Fatalf("建数据源返回 %d", status)
	}

	var created struct {
		Dataset Dataset `json:"dataset"`
		Fields  []Field `json:"fields"`
	}
	if status := doJSON(t, client, http.MethodPost, base+"/datasets", map[string]any{
		"dataSourceId": source.ID, "schema": "public", "table": "analytics_http_orders", "label": "HTTP 订单",
	}, &created); status != http.StatusCreated {
		t.Fatalf("建数据集返回 %d", status)
	}
	if created.Dataset.ID == "" || created.Dataset.TimeField != "created_at" {
		t.Fatalf("数据集起草不正确：%+v", created.Dataset)
	}
	if len(created.Fields) != 5 {
		t.Fatalf("期望起草 5 个字段，得到 %d 个", len(created.Fields))
	}

	if status := doJSON(t, client, http.MethodPost, base+"/datasets/"+created.Dataset.ID+"/metrics", map[string]any{
		"name": "gmv", "label": "销售额", "expression": "amount", "aggregation": "sum", "status": "active",
	}, nil); status != http.StatusCreated {
		t.Fatalf("建指标返回 %d", status)
	}

	// 草稿数据集只能在管理面试跑，Agent 入口必须拒绝。
	draftPayload, _ := json.Marshal(map[string]any{
		"datasetId": created.Dataset.ID,
		"plan":      map[string]any{"metrics": []map[string]any{{"name": "gmv"}}, "limit": 10},
	})
	draftResponse, err := agentServer.Client().Post(agentBase+"/query", "application/json", bytes.NewReader(draftPayload))
	if err != nil {
		t.Fatalf("草稿查询请求失败：%v", err)
	}
	draftBody, _ := io.ReadAll(draftResponse.Body)
	draftResponse.Body.Close()
	if draftResponse.StatusCode != http.StatusBadRequest || !strings.Contains(string(draftBody), "dataset_draft") {
		t.Fatalf("草稿数据集应被拒绝：%d %s", draftResponse.StatusCode, string(draftBody))
	}

	// 审批流：draft → pending → published，发布时固化版本快照。
	var review DatasetReview
	if status := doJSON(t, client, http.MethodPost, base+"/datasets/"+created.Dataset.ID+"/submit", nil, &review); status != http.StatusOK || review.Status != "pending" || review.SubmittedAt == nil {
		t.Fatalf("提交审核失败：%d %+v", status, review)
	}
	var approved struct {
		Version DatasetVersion `json:"version"`
		Review  DatasetReview  `json:"review"`
	}
	if status := doJSON(t, client, http.MethodPost, base+"/datasets/"+created.Dataset.ID+"/approve", map[string]any{
		"note": "集成测试通过",
	}, &approved); status != http.StatusOK || approved.Review.Status != "published" {
		t.Fatalf("通过发布失败：%d %+v", status, approved)
	}
	if approved.Version.Version != 1 || len(approved.Version.Snapshot.Fields) != 5 || len(approved.Version.Snapshot.Metrics) != 1 {
		t.Fatalf("发布快照不正确：%+v", approved.Version)
	}
	var versions struct {
		Items []DatasetVersion `json:"items"`
	}
	doJSON(t, client, http.MethodGet, base+"/datasets/"+created.Dataset.ID+"/versions", nil, &versions)
	if len(versions.Items) != 1 || versions.Items[0].Version != 1 {
		t.Fatalf("版本列表不正确：%+v", versions.Items)
	}
	var drift DriftReport
	doJSON(t, client, http.MethodGet, base+"/datasets/"+created.Dataset.ID+"/drift", nil, &drift)
	if !drift.TableExists || len(drift.MissingInDatabase) != 0 || len(drift.MissingInModel) != 0 || len(drift.TypeMismatch) != 0 {
		t.Fatalf("漂移检查不正确：%+v", drift)
	}

	var fieldList struct {
		Items []Field `json:"items"`
	}
	doJSON(t, client, http.MethodGet, base+"/datasets/"+created.Dataset.ID+"/fields", nil, &fieldList)
	var regionFieldID string
	for _, field := range fieldList.Items {
		if field.Column == "region" {
			regionFieldID = field.ID
		}
	}
	if regionFieldID == "" {
		t.Fatal("没有找到 region 字段")
	}

	var planResult struct {
		QueryID   string   `json:"queryId"`
		Columns   []Column `json:"columns"`
		Rows      [][]any  `json:"rows"`
		Truncated bool     `json:"truncated"`
		ElapsedMS int      `json:"elapsedMs"`
		SQL       string   `json:"sql"`
	}
	if status := doJSON(t, client, http.MethodPost, base+"/plan", map[string]any{
		"dataSourceId": source.ID, "datasetId": created.Dataset.ID, "question": "各区域销售额",
		"plan": map[string]any{
			"metrics":    []map[string]any{{"name": "gmv"}},
			"dimensions": []map[string]any{{"name": "region"}},
			"orderBy":    []map[string]any{{"field": "region"}},
			"limit":      100,
		},
	}, &planResult); status != http.StatusOK {
		t.Fatalf("试跑返回 %d", status)
	}
	if planResult.QueryID == "" || len(planResult.Rows) != 2 {
		t.Fatalf("试跑结果不正确：queryId=%q rows=%v", planResult.QueryID, planResult.Rows)
	}
	if canonicalValue(planResult.Rows[0][1]) != "150.00" || canonicalValue(planResult.Rows[1][1]) != "230.00" {
		t.Fatalf("试跑数值不正确：%v", planResult.Rows)
	}

	var feedback Feedback
	if status := doJSON(t, client, http.MethodPost, base+"/queries/"+planResult.QueryID+"/feedback", map[string]any{
		"expected": "华东 150", "note": "HTTP 集成测试",
	}, &feedback); status != http.StatusCreated {
		t.Fatalf("提交反馈返回 %d", status)
	}
	var feedbackList struct {
		Items []Feedback `json:"items"`
	}
	doJSON(t, client, http.MethodGet, base+"/datasets/"+created.Dataset.ID+"/feedback?status=open", nil, &feedbackList)
	if len(feedbackList.Items) != 1 {
		t.Fatalf("期望 1 条反馈，得到 %d 条", len(feedbackList.Items))
	}
	var updated Feedback
	if status := doJSON(t, client, http.MethodPatch, base+"/feedback/"+feedback.ID, map[string]any{
		"status": "fixed",
	}, &updated); status != http.StatusOK || updated.Status != "fixed" {
		t.Fatalf("反馈流转失败：%d %+v", status, updated)
	}

	var diagnosis Diagnosis
	if status := doJSON(t, client, http.MethodGet, base+"/queries/"+planResult.QueryID+"/diagnosis", nil, &diagnosis); status != http.StatusOK {
		t.Fatalf("诊断返回 %d", status)
	}
	foundNoTimeRange := false
	for _, hint := range diagnosis.Hints {
		if hint.Code == "no_time_range" {
			foundNoTimeRange = true
		}
	}
	if !foundNoTimeRange {
		t.Fatalf("诊断未命中 no_time_range：%+v", diagnosis.Hints)
	}

	var diff QueryDiff
	doJSON(t, client, http.MethodGet, base+"/queries/"+planResult.QueryID+"/diff?against="+planResult.QueryID, nil, &diff)
	if !diff.Identical {
		t.Fatalf("同一查询对比应一致：%+v", diff)
	}

	exportResponse, err := client.Get(base + "/queries/" + planResult.QueryID + "/export.csv")
	if err != nil {
		t.Fatalf("导出请求失败：%v", err)
	}
	exportBody, _ := io.ReadAll(exportResponse.Body)
	exportResponse.Body.Close()
	if exportResponse.StatusCode != http.StatusOK {
		t.Fatalf("导出返回 %d：%s", exportResponse.StatusCode, string(exportBody))
	}
	if !bytes.HasPrefix(exportBody, []byte{0xEF, 0xBB, 0xBF}) || !strings.Contains(string(exportBody), "销售额") {
		t.Fatalf("导出内容不像 CSV：%q", string(exportBody[:min(len(exportBody), 120)]))
	}

	var trusted TrustedQuery
	if status := doJSON(t, client, http.MethodPost, base+"/datasets/"+created.Dataset.ID+"/trusted-queries", map[string]any{
		"queryId": planResult.QueryID, "question": "各区域销售额",
	}, &trusted); status != http.StatusCreated {
		t.Fatalf("存可信问题返回 %d", status)
	}
	var report RegressionReport
	if status := doJSON(t, client, http.MethodPost, base+"/datasets/"+created.Dataset.ID+"/regression", nil, &report); status != http.StatusOK {
		t.Fatalf("回归返回 %d", status)
	}
	if report.Total != 1 || report.Passed != 1 || report.Failed != 0 {
		t.Fatalf("回归结果不正确：%+v", report)
	}

	var rule RowRule
	if status := doJSON(t, client, http.MethodPost, base+"/datasets/"+created.Dataset.ID+"/row-rules", map[string]any{
		"fieldId": regionFieldID, "subjectType": "role", "subjectId": "user",
		"operator": "=", "values": []string{"华东"},
	}, &rule); status != http.StatusCreated {
		t.Fatalf("建行级规则返回 %d", status)
	}
	var ruleList struct {
		Items []RowRule `json:"items"`
	}
	doJSON(t, client, http.MethodGet, base+"/datasets/"+created.Dataset.ID+"/row-rules", nil, &ruleList)
	if len(ruleList.Items) != 1 || ruleList.Items[0].Column != "region" {
		t.Fatalf("行级规则列表不正确：%+v", ruleList.Items)
	}

	var model struct {
		Datasets []struct {
			Dataset Dataset  `json:"dataset"`
			Fields  []Field  `json:"fields"`
			Metrics []Metric `json:"metrics"`
		} `json:"datasets"`
	}
	if status := doJSON(t, agentServer.Client(), http.MethodGet, agentBase+"/model?dataSourceId="+source.ID, nil, &model); status != http.StatusOK {
		t.Fatalf("Agent 模型接口返回 %d", status)
	}
	if len(model.Datasets) != 1 || len(model.Datasets[0].Metrics) != 1 {
		t.Fatalf("Agent 模型内容不正确：%+v", model.Datasets)
	}
	var agentPlan struct {
		QueryID string `json:"queryId"`
	}
	if status := doJSON(t, agentServer.Client(), http.MethodPost, agentBase+"/query", map[string]any{
		"dataSourceId": source.ID, "datasetId": created.Dataset.ID,
		"plan": map[string]any{
			"metrics": []map[string]any{{"name": "gmv"}},
			"limit":   10,
		},
	}, &agentPlan); status != http.StatusOK || agentPlan.QueryID == "" {
		t.Fatalf("Agent 查询失败：%d %+v", status, agentPlan)
	}

	chatCalls := 0
	service.chat = func(_ context.Context, _, modelID, _, prompt string) (string, error) {
		chatCalls++
		if !strings.Contains(prompt, "哪个区域卖得最好") {
			t.Fatalf("规划提示词缺少问题：%s", prompt)
		}
		if chatCalls == 1 {
			return `{"dataset":"` + created.Dataset.ID + `","metrics":[{"name":"not_exist"}],"dimensions":[{"name":"region"}]}`, nil
		}
		return `{"dataset":"` + created.Dataset.ID + `","metrics":[{"name":"gmv"}],"dimensions":[{"name":"region"}],"orderBy":[{"field":"gmv","desc":true}],"limit":10}`, nil
	}
	var asked struct {
		QueryID string  `json:"queryId"`
		Rows    [][]any `json:"rows"`
		SQL     string  `json:"sql"`
		Dataset struct {
			ID    string `json:"id"`
			Label string `json:"label"`
		} `json:"dataset"`
		Question string     `json:"question"`
		Card     *genUICard `json:"card"`
	}
	if status := doJSON(t, agentServer.Client(), http.MethodPost, agentBase+"/ask", map[string]any{
		"dataSourceId": source.ID, "question": "哪个区域卖得最好", "sessionId": "sess-http-1",
	}, &asked); status != http.StatusOK {
		t.Fatalf("自然语言问数返回 %d", status)
	}
	if chatCalls != 2 {
		t.Fatalf("期望一次修正共 2 次模型调用，实际 %d 次", chatCalls)
	}
	if asked.QueryID == "" || asked.Dataset.ID != created.Dataset.ID || len(asked.Rows) != 2 {
		t.Fatalf("问数结果不正确：%+v", asked)
	}
	if asked.Question != "哪个区域卖得最好" || !strings.Contains(asked.SQL, "ORDER BY") {
		t.Fatalf("问数未保留问题或排序：%+v", asked)
	}
	if asked.Card == nil || asked.Card.Root.Kind != "Stack" {
		t.Fatalf("问数结果卡片缺失：%+v", asked.Card)
	}
	if table, ok := findCardNode(asked.Card.Root, "Table"); !ok ||
		!strings.Contains(table.Props["caption"].(string), asked.QueryID) {
		t.Fatalf("卡片缺少表格或 queryId：%+v", asked.Card)
	}
	if _, ok := findCardNode(asked.Card.Root, "CodeBlock"); !ok {
		t.Fatalf("卡片缺少 SQL 区块：%+v", asked.Card)
	}

	// 会话绑定：后续追问不传 dataSourceId/datasetId 时沿用同一会话绑定的数据源。
	boundSource, err := service.loadSessionDataSource(t.Context(), testUser.ID, "sess-http-1")
	if err != nil || boundSource != source.ID {
		t.Fatalf("会话数据源绑定未写入：%q err=%v", boundSource, err)
	}
	var followUp struct {
		QueryID string `json:"queryId"`
	}
	if status := doJSON(t, agentServer.Client(), http.MethodPost, agentBase+"/ask", map[string]any{
		"sessionId": "sess-http-1", "question": "追问：哪个区域卖得最好",
	}, &followUp); status != http.StatusOK || followUp.QueryID == "" {
		t.Fatalf("绑定会话追问失败：%d %+v", status, followUp)
	}
	if chatCalls != 3 {
		t.Fatalf("追问应复用绑定并只调用 1 次模型，实际累计 %d 次", chatCalls)
	}

	// 限流：占满该数据源的名额后，试跑接口应直接返回 429，而不是继续打业务库。
	service.limiter = newQueryLimiter(1, 1, 20*time.Millisecond)
	release, err := service.limiter.acquire(t.Context(), source.ID)
	if err != nil {
		t.Fatalf("占位限流器失败：%v", err)
	}
	busyPayload, _ := json.Marshal(map[string]any{"dataSourceId": source.ID, "sql": "SELECT 1"})
	busyRequest, _ := http.NewRequest(http.MethodPost, base+"/query", bytes.NewReader(busyPayload))
	busyRequest.Header.Set("Content-Type", "application/json")
	busyResponse, err := client.Do(busyRequest)
	if err != nil {
		release()
		t.Fatalf("限流请求失败：%v", err)
	}
	busyBody, _ := io.ReadAll(busyResponse.Body)
	_ = busyResponse.Body.Close()
	release()
	if busyResponse.StatusCode != http.StatusTooManyRequests || !strings.Contains(string(busyBody), "query_busy") {
		t.Fatalf("限流应返回 429 query_busy，实际 %d：%s", busyResponse.StatusCode, string(busyBody))
	}

	// 驳回路径：待审核可以退回草稿，并留下审核意见。
	if _, err := pool.Exec(t.Context(), `CREATE TABLE analytics_http_rejects (id bigserial PRIMARY KEY, note text)`); err != nil {
		t.Fatalf("建驳回测试表失败：%v", err)
	}
	var rejectDataset struct {
		Dataset Dataset `json:"dataset"`
	}
	if status := doJSON(t, client, http.MethodPost, base+"/datasets", map[string]any{
		"dataSourceId": source.ID, "schema": "public", "table": "analytics_http_rejects", "label": "驳回测试",
	}, &rejectDataset); status != http.StatusCreated {
		t.Fatalf("建驳回数据集返回 %d", status)
	}
	if status := doJSON(t, client, http.MethodPost, base+"/datasets/"+rejectDataset.Dataset.ID+"/metrics", map[string]any{
		"name": "rows", "label": "行数", "expression": "id", "aggregation": "count", "status": "active",
	}, nil); status != http.StatusCreated {
		t.Fatalf("建驳回指标返回 %d", status)
	}
	if status := doJSON(t, client, http.MethodPost, base+"/datasets/"+rejectDataset.Dataset.ID+"/submit", nil, &review); status != http.StatusOK || review.Status != "pending" {
		t.Fatalf("驳回数据集提交审核失败：%d %+v", status, review)
	}
	var rejected DatasetReview
	if status := doJSON(t, client, http.MethodPost, base+"/datasets/"+rejectDataset.Dataset.ID+"/reject", map[string]any{
		"note": "口径不完整",
	}, &rejected); status != http.StatusOK || rejected.Status != "draft" || rejected.ReviewNote != "口径不完整" {
		t.Fatalf("驳回失败：%d %+v", status, rejected)
	}
	var rejectVersions struct {
		Items []DatasetVersion `json:"items"`
	}
	doJSON(t, client, http.MethodGet, base+"/datasets/"+rejectDataset.Dataset.ID+"/versions", nil, &rejectVersions)
	if len(rejectVersions.Items) != 0 {
		t.Fatalf("驳回的数据集不应产生版本：%+v", rejectVersions.Items)
	}

	t.Logf("HTTP 链路通过：数据集 %s，指标 gmv，查询 %s，反馈 %s，回归 %d/%d",
		created.Dataset.ID, planResult.QueryID, feedback.ID, report.Passed, report.Total)
}
