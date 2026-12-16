package reactornotice

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestCreateNoticeFieldsNormalizesDefaults(t *testing.T) {
	fields, err := createNoticeInput{
		TitleZh: "  服务维护通知  ",
		BodyZh:  "今晚 22:00 起暂停服务。",
	}.fields()
	if err != nil {
		t.Fatalf("校验失败: %v", err)
	}
	if fields.TitleZh != "服务维护通知" {
		t.Fatalf("标题未裁剪空白: %q", fields.TitleZh)
	}
	if fields.Level != LevelInfo || fields.Display != DisplayBanner || fields.Audience != AudienceAll {
		t.Fatalf("默认值不符合预期: %+v", fields)
	}
	if fields.Published {
		t.Fatal("缺省应为草稿，不能自动上线")
	}
}

func TestCreateNoticeFieldsRejectsInvalidInput(t *testing.T) {
	cases := []struct {
		name  string
		input createNoticeInput
	}{
		{"缺少标题", createNoticeInput{BodyZh: "正文"}},
		{"正文为空白", createNoticeInput{TitleZh: "标题", BodyZh: "   "}},
		{"标题超长", createNoticeInput{TitleZh: strings.Repeat("长", maxTitleRunes+1), BodyZh: "正文"}},
		{"非法级别", createNoticeInput{TitleZh: "标题", BodyZh: "正文", Level: "boom"}},
		{"非法展示方式", createNoticeInput{TitleZh: "标题", BodyZh: "正文", Display: "toast"}},
		{"非法受众", createNoticeInput{TitleZh: "标题", BodyZh: "正文", Audience: "mobile"}},
		{
			"结束早于开始",
			createNoticeInput{
				TitleZh:  "标题",
				BodyZh:   "正文",
				StartsAt: stringPointer("2026-12-15T10:00:00Z"),
				EndsAt:   stringPointer("2026-12-15T09:00:00Z"),
			},
		},
		{
			"时间格式非法",
			createNoticeInput{
				TitleZh:  "标题",
				BodyZh:   "正文",
				StartsAt: stringPointer("2026-12-15 10:00"),
			},
		},
		{"乱码字符", createNoticeInput{TitleZh: "标题\uFFFD", BodyZh: "正文"}},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if _, err := testCase.input.fields(); err == nil {
				t.Fatal("预期校验失败，实际通过")
			}
		})
	}
}

func TestPatchAcceptsNullToClearOptionalText(t *testing.T) {
	patch, err := patchNoticeInput{
		TitleEn: rawJSON("null"),
		EndsAt:  rawJSON("null"),
	}.patch()
	if err != nil {
		t.Fatalf("校验失败: %v", err)
	}
	if !patch.SetTitleEn || patch.TitleEn != nil {
		t.Fatal("null 应被记录为“清空英文标题”")
	}
	if !patch.SetEndsAt || patch.EndsAt != nil {
		t.Fatal("null 应被记录为“清空结束时间”")
	}
}

func TestNoticeActiveWindow(t *testing.T) {
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	startsLater := now.Add(time.Hour)
	endedEarlier := now.Add(-time.Hour)

	if (&notice{Published: false}).active(now) {
		t.Fatal("草稿不应下发")
	}
	if !(&notice{Published: true}).active(now) {
		t.Fatal("无时间窗的已发布公告应下发")
	}
	if (&notice{Published: true, StartsAt: &startsLater}).active(now) {
		t.Fatal("未到开始时间不应下发")
	}
	if (&notice{Published: true, EndsAt: &endedEarlier}).active(now) {
		t.Fatal("已过结束时间不应下发")
	}
	// 边界：结束时间等于当前时刻视为已过期，与 SQL 的 ends_at > now 保持一致。
	exactlyNow := now
	if (&notice{Published: true, EndsAt: &exactlyNow}).active(now) {
		t.Fatal("结束时间等于当前时刻应视为过期")
	}
}

func TestActiveRevisionChangesWithContent(t *testing.T) {
	first := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	second := first.Add(time.Minute)
	if got := activeRevision(nil); got != "0-0" {
		t.Fatalf("空列表 revision 应为 0-0，实际 %q", got)
	}
	before := activeRevision([]*notice{{ID: 1, UpdatedAt: first}})
	after := activeRevision([]*notice{{ID: 1, UpdatedAt: second}})
	if before == after {
		t.Fatal("内容更新后 revision 必须变化")
	}
}

func TestNoticeDedupeKeyIncludesVersion(t *testing.T) {
	first := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	key := noticeDedupeKey(&notice{ID: 7, UpdatedAt: first})
	if key != "notice:7:1797328800" {
		t.Fatalf("dedupeKey 形态不符合预期: %q", key)
	}
	if noticeDedupeKey(&notice{ID: 7, UpdatedAt: first.Add(time.Second)}) == key {
		t.Fatal("修改时间变化后 dedupeKey 必须变化，否则客户端不会重新展示")
	}
}

func TestAudienceMatches(t *testing.T) {
	all := &notice{Audience: AudienceAll}
	desktop := &notice{Audience: AudienceDesktop}
	if !all.audienceMatches(AudienceWeb) || !all.audienceMatches("") {
		t.Fatal("全量公告应对任何客户端可见")
	}
	if desktop.audienceMatches(AudienceWeb) {
		t.Fatal("仅桌面端公告不应下发到网页端")
	}
	if !desktop.audienceMatches(AudienceDesktop) {
		t.Fatal("受众匹配应命中 desktop")
	}
	if desktop.audienceMatches("") {
		t.Fatal("匿名调用只应看到全量公告")
	}
}

func stringPointer(value string) *string { return &value }

func rawJSON(value string) json.RawMessage { return json.RawMessage(value) }