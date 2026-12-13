package reactorskillmarket

import "time"

type viewer struct {
	UserID string
	Admin  bool
}

type SkillState struct {
	Installed bool       `json:"installed"`
	Enabled   bool       `json:"enabled"`
	Favorited bool       `json:"favorited"`
	Dismissed bool       `json:"dismissed"`
	UsedAt    *time.Time `json:"usedAt"`
	// Reactor：最近一次安装/重装（归位）时刻；桌面端据此与服务端内容更新时间比对 hasUpdate。
	InstalledAt *time.Time `json:"installedAt,omitempty"`
}

// SkillCuration 是管理员策展字段，与 SkillState.Favorited（用户收藏）无关。
type SkillCuration struct {
	SkillID     string     `json:"skillId"`
	Featured    bool       `json:"featured"`
	Weight      int        `json:"weight"`
	AutoInstall bool       `json:"autoInstall"`
	Category    *string    `json:"category"`
	Author      *string    `json:"author"`
	Version     *string    `json:"version"`
	Icon        *string    `json:"icon"`
	UpdatedAt   *time.Time `json:"updatedAt,omitempty"`
}

type SkillItem struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Title 是展示名（name_i18n 的 zh-CN/en-US），缺译文时等于 Name。
	// name 是安装目录/URL 标识，不可本地化；客户端卡片渲染 title。
	Title       string        `json:"title"`
	Description string        `json:"description"`
	Tags        []string      `json:"tags"`
	Enabled     bool          `json:"enabled"`
	State       SkillState    `json:"state"`
	Curation    SkillCuration `json:"curation"`
	// Reactor：技能内容（SKILL.md/附件）最近更新时间；与 state.installedAt 比对得出 hasUpdate。
	ContentUpdatedAt *time.Time `json:"contentUpdatedAt,omitempty"`
	// PackageKind 技能包形态：single（单个 SKILL.md）/ pack（打包技能，含多个子技能）。
	// Reactor 的「套件」语义已并入 pack，市场卡片据此决定是否展示「含 N 项技能」。
	PackageKind string `json:"packageKind"`
	// SubSkillCount 打包技能内含的子技能数量；single 恒为 0（不输出清单，避免列表膨胀）。
	SubSkillCount int `json:"subSkillCount"`
	// 市场卡片统计：安装人数（user_skill_state.installed）与使用次数（resource_usage）。
	Hot  int64 `json:"hot"`
	Uses int64 `json:"uses"`
}

type ExpertState struct {
	Installed bool       `json:"installed"`
	Enabled   bool       `json:"enabled"`
	Favorited bool       `json:"favorited"`
	UsedAt    *time.Time `json:"usedAt"`
}

// ExpertPreset 与 expert 管理 API / agentconfig catalog 使用同一组 snake_case 键。
type ExpertPreset struct {
	ModelID       *string    `json:"model_id"`
	SessionType   *string    `json:"session_type"`
	PolicyMode    *string    `json:"policy_mode"`
	ThinkingLevel *string    `json:"thinking_level"`
	Starters      []string   `json:"starters"`
	Official      bool       `json:"official"`
	Author        *string    `json:"author"`
	Category      *string    `json:"category"`
	PublishedAt   *time.Time `json:"published_at"`
	Published     bool       `json:"published"`
}

type ExpertItem struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Title 同 SkillItem：展示名来自 name_i18n，缺译文时回退 Name。
	Title       string       `json:"title"`
	Description string       `json:"description"`
	Tags        []string     `json:"tags"`
	Enabled     bool         `json:"enabled"`
	State       ExpertState  `json:"state"`
	Preset      ExpertPreset `json:"preset"`
	// Avatar 是专家头像的绝对地址（管理台上传后由公开端点下发）；无头像时为空。
	Avatar string `json:"avatar,omitempty"`
}
