import type { SqlSnippet } from '@/api/analyze'
import type { ChatMessage } from '@/api/chat'
import type { TestCollaborationContext, TestRiskAssessResponse } from '@/api/testRisk'
import type { BranchMatchedApp } from '@/api/workspace'

export const SESSION_STORAGE_KEY = 'agent-analysis-ui.session.v1'

export type AgentProvider = 'cursor' | 'codex'

export type TestCaseWorkspaceTab =
  | 'generate'
  | 'upload'
  | 'execute'
  | 'reports'
  | 'data'
  | 'recording'
  | 'knowledge'
  | 'monitor'
  | 'defect'
  | 'tools'
  | 'none'

export type PersistedSession = {
  appChosen: string
  branch: string
  backendBranch?: string
  frontendBranch?: string
  branchMatchedApps?: BranchMatchedApp[]
  provider?: AgentProvider
  providerTouched?: boolean
  modelId?: string
  /** true：分析绑定所选子应用与分支；false：仅用 freenomwork 工作区根目录 */
  bindAppContext?: boolean
  question: string
  generatePrdLink?: string
  generateTechDocLink?: string
  testCollaborationContext?: TestCollaborationContext
  testRiskAssessment?: TestRiskAssessResponse | null
  analysis: string
  sqlBlocks: SqlSnippet[]
  chatMessages?: ChatMessage[]
  metaMode: string
  /** 底部工作区：测试用例生成 / 上传 / 执行 / 知识库模式 */
  testCaseTab?: TestCaseWorkspaceTab
}

function isSqlSnippet(x: unknown): x is SqlSnippet {
  if (!x || typeof x !== 'object') return false
  const o = x as Record<string, unknown>
  return typeof o.database === 'string' && Array.isArray(o.tables) && Array.isArray(o.statements)
}

function parseTestCaseTab(d: Record<string, unknown>): TestCaseWorkspaceTab {
  const t = d.testCaseTab
  if (
    t === 'upload' ||
    t === 'execute' ||
    t === 'generate' ||
    t === 'reports' ||
    t === 'data' ||
    t === 'recording' ||
    t === 'knowledge' ||
    t === 'monitor' ||
    t === 'defect' ||
    t === 'tools' ||
    t === 'none'
  ) {
    return t
  }
  if (t === 'doc') return 'none'
  if (t === 'requirement') return 'generate'
  if (t === 'knowledge-ingest') return 'knowledge'
  if (d.testCaseWorkflow === true) return 'generate'
  return 'generate'
}

function parseChatMessages(d: Record<string, unknown>): ChatMessage[] {
  if (!Array.isArray(d.chatMessages)) return []
  return d.chatMessages
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map((m): ChatMessage => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: typeof m.content === 'string' ? m.content : ''
    }))
    .filter((m) => m.content.trim())
    .slice(-80)
}

function parseBranchMatchedApps(d: Record<string, unknown>): BranchMatchedApp[] {
  if (!Array.isArray(d.branchMatchedApps)) return []
  return d.branchMatchedApps
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map((x) => ({
      app: typeof x.app === 'string' ? x.app : '',
      path: typeof x.path === 'string' ? x.path : '',
      backendBranch: typeof x.backendBranch === 'string' ? x.backendBranch : '',
      frontendBranch: typeof x.frontendBranch === 'string' ? x.frontendBranch : ''
    }))
    .filter((x) => x.app && (x.backendBranch || x.frontendBranch))
    .slice(0, 120)
}

function parseTestCollaborationContext(d: Record<string, unknown>): TestCollaborationContext {
  return {
    changeSummary: typeof d.changeSummary === 'string' ? d.changeSummary : '',
    impactScope: typeof d.impactScope === 'string' ? d.impactScope : '',
    compatibilityNotes: typeof d.compatibilityNotes === 'string' ? d.compatibilityNotes : '',
    stableTestData: typeof d.stableTestData === 'string' ? d.stableTestData : '',
    defectFeedback: typeof d.defectFeedback === 'string' ? d.defectFeedback : '',
    releaseGate: typeof d.releaseGate === 'string' ? d.releaseGate : '',
    userConfirmation: typeof d.userConfirmation === 'string' ? d.userConfirmation : '',
    autoDetected: d.autoDetected === true
  }
}

export function loadSession(): PersistedSession | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as unknown
    if (!data || typeof data !== 'object') return null
    const d = data as Record<string, unknown>
    const appChosen = typeof d.appChosen === 'string' ? d.appChosen : ''
    const branch = typeof d.branch === 'string' ? d.branch : 'main'
    const backendBranch = typeof d.backendBranch === 'string' ? d.backendBranch : ''
    const frontendBranch = typeof d.frontendBranch === 'string' ? d.frontendBranch : ''
    const branchMatchedApps = parseBranchMatchedApps(d)
    const provider: AgentProvider | undefined = d.provider === 'codex' || d.provider === 'cursor' ? d.provider : undefined
    const providerTouched = d.providerTouched === true
    const modelId = typeof d.modelId === 'string' ? d.modelId : undefined
    const bindAppContext = d.bindAppContext === false ? false : true
    const question = typeof d.question === 'string' ? d.question : ''
    const generatePrdLink = typeof d.generatePrdLink === 'string' ? d.generatePrdLink : ''
    const generateTechDocLink = typeof d.generateTechDocLink === 'string' ? d.generateTechDocLink : ''
    const testCollaborationContext =
      d.testCollaborationContext && typeof d.testCollaborationContext === 'object'
        ? parseTestCollaborationContext(d.testCollaborationContext as Record<string, unknown>)
        : {}
    const testRiskAssessment =
      d.testRiskAssessment && typeof d.testRiskAssessment === 'object'
        ? (d.testRiskAssessment as TestRiskAssessResponse)
        : null
    const analysis = typeof d.analysis === 'string' ? d.analysis : ''
    const metaMode = typeof d.metaMode === 'string' ? d.metaMode : ''
    const testCaseTab = parseTestCaseTab(d)
    const chatMessages = parseChatMessages(d)

    let sqlBlocks: SqlSnippet[] = []
    if (Array.isArray(d.sqlBlocks)) {
      sqlBlocks = d.sqlBlocks.filter(isSqlSnippet)
    }

    return {
      appChosen,
      branch,
      backendBranch,
      frontendBranch,
      branchMatchedApps,
      provider,
      providerTouched,
      modelId,
      bindAppContext,
      question,
      generatePrdLink,
      generateTechDocLink,
      testCollaborationContext,
      testRiskAssessment,
      analysis,
      sqlBlocks,
      chatMessages,
      metaMode,
      testCaseTab
    }
  } catch {
    return null
  }
}

export function saveSession(payload: PersistedSession): void {
  try {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(payload))
  } catch {
    /* 配额满或隐私模式 */
  }
}
