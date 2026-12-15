import { createElement as h, useEffect, useRef, useState } from 'react'
import { BotMark } from './mark.js'
import { CharacterGrid } from './bot-settings.js'
import { AvatarLibraryPanel, avatarImage } from './avatar-library.js'
import { DEFAULT_SHAPES, DEFAULT_COLORS } from './characters.js'
import { CloseIcon } from './icons.js'
import { useEscape } from './overlay-hooks.js'
import { createPayload, freshBotName, startModel } from './bot-draft.js'
import { ModelMenu } from './model-menu.js'
import { modelsFor } from './agent-routes.js'
import { hostText, t } from './i18n.js'
import { nameProblem } from '../ds-bot-shared/mentions.js'

const pick = list => list[Math.floor(Math.random() * list.length)]
const randomLook = (avoid = {}) => {
  const shapes = DEFAULT_SHAPES.filter(shape => shape !== avoid.shape)
  const colors = DEFAULT_COLORS.filter(color => color !== avoid.color)
  return { shape: pick(shapes), color: pick(colors) }
}
// 专家只能跑对话模型：embedding / rerank 这类模型放进来，用户选了之后每次调用都会失败。
const isChatModel = (model) => {
  const kind = String(model?.kind ?? '').trim().toLowerCase()
  if (kind === 'embedding' || kind === 'embed' || kind === 'rerank' || kind === 'reranking') return false
  // Registry 的 kind 没透出来时按模型名兜底：bge / e5 / gte / voyage 基本都是向量模型。
  const name = `${model?.ref ?? ''} ${model?.name ?? ''} ${model?.label ?? ''}`
  return !/embed|rerank|re-rank|bge|e5-|gte-|voyage/i.test(name)
}

/**
 * [Reactor 本地定制] 专家创建弹窗。
 *
 * 上游把「新建 Bot」做成整块内容区（create-bot.js）。这里按参考项目把专家
 * 当成一个可配置的实体：头像、名称、角色、描述、模型放进一个居中弹窗；
 * 专家固定使用平台模型（不再提供本地 Agent 运行方式）。创建成功后仍走
 * 原来的 onCreated（打开会话 + 详情）。
 *
 * 描述的落点是 persona.description（侧栏副标题）；说明的落点是
 * persona.instructions（给模型的指令）。角色落点是 persona.role，都由
 * roster 回读。
 */
export function CreateExpertDialog({ roster, actions, start, brief = '', onBack, onCreated }) {
  const chatRoster = { ...roster, models: (roster.models ?? []).filter(isChatModel) }
  const [look, setLook] = useState(() => randomLook())
  const [image, setImage] = useState(null)
  const [library, setLibrary] = useState(false)
  const [lookOpen, setLookOpen] = useState(false)
  const [name, setName] = useState(start?.name ?? '')
  const [role, setRole] = useState('')
  const [description, setDescription] = useState('')
  const [instructions, setInstructions] = useState(brief)
  const [model, setModel] = useState(() => startModel(chatRoster))
  const [ownLook, setOwnLook] = useState(false)
  const [effort, setEffort] = useState(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef(null)
  const nameRef = useRef(null)

  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previous }
  }, [])

  useEffect(() => {
    // Focus without scrolling the modal: autoFocus scrolls the body and hides the header.
    nameRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    // The roster can arrive after the dialog opens; adopt its default model once.
    if (model) return
    const next = startModel(chatRoster)
    if (next) setModel(next)
  }, [model, roster])

  const back = () => { if (!busy) onBack() }
  useEscape(back)

  const fallbackName = freshBotName(roster, t('New Bot'))
  const finalName = name.trim() || fallbackName
  const clash = roster.bots.some(bot => bot.name.toLowerCase() === finalName.toLowerCase())
  const problem = nameProblem(finalName)
  const blocked = busy || clash || Boolean(problem)

  const create = async () => {
    if (blocked) return
    setError('')
    setBusy(true)
    try {
      const payload = createPayload({
        name: finalName, look, image, model, effort, ownLook,
        sectionId: start?.sectionId,
      })
      const roleText = role.trim()
      const descriptionText = description.trim()
      const instructionsText = instructions.trim()
      if (roleText) payload.role = roleText
      if (descriptionText) payload.description = descriptionText
      if (instructionsText) payload.instructions = instructionsText
      const bot = await actions.createBot(payload)
      onCreated(bot)
    } catch (failure) {
      setError(failure?.message ?? String(failure))
      setBusy(false)
    }
  }

  const upload = (file) => {
    if (!file) return
    setError('')
    avatarImage(file).then(setImage, failure => setError(failure?.message ?? String(failure)))
  }

  const previewLook = image ? { ...look, image } : look

  return h('div', {
    className: 'bt-expert-backdrop',
    onMouseDown: (event) => { if (event.target === event.currentTarget) back() },
  },
    h('div', {
      className: 'bt-expert-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': t('Create Expert'),
    },
      h('div', { className: 'bt-expert-head' },
        h('div', { className: 'bt-expert-head-text' },
          h('span', { className: 'bt-expert-title' }, t('Create Expert')),
          h('span', { className: 'bt-expert-sub' }, t('Set up the expert before its first chat.'))),
        h('button', {
          type: 'button', className: 'bt-icon-btn', 'aria-label': t('Close'),
          onClick: back,
        }, h(CloseIcon))),

      h('div', { className: 'bt-expert-body' },
        h('div', { className: 'bt-expert-identity' },
          h('span', { className: 'bt-expert-avatar' },
            h(BotMark, { look: previewLook, bot: { id: 'new-bot' }, size: 88, live: true, gaze: true, pokeable: true })),
          h('div', { className: 'bt-expert-idtext' },
            h('span', { className: 'bt-expert-preview-name' }, finalName),
            h('span', { className: 'bt-expert-preview-role' }, role.trim() || t('No role yet')))),

        h('div', { className: 'bt-expert-look' },
          h('div', { className: 'bt-expert-look-head' },
            h('span', { className: 'bt-expert-label' }, t('Appearance')),
            h('button', {
              type: 'button', className: 'bt-soft bt-soft-sm', 'aria-expanded': lookOpen,
              onClick: () => setLookOpen(value => !value),
            }, lookOpen ? t('Hide appearance') : t('Change appearance'))),
          lookOpen ? h('div', { className: 'bt-expert-look-body' },
            h('div', { className: 'bt-expert-lookbar' },
              h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => { setImage(null); setOwnLook(true); setLook(current => randomLook(current)) } }, t('Shuffle')),
              h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => fileRef.current?.click() }, image ? t('Replace photo') : t('Upload photo')),
              h('button', { type: 'button', className: 'bt-soft bt-soft-sm', 'aria-expanded': library, onClick: () => setLibrary(value => !value) }, t('Library')),
              image ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => setImage(null) }, t('Remove photo')) : null,
              h('input', {
                ref: fileRef, type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true,
                onChange: (event) => { const file = event.target.files?.[0]; event.target.value = ''; upload(file) },
              })),
            h('div', { className: 'bt-expert-look-grid' },
              h(CharacterGrid, {
                look, hasPhoto: Boolean(image),
                onShape: (shape) => { setImage(null); setOwnLook(true); setLook(current => ({ ...current, shape })) },
                onColor: (color) => { setImage(null); setOwnLook(true); setLook(current => ({ ...current, color })) },
              })),
            library ? h(AvatarLibraryPanel, { actions, onPick: entry => { setImage(entry.image); setLibrary(false) } }) : null) : null),

        h('div', { className: 'bt-expert-grid' },
          h('label', { className: 'bt-field' },
            h('span', { className: 'bt-field-label' }, t('Name')),
            h('input', {
              ref: nameRef, className: 'bt-input', value: name, placeholder: fallbackName, maxLength: 40,
              'aria-label': t('Name'),
              onChange: event => setName(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void create()
                }
              },
            }),
            problem ? h('span', { className: 'bt-note bt-danger' }, hostText(problem))
              : clash ? h('span', { className: 'bt-note bt-danger' }, t('A Bot named {name} already exists', { name: finalName })) : null),
          h('label', { className: 'bt-field' },
            h('span', { className: 'bt-field-label' }, t('Role')),
            h('input', {
              className: 'bt-input', value: role, placeholder: t('e.g. Frontend reviewer'), maxLength: 40,
              'aria-label': t('Role'),
              onChange: event => setRole(event.target.value),
            }),
            h('span', { className: 'bt-note' }, t('Shown under the expert’s name.')))),

        h('label', { className: 'bt-field' },
          h('span', { className: 'bt-field-label' }, t('Description')),
          h('input', {
            className: 'bt-input', value: description, maxLength: 80,
            placeholder: t('A short line shown under the name.'),
            'aria-label': t('Description'),
            onChange: event => setDescription(event.target.value),
          }),
          h('span', { className: 'bt-note' }, t('Shown under the name in the sidebar.'))),

        h('label', { className: 'bt-field' },
          h('span', { className: 'bt-field-label' }, t('Instructions')),
          h('textarea', {
            className: 'bt-input bt-input-area bt-expert-textarea', value: instructions, maxLength: 400,
            placeholder: t('What this expert is responsible for…'),
            'aria-label': t('Instructions'),
            onChange: event => setInstructions(event.target.value),
          }),
          h('span', { className: 'bt-note' }, t('Becomes the expert’s instructions; the expert keeps following it in every chat.'))),

        h('div', { className: 'bt-field' },
          h('span', { className: 'bt-field-label' }, t('Model')),
          h(ModelMenu, {
            bot: { id: 'new-bot', name: finalName, model: model || undefined, effort },
            roster: chatRoster, actions, wide: true,
            onPick: (ref) => { setModel(ref); setEffort(undefined) },
            onPickEffort: picked => setEffort(picked ?? null),
          }),
          h('span', { className: 'bt-note' }, model
            ? t('The expert runs on this model. You can change it later.')
            : modelsFor(chatRoster.models).length > 0
              ? t('Pick a model now, or let the expert ask for one in its first chat.')
              : t('Add a provider and a model in DeepSeek Harness first.'))),

        error ? h('div', { className: 'bt-error', role: 'alert', style: { padding: 0 } }, error) : null),

      h('div', { className: 'bt-expert-foot' },
        h('button', { type: 'button', className: 'bt-soft', onClick: back, disabled: busy }, t('Cancel')),
        h('button', {
          type: 'button', className: 'bt-send bt-expert-go', disabled: blocked, onClick: () => void create(),
        }, busy ? t('Creating…') : t('Create')))))
}
