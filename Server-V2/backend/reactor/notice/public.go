package reactornotice

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

// publicNotice 是下发给客户端的公告快照。
//
// dedupeKey 带上 updatedAt：管理端改了正文后 key 会变，客户端据此把已关闭的同一条公告
// 重新展示出来，而不会被本地“已关闭”偏好永久压住。
type publicNotice struct {
	ID        int64   `json:"id"`
	DedupeKey string  `json:"dedupeKey"`
	TitleZh   string  `json:"titleZh"`
	TitleEn   *string `json:"titleEn"`
	BodyZh    string  `json:"bodyZh"`
	BodyEn    *string `json:"bodyEn"`
	Level     string  `json:"level"`
	Display   string  `json:"display"`
	StartsAt  *string `json:"startsAt"`
	EndsAt    *string `json:"endsAt"`
	UpdatedAt string  `json:"updatedAt"`
}

func serializePublicNotice(value *notice) publicNotice {
	return publicNotice{
		ID:        value.ID,
		DedupeKey: noticeDedupeKey(value),
		TitleZh:   value.TitleZh,
		TitleEn:   value.TitleEn,
		BodyZh:    value.BodyZh,
		BodyEn:    value.BodyEn,
		Level:     value.Level,
		Display:   value.Display,
		StartsAt:  formatOptionalNoticeTime(value.StartsAt),
		EndsAt:    formatOptionalNoticeTime(value.EndsAt),
		UpdatedAt: formatNoticeTime(value.UpdatedAt),
	}
}

func noticeDedupeKey(value *notice) string {
	return "notice:" + strconv.FormatInt(value.ID, 10) + ":" +
		strconv.FormatInt(value.UpdatedAt.Unix(), 10)
}

// activeRevision 让客户端用一次字符串比较判断“这一轮有没有变化”，不必逐条 diff。
func activeRevision(items []*notice) string {
	if len(items) == 0 {
		return "0-0"
	}
	var latest time.Time
	for _, item := range items {
		if item.UpdatedAt.After(latest) {
			latest = item.UpdatedAt
		}
	}
	return strconv.Itoa(len(items)) + "-" + strconv.FormatInt(latest.Unix(), 10)
}

// agentActiveNotices 下发当前用户还没读过的公告。
//
// 必须带身份：已阅是“按人”的状态，公开下发无法回答“这个人读过没有”。
// 令牌过期时客户端会拿到 401，UI 侧按“保持不变”处理，不会把已显示的公告抹掉。
func (s *Service) agentActiveNotices(w http.ResponseWriter, r *http.Request) {
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusUnauthorized, Code: "unauthorized", Message: "请先登录",
		})
		return
	}
	s.serveActiveNotices(w, r, user.ID)
}

// parsePlatform 把 query 里的 platform 归一成受众条件；空值表示未知客户端。
func parsePlatform(r *http.Request) (string, error) {
	platform := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("platform")))
	switch platform {
	case "", AudienceAll:
		return "", nil
	case AudienceDesktop, AudienceWeb:
		return platform, nil
	default:
		return "", badRequest("invalid_platform", "platform 需为 desktop/web")
	}
}

// serveActiveNotices 与鉴权解耦，便于直接断言查询参数与序列化结果。
func (s *Service) serveActiveNotices(w http.ResponseWriter, r *http.Request, userID string) {
	platform, err := parsePlatform(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.ready(w, r) {
		return
	}
	items, err := s.store.ListActive(r.Context(), activeNoticeQuery{
		Audience: platform,
		UserID:   userID,
		Now:      s.now(),
		Limit:    maxActiveNotices,
	})
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	s.writeActiveNotices(w, r, items)
}

// publicCriticalNotices 是无身份的旁路，只下发 critical。
//
// 存在的理由只有一个：服务端出故障或令牌拿不到时，用户仍然要知道“正在发生什么”。
// 代价是这条通道无法按人过滤已阅，所以客户端只在登录态不可用时才降级到它。
func (s *Service) publicCriticalNotices(w http.ResponseWriter, r *http.Request) {
	platform, err := parsePlatform(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.ready(w, r) {
		return
	}
	items, err := s.store.ListActive(r.Context(), activeNoticeQuery{
		Audience: platform,
		Level:    LevelCritical,
		Now:      s.now(),
		Limit:    maxActiveNotices,
	})
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	s.writeActiveNotices(w, r, items)
}

func (s *Service) writeActiveNotices(w http.ResponseWriter, r *http.Request, items []*notice) {
	notices := make([]publicNotice, 0, len(items))
	for _, item := range items {
		notices = append(notices, serializePublicNotice(item))
	}
	// 公告必须即时生效：管理端一下线，下一个轮询周期客户端就该看不到。
	w.Header().Set("Cache-Control", "no-store")
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"notices":  notices,
		"revision": activeRevision(items),
	})
}

// agentMarkNoticeRead 记录“已阅”。幂等：重复确认同一条只刷新读取时间。
func (s *Service) agentMarkNoticeRead(w http.ResponseWriter, r *http.Request) {
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusUnauthorized, Code: "unauthorized", Message: "请先登录",
		})
		return
	}
	s.serveMarkNoticeRead(w, r, user.ID)
}

func (s *Service) serveMarkNoticeRead(w http.ResponseWriter, r *http.Request, userID string) {
	id, err := pathID(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.ready(w, r) {
		return
	}
	marked, err := s.store.MarkRead(r.Context(), id, userID, s.now())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !marked {
		resource.Fail(r.Context(), w, errNoticeNotFound)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"read":     true,
		"noticeId": id,
	})
}