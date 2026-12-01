// Command migrate-legacy 把旧 Reactor 服务端数据迁到 Server-V2。
//
// 用法见 docs/specs/2026-11-30-legacy-reactor-data-migration.md。
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/legacymigrate"
)

func main() {
	os.Exit(run())
}

func run() int {
	var opts legacymigrate.Options
	var only string
	var rollback bool
	flag.StringVar(&opts.LegacyURL, "legacy-url", os.Getenv("LEGACY_DATABASE_URL"), "旧库连接串（或 LEGACY_DATABASE_URL）")
	flag.StringVar(&opts.DatabaseURL, "database-url", os.Getenv("MONKEYAI_DATABASE_URL"), "新库连接串（或 MONKEYAI_DATABASE_URL）")
	flag.StringVar(&opts.LegacySecretKey, "legacy-secret-key", os.Getenv("REACTOR_SECRET_KEY"), "旧服务端 REACTOR_SECRET_KEY，用于解密旧密钥")
	flag.BoolVar(&opts.DryRun, "dry-run", false, "只统计不写库")
	flag.StringVar(&only, "only", "", "只跑指定步骤，逗号分隔：users,groups,models,skills,experts,governance,feedback,releases,audit")
	flag.StringVar(&opts.UpdatesDir, "updates-dir", os.Getenv("REACTOR_UPDATE_FILE_DIR"), "新服务端更新产物目录")
	flag.StringVar(&opts.LegacyUpdateDir, "legacy-updates-dir", os.Getenv("LEGACY_UPDATE_FILE_DIR"), "旧服务端更新产物目录（本地副本）")
	flag.StringVar(&opts.FeedbackDir, "feedback-dir", os.Getenv("LEGACY_FEEDBACK_FILE_DIR"), "旧服务端反馈附件目录（本地副本）")
	flag.BoolVar(&rollback, "rollback", false, "按映射表删除本工具写入的业务行")
	flag.Parse()

	if only != "" {
		for _, step := range strings.Split(only, ",") {
			if step = strings.TrimSpace(step); step != "" {
				opts.Only = append(opts.Only, step)
			}
		}
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	if rollback {
		report, err := legacymigrate.Rollback(ctx, opts)
		if err != nil {
			fmt.Fprintln(os.Stderr, "回滚失败:", err)
			return 1
		}
		fmt.Print(report)
		return 0
	}

	report, err := legacymigrate.Run(ctx, opts)
	if err != nil {
		fmt.Fprintln(os.Stderr, "迁移失败:", err)
		return 1
	}
	fmt.Print(report)
	if report.Skipped() {
		return 2
	}
	return 0
}
