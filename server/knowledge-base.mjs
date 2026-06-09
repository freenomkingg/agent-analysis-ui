import path from 'node:path'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { routeSqlBlocks } from './sharding-router.mjs'

const KB_SYNONYM_NOTE_RE = /(^|[/\\])规范[/\\]知识库同义词与别名\.md$/
const KB_INGEST_RECORD_HEADING = '## 知识增量记录'
const KB_INGEST_INBOX_RELPATH = path.join('_待归档', '知识增量收件箱.md')
const KB_INGEST_ADDRESS_RELPATH = '测试项目沉淀-配置地址映射.md'

function safeKnowledgeBaseFilename(name) {
  const base = path.basename(String(name || '').trim() || 'note.md')
  let s = base.replace(/[^\w.\-\u4e00-\u9fff]+/g, '_').replace(/_+/g, '_').replace(/^\.+/, '')
  if (s.length > 160) s = `${s.slice(0, 150)}.md`
  if (!s.toLowerCase().endsWith('.md')) s = `${s}.md`
  return s
}

function kbCollapseWhitespace(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function kbFirstHeading(body) {
  const m = String(body || '').match(/^#\s+(.+)$/m)
  return m ? m[1].trim() : ''
}

function kbSlugTitle(title) {
  let s = String(title || '')
    .replace(/[`*_#[\]()>]/g, '')
    .replace(/\{[^}]+\}/g, 'id')
    .replace(/\d{2,8}/g, 'id')
    .replace(/[\s/\\?%*:|"<>]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 72)
  return s || 'knowledge-note'
}

function kbIsInside(parent, child) {
  const p = path.resolve(parent)
  const c = path.resolve(child)
  return c === p || c.startsWith(p + path.sep)
}

function kbSplitFrontmatter(md) {
  const m = String(md || '').match(/^---\r?\n([\s\S]*?)\r?\n---[\r\n]+([\s\S]*)$/)
  if (!m) return { fm: '', body: String(md || '') }
  return { fm: m[1].trim(), body: m[2].trimStart() }
}

function kbFmScalar(fm, key) {
  const re = new RegExp(`^${key}:\\s*(.*)$`, 'm')
  const x = String(fm || '').match(re)
  if (!x) return ''
  let v = x[1].trim()
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    v = v.slice(1, -1)
  }
  return v
}

function kbFrontmatterFlag(fm, key, defaultValue = false) {
  const raw = kbFmScalar(fm, key)
  if (!raw) return defaultValue
  if (/^(true|yes|1|on)$/i.test(raw)) return true
  if (/^(false|no|0|off)$/i.test(raw)) return false
  return defaultValue
}

function kbFmList(fm, key) {
  const lines = String(fm || '').split('\n')
  const idx = lines.findIndex((l) => l.trim().startsWith(`${key}:`))
  if (idx === -1) return []
  const first = lines[idx].slice(lines[idx].indexOf(':') + 1).trim()
  if (first && first !== '[]') {
    if (first.startsWith('[') && first.endsWith(']')) {
      return first
        .slice(1, -1)
        .split(',')
        .map((x) => x.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean)
    }
    return [first.replace(/^["']|["']$/g, '')].filter(Boolean)
  }
  const out = []
  for (let j = idx + 1; j < lines.length; j++) {
    const line = lines[j]
    if (/^\s*-\s+/.test(line)) {
      const item = line.replace(/^\s*-\s+/, '').trim().replace(/^["']|["']$/g, '')
      if (item) out.push(item)
    } else if (/^\S/.test(line)) break
  }
  return out
}

function kbExtractSection(body, heading) {
  const i = String(body || '').indexOf(heading)
  if (i === -1) return ''
  const rest = String(body || '').slice(i + heading.length)
  const next = rest.search(/\n## /)
  const chunk = next === -1 ? rest : rest.slice(0, next)
  return chunk.trim()
}

function kbNormalizeQuestion(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/\d{2,8}/g, '§N')
}

function kbExtractIds(s) {
  const out = []
  const re = /\b(\d{2,8})\b/g
  let m
  while ((m = re.exec(String(s || ''))) !== null) {
    if (/^20\d{2}$/.test(m[1])) continue
    out.push(m[1])
  }
  return [...new Set(out)]
}

function kbMaskDigitsAndNoise(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/\d{2,8}/g, '#')
    .replace(/[，。！？、；：「」""''（）()\[\].,!?;:…—\-_/\\`'´｜|]+/g, '')
}

function kbLevenshtein(a, b) {
  const m = a.length
  const n = b.length
  if (!m) return n
  if (!n) return m
  let prev = new Array(n + 1)
  let curr = new Array(n + 1)
  for (let j = 0; j <= n; j++) prev[j] = j
  for (let i = 1; i <= m; i++) {
    curr[0] = i
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost)
    }
    ;[prev, curr] = [curr, prev]
  }
  return prev[n]
}

function kbQuestionSimilarity(a, b) {
  const x = kbMaskDigitsAndNoise(a)
  const y = kbMaskDigitsAndNoise(b)
  if (x.length < 4 || y.length < 4) return 0
  const d = kbLevenshtein(x, y)
  return 1 - d / Math.max(x.length, y.length)
}

function kbUnique(items) {
  return [...new Set(items.map((x) => String(x || '').trim()).filter(Boolean))]
}

function kbNormalizeTokenText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d]/g, '')
    .replace(/[`"'<>()[\]{}，。！？、；：「」,.!?;:…—｜|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function kbTokenize(s) {
  const normalized = kbNormalizeTokenText(s)
  if (!normalized) return []
  const out = []
  const ascii = normalized.match(/[a-z][a-z0-9_-]{1,}|[0-9]{2,}/g) || []
  out.push(...ascii)
  const chineseChunks = normalized.match(/[\u4e00-\u9fff]{2,}/g) || []
  for (const chunk of chineseChunks) {
    out.push(chunk)
    const maxN = Math.min(6, chunk.length)
    for (let n = 2; n <= maxN; n++) {
      for (let i = 0; i <= chunk.length - n; i++) out.push(chunk.slice(i, i + n))
    }
  }
  return kbUnique(out).filter((token) => token.length >= 2)
}

function kbWeightedTokenMap(parts) {
  const map = new Map()
  for (const part of parts) {
    const text = typeof part === 'string' ? part : part?.text
    const weight = typeof part === 'string' ? 1 : Number(part?.weight || 1)
    for (const token of kbTokenize(text)) {
      map.set(token, (map.get(token) || 0) + weight)
    }
  }
  return map
}

function kbTokenOverlapScore(queryTokens, noteTokenMap) {
  if (!queryTokens.length || !noteTokenMap?.size) return { score: 0, matchedTerms: [] }
  let hit = 0
  const matched = []
  for (const token of queryTokens) {
    const weight = noteTokenMap.get(token) || 0
    if (!weight) continue
    hit += Math.min(3, weight)
    matched.push(token)
  }
  const score = hit / Math.max(queryTokens.length, 1)
  return { score: Math.min(1, score), matchedTerms: matched.slice(0, 12) }
}

function kbIsSynonymNote(relPath) {
  return KB_SYNONYM_NOTE_RE.test(String(relPath || ''))
}

function kbParseGlobalSynonyms(body) {
  const sec = kbExtractSection(body, '## 全局同义词')
  const groups = []
  for (const line of sec.split('\n')) {
    const m = line.match(/^\s*[-*]\s+([^：:]+)[：:]\s*(.+)$/)
    if (!m) continue
    const head = m[1].trim()
    const aliases = m[2]
      .split(/[、,，]/)
      .map((x) => x.trim())
      .filter(Boolean)
    const group = kbUnique([head, ...aliases])
    if (group.length >= 2) groups.push(group)
  }
  return groups
}

function kbBuildSynonymMap(groups) {
  const map = new Map()
  for (const group of groups) {
    for (const term of group) {
      const key = String(term || '').trim().toLowerCase()
      if (!key) continue
      map.set(key, kbUnique([...(map.get(key) || []), ...group]))
    }
  }
  return map
}

function kbTermInText(text, term) {
  const raw = String(text || '').toLowerCase()
  const t = String(term || '').toLowerCase().trim()
  if (!raw || !t) return false
  if (raw.includes(t)) return true
  const compactRaw = raw.replace(/\s+/g, '')
  const compactTerm = t.replace(/\s+/g, '')
  if (compactTerm.length >= 2 && compactRaw.includes(compactTerm)) return true
  if (/^[a-z0-9_-]+$/.test(t)) {
    const re = new RegExp(`(^|[^a-z0-9_-])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9_-]|$)`, 'i')
    return re.test(raw)
  }
  return false
}

function kbExpandTextWithSynonyms(text, synonymMap) {
  const base = String(text || '')
  if (!base || !synonymMap?.size) return base
  const additions = []
  for (const [term, group] of synonymMap.entries()) {
    if (!kbTermInText(base, term)) continue
    additions.push(...group)
  }
  return additions.length ? `${base} ${kbUnique(additions).join(' ')}` : base
}

function kbUniqueSynonymGroups(synonymMap) {
  if (!synonymMap?.size) return []
  const seen = new Set()
  const groups = []
  for (const group of synonymMap.values()) {
    const terms = kbUnique(group)
    const key = terms.map((term) => String(term).trim().toLowerCase()).sort().join('\u0000')
    if (!key || seen.has(key)) continue
    seen.add(key)
    groups.push(terms)
  }
  return groups
}

function kbSynonymCrossMatchScore(question, label, synonymMap) {
  let score = 0
  for (const group of kbUniqueSynonymGroups(synonymMap)) {
    const questionHits = group.filter((term) => kbTermInText(question, term))
    if (!questionHits.length) continue
    const labelHits = group.filter((term) => kbTermInText(label, term))
    if (!labelHits.length) continue
    score += questionHits.some((term) => labelHits.includes(term)) ? 0.08 : 0.12
  }
  return Math.min(0.18, score)
}

function kbLooksLikeAddress(value) {
  const v = String(value || '').trim()
  if (!v) return false
  return (
    /^https?:\/\//i.test(v) ||
    /^\/[A-Za-z0-9_.~:/?#@!$&'()*+,;=%-]+/.test(v) ||
    /^[a-z][\w$]*(?:\.[A-Za-z_][\w$]*){3,}\/[A-Za-z_][\w$]*$/i.test(v) ||
    /\b(?:redis|db\d*|mysql|apollo|configcenter|接口|key)\b/i.test(v) ||
    /@[^:\s]+:\d{2,5}/.test(v)
  )
}

function kbAddressType(value) {
  const v = String(value || '').trim()
  if (/^https?:\/\//i.test(v)) return 'url'
  if (/^\/[A-Za-z0-9_.~:/?#@!$&'()*+,;=%-]+/.test(v)) return 'api'
  if (/^[a-z][\w$]*(?:\.[A-Za-z_][\w$]*){3,}\/[A-Za-z_][\w$]*$/i.test(v)) return 'api'
  if (/\bredis\b|@[^:\s]+:\d{2,5}|db\d@/i.test(v)) return 'redis'
  if (/^db\d+$/i.test(v) || /\b(?:db|mysql|库|表)\b/i.test(v)) return 'db'
  return 'text'
}

function kbExtractEnv(text) {
  const t = String(text || '').toLowerCase()
  if (/(^|[^a-z0-9])uat([^a-z0-9]|$)|（uat）|\(uat\)/i.test(t)) return 'uat'
  if (/(^|[^a-z0-9])sit([^a-z0-9]|$)|（sit）|\(sit\)/i.test(t)) return 'sit'
  if (/(^|[^a-z0-9])fat([^a-z0-9]|$)|（fat）|\(fat\)/i.test(t)) return 'fat'
  if (/(^|[^a-z0-9])(prod|prd)([^a-z0-9]|$)|（prod）|\(prod\)|生产/i.test(t)) return 'prod'
  return ''
}

function kbHasAddressIntent(question) {
  return /地址|链接|入口|页面|后台|配置|url|URL|乐搭|leda|模板|模版|跳转|Apollo|apollo|Redis|redis|接口/.test(
    String(question || '')
  )
}

function kbAddressPreferredType(question) {
  const q = String(question || '')
  if (/接口|api|rpc|jsonrpc|service|controller|\/com\.|\/api\/|get[A-Z][A-Za-z0-9_]*|[A-Za-z0-9_.]+\/[A-Za-z0-9_]+/i.test(q)) {
    return 'api'
  }
  if (/\bredis\b|redis\s*key|缓存\s*(?:key|地址|实例|库|db)|cache\s*(?:key|db|redis)/i.test(q)) return 'redis'
  if (/数据库|库表|库名|表名|mysql|schema|db\d+/i.test(q)) return 'db'
  if (/地址|链接|url|入口|页面地址|配置地址|乐搭|leda|跳转/i.test(q)) return 'url'
  return ''
}

function kbAddressTypeMatches(row, preferredType) {
  if (!preferredType) return true
  if (preferredType === 'api') return row.type === 'api'
  if (preferredType === 'redis') return row.type === 'redis' || row.type === 'db'
  if (preferredType === 'db') return row.type === 'db'
  if (preferredType === 'url') return row.type === 'url' || row.type === 'api'
  return true
}

function kbStripAddressTail(value) {
  return String(value || '')
    .trim()
    .replace(/[。；，、]+$/g, '')
}

function kbCleanAddressLabel(label) {
  return String(label || '')
    .replace(/^\s*[-*]\s+/, '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/^#+\s*/, '')
    .trim()
}

function kbIsGeneratedIngestMetaLabel(label) {
  return /^(?:类型|来源|应用|识别原因|别名\/关键词|环境|地址类型|代码\/API|库表|去重指纹)$/i.test(
    String(label || '').trim()
  )
}

function kbNormalizeAddressForCompare(value) {
  return kbStripAddressTail(value)
    .replace(/^\/+/, '')
    .replace(/[）)\]}]+$/g, '')
    .toLowerCase()
}

function kbExtractAddressValue(rawValue) {
  let value = kbStripAddressTail(rawValue)
  const mdLink = value.match(/^\[[^\]]+\]\(([^)]+)\)/)
  if (mdLink?.[1]) value = mdLink[1].trim()
  const url = value.match(/^https?:\/\/[^\s<>"'`]+/i)
  if (url?.[0]) return kbStripAddressTail(url[0])
  const api = value.match(/^\/[A-Za-z0-9_.~:/?#@!$&'()*+,;=%-]+/)
  if (api?.[0]) return kbStripAddressTail(api[0])
  const rpc = value.match(/^[a-z][\w$]*(?:\.[A-Za-z_][\w$]*){3,}\/[A-Za-z_][\w$]*/i)
  if (rpc?.[0]) return kbStripAddressTail(rpc[0])
  return value
}

function kbParseAddressRowLine(line, sourceFile, section = '') {
  const normalized = String(line || '')
    .trim()
    .replace(/^>\s?/, '')
  const m = normalized.match(/^\s*(?:[-*]\s+)?(.+?)[：:]\s*(.+)$/)
  if (!m) return null
  const label = kbCleanAddressLabel(m[1])
  if (kbIsGeneratedIngestMetaLabel(label)) return null
  const address = kbExtractAddressValue(m[2])
  if (!label || !kbLooksLikeAddress(address)) return null
  return {
    label,
    address,
    sourceFile,
    section,
    env: kbExtractEnv(`${label} ${address}`),
    type: kbAddressType(address)
  }
}

function kbExtractAddressRowsFromText(body, sourceFile = '') {
  const rows = []
  const seen = new Set()
  let section = ''
  for (const line of String(body || '').split('\n')) {
    const heading = line.match(/^#{2,6}\s+(.+)$/)
    if (heading) {
      section = heading[1].trim()
      continue
    }
    const row = kbParseAddressRowLine(line, sourceFile, section)
    if (!row) continue
    const key = `${row.label}\u0000${row.address}\u0000${row.sourceFile}`
    if (seen.has(key)) continue
    seen.add(key)
    rows.push(row)
  }
  return rows
}

function kbExtractAddressRows(body, sourceFile) {
  return kbExtractAddressRowsFromText(body, sourceFile)
}

function kbExtractWikiLinks(body) {
  const out = []
  const re = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g
  let m
  while ((m = re.exec(String(body || ''))) !== null) out.push(m[1].trim())
  return kbUnique(out)
}

function kbNoteAliases(name, body, fm) {
  const base = path.basename(name, '.md')
  return kbUnique([
    name,
    base,
    kbFirstHeading(body).replace(/^#+\s*/, ''),
    kbFmScalar(fm, 'reusable_question'),
    kbFmScalar(fm, 'question_norm'),
    ...kbFmList(fm, 'aliases')
  ])
}

function kbParseConcreteIds(fm) {
  const lines = String(fm || '').split('\n')
  const idx = lines.findIndex((l) => l.trim().startsWith('concrete_ids:'))
  if (idx === -1) return []
  const ids = []
  for (let j = idx + 1; j < lines.length; j++) {
    const line = lines[j]
    if (/^\s*-\s+/.test(line)) {
      const mm = line.match(/-\s*["']?([^"'\s]+)["']?/)
      if (mm) ids.push(mm[1])
    } else if (/^\S/.test(line)) break
  }
  return ids
}

function kbParseVariables(fm) {
  const ids = kbParseConcreteIds(fm)
  const variableNames = kbFmList(fm, 'variables')
  const map = new Map()
  if (variableNames.length && ids.length) {
    for (let i = 0; i < Math.min(variableNames.length, ids.length); i++) {
      map.set(variableNames[i], ids[i])
    }
  }
  return map
}

function kbExtractPlaceholderNames(text) {
  const out = new Set()
  const re = /\{([a-zA-Z][\w-]*)\}|:([a-zA-Z][\w-]*)\b/g
  let m
  while ((m = re.exec(String(text || ''))) !== null) {
    out.add(m[1] || m[2])
  }
  return [...out]
}

function kbInferQuestionVariables(question) {
  const q = String(question || '')
  const out = new Map()
  const patterns = [
    ['activity_id', /(?:activity_id|game_id|活动|玩法)[^\d]{0,12}(\d{2,8})/i],
    ['user_id', /(?:user_id|用户|会员|uid)[^\d]{0,12}(\d{2,8})/i],
    ['order_no', /(?:order_no|订单|订单号)[^\d]{0,12}([A-Za-z0-9_-]{6,64})/i]
  ]
  for (const [name, re] of patterns) {
    const m = q.match(re)
    if (m?.[1]) out.set(name, m[1])
  }
  return out
}

function kbBuildVariableSubstMap(oldVarMap, currentQuestion, body) {
  const current = kbInferQuestionVariables(currentQuestion)
  const ids = kbExtractIds(currentQuestion)
  if (!current.has('activity_id') && ids.length === 1) current.set('activity_id', ids[0])
  if (!current.has('user_id') && /用户|会员|乐币|积分|user/i.test(currentQuestion) && ids.length === 1) {
    current.set('user_id', ids[0])
  }
  const placeholders = new Set([
    ...kbExtractPlaceholderNames(body),
    ...oldVarMap.keys(),
    ...current.keys()
  ])
  const map = new Map()
  for (const name of placeholders) {
    const next = current.get(name)
    if (!next) continue
    const old = oldVarMap.get(name)
    if (old) map.set(old, next)
    map.set(`{${name}}`, next)
    map.set(`:${name}`, next)
  }
  return map
}

function kbExtractBulletLines(mdBody) {
  const ingestBullets = kbExtractRelevantIngestBullets(mdBody)
  if (ingestBullets.length) return ingestBullets
  let sec = kbExtractSection(mdBody, '## 要点条列（从结论自动整理）')
  if (!sec) sec = kbExtractSection(mdBody, '## 要点条列')
  if (!sec) sec = kbExtractSection(mdBody, '## 核心要点')
  if (!sec) sec = kbExtractSection(mdBody, '## 业务规则摘要')
  if (!sec) sec = kbExtractSection(mdBody, '## 待澄清')
  if (!sec) sec = kbExtractSection(mdBody, '## 复用描述')
  const lines = []
  for (const line of sec.split('\n')) {
    const mm =
      line.match(/^\s*-\s+(.+)$/) ||
      line.match(/^\s*>\s*-\s+(.+)$/) ||
      line.match(/^\s*>\s+-\s+(.+)$/)
    if (mm) lines.push(mm[1].trim())
  }
  if (lines.length) return lines

  const body = String(mdBody || '').replace(/```[\s\S]*?```/g, '\n')
  for (const line of body.split('\n')) {
    const t = line.trim()
    if (!t || /^#{1,6}\s+/.test(t) || /^>\s*\[!/.test(t)) continue
    const mm =
      t.match(/^-\s+(.+)$/) ||
      t.match(/^>\s*-\s+(.+)$/) ||
      t.match(/^>\s*(.{12,220})$/)
    if (!mm) continue
    const item = mm[1].trim()
    if (item && !lines.includes(item)) lines.push(item)
    if (lines.length >= 12) break
  }
  if (lines.length) return lines

  const paragraphs = body
    .split(/\n{2,}/)
    .map((x) => x.replace(/^>\s?/gm, '').trim())
    .filter((x) => x.length >= 12 && x.length <= 260 && !x.includes('|---'))
  return paragraphs.slice(0, 6)
}

function kbExtractRelevantIngestBullets(mdBody, question = '') {
  const sec = kbExtractSection(mdBody, KB_INGEST_RECORD_HEADING)
  if (!sec) return []
  const records = sec.split(/\n(?=###\s+)/).map((x) => x.trim()).filter(Boolean)
  if (!records.length) return []
  const qTokens = kbTokenize(question)
  let best = ''
  let bestScore = -1
  for (const record of records) {
    const tokenMap = kbWeightedTokenMap([{ text: record, weight: 1 }])
    const score = question ? kbTokenOverlapScore(qTokens, tokenMap).score : 0
    if (score > bestScore) {
      best = record
      bestScore = score
    }
  }
  const chosen = best || records[0]
  const lines = []
  for (const line of chosen.split('\n')) {
    const t = line.trim()
    if (!t || /^###\s+/.test(t) || /^```/.test(t)) continue
    const mm = t.match(/^-\s+(.+)$/)
    if (mm) lines.push(mm[1].trim())
    if (lines.length >= 8) break
  }
  return lines
}

function kbExtractSearchTexts(fm, body, fallbackName = '') {
  return [
    kbFmScalar(fm, 'reusable_question'),
    kbFmScalar(fm, 'question_norm'),
    kbFirstHeading(body),
    fallbackName ? path.basename(fallbackName, '.md') : '',
    kbExtractSection(body, '## 复用描述（抽象后）'),
    kbExtractSection(body, '## 复用描述'),
    kbExtractSection(body, KB_INGEST_RECORD_HEADING),
    kbExtractSection(body, '## 原始提问'),
    kbFmList(fm, 'aliases').join(' '),
    kbFmList(fm, 'tags').join(' '),
    kbFmList(fm, 'entities').join(' ')
  ].filter((x) => String(x || '').trim())
}

function kbExtractFullSearchText(fm, body, fallbackName = '') {
  return [
    ...kbExtractSearchTexts(fm, body, fallbackName),
    kbExtractSection(body, KB_INGEST_RECORD_HEADING),
    kbExtractSection(body, '## 要点条列'),
    kbExtractSection(body, '## 核心要点'),
    kbExtractSection(body, '## 业务规则摘要'),
    kbExtractSection(body, '## 排查建议'),
    kbExtractSection(body, '## 排查 SQL'),
    kbExtractSection(body, '## 关联路径'),
    String(body || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .slice(0, 12000)
  ].filter((x) => String(x || '').trim())
}

function kbNoteCanReuse(fm) {
  const source = kbFmScalar(fm, 'source')
  const status = kbFmScalar(fm, 'kb_status') || kbFmScalar(fm, 'status')
  if (/^(archived|deprecated|disabled|草稿废弃)$/i.test(status)) return false
  if (kbFrontmatterFlag(fm, 'reusable', false)) return true
  if (!String(fm || '').trim()) return true
  return ['agent-analysis-ui', 'manual', 'requirement-intake'].includes(source)
}

function kbAppMatches(fm, app) {
  const noteApp = kbFmScalar(fm, 'app')
  const apps = kbFmList(fm, 'apps')
  const candidates = [noteApp, ...apps].map((x) => String(x || '').trim()).filter(Boolean)
  if (!candidates.length) return true
  if (!app) return true
  return candidates.some((x) => {
    if (x === app || x === '*' || x === '通用' || x === '待补充') return true
    if (/^\(.+\)$/.test(x)) return true
    return false
  })
}

function kbBestQuestionScore(question, texts) {
  const qNorm = kbNormalizeQuestion(question)
  const qMasked = kbMaskDigitsAndNoise(question)
  let exact = false
  let matchType = ''
  let fuzzy = 0
  for (const text of texts) {
    const t = String(text || '').trim()
    if (!t) continue
    if (t === qNorm || kbNormalizeQuestion(t) === qNorm) {
      exact = true
      if (!matchType) matchType = 'normalized-exact'
    } else if (kbMaskDigitsAndNoise(t) === qMasked) {
      exact = true
      if (!matchType) matchType = 'digit-masked-exact'
    }
    const s = kbQuestionSimilarity(question, t)
    if (s > fuzzy) fuzzy = s
  }
  return { exact, fuzzy, matchType: exact ? matchType || 'exact' : 'fuzzy' }
}

function kbBuildSubstMap(oldIds, newIds) {
  const map = new Map()
  const ou = [...new Set(oldIds)].filter(Boolean)
  const nu = [...new Set(newIds)].filter(Boolean)
  if (nu.length === 1 && ou.length) {
    for (const o of ou) map.set(o, nu[0])
  } else if (nu.length > 1 && ou.length === nu.length) {
    const a = [...ou].sort()
    const b = [...nu].sort()
    for (let i = 0; i < a.length; i++) map.set(a[i], b[i])
  }
  return map
}

function kbApplySubstMap(text, map) {
  let out = String(text)
  const keys = [...map.keys()].sort((a, b) => b.length - a.length)
  for (const k of keys) {
    const v = map.get(k)
    if (!v) continue
    out = out.split(k).join(v)
  }
  return out
}

function kbExtractSqlBlocksSubst(mdBody, subst) {
  const re = /```sql\n([\s\S]*?)```/gi
  const out = []
  let m
  while ((m = re.exec(mdBody)) !== null) {
    const code = subst(m[1].trim())
    if (!code) continue
    const parts = code.split(/\n\n+/).map((s) => s.trim()).filter(Boolean)
    out.push({
      database: 'mysql',
      tables: [],
      description: '来自知识库（数字已按当前提问替换）',
      statements: parts.length ? parts : [code]
    })
  }
  return out
}

function kbSourceMeta(item) {
  return {
    file: item.name,
    score: Number(item.score.toFixed(4)),
    matchType: item.matchType,
    similarity: Number(item.fuzzyScore.toFixed(4)),
    matchedTerms: item.matchedTerms.slice(0, 10),
    reason: item.reason
  }
}

function kbBuildCombinedAnalysis(matches, subst) {
  const blocks = []
  for (const item of matches) {
    let bullets = kbExtractBulletLines(item.body).map(subst).filter(Boolean)
    if (!bullets.length) continue
    bullets = bullets.slice(0, matches.length > 1 ? 8 : 12)
    if (matches.length === 1) {
      blocks.push(bullets.join('\n\n'))
    } else {
      blocks.push(`### ${path.basename(item.name, '.md')}\n\n${bullets.join('\n\n')}`)
    }
  }
  return blocks.join('\n\n')
}

function kbPrepareAddressRows(rows, synonymMap) {
  return rows.map((row) => {
    return {
      ...row,
      labelTokenMap: kbWeightedTokenMap([
        { text: kbExpandTextWithSynonyms(row.label, synonymMap), weight: 5 },
        { text: kbExpandTextWithSynonyms(row.section, synonymMap), weight: 0.7 },
        { text: kbExpandTextWithSynonyms(path.basename(row.sourceFile, '.md'), synonymMap), weight: 0.5 }
      ]),
      addressTokenMap: kbWeightedTokenMap([{ text: row.address, weight: 0.2 }])
    }
  })
}

function kbScoreAddressRow(row, queryProfile, synonymMap) {
  const question = queryProfile.text || ''
  const expandedQuestion = queryProfile.expandedText || question
  const queryTokens = queryProfile.tokens || kbTokenize(expandedQuestion)
  const questionEnv = queryProfile.env || ''
  const preferredType = queryProfile.preferredAddressType || ''
  const labelText = `${row.section || ''} ${row.label}`.trim()
  const labelOverlap = kbTokenOverlapScore(queryTokens, row.labelTokenMap)
  const addressOverlap = kbTokenOverlapScore(queryTokens, row.addressTokenMap)
  const similarity = Math.max(kbQuestionSimilarity(question, labelText), kbQuestionSimilarity(question, row.label))
  const expandedSimilarity = kbQuestionSimilarity(expandedQuestion, row.label)
  const synonymScore = kbSynonymCrossMatchScore(question, row.label, synonymMap)
  const qMasked = kbMaskDigitsAndNoise(question)
  const labelMasked = kbMaskDigitsAndNoise(row.label)
  const exactLike = Boolean(
    qMasked &&
      labelMasked &&
      (qMasked === labelMasked || labelMasked.includes(qMasked) || qMasked.includes(labelMasked))
  )
  const normalizedQuestionAddress = kbNormalizeAddressForCompare(question)
  const normalizedRowAddress = kbNormalizeAddressForCompare(row.address)
  const shorterAddressLength = Math.min(normalizedQuestionAddress.length, normalizedRowAddress.length)
  const longerAddressLength = Math.max(normalizedQuestionAddress.length, normalizedRowAddress.length)
  const addressContainsLike = Boolean(
    shorterAddressLength >= 16 &&
      shorterAddressLength / Math.max(1, longerAddressLength) >= 0.55 &&
      (normalizedQuestionAddress.includes(normalizedRowAddress) ||
        normalizedRowAddress.includes(normalizedQuestionAddress))
  )
  const addressExactLike = Boolean(
    normalizedQuestionAddress &&
      normalizedRowAddress &&
      (normalizedQuestionAddress === normalizedRowAddress || addressContainsLike)
  )
  let envScore = 0
  if (questionEnv) {
    if (row.env === questionEnv) envScore = 0.18
    else if (row.env) envScore = -0.2
  }
  let typeScore = 0
  if (preferredType) {
    typeScore = kbAddressTypeMatches(row, preferredType) ? 0.2 : -0.45
  }
  const score = Math.max(
    0,
    Math.min(
      1,
      labelOverlap.score * 0.62 +
        similarity * 0.16 +
        expandedSimilarity * 0.04 +
        addressOverlap.score * 0.05 +
        synonymScore +
        (exactLike ? 0.22 : 0) +
        (addressExactLike ? 0.52 : 0) +
        envScore +
        typeScore
    )
  )
  const reasonParts = []
  if (labelOverlap.matchedTerms.length) {
    reasonParts.push(`命中关键词：${labelOverlap.matchedTerms.slice(0, 6).join('、')}`)
  }
  if (questionEnv && row.env === questionEnv) reasonParts.push(`环境匹配：${questionEnv}`)
  if (preferredType && kbAddressTypeMatches(row, preferredType)) reasonParts.push(`类型匹配：${preferredType}`)
  if (synonymScore) reasonParts.push('同义词别名匹配')
  if (exactLike) reasonParts.push('名称近似完全匹配')
  if (addressExactLike) reasonParts.push('地址精确匹配')
  return {
    ...row,
    score,
    exactLike,
    addressExactLike,
    preferredType,
    matchedTerms: labelOverlap.matchedTerms,
    reason: reasonParts.join('；') || '名称与地址映射匹配'
  }
}

function kbEnvSortOrder(env) {
  const order = { sit: 1, fat: 2, uat: 3, prod: 4 }
  return order[String(env || '').toLowerCase()] || 9
}

function kbSortAddressRows(scoredRows, questionEnv) {
  return [...scoredRows].sort((a, b) => {
    const addressExactDelta = Number(Boolean(b.addressExactLike)) - Number(Boolean(a.addressExactLike))
    if (addressExactDelta) return addressExactDelta
    const exactDelta = Number(Boolean(b.exactLike)) - Number(Boolean(a.exactLike))
    if (exactDelta) return exactDelta
    if (questionEnv) {
      const envMatchDelta = Number(b.env === questionEnv) - Number(a.env === questionEnv)
      if (envMatchDelta) return envMatchDelta
    }
    if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score
    const envDelta = Number(Boolean(b.env)) - Number(Boolean(a.env))
    if (envDelta) return envDelta
    const envOrderDelta = kbEnvSortOrder(a.env) - kbEnvSortOrder(b.env)
    if (envOrderDelta) return envOrderDelta
    const sourceDelta = a.sourceFile.localeCompare(b.sourceFile)
    if (sourceDelta) return sourceDelta
    return a.label.localeCompare(b.label)
  })
}

function kbPickAddressMatches(scoredRows, queryProfile) {
  if (!scoredRows.length) return null
  const addressIntent = queryProfile.addressIntent
  const threshold = addressIntent ? 0.46 : 0.74
  const questionEnv = queryProfile.env || ''
  const preferredType = queryProfile.preferredAddressType || ''
  const candidates = preferredType
    ? scoredRows.filter((row) => kbAddressTypeMatches(row, preferredType))
    : scoredRows
  const sorted = kbSortAddressRows(candidates, questionEnv)
  const best = sorted[0]
  if (!best || best.score < threshold) return null
  return sorted.filter((row) => row.score >= threshold).slice(0, 3)
}

function kbAddressMatchMeta(row) {
  return {
    label: row.label,
    address: row.address,
    sourceFile: row.sourceFile,
    score: Number(row.score.toFixed(4)),
    reason: row.reason,
    type: row.type
  }
}

function kbIngestHash(content) {
  return createHash('sha1').update(String(content || '').trim()).digest('hex').slice(0, 12)
}

function kbEscapeRegExp(text) {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function kbMdOneLine(value, max = 180) {
  const s = String(value || '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

function kbMdTableCell(value) {
  return kbMdOneLine(value, 220).replace(/\|/g, '\\|')
}

function kbFirstNonEmptyLine(value) {
  return (
    String(value || '')
      .split(/\r?\n/)
      .map((x) => x.trim())
      .find(Boolean) || ''
  )
}

function kbExtractUrls(text) {
  const out = []
  const re = /https?:\/\/[^\s<>"'`]+/gi
  let m
  while ((m = re.exec(String(text || ''))) !== null) {
    out.push(m[0].replace(/[，。；、）)\]}]+$/u, ''))
    if (out.length >= 12) break
  }
  return kbUnique(out)
}

function kbExtractCodeTokens(text) {
  const t = String(text || '')
  const out = []
  const patterns = [
    /\b[a-z][\w$]*(?:\.[A-Za-z_][\w$]*){3,}\/[A-Za-z_][\w$]*\b/gi,
    /\b[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z0-9_.*-]+(?:\.[A-Za-z0-9_.*-]+)*\b/g,
    /\b[A-Z][A-Za-z0-9_$]{3,}(?:Controller|Service|ServiceImpl|Manager|Api|Client|Handler|Mapper|Repository|VO|DTO|Cmd|Enum|Config|Util|Test)?\b/g,
    /\/[A-Za-z0-9_.~:/?#@!$&'()*+,;=%-]{5,}/g
  ]
  for (const re of patterns) {
    let m
    while ((m = re.exec(t)) !== null) out.push(m[0])
  }
  return kbUnique(out).slice(0, 16)
}

function kbExtractSqlTableNames(text) {
  const out = []
  const re = /\b(?:from|join|update|into|table)\s+`?([A-Za-z_][\w]*)(?:`?\.`?([A-Za-z_][\w]*))?`?/gi
  let m
  while ((m = re.exec(String(text || ''))) !== null) out.push(m[2] || m[1])
  return kbUnique(out).slice(0, 12)
}

function kbBuildKnowledgeProfile(text, options = {}) {
  const raw = String(text || '').trim()
  const category = options.category || kbInferIngestCategory(raw, options.source || '')
  const title = options.title || kbIngestTitle(raw, category)
  const aliases = kbUnique([...(options.aliases || []), ...kbIngestAliases(raw, title)])
  const addressRows = kbExtractAddressRowsFromText(raw, options.sourceFile || '')
  const codeTokens = kbExtractCodeTokens(raw)
  const sqlTables = kbExtractSqlTableNames(raw)
  const ids = kbExtractIds(raw)
  const env = kbExtractEnv(raw)
  const preferredAddressType = kbAddressPreferredType(raw)
  const addressIntent = kbHasAddressIntent(raw) || addressRows.length > 0 || Boolean(preferredAddressType)
  const searchText = [
    title,
    raw,
    aliases.join(' '),
    addressRows.map((row) => `${row.label} ${row.address} ${row.type} ${row.env}`).join('\n'),
    codeTokens.join(' '),
    sqlTables.join(' ')
  ]
    .filter(Boolean)
    .join('\n')
  const expandedText = kbExpandTextWithSynonyms(searchText, options.synonymMap)
  const tokens = kbTokenize(expandedText)
  return {
    text: raw,
    category,
    title,
    aliases,
    env,
    addressIntent,
    preferredAddressType,
    addressRows,
    codeTokens,
    sqlTables,
    ids,
    expandedText,
    tokens
  }
}

function kbInferIngestCategory(content, source = '') {
  const text = String(content || '')
  const lower = text.toLowerCase()
  const urls = kbExtractUrls(text)
  const addressRows = kbExtractAddressRowsFromText(text)
  const hasSql =
    /```sql/i.test(text) ||
    /\b(select|with|update|insert|delete)\b[\s\S]{0,120}\b(from|where|join|set|into)\b/i.test(text) ||
    /分库|分表|库表|表后缀|schema|SQL|sql/.test(text)
  if (hasSql) {
    return {
      key: 'query-template',
      label: '查询模板',
      dir: '查询模板',
      reason: '识别到 SQL、库表或分库分表信息'
    }
  }
  if (/需求输入|一句话变更点|影响范围|发布前|风险接受|灰度范围|回滚方式|P0|P1|必测链路|技术方案链接|兼容口径/.test(text)) {
    return {
      key: 'requirement-intake',
      label: '需求输入模板',
      dir: '规范',
      preferredRelPath: path.join('规范', '测试需求输入模板.md'),
      reason: '识别到需求前置输入、发布前口径或测试协作模板'
    }
  }
  if (/稳定测试数据|测试数据|userId|storeId|merchantId|cityId|门店|商户|活动 ID|活动ID|模板|资源位|清理方式|禁用|SIT|UAT/i.test(text)) {
    return {
      key: 'stable-test-data',
      label: '稳定测试数据',
      dir: '测试经验',
      preferredRelPath: path.join('测试经验', '稳定测试数据清单模板.md'),
      reason: '识别到可复用测试数据、门店、商户、活动、模板或清理方式'
    }
  }
  if (
    urls.length ||
    addressRows.some((row) => ['url', 'redis', 'db'].includes(row.type)) ||
    /地址|链接|入口|后台|乐搭|leda|模板|模版|配置地址|页面地址|Apollo|apollo|Redis|redis/.test(text)
  ) {
    return {
      key: 'address-mapping',
      label: '配置地址',
      dir: '',
      preferredRelPath: KB_INGEST_ADDRESS_RELPATH,
      reason: '识别到地址、后台入口、乐搭模板或配置映射'
    }
  }
  if (
    /缺陷|线上|prod|PROD|bug|BUG|测试边界|兼容|用例|回归|边界|风险|老活动|老数据|新老|历史数据/.test(text)
  ) {
    return {
      key: 'test-experience',
      label: '测试经验',
      dir: '测试经验',
      reason: '识别到线上缺陷、兼容性、测试边界或用例风险'
    }
  }
  if (/规则|结算|清分|发奖|领奖|退款|权益|状态机|业务线|口径|计算|幂等/.test(text)) {
    return {
      key: 'domain-rule',
      label: '业务规则',
      dir: '业务规则',
      reason: '识别到稳定业务规则、结算或状态口径'
    }
  }
  if (/traceId|trace_id|日志|报错|异常|排查|告警|超时|接口失败|错误码|链路|SLS|网关日志/i.test(text)) {
    return {
      key: 'troubleshooting',
      label: '排查手册',
      dir: '排查手册',
      reason: '识别到排查步骤、日志、错误码或链路证据'
    }
  }
  if (/Controller|Service|Mapper|Repository|接口|类|方法|代码|入口|调用链|仓库|分支|commit/i.test(text)) {
    return {
      key: 'code-map',
      label: '代码地图',
      dir: '代码地图',
      reason: '识别到代码入口、类名、接口或调用链'
    }
  }
  if (/别名|同义词|alias|aliases|又叫|也叫|模版|模板/i.test(text)) {
    return {
      key: 'synonym',
      label: '同义词别名',
      dir: '规范',
      preferredRelPath: path.join('规范', '知识库同义词与别名.md'),
      reason: '识别到别名或同义词维护内容'
    }
  }
  return {
    key: 'inbox',
    label: '待归档',
    dir: '_待归档',
    preferredRelPath: KB_INGEST_INBOX_RELPATH,
    reason: '未能稳定识别知识类型，先进入待归档收件箱'
  }
}

function kbIngestTitle(content, category) {
  const lines = String(content || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  const labeled = lines
    .map((line) => line.match(/^(?:问题|主题|标题|名称|结论|场景|接口|SQL|sql)[:：]\s*(.+)$/)?.[1]?.trim())
    .find(Boolean)
  const first = labeled || lines.find((line) => !/^[-*#>`|]/.test(line)) || lines[0] || category.label || '知识增量'
  return kbMdOneLine(first, 48).replace(/^#+\s*/, '') || '知识增量'
}

function kbIngestAliases(content, title) {
  const text = String(content || '')
  const explicit = []
  const aliasLine = text.match(/(?:别名|同义词|aliases?)[:：]\s*([^\n]+)/i)
  if (aliasLine?.[1]) {
    explicit.push(...aliasLine[1].split(/[、,，/]/).map((x) => x.trim()).filter(Boolean))
  }
  const envs = []
  for (const env of ['sit', 'uat', 'fat', 'prod']) {
    if (new RegExp(`(^|[^a-z0-9])${env}([^a-z0-9]|$)`, 'i').test(text)) envs.push(env.toUpperCase())
  }
  const tokens = kbTokenize(`${title} ${text}`)
    .filter((token) => token.length >= 2 && token.length <= 18)
    .filter((token) => !/^\d+$/.test(token))
    .slice(0, 12)
  return kbUnique([...explicit, ...envs, ...tokens]).slice(0, 16)
}

function kbExtractConclusionLines(content) {
  const text = String(content || '').trim()
  const lines = text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  const picked = []
  for (const line of lines) {
    const cleaned = line.replace(/^[-*>#\s]+/, '').trim()
    if (!cleaned) continue
    if (/^(问题|主题|标题|标签|来源|证据|结论|原因|影响|边界|预期|实际|SQL|sql)[:：]/.test(cleaned)) {
      picked.push(cleaned)
    } else if (/[。；;]|应该|需要|必须|不能|避免|风险|兼容|兜底|幂等|超时|回显|接口|字段/.test(cleaned)) {
      picked.push(cleaned)
    }
    if (picked.length >= 8) break
  }
  if (picked.length) return kbUnique(picked).slice(0, 8)
  return [kbMdOneLine(text, 220)].filter(Boolean)
}

function kbIngestAddressLines(content, profile = null) {
  const text = String(content || '')
  const rows = profile?.addressRows?.length ? profile.addressRows : kbExtractAddressRowsFromText(text)
  const out = []
  for (const row of rows) {
    out.push(`- ${kbMdOneLine(row.label, 80)}：${row.address}`)
  }
  const seenAddresses = new Set(rows.map((row) => kbNormalizeAddressForCompare(row.address)))
  const urls = kbExtractUrls(text)
  for (const url of urls) {
    const normalizedUrl = kbNormalizeAddressForCompare(url)
    if (seenAddresses.has(normalizedUrl)) continue
    const line = text.split(/\r?\n/).find((x) => x.includes(url)) || ''
    const labelMatch =
      line.match(/^\s*[-*]?\s*([^：:\n]{2,80})[：:]\s*https?:\/\//i) ||
      line.match(/(?:名称|页面|地址|链接|入口)[:：]\s*([^，。\n]{2,80})/i)
    const label = kbMdOneLine(labelMatch?.[1] || kbIngestTitle(text, { label: '地址' }), 60)
    out.push(`- ${label}：${url}`)
  }
  return kbUnique(out)
}

function kbIngestSqlBlock(content) {
  const text = String(content || '').trim()
  const fenced = text.match(/```sql\s*([\s\S]*?)```/i)
  if (fenced?.[1]?.trim()) return fenced[1].trim()
  const lower = text.toLowerCase()
  const firstSql = lower.search(/\b(select|with|update|insert|delete)\b/)
  if (firstSql === -1) return ''
  return text.slice(firstSql).trim()
}

function kbBuildIngestAppendMarkdown({ content, category, title, aliases, source, app, currentPath, profile = null }) {
  const hash = kbIngestHash(content)
  const date = new Date().toISOString().slice(0, 10)
  const lines = []
  lines.push(`### ${date} ${title}`)
  lines.push('')
  lines.push(`- **类型：** ${category.label}`)
  if (source) lines.push(`- **来源：** ${source}`)
  if (app) lines.push(`- **应用：** ${app}`)
  lines.push(`- **识别原因：** ${category.reason}`)
  if (aliases.length) lines.push(`- **别名/关键词：** ${aliases.slice(0, 10).join('、')}`)
  if (profile?.env) lines.push(`- **环境：** ${profile.env.toUpperCase()}`)
  if (profile?.preferredAddressType) lines.push(`- **地址类型：** ${profile.preferredAddressType}`)
  if (profile?.codeTokens?.length) lines.push(`- **代码/API：** ${profile.codeTokens.slice(0, 8).join('、')}`)
  if (profile?.sqlTables?.length) lines.push(`- **库表：** ${profile.sqlTables.slice(0, 8).join('、')}`)
  lines.push(`- **去重指纹：** ${hash}`)
  const addressLines = kbIngestAddressLines(content, profile)
  if (addressLines.length) {
    lines.push('')
    lines.push('#### 地址映射')
    lines.push(...addressLines)
  }
  const conclusions = kbExtractConclusionLines(content)
  if (conclusions.length) {
    lines.push('')
    lines.push('#### 核心沉淀')
    for (const item of conclusions) lines.push(`- ${item}`)
  }
  const sql = kbIngestSqlBlock(content)
  if (sql) {
    lines.push('')
    lines.push('#### SQL')
    lines.push('```sql')
    lines.push(sql)
    lines.push('```')
  }
  lines.push('')
  lines.push('#### 原始输入')
  lines.push('```text')
  lines.push(String(content || '').trim())
  lines.push('```')
  if (currentPath) {
    lines.push('')
    lines.push(`来源笔记：${currentPath}`)
  }
  return lines.join('\n').trim()
}

function kbBuildIngestNewNote({ content, category, title, aliases, source, app, profile = null }) {
  const date = new Date().toISOString().slice(0, 10)
  const body = kbBuildIngestAppendMarkdown({ content, category, title, aliases, source, app, profile })
  return [
    `# ${title}`,
    '',
    '> [!abstract] 一页纵览',
    `> - **主题：** ${title}`,
    `> - **类型：** ${category.label}`,
    `> - **状态：** active，${date} 由知识增量入口沉淀。`,
    '',
    '> [!tip] 复用要诀',
    '> 后续遇到同类问题时，优先复用本页的结论、边界、SQL 或地址映射，再补充新证据。',
    '',
    '---',
    '',
    '## 复用描述（抽象后）',
    '',
    kbMdOneLine(kbFirstNonEmptyLine(content), 220) || '待补充。',
    '',
    KB_INGEST_RECORD_HEADING,
    '',
    body
  ].join('\n').trim()
}

function kbTargetFilenameForIngest(category, title) {
  if (category.preferredRelPath) return category.preferredRelPath
  const dir = String(category.dir || '').trim()
  const filename = safeKnowledgeBaseFilename(`${kbSlugTitle(title)}.md`)
  return dir ? path.join(dir, filename) : filename
}

function kbReadFingerprintExists(markdown, hash) {
  return Boolean(hash && String(markdown || '').includes(`**去重指纹：** ${hash}`))
}

function kbInsertIngestBlock(existing, appendMarkdown) {
  const normalized = String(existing || '').trimEnd()
  const block = String(appendMarkdown || '').trim()
  if (!normalized) return `${block}\n`
  if (normalized.includes(KB_INGEST_RECORD_HEADING)) {
    const insert = `${KB_INGEST_RECORD_HEADING}\n\n${block}\n\n`
    return normalized.replace(KB_INGEST_RECORD_HEADING, insert).trimEnd() + '\n'
  }
  return `${normalized}\n\n${KB_INGEST_RECORD_HEADING}\n\n${block}\n`
}

function kbBuildAddressAnalysis(rows) {
  const list = Array.isArray(rows) ? rows : [rows]
  return list
    .map((row) =>
      [
        `**名称：** ${row.label}`,
        `**地址：** ${row.address}`,
        `**来源：** ${row.sourceFile}`,
        `**说明：** ${row.reason}`
      ].join('\n')
    )
    .join('\n\n')
}

export function createKnowledgeBaseService({ kbDir, archiveDir }) {
  const rootDir = path.resolve(kbDir)
  const duplicateArchiveDir = path.resolve(archiveDir || path.join(rootDir, '_归档重复'))
  let reuseIndexCache = null

  async function listMarkdownFiles(root = rootDir, options = {}) {
    const recursive = options.recursive !== false
    const includeArchive = options.includeArchive === true
    const resolvedRoot = path.resolve(root)
    const archiveRoot = path.resolve(duplicateArchiveDir)
    const out = []

    async function walk(dir) {
      let entries = []
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (entry.name === '.DS_Store') continue
        const full = path.resolve(dir, entry.name)
        if (!kbIsInside(resolvedRoot, full)) continue
        if (entry.isDirectory()) {
          if (entry.name.startsWith('.') || (!includeArchive && kbIsInside(archiveRoot, full))) continue
          if (recursive) await walk(full)
          continue
        }
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue
        out.push({
          name: entry.name,
          relPath: path.relative(resolvedRoot, full),
          full
        })
      }
    }

    if (existsSync(resolvedRoot)) await walk(resolvedRoot)
    return out.sort((a, b) => a.relPath.localeCompare(b.relPath))
  }

  function invalidateReuseIndex() {
    reuseIndexCache = null
  }

  function canonicalFilename(markdown, fallbackName) {
    const { fm, body } = kbSplitFrontmatter(markdown)
    const app = kbFmScalar(fm, 'app')
    const reusable = kbFmScalar(fm, 'reusable_question')
    const original = kbExtractSection(body, '## 原始提问')
    const title = reusable || original || kbFirstHeading(body) || fallbackName || 'knowledge-note'
    const appPart = app ? `${kbSlugTitle(app)}-` : ''
    return safeKnowledgeBaseFilename(`${appPart}${kbSlugTitle(title)}.md`)
  }

  function normalizeMarkdown(markdown) {
    const raw = kbCollapseWhitespace(markdown)
    const { fm, body } = kbSplitFrontmatter(raw)
    const normalizedBody = kbCollapseWhitespace(body)
    if (!fm) return `${normalizedBody}\n`
    const normalizedFm = fm
      .split('\n')
      .map((line) => line.trimEnd())
      .filter((line, idx, arr) => line.trim() || idx < arr.length - 1)
      .join('\n')
      .trim()
    return `---\n${normalizedFm}\n---\n\n${normalizedBody}\n`
  }

  function dedupKey(markdown) {
    const { fm, body } = kbSplitFrontmatter(markdown)
    const source = kbFmScalar(fm, 'source')
    const app = kbFmScalar(fm, 'app')
    const reusable = kbFmScalar(fm, 'reusable_question')
    const original = kbExtractSection(body, '## 原始提问')
    const title = kbFirstHeading(body)
    const basis = reusable || original || title
    if (!basis) return ''
    return [source || 'manual', app || '-', kbMaskDigitsAndNoise(basis)].join('|')
  }

  async function findDuplicateFiles(markdown, targetFilename) {
    const key = dedupKey(markdown)
    if (!key || !existsSync(rootDir)) return []
    const out = []
    const files = await listMarkdownFiles(rootDir)
    for (const file of files) {
      if (file.relPath === targetFilename || file.name === targetFilename) continue
      try {
        const raw = await readFile(file.full, 'utf8')
        if (dedupKey(raw) === key) out.push(file)
      } catch {
        /* ignore unreadable notes */
      }
    }
    return out
  }

  function archiveDuplicateName(file) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const relDir = path.dirname(file.relPath)
    const base = path.basename(file.name, '.md')
    const name = safeKnowledgeBaseFilename(`${base}.${stamp}.md`)
    return relDir === '.' ? name : path.join(relDir, name)
  }

  async function archiveDuplicateFiles(files) {
    const archived = []
    for (const f of files) {
      try {
        const archiveRel = archiveDuplicateName(f)
        const archiveFull = path.resolve(duplicateArchiveDir, archiveRel)
        if (!kbIsInside(duplicateArchiveDir, archiveFull)) continue
        await mkdir(path.dirname(archiveFull), { recursive: true })
        await rename(f.full, archiveFull)
        archived.push({ from: f.relPath, to: path.relative(rootDir, archiveFull) })
      } catch {
        /* best effort cleanup */
      }
    }
    if (archived.length) invalidateReuseIndex()
    return archived
  }

  async function saveNote(markdown, rawName) {
    const normalized = normalizeMarkdown(markdown)
    const filename = canonicalFilename(normalized, rawName)
    const target = path.resolve(rootDir, filename)
    if (!kbIsInside(rootDir, target)) throw new Error('非法文件路径')
    await mkdir(rootDir, { recursive: true })
    await writeFile(target, normalized, 'utf8')
    const duplicates = await findDuplicateFiles(normalized, filename)
    const archived = await archiveDuplicateFiles(duplicates)
    invalidateReuseIndex()
    return { filename, path: target, archived, markdown: normalized }
  }

  async function loadReuseIndex() {
    if (!existsSync(rootDir)) return []
    const files = await listMarkdownFiles(rootDir)
    const fileStats = []
    for (const file of files) {
      try {
        const st = await stat(file.full)
        fileStats.push({ ...file, mtime: st.mtimeMs, size: st.size })
      } catch {
        /* ignore unreadable notes */
      }
    }
    const signature = fileStats.map((file) => `${file.relPath}:${file.mtime}:${file.size}`).join('|')
    if (reuseIndexCache?.signature === signature) return reuseIndexCache

    const entries = []
    const synonymGroups = []
    for (const file of fileStats) {
      let raw
      try {
        raw = await readFile(file.full, 'utf8')
      } catch {
        continue
      }

      const { fm, body } = kbSplitFrontmatter(raw)
      if (kbIsSynonymNote(file.relPath)) {
        synonymGroups.push(...kbParseGlobalSynonyms(body))
        continue
      }
      if (!kbNoteCanReuse(fm)) continue

      const texts = kbExtractSearchTexts(fm, body, file.relPath)
      if (!texts.length) continue

      const oldFromFm = kbParseConcreteIds(fm)
      const oldFromQ = kbExtractIds(texts.join('\n'))
      const fullTexts = kbExtractFullSearchText(fm, body, file.relPath)
      const aliases = kbNoteAliases(file.relPath, body, fm)
      const links = kbExtractWikiLinks(body)
      const addressRows = kbExtractAddressRows(body, file.relPath)
      entries.push({
        name: file.relPath,
        fm,
        body,
        texts,
        fullTexts,
        aliases,
        links,
        addressRows,
        backlinks: [],
        tokenParts: [
          ...texts.map((text) => ({ text, weight: 4 })),
          { text: aliases.join(' '), weight: 3 },
          { text: fullTexts.join('\n'), weight: 1 },
          { text: [kbFmScalar(fm, 'app'), ...kbFmList(fm, 'apps'), ...kbFmList(fm, 'applies_to')].join(' '), weight: 2 }
        ],
        oldIds: oldFromFm.length ? oldFromFm : oldFromQ,
        oldVarMap: kbParseVariables(fm),
        capturedAt: kbFmScalar(fm, 'captured_at') || '',
        mtime: file.mtime,
        source: kbFmScalar(fm, 'source') || 'manual',
        confidence: kbFmScalar(fm, 'confidence'),
        appliesTo: kbFmList(fm, 'applies_to'),
        notFor: kbFmList(fm, 'not_for'),
        scopedToApp: Boolean(kbFmScalar(fm, 'app') || kbFmList(fm, 'apps').length)
      })
    }

    const synonymMap = kbBuildSynonymMap(synonymGroups)
    for (const entry of entries) {
      entry.tokenMap = kbWeightedTokenMap(
        entry.tokenParts.map((part) => ({
          ...part,
          text: kbExpandTextWithSynonyms(part.text, synonymMap)
        }))
      )
      entry.addressRows = kbPrepareAddressRows(entry.addressRows, synonymMap)
      delete entry.tokenParts
    }

    for (const entry of entries) {
      for (const linked of entry.links) {
        const target = entries.find((candidate) =>
          candidate.aliases.some((alias) => kbMaskDigitsAndNoise(alias) === kbMaskDigitsAndNoise(linked))
        )
        if (target && !target.backlinks.includes(entry.name)) target.backlinks.push(entry.name)
      }
    }

    reuseIndexCache = { signature, entries, synonymMap }
    return reuseIndexCache
  }

  function scoreKnowledgeNote(note, question, queryTokens, newIds, appName) {
    const appMatched = appName ? kbAppMatches(note.fm, appName) : true
    const appScopedMismatch = Boolean(appName && !appMatched && note.scopedToApp)
    const { exact: normExact, fuzzy: titleSimilarity, matchType } = kbBestQuestionScore(question, note.texts)
    const { score: tokenScore, matchedTerms } = kbTokenOverlapScore(queryTokens, note.tokenMap)
    const noteIds = kbUnique([...note.oldIds, ...kbExtractIds(note.fullTexts.join('\n'))])
    const idMatches = newIds.filter((id) => noteIds.includes(id))
    const idScore = newIds.length ? idMatches.length / newIds.length : 0
    const appScore = appName ? (appMatched ? 0.1 : appScopedMismatch ? -0.35 : 0) : 0
    const exactScore = normExact ? 1 : 0
    const weighted = exactScore * 0.42 + titleSimilarity * 0.24 + tokenScore * 0.3 + idScore * 0.14 + appScore
    const score = Math.max(0, Math.min(1, weighted))
    let reason = ''
    if (normExact) reason = '提问与可复用问题匹配'
    else if (idMatches.length) reason = `命中 ID：${idMatches.join('、')}`
    else if (matchedTerms.length) reason = `命中关键词：${matchedTerms.slice(0, 6).join('、')}`
    else reason = '近似文本匹配'
    return {
      ...note,
      appMatched,
      appScopedMismatch,
      normExact,
      fuzzyScore: titleSimilarity,
      tokenScore,
      score,
      matchType: normExact ? matchType : tokenScore >= 0.48 ? 'keyword-overlap' : 'fuzzy',
      matchedTerms,
      idMatches,
      reason
    }
  }

  function pickPrimaryMatches(scored) {
    const usable = scored
      .filter((x) => !x.appScopedMismatch)
      .filter((x) => x.normExact || x.score >= 0.48 || x.tokenScore >= 0.52 || x.fuzzyScore >= 0.76 || x.idMatches.length)
      .sort((a, b) => {
        if (a.normExact !== b.normExact) return a.normExact ? -1 : 1
        if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score
        if (Math.abs(b.tokenScore - a.tokenScore) > 1e-6) return b.tokenScore - a.tokenScore
        const c = String(b.capturedAt).localeCompare(String(a.capturedAt))
        if (c !== 0) return c
        return b.mtime - a.mtime
      })
    if (!usable.length) return []
    const best = usable[0]
    if (best.normExact || best.score >= 0.82) return [best]
    const minScore = Math.max(0.48, best.score - 0.18)
    return usable
      .filter((x) => x === best || (x.score >= minScore && (x.tokenScore >= 0.42 || x.idMatches.length)))
      .slice(0, 3)
  }

  function pickRelatedMatches(primary, scored) {
    if (!primary.length) return []
    const primaryNames = new Set(primary.map((x) => x.name))
    const exactPrimary = primary.some((x) => x.normExact)
    const linkedNames = new Set()
    for (const item of primary) {
      for (const link of item.links) {
        const target = scored.find((candidate) =>
          candidate.aliases.some((alias) => kbMaskDigitsAndNoise(alias) === kbMaskDigitsAndNoise(link))
        )
        if (target) linkedNames.add(target.name)
      }
      for (const name of item.backlinks) linkedNames.add(name)
    }
    return scored
      .filter((x) => !primaryNames.has(x.name) && !x.appScopedMismatch)
      .filter((x) => linkedNames.has(x.name) || x.tokenScore >= (exactPrimary ? 0.62 : 0.42) || x.idMatches.length)
      .filter((x) => {
        if (x.idMatches.length) return true
        if (linkedNames.has(x.name)) return x.score >= 0.3 || x.tokenScore >= 0.36
        return x.score >= (exactPrimary ? 0.54 : 0.38) && x.tokenScore >= (exactPrimary ? 0.62 : 0.48)
      })
      .map((x) => ({
        ...x,
        reason: linkedNames.has(x.name) ? `Obsidian 关联资料：${x.reason}` : x.reason,
        matchType: linkedNames.has(x.name) ? 'obsidian-related' : x.matchType
      }))
      .sort((a, b) => {
        const linkedDelta = Number(linkedNames.has(b.name)) - Number(linkedNames.has(a.name))
        if (linkedDelta) return linkedDelta
        return b.score - a.score
      })
      .slice(0, 2)
  }

  async function findReuse(app, question) {
    const q = String(question || '').trim()
    const appName = String(app || '').trim()
    const startedAt = Date.now()
    if (!q) return { found: false }
    if (!existsSync(rootDir)) return { found: false }

    const { entries: notes, synonymMap } = await loadReuseIndex()
    const queryProfile = kbBuildKnowledgeProfile(q, { synonymMap })
    const addressRows = notes.flatMap((note) => note.addressRows || [])
    const scoredAddressRows = addressRows.map((row) => kbScoreAddressRow(row, queryProfile, synonymMap))
    const addressMatches = kbPickAddressMatches(scoredAddressRows, queryProfile)
    if (addressMatches?.length) {
      const addressMatch = addressMatches[0]
      const addressMeta = addressMatches.map(kbAddressMatchMeta)
      const extraCountText = addressMatches.length > 1 ? `，同时返回候选链接 ${addressMatches.length} 条` : ''
      const msg = `已按知识库「${addressMatch.sourceFile}」命中链接「${addressMatch.label}」（综合匹配 ${Math.round(addressMatch.score * 100)}%${extraCountText}），未调用 Agent`
      return {
        found: true,
        sourceFile: addressMatch.sourceFile,
        sourceFiles: [addressMatch.sourceFile],
        analysis: kbBuildAddressAnalysis(addressMatches),
        sql: [],
        meta: {
          mode: 'knowledge-base',
          message: msg,
          sourceFile: addressMatch.sourceFile,
          sourceFiles: [addressMatch.sourceFile],
          similarity: Number(addressMatch.score.toFixed(4)),
          matchType: 'address-row',
          candidateCount: scoredAddressRows.filter((x) => x.score >= 0.32).length,
          elapsedMs: Date.now() - startedAt,
          primarySources: [
            {
              file: addressMatch.sourceFile,
              score: Number(addressMatch.score.toFixed(4)),
              matchType: 'address-row',
              similarity: Number(addressMatch.score.toFixed(4)),
              matchedTerms: addressMatch.matchedTerms.slice(0, 10),
              reason: addressMatch.reason
            }
          ],
          relatedSources: [],
          addressMatches: addressMeta,
          source: 'manual',
          confidence: 'address-row',
          appliesTo: [],
          notFor: []
        }
      }
    }
    const scored = notes.map((note) => scoreKnowledgeNote(note, q, queryProfile.tokens, queryProfile.ids, appName))
    const candidateCount = scored.filter((x) => !x.appScopedMismatch && (x.score >= 0.32 || x.tokenScore >= 0.38 || x.fuzzyScore >= 0.7 || x.idMatches.length)).length
    const primary = pickPrimaryMatches(scored)
    if (!primary.length) return { found: false, meta: { mode: 'knowledge-base', candidateCount, elapsedMs: Date.now() - startedAt } }
    const related = pickRelatedMatches(primary, scored)
    const matches = [...primary, ...related]

    const best = primary[0]
    const map = kbBuildSubstMap(best.oldIds, queryProfile.ids)
    for (const item of primary) {
      const variableMap = kbBuildVariableSubstMap(item.oldVarMap, q, item.body)
      for (const [from, to] of variableMap.entries()) map.set(from, to)
    }
    const subst = (t) => (map.size ? kbApplySubstMap(t, map) : t)

    const analysisText = kbBuildCombinedAnalysis(matches, subst)
    if (!analysisText.trim()) return { found: false, meta: { mode: 'knowledge-base', candidateCount, elapsedMs: Date.now() - startedAt } }
    const sql = []
    for (const item of matches) sql.push(...kbExtractSqlBlocksSubst(item.body, subst))
    const routedSql = routeSqlBlocks(sql, q).sqlBlocks

    const pairs = [...map.entries()]
      .filter(([a]) => !String(a).startsWith('{') && !String(a).startsWith(':'))
      .map(([a, b]) => `${a}→${b}`)
    const primaryNames = primary.map((x) => x.name)
    const relatedNames = related.map((x) => x.name)
    const scorePct = Math.round(best.score * 100)
    const relationText = relatedNames.length ? `，补充关联资料 ${relatedNames.length} 篇` : ''
    const substText = pairs.length ? `，替换 ID：${pairs.join('、')}` : ''
    const msg = `已按知识库「${primaryNames.join('」「')}」复用（综合匹配 ${scorePct}%${relationText}${substText}），未调用 Agent`

    return {
      found: true,
      sourceFile: best.name,
      sourceFiles: matches.map((x) => x.name),
      analysis: analysisText,
      sql: routedSql,
      meta: {
        mode: 'knowledge-base',
        message: msg,
        sourceFile: best.name,
        sourceFiles: matches.map((x) => x.name),
        similarity: Number(best.score.toFixed(4)),
        matchType: best.matchType,
        candidateCount,
        elapsedMs: Date.now() - startedAt,
        primarySources: primary.map(kbSourceMeta),
        relatedSources: related.map(kbSourceMeta),
        source: best.source,
        confidence: best.confidence,
        appliesTo: best.appliesTo,
        notFor: best.notFor
      }
    }
  }

  async function planIngest(input = {}) {
    const content = String(input.content || '').trim()
    if (!content) throw new Error('content 不能为空')
    const source = String(input.source || 'manual').trim() || 'manual'
    const app = String(input.app || '').trim()
    const hash = kbIngestHash(content)
    const exists = existsSync(rootDir)
    const { entries: notes, synonymMap } = exists
      ? await loadReuseIndex()
      : { entries: [], synonymMap: new Map() }
    const profile = kbBuildKnowledgeProfile(content, { source, synonymMap })
    const { category, title, aliases } = profile
    const preferredRelPath = category.preferredRelPath || ''
    const preferredNote = preferredRelPath ? notes.find((note) => note.name === preferredRelPath) : null
    const scored = notes
      .map((note) => {
        const base = scoreKnowledgeNote(note, profile.expandedText, profile.tokens, profile.ids, app)
        const inCategoryDir = category.dir ? note.name.startsWith(`${category.dir}${path.sep}`) : false
        const preferredBoost = preferredRelPath && note.name === preferredRelPath ? 0.36 : 0
        const categoryBoost = inCategoryDir ? 0.16 : 0
        const addressBoost = category.key === 'address-mapping' && note.addressRows?.length ? 0.12 : 0
        const sameTitleBoost =
          kbMaskDigitsAndNoise(path.basename(note.name, '.md')).includes(kbMaskDigitsAndNoise(title).slice(0, 12))
            ? 0.08
            : 0
        const score = Math.max(0, Math.min(1, base.score + preferredBoost + categoryBoost + addressBoost + sameTitleBoost))
        return {
          ...base,
          score,
          reason:
            preferredBoost > 0
              ? `固定归属：${preferredRelPath}`
              : categoryBoost > 0
                ? `${base.reason}；目录匹配：${category.label}`
                : base.reason
        }
      })
      .filter((x) => !x.appScopedMismatch)
      .sort((a, b) => {
        if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score
        return b.mtime - a.mtime
      })

    const best = preferredNote
      ? scored.find((x) => x.name === preferredNote.name) || null
      : scored[0] || null
    let action = 'create'
    let targetRelPath = kbTargetFilenameForIngest(category, title)
    let confidence = 0.68
    let reason = category.reason
    if (category.key === 'inbox') {
      action = 'append'
      targetRelPath = KB_INGEST_INBOX_RELPATH
      confidence = 0.35
    } else if (best && (preferredRelPath || best.score >= 0.56 || best.tokenScore >= 0.58 || best.idMatches?.length)) {
      action = 'append'
      targetRelPath = best.name
      confidence = Math.max(preferredRelPath ? 0.9 : 0, Math.min(0.98, best.score || 0.72))
      reason = best.reason || reason
    } else if (category.key === 'address-mapping' && preferredRelPath) {
      action = 'append'
      targetRelPath = preferredRelPath
      confidence = 0.82
      reason = `固定归属：${preferredRelPath}`
    } else if (category.key !== 'inbox') {
      confidence = 0.64
    }

    const targetFullPath = path.resolve(rootDir, targetRelPath)
    if (!kbIsInside(rootDir, targetFullPath)) throw new Error('归属路径越界')
    const existing = existsSync(targetFullPath)
    let duplicated = false
    if (existing) {
      try {
        const raw = await readFile(targetFullPath, 'utf8')
        duplicated = kbReadFingerprintExists(raw, hash)
      } catch {
        duplicated = false
      }
    }
    const appendMarkdown = kbBuildIngestAppendMarkdown({
      content,
      category,
      title,
      aliases,
      source,
      app,
      currentPath: targetRelPath,
      profile
    })
    const previewMarkdown =
      action === 'append' && existing
        ? appendMarkdown
        : kbBuildIngestNewNote({ content, category, title, aliases, source, app, profile })
    const candidates = scored.slice(0, 5).map((item) => ({
      file: item.name,
      score: Number(item.score.toFixed(4)),
      matchType: item.matchType,
      similarity: Number((item.fuzzyScore || 0).toFixed(4)),
      matchedTerms: item.matchedTerms?.slice(0, 10) || [],
      reason: item.reason
    }))
    return {
      ok: true,
      mode: 'preview',
      action: duplicated ? 'noop' : action,
      category: category.key,
      categoryLabel: category.label,
      confidence: Number(confidence.toFixed(4)),
      autoWritable: confidence >= 0.85,
      targetFile: targetRelPath,
      targetPath: targetFullPath,
      title,
      aliases,
      reason: duplicated ? '该内容已按指纹沉淀过，避免重复追加' : reason,
      duplicate: duplicated,
      appendMarkdown,
      previewMarkdown,
      candidates
    }
  }

  async function ingestKnowledge(input = {}) {
    const mode = String(input.mode || 'preview').trim().toLowerCase()
    const plan = await planIngest(input)
    if (mode !== 'write') return plan
    if (plan.duplicate || plan.action === 'noop') {
      return {
        ...plan,
        mode: 'write',
        written: false,
        message: '内容已存在，未重复写入'
      }
    }
    const targetFullPath = path.resolve(rootDir, plan.targetFile)
    if (!kbIsInside(rootDir, targetFullPath)) throw new Error('归属路径越界')
    await mkdir(path.dirname(targetFullPath), { recursive: true })
    let nextMarkdown = ''
    if (existsSync(targetFullPath) && plan.action === 'append') {
      const current = await readFile(targetFullPath, 'utf8')
      if (kbReadFingerprintExists(current, kbIngestHash(input.content))) {
        return {
          ...plan,
          mode: 'write',
          written: false,
          duplicate: true,
          message: '内容已存在，未重复写入'
        }
      }
      nextMarkdown = kbInsertIngestBlock(current, plan.appendMarkdown)
    } else {
      nextMarkdown = plan.previewMarkdown
    }
    await writeFile(targetFullPath, `${kbCollapseWhitespace(nextMarkdown)}\n`, 'utf8')
    invalidateReuseIndex()
    return {
      ...plan,
      mode: 'write',
      written: true,
      path: targetFullPath,
      filename: plan.targetFile,
      message: `已写入知识库：${plan.targetFile}`
    }
  }

  return {
    archiveDuplicateFiles,
    canonicalFilename,
    findDuplicateFiles,
    findReuse,
    ingestKnowledge,
    listMarkdownFiles,
    normalizeMarkdown,
    saveNote
  }
}
