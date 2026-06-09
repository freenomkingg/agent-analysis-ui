export interface TestcaseReportFile {
  name: string
  path: string
  url: string
  type?: 'html' | 'md'
  provider?: 'cursor' | 'codex'
  modelId?: string
  size: number
  mtimeMs: number
  mtime: string
}

export interface TestcaseReportsResponse {
  dir: string
  files: TestcaseReportFile[]
}

export async function fetchTestcaseReports(type: 'html' | 'md' = 'html'): Promise<TestcaseReportsResponse> {
  const res = await fetch(`/api/testcase-reports?type=${encodeURIComponent(type)}`)
  if (!res.ok) {
    const text = await res.text()
    let msg = text.trim() || `请求失败 (${res.status})`
    try {
      const j = JSON.parse(text) as { error?: string }
      if (j && typeof j.error === 'string' && j.error.trim()) msg = j.error.trim()
    } catch {
      /* 非 JSON 时用原文 */
    }
    throw new Error(msg)
  }
  return res.json() as Promise<TestcaseReportsResponse>
}

export async function fetchTestcaseFileText(name: string, type: 'html' | 'md' = 'md'): Promise<string> {
  const qs = new URLSearchParams({ type, name })
  const res = await fetch(`/api/testcase-reports/file?${qs.toString()}`)
  if (!res.ok) {
    const text = await res.text()
    let msg = text.trim() || `请求失败 (${res.status})`
    try {
      const j = JSON.parse(text) as { error?: string }
      if (j && typeof j.error === 'string' && j.error.trim()) msg = j.error.trim()
    } catch {
      /* 非 JSON 时用原文 */
    }
    throw new Error(msg)
  }
  return res.text()
}

export async function deleteTestcaseReport(name: string, type: 'html' | 'md' = 'html'): Promise<{ ok: true }> {
  const qs = new URLSearchParams({ type, name })
  const res = await fetch(`/api/testcase-reports?${qs.toString()}`, {
    method: 'DELETE'
  })
  if (!res.ok) {
    const text = await res.text()
    let msg = text.trim() || `请求失败 (${res.status})`
    try {
      const j = JSON.parse(text) as { error?: string }
      if (j && typeof j.error === 'string' && j.error.trim()) msg = j.error.trim()
    } catch {
      /* ignore */
    }
    throw new Error(msg)
  }
  return res.json() as Promise<{ ok: true }>
}
