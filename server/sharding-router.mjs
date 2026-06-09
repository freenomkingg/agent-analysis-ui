import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_RULES_PATH = path.resolve(
  process.env.SHARDING_RULES_PATH || path.join(__dirname, '..', 'config', 'sharding-rules.json')
)

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function loadRules(rulesPath = DEFAULT_RULES_PATH) {
  const raw = readFileSync(rulesPath, 'utf8')
  return JSON.parse(raw)
}

function toJavaIntDivision(n, divisor) {
  return Math.trunc(n / divisor)
}

function evalShardExpression(expression, userId) {
  const id = Number(userId)
  if (!Number.isSafeInteger(id) || id < 0) throw new Error(`非法 userId：${userId}`)
  const expr = String(expression || '').replace(/\s+/g, '')
  if (expr === 'userId%4') return id % 4
  if (expr === 'userId%16') return id % 16
  if (expr === 'userId%32') return id % 32
  if (expr === '(userId/16)%4') return toJavaIntDivision(id, 16) % 4
  if (expr === '((userId/4)%4)+1') return (toJavaIntDivision(id, 4) % 4) + 1
  throw new Error(`不支持的分片表达式：${expression}`)
}

function cleanIdentifier(raw) {
  return String(raw || '')
    .trim()
    .replace(/`/g, '')
    .split('.')
    .filter(Boolean)
    .pop() || ''
}

function quotedIdent(raw) {
  return `\`${String(raw || '').replace(/`/g, '')}\``
}

function qualifiedName(database, table) {
  return `${quotedIdent(database)}.${quotedIdent(table)}`
}

function identPattern(rawPattern) {
  return `(?:\`${rawPattern}\`|${rawPattern})`
}

function sqlTextFromBlocks(sqlBlocks) {
  if (!Array.isArray(sqlBlocks)) return ''
  return sqlBlocks
    .flatMap((block) => [
      ...(Array.isArray(block?.tables) ? block.tables : []),
      ...(Array.isArray(block?.statements) ? block.statements : [])
    ])
    .map(String)
    .join('\n')
}

export function extractNumericIds(text) {
  const out = []
  const re = /\b(\d{2,10})\b/g
  let m
  while ((m = re.exec(String(text || ''))) !== null) {
    if (/^20\d{2}$/.test(m[1])) continue
    out.push(m[1])
  }
  return [...new Set(out)]
}

export function pickUserIdForSharding(question, sqlBlocks = []) {
  const combined = [question, sqlTextFromBlocks(sqlBlocks)].filter(Boolean).join('\n')
  const texts = [String(question || ''), combined].filter(Boolean)
  const patterns = [
    /`?user_id`?\s*(?:=|:|：)\s*(\d{2,10})/i,
    /\buid\b\s*(?:=|:|：)\s*(\d{2,10})/i,
    /(?:user_id|uid)\s*(?:为|是)\s*(\d{2,10})/i,
    /(?:用户|会员)[^\d]{0,12}(\d{2,10})/i,
    /(\d{2,10})\s*(?:的)?(?:乐币|积分|优惠券|券|账户|流水|消耗|扣减)/i
  ]
  for (const text of texts) {
    for (const re of patterns) {
      const m = text.match(re)
      if (m?.[1]) return m[1]
    }
  }

  const ids = extractNumericIds(combined)
  if (ids.length === 1 && /用户|会员|乐币|积分|user|uid|流水|账户|消耗|扣减|优惠券|coupon|prize/i.test(combined)) {
    return ids[0]
  }
  return ''
}

function buildRouteItems(route) {
  const items = []
  for (const [groupName, group] of Object.entries(route.groups || {})) {
    for (const [logicalName, table] of Object.entries(group.tables || {})) {
      items.push({
        key: `${groupName}:${logicalName}`,
        groupName,
        logicalName,
        database: group.database,
        table: table.table,
        dbPrefix: `${groupName}_`
      })
    }
  }
  return items.sort((a, b) => b.logicalName.length - a.logicalName.length)
}

function markUsed(usedKeys, item) {
  usedKeys.add(item.key)
}

function replaceKnownShardRefs(sql, route) {
  const items = buildRouteItems(route)
  const usedKeys = new Set()
  let out = String(sql || '').trim()
  if (!out) return { sql: out, usedKeys, changed: false }
  const before = out

  for (const item of items) {
    const logical = escapeRegExp(item.logicalName)
    const tablePhysical = `${logical}_\\d+`
    const dbPhysical = `${escapeRegExp(item.dbPrefix)}\\d+`
    const dbTemplate = `${escapeRegExp(item.dbPrefix)}\\$\\{[^}]+\\}`
    const tableTemplate = `${logical}_\\$\\{[^}]+\\}`
    const logicalDb = escapeRegExp(item.groupName)
    const q = qualifiedName(item.database, item.table)

    const replace = () => {
      markUsed(usedKeys, item)
      return q
    }

    out = out.replace(new RegExp(`${identPattern(dbPhysical)}\\s*\\.\\s*${identPattern(tablePhysical)}`, 'gi'), replace)
    out = out.replace(new RegExp(`\`${dbTemplate}\`\\s*\\.\\s*\`${tableTemplate}\``, 'gi'), replace)
    out = out.replace(new RegExp(`${identPattern(logicalDb)}\\s*\\.\\s*${identPattern(logical)}(?=\\s|,|\\)|;|$)`, 'gi'), replace)
    out = out.replace(
      new RegExp(`(\\b(?:FROM|JOIN)\\s+)${identPattern(tablePhysical)}(?=\\s|,|\\)|;|$)`, 'gi'),
      (_m, kw) => `${kw}${replace()}`
    )
    out = out.replace(
      new RegExp(`(\\b(?:FROM|JOIN)\\s+)${identPattern(logical)}(?=\\s|,|\\)|;|$)`, 'gi'),
      (_m, kw) => `${kw}${replace()}`
    )
  }

  return { sql: out, usedKeys, changed: out !== before }
}

function usedKeysFromTables(tables, route) {
  const usedKeys = new Set()
  const items = buildRouteItems(route)
  for (const raw of Array.isArray(tables) ? tables : []) {
    const table = cleanIdentifier(raw)
    if (!table) continue
    for (const item of items) {
      if (table === item.logicalName || table === item.table || new RegExp(`^${escapeRegExp(item.logicalName)}_\\d+$`, 'i').test(table)) {
        markUsed(usedKeys, item)
      }
    }
  }
  return usedKeys
}

function mergeUsedKeys(...sets) {
  const out = new Set()
  for (const set of sets) {
    for (const key of set || []) out.add(key)
  }
  return out
}

function routeLinesForUsed(route, usedKeys) {
  const items = buildRouteItems(route)
  const groups = new Map()
  for (const key of usedKeys) {
    const item = items.find((x) => x.key === key)
    if (!item) continue
    if (!groups.has(item.groupName)) groups.set(item.groupName, new Set())
    groups.get(item.groupName).add(item.logicalName)
  }
  const lines = []
  for (const [groupName, logicalNames] of groups.entries()) {
    const group = route.groups[groupName]
    if (!group) continue
    lines.push(`db: ${group.database}`)
    const preferredOrder =
      groupName === 'lefit_prize'
        ? ['prize_record', 'score_account', 'score_record', 'operation_record', 'score_record_detail']
        : ['user_coupon']
    const ordered = [
      ...preferredOrder.filter((name) => logicalNames.has(name)),
      ...[...logicalNames].filter((name) => !preferredOrder.includes(name)).sort()
    ]
    for (const logicalName of ordered) {
      const table = group.tables?.[logicalName]?.table
      if (table) lines.push(`table: ${table}`)
    }
  }
  return lines
}

function prependShardComment(sql, userId, lines) {
  const body = String(sql || '').trim()
  if (!body || /--\s*分片路由：/.test(body)) return body
  const comment = [
    `-- 分片路由：user_id=${userId}`,
    ...lines.filter(Boolean).map((line) => `-- ${line}`)
  ].join('\n')
  return `${comment}\n${body}`
}

function appendShardDescription(description, userId, lines) {
  const shardText = `分片路由（user_id=${userId}）：${lines.filter(Boolean).join('；')}`
  const desc = String(description || '').trim()
  if (!shardText.trim() || desc.includes(`分片路由（user_id=${userId}）`)) return desc || undefined
  return [desc, shardText].filter(Boolean).join('；')
}

function routeSqlBlock(block, userId, route) {
  const statements = Array.isArray(block?.statements)
    ? block.statements.map(String).filter((x) => x.trim())
    : typeof block?.statements === 'string'
      ? [String(block.statements)]
      : []
  const tableKeys = usedKeysFromTables(block?.tables, route)
  const routed = statements.map((statement) => replaceKnownShardRefs(statement, route))
  const usedKeys = mergeUsedKeys(tableKeys, ...routed.map((item) => item.usedKeys))
  if (!usedKeys.size) return { block, changed: false }

  const lines = routeLinesForUsed(route, usedKeys)
  const itemsByKey = new Map(buildRouteItems(route).map((item) => [item.key, item]))
  const routedTables = []
  for (const key of usedKeys) {
    const item = itemsByKey.get(key)
    if (item?.table && !routedTables.includes(item.table)) routedTables.push(item.table)
  }
  const preservedTables = (Array.isArray(block?.tables) ? block.tables : [])
    .map(cleanIdentifier)
    .filter((table) => table && !buildRouteItems(route).some((item) =>
      table === item.logicalName ||
      table === item.table ||
      new RegExp(`^${escapeRegExp(item.logicalName)}_\\d+$`, 'i').test(table)
    ))
  const tables = [...new Set([...routedTables, ...preservedTables])]
  const first = itemsByKey.get([...usedKeys][0])
  return {
    block: {
      ...block,
      database: first?.database || block?.database || 'mysql',
      tables,
      description: appendShardDescription(block?.description, userId, lines),
      statements: routed.map((item) => {
        const statementLines = routeLinesForUsed(route, item.usedKeys.size ? item.usedKeys : usedKeys)
        return prependShardComment(item.sql, userId, statementLines)
      })
    },
    changed: true
  }
}

export function routeSqlBlocks(sqlBlocks, questionOrUserId, options = {}) {
  const blocks = Array.isArray(sqlBlocks) ? sqlBlocks : []
  const questionText = String(questionOrUserId ?? '').trim()
  const explicitUserId = String(options.userId || '').trim()
  const rawUserId = explicitUserId || (questionText && Number.isSafeInteger(Number(questionText)) ? questionText : pickUserIdForSharding(questionText, blocks))
  if (!rawUserId) return { sqlBlocks: blocks, changed: false }
  let route
  try {
    route = defaultShardingRouter.routeUser(Number(rawUserId))
  } catch {
    return { sqlBlocks: blocks, changed: false }
  }
  let changed = false
  const routed = blocks.map((block) => {
    const out = routeSqlBlock(block, rawUserId, route)
    changed = changed || out.changed
    return out.block
  })
  return {
    sqlBlocks: routed,
    changed,
    userId: String(rawUserId),
    route,
    routeLines: defaultShardingRouter.routeLines(Number(rawUserId))
  }
}

export function createShardingRouter(options = {}) {
  const rulesPath = options.rulesPath ? path.resolve(options.rulesPath) : DEFAULT_RULES_PATH
  const config = loadRules(rulesPath)
  const rules = config.rules || {}

  function routeUser(userId) {
    const out = {
      userId: Number(userId),
      rulesVersion: config.version || 1,
      groups: {}
    }
    for (const [groupName, group] of Object.entries(rules)) {
      const dbSuffix = evalShardExpression(group.database?.expression, userId)
      const database = `${group.database?.prefix || groupName}${dbSuffix}`
      const tables = {}
      for (const [logicalName, table] of Object.entries(group.tables || {})) {
        const suffix = evalShardExpression(table.expression, userId)
        tables[logicalName] = {
          logicalName,
          suffix,
          table: `${table.prefix || `${logicalName}_`}${suffix}`,
          expression: table.expression
        }
      }
      out.groups[groupName] = {
        database,
        dbSuffix,
        dbExpression: group.database?.expression || '',
        tables
      }
    }
    return out
  }

  function routeLines(userId) {
    const routed = routeUser(userId)
    const coupon = routed.groups.leoao_user_coupon
    const prize = routed.groups.lefit_prize
    return [
      coupon ? `db: ${coupon.database}` : '',
      coupon?.tables.user_coupon ? `table: ${coupon.tables.user_coupon.table}` : '',
      '',
      prize ? `db: ${prize.database}` : '',
      prize?.tables.prize_record ? `table: ${prize.tables.prize_record.table}` : '',
      prize?.tables.score_account ? `table: ${prize.tables.score_account.table}` : '',
      prize?.tables.score_record ? `table: ${prize.tables.score_record.table}` : '',
      prize?.tables.score_record_detail ? `table: ${prize.tables.score_record_detail.table}` : '',
      prize?.tables.operation_record ? `table: ${prize.tables.operation_record.table}` : ''
    ].filter((line, idx, arr) => line || (arr[idx - 1] && arr[idx + 1]))
  }

  return {
    routeUser,
    routeLines
  }
}

export const defaultShardingRouter = createShardingRouter()
