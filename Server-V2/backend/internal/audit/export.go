package audit

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/audit/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
)

// exportLimit 与标准导出一致，避免一次导出把实例拖死。
const exportLimit = 50_000

var exportHeader = []string{
	"时间", "操作人", "操作人邮箱", "类别", "动作", "目标类型", "目标ID",
	"结果", "来源IP", "客户端", "请求ID", "失败原因", "请求参数",
}

// export 复用列表筛选条件，忽略分页参数，按页批量取到导出上限。
func (s *Service) export(w http.ResponseWriter, r *http.Request, scope memberscope.Scope, in sqlc.PageParams) {
	in.VisibleUsers = scope.IDs()
	in.PageSize, in.PageOffset = 500, 0
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 2*time.Minute)
	defer cancel()
	rows := make([]map[string]any, 0, in.PageSize)
	// 多取一行判断是否真的被上限截断，避免恰好 5 万条时误报。
	for len(rows) <= exportLimit {
		data, err := sqlc.New(s.pool).Page(ctx, in)
		if err != nil {
			logging.Event(r.Context(), s.logger, slog.LevelError, "audit.operation.error", "导出操作审计失败", "module", "audit", "operation", "export", "request_id", logging.RequestID(r.Context()), "error", err)
			failure(r.Context(), w, 500, "server_error", "导出操作审计失败")
			return
		}
		items, err := decodeItems(data)
		if err != nil {
			logging.Event(r.Context(), s.logger, slog.LevelError, "audit.operation.error", "导出操作审计失败", "module", "audit", "operation", "export", "request_id", logging.RequestID(r.Context()), "error", err)
			failure(r.Context(), w, 500, "server_error", "导出操作审计失败")
			return
		}
		if len(items) == 0 {
			break
		}
		for _, item := range items {
			item["request_params"] = sanitize(item["request_params"], 0)
		}
		rows = append(rows, items...)
		in.PageOffset += in.PageSize
	}
	truncated := len(rows) >= exportLimit
	if truncated {
		rows = rows[:exportLimit]
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="audit-logs-`+strconv.FormatInt(time.Now().Unix(), 10)+`.csv"`)
	if truncated {
		w.Header().Set("X-Audit-Truncated", "true")
	}
	w.WriteHeader(http.StatusOK)
	if _, err := w.Write([]byte{0xEF, 0xBB, 0xBF}); err != nil {
		return
	}
	writer := csv.NewWriter(w)
	_ = writer.Write(exportHeader)
	for _, item := range rows {
		_ = writer.Write([]string{
			text(item["occurred_at"]),
			text(item["actor_name"]),
			text(item["actor_email"]),
			text(item["category"]),
			text(item["action"]),
			text(item["target_type"]),
			text(item["target_id"]),
			text(item["result"]),
			text(item["source_ip"]),
			text(item["user_agent"]),
			text(item["request_id"]),
			text(item["error_message"]),
			text(item["request_params"]),
		})
	}
	writer.Flush()
}

func decodeItems(data []byte) ([]map[string]any, error) {
	var out struct {
		Items []map[string]any `json:"items"`
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if err := decoder.Decode(&out); err != nil {
		return nil, err
	}
	return out.Items, nil
}

// text 把 jsonb 解出的任意值写成 CSV 单元格；对象与数组按 JSON 原样输出。
func text(value any) string {
	switch v := value.(type) {
	case nil:
		return ""
	case string:
		return v
	case json.Number:
		return v.String()
	case bool:
		return strconv.FormatBool(v)
	default:
		data, err := json.Marshal(v)
		if err != nil {
			return ""
		}
		return string(data)
	}
}
