package reactorskillmarket

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

// 资源安装分析。
//
// 定位：告诉管理员「哪个资源下载多」，供推广/下架决策。与
// `/statistics/session-reporting/resources` 的区别是那个按「用户 × 资源」给明细，
// 且依赖客户端会话上报（当前客户端零上报，必然为空）；这里只聚合
// user_skill_state / user_expert_state，数据由市场页安装/收藏/启停真实写入。
//
// 契约见 docs/specs/resource-analysis-tab.md。
//
// 两部分数据源：
//   - 安装侧：user_skill_state / user_expert_state，由市场页安装/收藏/启停真实写入；
//   - 使用侧：resource_usage，由审计通道的 skill_use / expert_use 事件回流
//     （见 reactor/desktopaudit.recordResourceUsage）。
//
// 为什么使用侧不用 user_skill_state.used_at：客户端从不调用
// `POST /skills/{id}/use`，那一列恒为 NULL。

// resourceUsage 是单个资源的安装 + 使用聚合。
type resourceUsage struct {
	Kind   string `json:"kind"`
	ID     string `json:"id"`
	Name   string `json:"name"`
	// 管理端列表展示的是 name_i18n 里的显示名（如「AutoCAD 图纸绘制」），
	// 分析页必须用同一口径，否则只有英文 slug。
	NameI18n       map[string]string `json:"name_i18n,omitempty"`
	Enabled        bool              `json:"enabled"`
	InstalledUsers int64             `json:"installed_users"`
	EnabledUsers    int64      `json:"enabled_users"`
	FavoritedUsers  int64      `json:"favorited_users"`
	LastInstalledAt *time.Time `json:"last_installed_at"`
	// 使用侧：来自 resource_usage。无人使用时为 0 / null。
	UsedUsers  int64      `json:"used_users"`
	Calls      int64      `json:"calls"`
	LastUsedAt *time.Time `json:"last_used_at"`
	// 可见人数：授权展开到具体用户后的去重计数；0 表示上架但没人能用。
	VisibleUsers int64 `json:"visible_users"`
}

type resourceUsageResponse struct {
	Items []resourceUsage `json:"items"`
}

// usageKinds 是允许的资源类型。连接器没有用户态表（无 user_connector_state），
// 本机诊断没有「安装」概念，不走这个接口（连接器分析另见 connectorUsage）。
var usageKinds = map[string]struct{}{
	"skill":  {},
	"expert": {},
}

// adminMarketUsage 返回每个资源的安装/启用/收藏用户数与使用统计，按安装用户数降序。
//
// 口径说明：
//   - 只排除已删除资源（deleted_at IS NULL），**不限 enabled**——下架的资源也要能看历史数据，
//     否则管理员下架后就看不到它当初有多受欢迎。
//   - 不分页：资源总数是管理面量级（当前 28 技能 / 2 专家），一次返回足够。
func (s *Service) adminMarketUsage(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	kind := strings.TrimSpace(r.URL.Query().Get("kind"))
	if kind == "" {
		kind = "skill"
	}
	if _, ok := usageKinds[kind]; !ok {
		resource.Fail(r.Context(), w, resource.Invalid("kind 只能是 skill 或 expert"))
		return
	}
	items, err := s.listResourceUsage(r.Context(), kind)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, resourceUsageResponse{Items: items})
}

// listResourceUsage 聚合单类资源的安装侧与使用侧指标。
//
// 两类资源的用户态表结构**不同**：
//   - user_skill_state 有 installed_at（migration 000096 加的，用于桌面端算 hasUpdate）
//   - user_expert_state 没有 installed_at（只有 updated_at）
//
// 因此 last_installed_at 只对技能有意义；专家返回 NULL，绝不用 updated_at 冒充
// 安装时刻——那会让「最近安装」列显示一个与安装无关的时间。
//
// 安装侧与使用侧**分开聚合再 LEFT JOIN**：两者粒度不同（前者每用户一行状态，
// 后者每次使用一行事实），直接 JOIN 会笛卡尔积、把安装人数放大成「安装人数 × 使用次数」。
func (s *Service) listResourceUsage(ctx context.Context, kind string) ([]resourceUsage, error) {
	resourceTable, stateTable, stateKey := "skills", "user_skill_state", "skill_id"
	// 专家没有 installed_at 列，用 NULL 占位保持返回形状一致。
	lastInstalledExpr := "max(st.installed_at)"
	if kind == "expert" {
		resourceTable, stateTable, stateKey = "experts", "user_expert_state", "expert_id"
		lastInstalledExpr = "NULL::timestamptz"
	}
	// 表名与列名来自上方白名单常量，不是用户输入，无注入面。
	// resource_usage 按 resource_name 关联：审计事件里只有名字（资源可能已删除）。
	// 打包技能：审计里报的是包内子技能名，这里用 package_contents 反查父资源，
	// 精确同名资源优先，避免把子技能的使用漏掉或算错资源。
	// 可见人数：把 grants 展开到具体用户（分组授权含子分组），
	// 用来区分「已上架」和「真的有人能用」——两者在管理台经常被混为一谈。
	query := `
		WITH RECURSIVE group_tree AS (
			SELECT g.id, g.id AS root
			FROM groups g
			WHERE g.deleted_at IS NULL
			UNION ALL
			SELECT c.id, t.root
			FROM groups c
			JOIN group_tree t ON c.parent_id = t.id
			WHERE c.deleted_at IS NULL
		), visible AS (
			SELECT rag.resource_id, count(DISTINCT u.id) AS visible_users
			FROM resource_access_grants rag
			JOIN users u ON u.deleted_at IS NULL AND (
				rag.all_users
				OR (rag.user_id IS NOT NULL AND u.id = rag.user_id)
				OR (rag.role IS NOT NULL AND u.role = rag.role)
				OR (rag.group_id IS NOT NULL AND EXISTS (
					SELECT 1
					FROM group_tree t
					JOIN group_users gu ON gu.group_id = t.id
					WHERE t.root = rag.group_id
					  AND gu.user_id = u.id
					  AND gu.removed_at IS NULL
				))
			)
			WHERE rag.resource_type = $2
			GROUP BY rag.resource_id
		), install AS (
			SELECT st.` + stateKey + ` AS resource_id,
				count(*) FILTER (WHERE st.installed) AS installed_users,
				count(*) FILTER (WHERE st.installed AND st.enabled) AS enabled_users,
				count(*) FILTER (WHERE st.favorited) AS favorited_users,
				` + lastInstalledExpr + ` AS last_installed_at
			FROM ` + stateTable + ` st
			GROUP BY st.` + stateKey + `
		), usage AS (
			SELECT mapped.resource_name,
				count(DISTINCT mapped.user_id) AS used_users,
				count(*) AS calls,
				max(mapped.used_at) AS last_used_at
			FROM (
				SELECT COALESCE(direct.name, pack_parent.name, ru.resource_name) AS resource_name,
					ru.user_id, ru.used_at
				FROM resource_usage ru
				LEFT JOIN LATERAL (
					SELECT s.name FROM skills s
					WHERE s.name = ru.resource_name AND s.deleted_at IS NULL
					LIMIT 1
				) direct ON true
				LEFT JOIN LATERAL (
					SELECT parent.name
					FROM skills parent
					WHERE parent.package_kind = 'pack'
					  AND parent.deleted_at IS NULL
					  AND EXISTS (
						SELECT 1
						FROM jsonb_array_elements(parent.package_contents -> 'skills') item
						WHERE item ->> 'name' = ru.resource_name
					  )
					LIMIT 1
				) pack_parent ON true
				WHERE ru.kind = $1
				  -- 只认服务端下发的资源：审计里只有名字，本机/插件技能一旦重名
				  -- 会把它们的使用算到同名服务端资源头上。专家全部来自服务端，
				  -- resource_source 为 NULL，不参与这条过滤。
				  AND (ru.kind <> 'skill' OR ru.resource_source = 'remote')
			) mapped
			GROUP BY mapped.resource_name
		)
		SELECT r.id::text, r.name, r.name_i18n, r.enabled,
			COALESCE(i.installed_users, 0), COALESCE(i.enabled_users, 0),
			COALESCE(i.favorited_users, 0), i.last_installed_at,
			COALESCE(u.used_users, 0), COALESCE(u.calls, 0), u.last_used_at,
			COALESCE(v.visible_users, 0)
		FROM ` + resourceTable + ` r
		LEFT JOIN install i ON i.resource_id = r.id
		LEFT JOIN usage u ON u.resource_name = r.name
		LEFT JOIN visible v ON v.resource_id = r.id
		WHERE r.deleted_at IS NULL
		ORDER BY COALESCE(i.installed_users, 0) DESC, lower(r.name) ASC, r.name ASC, r.id ASC`
	rows, err := s.pool.Query(ctx, query, kind, kind)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []resourceUsage{}
	for rows.Next() {
		var item resourceUsage
		item.Kind = kind
		if err := rows.Scan(&item.ID, &item.Name, &item.NameI18n, &item.Enabled,
			&item.InstalledUsers,
			&item.EnabledUsers, &item.FavoritedUsers, &item.LastInstalledAt,
			&item.UsedUsers, &item.Calls, &item.LastUsedAt, &item.VisibleUsers); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}
