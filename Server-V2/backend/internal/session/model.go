package session

import (
	"context"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/session/sqlc"
)

// resolveModelLabel 把客户端上报的模型标识解析成 models.id，并保留原始标识。
//
// 为什么需要它：客户端只知道模型标识串（如 deepseek-v4.1-flash），而 sessions /
// session_turns / model_calls 的 model_id 都是 models.id 的 UUID。之前服务端只
// 接受 UUID，客户端为了不被拒干脆不上报，结果会话与轮次的模型维度全空、报表里
// 看不到用的是哪个模型。现在服务端做一次解析：
//
//   - 已经是对得上的 UUID：原样使用；
//   - 能按 models.model_id 或展示名解析：写入解析到的 UUID，原始串进 model_name；
//   - 解析不到（例如客户端自带的私有模型）：model_id 留空，但 model_name 保留，
//     不因为解析失败丢掉整条上报。
func resolveModelLabel(ctx context.Context, q *sqlc.Queries, modelID, modelName *string) (*string, *string) {
	if modelID != nil && validUUID(*modelID) {
		if name := trimString(modelName); name != nil {
			return modelID, name
		}
		return modelID, nil
	}
	name := trimString(modelName)
	if name == nil {
		name = trimString(modelID)
	}
	if name == nil {
		return nil, nil
	}
	resolved, err := q.ResolveModelLabel(ctx, *name)
	if err != nil || strings.TrimSpace(resolved) == "" {
		return nil, name
	}
	return &resolved, name
}

func trimString(value *string) *string {
	if value == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*value)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}
