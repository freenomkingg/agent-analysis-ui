import type { BranchMatchedApp } from './workspace'
import type { TestCollaborationContext } from './testRisk'
import type { ChatMessage } from './chat'
import { jsonRequest, requestJson } from './http'

export type TestDataTaskStatus =
  | 'running'
  | 'awaiting_confirmation'
  | 'complete'
  | 'blocked'
  | 'error'

export type TestDataArtifact = {
  path: string
  ready: boolean
}

export type TestDataRecipe = {
  id: string
  name: string
  version: string
  description: string
  prompt: string
  requiredInputs: string[]
}

export type TestDataTaskState = {
  id: string
  status: TestDataTaskStatus
  stage: string
  message: string
  environment: 'sit' | 'uat' | 'prod'
  executeAllowed: boolean
  executionConfirmedAt: number
  createdAt: number
  updatedAt: number
  finishedAt: number
  timings?: {
    totalStartedAt: number
    totalEndedAt: number
    totalElapsedMs: number
    currentStage: string
    phases: Record<string, {
      startedAt: number
      endedAt: number
      durationMs: number
    }>
  }
  lifecycleId: string
  runDir: string
  dataPrefix: string
  contextSnapshot: {
    storyId?: string
    requirementTitle?: string
    repositoryCount?: number
    repositories?: Array<{
      app?: string
      workBranch?: string
      backendBranch?: string
      frontendBranch?: string
    }>
    caseCount?: number
    dataRecipeCount?: number
    stableTestData?: string
    previousConversationCount?: number
  }
  knowledge: {
    mode?: 'local-obsidian-only'
    root?: string
    retrievalElapsedMs?: number
    plannerMode?: 'local-knowledge-recipe' | 'agent' | 'mock'
    reuseFound?: boolean
    ragHitCount?: number
    sourceCount?: number
    sourceFiles?: string[]
    sources?: Array<{
      source: string
      status: 'ok' | 'unavailable' | 'empty' | 'stale'
      confidence: number
    }>
  }
  planSummary: {
    goal?: string
    nodeCount?: number
    entryPointKinds?: string[]
    rollbackAvailable?: boolean
    plannerMode?: 'local-knowledge-recipe' | 'agent' | 'mock'
    recipe?: {
      id: string
      name: string
      version: string
      fastPath: boolean
      inputs: Record<string, unknown>
      sourceFiles: string[]
      verificationSteps: string[]
    } | null
    previewNodes?: Array<{
      id: string
      name: string
      kind: string
      url: string
      topic: string
      tag: string
      delayTime: string
      body: unknown
      preconditions: string[]
      cleanupLimitations: string[]
    }>
  }
  execution: {
    taskId?: string
    environment?: string
    dryRun?: boolean
    dataPrefix?: string
    status?: 'success' | 'partial_success' | 'blocked'
    nodes?: Array<{
      id: string
      status: string
      path?: string
      attempts?: number
      error?: string
      blocker?: {
        node?: string
        attemptedPaths?: string[]
        nextAction?: string
      } | null
    }>
  } | null
  verification: {
    taskId?: string
    status?: 'planned' | 'passed' | 'failed'
    assertionCount?: number
    passed?: number
    planned?: number
    failed?: number
  } | null
  artifacts: Record<'context' | 'lifecycle' | 'knowledge' | 'codeFacts' | 'plan' | 'dryRun' | 'executionSummary' | 'verification' | 'rollback', TestDataArtifact>
  error: string
  analysis: string
}

export function startTestDataTask(payload: {
  goal: string
  environment: 'sit' | 'uat' | 'prod'
  lifecycleId?: string
  useAppContext: boolean
  app: string
  branch: string
  branchAppContexts: BranchMatchedApp[]
  requirementContext?: {
    storyId?: string
    title?: string
    url?: string
    prdUrl?: string
    techDocUrl?: string
    notes?: string
  }
  collaborationContext?: TestCollaborationContext
  previousContext?: {
    analysis?: string
    conversation?: ChatMessage[]
  }
  attachments?: Array<{
    filename: string
    mimeType: string
    dataBase64: string
  }>
  modelId?: string
}): Promise<TestDataTaskState> {
  return requestJson<TestDataTaskState>('/api/test-data/start', {
    ...jsonRequest(payload),
    action: '测试造数 dry-run'
  })
}

export function fetchTestDataTaskState(taskId: string): Promise<TestDataTaskState> {
  const query = new URLSearchParams({ id: taskId })
  return requestJson<TestDataTaskState>(`/api/test-data/status?${query.toString()}`, {
    action: '测试造数状态查询'
  })
}

export async function fetchTestDataRecipes(): Promise<TestDataRecipe[]> {
  const response = await requestJson<{ recipes: TestDataRecipe[] }>('/api/test-data/recipes', {
    action: '测试造数快速配方查询'
  })
  return response.recipes
}

export function executeTestDataTask(taskId: string, note = ''): Promise<TestDataTaskState> {
  return requestJson<TestDataTaskState>(`/api/test-data/${encodeURIComponent(taskId)}/execute`, {
    ...jsonRequest({ confirmed: true, note }),
    action: '确认执行 SIT 测试造数'
  })
}
