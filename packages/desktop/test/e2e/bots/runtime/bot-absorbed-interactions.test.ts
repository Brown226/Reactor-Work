import {
  PASTE_LIMIT,
  foldPastedText,
  pastedTextOf,
  withPastes,
} from "../../../../../ui/src/bot/adapters/pasteCard.js";
import {
  quoteMarkdown,
  annotatedMessage,
} from "../../../../../ui/src/bot/adapters/textAnnotation.js";
import {
  commandText,
  matchCommands,
  slashPrefix,
} from "../../../../../ui/src/bot/adapters/slashCommands.js";
import {
  draftKey,
  keepDraft,
  pruneDrafts,
  readDraft,
} from "../../../../../ui/src/bot/adapters/draftKeep.js";

/** 一个最小的 localStorage 替身，验证读写与清理契约。 */
function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    get size() {
      return map.size;
    },
  };
}

const pasteEvent = (text: string, files: unknown[] = []) =>
  ({
    clipboardData: {
      getData: (type: string) => (type === "text/plain" ? text : ""),
      files,
    },
  }) as unknown as ClipboardEvent;

/**
 * BOT-E2E-UI-01：spec §6 的交互验收里可确定性验证的部分。
 *
 * 为什么这些能进 E2E 而不是单测：它们是本次吸收的**行为契约**（阈值、拼接顺序、
 * 命令词表、存储键作用域）。渲染与滚动测量无法在这里证明，见 spec §7.4。
 */
describe("BOT-E2E-UI-01 absorbed interaction contracts", () => {
  describe("长粘贴卡片", () => {
    it("folds only past the same limit the transcript uses", () => {
      expect(foldPastedText("a".repeat(PASTE_LIMIT))).toBeNull();
      expect(foldPastedText("a".repeat(PASTE_LIMIT + 1))).not.toBeNull();
    });

    it("takes the text of a long paste", () => {
      const long = "x".repeat(PASTE_LIMIT + 10);
      expect(pastedTextOf(pasteEvent(long))).toBe(long);
    });

    it("leaves a short paste to the browser", () => {
      expect(pastedTextOf(pasteEvent("short"))).toBeNull();
    });

    it("leaves a paste that carries a file to the browser", () => {
      // 带文件的粘贴不能被折叠吞掉，否则附件丢失。
      const long = "x".repeat(PASTE_LIMIT + 10);
      expect(pastedTextOf(pasteEvent(long, [{ name: "a.png" }]))).toBeNull();
    });

    it("sends card texts before the typed text, in order", () => {
      expect(withPastes([], "hello")).toBe("hello");
      expect(withPastes([{ text: "A" }], "hello")).toBe("A\n\nhello");
      expect(withPastes([{ text: "A" }, { text: "B" }], "hello")).toBe("A\n\nB\n\nhello");
      // 只有卡片没有打字时也要能发出去。
      expect(withPastes([{ text: "A" }], "   ")).toBe("A");
    });
  });

  describe("选中标注", () => {
    it("quotes every line", () => {
      expect(quoteMarkdown("one\ntwo")).toBe("> one\n> two");
    });

    it("normalizes CRLF before quoting", () => {
      expect(quoteMarkdown("one\r\ntwo")).toBe("> one\n> two");
    });

    it("appends the annotation after the quote", () => {
      expect(annotatedMessage("q", "note")).toBe("> q\n\nnote");
      // 空标注只留引用。
      expect(annotatedMessage("q", "   ")).toBe("> q");
    });
  });

  describe("`/` 命令补全", () => {
    it("only opens on a bare slash word", () => {
      expect(slashPrefix("/")).toBe("");
      expect(slashPrefix("/st")).toBe("st");
      expect(slashPrefix("/st arg")).toBeNull();
      expect(slashPrefix("hello")).toBeNull();
      expect(slashPrefix("a /st")).toBeNull();
    });

    it("lists every command for a bare slash", () => {
      expect(matchCommands("").length).toBeGreaterThan(0);
    });

    it("filters by prefix, case-insensitively", () => {
      expect(matchCommands("sto").map((entry) => entry.name)).toContain("stop");
      expect(matchCommands("STO").map((entry) => entry.name)).toContain("stop");
      expect(matchCommands("zzz")).toEqual([]);
    });

    it("inserts a trailing space only for commands that take an argument", () => {
      const stop = matchCommands("stop")[0]!;
      const model = matchCommands("model")[0]!;
      expect(commandText(stop)).toBe("/stop");
      expect(commandText(model)).toBe("/model ");
    });
  });

  describe("草稿跟随会话", () => {
    it("scopes the key by workspace and session", () => {
      expect(draftKey("ws-a", "sess_1")).not.toBe(draftKey("ws-b", "sess_1"));
      expect(draftKey("ws-a", "sess_1")).not.toBe(draftKey("ws-a", "sess_2"));
    });

    it("round-trips a draft per session", () => {
      const storage = memoryStorage();
      keepDraft("ws", "sess_1", "half typed", storage as unknown as Storage);
      expect(readDraft("ws", "sess_1", storage as unknown as Storage)).toBe("half typed");
      // 另一个会话不受影响。
      expect(readDraft("ws", "sess_2", storage as unknown as Storage)).toBe("");
    });

    it("drops the entry when the box is cleared", () => {
      const storage = memoryStorage();
      keepDraft("ws", "sess_1", "text", storage as unknown as Storage);
      keepDraft("ws", "sess_1", "", storage as unknown as Storage);
      expect(storage.size).toBe(0);
    });

    it("prunes only the sessions named", () => {
      const storage = memoryStorage();
      keepDraft("ws", "sess_1", "a", storage as unknown as Storage);
      keepDraft("ws", "sess_2", "b", storage as unknown as Storage);
      pruneDrafts("ws", ["sess_1"], storage as unknown as Storage);
      expect(readDraft("ws", "sess_1", storage as unknown as Storage)).toBe("");
      expect(readDraft("ws", "sess_2", storage as unknown as Storage)).toBe("b");
    });

    it("survives a storage that throws", () => {
      const broken = {
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {
          throw new Error("denied");
        },
        removeItem: () => {
          throw new Error("denied");
        },
      };
      expect(readDraft("ws", "s", broken as unknown as Storage)).toBe("");
      expect(() => keepDraft("ws", "s", "t", broken as unknown as Storage)).not.toThrow();
    });
  });
});
