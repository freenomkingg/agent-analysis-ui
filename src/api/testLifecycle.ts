import type { BranchMatchedApp } from './workspace'
import { jsonRequest, requestJson } from './http'

export type TestLifecycleStageStatus = 'pending' | 'running' | 'complete' | 'blocked' | 'skipped'

export type TestLifecycleContext = {
  schemaVersion: number
  lifecycleId: string
  status: string
  requirement: {
    storyId?: string
    title?: string
    prdUrl?: string
    techDocUrl?: string
  }
  environment: 'sit' | 'uat' | 'prod'
  repositories?: Array<{
    app?: string
    path?: string
    workBranch?: string
    baseBranch?: string
    layer?: string
  }>
  authorization?: {
    allowDefectSubmit?: boolean
  }
  oracles?: Array<Record<string, unknown>>
  cases?: Array<Record<string, unknown>>
  stages: Record<'context' | 'caseDesign' | 'data' | 'execution' | 'evidence' | 'defects' | 'report', TestLifecycleStageStatus>
  updatedAt: string
}

export type EnsureTestLifecycleResponse = TestLifecycleStatus & {
  context: TestLifecycleContext
  summary: NonNullable<TestLifecycleStatus['summary']>
  lifecycleId: string
  contextPath: string
  reused: boolean
  switched: boolean
}

export type TestLifecycleStatus = {
  ready: boolean
  skills: Record<string, {
    name: string
    ready: boolean
    requiredVersion: string
    installedVersion: string
    skillPath: string
    missing: string[]
  }>
  context: TestLifecycleContext | null
  summary: {
    lifecycleId: string
    status: string
    requirementTitle: string
    environment: string
    activeStage: string
    completedStages: number
    totalStages: number
    caseCount: number
    updatedAt: string
  } | null
  contextPath: string
  currentPath: string
}

export function fetchTestLifecycleStatus(refresh = false): Promise<TestLifecycleStatus> {
  return requestJson<TestLifecycleStatus>(`/api/test-lifecycle/status${refresh ? '?refresh=1' : ''}`, {
    action: '测试生命周期状态查询'
  })
}

export function ensureTestLifecycle(payload: {
  lifecycleId?: string
  requirement?: {
    storyId?: string
    title?: string
    url?: string
    prdUrl?: string
    techDocUrl?: string
    notes?: string
  }
  environment?: 'sit' | 'uat' | 'prod'
  repositories?: BranchMatchedApp[]
  entry?: 'workspace' | 'testcase-generate' | 'testcase-execute' | 'test-data' | 'network-watch' | 'defect-submit'
  authorization?: {
    allowDefectSubmit?: boolean
  }
}): Promise<EnsureTestLifecycleResponse> {
  return requestJson<EnsureTestLifecycleResponse>('/api/test-lifecycle/ensure', {
    ...jsonRequest(payload),
    action: '测试生命周期上下文确认'
  })
}
