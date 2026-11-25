/**
 * linkify-it 的最小环境声明。
 *
 * 上游 chat-ui 原样带了一行 `/// <reference path="./linkify-it.d.ts" />`，但该文件
 * 从未随源码一起拷贝进仓库（`@types/linkify-it` 也没装），于是 `markdown.ts` 的
 * 类型检查直接报 TS6053「文件不存在」。这里只声明 chat-ui 实际用到的那几个成员，
 * 保持 vendor 源码一行不改。
 */

declare module "linkify-it" {
  interface LinkifyItRules {
    set(options: {
      fuzzyLink?: boolean;
      fuzzyEmail?: boolean;
      fuzzyIP?: boolean;
    }): unknown;
    add(schema: string, definition: unknown): unknown;
  }

  interface LinkifyItMatch {
    index: number;
    lastIndex: number;
    raw: string;
    text: string;
    url: string;
    schema: string;
  }

  export default class LinkifyIt {
    constructor(options?: Record<string, unknown>);
    readonly linkify: LinkifyItRules;
    set(options: {
      fuzzyLink?: boolean;
      fuzzyEmail?: boolean;
      fuzzyIP?: boolean;
      [key: string]: unknown;
    }): this;
    add(schema: string, definition: unknown): this;
    match(text: string): LinkifyItMatch[] | null;
  }
}
