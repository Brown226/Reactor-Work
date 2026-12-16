// Package legacymigrate 把旧 Reactor 服务端（server/，TypeScript）的业务数据
// 迁到 Server-V2。
//
// 边界：
//   - 只读旧库，写新库；旧库不动，回滚只需切回旧服务端。
//   - 旧主键（SERIAL/text）与新主键（UUID）之间用 uuidv5 稳定映射，重复执行只
//     upsert，不新建账号、不重复上传包。
//   - 旧密钥（AES-GCM，iv:tag:ct）只在内存解密，随即用新服务端信封重新加密。
//
// 设计见 docs/specs/2026-11-30-legacy-reactor-data-migration.md。
package legacymigrate

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/secret"
)

// 步骤名；--only 用它选择。
// Reactor：技能/专家/标准库由部署包 resources 资源清单统一加载，不再从旧库迁移；
// 旧的 skills/experts 步骤实现保留在包内但不再注册到默认步骤。
const (
	StepUsers      = "users"
	StepGroups     = "groups"
	StepModels     = "models"
	StepSkills     = "skills"  // 仅保留给历史实现引用，不进入默认迁移步骤
	StepExperts    = "experts" // 同上
	StepGovernance = "governance"
	StepFeedback   = "feedback"
	StepReleases   = "releases"
	StepAudit      = "audit"
)

var allSteps = []string{StepGroups, StepUsers, StepModels, StepGovernance, StepFeedback, StepReleases, StepAudit}

// Options 是迁移运行参数。
type Options struct {
	LegacyURL   string // 旧库连接串
	DatabaseURL string // 新库连接串
	// LegacySecretKey 是旧服务端 REACTOR_SECRET_KEY（32 字节 hex 或 base64），
	// 仅用于解密旧 secrets.field_values。
	LegacySecretKey string
	DryRun          bool
	Only            []string
	// UpdatesDir 是新服务端的 REACTOR_UPDATE_FILE_DIR；为空则不复制安装包。
	UpdatesDir string
	// FeedbackDir 是旧服务端反馈附件目录的本地副本；为空则跳过附件字节。
	FeedbackDir string
	// LegacyUpdateDir 是旧服务端更新产物目录的本地副本。
	LegacyUpdateDir string
	Out             io.Writer
}

// Report 汇总每步结果。
type Report struct {
	Steps []StepResult
}

// StepResult 是单步统计。
type StepResult struct {
	Name     string
	Migrated int
	Skipped  int
	Updated  int
	Notes    []string
}

// Skipped 表示存在被跳过的记录（退出码 2）。
func (r Report) Skipped() bool {
	for _, s := range r.Steps {
		if s.Skipped > 0 {
			return true
		}
	}
	return false
}

func (r Report) String() string {
	var b strings.Builder
	for _, s := range r.Steps {
		fmt.Fprintf(&b, "%-10s 新增 %-6d 更新 %-6d 跳过 %-4d\n", s.Name, s.Migrated, s.Updated, s.Skipped)
		notes := s.Notes
		if len(notes) > 20 {
			notes = notes[:20]
		}
		for _, n := range notes {
			fmt.Fprintf(&b, "            - %s\n", n)
		}
	}
	return b.String()
}

// Runner 持有两个连接池与共享依赖。
type Runner struct {
	legacy *pgxpool.Pool
	target *pgxpool.Pool
	store  *resource.S3
	opts   Options
	// adminID 是目标库里用于 created_by / granted_by 的管理员 UUID。
	adminID string
	// userIDs 是旧 uid → 新 UUID 的映射，供后续步骤使用。
	userIDs map[string]string
	// groupIDs 是旧部门 id → 新分组 UUID。
	groupIDs map[int]string
	// skillIDs 是旧技能 name → 新技能 UUID。
	skillIDs map[string]string
	// legacyKey 是旧服务端 REACTOR_SECRET_KEY，仅用于解开旧 secrets 密文。
	legacyKey []byte
}

// Run 执行迁移。
func Run(ctx context.Context, opts Options) (Report, error) {
	if opts.Out == nil {
		opts.Out = os.Stdout
	}
	if opts.LegacyURL == "" || opts.DatabaseURL == "" {
		return Report{}, errors.New("--legacy-url 与 --database-url 必填")
	}
	// 目标库的加密密钥来自环境，与后端进程一致；旧密钥只用于解密旧密文，
	// 两把密钥必须分开持有，不能用同一份全局配置互相覆盖。
	if err := secret.ConfigureFromEnv(); err != nil {
		return Report{}, fmt.Errorf("解析 MONKEYAI_SECRET_KEY: %w", err)
	}
	legacyKey, err := decodeLegacyKey(opts.LegacySecretKey)
	if err != nil {
		return Report{}, err
	}
	legacy, err := pgxpool.New(ctx, opts.LegacyURL)
	if err != nil {
		return Report{}, fmt.Errorf("连接旧库: %w", err)
	}
	defer legacy.Close()
	target, err := pgxpool.New(ctx, opts.DatabaseURL)
	if err != nil {
		return Report{}, fmt.Errorf("连接新库: %w", err)
	}
	defer target.Close()

	store, err := resource.NewS3(ctx)
	if err != nil {
		return Report{}, fmt.Errorf("初始化对象存储: %w", err)
	}
	if err := store.Init(ctx); err != nil {
		return Report{}, fmt.Errorf("检查对象存储 Bucket: %w", err)
	}

	r := &Runner{legacy: legacy, target: target, store: store, opts: opts, legacyKey: legacyKey,
		userIDs: map[string]string{}, groupIDs: map[int]string{}, skillIDs: map[string]string{}}
	if err := r.loadMappings(ctx); err != nil {
		return Report{}, err
	}
	if err := r.resolveAdmin(ctx); err != nil {
		return Report{}, err
	}

	steps := opts.Only
	if len(steps) == 0 {
		steps = allSteps
	}
	steps, err = validateSteps(steps)
	if err != nil {
		return Report{}, err
	}
	var report Report
	for _, step := range steps {
		result, err := r.runStep(ctx, step)
		if err != nil {
			return report, fmt.Errorf("步骤 %s: %w", step, err)
		}
		report.Steps = append(report.Steps, result)
	}
	return report, nil
}

func validateSteps(steps []string) ([]string, error) {
	valid := map[string]bool{}
	for _, s := range allSteps {
		valid[s] = true
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(steps))
	for _, s := range steps {
		s = strings.TrimSpace(s)
		if s == "" || seen[s] {
			continue
		}
		if !valid[s] {
			keys := make([]string, 0, len(valid))
			for k := range valid {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			return nil, fmt.Errorf("未知步骤 %q（可用: %s）", s, strings.Join(keys, ","))
		}
		seen[s] = true
		out = append(out, s)
	}
	return out, nil
}

func (r *Runner) runStep(ctx context.Context, step string) (StepResult, error) {
	switch step {
	case StepGroups:
		return r.migrateGroups(ctx)
	case StepUsers:
		return r.migrateUsers(ctx)
	case StepModels:
		return r.migrateModels(ctx)
	case StepGovernance:
		return r.migrateGovernance(ctx)
	case StepFeedback:
		return r.migrateFeedback(ctx)
	case StepReleases:
		return r.migrateReleases(ctx)
	case StepAudit:
		return r.migrateAudit(ctx)
	}
	return StepResult{}, fmt.Errorf("未实现步骤 %s", step)
}

// loadMappings 读取已迁移的映射，保证分步执行时后续步骤能解析引用。
func (r *Runner) loadMappings(ctx context.Context) error {
	rows, err := r.target.Query(ctx, `SELECT legacy_uid, user_id::text FROM reactor_legacy_users`)
	if err != nil {
		return fmt.Errorf("读取用户映射: %w", err)
	}
	for rows.Next() {
		var uid, id string
		if err := rows.Scan(&uid, &id); err != nil {
			rows.Close()
			return err
		}
		r.userIDs[uid] = id
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	rows, err = r.target.Query(ctx, `SELECT legacy_dept_id, group_id::text FROM reactor_legacy_groups`)
	if err != nil {
		return fmt.Errorf("读取分组映射: %w", err)
	}
	for rows.Next() {
		var dept int
		var id string
		if err := rows.Scan(&dept, &id); err != nil {
			rows.Close()
			return err
		}
		r.groupIDs[dept] = id
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	rows, err = r.target.Query(ctx, `SELECT legacy_name, skill_id::text FROM reactor_legacy_skills`)
	if err != nil {
		return fmt.Errorf("读取技能映射: %w", err)
	}
	for rows.Next() {
		var name, id string
		if err := rows.Scan(&name, &id); err != nil {
			rows.Close()
			return err
		}
		r.skillIDs[name] = id
	}
	rows.Close()
	return rows.Err()
}

// resolveAdmin 选出目标库中用作 created_by/granted_by 的管理员。
// 优先旧库的 platform_admin 映射，其次任意 admin。
func (r *Runner) resolveAdmin(ctx context.Context) error {
	if id, ok := r.userIDs["admin"]; ok {
		r.adminID = id
		return nil
	}
	err := r.target.QueryRow(ctx, `SELECT id::text FROM users WHERE role='admin' AND deleted_at IS NULL ORDER BY created_at LIMIT 1`).Scan(&r.adminID)
	if errors.Is(err, pgx.ErrNoRows) {
		return errors.New("新库没有管理员账号，请先启动一次后端创建初始管理员")
	}
	return err
}

// exec 在非空跑模式下执行写操作。
func (r *Runner) exec(ctx context.Context, sql string, args ...any) error {
	if r.opts.DryRun {
		return nil
	}
	_, err := r.target.Exec(ctx, sql, args...)
	return err
}

// upsert 执行一条 upsert，并返回是真实插入（true）还是命中已有行（false）。
//
// PostgreSQL 里 `xmax = 0` 表示该行由本次 INSERT 写入；命中 ON CONFLICT
// DO UPDATE 时 xmax 非零。用它区分「新增/更新」，避免报告把重跑算成新增。
// ON CONFLICT DO NOTHING 命中时整行不返回，此时按「已存在」处理。
func (r *Runner) upsert(ctx context.Context, sql string, args ...any) (bool, error) {
	if r.opts.DryRun {
		return true, nil
	}
	var inserted bool
	err := r.target.QueryRow(ctx, sql+" RETURNING (xmax = 0)", args...).Scan(&inserted)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return inserted, err
}

// countUpsert 把一次 upsert 结果累加进步骤统计。
func countUpsert(result *StepResult, inserted bool) {
	if inserted {
		result.Migrated++
	} else {
		result.Updated++
	}
}

// queryLegacy 在旧库上查询并逐行回调。
func (r *Runner) queryLegacy(ctx context.Context, sql string, args []any, scan func(pgx.Rows) error) error {
	rows, err := r.legacy.Query(ctx, sql, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		if err := scan(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}

// openPool 建立连接池，供回滚路径复用。
func openPool(ctx context.Context, url string) (*pgxpool.Pool, error) {
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		return nil, fmt.Errorf("连接数据库: %w", err)
	}
	return pool, nil
}
