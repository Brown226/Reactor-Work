import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "@zcode/contracts";
import {
  compactBrowserSnapshotJson,
  compressCuaObservationResult,
  compressObservationText,
  isObservationCompressionEnabled,
} from "../src/tool/observation-compression.js";
import { formatJsModelContent } from "../src/tool/handlers/node-repl-model-content.js";

describe("browser and CUA observation compression", () => {
  it("collapses duplicate/noise lines and preserves short observations", () => {
    const small = "Window: Editor\nButton: Save\n";
    expect(compressObservationText(small)).toBe(small.trimEnd());

    const noisy = [
      "Window: Editor",
      "----------------",
      "",
      "",
      "Button: Save",
      "Button: Save",
      "Button: Save",
      "text:    ",
      "Text: Body content",
      "",
    ].join("\n");
    const compressed = compressObservationText(noisy);
    expect(compressed).toContain("Window: Editor");
    expect(compressed).toContain("Button: Save ×3");
    expect(compressed).not.toContain("----------------");
    expect(compressed).toContain("Text: Body content");
    expect(compressed).not.toContain("text:    ");
  });

  it("keeps actionable lines under budget and reports omitted lines", () => {
    const lines = ["Window: Huge document"];
    for (let index = 0; index < 80; index++) lines.push(`Static paragraph ${index}: ${"x".repeat(40)}`);
    for (let index = 0; index < 8; index++) lines.push(`Button: Action ${index}`);
    const compressed = compressObservationText(lines.join("\n"), { maxChars: 600, maxLines: 20 });
    expect(compressed).toContain("Button: Action 0");
    expect(compressed).toContain("Button: Action 7");
    expect(compressed).toContain("[observation compacted:");
    expect(compressed.length).toBeLessThanOrEqual(900);
  });

  it("compresses CUA text blocks without touching images or disabling cleanly", () => {
    const result: McpToolCallResult = {
      content: [
        { type: "text", text: "Window: App\nButton: OK\nButton: OK\n----------\nButton: OK" },
        { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
      ],
    };
    const compressed = compressCuaObservationResult(result);
    expect(compressed.content[0]).toMatchObject({ type: "text" });
    expect((compressed.content[0] as { text: string }).text).toContain("Button: OK ×3");
    expect((compressed.content[0] as { text: string }).text).not.toContain("----------");
    expect(compressed.content[1]).toBe(result.content[1]);
    expect(compressCuaObservationResult(result, { enabled: false })).toBe(result);
    expect(isObservationCompressionEnabled({ ZCODE_OBSERVATION_COMPRESSION: "off" })).toBe(false);
    expect(isObservationCompressionEnabled({})).toBe(true);
  });

  it("compacts serialized browser snapshots while keeping refs, rects, and caps", () => {
    const elements = Array.from({ length: 170 }, (_, index) => ({
      ref: `e${index + 1}`,
      tag: index % 2 === 0 ? "button" : "div",
      role: index % 2 === 0 ? "button" : "generic",
      name: `Element ${index} ${"n".repeat(260)}`,
      text: "t".repeat(400),
      selector: `#very-long-selector-${index}-${"s".repeat(120)}`,
      xpath: `/html/body/div[${index}]/span[${"x".repeat(400)}]`,
      rect: { x: index, y: index * 2, width: 100, height: 32 },
      inViewport: index < 5,
      attributes: {
        "data-testid": `test-${index}`,
        "aria-label": "label",
        style: "color: red; ".repeat(100),
        onclick: "doSomething()",
      },
    }));
    const dom = Array.from({ length: 240 }, (_, index) => ({
      tag: "div",
      depth: index % 5,
      inViewport: index < 10,
      ref: index < 20 ? `e${index + 1}` : undefined,
      text: "dom ".repeat(100),
      attributes: { style: "display:block; ".repeat(50), class: "x ".repeat(100) },
    }));
    const original = JSON.stringify({
      url: "https://example.test/" + "u".repeat(100),
      title: "Test page",
      elements,
      truncated: false,
      dom,
    });
    const compacted = compactBrowserSnapshotJson(original);
    expect(compacted.length).toBeLessThan(original.length / 2);
    const parsed = JSON.parse(compacted) as {
      elements: Array<Record<string, unknown>>;
      dom: Array<Record<string, unknown>>;
      elementsTruncated?: boolean;
      omittedElements?: number;
      domTruncated?: boolean;
    };
    expect(parsed.elements).toHaveLength(160);
    expect(parsed.elementsTruncated).toBe(true);
    expect(parsed.omittedElements).toBe(10);
    expect(parsed.dom).toHaveLength(220);
    expect(parsed.domTruncated).toBe(true);
    expect(parsed.elements[0]).toMatchObject({
      ref: "e1",
      role: "button",
      rect: { x: 0, y: 0, width: 100, height: 32 },
      attributes: { "data-testid": "test-0", "aria-label": "label" },
    });
    expect(parsed.elements[0]).not.toHaveProperty("xpath");
    expect(parsed.elements[0]).not.toHaveProperty("selector");
    expect((parsed.elements[0]?.name as string).length).toBeLessThanOrEqual(180);
    expect(parsed.dom[0]).not.toHaveProperty("attributes");
    expect(compactBrowserSnapshotJson('{"url":"x","elements":[]}', { enabled: false })).toBe(
      '{"url":"x","elements":[]}',
    );
    expect(compactBrowserSnapshotJson('{"hello":"world"}')).toBe('{"hello":"world"}');
  });

  it("applies snapshot compaction to node_repl model content with an opt-out", () => {
    const snapshot = JSON.stringify({
      url: "https://example.test",
      title: "Demo",
      elements: [
        {
          ref: "e1",
          tag: "button",
          name: "Submit",
          selector: "#long",
          xpath: "/html/body/button",
          rect: { x: 1, y: 2, width: 3, height: 4 },
          inViewport: true,
        },
      ],
    });
    const output = { result: snapshot, logs: "" };
    const compacted = formatJsModelContent(output, { compressObservation: true });
    expect(typeof compacted).toBe("string");
    expect(String(compacted)).not.toContain("xpath");
    expect(String(compacted)).toContain('"ref":"e1"');
    const raw = formatJsModelContent(output, { compressObservation: false });
    expect(String(raw)).toContain("xpath");
  });
});
