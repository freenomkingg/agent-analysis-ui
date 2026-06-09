/** MySQL 内置库，不参与「业务库」默认推荐 */
const SYSTEM_SCHEMAS = new Set([
  'information_schema',
  'mysql',
  'performance_schema',
  'sys',
  'innodb'
])

/**
 * 根据当前选中的应用目录名，在可见 schema 中选一个最可能相关的库。
 * 规则：精确匹配 → 前缀 app_ → 子串包含 → 分段 token（≥3 字符）命中 → 否则取首个业务库（字母序）。
 */
export function pickRelevantMysqlSchema(appDirName: string, schemas: string[]): string {
  const user = schemas.filter((s) => !SYSTEM_SCHEMAS.has(s.toLowerCase()))
  if (!user.length) return ''

  const raw = appDirName.trim()
  if (!raw) return [...user].sort((a, b) => a.localeCompare(b))[0]

  const lower = raw.toLowerCase()
  const underscored = lower.replace(/-/g, '_')

  const exact = user.find((s) => {
    const sl = s.toLowerCase()
    return sl === lower || sl === underscored
  })
  if (exact) return exact

  const prefixed = user.find((s) => {
    const sl = s.toLowerCase()
    return sl.startsWith(`${underscored}_`) || sl.startsWith(`${lower}_`)
  })
  if (prefixed) return prefixed

  let best = ''
  let bestScore = -1
  for (const s of user) {
    const sl = s.toLowerCase()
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
      best = s
    }
  }
  if (bestScore > 0) return best

  return [...user].sort((a, b) => a.localeCompare(b))[0]
}
