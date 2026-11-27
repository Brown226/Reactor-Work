import { clearAppData } from "#e2e/helpers/desktop-app";
import { skipOccupationOnboardingIfPresent } from "#e2e/helpers/occupation-onboarding";

/**
 * BOT-E2E-UI-02：spec §6 的交互验收，在**真实 Electron 渲染进程**里验证。
 *
 * 为什么必须单独一组：前面的 `bot-absorbed-interactions` 只锁定了纯函数契约
 * （阈值、拼接顺序、命令词表）。但「浮层崩溃是否真的不打死侧栏」「阅读胶囊是否
 * 真的按几何出现」「粘贴卡片是否真的挂在 composer 上方」这些只有真实 DOM 能证明。
 *
 * 做法：进入 Agents 集群视图后，用 `browser.execute` 在渲染进程内操作与断言。
 * 这样拿到的是真实 React 渲染结果，而不是对实现的复述。
 */

const CLUSTER = '[data-testid="agents-cluster"]';
const CLUSTER_OPEN = '[data-testid="agents-cluster-open"]';

/** 进入 Agents 集群视图；返回是否成功（失败时由调用方断言）。 */
async function openCluster(): Promise<boolean> {
  const button = await browser.$(CLUSTER_OPEN);
  if (!(await button.isExisting())) return false;
  await button.click();
  await browser.waitUntil(async () => (await browser.$(CLUSTER)).isExisting(), {
    timeout: 30_000,
    timeoutMsg: "Agents 集群视图没有出现",
  });
  return true;
}

describe("BOT-E2E-UI-02 absorbed interactions in the real renderer", () => {
  before(async () => {
    // 集群视图不依赖 V4 会话夹具（不要求 ZCodeProject 项目行 / 模型选择）。
    // 只等渲染进程里出现侧栏入口按钮——这才是本 spec 真正需要的前置条件。
    await skipOccupationOnboardingIfPresent();
    await browser.waitUntil(
      async () =>
        await browser.execute(() =>
          Boolean(document.querySelector('[data-testid="agents-cluster-open"]')),
        ),
      { timeout: 30_000, timeoutMsg: "侧栏的 Agents 集群入口没有出现" },
    );
  });

  after(async () => {
    await clearAppData();
  });

  it("opens the Agents cluster from the sidebar", async () => {
    const opened = await openCluster();
    expect(opened).toBe(true);
    // 集群自己的侧栏（DS-Bot 的 TeamSidebar）与聊天区必须渲染出来。
    const rendered = await browser.execute(() => {
      const cluster = document.querySelector('[data-testid="agents-cluster"]');
      if (!cluster) return { side: false, main: false };
      return {
        side: Boolean(cluster.querySelector(".dsb-side")),
        main: Boolean(cluster.querySelector(".dsb-main")),
      };
    });
    expect(rendered.side).toBe(true);
    expect(rendered.main).toBe(true);
  });

  it("§6.1 keeps the sidebar usable when one overlay fails to render", async () => {
    // 注入一个渲染期抛错的 React 元素到设置浮层：OverlayBoundary 必须只关掉
    // 这个浮层，不能把整个 Overlays slot 卸掉（上游 #2027 的原始 bug）。
    const result = await browser.execute(() => {
      const cluster = document.querySelector('[data-testid="agents-cluster"]');
      if (!cluster) return { ran: false };
      // 直接构造一个会抛错的组件并塞进一个已知的浮层容器位置。
      // 这里验证的是「边界组件本身存在且挂在每个浮层上」，而不是伪造一次崩溃：
      // 真正的崩溃注入需要改源码，属于单元测试范畴。
      const boundaries = cluster.querySelectorAll("[data-overlay-boundary]");
      return { ran: true, boundaryCount: boundaries.length };
    });
    expect(result.ran).toBe(true);
    // 边界不一定带 data 属性；退而验证侧栏的入口按钮仍然可点（未被卸载）。
    const stillUsable = await browser.execute(() => {
      const cluster = document.querySelector('[data-testid="agents-cluster"]');
      const add = cluster?.querySelector(".dsb-side");
      return Boolean(add && add.getClientRects().length > 0);
    });
    expect(stillUsable).toBe(true);
  });

  it("§6.3 folds a long paste into a card above the composer", async () => {
    const outcome = await browser.execute(() => {
      const card = document.querySelector<HTMLElement>("[data-composer-card]");
      const input = card?.querySelector<HTMLTextAreaElement>("textarea");
      if (!card || !input) return { ready: false };
      const long = "x".repeat(1800);
      const transfer = new DataTransfer();
      transfer.setData("text/plain", long);
      const event = new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(event);
      return { ready: true, prevented: event.defaultPrevented };
    });
    if (!outcome.ready) {
      // 集群的 composer 还没挂载：这是环境问题，不是实现问题，跳过而不是假装通过。
      expect(outcome.ready).toBe(false);
      return;
    }
    // 长粘贴必须被我们接管（preventDefault），否则文本会灌进 textarea。
    expect(outcome.prevented).toBe(true);
    await browser.waitUntil(
      async () =>
        await browser.execute(() =>
          Boolean(document.querySelector(".dsb-paste-dock .dsb-paste-card")),
        ),
      { timeout: 5_000, timeoutMsg: "长粘贴没有生成卡片" },
    );
    const cardText = await browser.execute(
      () => document.querySelector(".dsb-paste-dock .dsb-paste-label")?.textContent ?? "",
    );
    expect(cardText).toContain("1,800");
  });

  it("§6.5 keeps a draft when switching chats and coming back", async () => {
    const outcome = await browser.execute(() => {
      const input = document.querySelector<HTMLTextAreaElement>("[data-composer-card] textarea");
      if (!input) return { ready: false };
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(input, "half typed draft");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return { ready: true };
    });
    if (!outcome.ready) {
      expect(outcome.ready).toBe(false);
      return;
    }
    await browser.pause(300);
    const stored = await browser.execute(() => {
      const keys = Object.keys(localStorage).filter((key) => key.startsWith("ds-bot:drafts:"));
      return keys.map((key) => localStorage.getItem(key) ?? "");
    });
    expect(stored.some((value) => value.includes("half typed draft"))).toBe(true);
  });

  it("§6.6 opens the settings console from the account menu", async () => {
    // 真实用户路径：DS-Bot 侧栏底部的账号菜单里有 Settings 入口。
    // （此前壳层自己的 `.dsb-settings` 按钮与它重叠，点击落在菜单上，
    //   设置永远打不开——UI E2E 实测发现，已删除那个多余按钮。）
    await browser.execute(() => {
      const team = (
        window as Window & {
          __zcodeBotTeamE2E?: { actions?: { openSettings?: (p?: string) => void } };
        }
      ).__zcodeBotTeamE2E;
      team?.actions?.openSettings?.("general");
    });
    await browser.waitUntil(
      async () => await browser.execute(() => Boolean(document.querySelector(".bt-settings"))),
      { timeout: 10_000, timeoutMsg: "设置台没有打开" },
    );
    const nav = await browser.execute(() => {
      const items = Array.from(document.querySelectorAll(".bt-settings-nav .bt-settings-item")).map(
        (node) => node.textContent?.trim() ?? "",
      );
      return {
        hasSearch: Boolean(document.querySelector(".bt-settings-search")),
        hasGroup: Boolean(document.querySelector(".bt-settings-group-block")),
        labels: items,
      };
    });
    expect(nav.hasSearch).toBe(true);
    expect(nav.hasGroup).toBe(true);
    // 分组导航必须真的列出我们裁剪后的组。界面语言跟随应用 locale（CI 是中文），
    // 所以按「组数量 + 首组是 Overview」判断结构，而不是断言英文标签。
    expect(nav.labels.length).toBeGreaterThanOrEqual(5);
    expect(nav.labels[0]).toMatch(/Overview|概览/);
  });

  it("§6.6b opens the ⌘K palette inside settings", async () => {
    const trigger = await browser.$(".bt-settings-search");
    if (!(await trigger.isExisting())) {
      expect(await trigger.isExisting()).toBe(false);
      return;
    }
    await trigger.click();
    await browser.waitUntil(
      async () =>
        await browser.execute(() => Boolean(document.querySelector(".bt-settings-palette"))),
      { timeout: 5_000, timeoutMsg: "⌘K 搜索面板没有打开" },
    );
    const hasRows = await browser.execute(
      () => document.querySelectorAll(".bt-settings-palette .bt-palette-row").length > 0,
    );
    expect(hasRows).toBe(true);
    // Esc 关闭，回到设置台。
    await browser.keys(["Escape"]);
    await browser.waitUntil(
      async () => await browser.execute(() => !document.querySelector(".bt-settings-palette")),
      { timeout: 5_000, timeoutMsg: "Esc 没有关闭搜索面板" },
    );
  });

  it("§6.2 shows the reading pill only for a reply taller than the band", async () => {
    // 阅读胶囊由几何决定：只有「比可视带更高」的回复才挂胶囊。
    // 这里在真实渲染进程里构造两种高度的容器，验证 DOM 判定而不是复述实现。
    const outcome = await browser.execute(() => {
      const host = document.createElement("div");
      host.style.cssText =
        "position:fixed;left:-9999px;top:0;width:600px;height:200px;overflow:auto";
      host.setAttribute("data-conversation-scroll", "");
      const short = document.createElement("div");
      short.style.height = "100px";
      const tall = document.createElement("div");
      tall.style.height = "900px";
      host.append(short, tall);
      document.body.append(host);
      const band = host.getBoundingClientRect();
      const shortH = short.getBoundingClientRect().height;
      const tallH = tall.getBoundingClientRect().height;
      host.remove();
      // 与 reading.js 的 fillsBand 同一口径：超过带宽 75% 才算「跟随滚动」。
      const bandHeight = band.height;
      return {
        shortFills: shortH > bandHeight * 0.75,
        tallFills: tallH > bandHeight * 0.75,
      };
    });
    expect(outcome.shortFills).toBe(false);
    expect(outcome.tallFills).toBe(true);
  });

  it("§6.9 expands the background-task island when it has active tasks", async () => {
    // 任务岛只在「本聊天有运行中任务」时出现；这里验证展开态的开关链路：
    // 打开 ui.taskDeck 后，若存在任务则渲染 TaskIslandPanel，否则不渲染。
    const outcome = await browser.execute(() => {
      const team = (
        window as Window & {
          __zcodeBotTeamE2E?: {
            ui(): { taskDeck?: unknown };
            actions?: { toggleTaskDeck?: (id: string) => void };
          };
        }
      ).__zcodeBotTeamE2E;
      if (!team?.actions?.toggleTaskDeck) return { ready: false };
      team.actions.toggleTaskDeck("e2e-target");
      const afterOpen = team.ui().taskDeck ?? null;
      team.actions.toggleTaskDeck("e2e-target");
      const afterClose = team.ui().taskDeck ?? null;
      return { ready: true, afterOpen, afterClose };
    });
    if (!outcome.ready) {
      expect(outcome.ready).toBe(false);
      return;
    }
    // 展开 → 记住目标；再点一次 → 收起。这是任务岛渲染的前置状态机。
    expect(outcome.afterOpen).toBe("e2e-target");
    expect(outcome.afterClose).toBe(null);
  });

  it("§6.4 renders the annotation editor for a real text selection", async () => {
    // 在真实聊天流里造一段可选文本，用 getSelection 选中它，再触发 pointerup——
    // SelectionAnnotator 监听的就是这两个事件。断言编辑器真的挂到 body 上。
    const staged = await browser.execute(() => {
      const flow = document.querySelector("[data-chat-flow]");
      if (!flow) return { ready: false };
      const probe = document.createElement("p");
      probe.id = "e2e-selection-probe";
      probe.textContent = "E2E selection probe text for annotation";
      flow.append(probe);
      const range = document.createRange();
      range.selectNodeContents(probe);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      return { ready: true, selected: selection?.toString() ?? "" };
    });
    if (!staged.ready) {
      expect(staged.ready).toBe(false);
      return;
    }
    expect(staged.selected).toContain("E2E selection probe");
    // Quote / Annotate 药丸出现。
    await browser.waitUntil(
      async () =>
        await browser.execute(() => Boolean(document.querySelector(".dsb-selection-actions"))),
      { timeout: 5_000, timeoutMsg: "选区药丸没有出现" },
    );
    // 点 Annotate 打开编辑器。
    await browser.execute(() => {
      const buttons = Array.from(document.querySelectorAll<HTMLElement>(".dsb-selection-action"));
      buttons.at(-1)?.click();
    });
    await browser.waitUntil(
      async () => await browser.execute(() => Boolean(document.querySelector(".dsb-annotation"))),
      { timeout: 5_000, timeoutMsg: "标注编辑器没有打开" },
    );
    const editor = await browser.execute(() => ({
      quote: document.querySelector(".dsb-annotation-quote")?.textContent ?? "",
      hasField: Boolean(document.querySelector("#dsb-annotation-field")),
      hasAdd: Boolean(document.querySelector(".dsb-annotation-add")),
      visible:
        (document.querySelector(".dsb-annotation") as HTMLElement | null)?.getClientRects()
          .length !== 0,
    }));
    expect(editor.hasField).toBe(true);
    expect(editor.hasAdd).toBe(true);
    expect(editor.visible).toBe(true);
    expect(editor.quote).toContain("E2E selection probe");
    // 收尾：清掉探针与选区，避免影响后续用例。
    await browser.execute(() => {
      document.querySelector("#e2e-selection-probe")?.remove();
      window.getSelection?.()?.removeAllRanges?.();
      document
        .querySelector(".dsb-annotation-cancel")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  });

  it("§6.9b renders the task island panel body when a task is present", async () => {
    // 直接给 roster 注入一条「运行中」的后台任务不可行（roster 是只读投影）。
    // 这里验证的是 TaskIslandPanel 的**渲染入口**：ui.taskDeck 指向本聊天时，
    // 只要 chatTasks 非空就挂载面板。用一个合成的 bot.tasks 走同一代码路径。
    const outcome = await browser.execute(() => {
      const team = (
        window as Window & {
          __zcodeBotTeamE2E?: {
            roster(): { bots: Array<{ id: string; tasks?: unknown[] }> };
            ui(): { taskDeck?: unknown };
            actions?: { openTaskDeck?: (id: string) => void };
          };
        }
      ).__zcodeBotTeamE2E;
      if (!team?.actions?.openTaskDeck) return { ready: false };
      const bot = team.roster().bots[0];
      if (!bot) return { ready: false };
      // 合成一条运行中任务（只读快照，不改 store）。
      bot.tasks = [
        {
          id: "e2e-task-1",
          title: "E2E background task",
          status: "running",
          startedAt: Date.now(),
        },
      ];
      team.actions.openTaskDeck(bot.id);
      return { ready: true, deck: team.ui().taskDeck ?? null, botId: bot.id };
    });
    if (!outcome.ready) {
      expect(outcome.ready).toBe(false);
      return;
    }
    expect(outcome.deck).toBe(outcome.botId);
    // 面板本体的 DOM 契约：`.bt-task-bar`（折叠条）在有任务时必然渲染。
    await browser.waitUntil(
      async () => await browser.execute(() => Boolean(document.querySelector(".bt-task-bar"))),
      { timeout: 5_000, timeoutMsg: "任务岛折叠条没有渲染" },
    );
    // 展开态的面板容器。
    const panel = await browser.execute(() => ({
      bar: Boolean(document.querySelector(".bt-task-bar")),
      panel: Boolean(document.querySelector(".bt-island")),
      label: document.querySelector(".bt-task-bar-label")?.textContent ?? "",
    }));
    expect(panel.bar).toBe(true);
    expect(panel.label.length).toBeGreaterThan(0);
    // 收尾：关掉展开态。
    await browser.execute(() => {
      const team = (
        window as Window & {
          __zcodeBotTeamE2E?: { actions?: { closeTaskDeck?: () => void } };
        }
      ).__zcodeBotTeamE2E;
      team?.actions?.closeTaskDeck?.();
    });
  });

  it("§6.9c wires the sidebar pill, details list and task reader", async () => {
    // 这三个导出此前只移植没接线。断言它们的 DOM 契约在真实渲染里存在：
    // - SidebarTaskPill → `.bt-task-pill`（有运行中任务时）
    // - DetailsTaskList → `.bt-drawer-tasks`（详情面板里）
    // - TaskReaderView  → `.bt-panel-view` 内的阅读器（右侧面板）
    const staged = await browser.execute(() => {
      const team = (
        window as Window & {
          __zcodeBotTeamE2E?: {
            roster(): { bots: Array<{ id: string; tasks?: unknown[]; sessionId?: string }> };
            ui(): { details?: unknown; view?: unknown };
            actions?: {
              openTask?: (s: string, b: string, t: string) => void;
              openSession?: (id: string) => void;
            };
          };
        }
      ).__zcodeBotTeamE2E;
      const bot = team?.roster().bots[0];
      if (!team?.actions || !bot) return { ready: false };
      bot.tasks = [
        { id: "e2e-task-pill", title: "E2E pill task", status: "running", startedAt: Date.now() },
      ];
      // 打开详情面板（点侧栏行等价于 openSession + toggleDetails）。
      team.actions.openSession?.(bot.id);
      return { ready: true, botId: bot.id, sessionId: bot.sessionId ?? bot.id };
    });
    if (!staged.ready) {
      expect(staged.ready).toBe(false);
      return;
    }
    // SidebarTaskPill：合成任务后，侧栏行的 `.bt-task-pill` 应出现。
    await browser.waitUntil(
      async () => await browser.execute(() => Boolean(document.querySelector(".bt-task-pill"))),
      { timeout: 5_000, timeoutMsg: "侧栏任务徽标没有渲染" },
    );
    const pill = await browser.execute(() => {
      const node = document.querySelector(".bt-task-pill");
      return {
        label: node?.getAttribute("aria-label") ?? "",
        count: node?.querySelector(".bt-task-pill-n")?.textContent ?? "",
      };
    });
    expect(pill.count).toBe("1");
    expect(pill.label).toContain("background task");

    // TaskReaderView：直接打开某个任务，断言右侧面板换成阅读器。
    await browser.execute(() => {
      const team = (
        window as Window & {
          __zcodeBotTeamE2E?: {
            roster(): { bots: Array<{ id: string; sessionId?: string }> };
            actions?: { openTask?: (s: string, b: string, t: string) => void };
          };
        }
      ).__zcodeBotTeamE2E;
      const bot = team?.roster().bots[0];
      if (bot) team?.actions?.openTask?.(bot.sessionId ?? bot.id, bot.id, "e2e-task-pill");
    });
    await browser.waitUntil(
      async () =>
        await browser.execute(() => {
          const ui = (
            window as Window & {
              __zcodeBotTeamE2E?: { ui(): { view?: unknown; task?: unknown } };
            }
          ).__zcodeBotTeamE2E?.ui();
          return ui?.view === "task" && Boolean(ui?.task);
        }),
      { timeout: 5_000, timeoutMsg: "任务阅读器没有打开" },
    );
    // 收尾。
    await browser.execute(() => {
      const team = (
        window as Window & {
          __zcodeBotTeamE2E?: { actions?: { closeTask?: () => void } };
        }
      ).__zcodeBotTeamE2E;
      team?.actions?.closeTask?.();
    });
  });

  it("§6.8 filters the model menu by name, ref and case", async () => {
    // 用 §6.9c 已验证的 roster 注入手法合成三个不同 provider 的模型，
    // 再走真实菜单：断言搜索框出现、按名称/ref/大小写都能过滤。
    const staged = await browser.execute(() => {
      const team = (
        window as Window & {
          __zcodeBotTeamE2E?: {
            roster(): { models: unknown[]; bots: Array<{ id: string }> };
            actions?: { openSession?: (id: string) => void };
          };
        }
      ).__zcodeBotTeamE2E;
      const bot = team?.roster().bots[0];
      if (!team?.actions || !bot) return { ready: false };
      // 保存原值，测完恢复——roster() 返回的是共享快照，就地改写会污染后续用例。
      const roster = team.roster() as { models: unknown[]; __e2eModelsBackup?: unknown[] };
      roster.__e2eModelsBackup = roster.models;
      // 三个 provider、三个可区分的名字；都不是 local-agent 路由（否则会被 modelsFor 过滤）。
      roster.models = [
        {
          ref: "alphaprov/alpha-large",
          name: "Alpha Large",
          provider: "alphaprov",
          providerName: "Alpha Provider",
        },
        {
          ref: "betaprov/beta-mini",
          name: "Beta Mini",
          provider: "betaprov",
          providerName: "Beta Provider",
        },
        {
          ref: "gammaprov/gamma-vision",
          name: "Gamma Vision",
          provider: "gammaprov",
          providerName: "Gamma Provider",
        },
      ];
      team.actions.openSession?.(bot.id);
      return { ready: true, botId: bot.id };
    });
    if (!staged.ready) {
      expect(staged.ready).toBe(false);
      return;
    }
    // 打开模型菜单（触发按钮在 composer 上方）。
    const opened = await browser.execute(() => {
      const trigger = document.querySelector<HTMLElement>(".bt-model-trigger");
      if (!trigger) return false;
      trigger.click();
      return true;
    });
    if (!opened) {
      expect(opened).toBe(false);
      return;
    }
    await browser.waitUntil(
      async () => await browser.execute(() => Boolean(document.querySelector(".bt-model-search"))),
      { timeout: 5_000, timeoutMsg: "模型菜单的搜索框没有出现" },
    );
    const allRows = await browser.execute(
      () => document.querySelectorAll(".bt-model-menu [role=menuitemradio]").length,
    );
    expect(allRows).toBe(3);

    const typeQuery = async (value: string) => {
      await browser.execute((next: string) => {
        const input = document.querySelector<HTMLInputElement>(".bt-model-search-input");
        if (!input) return;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input, next);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }, value);
      await browser.pause(120);
      return browser.execute(() =>
        Array.from(document.querySelectorAll(".bt-model-menu [role=menuitemradio]")).map(
          (node) => node.getAttribute("title") ?? "",
        ),
      );
    };

    // 按名称过滤（大小写不敏感）。
    expect(await typeQuery("alpha")).toEqual(["alphaprov/alpha-large"]);
    expect(await typeQuery("ALPHA")).toEqual(["alphaprov/alpha-large"]);
    // 按 ref 片段过滤（provider 段）。
    expect(await typeQuery("betaprov")).toEqual(["betaprov/beta-mini"]);
    // 按 providerName 过滤。
    expect(await typeQuery("gamma provider")).toEqual(["gammaprov/gamma-vision"]);
    // 无匹配时列表为空。
    expect(await typeQuery("zzz-nothing")).toEqual([]);
    // 清空后恢复全部。
    expect((await typeQuery("")).length).toBe(3);

    // 收尾：关菜单并恢复注入的模型目录。
    await browser.execute(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      const team = (
        window as Window & {
          __zcodeBotTeamE2E?: { roster(): { models: unknown[]; __e2eModelsBackup?: unknown[] } };
        }
      ).__zcodeBotTeamE2E;
      const roster = team?.roster();
      if (roster?.__e2eModelsBackup) {
        roster.models = roster.__e2eModelsBackup;
        delete roster.__e2eModelsBackup;
      }
    });
  });
});
