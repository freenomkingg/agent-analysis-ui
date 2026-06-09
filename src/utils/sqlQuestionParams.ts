/** 从问题描述中提取可能被替换进 SQL 的数字 ID（与知识库 kbExtractIds 规则对齐） */
export function extractNumericIds(question: string): string[] {
  const out: string[] = []
  const re = /\b(\d{2,8})\b/g
  let m: RegExpExecArray | null
  while ((m = re.exec(question)) !== null) {
    if (/^20\d{2}$/.test(m[1])) continue
    out.push(m[1])
  }
  return [...new Set(out)]
}

/**
 * 把问题里的数字填回示例 SQL：替换命名占位符（MySQL 不支持 :game_id 这类写法）。
 * 多个占位符按出现顺序轮流使用 question 中的多个 ID；只有一个 ID 时全部填同一个。
 */
export function applyQuestionParamsToSql(sql: string, question: string): string {
  const ids = extractNumericIds(question)
  if (!ids.length) return sql
  let out = sql
  const named =
    /:(game_id|activity_id|act_id|biz_id|record_id|order_id|sku_id|campaign_id|topic_id|user_id)\b/gi
  let u = 0
  out = out.replace(named, () => {
    const pick = ids[Math.min(u, ids.length - 1)] ?? ids[0]
    u++
    return pick
  })
  return out
}
