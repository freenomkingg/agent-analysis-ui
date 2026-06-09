import type { BranchMatchedApp } from './workspace'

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

function backendUnavailableMessage(action: string): string {
  return `无法连接后端 API（127.0.0.1:8787），${action}未发出。请在 /Users/wangchengjun/Desktop/freenomwork/agent-analysis-ui 目录运行 npm run dev，并确认 8787 服务已启动。`
}

async function safeFetch(input: RequestInfo | URL, init: RequestInit | undefined, action: string): Promise<Response> {
  try {
    return await fetch(input, init)
  } catch {
    throw new Error(backendUnavailableMessage(action))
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
  const res = await safeFetch('/api/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }, '分析请求')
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
  return res.json() as Promise<AnalyzeResponse>
}

export type TestcaseExecuteTaskStart = {
  id: string
  status: 'running' | 'complete' | 'error'
  stage?: string
  message?: string
  createdAt?: number
  updatedAt?: number
}

export type TestcaseExecuteTaskState = {
  id: string
  status: 'running' | 'complete' | 'error'
  stage?: string
  message?: string
  testcaseCount?: number
  batchCount?: number
  batchSize?: number
  completedBatches?: number
  completedCases?: number
  error?: string
  result?: AnalyzeResponse
}

export async function startTestcaseExecute(payload: {
  app: string
  branch: string
  provider?: 'cursor' | 'codex'
  modelId?: string
  question: string
  useAppContext?: boolean
  branchAppContexts?: BranchMatchedApp[]
}): Promise<TestcaseExecuteTaskStart> {
  const res = await safeFetch('/api/testcase-execute/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }, '测试执行任务')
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
  return res.json() as Promise<TestcaseExecuteTaskStart>
}

export async function fetchTestcaseExecuteTaskState(taskId: string): Promise<TestcaseExecuteTaskState> {
  const q = new URLSearchParams({ id: taskId })
  const res = await safeFetch(`/api/testcase-execute/status?${q.toString()}`, undefined, '测试执行进度查询')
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
  return res.json() as Promise<TestcaseExecuteTaskState>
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
}): Promise<TestcaseExecuteTaskStart> {
  const res = await safeFetch('/api/testcase-generate/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }, '测试用例生成任务')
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
  return res.json() as Promise<TestcaseExecuteTaskStart>
}

export async function fetchTestcaseGenerateTaskState(taskId: string): Promise<TestcaseExecuteTaskState> {
  const q = new URLSearchParams({ id: taskId })
  const res = await safeFetch(`/api/testcase-generate/status?${q.toString()}`, undefined, '测试用例生成进度查询')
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
  return res.json() as Promise<TestcaseExecuteTaskState>
}
