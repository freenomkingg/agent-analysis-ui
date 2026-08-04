import { jsonRequest, requestJson } from './http'

export type NetworkWatchHealth = {
  ok: boolean
  updatedAt?: string
  proxy?: Record<string, unknown>
  aiEnabled?: boolean
  feishuEnabled?: boolean
  agent?: {
    bridgeProbeEnabled?: boolean
    autoContextEnabled?: boolean
    autoContextMinScore?: number
    autoContextMinLead?: number
    testUserRange?: { start: number; end: number }
    knowledgeCapture?: {
      enabled?: boolean
      dir?: string
    }
    whistle?: {
      enabled?: boolean
      baseUrl?: string
      pollMs?: number
      captureLocal?: boolean
      available?: boolean
      lastPollAt?: string
      lastSessionAt?: string
      lastError?: string
      ingestedCount?: number
      ignoredLocalCount?: number
      lastClientIp?: string
    }
    lpaasLog?: {
      env?: string
      lookbackMinutes?: number
      appMapConfigured?: boolean
      accessTokenConfigured?: boolean
      baseUrlConfigured?: boolean
    }
  }
}

export type NetworkWatchDraft = {
  id: string
  title: string
  summary: string
  status: string
  evidenceSummary: string
  reproSteps: string
  suggestedLabels?: string[]
  submissionMeta?: Record<string, unknown> | null
}

export type NetworkWatchCandidate = {
  id: string
  fingerprint: string
  severity: string
  triggerRuleIds: string[]
  eventIds: string[]
  executionId?: string
  caseId?: string
  caseTitle?: string
  stepId?: string
  stepIndex?: number
  stepTitle?: string
  lastSeenAt: string
}

export type NetworkWatchEvent = {
  id: string
  source: 'proxy_user' | 'browser_cdp'
  sessionId: string
  request: Record<string, unknown>
  response: Record<string, unknown>
  context: Record<string, unknown>
  timestamps: {
    startedAt: string
    endedAt: string
  }
}

export type NetworkWatchSubmitted = {
  id: string
  provider: string
  draftId: string
  payload: Record<string, unknown>
  createdAt: string
}

export type NetworkWatchReportSelection = {
  caseId: string
  caseTitle?: string
  module?: string
  priority?: string
  checked?: boolean
  reportTitle?: string
  reportUrl?: string
  source?: string
  selectedAt?: string
}

export type NetworkWatchPoint = {
  kind: 'sql' | 'table' | 'api' | 'log' | 'unknown'
  title: string
  database?: string
  table?: string
  sql?: string
  method?: string
  path?: string
  url?: string
  rpc?: string
  interfaceId?: string
  expected?: string
  stepHints?: Array<{
    stepId: string
    stepIndex: number
    stepTitle: string
    score: number
    reasons: string[]
  }>
}

export type NetworkWatchCaseStep = {
  id: string
  index: number
  title: string
  action?: string
  expected?: string
}

export type TestcaseMonitorCase = {
  id: string
  title: string
  priority?: string
  layer?: string
  file: string
  fileName: string
  requirementId?: string
  requirementTitle?: string
  steps?: NetworkWatchCaseStep[]
  watchPoints: NetworkWatchPoint[]
}

export type TestcaseMonitorReport = {
  file: string
  fileName: string
  requirementId?: string
  requirementTitle?: string
  cases: TestcaseMonitorCase[]
  watchPoints: NetworkWatchPoint[]
}

export type TestcaseMonitorIndex = {
  version: number
  source?: 'html' | 'markdown'
  userIdRange: { start: number; end: number }
  dir: string
  updatedAt: string
  reports: TestcaseMonitorReport[]
}

export type RequirementCaseMapEntry = {
  id: string
  caseId: string
  caseTitle: string
  priority?: string
  layer?: string
  file: string
  fileName: string
  requirementId?: string
  requirementTitle?: string
  requirementKey?: string
  steps?: NetworkWatchCaseStep[]
  watchPoints: NetworkWatchPoint[]
  monitorSummary?: {
    totalWatchPoints: number
    apiWatchPoints: number
    sqlWatchPoints: number
    steps?: number
  }
  updatedAt: string
}

export type RequirementCaseMap = {
  version: number
  sourceIndexPath: string
  updatedAt: string
  userIdRange: { start: number; end: number }
  dir: string
  requirements: Array<{
    requirementKey: string
    requirementId?: string
    requirementTitle?: string
    files: string[]
    caseIds: string[]
    caseCount: number
    watchPointCount: number
  }>
  cases: RequirementCaseMapEntry[]
}

export type NetworkWatchCaseSuggestion = RequirementCaseMapEntry & {
  score: number
  confidence: 'high' | 'medium' | 'low'
  reasons: Array<{
    reason: string
    weight: number
  }>
}

export type NetworkWatchCaseSuggestions = {
  updatedAt: string
  eventCount: number
  usedBoundEventsFallback?: boolean
  runtimeParams?: {
    values?: Record<string, string>
    sources?: Record<string, string>
  }
  eventSummaries?: Array<Record<string, unknown>>
  suggestions: NetworkWatchCaseSuggestion[]
}

export type NetworkWatchAutoContextStatus = {
  currentExecution: {
    id: string
    caseId: string
    caseTitle: string
    testerUserId?: string
  } | null
  suggestionResult: NetworkWatchCaseSuggestions
  decision: {
    ready: boolean
    blockingReasons: string[]
    checks: Record<string, boolean>
    thresholds: {
      minScore: number
      minLead: number
    }
    top: {
      id?: string
      caseId: string
      caseTitle: string
      confidence: 'high' | 'medium' | 'low'
      score: number
      reasons: Array<{ reason: string; weight: number }>
    } | null
    runnerUp: {
      caseId: string
      caseTitle: string
      confidence: 'high' | 'medium' | 'low'
      score: number
    } | null
    lead: number
    eventCount: number
    usedBoundEventsFallback: boolean
    detectedTesterUserId: string
    userIdRange: { start: number; end: number }
    updatedAt: string
  }
}

export type NetworkWatchExecution = {
  id: string
  status: 'active' | 'completed' | 'cancelled'
  caseId: string
  caseTitle: string
  caseFile?: string
  requirementId?: string
  requirementTitle?: string
  requirementCaseMappingId?: string
  mappingSource?: string
  steps?: NetworkWatchCaseStep[]
  currentStepId?: string
  currentStepIndex?: number
  currentStepTitle?: string
  autoContext?: Record<string, unknown>
  testerUserId?: string
  userIdRange?: { start: number; end: number }
  watchPoints: NetworkWatchPoint[]
  startedAt: string
  updatedAt: string
  endedAt?: string
  dbBaseline?: Record<string, unknown>
  dbBaselineError?: string
  lifecycleId?: string
  manualSessionPath?: string
}

export type NetworkWatchExecutionRealtimeEvent = {
  action: 'started' | 'updated' | 'finished'
  execution: NetworkWatchExecution
}

export type NetworkWatchFinding = {
  id: string
  executionId: string
  caseId: string
  caseTitle: string
  stepId?: string
  stepIndex?: number
  stepTitle?: string
  requirementId?: string
  requirementTitle?: string
  testerUserId?: string
  source: 'db_probe' | 'traffic' | 'browser' | 'manual'
  severity: 'info' | 'low' | 'medium' | 'high'
  status: 'open' | 'resolved' | 'ignored'
  title: string
  summary: string
  watchPointTitle?: string
  expected?: string
  evidence: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

export type NetworkWatchDbProbeResult = {
  execution: NetworkWatchExecution
  findings: NetworkWatchFinding[]
  probes: Array<Record<string, unknown>>
  sqlSelection?: Record<string, unknown>
  message: string
}

export type NetworkWatchExecutionEvidence = {
  execution: NetworkWatchExecution
  summary: {
    events: number
    candidates: number
    findings: number
    highFindings: number
  }
  events: NetworkWatchEvent[]
  candidates: NetworkWatchCandidate[]
  findings: NetworkWatchFinding[]
}

export type NetworkWatchIssueAnalysis = {
  executionId: string
  analysis: string
  evidenceSummary: {
    events?: number
    candidates?: number
    findings?: number
    highFindings?: number
    dbProbeTriggered?: boolean
    dbProbeError?: string
    codeAnalysisError?: string
    codeAnalysisSkipped?: boolean
  }
}

async function getJson<T>(url: string): Promise<T> {
  return requestJson<T>(url, {
    action: '实时监测请求',
    connectionMessage: '无法连接实时监测服务，请确认 network-watch-service 已启动'
  })
}

async function postJson<T>(url: string, body?: Record<string, unknown>): Promise<T> {
  return sendJson<T>('POST', url, body)
}

async function patchJson<T>(url: string, body?: Record<string, unknown>): Promise<T> {
  return sendJson<T>('PATCH', url, body)
}

async function sendJson<T>(method: 'POST' | 'PATCH', url: string, body?: Record<string, unknown>): Promise<T> {
  return requestJson<T>(url, {
    ...jsonRequest(body ?? {}, { method }),
    action: '实时监测请求',
    connectionMessage: '无法连接实时监测服务，请确认 network-watch-service 已启动'
  })
}

export function fetchNetworkWatchHealth() {
  return getJson<NetworkWatchHealth>('/api/network-watch/health')
}

export function fetchNetworkWatchCandidates() {
  return getJson<NetworkWatchCandidate[]>('/api/network-watch/candidates')
}

export function fetchNetworkWatchDrafts() {
  return getJson<NetworkWatchDraft[]>('/api/network-watch/drafts')
}

export function fetchNetworkWatchSubmitted() {
  return getJson<NetworkWatchSubmitted[]>('/api/network-watch/submitted')
}

export function fetchNetworkWatchFindings() {
  return getJson<NetworkWatchFinding[]>('/api/network-watch/findings')
}

export function launchNetworkWatchBrowser(startUrl?: string) {
  return postJson<Record<string, unknown>>('/api/network-watch/browser/launch', {
    browser: 'chrome',
    startUrl: startUrl || 'https://example.com'
  })
}

export function fetchTestcaseMonitorIndex(refresh = false) {
  return getJson<TestcaseMonitorIndex>(`/api/network-watch/testcase-monitor-index${refresh ? '?refresh=1' : ''}`)
}

export function fetchRequirementCaseMap(refresh = false) {
  return getJson<RequirementCaseMap>(`/api/network-watch/requirement-case-map${refresh ? '?refresh=1' : ''}`)
}

export function fetchNetworkWatchCaseSuggestions(limit = 5) {
  return getJson<NetworkWatchCaseSuggestions>(`/api/network-watch/case-suggestions?limit=${encodeURIComponent(String(limit))}`)
}

export function fetchNetworkWatchAutoContextStatus(limit = 2) {
  return getJson<NetworkWatchAutoContextStatus>(`/api/network-watch/auto-context/status?limit=${encodeURIComponent(String(limit))}`)
}

export function fetchNetworkWatchReportSelection() {
  return getJson<{ selection: NetworkWatchReportSelection | null }>('/api/network-watch/report-selection')
}

export function fetchCurrentNetworkWatchExecution() {
  return getJson<{ current: NetworkWatchExecution | null }>('/api/network-watch/executions/current')
}

export function fetchNetworkWatchExecutionEvidence(executionId: string) {
  return getJson<NetworkWatchExecutionEvidence>(`/api/network-watch/executions/${encodeURIComponent(executionId)}/evidence`)
}

export function analyzeNetworkWatchIssue(executionId: string, feedback: string) {
  return postJson<NetworkWatchIssueAnalysis>(
    `/api/network-watch/executions/${encodeURIComponent(executionId)}/analyze-issue`,
    { feedback }
  )
}

export function startNetworkWatchExecution(payload: {
  caseId: string
  caseTitle: string
  caseFile?: string
  requirementId?: string
  requirementTitle?: string
  steps?: NetworkWatchCaseStep[]
  currentStepId?: string
  currentStepIndex?: number
  currentStepTitle?: string
  testerUserId?: string
  userIdRange?: { start: number; end: number }
  watchPoints: NetworkWatchPoint[]
  lifecycleId?: string
}) {
  return postJson<NetworkWatchExecution>('/api/network-watch/executions/start', payload)
}

export function finishNetworkWatchExecution(id: string, status: 'completed' | 'cancelled' = 'completed') {
  return postJson<NetworkWatchExecution>(`/api/network-watch/executions/${id}/finish`, { status })
}

export function updateNetworkWatchExecutionStep(
  id: string,
  payload: {
    currentStepId?: string
    currentStepIndex?: number
    currentStepTitle?: string
  }
) {
  return patchJson<NetworkWatchExecution>(`/api/network-watch/executions/${id}/current-step`, payload)
}

export function runNetworkWatchDbProbe() {
  return postJson<NetworkWatchDbProbeResult>('/api/network-watch/db-probe/run')
}

export function confirmNetworkWatchDraft(id: string) {
  return postJson<NetworkWatchDraft>(`/api/network-watch/drafts/${id}/confirm`)
}

export function submitNetworkWatchDraft(id: string) {
  return postJson<Record<string, unknown>>(`/api/network-watch/drafts/${id}/submit-feishu`)
}
