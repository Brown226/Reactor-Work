package reactorterminology

import (
	"encoding/json"
	"testing"
)

func TestAliasesValue(t *testing.T) {
	array, err := aliasesValue(json.RawMessage(`[" A ","B","", "C"]`))
	if err != nil || array == nil || *array != "A,B,C" {
		t.Fatalf("数组别名转换失败: %v %v", array, err)
	}
	text, err := aliasesValue(json.RawMessage(`"A, B ,,C"`))
	if err != nil || text == nil || *text != "A,B,C" {
		t.Fatalf("字符串别名转换失败: %v %v", text, err)
	}
	if value, err := aliasesValue(json.RawMessage(`[]`)); err != nil || value != nil {
		t.Fatalf("空数组应归一为 nil: %v %v", value, err)
	}
	if value, err := aliasesValue(json.RawMessage(`null`)); err != nil || value != nil {
		t.Fatalf("null 应归一为 nil: %v %v", value, err)
	}
	if _, err := aliasesValue(json.RawMessage(`123`)); err == nil {
		t.Fatal("数字别名应返回错误")
	}
}

func TestCreateInputFields(t *testing.T) {
	fields, err := (createInput{Term: " 自定义术语 "}).fields()
	if err != nil {
		t.Fatal(err)
	}
	if fields.Term != "自定义术语" || fields.Category != defaultCategory || fields.Aliases != nil {
		t.Fatalf("默认值不符合预期: %+v", fields)
	}
	if _, err := (createInput{Term: ""}).fields(); err == nil {
		t.Fatal("空 term 应返回错误")
	}
	if _, err := (createInput{Term: "坏\uFFFD词"}).fields(); err == nil {
		t.Fatal("乱码 term 应返回错误")
	}
	category := " 测试 "
	fields, err = (createInput{Term: "词", Category: &category, Aliases: json.RawMessage(`"a,b"`)}).fields()
	if err != nil || fields.Category != "测试" || fields.Aliases == nil || *fields.Aliases != "a,b" {
		t.Fatalf("分类或别名不符合预期: %+v %v", fields, err)
	}
}

func TestPatchInput(t *testing.T) {
	patch, err := (patchInput{
		Term:     json.RawMessage(`"新词"`),
		Category: json.RawMessage(`"新分类"`),
		Aliases:  json.RawMessage(`null`),
	}).patch()
	if err != nil {
		t.Fatal(err)
	}
	if !patch.SetTerm || patch.Term != "新词" || !patch.SetCategory || patch.Category != "新分类" {
		t.Fatalf("patch 字段不符合预期: %+v", patch)
	}
	if !patch.SetAliases || patch.Aliases != nil {
		t.Fatalf("null 别名应清空: %+v", patch)
	}
	if _, err := (patchInput{Term: json.RawMessage(`null`)}).patch(); err == nil {
		t.Fatal("null term 应返回错误")
	}
	if _, err := (patchInput{Category: json.RawMessage(`""`)}).patch(); err == nil {
		t.Fatal("空 category 应返回错误")
	}
}

func TestParseAliases(t *testing.T) {
	value := " a, b ,, c "
	got := parseAliases(&value)
	if len(got) != 3 || got[0] != "a" || got[1] != "b" || got[2] != "c" {
		t.Fatalf("parseAliases=%v", got)
	}
	if got := parseAliases(nil); len(got) != 0 {
		t.Fatalf("nil 别名应为空数组: %v", got)
	}
}
