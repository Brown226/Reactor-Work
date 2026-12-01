package legacymigrate

import (
	"context"
	"fmt"
	"strings"
)

// Rollback 按映射表删除本工具写入的业务行。
//
// 顺序很重要：先删引用方（专家技能、资源授权、反馈子表），再删被引用方；
// 映射表本身最后清空。初始管理员与新建数据不在映射表里，不会被删。
func Rollback(ctx context.Context, opts Options) (string, error) {
	if opts.DatabaseURL == "" {
		return "", fmt.Errorf("--database-url 必填")
	}
	target, err := openPool(ctx, opts.DatabaseURL)
	if err != nil {
		return "", err
	}
	defer target.Close()

	steps := []struct {
		name string
		sql  string
	}{
		{"专家技能绑定", `DELETE FROM expert_skills WHERE expert_id IN (SELECT expert_id FROM reactor_legacy_experts)`},
		{"专家预设", `DELETE FROM expert_preset WHERE expert_id IN (SELECT expert_id FROM reactor_legacy_experts)`},
		{"专家授权", `DELETE FROM resource_access_grants WHERE resource_type='expert' AND resource_id IN (SELECT expert_id FROM reactor_legacy_experts)`},
		{"专家", `DELETE FROM experts WHERE id IN (SELECT expert_id FROM reactor_legacy_experts)`},
		{"技能标签", `DELETE FROM resource_tags WHERE resource_type='skill' AND resource_id IN (SELECT skill_id FROM reactor_legacy_skills)`},
		{"技能授权", `DELETE FROM resource_access_grants WHERE resource_type='skill' AND resource_id IN (SELECT skill_id FROM reactor_legacy_skills)`},
		{"技能", `DELETE FROM skills WHERE id IN (SELECT skill_id FROM reactor_legacy_skills)`},
		{"模型授权", `DELETE FROM resource_access_grants WHERE resource_type='model' AND resource_id IN (SELECT model_id FROM reactor_legacy_models)`},
		{"模型", `DELETE FROM models WHERE id IN (SELECT model_id FROM reactor_legacy_models)`},
		{"供应商", `DELETE FROM model_providers WHERE id IN (SELECT provider_id FROM reactor_legacy_providers)`},
		{"反馈事件", `DELETE FROM feedback_events WHERE feedback_id IN (SELECT feedback_id FROM reactor_legacy_feedbacks)`},
		{"反馈评论", `DELETE FROM feedback_compat_messages WHERE feedback_id IN (SELECT feedback_id FROM reactor_legacy_feedbacks)`},
		{"反馈附件", `DELETE FROM feedback_attachments WHERE feedback_id IN (SELECT feedback_id FROM reactor_legacy_feedbacks)`},
		{"反馈工单", `DELETE FROM feedbacks WHERE id IN (SELECT feedback_id FROM reactor_legacy_feedbacks)`},
		{"分组成员", `DELETE FROM group_users WHERE group_id IN (SELECT group_id FROM reactor_legacy_groups)`},
		{"分组", `DELETE FROM groups WHERE id IN (SELECT group_id FROM reactor_legacy_groups)`},
		{"改密标记", `DELETE FROM user_password_change_state WHERE user_id IN (SELECT user_id FROM reactor_legacy_users)`},
		{"用户", `DELETE FROM users WHERE id IN (SELECT user_id FROM reactor_legacy_users)`},
		{"用户映射", `DELETE FROM reactor_legacy_users`},
		{"分组映射", `DELETE FROM reactor_legacy_groups`},
		{"供应商映射", `DELETE FROM reactor_legacy_providers`},
		{"模型映射", `DELETE FROM reactor_legacy_models`},
		{"技能映射", `DELETE FROM reactor_legacy_skills`},
		{"专家映射", `DELETE FROM reactor_legacy_experts`},
		{"反馈映射", `DELETE FROM reactor_legacy_feedbacks`},
	}
	var b strings.Builder
	b.WriteString("回滚结果：\n")
	for _, step := range steps {
		if opts.DryRun {
			fmt.Fprintf(&b, "  %-12s（空跑，未执行）\n", step.name)
			continue
		}
		tag, err := target.Exec(ctx, step.sql)
		if err != nil {
			return b.String(), fmt.Errorf("%s: %w", step.name, err)
		}
		fmt.Fprintf(&b, "  %-12s 删除 %d 行\n", step.name, tag.RowsAffected())
	}
	// 归档表与审计历史默认保留：它们只用于追溯，删除无业务收益。
	b.WriteString("说明：归档表（reactor_legacy_usage_ledger / reactor_legacy_client_login）与 desktop_audit_event 保留。\n")
	return b.String(), nil
}
