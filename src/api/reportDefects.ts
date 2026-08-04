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
  evidenceType?: string
  requirementBasis?: string
  requirementHint?: string
  storyTitle?: string
  storyName?: string
  storyAutoNumber?: string
  ownerName?: string
  defectReady?: boolean | string
  backendBranch?: string
  frontendBranch?: string
  tester?: string
  severity?: string
  riskLevel?: string
  owner?: string
  storyId?: string
  lifecycleId?: string
  caseId?: string
  manualConfirmed?: boolean | string
  watchers?: string
  dryRun?: boolean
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
  matchedRule?: Record<string, unknown> | null
  defectGate?: {
    ready: boolean
    reasons: string[]
    caseId?: string
    oracleId?: string
  } | null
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
