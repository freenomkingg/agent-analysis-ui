function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 将 FROM / JOIN 后的裸表名（t 或 \`t\`）改写为 \`schema\`.\`t\`，避免依赖会话默认库。
 * 仅替换 tables 中出现的标识符，按最长匹配优先；已含 db.t 形式的引用不会被拆开替换。
 */
export function qualifyMysqlTablesWithSchema(sql: string, schema: string, tables: string[]): string {
  const sch = schema.trim().replace(/`/g, '')
  if (!sch || !/^[a-zA-Z0-9_]+$/.test(sch)) return sql

  const uniq = [
    ...new Set(
      tables
        .map((t) => String(t).trim().replace(/`/g, ''))
        .filter((t) => /^[a-zA-Z_]\w*$/.test(t))
    )
  ].sort((a, b) => b.length - a.length)

  let out = sql
  for (const t of uniq) {
    const esc = escapeRegExp(t)
    const re = new RegExp(`(\\b(?:FROM|JOIN)\\s+)(\`${esc}\`|${esc})(?=\\s|,|\\)|\\n|$)`, 'gi')
    out = out.replace(re, (_full, kw: string, idTok: string) => {
      const raw = String(idTok).replace(/`/g, '')
      if (raw.includes('.')) return `${kw}${idTok}`
      return `${kw}\`${sch}\`.\`${raw}\``
    })
  }
  return out
}

/** 从 SQL 片段中抓取 FROM / JOIN 后的表引用（支持 `db`.`tbl` 或裸表名），返回裸表名 */
export function extractTablesFromSql(sql: string): string[] {
  const cleaned = String(sql || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
  const names: string[] = []
  const re =
    /\b(?:FROM|JOIN)\s+((?:`[^`]+`|[a-zA-Z_]\w*)(?:\s*\.\s*(?:`[^`]+`|[a-zA-Z_]\w*))?)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(cleaned)) !== null) {
    const raw = m[1].replace(/`/g, '').replace(/\s+/g, '')
    const parts = raw.split('.').filter(Boolean)
    const tbl = parts.length >= 2 ? parts[parts.length - 1]! : parts[0]!
    if (tbl && /^[a-zA-Z_]\w*$/.test(tbl)) names.push(tbl)
  }
  return [...new Set(names)]
}

/** 按 hints 顺序（分析给出的 tables + SQL 解析）在可见表列表里找第一个存在的真实表名 */
export function pickTableMatchingHints(hints: string[], available: string[]): string {
  const availLower = new Map(available.map((t) => [t.toLowerCase(), t]))
  for (const h of hints) {
    const key = String(h || '')
      .trim()
      .replace(/`/g, '')
    if (!key) continue
    const bare = key.includes('.') ? key.split('.').pop()!.trim() : key
    if (!bare || !/^[a-zA-Z_]\w*$/.test(bare)) continue
    const canon = availLower.get(bare.toLowerCase())
    if (canon) return canon
  }
  return ''
}

/** 优先业务上下文（JSON / SQL 里的表名），再退回应用目录名启发式 */
export function pickRelevantMysqlTableWithHints(
  appDirName: string,
  tables: string[],
  hints: string[]
): string {
  const fromHints = pickTableMatchingHints(hints, tables)
  if (fromHints) return fromHints
  return pickRelevantMysqlTable(appDirName, tables)
}

/**
 * 根据当前应用目录名，在已有表名里选一个最可能相关的（启发式）。
 */
export function pickRelevantMysqlTable(appDirName: string, tables: string[]): string {
  const uniq = [...new Set(tables.map(String).filter(Boolean))]
  if (!uniq.length) return ''

  const sorted = [...uniq].sort((a, b) => a.localeCompare(b))
  const raw = appDirName.trim()
  if (!raw) return sorted[0]

  const lower = raw.toLowerCase()
  const underscored = lower.replace(/-/g, '_')

  const exact = uniq.find((t) => {
    const sl = t.toLowerCase()
    return sl === lower || sl === underscored
  })
  if (exact) return exact

  const prefixed = uniq.find((t) => {
    const sl = t.toLowerCase()
    return sl.startsWith(`${underscored}_`) || sl.startsWith(`${lower}_`)
  })
  if (prefixed) return prefixed

  const suffixed = uniq.find((t) => {
    const sl = t.toLowerCase()
    return sl.endsWith(`_${underscored}`) || sl.endsWith(`_${lower}`)
  })
  if (suffixed) return suffixed

  let best = ''
  let bestScore = -1
  for (const t of uniq) {
    const sl = t.toLowerCase()
    let sc = 0
    if (sl.includes(underscored)) sc = 70 + underscored.length
    else {
      const parts = underscored.split('_').filter((p) => p.length >= 3)
      for (const p of parts) {
        if (sl.includes(p)) sc = Math.max(sc, 45 + p.length)
      }
    }
    if (sc > bestScore) {
      bestScore = sc
      best = t
    }
  }
  if (bestScore > 0) return best

  return sorted[0]
}
