package reactorterminology

import "testing"

func TestBuiltinTerms(t *testing.T) {
	if len(builtinTerms) != 112 {
		t.Fatalf("内置术语数量=%d, want 112", len(builtinTerms))
	}
	seen := make(map[string]struct{}, len(builtinTerms))
	for _, item := range builtinTerms {
		if item.Term == "" || item.Category == "" {
			t.Fatalf("内置术语缺少 term/category: %+v", item)
		}
		key := item.Term + "\x00" + item.Category
		if _, ok := seen[key]; ok {
			t.Fatalf("内置术语重复: %s / %s", item.Term, item.Category)
		}
		seen[key] = struct{}{}
		for _, alias := range item.Aliases {
			if alias == "" {
				t.Fatalf("内置术语包含空别名: %+v", item)
			}
		}
	}
}

func TestTerminologyCategories(t *testing.T) {
	if len(terminologyCategories) != 6 {
		t.Fatalf("默认分类数量=%d, want 6", len(terminologyCategories))
	}
	seen := make(map[string]struct{}, len(terminologyCategories))
	for _, category := range terminologyCategories {
		if _, ok := seen[category]; ok {
			t.Fatalf("默认分类重复: %s", category)
		}
		seen[category] = struct{}{}
	}
	if _, ok := seen[defaultCategory]; !ok {
		t.Fatalf("默认分类缺少 %s", defaultCategory)
	}
}
