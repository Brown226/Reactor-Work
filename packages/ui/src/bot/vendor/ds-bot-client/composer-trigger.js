// [Reactor 本地定制] 输入框触发器解析 —— 移植自上游 DS-Bot 0.4.3
// `app/ui/src/composer-menus.js` 的 `activeComposerTrigger` / `applyTriggerText`。
//
// 为什么单独一个文件而不是整份 composer-menus.js：那份 520 行，其中
// `buildSlashCommands` / `buildComposerMenuItems` / `ComposerMenu` 依赖 DSH 的
// `classicCatalog`（命令 + 技能 + 工作区文件三源合并），Reactor 侧没有该 catalog。
// 这两个函数是**纯字符串处理**、零依赖，可以先吸收：
//   - `/` 命令补全（我们已有，但只支持 `^\/([a-zA-Z]*)$`，不支持连字符与数字）；
//   - `@"带 空格 的路径"` 引号感知解析（我们完全没有）；
//   - `@query` 在任意空白后触发（不要求行首）。
//
// 上游的 `fileMentions` 选项控制是否把 `/` 后的任意非空白字符、`@` 后的
// `.` `/` `-` 当作 token 的一部分。Reactor 的 composer 目前不做文件提及，
// 默认关；将来接 `@file` 时传 true 即可。

/**
 * 找出光标处正在输入的触发器。
 * @param {string} text 输入框全文
 * @param {number} caret 光标位置（缺省 = 末尾）
 * @param {{ fileMentions?: boolean }} [options]
 * @returns {null | { kind: 'command' | 'mention', start: number, end: number, query: string, quoted?: boolean }}
 */
export function activeComposerTrigger(text, caret, { fileMentions = false } = {}) {
  if (typeof text !== 'string') return null
  const pos = Number.isInteger(caret) ? Math.max(0, Math.min(caret, text.length)) : text.length
  const before = text.slice(0, pos)

  // 行首 `/`：光标前整段必须是 `/token`（无空格）。
  if (before.startsWith('/')) {
    const body = before.slice(1)
    if (!/\s/.test(body)) {
      let end = pos
      const tokenChar = fileMentions ? /[^\s]/ : /[A-Za-z0-9_-]/
      while (end < text.length && tokenChar.test(text[end])) end += 1
      return { kind: 'command', start: 0, end, query: body }
    }
  }

  if (fileMentions) {
    // `@"带空格的路径"`：只在同一行、且剩余引号数为奇数时才把闭合引号算进区间，
    // 避免把 `@"a and explain "b"` 这种后续有引号的散文误吞。
    const quotedMatch = /(?:^|\s)(@"([^"]*))$/u.exec(before)
    if (quotedMatch?.[1] !== undefined && quotedMatch[2] !== undefined) {
      const start = pos - quotedMatch[1].length
      let end = pos
      const closeQuote = text.indexOf('"', pos)
      if (closeQuote >= pos) {
        const between = text.slice(pos, closeQuote)
        const rest = text.slice(pos)
        const nlIdx = rest.search(/[\r\n]/)
        const restOfLine = nlIdx >= 0 ? rest.slice(0, nlIdx) : rest
        const remainingQuotes = (restOfLine.match(/"/g) ?? []).length
        if (
          remainingQuotes % 2 === 1 &&
          !/[\r\n]/.test(between) &&
          !text.slice(pos, closeQuote + 1).includes('@"')
        ) {
          end = closeQuote + 1
        }
      }
      return { kind: 'mention', start, end, query: quotedMatch[2], quoted: true }
    }
  }

  // `@query`：前面必须是行首或空白，query 里不能再有空白或第二个 `@`。
  const atIndex = before.lastIndexOf('@')
  if (atIndex >= 0) {
    const prev = atIndex === 0 ? '' : before[atIndex - 1]
    if (atIndex === 0 || /\s/.test(prev)) {
      const query = before.slice(atIndex + 1)
      if (!/[\s@]/.test(query)) {
        let end = pos
        const tailChar = fileMentions ? /[\p{L}\p{N}_./-]/u : /[\p{L}\p{N}_-]/u
        while (end < text.length && tailChar.test(text[end])) end += 1
        return { kind: 'mention', start: atIndex, end, query }
      }
    }
  }
  return null
}

/**
 * 把 `[trigger.start, trigger.end]` 区间替换成 `replacement`，返回新文本与光标位置。
 * 若 `replacement` 已以空格结尾、且原位置本来就有空格，会吃掉重复的那一个。
 * @param {string} text
 * @param {{ start: number, end: number }} trigger
 * @param {string} replacement
 * @returns {{ text: string, caret: number }}
 */
export function applyTriggerText(text, trigger, replacement) {
  const source = typeof text === 'string' ? text : ''
  const start = Math.max(0, Math.min(trigger?.start ?? source.length, source.length))
  const end = Math.max(start, Math.min(trigger?.end ?? start, source.length))
  const tailStart = replacement.endsWith(' ') && source[end] === ' ' ? end + 1 : end
  const next = source.slice(0, start) + replacement + source.slice(tailStart)
  return { text: next, caret: start + replacement.length }
}
