/** 将 SQL 转为带 class 的 HTML（均已转义），用于后台叠加着色层 */
export function highlightSqlToHtml(sql: string): string {
  let i = 0
  let out = ''
  const esc = (t: string) =>
    t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

  const keywords = new Set(
    [
      'select',
      'from',
      'where',
      'and',
      'or',
      'not',
      'null',
      'true',
      'false',
      'as',
      'inner',
      'left',
      'right',
      'outer',
      'cross',
      'straight_join',
      'join',
      'on',
      'using',
      'group',
      'by',
      'order',
      'asc',
      'desc',
      'having',
      'limit',
      'offset',
      'union',
      'all',
      'distinct',
      'case',
      'when',
      'then',
      'else',
      'end',
      'with',
      'recursive',
      'between',
      'in',
      'like',
      'regexp',
      'exists',
      'is',
      'into',
      'partition',
      'count',
      'sum',
      'avg',
      'min',
      'max',
      'coalesce',
      'cast',
      'convert',
      'ifnull',
      'concat',
      'substring',
      'trim',
      'upper',
      'lower',
      'for',
      'update',
      'skip',
      'locked',
      'share',
      'mode'
    ].map((w) => w.toLowerCase())
  )

  const span = (cls: string, raw: string) => `<span class="${cls}">${esc(raw)}</span>`

  while (i < sql.length) {
    const c = sql[i]

    if (c === '\r') {
      i++
      continue
    }
    if (c === ' ' || c === '\n' || c === '\t' || c === '\u3000') {
      let j = i
      while (j < sql.length && /[\s\u3000]/.test(sql[j])) j++
      out += esc(sql.slice(i, j))
      i = j
      continue
    }

    if (c === '-' && sql[i + 1] === '-') {
      let j = i + 2
      while (j < sql.length && sql[j] !== '\n') j++
      out += span('sql-hl-comment', sql.slice(i, j))
      i = j
      continue
    }

    if (c === '/' && sql[i + 1] === '*') {
      let j = i + 2
      while (j + 1 < sql.length && !(sql[j] === '*' && sql[j + 1] === '/')) j++
      j = Math.min(j + 2, sql.length)
      out += span('sql-hl-comment', sql.slice(i, j))
      i = j
      continue
    }

    if (c === '`') {
      let j = i + 1
      while (j < sql.length && sql[j] !== '`') j++
      const end = j < sql.length ? j + 1 : j
      out += span('sql-hl-ident', sql.slice(i, end))
      i = end
      continue
    }

    if (c === "'" || c === '"') {
      const quote = c
      let j = i + 1
      while (j < sql.length) {
        if (sql[j] === '\\' && j + 1 < sql.length) {
          j += 2
          continue
        }
        if (sql[j] === quote) {
          if (quote === "'" && sql[j + 1] === "'") {
            j += 2
            continue
          }
          j++
          break
        }
        j++
      }
      out += span('sql-hl-string', sql.slice(i, j))
      i = j
      continue
    }

    if (/[0-9.]/.test(c)) {
      let j = i + 1
      while (j < sql.length && /[0-9.eE+-]/.test(sql[j])) j++
      out += span('sql-hl-num', sql.slice(i, j))
      i = j
      continue
    }

    if (c === ':' && /[a-zA-Z_]/.test(sql[i + 1] || '')) {
      let j = i + 1
      while (j < sql.length && /[\w]/.test(sql[j])) j++
      out += span('sql-hl-param', sql.slice(i, j))
      i = j
      continue
    }

    if (/[a-zA-Z_]/.test(c)) {
      let j = i + 1
      while (j < sql.length && /[\w]/.test(sql[j])) j++
      const word = sql.slice(i, j)
      const low = word.toLowerCase()
      out += keywords.has(low) ? span('sql-hl-kw', word) : span('sql-hl-ident-plain', word)
      i = j
      continue
    }

    out += span('sql-hl-op', c)
    i++
  }

  return out || '&nbsp;'
}
