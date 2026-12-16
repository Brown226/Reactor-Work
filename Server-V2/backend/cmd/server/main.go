package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/app"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/config"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/member"
	reactoranalytics "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/analytics"
	reactordesktoppaudit "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/desktopaudit"
	reactordesktoppolicy "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/desktoppolicy"
	reactorfeedbackthread "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/feedbackthread"
	reactorgatewaycompat "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/gatewaycompat"
	reactorinterfacemode "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/interfacemode"
	reactorkbcollab "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/kbcollab"
	reactorlicense "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/license"
	reactormember "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/member"
	reactornotice "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/notice"
	reactorplatformops "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/platformops"
	reactorpluginmarket "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/pluginmarket"
	reactorquotaalert "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/quotaalert"
	reactorresourcepack "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/resourcepack"
	reactorrolepermissions "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/rolepermissions"
	reactorskillmarket "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/skillmarket"
	reactorstandards "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/standards"
	reactorterminology "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/terminology"
	reactorupdates "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/updates"
	reactorusagesummary "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/usagesummary"
	reactorwebcompat "github.com/chaitin/MonkeyCode/monkeyai/backend/reactor/webcompat"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/server"
	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	os.Exit(mainCode())
}

func mainCode() int {
	if len(os.Args) > 1 && os.Args[1] == "reset" {
		if err := server.Reset(context.Background(), os.Args[2:], os.Stdin, os.Stdout); err != nil {
			_, _ = fmt.Fprintln(os.Stderr, err)
			return 1
		}
		return 0
	}
	level, err := config.ParseLogLevel(os.Args[1:])
	if errors.Is(err, flag.ErrHelp) {
		config.PrintUsage(os.Stdout)
		return 0
	}
	if err != nil {
		if _, err := os.Stderr.WriteString("启动参数无效，请使用 --help 查看用法\n"); err != nil {
			slog.Error("写入输出失败", "module", "main", "operation", "mainCode", "error", err)
		}
		return 2
	}
	logger := logging.New(os.Stdout, level)
	slog.SetDefault(logger)
	if err := run(logger); err != nil {
		logger.Error("服务退出失败", "error", err)
		return 1
	}
	return 0
}

func run(logger *slog.Logger) error {
	cfg, err := config.Load(os.Args[1:])
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	// Reactor：开源入口默认使用 EmptyUserWriter，空库无法创建管理员/成员。
	// 这里注入本地 SQL 实现，保留 member.UserWriter / GroupWriter 接口边界。
	factory := app.MemberWriters(func(pool *pgxpool.Pool) (member.UserWriter, member.GroupWriter, error) {
		return reactormember.NewWriters(pool)
	})
	// Reactor 治理模块只挂在 control：proxy 只处理模型/隧道类执行流量。
	var registrars []app.AdminRegistrar
	if cfg.Role != config.RoleProxy {
		interfaceMode := reactorinterfacemode.New()
		registrars = append(registrars,
			// 能力位来源必须排在前面：licenseReader 取第一个实现 license.Reader
			// 的 registrar，本模块提供自建部署的默认能力（品牌自定义/宿主机安装）。
			reactorlicense.New(),
			reactorstandards.New(),
			reactorterminology.New(),
			interfaceMode,
			reactordesktoppolicy.New().WithInterfaceMode(interfaceMode),
			reactordesktoppaudit.New(),
			reactorupdates.New(),
			reactornotice.New(),
			reactorresourcepack.New(),
			reactorskillmarket.New(),
			// 服务端托管插件市场：内网部署下客户端官方 CDN 不可达，由本模块
			// 提供 marketplace.json 与插件 ZIP 下载（见 REACTOR-PATCHES #47）。
			reactorpluginmarket.New(),
			reactorfeedbackthread.New(),
			reactorquotaalert.New(),
			reactorgatewaycompat.New(),
			reactorrolepermissions.New(),
			reactorplatformops.New(),
			reactorkbcollab.New(),
			reactoranalytics.New(),
			reactorusagesummary.New(),
			reactorwebcompat.New().WithWebAccess(interfaceMode),
		)
	}
	application, err := app.NewWithMembers(ctx, cfg, logger, factory, registrars...)
	if err != nil {
		return err
	}
	logger.Info("服务启动", "addr", cfg.Addr, "pprof_addr", cfg.PprofAddr)
	if err := application.Run(ctx); err != nil {
		return err
	}
	logger.Info("服务已停止")
	return nil
}
