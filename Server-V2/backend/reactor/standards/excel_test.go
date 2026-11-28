package reactorstandards

import (
	"testing"
)

func TestExcelTemplateAndExportRoundTrip(t *testing.T) {
	template, err := buildTemplateWorkbook()
	if err != nil || len(template) == 0 {
		t.Fatalf("template: len=%d err=%v", len(template), err)
	}

	category := "材料/冶金"
	publish := "2024-01-02"
	exported, err := buildExportWorkbook([]Standard{{
		StandardNo: "GB/T 50001-2017", StandardName: "测试标准",
		Status: "current", Category: &category, PublishDate: &publish,
	}})
	if err != nil {
		t.Fatal(err)
	}
	items, invalid, err := parseStandardsWorkbook(exported)
	if err != nil {
		t.Fatal(err)
	}
	if invalid != 0 || len(items) != 1 {
		t.Fatalf("items=%d invalid=%d", len(items), invalid)
	}
	got := items[0]
	if got.StandardNo != "GB/T 50001-2017" || got.StandardName != "测试标准" ||
		got.Status != "current" || got.Category == nil || *got.Category != category ||
		got.PublishDate == nil || *got.PublishDate != publish {
		t.Fatalf("round trip mismatch: %+v", got)
	}
}

func TestExcelRejectsMissingHeaders(t *testing.T) {
	if _, _, err := parseStandardsWorkbook([]byte("not an xlsx")); err == nil {
		t.Fatal("expected error for invalid workbook")
	}
}
