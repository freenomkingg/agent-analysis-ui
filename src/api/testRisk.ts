import type { BranchMatchedApp } from './workspace'

export type TestRiskLevel = 'low' | 'medium' | 'high'
export type TestRiskGapSeverity = 'low' | 'medium' | 'high'

export type TestRiskDefectSample = {
  id: string
  title: string
  severity?: string
  url?: string
}

export type TestRiskPattern = {
  patternKey: string
  patternName: string
  score: number
  reason: string
  testFocus: string
  requiredCases: string[]
  riskPrompts?: string[]
  simulationIdeas?: string[]
  fixSuggestions?: string[]
  executionChecks?: string[]
  sampleDefects: TestRiskDefectSample[]
}

export type TestRiskGap = {
  title: string
  severity: TestRiskGapSeverity
  suggestion: string
  source: string
}

export type TestRiskAssessResponse = {
  summary: {
    level: TestRiskLevel
    conclusion: string
    canContinue: boolean
  }
  patterns: TestRiskPattern[]
  gaps: TestRiskGap[]
  confirmItems: string[]
  meta: {
    sources: string[]
    defectSampleCount: number
    refreshedAt?: string
    collaborationContextReceived?: boolean
  }
  error?: string
}

export type TestCollaborationContext = {
  changeSummary?: string
  impactScope?: string
  compatibilityNotes?: string
  stableTestData?: string
  defectFeedback?: string
  releaseGate?: string
  userConfirmation?: string
  autoDetected?: boolean
}

export type TestRiskRefreshResponse = {
  ok: boolean
  file?: string
  fetchedAt?: string
  totalUnique?: number
  imported?: number
  message?: string
  error?: string
}

export async function assessTestRisk(payload: {
  prdLink?: string
  techDocLink?: string
  collaborationContext?: TestCollaborationContext
  question?: string
  testcaseMarkdown?: string
  app?: string
  branchAppContexts?: BranchMatchedApp[]
}): Promise<TestRiskAssessResponse> {
  const res = await fetch('/api/test-risk/assess', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })
  const data = (await res.json()) as TestRiskAssessResponse
  if (!res.ok && !data.summary) {
    throw new Error(data.error || `风险体检失败 (${res.status})`)
  }
  return data
}

export async function refreshMarketingDefects(): Promise<TestRiskRefreshResponse> {
  const res = await fetch('/api/test-risk/refresh-marketing-defects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  })
  const data = (await res.json()) as TestRiskRefreshResponse
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `刷新线上缺陷失败 (${res.status})`)
  }
  return data
}
