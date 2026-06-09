export interface ReportDefectPayload {
  issueTitle?: string
  title?: string
  description?: string
  source?: string
  reportName?: string
  reportUrl?: string
  module?: string
  codePath?: string
  impact?: string
  evidence?: string
  defectAnalysis?: string
  reproduceSteps?: string
  suggestion?: string
  severity?: string
  riskLevel?: string
  owner?: string
  storyId?: string
  watchers?: string
}

export interface ReportDefectResponse {
  ok?: boolean
  workItemId?: string
  url?: string
  title?: string
  owner?: string
  storyId?: string
  severity?: string
  missingFields?: string[]
  message?: string
  error?: string
  payload?: Partial<ReportDefectPayload>
  autoFill?: Record<string, unknown> | null
}

export async function submitReportDefect(payload: ReportDefectPayload): Promise<ReportDefectResponse> {
  const res = await fetch('/api/report-defects/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })
  const text = await res.text()
  let data: ReportDefectResponse = {}
  try {
    data = text ? (JSON.parse(text) as ReportDefectResponse) : {}
  } catch {
    data = { message: text }
  }
  if (!res.ok) {
    const err = new Error(data.error || data.message || `提交失败 (${res.status})`) as Error & { data?: ReportDefectResponse }
    err.data = data
    throw err
  }
  return data
}
