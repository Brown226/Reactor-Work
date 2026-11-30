import { createElement as h, useEffect, useState } from 'react'
import { useEscape } from './overlay-hooks.js'
import { t } from './i18n.js'

/**
 * 改动审查浮层。
 *
 * [Reactor 本地定制] 行级渲染：上游 0.3.x 把 diff 拼成 patch 文本交给 Markdown 渲染，
 * 用户看到的是一段等宽文字，增删靠 `+`/`-` 前缀辨认。0.4.3 的 `myers-diff.js` 提供
 * 真正的行级 diff（rows + hunk 折叠），适配层已经把 `hunks` / `rows` 算好（见
 * `botFeatureGroups.ts` 的 `buildLineDiffPayload`），这里直接按行着色。
 *
 * 为什么要做 hunk 折叠：一个几百行的文件只改了三处，整段铺开会把改动淹掉。
 * `buildDiffHunks` 把相隔较远的改动折成「N 行未改动」，用户只看改动上下文。
 *
 * 兼容：适配层拿不到 before/after（旧路径 / 只有 patch）时仍返回 `hunks[].lines`，
 * 此时退化成纯文本行渲染，不会白屏。
 */
export function ChangesReview({ changes, paneLeft, actions }) {
  const [summary, setSummary] = useState(null)
  const [index, setIndex] = useState(0)
  const [diff, setDiff] = useState(null)
  const [error, setError] = useState(null)
  const [retry, setRetry] = useState(0)
  useEscape(actions.closeChanges)
  useEffect(() => {
    let stopped = false
    setError(null)
    actions.changesSummary(changes).then(value => { if (!stopped) setSummary(value) })
      .catch(error => { if (!stopped) setError(error.message) })
    return () => { stopped = true }
  }, [changes.sessionId, changes.seq, retry])
  useEffect(() => {
    if (summary === null) return undefined
    let stopped = false
    setDiff(null)
    setError(null)
    actions.changesDiff(changes, index).then(value => { if (!stopped) setDiff(value) })
      .catch(error => { if (!stopped) setError(error.message) })
    return () => { stopped = true }
  }, [summary, index, retry])
  return h('div', { className: 'bt-pane bt-exchange', style: { left: paneLeft } },
    h('div', { className: 'bt-dialog', role: 'dialog', 'aria-label': t('Review these changes') },
      h('div', { className: 'bt-head' }, h('span', { className: 'bt-pill' }, t('Review these changes'))),
      h('div', { className: 'bt-dialog-log' },
        summary ? h('select', { className: 'bt-select', value: index, 'aria-label': t('File'), onChange: event => setIndex(Number(event.target.value)) },
          summary.files.map((file, i) => h('option', { key: i, value: i }, `${file.display ?? file.path}  +${file.added} −${file.deleted}`))) : null,
        error ? h('div', { className: 'bt-hint', role: 'alert' }, t(error), ' ', h('button', { type: 'button', className: 'bt-soft', onClick: () => setRetry(value => value + 1) }, t('Retry')))
          : diff === null ? h('div', { className: 'bt-hint' }, t('Loading…'))
            : diff.kind === 'text' ? h(DiffView, { diff })
              : h('div', { className: 'bt-hint' }, t(diff.kind === 'binary' ? 'Binary file' : 'This file is too large to preview'))),
      h('div', { className: 'bt-dialog-foot' }, h('button', { type: 'button', className: 'bt-soft', onClick: actions.closeChanges }, t('Close')))))
}

/** 一行的种类 → 行首标记与 CSS 类。 */
const MARK = { add: '+', del: '−', ctx: ' ' }

function diffLine(row, key) {
  return h(
    'div',
    {
      key,
      className: `bt-diff-line bt-diff-${row.kind}`,
      'data-diff-kind': row.kind,
    },
    h('span', { className: 'bt-diff-num', 'aria-hidden': true }, row.oldNum ?? ''),
    h('span', { className: 'bt-diff-num', 'aria-hidden': true }, row.newNum ?? ''),
    h('span', { className: 'bt-diff-mark', 'aria-hidden': true }, MARK[row.kind] ?? ' '),
    h('span', { className: 'bt-diff-text' }, row.text ?? ''),
  )
}

/**
 * 行级 diff 视图。
 *
 * 优先用适配层算好的 `hunks`（hunk / gap 块），拿不到时退化成 `hunks[].lines`
 * 的纯文本行（旧路径只给 patch 字符串）。
 */
function DiffView({ diff }) {
  const blocks = Array.isArray(diff.hunks) ? diff.hunks : []
  const hasRows = Array.isArray(diff.rows) && diff.rows.length > 0

  if (hasRows && blocks.length > 0 && blocks.some(block => block.type === 'hunk')) {
    return h('div', { className: 'bt-diff', 'data-diff-mode': 'hunks' },
      blocks.map((block, blockIndex) => {
        if (block.type === 'gap') {
          return h('div', { key: block.id ?? `gap-${blockIndex}`, className: 'bt-diff-gap' },
            h('span', null, `⋯ ${block.count ?? 0} ${t('unchanged lines')}`))
        }
        const rows = diff.rows.slice(block.start, block.end)
        return h('div', { key: block.id ?? `hunk-${blockIndex}`, className: 'bt-diff-hunk' },
          rows.map((row, rowIndex) => diffLine(row, `${block.start}-${rowIndex}`)))
      }),
    )
  }

  // 退化路径：只有 patch 行，按首字符判断增删。
  const lines = blocks.flatMap(block => (Array.isArray(block.lines) ? block.lines : []))
  if (lines.length === 0) return h('div', { className: 'bt-hint' }, t('No changes'))
  return h('div', { className: 'bt-diff', 'data-diff-mode': 'patch' },
    lines.map((line, lineIndex) => {
      const text = typeof line === 'string' ? line : ''
      const kind = text.startsWith('+') && !text.startsWith('+++') ? 'add'
        : text.startsWith('-') && !text.startsWith('---') ? 'del'
          : 'ctx'
      return diffLine({ kind, text }, lineIndex)
    }))
}
