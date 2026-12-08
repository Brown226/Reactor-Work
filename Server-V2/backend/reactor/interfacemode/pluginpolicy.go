package reactorinterfacemode

import (
	"context"
	"net/http"
	"sort"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

// PluginPolicy 是单个插件的可用性策略。
//
// 为什么放在本模块：受众判定（audienceAllowed / viewerFor）已在这里实现，
// 插件策略用的是同一套语义，另起模块会复制一份 scope_kind 解释。
type PluginPolicy struct {
	PluginID string   `json:"pluginId"`
	Kind     string   `json:"kind"`
	Roles    []string `json:"roles"`
	GroupIDs []string `json:"groupIds"`
	UIDs     []string `json:"uids"`
}

type pluginPolicyInput struct {
	PluginID string   `json:"pluginId"`
	Kind     string   `json:"kind"`
	Roles    []string `json:"roles"`
	GroupIDs []string `json:"groupIds"`
	UIDs     []string `json:"uids"`
}

// PluginPolicyView 是管理台读写的整体形状。
type PluginPolicyView struct {
	Policies []PluginPolicy `json:"policies"`
}

func (s *Service) registerPluginPolicy(router chi.Router) {
	router.Get("/plugin-policies", s.listPluginPolicies)
	router.Put("/plugin-policies", s.putPluginPolicies)
}

func (s *Service) listPluginPolicies(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	policies, err := s.loadPluginPolicies(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, PluginPolicyView{Policies: policies})
}

func (s *Service) putPluginPolicies(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	var input PluginPolicyView
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	normalized := make([]PluginPolicy, 0, len(input.Policies))
	seen := make(map[string]struct{}, len(input.Policies))
	for _, item := range input.Policies {
		pluginID := strings.TrimSpace(item.PluginID)
		if pluginID == "" {
			resource.Fail(r.Context(), w, resource.Invalid("插件 id 不能为空"))
			return
		}
		if _, ok := seen[pluginID]; ok {
			resource.Fail(r.Context(), w, resource.Invalid("插件 id 重复："+pluginID))
			return
		}
		seen[pluginID] = struct{}{}
		audience, err := normalizeAudience(item.Kind, item.Roles, item.GroupIDs, item.UIDs)
		if err != nil {
			resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
			return
		}
		// 存在性校验：填错 id 会让受众永远命中不了，比报错更难排查。
		if audience.Kind == scopeGroup {
			ok, err := s.groupsExist(r.Context(), audience.GroupIDs)
			if err != nil {
				resource.Fail(r.Context(), w, err)
				return
			}
			if !ok {
				resource.Fail(r.Context(), w, resource.Invalid("插件授权分组不存在"))
				return
			}
		}
		if audience.Kind == scopeUser {
			ok, err := s.usersExist(r.Context(), audience.UIDs)
			if err != nil {
				resource.Fail(r.Context(), w, err)
				return
			}
			if !ok {
				resource.Fail(r.Context(), w, resource.Invalid("插件授权用户不存在"))
				return
			}
		}
		normalized = append(normalized, PluginPolicy{
			PluginID: pluginID,
			Kind:     audience.Kind,
			Roles:    audience.Roles,
			GroupIDs: audience.GroupIDs,
			UIDs:     audience.UIDs,
		})
	}
	actor := ""
	if user, ok := identity.UserFromContext(r.Context()); ok {
		actor = user.ID
	}
	if err := s.savePluginPolicies(r.Context(), normalized, actor); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	policies, err := s.loadPluginPolicies(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, PluginPolicyView{Policies: policies})
}

func (s *Service) loadPluginPolicies(ctx context.Context) ([]PluginPolicy, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT plugin_id, scope_kind, scope_roles, scope_group_ids, scope_uids
		FROM reactor_plugin_policy
		ORDER BY plugin_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	policies := []PluginPolicy{}
	for rows.Next() {
		var (
			pluginID string
			kind     string
			roles    []string
			groups   []string
			uids     []string
		)
		if err := rows.Scan(&pluginID, &kind, &roles, &groups, &uids); err != nil {
			return nil, err
		}
		policies = append(policies, PluginPolicy{
			PluginID: pluginID,
			Kind:     kind,
			Roles:    nonNilStrings(roles),
			GroupIDs: nonNilStrings(groups),
			UIDs:     nonNilStrings(uids),
		})
	}
	return policies, rows.Err()
}

// savePluginPolicies 全量替换：管理台一次提交整份列表，删掉的行即「恢复默认可用」。
func (s *Service) savePluginPolicies(ctx context.Context, policies []PluginPolicy, actor string) error {
	var updatedBy *string
	if actor = strings.TrimSpace(actor); actor != "" {
		updatedBy = &actor
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `DELETE FROM reactor_plugin_policy`); err != nil {
		return err
	}
	for _, item := range policies {
		if _, err := tx.Exec(ctx, `
			INSERT INTO reactor_plugin_policy
				(plugin_id, scope_kind, scope_roles, scope_group_ids, scope_uids, updated_at, updated_by)
			VALUES ($1, $2, $3, $4, $5, now(), $6)`,
			item.PluginID, item.Kind, item.Roles, item.GroupIDs, item.UIDs, updatedBy); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// BlockedPluginsFor 计算当前用户不可用的插件 id 列表（服务端权威）。
//
// 语义：
//   - 管理员恒可用（返回空列表），避免配置错误把运维锁在门外；
//   - 没有策略行的插件可用（保持存量行为）；
//   - 有策略行且未命中受众 → 进不可用列表，客户端据此强制停用。
//
// 返回的是「不可用」而不是「可用」：新增插件默认可用，不需要每次上架都同步策略。
func (s *Service) BlockedPluginsFor(ctx context.Context, user identity.User) ([]string, error) {
	policies, err := s.loadPluginPolicies(ctx)
	if err != nil {
		return nil, err
	}
	if len(policies) == 0 {
		return []string{}, nil
	}
	viewer, err := s.viewerFor(ctx, user)
	if err != nil {
		return nil, err
	}
	if strings.EqualFold(viewer.Role, RoleAdmin) {
		return []string{}, nil
	}
	blocked := []string{}
	for _, policy := range policies {
		if !audienceAllowed(policy.Kind, policy.Roles, policy.GroupIDs, policy.UIDs, viewer) {
			blocked = append(blocked, policy.PluginID)
		}
	}
	sort.Strings(blocked)
	return blocked, nil
}
