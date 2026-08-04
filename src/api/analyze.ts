import type { BranchMatchedApp } from './workspace'
import { jsonRequest, requestJson } from './http'

export interface SqlSnippet {
  database: string
  tables: string[]
  description?: string
  statements: string[]
}

export interface AnalyzeResponse {
  analysis: string
  sql?: SqlSnippet[]
  meta?: {
    mode: 'cursor' | 'codex' | 'mock' | 'error'
    provider?: 'cursor' | 'codex'
    message?: string
    gitCheckout?: {
      skipped?: boolean
      reason?: string
      rev?: string
      branch?: string
      fetched?: boolean
    }
    gitCheckouts?: Array<{
      app?: string
      skipped?: boolean
      reason?: string
      rev?: string
      branch?: string
      fetched?: boolean
    }>
  }
}

export type AnalyzeAttachmentPayload = {
  filename: string
  mimeType: string
  dataBase64: string
}

export async function analyzeIssue(payload: {
  app: string
  branch: string
  provider?: 'cursor' | 'codex'
  modelId?: string
  question: string
  taskMode?: 'testcase-generate' | 'testcase-execute' | 'defect-submit' | 'script-recording'
  /** 默认 true；为 false 时以 freenomwork 根目录为 Agent 工作区，不绑定子应用/分支 */
  useAppContext?: boolean
  branchAppContexts?: BranchMatchedApp[]
  attachments?: AnalyzeAttachmentPayload[]
}): Promise<AnalyzeResponse> {
  return requestJson<AnalyzeResponse>('/api/analyze', {
    ...jsonRequest(payload),
    action: '分析请求'
  })
}

export type TestcaseExecuteTaskStart = {
  id: string
  status: TestcaseExecuteTaskStatus
  stage?: string
  message?: string
  createdAt?: number
  updatedAt?: number
  lifecycleId?: string
  lifecyclePath?: string
}

export type TestcaseExecuteTaskStatus = 'running' | 'awaiting_confirmation' | 'blocked' | 'complete' | 'error' | 'cancelled'

export type ServiceTestPendingAction = {
  type: string
  title: string
  summary: string
  risk?: string
  requiresConfirmation?: boolean
  proposedCommand?: string
}

export type TestcaseExecuteTaskState = {
  id: string
  status: TestcaseExecuteTaskStatus
  stage?: string
  message?: string
  testcaseCount?: number
  batchCount?: number
  batchSize?: number
  completedBatches?: number
  completedCases?: number
  smokeCaseCount?: number
  currentCaseId?: string
  error?: string
  result?: AnalyzeResponse
  engine?: 'service-agent' | 'legacy'
  mode?: 'smoke' | 'full'
  environment?: 'sit' | 'uat' | 'prod'
  runDir?: string
  pendingAction?: ServiceTestPendingAction | null
  agentMessage?: string
  artifacts?: {
    runState?: string
    reportMarkdown?: string
    reportJson?: string
    publishedMarkdown?: string
    publishedHtml?: string
    qualityConclusion?: string
    submissionConclusion?: string
    releaseConclusion?: string
    smokeSummary?: Record<string, number>
    fullSummary?: Record<string, number>
    submissionGate?: unknown
  } | null
  lifecycleId?: string
  lifecyclePath?: string
}

export type ServiceTestPreflight = {
  ready: boolean
  checkedAt: number
  submissionEnabled: boolean
  checks: Array<{
    key: string
    label: string
    ready: boolean
    detail: string
    required: boolean
  }>
}

export async function startTestcaseExecute(payload: {
  app: string
  branch: string
  provider?: 'cursor' | 'codex'
  modelId?: string
  question: string
  useAppContext?: boolean
  branchAppContexts?: BranchMatchedApp[]
  attachments?: AnalyzeAttachmentPayload[]
  executionEngine?: 'service-agent' | 'legacy'
  environment?: 'sit' | 'uat' | 'prod'
  requirementContext?: { storyId?: string; url?: string; title?: string }
  lifecycleId?: string
}): Promise<TestcaseExecuteTaskStart> {
  return requestJson<TestcaseExecuteTaskStart>('/api/testcase-execute/start', {
    ...jsonRequest(payload),
    action: '测试执行任务'
  })
}

export async function fetchServiceTestPreflight(refresh = false): Promise<ServiceTestPreflight> {
  const q = refresh ? '?refresh=1' : ''
  return requestJson<ServiceTestPreflight>(`/api/service-test/preflight${q}`, {
    action: '服务端测试环境预检'
  })
}

export async function resumeTestcaseExecuteTask(
  taskId: string,
  payload: { decision: 'continue_readonly' | 'confirm' | 'cancel'; note?: string }
): Promise<TestcaseExecuteTaskState> {
  return requestJson<TestcaseExecuteTaskState>(`/api/testcase-execute/${encodeURIComponent(taskId)}/resume`, {
    ...jsonRequest(payload),
    action: '服务端测试任务续跑'
  })
}

export async function fetchTestcaseExecuteTaskState(taskId: string): Promise<TestcaseExecuteTaskState> {
  const q = new URLSearchParams({ id: taskId })
  return requestJson<TestcaseExecuteTaskState>(`/api/testcase-execute/status?${q.toString()}`, {
    action: '测试执行进度查询'
  })
}

export async function startTestcaseGenerate(payload: {
  app: string
  branch: string
  provider?: 'cursor' | 'codex'
  modelId?: string
  question: string
  useAppContext?: boolean
  branchAppContexts?: BranchMatchedApp[]
  attachments?: AnalyzeAttachmentPayload[]
  lifecycleId?: string
  environment?: 'sit' | 'uat' | 'prod'
  requirementContext?: {
    storyId?: string
    title?: string
    url?: string
    prdUrl?: string
    techDocUrl?: string
    notes?: string
  }
}): Promise<TestcaseExecuteTaskStart> {
  return requestJson<TestcaseExecuteTaskStart>('/api/testcase-generate/start', {
    ...jsonRequest(payload),
    action: '测试用例生成任务'
  })
}

export async function fetchTestcaseGenerateTaskState(taskId: string): Promise<TestcaseExecuteTaskState> {
  const q = new URLSearchParams({ id: taskId })
  return requestJson<TestcaseExecuteTaskState>(`/api/testcase-generate/status?${q.toString()}`, {
    action: '测试用例生成进度查询'
  })
}
