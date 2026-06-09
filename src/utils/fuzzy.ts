/** 简单模糊：优先连续子串匹配，否则按字符子序列匹配 */
export function fuzzyScore(haystack: string, needle: string): number {
  if (!needle) return 1
  const h = haystack.toLowerCase()
  const n = needle.toLowerCase()
  if (h.includes(n)) return 100 + n.length * 2
  let j = 0
  let first = -1
  for (let i = 0; i < h.length && j < n.length; i++) {
    if (h[i] === n[j]) {
      if (first < 0) first = i
      j++
    }
  }
  if (j !== n.length) return 0
  return 40 + n.length - (first >= 0 ? first : 0) * 0.1
}

export function filterApps(apps: string[], query: string): string[] {
  const q = query.trim()
  if (!q) return [...apps]
  return apps
    .map((a) => ({ a, s: fuzzyScore(a, q) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.a)
}
