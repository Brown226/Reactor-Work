import {
  createElement as h,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { call } from "./hostApi.js";
import {
  Bubbles,
  ChatRows,
  Shimmer,
  SpeakerHead,
} from "@/bot/vendor/ds-bot-client/cells.js";
import {
  ComposerPlus,
  ComposerVoice,
} from "@/bot/vendor/ds-bot-client/composer.js";
import { sendsOnEnter } from "@/bot/vendor/ds-bot-client/enter-key.js";
// [本地定制] 审批卡键盘语义（上游 0.4.3，见模块头注释）。
import { matchApprovalShortcut } from "@/bot/vendor/ds-bot-client/approval-shortcut.js";
import { t } from "@/bot/vendor/ds-bot-client/i18n.js";
import { ArrowUpIcon, StopIcon } from "@/bot/vendor/ds-bot-client/icons.js";
import { ModelChoiceDock } from "@/bot/vendor/ds-bot-client/model-menu.js";
import { PendingQuestion } from "@/bot/vendor/ds-bot-client/questions.js";
// [本地定制] 复用主聊天的「工作中 N 秒」状态行，Bot 生成了但还没正文时不再像卡住。
import { ChatLoading } from "@/components/ai-elements/chat-loading.js";
// [本地定制] 单聊消息区直接挂原生会话时间线（只读），不再走 Bot 自己那套消息渲染。
import { useBotHost } from "../adapters/botHostContext.js";
import { SessionPane } from "@/v4/SessionPane.js";
import { V4PaneConversationProvider } from "@/v4/V4ConversationContext.js";
// [本地定制] 长粘贴卡片（移植自上游 0.3.8 paste-card.js，改写为本地折叠）
import { PasteDock, pastedTextOf, withPastes } from "@/bot/adapters/pasteCard.js";
// [本地定制] 选中标注（移植自上游 0.3.8 text-annotation.js，改写为本地选区监听）
import {
  SelectionAnnotator,
  registerComposer,
} from "@/bot/adapters/textAnnotation.js";
// [本地定制] 草稿跟随会话（移植自上游 0.3.8 draft-keep.js，只保留文本一半）
import { keepDraft, readDraft } from "@/bot/adapters/draftKeep.js";
import { currentWorkspaceScope } from "@/bot/adapters/workspaceScope.js";
// [本地定制] `/` 命令补全（移植自上游 0.3.8 command-actions.js）
import {
  SlashMenu,
  commandText,
  matchCommands,
  slashPrefix,
} from "@/bot/adapters/slashCommands.js";
// [本地定制] `@` 提及菜单：复用上游的 mentionRows（群成员 / 其他 Bot）。
import { mentionRows } from "@/bot/vendor/ds-bot-client/at-menu.js";
import {
  activeComposerTrigger,
  applyTriggerText,
} from "@/bot/vendor/ds-bot-client/composer-trigger.js";

// The chat follows its end while the user is this close to it.
const FOLLOW_PX = 80;
const sameItem = (a, b) =>
  Boolean(a && b) &&
  a.kind === b.kind &&
  a.time === b.time &&
  a.text === b.text;

// A Bot's own chat: pages from the `chat` endpoint, new entries and the reply being
// written from the feed. Entries that arrive while the first page loads wait for it.
function useChat(botId, part, feed) {
  const [view, setView] = useState({
    sessionId: null,
    items: [],
    cursor: null,
    loading: botId !== undefined,
    failed: false,
  });
  const [stream, setStream] = useState(null);
  const [run, setRun] = useState(false);
  // [本地定制] 实时过程行：思考/工具随 task 流事件增量长出（phase:"process"），
  // 回合落定重读后由正式投影替换。之前过程只能等 7.5s 轮询快照。
  const [liveProcess, setLiveProcess] = useState(null);
  const [pending, setPending] = useState([]);
  const ready = useRef(false);
  const early = useRef([]);
  const busy = useRef(false);
  const keep = useRef(null);
  const settleTimer = useRef(null);

  const load = useCallback(
    async (cursor, scroller) => {
      if (busy.current || botId === undefined) return;
      busy.current = true;
      if (cursor === undefined) ready.current = false;
      setView((current) => ({ ...current, loading: true, failed: false }));
      try {
        const page = await call("chat", {
          botId,
          ...(cursor ? { cursor } : {}),
        });
        if (cursor === undefined) {
          const later = early.current.filter(
            (entry) =>
              entry.sessionId === page.sessionId &&
              !page.items.some((item) => sameItem(item, entry.item)),
          );
          early.current = [];
          ready.current = true;
          // [本地定制] 正式投影到位：撤掉临时过程行与流式气泡，避免双份。
          setLiveProcess(null);
          setStream(null);
          const merged = [...page.items, ...later.map((entry) => entry.item)];
          setView({
            sessionId: page.sessionId,
            items: merged,
            cursor: page.cursor,
            loading: false,
            failed: false,
          });
          return merged;
        } else {
          // Content added above the viewport would push the view down; keep its distance from the end.
          if (scroller)
            keep.current = scroller.scrollHeight - scroller.scrollTop;
          setView((current) => ({
            ...current,
            items: [...page.items, ...current.items],
            cursor: page.cursor,
            loading: false,
          }));
        }
      } catch {
        ready.current = cursor !== undefined || ready.current;
        setView((current) => ({ ...current, loading: false, failed: true }));
      } finally {
        busy.current = false;
      }
    },
    [botId],
  );

  // A new part starts the chat over.
  useEffect(() => {
    // [本地定制] 切会话时先把「生成中」清掉：运行标记是按会话来的，
    // 不清会把上一个会话的停止按钮带到新会话上。
    setRun(false);
    setStream(null);
    setLiveProcess(null);
    if (settleTimer.current) clearTimeout(settleTimer.current);
    void load(undefined);
    return () => {
      if (settleTimer.current) clearTimeout(settleTimer.current);
    };
  }, [load, part]);

  useEffect(
    () =>
      feed.on((event, data) => {
        // The feed came back after a break: entries may have been missed.
        if (event === "hello") {
          if (ready.current) void load(undefined);
          return;
        }
        // 按 sessionId 匹配，不是 botId。
        // 为什么：botStore 广播的是 { sessionId, item }（store 侧以会话为单位），
        // 而这里过去用 data?.botId 过滤，字段名对不上 → 所有推送都被丢掉，
        // 界面只能靠 team.js 的 7.5s 轮询补齐（表现为「回复要等十几秒才出现」）。
        // 群聊同样走这条判断：群聊的 sessionId 是 room 的 sessionId，聚合结果按它广播。
        if (botId === undefined || data?.sessionId !== part) return;
        if (event === "message") {
          // 事件可能带着空 item（例如增量广播刚建立时）。必须在进入 early 缓冲前挡掉，
          // 否则首屏合并时会把 null 塞进 items，ChatRows 渲染 item.text 直接崩。
          // [本地定制] 把 data.item 固化到局部常量：下面的 setView/setPending 都是延迟执行的
          // updater 闭包，若直接读 data.item，事件对象在闭包执行前被下一次广播复用/改写，
          // 就会读到 null 并在 updater 里触发 "Cannot read properties of null (reading 'text')"。
          // 群聊首条消息（并发广播多个成员）时最容易复现。
          const item = data.item;
          if (!item) return;
          if (!ready.current) {
            early.current.push({ ...data, item });
            return;
          }
          setView((current) =>
            data.sessionId !== current.sessionId ||
            current.items.some((entry) => sameItem(entry, item))
              ? current
              : { ...current, items: [...current.items, item] },
          );
          if (item.kind === "user") {
            setPending((list) => {
              const at = list.findIndex((entry) => entry?.text === item.text);
              return at < 0
                ? list
                : [...list.slice(0, at), ...list.slice(at + 1)];
            });
          }
          if (item.kind === "bot" || item.kind === "post") {
            setStream(null);
            // 落定答案经补漏广播到达时，临时过程行也该撤了（正式过程随快照投影来）。
            setLiveProcess(null);
          }
        } else if (event === "stream") {
          // [本地定制] 会话级运行标记：由 task 流事件驱动，工具长跑（没有正文分片）
          // 期间也保持「生成中」，输入框的发送按钮才能稳定停在停止态。
          if (data.phase === "run") setRun(true);
          else if (data.phase === "idle") {
            setRun(false);
            // [本地定制] 回合落定立即重读，不再等 7.5s 补漏轮询。
            // task_complete 与消息落盘之间可能有毫秒级竞态：读到的最后一页
            // 若还没有答案行，短暂重试几次，7.5s 轮询仍是最后兜底。
            if (settleTimer.current) clearTimeout(settleTimer.current);
            let tries = 0;
            const settle = () => {
              settleTimer.current = setTimeout(async () => {
                const items = await load(undefined);
                const last = items?.at?.(-1);
                tries += 1;
                if (
                  tries < 4 &&
                  (!items || (last?.kind !== "bot" && last?.kind !== "error"))
                )
                  settle();
              }, tries === 0 ? 450 : 1200);
            };
            settle();
          }
          // [本地定制] 实时过程行：思考/工具步骤随事件增量刷新。
          if (data.phase === "process")
            setLiveProcess({
              steps: data.steps ?? [],
              toolCount: data.toolCount,
              thinkingCount: data.thinkingCount,
              time: data.time,
            });
          if (data.phase === "start")
            setStream({ attemptId: data.attemptId, text: "" });
          else if (data.phase === "end")
            setStream((current) =>
              current?.attemptId === data.attemptId ? null : current,
            );
          else
            setStream((current) =>
              // [本地定制] 群聊聚合会用 phase:"done" 广播完整文本，这类事件没有
              // 先行的 phase:"start"，current 为 null；此时 current?.attemptId 与
              // data.attemptId（undefined）相等会误入分支并读 current.text 崩溃。
              // 只有确实处于活动流（current 非空）时才追加文本。
              current && current.attemptId === data.attemptId
                ? { ...current, text: current.text + (data.text ?? "") }
                : current,
            );
        }
      }),
    [feed, botId, load, part],
  );

  // Shown at once: the message can come back on the feed before the request returns.
  const send = async (text, actions, sessionId) => {
    const entry = { kind: "user", text, time: Date.now() };
    setPending((list) => [...list, entry]);
    actions.noteSent(sessionId);
    try {
      // 桥接层对「参数不合法 / 会话不可用」返回 { ok: false } 而不抛错。
      // 必须把它当成失败回滚，否则用户消息会永远停在 pending（看不到、也发不出去）。
      // [本地定制] 失败时带上 store 给出的原因，用户才知道是哪一步没走通。
      const result = await actions.send(sessionId, text);
      if (result && result.ok === false)
        throw new Error(result.reason || "这条消息没有发出去，请稍后重试。");
    } catch (error) {
      setPending((list) => list.filter((item) => item !== entry));
      throw error;
    }
  };
  return { view, stream, pending, load, send, keep, run, liveProcess, markIdle: () => setRun(false) };
}

// What the Bot views' voice button asks of a composer (DSH's composer in the plugin):
// where the caret is, and text put in there.
function useInput(field, setText) {
  return useMemo(
    () => ({
      captureInsertion: () =>
        field.current
          ? {
              start: field.current.selectionStart,
              end: field.current.selectionEnd,
            }
          : null,
      insertText: (value, at) =>
        setText((current) => {
          const start = Math.min(at?.start ?? current.length, current.length);
          return (
            current.slice(0, start) +
            value +
            current.slice(Math.max(start, at?.end ?? start))
          );
        }),
    }),
    [field, setText],
  );
}

function MentionMenu({ open, entries, active, onPick, onHover }) {
  if (!open) return null;
  return h(
    "div",
    {
      className: "dsb-slash-menu dsb-mention-menu",
      role: "listbox",
      "aria-label": t("Mention"),
    },
    entries.length === 0
      ? h("div", { className: "dsb-mention-empty" }, t("No experts to mention"))
      : entries.map((row, index) =>
          h(
            "button",
            {
              key: row.bot?.id ?? "everyone",
              type: "button",
              role: "option",
              "aria-selected": index === active || undefined,
              className: "dsb-slash-row",
              onMouseEnter: () => onHover(index),
              // mousedown 而不是 click：click 会先让 textarea 失焦、把菜单关掉。
              onMouseDown: (event) => {
                event.preventDefault();
                onPick(row);
              },
            },
            h(
              "span",
              { className: "dsb-mention-name" },
              row.bot ? `@${row.bot.name}` : `@${t("Everyone")}`,
            ),
            row.bot?.role
              ? h("span", { className: "dsb-slash-hint" }, row.bot.role)
              : null,
          ),
        ),
  );
}

function Composer({
  sessionId,
  placeholder,
  disabled,
  running,
  onStop,
  onSend,
  actions,
  useUi,
  useRoster,
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState(null);
  // [本地定制] 长粘贴卡片：文本不进 textarea，先挂在输入框上方；发送时拼到前面。
  const [pastes, setPastes] = useState([]);
  const field = useRef(null);
  const inputActions = useInput(field, setText);
  const enterToSend = useRoster((state) => sendsOnEnter(state.prefs));
  useLayoutEffect(() => {
    const node = field.current;
    node.style.height = "auto";
    node.style.height = `${node.scrollHeight}px`;
  }, [text]);
  useEffect(() => {
    if (!disabled) field.current?.focus();
  }, [sessionId, disabled]);
  // [本地定制] 草稿跟随会话（上游 0.3.8 #1248）：切走时存、切回时取。
  // 只在 sessionId 变化时取回，避免每次按键都读 localStorage。
  const scopeRef = useRef(currentWorkspaceScope());
  useEffect(() => {
    scopeRef.current = currentWorkspaceScope();
    setPastes([]);
    setText(readDraft(scopeRef.current, sessionId));
  }, [sessionId]);
  useEffect(() => {
    keepDraft(scopeRef.current, sessionId, text);
  }, [text, sessionId]);
  const putBack = (block) => {
    setText((current) => current + block.text);
    setPastes((list) => list.filter((item) => item.id !== block.id));
  };
  const dropPaste = (block) => {
    setPastes((list) => list.filter((item) => item.id !== block.id));
  };
  const onPaste = (event) => {
    const kept = pastedTextOf(event);
    if (kept === null) return;
    event.preventDefault();
    setPastes((list) => [
      ...list,
      { id: `p${Date.now()}${Math.random().toString(36).slice(2, 6)}`, text: kept },
    ]);
  };
  const submit = async () => {
    const value = withPastes(pastes, text);
    if (value === "" || disabled) return;
    setError(null);
    setText("");
    setPastes([]);
    try {
      await onSend(value);
    } catch (failure) {
      setText((current) => (current === "" ? text : current));
      setPastes((current) => (current.length === 0 ? pastes : current));
      setError(failure.message);
    }
  };
  const canSend = !disabled && (text.trim() !== "" || pastes.length > 0);
  // [本地定制] `/` 命令补全（移植自上游 0.3.8 command-actions.js）：只在输入恰好是
  // 「一个 `/` 词」时出现，选中后替换成命令模板。纯本地，不发端点。
  const slash = slashPrefix(text);
  const slashEntries = useMemo(() => matchCommands(slash), [slash]);
  const [slashActive, setSlashActive] = useState(0);
  useEffect(() => {
    setSlashActive(0);
  }, [slash]);
  const pickSlash = (entry) => {
    setText(commandText(entry));
    requestAnimationFrame(() => field.current?.focus());
  };
  // [本地定制] `@` 提及：在 Bot 与群聊里列出可点名的其他专家/群成员。
  // 上游用 shell 的 trigger menu；Reactor 的 composer 是自绘 textarea，
  // 这里直接复用 `at-menu.js` 的 mentionRows，避免再接一整套宿主菜单。
  const trigger = activeComposerTrigger(text, text.length);
  const mention = trigger?.kind === "mention" ? trigger : null;
  const roster = useRoster((state) => state);
  const mentionEntries = useMemo(
    () => (mention ? (mentionRows(roster, sessionId, mention.query) ?? []) : []),
    [mention?.query, sessionId, roster],
  );
  const [mentionActive, setMentionActive] = useState(0);
  const [mentionClosed, setMentionClosed] = useState(false);
  useEffect(() => {
    setMentionActive(0);
    setMentionClosed(false);
  }, [mention?.query]);
  const mentionOpen = Boolean(mention) && !mentionClosed;
  const pickMention = (row) => {
    if (!mention) return;
    const next = applyTriggerText(text, mention, row.text);
    setText(next.text);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(next.caret, next.caret);
    });
  };
  // [本地定制] 选中标注：把「引用插入」登记到按会话索引的注册表，
  // 由 SelectionAnnotator 调用（见 adapters/textAnnotation.js）。
  useEffect(
    () => registerComposer(sessionId, (value) => setText((current) => current + value)),
    [sessionId],
  );
  return h(
    "div",
    { className: "dsb-composer-wrap" },
    error
      ? h("p", { className: "dsb-composer-error", role: "alert" }, error)
      : null,
    h(PasteDock, { blocks: pastes, onPutBack: putBack, onRemove: dropPaste }),
    h(MentionMenu, {
      open: mentionOpen,
      entries: mentionEntries,
      active: mentionActive,
      onPick: pickMention,
      onHover: setMentionActive,
    }),
    h(SlashMenu, {
      entries: slashEntries,
      active: slashActive,
      onPick: pickSlash,
      onHover: setSlashActive,
    }),
    h(
      "div",
      {
        className: "dsb-composer",
        "data-composer-card": "",
        "data-multiline": text.includes("\n") || undefined,
      },
      h(
        "div",
        { className: "dsb-composer-tools" },
        h(ComposerPlus, { sessionId, inputActions, useRoster, actions }),
      ),
      h(
        "div",
        { className: "dsb-composer-input", "data-input-scroll": "" },
        h("textarea", {
          ref: field,
          rows: 1,
          value: text,
          disabled,
          placeholder,
          "aria-label": placeholder,
          "data-composer-input": "",
          // [本地定制] 上游 `enter-key.js` 的 `insertComposerNewline` 用
          // `[data-composer-card] [role="textbox"]` 定位输入框；我们的 textarea
          // 只有 `data-composer-input`，没有 role，于是那个函数永远返回 false，
          // 「Enter 换行」在关闭 Enter-to-send 时不生效。补上 role 即修复，
          // 同时这也是 textarea 的正确 ARIA 角色。
          role: "textbox",
          "aria-multiline": "true",
          onChange: (event) => setText(event.target.value),
          onPaste,
          onKeyDown: (event) => {
            // [本地定制] `@` 提及菜单打开时先吃掉方向键、Enter、Tab 与 Escape。
            if (mentionOpen) {
              if (event.key === "Escape") {
                event.preventDefault();
                setMentionClosed(true);
                return;
              }
              if (
                mentionEntries.length > 0 &&
                (event.key === "ArrowDown" || event.key === "ArrowUp")
              ) {
                event.preventDefault();
                setMentionActive((index) =>
                  event.key === "ArrowDown"
                    ? (index + 1) % mentionEntries.length
                    : (index - 1 + mentionEntries.length) % mentionEntries.length,
                );
                return;
              }
              if (
                mentionEntries.length > 0 &&
                (event.key === "Enter" || event.key === "Tab") &&
                !event.nativeEvent.isComposing
              ) {
                const row = mentionEntries[mentionActive];
                if (row) {
                  event.preventDefault();
                  pickMention(row);
                  return;
                }
              }
            }
            // [本地定制] `/` 补全打开时先吃掉方向键、Enter 与 Escape。
            if (slashEntries.length > 0) {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSlashActive((index) => (index + 1) % slashEntries.length);
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setSlashActive(
                  (index) => (index - 1 + slashEntries.length) % slashEntries.length,
                );
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setText("");
                return;
              }
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                const entry = slashEntries[slashActive];
                if (entry) {
                  event.preventDefault();
                  pickSlash(entry);
                  return;
                }
              }
            }
            if (
              event.key === "Enter" &&
              enterToSend &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              void submit();
            }
          },
        }),
      ),
      h(
        "div",
        { className: "dsb-composer-trailing" },
        h(ComposerVoice, {
          sessionId,
          inputActions,
          actions,
          useUi,
          useRoster,
        }),
        // [本地定制] 生成中把发送换成「停止」：与原生对话一致，未结束时可随时打断。
        running
          ? h(
              "button",
              {
                type: "button",
                className: "dsb-send dsb-stop",
                "aria-label": t("Stop generating"),
                title: t("Stop generating"),
                onClick: () => {
                  void onStop?.();
                },
              },
              h(StopIcon),
            )
          : h(
              "button",
              {
                type: "button",
                className: "dsb-send",
                disabled: !canSend,
                "aria-label": t("Send message"),
                title: t("Send message"),
                onClick: () => {
                  void submit();
                },
              },
              h(ArrowUpIcon),
            ),
      ),
    ),
  );
}

// [Reactor 本地定制] 单聊审批条：结构复用群成员审批卡（bt-mw-card / bt-q-btn），
// 这样样式与上游一致；动作走 team-actions 的 answerApproval（桥接层会换算成真实的
// optionId 与 requestId）。
function ChatApproval({ approval, actions }) {
  const [busy, setBusy] = useState(false);
  const cardRef = useRef(null);
  const answer = (choice) => {
    if (busy) return;
    setBusy(true);
    void Promise.resolve(actions.answerApproval(approval.id, choice))
      .catch((error) => actions.reportError(error, "approval"))
      .finally(() => setBusy(false));
  };
  // [本地定制] 审批卡的键盘语义（上游 0.4.3 `approval-shortcut.js`）：
  // Enter = 允许一次、Esc = 拒绝，但只在焦点在卡内、没有浮层、不在输入框、
  // 非 IME 组词时才生效。这套条件上游踩过「误批权限」的坑，直接复用它的判断。
  const onKeyDown = (event) => {
    if (busy) return;
    const match = matchApprovalShortcut(event, { cardEl: cardRef.current });
    if (match === null) return;
    event.preventDefault();
    answer(match);
  };
  return h(
    "div",
    {
      ref: cardRef,
      className: "bt-mw-card",
      role: "group",
      "aria-label": t("Waiting for your approval"),
      onKeyDown,
    },
    h("div", { className: "bt-mw-tool" }, approval.tool),
    approval.detail?.text
      ? h("div", { className: "bt-mw-text" }, approval.detail.text)
      : null,
    approval.reason
      ? h("div", { className: "bt-mw-reason" }, approval.reason)
      : null,
    h(
      "div",
      { className: "bt-mw-actions" },
      h(
        "button",
        {
          type: "button",
          className: "bt-q-btn",
          disabled: busy,
          onClick: () => answer("reject"),
        },
        t("Reject"),
      ),
      h(
        "button",
        {
          type: "button",
          className: "bt-q-submit",
          disabled: busy,
          onClick: () => answer("allow"),
        },
        t("Allow once"),
      ),
    ),
  );
}

// One conversation in the main view, drawn with the Bot views' own rows, cards and docks.
export function Chat({ sessionId, team }) {
  const { actions, hooks, chat: feed } = team;
  const roster = hooks.useRoster((value) => value);
  // 先判群聊：群的第一段会话 id 同时也能在 byId 里索引到「第一个成员」，
  // 反过来先查 byId 会把群聊误当成那个成员的单聊。
  const room = roster.roomsById[sessionId];
  const bot = room ? undefined : roster.byId[sessionId];
  const name = bot?.name ?? room?.name ?? "";
  // 群聊也要加载：room 不在 byId 里，过去这里传 undefined 导致 useChat 直接不拉数据，
  // 群聊视图永远是空的。room 的 sessionId 由 store 侧聚合成一条时间线（见 readChat）。
  const chatKey = bot?.id ?? (room ? sessionId : undefined);
  // 问答与运行状态都按「真实会话 id」存（store 侧 questions/sessionStatus 的键），
  // 而这里拿到的 sessionId 是侧栏选中项（单聊是 Agent/项目 id）。不换算的话，
  // 提问卡片和「正在回复」的活动行在单聊里永远不出现。
  // 同时它也是 useChat 的「part」：新建 Agent 首条消息会开新会话，
  // part 变化后 useChat 才会重新拉取新会话的消息。
  // sessionId 是侧栏选中项：可能是 Bot 的某个历史会话（part），也可能是项目 id。
  // 只有落在 bot.parts 里的才是真实会话 id；否则退回该 Bot 的最新会话。
  const liveSessionId =
    bot && bot.parts?.includes(sessionId)
      ? sessionId
      : (bot?.sessionId ?? sessionId);
  const host = useBotHost();
  const nativeScope = useMemo(
    () => ({
      workspacePath: host.workspacePath,
      ...(host.workspaceIdentity ? { workspaceIdentity: host.workspaceIdentity } : {}),
    }),
    [host.workspacePath, host.workspaceIdentity],
  );
  // 单聊会话就是原生 task session，直接交给原生 SessionPane 渲染；群聊是多会话聚合，继续走 Bot 渲染。
  const nativeTranscript = Boolean(bot?.sessionId && liveSessionId);
  const { view, stream, pending, load, send, keep, run, liveProcess, markIdle } = useChat(
    chatKey,
    liveSessionId,
    feed,
  );
  const scroller = useRef(null);
  const flow = useRef(null);
  const follow = useRef(true);
  const question = roster.questions?.[liveSessionId];
  const running = hooks.useSessionStatus(
    (map) => map.get(liveSessionId)?.running === true,
  );
  // [Reactor 本地定制] 单聊里的权限请求。上游 DS-Bot 跑在 DSH 里，权限卡由 DSH
  // 自己的会话界面画；Reactor 的消息流是纯文本投影，没有那张卡，于是 Agent 在
  // 单聊里停下来等审批时用户无处可点。这里用 store 汇总的 work.approvals 补一个
  // 就地可答的审批条（群聊的审批在「群详情 → 成员行」里，保持上游布局）。
  const work = hooks.useWork?.((value) => value) ?? { approvals: [] };
  const approvals = (work.approvals ?? []).filter(
    (entry) => entry.botId === bot?.id && entry.roomId === undefined,
  );

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    if (keep.current !== null) {
      node.scrollTop = node.scrollHeight - keep.current;
      keep.current = null;
    } else if (follow.current) node.scrollTop = node.scrollHeight;
  }, [view.items, stream, pending, running, question, liveProcess]);

  const onScroll = () => {
    const node = scroller.current;
    follow.current =
      node.scrollHeight - node.scrollTop - node.clientHeight < FOLLOW_PX;
  };
  const earlier =
    view.loading && view.sessionId !== null
      ? h(Shimmer, null, t("Loading earlier messages…"))
      : view.failed
        ? h(
            "button",
            {
              type: "button",
              className: "bt-soft",
              onClick: () => load(view.cursor ?? undefined, scroller.current),
            },
            t("Couldn’t load earlier messages · Retry"),
          )
        : view.cursor
          ? h(
              "button",
              {
                type: "button",
                className: "bt-soft",
                onClick: () => load(view.cursor, scroller.current),
              },
              t("Load earlier"),
            )
          : null;
  const waiting = bot?.waiting === true;
  // [本地定制] 主聊天同款运行态：发送后到回合结束前持续可见（含等首包、长工具、流式输出）。
  // 等待用户回答/审批时主聊天会隐藏加载行，Bot 也保持一致，避免重复进度反馈。
  const working =
    !question &&
    approvals.length === 0 &&
    (run ||
      running ||
      pending.length > 0 ||
      Boolean(stream) ||
      Boolean(liveProcess));
  // [本地定制] 补漏轮询会把「进行中回合」的过程行也投影进来（live:true）。
  // 已有实时过程行时去掉这条快照副本，避免同一回合出现两条过程摘要。
  // 用 memo 稳住数组引用，配合 ChatRows 的 memo：流式分片不再重算整段历史行。
  const shownItems = useMemo(
    () =>
      liveProcess &&
      view.items.at(-1)?.kind === "process" &&
      view.items.at(-1)?.live
        ? view.items.slice(0, -1)
        : view.items,
    [view.items, liveProcess],
  );
  const liveProcessItems = useMemo(
    () =>
      liveProcess && liveProcess.steps?.length
        ? [
            {
              kind: "process",
              live: true,
              steps: liveProcess.steps,
              toolCount: liveProcess.toolCount,
              thinkingCount: liveProcess.thinkingCount,
              time: liveProcess.time,
            },
          ]
        : null,
    [liveProcess],
  );

  return h(
    "div",
    { className: "dsb-chat" },
    nativeTranscript
      ? h(
          "div",
          { className: "dsb-native-chat", "data-native-bot-transcript": "" },
          h(
            V4PaneConversationProvider,
            { scope: nativeScope },
            h(SessionPane, {
              paneId: `bot-chat-${liveSessionId}`,
              sessionId: liveSessionId,
              readOnly: true,
              focused: false,
              telemetryVisible: false,
              workspacePath: host.workspacePath,
              ...(host.workspaceIdentity
                ? { workspaceIdentity: host.workspaceIdentity }
                : {}),
            }),
          ),
        )
      : h(
      "div",
      {
        ref: scroller,
        className: "dsb-scroll",
        "data-conversation-scroll": "",
        onScroll,
      },
      h(
        "div",
        { className: "dsb-column" },
        earlier ? h("div", { className: "bt-earlier-top" }, earlier) : null,
        h(
          "div",
          {
            className: "dsb-flow",
            ref: flow,
            "data-chat-flow": "",
            role: "feed",
            "aria-label": name,
            "aria-busy": view.loading,
          },
          h(ChatRows, {
            items: shownItems,
            sessionId,
            roster,
            actions,
            useUi: hooks.useUi,
            clock: true,
          }),
          pending.length
            ? h(
                "div",
                { className: "dsb-pending" },
                h(ChatRows, { items: pending, sessionId, roster, actions }),
              )
            : null,
          // [本地定制] 进行中的回合：实时过程行（思考/工具）+ 流式正文，
          // 共用一个发言人头，落定后由正式投影整体替换。
          liveProcess || stream?.text
            ? h(
                "div",
                { key: "live-turn" },
                bot ? h(SpeakerHead, { bot }) : null,
                liveProcessItems
                  ? h(ChatRows, {
                      items: liveProcessItems,
                      sessionId,
                      roster,
                      actions,
                    })
                  : null,
                stream?.text
                  ? h(Bubbles, {
                      texts: [stream.text],
                      roster,
                      selfId: bot?.id,
                      actions,
                      streaming: true,
                      sessionId,
                    })
                  : null,
              )
            : null,
          // [本地定制] 主聊天同款「工作中 N 秒」：放在消息流末尾、输入框上方。
          working
            ? h(
                "div",
                { className: "dsb-working" },
                h(ChatLoading, { loading: true }),
              )
            : null,
          // The Bot views' activity row (from the header pill) draws itself in here.
          h("div", { "data-chat-running": "" }),
          approvals.length
            ? h(
                "div",
                { className: "bt-member-cards" },
                approvals.map((approval) =>
                  h(ChatApproval, { key: approval.id, approval, actions }),
                ),
              )
            : null,
          question
            ? h(PendingQuestion, {
                key: JSON.stringify([sessionId, question.id]),
                sessionId,
                question,
                actions,
                inline: true,
                enterToSend: sendsOnEnter(roster.prefs),
              })
            : null,
        ),
      ),
    ),
    h(
      "div",
      { className: "dsb-composer-root" },
      h(ModelChoiceDock, { sessionId, useRoster: hooks.useRoster, actions }),
      h(Composer, {
        sessionId,
        disabled: waiting,
        // pending（本地已插入的用户消息）与 stream（已收到分片）都算「没结束」，
        // 这样从点发送那一刻按钮就变成停止，不会在首包到达前闪回发送态。
        running: run || running || pending.length > 0 || Boolean(stream) || Boolean(liveProcess),
        onStop: () => {
          // 主动停止立即回到发送态：无内容的终态事件会被 store 的门控忽略，
          // 不能等它来翻按钮。
          markIdle();
          void call("stop-member-work", { sessionId: liveSessionId }).catch(
            (error) => actions.reportError(error, "stop"),
          );
        },
        placeholder: waiting
          ? t("Pick a model and {name} can start.", { name })
          : name
            ? t("Message {name}", { name })
            : t("Message"),
        onSend: (text) => send(text, actions, sessionId),
        actions,
        useUi: hooks.useUi,
        useRoster: hooks.useRoster,
      }),
    ),
    // [本地定制] 选中标注入口：只监听聊天流内的选区，不抢输入框。
    nativeTranscript
      ? null
      : h(SelectionAnnotator, { sessionId, flowRef: flow }),
  );
}
