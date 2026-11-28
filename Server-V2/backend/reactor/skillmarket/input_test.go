package reactorskillmarket

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestParsePage(t *testing.T) {
	for _, tc := range []struct {
		name         string
		query        string
		wantPage     int
		wantPageSize int
		wantSearch   string
		wantErr      bool
	}{
		{name: "默认值", wantPage: 1, wantPageSize: 20},
		{name: "显式分页", query: "?page=2&pageSize=50&search=%20abc%20", wantPage: 2, wantPageSize: 50, wantSearch: "abc"},
		{name: "兼容 page_size", query: "?page_size=10", wantPage: 1, wantPageSize: 10},
		{name: "非法 page", query: "?page=0", wantErr: true},
		{name: "非数字 page", query: "?page=abc", wantErr: true},
		{name: "非法 pageSize", query: "?pageSize=0", wantErr: true},
		{name: "pageSize 超限", query: "?pageSize=201", wantErr: true},
		{name: "search 超长", query: "?search=" + strings.Repeat("a", 201), wantErr: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := httptest.NewRequest("GET", "/skills/catalog"+tc.query, nil)
			page, err := parsePage(request)
			if tc.wantErr {
				if err == nil {
					t.Fatal("期望输入错误，实际通过")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if page.Page != tc.wantPage || page.PageSize != tc.wantPageSize || page.Search != tc.wantSearch {
				t.Fatalf("分页结果不符: %+v", page)
			}
		})
	}
}

func TestNormalizeUUIDs(t *testing.T) {
	first := uuid.NewString()
	second := uuid.NewString()
	values, err := normalizeUUIDs([]string{strings.ToUpper(first), second, first}, "skillIds")
	if err != nil {
		t.Fatal(err)
	}
	if len(values) != 2 || values[0] != first || values[1] != second {
		t.Fatalf("去重未保持原顺序: %v", values)
	}
	if _, err := normalizeUUIDs([]string{"not-a-uuid"}, "skillIds"); err == nil {
		t.Fatal("非法 UUID 应该报错")
	}
}

func TestVisibleResourceSQL(t *testing.T) {
	sql := visibleResourceSQL("s")
	for _, fragment := range []string{
		"s.deleted_at IS NULL",
		"$2::boolean",
		"s.ownership_type = 'user'",
		"s.ownership_type = 'system'",
		"resource_access_grants g",
		"g.all_users",
		"group_users gu",
		"gu.removed_at IS NULL",
	} {
		if !strings.Contains(sql, fragment) {
			t.Fatalf("可见性 SQL 缺少 %q:\n%s", fragment, sql)
		}
	}
	if strings.Count(sql, "s.enabled = true") != 1 {
		t.Fatalf("enabled 条件应只出现在普通用户分支: %s", sql)
	}
}

func stringPtr(value string) *string { return &value }
