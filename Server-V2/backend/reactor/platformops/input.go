package reactorplatformops

import (
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/google/uuid"
)

type window struct {
	Range string
	From  time.Time
	To    time.Time
}

var rangeDurations = map[string]time.Duration{
	"24h": 24 * time.Hour,
	"7d":  7 * 24 * time.Hour,
	"30d": 30 * 24 * time.Hour,
}

const usageCustomRangeMax = 366 * 24 * time.Hour

func parseWindow(r *http.Request, now time.Time) (window, error) {
	value := strings.TrimSpace(r.URL.Query().Get("range"))
	if value == "" {
		value = "7d"
	}
	span, ok := rangeDurations[value]
	if !ok {
		return window{}, resource.Invalid("range 仅支持 24h、7d、30d")
	}
	to := now.UTC()
	return window{Range: value, From: to.Add(-span), To: to}, nil
}

func parsePlatformFilter(r *http.Request) (string, error) {
	value := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("platform")))
	switch value {
	case "", "all":
		return "", nil
	case "desktop", "web", "untagged":
		return value, nil
	default:
		return "", resource.Invalid("platform 仅支持 desktop、web、untagged")
	}
}

func parseLimitOffset(r *http.Request) (int, int, error) {
	limit, offset := 50, 0
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > 500 {
			return 0, 0, resource.Invalid("limit 必须为 1-500 的整数")
		}
		limit = value
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("offset")); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 0 {
			return 0, 0, resource.Invalid("offset 必须为大于等于 0 的整数")
		}
		offset = value
	}
	return limit, offset, nil
}

func parseUUIDFilter(r *http.Request, name string) (*string, error) {
	raw := strings.TrimSpace(r.URL.Query().Get(name))
	if raw == "" {
		return nil, nil
	}
	parsed, err := parseUUID(raw)
	if err != nil {
		return nil, resource.Invalid(name + " 必须是合法 UUID")
	}
	return &parsed, nil
}

func parseUUID(raw string) (string, error) {
	value, err := uuid.Parse(raw)
	if err != nil {
		return "", err
	}
	return value.String(), nil
}

func parseSearch(r *http.Request) (string, error) {
	value := strings.TrimSpace(r.URL.Query().Get("q"))
	if utf8.RuneCountInString(value) > 200 {
		return "", resource.Invalid("q 最多 200 个字符")
	}
	return value, nil
}

func parseUsageSearch(r *http.Request) (string, error) {
	value := strings.TrimSpace(r.URL.Query().Get("search"))
	if utf8.RuneCountInString(value) > 200 {
		return "", resource.Invalid("search 最多 200 个字符")
	}
	return value, nil
}

func parseUsageGroupBy(r *http.Request) (string, error) {
	value := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("group_by")))
	if value == "" {
		value = "group"
	}
	switch value {
	case "group", "model", "user", "date":
		return value, nil
	default:
		return "", resource.Invalid("group_by 仅支持 group、model、user、date")
	}
}

func parseUsageWindow(r *http.Request, now time.Time, location *time.Location) (window, error) {
	rawFrom := strings.TrimSpace(r.URL.Query().Get("from"))
	rawTo := strings.TrimSpace(r.URL.Query().Get("to"))
	if rawFrom == "" && rawTo == "" {
		return parseWindow(r, now)
	}
	if rawFrom == "" || rawTo == "" {
		return window{}, resource.Invalid("from 和 to 必须同时提供")
	}

	from, dateOnly, err := parseUsageBoundary(rawFrom, location, false)
	if err != nil {
		return window{}, resource.Invalid("from 必须是 RFC3339 时间或 YYYY-MM-DD 日期")
	}
	to, toDateOnly, err := parseUsageBoundary(rawTo, location, true)
	if err != nil {
		return window{}, resource.Invalid("to 必须是 RFC3339 时间或 YYYY-MM-DD 日期")
	}
	if dateOnly != toDateOnly {
		return window{}, resource.Invalid("from 和 to 必须使用相同的时间格式")
	}
	from = from.UTC()
	to = to.UTC()
	if !from.Before(to) {
		return window{}, resource.Invalid("from 必须早于 to")
	}
	if to.Sub(from) > usageCustomRangeMax {
		return window{}, resource.Invalid("自定义时间范围不能超过 366 天")
	}
	return window{Range: "custom", From: from, To: to}, nil
}

func parseUsageBoundary(raw string, location *time.Location, endOfDayInclusive bool) (time.Time, bool, error) {
	if parsed, err := time.Parse(time.RFC3339, raw); err == nil {
		return parsed, false, nil
	}
	if location == nil {
		location = time.UTC
	}
	parsed, err := time.ParseInLocation("2006-01-02", raw, location)
	if err != nil {
		return time.Time{}, false, err
	}
	if endOfDayInclusive {
		parsed = parsed.AddDate(0, 0, 1)
	}
	return parsed, true, nil
}

func parsePresenceWindow(r *http.Request) (int, error) {
	value := 15
	if raw := strings.TrimSpace(r.URL.Query().Get("windowMinutes")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > 240 {
			return 0, resource.Invalid("windowMinutes 必须为 1-240 的整数")
		}
		value = parsed
	}
	return value, nil
}

func parseMetric(r *http.Request) (string, error) {
	value := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("metric")))
	if value == "" {
		value = "active"
	}
	if value == "cost" {
		value = "credits"
	}
	switch value {
	case "active", "requests", "tokens", "credits":
		return value, nil
	default:
		return "", resource.Invalid("metric 仅支持 active、requests、tokens、credits（兼容 cost）")
	}
}

func parseInterval(r *http.Request) (string, error) {
	value := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("interval")))
	if value == "" {
		value = "day"
	}
	switch value {
	case "hour", "day":
		return value, nil
	default:
		return "", resource.Invalid("interval 仅支持 hour、day")
	}
}
