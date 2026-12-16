// Package reactornotice 提供面向全部客户端的运营公告：管理面维护，公开面下发。
//
// 公告不是营销投放：它只有一条时间线（发布 → 生效 → 过期），没有用户级已读状态。
// 客户端拿到的是“当前仍然有效”的快照，去重与关闭偏好留在客户端本地。
package reactornotice

import "time"

const (
	LevelInfo     = "info"
	LevelWarning  = "warning"
	LevelCritical = "critical"

	DisplayBanner = "banner"
	DisplayDialog = "dialog"

	AudienceAll     = "all"
	AudienceDesktop = "desktop"
	AudienceWeb     = "web"
)

const (
	// maxTitleRunes 与弹窗标题栏的实际可读长度对齐，超出只会被截断，不如拒绝写入。
	maxTitleRunes = 120
	// maxBodyRunes 约等于一屏可滚动正文；再长应该走知识库或更新日志。
	maxBodyRunes = 4000
	// maxActiveNotices 是单次下发上限，避免客户端一次渲染几十条横幅。
	maxActiveNotices = 20
)

type notice struct {
	ID        int64
	TitleZh   string
	TitleEn   *string
	BodyZh    string
	BodyEn    *string
	Level     string
	Display   string
	Audience  string
	Published bool
	StartsAt  *time.Time
	EndsAt    *time.Time
	CreatedBy *string
	UpdatedBy *string
	CreatedAt time.Time
	UpdatedAt time.Time
}

// active 判断公告在给定时刻是否应当下发；SQL 侧有等价条件，这里供单元测试与序列化使用。
func (n *notice) active(now time.Time) bool {
	if n == nil || !n.Published {
		return false
	}
	if n.StartsAt != nil && n.StartsAt.After(now) {
		return false
	}
	if n.EndsAt != nil && !n.EndsAt.After(now) {
		return false
	}
	return true
}

func (n *notice) audienceMatches(requested string) bool {
	if n == nil {
		return false
	}
	if n.Audience == AudienceAll {
		return true
	}
	// 匿名调用（requested 为空）只应看到全量公告，与 SQL 侧 `audience = 'all'` 一致。
	return requested != "" && n.Audience == requested
}

func formatNoticeTime(value time.Time) string {
	return value.UTC().Format("2006-01-02T15:04:05.000Z")
}

func formatOptionalNoticeTime(value *time.Time) *string {
	if value == nil {
		return nil
	}
	formatted := formatNoticeTime(*value)
	return &formatted
}

func noticeTextValue(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}