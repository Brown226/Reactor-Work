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
	ID          string        `json:"id"`
	Name        string        `json:"name"`
	Description string        `json:"description"`
	Tags        []string      `json:"tags"`
	Enabled     bool          `json:"enabled"`
	State       SkillState    `json:"state"`
	Curation    SkillCuration `json:"curation"`
	// Reactor：技能内容（SKILL.md/附件）最近更新时间；与 state.installedAt 比对得出 hasUpdate。
	ContentUpdatedAt *time.Time `json:"contentUpdatedAt,omitempty"`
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
	ID          string       `json:"id"`
	Name        string       `json:"name"`
	Description string       `json:"description"`
	Tags        []string     `json:"tags"`
	Enabled     bool         `json:"enabled"`
	State       ExpertState  `json:"state"`
	Preset      ExpertPreset `json:"preset"`
}
