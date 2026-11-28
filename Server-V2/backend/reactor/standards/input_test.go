package reactorstandards

import (
	"encoding/json"
	"testing"
)

func TestParseStatus(t *testing.T) {
	for _, tc := range []struct {
		raw      string
		fallback string
		want     string
		wantErr  bool
	}{
		{raw: "", fallback: "current", want: "current"},
		{raw: "current", fallback: "unknown", want: "current"},
		{raw: "废止", fallback: "unknown", want: "abolished"},
		{raw: "即将实施", fallback: "unknown", want: "upcoming"},
		{raw: "有效", fallback: "unknown", want: "current"},
		{raw: "未标注", fallback: "current", want: "unknown"},
		{raw: "not-a-status", fallback: "unknown", wantErr: true},
	} {
		got, err := parseStatus(tc.raw, tc.fallback)
		if tc.wantErr {
			if err == nil {
				t.Fatalf("parseStatus(%q) 应返回错误", tc.raw)
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Fatalf("parseStatus(%q)=%q, err=%v, want %q", tc.raw, got, err, tc.want)
		}
	}
}

func TestParseDate(t *testing.T) {
	for _, tc := range []struct{ raw, want string }{
		{"2024-03-05", "2024-03-05"},
		{"2024-03-05T12:30:00Z", "2024-03-05"},
		{"2024-03-05 12:30:00", "2024-03-05"},
	} {
		got, err := parseDate(tc.raw)
		if err != nil || got != tc.want {
			t.Fatalf("parseDate(%q)=%q, err=%v, want %q", tc.raw, got, err, tc.want)
		}
	}
	if _, err := parseDate("2024-13-45"); err == nil {
		t.Fatal("非法日期应返回错误")
	}
}

func TestResolveIdent(t *testing.T) {
	for _, tc := range []struct {
		no   string
		want string
	}{
		{"GB/T 50001-2017", "GB/T"},
		{"JJG 123-2020", "JJG"},
		{"123-2020", ""},
	} {
		got := resolveIdent(tc.no)
		if tc.want == "" {
			if got != nil {
				t.Fatalf("resolveIdent(%q)=%q, want nil", tc.no, *got)
			}
			continue
		}
		if got == nil || *got != tc.want {
			t.Fatalf("resolveIdent(%q)=%v, want %q", tc.no, got, tc.want)
		}
	}
}

func TestCreateInputFields(t *testing.T) {
	category := " 建筑 "
	publish := "2024-03-05T08:00:00Z"
	fields, err := (createInput{
		StandardNo: "GB 50001-2017", StandardName: " 标准名称 ", Status: "现行",
		Category: &category, PublishDate: &publish,
	}).fields()
	if err != nil {
		t.Fatal(err)
	}
	if fields.StandardNo != "GB 50001-2017" || fields.StandardName != "标准名称" {
		t.Fatalf("字段未 trim: %+v", fields)
	}
	if fields.Status != "current" || fields.Category == nil || *fields.Category != "建筑" {
		t.Fatalf("状态或分类不符合预期: %+v", fields)
	}
	if fields.PublishDate == nil || *fields.PublishDate != "2024-03-05" {
		t.Fatalf("日期未归一: %+v", fields.PublishDate)
	}
	if _, err := (createInput{StandardNo: "", StandardName: "名称"}).fields(); err == nil {
		t.Fatal("空 standardNo 应返回错误")
	}
	if _, err := (createInput{StandardNo: "GB 1", StandardName: "名称\uFFFD"}).fields(); err == nil {
		t.Fatal("乱码名称应返回错误")
	}
}

func TestPatchInput(t *testing.T) {
	patch, err := (patchInput{
		StandardName:  json.RawMessage(`"新名称"`),
		PublishDate:   json.RawMessage(`null`),
		ImplementDate: json.RawMessage(`"2024-04-01"`),
	}).patch()
	if err != nil {
		t.Fatal(err)
	}
	if !patch.SetStandardName || patch.StandardName != "新名称" {
		t.Fatalf("standardName 未写入 patch: %+v", patch)
	}
	if !patch.SetPublishDate || patch.PublishDate != nil {
		t.Fatalf("null 日期应清空: %+v", patch)
	}
	if !patch.SetImplementDate || patch.ImplementDate == nil || *patch.ImplementDate != "2024-04-01" {
		t.Fatalf("implementDate 不符合预期: %+v", patch)
	}
	if _, err := (patchInput{StandardNo: json.RawMessage(`""`)}).patch(); err == nil {
		t.Fatal("空 standardNo 应返回错误")
	}
	if _, err := (patchInput{PublishDate: json.RawMessage(`"2024-13-45"`)}).patch(); err == nil {
		t.Fatal("非法日期应返回错误")
	}
	if _, err := (patchInput{Status: json.RawMessage(`null`)}).patch(); err == nil {
		t.Fatal("null status 应返回错误")
	}
}
