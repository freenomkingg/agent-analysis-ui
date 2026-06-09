import type { SqlSnippet } from '@/api/analyze'

const ID_PLACE = '{activity_id}'

type KbVariable = {
  name: 'activity_id' | 'user_id' | 'order_no' | 'biz_id'
  value: string
}

function safeYamlScalar(value: string): string {
  return JSON.stringify(value ?? '')
}

function collapseKbWhitespace(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function formatKbRichText(text: string): string {
  const raw = collapseKbWhitespace(text)
  if (!raw) return ''
  if (raw.includes('```')) {
    return raw
  }
  return raw
    .split(/\n\s*\n/)
    .map((p) =>
      p
        .split('\n')
        .map((l) => l.trimEnd())
        .join('\n')
        .trim()
    )
    .filter(Boolean)
    .join('\n\n')
}

/** Obsidian callout：主题自带多色块，便于扫读 */
function kbCallout(type: string, title: string, bodyLines: string[]): string {
  const lines: string[] = [`> [!${type}] ${title}`]
  for (const line of bodyLines) {
    lines.push(`> ${line.replace(/^>\s?/, '')}`)
  }
  return lines.join('\n')
}

/** 从提问 + 结论里收集可替换变量，优先保留语义名，避免多个数字时错位替换。 */
function collectKbVariables(question: string, analysis: string): KbVariable[] {
  const blob = `${question}\n${analysis}`
  const vars: KbVariable[] = []
  const add = (name: KbVariable['name'], value?: string) => {
    const v = String(value || '').trim()
    if (!v || /^20\d{2}$/.test(v)) return
    if (vars.some((x) => x.name === name && x.value === v)) return
    vars.push({ name, value: v })
  }

  const activity =
    question.match(/(?:activity_id|game_id|活动|玩法)[^\d]{0,12}(\d{2,8})/i)?.[1] ||
    blob.match(/\bgame_id\s*[=＝:：]\s*(\d{2,8})\b/i)?.[1]
  add('activity_id', activity)

  const user = question.match(/(?:user_id|用户|会员|uid)[^\d]{0,12}(\d{2,8})/i)?.[1]
  add('user_id', user)

  const order = question.match(/(?:order_no|订单|订单号)[^\w]{0,12}([A-Za-z0-9_-]{6,64})/i)?.[1]
  add('order_no', order)

  const allNums = [...question.matchAll(/\b(\d{2,8})\b/g)]
    .map((m) => m[1])
    .filter((n) => !/^20\d{2}$/.test(n))
  for (const n of allNums) {
    if (vars.some((x) => x.value === n)) continue
    add(vars.length ? 'biz_id' : 'activity_id', n)
    if (vars.length >= 8) break
  }

  return vars.slice(0, 8)
}

function collectCandidateIds(question: string, analysis: string): string[] {
  return collectKbVariables(question, analysis).map((x) => x.value)
}

function placeholderForVariable(name: KbVariable['name']): string {
  if (name === 'activity_id') return ID_PLACE
  return `{${name}}`
}

function sqlPlaceholderForVariable(name: KbVariable['name']): string {
  return `:${name}`
}

function replaceKnownVariables(text: string, variables: KbVariable[], sqlMode = false): string {
  let out = text
  for (const item of [...variables].sort((a, b) => b.value.length - a.value.length)) {
    const next = sqlMode ? sqlPlaceholderForVariable(item.name) : placeholderForVariable(item.name)
    out = out.split(item.value).join(next)
  }
  return out
}

/** 活动类问题的一句话复用模板（启发式，不调用模型） */
function buildReusableOneLiner(question: string, analysis: string, variables: KbVariable[]): string {
  const q = question.trim()
  const a = analysis
  const blob = q + a
  const ids = variables.map((x) => x.value)

  const typeHint =
    /任务制|任务型/.test(blob) ? '任务制' : /投票/.test(blob) ? '投票类' : /打卡/.test(blob) ? '打卡类' : ''

  const wantSignup = /报名|参与|参加|游玩|玩成|完成/.test(q + a)

  if (wantSignup && (/活动|玩法|game|Game/i.test(blob) || ids.length > 0)) {
    const prefix = typeHint ? `${typeHint}活动` : '活动'
    return `查看${prefix}（业务 ID 为 ${ID_PLACE}）的报名 / 参与情况`
  }

  if (ids.length === 0) return q

  let generalized = q
  generalized = replaceKnownVariables(generalized, variables)
  return generalized.replace(/\s+/g, ' ').trim() || q
}

/** 结论文本 → 条理清晰的短句条列（去掉代码块后再拆） */
function analysisToBullets(analysis: string, maxItems = 12): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
  const add = (raw: string) => {
    let t = norm(raw)
    if (!t || t.length < 12 || t.length > 360) return
    if (seen.has(t)) return
    seen.add(t)
    if (!/[。！？.!?]$/.test(t)) t += '。'
    out.push(t)
  }

  const noCode = analysis.replace(/```[\s\S]*?```/g, '\n')

  for (const line of noCode.split('\n')) {
    const t = line.trim()
    const listM = t.match(/^[-*•·]\s*(.+)$/) || t.match(/^\d+[.)]\s*(.+)$/)
    if (listM) add(listM[1])
  }

  const flat = noCode.replace(/\n+/g, ' ').trim()
  const chunks = flat
    .split(/[。！？]/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 14)

  const score = (p: string) =>
    (/game_id|user_id|表|字段|库|实体|PO|Mapper|接口|Api|API|Dubbo|SQL|报名|参与|活动|记录/.test(p)
      ? 3
      : 0) + (p.length > 28 && p.length < 200 ? 1 : 0)

  const ranked = [...chunks].sort((a, b) => score(b) - score(a))
  for (const p of ranked) {
    if (out.length >= maxItems) break
    add(p)
  }

  return out.slice(0, maxItems)
}

export function normalizeQuestionForMatch(s: string): string {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/\d{2,8}/g, '§N')
}

export type KbChatRow = { role: 'user' | 'assistant'; content: string }

export function suggestKbFilename(appChosen: string, question: string, analysis: string): string {
  const ids = collectCandidateIds(question.trim(), analysis.trim())
  let q = question.trim()
  for (const id of [...ids].sort((a, b) => b.length - a.length)) {
    q = q.split(id).join('id')
  }
  q = q
    .slice(0, 28)
    .replace(/[\s/\\?%*:|"<>]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
  const app = (appChosen || 'app').replace(/[\s/\\?%*:|"<>]+/g, '-')
  return `${app}-${q || 'session'}.md`
}

/**
 * 面向「以后复用」的单文件 Markdown：抽象提问、要点条列、SQL；不重复保存摘要与全文结论。
 */
export function buildSessionKbMarkdown(opts: {
  appChosen: string
  branch: string
  question: string
  analysis: string
  sqlBlocks: SqlSnippet[]
  chatMessages?: KbChatRow[]
  provider?: string
  metaMode: string
}): string {
  const { appChosen, branch, question, analysis, sqlBlocks, metaMode, provider } = opts
  const chatMessages = opts.chatMessages ?? []
  const capturedAt = new Date().toISOString().slice(0, 19).replace('T', ' ')
  const qRaw = question.trim()
  const analysisRaw = analysis.trim()
  const variables = collectKbVariables(qRaw, analysisRaw)
  const ids = variables.map((x) => x.value)
  const reusableLine = buildReusableOneLiner(qRaw, analysisRaw, variables)
  const bullets = analysisRaw ? analysisToBullets(analysisRaw) : []

  const lines: string[] = []
  lines.push('---')
  lines.push('source: agent-analysis-ui')
  lines.push('reusable: true')
  lines.push('kb_status: active')
  lines.push(`app: ${safeYamlScalar(appChosen)}`)
  lines.push(`branch: ${safeYamlScalar(branch.trim() || 'main')}`)
  lines.push(`captured_at: ${safeYamlScalar(capturedAt)}`)
  if (provider) lines.push(`provider: ${safeYamlScalar(provider)}`)
  lines.push(`meta_mode: ${safeYamlScalar(metaMode)}`)
  lines.push('confidence: "medium"')
  lines.push(`reusable_question: ${safeYamlScalar(reusableLine)}`)
  lines.push(`question_norm: ${safeYamlScalar(normalizeQuestionForMatch(qRaw))}`)
  lines.push('applies_to:')
  lines.push(`  - ${safeYamlScalar(appChosen || '通用')}`)
  lines.push('not_for:')
  lines.push('  - "表结构、分库规则或业务口径已变更且未重新验证的场景"')
  if (variables.length) {
    lines.push('variables:')
    for (const item of variables) {
      lines.push(`  - ${safeYamlScalar(item.name)}`)
    }
  }
  if (ids.length) {
    lines.push('concrete_ids:')
    for (const item of variables.slice(0, 12)) {
      lines.push(`  - ${safeYamlScalar(item.value)}`)
    }
  }
  lines.push('---')
  lines.push('')

  lines.push(`# 本次会话 · ${appChosen || '未选应用'} · ${capturedAt.slice(0, 10)}`)
  lines.push('')
  lines.push(
    kbCallout('abstract', '知识库归档 · 会话快照', [
      `- **应用：** ${appChosen || '—'}`,
      `- **分支：** ${branch.trim() || 'main'}`,
      `- **归档时间：** ${capturedAt}`,
      `- **分析模式：** ${metaMode || '—'}`
    ])
  )
  lines.push('')
  lines.push(
    kbCallout('tip', '复用要诀', [
      '同类问题时替换「复用描述」和 SQL 中的命名占位符，例如 `{activity_id}`、`{user_id}`、`:activity_id`。',
      '技术要点以下方「核心要点」与 SQL 为准；需要跨会话对照时看「原始提问」。'
    ])
  )
  lines.push('')
  lines.push('---')
  lines.push('')

  lines.push('## 复用描述（抽象后）')
  lines.push('')
  lines.push(reusableLine || '（未能自动生成模板，见原始提问）')
  lines.push('')

  if (ids.length) {
    lines.push(
      kbCallout('example', '本次涉及到的具体 ID（实例）', [
        '',
        ...ids.slice(0, 12).map((id) => `- \`${id}\``)
      ])
    )
    lines.push('')
  }

  lines.push('## 原始提问')
  lines.push('')
  lines.push(formatKbRichText(qRaw) || '（空）')
  lines.push('')

  if (bullets.length) {
    lines.push('## 核心要点')
    lines.push('')
    lines.push(
      kbCallout(
        'success',
        '结论条列（自动整理）',
        ['', ...bullets.map((b) => `- ${b}`)]
      )
    )
    lines.push('')
  } else if (analysisRaw) {
    lines.push('## 核心要点')
    lines.push('')
    lines.push(
      kbCallout('note', '未能自动条列', [
        '可回到网页重试分析或手工补充要点；全文结论未写入本笔记以避免与知识库卡片重复。'
      ])
    )
    lines.push('')
  }

  if (sqlBlocks.length) {
    lines.push(
      kbCallout('warning', 'SQL 与数据环境', [
        '以下仅供排查参考；库名、表结构、权限以线上/Apollo/实际连接为准；生产环境请走只读账号或审批流程。'
      ])
    )
    lines.push('')
    lines.push('## 数据库与示例 SQL')
    lines.push('')
    for (let i = 0; i < sqlBlocks.length; i++) {
      const b = sqlBlocks[i]
      lines.push(`### ${b.database}（块 ${i + 1}）`)
      if (b.tables?.length) {
        lines.push('')
        lines.push(`- **表：** ${b.tables.join('、')}`)
      }
      if (b.description) {
        lines.push('')
        lines.push(formatKbRichText(replaceKnownVariables(b.description, variables)))
      }
      lines.push('')
      lines.push('```sql')
      lines.push(replaceKnownVariables(b.statements.join('\n\n'), variables, true))
      lines.push('```')
      lines.push('')
    }
  }

  if (chatMessages.length) {
    lines.push('## 追问压缩')
    lines.push('')
    lines.push(
      kbCallout(
        'quote',
        '多轮对话摘要',
        [
          '',
          ...chatMessages.map((m, i) => {
            const who = m.role === 'user' ? '你' : '助手'
            const one = collapseKbWhitespace(m.content).replace(/\n+/g, ' ')
            const short = one.length > 200 ? `${one.slice(0, 200)}…` : one
            return `- **第 ${i + 1} 轮 · ${who}：** ${short}`
          })
        ]
      )
    )
    lines.push('')
  }

  return lines.join('\n')
}
