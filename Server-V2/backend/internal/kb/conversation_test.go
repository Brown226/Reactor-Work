package kb

import (
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func TestRagSystemPromptIncludesHits(t *testing.T) {
	prompt := ragSystemPrompt("员工手册", SearchResponse{
		Items: []resource.Object{
			{"title": "年假制度", "content": "公司年假为 15 天。"},
		},
	})
	if !strings.Contains(prompt, "员工手册") || !strings.Contains(prompt, "公司年假为 15 天") {
		t.Fatalf("提示词缺少知识库或片段: %s", prompt)
	}
	if !strings.Contains(prompt, "[1] 《年假制度》") {
		t.Fatalf("提示词缺少片段编号与标题: %s", prompt)
	}
}

func TestRagSystemPromptWithoutHits(t *testing.T) {
	prompt := ragSystemPrompt("空库", SearchResponse{})
	if !strings.Contains(prompt, "没有命中") {
		t.Fatalf("无命中时未提示模型不要编造: %s", prompt)
	}
}

func TestNormalizeDocumentTags(t *testing.T) {
	tags, err := normalizeDocumentTags([]string{" 财务 ", "财务", "", "2026"})
	if err != nil {
		t.Fatal(err)
	}
	if len(tags) != 2 || tags[0] != "财务" || tags[1] != "2026" {
		t.Fatalf("标签归一化结果异常: %v", tags)
	}
	if _, err = normalizeDocumentTags(nil); err == nil {
		t.Fatal("nil 标签应被拒绝，区别于显式清空")
	}
	if _, err = normalizeDocumentTags([]string{}); err != nil {
		t.Fatalf("空数组应表示清空标签: %v", err)
	}
}

func TestMergeDocumentTagsKeepsOrderAndLimit(t *testing.T) {
	merged := mergeDocumentTags([]string{"a", "b"}, []string{"b", "c"})
	if strings.Join(merged, ",") != "a,b,c" {
		t.Fatalf("合并结果异常: %v", merged)
	}
	many := make([]string, 0, maxDocumentTags+5)
	for index := 0; index < maxDocumentTags+5; index++ {
		many = append(many, "tag-"+itoa(index))
	}
	if got := mergeDocumentTags(nil, many); len(got) != maxDocumentTags {
		t.Fatalf("合并后标签数 = %d，期望 %d", len(got), maxDocumentTags)
	}
}
