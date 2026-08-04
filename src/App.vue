<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  analyzeIssue,
  fetchServiceTestPreflight,
  fetchTestcaseGenerateTaskState,
  fetchTestcaseExecuteTaskState,
  resumeTestcaseExecuteTask,
  startTestcaseGenerate,
  startTestcaseExecute,
  type ServiceTestPreflight,
  type SqlSnippet,
  type TestcaseExecuteTaskState
} from '@/api/analyze'
import {
  fetchAgileCaseUploadFiles,
  uploadAgileCaseUploadFile,
  type AgileCaseUploadFile,
  type AgileUploadResponse
} from '@/api/agileUpload'
import { sendChatMessage, type ChatMessage } from '@/api/chat'
import { ingestKnowledgeBase, saveKnowledgeBaseNote, type KnowledgeIngestResponse } from '@/api/knowledgeBase'
import {
  matchKnowledgeBase,
  type KnowledgeBaseAddressMatch,
  type KnowledgeBaseMatchedSource
} from '@/api/knowledgeBaseMatch'
import {
  analyzeNetworkWatchIssue,
  confirmNetworkWatchDraft,
  fetchNetworkWatchCandidates,
  fetchNetworkWatchDrafts,
  fetchNetworkWatchFindings,
  fetchNetworkWatchHealth,
  fetchNetworkWatchExecutionEvidence,
  fetchNetworkWatchSubmitted,
  fetchNetworkWatchCaseSuggestions,
  fetchNetworkWatchAutoContextStatus,
  fetchNetworkWatchReportSelection,
  fetchCurrentNetworkWatchExecution,
  fetchRequirementCaseMap,
  fetchTestcaseMonitorIndex,
  finishNetworkWatchExecution,
  launchNetworkWatchBrowser,
  runNetworkWatchDbProbe,
  startNetworkWatchExecution,
  submitNetworkWatchDraft,
  updateNetworkWatchExecutionStep,
  type NetworkWatchExecution,
  type NetworkWatchExecutionEvidence,
  type NetworkWatchIssueAnalysis,
  type NetworkWatchEvent,
  type NetworkWatchCandidate,
  type NetworkWatchDraft,
  type NetworkWatchExecutionRealtimeEvent,
  type NetworkWatchFinding,
  type NetworkWatchHealth,
  type NetworkWatchCaseSuggestion,
  type NetworkWatchAutoContextStatus,
  type NetworkWatchReportSelection,
  type NetworkWatchSubmitted,
  type RequirementCaseMap,
  type TestcaseMonitorCase,
  type TestcaseMonitorIndex
} from '@/api/networkWatch'
import {
  ensureTestLifecycle,
  fetchTestLifecycleStatus,
  type TestLifecycleStageStatus,
  type TestLifecycleStatus
} from '@/api/testLifecycle'
import {
  executeTestDataTask,
  fetchTestDataRecipes,
  fetchTestDataTaskState,
  startTestDataTask,
  type TestDataRecipe,
  type TestDataTaskState
} from '@/api/testData'
import {
  deleteTestcaseReport,
  fetchTestcaseFileText,
  fetchTestcaseReports,
  type TestcaseReportFile
} from '@/api/testcaseReports'
import { submitReportDefect, type ReportDefectPayload } from '@/api/reportDefects'
import {
  validateUserGroups,
  type UserGroupEnvironmentResult,
  type UserGroupValidationResult
} from '@/api/userGroups'
import {
  assessTestRisk,
  refreshMarketingDefects,
  type TestCollaborationContext,
  type TestRiskAssessResponse,
  type TestRiskLevel
} from '@/api/testRisk'
import {
  fetchDbPreview,
  fetchDbSchemas,
  fetchDbStatus,
  fetchDbTables,
  runDbSelect,
  type DbPreview,
  type DbRunSelectResult,
  type DbStatus
} from '@/api/database'
import {
  fetchBranchRequirement,
  fetchBranchRequirementMappings,
  fetchBranchMatchedApps,
  fetchBranchScanState,
  fetchRecentBranches,
  saveBranchRequirementMapping,
  fetchWorkspaceApps,
  type BranchRequirementMappingOption,
  type BranchMatchedRequirement,
  type BranchMatchedApp,
  type BranchScanStats
} from '@/api/workspace'
import { buildSessionKbMarkdown, suggestKbFilename } from '@/utils/knowledgeExport'
import { filterApps } from '@/utils/fuzzy'
import { pickRelevantMysqlSchema } from '@/utils/mysqlSchemaPick'
import {
  extractTablesFromSql,
  pickRelevantMysqlTableWithHints,
  pickTableMatchingHints,
  qualifyMysqlTablesWithSchema
} from '@/utils/mysqlTablePick'
import { applyQuestionParamsToSql } from '@/utils/sqlQuestionParams'
import { highlightSqlToHtml } from '@/utils/sqlHighlight'
import { loadSession, saveSession, type AgentProvider, type TestCaseWorkspaceTab } from '@/utils/session'
import BranchMemoryInput from '@/components/BranchMemoryInput.vue'
import {
  findRememberedLifecycleId,
  findRememberedRequirement,
  loadBranchContextHistory,
  rememberBranchContext,
  saveBranchContextHistory,
  type BranchMemoryOption
} from '@/utils/branchContextHistory'
import { CITY_ID_MAPPINGS, type CityIdMapping } from '@/data/cityIdMappings'
import { MERCHANT_ID_MAPPINGS } from '@/data/merchantIdMappings'
import {
  ANALYZE_ATTACH_MAX_FILES,
  ANALYZE_ATTACH_MAX_TOTAL_BYTES,
  filterAnalyzeFiles,
  filesToAnalyzePayload
} from '@/utils/analyzeAttachments'

const appsAll = ref<string[]>([])
const appsLoading = ref(true)
const appSearch = ref('')
const appChosen = ref('')
const appOpen = ref(false)

const branchOptions = ref<string[]>([])
const branchLoading = ref(false)
/** 下拉内静默刷新列表（不禁用触发按钮，避免 disabled 失焦导致下拉立刻关闭） */
const branchListRefreshing = ref(false)
const branchLoadError = ref<string | null>(null)
const branch = ref('main')
const branchOpen = ref(false)
const backendBranch = ref('')
const frontendBranch = ref('')
const branchMatchedApps = ref<BranchMatchedApp[]>([])
const branchScanLoading = ref(false)
const branchScanRefreshing = ref(false)
const branchScanError = ref<string | null>(null)
const branchScanInfo = ref('')
const branchRequirementLoading = ref(false)
const branchRequirementError = ref<string | null>(null)
const branchMatchedRequirement = ref<BranchMatchedRequirement | null>(null)
const branchRequirementMappings = ref<BranchRequirementMappingOption[]>([])
const branchContextHistory = ref(loadBranchContextHistory())
const branchRequirementMappingsLoading = ref(false)
const branchRequirementMappingsError = ref<string | null>(null)
const branchRequirementMappingSaving = ref(false)
const branchRequirementMappingNotice = ref('')
const executionMappedRequirementLoading = ref(false)
const executionMappedRequirementError = ref<string | null>(null)

type ExecutionMappedRequirement = {
  storyId?: string
  storyTitle?: string
  storyName?: string
  storyAutoNumber?: string
  owner?: string
  ownerName?: string
  severity?: string
  source?: string
}

const executionMappedRequirement = ref<ExecutionMappedRequirement | null>(null)
let branchScanToken = 0
let branchRequirementToken = 0
const branchRequirementMappingRequests = new Set<string>()
let branchScanPollTimer: ReturnType<typeof window.setTimeout> | undefined
let networkWatchAutoProbeTimer: ReturnType<typeof window.setTimeout> | undefined
let networkWatchEventSource: EventSource | undefined
let networkWatchReconnectTimer: ReturnType<typeof window.setTimeout> | undefined
let networkWatchEvidenceRefreshTimer: ReturnType<typeof window.setTimeout> | undefined
let networkWatchLiveProbeTimer: ReturnType<typeof window.setTimeout> | undefined
let networkWatchSuggestionRefreshTimer: ReturnType<typeof window.setTimeout> | undefined
let networkWatchReportSelectionTimer: ReturnType<typeof window.setInterval> | undefined

type ModelOption = {
  id: string
  label: string
  caption: string
}

type ProviderOption = {
  id: AgentProvider
  label: string
  caption: string
}

const DEFAULT_AGENT_PROVIDER: AgentProvider = 'codex'
const PROVIDER_MIGRATION_STORAGE_KEY = 'agent-analysis-ui.provider-default-migrated.v1'
const CURSOR_MODEL_AUTO_MIGRATION_STORAGE_KEY = 'agent-analysis-ui.cursor-model-auto-migrated.v1'
const CODEX_MODEL_56_MIGRATION_STORAGE_KEY = 'agent-analysis-ui.codex-model-56-migrated.v1'

const providerOptions: ProviderOption[] = [
  { id: 'codex', label: 'Codex CLI', caption: '本机' },
  { id: 'cursor', label: 'Cursor Agent', caption: 'SDK' }
]

const modelOptionsByProvider: Record<AgentProvider, ModelOption[]> = {
  cursor: [
    { id: 'auto', label: 'Auto', caption: '自动选可用模型' },
    { id: 'gpt-5.5', label: 'GPT-5.5', caption: '1M Medium' },
    { id: 'composer-2.5', label: 'Composer 2.5', caption: '快速通用' },
    { id: 'claude-sonnet-4-6', label: 'Claude 4.6', caption: 'Sonnet' },
    { id: 'claude-opus-4.7', label: 'Claude Opus 4.7', caption: '深度推理' }
  ],
  codex: [
    { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', caption: '最新旗舰' },
    { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra', caption: '日常均衡' },
    { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', caption: '快速低成本' },
    { id: 'gpt-5.5', label: 'GPT-5.5', caption: '1M Medium' },
    { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', caption: '更快' }
  ]
}

const LEGACY_MODEL_ALIASES: Record<string, string> = {
  'composer-2': 'composer-2.5',
  'claude-4.6-sonnet': 'claude-sonnet-4-6'
}

function resolveModelId(provider: AgentProvider, modelId: string): string {
  const normalized = LEGACY_MODEL_ALIASES[modelId] ?? modelId
  const options = modelOptionsByProvider[provider]
  if (options.some((m) => m.id === normalized)) return normalized
  return options[0].id
}

const selectedProvider = ref<AgentProvider>(DEFAULT_AGENT_PROVIDER)
const providerTouched = ref(false)
const providerOpen = ref(false)
const selectedModelId = ref(modelOptionsByProvider[DEFAULT_AGENT_PROVIDER][0].id)
const modelOpen = ref(false)

/** true：分析绑定所选子应用与 Git 分支；false：仅用 freenomwork 工作区根目录 */
const bindAppContext = ref(true)

const question = ref('')
const generatePrdLink = ref('')
const generateTechDocLink = ref('')
const testCollaborationContext = ref<TestCollaborationContext>({
  changeSummary: '',
  impactScope: '',
  compatibilityNotes: '',
  stableTestData: '',
  defectFeedback: '',
  releaseGate: '',
  userConfirmation: '',
  autoDetected: true
})
/** 随分析提交，不落 localStorage */
type QuestionAttachRow = { id: string; file: File }
type QuestionDraft = { question: string; attachments: QuestionAttachRow[] }
type HandledClipboardEvent = ClipboardEvent & { __questionImagesHandled?: boolean }
const questionAttachments = ref<QuestionAttachRow[]>([])
const questionDragging = ref(false)
const questionFileInputRef = ref<HTMLInputElement | null>(null)
/** 底部工作区 Tab；none 为直接沟通（不套测试专用模板） */
const testCaseTab = ref<TestCaseWorkspaceTab>('generate')
const testCaseWorkspaceTabs: TestCaseWorkspaceTab[] = [
  'generate',
  'upload',
  'execute',
  'reports',
  'data',
  'recording',
  'knowledge',
  'monitor',
  'defect',
  'tools',
  'none'
]

function createEmptyQuestionDraft(): QuestionDraft {
  return { question: '', attachments: [] }
}

function createQuestionDrafts(): Record<TestCaseWorkspaceTab, QuestionDraft> {
  return Object.fromEntries(testCaseWorkspaceTabs.map((tab) => [tab, createEmptyQuestionDraft()])) as Record<TestCaseWorkspaceTab, QuestionDraft>
}

const questionDrafts = ref<Record<TestCaseWorkspaceTab, QuestionDraft>>(createQuestionDrafts())
const cityNameQuery = ref('')
const cityIdQuery = ref('')
const timestampNowMs = ref(Date.now())
const timestampPickedValue = ref(formatDateTimeLocalValue(new Date()))
const timestampCalendarMonth = ref(startOfMonth(new Date()))
const timestampPickerOpen = ref(false)
const timestampInput = ref('')
const timestampInputUnit = ref<'auto' | 'seconds' | 'milliseconds'>('auto')
const userGroupUserId = ref('')
const userGroupLoading = ref(false)
const userGroupError = ref<string | null>(null)
const userGroupResult = ref<UserGroupValidationResult | null>(null)
const userGroupResultSearch = ref('')
const defectWorkspaceMode = ref<'query' | 'submit'>('query')
let timestampClockTimer: ReturnType<typeof window.setInterval> | undefined

function saveQuestionDraft(tab = testCaseTab.value) {
  questionDrafts.value[tab] = {
    question: question.value,
    attachments: [...questionAttachments.value]
  }
}

function restoreQuestionDraft(tab = testCaseTab.value) {
  const draft = questionDrafts.value[tab] ?? createEmptyQuestionDraft()
  question.value = draft.question
  questionAttachments.value = [...draft.attachments]
  questionDragging.value = false
}

async function loadServiceTestPreflight(refresh = false) {
  serviceTestPreflightLoading.value = true
  serviceTestPreflightError.value = ''
  try {
    serviceTestPreflight.value = await fetchServiceTestPreflight(refresh)
  } catch (e) {
    serviceTestPreflightError.value = e instanceof Error ? e.message : '服务端测试环境预检失败'
  } finally {
    serviceTestPreflightLoading.value = false
  }
}

function switchTestCaseTab(tab: TestCaseWorkspaceTab) {
  if (tab === testCaseTab.value) return
  saveQuestionDraft(testCaseTab.value)
  testCaseTab.value = tab
  restoreQuestionDraft(tab)
  applyCompletedTestcaseResultForActiveTab()
}

function toggleTestCaseTab(tab: Exclude<TestCaseWorkspaceTab, 'none'>) {
  switchTestCaseTab(testCaseTab.value === tab ? 'none' : tab)
  if (testCaseTab.value === 'reports') void loadTestcaseReports()
  if (testCaseTab.value === 'execute') {
    void loadTestcaseCaseFiles()
    void loadServiceTestPreflight()
  }
  if (testCaseTab.value === 'upload') void loadAgileCaseUploadFiles()
  if (testCaseTab.value === 'monitor') void loadNetworkWatchDashboard()
  if (testCaseTab.value === 'data' && !testDataRecipes.value.length) void loadTestDataRecipes()
  if (testCaseTab.value !== 'none') void loadTestLifecycleStatus()
  if (testCaseTab.value === 'defect') {
    void loadBranchRequirementMappings()
    void refreshExecutionMappedRequirement()
  }
}
const loading = ref(false)
const testcaseGenerateTask = ref<TestcaseExecuteTaskState | null>(null)
const testcaseExecuteTask = ref<TestcaseExecuteTaskState | null>(null)
const testDataTask = ref<TestDataTaskState | null>(null)
const testDataRecipes = ref<TestDataRecipe[]>([])
const testDataActionBusy = ref(false)
const testDataExecuteConfirmed = ref(false)
const testDataExecuteNote = ref('')
const serviceTestEngine = ref<'service-agent' | 'legacy'>('service-agent')
const serviceTestEnvironment = ref<'sit' | 'uat' | 'prod'>('sit')
const testDataEnvironmentOptions = ['sit', 'uat', 'prod'] as const
const serviceTestPreflight = ref<ServiceTestPreflight | null>(null)
const serviceTestPreflightLoading = ref(false)
const serviceTestPreflightError = ref('')
const testLifecycleStatus = ref<TestLifecycleStatus | null>(null)
const testLifecycleLoading = ref(false)
const serviceTestResumeNote = ref('')
const serviceTestResumeBusy = ref(false)
const testcaseGeneratePromptEcho = ref('')
const testcaseExecutePromptEcho = ref('')
const testDataPromptEcho = ref('')
const taskProgressNow = ref(Date.now())
let testcaseGeneratePollTimer: ReturnType<typeof window.setTimeout> | undefined
let testcaseExecutePollTimer: ReturnType<typeof window.setTimeout> | undefined
let testDataPollTimer: ReturnType<typeof window.setTimeout> | undefined
let taskProgressClockTimer: ReturnType<typeof window.setInterval> | undefined
const TEST_LIFECYCLE_STATUS_CACHE_MS = 1_000
let testLifecycleStatusLoadedAt = 0
let testLifecycleStatusPromise: Promise<TestLifecycleStatus> | null = null
let testLifecycleStatusRequestId = 0

async function loadTestDataRecipes() {
  try {
    testDataRecipes.value = await fetchTestDataRecipes()
  } catch {
    testDataRecipes.value = []
  }
}

function selectTestDataRecipe(recipe: TestDataRecipe) {
  question.value = `${serviceTestEnvironment.value.toUpperCase()}，${recipe.prompt}`
  testDataTask.value = null
  testDataExecuteConfirmed.value = false
  error.value = null
  notice.value = null
}

function testDataPreviewBody(body: unknown): string {
  if (body === null || body === undefined) return '-'
  try {
    return JSON.stringify(body, null, 2)
  } catch {
    return String(body)
  }
}

async function loadTestLifecycleStatus(refresh = false): Promise<TestLifecycleStatus | null> {
  if (
    !refresh &&
    testLifecycleStatus.value &&
    Date.now() - testLifecycleStatusLoadedAt < TEST_LIFECYCLE_STATUS_CACHE_MS
  ) {
    return testLifecycleStatus.value
  }
  if (!refresh && testLifecycleStatusPromise) {
    try {
      return await testLifecycleStatusPromise
    } catch {
      return null
    }
  }
  testLifecycleLoading.value = true
  const requestId = ++testLifecycleStatusRequestId
  const request = fetchTestLifecycleStatus(refresh)
  testLifecycleStatusPromise = request
  try {
    const status = await request
    if (requestId === testLifecycleStatusRequestId) {
      testLifecycleStatus.value = status
      testLifecycleStatusLoadedAt = Date.now()
    }
    return status
  } catch {
    if (requestId === testLifecycleStatusRequestId) {
      testLifecycleStatus.value = null
      testLifecycleStatusLoadedAt = 0
    }
    return null
  } finally {
    if (testLifecycleStatusPromise === request) {
      testLifecycleStatusPromise = null
      testLifecycleLoading.value = false
    }
  }
}

function combinedLifecycleStatus(...values: TestLifecycleStageStatus[]): TestLifecycleStageStatus {
  if (values.includes('blocked')) return 'blocked'
  if (values.includes('running')) return 'running'
  if (values.every((value) => value === 'complete' || value === 'skipped')) return 'complete'
  return 'pending'
}

const lifecycleStageItems = computed(() => {
  const stages = testLifecycleStatus.value?.context?.stages
  if (!stages) return []
  return [
    { key: 'context', label: '上下文', status: stages.context },
    { key: 'cases', label: '用例', status: stages.caseDesign },
    { key: 'execution', label: '执行', status: combinedLifecycleStatus(stages.data, stages.execution) },
    { key: 'evidence', label: '证据', status: stages.evidence },
    { key: 'closure', label: '缺陷/报告', status: combinedLifecycleStatus(stages.defects, stages.report) }
  ]
})
const chatLoading = ref(false)
const error = ref<string | null>(null)
const chatError = ref<string | null>(null)
const notice = ref<string | null>(null)
const analysis = ref('')
const testRiskAssessment = ref<TestRiskAssessResponse | null>(null)
const testRiskLoading = ref(false)
const testRiskRefreshing = ref(false)
const testRiskError = ref<string | null>(null)
const testRiskRefreshNotice = ref<string | null>(null)
const sqlBlocks = ref<SqlSnippet[]>([])
const metaMode = ref<string>('')
const kbMatchDetails = ref<{
  primarySources: KnowledgeBaseMatchedSource[]
  relatedSources: KnowledgeBaseMatchedSource[]
  addressMatches: KnowledgeBaseAddressMatch[]
  elapsedMs?: number
  candidateCount?: number
} | null>(null)
const knowledgeIngestPreview = ref<KnowledgeIngestResponse | null>(null)
const knowledgeIngestLoading = ref(false)
const knowledgeIngestWriting = ref(false)
const knowledgeIngestWriteState = ref<'idle' | 'writing' | 'written' | 'duplicate' | 'error'>('idle')
const knowledgeWorkspaceMode = ref<'reuse' | 'ingest'>('reuse')
const chatMessages = ref<ChatMessage[]>([])
const testcaseReports = ref<TestcaseReportFile[]>([])
const testcaseCaseFiles = ref<TestcaseReportFile[]>([])
const selectedTestcaseCaseName = ref('')
const testcaseReportsDir = ref('/Users/wangchengjun/Desktop/obsidian/测试用例')
const testcaseReportsLoading = ref(false)
const testcaseReportsError = ref<string | null>(null)
const testcaseReportDeletingName = ref('')
const testcaseCaseFilesLoading = ref(false)
const testcaseCaseFilesError = ref<string | null>(null)
const agileUploadFiles = ref<AgileCaseUploadFile[]>([])
const agileUploadDir = ref('/Users/wangchengjun/Desktop/beifen/测试用例')
const selectedAgileUploadFileName = ref('')
const agileUploadLoading = ref(false)
const agileUploadFilesLoading = ref(false)
const agileUploadError = ref<string | null>(null)
const agileUploadResult = ref<AgileUploadResponse | null>(null)
const networkWatchHealth = ref<NetworkWatchHealth | null>(null)
const networkWatchCandidates = ref<NetworkWatchCandidate[]>([])
const networkWatchFindings = ref<NetworkWatchFinding[]>([])
const networkWatchDrafts = ref<NetworkWatchDraft[]>([])
const networkWatchSubmitted = ref<NetworkWatchSubmitted[]>([])
const networkWatchCaseSuggestions = ref<NetworkWatchCaseSuggestion[]>([])
const networkWatchCaseSuggestionEventCount = ref(0)
const networkWatchAutoContextStatus = ref<NetworkWatchAutoContextStatus | null>(null)
const networkWatchCaseSuggestionLoading = ref(false)
const networkWatchLoading = ref(false)
const networkWatchError = ref<string | null>(null)
const networkWatchLaunchUrl = ref('https://example.com')
const networkWatchLaunchMessage = ref<string | null>(null)
const networkWatchLaunching = ref(false)
const networkWatchDraftActionId = ref<string | null>(null)
const networkWatchDraftActionKind = ref<'confirm' | 'submit' | null>(null)
const testcaseMonitorIndex = ref<TestcaseMonitorIndex | null>(null)
const requirementCaseMap = ref<RequirementCaseMap | null>(null)
const currentNetworkWatchExecution = ref<NetworkWatchExecution | null>(null)
const networkWatchEvidence = ref<NetworkWatchExecutionEvidence | null>(null)
const networkWatchFeedback = ref('')
const networkWatchFeedbackBusy = ref(false)
const networkWatchFeedbackAnalysis = ref<NetworkWatchIssueAnalysis | null>(null)
const networkWatchFeedbackExecutionId = ref('')
const selectedMonitorReportName = ref('')
const selectedMonitorCaseKey = ref('')
const selectedMonitorStepId = ref('')
const monitorCaseSearch = ref('')
const monitorTesterUserId = ref('')
const lastAppliedMonitorReportSelectionAt = ref('')
const networkWatchExecutionBusy = ref(false)
const networkWatchStepBusy = ref(false)
const networkWatchIndexRefreshing = ref(false)
const networkWatchDbProbeRunning = ref(false)
const networkWatchProbeReason = ref('')
const networkWatchLastProbeReason = ref('')
const networkWatchLastProbeAt = ref('')
const networkWatchLastProbeExecutionId = ref('')

type SqlRunMeta = NonNullable<DbRunSelectResult['meta']>

type SqlRunEntry = {
  loading?: boolean
  error?: string
  columns?: string[]
  rows?: Record<string, unknown>[]
  rowCount?: number
  truncated?: boolean
  totalRows?: number
  meta?: SqlRunMeta
}
/** 右侧示例 SQL 逐条执行结果 key = run-{block}-{stmt} */
const sqlRunResults = ref<Record<string, SqlRunEntry>>({})
/** 每条示例 SQL 的本地编辑稿（key = blockIdx-stmtIdx），不参与会话持久化；sqlBlocks 变更时清空 */
const sqlStmtDraft = ref<Record<string, string>>({})

/** 为 true 时本次分析跳过知识库匹配，直接走 Agent */
const skipKbOnce = ref(false)

const dbStatus = ref<DbStatus | null>(null)
const dbLoading = ref(false)
const dbTables = ref<string[]>([])
const dbTablesLoading = ref(false)
const dbTable = ref('')
const dbLimit = ref(50)
const dbPreview = ref<DbPreview | null>(null)
const dbPreviewLoading = ref(false)
const dbPanelError = ref<string | null>(null)
const dbSchemas = ref<string[]>([])
const dbSchemasLoading = ref(false)
/** 当前 schema：优先 .env 且在服务端可见的库名，否则按「应用」目录名从库列表里推荐 */
const dbDatabase = ref('')
const dbSchemaSearch = ref('')
const dbSchemaOpen = ref(false)
const dbTableSearch = ref('')
const dbTableOpen = ref(false)

/** 首次从 localStorage 恢复快照前勿写入，避免空状态覆盖历史 */
const skipSessionPersist = ref(true)

function flushSessionToStorage() {
  saveQuestionDraft()
  saveSession({
    appChosen: appChosen.value,
    branch: branch.value,
    backendBranch: backendBranch.value.trim(),
    frontendBranch: frontendBranch.value.trim(),
    branchMatchedApps: branchMatchedApps.value,
    provider: selectedProvider.value,
    providerTouched: providerTouched.value,
    modelId: selectedModelId.value,
    bindAppContext: bindAppContext.value,
    question: question.value,
    generatePrdLink: generatePrdLink.value,
    generateTechDocLink: generateTechDocLink.value,
    testCollaborationContext: testCollaborationContext.value,
    testRiskAssessment: testRiskAssessment.value,
    analysis: analysis.value,
    sqlBlocks: sqlBlocks.value,
    chatMessages: chatMessages.value,
    metaMode: metaMode.value,
    testCaseTab: testCaseTab.value
  })
}

function shouldMigrateSavedProviderToCodex(_provider: AgentProvider | undefined): boolean {
  return false
}

function shouldRollbackSavedProviderToCursor(provider: AgentProvider | undefined): boolean {
  return false
}

function shouldMigrateSavedCursorModelToAuto(provider: AgentProvider | undefined, modelId?: string): boolean {
  if (provider !== 'cursor') return false
  if (modelId === 'auto') return false
  try {
    if (localStorage.getItem(CURSOR_MODEL_AUTO_MIGRATION_STORAGE_KEY) === 'done') return false
    localStorage.setItem(CURSOR_MODEL_AUTO_MIGRATION_STORAGE_KEY, 'done')
    return true
  } catch {
    return true
  }
}

function shouldMigrateSavedCodexModelTo56(provider: AgentProvider | undefined, modelId?: string): boolean {
  if (provider !== 'codex' || (modelId !== 'gpt-5.5' && modelId !== 'gpt-5.3-codex')) return false
  try {
    if (localStorage.getItem(CODEX_MODEL_56_MIGRATION_STORAGE_KEY) === 'done') return false
    localStorage.setItem(CODEX_MODEL_56_MIGRATION_STORAGE_KEY, 'done')
    return true
  } catch {
    return true
  }
}

function resolveRestoredModelId(provider: AgentProvider, modelId?: string): string {
  return modelId ? resolveModelId(provider, modelId) : modelOptionsByProvider[provider][0].id
}

function providerDisplayLabel(provider?: AgentProvider): string {
  return provider === 'cursor' ? 'Cursor' : 'Codex'
}

function persistNow() {
  if (skipSessionPersist.value) return
  flushSessionToStorage()
}

function debounce(fn: () => void, ms: number) {
  let t: ReturnType<typeof setTimeout> | undefined
  return () => {
    clearTimeout(t)
    t = setTimeout(fn, ms)
  }
}

const persistDebounced = debounce(persistNow, 450)

const scanBranchMatchedAppsDebounced = debounce(() => {
  if (skipSessionPersist.value) return
  void scanBranchMatchedApps()
}, 650)

const scanBranchRequirementDebounced = debounce(() => {
  if (skipSessionPersist.value) return
  void scanBranchRequirement()
}, 450)

/** 去掉段首已有编号，避免与界面自动序号叠成「1. 1.」 */
function stripLeadingSectionMarker(s: string): string {
  return s.replace(/^\s*\d+[\.)）、]\s+/, '').trimStart()
}

/** 将分析正文拆成若干段：优先按空行；整段时再按「行首 1. / 2.」切分 */
function splitAnalysisIntoSections(raw: string): string[] {
  const t = raw.trim()
  if (!t) return []
  const byBlank = t.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean)
  if (byBlank.length >= 2) return byBlank
  const only = byBlank[0] ?? t
  const numbered = only.split(/\n(?=\s*\d+[\.)）、]\s+)/).map((s) => s.trim()).filter(Boolean)
  if (numbered.length >= 2) return numbered
  return [only]
}

/** 展示用：单段内再拆成子点（长中文按句读；已有列表行则保留） */
function refineSectionChunks(s: string): string[] {
  const t = s.trim()
  if (!t) return []
  if (/^\*\*名称：\*\*[\s\S]*\n\*\*地址：\*\*/.test(t)) return [t]
  const lines = t.split(/\n/).map((x) => x.trim()).filter(Boolean)
  if (
    lines.length >= 2 &&
    lines.some((l) => /^[-*•]\s+/.test(l) || /^\d+[\.)）、]\s+/.test(l))
  ) {
    return lines.map((l) =>
      l.replace(/^[-*•]\s+/, '').replace(/^\d+[\.)）、]\s+/, '')
    )
  }
  if (t.length < 220) return [t]
  const sents = t.split(/(?<=[。！？])\s+/u).map((x) => x.trim()).filter(Boolean)
  if (sents.length >= 3) return sents
  if (sents.length >= 2 && t.length >= 260) return sents
  const semi = t.split(/；(?=\S)/u).map((x) => x.trim()).filter(Boolean)
  if (semi.length >= 2) return semi
  return [t]
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function escapeHtmlAttr(s: string): string {
  return escapeHtml(s).replace(/'/g, '&#39;')
}

/** 路径、分支、反引号、技能式 kebab 名等非重叠高亮（先匹配优先） */
function highlightAnalysisHtml(raw: string): string {
  const text = raw
  type Span = { s: number; e: number; cls?: string; href?: string }
  const chosen: Span[] = []

  function tryAdd(s: number, e: number, cls?: string, href?: string) {
    if (e <= s) return
    for (const x of chosen) {
      if (s < x.e && e > x.s) return
    }
    chosen.push({ s, e, cls, href })
  }

  const run = (re: RegExp, cls: string) => {
    const r = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)
    let m: RegExpExecArray | null
    while ((m = r.exec(text)) !== null) {
      tryAdd(m.index, m.index + m[0].length, cls)
    }
  }

  const urlRe = /https?:\/\/[^\s<>"'，。；、）)]+/g
  let urlM: RegExpExecArray | null
  while ((urlM = urlRe.exec(text)) !== null) {
    let urlText = urlM[0].replace(/[。；，、]+$/g, '')
    tryAdd(urlM.index, urlM.index + urlText.length, undefined, urlText)
  }

  run(/`[^`\n]{1,240}`/g, 'analysis-pill analysis-pill--code')
  run(/\/Users\/[^\s<，。；、）'"`]+/g, 'analysis-pill analysis-pill--path')
  run(/~\/\.cursor\/[^\s<，。；、）'"`]+/g, 'analysis-pill analysis-pill--path')
  run(
    /(?:^|[\s:：，。；"'「【])(?:feature|release|hotfix|bugfix)\/[^\s<，。；、）'"`]+/g,
    'analysis-pill analysis-pill--branch'
  )
  run(/\b[a-z][a-z0-9]{1,24}(?:-[a-z0-9]+)+\b/g, 'analysis-pill analysis-pill--skill')

  chosen.sort((a, b) => a.s - b.s)
  let out = ''
  let p = 0
  for (const sp of chosen) {
    out += escapeHtml(text.slice(p, sp.s))
    const chunk = text.slice(sp.s, sp.e)
    if (sp.href) {
      out += `<a class="analysis-link" href="${escapeHtmlAttr(sp.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(chunk)}</a>`
    } else {
      out += `<span class="${sp.cls}">${escapeHtml(chunk)}</span>`
    }
    p = sp.e
  }
  out += escapeHtml(text.slice(p))
  return out
}

type AnalysisDisplaySection = { chunks: string[] }

type ConversationTurn = { user: string; assistant: string }

function pairChatTurns(messages: ChatMessage[]): ConversationTurn[] {
  const turns: ConversationTurn[] = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    if (m?.role !== 'user') continue
    const next = messages[i + 1]
    turns.push({
      user: m.content,
      assistant: next?.role === 'assistant' ? next.content : ''
    })
    if (next?.role === 'assistant') i++
  }
  return turns
}

function summarizeTurnText(text: string, max = 108): string {
  const one = text.replace(/\s+/g, ' ').trim()
  if (!one) return '（空）'
  if (one.length <= max) return one
  return `${one.slice(0, max)}…`
}

const activeTurnIndex = ref(0)
const turnStackEl = ref<HTMLElement | null>(null)

const conversationTurns = computed(() => pairChatTurns(chatMessages.value))

const resolvedTurnIndex = computed(() => {
  const turns = conversationTurns.value
  if (!turns.length) return -1
  return Math.min(Math.max(0, activeTurnIndex.value), turns.length - 1)
})

const displayedAssistant = computed(() => {
  const turns = conversationTurns.value
  if (turns.length > 0) {
    const idx = resolvedTurnIndex.value
    return turns[idx]?.assistant ?? analysis.value
  }
  return analysis.value
})

const isViewingLatest = computed(() => {
  const turns = conversationTurns.value
  if (!turns.length) return true
  return resolvedTurnIndex.value === turns.length - 1
})

const showSqlForActiveTurn = computed(
  () => sqlBlocks.value.length > 0 && (conversationTurns.value.length <= 1 || resolvedTurnIndex.value === 0)
)

const hasDisplayedConclusion = computed(
  () =>
    Boolean(displayedAssistant.value.trim()) ||
    loading.value ||
    testcaseGenerateTask.value?.status === 'running' ||
    testcaseExecuteTask.value?.status === 'running' ||
    testDataTask.value?.status === 'running'
)

const analysisDisplaySections = computed((): AnalysisDisplaySection[] =>
  splitAnalysisIntoSections(displayedAssistant.value).map((s) => ({
    chunks: refineSectionChunks(stripLeadingSectionMarker(s.trim()))
  }))
)

function selectConversationTurn(index: number) {
  activeTurnIndex.value = index
}

function goLatestTurn() {
  const turns = conversationTurns.value
  if (!turns.length) return
  activeTurnIndex.value = turns.length - 1
  scrollTurnStackToEnd()
}

function goPrevTurn() {
  if (resolvedTurnIndex.value > 0) activeTurnIndex.value = resolvedTurnIndex.value - 1
}

function goNextTurn() {
  const turns = conversationTurns.value
  if (resolvedTurnIndex.value < turns.length - 1) activeTurnIndex.value = resolvedTurnIndex.value + 1
}

function scrollTurnStackToEnd() {
  nextTick(() => {
    const el = turnStackEl.value
    if (!el) return
    el.scrollTop = el.scrollHeight
  })
}

/** Agent JSON 里的 tables + statements 中 FROM/JOIN 解析出的表名（有序去重），用于默认选中左侧「表」 */
function collectSqlHintTables(): string[] {
  const names: string[] = []
  for (const b of sqlBlocks.value) {
    for (const t of b.tables ?? []) {
      const s = String(t).trim()
      if (s) names.push(s)
    }
    for (const chunk of b.statements ?? []) {
      names.push(...extractTablesFromSql(chunk))
    }
  }
  return [...new Set(names)]
}

function normalizeCityName(s: string): string {
  return s.trim().replace(/\s+/g, '')
}

function normalizeCityIdInput(s: string): string {
  return s.trim().replace(/\s+/g, '')
}

function formatCityResultName(city: CityIdMapping): string {
  return `${city.cityName}（${city.cityId}）`
}

function padDatePart(n: number, len = 2): string {
  return String(n).padStart(len, '0')
}

function formatDateTimeLocalValue(date: Date): string {
  if (Number.isNaN(date.getTime())) return ''
  return [
    date.getFullYear(),
    '-',
    padDatePart(date.getMonth() + 1),
    '-',
    padDatePart(date.getDate()),
    'T',
    padDatePart(date.getHours()),
    ':',
    padDatePart(date.getMinutes()),
    ':',
    padDatePart(date.getSeconds())
  ].join('')
}

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

function addMonths(date: Date, delta: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + delta, 1)
}

function parseTimestampPickedDate(): Date | null {
  if (!timestampPickedValue.value) return null
  const d = new Date(timestampPickedValue.value)
  return Number.isNaN(d.getTime()) ? null : d
}

function timestampPickedDateOrNow(): Date {
  return parseTimestampPickedDate() ?? new Date(timestampNowMs.value)
}

function sameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

function calendarCellKey(date: Date): string {
  return `${date.getFullYear()}-${padDatePart(date.getMonth() + 1)}-${padDatePart(date.getDate())}`
}

function formatToolDateTime(ms: number): string {
  if (!Number.isFinite(ms)) return '无效时间'
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return '无效时间'
  return d.toLocaleString('zh-CN', { hour12: false })
}

function formatTimestampSeconds(ms: number): string {
  return String(Math.floor(ms / 1000))
}

function formatTimestampMilliseconds(ms: number): string {
  return String(ms)
}

function applyCurrentTimeToPicker() {
  const now = new Date(timestampNowMs.value)
  timestampPickedValue.value = formatDateTimeLocalValue(now)
  timestampCalendarMonth.value = startOfMonth(now)
  timestampPickerOpen.value = true
}

function fillTimestampInput(unit: 'seconds' | 'milliseconds') {
  timestampInputUnit.value = unit
  timestampInput.value =
    unit === 'seconds'
      ? formatTimestampSeconds(timestampNowMs.value)
      : formatTimestampMilliseconds(timestampNowMs.value)
}

function shiftTimestampCalendarMonth(delta: number) {
  timestampCalendarMonth.value = addMonths(timestampCalendarMonth.value, delta)
}

function pickTimestampCalendarDate(date: Date) {
  const current = timestampPickedDateOrNow()
  const next = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    current.getHours(),
    current.getMinutes(),
    current.getSeconds()
  )
  timestampPickedValue.value = formatDateTimeLocalValue(next)
  timestampCalendarMonth.value = startOfMonth(next)
}

function setTimestampTimePart(part: 'hour' | 'minute' | 'second', raw: Event) {
  const input = raw.target as HTMLInputElement
  const max = part === 'hour' ? 23 : 59
  const n = Math.max(0, Math.min(max, Math.floor(Number(input.value || 0))))
  const d = timestampPickedDateOrNow()
  if (part === 'hour') d.setHours(n)
  if (part === 'minute') d.setMinutes(n)
  if (part === 'second') d.setSeconds(n)
  timestampPickedValue.value = formatDateTimeLocalValue(d)
  timestampCalendarMonth.value = startOfMonth(d)
}

watch(appChosen, persistNow)
watch(branch, persistNow)
watch(backendBranch, persistDebounced)
watch(frontendBranch, persistDebounced)
watch(branchMatchedApps, persistNow, { deep: true })
watch(selectedProvider, persistNow)
watch(selectedProvider, (provider) => {
  selectedModelId.value = resolveModelId(provider, selectedModelId.value)
})
watch(selectedModelId, persistNow)
watch(metaMode, persistNow)
watch(bindAppContext, persistNow)
watch(testCaseTab, (tab) => {
  persistNow()
  if (tab === 'reports') void loadTestcaseReports()
  if (tab === 'execute') void loadTestcaseCaseFiles()
  if (tab === 'upload') void loadAgileCaseUploadFiles()
  if (tab === 'monitor') void loadNetworkWatchDashboard()
  if (tab !== 'monitor') stopNetworkWatchAutoProbe()
  if (tab !== 'monitor') stopNetworkWatchLiveEvents()
  if (tab !== 'monitor') stopNetworkWatchReportSelectionPolling()
})
watch(selectedMonitorCaseKey, () => {
  selectedMonitorStepId.value = selectedMonitorCase.value?.steps?.[0]?.id || ''
})
watch(currentNetworkWatchExecution, (execution) => {
  if (execution?.currentStepId) selectedMonitorStepId.value = execution.currentStepId
})
watch(sqlBlocks, persistDebounced, { deep: true })
watch(chatMessages, persistDebounced, { deep: true })
watch(
  () => chatMessages.value.length,
  (newLen, oldLen) => {
    if (newLen > oldLen) {
      const turns = pairChatTurns(chatMessages.value)
      if (turns.length) {
        activeTurnIndex.value = turns.length - 1
        scrollTurnStackToEnd()
      }
    }
  }
)
watch(conversationTurns, (turns) => {
  if (!turns.length) {
    activeTurnIndex.value = 0
    return
  }
  if (activeTurnIndex.value > turns.length - 1) {
    activeTurnIndex.value = turns.length - 1
  }
})
watch(
  sqlBlocks,
  () => {
    sqlStmtDraft.value = {}
  },
  { deep: true }
)
watch(
  sqlBlocks,
  () => {
    if (!dbTables.value.length) return
    const hints = collectSqlHintTables()
    if (!hints.length) return
    const hit = pickTableMatchingHints(hints, dbTables.value)
    if (hit) pickDbTable(hit)
  },
  { deep: true }
)
watch(question, () => {
  saveQuestionDraft()
  persistDebounced()
})
watch(questionAttachments, () => {
  saveQuestionDraft()
})
watch(generatePrdLink, persistDebounced)
watch(generateTechDocLink, persistDebounced)
watch(testCollaborationContext, persistDebounced, { deep: true })
watch(testRiskAssessment, persistDebounced, { deep: true })
watch(analysis, persistDebounced)
watch(
  [backendBranch, frontendBranch],
  () => {
    branchScanToken += 1
    branchRequirementToken += 1
    branchScanError.value = null
    branchScanInfo.value = ''
    branchRequirementError.value = null
    if (!branchScanReady.value) {
      branchMatchedApps.value = []
      branchMatchedRequirement.value = null
      branchScanLoading.value = false
      branchScanRefreshing.value = false
      branchRequirementLoading.value = false
      stopBranchScanPolling()
      persistDebounced()
      return
    }
    branchMatchedRequirement.value = findRememberedRequirement(
      branchContextHistory.value,
      backendBranch.value,
      frontendBranch.value
    )
    scanBranchMatchedAppsDebounced()
    scanBranchRequirementDebounced()
  }
)

const questionPlaceholder = computed(() => {
  switch (testCaseTab.value) {
    case 'generate':
      return '粘贴需求与技术说明、飞书文档/知识库链接、摘要；也可补充测试数据、灰度范围、老数据兼容、非必填参数置空、是否允许带缺口继续…'
    case 'upload':
      return '从 /Users/wangchengjun/Desktop/beifen/测试用例 选择文件并上传到 Agile。'
    case 'execute':
      return '补充环境说明、命令入口、必要测试数据或报告备注；系统会执行全部输入用例…'
    case 'reports':
      return '测试用例 HTML 报告列表模式：点击上方链接查看文件，或刷新目录…'
    case 'data':
      return '描述要构造的业务对象、数据数量、时间范围、前置状态、成功标准和清理要求；当前 US、分支、用例数据配方和知识库会自动带入…'
    case 'recording':
      return '补充业务场景、输入源（Whistle / HAR / ADB / Charles）、关注 host、目标环境（sit/uat）或已有链路…'
    case 'knowledge':
      return knowledgeWorkspaceMode.value === 'ingest'
        ? '粘贴要沉淀的结论、线上缺陷、SQL、配置地址、排查步骤或别名；系统会自动识别归属并预览写入位置…'
        : '描述现象、工单号、用户 ID、错误码或要查的表/接口；优先匹配 Obsidian 知识库，命中直接复用；未命中再调用 Agent…'
    case 'monitor':
      return '实时监测模式：在上方面板查看代理、浏览器、候选事故和草稿；该模式不走普通 Agent 对话。'
    case 'defect':
      return '描述缺陷现象 + 真实操作用户信息即可；建议带上环境、账号/用户ID、门店、操作时间、traceId/截图。定级、负责人、证据、复现和修复建议由 Agent 自动整理。'
    case 'tools':
      return '小工具模式：当前提供 SIT/UAT 用户分群校验、时间戳转换、城市名与城市 ID 互查。'
    case 'none':
      return '直接描述问题或任务，按你的意图与 Agent 沟通；可配合附件…'
    default:
      return ''
  }
})

const filteredApps = computed(() => filterApps(appsAll.value, appSearch.value))

/** 下拉列表：有筛选结果用筛选；有输入但筛不到时仍展示全部，避免「框里有字就点不出列表」 */
const appsForDropdown = computed(() => {
  const all = appsAll.value
  const f = filteredApps.value
  if (f.length > 0) return f
  if (appSearch.value.trim() && all.length > 0) return [...all]
  return f
})

const branchOptionsVisible = computed(() =>
  branchOptions.value.filter((b) => b && b !== 'HEAD' && !/^detached/i.test(String(b)))
)

const modelOptions = computed(() => modelOptionsByProvider[selectedProvider.value])
const selectedModel = computed(
  () => modelOptions.value.find((m) => m.id === selectedModelId.value) ?? modelOptions.value[0]
)
const selectedProviderOption = computed(
  () => providerOptions.find((p) => p.id === selectedProvider.value) ?? providerOptions[0]
)
const monitorReportOptions = computed(() => testcaseMonitorIndex.value?.reports || [])
const selectedMonitorReport = computed(
  () => monitorReportOptions.value.find((report) => report.fileName === selectedMonitorReportName.value) || null
)
const allMonitorCaseOptions = computed(() =>
  monitorReportOptions.value.flatMap((report) =>
    report.cases.map((item) => ({
      key: `${item.fileName}::${item.id}`,
      label: `${item.id} ${item.title}`,
      case: item
    }))
  )
)
const monitorCaseOptions = computed(() => {
  if (!selectedMonitorReport.value) return []
  return allMonitorCaseOptions.value.filter((item) => item.case.fileName === selectedMonitorReport.value?.fileName)
})
const visibleMonitorReportOptions = computed(() => {
  const keyword = monitorCaseSearch.value.trim().toLowerCase()
  if (!keyword) return monitorReportOptions.value
  return monitorReportOptions.value.filter((report) => {
    return [
      report.fileName,
      report.requirementId,
      report.requirementTitle,
      ...(report.cases || []).map((item) => `${item.id} ${item.title} ${item.priority || ''} ${item.layer || ''}`)
    ].filter(Boolean).join('\n').toLowerCase().includes(keyword)
  })
})
const selectedMonitorCase = computed<TestcaseMonitorCase | null>(
  () => allMonitorCaseOptions.value.find((item) => item.key === selectedMonitorCaseKey.value)?.case || null
)
const selectedMonitorStepOptions = computed(() => selectedMonitorCase.value?.steps || [])
const selectedMonitorStep = computed(
  () => selectedMonitorStepOptions.value.find((item) => item.id === selectedMonitorStepId.value) || selectedMonitorStepOptions.value[0] || null
)
const currentMonitorExecutionStepOptions = computed(() => currentNetworkWatchExecution.value?.steps || [])

const hasConversation = computed(() => chatMessages.value.length > 0)
const testcaseGenerateRunning = computed(() => testcaseGenerateTask.value?.status === 'running')
const testcaseExecuteRunning = computed(() => testcaseExecuteTask.value?.status === 'running')
const testDataRunning = computed(() => testDataTask.value?.status === 'running')
const activeAnalysisLoading = computed(
  () =>
    loading.value ||
    (testCaseTab.value === 'generate' && testcaseGenerateRunning.value) ||
    (testCaseTab.value === 'execute' && testcaseExecuteRunning.value) ||
    (testCaseTab.value === 'data' && testDataRunning.value)
)
const currentPrimaryBusy = computed(() => {
  if (chatLoading.value || serviceTestResumeBusy.value) return true
  if (testCaseTab.value === 'generate') return testcaseGenerateRunning.value || loading.value
  if (testCaseTab.value === 'execute') return testcaseExecuteRunning.value || testcaseCaseFilesLoading.value || loading.value
  if (testCaseTab.value === 'data') return testDataRunning.value || testDataActionBusy.value
  if (testCaseTab.value === 'reports') return testcaseReportsLoading.value
  if (testCaseTab.value === 'upload') return agileUploadFilesLoading.value || agileUploadLoading.value
  if (testCaseTab.value === 'monitor') return networkWatchLoading.value || networkWatchLaunching.value
  if (testCaseTab.value === 'knowledge' && knowledgeWorkspaceMode.value === 'ingest') {
    return knowledgeIngestLoading.value || knowledgeIngestWriting.value
  }
  return loading.value
})
const currentPrimarySpinner = computed(() =>
  currentPrimaryBusy.value && testCaseTab.value !== 'tools'
)
function formatKbScore(score?: number): string {
  if (typeof score !== 'number' || Number.isNaN(score)) return '-'
  return `${Math.round(score * 100)}%`
}
const sendMainLabel = computed(() => {
  if (testCaseTab.value === 'generate') return testcaseGenerateRunning.value ? '生成中…' : '生成测试用例'
  if (testCaseTab.value === 'reports') return testcaseReportsLoading.value ? '刷新中…' : '刷新列表'
  if (testCaseTab.value === 'upload') return agileUploadLoading.value ? '上传中…' : '上传到 Agile'
  if (testCaseTab.value === 'execute' && testcaseExecuteRunning.value) return '执行中…'
  if (testCaseTab.value === 'execute' && testcaseExecuteTask.value?.status === 'awaiting_confirmation') return '等待确认'
  if (testCaseTab.value === 'execute' && testcaseCaseFilesLoading.value) return '读取用例中…'
  if (testCaseTab.value === 'execute') return serviceTestEngine.value === 'service-agent' ? '开始全量服务端测试' : '执行静态分析'
  if (testCaseTab.value === 'data') return testDataRunning.value ? '规划中…' : '生成造数计划'
  if (testCaseTab.value === 'recording') return loading.value ? '录制中…' : '开始脚本录制'
  if (testCaseTab.value === 'monitor') return networkWatchLoading.value ? '刷新中…' : '刷新监测面板'
  if (testCaseTab.value === 'defect') {
    return defectWorkspaceMode.value === 'submit'
      ? loading.value ? '提交中…' : '提交缺陷到飞书'
      : loading.value ? '查询中…' : '查询缺陷线索'
  }
  if (testCaseTab.value === 'tools') return '小工具'
  if (testCaseTab.value === 'knowledge' && knowledgeWorkspaceMode.value === 'ingest') {
    return knowledgeIngestLoading.value ? '识别中…' : knowledgeIngestPreview.value ? '刷新预览' : '识别归属'
  }
  if (testCaseTab.value === 'knowledge') return loading.value ? '匹配中…' : '复用知识库'
  return loading.value ? '分析中…' : '调用 Agent 分析'
})
const sendMainTitle = computed(() => {
  if (testCaseTab.value === 'generate') return testcaseGenerateRunning.value ? '正在生成测试用例' : '根据 PRD、技术文档和补充说明生成测试用例'
  if (testCaseTab.value === 'reports') return '刷新测试用例报告列表'
  if (testCaseTab.value === 'upload') return '上传选中的测试用例文件到 Agile'
  if (testCaseTab.value === 'execute' && testcaseExecuteRunning.value) return '正在执行服务端测试'
  if (testCaseTab.value === 'execute' && testcaseCaseFilesLoading.value) return '正在读取 Markdown 测试用例'
  if (testCaseTab.value === 'execute') return serviceTestEngine.value === 'service-agent' ? '执行全部服务端用例，冒烟子集单独计算提测门禁' : '使用旧版并行静态分析引擎'
  if (testCaseTab.value === 'data') return '聚合当前测试上下文并执行无副作用的测试造数 dry-run'
  if (testCaseTab.value === 'recording') return '通过 metersphere-automation skill 执行脚本录制并生成 MeterSphere 场景'
  if (testCaseTab.value === 'monitor') return '刷新实时监测面板'
  if (testCaseTab.value === 'defect') {
    return defectWorkspaceMode.value === 'submit'
      ? '通过 feishu-defect-creator skill 提交飞书项目缺陷'
      : '查询历史缺陷、风险线索和当前问题上下文，不创建飞书缺陷'
  }
  if (testCaseTab.value === 'tools') return '小工具模式无需调用 Agent'
  if (testCaseTab.value === 'knowledge' && knowledgeWorkspaceMode.value === 'ingest') return '自动识别知识类型、目标笔记和写入方式，先预览再确认'
  if (testCaseTab.value === 'knowledge') return loading.value ? '正在匹配知识库' : '优先复用知识库，未命中再调用 Agent'
  return loading.value ? '分析中' : '调用 Agent 分析'
})
const analysisLoadingTitle = computed(() => {
  if (testCaseTab.value === 'generate') {
    if (!testcaseGenerateRunning.value || !testcaseGenerateTask.value) return '正在准备测试用例…'
    if (testcaseGenerateTask.value.stage === 'rendering') return '正在渲染测试用例产物…'
    if (testcaseGenerateTask.value.stage === 'validating') return '正在校验测试用例完整性…'
    if (testcaseGenerateTask.value.stage === 'source-invalid') return '结构化用例源需要修正…'
    if (testcaseGenerateTask.value.stage === 'artifact-invalid') return '渲染产物未通过门禁…'
    if (testcaseGenerateTask.value.stage === 'early-gate') return '正在检查测试用例模板…'
    if (testcaseGenerateTask.value.stage === 'publishing') return '正在发布测试用例…'
    return '正在生成测试用例…'
  }
  if (testCaseTab.value === 'execute' && testcaseExecuteRunning.value && testcaseExecuteTask.value) return '正在执行服务端测试…'
  if (testCaseTab.value === 'data' && testDataRunning.value) return '正在生成测试造数计划…'
  return '正在生成分析结论…'
})
const analysisLoadingSubtitle = computed(() => {
  if (testCaseTab.value === 'generate' && (!testcaseGenerateRunning.value || !testcaseGenerateTask.value)) {
    return '正在读取需求材料并创建生成任务。'
  }
  if (testCaseTab.value === 'generate' && testcaseGenerateTask.value) {
    const elapsed = formatElapsedDuration(taskProgressNow.value - (testcaseGenerateTask.value.createdAt || Date.now()))
    const message = testcaseGenerateTask.value.message || '正在调用完整 autocase 生成链路，完成后会展示生成文件。'
    const stageLabel = testcaseGenerateStageLabel(testcaseGenerateTask.value.stage)
    return `已耗时 ${elapsed} · ${stageLabel} · ${message}`
  }
  if (testCaseTab.value === 'execute' && testcaseExecuteRunning.value && testcaseExecuteTask.value) return testcaseExecuteProgressText.value
  if (testCaseTab.value === 'data' && testDataRunning.value && testDataTask.value) {
    const elapsed = formatElapsedDuration(taskProgressNow.value - (testDataTask.value.createdAt || Date.now()))
    return `已耗时 ${elapsed} · ${testDataStageLabel(testDataTask.value.stage)} · ${testDataTask.value.message}`
  }
  return '请稍候，正在调用 Agent。'
})
const branchMatchedAppsVisible = computed(() => branchMatchedApps.value.slice(0, 80))
const branchScanReady = computed(() => Boolean(backendBranch.value.trim() || frontendBranch.value.trim()))

function formatBranchScanStats(stats: BranchScanStats | null | undefined, matchedCount = branchMatchedApps.value.length): string {
  if (!stats) return ''
  const parts = [`已扫描 ${stats.scanned ?? 0} 个仓库`, `匹配 ${matchedCount} 个应用`]
  if (stats.fetched) parts.push(`新增同步 ${stats.fetched} 个仓库`)
  if (stats.skippedByDeadline) parts.push(`${stats.skippedByDeadline} 个仓库超时未完成`)
  if (stats.failed) parts.push(`${stats.failed} 个仓库未命中目标分支或拉取失败`)
  if (stats.nearMissApps?.length) {
    const hints = stats.nearMissApps
      .slice(0, 3)
      .map((item) => `${item.app || '未知应用'} 有相近分支 ${item.candidates?.slice(0, 2).join(' / ') || ''}`.trim())
      .filter(Boolean)
    if (hints.length) parts.push(`疑似分支名不一致：${hints.join('；')}`)
  }
  if (stats.failedApps?.length && !stats.nearMissApps?.length) {
    const failed = stats.failedApps
      .slice(0, 3)
      .map((item) => `${item.app || '未知应用'}：${item.error || '同步失败'}`)
      .join('；')
    if (failed) parts.push(`未命中原因：${failed}`)
  }
  return `${parts.join('，')}。`
}

type AutoRiskSignal = {
  key: string
  label: string
  evidence: string
  confirm: string
}

function compactRiskText(value: string, max = 1500): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, max)
}

function uniqueNonEmpty(items: string[], max = 8): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items.map((x) => x.trim()).filter(Boolean)) {
    if (seen.has(item)) continue
    seen.add(item)
    out.push(item)
    if (out.length >= max) break
  }
  return out
}

function sourceTextForRiskInference(): string {
  return [
    question.value,
    generatePrdLink.value,
    generateTechDocLink.value,
    branchMatchedApps.value.map(branchAppContextText).join('\n'),
    appChosen.value
  ].filter(Boolean).join('\n')
}

function firstMeaningfulLine(text: string): string {
  const line = String(text || '')
    .split(/\r?\n/)
    .map((x) => x.replace(/^[-*#>\s]+/, '').trim())
    .find((x) => x && !/^https?:\/\//i.test(x))
  return compactRiskText(line || '', 90)
}

function detectImpactScopes(text: string): string[] {
  const rules: Array<[RegExp, string]> = [
    [/用户端|客户端|app|小程序|首页|头图|资源位|投放|banner/i, '用户端/资源位'],
    [/后台|cms|管理端|配置|新建|编辑|保存|上下架|审核/i, '后台配置'],
    [/h5|页面|链接|落地页|分享|跳转|参数|storeId|merchantId/i, 'H5/页面参数'],
    [/任务|报名|签到|进度|事件|消息|mq|队列/i, '任务/事件链路'],
    [/奖励|积分|优惠券|账户|清分|结算|流水|领取|发放/i, '奖励/账户/清分'],
    [/订单|支付|退款|限购|下单|购买/i, '订单/支付'],
    [/缓存|redis|本地缓存|刷新|失效|排序|权重/i, '缓存/排序'],
    [/灰度|开关|白名单|AB|实验|版本/i, '灰度/开关'],
    [/门店|城市|品牌|商户|分群|人群/i, '门店/品牌/分群']
  ]
  return uniqueNonEmpty(rules.filter(([re]) => re.test(text)).map(([, label]) => label), 8)
}

function detectAutoRiskSignals(text: string): AutoRiskSignal[] {
  const rules: Array<[string, string, RegExp, string, string]> = [
    ['compat', '新老兼容/默认值', /老活动|老数据|存量|历史|兼容|迁移|默认值|新老|旧逻辑|旧字段|null|空字段/i, '需要确认老数据样本、新旧字段缺省值、编辑老配置是否仍走旧逻辑。'],
    ['gray', '灰度/开关', /灰度|开关|白名单|AB|实验|分流|版本|SIT|UAT|prod|环境/i, '需要确认各环境开关状态、灰度范围、回滚方式和命中/未命中灰度的测试账号。'],
    ['admin', '后台保存一致性', /后台|cms|配置|新建|编辑|保存|回显|模板|表单/i, '需要确认新建/编辑/复制/回显/再次保存，以及切换配置后表单状态是否清理。'],
    ['clientParam', 'H5/App 参数兜底', /h5|app|客户端|链接|跳转|参数|storeId|merchantId|userId|渠道|来源/i, '需要确认关键参数缺失、空值、旧端版本、短链拼接和品牌/门店兜底。'],
    ['reward', '奖励/清分幂等', /奖励|积分|优惠券|账户|清分|结算|流水|领取|发放|退款/i, '需要确认重复领取、并发请求、重复消息、退款延迟、账户流水和清分字段一致性。'],
    ['task', '任务事件顺序', /任务|报名|签到|进度|完成|事件|消息|mq|队列|异步/i, '需要确认事件乱序、重复消息、跨天/跨周周期、状态刷新和失败补偿。'],
    ['cache', '缓存/排序/权重', /缓存|redis|排序|权重|优先级|资源位|投放|轮播|刷新|失效/i, '需要确认缓存失效、排序优先级、同资源位多配置、编辑后立即生效和脏缓存污染。'],
    ['order', '下单/支付幂等', /订单|支付|退款|限购|购买|下单|计价/i, '需要确认连续提交、支付成功前后限购、退款后状态、活动价切换和计价缓存。']
  ]
  return rules
    .filter(([, , re]) => re.test(text))
    .map(([key, label, re, confirm]) => ({
      key,
      label,
      evidence: compactRiskText(text.match(re)?.[0] || label, 40),
      confirm
    }))
}

function inferCollaborationContext(): TestCollaborationContext {
  const text = compactRiskText(sourceTextForRiskInference(), 5000)
  const scopes = detectImpactScopes(text)
  const signals = detectAutoRiskSignals(text)
  const manual = testCollaborationContext.value
  const userConfirmation = compactRiskText(question.value.trim() || manual.userConfirmation?.trim() || '', 1800)
  const confirmedData = /userId|storeId|merchantId|账号|门店|商户|活动|模板|资源位|清理|数据/i.test(userConfirmation)
  const confirmedRelease = /灰度|回滚|继续|阻断|发布|上线|P0|P1|必测|风险/i.test(userConfirmation)
  const summary = firstMeaningfulLine(question.value) || firstMeaningfulLine(generatePrdLink.value)
  const compatibility = uniqueNonEmpty([
    ...signals.map((signal) => `${signal.label}：${signal.confirm}`),
    manual.compatibilityNotes || ''
  ], 10).join('\n')
  return {
    changeSummary: manual.changeSummary?.trim() || summary || '待从 PRD 自动识别变更点',
    impactScope: manual.impactScope?.trim() || scopes.join('、') || '待从 PRD/技术文档/分支识别影响范围',
    compatibilityNotes: compatibility,
    stableTestData: manual.stableTestData?.trim() || (confirmedData ? `用户补充确认：${userConfirmation}` : '待确认：可复用账号/userId、storeId/merchantId、活动/模板/资源位、数据清理方式。'),
    defectFeedback: manual.defectFeedback?.trim() || (signals.length ? `已命中风险模式：${signals.map((x) => x.label).join('、')}` : ''),
    releaseGate: manual.releaseGate?.trim() || (confirmedRelease ? `用户补充确认：${userConfirmation}` : '待确认：高风险缺口是否允许继续、灰度范围、回滚方式、P0/P1 必测链路。'),
    userConfirmation,
    autoDetected: true
  }
}

const autoRiskSignals = computed(() => detectAutoRiskSignals(compactRiskText(sourceTextForRiskInference(), 5000)))
const autoImpactScopes = computed(() => detectImpactScopes(compactRiskText(sourceTextForRiskInference(), 5000)))
const inferredCollaborationContext = computed(() => inferCollaborationContext())
const autoConfirmQuestions = computed(() => {
  const ctx = inferredCollaborationContext.value
  const isPending = (value?: string) => /待确认|未确认|需要确认|待从/.test(String(value || ''))
  const items = [
    ...autoRiskSignals.value.map((signal) => signal.confirm),
    !autoImpactScopes.value.length ? '需要确认影响范围：用户端、后台、H5、任务、奖励、订单、配置、缓存分别是否受影响。' : '',
    isPending(ctx.stableTestData) ? '需要确认稳定测试数据：账号/userId、storeId/merchantId、活动/模板/资源位，以及数据清理方式。' : '',
    isPending(ctx.releaseGate) ? '需要确认发布口径：灰度范围、回滚方式、高风险缺口是否允许继续。' : ''
  ]
  return uniqueNonEmpty(items, 6)
})

const contextModeText = computed(() => {
  if (!bindAppContext.value) return '工作区根目录'
  if (branchMatchedApps.value.length) return `已匹配 ${branchMatchedApps.value.length} 个应用`
  if (branchScanReady.value) return '未匹配到应用'
  return '输入分支后自动匹配'
})

function readableRequirementText(id?: string, ...titles: Array<string | undefined>): string {
  const title = titles.map((x) => String(x || '').trim()).find(Boolean)
  const storyId = String(id || '').trim()
  if (title && storyId) return `关联需求：${title}（ID: ${storyId}）`
  if (title) return `关联需求：${title}`
  if (storyId) return `关联需求：${storyId}（未取到需求名称）`
  return '关联需求未映射'
}

function readableOwnerText(id?: string, name?: string): string {
  const ownerId = String(id || '').trim()
  const ownerName = String(name || '').trim()
  if (ownerName && ownerId) return `经办人：${ownerName}（${ownerId}）`
  if (ownerName) return `经办人：${ownerName}`
  if (ownerId) return `经办人：${ownerId}（未取到姓名）`
  return ''
}

const defectRequirementMatchText = computed(() => {
  const mapped = executionMappedRequirement.value
  const branchRequirement = branchMatchedRequirement.value
  if (executionMappedRequirementLoading.value || branchRequirementLoading.value) return '正在匹配当前分支需求…'
  if (mapped?.storyId || mapped?.owner || mapped?.severity) {
    const story = readableRequirementText(mapped.storyId, mapped.storyTitle, mapped.storyName, mapped.storyAutoNumber)
    const suffix = [
      readableOwnerText(mapped.owner, mapped.ownerName),
      mapped.severity ? `严重程度：${mapped.severity}` : '',
      mapped.source ? `来源：${mapped.source}` : ''
    ].filter(Boolean).join('；')
    return `${story}${suffix ? ` · ${suffix}` : ''}`
  }
  if (branchRequirement) {
    const title = branchRequirement.storyTitle || branchRequirement.requirementTitle || branchRequirement.documentTitle || ''
    const story = branchRequirement.storyId
      ? readableRequirementText(branchRequirement.storyId, title)
      : `PRD/文档线索：${branchRequirement.documentTitle || title || '已匹配'}，待匹配真实需求`
    const suffix = [
      readableOwnerText(branchRequirement.owner, branchRequirement.ownerName),
      branchRequirement.matchedBy ? `依据：${branchRequirement.matchedBy}` : '来源：分支映射'
    ].filter(Boolean).join('；')
    return `${story}${suffix ? ` · ${suffix}` : ''}`
  }
  if (executionMappedRequirementError.value) return executionMappedRequirementError.value
  if (branchRequirementError.value) return branchRequirementError.value
  return '未从当前分支或前次用例执行映射到需求；提交时需补关联需求'
})

const activeBranchRequirement = computed(() => branchMatchedRequirement.value)
const branchRequirementHasRealStory = computed(() => Boolean(branchMatchedRequirement.value?.storyId))
const branchRequirementSaveDisabled = computed(() =>
  branchRequirementMappingSaving.value ||
  !activeBranchRequirement.value ||
  !branchScanReady.value
)

function reportDefectStringField(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''
}

function branchRequirementContextLine(): string {
  const item = branchMatchedRequirement.value
  if (!item) return ''
  if (item.storyId) {
    const title = item.storyTitle || item.requirementTitle
    return `分支映射真实需求：${item.storyId}${title ? `（${title}）` : ''}`
  }
  const doc = item.documentTitle || item.requirementTitle || item.storyTitle
  return doc ? `分支映射 PRD/文档线索：${doc}（未匹配到真实需求 ID）` : ''
}

function branchOptionLayerMatches(layer: string | undefined, target: 'backend' | 'frontend'): boolean {
  const normalized = String(layer || '').toLowerCase()
  if (target === 'backend') return normalized === 'backend' || normalized === 'server' || !normalized
  return normalized === 'frontend' || normalized === 'fe' || normalized === 'mobile' || !normalized
}

function branchOptionRequirementDetail(requirement?: BranchMatchedRequirement | null): string {
  const storyId = String(requirement?.storyId || '').trim()
  const title = String(
    requirement?.storyTitle || requirement?.requirementTitle || requirement?.documentTitle || ''
  ).trim()
  if (storyId && title) return `${storyId} · ${title}`
  if (storyId) return storyId
  if (title) return `需求线索 · ${title}`
  return ''
}

function branchMappingOptionDetail(mapping: BranchRequirementMappingOption, appName = ''): string {
  const title = String(mapping.storyTitle || mapping.requirementTitle || '').trim()
  const story = mapping.storyId ? `${mapping.storyId}${title ? ` · ${title}` : ''}` : `需求线索 · ${title || '未命名'}`
  return appName ? `${story} · ${appName}` : story
}

function branchRequirementOptionsFor(target: 'backend' | 'frontend'): BranchMemoryOption[] {
  const byValue = new Map<string, BranchMemoryOption>()
  const addOption = (option: BranchMemoryOption) => {
    const existing = byValue.get(option.value)
    if (!existing) {
      byValue.set(option.value, option)
      return
    }
    existing.recent = existing.recent || option.recent
    existing.pairedValue ||= option.pairedValue
    if (!existing.storyId && option.storyId) {
      existing.storyId = option.storyId
      existing.detail = option.detail
    } else if (!existing.detail && option.detail) {
      existing.detail = option.detail
    }
  }

  for (const entry of branchContextHistory.value) {
    const value = target === 'backend' ? entry.backendBranch : entry.frontendBranch
    if (!value) continue
    const pairedValue = target === 'backend' ? entry.frontendBranch : entry.backendBranch
    const requirementDetail = branchOptionRequirementDetail(entry.requirement)
    addOption({
      value,
      detail: requirementDetail || (pairedValue ? `关联${target === 'backend' ? '前端' : '后端'} ${pairedValue}` : '最近使用'),
      storyId: entry.requirement?.storyId,
      recent: true,
      pairedValue
    })
  }

  for (const mapping of branchRequirementMappings.value) {
    for (const app of mapping.applications || []) {
      const branch = String(app.workBranch || '').trim()
      if (!branch || !branchOptionLayerMatches(app.layer, target)) continue
      const pairedApp = (mapping.applications || []).find((candidate) =>
        branchOptionLayerMatches(candidate.layer, target === 'backend' ? 'frontend' : 'backend')
      )
      addOption({
        value: branch,
        detail: branchMappingOptionDetail(mapping, String(app.name || '').trim()),
        storyId: mapping.storyId,
        pairedValue: String(pairedApp?.workBranch || '').trim()
      })
    }
  }
  return [...byValue.values()]
}

const backendBranchRequirementOptions = computed(() => branchRequirementOptionsFor('backend'))
const frontendBranchRequirementOptions = computed(() => branchRequirementOptionsFor('frontend'))

const schemasForDropdown = computed(() => {
  const all = dbSchemas.value
  const f = filterApps(all, dbSchemaSearch.value)
  if (f.length > 0) return f
  if (dbSchemaSearch.value.trim() && all.length > 0) return [...all]
  return f
})

const tablesForDropdown = computed(() => {
  const all = dbTables.value
  const f = filterApps(all, dbTableSearch.value)
  if (f.length > 0) return f
  if (dbTableSearch.value.trim() && all.length > 0) return [...all]
  return f
})

const cityByNameResult = computed(() => {
  const q = normalizeCityName(cityNameQuery.value)
  if (!q) return null
  const exact = CITY_ID_MAPPINGS.find((city) => city.cityName === q)
  if (exact) return { kind: 'hit' as const, cities: [exact] }
  const fuzzy = CITY_ID_MAPPINGS.filter((city) => city.cityName.includes(q)).slice(0, 8)
  if (fuzzy.length === 1) return { kind: 'hit' as const, cities: fuzzy }
  return fuzzy.length ? { kind: 'fuzzy' as const, cities: fuzzy } : { kind: 'empty' as const, cities: [] }
})

const cityByIdResult = computed(() => {
  const q = normalizeCityIdInput(cityIdQuery.value)
  if (!q) return null
  if (!/^\d+$/.test(q)) return { kind: 'invalid' as const, city: null }
  const city = CITY_ID_MAPPINGS.find((item) => String(item.cityId) === q) ?? null
  return city ? { kind: 'hit' as const, city } : { kind: 'empty' as const, city: null }
})

const merchantToolPreview = computed(() => MERCHANT_ID_MAPPINGS)
const userGroupComparison = computed(() => {
  const environments = userGroupResult.value?.environments ?? []
  const sit = environments.find((item) => item.environment === 'sit')
  const uat = environments.find((item) => item.environment === 'uat')
  if (!sit || !uat || sit.status === 'error' || uat.status === 'error') return null
  const sitIds = new Set(sit.matched.map((item) => item.id))
  const uatIds = new Set(uat.matched.map((item) => item.id))
  return {
    common: [...sitIds].filter((id) => uatIds.has(id)).length,
    sitOnly: [...sitIds].filter((id) => !uatIds.has(id)).length,
    uatOnly: [...uatIds].filter((id) => !sitIds.has(id)).length
  }
})
const currentTimestampSeconds = computed(() => formatTimestampSeconds(timestampNowMs.value))
const currentTimestampMilliseconds = computed(() => formatTimestampMilliseconds(timestampNowMs.value))
const currentTimestampReadable = computed(() => formatToolDateTime(timestampNowMs.value))
const pickedTimestampMs = computed(() => {
  if (!timestampPickedValue.value) return null
  const ms = new Date(timestampPickedValue.value).getTime()
  return Number.isNaN(ms) ? null : ms
})
const pickedTimestampSeconds = computed(() =>
  pickedTimestampMs.value == null ? '等待选择' : formatTimestampSeconds(pickedTimestampMs.value)
)
const pickedTimestampMilliseconds = computed(() =>
  pickedTimestampMs.value == null ? '等待选择' : formatTimestampMilliseconds(pickedTimestampMs.value)
)
const pickedTimestampReadable = computed(() =>
  pickedTimestampMs.value == null ? '请选择有效时间' : formatToolDateTime(pickedTimestampMs.value)
)
const timestampCalendarMonthLabel = computed(() =>
  `${timestampCalendarMonth.value.getFullYear()}年${padDatePart(timestampCalendarMonth.value.getMonth() + 1)}月`
)
const timestampPickedDate = computed(() => parseTimestampPickedDate())
const timestampPickedDisplay = computed(() =>
  timestampPickedDate.value ? formatToolDateTime(timestampPickedDate.value.getTime()) : '请选择时间'
)
const timestampPickedHour = computed(() => padDatePart(timestampPickedDate.value?.getHours() ?? 0))
const timestampPickedMinute = computed(() => padDatePart(timestampPickedDate.value?.getMinutes() ?? 0))
const timestampPickedSecond = computed(() => padDatePart(timestampPickedDate.value?.getSeconds() ?? 0))
const timestampCalendarDays = computed(() => {
  const month = timestampCalendarMonth.value
  const start = new Date(month.getFullYear(), month.getMonth(), 1)
  const gridStart = new Date(start)
  gridStart.setDate(start.getDate() - start.getDay())
  const picked = timestampPickedDate.value
  const today = new Date(timestampNowMs.value)
  return Array.from({ length: 42 }, (_, idx) => {
    const date = new Date(gridStart)
    date.setDate(gridStart.getDate() + idx)
    return {
      key: calendarCellKey(date),
      date,
      day: date.getDate(),
      outside: date.getMonth() !== month.getMonth(),
      today: sameCalendarDay(date, today),
      selected: picked ? sameCalendarDay(date, picked) : false
    }
  })
})
const timestampConvertResult = computed(() => {
  const raw = timestampInput.value.trim()
  if (!raw) return null
  const normalized = raw.replace(/[,\s]/g, '')
  if (!/^-?\d+$/.test(normalized)) {
    return {
      kind: 'invalid' as const,
      message: '请输入纯数字时间戳'
    }
  }
  const numeric = Number(normalized)
  if (!Number.isSafeInteger(numeric)) {
    return {
      kind: 'invalid' as const,
      message: '数值过大，超出安全整数范围'
    }
  }
  const unit =
    timestampInputUnit.value === 'auto'
      ? Math.abs(numeric) >= 100000000000 ? 'milliseconds' : 'seconds'
      : timestampInputUnit.value
  const ms = unit === 'seconds' ? numeric * 1000 : numeric
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) {
    return {
      kind: 'invalid' as const,
      message: '无法转换为有效时间'
    }
  }
  return {
    kind: 'hit' as const,
    unit,
    ms,
    seconds: formatTimestampSeconds(ms),
    milliseconds: formatTimestampMilliseconds(ms),
    local: formatToolDateTime(ms),
    iso: date.toISOString()
  }
})

async function loadBranches(opts?: { soft?: boolean }) {
  branchLoadError.value = null
  if (!appChosen.value) {
    branchOptions.value = ['main']
    return
  }
  const soft = opts?.soft === true
  if (soft) branchListRefreshing.value = true
  else branchLoading.value = true
  try {
    const list = await fetchRecentBranches(appChosen.value)
    branchOptions.value = list.length ? list : ['main']
    const visible = branchOptions.value.filter(
      (b) => b && b !== 'HEAD' && !/^detached/i.test(String(b))
    )
    const pick = visible[0] ?? branchOptions.value[0] ?? 'main'
    if (!branchOptions.value.includes(branch.value) || branch.value === 'HEAD') {
      branch.value = pick
    }
  } catch (e) {
    branchOptions.value = ['main']
    branch.value = 'main'
    branchLoadError.value = e instanceof Error ? e.message : '分支加载失败'
  } finally {
    if (soft) branchListRefreshing.value = false
    else branchLoading.value = false
  }
}

function pickApp(name: string) {
  appChosen.value = name
  appSearch.value = name
  appOpen.value = false
}

function openAppList() {
  branchOpen.value = false
  dbSchemaOpen.value = false
  dbTableOpen.value = false
  appOpen.value = true
}

function toggleBranchOpen() {
  if (!appChosen.value) return
  if (branchOpen.value) {
    branchOpen.value = false
    return
  }
  /* 切换应用触发的全量加载中，避免与并发请求竞态 */
  if (branchLoading.value) return
  appOpen.value = false
  dbSchemaOpen.value = false
  dbTableOpen.value = false
  branchOpen.value = true
  void loadBranches({ soft: true })
}

function pickBranch(name: string) {
  branch.value = name
  branchOpen.value = false
}

function toggleModelOpen() {
  providerOpen.value = false
  modelOpen.value = !modelOpen.value
}

function pickModel(id: string) {
  if (modelOptions.value.some((m) => m.id === id)) {
    selectedModelId.value = id
  }
  modelOpen.value = false
}

function onModelBlur() {
  window.setTimeout(() => {
    modelOpen.value = false
  }, 180)
}

function toggleProviderOpen() {
  modelOpen.value = false
  providerOpen.value = !providerOpen.value
}

function pickProvider(id: AgentProvider) {
  selectedProvider.value = id
  providerTouched.value = true
  selectedModelId.value = resolveModelId(id, selectedModelId.value)
  modelOpen.value = false
  providerOpen.value = false
}

function onProviderBlur() {
  window.setTimeout(() => {
    providerOpen.value = false
  }, 180)
}

function stopBranchScanPolling() {
  if (!branchScanPollTimer) return
  window.clearTimeout(branchScanPollTimer)
  branchScanPollTimer = undefined
}

function stopTestcaseExecutePolling() {
  if (!testcaseExecutePollTimer) return
  window.clearTimeout(testcaseExecutePollTimer)
  testcaseExecutePollTimer = undefined
}

function stopTestcaseGeneratePolling() {
  if (!testcaseGeneratePollTimer) return
  window.clearTimeout(testcaseGeneratePollTimer)
  testcaseGeneratePollTimer = undefined
}

function stopTestDataPolling() {
  if (!testDataPollTimer) return
  window.clearTimeout(testDataPollTimer)
  testDataPollTimer = undefined
}

function startTaskProgressClock() {
  taskProgressNow.value = Date.now()
  if (taskProgressClockTimer) return
  taskProgressClockTimer = window.setInterval(() => {
    taskProgressNow.value = Date.now()
  }, 1000)
}

function stopTaskProgressClock() {
  if (!taskProgressClockTimer) return
  window.clearInterval(taskProgressClockTimer)
  taskProgressClockTimer = undefined
}

function mergeBranchMatchedApps(...groups: BranchMatchedApp[][]): BranchMatchedApp[] {
  const byApp = new Map<string, BranchMatchedApp>()
  for (const group of groups) {
    for (const item of group) {
      if (!item?.app) continue
      const prev = byApp.get(item.app)
      if (!prev) {
        byApp.set(item.app, { ...item })
        continue
      }
      if (item.backendBranch) prev.backendBranch = item.backendBranch
      if (item.frontendBranch) prev.frontendBranch = item.frontendBranch
      if (item.path) prev.path = item.path
      if (item.matchedBy) prev.matchedBy = item.matchedBy
      if (item.source) prev.source = item.source
      if (item.requirementTitle) prev.requirementTitle = item.requirementTitle
      if (item.storyId) prev.storyId = item.storyId
      if (item.owner) prev.owner = item.owner
      if (item.ownerName) prev.ownerName = item.ownerName
      if (item.ownerLayer) prev.ownerLayer = item.ownerLayer
      if (item.skipCheckout) prev.skipCheckout = true
    }
  }
  return [...byApp.values()].sort((a, b) => a.app.localeCompare(b.app))
}

function branchAppSourceText(item: BranchMatchedApp): string {
  if (item.skipCheckout || item.matchedBy === 'requirement-fallback') return '需求兜底'
  if (item.matchedBy) return item.matchedBy
  return ''
}

function branchAppContextText(item: BranchMatchedApp): string {
  const parts = [
    item.app,
    item.backendBranch ? `后端=${item.backendBranch}` : '',
    item.frontendBranch ? `前端=${item.frontendBranch}` : '',
    branchAppSourceText(item) ? `来源=${branchAppSourceText(item)}` : '',
    item.skipCheckout ? '不强制检出' : ''
  ].filter(Boolean)
  return parts.join(' ')
}

function pollBranchScan(scanId: string, token: number, attempt = 0) {
  stopBranchScanPolling()
  branchScanPollTimer = window.setTimeout(async () => {
    const isCurrentScan = () => token === branchScanToken
    if (!isCurrentScan()) return
    try {
      const state = await fetchBranchScanState(scanId)
      if (!isCurrentScan()) return
      branchMatchedApps.value = mergeBranchMatchedApps(branchMatchedApps.value, state.apps)
      if (state.status === 'running') {
        branchScanRefreshing.value = true
        branchScanInfo.value = branchMatchedApps.value.length
          ? `后台同步 origin 中，已匹配 ${branchMatchedApps.value.length} 个应用…`
          : '本地暂未命中，正在后台同步 origin…'
        pollBranchScan(scanId, token, attempt + 1)
        return
      }
      branchScanRefreshing.value = false
      branchScanInfo.value =
        state.status === 'complete'
          ? formatBranchScanStats(state.stats, branchMatchedApps.value.length) ||
            `origin 同步完成，已匹配 ${branchMatchedApps.value.length} 个应用。`
          : ''
      if (state.status === 'error') {
        const msg = state.error || '后台同步 origin 失败'
        if (branchMatchedApps.value.length) branchScanInfo.value = msg
        else branchScanError.value = msg
      }
      persistDebounced()
    } catch (e) {
      if (!isCurrentScan()) return
      if (attempt < 2) {
        pollBranchScan(scanId, token, attempt + 1)
        return
      }
      branchScanRefreshing.value = false
      const msg = e instanceof Error ? e.message : '后台同步 origin 状态查询失败'
      if (branchMatchedApps.value.length) branchScanInfo.value = msg
      else branchScanError.value = msg
    }
  }, attempt < 4 ? 700 : 1000)
}

function rememberCurrentBranchContext(
  requirement: BranchMatchedRequirement | null = branchMatchedRequirement.value,
  lifecycleId?: string
) {
  const next = rememberBranchContext(branchContextHistory.value, {
    backendBranch: backendBranch.value,
    frontendBranch: frontendBranch.value,
    requirement,
    lifecycleId
  })
  branchContextHistory.value = next
  saveBranchContextHistory(next)
}

function currentLifecycleRequirement() {
  const requirement = branchMatchedRequirement.value
  return {
    storyId: requirement?.storyId || '',
    title: requirement?.storyTitle || requirement?.requirementTitle || requirement?.documentTitle || '',
    url: requirement?.storyUrl || requirement?.documentUrl || '',
    prdUrl: generatePrdLink.value.trim(),
    techDocUrl: generateTechDocLink.value.trim(),
    notes: testCollaborationContext.value.changeSummary || ''
  }
}

async function ensureCurrentTestLifecycle(
  entry: 'workspace' | 'testcase-generate' | 'testcase-execute' | 'test-data' | 'network-watch' | 'defect-submit',
  options: { lifecycleId?: string; allowDefectSubmit?: boolean } = {}
): Promise<string> {
  const rememberedLifecycleId = findRememberedLifecycleId(
    branchContextHistory.value,
    backendBranch.value,
    frontendBranch.value
  )
  const ensured = await ensureTestLifecycle({
    lifecycleId: options.lifecycleId || rememberedLifecycleId || testLifecycleStatus.value?.context?.lifecycleId,
    requirement: currentLifecycleRequirement(),
    environment: serviceTestEnvironment.value,
    repositories: branchMatchedApps.value,
    entry,
    authorization: options.allowDefectSubmit ? { allowDefectSubmit: true } : undefined
  })
  testLifecycleStatusRequestId += 1
  testLifecycleStatusPromise = null
  testLifecycleLoading.value = false
  testLifecycleStatus.value = ensured
  testLifecycleStatusLoadedAt = Date.now()
  const next = rememberBranchContext(branchContextHistory.value, {
    backendBranch: backendBranch.value,
    frontendBranch: frontendBranch.value,
    requirement: branchMatchedRequirement.value,
    lifecycleId: ensured.lifecycleId
  })
  branchContextHistory.value = next
  saveBranchContextHistory(next)
  return ensured.lifecycleId
}

function selectBranchMemoryOption(target: 'backend' | 'frontend', option: BranchMemoryOption) {
  if (target === 'backend' && option.pairedValue && !frontendBranch.value.trim()) {
    frontendBranch.value = option.pairedValue
  }
  if (target === 'frontend' && option.pairedValue && !backendBranch.value.trim()) {
    backendBranch.value = option.pairedValue
  }
  nextTick(async () => {
    const remembered = findRememberedRequirement(
      branchContextHistory.value,
      backendBranch.value,
      frontendBranch.value
    )
    if (remembered) branchMatchedRequirement.value = remembered
    rememberCurrentBranchContext(remembered)
    const lifecycleId = findRememberedLifecycleId(
      branchContextHistory.value,
      backendBranch.value,
      frontendBranch.value
    )
    if (lifecycleId) await ensureCurrentTestLifecycle('workspace', { lifecycleId }).catch(() => undefined)
  })
}

function normalizeBranchForMapping(value: string | undefined): string {
  return String(value || '').trim().replace(/^origin\//, '')
}

function branchMappingContains(
  mapping: BranchRequirementMappingOption,
  target: 'backend' | 'frontend',
  branchValue: string
): boolean {
  const branch = normalizeBranchForMapping(branchValue)
  if (!branch) return true
  return (mapping.applications || []).some((app) =>
    branchOptionLayerMatches(app.layer, target) && normalizeBranchForMapping(app.workBranch) === branch
  )
}

function requirementMappingAlreadyStored(
  requirement: BranchMatchedRequirement,
  requestedBackendBranch: string,
  requestedFrontendBranch: string
): boolean {
  const storyId = String(requirement.storyId || '').trim()
  if (!storyId) return false
  return branchRequirementMappings.value.some((mapping) =>
    String(mapping.storyId || '').trim() === storyId &&
    branchMappingContains(mapping, 'backend', requestedBackendBranch) &&
    branchMappingContains(mapping, 'frontend', requestedFrontendBranch)
  )
}

async function persistMatchedRequirementMapping(
  requirement: BranchMatchedRequirement,
  requestedBackendBranch: string,
  requestedFrontendBranch: string
) {
  const storyId = String(requirement.storyId || '').trim()
  if (!storyId || requirementMappingAlreadyStored(requirement, requestedBackendBranch, requestedFrontendBranch)) return
  const requestKey = [
    storyId,
    normalizeBranchForMapping(requestedBackendBranch),
    normalizeBranchForMapping(requestedFrontendBranch)
  ].join('\n')
  if (branchRequirementMappingRequests.has(requestKey)) return
  branchRequirementMappingRequests.add(requestKey)
  try {
    const data = await saveBranchRequirementMapping({
      requirement,
      backendBranch: requestedBackendBranch,
      frontendBranch: requestedFrontendBranch
    })
    branchRequirementMappings.value = data.mappings
    branchRequirementMappingNotice.value = '已自动记住当前分支与飞书 US'
  } catch (e) {
    branchRequirementMappingsError.value = e instanceof Error ? e.message : '自动保存分支与飞书 US 失败'
  } finally {
    branchRequirementMappingRequests.delete(requestKey)
  }
}

async function scanBranchRequirement() {
  const requestedBackendBranch = backendBranch.value.trim()
  const requestedFrontendBranch = frontendBranch.value.trim()
  const token = ++branchRequirementToken
  const isCurrentScan = () =>
    token === branchRequirementToken &&
    requestedBackendBranch === backendBranch.value.trim() &&
    requestedFrontendBranch === frontendBranch.value.trim()

  branchRequirementError.value = null
  if (!requestedBackendBranch && !requestedFrontendBranch) {
    branchMatchedRequirement.value = null
    branchRequirementLoading.value = false
    return
  }

  branchRequirementLoading.value = true
  try {
    const result = await fetchBranchRequirement({
      backendBranch: requestedBackendBranch,
      frontendBranch: requestedFrontendBranch
    })
    if (!isCurrentScan()) return
    const remembered = findRememberedRequirement(
      branchContextHistory.value,
      requestedBackendBranch,
      requestedFrontendBranch
    )
    const requirement = result.requirement?.storyId
      ? result.requirement
      : remembered?.storyId
        ? remembered
        : result.requirement || remembered
    branchMatchedRequirement.value = requirement
    if (requirement) {
      rememberCurrentBranchContext(requirement)
      if (result.requirement?.storyId) {
        void persistMatchedRequirementMapping(result.requirement, requestedBackendBranch, requestedFrontendBranch)
      }
    }
  } catch (e) {
    if (!isCurrentScan()) return
    branchMatchedRequirement.value = findRememberedRequirement(
      branchContextHistory.value,
      requestedBackendBranch,
      requestedFrontendBranch
    )
    branchRequirementError.value = e instanceof Error ? e.message : '需求匹配失败'
  } finally {
    if (isCurrentScan()) branchRequirementLoading.value = false
  }
}

async function loadBranchRequirementMappings() {
  if (branchRequirementMappingsLoading.value) return
  branchRequirementMappingsLoading.value = true
  branchRequirementMappingsError.value = null
  try {
    const data = await fetchBranchRequirementMappings()
    branchRequirementMappings.value = data.mappings
  } catch (e) {
    branchRequirementMappingsError.value = e instanceof Error ? e.message : '加载分支映射失败'
  } finally {
    branchRequirementMappingsLoading.value = false
  }
}

async function saveCurrentBranchRequirementMapping() {
  const requirement = activeBranchRequirement.value
  if (!requirement || !branchScanReady.value) return
  branchRequirementMappingSaving.value = true
  branchRequirementMappingsError.value = null
  branchRequirementMappingNotice.value = ''
  try {
    const data = await saveBranchRequirementMapping({
      requirement,
      backendBranch: backendBranch.value.trim(),
      frontendBranch: frontendBranch.value.trim()
    })
    branchRequirementMappings.value = data.mappings
    rememberCurrentBranchContext(requirement)
    branchRequirementMappingNotice.value = '已保存当前需求分支映射'
  } catch (e) {
    branchRequirementMappingsError.value = e instanceof Error ? e.message : '保存分支映射失败'
  } finally {
    branchRequirementMappingSaving.value = false
  }
}

async function scanBranchMatchedApps(refresh = false) {
  const requestedBackendBranch = backendBranch.value.trim()
  const requestedFrontendBranch = frontendBranch.value.trim()
  const token = ++branchScanToken
  const isCurrentScan = () =>
    token === branchScanToken &&
    requestedBackendBranch === backendBranch.value.trim() &&
    requestedFrontendBranch === frontendBranch.value.trim()

  branchScanError.value = null
  branchScanInfo.value = ''
  stopBranchScanPolling()
  if (!requestedBackendBranch && !requestedFrontendBranch) {
    branchMatchedApps.value = []
    branchScanRefreshing.value = false
    return
  }
  branchScanLoading.value = true
  branchScanRefreshing.value = refresh
  const useBackgroundRefresh = refresh
  if (refresh) {
    branchScanInfo.value = useBackgroundRefresh
      ? '正在多线程同步目标分支，先展示本地命中…'
      : '正在同步所有应用 origin 后匹配…'
  }
  try {
    const result = await fetchBranchMatchedApps({
      backendBranch: requestedBackendBranch,
      frontendBranch: requestedFrontendBranch,
      refresh,
      background: useBackgroundRefresh
    })
    if (!isCurrentScan()) return
    branchMatchedApps.value = mergeBranchMatchedApps(result.apps)
    if (result.message?.includes('已按应用名直取')) {
      stopBranchScanPolling()
      branchScanRefreshing.value = false
      branchScanInfo.value = result.message
      return
    }
    if (result.scanId && result.refreshing) {
      branchScanRefreshing.value = true
      branchScanInfo.value = result.apps.length
        ? result.message || '已先展示本地匹配结果，正在后台同步 origin…'
        : '本地暂未命中，正在后台同步 origin…'
      pollBranchScan(result.scanId, token)
    } else if (refresh) {
      branchScanRefreshing.value = false
      branchScanInfo.value =
        result.message ||
        formatBranchScanStats(result.stats, branchMatchedApps.value.length) ||
        `origin 已同步完成，已按最新远程分支匹配。`
    } else if (result.message) {
      branchScanInfo.value = result.message
    }
  } catch (e) {
    if (!isCurrentScan()) return
    branchMatchedApps.value = []
    branchScanRefreshing.value = false
    branchScanError.value = e instanceof Error ? e.message : '分支扫描失败'
  } finally {
    if (isCurrentScan()) {
      branchScanLoading.value = false
      if (!branchScanInfo.value.includes('后台同步')) branchScanRefreshing.value = false
    }
  }
}

function startNewConversation() {
  question.value = ''
  questionAttachments.value = []
  analysis.value = ''
  sqlBlocks.value = []
  sqlRunResults.value = {}
  sqlStmtDraft.value = {}
  chatMessages.value = []
  activeTurnIndex.value = 0
  if (testCaseTab.value === 'generate') {
    testcaseGenerateTask.value = null
    stopTestcaseGeneratePolling()
  }
  if (testCaseTab.value === 'execute') {
    testcaseExecuteTask.value = null
    stopTestcaseExecutePolling()
  }
  if (testCaseTab.value === 'data') {
    testDataTask.value = null
    testDataExecuteConfirmed.value = false
    testDataExecuteNote.value = ''
    stopTestDataPolling()
  }
  if (!testcaseGenerateRunning.value && !testcaseExecuteRunning.value && !testDataRunning.value) stopTaskProgressClock()
  error.value = null
  chatError.value = null
  notice.value = null
  metaMode.value = ''
}

function openDbSchemaList() {
  dbTableOpen.value = false
  if (!dbConnected()) return
  dbSchemaOpen.value = true
}

function pickDbSchema(name: string) {
  dbDatabase.value = name
  dbSchemaSearch.value = name
  dbSchemaOpen.value = false
  if (dbConnected()) void loadDbTables()
}

function onDbSchemaBlur() {
  window.setTimeout(() => {
    dbSchemaOpen.value = false
    const q = dbSchemaSearch.value.trim()
    if (!q) {
      dbSchemaSearch.value = dbDatabase.value
      return
    }
    const exact = dbSchemas.value.find((s) => s === q)
    if (exact) {
      pickDbSchema(exact)
      return
    }
    const f = filterApps(dbSchemas.value, dbSchemaSearch.value)
    if (f.length === 1) {
      pickDbSchema(f[0])
      return
    }
    dbDatabase.value = q
    dbSchemaSearch.value = q
    if (dbConnected()) void loadDbTables()
  }, 180)
}

function openDbTableList() {
  dbSchemaOpen.value = false
  dbTableOpen.value = true
}

function pickDbTable(name: string) {
  dbTable.value = name
  dbTableSearch.value = name
  dbTableOpen.value = false
}

function onDbTableBlur() {
  window.setTimeout(() => {
    dbTableOpen.value = false
    const q = dbTableSearch.value.trim()
    if (!q) {
      dbTableSearch.value = dbTable.value
      return
    }
    const exact = dbTables.value.find((t) => t === q)
    if (exact) {
      pickDbTable(exact)
      return
    }
    const f = filterApps(dbTables.value, dbTableSearch.value)
    if (f.length === 1) {
      pickDbTable(f[0])
      return
    }
    dbTable.value = q
    dbTableSearch.value = q
  }, 180)
}

/** 执行 / 加载表预览前，把「当前库名」输入框同步到 dbDatabase，避免未失焦仍用旧库名连库 */
function commitDbSchemaInput(): void {
  const sch = dbSchemaSearch.value.trim()
  if (sch) dbDatabase.value = sch
}

async function refreshDbStatus() {
  dbPanelError.value = null
  dbLoading.value = true
  try {
    const data = await fetchDbStatus()
    dbStatus.value = data
    dbTables.value = []
    dbPreview.value = null
    dbTable.value = ''
    dbTableSearch.value = ''
    dbSchemas.value = []
    if (data.configured && data.connected) {
      dbSchemasLoading.value = true
      try {
        dbSchemas.value = await fetchDbSchemas()
        applySuggestedDatabase(dbSchemas.value)
        if (dbDatabase.value.trim()) await loadDbTables()
      } catch {
        dbSchemas.value = []
      } finally {
        dbSchemasLoading.value = false
      }
    }
  } catch (e) {
    dbPanelError.value = e instanceof Error ? e.message : '检测失败'
    dbStatus.value = null
  } finally {
    dbLoading.value = false
  }
}

async function loadDbSchemas() {
  dbPanelError.value = null
  if (!dbConnected()) return
  dbSchemasLoading.value = true
  try {
    dbSchemas.value = await fetchDbSchemas()
    applySuggestedDatabase(dbSchemas.value)
    if (dbDatabase.value.trim()) await loadDbTables()
  } catch (e) {
    dbPanelError.value = e instanceof Error ? e.message : '加载库列表失败'
    dbSchemas.value = []
  } finally {
    dbSchemasLoading.value = false
  }
}

async function loadDbTables() {
  dbPanelError.value = null
  commitDbSchemaInput()
  const sch = dbDatabase.value.trim()
  if (!sch) {
    dbPanelError.value = '请先在下框选择或输入库名（可先点「加载库列表」）'
    return
  }
  dbTablesLoading.value = true
  try {
    dbTables.value = await fetchDbTables(sch)
    if (dbTables.value.length && !dbTable.value) {
      const guessed = pickRelevantMysqlTableWithHints(
        appChosen.value,
        dbTables.value,
        collectSqlHintTables()
      )
      pickDbTable(guessed || dbTables.value[0])
    }
  } catch (e) {
    dbPanelError.value = e instanceof Error ? e.message : '加载表失败'
    dbTables.value = []
    dbTable.value = ''
    dbTableSearch.value = ''
  } finally {
    dbTablesLoading.value = false
  }
}

async function loadDbPreview() {
  dbPanelError.value = null
  commitDbSchemaInput()
  const sch = dbDatabase.value.trim()
  const t = dbTable.value.trim()
  if (!sch) {
    dbPanelError.value = '请填写库名'
    return
  }
  if (!t) {
    dbPanelError.value = '请选择表'
    return
  }
  dbPreviewLoading.value = true
  try {
    dbPreview.value = await fetchDbPreview(sch, t, dbLimit.value)
  } catch (e) {
    dbPreview.value = null
    dbPanelError.value = e instanceof Error ? e.message : '预览失败'
  } finally {
    dbPreviewLoading.value = false
  }
}

function applySuggestedDatabase(schemas: string[]) {
  const envDb = dbStatus.value?.env?.database?.trim()
  if (envDb && schemas.some((s) => s === envDb)) {
    dbDatabase.value = envDb
    dbSchemaSearch.value = envDb
    return
  }
  dbDatabase.value = pickRelevantMysqlSchema(appChosen.value, schemas)
  dbSchemaSearch.value = dbDatabase.value
}

function dbConnected(): boolean {
  const s = dbStatus.value
  return Boolean(s && 'configured' in s && s.configured && 'connected' in s && s.connected)
}

function formatDbCell(v: unknown): string {
  if (v == null || v === '') return '—'
  const s = typeof v === 'string' ? v : String(v)
  return s.length > 240 ? `${s.slice(0, 240)}…` : s
}

function expandSqlStatements(block: SqlSnippet): string[] {
  const out: string[] = []
  for (const chunk of block.statements) {
    const parts = String(chunk)
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
    out.push(...parts)
  }
  return out
}

function sqlDraftKey(blockIdx: number, stmtIdx: number) {
  return `${blockIdx}-${stmtIdx}`
}

function canonicalStmt(blockIdx: number, stmtIdx: number): string {
  const block = sqlBlocks.value[blockIdx]
  if (!block) return ''
  const stmts = expandSqlStatements(block)
  return stmts[stmtIdx] ?? ''
}

function effectiveStmtText(blockIdx: number, stmtIdx: number): string {
  const k = sqlDraftKey(blockIdx, stmtIdx)
  const d = sqlStmtDraft.value[k]
  if (d !== undefined) return d
  const raw = canonicalStmt(blockIdx, stmtIdx)
  return applyQuestionParamsToSql(raw, question.value)
}

function setStmtDraft(blockIdx: number, stmtIdx: number, text: string) {
  const k = sqlDraftKey(blockIdx, stmtIdx)
  sqlStmtDraft.value = { ...sqlStmtDraft.value, [k]: text }
}

function onStmtDraftInput(blockIdx: number, stmtIdx: number, ev: Event) {
  const el = ev.target as HTMLTextAreaElement | null
  if (!el) return
  setStmtDraft(blockIdx, stmtIdx, el.value)
}

function onSqlEditorScroll(ev: Event) {
  const ta = ev.target as HTMLTextAreaElement
  const layer = ta.previousElementSibling as HTMLElement | null
  if (layer?.classList?.contains('sql-highlight-layer')) {
    layer.scrollTop = ta.scrollTop
    layer.scrollLeft = ta.scrollLeft
  }
}

/** SQL 编辑区随内容增高：按换行 + 超长行粗略折行估算，避免单行长 SQL 仍被裁切 */
function sqlEditorRows(sql: string): number {
  const raw = sql ?? ''
  const br = Math.max(1, raw.split('\n').length)
  const maxLen = raw.split('\n').reduce((m, l) => Math.max(m, l.length), 0)
  const wrapBoost = maxLen > 96 ? Math.ceil((maxLen - 96) / 88) : 0
  return Math.min(Math.max(br + wrapBoost, 5), 400)
}

/** 用于加限定：语句里的表 + Agent JSON + 左侧「表」输入 */
function qualifyTableNameList(block: SqlSnippet, sql: string): string[] {
  const left = dbTable.value.trim() || dbTableSearch.value.trim()
  const set = new Set<string>()
  for (const x of extractTablesFromSql(sql)) set.add(x)
  for (const x of block.tables ?? []) {
    const s = String(x).trim()
    if (s) set.add(s)
  }
  if (left) set.add(left)
  return [...set].filter((t) => /^[a-zA-Z_]\w*$/.test(t))
}

function sqlRunKey(blockIdx: number, stmtIdx: number) {
  return `run-${blockIdx}-${stmtIdx}`
}

function sqlRunResult(blockIdx: number, stmtIdx: number): SqlRunEntry | undefined {
  return sqlRunResults.value[sqlRunKey(blockIdx, stmtIdx)]
}

async function runSuggestedSql(blockIdx: number, stmtIdx: number, sql: string, block: SqlSnippet) {
  commitDbSchemaInput()
  const key = sqlRunKey(blockIdx, stmtIdx)
  const db = dbDatabase.value.trim() || block.database?.trim() || ''
  if (!db) {
    sqlRunResults.value = {
      ...sqlRunResults.value,
      [key]: {
        loading: false,
        error: '无法确定 schema：请在左侧「当前库名」填写库名，或保留分析结果卡片上的库名标签'
      }
    }
    return
  }
  sqlRunResults.value = { ...sqlRunResults.value, [key]: { loading: true } }
  try {
    const names = qualifyTableNameList(block, sql)
    const qualifiedSql = qualifyMysqlTablesWithSchema(sql, db, names)
    const data = await runDbSelect(db, qualifiedSql)
    sqlRunResults.value = {
      ...sqlRunResults.value,
      [key]: {
        loading: false,
        columns: data.columns,
        rows: data.rows,
        rowCount: data.rowCount,
        truncated: data.truncated,
        totalRows: data.totalRows,
        meta: data.meta
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    sqlRunResults.value = { ...sqlRunResults.value, [key]: { loading: false, error: msg } }
  }
}

function onBranchBlur() {
  window.setTimeout(() => {
    branchOpen.value = false
  }, 180)
}

function onAppBlur() {
  window.setTimeout(() => {
    appOpen.value = false
    const q = appSearch.value.trim()
    const exact = appsAll.value.find((a) => a === q)
    if (exact) {
      pickApp(exact)
      return
    }
    const f = filterApps(appsAll.value, appSearch.value)
    if (f.length === 1) {
      pickApp(f[0])
      return
    }
    appSearch.value = appChosen.value
  }, 180)
}

watch(appChosen, () => {
  branchOpen.value = false
  void loadBranches()
  if (dbSchemas.value.length) {
    applySuggestedDatabase(dbSchemas.value)
    dbTables.value = []
    dbTable.value = ''
    dbTableSearch.value = ''
    dbPreview.value = null
    if (dbConnected() && dbDatabase.value.trim()) void loadDbTables()
  }
})

onMounted(async () => {
  window.addEventListener('beforeunload', flushSessionToStorage)
  void loadTestDataRecipes()
  appsLoading.value = true
  const saved = loadSession()
  try {
    appsAll.value = await fetchWorkspaceApps()
    const pick =
      saved?.appChosen && appsAll.value.includes(saved.appChosen)
        ? saved.appChosen
        : appsAll.value[0] ?? ''
    if (pick) {
      pickApp(pick)
      await loadBranches()
      if (saved) {
        const rollbackProvider = shouldRollbackSavedProviderToCursor(saved.provider)
        const restoredProvider =
          rollbackProvider
            ? DEFAULT_AGENT_PROVIDER
            : saved.providerTouched === true
            ? saved.provider
            : shouldMigrateSavedProviderToCodex(saved.provider)
              ? DEFAULT_AGENT_PROVIDER
              : DEFAULT_AGENT_PROVIDER
        if (restoredProvider === 'cursor' || restoredProvider === 'codex') {
          selectedProvider.value = restoredProvider
        }
        providerTouched.value = rollbackProvider ? false : saved.providerTouched === true
        if (shouldMigrateSavedCursorModelToAuto(selectedProvider.value, saved.modelId)) {
          selectedModelId.value = 'auto'
        } else if (shouldMigrateSavedCodexModelTo56(selectedProvider.value, saved.modelId)) {
          selectedModelId.value = 'gpt-5.6-sol'
        } else {
          selectedModelId.value = resolveRestoredModelId(selectedProvider.value, saved.modelId)
        }
        const visible = branchOptionsVisible.value
        if (saved.branch && visible.includes(saved.branch)) {
          branch.value = saved.branch
        }
        bindAppContext.value = saved.bindAppContext !== false
        backendBranch.value = (saved.backendBranch ?? '').trim()
        frontendBranch.value = (saved.frontendBranch ?? '').trim()
        branchMatchedApps.value = saved.branchMatchedApps ?? []
        const restoredTab = saved.testCaseTab ?? 'generate'
        testCaseTab.value = restoredTab
        question.value = saved.question
        questionDrafts.value[restoredTab] = {
          question: saved.question,
          attachments: []
        }
        generatePrdLink.value = saved.generatePrdLink ?? ''
        generateTechDocLink.value = saved.generateTechDocLink ?? ''
        testCollaborationContext.value = {
          ...testCollaborationContext.value,
          ...(saved.testCollaborationContext ?? {})
        }
        testRiskAssessment.value = saved.testRiskAssessment ?? null
        analysis.value = saved.analysis
        sqlBlocks.value = saved.sqlBlocks
        chatMessages.value = saved.chatMessages ?? []
        const restoredTurns = pairChatTurns(saved.chatMessages ?? [])
        if (restoredTurns.length) activeTurnIndex.value = restoredTurns.length - 1
        metaMode.value = saved.metaMode
      }
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '加载应用列表失败'
  } finally {
    appsLoading.value = false
    skipSessionPersist.value = false
  }
  if (branchScanReady.value) rememberCurrentBranchContext()
  await loadBranchRequirementMappings()
  void loadTestLifecycleStatus()
  if (branchScanReady.value && !branchMatchedApps.value.length) void scanBranchMatchedApps()
  if (branchScanReady.value) void scanBranchRequirement()
  if (testCaseTab.value === 'monitor') void loadNetworkWatchDashboard()
  if (testCaseTab.value === 'upload') void loadAgileCaseUploadFiles()
  timestampClockTimer = window.setInterval(() => {
    timestampNowMs.value = Date.now()
  }, 1000)
})

onUnmounted(() => {
  window.removeEventListener('beforeunload', flushSessionToStorage)
  stopBranchScanPolling()
  stopTestcaseGeneratePolling()
  stopTestcaseExecutePolling()
  stopTestDataPolling()
  stopNetworkWatchAutoProbe()
  stopNetworkWatchLiveEvents()
  stopNetworkWatchReportSelectionPolling()
  clearTimeout(kbCopyTimer)
  if (timestampClockTimer) window.clearInterval(timestampClockTimer)
  document.body.style.overflow = ''
  flushSessionToStorage()
})

function formatAttachSize(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

function formatReportTime(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString('zh-CN', { hour12: false })
}

function formatElapsedDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes <= 0) return `${seconds} 秒`
  return `${minutes} 分 ${seconds.toString().padStart(2, '0')} 秒`
}

function formatReportDateOnly(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('zh-CN')
}

async function loadTestcaseReports() {
  testcaseReportsLoading.value = true
  testcaseReportsError.value = null
  try {
    const data = await fetchTestcaseReports('html')
    testcaseReportsDir.value = data.dir
    testcaseReports.value = data.files
  } catch (e) {
    testcaseReportsError.value = e instanceof Error ? e.message : String(e)
  } finally {
    testcaseReportsLoading.value = false
  }
}

async function removeTestcaseReport(file: TestcaseReportFile) {
  const ok = window.confirm(`删除报告「${file.name}」？此操作不可撤销。`)
  if (!ok) return
  testcaseReportDeletingName.value = file.name
  testcaseReportsError.value = null
  try {
    await deleteTestcaseReport(file.name, 'html')
    testcaseReports.value = testcaseReports.value.filter((item) => item.path !== file.path)
  } catch (e) {
    testcaseReportsError.value = e instanceof Error ? e.message : String(e)
  } finally {
    testcaseReportDeletingName.value = ''
  }
}

async function loadTestcaseCaseFiles() {
  testcaseCaseFilesLoading.value = true
  testcaseCaseFilesError.value = null
  try {
    const data = await fetchTestcaseReports('md')
    testcaseReportsDir.value = data.dir
    testcaseCaseFiles.value = data.files.filter((file) => !/-脑图版\.md$/i.test(file.name))
    if (
      selectedTestcaseCaseName.value &&
      !testcaseCaseFiles.value.some((file) => file.name === selectedTestcaseCaseName.value)
    ) {
      selectedTestcaseCaseName.value = ''
    }
  } catch (e) {
    testcaseCaseFilesError.value = e instanceof Error ? e.message : String(e)
  } finally {
    testcaseCaseFilesLoading.value = false
  }
}

async function removeTestcaseCaseFile(file: TestcaseReportFile) {
  const ok = window.confirm(`删除测试用例「${file.name}」？此操作不可撤销。`)
  if (!ok) return
  testcaseReportDeletingName.value = file.name
  testcaseCaseFilesError.value = null
  try {
    await deleteTestcaseReport(file.name, 'md')
    testcaseCaseFiles.value = testcaseCaseFiles.value.filter((item) => item.path !== file.path)
    if (selectedTestcaseCaseName.value === file.name) selectedTestcaseCaseName.value = ''
  } catch (e) {
    testcaseCaseFilesError.value = e instanceof Error ? e.message : String(e)
  } finally {
    testcaseReportDeletingName.value = ''
  }
}

function networkWatchDraftBusy(id: string, kind: 'confirm' | 'submit'): boolean {
  return networkWatchDraftActionId.value === id && networkWatchDraftActionKind.value === kind
}

function networkWatchFindingClassification(finding: NetworkWatchFinding): string {
  const evidence = finding.evidence || {}
  const label = evidence.classificationLabel
  const code = evidence.classification
  return typeof label === 'string' && label.trim()
    ? label.trim()
    : typeof code === 'string'
      ? code.trim()
      : ''
}

function networkWatchHealthUserRangeText(): string {
  const range = networkWatchHealth.value?.agent?.testUserRange
  return range ? `${range.start}-${range.end}` : '未返回'
}

function networkWatchHealthAutoText(): string {
  const agent = networkWatchHealth.value?.agent
  if (!agent) return '未返回'
  const enabled = agent.autoContextEnabled ? '已启用' : '未启用'
  return `${enabled} · 分数≥${agent.autoContextMinScore ?? '-'} · 领先≥${agent.autoContextMinLead ?? '-'}`
}

function networkWatchHealthLpaasText(): string {
  const lpaas = networkWatchHealth.value?.agent?.lpaasLog
  if (!lpaas) return '未返回'
  return [
    lpaas.env ? `环境 ${lpaas.env}` : '',
    typeof lpaas.lookbackMinutes === 'number' ? `窗口 ${lpaas.lookbackMinutes}min` : '',
    `AppMap ${lpaas.appMapConfigured ? '已配' : '未配'}`,
    `Token ${lpaas.accessTokenConfigured ? '已配' : '未配'}`
  ].filter(Boolean).join(' · ')
}

function networkWatchHealthKnowledgeText(): string {
  const capture = networkWatchHealth.value?.agent?.knowledgeCapture
  if (!capture) return '未返回'
  return `${capture.enabled ? '已启用' : '未启用'} · ${capture.dir || '未返回目录'}`
}

function networkWatchHealthWhistleText(): string {
  const whistle = networkWatchHealth.value?.agent?.whistle
  if (!whistle) return '未返回'
  if (!whistle.enabled) return '未启用'
  if (!whistle.available) return `未连接${whistle.lastError ? ` · ${whistle.lastError}` : ''}`
  return [
    '已连接',
    `设备会话 ${whistle.ingestedCount || 0}`,
    whistle.lastClientIp ? `最近客户端 ${whistle.lastClientIp}` : '',
    whistle.ignoredLocalCount ? `已过滤本机 ${whistle.ignoredLocalCount}` : ''
  ].filter(Boolean).join(' · ')
}

function networkWatchFindingLogProbeText(finding: NetworkWatchFinding): string {
  const evidence = finding.evidence || {}
  const probe = evidence.logProbe
  if (!probe || typeof probe !== 'object' || Array.isArray(probe)) return ''
  const logProbe = probe as Record<string, unknown>
  const status = typeof logProbe.status === 'string' && logProbe.status.trim() ? logProbe.status.trim() : 'prepared'
  const env = typeof logProbe.env === 'string' && logProbe.env.trim() ? logProbe.env.trim() : ''
  const apps = Array.isArray(logProbe.appCandidates)
    ? logProbe.appCandidates.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 3)
    : []
  const terms = Array.isArray(logProbe.queryTerms)
    ? logProbe.queryTerms.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 4)
    : []
  const searchUrls = Array.isArray(logProbe.searchUrls)
    ? logProbe.searchUrls
        .map((item) => (item && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : null))
        .filter((item): item is Record<string, unknown> => Boolean(item?.url))
    : []
  const searchResult = logProbe.searchResult && typeof logProbe.searchResult === 'object' && !Array.isArray(logProbe.searchResult)
    ? logProbe.searchResult as Record<string, unknown>
    : null
  const count = typeof searchResult?.count === 'number' ? `命中 ${searchResult.count}` : ''
  const resultStatus = typeof searchResult?.status === 'string' && searchResult.status ? `查询 ${searchResult.status}` : ''
  const parts = [
    `日志补证 ${status}`,
    env ? `环境 ${env}` : '',
    apps.length ? `应用 ${apps.join('/')}` : '',
    terms.length ? `关键词 ${terms.join(' / ')}` : '',
    searchUrls.length ? `日志链接 ${searchUrls.length}` : '',
    count || resultStatus
  ].filter(Boolean)
  return parts.join(' · ')
}

function networkWatchSuggestionReasonText(suggestion: NetworkWatchCaseSuggestion): string {
  return (suggestion.reasons || [])
    .slice(0, 3)
    .map((item) => item.reason)
    .join(' / ')
}

function networkWatchAutoContextReasonLabel(reason: string): string {
  const labels: Record<string, string> = {
    'auto-context-disabled': '自动识别未启用',
    'active-execution-exists': '已有执行上下文',
    'only-bound-events': '最近只有已绑定流量',
    'no-recent-events': '暂无最近流量',
    'no-case-candidate': '未命中候选用例',
    'candidate-confidence-low': '候选置信度不足',
    'candidate-score-below-threshold': '候选分数不足',
    'candidate-lead-below-threshold': '候选领先不足',
    'no-in-range-test-user': '未识别测试用户'
  }
  return labels[reason] || reason
}

function networkWatchAutoContextStatusText(): string {
  const status = networkWatchAutoContextStatus.value
  if (!status) return '未识别'
  const decision = status.decision
  if (decision.ready) return '可自动启动'
  return decision.blockingReasons.map(networkWatchAutoContextReasonLabel).join(' / ') || '暂不启动'
}

function networkWatchAutoContextTopText(): string {
  const decision = networkWatchAutoContextStatus.value?.decision
  if (!decision?.top) return ''
  const tester = decision.detectedTesterUserId ? `用户 ${decision.detectedTesterUserId}` : `用户池 ${decision.userIdRange.start}-${decision.userIdRange.end}`
  return `${decision.top.caseId} · ${decision.top.confidence} · 分数 ${decision.top.score} · 领先 ${decision.lead} · ${tester}`
}

function networkWatchAutoContextText(execution: NetworkWatchExecution | null): string {
  const auto = execution?.autoContext || null
  if (!auto) return ''
  const score = typeof auto.score === 'number' ? auto.score : ''
  const eventCount = typeof auto.eventCount === 'number' ? auto.eventCount : ''
  const tester = typeof auto.detectedTesterUserId === 'string' ? auto.detectedTesterUserId : ''
  return ['自动识别', score ? `分数 ${score}` : '', eventCount ? `流量 ${eventCount}` : '', tester ? `用户 ${tester}` : ''].filter(Boolean).join(' · ')
}

async function refreshNetworkWatchCaseSuggestions() {
  networkWatchCaseSuggestionLoading.value = true
  networkWatchError.value = null
  try {
    const status = await fetchNetworkWatchAutoContextStatus(5)
    networkWatchAutoContextStatus.value = status
    networkWatchCaseSuggestions.value = status.suggestionResult?.suggestions || []
    networkWatchCaseSuggestionEventCount.value = status.suggestionResult?.eventCount || 0
  } catch (e) {
    networkWatchError.value = e instanceof Error ? e.message : '识别候选用例失败'
  } finally {
    networkWatchCaseSuggestionLoading.value = false
  }
}

function applyNetworkWatchCaseSuggestion(suggestion: NetworkWatchCaseSuggestion) {
  const hit = allMonitorCaseOptions.value.find((item) => item.key === suggestion.id)
    || allMonitorCaseOptions.value.find((item) => item.case.id === suggestion.caseId && item.case.fileName === suggestion.fileName)
    || allMonitorCaseOptions.value.find((item) => item.case.id === suggestion.caseId)
  if (!hit) {
    networkWatchError.value = '候选用例未命中当前 HTML 用例，请先刷新用例监测索引'
    return
  }
  selectedMonitorReportName.value = hit.case.fileName || selectedMonitorReportName.value
  selectedMonitorCaseKey.value = hit.key
  selectedMonitorStepId.value = hit.case.steps?.[0]?.id || ''
  networkWatchLaunchMessage.value = `已采用候选 ${hit.case.fileName} / ${suggestion.caseId}，可直接开始执行监测`
}

function selectMonitorReport(reportName: string) {
  selectedMonitorReportName.value = reportName
  if (selectedMonitorCase.value?.fileName !== reportName) {
    selectedMonitorCaseKey.value = ''
    selectedMonitorStepId.value = ''
  }
  const report = monitorReportOptions.value.find((item) => item.fileName === reportName)
  if (report) networkWatchLaunchMessage.value = `已选择 HTML 用例 ${report.fileName}，请在该 HTML 报告里勾选 case`
}

function monitorReportUrl(fileName: string): string {
  return `/api/testcase-reports/file?type=html&name=${encodeURIComponent(fileName)}`
}

function reportSelectionFileName(selection: NetworkWatchReportSelection | null): string {
  const rawUrl = selection?.reportUrl || ''
  try {
    const parsed = new URL(rawUrl, window.location.origin)
    const name = parsed.searchParams.get('name') || parsed.pathname.split('/').pop() || ''
    return decodeURIComponent(name).trim()
  } catch {
    return rawUrl.split(/[\\/]/).pop()?.trim() || ''
  }
}

function applyNetworkWatchReportSelection(selection: NetworkWatchReportSelection | null) {
  if (!selection?.caseId || !selection.selectedAt) return
  if (selection.selectedAt === lastAppliedMonitorReportSelectionAt.value) return
  lastAppliedMonitorReportSelectionAt.value = selection.selectedAt
  const fileName = reportSelectionFileName(selection)
  if (fileName) selectedMonitorReportName.value = fileName
  const caseMatches = allMonitorCaseOptions.value.filter((item) => item.case.id === selection.caseId)
  const hit = (fileName ? caseMatches.find((item) => item.case.fileName === fileName) : null)
    || caseMatches[0]
    || allMonitorCaseOptions.value.find((item) => item.case.id.toLowerCase() === selection.caseId.toLowerCase())
  if (selection.checked === false) {
    if (hit && selectedMonitorCaseKey.value === hit.key) {
      selectedMonitorCaseKey.value = ''
      selectedMonitorStepId.value = ''
      networkWatchLaunchMessage.value = `报告页已取消勾选 ${selection.caseId}，已清空监测选中 Test`
    }
    return
  }
  if (!hit) {
    networkWatchLaunchMessage.value = `报告页选中 ${selection.caseId}，但当前监测列表未命中，请刷新用例监测索引`
    return
  }
  selectedMonitorReportName.value = hit.case.fileName || selectedMonitorReportName.value
  selectedMonitorCaseKey.value = hit.key
  selectedMonitorStepId.value = hit.case.steps?.[0]?.id || ''
  networkWatchLaunchMessage.value = `已同步报告页选中 ${hit.case.fileName} / ${hit.case.id}，监测已自动启动`
}

function monitorCaseWatchPointCount(testCase: TestcaseMonitorCase | null, kind?: string): number {
  const points = testCase?.watchPoints || []
  if (!kind) return points.length
  return points.filter((point) => point.kind === kind || (kind === 'sql' && Boolean(point.sql))).length
}

function monitorCaseWatchPointSummary(testCase: TestcaseMonitorCase | null): string {
  if (!testCase) return '暂无监测点'
  const sql = monitorCaseWatchPointCount(testCase, 'sql')
  const api = monitorCaseWatchPointCount(testCase, 'api')
  const log = monitorCaseWatchPointCount(testCase, 'log')
  return [`SQL ${sql}`, `API ${api}`, `Log ${log}`].join(' / ')
}

function monitorCaseStepPreview(testCase: TestcaseMonitorCase | null): string {
  const steps = testCase?.steps || []
  if (!steps.length) return '暂无步骤'
  return steps.slice(0, 2).map((step) => `S${step.index} ${step.title}`).join('；')
}

function stopNetworkWatchReportSelectionPolling() {
  if (!networkWatchReportSelectionTimer) return
  window.clearInterval(networkWatchReportSelectionTimer)
  networkWatchReportSelectionTimer = undefined
}

function startNetworkWatchReportSelectionPolling() {
  if (networkWatchReportSelectionTimer || testCaseTab.value !== 'monitor') return
  networkWatchReportSelectionTimer = window.setInterval(async () => {
    if (testCaseTab.value !== 'monitor') return
    try {
      const [data, current] = await Promise.all([
        fetchNetworkWatchReportSelection(),
        fetchCurrentNetworkWatchExecution()
      ])
      applyNetworkWatchReportSelection(data.selection)
      if (current.current?.id !== currentNetworkWatchExecution.value?.id) {
        currentNetworkWatchExecution.value = current.current
        syncNetworkWatchFeedbackExecution(current.current)
        networkWatchEvidence.value = current.current
          ? await fetchNetworkWatchExecutionEvidence(current.current.id).catch(() => null)
          : null
      }
    } catch {
      /* 报告页选中同步是辅助能力，失败不打断监测页。 */
    }
  }, 1500)
}

async function loadNetworkWatchDashboard() {
  networkWatchLoading.value = true
  networkWatchError.value = null
  try {
    const [health, candidates, findings, drafts, submitted, monitorIndex, caseMap, currentExecution, autoContextStatus, reportSelection] = await Promise.all([
      fetchNetworkWatchHealth(),
      fetchNetworkWatchCandidates(),
      fetchNetworkWatchFindings(),
      fetchNetworkWatchDrafts(),
      fetchNetworkWatchSubmitted(),
      fetchTestcaseMonitorIndex(),
      fetchRequirementCaseMap(),
      fetchCurrentNetworkWatchExecution(),
      fetchNetworkWatchAutoContextStatus(5).catch(() => null),
      fetchNetworkWatchReportSelection().catch(() => ({ selection: null }))
    ])
    networkWatchHealth.value = health
    networkWatchCandidates.value = candidates
    networkWatchFindings.value = findings
    networkWatchDrafts.value = drafts
    networkWatchSubmitted.value = submitted
    testcaseMonitorIndex.value = monitorIndex
    requirementCaseMap.value = caseMap
    currentNetworkWatchExecution.value = currentExecution.current
    syncNetworkWatchFeedbackExecution(currentExecution.current)
    networkWatchAutoContextStatus.value = autoContextStatus
    networkWatchEvidence.value = currentExecution.current
      ? await fetchNetworkWatchExecutionEvidence(currentExecution.current.id)
      : null
    if (!currentExecution.current) {
      networkWatchCaseSuggestions.value = autoContextStatus?.suggestionResult?.suggestions || []
      networkWatchCaseSuggestionEventCount.value = autoContextStatus?.suggestionResult?.eventCount || 0
    }
    if (selectedMonitorReportName.value && !monitorReportOptions.value.some((item) => item.fileName === selectedMonitorReportName.value)) {
      selectedMonitorReportName.value = ''
      selectedMonitorCaseKey.value = ''
      selectedMonitorStepId.value = ''
    }
    if (selectedMonitorCaseKey.value && !allMonitorCaseOptions.value.some((item) => item.key === selectedMonitorCaseKey.value)) {
      selectedMonitorCaseKey.value = ''
      selectedMonitorStepId.value = ''
    }
    applyNetworkWatchReportSelection(reportSelection.selection)
    scheduleNetworkWatchAutoProbe()
    startNetworkWatchLiveEvents()
    startNetworkWatchReportSelectionPolling()
  } catch (e) {
    networkWatchError.value = e instanceof Error ? e.message : '实时监测面板加载失败'
  } finally {
    networkWatchLoading.value = false
  }
}

async function runMonitorDbProbe() {
  networkWatchDbProbeRunning.value = true
  networkWatchError.value = null
  try {
    const result = await runNetworkWatchDbProbe()
    networkWatchLaunchMessage.value = result.message || 'DB 监测已执行'
    await loadNetworkWatchDashboard()
  } catch (e) {
    networkWatchError.value = e instanceof Error ? e.message : 'DB 监测执行失败'
  } finally {
    networkWatchDbProbeRunning.value = false
  }
}

function stopNetworkWatchAutoProbe() {
  if (!networkWatchAutoProbeTimer) return
  window.clearTimeout(networkWatchAutoProbeTimer)
  networkWatchAutoProbeTimer = undefined
}

function upsertNetworkWatchItem<T extends { id: string }>(items: T[], item: T, limit = 100): T[] {
  const next = [item, ...items.filter((existing) => existing.id !== item.id)]
  return next.slice(0, limit)
}

function networkWatchPayloadMatchesCurrent(payload: any): boolean {
  const executionId = currentNetworkWatchExecution.value?.id
  if (!executionId) return false
  return payload?.executionId === executionId || payload?.context?.executionId === executionId
}

function scheduleNetworkWatchEvidenceRefresh(delayMs = 700) {
  if (networkWatchEvidenceRefreshTimer) window.clearTimeout(networkWatchEvidenceRefreshTimer)
  networkWatchEvidenceRefreshTimer = window.setTimeout(async () => {
    networkWatchEvidenceRefreshTimer = undefined
    const executionId = currentNetworkWatchExecution.value?.id
    if (!executionId) return
    try {
      networkWatchEvidence.value = await fetchNetworkWatchExecutionEvidence(executionId)
    } catch {
      /* 面板刷新或下一条事件会重试。 */
    }
  }, delayMs)
}

function scheduleNetworkWatchCaseSuggestionRefresh(delayMs = 1200) {
  if (currentNetworkWatchExecution.value?.status === 'active') return
  if (networkWatchSuggestionRefreshTimer) window.clearTimeout(networkWatchSuggestionRefreshTimer)
  networkWatchSuggestionRefreshTimer = window.setTimeout(() => {
    networkWatchSuggestionRefreshTimer = undefined
    refreshNetworkWatchCaseSuggestions()
  }, delayMs)
}

function scheduleNetworkWatchExecutionRefresh(delayMs = 500) {
  window.setTimeout(async () => {
    try {
      const current = await fetchCurrentNetworkWatchExecution()
      currentNetworkWatchExecution.value = current.current
      if (current.current?.currentStepId) selectedMonitorStepId.value = current.current.currentStepId
    } catch {
      /* 自动步骤刷新失败不打断实时监测。 */
    }
  }, delayMs)
}

function liveDbProbeReasonText(reason: string): string {
  if (reason === 'auto-step') return '自动识别步骤'
  if (reason === 'write-intent') return '疑似写入动作'
  if (reason === 'error-event') return '异常事件'
  return '实时事件'
}

function executionHasRunnableSqlProbe(execution: NetworkWatchExecution | null | undefined): boolean {
  return Boolean(execution?.watchPoints?.some((point) => point.kind === 'sql' && Boolean(point.sql)))
}

function executionStepNeedsDatabaseCheck(execution: NetworkWatchExecution | null | undefined): boolean {
  if (!execution) return false
  const step = (execution.steps || []).find((item) => item.id === execution.currentStepId)
  const hasStepBoundSqlPoint = Boolean(step && execution.watchPoints?.some((point) =>
    point.kind === 'sql' && Boolean(point.sql) && Boolean(point.stepHints?.some((hint) =>
      hint.stepId === step.id || Number(hint.stepIndex) === Number(step.index)
    ))
  ))
  if (hasStepBoundSqlPoint) return true
  const text = [execution.currentStepTitle, step?.title, step?.action, step?.expected].filter(Boolean).join('\n')
  return /(数据库|查库|库表|落库|落表|分表|分片|数据校验|数据对比|\b(?:db|sql|mysql)\b)/i.test(text)
}

function shouldAutomaticallyProbeDatabase(reason: string): boolean {
  const execution = currentNetworkWatchExecution.value
  if (!execution || execution.status !== 'active' || !executionHasRunnableSqlProbe(execution)) return false
  if (reason === 'write-intent' || reason === 'error-event' || reason === 'auto-step') return true
  return executionStepNeedsDatabaseCheck(execution)
}

function networkWatchDatabaseDecisionText(): string {
  const execution = currentNetworkWatchExecution.value
  if (!execution) return '数据库：等待选择测试用例'
  if (networkWatchDbProbeRunning.value) return '数据库：正在自动核验'
  if (!executionHasRunnableSqlProbe(execution)) return '数据库：当前用例未配置可执行 SQL 监测点，持续采集流量证据'
  if (networkWatchLastProbeExecutionId.value === execution.id && networkWatchLastProbeAt.value) {
    return `数据库：已自动核验（${networkWatchLastProbeReason.value || '实时事件'}）`
  }
  if (executionStepNeedsDatabaseCheck(execution)) return '数据库：当前步骤需要落库核验，等待关联流量后自动执行'
  return '数据库：等待写入动作或数据库核验步骤后自动执行'
}

function eventLooksLikeWriteIntent(event: NetworkWatchEvent): boolean {
  const text = [
    event.request.method,
    event.request.path,
    event.request.url,
    event.request.bodySnippet,
    event.response.bodySnippet
  ].join('\n')
  return /(POST|PUT|PATCH|DELETE|create|save|submit|finish|callback|pay|order|write|insert|update|完成|保存|提交|领取|支付|下单|复制|回调|落库|写入)/i.test(text)
}

function scheduleNetworkWatchLiveDbProbe(reason = 'event', delayMs = 1800) {
  if (networkWatchDbProbeRunning.value) return
  if (testCaseTab.value !== 'monitor' || currentNetworkWatchExecution.value?.status !== 'active') return
  if (!shouldAutomaticallyProbeDatabase(reason)) return
  if (networkWatchLiveProbeTimer) window.clearTimeout(networkWatchLiveProbeTimer)
  networkWatchProbeReason.value = liveDbProbeReasonText(reason)
  networkWatchLiveProbeTimer = window.setTimeout(async () => {
    networkWatchLiveProbeTimer = undefined
    if (networkWatchDbProbeRunning.value) return
    networkWatchDbProbeRunning.value = true
    const reasonText = networkWatchProbeReason.value || liveDbProbeReasonText(reason)
    try {
      const result = await runNetworkWatchDbProbe()
      networkWatchLastProbeReason.value = reasonText
      networkWatchLastProbeAt.value = new Date().toISOString()
      networkWatchLastProbeExecutionId.value = result.execution.id
      if (result.findings.length) networkWatchLaunchMessage.value = `${result.message}（触发：${reasonText}）`
      networkWatchFindings.value = await fetchNetworkWatchFindings()
      scheduleNetworkWatchEvidenceRefresh(0)
    } catch {
      /* 实时触发的 DB 探测不打断手工执行。 */
    } finally {
      networkWatchDbProbeRunning.value = false
      networkWatchProbeReason.value = ''
    }
  }, delayMs)
}

function stopNetworkWatchLiveEvents() {
  if (networkWatchReconnectTimer) {
    window.clearTimeout(networkWatchReconnectTimer)
    networkWatchReconnectTimer = undefined
  }
  if (networkWatchEventSource) {
    networkWatchEventSource.close()
    networkWatchEventSource = undefined
  }
  if (networkWatchEvidenceRefreshTimer) {
    window.clearTimeout(networkWatchEvidenceRefreshTimer)
    networkWatchEvidenceRefreshTimer = undefined
  }
  if (networkWatchLiveProbeTimer) {
    window.clearTimeout(networkWatchLiveProbeTimer)
    networkWatchLiveProbeTimer = undefined
  }
  if (networkWatchSuggestionRefreshTimer) {
    window.clearTimeout(networkWatchSuggestionRefreshTimer)
    networkWatchSuggestionRefreshTimer = undefined
  }
}

function parseNetworkWatchLivePayload<T>(raw: Event, eventName: string): T | null {
  try {
    return JSON.parse((raw as MessageEvent).data) as T
  } catch (error) {
    console.warn(`[network-watch] ignored invalid ${eventName} event`, error)
    return null
  }
}

function startNetworkWatchLiveEvents() {
  if (testCaseTab.value !== 'monitor' || networkWatchEventSource || typeof EventSource === 'undefined') return
  if (networkWatchReconnectTimer) {
    window.clearTimeout(networkWatchReconnectTimer)
    networkWatchReconnectTimer = undefined
  }
  const source = new EventSource('/api/network-watch/live/events')
  networkWatchEventSource = source

  source.addEventListener('finding', (raw) => {
    const finding = parseNetworkWatchLivePayload<NetworkWatchFinding>(raw, 'finding')
    if (!finding) return
    networkWatchFindings.value = upsertNetworkWatchItem(networkWatchFindings.value, finding)
    if (networkWatchPayloadMatchesCurrent(finding)) scheduleNetworkWatchEvidenceRefresh(300)
  })
  source.addEventListener('candidate', (raw) => {
    const candidate = parseNetworkWatchLivePayload<NetworkWatchCandidate>(raw, 'candidate')
    if (!candidate) return
    networkWatchCandidates.value = upsertNetworkWatchItem(networkWatchCandidates.value, candidate)
    if (networkWatchPayloadMatchesCurrent(candidate)) scheduleNetworkWatchEvidenceRefresh(500)
  })
  source.addEventListener('draft', (raw) => {
    const draft = parseNetworkWatchLivePayload<NetworkWatchDraft>(raw, 'draft')
    if (!draft) return
    networkWatchDrafts.value = upsertNetworkWatchItem(networkWatchDrafts.value, draft)
  })
  source.addEventListener('execution', (raw) => {
    const payload = parseNetworkWatchLivePayload<NetworkWatchExecutionRealtimeEvent>(raw, 'execution')
    if (!payload) return
    if (payload.action === 'finished') {
      if (currentNetworkWatchExecution.value?.id === payload.execution.id) {
        currentNetworkWatchExecution.value = null
        networkWatchEvidence.value = null
        syncNetworkWatchFeedbackExecution(null)
      }
      return
    }
    currentNetworkWatchExecution.value = payload.execution
    syncNetworkWatchFeedbackExecution(payload.execution)
    selectedMonitorStepId.value = payload.execution.currentStepId || payload.execution.steps?.[0]?.id || selectedMonitorStepId.value
    if (networkWatchLastProbeExecutionId.value !== payload.execution.id) {
      networkWatchLastProbeReason.value = ''
      networkWatchLastProbeAt.value = ''
    }
    networkWatchLaunchMessage.value = payload.execution.mappingSource === 'auto-case-suggestion'
      ? `已自动识别并开始监测 ${payload.execution.caseId}`
      : `已开始监测 ${payload.execution.caseId}`
    scheduleNetworkWatchEvidenceRefresh(250)
    scheduleNetworkWatchAutoProbe(2500)
  })
  source.addEventListener('event', (raw) => {
    const event = parseNetworkWatchLivePayload<NetworkWatchEvent>(raw, 'event')
    if (!event) return
    if (!currentNetworkWatchExecution.value) scheduleNetworkWatchCaseSuggestionRefresh()
    if (!networkWatchPayloadMatchesCurrent(event)) return
    scheduleNetworkWatchEvidenceRefresh(600)
    if (event.context?.stepAutoMatched) scheduleNetworkWatchExecutionRefresh()
    if (!event.context?.noiseReason) {
      const status = Number(event.response.status || 0)
      if (event.context?.stepAutoMatched) scheduleNetworkWatchLiveDbProbe('auto-step', 500)
      else if (status >= 500 || event.response.errorType) scheduleNetworkWatchLiveDbProbe('error-event', 700)
      else if (eventLooksLikeWriteIntent(event)) scheduleNetworkWatchLiveDbProbe('write-intent', 900)
      else scheduleNetworkWatchLiveDbProbe('event', 1800)
    }
  })
  source.onerror = () => {
    if (networkWatchEventSource !== source) return
    stopNetworkWatchLiveEvents()
    if (testCaseTab.value === 'monitor') {
      networkWatchReconnectTimer = window.setTimeout(() => {
        networkWatchReconnectTimer = undefined
        startNetworkWatchLiveEvents()
      }, 3000)
    }
  }
}

function scheduleNetworkWatchAutoProbe(delayMs = 15000) {
  stopNetworkWatchAutoProbe()
  if (testCaseTab.value !== 'monitor') return
  if (currentNetworkWatchExecution.value?.status !== 'active') return
  if (!shouldAutomaticallyProbeDatabase('periodic')) return
  networkWatchAutoProbeTimer = window.setTimeout(async () => {
    if (networkWatchDbProbeRunning.value) {
      scheduleNetworkWatchAutoProbe(5000)
      return
    }
    try {
      const result = await runNetworkWatchDbProbe()
      networkWatchLastProbeReason.value = '周期核验'
      networkWatchLastProbeAt.value = new Date().toISOString()
      networkWatchLastProbeExecutionId.value = result.execution.id
      if (result.findings.length) {
        networkWatchLaunchMessage.value = result.message
      }
      await loadNetworkWatchDashboard()
    } catch {
      /* 手动刷新或下一轮会显示具体错误；自动探测避免打断手工执行。 */
    } finally {
      scheduleNetworkWatchAutoProbe(15000)
    }
  }, delayMs)
}

async function refreshTestcaseMonitorIndex() {
  networkWatchIndexRefreshing.value = true
  networkWatchError.value = null
  try {
    const [monitorIndex, caseMap] = await Promise.all([
      fetchTestcaseMonitorIndex(true),
      fetchRequirementCaseMap(true)
    ])
    testcaseMonitorIndex.value = monitorIndex
    requirementCaseMap.value = caseMap
    if (selectedMonitorReportName.value && !monitorReportOptions.value.some((item) => item.fileName === selectedMonitorReportName.value)) {
      selectedMonitorReportName.value = ''
      selectedMonitorCaseKey.value = ''
      selectedMonitorStepId.value = ''
    }
    if (!allMonitorCaseOptions.value.some((item) => item.key === selectedMonitorCaseKey.value)) {
      selectedMonitorCaseKey.value = ''
      selectedMonitorStepId.value = ''
    }
  } catch (e) {
    networkWatchError.value = e instanceof Error ? e.message : '刷新用例监测索引失败'
  } finally {
    networkWatchIndexRefreshing.value = false
  }
}

async function startMonitorExecution() {
  const selected = selectedMonitorCase.value
  if (!selected) {
    networkWatchError.value = '请先选择一条测试用例'
    return
  }
  networkWatchExecutionBusy.value = true
  networkWatchError.value = null
  try {
    const lifecycleId = await ensureCurrentTestLifecycle('network-watch')
    const execution = await startNetworkWatchExecution({
      caseId: selected.id,
      caseTitle: selected.title,
      caseFile: selected.file,
      requirementId: selected.requirementId,
      requirementTitle: selected.requirementTitle,
      testerUserId: monitorTesterUserId.value.trim() || undefined,
      userIdRange: testcaseMonitorIndex.value?.userIdRange || { start: 1851901, end: 1851999 },
      steps: selected.steps || [],
      currentStepId: selectedMonitorStep.value?.id,
      currentStepIndex: selectedMonitorStep.value?.index,
      currentStepTitle: selectedMonitorStep.value?.title,
      watchPoints: selected.watchPoints || [],
      lifecycleId
    })
    currentNetworkWatchExecution.value = execution
    syncNetworkWatchFeedbackExecution(execution)
    networkWatchEvidence.value = await fetchNetworkWatchExecutionEvidence(execution.id).catch(() => null)
    monitorTesterUserId.value = execution.testerUserId || ''
    const baselineSuffix = execution.dbBaselineError
      ? `，baseline 采样失败：${execution.dbBaselineError}`
      : execution.dbBaseline
        ? '，已采集 DB baseline'
        : ''
    networkWatchLaunchMessage.value = `已开始监测 ${execution.caseId}，测试用户 ${execution.testerUserId || '未指定'}${baselineSuffix}`
    scheduleNetworkWatchAutoProbe(2000)
    void loadTestLifecycleStatus(true)
  } catch (e) {
    networkWatchError.value = e instanceof Error ? e.message : '启动用例监测失败'
  } finally {
    networkWatchExecutionBusy.value = false
  }
}

async function updateMonitorExecutionStep(stepId?: string) {
  const current = currentNetworkWatchExecution.value
  if (!current) return
  const step = (current.steps || []).find((item) => item.id === (stepId || selectedMonitorStepId.value))
  if (!step) return
  networkWatchStepBusy.value = true
  networkWatchError.value = null
  try {
    currentNetworkWatchExecution.value = await updateNetworkWatchExecutionStep(current.id, {
      currentStepId: step.id,
      currentStepIndex: step.index,
      currentStepTitle: step.title
    })
    selectedMonitorStepId.value = step.id
    networkWatchLaunchMessage.value = `当前监测步骤已切到 S${step.index}：${step.title}`
    networkWatchEvidence.value = await fetchNetworkWatchExecutionEvidence(current.id).catch(() => networkWatchEvidence.value)
    scheduleNetworkWatchAutoProbe(800)
  } catch (e) {
    networkWatchError.value = e instanceof Error ? e.message : '切换监测步骤失败'
  } finally {
    networkWatchStepBusy.value = false
  }
}

async function finishMonitorExecution(status: 'completed' | 'cancelled' = 'completed') {
  const current = currentNetworkWatchExecution.value
  if (!current) return
  networkWatchExecutionBusy.value = true
  networkWatchError.value = null
  try {
    currentNetworkWatchExecution.value = await finishNetworkWatchExecution(current.id, status)
    syncNetworkWatchFeedbackExecution(currentNetworkWatchExecution.value)
    networkWatchEvidence.value = currentNetworkWatchExecution.value
      ? await fetchNetworkWatchExecutionEvidence(currentNetworkWatchExecution.value.id).catch(() => null)
      : null
    networkWatchLaunchMessage.value = status === 'cancelled' ? '已取消当前用例监测' : '已结束当前用例监测'
    stopNetworkWatchAutoProbe()
    void loadTestLifecycleStatus(true)
  } catch (e) {
    networkWatchError.value = e instanceof Error ? e.message : '结束用例监测失败'
  } finally {
    networkWatchExecutionBusy.value = false
  }
}

function resetNetworkWatchFeedback(executionId = '') {
  networkWatchFeedback.value = ''
  networkWatchFeedbackAnalysis.value = null
  networkWatchFeedbackExecutionId.value = executionId
}

function syncNetworkWatchFeedbackExecution(execution: NetworkWatchExecution | null) {
  const nextId = execution?.id || ''
  if (networkWatchFeedbackExecutionId.value !== nextId) resetNetworkWatchFeedback(nextId)
}

async function analyzeMonitorIssue() {
  const execution = currentNetworkWatchExecution.value
  const feedback = networkWatchFeedback.value.trim()
  if (!execution || !feedback) return
  networkWatchFeedbackBusy.value = true
  networkWatchError.value = null
  try {
    networkWatchFeedbackAnalysis.value = await analyzeNetworkWatchIssue(execution.id, feedback)
    networkWatchFeedbackExecutionId.value = execution.id
    networkWatchEvidence.value = await fetchNetworkWatchExecutionEvidence(execution.id).catch(() => networkWatchEvidence.value)
  } catch (e) {
    networkWatchError.value = e instanceof Error ? e.message : '用例问题诊断失败'
  } finally {
    networkWatchFeedbackBusy.value = false
  }
}

async function launchMonitorChrome() {
  networkWatchLaunching.value = true
  networkWatchError.value = null
  networkWatchLaunchMessage.value = null
  try {
    const data = await launchNetworkWatchBrowser(networkWatchLaunchUrl.value.trim() || undefined)
    networkWatchLaunchMessage.value = typeof data?.message === 'string' ? data.message : '已启动受监控 Chrome'
    await loadNetworkWatchDashboard()
  } catch (e) {
    networkWatchError.value = e instanceof Error ? e.message : '启动受监控 Chrome 失败'
  } finally {
    networkWatchLaunching.value = false
  }
}

async function confirmMonitorDraft(id: string) {
  networkWatchDraftActionId.value = id
  networkWatchDraftActionKind.value = 'confirm'
  networkWatchError.value = null
  try {
    await confirmNetworkWatchDraft(id)
    await loadNetworkWatchDashboard()
  } catch (e) {
    networkWatchError.value = e instanceof Error ? e.message : '确认草稿失败'
  } finally {
    networkWatchDraftActionId.value = null
    networkWatchDraftActionKind.value = null
  }
}

async function submitMonitorDraft(id: string) {
  networkWatchDraftActionId.value = id
  networkWatchDraftActionKind.value = 'submit'
  networkWatchError.value = null
  try {
    await submitNetworkWatchDraft(id)
    await loadNetworkWatchDashboard()
  } catch (e) {
    networkWatchError.value = e instanceof Error ? e.message : '提交飞书失败'
  } finally {
    networkWatchDraftActionId.value = null
    networkWatchDraftActionKind.value = null
  }
}

function selectTestcaseCaseFile(file: TestcaseReportFile) {
  selectedTestcaseCaseName.value = file.name
}

function selectedTestcaseCaseFile(): TestcaseReportFile | undefined {
  return testcaseCaseFiles.value.find((file) => file.name === selectedTestcaseCaseName.value)
}

const latestTestcaseReport = computed(() => testcaseReports.value[0])
const latestTestcaseCaseFile = computed(() => testcaseCaseFiles.value[0])
const totalTestcaseReportSize = computed(() => testcaseReports.value.reduce((sum, file) => sum + file.size, 0))
const totalTestcaseCaseSize = computed(() => testcaseCaseFiles.value.reduce((sum, file) => sum + file.size, 0))
const totalAgileUploadFileSize = computed(() => agileUploadFiles.value.reduce((sum, file) => sum + file.size, 0))
const selectedAgileUploadFile = computed(() =>
  agileUploadFiles.value.find((file) => file.name === selectedAgileUploadFileName.value)
)

function agileCaseDetailUrl(caseId?: string | number): string {
  const id = String(caseId || '').trim()
  return id
    ? `https://agile.leoao-inc.com/#/case/caseDetail/${encodeURIComponent(id)}`
    : 'https://agile.leoao-inc.com/'
}

async function loadAgileCaseUploadFiles() {
  agileUploadFilesLoading.value = true
  agileUploadError.value = null
  try {
    const data = await fetchAgileCaseUploadFiles()
    agileUploadDir.value = data.dir
    agileUploadFiles.value = data.files
    if (
      selectedAgileUploadFileName.value &&
      !data.files.some((file) => file.name === selectedAgileUploadFileName.value)
    ) {
      selectedAgileUploadFileName.value = ''
    }
  } catch (e) {
    agileUploadError.value = e instanceof Error ? e.message : String(e)
  } finally {
    agileUploadFilesLoading.value = false
  }
}

function selectAgileUploadFile(file: AgileCaseUploadFile) {
  selectedAgileUploadFileName.value = file.name
  agileUploadResult.value = null
  agileUploadError.value = null
}

async function uploadSelectedAgileFile(file: AgileCaseUploadFile) {
  if (agileUploadLoading.value) return
  selectAgileUploadFile(file)
  await submitAgileCaseUpload()
}

async function submitAgileCaseUpload() {
  const selected = selectedAgileUploadFile.value
  if (!selected) {
    agileUploadError.value = '请先选择一个测试用例文件'
    return
  }
  agileUploadLoading.value = true
  agileUploadError.value = null
  agileUploadResult.value = null
  try {
    agileUploadResult.value = await uploadAgileCaseUploadFile(selected.name)
  } catch (e) {
    agileUploadError.value = e instanceof Error ? e.message : '上传 Agile 失败'
  } finally {
    agileUploadLoading.value = false
  }
}

function pickQuestionFiles() {
  questionFileInputRef.value?.click()
}

function onQuestionFileChange(e: Event) {
  const input = e.target as HTMLInputElement
  if (input.files?.length) addQuestionFiles(input.files)
  input.value = ''
}

function addQuestionFiles(fileList: FileList | File[]) {
  const incoming = Array.from(fileList)
  if (!incoming.length) return
  const next = [...questionAttachments.value.map((x) => x.file), ...incoming]
  const { ok, error: attachErr } = filterAnalyzeFiles(next)
  if (attachErr) {
    error.value = attachErr
    return
  }
  error.value = null
  questionAttachments.value = ok.map((file) => ({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    file
  }))
}

function removeQuestionAttachment(id: string) {
  questionAttachments.value = questionAttachments.value.filter((x) => x.id !== id)
}

function hasDraggedFiles(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files')
}

function onQuestionDragEnter(e: DragEvent) {
  if (hasDraggedFiles(e)) questionDragging.value = true
}

function onQuestionDragOver(e: DragEvent) {
  if (hasDraggedFiles(e) && e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
}

function onQuestionDragLeave(e: DragEvent) {
  const current = e.currentTarget as Node | null
  const related = e.relatedTarget as Node | null
  if (!current || !related || !current.contains(related)) questionDragging.value = false
}

function onQuestionDrop(e: DragEvent) {
  questionDragging.value = false
  const fl = e.dataTransfer?.files
  if (fl?.length) addQuestionFiles(fl)
}

function pastedImageFilename(type: string, index: number): string {
  const ext = type.includes('jpeg') ? 'jpg' : type.includes('webp') ? 'webp' : type.includes('gif') ? 'gif' : 'png'
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
  return `pasted-image-${stamp}-${index + 1}.${ext}`
}

function clipboardImages(e: ClipboardEvent): File[] {
  const items = Array.from(e.clipboardData?.items ?? [])
  const images: File[] = []
  for (const item of items) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
    const file = item.getAsFile()
    if (!file) continue
    const name = file.name && file.name !== 'image.png' ? file.name : pastedImageFilename(item.type, images.length)
    images.push(new File([file], name, { type: file.type || item.type, lastModified: Date.now() }))
  }
  return images
}

function onQuestionPaste(e: ClipboardEvent) {
  const handledEvent = e as HandledClipboardEvent
  if (handledEvent.__questionImagesHandled) return
  const images = clipboardImages(e)
  if (!images.length) return
  handledEvent.__questionImagesHandled = true
  e.preventDefault()
  addQuestionFiles(images)
}

function normalizedTestCollaborationContext(): TestCollaborationContext {
  return inferredCollaborationContext.value
}

function formatTestCollaborationContextForPrompt(): string {
  const ctx = normalizedTestCollaborationContext()
  const lines = [
    '- 上下文来源：系统自动识别 PRD/正文/技术文档/分支；用户只补充或纠正不确定项。',
    ctx.changeSummary ? `- 自动识别变更点：${ctx.changeSummary}` : '',
    ctx.impactScope ? `- 自动识别影响范围：${ctx.impactScope}` : '',
    ctx.compatibilityNotes ? `- 自动识别风险逻辑：\n${ctx.compatibilityNotes}` : '',
    ctx.stableTestData ? `- 需要用户确认的测试数据：${ctx.stableTestData}` : '',
    ctx.defectFeedback ? `- 历史缺陷/风险模式线索：${ctx.defectFeedback}` : '',
    ctx.releaseGate ? `- 发布前口径待确认：${ctx.releaseGate}` : '',
    ctx.userConfirmation ? `- 用户补充/纠正：${ctx.userConfirmation}` : '',
    autoConfirmQuestions.value.length ? `- 当前还需要用户确认：${autoConfirmQuestions.value.join('；')}` : ''
  ].filter(Boolean)
  return lines.length ? lines.join('\n') : ''
}

function buildTestCaseAgentQuestion(): string {
  const prd = generatePrdLink.value.trim()
  const techDoc = generateTechDocLink.value.trim()
  const userMaterial = question.value.trim()
  const body = [
    prd ? `PRD 链接：${prd}` : '',
    techDoc ? `技术文档链接：${techDoc}` : '',
    userMaterial ? `用户输入材料（需求正文、摘要、补充说明或纠正信息）：\n${userMaterial}` : ''
  ].filter(Boolean).join('\n\n')
  const collaborationContext = formatTestCollaborationContextForPrompt()
  return [
    '【任务】请根据下列材料生成完整测试用例文档，并把产物写入本机目录。',
    '',
    '### 输出要求',
    '- 按系统内置 autocase 流程生成测试用例。',
    '- 固定输出完整测试用例 HTML、完整测试用例 Markdown、脑图版 Markdown 三个文件。',
    '- 脑图版 Markdown 文件名必须以 -脑图版.md 结尾，用于 XMind 直接导入。',
    '- 如果 PRD、技术文档或用户材料中包含 Figma 设计稿链接，脑图版 Markdown 必须结合设计稿线索补充页面入口、组件状态、按钮状态、弹窗/浮层、空态、异常态、返回/关闭和跨页面跳转测试点。',
    '- 文件名使用真实需求简称，不要使用 title、输出要求、测试用例等泛化词。',
    '',
    '### 需求与技术说明（可含链接、摘要或全文）',
    body || '（请结合附件理解）',
    '',
    '### 协作输入（用于补齐测试效率与线上风险上下文）',
    collaborationContext || '（未填写；请仅按 PRD、技术文档和附件生成）',
  ].join('\n')
}

function truncateTestcaseMarkdown(raw: string): string {
  const text = raw.trim()
  return text.length > 120000 ? `${text.slice(0, 120000)}\n\n...（测试用例内容已截断）` : text
}

function siblingHtmlCaseName(markdownName: string): string {
  return markdownName.replace(/-脑图版\.md$/i, '.html').replace(/\.md$/i, '.html')
}

function extractHtmlCasePanelSnippet(raw: string): string {
  const text = raw.trim()
  const panels: string[] = []
  const panelRe = /<section[^>]+id=["'](?:flowPanel|sqlPanel)["'][\s\S]*?(?=<section[^>]+id=["'](?:flowPanel|sqlPanel|casePanel)["']|<script\b|<\/main>)/gi
  for (const match of text.matchAll(panelRe)) {
    panels.push(match[0])
  }
  const casesStart = text.search(/\b(?:const|let|var)\s+cases\s*=/)
  if (casesStart >= 0) {
    const after = text.slice(casesStart)
    const endMatch = after.search(/\n\s*\];/)
    const snippet = endMatch > 0 ? after.slice(0, endMatch + after.slice(endMatch).indexOf('];') + 2) : after.slice(0, 90000)
    const combined = [...panels, snippet].filter(Boolean).join('\n\n<!-- execution-context-break -->\n\n')
    return combined.length > 120000 ? `${combined.slice(0, 120000)}\n\n/* HTML 执行上下文已截断 */` : combined
  }
  const panelStart = text.search(/<section[^>]+id=["']casePanel["']/i)
  if (panelStart >= 0) {
    const after = text.slice(panelStart)
    const endMatch = after.search(/<\/section>\s*<\/main>|<\/main>/i)
    const snippet = endMatch > 0 ? after.slice(0, endMatch) : after.slice(0, 90000)
    const combined = [...panels, snippet].filter(Boolean).join('\n\n<!-- execution-context-break -->\n\n')
    return combined.length > 120000 ? `${combined.slice(0, 120000)}\n\n<!-- HTML 执行上下文已截断 -->` : combined
  }
  const fallback = panels.length ? panels.join('\n\n<!-- execution-context-break -->\n\n') : text
  return fallback.length > 60000 ? `${fallback.slice(0, 60000)}\n\n<!-- HTML 原文已截断 -->` : fallback
}

async function buildSiblingHtmlCaseContext(selected: TestcaseReportFile): Promise<string> {
  const htmlName = siblingHtmlCaseName(selected.name)
  if (!htmlName || htmlName === selected.name) return ''
  try {
    const html = await fetchTestcaseFileText(htmlName, 'html')
    const htmlPath = selected.path.replace(/-脑图版\.md$/i, '.html').replace(/\.md$/i, '.html')
    return [
      `同名 HTML 用例：${htmlName}`,
      `HTML 文件路径：${htmlPath}`,
      '',
      '#### HTML 测试用例区（包含流程梳理 / 库表 SQL / 测试用例 Tab 执行上下文）',
      '```html',
      extractHtmlCasePanelSnippet(html) || '（HTML 用例区为空）',
      '```'
    ].join('\n')
  } catch {
    return [
      `同名 HTML 用例：${htmlName}`,
      'HTML 用例区：未读取到同名 HTML，后端会尝试从测试用例目录兜底读取。'
    ].join('\n')
  }
}

async function buildTestcaseCaseFileContext(): Promise<string> {
  if (testcaseCaseFilesError.value) {
    return `测试用例目录读取失败：${testcaseCaseFilesError.value}`
  }
  const selected = selectedTestcaseCaseFile()
  if (!selected) {
    return `测试用例目录：${testcaseReportsDir.value}\n当前未选择 .md 测试用例文件。`
  }
  const content = truncateTestcaseMarkdown(await fetchTestcaseFileText(selected.name, 'md'))
  const htmlContext = await buildSiblingHtmlCaseContext(selected)
  return [
    `测试用例目录：${testcaseReportsDir.value}`,
    `已选择 Markdown 用例：${selected.name}`,
    `文件路径：${selected.path}`,
    `修改时间：${formatReportTime(selected.mtime) || selected.mtime}`,
    '',
    '#### Markdown 原文',
    '```markdown',
    content || '（文件为空）',
    '```',
    '',
    htmlContext
  ].join('\n')
}

async function buildExecuteAgentQuestion(): Promise<string> {
  const extra = question.value.trim()
  return [
    '【任务】测试用例执行与问题分析：请结合当前仓库上下文、上方前端/后端分支匹配结果、用户说明，以及桌面 Obsidian 完整测试用例，判断执行链路是否有问题。',
    '',
    '### 分析要求',
    '- 先解析下方已选择完整测试用例；优先使用 Markdown 正式用例，必要时对接同名 HTML 的「测试用例」Tab 数据，提炼用例范围、前置条件、步骤和预期结果。',
    '- 用例 ID 支持 TC_PIC_001、TC_001、FE_001、BE_001、E2E_001 等格式，不要只识别 TC-001。',
    '- 结合界面传入的前端分支、后端分支或多应用分支上下文，检查代码实现/配置/脚本/接口契约是否支撑这些用例执行。',
    '- 尽量执行仓库中可运行的自动化检查/测试命令；若测试依赖环境、账号或外部服务无法运行，改为静态验证并在报告中说明阻塞原因。',
    '- 最后必须生成一个 HTML 格式测试执行报告，写入测试用例目录。',
    '- HTML 报告必须使用工作台式报告布局：首屏 report-hero + status-board，下面是 metric-grid 指标卡、执行命令时间线、用例逐条结论表、问题卡片、覆盖边界和人工补测清单。',
    '- HTML 必须内置完整 CSS：浅灰白背景、深灰正文、蓝色主色配合绿/橙/红状态色；状态标签统一使用 pass/fail/blocked/skip/risk；卡片圆角不超过 8px，边框清晰，阴影克制。',
    '- 表格必须放进横向滚动容器，结论表至少包含用例 ID、模块/场景、结论、验证方式、证据、备注/人工补测；所有 th/td/li/code/pre/small 必须可换行，避免长路径、命令、枚举串撑破页面。',
    '- 不要输出浏览器默认样式、纯 Markdown 转 HTML 或简单文档流；报告要像可直接归档/评审的测试执行工作台。',
    '',
    '### 已选择的 Obsidian 完整测试用例',
    await buildTestcaseCaseFileContext(),
    '',
    '### 用户说明',
    extra || '（请结合所选完整测试用例与代码理解）',
  ].join('\n')
}

/** 知识库模式：任务话术偏向「对照知识库沉淀 + 仓库验证」 */
function buildKnowledgeAgentQuestion(): string {
  const body = question.value.trim()
  return [
    '【任务】知识库辅助排查：请先对照下方「知识库初步结论」中的要点；再结合当前仓库与数据表结构做交叉验证、补充遗漏、纠正偏差，并给出可执行的 SQL/接口与排查步骤（注明假设与需确认点）。',
    '',
    '### 用户问题或现象',
    body || '（请结合附件理解）',
  ].join('\n')
}

function buildDefectSubmitAgentQuestion(): string {
  const userInput = question.value.trim()
  const recentChat = chatMessages.value
    .slice(-6)
    .map((m) => `${m.role === 'assistant' ? 'Assistant' : 'User'}：${m.content}`)
    .join('\n\n')
  const currentAnalysis = analysis.value.trim()
  return [
    '【任务】使用本机已安装的 feishu-defect-creator skill 创建飞书项目缺陷。',
    '',
    '### 自动整理要求',
    '- 优先从“当前分析结论”“最近对话”“应用/分支上下文”中提炼缺陷标题、问题描述、复现步骤、实际结果、期望结果和证据。',
    '- 用户输入只作为补充信息，通常只需要包含经办人、关联需求、严重程度；不要要求用户重复填写当前分析结论里已有的信息。',
    '- 如果 skill 必填字段仍缺失，直接返回缺少哪些字段以及建议用户补充的最短话术，不要创建半成品缺陷。',
    '',
    '### 必须遵守',
    '- 必须读取并遵守 skill：/Users/wangchengjun/.codex/skills/feishu-defect-creator/SKILL.md',
    '- 该 skill 固定向飞书项目 test-lefit 空间创建“项目缺陷”。',
    '- 先检查 meegle CLI 和登录态；如未安装或未登录，按 skill 给出安装/登录指引，不要伪造创建成功。',
    '- 经办人必须通过 role_owners 在创建时设置，确保飞书通知。',
    '- 创建成功后返回工作项 ID、链接、标题、经办人、报告人、关联需求摘要；关注人不要填写。',
    '',
    '### 当前应用/分支上下文',
    `应用：${branchMatchedApps.value.length ? '多应用上下文' : appChosen.value || '未指定'}`,
    `后端分支：${backendBranch.value.trim() || '未填写'}`,
    `前端分支：${frontendBranch.value.trim() || '未填写'}`,
    branchRequirementContextLine(),
    branchMatchedApps.value.length
      ? `匹配应用：${branchMatchedApps.value.map(branchAppContextText).join('；')}`
      : '匹配应用：无',
    '',
    '### 用户补充',
    userInput || '（无；请从当前分析结论中整理缺陷信息，如缺经办人/关联需求/严重程度则返回需补充字段）',
    '',
    '### 当前分析结论',
    currentAnalysis || '（当前页面还没有分析结论）',
    '',
    '### 最近对话',
    recentChat || '（无）'
  ].join('\n')
}

function firstUsefulLine(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/, '').replace(/^[-*\d.、\s]+/, '').trim())
    .find((line) => line && !/^(当前分析结论|最近对话|用户补充|证据|复现|影响范围|修复建议)$/.test(line)) || ''
}

function buildStandaloneDefectPayload(): ReportDefectPayload {
  const userInput = question.value.trim()
  const currentAnalysis = displayedAssistant.value.trim() || analysis.value.trim()
  const recentChat = chatMessages.value
    .slice(-8)
    .map((m) => `${m.role === 'assistant' ? 'Assistant' : 'User'}：${m.content}`)
    .join('\n\n')
  const branchContext = [
    `应用：${branchMatchedApps.value.length ? '多应用上下文' : appChosen.value || '未指定'}`,
    `后端分支：${backendBranch.value.trim() || '未填写'}`,
    `前端分支：${frontendBranch.value.trim() || '未填写'}`,
    branchRequirementContextLine(),
    branchMatchedApps.value.length
      ? `匹配应用：${branchMatchedApps.value.map(branchAppContextText).join('；')}`
      : ''
  ].filter(Boolean).join('\n')
  const sourceText = [userInput, currentAnalysis, recentChat].filter(Boolean).join('\n\n')
  const title = firstUsefulLine(userInput) || firstUsefulLine(currentAnalysis) || '测试发现缺陷'
  const description = [
    `【问题】${title}`,
    userInput ? `\n【用户补充/真实操作信息】\n${userInput}` : '',
    currentAnalysis ? `\n【当前分析结论】\n${currentAnalysis}` : '',
    branchContext ? `\n【应用/分支上下文】\n${branchContext}` : '',
    recentChat ? `\n【最近对话】\n${recentChat}` : ''
  ].filter(Boolean).join('\n')
  return {
    issueTitle: title,
    source: 'agent-analysis-ui 缺陷提交',
    reportName: title,
    module: branchMatchedApps.value.length ? branchMatchedApps.value.map((x) => x.app).join('；') : appChosen.value || '',
    description,
    evidence: [userInput ? `用户补充：${userInput}` : '', currentAnalysis ? `当前分析结论：${currentAnalysis}` : ''].filter(Boolean).join('\n\n'),
	    reproduceSteps: userInput,
	    defectAnalysis: currentAnalysis,
	    codePath: sourceText.match(/(?:[\w.-]+\/)+(?:[\w.$-]+\.)+(?:java|kt|ts|tsx|js|jsx|vue|go|py|xml|sql|md)/i)?.[0] || '',
	    storyId: executionMappedRequirement.value?.storyId || branchMatchedRequirement.value?.storyId || '',
	    requirementHint: branchMatchedRequirement.value?.storyId
	      ? branchMatchedRequirement.value.storyTitle || branchMatchedRequirement.value.requirementTitle || ''
	      : branchMatchedRequirement.value?.documentTitle || branchMatchedRequirement.value?.requirementTitle || '',
	    owner: executionMappedRequirement.value?.owner || branchMatchedRequirement.value?.owner || '',
	    backendBranch: backendBranch.value.trim(),
	    frontendBranch: frontendBranch.value.trim(),
	    tester: '王成军',
	    severity: executionMappedRequirement.value?.severity || ''
	  }
	}

async function refreshExecutionMappedRequirement() {
  const currentAnalysis = displayedAssistant.value.trim() || analysis.value.trim()
  const userInput = question.value.trim()
  if (!currentAnalysis && !userInput && !chatMessages.value.length) {
    executionMappedRequirement.value = null
    executionMappedRequirementError.value = null
    return
  }
  executionMappedRequirementLoading.value = true
  executionMappedRequirementError.value = null
  try {
    const payload = {
      ...buildStandaloneDefectPayload(),
      dryRun: true
    }
    const data = await submitReportDefect(payload)
    const autoFill = data.autoFill || {}
    const next = {
      storyId: data.payload?.storyId || data.storyId || '',
      storyTitle:
        data.payload?.storyTitle ||
        data.payload?.storyName ||
        reportDefectStringField(autoFill.storyName) ||
        reportDefectStringField(autoFill.storyTitle) ||
        '',
      storyName: data.payload?.storyName || reportDefectStringField(autoFill.storyName),
      storyAutoNumber: data.payload?.storyAutoNumber || reportDefectStringField(autoFill.storyAutoNumber),
      owner: data.payload?.owner || data.owner || '',
      ownerName: data.payload?.ownerName || reportDefectStringField(autoFill.ownerName),
      severity: data.payload?.severity || data.severity || '',
      source: data.matchedRule ? '前次用例执行映射规则' : data.autoFill ? '前次用例执行自动补齐' : '前次用例执行上下文'
    }
    executionMappedRequirement.value = next.storyId || next.owner || next.severity ? next : null
  } catch (e) {
    const err = e as Error & { data?: ReportDefectResponse }
    const payload = err.data?.payload
    const autoFill = err.data?.autoFill || {}
    if (payload?.storyId || payload?.owner || payload?.severity) {
      executionMappedRequirement.value = {
        storyId: payload.storyId || '',
        storyTitle:
          payload.storyTitle ||
          payload.storyName ||
          reportDefectStringField(autoFill.storyName) ||
          reportDefectStringField(autoFill.storyTitle) ||
          '',
        storyName: payload.storyName || reportDefectStringField(autoFill.storyName),
        storyAutoNumber: payload.storyAutoNumber || reportDefectStringField(autoFill.storyAutoNumber),
        owner: payload.owner || '',
        ownerName: payload.ownerName || reportDefectStringField(autoFill.ownerName),
        severity: payload.severity || '',
        source: '前次用例执行映射预览'
      }
      executionMappedRequirementError.value = null
    } else {
      executionMappedRequirement.value = null
      executionMappedRequirementError.value = '未从前次用例执行映射到需求'
    }
  } finally {
    executionMappedRequirementLoading.value = false
  }
}

function buildReportDefectResultText(data: ReportDefectResponse): string {
  const link = data.url ? `[${data.workItemId || data.title || '打开飞书缺陷'}](${data.url})` : data.workItemId || data.title || '已创建'
  return [
    '缺陷已提交到飞书项目。',
    '',
    `- 缺陷：${link}`,
    data.title ? `- 标题：${data.title}` : '',
    data.owner ? `- 经办人：${data.owner}` : '',
    data.storyId ? `- 关联需求：${data.storyId}` : '',
    data.severity ? `- 严重程度：${data.severity}` : ''
  ].filter(Boolean).join('\n')
}

async function submitStandaloneDefect() {
  error.value = null
  chatError.value = null
  notice.value = null
  if (!question.value.trim() && !analysis.value.trim() && !chatMessages.value.length) {
    error.value = '请描述缺陷现象和真实操作用户信息，或先完成一次分析/测试执行。'
    return
  }
  loading.value = true
  try {
    const lifecycleId = await ensureCurrentTestLifecycle('defect-submit', { allowDefectSubmit: true })
    const payload = {
      ...buildStandaloneDefectPayload(),
      lifecycleId,
      caseId: currentNetworkWatchExecution.value?.caseId || testcaseExecuteTask.value?.currentCaseId || '',
      defectReady: true,
      manualConfirmed: true
    }
    const data = await submitReportDefect(payload)
    const resultText = buildReportDefectResultText(data)
    analysis.value = resultText
    metaMode.value = 'report-defect-direct'
    chatMessages.value = [
      ...chatMessages.value,
      { role: 'user', content: question.value.trim() || '提交缺陷到飞书' },
      { role: 'assistant', content: resultText }
    ]
    question.value = ''
    questionAttachments.value = []
    notice.value = '已复用测试报告缺陷提交流程提交到飞书项目'
  } catch (e) {
    const err = e as Error & { data?: ReportDefectResponse }
    const missing = err.data?.missingFields?.length ? `；仍缺少：${err.data.missingFields.join('、')}` : ''
    const payloadHint = err.data?.payload
      ? `\n已自动补到：${[
          err.data.payload.owner ? `经办人=${err.data.payload.owner}` : '',
          err.data.payload.storyId ? `需求=${err.data.payload.storyId}` : '',
          err.data.payload.severity ? `严重程度=${err.data.payload.severity}` : ''
        ].filter(Boolean).join('；') || '暂无'}`
      : ''
    error.value = `${err.message || '提交飞书缺陷失败'}${missing}${payloadHint}`
  } finally {
    loading.value = false
  }
}

function buildScriptRecordingAgentQuestion(): string {
  const body = question.value.trim()
  return [
    '【任务】脚本录制：调用本机 metersphere-automation skill，按用户指定或补充的业务链路输入源生成 MeterSphere 接口定义和接口自动化场景。',
    '',
    '### 必须遵守',
    '- 必须读取并遵守 skill：/Users/wangchengjun/.codex/skills/metersphere-automation/SKILL.md',
    '- 这是“脚本录制 / 新增脚本录制 / 录制脚本”场景，优先走 metersphere-automation 的录制与链路采集流程，不要改 agent-analysis-ui 前端功能。',
    '- 如果用户已指定输入源，直接使用该输入源，不再追问；支持 Whistle 实时抓包、HAR 文件、ADB/logcat 客户端日志、Charles 当前会话。',
    '- 如果用户未指定输入源，先询问业务链路输入源，默认推荐 Whistle 实时抓包。',
    '- 上传 MeterSphere 时优先 API，不直写数据库；登录信息只能来自本机私有配置或 Keychain，禁止输出账号密码、token、cookie、sessionId、csrfToken、userKey。',
    '- 模块、标签、依赖传参、变量化、回读校验必须按 metersphere-automation skill 的硬门禁执行。',
    '',
    '### 用户补充',
    body || '（未指定输入源；请按 skill 先询问业务链路输入源，默认推荐 Whistle 实时抓包）'
  ].join('\n')
}

function formatKbSqlSnippetsForAgent(sql: SqlSnippet[]): string {
  if (!sql.length) return ''
  return sql
    .map((block, idx) => {
      const desc = [block.description, block.database, block.tables?.filter(Boolean).join(', ')]
        .filter((x) => x && String(x).trim())
        .join(' · ')
      const body = block.statements.map((s) => s.trim()).filter(Boolean).join('\n')
      const header = desc || `片段 ${idx + 1}`
      return `#### ${header}\n\`\`\`sql\n${body}\n\`\`\``
    })
    .join('\n\n')
}

function testRiskLevelText(level?: TestRiskLevel): string {
  if (level === 'high') return '高风险'
  if (level === 'medium') return '中风险'
  return '低风险'
}

function testRiskLevelClass(level?: TestRiskLevel): string {
  return level === 'high' ? 'test-risk-card--high' : level === 'medium' ? 'test-risk-card--medium' : 'test-risk-card--low'
}

function formatTestRiskForPrompt(risk: TestRiskAssessResponse | null): string {
  if (!risk?.patterns?.length && !risk?.gaps?.length) return ''
  const lines = [
    '### 发布前风险体检辅助上下文',
    '',
    `结论：${risk.summary?.conclusion || '已完成风险体检。'}`,
    '',
    '命中的历史线上缺陷模式与必测边界：'
  ]
  for (const item of (risk.patterns || []).slice(0, 5)) {
    lines.push(`- ${item.patternName}（${Math.round((item.score || 0) * 100)}%）：${item.testFocus}`)
    if (item.requiredCases?.length) {
      lines.push(`  - 必须补充：${item.requiredCases.slice(0, 5).join('；')}`)
    }
    if (item.simulationIdeas?.length) {
      lines.push(`  - 模拟思路：${item.simulationIdeas.slice(0, 4).join('；')}`)
    }
    if (item.fixSuggestions?.length) {
      lines.push(`  - 修复建议：${item.fixSuggestions.slice(0, 4).join('；')}`)
    }
    if (item.executionChecks?.length) {
      lines.push(`  - 执行检查：${item.executionChecks.slice(0, 3).join('；')}`)
    }
    if (item.sampleDefects?.length) {
      lines.push(`  - 线上样本：${item.sampleDefects.slice(0, 3).map((d) => `${d.id} ${d.title}`).join('；')}`)
    }
  }
  if (risk.gaps?.length) {
    lines.push('', '覆盖缺口/待确认：')
    for (const gap of risk.gaps.slice(0, 8)) {
      lines.push(`- [${testRiskLevelText(gap.severity as TestRiskLevel)}] ${gap.title}：${gap.suggestion}`)
    }
  }
  lines.push('', '要求：这是测试用例生成的前置风险识别结果，必须在生成阶段充分覆盖上述历史线上缺陷模式；同时给出可执行的模拟方案、风险提示、失败判定口径和修复建议。如果 PRD/技术文档没有明确口径，在假设说明和用例备注中标记待确认，不得忽略。')
  return lines.join('\n')
}

async function runTestRiskAssessment(opts?: { testcaseMarkdown?: string; silent?: boolean }) {
  testRiskLoading.value = true
  testRiskError.value = null
  try {
    const out = await assessTestRisk({
      prdLink: generatePrdLink.value.trim(),
      techDocLink: generateTechDocLink.value.trim(),
      collaborationContext: normalizedTestCollaborationContext(),
      question: question.value.trim(),
      testcaseMarkdown: opts?.testcaseMarkdown,
      app: branchMatchedApps.value.length ? '多应用上下文' : appChosen.value || '',
      branchAppContexts: branchMatchedApps.value
    })
    testRiskAssessment.value = out
    return out
  } catch (e) {
    const msg = e instanceof Error ? e.message : '风险体检失败'
    testRiskError.value = msg
    if (!opts?.silent) error.value = msg
    return null
  } finally {
    testRiskLoading.value = false
  }
}

async function refreshMarketingDefectsAndAssess() {
  testRiskRefreshing.value = true
  testRiskRefreshNotice.value = null
  testRiskError.value = null
  try {
    const out = await refreshMarketingDefects()
    testRiskRefreshNotice.value = out.message || '线上缺陷样本已刷新'
    await runTestRiskAssessment({ silent: true })
  } catch (e) {
    testRiskError.value = e instanceof Error ? e.message : '刷新线上缺陷失败'
  } finally {
    testRiskRefreshing.value = false
  }
}

async function assessSelectedTestcaseRisk() {
  const selected = selectedTestcaseCaseFile()
  if (!selected) {
    testRiskError.value = '请先选择一份完整测试用例。'
    return
  }
  try {
    const testcaseMarkdown = await fetchTestcaseFileText(selected.name, 'md')
    await runTestRiskAssessment({ testcaseMarkdown })
  } catch (e) {
    testRiskError.value = e instanceof Error ? e.message : '读取完整测试用例失败'
  }
}

async function beginAnalyze() {
  error.value = null
  if (testCaseTab.value === 'reports') {
    void loadTestcaseReports()
    return
  }
  if (testCaseTab.value === 'monitor') {
    void loadNetworkWatchDashboard()
    return
  }
  if (testCaseTab.value === 'tools') {
    return
  }
  const qUser = question.value.trim()
  if (testCaseTab.value === 'knowledge' && knowledgeWorkspaceMode.value === 'ingest') {
    await previewKnowledgeIngest()
    return
  }
  if (testCaseTab.value === 'defect') {
    if (!qUser && !analysis.value.trim() && !chatMessages.value.length && !questionAttachments.value.length) {
      error.value = defectWorkspaceMode.value === 'submit'
        ? '当前没有可整理的分析结论；请先分析问题，或在下方简单描述要提交的缺陷。'
        : '请描述要查询的缺陷现象、关键词、需求、模块或历史问题。'
      return
    }
    if (defectWorkspaceMode.value === 'submit') {
      void submitStandaloneDefect()
      return
    }
    await runAnalyze({
      agentQuestion: [
        '【任务】查询缺陷线索，不要创建、提交或修改飞书缺陷。',
        '',
        '请结合当前输入、历史线上缺陷/风险模式、已有分析结论和分支上下文，输出：',
        '1. 可能相关的历史缺陷或风险模式；',
        '2. 建议检索关键词、模块、需求和经办人线索；',
        '3. 如果需要提交缺陷，还缺哪些证据字段。',
        '',
        qUser
      ].filter(Boolean).join('\n')
    })
    return
  }
  if (testCaseTab.value === 'generate') {
    const generateInput = [generatePrdLink.value, generateTechDocLink.value, qUser].map((x) => x.trim()).filter(Boolean).join('\n')
    if (!generateInput && !questionAttachments.value.length) {
      error.value = '请先填写 PRD 链接、技术文档链接、需求说明，或添加附件。'
      return
    }
    void runAnalyze({
      agentQuestion: buildTestCaseAgentQuestion(),
      taskMode: 'testcase-generate',
      kbQuestion: generateInput.slice(0, 300) || undefined
    })
    return
  }
  if (testCaseTab.value === 'recording') {
    void runAnalyze({
      agentQuestion: buildScriptRecordingAgentQuestion(),
      taskMode: 'script-recording',
      kbQuestion: qUser.slice(0, 300) || undefined
    })
    return
  }
  if (testCaseTab.value === 'upload') {
    await submitAgileCaseUpload()
    return
  }
  if (testCaseTab.value === 'data') {
    await startCurrentTestDataPlan()
    return
  }
  if (testCaseTab.value === 'execute') {
    const hasServiceCaseAttachment = questionAttachments.value.some((item) => /\.(?:md|markdown|json|csv|xlsx|xmind)$/i.test(item.file.name))
    if (!testcaseCaseFiles.value.length && !testcaseCaseFilesLoading.value && !hasServiceCaseAttachment) {
      await loadTestcaseCaseFiles()
    }
    if (!selectedTestcaseCaseFile() && !(serviceTestEngine.value === 'service-agent' && hasServiceCaseAttachment)) {
      error.value = serviceTestEngine.value === 'service-agent'
        ? '请选择一个完整测试用例，或上传 .md/.json/.csv/.xlsx/.xmind 用例文件。'
        : '请先选择一个完整测试用例。'
      return
    }
    let executeQuestion = ''
    try {
      const selected = selectedTestcaseCaseFile()
      if (selected) {
        executeQuestion = await buildExecuteAgentQuestion()
      } else {
        executeQuestion = `【任务】使用上传的测试用例文件执行服务端测试准入。\n\n### 用户说明\n${qUser || '无'}`
      }
    } catch (e) {
      error.value = e instanceof Error ? e.message : '读取完整测试用例失败'
      return
    }
    void runAnalyze({
      agentQuestion: executeQuestion,
      taskMode: 'testcase-execute',
      kbQuestion: qUser.slice(0, 300) || undefined
    })
    return
  }
  if (testCaseTab.value === 'knowledge') {
    if (!qUser && !questionAttachments.value.length) {
      error.value = '请先填写说明或添加附件。'
      return
    }
    void runAnalyze({
      agentQuestion: buildKnowledgeAgentQuestion(),
      kbQuestion: qUser.slice(0, 300) || undefined
    })
    return
  }
  if (!qUser && !questionAttachments.value.length) {
    error.value = '请先填写说明或添加附件。'
    return
  }
  void runAnalyze()
}

function testDataStageLabel(stage?: string): string {
  if (stage === 'queued') return '排队中'
  if (stage === 'collecting_context') return '本地知识检索'
  if (stage === 'planning') return '生成计划'
  if (stage === 'dry_run') return '校验计划'
  if (stage === 'dry_run_complete') return '只读规划完成'
  if (stage === 'awaiting_confirmation') return '等待 SIT 确认'
  if (stage === 'executing') return '执行造数'
  if (stage === 'complete') return '执行完成'
  if (stage === 'blocked') return '存在阻塞'
  if (stage === 'error') return '任务失败'
  return '准备中'
}

function testDataTimingSummary(task?: TestDataTaskState | null): string {
  const phases = task?.timings?.phases || {}
  const labels: Record<string, string> = {
    collecting_context: '检索',
    planning: '规划',
    dry_run: 'dry-run',
    executing: '执行'
  }
  const parts = ['collecting_context', 'planning', 'dry_run', 'executing']
    .filter((stage) => phases[stage]?.startedAt)
    .map((stage) => `${labels[stage]} ${formatElapsedDuration(phases[stage].durationMs)}`)
  return parts.join(' · ')
}

function testDataArtifactLabel(key: string): string {
  const labels: Record<string, string> = {
    context: '上下文',
    lifecycle: '生命周期',
    knowledge: '知识证据',
    codeFacts: '代码事实',
    plan: '造数计划',
    dryRun: 'Dry-run',
    executionSummary: '执行摘要',
    verification: '验证证据',
    rollback: '回滚方案'
  }
  return labels[key] || key
}

function applyTestDataResult(state: TestDataTaskState) {
  if (state.status === 'running') return false
  analysis.value = state.analysis || state.message
  sqlBlocks.value = []
  metaMode.value = 'test-data'
  chatMessages.value = [
    { role: 'user', content: testDataPromptEcho.value || state.planSummary.goal || '测试造数' },
    { role: 'assistant', content: state.analysis || state.message }
  ].filter((item) => item.content.trim())
  activeTurnIndex.value = Math.max(0, chatMessages.value.length / 2 - 1)
  if (state.status === 'error') error.value = state.error || state.message || '测试造数计划生成失败'
  else if (state.status === 'blocked') error.value = state.error || state.message || '测试造数存在阻塞节点'
  else notice.value = state.message || null
  return true
}

function pollTestDataTask(taskId: string, attempt = 0) {
  stopTestDataPolling()
  testDataPollTimer = window.setTimeout(async () => {
    try {
      const state = await fetchTestDataTaskState(taskId)
      testDataTask.value = state
      if (state.status === 'running') {
        pollTestDataTask(taskId, attempt + 1)
        return
      }
      stopTaskProgressClock()
      void loadTestLifecycleStatus(true)
      if (testCaseTab.value === 'data') applyTestDataResult(state)
      else notice.value = `${state.message}，切回“测试造数”查看详情。`
    } catch (e) {
      const message = e instanceof Error ? e.message : '测试造数状态查询失败'
      if (attempt < 2) {
        pollTestDataTask(taskId, attempt + 1)
        return
      }
      stopTaskProgressClock()
      error.value = message
    }
  }, attempt < 4 ? 700 : 1200)
}

async function startCurrentTestDataPlan() {
  const goal = question.value.trim()
  if (!goal && !questionAttachments.value.length) {
    error.value = '请描述测试造数目标，或添加需求/用例附件。'
    return
  }
  testDataActionBusy.value = true
  testDataExecuteConfirmed.value = false
  error.value = null
  notice.value = null
  stopTestDataPolling()
  try {
    const attachments = questionAttachments.value.length
      ? await filesToAnalyzePayload(questionAttachments.value.map((item) => item.file))
      : undefined
    const lifecycleId = await ensureCurrentTestLifecycle('test-data')
    testDataPromptEcho.value = goal || '根据附件准备测试数据'
    const started = await startTestDataTask({
      goal,
      environment: serviceTestEnvironment.value,
      lifecycleId,
      useAppContext: bindAppContext.value && Boolean(branchMatchedApps.value.length || appChosen.value),
      app: bindAppContext.value && !branchMatchedApps.value.length ? appChosen.value : '',
      branch: branchMatchedApps.value.length ? 'multi' : branch.value.trim() || 'main',
      branchAppContexts: bindAppContext.value ? branchMatchedApps.value : [],
      requirementContext: currentLifecycleRequirement(),
      collaborationContext: testCollaborationContext.value,
      previousContext: {
        analysis: analysis.value,
        conversation: chatMessages.value
      },
      attachments,
      modelId: selectedModelId.value
    })
    testDataTask.value = started
    startTaskProgressClock()
    pollTestDataTask(started.id)
    void loadTestLifecycleStatus(true)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '测试造数任务启动失败'
  } finally {
    testDataActionBusy.value = false
  }
}

async function executeCurrentTestData() {
  const task = testDataTask.value
  if (!task?.id || !task.executeAllowed || testDataActionBusy.value) return
  if (!testDataExecuteConfirmed.value) {
    error.value = '请先勾选确认，仅按当前 dry-run 计划在 SIT 执行造数。'
    return
  }
  testDataActionBusy.value = true
  error.value = null
  notice.value = null
  try {
    const state = await executeTestDataTask(task.id, testDataExecuteNote.value.trim())
    testDataTask.value = state
    testDataExecuteConfirmed.value = false
    testDataExecuteNote.value = ''
    startTaskProgressClock()
    pollTestDataTask(task.id)
    void loadTestLifecycleStatus(true)
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'SIT 测试造数执行失败'
  } finally {
    testDataActionBusy.value = false
  }
}

function testcaseExecuteStageLabel(stage?: string): string {
  if (stage === 'queued') return '排队中'
  if (stage === 'preparing') return '准备上下文'
  if (stage === 'normalizing') return '标准化用例'
  if (stage === 'reviewing') return '快速复核'
  if (stage === 'resolving') return '确认入口与预期'
  if (stage === 'preparing_data') return '准备测试数据'
  if (stage === 'compiling') return '编译执行清单'
  if (stage === 'running') return '逐例执行中'
  if (stage === 'awaiting_confirmation') return '等待确认'
  if (stage === 'finalizing') return '汇总报告中'
  if (stage === 'report_blocked') return '报告门禁阻塞'
  if (stage === 'complete') return '执行完成'
  if (stage === 'cancelled') return '已取消'
  if (stage === 'error') return '执行失败'
  return '执行中'
}

function testcaseGenerateStageLabel(stage?: string): string {
  if (stage === 'queued') return '排队中'
  if (stage === 'preflight') return '生成预检'
  if (stage === 'running') return '生成中'
  if (stage === 'rendering') return '本地渲染'
  if (stage === 'validating') return '完整性校验'
  if (stage === 'source-invalid') return '结构源待修复'
  if (stage === 'artifact-invalid') return '产物门禁失败'
  if (stage === 'early-gate') return '模板检查'
  if (stage === 'finalizing') return '产物收尾'
  if (stage === 'publishing') return '发布校验'
  if (stage === 'complete') return '生成完成'
  if (stage === 'error') return '生成失败'
  return '生成中'
}

const testcaseExecuteProgressText = computed(() => {
  const task = testcaseExecuteTask.value
  if (!task || task.status !== 'running') return ''
  const stage = testcaseExecuteStageLabel(task.stage)
  const cases = task.testcaseCount ?? 0
  const doneCases = task.completedCases ?? 0
  const smokeCases = task.smokeCaseCount ?? 0
  const batches = task.batchCount ?? 0
  const doneBatches = task.completedBatches ?? 0
  const detail =
    cases > 0
      ? task.engine === 'service-agent'
        ? `服务端用例 ${doneCases}/${cases} 条${smokeCases ? ` · 冒烟子集 ${smokeCases} 条` : ''}${task.currentCaseId ? ` · 当前 ${task.currentCaseId}` : ''}`
        : `已处理 ${doneCases}/${cases} 条`
      : batches > 0
        ? `已完成 ${doneBatches}/${batches} 个批次`
        : ''
  return [stage, detail, task.message || '正在生成分析结论…'].filter(Boolean).join(' · ')
})

function applyTestcaseGenerateResult(state: TestcaseExecuteTaskState) {
  if (state.status !== 'complete' || !state.result) return false
  const data = state.result
  analysis.value = data.analysis
  sqlBlocks.value = data.sql ?? []
  metaMode.value = data.meta?.mode ?? ''
  chatMessages.value = [
    { role: 'user', content: testcaseGeneratePromptEcho.value || '测试用例生成' },
    { role: 'assistant', content: data.analysis }
  ].filter((m) => m.content.trim())
  questionAttachments.value = []
  notice.value = data.meta?.message ?? state.message ?? null
  return true
}

function applyTestcaseExecuteResult(state: TestcaseExecuteTaskState) {
  if (state.status !== 'complete' || !state.result) return false
  const data = state.result
  analysis.value = data.analysis
  sqlBlocks.value = data.sql ?? []
  metaMode.value = data.meta?.mode ?? ''
  chatMessages.value = [
    { role: 'user', content: testcaseExecutePromptEcho.value || '测试执行分析' },
    { role: 'assistant', content: data.analysis }
  ].filter((m) => m.content.trim())
  notice.value = data.meta?.message ?? state.message ?? null
  void refreshExecutionMappedRequirement()
  return true
}

function applyCompletedTestcaseResultForActiveTab() {
  if (testCaseTab.value === 'generate' && testcaseGenerateTask.value?.status === 'complete') {
    applyTestcaseGenerateResult(testcaseGenerateTask.value)
  }
  if (testCaseTab.value === 'execute' && testcaseExecuteTask.value?.status === 'complete') {
    applyTestcaseExecuteResult(testcaseExecuteTask.value)
  }
  if (testCaseTab.value === 'data' && testDataTask.value && testDataTask.value.status !== 'running') {
    applyTestDataResult(testDataTask.value)
  }
}

function pollTestcaseGenerateTask(taskId: string, attempt = 0) {
  stopTestcaseGeneratePolling()
  testcaseGeneratePollTimer = window.setTimeout(async () => {
    try {
      const state = await fetchTestcaseGenerateTaskState(taskId)
      testcaseGenerateTask.value = state
      if (state.status === 'running') {
        pollTestcaseGenerateTask(taskId, attempt + 1)
        return
      }
      loading.value = false
      void loadTestLifecycleStatus(true)
      stopTaskProgressClock()
      if (state.status === 'complete' && state.result) {
        if (testCaseTab.value === 'generate') {
          applyTestcaseGenerateResult(state)
        } else {
          notice.value = state.result.meta?.message ?? state.message ?? '测试用例生成完成，切回“测试用例生成”查看结果。'
        }
      } else if (state.status === 'error') {
        error.value = state.error || state.message || '测试用例生成失败'
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : '测试用例生成进度查询失败'
      if (/不存在|已过期|状态已丢失|服务.*重启|410|404/i.test(msg)) {
        loading.value = false
        testcaseGenerateTask.value = null
        stopTaskProgressClock()
        error.value = '测试用例生成任务已丢失：后端服务可能刚刚重启，内存中的任务状态已清空。请重新点击“生成测试用例”。'
        return
      }
      if (attempt < 2) {
        pollTestcaseGenerateTask(taskId, attempt + 1)
        return
      }
      loading.value = false
      stopTaskProgressClock()
      error.value = msg
    }
  }, attempt < 4 ? 700 : 1000)
}

function pollTestcaseExecuteTask(taskId: string, attempt = 0) {
  stopTestcaseExecutePolling()
  testcaseExecutePollTimer = window.setTimeout(async () => {
    try {
      const state = await fetchTestcaseExecuteTaskState(taskId)
      testcaseExecuteTask.value = state
      if (state.status === 'running') {
        pollTestcaseExecuteTask(taskId, attempt + 1)
        return
      }
      loading.value = false
      void loadTestLifecycleStatus(true)
      stopTaskProgressClock()
      if (state.status === 'complete' && state.result) {
        if (testCaseTab.value === 'execute') {
          applyTestcaseExecuteResult(state)
        } else {
          notice.value = state.result.meta?.message ?? state.message ?? '测试执行完成，切回“测试用例执行”查看结果。'
        }
      } else if (state.status === 'awaiting_confirmation' || state.status === 'blocked') {
        notice.value = state.message || '服务端测试已暂停，请确认下一步。'
      } else if (state.status === 'cancelled') {
        notice.value = state.message || '服务端测试已取消。'
      } else if (state.status === 'error') {
        error.value = state.error || state.message || '测试执行失败'
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : '测试执行进度查询失败'
      if (/不存在|已过期|状态已丢失|服务.*重启|410|404/i.test(msg)) {
        loading.value = false
        testcaseExecuteTask.value = null
        stopTaskProgressClock()
        error.value = '测试执行任务已丢失：后端服务可能刚刚重启，内存中的任务状态已清空。请重新点击“执行测试用例”。'
        return
      }
      if (attempt < 2) {
        pollTestcaseExecuteTask(taskId, attempt + 1)
        return
      }
      loading.value = false
      stopTaskProgressClock()
      error.value = msg
    }
  }, attempt < 4 ? 900 : 1500)
}

async function resumeServiceTest(decision: 'continue_readonly' | 'confirm' | 'cancel') {
  const task = testcaseExecuteTask.value
  if (!task?.id || serviceTestResumeBusy.value) return
  if (decision === 'confirm' && !serviceTestResumeNote.value.trim()) {
    error.value = '确认当前外部操作前，请填写本次确认说明。'
    return
  }
  serviceTestResumeBusy.value = true
  error.value = null
  try {
    const state = await resumeTestcaseExecuteTask(task.id, {
      decision,
      note: serviceTestResumeNote.value.trim()
    })
    testcaseExecuteTask.value = state
    serviceTestResumeNote.value = ''
    if (state.status === 'running') {
      loading.value = true
      startTaskProgressClock()
      pollTestcaseExecuteTask(task.id)
    } else {
      loading.value = false
      notice.value = state.message || null
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '服务端测试续跑失败'
  } finally {
    serviceTestResumeBusy.value = false
  }
}

async function runAnalyze(opts?: { agentQuestion?: string; kbQuestion?: string; taskMode?: 'testcase-generate' | 'testcase-execute' | 'defect-submit' | 'script-recording' }) {
  error.value = null
  chatError.value = null
  notice.value = null
  const isTestcaseGenerateTask = opts?.taskMode === 'testcase-generate'
  const isTestcaseExecuteTask = opts?.taskMode === 'testcase-execute'
  const isBackgroundTestcaseTask = isTestcaseGenerateTask || isTestcaseExecuteTask
  if (isTestcaseGenerateTask) {
    testcaseExecuteTask.value = null
    stopTestcaseExecutePolling()
    stopTaskProgressClock()
  } else if (isTestcaseExecuteTask) {
    testcaseGenerateTask.value = null
    stopTestcaseGeneratePolling()
    stopTaskProgressClock()
  }
  const qUser = question.value.trim()
  const qAgent = (opts?.agentQuestion ?? qUser).trim()
  if (!qAgent && !questionAttachments.value.length) {
    error.value = '请输入说明或添加附件（PDF / 图片 / HAR / chls / SAZ / pcap 等）'
    return
  }
  let keepLoadingForBackgroundTask = false
  loading.value = true
  analysis.value = ''
  sqlBlocks.value = []
  sqlRunResults.value = {}
  metaMode.value = ''
  kbMatchDetails.value = null
  chatMessages.value = []
  try {
    const knowledgeMode = testCaseTab.value === 'knowledge'
    const shouldTryKnowledgeBase = !opts?.taskMode
    const kbTry = (opts?.kbQuestion ?? qUser).trim()
    /** 知识库模式命中后直接复用；其他模式保持原有知识库快速返回行为 */
    let kbMissNotice: string | null = null
    let triedKnowledgeBase = false
    const canTryKnowledgeBase =
      shouldTryKnowledgeBase &&
      !skipKbOnce.value &&
      (knowledgeMode || (bindAppContext.value && appChosen.value && !branchMatchedApps.value.length))
    if (canTryKnowledgeBase) {
      if (kbTry) {
        triedKnowledgeBase = true
        const kb = await matchKnowledgeBase({
          app: bindAppContext.value && !branchMatchedApps.value.length ? appChosen.value : '',
          question: kbTry
        })
        if (kb.found && kb.analysis?.trim()) {
          if (knowledgeMode) {
            analysis.value = kb.analysis
            sqlBlocks.value = kb.sql?.length ? kb.sql : []
            metaMode.value = kb.meta?.mode ?? 'knowledge-base'
            kbMatchDetails.value = {
              primarySources: kb.meta?.primarySources ?? [],
              relatedSources: kb.meta?.relatedSources ?? [],
              addressMatches: kb.meta?.addressMatches ?? [],
              elapsedMs: kb.meta?.elapsedMs,
              candidateCount: kb.meta?.candidateCount
            }
            notice.value = kb.meta?.message ?? '已从知识库复用，未调用 Agent'
            chatMessages.value = [
              { role: 'user', content: qUser },
              { role: 'assistant', content: kb.analysis }
            ].filter((m) => m.content.trim())
            return
          } else {
            analysis.value = kb.analysis
            sqlBlocks.value = kb.sql?.length ? kb.sql : []
            metaMode.value = kb.meta?.mode ?? 'knowledge-base'
            kbMatchDetails.value = {
              primarySources: kb.meta?.primarySources ?? [],
              relatedSources: kb.meta?.relatedSources ?? [],
              addressMatches: kb.meta?.addressMatches ?? [],
              elapsedMs: kb.meta?.elapsedMs,
              candidateCount: kb.meta?.candidateCount
            }
            notice.value = kb.meta?.message ?? '已从知识库复用'
            chatMessages.value = [
              { role: 'user', content: qUser },
              { role: 'assistant', content: kb.analysis }
            ].filter((m) => m.content.trim())
            return
          }
        }
      }
    } else {
      skipKbOnce.value = false
    }
    if (knowledgeMode && triedKnowledgeBase && kbTry) {
      kbMissNotice = '知识库未命中，已进入 Agent 分析'
      notice.value = kbMissNotice
    }

    const attachmentsPayload =
      questionAttachments.value.length > 0
        ? await filesToAnalyzePayload(questionAttachments.value.map((x) => x.file))
        : undefined
    const standaloneSkillMode =
      opts?.taskMode === 'defect-submit' ||
      opts?.taskMode === 'script-recording'

    if (isTestcaseGenerateTask) {
      testcaseExecuteTask.value = null
      stopTestcaseExecutePolling()
      testcaseGeneratePromptEcho.value = qUser || qAgent
      const lifecycleId = await ensureCurrentTestLifecycle('testcase-generate')
      const started = await startTestcaseGenerate({
        app: !standaloneSkillMode && bindAppContext.value && !branchMatchedApps.value.length ? appChosen.value : '',
        branch: !standaloneSkillMode && branchMatchedApps.value.length ? 'multi' : branch.value.trim() || 'main',
        provider: selectedProvider.value,
        modelId: selectedModelId.value,
        question: qAgent,
        useAppContext: !standaloneSkillMode && bindAppContext.value && Boolean(branchMatchedApps.value.length || appChosen.value),
        branchAppContexts: !standaloneSkillMode && bindAppContext.value ? branchMatchedApps.value : [],
        attachments: attachmentsPayload,
        lifecycleId,
        environment: serviceTestEnvironment.value,
        requirementContext: {
          storyId: branchMatchedRequirement.value?.storyId || '',
          title: branchMatchedRequirement.value?.storyTitle || branchMatchedRequirement.value?.requirementTitle || '',
          url: branchMatchedRequirement.value?.storyUrl || branchMatchedRequirement.value?.documentUrl || '',
          prdUrl: generatePrdLink.value.trim(),
          techDocUrl: generateTechDocLink.value.trim(),
          notes: testCollaborationContext.value.changeSummary || qUser.slice(0, 1200)
        }
      })
      void loadTestLifecycleStatus(true)
      testcaseGenerateTask.value = {
        ...started,
        testcaseCount: 0,
        batchCount: 0,
        batchSize: 0,
        completedBatches: 0,
        completedCases: 0
      }
      keepLoadingForBackgroundTask = true
      startTaskProgressClock()
      pollTestcaseGenerateTask(started.id)
      return
    }

    if (isTestcaseExecuteTask) {
      testcaseGenerateTask.value = null
      stopTestcaseGeneratePolling()
      testcaseExecutePromptEcho.value = qUser || qAgent
      const lifecycleId = await ensureCurrentTestLifecycle('testcase-execute')
      const started = await startTestcaseExecute({
        app: !standaloneSkillMode && bindAppContext.value && !branchMatchedApps.value.length ? appChosen.value : '',
        branch: !standaloneSkillMode && branchMatchedApps.value.length ? 'multi' : branch.value.trim() || 'main',
        provider: selectedProvider.value,
        modelId: selectedModelId.value,
        question: qAgent,
        useAppContext: !standaloneSkillMode && bindAppContext.value && Boolean(branchMatchedApps.value.length || appChosen.value),
        branchAppContexts: !standaloneSkillMode && bindAppContext.value ? branchMatchedApps.value : [],
        attachments: attachmentsPayload,
        executionEngine: serviceTestEngine.value,
        environment: serviceTestEnvironment.value,
        requirementContext: branchMatchedRequirement.value
          ? {
              storyId: branchMatchedRequirement.value.storyId || '',
              url: branchMatchedRequirement.value.storyUrl || branchMatchedRequirement.value.documentUrl || '',
              title: branchMatchedRequirement.value.storyTitle || branchMatchedRequirement.value.requirementTitle || ''
            }
          : undefined,
        lifecycleId
      })
      void loadTestLifecycleStatus(true)
      testcaseExecuteTask.value = {
        ...started,
        testcaseCount: 0,
        batchCount: 0,
        batchSize: 0,
        completedBatches: 0,
        completedCases: 0
      }
      keepLoadingForBackgroundTask = true
      startTaskProgressClock()
      pollTestcaseExecuteTask(started.id)
      return
    }

    const data = await analyzeIssue({
      app: !standaloneSkillMode && bindAppContext.value && !branchMatchedApps.value.length ? appChosen.value : '',
      branch: !standaloneSkillMode && branchMatchedApps.value.length ? 'multi' : branch.value.trim() || 'main',
      provider: selectedProvider.value,
      modelId: selectedModelId.value,
      question: qAgent,
      taskMode: opts?.taskMode,
      useAppContext: !standaloneSkillMode && bindAppContext.value && Boolean(branchMatchedApps.value.length || appChosen.value),
      branchAppContexts: !standaloneSkillMode && bindAppContext.value ? branchMatchedApps.value : [],
      attachments: attachmentsPayload
    })
    analysis.value = data.analysis
    sqlBlocks.value = data.sql ?? []
    metaMode.value = data.meta?.mode ?? ''
    kbMatchDetails.value = null
    chatMessages.value = [
      { role: 'user', content: qUser || qAgent },
      { role: 'assistant', content: data.analysis }
    ].filter((m) => m.content.trim())
    questionAttachments.value = []
    {
      let n = data.meta?.message ?? null
      const gc = data.meta?.gitCheckout
      const gcs = data.meta?.gitCheckouts
      if (bindAppContext.value && gcs?.length) {
        const line = `已检出 ${new Set(gcs.map((x) => x.app).filter(Boolean)).size || gcs.length} 个应用分支`
        n = n ? `${line}；${n}` : line
      } else if (bindAppContext.value && gc && !gc.skipped && gc.rev) {
        const line = `已在本地仓库检出 ${branch.value.trim() || 'main'}（${gc.rev}）`
        n = n ? `${line}；${n}` : line
      }
      if (kbMissNotice) {
        n = n ? `${kbMissNotice}；${n}` : kbMissNotice
      }
      notice.value = n
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '请求异常'
  } finally {
    if (!keepLoadingForBackgroundTask) {
      loading.value = false
      if (!testcaseGenerateRunning.value && !testcaseExecuteRunning.value) stopTaskProgressClock()
    }
  }
}

async function rerunWithAgent() {
  skipKbOnce.value = true
  beginAnalyze()
}

async function sendFollowUp() {
  error.value = null
  chatError.value = null
  if (bindAppContext.value && !appChosen.value && !branchMatchedApps.value.length) {
    chatError.value = '请输入分支并匹配应用，或关闭「绑定应用」以工作区根目录对话'
    return
  }
  if (questionAttachments.value.length) {
    chatError.value = '追问暂不发送附件；如需带附件请重新调用 Agent 分析。'
    return
  }
  const content = question.value.trim()
  if (!content) {
    chatError.value = '请输入追问内容。'
    return
  }
  const nextMessages: ChatMessage[] = [...chatMessages.value, { role: 'user', content }]
  chatMessages.value = nextMessages
  question.value = ''
  chatLoading.value = true
  try {
    const data = await sendChatMessage({
      app: bindAppContext.value && !branchMatchedApps.value.length ? appChosen.value : '',
      branch: branchMatchedApps.value.length ? 'multi' : branch.value.trim() || 'main',
      provider: selectedProvider.value,
      modelId: selectedModelId.value,
      analysisContext: analysis.value,
      messages: nextMessages,
      useAppContext: bindAppContext.value && Boolean(branchMatchedApps.value.length || appChosen.value),
      branchAppContexts: bindAppContext.value ? branchMatchedApps.value : []
    })
    chatMessages.value = [...nextMessages, { role: 'assistant', content: data.reply }]
    analysis.value = data.reply
    metaMode.value = data.meta?.mode ?? metaMode.value
    {
      let n = data.meta?.message ?? null
      const gc = data.meta?.gitCheckout
      const gcs = data.meta?.gitCheckouts
      if (bindAppContext.value && gcs?.length) {
        const line = `已检出 ${new Set(gcs.map((x) => x.app).filter(Boolean)).size || gcs.length} 个应用分支`
        n = n ? `${line}；${n}` : line
      } else if (bindAppContext.value && gc && !gc.skipped && gc.rev) {
        const line = `已在本地仓库检出 ${branch.value.trim() || 'main'}（${gc.rev}）`
        n = n ? `${line}；${n}` : line
      }
      if (n) notice.value = n
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : '追问请求异常'
    chatError.value = msg
    chatMessages.value = nextMessages.slice(0, -1)
    question.value = content
  } finally {
    chatLoading.value = false
  }
}

function copyText(text: string) {
  void navigator.clipboard.writeText(text)
}

const toolCopyNotice = ref<string | null>(null)
let toolCopyTimer: ReturnType<typeof setTimeout> | undefined

async function copyTimestampValue(text: string, label = '') {
  const value = text.trim()
  if (!value || value === '等待选择' || value === '等待输入') return
  toolCopyNotice.value = null
  clearTimeout(toolCopyTimer)
  try {
    await navigator.clipboard.writeText(value)
  } catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = value
      ta.style.position = 'fixed'
      ta.style.left = '-9999px'
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      document.body.removeChild(ta)
    } catch {
      toolCopyNotice.value = '复制失败，请检查浏览器剪贴板权限'
      toolCopyTimer = window.setTimeout(() => {
        toolCopyNotice.value = null
      }, 2200)
      return
    }
  }
  toolCopyNotice.value = label ? `已复制${label}` : '已复制'
  toolCopyTimer = window.setTimeout(() => {
    toolCopyNotice.value = null
  }, 1800)
}

function copySelectedTimestampSelection(event?: MouseEvent | KeyboardEvent) {
  const target = event?.target as HTMLElement | null
  if (target?.closest('input, textarea, select')) return
  const raw = window.getSelection()?.toString().trim() ?? ''
  if (!raw) return
  const compact = raw.replace(/[,\s]/g, '')
  const value = /^-?\d{10}(?:\d{3})?$/.test(compact)
    ? compact
    : raw.match(/-?\d{13}|-?\d{10}/)?.[0] ?? ''
  if (!value) return
  void copyTimestampValue(value, value.length >= 13 ? '毫秒级时间戳' : '秒级时间戳')
}

function userGroupEnvironmentLabel(environment: string): string {
  return environment === 'uat' ? 'UAT' : 'SIT'
}

function filteredUserGroupMatches(environment: UserGroupEnvironmentResult) {
  const keyword = userGroupResultSearch.value.trim().toLowerCase()
  if (!keyword) return environment.matched
  return environment.matched.filter((group) =>
    [group.id, group.name, group.description].some((value) => String(value || '').toLowerCase().includes(keyword))
  )
}

function formatUserGroupCheckedAt(value: string): string {
  const timestamp = new Date(value).getTime()
  return Number.isNaN(timestamp) ? value : formatToolDateTime(timestamp)
}

async function runUserGroupValidation() {
  const userId = userGroupUserId.value.trim()
  userGroupError.value = null
  if (!/^[1-9]\d{0,18}$/.test(userId)) {
    userGroupError.value = '请输入有效的数字用户 ID'
    return
  }
  userGroupLoading.value = true
  userGroupResultSearch.value = ''
  try {
    userGroupResult.value = await validateUserGroups(userId)
  } catch (e) {
    userGroupError.value = e instanceof Error ? e.message : '用户分群校验失败'
  } finally {
    userGroupLoading.value = false
  }
}

const kbCopyNotice = ref<string | null>(null)
const kbSaving = ref(false)
let kbCopyTimer: ReturnType<typeof setTimeout> | undefined

async function saveKbToVault() {
  kbCopyNotice.value = null
  clearTimeout(kbCopyTimer)
  kbSaving.value = true
  const md = buildSessionKbMarkdown({
    appChosen: appChosen.value,
    branch: branch.value,
    question: question.value,
    analysis: analysis.value,
    sqlBlocks: sqlBlocks.value,
    chatMessages: chatMessages.value,
    provider: selectedProvider.value,
    metaMode: metaMode.value
  })
  const filename = suggestKbFilename(appChosen.value, question.value, analysis.value)
  try {
    const out = await saveKnowledgeBaseNote({ markdown: md, filename })
    const archived = out.archived?.length
      ? `，已归档 ${out.archived.length} 个重复旧文件`
      : out.deduped?.length
        ? `，已归档 ${out.deduped.length} 个重复旧文件`
        : ''
    kbCopyNotice.value = `已写入知识库：${out.path ?? out.filename ?? ''}${archived}`
    kbCopyTimer = window.setTimeout(() => {
      kbCopyNotice.value = null
    }, 6000)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    kbCopyNotice.value = `保存失败：${msg}（请确认已 npm run dev 且 .env 中 OBSIDIAN_KB_DIR 可写）`
    kbCopyTimer = window.setTimeout(() => {
      kbCopyNotice.value = null
    }, 8000)
  } finally {
    kbSaving.value = false
  }
}

async function copyKbNoteToClipboard() {
  kbCopyNotice.value = null
  clearTimeout(kbCopyTimer)
  const md = buildSessionKbMarkdown({
    appChosen: appChosen.value,
    branch: branch.value,
    question: question.value,
    analysis: analysis.value,
    sqlBlocks: sqlBlocks.value,
    chatMessages: chatMessages.value,
    provider: selectedProvider.value,
    metaMode: metaMode.value
  })
  try {
    await navigator.clipboard.writeText(md)
    kbCopyNotice.value = '已复制 Markdown（未写入磁盘时可用粘贴备份）'
    kbCopyTimer = window.setTimeout(() => {
      kbCopyNotice.value = null
    }, 4500)
  } catch {
    kbCopyNotice.value = '复制失败（可检查浏览器剪贴板权限）'
    kbCopyTimer = window.setTimeout(() => {
      kbCopyNotice.value = null
    }, 4500)
  }
}

function canExportKb(): boolean {
  if (bindAppContext.value && !appChosen.value.trim() && !branchMatchedApps.value.length) return false
  return Boolean(question.value.trim() || analysis.value.trim() || sqlBlocks.value.length)
}

function knowledgeIngestConfidenceText(score?: number): string {
  if (typeof score !== 'number' || Number.isNaN(score)) return '-'
  return `${Math.round(score * 100)}%`
}

function knowledgeIngestActionText(action?: string): string {
  if (action === 'append') return '追加到已有笔记'
  if (action === 'create') return '新建笔记'
  if (action === 'noop') return '已存在，跳过写入'
  return '待确认'
}

function knowledgeIngestPathLabel(pathValue?: string): string {
  return pathValue || '待识别'
}

function knowledgeIngestPreviewNotice(out: KnowledgeIngestResponse): string {
  const action = knowledgeIngestActionText(out.action)
  const target = out.targetFile || out.targetPath || '待识别'
  const prefix = out.message ? `${out.message}。` : ''
  if (out.duplicate) return `这段内容已沉淀过，目标：${target}，不会重复写入。`
  return `${prefix}已生成归属预览，尚未写入。准备${action}：${target}`
}

function knowledgeIngestWriteButtonText(): string {
  if (knowledgeIngestWriteState.value === 'writing') return '写入中…'
  if (knowledgeIngestWriteState.value === 'written') return '已写入'
  if (knowledgeIngestWriteState.value === 'duplicate') return '已存在'
  if (knowledgeIngestWriteState.value === 'error') return '重试写入'
  return '确认写入知识库'
}

function knowledgeIngestWriteStatusText(out: KnowledgeIngestResponse): string {
  const target = out.path || out.targetPath || out.targetFile || '知识库'
  if (knowledgeIngestWriteState.value === 'writing') return '正在写入 Obsidian 知识库…'
  if (out.duplicate || knowledgeIngestWriteState.value === 'duplicate') return `已存在，未重复写入：${target}`
  if (out.written || knowledgeIngestWriteState.value === 'written') return `已写入：${target}`
  return ''
}

async function previewKnowledgeIngest() {
  const content = question.value.trim()
  if (!content) {
    error.value = '请先填写要沉淀的知识内容。'
    return
  }
  error.value = null
  notice.value = null
  knowledgeIngestWriteState.value = 'idle'
  knowledgeIngestLoading.value = true
  knowledgeIngestPreview.value = null
  try {
    const out = await ingestKnowledgeBase({
      content,
      mode: 'preview',
      source: 'manual',
      app: bindAppContext.value && !branchMatchedApps.value.length ? appChosen.value : ''
    })
    knowledgeIngestPreview.value = out
    notice.value = knowledgeIngestPreviewNotice(out)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '知识增量识别失败'
  } finally {
    knowledgeIngestLoading.value = false
  }
}

async function writeKnowledgeIngest() {
  const content = question.value.trim()
  if (!content) {
    error.value = '请先填写要沉淀的知识内容。'
    return
  }
  error.value = null
  notice.value = null
  knowledgeIngestWriting.value = true
  knowledgeIngestWriteState.value = 'writing'
  try {
    const out = await ingestKnowledgeBase({
      content,
      mode: 'write',
      source: 'manual',
      app: bindAppContext.value && !branchMatchedApps.value.length ? appChosen.value : ''
    })
    knowledgeIngestPreview.value = out
    knowledgeIngestWriteState.value = out.duplicate ? 'duplicate' : out.written ? 'written' : 'idle'
    notice.value = out.message || (out.written ? '已写入知识库。' : '未写入知识库。')
  } catch (e) {
    knowledgeIngestWriteState.value = 'error'
    error.value = e instanceof Error ? e.message : '知识增量写入失败'
  } finally {
    knowledgeIngestWriting.value = false
  }
}

async function copyKnowledgeIngestPreview() {
  const md = knowledgeIngestPreview.value?.previewMarkdown || knowledgeIngestPreview.value?.appendMarkdown || ''
  if (!md) return
  try {
    await navigator.clipboard.writeText(md)
    notice.value = '已复制预览 Markdown。'
  } catch {
    error.value = '复制失败，请检查浏览器剪贴板权限。'
  }
}
</script>

<template>
  <div class="page">
    <header class="hero">
      <p class="eyebrow">Agent · 根因与数据面</p>
      <h1>选择代码上下文，提出问题</h1>
      <p class="lede">
        应用来自本机 <strong>freenomwork</strong> 子目录；分支由该仓库 Git 解析。可接入 Cursor Agent、Codex CLI 或演示模式；涉及库表变更时会给出示例
        SQL。
      </p>
    </header>

    <div class="page-work">
      <div class="layout-top">
      <section class="card results">
        <div class="results-head">
          <div class="results-head-main">
            <div class="results-head-title-row">
              <h2 class="card-title">分析结论</h2>
              <span
                v-if="conversationTurns.length"
                class="turn-status-pill"
                :class="{ 'turn-status-pill--history': !isViewingLatest }"
              >
                {{ isViewingLatest ? `第 ${conversationTurns.length} 轮 · 最新` : `第 ${resolvedTurnIndex + 1} 轮 · 历史` }}
              </span>
            </div>
            <p v-if="conversationTurns.length > 1 && !isViewingLatest" class="turn-history-hint">
              正在查看历史轮次；点击「回到最新」或下方卡片可切回最新结论。
            </p>
          </div>
          <div class="results-head-actions">
            <button
              type="button"
              class="btn primary sm"
              title="写入知识库根目录（默认：Obsidian「知识库」文件夹，见 .env OBSIDIAN_KB_DIR）"
              :disabled="!canExportKb() || kbSaving"
              @click="saveKbToVault"
            >
              <span v-if="kbSaving" class="spinner" aria-hidden="true" />
              {{ kbSaving ? '保存中…' : '保存到知识库' }}
            </button>
            <button
              type="button"
              class="btn ghost sm"
              title="仅复制 Markdown 到剪贴板，不写入磁盘"
              :disabled="!canExportKb() || kbSaving"
              @click="copyKbNoteToClipboard"
            >
              复制 Markdown
            </button>
          </div>
        </div>
        <p v-if="kbCopyNotice" class="notice kb-copy-notice">{{ kbCopyNotice }}</p>

        <div
          v-if="conversationTurns.length > 1"
          class="turn-nav-bar"
          aria-label="结论轮次导航"
        >
          <button
            type="button"
            class="btn ghost sm turn-nav-btn"
            :disabled="resolvedTurnIndex <= 0"
            @click="goPrevTurn"
          >
            ◀ 上一轮
          </button>
          <span class="turn-nav-counter">{{ resolvedTurnIndex + 1 }} / {{ conversationTurns.length }}</span>
          <button
            type="button"
            class="btn ghost sm turn-nav-btn"
            :disabled="isViewingLatest"
            @click="goNextTurn"
          >
            下一轮 ▶
          </button>
          <button
            v-if="!isViewingLatest"
            type="button"
            class="btn primary sm turn-nav-latest"
            @click="goLatestTurn"
          >
            回到最新
          </button>
        </div>

        <div
          class="analysis-body analysis-body--hero"
          :class="{ 'analysis-body--hero-latest': isViewingLatest && conversationTurns.length > 0 }"
        >
          <p v-if="!hasDisplayedConclusion" class="empty">提交问题后，结论会显示在这里。</p>
	          <div v-else-if="activeAnalysisLoading && !displayedAssistant.trim()" class="analysis-loading">
            <span class="spinner" aria-hidden="true" />
            <div class="analysis-loading-copy">
              <strong>{{ analysisLoadingTitle }}</strong>
              <span>{{ analysisLoadingSubtitle }}</span>
            </div>
          </div>
          <div v-else-if="displayedAssistant.trim()" class="analysis-rich" role="article">
            <section v-for="(section, i) in analysisDisplaySections" :key="i" class="analysis-section">
              <template v-if="section.chunks.length <= 1">
                <div
                  class="analysis-section-body analysis-prose"
                  v-html="highlightAnalysisHtml(section.chunks[0] ?? '')"
                />
              </template>
              <ul v-else class="analysis-sublist">
                <li v-for="(chunk, j) in section.chunks" :key="j" class="analysis-subitem">
                  <span class="analysis-subidx" aria-hidden="true">{{ i + 1 }}.{{ j + 1 }}</span>
                  <div
                    class="analysis-section-body analysis-prose analysis-subbody"
                    v-html="highlightAnalysisHtml(chunk)"
                  />
                </li>
              </ul>
            </section>
          </div>
        </div>

        <section v-if="hasConversation" class="turn-timeline" aria-label="对话轮次">
          <div class="turn-timeline-head">
            <div>
              <h3 class="sub-title turn-timeline-title">对话轮次</h3>
              <p class="field-hint turn-timeline-sub">点击卡片切换上方结论；刷新后仍保留在本机浏览器。</p>
            </div>
          </div>
          <div ref="turnStackEl" class="turn-stack" role="list">
            <button
              v-for="(turn, i) in conversationTurns"
              :key="`turn-${i}`"
              type="button"
              role="listitem"
              class="turn-card"
              :class="{
                'turn-card--active': i === resolvedTurnIndex,
                'turn-card--latest': i === conversationTurns.length - 1
              }"
              @click="selectConversationTurn(i)"
            >
              <div class="turn-card-head">
                <span class="turn-card-badge">第 {{ i + 1 }} 轮</span>
                <span v-if="i === conversationTurns.length - 1" class="turn-card-latest-tag">最新</span>
              </div>
              <div class="turn-card-row turn-card-row--user">
                <span class="turn-card-label">你</span>
                <p class="turn-card-text">{{ summarizeTurnText(turn.user) }}</p>
              </div>
              <div class="turn-card-row turn-card-row--ai">
                <span class="turn-card-label">AI</span>
                <p class="turn-card-text">{{ summarizeTurnText(turn.assistant) }}</p>
              </div>
            </button>
            <article v-if="chatLoading" class="turn-card turn-card--pending" aria-live="polite">
              <div class="turn-card-head">
                <span class="turn-card-badge">进行中</span>
              </div>
              <div class="turn-card-row turn-card-row--ai">
                <span class="turn-card-label">AI</span>
                <p class="turn-card-text turn-card-text--pending">
                  <span class="spinner" aria-hidden="true" />
                  正在继续分析…
                </p>
              </div>
            </article>
          </div>
          <p v-if="chatError" class="alert turn-alert">{{ chatError }}</p>
        </section>

        <template v-if="showSqlForActiveTurn">
          <div class="results-sql-region">
            <h3 class="sub-title">数据库与示例 SQL</h3>
            <div v-for="(block, idx) in sqlBlocks" :key="idx" class="sql-card">
              <div class="sql-meta">
                <span class="pill">{{ block.database }}</span>
                <span v-if="block.tables?.length" class="tables">表：{{ block.tables.join(', ') }}</span>
              </div>
              <div v-for="(_, si) in expandSqlStatements(block)" :key="si" class="sql-stmt-block">
              <div class="sql-stmt-head">
                <span class="sql-stmt-label">SQL {{ si + 1 }}</span>
                <div class="sql-stmt-actions">
                  <button type="button" class="btn ghost sm" @click="copyText(effectiveStmtText(idx, si))">
                    复制 SQL
                  </button>
                  <button
                    type="button"
                    class="btn ghost sm"
                    :disabled="
                      !(dbSchemaSearch.trim() || dbDatabase.trim() || block.database?.trim()) ||
                      sqlRunResult(idx, si)?.loading
                    "
                    @click="runSuggestedSql(idx, si, effectiveStmtText(idx, si), block)"
                  >
                    {{ sqlRunResult(idx, si)?.loading ? '执行中…' : '执行 SELECT' }}
                  </button>
                </div>
              </div>
              <div class="sql-editor-wrap">
                <pre
                  class="sql-highlight-layer"
                  aria-hidden="true"
                  v-html="highlightSqlToHtml(effectiveStmtText(idx, si))"
                />
                <textarea
                  class="sql-stmt-edit"
                  :rows="sqlEditorRows(effectiveStmtText(idx, si))"
                  spellcheck="false"
                  autocomplete="off"
                  autocorrect="off"
                  autocapitalize="off"
                  placeholder="可直接编辑；下方补充说明里的数字会自动填入命名占位符（如 :game_id）"
                  :value="effectiveStmtText(idx, si)"
                  @input="onStmtDraftInput(idx, si, $event)"
                  @scroll="onSqlEditorScroll"
                />
              </div>
              <p v-if="sqlRunResult(idx, si)?.error" class="sql-run-err">
                {{ sqlRunResult(idx, si)?.error }}
              </p>
              <div v-if="sqlRunResult(idx, si)?.columns?.length" class="sql-exec-result">
                <table class="db-table">
                  <thead>
                    <tr>
                      <th v-for="c in sqlRunResult(idx, si)!.columns" :key="c">{{ c }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="(row, ri) in sqlRunResult(idx, si)!.rows" :key="ri">
                      <td v-for="c in sqlRunResult(idx, si)!.columns" :key="c">
                        {{ formatDbCell(row[c]) }}
                      </td>
                    </tr>
                  </tbody>
                </table>
                <p class="field-hint sql-exec-meta">
                  返回 {{ sqlRunResult(idx, si)!.rowCount }} 行
                  <template v-if="sqlRunResult(idx, si)?.truncated">
                    （共 {{ sqlRunResult(idx, si)?.totalRows }} 行，已截断至 500 行）
                  </template>
                </p>
                <p
                  v-if="sqlRunResult(idx, si)?.rowCount === 0 && sqlRunResult(idx, si)?.meta"
                  class="field-hint sql-run-zero-hint"
                >
                  查询已成功执行；当前 TCP 连接为 {{ sqlRunResult(idx, si)!.meta!.mysqlHost }}:{{
                    sqlRunResult(idx, si)!.meta!.mysqlPort
                  }}
                  · MySQL 用户 {{ sqlRunResult(idx, si)!.meta!.mysqlUser }} · 会话默认库
                  {{ sqlRunResult(idx, si)!.meta!.sessionDatabase }}。若图形化客户端里能查到行而此处为 0，请核对
                  agent-analysis-ui/.env 的 MYSQL_HOST / 端口 / 用户是否与客户端一致（是否误连只读实例）。也可能是 WHERE
                  在本环境确实无匹配（例如截图里的 id 与库里不一致）。
                </p>
              </div>
            </div>
          </div>
          </div>
        </template>
      </section>
      </div>

      <div class="layout-bottom">
        <section class="card work-question">
          <div class="composer-topbar">
            <div>
              <p class="composer-kicker">Agent 对话</p>
              <h2 class="composer-title">继续排查，或开始一轮新分析</h2>
            </div>
            <button
              type="button"
              class="btn ghost sm new-chat-btn"
              :disabled="loading || chatLoading"
              @click="startNewConversation"
            >
              <span class="new-chat-plus" aria-hidden="true">+</span>
              新对话
            </button>
          </div>
          <div
            class="field grow question-field"
            :class="{ 'question-field--drag': questionDragging }"
            @dragenter.prevent="onQuestionDragEnter"
            @dragover.prevent="onQuestionDragOver"
            @dragleave.prevent="onQuestionDragLeave"
            @drop.prevent="onQuestionDrop"
            @paste="onQuestionPaste"
          >
            <div class="question-field-head testcase-workspace-head">
              <div class="testcase-tabs" role="tablist" aria-label="测试工作区">
                <button
                  type="button"
                  role="tab"
                  class="testcase-tab testcase-tab--generate"
                  :class="{ 'testcase-tab--active': testCaseTab === 'generate' }"
                  :aria-selected="testCaseTab === 'generate'"
                  @click="toggleTestCaseTab('generate')"
                >
                  测试用例生成
                </button>
                <button
                  type="button"
                  role="tab"
                  class="testcase-tab testcase-tab--upload"
                  :class="{ 'testcase-tab--active': testCaseTab === 'upload' }"
                  :aria-selected="testCaseTab === 'upload'"
                  @click="toggleTestCaseTab('upload')"
                >
                  测试用例上传
                </button>
                <button
                  type="button"
                  role="tab"
                  class="testcase-tab testcase-tab--execute"
                  :class="{ 'testcase-tab--active': testCaseTab === 'execute' }"
                  :aria-selected="testCaseTab === 'execute'"
                  @click="toggleTestCaseTab('execute')"
                >
                  测试用例执行
                </button>
                <button
                  type="button"
                  role="tab"
                  class="testcase-tab testcase-tab--reports"
                  :class="{ 'testcase-tab--active': testCaseTab === 'reports' }"
                  :aria-selected="testCaseTab === 'reports'"
                  @click="toggleTestCaseTab('reports')"
                >
                  用例报告
                </button>
                <button
                  type="button"
                  role="tab"
                  class="testcase-tab testcase-tab--data"
                  :class="{ 'testcase-tab--active': testCaseTab === 'data' }"
                  :aria-selected="testCaseTab === 'data'"
                  @click="toggleTestCaseTab('data')"
                >
                  测试造数
                </button>
                <button
                  type="button"
                  role="tab"
                  class="testcase-tab testcase-tab--recording"
                  :class="{ 'testcase-tab--active': testCaseTab === 'recording' }"
                  :aria-selected="testCaseTab === 'recording'"
                  @click="toggleTestCaseTab('recording')"
                >
                  脚本录制
                </button>
                <button
                  type="button"
                  role="tab"
                  class="testcase-tab testcase-tab--monitor"
                  :class="{ 'testcase-tab--active': testCaseTab === 'monitor' }"
                  :aria-selected="testCaseTab === 'monitor'"
                  @click="toggleTestCaseTab('monitor')"
                >
                  实时监测
                </button>
                <button
                  type="button"
                  role="tab"
                  class="testcase-tab testcase-tab--defect"
                  :class="{ 'testcase-tab--active': testCaseTab === 'defect' }"
                  :aria-selected="testCaseTab === 'defect'"
                  @click="toggleTestCaseTab('defect')"
                >
                  缺陷提交
                </button>
                <button
                  type="button"
                  role="tab"
                  class="testcase-tab testcase-tab--knowledge"
                  :class="{ 'testcase-tab--active': testCaseTab === 'knowledge' }"
                  :aria-selected="testCaseTab === 'knowledge'"
                  @click="toggleTestCaseTab('knowledge')"
                >
                  知识库模式
                </button>
                <button
                  type="button"
                  role="tab"
                  class="testcase-tab testcase-tab--tools"
                  :class="{ 'testcase-tab--active': testCaseTab === 'tools' }"
                  :aria-selected="testCaseTab === 'tools'"
                  @click="toggleTestCaseTab('tools')"
                >
                  小工具
                </button>
                <button
                  type="button"
                  role="tab"
                  class="testcase-tab testcase-tab--direct"
                  :class="{ 'testcase-tab--active': testCaseTab === 'none' }"
                  :aria-selected="testCaseTab === 'none'"
                  @click="switchTestCaseTab('none')"
                >
                  直接沟通
                </button>
              </div>
              <div v-if="testCaseTab !== 'reports' && testCaseTab !== 'monitor' && testCaseTab !== 'tools' && testCaseTab !== 'upload' && !(testCaseTab === 'knowledge' && knowledgeWorkspaceMode === 'ingest')" class="question-field-actions">
                <input
                  ref="questionFileInputRef"
                  type="file"
                  class="question-file-input"
                  multiple
                  accept=".pdf,.har,.chls,.saz,.pcap,.pcapng,.cap,.md,.markdown,.json,.csv,.xlsx,.xmind,application/pdf,application/json,application/octet-stream,text/markdown,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,image/jpeg,image/png,image/gif,image/webp"
                  @change="onQuestionFileChange"
                />
              </div>
            </div>
            <div
              v-if="testLifecycleLoading || testLifecycleStatus?.context"
              class="test-lifecycle-strip"
              :class="{ 'test-lifecycle-strip--not-ready': testLifecycleStatus && !testLifecycleStatus.ready }"
              aria-label="测试生命周期状态"
            >
              <div class="test-lifecycle-meta">
                <strong>{{ testLifecycleStatus?.summary?.requirementTitle || '当前测试生命周期' }}</strong>
                <span>{{ testLifecycleStatus?.context?.environment?.toUpperCase() || 'SIT' }}</span>
                <code v-if="testLifecycleStatus?.context?.lifecycleId">{{ testLifecycleStatus.context.lifecycleId }}</code>
                <span v-else>载入中…</span>
              </div>
              <div v-if="lifecycleStageItems.length" class="test-lifecycle-stages">
                <span
                  v-for="stage in lifecycleStageItems"
                  :key="stage.key"
                  class="test-lifecycle-stage"
                  :class="`test-lifecycle-stage--${stage.status}`"
                  :title="`${stage.label}：${stage.status}`"
                >
                  <i aria-hidden="true"></i>
                  {{ stage.label }}
                </span>
              </div>
            </div>
            <div v-if="testCaseTab === 'reports'" class="testcase-report-panel">
              <div class="testcase-report-head">
                <div>
                  <h3>测试用例 HTML 报告</h3>
                  <p>这里展示测试执行报告中心。所有报告按修改时间倒序排列，可直接打开查看。</p>
                </div>
                <button type="button" class="btn ghost sm" :disabled="testcaseReportsLoading" @click="loadTestcaseReports">
                  {{ testcaseReportsLoading ? '刷新中…' : '刷新' }}
                </button>
              </div>
              <div class="testcase-report-overview">
                <article class="testcase-overview-card testcase-overview-card--reports">
                  <span class="testcase-overview-label">报告总数</span>
                  <strong class="testcase-overview-value">{{ testcaseReports.length }}</strong>
                  <span class="testcase-overview-sub">HTML 执行报告</span>
                </article>
                <article class="testcase-overview-card">
                  <span class="testcase-overview-label">最近更新</span>
                  <strong class="testcase-overview-value testcase-overview-value--sm">
                    {{ latestTestcaseReport ? formatReportDateOnly(latestTestcaseReport.mtime) : '暂无' }}
                  </strong>
                  <span class="testcase-overview-sub">
                    {{ latestTestcaseReport ? formatReportTime(latestTestcaseReport.mtime) : '目录为空' }}
                  </span>
                </article>
                <article class="testcase-overview-card">
                  <span class="testcase-overview-label">目录占用</span>
                  <strong class="testcase-overview-value testcase-overview-value--sm">
                    {{ formatAttachSize(totalTestcaseReportSize) }}
                  </strong>
                  <span class="testcase-overview-sub">目录：{{ testcaseReportsDir }}</span>
                </article>
              </div>
              <p v-if="testcaseReportsError" class="alert testcase-report-error">{{ testcaseReportsError }}</p>
              <p v-else-if="testcaseReportsLoading" class="field-hint">正在读取测试用例目录…</p>
              <p v-else-if="!testcaseReports.length" class="field-hint">目录下暂无 HTML 测试用例报告。</p>
              <template v-else>
                <div class="testcase-report-list-head">
                  <div>
                    <h4>报告列表</h4>
                    <p>按修改时间倒序排列；展示执行 Provider 与模型，支持直接打开或删除。</p>
                  </div>
                </div>
                <div class="testcase-report-list">
                  <article v-for="file in testcaseReports" :key="file.path" class="testcase-report-item testcase-report-item--rich">
                    <div class="testcase-report-main">
                      <a :href="file.url" target="_blank" rel="noreferrer" :title="file.path" class="testcase-report-link">
                        <span class="testcase-report-icon">HTML</span>
                        <span class="testcase-report-name">{{ file.name }}</span>
                      </a>
                      <div class="testcase-report-submeta">
                        <span class="testcase-report-provider" :class="`testcase-report-provider--${file.provider || 'codex'}`">
                          {{ providerDisplayLabel(file.provider) }}
                        </span>
                        <span v-if="file.modelId" class="testcase-report-model">{{ file.modelId }}</span>
                        <span class="testcase-report-path" :title="file.path">{{ file.path }}</span>
                      </div>
                    </div>
                    <div class="testcase-report-side">
                      <div class="testcase-report-meta">
                        <span>{{ formatReportTime(file.mtime) }}</span>
                        <span>{{ formatAttachSize(file.size) }}</span>
                      </div>
                      <div class="testcase-report-actions">
                        <a :href="file.url" target="_blank" rel="noreferrer" class="btn ghost sm testcase-inline-action">打开</a>
                        <button
                          type="button"
                          class="btn danger sm testcase-inline-action"
                          :disabled="testcaseReportDeletingName === file.name"
                          @click="removeTestcaseReport(file)"
                        >
                          {{ testcaseReportDeletingName === file.name ? '删除中…' : '删除' }}
                        </button>
                      </div>
                    </div>
                  </article>
                </div>
              </template>
            </div>
            <template v-else>
            <div v-if="testCaseTab === 'monitor'" class="monitor-panel">
              <div class="monitor-head">
                <div>
                  <h3>实时主动监测</h3>
                  <p>{{ currentNetworkWatchExecution ? '正在自动采集当前用例的流量、异常和落库证据。' : '勾选 HTML 用例后自动开始监测。' }}</p>
                </div>
                <div class="monitor-head-actions">
                  <span class="monitor-service-state" :class="{ 'monitor-service-state--ok': networkWatchHealth?.ok }">
                    {{ networkWatchHealth?.ok ? '监测服务正常' : '监测服务检查中' }}
                  </span>
                  <button type="button" class="btn ghost sm" :disabled="networkWatchLoading" @click="loadNetworkWatchDashboard">
                    {{ networkWatchLoading ? '刷新中…' : '刷新' }}
                  </button>
                </div>
              </div>
              <p v-if="networkWatchError" class="alert testcase-report-error">{{ networkWatchError }}</p>
              <p v-else-if="networkWatchLaunchMessage" class="notice">{{ networkWatchLaunchMessage }}</p>
              <section class="monitor-context-card">
                <div class="monitor-card-head">
                  <div>
                    <h4>执行上下文</h4>
                    <p class="field-hint">当前执行和自动监测策略。</p>
                  </div>
                  <button v-if="!currentNetworkWatchExecution" type="button" class="btn ghost sm" :disabled="networkWatchIndexRefreshing" @click="refreshTestcaseMonitorIndex">
                    {{ networkWatchIndexRefreshing ? '刷新中…' : '刷新索引' }}
                  </button>
                </div>
                <div v-if="currentNetworkWatchExecution?.status === 'active'" class="monitor-active-context">
                  <div class="monitor-active-case">
                    <span class="monitor-active-case-id">{{ currentNetworkWatchExecution.caseId }}</span>
                    <strong>{{ currentNetworkWatchExecution.caseTitle }}</strong>
                  </div>
                  <div class="monitor-active-meta">
                    <span>测试用户 {{ currentNetworkWatchExecution.testerUserId || '未指定' }}</span>
                    <span>监测点 {{ currentNetworkWatchExecution.watchPoints.length }}</span>
                    <span v-if="networkWatchProbeReason">{{ networkWatchProbeReason }}</span>
                    <span v-else-if="networkWatchLastProbeReason">{{ networkWatchLastProbeReason }}</span>
                  </div>
                  <div v-if="currentNetworkWatchExecution.currentStepTitle" class="monitor-active-step">
                    <span>自动识别阶段</span>
                    <strong>S{{ currentNetworkWatchExecution.currentStepIndex || 1 }} {{ currentNetworkWatchExecution.currentStepTitle }}</strong>
                  </div>
                  <button type="button" class="btn ghost sm" :disabled="networkWatchExecutionBusy" @click="finishMonitorExecution('completed')">
                    {{ networkWatchExecutionBusy ? '处理中…' : '结束执行' }}
                  </button>
                </div>
                <div v-else class="monitor-context-form">
                  <div class="monitor-suggestion-panel">
                    <div class="monitor-suggestion-head">
                      <span>候选用例</span>
                      <button type="button" class="btn ghost sm" :disabled="networkWatchCaseSuggestionLoading" @click="refreshNetworkWatchCaseSuggestions">
                        {{ networkWatchCaseSuggestionLoading ? '识别中…' : '按最近流量识别' }}
                      </button>
                    </div>
                    <div class="monitor-auto-context-state">
                      <span :class="{ 'monitor-auto-context-state--ready': networkWatchAutoContextStatus?.decision.ready }">
                        {{ networkWatchAutoContextStatusText() }}
                      </span>
                      <small v-if="networkWatchAutoContextTopText()">{{ networkWatchAutoContextTopText() }}</small>
                    </div>
                    <p v-if="!networkWatchCaseSuggestions.length" class="field-hint">
                      最近 {{ networkWatchCaseSuggestionEventCount }} 条流量暂无候选。
                    </p>
                    <button
                      v-for="suggestion in networkWatchCaseSuggestions.slice(0, 3)"
                      :key="suggestion.id"
                      type="button"
                      class="monitor-suggestion"
                      @click="applyNetworkWatchCaseSuggestion(suggestion)"
                    >
                      <strong>{{ suggestion.caseId }} {{ suggestion.caseTitle }}</strong>
                      <span>{{ suggestion.confidence }} · {{ suggestion.score }} · {{ networkWatchSuggestionReasonText(suggestion) || '流量相似' }}</span>
                    </button>
                  </div>
                  <div class="monitor-test-picker">
                    <div class="monitor-test-picker-head">
                      <div>
                        <strong>HTML 用例</strong>
                        <span>{{ visibleMonitorReportOptions.length }} / {{ monitorReportOptions.length }}</span>
                      </div>
                      <input
                        v-model="monitorCaseSearch"
                        class="control input monitor-test-search"
                        type="search"
                        placeholder="搜索 HTML 文件 / 需求 / case"
                      />
                    </div>
                    <p v-if="!monitorReportOptions.length" class="field-hint">暂无可监控 HTML 用例，请先刷新用例监测索引。</p>
                    <p v-else-if="!visibleMonitorReportOptions.length" class="field-hint">没有匹配的 HTML 用例。</p>
                    <div v-else class="monitor-test-list">
                      <button
                        v-for="report in visibleMonitorReportOptions"
                        :key="report.fileName"
                        type="button"
                        class="monitor-test-row"
                        :class="{ 'monitor-test-row--active': selectedMonitorReportName === report.fileName }"
                        @click="selectMonitorReport(report.fileName)"
                      >
                        <span class="monitor-test-main">
                          <strong>{{ report.fileName }}</strong>
                          <small>{{ report.requirementTitle || '未识别需求' }}</small>
                        </span>
                        <span class="monitor-test-meta">
                          <span>Case {{ report.cases?.length || 0 }}</span>
                          <span>监测点 {{ report.watchPoints?.length || 0 }}</span>
                        </span>
                      </button>
                    </div>
                  </div>
                  <div class="monitor-selected-test">
                    <template v-if="selectedMonitorReport">
                      <div class="monitor-selected-test-head">
                        <span>已选 HTML</span>
                        <strong>{{ selectedMonitorReport.fileName }}</strong>
                      </div>
                      <a :href="monitorReportUrl(selectedMonitorReport.fileName)" target="_blank" rel="noreferrer" class="btn ghost sm">打开 HTML 勾选 case</a>
                      <template v-if="selectedMonitorCase && selectedMonitorCase.fileName === selectedMonitorReport.fileName">
                        <p>{{ selectedMonitorCase.id }} {{ selectedMonitorCase.title }}</p>
                        <div class="monitor-selected-test-meta">
                          <span>{{ selectedMonitorCase.priority || '优先级未标注' }}</span>
                          <span>{{ monitorCaseWatchPointSummary(selectedMonitorCase) }}</span>
                          <span>{{ monitorCaseStepPreview(selectedMonitorCase) }}</span>
                        </div>
                      </template>
                      <p v-else class="field-hint">请在这个 HTML 报告里勾选要监控的 case。</p>
                    </template>
                    <p v-else class="field-hint">请先在左侧选择一个 HTML 用例文件。</p>
                  </div>
                </div>
                <div v-if="selectedMonitorCase" class="monitor-context-summary">
                  <span>{{ selectedMonitorCase.requirementTitle || '未识别需求' }}</span>
                  <span>{{ selectedMonitorCase.priority || '优先级未标注' }}</span>
                  <span>步骤 {{ selectedMonitorCase.steps?.length || 0 }}</span>
                  <span>SQL/库表点 {{ selectedMonitorCase.watchPoints.length }}</span>
                  <span v-if="!currentNetworkWatchExecution">
                    HTML 报告 {{ testcaseMonitorIndex?.reports.length || 0 }} 份 / HTML Case {{ allMonitorCaseOptions.length }} 条
                  </span>
                </div>
              </section>
              <div v-if="!currentNetworkWatchExecution" class="monitor-launch-row">
                <input
                  v-model="networkWatchLaunchUrl"
                  class="control input"
                  type="text"
                  placeholder="输入受监控 Chrome 启动地址，例如 https://sit.example.com"
                />
                <button type="button" class="btn primary" :disabled="networkWatchLaunching" @click="launchMonitorChrome">
                  <span v-if="networkWatchLaunching" class="spinner" aria-hidden="true" />
                  {{ networkWatchLaunching ? '启动中…' : '启动受监控 Chrome' }}
                </button>
              </div>
              <div class="monitor-grid" :class="{ 'monitor-grid--active': Boolean(currentNetworkWatchExecution) }">
                <section v-if="!currentNetworkWatchExecution" class="monitor-card">
                  <div class="monitor-card-head">
                    <h4>健康状态</h4>
                    <span class="badge" :class="{ 'badge--ok': networkWatchHealth?.ok }">
                      {{ networkWatchHealth?.ok ? '服务正常' : '待检查' }}
                    </span>
                  </div>
                  <div class="monitor-item"><strong>更新时间：</strong>{{ formatReportTime(networkWatchHealth?.updatedAt || '') || '暂无' }}</div>
                  <div class="monitor-item"><strong>AI 草稿：</strong>{{ networkWatchHealth?.aiEnabled ? '已启用' : '未启用' }}</div>
                  <div class="monitor-item"><strong>飞书提单：</strong>{{ networkWatchHealth?.feishuEnabled ? '已启用' : '未启用' }}</div>
                  <div class="monitor-item"><strong>自动识别：</strong>{{ networkWatchHealthAutoText() }}</div>
                  <div class="monitor-item"><strong>测试用户池：</strong>{{ networkWatchHealthUserRangeText() }}</div>
                  <div class="monitor-item"><strong>知识沉淀：</strong>{{ networkWatchHealthKnowledgeText() }}</div>
                  <div class="monitor-item"><strong>Whistle：</strong>{{ networkWatchHealthWhistleText() }}</div>
                  <div class="monitor-item"><strong>LPaas 日志：</strong>{{ networkWatchHealthLpaasText() }}</div>
                  <pre class="monitor-pre">{{ JSON.stringify(networkWatchHealth?.proxy ?? {}, null, 2) }}</pre>
                </section>
                <section class="monitor-card monitor-card--result">
                  <div class="monitor-card-head">
                    <h4>执行用例监测结果</h4>
                    <span class="badge">{{ networkWatchEvidence?.summary.findings || 0 }}</span>
                  </div>
                  <p v-if="!currentNetworkWatchExecution" class="field-hint">勾选 HTML 用例后会自动开始监测。</p>
                  <template v-else>
                    <div class="monitor-evidence-kpis">
                      <span>流量 {{ networkWatchEvidence?.summary.events || 0 }}</span>
                      <span>候选 {{ networkWatchEvidence?.summary.candidates || 0 }}</span>
                      <span>发现 {{ networkWatchEvidence?.summary.findings || 0 }}</span>
                    </div>
                    <p class="field-hint">{{ networkWatchDatabaseDecisionText() }}</p>
                    <p v-if="!networkWatchEvidence?.findings.length" class="field-hint">正在收集 {{ currentNetworkWatchExecution.caseId }} 的执行证据，当前没有发现异常。</p>
                    <article v-for="finding in networkWatchEvidence?.findings.slice(0, 6) || []" :key="finding.id" class="monitor-entry">
                      <div class="monitor-entry-title">{{ finding.title }}</div>
                      <div class="monitor-entry-meta">
                        <span>{{ finding.severity }}</span>
                        <span>{{ finding.source }}</span>
                        <span v-if="finding.stepTitle">S{{ finding.stepIndex }} {{ finding.stepTitle }}</span>
                        <span>{{ formatReportTime(finding.updatedAt) }}</span>
                      </div>
                      <p class="monitor-entry-text">{{ finding.summary || '暂无摘要' }}</p>
                    </article>
                    <div class="monitor-investigation">
                      <div class="monitor-investigation-head">
                        <div>
                          <strong>问题反馈与诊断</strong>
                          <p>反馈当前用例的问题后，自动汇总抓包、监测发现和需要时的数据库核验，再检索代码分析。</p>
                        </div>
                        <button
                          type="button"
                          class="btn primary sm"
                          :disabled="networkWatchFeedbackBusy || !networkWatchFeedback.trim()"
                          @click="analyzeMonitorIssue"
                        >
                          {{ networkWatchFeedbackBusy ? '分析中…' : '分析问题' }}
                        </button>
                      </div>
                      <textarea
                        v-model="networkWatchFeedback"
                        class="control textarea monitor-investigation-input"
                        rows="3"
                        placeholder="描述本次执行看到的问题，例如页面提示、操作结果与预期的差异。"
                      />
                      <div v-if="networkWatchFeedbackAnalysis" class="monitor-investigation-result">
                        <div class="monitor-investigation-result-head">
                          <strong>诊断结果</strong>
                          <span>流量 {{ networkWatchFeedbackAnalysis.evidenceSummary.events || 0 }} · 发现 {{ networkWatchFeedbackAnalysis.evidenceSummary.findings || 0 }}</span>
                        </div>
                        <pre>{{ networkWatchFeedbackAnalysis.analysis }}</pre>
                      </div>
                    </div>
                  </template>
                </section>
                <section class="monitor-card monitor-card--evidence">
                  <div class="monitor-card-head">
                    <h4>本用例流量证据</h4>
                    <span class="badge">{{ networkWatchEvidence?.summary.events || 0 }}</span>
                  </div>
                  <p v-if="!networkWatchEvidence" class="field-hint">开始执行监测后自动汇总流量、候选事故和 DB 发现。</p>
                  <template v-else>
                    <div class="monitor-evidence-kpis">
                      <span>事件 {{ networkWatchEvidence.summary.events }}</span>
                      <span>候选 {{ networkWatchEvidence.summary.candidates }}</span>
                      <span>发现 {{ networkWatchEvidence.summary.findings }}</span>
                      <span>高危 {{ networkWatchEvidence.summary.highFindings }}</span>
                    </div>
                    <article v-for="event in networkWatchEvidence.events.slice(0, 4)" :key="event.id" class="monitor-entry">
                      <div class="monitor-entry-title">
                        {{ String(event.request.method || 'REQ') }} {{ String(event.request.path || '/') }}
                      </div>
                      <div class="monitor-entry-meta">
                        <span>{{ event.source }}</span>
                        <span>{{ String(event.response.status || event.response.errorType || 'ok') }}</span>
                        <span v-if="event.context.stepTitle">S{{ String(event.context.stepIndex || '') }} {{ String(event.context.stepTitle) }}</span>
                        <span v-if="event.context.stepAutoMatched">自动匹配 {{ String((event.context.stepAutoMatched as any).score || '') }}</span>
                        <span v-if="event.context.noiseReason">已抑制：{{ String(event.context.noiseReason) }}</span>
                        <span>{{ formatReportTime(event.timestamps.endedAt) }}</span>
                      </div>
                    </article>
                  </template>
                </section>
                <section v-if="!currentNetworkWatchExecution" class="monitor-card">
                  <div class="monitor-card-head">
                    <h4>Candidates</h4>
                    <span class="badge">{{ networkWatchCandidates.length }}</span>
                  </div>
                  <p v-if="!networkWatchCandidates.length" class="field-hint">当前没有规则命中的候选事故。</p>
                  <article v-for="candidate in networkWatchCandidates" :key="candidate.id" class="monitor-entry">
                    <div class="monitor-entry-title">{{ candidate.fingerprint }}</div>
                    <div class="monitor-entry-meta">
	                      <span>{{ candidate.severity }}</span>
	                      <span>{{ formatReportTime(candidate.lastSeenAt) }}</span>
	                      <span v-if="candidate.caseId">{{ candidate.caseId }}</span>
	                      <span v-if="candidate.stepTitle">S{{ candidate.stepIndex }} {{ candidate.stepTitle }}</span>
                    </div>
                    <pre class="monitor-pre">{{ candidate.triggerRuleIds.join(', ') || '无规则标识' }}</pre>
                  </article>
                </section>
                <section v-if="!currentNetworkWatchExecution" class="monitor-card">
                  <div class="monitor-card-head">
                    <h4>Drafts</h4>
                    <span class="badge">{{ networkWatchDrafts.length }}</span>
                  </div>
                  <p v-if="!networkWatchDrafts.length" class="field-hint">当前没有待确认草稿。</p>
                  <article v-for="draft in networkWatchDrafts" :key="draft.id" class="monitor-entry">
                    <div class="monitor-entry-title">{{ draft.title || draft.id }}</div>
                    <div class="monitor-entry-meta">
                      <span>{{ draft.status }}</span>
                      <span>{{ (draft.suggestedLabels || []).join(' / ') || '无标签' }}</span>
                    </div>
                    <p class="monitor-entry-text">{{ draft.summary || '暂无摘要' }}</p>
                    <pre class="monitor-pre">{{ draft.evidenceSummary || draft.reproSteps || '暂无证据摘要' }}</pre>
                    <div class="monitor-actions">
                      <button
                        type="button"
                        class="btn ghost sm"
                        :disabled="networkWatchDraftBusy(draft.id, 'confirm') || networkWatchDraftBusy(draft.id, 'submit')"
                        @click="confirmMonitorDraft(draft.id)"
                      >
                        {{ networkWatchDraftBusy(draft.id, 'confirm') ? '确认中…' : '确认草稿' }}
                      </button>
                      <button
                        type="button"
                        class="btn primary sm"
                        :disabled="networkWatchDraftBusy(draft.id, 'confirm') || networkWatchDraftBusy(draft.id, 'submit')"
                        @click="submitMonitorDraft(draft.id)"
                      >
                        {{ networkWatchDraftBusy(draft.id, 'submit') ? '提交中…' : '提交飞书' }}
                      </button>
                    </div>
                  </article>
                </section>
                <section v-if="!currentNetworkWatchExecution" class="monitor-card">
                  <div class="monitor-card-head">
                    <h4>Submitted</h4>
                    <span class="badge">{{ networkWatchSubmitted.length }}</span>
                  </div>
                  <p v-if="!networkWatchSubmitted.length" class="field-hint">当前没有已提交记录。</p>
                  <article v-for="submission in networkWatchSubmitted" :key="submission.id" class="monitor-entry">
                    <div class="monitor-entry-title">{{ submission.provider }}</div>
                    <div class="monitor-entry-meta">
                      <span>Draft {{ submission.draftId }}</span>
                      <span>{{ formatReportTime(submission.createdAt) }}</span>
                    </div>
                    <pre class="monitor-pre">{{ JSON.stringify(submission.payload, null, 2) }}</pre>
                  </article>
                </section>
              </div>
            </div>
            <template v-else>
            <div v-if="testCaseTab === 'upload'" class="testcase-report-panel agile-upload-panel">
              <div class="testcase-report-head">
                <div>
                  <h3>Agile 测试用例上传</h3>
                  <p>从本机对接目录读取测试用例文件，选中后上传到 Agile。目录：{{ agileUploadDir }}</p>
                </div>
                <button type="button" class="btn ghost sm" :disabled="agileUploadFilesLoading" @click="loadAgileCaseUploadFiles">
                  {{ agileUploadFilesLoading ? '刷新中…' : '刷新' }}
                </button>
              </div>
              <div class="testcase-report-overview testcase-report-overview--cases">
                <article class="testcase-overview-card">
                  <span class="testcase-overview-label">当前选中</span>
                  <strong class="testcase-overview-value testcase-overview-value--sm">
                    {{ selectedAgileUploadFileName || '未选择' }}
                  </strong>
                  <span class="testcase-overview-sub">
                    {{ selectedAgileUploadFile ? '可上传到 Agile' : '请先选一份测试用例文件' }}
                  </span>
                </article>
                <article class="testcase-overview-card">
                  <span class="testcase-overview-label">目录文件</span>
                  <strong class="testcase-overview-value testcase-overview-value--sm">
                    {{ agileUploadFiles.length }} 个
                  </strong>
                  <span class="testcase-overview-sub">合计 {{ formatAttachSize(totalAgileUploadFileSize) }}</span>
                </article>
              </div>
              <p v-if="agileUploadError" class="alert testcase-report-error">{{ agileUploadError }}</p>
              <p v-else-if="agileUploadFilesLoading" class="field-hint">正在读取 agile-case-upload 对接目录…</p>
              <p v-else-if="!agileUploadFiles.length" class="field-hint">目录下暂无可上传的测试用例文件。</p>
              <p v-if="agileUploadResult" class="notice agile-upload-success">
                上传成功：{{ agileUploadResult.caseInfo?.title || agileUploadResult.filename }}，
                caseId {{ agileUploadResult.caseId }}。
                <span v-if="agileUploadResult.testTasks?.length">
                  已创建测试任务：
                  {{ agileUploadResult.testTasks.map((task) => `${task.title} #${task.recordId}`).join('、') }}。
                </span>
                <a
                  class="agile-open-link"
                  :href="agileCaseDetailUrl(agileUploadResult.caseId)"
                  target="_blank"
                  rel="noreferrer"
                >
                  打开 Agile 用例
                </a>
              </p>
              <template v-if="agileUploadFiles.length">
                <div class="testcase-report-list-head">
                  <div>
                    <h4>对接目录文件</h4>
                    <p>按修改时间倒序排列；单击卡片选中，双击卡片直接上传。</p>
                  </div>
                </div>
                <div class="testcase-report-list">
                  <article
                    v-for="file in agileUploadFiles"
                    :key="file.path"
                    class="testcase-report-item testcase-case-item"
                    :class="{ 'testcase-case-item--selected': selectedAgileUploadFileName === file.name }"
                    role="radio"
                    :aria-checked="selectedAgileUploadFileName === file.name"
                    tabindex="0"
                    @click="selectAgileUploadFile(file)"
                    @dblclick.prevent="uploadSelectedAgileFile(file)"
                    @keydown.enter.prevent="selectAgileUploadFile(file)"
                    @keydown.space.prevent="selectAgileUploadFile(file)"
                  >
                    <div class="testcase-case-select" :title="file.path">
                      <span class="testcase-case-radio" aria-hidden="true" />
                      <span class="testcase-report-icon testcase-report-icon--md">{{ file.type || 'FILE' }}</span>
                      <span class="testcase-report-name">{{ file.name }}</span>
                    </div>
                    <div class="testcase-report-meta">
                      <span>{{ formatReportTime(file.mtime) }}</span>
                      <span>{{ formatAttachSize(file.size) }}</span>
                    </div>
                  </article>
                </div>
              </template>
            </div>
            <template v-else>
            <div v-if="testCaseTab === 'tools'" class="utility-panel">
              <div class="utility-head">
                <div>
                  <h3>小工具</h3>
                  <p>用户分群校验、时间戳转换、常用 ID 互查。城市映射收录 {{ CITY_ID_MAPPINGS.length }} 个城市，商户映射收录 {{ MERCHANT_ID_MAPPINGS.length }} 条记录。</p>
                </div>
              </div>
              <section class="user-group-tool-section">
                <div class="user-group-tool-head">
                  <div>
                    <span class="user-group-tool-kicker">Audience Check</span>
                    <h4>用户分群校验</h4>
                    <p>同步校验 SIT 与 UAT 的实时分群结果。</p>
                  </div>
                  <div class="user-group-environment-badges" aria-label="校验环境">
                    <span class="user-group-environment-badge user-group-environment-badge--sit">SIT</span>
                    <span class="user-group-environment-link" aria-hidden="true" />
                    <span class="user-group-environment-badge user-group-environment-badge--uat">UAT</span>
                  </div>
                </div>

                <form class="user-group-query" @submit.prevent="runUserGroupValidation">
                  <label class="field user-group-query-field">
                    <span class="label">用户 ID</span>
                    <input
                      v-model="userGroupUserId"
                      class="control user-group-query-input"
                      type="text"
                      inputmode="numeric"
                      autocomplete="off"
                      placeholder="例如：211136063"
                      :disabled="userGroupLoading"
                    />
                  </label>
                  <button class="user-group-submit" type="submit" :disabled="userGroupLoading">
                    <span v-if="userGroupLoading" class="spinner" aria-hidden="true" />
                    {{ userGroupLoading ? '校验中' : '开始校验' }}
                  </button>
                </form>

                <p v-if="userGroupError" class="user-group-error" role="alert">{{ userGroupError }}</p>

                <div v-if="userGroupLoading" class="user-group-loading" aria-live="polite">
                  <div class="user-group-loading-copy">
                    <strong>正在校验两套环境</strong>
                    <span>读取分群目录并分批核对实时命中结果…</span>
                  </div>
                  <div class="user-group-loading-track"><span /></div>
                </div>

                <template v-else-if="userGroupResult">
                  <div class="user-group-summary">
                    <div class="user-group-summary-identity">
                      <span>本次用户</span>
                      <strong>{{ userGroupResult.userId }}</strong>
                      <small>{{ formatUserGroupCheckedAt(userGroupResult.checkedAt) }} · {{ userGroupResult.elapsedMs }} ms</small>
                    </div>
                    <div v-if="userGroupComparison" class="user-group-comparison" aria-label="环境差异汇总">
                      <div>
                        <span>共同命中</span>
                        <strong>{{ userGroupComparison.common }}</strong>
                      </div>
                      <div>
                        <span>仅 SIT</span>
                        <strong>{{ userGroupComparison.sitOnly }}</strong>
                      </div>
                      <div>
                        <span>仅 UAT</span>
                        <strong>{{ userGroupComparison.uatOnly }}</strong>
                      </div>
                    </div>
                    <label class="user-group-result-filter">
                      <span>筛选结果</span>
                      <input v-model="userGroupResultSearch" type="search" placeholder="分群 ID 或名称" />
                    </label>
                  </div>

                  <div class="user-group-environment-grid">
                    <section
                      v-for="environment in userGroupResult.environments"
                      :key="environment.environment"
                      class="user-group-environment-result"
                      :class="`user-group-environment-result--${environment.environment}`"
                    >
                      <header class="user-group-environment-head">
                        <div>
                          <span>{{ userGroupEnvironmentLabel(environment.environment) }}</span>
                          <strong>{{ environment.matchedCount }} 个命中分群</strong>
                        </div>
                        <div class="user-group-environment-meta">
                          <span>{{ environment.checkedCount }}/{{ environment.catalogCount }} 已校验</span>
                          <span>{{ environment.elapsedMs }} ms</span>
                        </div>
                      </header>

                      <p v-if="environment.status === 'error'" class="user-group-environment-error">
                        {{ environment.error || '当前环境校验失败' }}
                      </p>
                      <p v-else-if="environment.failedCount" class="user-group-environment-warning">
                        {{ environment.failedCount }} 个失效分群无法校验，其余结果不受影响。
                      </p>

                      <div v-if="environment.status !== 'error'" class="user-group-match-list">
                        <article
                          v-for="group in filteredUserGroupMatches(environment)"
                          :key="`${environment.environment}-${group.id}`"
                          class="user-group-match-row"
                        >
                          <span class="user-group-match-id">#{{ group.id }}</span>
                          <div class="user-group-match-copy">
                            <strong>{{ group.name }}</strong>
                            <p v-if="group.description">{{ group.description }}</p>
                          </div>
                          <span class="user-group-match-type" :class="{ 'user-group-match-type--realtime': group.realtimeFlag === 1 }">
                            {{ group.realtimeFlag === 1 ? '实时' : '离线' }}
                          </span>
                        </article>
                        <div v-if="!filteredUserGroupMatches(environment).length" class="user-group-match-empty">
                          {{ environment.matchedCount ? '没有符合当前筛选的分群' : '该用户未命中任何可用分群' }}
                        </div>
                      </div>
                    </section>
                  </div>
                </template>

                <div v-else class="user-group-empty">
                  <span class="user-group-empty-mark">ID</span>
                  <div>
                    <strong>等待校验</strong>
                    <p>SIT 与 UAT 结果会并排显示。</p>
                  </div>
                </div>
              </section>
              <section class="timestamp-tool-section" @mouseup="copySelectedTimestampSelection" @keyup="copySelectedTimestampSelection">
                <div class="lookup-tool-section-head timestamp-tool-head">
                  <div>
                    <h4>时间戳转换</h4>
                    <p>支持秒级与毫秒级时间戳，按本机时区显示本地时间。</p>
                  </div>
                  <button type="button" class="timestamp-mini-btn" @click="applyCurrentTimeToPicker">
                    使用当前时间
                  </button>
                </div>

                <div class="timestamp-hero-card">
                  <div class="timestamp-live">
                    <span class="timestamp-kicker">当前时间</span>
                    <strong>{{ currentTimestampReadable }}</strong>
                    <small>实时刷新，Asia/Shanghai 本机时区</small>
                  </div>
                  <div class="timestamp-live-values">
                    <div class="timestamp-value-tile">
                      <span>秒</span>
                      <button type="button" title="点击复制秒级时间戳" @click="copyTimestampValue(currentTimestampSeconds, '秒级时间戳')">
                        {{ currentTimestampSeconds }}
                      </button>
                    </div>
                    <div class="timestamp-value-tile timestamp-value-tile--wide">
                      <span>毫秒</span>
                      <button type="button" title="点击复制毫秒级时间戳" @click="copyTimestampValue(currentTimestampMilliseconds, '毫秒级时间戳')">
                        {{ currentTimestampMilliseconds }}
                      </button>
                    </div>
                  </div>
                </div>
                <p v-if="toolCopyNotice" class="timestamp-copy-notice" aria-live="polite">{{ toolCopyNotice }}</p>

                <div class="timestamp-tool-grid">
                  <section class="timestamp-tool-card">
                    <div class="timestamp-card-title">
                      <span>选择时间生成时间戳</span>
                      <small>{{ pickedTimestampReadable }}</small>
                    </div>
                    <div class="timestamp-picker-shell">
                      <span class="label">选择时间</span>
                      <button
                        type="button"
                        class="timestamp-picker-trigger"
                        :class="{ 'timestamp-picker-trigger--open': timestampPickerOpen }"
                        @click="timestampPickerOpen = !timestampPickerOpen"
                      >
                        <span class="timestamp-trigger-main">{{ timestampPickedDisplay }}</span>
                        <span class="timestamp-trigger-sub">
                          <button
                            type="button"
                            class="timestamp-chip-copy"
                            title="点击复制秒级时间戳"
                            @click.stop="copyTimestampValue(pickedTimestampSeconds, '秒级时间戳')"
                          >
                            秒 {{ pickedTimestampSeconds }}
                          </button>
                          <button
                            type="button"
                            class="timestamp-chip-copy"
                            title="点击复制毫秒级时间戳"
                            @click.stop="copyTimestampValue(pickedTimestampMilliseconds, '毫秒级时间戳')"
                          >
                            毫秒 {{ pickedTimestampMilliseconds }}
                          </button>
                        </span>
                      </button>
                      <div v-if="timestampPickerOpen" class="timestamp-picker-popover">
                        <div class="timestamp-picker-layout">
                          <div class="timestamp-calendar-panel">
                            <div class="timestamp-calendar-head">
                              <button type="button" class="timestamp-calendar-nav" @click="shiftTimestampCalendarMonth(-1)">
                                上月
                              </button>
                              <strong>{{ timestampCalendarMonthLabel }}</strong>
                              <button type="button" class="timestamp-calendar-nav" @click="shiftTimestampCalendarMonth(1)">
                                下月
                              </button>
                            </div>
                            <div class="timestamp-weekdays" aria-hidden="true">
                              <span>日</span>
                              <span>一</span>
                              <span>二</span>
                              <span>三</span>
                              <span>四</span>
                              <span>五</span>
                              <span>六</span>
                            </div>
                            <div class="timestamp-calendar-grid">
                              <button
                                v-for="day in timestampCalendarDays"
                                :key="day.key"
                                type="button"
                                class="timestamp-day"
                                :class="{
                                  'timestamp-day--outside': day.outside,
                                  'timestamp-day--today': day.today,
                                  'timestamp-day--selected': day.selected
                                }"
                                @click="pickTimestampCalendarDate(day.date)"
                              >
                                {{ day.day }}
                              </button>
                            </div>
                          </div>

                          <div class="timestamp-time-panel">
                            <div class="timestamp-time-preview">
                              <span class="timestamp-kicker">已选时间</span>
                              <strong>{{ timestampPickedDisplay }}</strong>
                            </div>
                            <div class="timestamp-time-row">
                              <label>
                                <span>时</span>
                                <input
                                  :value="timestampPickedHour"
                                  type="number"
                                  min="0"
                                  max="23"
                                  inputmode="numeric"
                                  @input="setTimestampTimePart('hour', $event)"
                                />
                              </label>
                              <label>
                                <span>分</span>
                                <input
                                  :value="timestampPickedMinute"
                                  type="number"
                                  min="0"
                                  max="59"
                                  inputmode="numeric"
                                  @input="setTimestampTimePart('minute', $event)"
                                />
                              </label>
                              <label>
                                <span>秒</span>
                                <input
                                  :value="timestampPickedSecond"
                                  type="number"
                                  min="0"
                                  max="59"
                                  inputmode="numeric"
                                  @input="setTimestampTimePart('second', $event)"
                                />
                              </label>
                            </div>
                            <div class="timestamp-picker-stamps">
                              <button type="button" title="点击复制秒级时间戳" @click="copyTimestampValue(pickedTimestampSeconds, '秒级时间戳')">
                                <span>秒</span>
                                <strong>{{ pickedTimestampSeconds }}</strong>
                              </button>
                              <button type="button" title="点击复制毫秒级时间戳" @click="copyTimestampValue(pickedTimestampMilliseconds, '毫秒级时间戳')">
                                <span>毫秒</span>
                                <strong>{{ pickedTimestampMilliseconds }}</strong>
                              </button>
                            </div>
                          </div>
                        </div>
                        <div class="timestamp-picker-actions">
                          <button type="button" @click="applyCurrentTimeToPicker">今天此刻</button>
                          <button type="button" @click="timestampPickerOpen = false">完成</button>
                        </div>
                      </div>
                    </div>
                    <div class="timestamp-result-grid timestamp-live-values">
                      <div class="timestamp-value-tile">
                        <span>秒</span>
                        <button
                          type="button"
                          title="点击复制秒级时间戳"
                          :disabled="pickedTimestampMs == null"
                          @click="copyTimestampValue(pickedTimestampSeconds, '秒级时间戳')"
                        >
                          {{ pickedTimestampSeconds }}
                        </button>
                      </div>
                      <div class="timestamp-value-tile timestamp-value-tile--wide">
                        <span>毫秒</span>
                        <button
                          type="button"
                          title="点击复制毫秒级时间戳"
                          :disabled="pickedTimestampMs == null"
                          @click="copyTimestampValue(pickedTimestampMilliseconds, '毫秒级时间戳')"
                        >
                          {{ pickedTimestampMilliseconds }}
                        </button>
                      </div>
                    </div>
                  </section>

                  <section class="timestamp-tool-card timestamp-tool-card--convert">
                    <div class="timestamp-card-title">
                      <span>时间戳转时间</span>
                      <small>自动识别：10 位按秒，13 位按毫秒</small>
                    </div>
                    <div class="timestamp-convert-row">
                      <label class="field timestamp-field">
                        <span class="label">输入时间戳</span>
                        <input
                          v-model="timestampInput"
                          class="control timestamp-input"
                          type="text"
                          inputmode="numeric"
                          placeholder="例如：1716789765 或 1716789765123"
                          autocomplete="off"
                        />
                      </label>
                      <label class="field timestamp-unit-field">
                        <span class="label">格式</span>
                        <select v-model="timestampInputUnit" class="control">
                          <option value="auto">自动</option>
                          <option value="seconds">秒</option>
                          <option value="milliseconds">毫秒</option>
                        </select>
                      </label>
                    </div>
                    <div class="timestamp-convert-result" aria-live="polite">
                      <template v-if="!timestampConvertResult">
                        <span class="timestamp-kicker">转换结果</span>
                        <strong class="lookup-tool-empty">等待输入</strong>
                      </template>
                      <template v-else-if="timestampConvertResult.kind === 'hit'">
                        <span class="timestamp-kicker">
                          {{ timestampConvertResult.unit === 'seconds' ? '按秒解析' : '按毫秒解析' }}
                        </span>
                        <strong>{{ timestampConvertResult.local }}</strong>
                        <div class="timestamp-convert-meta">
                          <button type="button" title="点击复制秒级时间戳" @click="copyTimestampValue(timestampConvertResult.seconds, '秒级时间戳')">
                            秒 {{ timestampConvertResult.seconds }}
                          </button>
                          <button type="button" title="点击复制毫秒级时间戳" @click="copyTimestampValue(timestampConvertResult.milliseconds, '毫秒级时间戳')">
                            毫秒 {{ timestampConvertResult.milliseconds }}
                          </button>
                          <button type="button" title="点击复制 ISO 时间" @click="copyTimestampValue(timestampConvertResult.iso, 'ISO 时间')">
                            ISO {{ timestampConvertResult.iso }}
                          </button>
                        </div>
                      </template>
                      <strong v-else class="lookup-tool-empty">{{ timestampConvertResult.message }}</strong>
                    </div>
                  </section>
                </div>
              </section>
              <section class="lookup-tool-section">
                <div class="lookup-tool-section-head">
                  <h4>城市 ID 互查</h4>
                </div>
                <div class="lookup-tool-grid">
                  <section class="lookup-tool-card">
                    <label class="field lookup-tool-field">
                      <span class="label">输入城市名</span>
                      <input
                        v-model="cityNameQuery"
                        class="control"
                        type="text"
                        placeholder="例如：北京市 / 北京 / 深圳市"
                        autocomplete="off"
                      />
                    </label>
                    <div class="lookup-tool-result" aria-live="polite">
                      <span class="lookup-tool-result-label">城市 ID</span>
                      <template v-if="!cityByNameResult">
                        <strong class="lookup-tool-empty">等待输入</strong>
                      </template>
                      <template v-else-if="cityByNameResult.kind === 'hit'">
                        <strong>{{ cityByNameResult.cities[0].cityId }}</strong>
                        <span>{{ cityByNameResult.cities[0].cityName }}</span>
                      </template>
                      <template v-else-if="cityByNameResult.kind === 'fuzzy'">
                        <div class="lookup-tool-chips">
                          <span v-for="city in cityByNameResult.cities" :key="city.cityId" class="lookup-tool-chip">
                            {{ formatCityResultName(city) }}
                          </span>
                        </div>
                      </template>
                      <strong v-else class="lookup-tool-empty">未匹配到城市</strong>
                    </div>
                  </section>

                  <section class="lookup-tool-card">
                    <label class="field lookup-tool-field">
                      <span class="label">输入城市 ID</span>
                      <input
                        v-model="cityIdQuery"
                        class="control"
                        type="text"
                        inputmode="numeric"
                        placeholder="例如：28558"
                        autocomplete="off"
                      />
                    </label>
                    <div class="lookup-tool-result" aria-live="polite">
                      <span class="lookup-tool-result-label">城市</span>
                      <template v-if="!cityByIdResult">
                        <strong class="lookup-tool-empty">等待输入</strong>
                      </template>
                      <template v-else-if="cityByIdResult.kind === 'hit'">
                        <strong>{{ cityByIdResult.city.cityName }}</strong>
                        <span>ID {{ cityByIdResult.city.cityId }}</span>
                      </template>
                      <strong v-else-if="cityByIdResult.kind === 'invalid'" class="lookup-tool-empty">请输入数字 ID</strong>
                      <strong v-else class="lookup-tool-empty">未匹配到城市</strong>
                    </div>
                  </section>
                </div>
                <div class="lookup-tool-preview">
                  <span class="lookup-tool-preview-label">示例</span>
                  <span v-for="merchant in merchantToolPreview" :key="`${merchant.merchantId}-${merchant.merchantName}`" class="lookup-tool-preview-item">
                    {{ merchant.merchantName }} {{ merchant.merchantId }}
                  </span>
                </div>
              </section>
            </div>
            <template v-else>
            <div v-if="testCaseTab === 'recording'" class="testcase-report-panel script-recording-panel">
              <div class="testcase-report-head script-recording-head">
                <div>
                  <span class="script-recording-eyebrow">MeterSphere Automation</span>
                  <h3>脚本录制</h3>
                  <p>按 metersphere-automation skill 采集接口链路，生成 MeterSphere 接口定义和自动化场景。</p>
                </div>
                <span class="script-recording-pill">API 优先</span>
              </div>
              <div class="script-recording-grid">
                <article class="script-recording-card">
                  <span class="script-recording-kicker">输入源</span>
                  <div class="script-source-row">
                    <span>Whistle 实时抓包</span>
                    <span>HAR 文件</span>
                    <span>ADB/logcat</span>
                    <span>Charles 当前会话</span>
                  </div>
                  <p>已指定输入源时直接执行；未指定时先询问业务链路输入源，默认推荐 Whistle 实时抓包。</p>
                </article>
                <article class="script-recording-card script-recording-card--flow">
                  <span class="script-recording-kicker">处理流程</span>
                  <ol class="script-recording-steps">
                    <li>启动或读取录制来源</li>
                    <li>提取 /com... 主链路</li>
                    <li>上传并回读 MeterSphere 场景</li>
                  </ol>
                </article>
              </div>
              <p class="field-hint script-recording-hint">
                可在下方补充业务场景、关注 host、目标环境或已有链路；不要粘贴账号密码、token、cookie、sessionId、csrfToken。
              </p>
            </div>
            <div v-if="testCaseTab === 'defect'" class="testcase-report-panel defect-submit-panel">
              <div class="testcase-report-head defect-submit-head">
                <div>
                  <span class="defect-submit-eyebrow">Feishu Project</span>
                  <h3>{{ defectWorkspaceMode === 'submit' ? '飞书缺陷提交' : '缺陷线索查询' }}</h3>
                  <p>{{ defectWorkspaceMode === 'submit' ? '复用前次用例执行的缺陷映射；只在缺字段时提示补充。' : '默认只查询历史缺陷、风险模式和证据缺口，不创建飞书缺陷。' }}</p>
                </div>
                <div class="knowledge-mode-toggle defect-mode-toggle" role="tablist" aria-label="缺陷模式动作">
                  <button
                    type="button"
                    :class="{ active: defectWorkspaceMode === 'query' }"
                    :aria-selected="defectWorkspaceMode === 'query'"
                    @click="defectWorkspaceMode = 'query'"
                  >
                    查缺陷
                  </button>
                  <button
                    type="button"
                    :class="{ active: defectWorkspaceMode === 'submit' }"
                    :aria-selected="defectWorkspaceMode === 'submit'"
                    @click="defectWorkspaceMode = 'submit'"
                  >
                    提交缺陷
                  </button>
                </div>
              </div>
              <div class="form-context-fields branch-context-fields branch-context-fields--defect" :class="{ 'form-context-fields--muted': !bindAppContext }">
                <BranchMemoryInput
                  v-model="backendBranch"
                  label="后端分支名 / 应用名"
                  placeholder="feature/backend-branch 或 lefit-cms，可留空"
                  :options="backendBranchRequirementOptions"
                  @commit="rememberCurrentBranchContext()"
                  @select="selectBranchMemoryOption('backend', $event)"
                />

                <BranchMemoryInput
                  v-model="frontendBranch"
                  label="前端分支名 / 应用名"
                  placeholder="feature/frontend-branch、origin/feature/... 或 leoao-mobile，可留空"
                  :options="frontendBranchRequirementOptions"
                  @commit="rememberCurrentBranchContext()"
                  @select="selectBranchMemoryOption('frontend', $event)"
                />
              </div>
              <div class="defect-requirement-match-line" :class="{ 'defect-requirement-match-line--warn': branchRequirementError || (branchScanReady && !branchRequirementLoading && !branchMatchedRequirement) }">
                <span class="defect-requirement-match-label">关联需求/线索</span>
                <strong :title="defectRequirementMatchText">{{ defectRequirementMatchText }}</strong>
                <button
                  type="button"
                  class="btn ghost sm defect-requirement-save"
                  :disabled="branchRequirementSaveDisabled"
                  @click="saveCurrentBranchRequirementMapping"
                >
                  {{ branchRequirementMappingSaving ? '保存中' : '保存映射' }}
                </button>
              </div>
              <p v-if="branchRequirementMappingsLoading" class="field-hint">正在加载历史需求分支映射…</p>
              <p v-else-if="branchRequirementMappingsError" class="field-hint warn">{{ branchRequirementMappingsError }}</p>
              <p v-else-if="branchRequirementMappingNotice" class="field-hint">{{ branchRequirementMappingNotice }}</p>
              <div class="defect-guide-grid" aria-label="飞书缺陷提交流程">
                <article class="defect-guide-card defect-guide-card--flow">
                  <span class="defect-guide-kicker">{{ defectWorkspaceMode === 'submit' ? '提交流程' : '查询流程' }}</span>
                  <ol class="defect-step-list">
                    <li>
                      <span class="defect-step-index">1</span>
                      <p>{{ defectWorkspaceMode === 'submit' ? '描述缺陷现象，补充真实操作账号、环境、时间、traceId 或截图。' : '输入缺陷关键词、现象、模块、需求名、traceId 或历史问题描述。' }}</p>
                    </li>
                    <li>
                      <span class="defect-step-index">2</span>
                      <p>{{ defectWorkspaceMode === 'submit' ? '系统复用报告页逻辑，自动整理标题、描述、证据、复现步骤和定级。' : '系统只整理可能相关的历史缺陷、风险模式、检索关键词和证据缺口。' }}</p>
                    </li>
                    <li>
                      <span class="defect-step-index">3</span>
                      <p>{{ defectWorkspaceMode === 'submit' ? '携带匹配需求和分支上下文；关联需求、经办人仍缺失时提示补字段。' : '需要创建缺陷时，再切到“提交缺陷”并确认经办人、关联需求和证据。' }}</p>
                    </li>
                  </ol>
                </article>
                <article class="defect-guide-card defect-guide-card--note">
                  <span class="defect-guide-kicker">{{ defectWorkspaceMode === 'submit' ? '你只需提供' : '查询建议提供' }}</span>
                  <div class="defect-note-body">
                    <div class="defect-chip-row">
                      <span>{{ defectWorkspaceMode === 'submit' ? '现象描述' : '缺陷关键词' }}</span>
                      <span>{{ defectWorkspaceMode === 'submit' ? '操作用户' : '模块/需求' }}</span>
                      <span>环境/时间</span>
                      <span>截图/traceId</span>
                    </div>
                    <p>{{ defectWorkspaceMode === 'submit' ? '定级、负责人、关联需求、证据摘要、复现步骤和修复建议会按测试报告同一套逻辑自动补齐。' : '查询模式不会提交飞书缺陷，只给出相似问题、风险边界和下一步排查建议。' }}</p>
                  </div>
                </article>
              </div>
            </div>
            <div v-if="testCaseTab === 'knowledge'" class="testcase-report-panel knowledge-workspace-panel">
              <div class="knowledge-workspace-head">
                <div>
                  <span class="knowledge-ingest-eyebrow">Obsidian KB</span>
                  <h3>知识库模式</h3>
                  <p>同一个入口里完成知识查询复用和增量沉淀。</p>
                </div>
                <div class="knowledge-mode-toggle" role="tablist" aria-label="知识库模式动作">
                  <button
                    type="button"
                    :class="{ active: knowledgeWorkspaceMode === 'reuse' }"
                    :aria-selected="knowledgeWorkspaceMode === 'reuse'"
                    @click="knowledgeWorkspaceMode = 'reuse'"
                  >
                    查知识
                  </button>
                  <button
                    type="button"
                    :class="{ active: knowledgeWorkspaceMode === 'ingest' }"
                    :aria-selected="knowledgeWorkspaceMode === 'ingest'"
                    @click="knowledgeWorkspaceMode = 'ingest'"
                  >
                    沉淀知识
                  </button>
                </div>
              </div>
              <div v-if="knowledgeWorkspaceMode === 'reuse'" class="knowledge-reuse-panel">
                <div class="knowledge-ingest-grid">
                  <article class="knowledge-ingest-card">
                    <span class="knowledge-ingest-kicker">查询复用</span>
                    <p>输入问题后优先匹配本地 Obsidian 知识库；命中时直接返回资料、链接或 SQL，不调用 Agent。</p>
                  </article>
                  <article class="knowledge-ingest-card">
                    <span class="knowledge-ingest-kicker">未命中处理</span>
                    <p>知识库未命中时才进入 Agent 分析；要保存新结论时切到“沉淀知识”。</p>
                  </article>
                </div>
              </div>
              <template v-else>
              <div class="knowledge-ingest-grid">
                <article class="knowledge-ingest-card">
                  <span class="knowledge-ingest-kicker">自动归属</span>
                  <div class="knowledge-ingest-chip-row">
                    <span>SQL 查询</span>
                    <span>线上缺陷</span>
                    <span>测试边界</span>
                    <span>配置地址</span>
                    <span>排查链路</span>
                    <span>别名</span>
                  </div>
                </article>
                <article class="knowledge-ingest-card">
                  <span class="knowledge-ingest-kicker">写入策略</span>
                  <p>高置信度追加到已有笔记；中等置信度先确认；低置信度进入待归档收件箱。</p>
                </article>
              </div>
              <section v-if="knowledgeIngestPreview" class="knowledge-ingest-preview" aria-label="知识增量归属预览">
                <div class="knowledge-ingest-preview-head">
                  <div>
                    <span class="knowledge-ingest-kicker">归属预览</span>
                    <h4>{{ knowledgeIngestPreview.title || '知识增量' }}</h4>
                  </div>
                  <span class="knowledge-ingest-confidence" :class="{ 'knowledge-ingest-confidence--low': (knowledgeIngestPreview.confidence ?? 0) < 0.6 }">
                    {{ knowledgeIngestConfidenceText(knowledgeIngestPreview.confidence) }}
                  </span>
                </div>
                <div class="knowledge-ingest-summary">
                  <div>
                    <span>类型</span>
                    <strong>{{ knowledgeIngestPreview.categoryLabel || knowledgeIngestPreview.category || '-' }}</strong>
                  </div>
                  <div>
                    <span>动作</span>
                    <strong>{{ knowledgeIngestActionText(knowledgeIngestPreview.action) }}</strong>
                  </div>
                  <div>
                    <span>目标笔记</span>
                    <strong :title="knowledgeIngestPreview.targetPath || knowledgeIngestPreview.targetFile">
                      {{ knowledgeIngestPathLabel(knowledgeIngestPreview.targetFile) }}
                    </strong>
                    <small v-if="knowledgeIngestPreview.targetPath" class="knowledge-ingest-path">
                      {{ knowledgeIngestPreview.targetPath }}
                    </small>
                  </div>
                </div>
                <p
                  v-if="knowledgeIngestWriting || knowledgeIngestPreview.written || knowledgeIngestPreview.duplicate || knowledgeIngestWriteState !== 'idle'"
                  class="knowledge-ingest-write-status"
                  :class="{
                    'knowledge-ingest-write-status--ok': knowledgeIngestPreview.written || knowledgeIngestWriteState === 'written',
                    'knowledge-ingest-write-status--warn': knowledgeIngestPreview.duplicate || knowledgeIngestWriteState === 'duplicate',
                    'knowledge-ingest-write-status--error': knowledgeIngestWriteState === 'error'
                  }"
                >
                  <span v-if="knowledgeIngestWriting" class="spinner" aria-hidden="true" />
                  {{ knowledgeIngestWriteStatusText(knowledgeIngestPreview) || (knowledgeIngestWriteState === 'error' ? '写入失败，可重试。' : '') }}
                </p>
                <p class="knowledge-ingest-reason">{{ knowledgeIngestPreview.reason }}</p>
                <div v-if="knowledgeIngestPreview.aliases?.length" class="knowledge-ingest-aliases">
                  <span v-for="alias in knowledgeIngestPreview.aliases.slice(0, 12)" :key="alias">{{ alias }}</span>
                </div>
                <div v-if="knowledgeIngestPreview.candidates?.length" class="knowledge-ingest-candidates">
                  <p class="knowledge-ingest-kicker">候选笔记</p>
                  <div
                    v-for="item in knowledgeIngestPreview.candidates.slice(0, 3)"
                    :key="item.file"
                    class="knowledge-ingest-candidate"
                  >
                    <span>{{ item.file }}</span>
                    <strong>{{ knowledgeIngestConfidenceText(item.score) }}</strong>
                    <small>{{ item.reason || item.matchType }}</small>
                  </div>
                </div>
                <details class="knowledge-ingest-markdown">
                  <summary>查看将写入的 Markdown</summary>
                  <pre>{{ knowledgeIngestPreview.previewMarkdown || knowledgeIngestPreview.appendMarkdown }}</pre>
                </details>
                <div class="knowledge-ingest-actions">
                  <button
                    type="button"
                    class="btn primary sm"
                    :disabled="knowledgeIngestWriting || knowledgeIngestWriteState === 'written' || knowledgeIngestPreview.duplicate || knowledgeIngestPreview.action === 'noop'"
                    @click="writeKnowledgeIngest"
                  >
                    <span v-if="knowledgeIngestWriting" class="spinner" aria-hidden="true" />
                    {{ knowledgeIngestWriteButtonText() }}
                  </button>
                  <button type="button" class="btn ghost sm" @click="copyKnowledgeIngestPreview">
                    复制预览
                  </button>
                </div>
              </section>
              </template>
            </div>
            <div v-if="testCaseTab === 'execute'" class="testcase-report-panel testcase-case-panel">
              <div class="testcase-report-head">
                <div>
                  <h3>服务端测试准入</h3>
                  <p>选择本地完整用例或上传用例文件，统一执行标准化、数据准备、接口验证、证据收集和报告门禁。</p>
                </div>
                <button type="button" class="btn ghost sm" :disabled="testcaseCaseFilesLoading" @click="loadTestcaseCaseFiles">
                  {{ testcaseCaseFilesLoading ? '刷新中…' : '刷新' }}
                </button>
              </div>
              <section class="service-test-config" aria-label="服务端测试配置">
                <div class="service-test-config-row">
                  <div class="service-test-control">
                    <span>执行引擎</span>
                    <div class="service-test-segmented">
                      <button type="button" :class="{ active: serviceTestEngine === 'service-agent' }" @click="serviceTestEngine = 'service-agent'">服务端准入（全量）</button>
                      <button type="button" :class="{ active: serviceTestEngine === 'legacy' }" @click="serviceTestEngine = 'legacy'">旧版静态分析</button>
                    </div>
                  </div>
                  <div v-if="serviceTestEngine === 'service-agent'" class="service-test-control service-test-scope">
                    <span>执行范围</span>
                    <strong>全部服务端用例</strong>
                    <small>冒烟/P0 子集形成提测门禁，全量结果形成上线结论</small>
                  </div>
                  <label class="service-test-control service-test-select">
                    <span>环境</span>
                    <select v-model="serviceTestEnvironment" class="control">
                      <option value="sit">SIT</option>
                      <option value="uat">UAT</option>
                      <option value="prod">PROD</option>
                    </select>
                  </label>
                </div>
              </section>
              <section v-if="serviceTestEngine === 'service-agent'" class="service-test-readiness" aria-label="服务端测试依赖检查">
                <div class="service-test-readiness-head">
                  <div>
                    <strong>环境就绪检查</strong>
                    <span v-if="serviceTestPreflight">核心能力 {{ serviceTestPreflight.ready ? '已就绪' : '未就绪' }}</span>
                  </div>
                  <button type="button" class="btn ghost sm" :disabled="serviceTestPreflightLoading" @click="loadServiceTestPreflight(true)">
                    {{ serviceTestPreflightLoading ? '检查中…' : '重新检查' }}
                  </button>
                </div>
                <p v-if="serviceTestPreflightError" class="field-hint warn">{{ serviceTestPreflightError }}</p>
                <p v-else-if="serviceTestPreflightLoading && !serviceTestPreflight" class="field-hint">正在检查 Skills、Python、Codex、数据库和外部能力…</p>
                <ul v-else-if="serviceTestPreflight" class="service-test-check-list">
                  <li v-for="item in serviceTestPreflight.checks" :key="item.key" :class="{ ready: item.ready, required: item.required }">
                    <span class="service-test-check-dot" aria-hidden="true" />
                    <strong>{{ item.label }}</strong>
                    <small>{{ item.detail }}</small>
                  </li>
                </ul>
              </section>
              <section
                v-if="testcaseExecuteTask && ['awaiting_confirmation', 'blocked'].includes(testcaseExecuteTask.status)"
                class="service-test-pending"
                aria-label="服务端测试等待确认"
              >
                <div>
                  <span class="service-test-pending-label">{{ testcaseExecuteTask.status === 'blocked' ? '执行阻塞' : '等待确认' }}</span>
                  <h4>{{ testcaseExecuteTask.pendingAction?.title || testcaseExecuteTask.message }}</h4>
                  <p>{{ testcaseExecuteTask.pendingAction?.summary || testcaseExecuteTask.agentMessage }}</p>
                  <code v-if="testcaseExecuteTask.pendingAction?.proposedCommand">{{ testcaseExecuteTask.pendingAction.proposedCommand }}</code>
                </div>
                <textarea v-model="serviceTestResumeNote" class="control textarea" rows="2" placeholder="确认外部操作时填写范围与原因；只读续跑可留空" />
                <div class="service-test-pending-actions">
                  <button type="button" class="btn ghost sm" :disabled="serviceTestResumeBusy" @click="resumeServiceTest('continue_readonly')">继续只读</button>
                  <button
                    v-if="testcaseExecuteTask.pendingAction?.requiresConfirmation !== false"
                    type="button"
                    class="btn primary sm"
                    :disabled="serviceTestResumeBusy || !serviceTestResumeNote.trim()"
                    @click="resumeServiceTest('confirm')"
                  >确认当前操作</button>
                  <button type="button" class="btn danger sm" :disabled="serviceTestResumeBusy" @click="resumeServiceTest('cancel')">取消任务</button>
                </div>
              </section>
              <div class="testcase-report-overview testcase-report-overview--cases">
                <article class="testcase-overview-card">
                  <span class="testcase-overview-label">当前选中</span>
                  <strong class="testcase-overview-value testcase-overview-value--sm">
                    {{ selectedTestcaseCaseName || '未选择' }}
                  </strong>
                  <span class="testcase-overview-sub">
                    {{ selectedTestcaseCaseName ? '可执行服务端准入' : '也可在下方直接上传用例文件' }}
                  </span>
                </article>
                <article class="testcase-overview-card">
                  <span class="testcase-overview-label">目录占用</span>
                  <strong class="testcase-overview-value testcase-overview-value--sm">
                    {{ formatAttachSize(totalTestcaseCaseSize) }}
                  </strong>
                  <span class="testcase-overview-sub">目录：{{ testcaseReportsDir }}</span>
                </article>
              </div>
              <section v-if="testRiskAssessment || testRiskLoading || testRiskError" class="test-risk-card test-risk-card--inline" :class="testRiskLevelClass(testRiskAssessment?.summary.level)" aria-label="发布前风险体检">
                <div class="test-risk-head">
                  <div>
                    <span class="test-risk-eyebrow">发布前风险体检</span>
                    <h3>{{ testRiskLoading ? '正在校验用例覆盖…' : testRiskAssessment ? testRiskLevelText(testRiskAssessment.summary.level) : '历史缺陷覆盖未校验' }}</h3>
                    <p>{{ testRiskAssessment?.summary.conclusion || testRiskError || '执行前会读取选中的完整测试用例，并把发布前风险结论写入 HTML 报告。' }}</p>
                  </div>
                  <button
                    type="button"
                    class="btn ghost sm"
                    :disabled="testRiskLoading || !selectedTestcaseCaseName"
                    @click="assessSelectedTestcaseRisk"
                  >
                    {{ testRiskLoading ? '校验中…' : '校验覆盖' }}
                  </button>
                </div>
                <div v-if="testRiskAssessment?.gaps.length" class="test-risk-gap-list">
                  <span v-for="gap in testRiskAssessment.gaps.slice(0, 4)" :key="`${gap.title}-${gap.source}`">{{ gap.title }}</span>
                </div>
                <div v-if="testRiskAssessment?.patterns.length" class="test-risk-patterns">
                  <article v-for="pattern in testRiskAssessment.patterns.slice(0, 2)" :key="pattern.patternKey" class="test-risk-pattern">
                    <strong>{{ pattern.patternName }}</strong>
                    <span>{{ Math.round(pattern.score * 100) }}%</span>
                    <p>{{ pattern.testFocus }}</p>
                    <div v-if="pattern.simulationIdeas?.length" class="test-risk-advice">
                      <b>模拟</b>
                      <small>{{ pattern.simulationIdeas.slice(0, 2).join('；') }}</small>
                    </div>
                    <div v-if="pattern.fixSuggestions?.length" class="test-risk-advice">
                      <b>建议</b>
                      <small>{{ pattern.fixSuggestions.slice(0, 2).join('；') }}</small>
                    </div>
                  </article>
                </div>
              </section>
              <p v-if="testcaseCaseFilesError" class="alert testcase-report-error">{{ testcaseCaseFilesError }}</p>
              <p v-else-if="testcaseCaseFilesLoading" class="field-hint">正在读取完整测试用例…</p>
              <p v-else-if="!testcaseCaseFiles.length" class="field-hint">目录下暂无可执行的完整测试用例。</p>
              <template v-else>
                <div class="form-context-fields branch-context-fields branch-context-fields--execute" :class="{ 'form-context-fields--muted': !bindAppContext }">
                  <BranchMemoryInput
                    v-model="backendBranch"
                    label="后端分支名 / 应用名"
                    placeholder="feature/backend-branch 或 lefit-cms，可留空"
                    :options="backendBranchRequirementOptions"
                    @commit="rememberCurrentBranchContext()"
                    @select="selectBranchMemoryOption('backend', $event)"
                  />

                  <BranchMemoryInput
                    v-model="frontendBranch"
                    label="前端分支名 / 应用名"
                    placeholder="feature/frontend-branch、origin/feature/... 或 leoao-mobile，可留空"
                    :options="frontendBranchRequirementOptions"
                    @commit="rememberCurrentBranchContext()"
                    @select="selectBranchMemoryOption('frontend', $event)"
                  />
                </div>
                <section class="branch-match-card branch-match-card--execute">
                  <div class="branch-match-head branch-match-head--execute">
                    <div class="branch-match-copy branch-match-copy--execute">
                      <h3 class="branch-match-title">匹配应用</h3>
                      <p class="field-hint branch-match-desc branch-match-desc--execute">
                        {{ contextModeText }}；可填分支名或应用名。填应用名时直接取该应用 master 分支，命中后本次执行分析会携带这些应用上下文。
                      </p>
                    </div>
                    <button
                      type="button"
                      class="btn ghost sm"
                      title="重新扫描"
                      :disabled="branchScanLoading || branchScanRefreshing || !branchScanReady"
                      @click="scanBranchMatchedApps(true)"
                    >
                      {{ branchScanLoading ? '检查中' : branchScanRefreshing ? '同步中' : '重扫' }}
                    </button>
                  </div>
                  <p v-if="branchScanError" class="field-hint warn">{{ branchScanError }}</p>
                  <p v-else-if="!branchScanReady" class="field-hint">填写任意一个分支名或应用名后会自动匹配应用，并在执行时带入上下文。</p>
                  <p v-else-if="branchScanLoading && !branchMatchedApps.length" class="field-hint">正在快速检查本地分支引用…</p>
                  <p v-else-if="branchScanRefreshing && !branchMatchedApps.length" class="field-hint branch-match-status-line">
                    <span class="branch-sync-dot" aria-hidden="true" />
                    {{ branchScanInfo || '正在后台同步 origin…' }}
                  </p>
                  <p v-else-if="!branchMatchedApps.length" class="field-hint warn">暂未匹配到应用；本次执行分析将不会附带应用绑定结果。</p>
                  <template v-else>
                    <p class="branch-match-summary" :class="{ 'branch-match-summary--syncing': branchScanRefreshing }">
                      <span v-if="branchScanRefreshing" class="branch-sync-dot" aria-hidden="true" />
                      已匹配 {{ branchMatchedApps.length }} 个应用，将随本次执行分析带入。
                    </p>
                    <ul class="branch-match-list branch-match-list--execute">
                      <li v-for="item in branchMatchedAppsVisible" :key="item.app" class="branch-match-item branch-match-item--execute">
                        <span class="branch-match-app" :title="item.app">{{ item.app }}</span>
                        <span v-if="item.backendBranch" class="branch-tag branch-tag--backend">后端 {{ item.backendBranch }}</span>
                        <span v-if="item.frontendBranch" class="branch-tag branch-tag--frontend">前端 {{ item.frontendBranch }}</span>
                        <span v-if="branchAppSourceText(item)" class="branch-tag branch-tag--source" :title="item.requirementTitle || item.source || ''">
                          {{ branchAppSourceText(item) }}
                        </span>
                      </li>
                    </ul>
                  </template>
                  <p v-if="branchScanInfo && !branchMatchedApps.length" class="field-hint branch-match-status-line">{{ branchScanInfo }}</p>
                  <p v-if="branchMatchedApps.length > branchMatchedAppsVisible.length" class="field-hint branch-match-footnote">
                    仅展示前 {{ branchMatchedAppsVisible.length }} 个，分析会携带全部 {{ branchMatchedApps.length }} 个应用。
                  </p>
                </section>
                <div class="testcase-report-list-head">
                  <div>
                    <h4>测试用例列表</h4>
                    <p>按修改时间倒序排列；已过滤脑图版，点击卡片选中后会同步读取同名 HTML 用例区。</p>
                  </div>
                </div>
                <div class="testcase-report-list">
                <article
                  v-for="file in testcaseCaseFiles"
                  :key="file.path"
                  class="testcase-report-item testcase-case-item"
                  :class="{ 'testcase-case-item--selected': selectedTestcaseCaseName === file.name }"
                  role="radio"
                  :aria-checked="selectedTestcaseCaseName === file.name"
                  tabindex="0"
                  @click="selectTestcaseCaseFile(file)"
                  @keydown.enter.prevent="selectTestcaseCaseFile(file)"
                  @keydown.space.prevent="selectTestcaseCaseFile(file)"
                >
                  <div class="testcase-report-main">
                    <div class="testcase-case-select" :title="file.path">
                      <span class="testcase-case-radio" aria-hidden="true" />
                      <span class="testcase-report-icon testcase-report-icon--md">MD</span>
                      <span class="testcase-report-name">{{ file.name }}</span>
                    </div>
                  </div>
                  <div class="testcase-report-side testcase-case-side">
                    <div class="testcase-report-meta">
                      <span>{{ formatReportTime(file.mtime) }}</span>
                      <span>{{ formatAttachSize(file.size) }}</span>
                    </div>
                    <div class="testcase-report-actions testcase-case-actions">
                      <button
                        type="button"
                        class="btn danger sm testcase-inline-action"
                        :disabled="testcaseReportDeletingName === file.name"
                        @click.stop="removeTestcaseCaseFile(file)"
                        @keydown.enter.stop
                        @keydown.space.stop
                      >
                        {{ testcaseReportDeletingName === file.name ? '删除中…' : '删除' }}
                      </button>
                    </div>
                  </div>
                </article>
                </div>
              </template>
            </div>
            <template v-if="testCaseTab === 'generate' || testCaseTab === 'data'">
              <div class="form-context-fields branch-context-fields branch-context-fields--execute" :class="{ 'form-context-fields--muted': !bindAppContext }">
                <BranchMemoryInput
                  v-model="backendBranch"
                  label="后端分支名 / 应用名"
                  placeholder="feature/backend-branch 或 lefit-cms，可留空"
                  :options="backendBranchRequirementOptions"
                  @commit="rememberCurrentBranchContext()"
                  @select="selectBranchMemoryOption('backend', $event)"
                />

                <BranchMemoryInput
                  v-model="frontendBranch"
                  label="前端分支名 / 应用名"
                  placeholder="feature/frontend-branch、origin/feature/... 或 leoao-mobile，可留空"
                  :options="frontendBranchRequirementOptions"
                  @commit="rememberCurrentBranchContext()"
                  @select="selectBranchMemoryOption('frontend', $event)"
                />
              </div>
              <section class="branch-match-card branch-match-card--execute">
                <div class="branch-match-head branch-match-head--execute">
                  <div class="branch-match-copy branch-match-copy--execute">
                    <h3 class="branch-match-title">匹配应用</h3>
                    <p class="field-hint branch-match-desc branch-match-desc--execute">
                      {{ contextModeText }}；可填分支名或应用名。填应用名时直接取该应用 master 分支，命中后本次{{ testCaseTab === 'data' ? '测试造数' : '测试用例生成' }}会携带这些应用上下文。
                    </p>
                  </div>
                  <button
                    type="button"
                    class="btn ghost sm"
                    title="重新扫描"
                    :disabled="branchScanLoading || branchScanRefreshing || !branchScanReady"
                    @click="scanBranchMatchedApps(true)"
                  >
                    {{ branchScanLoading ? '检查中' : branchScanRefreshing ? '同步中' : '重扫' }}
                  </button>
                </div>
                <p v-if="branchScanError" class="field-hint warn">{{ branchScanError }}</p>
                <p v-else-if="!branchScanReady" class="field-hint">填写任意一个分支名或应用名后会自动匹配应用，并在{{ testCaseTab === 'data' ? '造数规划' : '生成' }}时带入上下文。</p>
                <p v-else-if="branchScanLoading && !branchMatchedApps.length" class="field-hint">正在快速检查本地分支引用…</p>
                <p v-else-if="branchScanRefreshing && !branchMatchedApps.length" class="field-hint branch-match-status-line">
                  <span class="branch-sync-dot" aria-hidden="true" />
                  {{ branchScanInfo || '正在后台同步 origin…' }}
                </p>
                <p v-else-if="!branchMatchedApps.length" class="field-hint warn">暂未匹配到应用；本次{{ testCaseTab === 'data' ? '测试造数' : '测试用例生成' }}将不会附带应用绑定结果。</p>
                <template v-else>
                  <p class="branch-match-summary" :class="{ 'branch-match-summary--syncing': branchScanRefreshing }">
                    <span v-if="branchScanRefreshing" class="branch-sync-dot" aria-hidden="true" />
                    已匹配 {{ branchMatchedApps.length }} 个应用，将随本次{{ testCaseTab === 'data' ? '测试造数' : '测试用例生成' }}带入。
                  </p>
                  <ul class="branch-match-list branch-match-list--execute">
                    <li v-for="item in branchMatchedAppsVisible" :key="item.app" class="branch-match-item branch-match-item--execute">
                      <span class="branch-match-app" :title="item.app">{{ item.app }}</span>
                      <span v-if="item.backendBranch" class="branch-tag branch-tag--backend">后端 {{ item.backendBranch }}</span>
                      <span v-if="item.frontendBranch" class="branch-tag branch-tag--frontend">前端 {{ item.frontendBranch }}</span>
                      <span v-if="branchAppSourceText(item)" class="branch-tag branch-tag--source" :title="item.requirementTitle || item.source || ''">
                        {{ branchAppSourceText(item) }}
                      </span>
                    </li>
                  </ul>
                </template>
                <p v-if="branchScanInfo && !branchMatchedApps.length" class="field-hint branch-match-status-line">{{ branchScanInfo }}</p>
                <p v-if="branchMatchedApps.length > branchMatchedAppsVisible.length" class="field-hint branch-match-footnote">
                  仅展示前 {{ branchMatchedAppsVisible.length }} 个，{{ testCaseTab === 'data' ? '造数规划' : '生成' }}会携带全部 {{ branchMatchedApps.length }} 个应用。
                </p>
              </section>
            </template>
            <section v-if="testCaseTab === 'data'" class="testcase-report-panel test-data-panel" aria-label="测试造数">
              <div class="test-data-head">
                <div>
                  <span class="test-data-eyebrow">LE TEST DATA BUILDER</span>
                  <h3>测试造数</h3>
                </div>
                <span class="test-data-status" :class="`test-data-status--${testDataTask?.status || 'idle'}`">
                  {{ testDataTask ? testDataStageLabel(testDataTask.stage) : '等待目标' }}
                </span>
              </div>

              <div class="test-data-toolbar">
                <div class="service-test-control">
                  <span>目标环境</span>
                  <div class="service-test-segmented" role="group" aria-label="测试造数目标环境">
                    <button
                      v-for="environment in testDataEnvironmentOptions"
                      :key="environment"
                      type="button"
                      :class="{ active: serviceTestEnvironment === environment }"
                      :disabled="testDataRunning || testDataTask?.status === 'awaiting_confirmation'"
                      @click="serviceTestEnvironment = environment"
                    >
                      {{ environment.toUpperCase() }}
                    </button>
                  </div>
                </div>
                <p class="test-data-policy">
                  {{ serviceTestEnvironment === 'sit' ? '先 dry-run，确认后执行' : '只读规划，写入已禁用' }}
                  <template v-if="testDataTask?.timings"> · {{ testDataTimingSummary(testDataTask) }}</template>
                </p>
              </div>

              <div v-if="testDataRecipes.length" class="test-data-recipes" role="group" aria-label="快速造数配方">
                <span>快速配方</span>
                <button
                  v-for="recipe in testDataRecipes"
                  :key="recipe.id"
                  type="button"
                  :class="{ active: testDataTask?.planSummary.recipe?.id === recipe.id }"
                  :title="recipe.description"
                  :disabled="testDataRunning || testDataTask?.status === 'awaiting_confirmation'"
                  @click="selectTestDataRecipe(recipe)"
                >
                  {{ recipe.name }}
                </button>
              </div>

              <dl class="test-data-context-grid">
                <div>
                  <dt>飞书 US</dt>
                  <dd>{{ testDataTask?.contextSnapshot.storyId || branchMatchedRequirement?.storyId || '未关联' }}</dd>
                </div>
                <div>
                  <dt>生命周期</dt>
                  <dd>{{ testDataTask?.lifecycleId || testLifecycleStatus?.context?.lifecycleId || '待创建' }}</dd>
                </div>
                <div>
                  <dt>分支应用</dt>
                  <dd>{{ testDataTask?.contextSnapshot.repositoryCount ?? branchMatchedApps.length }} 个</dd>
                </div>
                <div>
                  <dt>用例 / 数据配方</dt>
                  <dd>{{ testDataTask?.contextSnapshot.caseCount ?? testLifecycleStatus?.summary?.caseCount ?? 0 }} / {{ testDataTask?.contextSnapshot.dataRecipeCount ?? 0 }}</dd>
                </div>
                <div>
                  <dt>历史对话</dt>
                  <dd>{{ testDataTask?.contextSnapshot.previousConversationCount ?? chatMessages.length }} 条</dd>
                </div>
                <div>
                  <dt>稳定测试数据</dt>
                  <dd>{{ testDataTask?.contextSnapshot.stableTestData || testCollaborationContext.stableTestData || '未补充' }}</dd>
                </div>
              </dl>

              <section class="test-data-section">
                <div class="test-data-section-head">
                  <div>
                    <strong>本地知识库证据</strong>
                    <span v-if="testDataTask">{{ testDataTask.knowledge.sourceCount || 0 }} 个来源文件 · RAG {{ testDataTask.knowledge.ragHitCount || 0 }} 条 · {{ formatElapsedDuration(testDataTask.knowledge.retrievalElapsedMs || 0) }}</span>
                    <span v-else>任务启动后自动聚合</span>
                  </div>
                </div>
                <div v-if="testDataTask?.knowledge.sources?.length" class="test-data-source-list">
                  <div v-for="source in testDataTask.knowledge.sources" :key="source.source" class="test-data-source-row">
                    <i :class="`test-data-source-dot--${source.status}`" aria-hidden="true" />
                    <span>{{ source.source }}</span>
                    <code>{{ source.status }}</code>
                    <small>{{ formatKbScore(source.confidence) }}</small>
                  </div>
                </div>
                <p v-else class="field-hint">只检索 Desktop/obsidian/知识库，不调用公司脑，不扫描代码仓库。</p>
                <p v-if="testDataTask?.knowledge.root" class="field-hint"><code>{{ testDataTask.knowledge.root }}</code></p>
              </section>

              <section v-if="testDataTask" class="test-data-section">
                <div class="test-data-section-head">
                  <div>
                    <strong>计划与产物</strong>
                    <span>{{ testDataTask.planSummary.nodeCount || 0 }} 个节点 · {{ testDataTask.planSummary.entryPointKinds?.join(' / ') || '入口待识别' }}</span>
                  </div>
                  <span>
                    {{ testDataTask.planSummary.recipe
                      ? `${testDataTask.planSummary.recipe.name} v${testDataTask.planSummary.recipe.version}`
                      : testDataTask.planSummary.plannerMode === 'local-knowledge-recipe'
                        ? '本地配方'
                        : testDataTask.planSummary.rollbackAvailable ? '可回滚' : '已记录清理限制' }}
                  </span>
                </div>
                <div class="test-data-artifact-list">
                  <div v-for="(artifact, key) in testDataTask.artifacts" :key="key" :class="{ ready: artifact.ready }">
                    <i aria-hidden="true" />
                    <span>{{ testDataArtifactLabel(String(key)) }}</span>
                    <code :title="artifact.path">{{ artifact.ready ? '已生成' : '等待中' }}</code>
                  </div>
                </div>
              </section>

              <section v-if="testDataTask?.planSummary.previewNodes?.length" class="test-data-section test-data-preview" aria-label="发送前确认内容">
                <div class="test-data-section-head">
                  <div>
                    <strong>发送前确认</strong>
                    <span>{{ testDataTask.planSummary.recipe?.fastPath ? '固定配方' : '规划结果' }}</span>
                  </div>
                </div>
                <div class="test-data-preview-list">
                  <div v-for="node in testDataTask.planSummary.previewNodes" :key="node.id" class="test-data-preview-row">
                    <div class="test-data-preview-meta">
                      <strong>{{ node.name || node.id }}</strong>
                      <span>{{ node.kind.toUpperCase() }}</span>
                      <code v-if="node.topic">{{ node.topic }}</code>
                      <code v-if="node.tag">{{ node.tag }}</code>
                    </div>
                    <code v-if="node.url" class="test-data-preview-url">{{ node.url }}</code>
                    <pre>{{ testDataPreviewBody(node.body) }}</pre>
                    <p v-if="node.cleanupLimitations.length" class="field-hint warn">{{ node.cleanupLimitations.join('；') }}</p>
                  </div>
                </div>
                <p v-if="testDataTask.planSummary.recipe?.verificationSteps?.length" class="field-hint">
                  核验：{{ testDataTask.planSummary.recipe.verificationSteps.join('；') }}
                </p>
              </section>

              <section v-if="testDataTask?.execution?.nodes?.length" class="test-data-section">
                <div class="test-data-section-head">
                  <div>
                    <strong>节点结果</strong>
                    <span>{{ testDataTask.execution.status }} · 验证 {{ testDataTask.verification?.status || '-' }}</span>
                  </div>
                </div>
                <div class="test-data-node-list">
                  <div v-for="node in testDataTask.execution.nodes" :key="node.id">
                    <span>{{ node.id }}</span>
                    <code>{{ node.status }}</code>
                    <small>{{ node.path || node.error || node.blocker?.nextAction || '-' }}</small>
                  </div>
                </div>
              </section>

              <section v-if="testDataTask?.status === 'awaiting_confirmation'" class="test-data-confirm">
                <label>
                  <input v-model="testDataExecuteConfirmed" type="checkbox" />
                  <span>确认仅按当前 dry-run 计划在 SIT 执行</span>
                </label>
                <textarea
                  v-model="testDataExecuteNote"
                  class="control textarea"
                  rows="2"
                  placeholder="可补充本次确认范围"
                />
                <button
                  type="button"
                  class="btn primary"
                  :disabled="!testDataExecuteConfirmed || !testDataTask.executeAllowed || testDataActionBusy"
                  @click="executeCurrentTestData"
                >
                  <span v-if="testDataActionBusy" class="spinner" aria-hidden="true" />
                  执行 SIT 造数
                </button>
              </section>
              <p v-if="testDataTask?.error" class="field-hint warn">{{ testDataTask.error }}</p>
            </section>
            <div v-if="testCaseTab === 'generate'" class="form-context-fields branch-context-fields generate-link-fields">
              <label class="field branch-input-field">
                <span class="label">PRD 链接</span>
                <input
                  v-model="generatePrdLink"
                  class="control"
                  type="text"
                  placeholder="https://...，可留空"
                  autocomplete="off"
                />
              </label>

              <label class="field branch-input-field">
                <span class="label">技术文档链接</span>
                <input
                  v-model="generateTechDocLink"
                  class="control"
                  type="text"
                  placeholder="https://...，可留空"
                  autocomplete="off"
                />
              </label>
            </div>
            <section v-if="testCaseTab === 'generate' && (testRiskAssessment || testRiskLoading || testRiskError)" class="test-risk-card test-risk-card--inline" :class="testRiskLevelClass(testRiskAssessment?.summary.level)" aria-label="发布前风险体检">
              <div class="test-risk-head">
                <div>
                  <span class="test-risk-eyebrow">发布前风险体检</span>
                  <h3>{{ testRiskLoading ? '正在对照历史线上缺陷…' : testRiskAssessment ? testRiskLevelText(testRiskAssessment.summary.level) : '历史缺陷覆盖未校验' }}</h3>
                  <p>{{ testRiskAssessment?.summary.conclusion || testRiskError || '风险体检仅用于页面提醒，不会改写测试用例生成内容。' }}</p>
                </div>
                <button type="button" class="btn ghost sm" :disabled="testRiskLoading" @click="runTestRiskAssessment()">
                  {{ testRiskLoading ? '体检中…' : '手动体检' }}
                </button>
              </div>
              <div v-if="testRiskAssessment?.gaps.length" class="test-risk-gap-list">
                <span v-for="gap in testRiskAssessment.gaps.slice(0, 4)" :key="`${gap.title}-${gap.source}`">{{ gap.title }}</span>
              </div>
              <div v-if="testRiskAssessment?.patterns.length" class="test-risk-patterns">
                <article v-for="pattern in testRiskAssessment.patterns.slice(0, 2)" :key="pattern.patternKey" class="test-risk-pattern">
                  <strong>{{ pattern.patternName }}</strong>
                  <span>{{ Math.round(pattern.score * 100) }}%</span>
                  <p>{{ pattern.testFocus }}</p>
                  <div v-if="pattern.simulationIdeas?.length" class="test-risk-advice">
                    <b>模拟</b>
                    <small>{{ pattern.simulationIdeas.slice(0, 2).join('；') }}</small>
                  </div>
                  <div v-if="pattern.fixSuggestions?.length" class="test-risk-advice">
                    <b>建议</b>
                    <small>{{ pattern.fixSuggestions.slice(0, 2).join('；') }}</small>
                  </div>
                </article>
              </div>
            </section>
            <div
              v-if="testCaseTab !== 'upload' && testCaseTab !== 'tools'"
              class="dialog-composer"
              :class="{ 'dialog-composer--generate': testCaseTab === 'generate' }"
            >
              <div class="dialog-composer-body">
                <textarea
                  v-model="question"
                  class="control textarea question-textarea"
                  rows="5"
                  :placeholder="questionPlaceholder"
                  @paste="onQuestionPaste"
                />
                <ul v-if="questionAttachments.length" class="question-attach-list">
                  <li v-for="a in questionAttachments" :key="a.id" class="question-attach-item">
                    <span class="question-attach-name" :title="a.file.name">{{ a.file.name }}</span>
                    <span class="question-attach-meta">{{ formatAttachSize(a.file.size) }}</span>
                    <button type="button" class="question-attach-remove" @click="removeQuestionAttachment(a.id)">
                      移除
                    </button>
                  </li>
                </ul>
                <div class="dialog-composer-footer">
                  <div class="dialog-composer-tools">
                    <button type="button" class="composer-icon-btn" title="添加附件" @click="pickQuestionFiles">
                      <span class="composer-upload-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" focusable="false">
                          <path d="M12 5v10" />
                          <path d="m8.5 8.5 3.5-3.5 3.5 3.5" />
                          <path d="M5.5 13.5v3.25A2.75 2.75 0 0 0 8.25 19.5h7.5a2.75 2.75 0 0 0 2.75-2.75V13.5" />
                        </svg>
                      </span>
                      <span>附件</span>
                    </button>
                    <span class="dialog-composer-hint">
                      支持用例 .md/.json/.csv/.xlsx/.xmind、图片及抓包文件；最多 {{ ANALYZE_ATTACH_MAX_FILES }} 个，总计 {{ formatAttachSize(ANALYZE_ATTACH_MAX_TOTAL_BYTES) }}
                    </span>
                  </div>
                  <div class="dialog-composer-actions">
	                    <button
	                      v-if="!(testCaseTab === 'knowledge' && knowledgeWorkspaceMode === 'ingest')"
	                      type="button"
	                      class="btn ghost followup-btn"
	                      :disabled="testCaseTab === 'reports' || testCaseTab === 'monitor' || currentPrimaryBusy || !hasConversation"
	                      @click="sendFollowUp"
	                    >
                      <span v-if="chatLoading" class="spinner" aria-hidden="true" />
                      {{ chatLoading ? '追问中…' : '追问' }}
                    </button>
                    <div v-if="!(testCaseTab === 'knowledge' && knowledgeWorkspaceMode === 'ingest')" class="model-picker provider-picker" :class="{ 'model-picker--open': providerOpen }">
                      <button type="button" class="model-trigger" @click="toggleProviderOpen" @blur="onProviderBlur">
                        <span class="model-icon" aria-hidden="true">⌘</span>
                        <span class="model-name">{{ selectedProviderOption.label }}</span>
                        <span class="model-caption">{{ selectedProviderOption.caption }}</span>
                        <span class="model-chevron" aria-hidden="true">⌄</span>
                      </button>
                      <ul v-show="providerOpen" class="model-menu provider-menu" role="listbox">
                        <li
                          v-for="p in providerOptions"
                          :key="p.id"
                          class="model-option"
                          :class="{ active: p.id === selectedProvider }"
                          role="option"
                          :aria-selected="p.id === selectedProvider"
                          @mousedown.prevent="pickProvider(p.id)"
                        >
                          <span class="model-option-name">{{ p.label }}</span>
                          <span class="model-option-caption">{{ p.caption }}</span>
                        </li>
                      </ul>
                    </div>
                    <div v-if="!(testCaseTab === 'knowledge' && knowledgeWorkspaceMode === 'ingest')" class="model-picker" :class="{ 'model-picker--open': modelOpen }">
                      <button type="button" class="model-trigger" @click="toggleModelOpen" @blur="onModelBlur">
                        <span class="model-icon" aria-hidden="true">∞</span>
                        <span class="model-name">{{ selectedModel.label }}</span>
                        <span class="model-caption">{{ selectedModel.caption }}</span>
                        <span class="model-chevron" aria-hidden="true">⌄</span>
                      </button>
                      <ul v-show="modelOpen" class="model-menu" role="listbox">
                        <li
                          v-for="m in modelOptions"
                          :key="m.id"
                          class="model-option"
                          :class="{ active: m.id === selectedModelId }"
                          role="option"
                          :aria-selected="m.id === selectedModelId"
                          @mousedown.prevent="pickModel(m.id)"
                        >
                          <span class="model-option-name">{{ m.label }}</span>
                          <span class="model-option-caption">{{ m.caption }}</span>
                        </li>
                      </ul>
                    </div>
	                    <button
	                      type="button"
	                      class="btn primary send-main"
	                      :title="sendMainTitle"
	                      :aria-label="sendMainTitle"
	                      :disabled="currentPrimaryBusy"
	                      @click="beginAnalyze"
	                    >
	                      <span v-if="currentPrimarySpinner" class="spinner" aria-hidden="true" />
                      <span v-else class="send-arrow" aria-hidden="true">
                        <svg viewBox="0 0 24 24" focusable="false">
                          <path d="M12 19V5" />
                          <path d="m6.5 10.5 5.5-5.5 5.5 5.5" />
                        </svg>
                      </span>
                      <span class="send-main-label">{{ sendMainLabel }}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
            </template>
            </template>
            </template>
            </template>

            <div v-if="testCaseTab === 'reports'" class="composer-toolbar actions actions-with-testcase composer-toolbar--legacy">
              <div v-if="testCaseTab !== 'reports' && testCaseTab !== 'monitor' && testCaseTab !== 'upload'" class="model-picker provider-picker" :class="{ 'model-picker--open': providerOpen }">
                <button type="button" class="model-trigger" @click="toggleProviderOpen" @blur="onProviderBlur">
                  <span class="model-icon" aria-hidden="true">⌘</span>
                  <span class="model-name">{{ selectedProviderOption.label }}</span>
                  <span class="model-caption">{{ selectedProviderOption.caption }}</span>
                  <span class="model-chevron" aria-hidden="true">⌄</span>
                </button>
                <ul v-show="providerOpen" class="model-menu provider-menu" role="listbox">
                  <li
                    v-for="p in providerOptions"
                    :key="p.id"
                    class="model-option"
                    :class="{ active: p.id === selectedProvider }"
                    role="option"
                    :aria-selected="p.id === selectedProvider"
                    @mousedown.prevent="pickProvider(p.id)"
                  >
                    <span class="model-option-name">{{ p.label }}</span>
                    <span class="model-option-caption">{{ p.caption }}</span>
                  </li>
                </ul>
              </div>
              <div v-if="testCaseTab !== 'reports' && testCaseTab !== 'monitor' && testCaseTab !== 'upload'" class="model-picker" :class="{ 'model-picker--open': modelOpen }">
                <button type="button" class="model-trigger" @click="toggleModelOpen" @blur="onModelBlur">
                  <span class="model-icon" aria-hidden="true">∞</span>
                  <span class="model-name">{{ selectedModel.label }}</span>
                  <span class="model-caption">{{ selectedModel.caption }}</span>
                  <span class="model-chevron" aria-hidden="true">⌄</span>
                </button>
                <ul v-show="modelOpen" class="model-menu" role="listbox">
                  <li
                    v-for="m in modelOptions"
                    :key="m.id"
                    class="model-option"
                    :class="{ active: m.id === selectedModelId }"
                    role="option"
                    :aria-selected="m.id === selectedModelId"
                    @mousedown.prevent="pickModel(m.id)"
                  >
                    <span class="model-option-name">{{ m.label }}</span>
                    <span class="model-option-caption">{{ m.caption }}</span>
                  </li>
                </ul>
              </div>
              <div class="actions-primary-group">
                <button
	                  type="button"
	                  class="btn ghost followup-btn"
	                  :disabled="testCaseTab === 'reports' || testCaseTab === 'monitor' || testCaseTab === 'upload' || currentPrimaryBusy || !hasConversation"
                  @click="sendFollowUp"
                >
                  <span v-if="chatLoading" class="spinner" aria-hidden="true" />
                  {{ chatLoading ? '追问中…' : '发送追问' }}
                </button>
	                <button
	                  type="button"
	                  class="btn primary send-main"
	                  :title="sendMainTitle"
	                  :aria-label="sendMainTitle"
	                  :disabled="currentPrimaryBusy"
	                  @click="beginAnalyze"
	                >
	                  <span v-if="currentPrimarySpinner" class="spinner" aria-hidden="true" />
                  <span v-else class="send-arrow" aria-hidden="true">
                    <svg viewBox="0 0 24 24" focusable="false">
                      <path d="M12 19V5" />
                      <path d="m6.5 10.5 5.5-5.5 5.5 5.5" />
                    </svg>
                  </span>
                  <span class="send-main-label">{{ sendMainLabel }}</span>
                </button>
              </div>
            </div>
          </div>

          <p v-if="error" class="alert">{{ error }}</p>
          <div v-else-if="notice" class="notice-wrap">
            <p class="notice">{{ notice }}</p>
            <div v-if="kbMatchDetails" class="kb-match-card">
              <div class="kb-match-head">
                <span>匹配资料</span>
                <small>
                  候选 {{ kbMatchDetails.candidateCount ?? 0 }} 篇
                  <template v-if="typeof kbMatchDetails.elapsedMs === 'number'"> · {{ kbMatchDetails.elapsedMs }}ms</template>
                </small>
              </div>
              <div v-if="kbMatchDetails.addressMatches.length" class="kb-match-group">
                <p class="kb-match-label">命中链接</p>
                <div
                  v-for="item in kbMatchDetails.addressMatches"
                  :key="`${item.sourceFile}-${item.label}-${item.address}`"
                  class="kb-address-row"
                >
                  <span class="kb-address-label">{{ item.label }}</span>
                  <a
                    v-if="item.type === 'url'"
                    class="kb-address-link"
                    :href="item.address"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {{ item.address }}
                  </a>
                  <code v-else class="kb-address-code">{{ item.address }}</code>
                  <small>{{ item.sourceFile }} · {{ formatKbScore(item.score) }} · {{ item.reason }}</small>
                </div>
              </div>
              <div class="kb-match-group">
                <p class="kb-match-label">主资料</p>
                <div v-for="item in kbMatchDetails.primarySources" :key="`p-${item.file}`" class="kb-match-row">
                  <span class="kb-match-file">{{ item.file }}</span>
                  <span class="kb-match-score">{{ formatKbScore(item.score) }}</span>
                  <small>{{ item.reason || item.matchType }}</small>
                </div>
              </div>
              <div v-if="kbMatchDetails.relatedSources.length" class="kb-match-group">
                <p class="kb-match-label">关联补充</p>
                <div v-for="item in kbMatchDetails.relatedSources" :key="`r-${item.file}`" class="kb-match-row">
                  <span class="kb-match-file">{{ item.file }}</span>
                  <span class="kb-match-score">{{ formatKbScore(item.score) }}</span>
                  <small>{{ item.reason || item.matchType }}</small>
                </div>
              </div>
            </div>
            <button
              v-if="metaMode === 'knowledge-base'"
              type="button"
              class="btn ghost sm notice-action"
              :disabled="loading"
              @click="rerunWithAgent"
            >
              改用 Agent 完整分析
            </button>
          </div>
          <p v-if="metaMode && !error" class="badge">模式：{{ metaMode }}</p>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page {
  max-width: min(1560px, calc(100vw - 40px));
  margin: 0 auto;
  padding: clamp(28px, 4vw, 48px) clamp(16px, 3vw, 24px) clamp(22px, max(4vh, 28px), 88px);
}

.hero {
  margin-bottom: 32px;
  text-align: center;
}

.eyebrow {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent);
}

h1 {
  margin: 0 0 12px;
  font-size: clamp(28px, 4vw, 40px);
  font-weight: 700;
  letter-spacing: -0.02em;
}

.lede {
  margin: 0 auto;
  max-width: 640px;
  color: var(--muted);
  line-height: 1.6;
  font-size: 16px;
  text-align: center;
}

.lede strong {
  color: #c4d4f0;
  font-weight: 600;
}

.inline-code {
  padding: 1px 6px;
  border-radius: 6px;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 0.85em;
  background: rgba(167, 139, 250, 0.12);
  border: 1px solid rgba(167, 139, 250, 0.25);
  color: #ddd6fe;
}

.page-work {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.layout-top {
  display: grid;
  order: 2;
  grid-template-columns: minmax(0, 1fr);
  gap: 24px;
  align-items: stretch;
}

.layout-bottom {
  display: grid;
  order: 1;
  grid-template-columns: 1fr;
  gap: 24px;
  align-items: stretch;
}

.layout-top .results {
  min-height: min(calc(100vh - 320px), 860px);
}

@media (max-width: 900px) {
  .layout-top {
    grid-template-columns: 1fr;
  }

  .layout-top .results {
    min-height: min(60vh, 560px);
  }

  .branch-context-fields {
    grid-template-columns: 1fr;
  }

  .defect-requirement-match-line {
    grid-template-columns: 1fr;
    align-items: start;
  }

  .defect-requirement-save {
    justify-self: start;
  }

  .branch-match-copy {
    grid-template-columns: 1fr;
    gap: 4px;
  }
}

.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 24px;
  box-shadow: var(--shadow);
  backdrop-filter: blur(12px);
}

.form-context-fields--muted {
  opacity: 0.38;
  pointer-events: none;
  transition: opacity 0.15s ease;
}

.branch-context-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.branch-context-fields--execute {
  margin-top: 18px;
  padding: 12px 0 2px;
}

.generate-link-fields {
  margin-top: 12px;
}

.test-risk-card {
  margin-top: 10px;
  padding: 12px;
  border: 1px solid rgba(125, 211, 252, 0.16);
  border-radius: 14px;
  background:
    linear-gradient(135deg, rgba(56, 189, 248, 0.09), rgba(167, 139, 250, 0.05)),
    rgba(15, 23, 42, 0.38);
}

.test-risk-card--inline {
  margin-top: 10px;
}

.test-risk-card--high {
  border-color: rgba(248, 113, 113, 0.34);
  background:
    linear-gradient(135deg, rgba(248, 113, 113, 0.13), rgba(251, 146, 60, 0.06)),
    rgba(15, 23, 42, 0.42);
}

.test-risk-card--medium {
  border-color: rgba(251, 191, 36, 0.28);
}

.test-risk-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.test-risk-head h3 {
  margin: 2px 0 3px;
  color: #f8fafc;
  font-size: 15px;
  line-height: 1.35;
}

.test-risk-head p {
  margin: 0;
  color: #cbd5e1;
  font-size: 13px;
  line-height: 1.45;
}

.test-risk-eyebrow {
  color: #7dd3fc;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.test-risk-actions {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

.test-risk-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin-top: 12px;
}

.test-risk-mini {
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid rgba(148, 163, 184, 0.15);
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.34);
}

.test-risk-mini span {
  display: block;
  color: #94a3b8;
  font-size: 12px;
  font-weight: 700;
}

.test-risk-mini strong {
  display: block;
  margin-top: 5px;
  color: #f8fafc;
  font-size: 22px;
  line-height: 1;
}

.test-risk-patterns {
  display: grid;
  gap: 7px;
  margin-top: 10px;
}

.test-risk-pattern {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 5px 9px;
  padding: 9px 10px;
  border: 1px solid rgba(148, 163, 184, 0.14);
  border-radius: 10px;
  background: rgba(2, 6, 23, 0.22);
}

.test-risk-pattern strong {
  display: block;
  color: #e2e8f0;
  font-size: 13px;
}

.test-risk-pattern small {
  display: block;
  margin-top: 2px;
  color: #94a3b8;
  font-size: 12px;
}

.test-risk-pattern > span {
  color: #bae6fd;
  font-size: 12px;
  font-weight: 800;
}

.test-risk-pattern p {
  grid-column: 1 / -1;
  margin: 0;
  color: #cbd5e1;
  font-size: 12px;
  line-height: 1.45;
}

.test-risk-advice {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  gap: 8px;
  align-items: start;
  padding-top: 2px;
}

.test-risk-advice b {
  color: #7dd3fc;
  font-size: 12px;
  line-height: 1.45;
}

.test-risk-advice small {
  min-width: 0;
  color: #cbd5e1;
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.test-risk-gap-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.test-risk-gap-list span {
  padding: 5px 9px;
  border: 1px solid rgba(248, 113, 113, 0.22);
  border-radius: 999px;
  background: rgba(248, 113, 113, 0.1);
  color: #fecaca;
  font-size: 12px;
  font-weight: 700;
}

.branch-input-field {
  min-width: 0;
}

.branch-match-card {
  padding: 12px 14px;
  border-radius: 16px;
  border: 1px solid rgba(56, 189, 248, 0.12);
  background:
    linear-gradient(135deg, rgba(56, 189, 248, 0.08), rgba(167, 139, 250, 0.04)),
    rgba(0, 0, 0, 0.16);
}

.branch-context-fields .branch-match-card {
  grid-column: 1 / -1;
}

.branch-match-head {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.branch-match-copy {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}

.branch-match-title {
  margin: 0;
  color: var(--text);
  font-size: 15px;
  font-weight: 700;
  white-space: nowrap;
}

.branch-match-desc {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.branch-match-head .btn {
  min-width: 58px;
  justify-content: center;
  padding-inline: 10px;
}

.branch-match-card--execute {
  margin-top: 12px;
  padding: 14px;
  border-radius: 16px;
  border-color: rgba(196, 181, 253, 0.24);
  background:
    radial-gradient(circle at top left, rgba(129, 140, 248, 0.18), transparent 38%),
    radial-gradient(circle at right center, rgba(168, 85, 247, 0.12), transparent 30%),
    linear-gradient(135deg, rgba(15, 23, 42, 0.96), rgba(17, 24, 39, 0.84));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.03);
}

.branch-match-head--execute {
  align-items: start;
  gap: 10px;
}

.branch-match-copy--execute {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
}

.branch-match-desc--execute {
  overflow: visible;
  text-overflow: clip;
  white-space: normal;
  line-height: 1.5;
  color: #cbd5f5;
}

.branch-match-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 14px 0 0;
  color: #ddd6fe;
  font-size: 12px;
  font-weight: 600;
}

.branch-match-summary--syncing {
  color: #bfdbfe;
}

.branch-match-status-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  color: #93c5fd;
}

.branch-sync-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: #38bdf8;
  box-shadow: 0 0 0 0 rgba(56, 189, 248, 0.45);
  animation: branch-sync-pulse 1.4s ease-out infinite;
}

@keyframes branch-sync-pulse {
  0% {
    box-shadow: 0 0 0 0 rgba(56, 189, 248, 0.45);
  }
  80%,
  100% {
    box-shadow: 0 0 0 8px rgba(56, 189, 248, 0);
  }
}

.branch-match-list {
  margin: 14px 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: min(36vh, 360px);
  overflow: auto;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.branch-match-list::-webkit-scrollbar {
  display: none;
}

.branch-match-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 9px 10px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.075);
  background: rgba(255, 255, 255, 0.045);
}

.branch-match-list--execute {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 10px;
  max-height: none;
}

.branch-match-item--execute {
  align-items: flex-start;
  align-content: flex-start;
  min-height: 68px;
  padding: 12px 14px;
  border-color: rgba(196, 181, 253, 0.16);
  background:
    linear-gradient(180deg, rgba(99, 102, 241, 0.1), rgba(30, 41, 59, 0.18)),
    rgba(255, 255, 255, 0.03);
}

.branch-match-app {
  flex: 1 1 160px;
  min-width: 0;
  color: #f1f5f9;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.branch-match-item--execute .branch-match-app {
  flex-basis: 100%;
}

.branch-match-footnote {
  margin-top: 12px;
}

.branch-tag {
  display: inline-flex;
  max-width: 100%;
  padding: 3px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
}

.branch-tag--backend {
  color: #bae6fd;
  background: rgba(14, 165, 233, 0.14);
  border: 1px solid rgba(56, 189, 248, 0.28);
}

.branch-tag--frontend {
  color: #e9d5ff;
  background: rgba(167, 139, 250, 0.14);
  border: 1px solid rgba(192, 132, 252, 0.3);
}

.branch-tag--source {
  color: #cbd5e1;
  background: rgba(148, 163, 184, 0.12);
  border: 1px solid rgba(148, 163, 184, 0.22);
}

.work-question {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  padding: 16px;
  border-radius: 22px;
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.055), rgba(255, 255, 255, 0.032)),
    rgba(10, 12, 18, 0.74);
  border-color: rgba(255, 255, 255, 0.13);
  box-shadow:
    0 20px 70px rgba(0, 0, 0, 0.48),
    inset 0 1px 0 rgba(255, 255, 255, 0.06);
}

.composer-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 2px 2px 4px;
}

.composer-kicker {
  margin: 0 0 3px;
  color: var(--accent);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.composer-title {
  margin: 0;
  color: #f1f5f9;
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.new-chat-btn {
  border-color: rgba(56, 189, 248, 0.22);
  background: rgba(56, 189, 248, 0.08);
  color: #dff7ff;
}

.new-chat-btn:not(:disabled):hover {
  border-color: rgba(125, 211, 252, 0.42);
  background: rgba(56, 189, 248, 0.14);
}

.new-chat-plus {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.18);
  color: #7dd3fc;
  font-size: 15px;
  line-height: 1;
}

.work-question .field.grow {
  flex: 1;
  min-height: 0;
}

.work-question .actions {
  margin-top: 0;
}

.actions-with-testcase {
  justify-content: space-between;
  align-items: center;
  padding: 0;
}

.actions-primary-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.model-picker {
  position: relative;
  flex: 0 0 auto;
}

.provider-picker .model-icon {
  font-size: 15px;
  font-weight: 800;
}

.model-trigger {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 42px;
  max-width: min(285px, 34vw);
  padding: 9px 12px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.07);
  color: var(--text);
  cursor: pointer;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04);
}

.model-trigger:hover,
.model-picker--open .model-trigger {
  background: rgba(255, 255, 255, 0.1);
  border-color: rgba(255, 255, 255, 0.14);
}

.model-icon {
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
  color: #cbd5e1;
  font-size: 18px;
  line-height: 1;
}

.model-name {
  min-width: 0;
  font-size: 14px;
  font-weight: 700;
  letter-spacing: -0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-caption {
  min-width: 0;
  color: var(--muted);
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-chevron {
  color: var(--muted);
  font-size: 16px;
  transform: translateY(-1px);
}

.model-menu {
  position: absolute;
  left: 0;
  bottom: calc(100% + 10px);
  z-index: 220;
  width: 230px;
  margin: 0;
  padding: 6px;
  list-style: none;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: #141824;
  box-shadow: 0 18px 52px rgba(0, 0, 0, 0.58);
}

.provider-menu {
  width: 210px;
}

.model-option {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 11px;
  border-radius: 10px;
  cursor: pointer;
}

.model-option:hover,
.model-option.active {
  background: rgba(56, 189, 248, 0.16);
}

.model-option-name {
  color: var(--text);
  font-size: 14px;
  font-weight: 700;
}

.model-option-caption {
  color: var(--muted);
  font-size: 12px;
}

.results {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 0;
  width: 100%;
  height: 100%;
}

.results-sql-region {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.card-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}

.sub-title {
  margin: 8px 0 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--muted);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.field.grow {
  flex: 1;
  min-height: 0;
}

.work-question .textarea {
  flex: 1;
  min-height: 160px;
}

.dialog-composer {
  display: flex;
  flex-direction: column;
  gap: 0;
  min-width: 0;
  margin-top: 4px;
  padding: 0;
  border: 0;
  background: transparent;
  box-shadow: none;
}

.dialog-composer--generate {
  margin-top: 18px;
}

.dialog-composer:focus-within {
  box-shadow: none;
}

.dialog-composer-body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 206px;
  min-width: 0;
  padding: 14px 14px 10px;
  border-radius: 18px;
  border: 1px solid rgba(125, 211, 252, 0.2);
  background:
    radial-gradient(circle at 16% 0%, rgba(45, 212, 191, 0.12), transparent 35%),
    linear-gradient(180deg, rgba(20, 30, 48, 0.92), rgba(11, 18, 32, 0.92)),
    rgba(15, 23, 42, 0.92);
  box-shadow:
    0 18px 52px rgba(0, 0, 0, 0.3),
    inset 0 1px 0 rgba(255, 255, 255, 0.08);
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}

.dialog-composer:focus-within .dialog-composer-body {
  border-color: rgba(45, 212, 191, 0.56);
  box-shadow:
    0 18px 52px rgba(0, 0, 0, 0.34),
    0 0 0 3px rgba(45, 212, 191, 0.1),
    inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

.dialog-composer-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  margin-top: auto;
  padding-top: 12px;
}

.dialog-composer-tools,
.dialog-composer-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.dialog-composer-actions {
  flex: 0 1 auto;
  justify-content: flex-end;
}

.dialog-composer-tools {
  flex: 1 1 auto;
}

.composer-icon-btn {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  min-height: 44px;
  max-width: 100%;
  padding: 9px 15px 9px 10px;
  border-radius: 999px;
  border: 1px solid rgba(94, 234, 212, 0.32);
  background:
    linear-gradient(135deg, rgba(20, 184, 166, 0.22), rgba(14, 165, 233, 0.16)),
    rgba(8, 47, 73, 0.36);
  color: #ecfeff;
  font: inherit;
  font-size: 13px;
  font-weight: 800;
  cursor: pointer;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.08),
    0 8px 22px rgba(8, 47, 73, 0.14);
  transition:
    border-color 0.15s ease,
    background 0.15s ease,
    transform 0.15s ease,
    box-shadow 0.15s ease;
}

.composer-upload-icon {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 999px;
  background:
    linear-gradient(135deg, #22d3ee, #2dd4bf),
    #0f766e;
  color: #06202a;
  line-height: 1;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.42),
    0 7px 18px rgba(45, 212, 191, 0.24);
}

.composer-upload-icon svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.1;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.composer-icon-btn:hover {
  border-color: rgba(94, 234, 212, 0.46);
  background:
    linear-gradient(180deg, rgba(20, 184, 166, 0.18), rgba(15, 23, 42, 0.12)),
    rgba(255, 255, 255, 0.075);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.12),
    0 10px 26px rgba(20, 184, 166, 0.18);
  transform: translateY(-1px);
}

.dialog-composer-hint {
  min-width: 0;
  color: #94a3b8;
  font-size: 12px;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.question-field {
  min-height: 0;
  gap: 0;
  padding: 12px;
  border-radius: 20px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.04), transparent 38%),
    rgba(6, 8, 13, 0.68);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.055),
    0 12px 34px rgba(0, 0, 0, 0.26);
  overflow: visible;
}

.question-field--drag {
  border-color: rgba(45, 212, 191, 0.75);
  background:
    linear-gradient(180deg, rgba(45, 212, 191, 0.12), transparent 44%),
    rgba(6, 8, 13, 0.72);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.08),
    0 0 0 3px rgba(45, 212, 191, 0.16),
    0 12px 34px rgba(0, 0, 0, 0.26);
}

.question-field-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 0 0 10px;
}

.testcase-workspace-head {
  align-items: center;
  gap: 10px;
}

.test-lifecycle-strip {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 2px 9px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.18);
}

.test-lifecycle-strip--not-ready {
  border-bottom-color: rgba(245, 158, 11, 0.4);
}

.test-lifecycle-meta,
.test-lifecycle-stages,
.test-lifecycle-stage {
  display: flex;
  min-width: 0;
  align-items: center;
}

.test-lifecycle-meta {
  gap: 8px;
  overflow: hidden;
}

.test-lifecycle-meta strong {
  max-width: 240px;
  overflow: hidden;
  color: var(--text);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.test-lifecycle-meta span,
.test-lifecycle-meta code {
  color: var(--muted);
  font-size: 10px;
  white-space: nowrap;
}

.test-lifecycle-meta code {
  max-width: 160px;
  overflow: hidden;
  border: 0;
  padding: 0;
  background: transparent;
  text-overflow: ellipsis;
}

.test-lifecycle-stages {
  flex: 0 0 auto;
  gap: 10px;
}

.test-lifecycle-stage {
  gap: 5px;
  color: var(--muted);
  font-size: 11px;
  white-space: nowrap;
}

.test-lifecycle-stage i {
  width: 7px;
  height: 7px;
  flex: 0 0 7px;
  border: 1px solid rgba(148, 163, 184, 0.7);
  border-radius: 50%;
  background: transparent;
}

.test-lifecycle-stage--complete i { border-color: #22c55e; background: #22c55e; }
.test-lifecycle-stage--running i { border-color: #38bdf8; background: #38bdf8; box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.14); }
.test-lifecycle-stage--blocked i { border-color: #f59e0b; background: #f59e0b; }
.test-lifecycle-stage--skipped { opacity: 0.55; }

.testcase-tabs {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  padding-bottom: 2px;
  scrollbar-width: thin;
}

.testcase-tabs::-webkit-scrollbar {
  height: 4px;
}

.testcase-tabs::-webkit-scrollbar-thumb {
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.24);
}

.testcase-tab {
  flex: 0 0 auto;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: rgba(255, 255, 255, 0.06);
  color: var(--muted);
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.01em;
  line-height: 1.45;
  cursor: pointer;
  transition:
    background 0.15s ease,
    color 0.15s ease,
    border-color 0.15s ease,
    box-shadow 0.15s ease,
    opacity 0.15s ease;
}

.testcase-tab--generate {
  color: #7dd3fc;
  background: rgba(14, 165, 233, 0.14);
  border-color: rgba(56, 189, 248, 0.35);
}

.testcase-tab--upload {
  color: #fde68a;
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(251, 191, 36, 0.4);
}

.testcase-tab--execute {
  color: #d8b4fe;
  background: rgba(167, 139, 250, 0.14);
  border-color: rgba(192, 132, 252, 0.4);
}

.testcase-tab--reports {
  color: #f9a8d4;
  background: rgba(236, 72, 153, 0.14);
  border-color: rgba(244, 114, 182, 0.4);
}

.testcase-tab--data {
  color: #bef264;
  background: rgba(101, 163, 13, 0.14);
  border-color: rgba(163, 230, 53, 0.4);
}

.testcase-tab--recording {
  color: #c4b5fd;
  background: rgba(99, 102, 241, 0.15);
  border-color: rgba(129, 140, 248, 0.44);
}

.testcase-tab--monitor {
  color: #fdba74;
  background: rgba(249, 115, 22, 0.15);
  border-color: rgba(251, 146, 60, 0.4);
}

.testcase-tab--defect {
  color: #fca5a5;
  background: rgba(248, 113, 113, 0.14);
  border-color: rgba(248, 113, 113, 0.42);
}

.testcase-tab--knowledge {
  color: #86efac;
  background: rgba(34, 197, 94, 0.14);
  border-color: rgba(74, 222, 128, 0.45);
}

.testcase-tab--tools {
  color: #67e8f9;
  background: rgba(6, 182, 212, 0.14);
  border-color: rgba(103, 232, 249, 0.4);
}

.testcase-tab--direct {
  color: #a8b9cf;
  background: rgba(100, 116, 139, 0.16);
  border-color: rgba(148, 163, 184, 0.42);
}

.testcase-tab:not(.testcase-tab--active) {
  opacity: 0.72;
}

.testcase-tab:hover {
  opacity: 1;
  filter: brightness(1.06);
}

.testcase-tab--active.testcase-tab--generate {
  color: #e0f2fe;
  background: rgba(14, 165, 233, 0.28);
  border-color: rgba(125, 211, 252, 0.65);
  box-shadow: 0 0 0 1px rgba(56, 189, 248, 0.2);
}

.testcase-tab--active.testcase-tab--upload {
  color: #fef3c7;
  background: rgba(245, 158, 11, 0.3);
  border-color: rgba(252, 211, 77, 0.65);
  box-shadow: 0 0 0 1px rgba(251, 191, 36, 0.18);
}

.testcase-tab--active.testcase-tab--execute {
  color: #f3e8ff;
  background: rgba(167, 139, 250, 0.3);
  border-color: rgba(216, 180, 254, 0.65);
  box-shadow: 0 0 0 1px rgba(192, 132, 252, 0.2);
}

.testcase-tab--active.testcase-tab--reports {
  color: #fce7f3;
  background: rgba(236, 72, 153, 0.3);
  border-color: rgba(249, 168, 212, 0.65);
  box-shadow: 0 0 0 1px rgba(244, 114, 182, 0.2);
}

.testcase-tab--active.testcase-tab--data {
  color: #ecfccb;
  background: rgba(101, 163, 13, 0.3);
  border-color: rgba(190, 242, 100, 0.66);
  box-shadow: 0 0 0 1px rgba(163, 230, 53, 0.2);
}

.testcase-tab--active.testcase-tab--recording {
  color: #eef2ff;
  background: rgba(99, 102, 241, 0.3);
  border-color: rgba(196, 181, 253, 0.68);
  box-shadow: 0 0 0 1px rgba(129, 140, 248, 0.24);
}

.testcase-tab--active.testcase-tab--monitor {
  color: #ffedd5;
  background: rgba(249, 115, 22, 0.3);
  border-color: rgba(253, 186, 116, 0.65);
  box-shadow: 0 0 0 1px rgba(251, 146, 60, 0.2);
}

.testcase-tab--active.testcase-tab--defect {
  color: #fee2e2;
  background: rgba(248, 113, 113, 0.3);
  border-color: rgba(252, 165, 165, 0.65);
  box-shadow: 0 0 0 1px rgba(248, 113, 113, 0.2);
}

.testcase-tab--active.testcase-tab--knowledge {
  color: #ecfccb;
  background: rgba(34, 197, 94, 0.26);
  border-color: rgba(134, 239, 172, 0.62);
  box-shadow: 0 0 0 1px rgba(74, 222, 128, 0.22);
}

.testcase-tab--active.testcase-tab--tools {
  color: #ecfeff;
  background: rgba(6, 182, 212, 0.28);
  border-color: rgba(103, 232, 249, 0.65);
  box-shadow: 0 0 0 1px rgba(34, 211, 238, 0.2);
}

.testcase-tab--active.testcase-tab--direct {
  color: #e8eef7;
  background: rgba(100, 116, 139, 0.32);
  border-color: rgba(186, 198, 214, 0.55);
  box-shadow: 0 0 0 1px rgba(148, 163, 184, 0.18);
}

.question-field-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.question-file-input {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.question-attach-hint {
  margin: 0 0 8px;
}

.question-attach-hint strong {
  color: #c4d4f0;
  font-weight: 600;
}

.testcase-report-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 144px;
  padding: 14px;
  border: 1px solid rgba(244, 114, 182, 0.16);
  border-radius: 18px;
  background:
    radial-gradient(circle at top right, rgba(244, 114, 182, 0.12), transparent 36%),
    linear-gradient(180deg, rgba(15, 23, 42, 0.72), rgba(15, 23, 42, 0.54));
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.04),
    0 18px 40px rgba(2, 6, 23, 0.28);
}

.testcase-case-panel {
  margin-bottom: 10px;
  border-color: rgba(192, 132, 252, 0.18);
  background:
    radial-gradient(circle at top right, rgba(167, 139, 250, 0.12), transparent 36%),
    linear-gradient(180deg, rgba(15, 23, 42, 0.72), rgba(15, 23, 42, 0.54));
}

.test-data-panel {
  min-height: 0;
  margin-bottom: 10px;
  border-radius: 8px;
  border-color: rgba(163, 230, 53, 0.22);
  background: rgba(10, 16, 25, 0.72);
}

.test-data-head,
.test-data-toolbar,
.test-data-section-head,
.test-data-source-row,
.test-data-artifact-list > div,
.test-data-node-list > div {
  display: flex;
  min-width: 0;
  align-items: center;
}

.test-data-head,
.test-data-section-head {
  justify-content: space-between;
  gap: 12px;
}

.test-data-eyebrow {
  color: #a3e635;
  font-size: 10px;
  font-weight: 800;
}

.test-data-head h3 {
  margin: 3px 0 0;
  color: #f1f5f9;
  font-size: 18px;
  letter-spacing: 0;
}

.test-data-status {
  flex: 0 0 auto;
  padding: 3px 7px;
  border: 1px solid rgba(148, 163, 184, 0.3);
  border-radius: 6px;
  color: #a8b9cf;
  font-size: 11px;
  font-weight: 700;
}

.test-data-status--running {
  border-color: rgba(56, 189, 248, 0.46);
  color: #7dd3fc;
}

.test-data-status--awaiting_confirmation {
  border-color: rgba(251, 191, 36, 0.5);
  color: #fde68a;
}

.test-data-status--complete {
  border-color: rgba(74, 222, 128, 0.46);
  color: #86efac;
}

.test-data-status--blocked,
.test-data-status--error {
  border-color: rgba(248, 113, 113, 0.5);
  color: #fca5a5;
}

.test-data-toolbar {
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid rgba(148, 163, 184, 0.16);
}

.test-data-policy {
  margin: 0 0 5px;
  color: #94a3b8;
  font-size: 12px;
}

.test-data-recipes {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex-wrap: wrap;
}

.test-data-recipes > span {
  margin-right: 3px;
  color: #8fa2bb;
  font-size: 11px;
  font-weight: 700;
}

.test-data-recipes button {
  min-height: 30px;
  padding: 5px 11px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  border-radius: 6px;
  color: #cbd5e1;
  background: rgba(15, 23, 42, 0.54);
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

.test-data-recipes button:hover:not(:disabled),
.test-data-recipes button.active {
  border-color: rgba(163, 230, 53, 0.58);
  color: #d9f99d;
  background: rgba(77, 124, 15, 0.2);
}

.test-data-recipes button:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.test-data-context-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  margin: 0;
  overflow: hidden;
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-radius: 7px;
  background: rgba(148, 163, 184, 0.14);
}

.test-data-context-grid > div {
  min-width: 0;
  padding: 9px 10px;
  background: rgba(10, 16, 25, 0.94);
}

.test-data-context-grid dt {
  margin: 0 0 4px;
  color: #7f91a8;
  font-size: 10px;
  font-weight: 700;
}

.test-data-context-grid dd {
  margin: 0;
  overflow: hidden;
  color: #dbe5f1;
  font-size: 12px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.test-data-section {
  display: grid;
  gap: 8px;
  padding-top: 11px;
  border-top: 1px solid rgba(148, 163, 184, 0.16);
}

.test-data-section-head > div {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.test-data-section-head strong {
  color: #e2e8f0;
  font-size: 13px;
}

.test-data-section-head span {
  color: #8fa2bb;
  font-size: 11px;
  overflow-wrap: anywhere;
}

.test-data-source-list,
.test-data-artifact-list,
.test-data-node-list,
.test-data-preview-list {
  display: grid;
  gap: 5px;
}

.test-data-preview-row {
  display: grid;
  gap: 7px;
  min-width: 0;
  padding: 9px 0;
  border-bottom: 1px solid rgba(148, 163, 184, 0.12);
}

.test-data-preview-row:last-child {
  border-bottom: 0;
}

.test-data-preview-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}

.test-data-preview-meta strong {
  color: #dbe5f1;
  font-size: 12px;
}

.test-data-preview-meta span,
.test-data-preview-meta code {
  color: #a3e635;
  font-size: 10px;
}

.test-data-preview-url {
  color: #7dd3fc;
  font-size: 10px;
  overflow-wrap: anywhere;
}

.test-data-preview-row pre {
  max-height: 260px;
  margin: 0;
  overflow: auto;
  padding: 9px 10px;
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-radius: 6px;
  color: #cbd5e1;
  background: rgba(2, 6, 23, 0.5);
  font: 11px/1.55 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.test-data-source-row {
  display: grid;
  grid-template-columns: 8px minmax(0, 1fr) auto 42px;
  gap: 8px;
  color: #cbd5e1;
  font-size: 11px;
}

.test-data-source-row i,
.test-data-artifact-list i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #64748b;
}

.test-data-source-row i.test-data-source-dot--ok,
.test-data-artifact-list > div.ready i {
  background: #22c55e;
}

.test-data-source-row i.test-data-source-dot--unavailable,
.test-data-source-row i.test-data-source-dot--stale {
  background: #f59e0b;
}

.test-data-source-row code,
.test-data-source-row small,
.test-data-artifact-list code,
.test-data-node-list code,
.test-data-node-list small {
  color: #8fa2bb;
  font-size: 10px;
}

.test-data-source-row code,
.test-data-artifact-list code,
.test-data-node-list code {
  border: 0;
  padding: 0;
  background: transparent;
}

.test-data-artifact-list {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.test-data-artifact-list > div {
  display: grid;
  grid-template-columns: 8px minmax(0, 1fr) auto;
  gap: 7px;
  min-width: 0;
  color: #a8b9cf;
  font-size: 11px;
}

.test-data-node-list > div {
  display: grid;
  grid-template-columns: minmax(120px, 0.8fr) 90px minmax(160px, 1.2fr);
  gap: 10px;
  align-items: start;
  color: #cbd5e1;
  font-size: 11px;
}

.test-data-node-list span,
.test-data-node-list small {
  min-width: 0;
  overflow-wrap: anywhere;
}

.test-data-confirm {
  display: grid;
  grid-template-columns: minmax(220px, 1fr) minmax(260px, 1.4fr) auto;
  align-items: center;
  gap: 10px;
  padding-top: 11px;
  border-top: 1px solid rgba(251, 191, 36, 0.34);
}

.test-data-confirm label {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #fde68a;
  font-size: 12px;
  line-height: 1.4;
}

.test-data-confirm input[type='checkbox'] {
  width: 16px;
  height: 16px;
  accent-color: #65a30d;
}

.test-data-confirm .textarea {
  min-height: 38px;
  resize: vertical;
}

@media (max-width: 840px) {
  .test-data-context-grid,
  .test-data-artifact-list {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .test-data-confirm {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 560px) {
  .test-data-toolbar {
    align-items: stretch;
    flex-direction: column;
  }

  .test-data-context-grid,
  .test-data-artifact-list,
  .test-data-node-list > div {
    grid-template-columns: 1fr;
  }

  .test-data-source-row {
    grid-template-columns: 8px minmax(0, 1fr) auto;
  }

  .test-data-source-row small {
    display: none;
  }
}

.service-test-config,
.service-test-readiness,
.service-test-pending {
  padding: 12px;
  border: 1px solid rgba(148, 163, 184, 0.2);
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.46);
}

.service-test-config-row {
  display: flex;
  align-items: flex-end;
  gap: 12px;
  flex-wrap: wrap;
}

.service-test-control {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.service-test-control > span {
  color: #a8b9cf;
  font-size: 12px;
  font-weight: 700;
}

.service-test-segmented {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border: 1px solid rgba(148, 163, 184, 0.24);
  border-radius: 7px;
  background: rgba(2, 6, 23, 0.34);
}

.service-test-segmented button {
  min-height: 30px;
  padding: 5px 10px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: #9fb0c6;
  font: inherit;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

.service-test-segmented button.active {
  background: #2563eb;
  color: #fff;
}

.service-test-select {
  width: 112px;
}

.service-test-scope {
  flex: 1 1 320px;
  align-self: stretch;
  align-content: center;
  padding: 0 8px;
}

.service-test-scope strong {
  color: #e2e8f0;
  font-size: 13px;
}

.service-test-scope small {
  color: #8fa2bb;
  font-size: 11px;
  line-height: 1.45;
}

.service-test-select .control {
  min-height: 38px;
}

.service-test-readiness-head,
.service-test-pending-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.service-test-readiness-head > div {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.service-test-readiness-head strong {
  color: #e2e8f0;
}

.service-test-readiness-head span {
  color: #94a3b8;
  font-size: 12px;
}

.service-test-check-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
  gap: 6px 14px;
  margin: 12px 0 0;
  padding: 0;
  list-style: none;
}

.service-test-check-list li {
  display: grid;
  grid-template-columns: 10px minmax(100px, auto) 1fr;
  align-items: start;
  gap: 7px;
  min-width: 0;
  color: #fca5a5;
}

.service-test-check-list li.ready {
  color: #86efac;
}

.service-test-check-list strong {
  font-size: 12px;
}

.service-test-check-list small {
  min-width: 0;
  color: #94a3b8;
  overflow-wrap: anywhere;
}

.service-test-check-dot {
  width: 7px;
  height: 7px;
  margin-top: 7px;
  border-radius: 50%;
  background: currentColor;
}

.service-test-pending {
  display: grid;
  gap: 10px;
  border-color: rgba(251, 191, 36, 0.4);
  background: rgba(120, 53, 15, 0.16);
}

.service-test-pending-label {
  color: #fbbf24;
  font-size: 11px;
  font-weight: 800;
}

.service-test-pending h4 {
  margin: 3px 0 4px;
  color: #f8fafc;
  font-size: 15px;
}

.service-test-pending p,
.service-test-pending code {
  margin: 0;
  color: #cbd5e1;
  overflow-wrap: anywhere;
}

@media (max-width: 720px) {
  .service-test-config-row {
    align-items: stretch;
  }

  .service-test-control,
  .service-test-select,
  .service-test-segmented {
    width: 100%;
  }

  .service-test-segmented button {
    flex: 1 1 0;
  }

  .service-test-check-list {
    grid-template-columns: 1fr;
  }
}

.defect-submit-panel {
  gap: 14px;
  min-height: 0;
  border-color: rgba(125, 211, 252, 0.18);
  background:
    radial-gradient(circle at top right, rgba(56, 189, 248, 0.12), transparent 34%),
    linear-gradient(180deg, rgba(15, 23, 42, 0.68), rgba(15, 23, 42, 0.5));
}

.script-recording-panel {
  gap: 14px;
  min-height: 0;
  border-color: rgba(196, 181, 253, 0.2);
  background:
    radial-gradient(circle at top right, rgba(129, 140, 248, 0.16), transparent 34%),
    linear-gradient(180deg, rgba(15, 23, 42, 0.7), rgba(15, 23, 42, 0.52));
}

.knowledge-workspace-panel,
.knowledge-ingest-panel {
  gap: 14px;
  min-height: 0;
  border-color: rgba(52, 211, 153, 0.2);
  background:
    radial-gradient(circle at top right, rgba(16, 185, 129, 0.14), transparent 34%),
    linear-gradient(180deg, rgba(15, 23, 42, 0.68), rgba(15, 23, 42, 0.5));
}

.knowledge-workspace-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  min-width: 0;
}

.knowledge-workspace-head h3 {
  margin: 0 0 6px;
  color: #d1fae5;
  font-size: 20px;
  font-weight: 700;
}

.knowledge-workspace-head p {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.45;
}

.knowledge-mode-toggle {
  display: inline-flex;
  flex: 0 0 auto;
  gap: 4px;
  padding: 4px;
  border: 1px solid rgba(52, 211, 153, 0.22);
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.5);
}

.knowledge-mode-toggle button {
  min-height: 30px;
  padding: 5px 10px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: #a8b9cf;
  font: inherit;
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
}

.knowledge-mode-toggle button.active {
  background: rgba(16, 185, 129, 0.26);
  color: #ecfdf5;
}

.defect-mode-toggle {
  border-color: rgba(56, 189, 248, 0.24);
}

.defect-mode-toggle button.active {
  background: rgba(14, 165, 233, 0.26);
  color: #e0f2fe;
}

.monitor-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 220px;
  padding: 14px;
  border: 1px solid rgba(251, 146, 60, 0.22);
  border-radius: 16px;
  background: rgba(15, 23, 42, 0.42);
}

.monitor-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.monitor-head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
}

.monitor-service-state {
  color: var(--muted);
  font-size: 12px;
  font-weight: 800;
  white-space: nowrap;
}

.monitor-service-state--ok {
  color: #34d399;
}

.monitor-head h3,
.monitor-card-head h4 {
  margin: 0 0 6px;
  color: #ffedd5;
}

.monitor-head p {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}

.monitor-launch-row {
  display: flex;
  gap: 10px;
  align-items: center;
}

.monitor-context-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid rgba(56, 189, 248, 0.24);
  border-radius: 12px;
  background: rgba(8, 47, 73, 0.22);
}

.monitor-context-form {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(280px, 0.65fr);
  gap: 12px;
  align-items: stretch;
}

.monitor-suggestion-panel {
  grid-column: 1 / -1;
  display: grid;
  gap: 8px;
  padding: 10px;
  border: 1px solid rgba(251, 191, 36, 0.2);
  border-radius: 10px;
  background: rgba(69, 26, 3, 0.18);
}

.monitor-suggestion-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  color: #fde68a;
  font-size: 12px;
  font-weight: 900;
}

.monitor-auto-context-state {
  display: grid;
  gap: 4px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid rgba(251, 191, 36, 0.16);
  background: rgba(15, 23, 42, 0.36);
  color: #fed7aa;
  font-size: 12px;
  line-height: 1.45;
}

.monitor-auto-context-state span {
  font-weight: 800;
}

.monitor-auto-context-state--ready {
  color: #86efac;
}

.monitor-auto-context-state small {
  color: #fcd34d;
  font-size: 11px;
  word-break: break-word;
}

.monitor-suggestion {
  display: grid;
  gap: 4px;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid rgba(251, 191, 36, 0.18);
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.42);
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.monitor-suggestion:hover {
  border-color: rgba(251, 191, 36, 0.45);
  background: rgba(120, 53, 15, 0.24);
}

.monitor-suggestion strong {
  color: #fffbeb;
  font-size: 12px;
}

.monitor-suggestion span {
  color: #fcd34d;
  font-size: 11px;
  word-break: break-word;
}

.monitor-user-input {
  min-width: 180px;
}

.monitor-test-picker,
.monitor-selected-test {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 10px;
  border: 1px solid rgba(56, 189, 248, 0.2);
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.34);
}

.monitor-test-picker {
  grid-column: 1 / 2;
}

.monitor-selected-test {
  grid-column: 2 / 3;
  align-self: stretch;
}

.monitor-test-picker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

.monitor-test-picker-head div {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.monitor-test-picker-head strong,
.monitor-selected-test-head span {
  color: #bae6fd;
  font-size: 12px;
  font-weight: 900;
}

.monitor-test-picker-head span {
  color: var(--muted);
  font-size: 11px;
}

.monitor-test-search {
  max-width: 360px;
  min-width: 220px;
}

.monitor-test-list {
  display: grid;
  gap: 8px;
  max-height: 340px;
  overflow: auto;
  padding-right: 2px;
  scrollbar-width: none;
}

.monitor-test-list::-webkit-scrollbar {
  width: 0;
  height: 0;
}

.monitor-test-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(220px, auto);
  gap: 12px;
  align-items: center;
  width: 100%;
  min-height: 72px;
  padding: 10px 12px;
  border: 1px solid rgba(148, 163, 184, 0.18);
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.38);
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.monitor-test-row:hover {
  border-color: rgba(56, 189, 248, 0.42);
  background: rgba(8, 47, 73, 0.28);
}

.monitor-test-row--active {
  border-color: rgba(56, 189, 248, 0.72);
  background: rgba(8, 47, 73, 0.48);
  box-shadow: 0 0 0 2px rgba(14, 165, 233, 0.16);
}

.monitor-test-main {
  display: grid;
  gap: 5px;
  min-width: 0;
}

.monitor-test-main strong {
  color: #f8fafc;
  font-size: 13px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.monitor-test-main small {
  color: var(--muted);
  font-size: 11px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.monitor-test-meta,
.monitor-selected-test-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.monitor-test-meta {
  justify-content: flex-end;
}

.monitor-test-meta span,
.monitor-selected-test-meta span {
  padding: 4px 7px;
  border: 1px solid rgba(125, 211, 252, 0.18);
  border-radius: 999px;
  background: rgba(8, 47, 73, 0.24);
  color: #bae6fd;
  font-size: 11px;
  font-weight: 800;
  line-height: 1.2;
  white-space: nowrap;
}

.monitor-selected-test-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.monitor-selected-test-head strong {
  color: #f8fafc;
  font-size: 12px;
}

.monitor-selected-test p {
  margin: 0;
  color: #e0f2fe;
  font-size: 13px;
  font-weight: 800;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.monitor-active-context {
  display: grid;
  grid-template-columns: minmax(280px, 1.25fr) minmax(180px, 0.55fr) minmax(260px, 0.9fr) auto;
  gap: 14px;
  align-items: center;
}

.monitor-active-case,
.monitor-active-step {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.monitor-active-case strong {
  color: #f8fafc;
  font-size: 16px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.monitor-active-step strong {
  color: #e0f2fe;
  font-size: 14px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.monitor-active-case-id,
.monitor-active-step > span {
  color: #7dd3fc;
  font-size: 12px;
  font-weight: 900;
}

.monitor-active-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-content: center;
}

.monitor-active-meta span,
.monitor-context-summary span {
  display: block;
  color: #bae6fd;
  font-size: 12px;
  font-weight: 800;
}

.monitor-active-meta span {
  padding: 4px 7px;
  border-radius: 6px;
  background: rgba(8, 47, 73, 0.34);
  border: 1px solid rgba(125, 211, 252, 0.14);
}

.monitor-context-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.monitor-context-summary span {
  padding: 3px 6px;
  border-radius: 5px;
  background: rgba(8, 47, 73, 0.24);
}

.monitor-evidence-kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(100px, 1fr));
  gap: 8px;
}

.monitor-evidence-kpis span {
  padding: 8px;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.18);
  background: rgba(15, 23, 42, 0.42);
  color: #e0f2fe;
  font-size: 12px;
  font-weight: 800;
  text-align: center;
}

@media (max-width: 860px) {
  .monitor-context-form,
  .monitor-active-context {
    grid-template-columns: 1fr;
  }

  .monitor-test-picker,
  .monitor-selected-test {
    grid-column: 1 / -1;
  }

  .monitor-test-picker-head,
  .monitor-launch-row {
    flex-direction: column;
    align-items: stretch;
  }

  .monitor-test-search {
    max-width: none;
    min-width: 0;
  }

  .monitor-test-row {
    grid-template-columns: 1fr;
  }

  .monitor-test-meta {
    justify-content: flex-start;
  }

  .monitor-evidence-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .monitor-investigation-head,
  .monitor-investigation-result-head {
    flex-direction: column;
  }

  .monitor-investigation-head .btn {
    width: 100%;
  }
}

.utility-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 180px;
  padding: 16px;
  border: 1px solid rgba(34, 211, 238, 0.2);
  border-radius: 16px;
  background:
    radial-gradient(circle at top right, rgba(34, 211, 238, 0.11), transparent 34%),
    rgba(15, 23, 42, 0.42);
}

.utility-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.utility-head h3 {
  margin: 0 0 6px;
  color: #cffafe;
}

.utility-head p {
  margin: 0;
  max-width: 720px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}

.timestamp-tool-section,
.lookup-tool-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.lookup-tool-section-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
}

.lookup-tool-section-head h4 {
  margin: 0;
  color: #f8fafc;
  font-size: 18px;
  line-height: 1.35;
}

.lookup-tool-section-head p {
  margin: 4px 0 0;
  color: #94a3b8;
  font-size: 12px;
  line-height: 1.55;
}

.user-group-tool-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px;
  border: 1px solid rgba(52, 211, 153, 0.28);
  border-radius: 8px;
  background: rgba(6, 31, 35, 0.64);
  box-shadow: inset 4px 0 0 rgba(52, 211, 153, 0.72);
}

.user-group-tool-head,
.user-group-query,
.user-group-summary,
.user-group-environment-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}

.user-group-tool-head > div:first-child {
  min-width: 0;
}

.user-group-tool-kicker {
  display: block;
  margin-bottom: 5px;
  color: #6ee7b7;
  font-size: 10px;
  font-weight: 900;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.user-group-tool-head h4 {
  margin: 0;
  color: #f0fdf4;
  font-size: 20px;
  line-height: 1.3;
}

.user-group-tool-head p {
  margin: 4px 0 0;
  color: #a7f3d0;
  font-size: 12px;
  line-height: 1.5;
}

.user-group-environment-badges {
  display: flex;
  align-items: center;
  flex: 0 0 auto;
}

.user-group-environment-badge {
  display: inline-grid;
  place-items: center;
  width: 48px;
  height: 30px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 900;
}

.user-group-environment-badge--sit {
  border: 1px solid rgba(45, 212, 191, 0.5);
  background: rgba(13, 148, 136, 0.2);
  color: #99f6e4;
}

.user-group-environment-badge--uat {
  border: 1px solid rgba(251, 191, 36, 0.5);
  background: rgba(180, 83, 9, 0.18);
  color: #fde68a;
}

.user-group-environment-link {
  width: 24px;
  height: 1px;
  background: rgba(148, 163, 184, 0.45);
}

.user-group-query {
  align-items: flex-end;
  padding: 12px;
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-radius: 8px;
  background: rgba(2, 6, 23, 0.38);
}

.user-group-query-field {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
}

.user-group-query-input {
  min-height: 44px;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 17px;
  font-weight: 800;
}

.user-group-submit {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex: 0 0 128px;
  min-height: 44px;
  padding: 8px 16px;
  border: 1px solid #34d399;
  border-radius: 7px;
  background: #059669;
  color: #ffffff;
  font: inherit;
  font-size: 13px;
  font-weight: 900;
  cursor: pointer;
}

.user-group-submit:hover:not(:disabled) {
  background: #10b981;
}

.user-group-submit:disabled {
  cursor: wait;
  opacity: 0.68;
}

.user-group-error,
.user-group-environment-warning,
.user-group-environment-error {
  margin: 0;
  padding: 9px 11px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.5;
}

.user-group-error,
.user-group-environment-error {
  border: 1px solid rgba(251, 113, 133, 0.34);
  background: rgba(159, 18, 57, 0.18);
  color: #fecdd3;
}

.user-group-environment-warning {
  border: 1px solid rgba(251, 191, 36, 0.3);
  background: rgba(146, 64, 14, 0.16);
  color: #fde68a;
}

.user-group-loading,
.user-group-empty {
  display: flex;
  align-items: center;
  gap: 13px;
  min-height: 82px;
  padding: 14px;
  border: 1px dashed rgba(110, 231, 183, 0.28);
  border-radius: 8px;
  background: rgba(2, 6, 23, 0.24);
}

.user-group-loading {
  flex-direction: column;
  align-items: stretch;
}

.user-group-loading-copy {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}

.user-group-loading-copy strong,
.user-group-empty strong {
  color: #ecfdf5;
  font-size: 14px;
}

.user-group-loading-copy span,
.user-group-empty p {
  color: #94a3b8;
  font-size: 12px;
}

.user-group-loading-track {
  height: 4px;
  overflow: hidden;
  border-radius: 4px;
  background: rgba(148, 163, 184, 0.16);
}

.user-group-loading-track span {
  display: block;
  width: 38%;
  height: 100%;
  border-radius: inherit;
  background: #34d399;
  animation: user-group-loading 1.2s ease-in-out infinite;
}

@keyframes user-group-loading {
  from { transform: translateX(-110%); }
  to { transform: translateX(280%); }
}

.user-group-empty-mark {
  display: grid;
  place-items: center;
  flex: 0 0 44px;
  width: 44px;
  height: 44px;
  border: 1px solid rgba(52, 211, 153, 0.38);
  border-radius: 7px;
  background: rgba(5, 150, 105, 0.15);
  color: #6ee7b7;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px;
  font-weight: 900;
}

.user-group-empty p {
  margin: 4px 0 0;
}

.user-group-summary {
  align-items: stretch;
  padding: 12px 0;
  border-top: 1px solid rgba(148, 163, 184, 0.15);
  border-bottom: 1px solid rgba(148, 163, 184, 0.15);
}

.user-group-summary-identity {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 3px;
  min-width: 150px;
}

.user-group-summary-identity span,
.user-group-result-filter span,
.user-group-comparison span {
  color: #94a3b8;
  font-size: 10px;
  font-weight: 800;
}

.user-group-summary-identity strong {
  color: #f8fafc;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 18px;
}

.user-group-summary-identity small {
  color: #64748b;
  font-size: 10px;
}

.user-group-comparison {
  display: grid;
  grid-template-columns: repeat(3, minmax(72px, 1fr));
  flex: 1 1 auto;
  max-width: 420px;
  border-left: 1px solid rgba(148, 163, 184, 0.15);
  border-right: 1px solid rgba(148, 163, 184, 0.15);
}

.user-group-comparison div {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-width: 0;
}

.user-group-comparison strong {
  color: #d1fae5;
  font-size: 21px;
}

.user-group-result-filter {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 5px;
  flex: 0 1 220px;
  min-width: 150px;
}

.user-group-result-filter input {
  width: 100%;
  min-height: 34px;
  padding: 7px 9px;
  border: 1px solid rgba(148, 163, 184, 0.25);
  border-radius: 6px;
  outline: 0;
  background: rgba(2, 6, 23, 0.5);
  color: #f8fafc;
  font: inherit;
  font-size: 12px;
}

.user-group-result-filter input:focus {
  border-color: #34d399;
}

.user-group-environment-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px;
  min-width: 0;
}

.user-group-environment-result {
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
}

.user-group-environment-head {
  min-height: 50px;
  padding: 0 2px 9px;
  border-bottom: 2px solid rgba(148, 163, 184, 0.18);
}

.user-group-environment-result--sit .user-group-environment-head {
  border-bottom-color: rgba(45, 212, 191, 0.56);
}

.user-group-environment-result--uat .user-group-environment-head {
  border-bottom-color: rgba(251, 191, 36, 0.56);
}

.user-group-environment-head > div:first-child,
.user-group-environment-meta {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.user-group-environment-head > div:first-child > span {
  color: #94a3b8;
  font-size: 10px;
  font-weight: 900;
}

.user-group-environment-head strong {
  color: #f8fafc;
  font-size: 16px;
}

.user-group-environment-meta {
  align-items: flex-end;
  color: #64748b;
  font-size: 10px;
}

.user-group-match-list {
  max-height: 420px;
  overflow: auto;
  border-bottom: 1px solid rgba(148, 163, 184, 0.12);
  scrollbar-color: rgba(110, 231, 183, 0.34) transparent;
}

.user-group-match-row {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr) 38px;
  align-items: start;
  gap: 10px;
  min-height: 58px;
  padding: 10px 4px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.11);
}

.user-group-match-row:last-child {
  border-bottom: 0;
}

.user-group-match-id {
  color: #6ee7b7;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px;
  font-weight: 900;
}

.user-group-environment-result--uat .user-group-match-id {
  color: #fcd34d;
}

.user-group-match-copy {
  min-width: 0;
}

.user-group-match-copy strong {
  display: block;
  color: #e2e8f0;
  font-size: 13px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.user-group-match-copy p {
  display: -webkit-box;
  margin: 3px 0 0;
  overflow: hidden;
  color: #64748b;
  font-size: 10px;
  line-height: 1.45;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.user-group-match-type {
  display: inline-flex;
  justify-content: center;
  padding: 2px 4px;
  border: 1px solid rgba(148, 163, 184, 0.22);
  border-radius: 4px;
  color: #94a3b8;
  font-size: 9px;
  font-weight: 800;
}

.user-group-match-type--realtime {
  border-color: rgba(52, 211, 153, 0.3);
  color: #6ee7b7;
}

.user-group-match-empty {
  display: grid;
  place-items: center;
  min-height: 110px;
  color: #64748b;
  font-size: 12px;
  text-align: center;
}

.timestamp-tool-section {
  padding: 16px;
  border-radius: 16px;
  border: 1px solid rgba(125, 211, 252, 0.22);
  background:
    radial-gradient(circle at 18% 0%, rgba(59, 130, 246, 0.2), transparent 32%),
    linear-gradient(135deg, rgba(14, 165, 233, 0.16), rgba(15, 23, 42, 0.42) 44%, rgba(20, 184, 166, 0.1));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
}

.timestamp-mini-btn {
  flex: 0 0 auto;
  min-height: 34px;
  padding: 6px 12px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.36);
  background: rgba(8, 47, 73, 0.52);
  color: #cffafe;
  font: inherit;
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
}

.timestamp-mini-btn:hover {
  border-color: rgba(165, 243, 252, 0.72);
  background: rgba(14, 116, 144, 0.42);
}

.timestamp-hero-card {
  display: grid;
  grid-template-columns: minmax(0, 0.88fr) minmax(420px, 1.12fr);
  gap: 12px;
  padding: 14px;
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.18);
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.08), rgba(255, 255, 255, 0.025)),
    rgba(2, 6, 23, 0.34);
}

.timestamp-live,
.timestamp-value-tile,
.timestamp-tool-card,
.timestamp-convert-result {
  border-radius: 12px;
  border: 1px solid rgba(148, 163, 184, 0.16);
  background: rgba(2, 6, 23, 0.38);
}

.timestamp-live {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 8px;
  min-width: 0;
  padding: 16px;
}

.timestamp-kicker {
  color: #67e8f9;
  font-size: 11px;
  font-weight: 900;
  letter-spacing: 0.11em;
  text-transform: uppercase;
}

.timestamp-live strong,
.timestamp-convert-result strong {
  color: #f8fafc;
  font-size: 24px;
  line-height: 1.22;
  word-break: break-word;
}

.timestamp-live small,
.timestamp-card-title small {
  color: #94a3b8;
  font-size: 12px;
  line-height: 1.45;
}

.timestamp-live-values,
.timestamp-result-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.78fr) minmax(0, 1.22fr);
  gap: 10px;
}

.timestamp-value-tile {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 8px;
  min-width: 0;
  padding: 14px;
}

.timestamp-value-tile span,
.timestamp-result span,
.timestamp-card-title span {
  color: #bae6fd;
  font-size: 12px;
  font-weight: 800;
}

.timestamp-value-tile button,
.timestamp-result,
.timestamp-convert-meta button {
  min-width: 0;
  border: 0;
  border-radius: 9px;
  background: rgba(15, 23, 42, 0.46);
  color: #ecfeff;
  font: inherit;
  cursor: pointer;
  text-align: left;
}

.timestamp-value-tile button {
  padding: 0;
  background: transparent;
  color: #f8fafc;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 26px;
  font-weight: 900;
  line-height: 1.15;
  overflow-wrap: anywhere;
  word-break: break-word;
  cursor: copy;
}

.timestamp-value-tile button:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.timestamp-value-tile--wide button {
  font-size: 24px;
}

.timestamp-tool-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.95fr) minmax(0, 1.05fr);
  gap: 12px;
}

.timestamp-tool-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: 14px;
}

.timestamp-card-title {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

.timestamp-picker-shell {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.timestamp-picker-trigger {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  width: 100%;
  min-height: 78px;
  padding: 14px 16px;
  border-radius: 14px;
  border: 1px solid rgba(125, 211, 252, 0.28);
  background:
    radial-gradient(circle at top right, rgba(34, 211, 238, 0.12), transparent 36%),
    linear-gradient(180deg, rgba(255, 255, 255, 0.075), rgba(255, 255, 255, 0.025)),
    rgba(8, 18, 34, 0.74);
  color: #f8fafc;
  font: inherit;
  text-align: left;
  cursor: pointer;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

.timestamp-trigger-main {
  display: block;
  min-width: 0;
  font-size: 18px;
  font-weight: 900;
  line-height: 1.25;
  overflow-wrap: anywhere;
}

.timestamp-trigger-sub {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.timestamp-trigger-sub span,
.timestamp-chip-copy {
  display: inline-flex;
  max-width: 100%;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid rgba(103, 232, 249, 0.18);
  background: rgba(15, 23, 42, 0.38);
  color: #bae6fd;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px;
  font-weight: 800;
  line-height: 1.35;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.timestamp-chip-copy {
  border: 1px solid rgba(103, 232, 249, 0.18);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, color 0.15s ease;
}

.timestamp-chip-copy:hover {
  border-color: rgba(125, 211, 252, 0.72);
  background: rgba(14, 116, 144, 0.34);
  color: #ecfeff;
}

.timestamp-picker-trigger:hover,
.timestamp-picker-trigger--open {
  border-color: rgba(125, 211, 252, 0.72);
  background:
    radial-gradient(circle at top right, rgba(34, 211, 238, 0.2), transparent 38%),
    linear-gradient(180deg, rgba(56, 189, 248, 0.16), rgba(255, 255, 255, 0.035)),
    rgba(8, 18, 34, 0.82);
}

.timestamp-picker-popover {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(100% + 8px);
  z-index: 25;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: min(760px, 88vw);
  padding: 12px;
  border-radius: 18px;
  border: 1px solid rgba(148, 163, 184, 0.2);
  background:
    radial-gradient(circle at top left, rgba(56, 189, 248, 0.14), transparent 30%),
    linear-gradient(135deg, #111827, #0b1220 58%, #0f172a);
  box-shadow:
    0 24px 60px rgba(0, 0, 0, 0.52),
    inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

.timestamp-picker-layout {
  display: grid;
  grid-template-columns: minmax(310px, 1fr) minmax(240px, 0.72fr);
  gap: 12px;
  align-items: stretch;
}

.timestamp-calendar-panel,
.timestamp-time-panel {
  min-width: 0;
  padding: 14px;
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.14);
  background: rgba(255, 255, 255, 0.045);
}

.timestamp-calendar-head,
.timestamp-picker-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.timestamp-calendar-head strong {
  color: #f8fafc;
  font-size: 18px;
  font-weight: 900;
  line-height: 1.3;
}

.timestamp-calendar-nav,
.timestamp-picker-actions button {
  min-height: 32px;
  padding: 6px 11px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.24);
  background: rgba(15, 23, 42, 0.44);
  color: #cffafe;
  font: inherit;
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
}

.timestamp-calendar-nav:hover,
.timestamp-picker-actions button:hover {
  border-color: rgba(125, 211, 252, 0.58);
  background: rgba(14, 116, 144, 0.3);
}

.timestamp-weekdays,
.timestamp-calendar-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 7px;
}

.timestamp-weekdays {
  margin-top: 12px;
}

.timestamp-weekdays span {
  color: #94a3b8;
  font-size: 11px;
  font-weight: 900;
  text-align: center;
}

.timestamp-day {
  display: grid;
  place-items: center;
  aspect-ratio: 1;
  min-width: 0;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.08);
  background: rgba(15, 23, 42, 0.28);
  color: #e2e8f0;
  font: inherit;
  font-size: 14px;
  font-weight: 800;
  cursor: pointer;
  transition:
    transform 0.12s ease,
    background 0.12s ease,
    border-color 0.12s ease,
    color 0.12s ease;
}

.timestamp-day:hover {
  border-color: rgba(125, 211, 252, 0.5);
  background: rgba(14, 116, 144, 0.28);
  transform: translateY(-1px);
}

.timestamp-day--outside {
  color: #64748b;
  background: rgba(15, 23, 42, 0.12);
}

.timestamp-day--today {
  border-color: rgba(251, 191, 36, 0.56);
  color: #fde68a;
}

.timestamp-day--selected {
  border-color: rgba(125, 211, 252, 0.85);
  background: linear-gradient(135deg, #0ea5e9, #14b8a6);
  color: #ffffff;
  box-shadow: 0 10px 24px rgba(14, 165, 233, 0.32);
}

.timestamp-time-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.timestamp-time-preview {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 12px;
  border-radius: 12px;
  background: rgba(2, 6, 23, 0.34);
}

.timestamp-time-preview strong {
  color: #f8fafc;
  font-size: 18px;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.timestamp-time-row {
  display: grid;
  grid-template-columns: 1fr;
  gap: 10px;
}

.timestamp-time-row label {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid rgba(103, 232, 249, 0.16);
  background: rgba(2, 6, 23, 0.3);
}

.timestamp-time-row span {
  color: #bae6fd;
  font-size: 12px;
  font-weight: 900;
}

.timestamp-time-row input {
  min-width: 0;
  width: 100%;
  border: 0;
  outline: 0;
  background: transparent;
  color: #f8fafc;
  font: inherit;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 22px;
  font-weight: 900;
}

.timestamp-picker-stamps {
  display: grid;
  gap: 8px;
}

.timestamp-picker-stamps button {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid rgba(103, 232, 249, 0.16);
  background: rgba(15, 23, 42, 0.36);
  color: #f8fafc;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.timestamp-picker-stamps button:hover {
  border-color: rgba(125, 211, 252, 0.52);
  background: rgba(14, 116, 144, 0.24);
}

.timestamp-picker-stamps span {
  color: #94a3b8;
  font-size: 11px;
  font-weight: 900;
}

.timestamp-picker-stamps strong {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 15px;
  line-height: 1.25;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.timestamp-picker-actions {
  justify-content: flex-end;
}

.timestamp-field,
.timestamp-unit-field {
  margin: 0;
  min-width: 0;
}

.timestamp-input {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
}

.timestamp-result {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 12px;
  border: 1px solid rgba(103, 232, 249, 0.18);
}

.timestamp-value-tile button:hover,
.timestamp-result:hover,
.timestamp-convert-meta button:hover {
  color: #ffffff;
  filter: brightness(1.08);
}

.timestamp-copy-notice {
  margin: -2px 0 0;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid rgba(52, 211, 153, 0.28);
  background: rgba(6, 78, 59, 0.34);
  color: #bbf7d0;
  font-size: 12px;
  font-weight: 700;
}

.timestamp-result strong {
  color: #f8fafc;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 18px;
  line-height: 1.25;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.timestamp-convert-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 128px;
  gap: 10px;
  align-items: end;
}

.timestamp-convert-result {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 118px;
  padding: 14px;
}

.timestamp-convert-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.timestamp-convert-meta button {
  max-width: 100%;
  padding: 6px 9px;
  border: 1px solid rgba(103, 232, 249, 0.18);
  color: #cffafe;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px;
  line-height: 1.4;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.lookup-tool-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.lookup-tool-card {
  display: grid;
  grid-template-columns: minmax(220px, 0.92fr) minmax(180px, 1fr);
  align-items: stretch;
  gap: 12px;
  padding: 14px;
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.16);
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.065), rgba(255, 255, 255, 0.025)),
    rgba(2, 6, 23, 0.26);
}

.lookup-tool-field {
  min-width: 0;
}

.lookup-tool-result {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 7px;
  min-width: 0;
  min-height: 74px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid rgba(34, 211, 238, 0.18);
  background: rgba(2, 6, 23, 0.36);
}

.lookup-tool-result-label {
  color: #94a3b8;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.lookup-tool-result strong {
  color: #f8fafc;
  font-size: 24px;
  line-height: 1.15;
  word-break: break-word;
}

.lookup-tool-result span:not(.lookup-tool-result-label):not(.lookup-tool-chip) {
  color: #cbd5e1;
  font-size: 13px;
  line-height: 1.45;
}

.lookup-tool-empty {
  color: #94a3b8 !important;
  font-size: 16px !important;
  font-weight: 700;
}

.lookup-tool-chips,
.lookup-tool-preview {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.lookup-tool-chip,
.lookup-tool-preview-item {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 5px 9px;
  border-radius: 999px;
  border: 1px solid rgba(103, 232, 249, 0.25);
  background: rgba(6, 182, 212, 0.1);
  color: #cffafe;
  font-size: 12px;
  line-height: 1.35;
  word-break: break-word;
}

.lookup-tool-preview {
  align-items: center;
  max-height: 84px;
  overflow: auto;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.lookup-tool-preview::-webkit-scrollbar {
  display: none;
}

.lookup-tool-preview-label {
  flex: 0 0 auto;
  color: #94a3b8;
  font-size: 12px;
  font-weight: 700;
}

.monitor-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.monitor-grid--active {
  grid-template-columns: minmax(0, 1.1fr) minmax(0, 0.9fr);
}

.monitor-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.18);
  background: rgba(2, 6, 23, 0.34);
}

.monitor-card--result,
.monitor-card--evidence {
  min-height: 236px;
}

.monitor-card--result .field-hint {
  margin: 2px 0;
}

.monitor-investigation {
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin-top: 4px;
  padding-top: 12px;
  border-top: 1px solid rgba(148, 163, 184, 0.16);
}

.monitor-investigation-head,
.monitor-investigation-result-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.monitor-investigation-head strong,
.monitor-investigation-result-head strong {
  color: #f8fafc;
  font-size: 14px;
}

.monitor-investigation-head p {
  margin: 4px 0 0;
  color: #94a3b8;
  font-size: 12px;
  line-height: 1.5;
}

.monitor-investigation-input {
  min-height: 76px;
  resize: vertical;
}

.monitor-investigation-result {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 8px;
  border: 1px solid rgba(56, 189, 248, 0.2);
  background: rgba(8, 47, 73, 0.2);
}

.monitor-investigation-result-head span {
  color: #94a3b8;
  font-size: 12px;
  white-space: nowrap;
}

.monitor-investigation-result pre {
  margin: 0;
  color: #d7e2f0;
  font: inherit;
  font-size: 13px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}

.monitor-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.monitor-item,
.monitor-entry-text {
  color: #d7e2f0;
  font-size: 13px;
  line-height: 1.6;
}

.monitor-entry {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid rgba(148, 163, 184, 0.12);
}

.monitor-entry:first-of-type {
  padding-top: 0;
  border-top: 0;
}

.monitor-entry-title {
  color: #f8fafc;
  font-size: 14px;
  font-weight: 700;
  word-break: break-word;
}

.monitor-entry-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  color: #94a3b8;
  font-size: 12px;
}

.monitor-log-probe {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid rgba(125, 211, 252, 0.2);
  border-radius: 8px;
  background: rgba(8, 47, 73, 0.28);
  color: #bae6fd;
  font-size: 12px;
  line-height: 1.5;
  word-break: break-word;
}

.monitor-actions {
  display: flex;
  gap: 10px;
}

.monitor-pre {
  margin: 0;
  padding: 10px 12px;
  border-radius: 12px;
  background: rgba(15, 23, 42, 0.78);
  color: #cbd5e1;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  overflow: auto;
}

.testcase-report-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.testcase-report-head h3 {
  margin: 0 0 6px;
  font-size: 20px;
  font-weight: 700;
  color: #fce7f3;
  letter-spacing: 0.01em;
}

.testcase-case-panel .testcase-report-head h3 {
  color: #f3e8ff;
}

.defect-submit-head {
  align-items: center;
}

.script-recording-head {
  align-items: center;
}

.knowledge-ingest-head {
  align-items: center;
}

.defect-submit-head h3 {
  color: #e0f2fe;
}

.script-recording-head h3 {
  color: #eef2ff;
}

.knowledge-ingest-head h3 {
  color: #d1fae5;
}

.defect-submit-eyebrow {
  display: block;
  margin-bottom: 5px;
  color: #7dd3fc;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.script-recording-eyebrow {
  display: block;
  margin-bottom: 5px;
  color: #c4b5fd;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.knowledge-ingest-eyebrow {
  display: block;
  margin-bottom: 5px;
  color: #86efac;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.defect-submit-pill {
  flex: 0 0 auto;
  padding: 7px 11px;
  border: 1px solid rgba(125, 211, 252, 0.22);
  border-radius: 999px;
  background: rgba(14, 165, 233, 0.1);
  color: #bae6fd;
  font-size: 12px;
  font-weight: 700;
}

.defect-requirement-match-line {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  margin-top: -2px;
  padding: 10px 12px;
  border: 1px solid rgba(125, 211, 252, 0.16);
  border-radius: 12px;
  background: rgba(15, 23, 42, 0.42);
  color: #dbeafe;
  min-width: 0;
}

.defect-requirement-match-line--warn {
  border-color: rgba(251, 191, 36, 0.22);
  color: #fde68a;
}

.defect-requirement-match-label {
  color: #93c5fd;
  font-size: 12px;
  font-weight: 800;
  white-space: nowrap;
}

.defect-requirement-match-line strong {
  min-width: 0;
  overflow-wrap: anywhere;
  white-space: normal;
  font-size: 13px;
  line-height: 1.55;
}

.defect-requirement-save {
  white-space: nowrap;
}

.script-recording-pill {
  flex: 0 0 auto;
  padding: 7px 11px;
  border: 1px solid rgba(196, 181, 253, 0.24);
  border-radius: 999px;
  background: rgba(99, 102, 241, 0.13);
  color: #ddd6fe;
  font-size: 12px;
  font-weight: 700;
}

.knowledge-ingest-pill {
  flex: 0 0 auto;
  padding: 7px 11px;
  border: 1px solid rgba(52, 211, 153, 0.24);
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.12);
  color: #a7f3d0;
  font-size: 12px;
  font-weight: 700;
}

.testcase-report-head p {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
  max-width: 720px;
}

.defect-guide-grid {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.script-recording-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(320px, 0.8fr);
  gap: 12px;
}

.defect-guide-card {
  min-width: 0;
  padding: 14px;
  border: 1px solid rgba(148, 163, 184, 0.14);
  border-radius: 16px;
  background: rgba(15, 23, 42, 0.44);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.035);
}

.script-recording-card {
  min-width: 0;
  padding: 14px;
  border: 1px solid rgba(148, 163, 184, 0.14);
  border-radius: 16px;
  background: rgba(15, 23, 42, 0.46);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.035);
}

.script-recording-card--flow {
  background:
    linear-gradient(135deg, rgba(99, 102, 241, 0.1), transparent 44%),
    rgba(15, 23, 42, 0.46);
}

.defect-guide-card--flow {
  background:
    linear-gradient(135deg, rgba(14, 165, 233, 0.09), transparent 44%),
    rgba(15, 23, 42, 0.44);
}

.defect-guide-card--note {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.defect-note-body {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: nowrap;
}

.defect-guide-kicker {
  display: block;
  margin-bottom: 10px;
  color: #93c5fd;
  font-size: 12px;
  font-weight: 700;
}

.script-recording-kicker {
  display: block;
  margin-bottom: 10px;
  color: #c4b5fd;
  font-size: 12px;
  font-weight: 700;
}

.defect-step-list {
  display: flex;
  flex-wrap: nowrap;
  gap: 14px 20px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.defect-step-list li {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 auto;
}

.defect-step-list p,
.defect-guide-card--note p {
  margin: 0;
  color: #cbd5e1;
  font-size: 12px;
  line-height: 1.5;
  white-space: nowrap;
}

.script-recording-card p,
.script-recording-steps {
  margin: 0;
  color: #cbd5e1;
  font-size: 13px;
  line-height: 1.55;
}

.script-source-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}

.script-source-row span {
  padding: 5px 9px;
  border: 1px solid rgba(196, 181, 253, 0.18);
  border-radius: 999px;
  background: rgba(99, 102, 241, 0.1);
  color: #e0e7ff;
  font-size: 12px;
  font-weight: 700;
}

.knowledge-ingest-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(220px, 0.75fr);
  gap: 12px;
}

.knowledge-ingest-card {
  display: grid;
  gap: 10px;
  min-width: 0;
  padding: 14px;
  border: 1px solid rgba(148, 163, 184, 0.14);
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.42);
}

.knowledge-ingest-card p {
  margin: 0;
  color: #a8b9cf;
  line-height: 1.5;
}

.knowledge-ingest-kicker {
  color: #a7f3d0;
  font-size: 11px;
  font-weight: 900;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.knowledge-ingest-chip-row,
.knowledge-ingest-aliases,
.knowledge-ingest-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.knowledge-ingest-chip-row span,
.knowledge-ingest-aliases span {
  padding: 5px 9px;
  border: 1px solid rgba(52, 211, 153, 0.22);
  border-radius: 999px;
  background: rgba(6, 95, 70, 0.18);
  color: #d1fae5;
  font-size: 12px;
  font-weight: 700;
}

.knowledge-ingest-preview {
  display: grid;
  gap: 12px;
  padding: 14px;
  border: 1px solid rgba(52, 211, 153, 0.2);
  border-radius: 8px;
  background: rgba(4, 120, 87, 0.12);
}

.knowledge-ingest-preview-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}

.knowledge-ingest-preview-head h4 {
  margin: 4px 0 0;
  color: #f8fafc;
  font-size: 16px;
  line-height: 1.35;
}

.knowledge-ingest-confidence {
  flex: 0 0 auto;
  padding: 5px 8px;
  border-radius: 999px;
  border: 1px solid rgba(134, 239, 172, 0.4);
  background: rgba(20, 83, 45, 0.28);
  color: #bbf7d0;
  font-size: 12px;
  font-weight: 900;
}

.knowledge-ingest-confidence--low {
  border-color: rgba(251, 191, 36, 0.36);
  background: rgba(120, 53, 15, 0.22);
  color: #fde68a;
}

.knowledge-ingest-summary {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.knowledge-ingest-summary div {
  display: grid;
  gap: 4px;
  min-width: 0;
  padding: 10px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.48);
}

.knowledge-ingest-summary span {
  color: #94a3b8;
  font-size: 12px;
}

.knowledge-ingest-summary strong {
  min-width: 0;
  color: #e2e8f0;
  font-size: 13px;
  overflow-wrap: anywhere;
}

.knowledge-ingest-path {
  min-width: 0;
  color: #94a3b8;
  font-size: 11px;
  line-height: 1.35;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.knowledge-ingest-write-status {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 9px 10px;
  border: 1px solid rgba(56, 189, 248, 0.24);
  border-radius: 8px;
  background: rgba(14, 165, 233, 0.12);
  color: #bfdbfe;
  font-size: 13px;
  font-weight: 800;
  overflow-wrap: anywhere;
}

.knowledge-ingest-write-status--ok {
  border-color: rgba(74, 222, 128, 0.28);
  background: rgba(22, 101, 52, 0.2);
  color: #bbf7d0;
}

.knowledge-ingest-write-status--warn {
  border-color: rgba(251, 191, 36, 0.28);
  background: rgba(120, 53, 15, 0.2);
  color: #fde68a;
}

.knowledge-ingest-write-status--error {
  border-color: rgba(248, 113, 113, 0.32);
  background: rgba(127, 29, 29, 0.2);
  color: #fecaca;
}

.knowledge-ingest-reason {
  margin: 0;
  color: #cbd5e1;
  line-height: 1.5;
}

.knowledge-ingest-candidates {
  display: grid;
  gap: 7px;
}

.knowledge-ingest-candidate {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 3px 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.5);
}

.knowledge-ingest-candidate span {
  min-width: 0;
  color: #dbeafe;
  font-size: 13px;
  overflow-wrap: anywhere;
}

.knowledge-ingest-candidate strong {
  color: #86efac;
  font-size: 12px;
}

.knowledge-ingest-candidate small {
  grid-column: 1 / -1;
  color: #94a3b8;
  font-size: 12px;
}

.knowledge-ingest-markdown {
  border: 1px solid rgba(148, 163, 184, 0.14);
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.36);
}

.knowledge-ingest-markdown summary {
  padding: 9px 10px;
  color: #cbd5e1;
  font-size: 13px;
  font-weight: 800;
  cursor: pointer;
}

.knowledge-ingest-markdown pre {
  max-height: 260px;
  margin: 0;
  padding: 10px;
  overflow: auto;
  border-top: 1px solid rgba(148, 163, 184, 0.14);
  color: #dbeafe;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.script-recording-steps {
  padding-left: 18px;
}

.script-recording-steps li + li {
  margin-top: 6px;
}

.script-recording-hint {
  margin: 0;
}

.defect-step-index {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border: 1px solid rgba(125, 211, 252, 0.24);
  border-radius: 999px;
  background: rgba(14, 165, 233, 0.12);
  color: #bae6fd;
  font-size: 12px;
  font-weight: 800;
}

.defect-chip-row {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: nowrap;
  gap: 8px;
}

.defect-chip-row span {
  padding: 5px 9px;
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.08);
  color: #e2e8f0;
  font-size: 12px;
  font-weight: 700;
}

.testcase-report-overview {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.testcase-report-overview--cases {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.testcase-overview-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 108px;
  padding: 14px 16px;
  border-radius: 18px;
  border: 1px solid rgba(148, 163, 184, 0.16);
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.08), rgba(255, 255, 255, 0.03)),
    rgba(15, 23, 42, 0.46);
}

.testcase-overview-card--reports {
  border-color: rgba(125, 211, 252, 0.28);
  background:
    linear-gradient(180deg, rgba(14, 165, 233, 0.18), rgba(14, 165, 233, 0.05)),
    rgba(15, 23, 42, 0.46);
}

.testcase-overview-label {
  color: #94a3b8;
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.testcase-overview-value {
  color: #f8fafc;
  font-size: 32px;
  line-height: 1;
  font-weight: 800;
}

.testcase-overview-value--sm {
  font-size: 18px;
  line-height: 1.35;
  word-break: break-word;
}

.testcase-overview-sub {
  color: #cbd5e1;
  font-size: 12px;
  line-height: 1.55;
  word-break: break-word;
}

.testcase-featured-card {
  display: flex;
  align-items: stretch;
  justify-content: space-between;
  gap: 18px;
  padding: 18px;
  border-radius: 20px;
  border: 1px solid rgba(148, 163, 184, 0.18);
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.02)),
    rgba(15, 23, 42, 0.58);
}

.testcase-featured-copy {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.testcase-featured-kicker {
  color: #7dd3fc;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.testcase-featured-copy h4 {
  margin: 0;
  color: #f8fafc;
  font-size: 20px;
  line-height: 1.3;
  word-break: break-word;
}

.testcase-featured-copy p {
  margin: 0;
  color: #d7e2f0;
  font-size: 13px;
  line-height: 1.7;
}

.testcase-featured-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  color: #94a3b8;
  font-size: 12px;
}

.testcase-featured-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  min-width: 180px;
}

.testcase-featured-path {
  display: -webkit-box;
  overflow: hidden;
  color: #94a3b8;
  font-size: 11px;
  line-height: 1.55;
  text-align: right;
  word-break: break-word;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
}

.testcase-report-list-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
}

.testcase-report-list-head h4 {
  margin: 0 0 4px;
  color: #f8fafc;
  font-size: 15px;
}

.testcase-report-list-head p {
  margin: 0;
  color: #94a3b8;
  font-size: 12px;
  line-height: 1.5;
}

.testcase-report-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 320px;
  margin: 0;
  padding: 0;
  overflow: auto;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.testcase-report-list::-webkit-scrollbar {
  width: 0;
  height: 0;
  display: none;
}

.testcase-report-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid rgba(148, 163, 184, 0.14);
  border-radius: 16px;
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.065), rgba(255, 255, 255, 0.03)),
    rgba(255, 255, 255, 0.02);
  transition:
    border-color 0.15s ease,
    background 0.15s ease,
    transform 0.15s ease,
    box-shadow 0.15s ease;
}

.testcase-report-item:hover {
  border-color: rgba(125, 211, 252, 0.36);
  background:
    linear-gradient(180deg, rgba(14, 165, 233, 0.14), rgba(14, 165, 233, 0.05)),
    rgba(14, 165, 233, 0.06);
  transform: translateY(-1px);
  box-shadow: 0 12px 24px rgba(2, 6, 23, 0.18);
}

.testcase-report-item--rich {
  align-items: stretch;
  gap: 16px;
}

.testcase-report-main {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  flex-direction: column;
  gap: 10px;
}

.testcase-report-link {
  max-width: 100%;
}

.testcase-report-side {
  display: flex;
  flex: 0 0 auto;
  min-width: 210px;
  flex-direction: column;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
}

.testcase-report-submeta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.testcase-report-provider,
.testcase-report-model {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.04em;
}

.testcase-report-provider--codex {
  color: #cffafe;
  background: linear-gradient(135deg, rgba(34, 211, 238, 0.18), rgba(45, 212, 191, 0.12));
  border: 1px solid rgba(103, 232, 249, 0.32);
}

.testcase-report-provider--cursor {
  color: #e9d5ff;
  background: linear-gradient(135deg, rgba(167, 139, 250, 0.2), rgba(192, 132, 252, 0.12));
  border: 1px solid rgba(216, 180, 254, 0.32);
}

.testcase-report-model {
  color: #cbd5e1;
  background: rgba(148, 163, 184, 0.12);
  border: 1px solid rgba(148, 163, 184, 0.2);
}

.testcase-report-path {
  min-width: 0;
  color: #94a3b8;
  font-size: 12px;
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.testcase-case-item {
  cursor: pointer;
}

.testcase-case-item--selected {
  border-color: rgba(216, 180, 254, 0.72);
  background:
    linear-gradient(180deg, rgba(167, 139, 250, 0.18), rgba(167, 139, 250, 0.08)),
    rgba(167, 139, 250, 0.1);
  box-shadow:
    0 0 0 1px rgba(192, 132, 252, 0.2),
    0 14px 28px rgba(88, 28, 135, 0.16);
}

.testcase-report-item a,
.testcase-case-select {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  overflow: hidden;
  color: #bfdbfe;
  font-weight: 700;
  text-overflow: ellipsis;
  text-decoration: none;
  white-space: nowrap;
}

.testcase-case-radio {
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
  border: 1px solid rgba(216, 180, 254, 0.55);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.05);
  box-shadow: inset 0 0 0 3px rgba(15, 23, 42, 0.95);
}

.testcase-case-item--selected .testcase-case-radio {
  background: #d8b4fe;
}

.testcase-report-item a:hover .testcase-report-name {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.testcase-report-icon {
  flex: 0 0 auto;
  padding: 4px 8px;
  border: 1px solid rgba(56, 189, 248, 0.28);
  border-radius: 999px;
  color: #7dd3fc;
  background: rgba(14, 165, 233, 0.12);
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.08em;
}

.testcase-report-icon--md {
  color: #d8b4fe;
  background: rgba(167, 139, 250, 0.12);
  border-color: rgba(192, 132, 252, 0.28);
}

.testcase-report-name {
  overflow: hidden;
  text-overflow: ellipsis;
  color: #e2e8f0;
}

.testcase-report-meta {
  display: flex;
  flex: 0 0 auto;
  gap: 10px;
  align-items: center;
  color: var(--muted);
  font-size: 12px;
  white-space: nowrap;
}

.testcase-report-meta span + span {
  padding-left: 10px;
  border-left: 1px solid rgba(148, 163, 184, 0.22);
}

.testcase-report-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.testcase-case-actions {
  margin-left: 2px;
}

.testcase-case-side {
  min-width: 250px;
}

.testcase-inline-action {
  min-width: 68px;
  justify-content: center;
}

.btn.danger.testcase-inline-action {
  border-color: rgba(248, 113, 113, 0.28);
  background: rgba(127, 29, 29, 0.18);
  color: #fecaca;
}

.btn.danger.testcase-inline-action:hover:not(:disabled) {
  border-color: rgba(252, 165, 165, 0.48);
  background: rgba(185, 28, 28, 0.24);
  color: #fee2e2;
}

.testcase-report-error {
  margin: 0;
}

@media (max-width: 980px) {
  .page {
    width: 100%;
    max-width: 100vw;
    padding-inline: 6px;
    overflow-x: hidden;
  }

  .hero {
    overflow: hidden;
    padding-inline: 2px;
  }

  h1,
  .lede {
    overflow-wrap: anywhere;
    word-break: break-word;
  }

  h1 {
    font-size: clamp(24px, 8vw, 32px);
  }

  .lede {
    max-width: calc(100vw - 24px);
    font-size: 14px;
  }

  .page-work,
  .layout-top,
  .layout-bottom,
  .card,
  .question-field {
    min-width: 0;
    max-width: 100%;
  }

  .card {
    padding-inline: 10px;
  }

  .testcase-report-item {
    flex-direction: column;
    align-items: stretch;
  }

  .testcase-report-side {
    min-width: 0;
    align-items: flex-start;
  }

  .testcase-report-actions {
    justify-content: flex-start;
  }

  .testcase-report-path {
    white-space: normal;
    word-break: break-word;
  }

  .work-question {
    padding: 10px;
    border-radius: 18px;
  }

  .question-field {
    padding: 10px;
    border-radius: 18px;
    overflow: hidden;
  }

  .form-context-fields,
  .branch-context-fields,
  .generate-link-fields {
    grid-template-columns: 1fr;
  }

  .branch-input-field,
  .branch-match-card,
  .dialog-composer {
    min-width: 0;
  }

  .test-risk-head {
    flex-direction: column;
  }

  .test-risk-actions {
    width: 100%;
    justify-content: flex-start;
  }

  .test-risk-grid {
    grid-template-columns: 1fr;
  }

  .testcase-tabs {
    flex-wrap: nowrap;
    overflow-x: auto;
    padding-bottom: 2px;
    scrollbar-width: none;
  }

  .testcase-tabs::-webkit-scrollbar {
    display: none;
  }

  .test-lifecycle-strip {
    align-items: flex-start;
    flex-direction: column;
  }

  .test-lifecycle-meta {
    width: 100%;
  }

  .test-lifecycle-stages {
    width: 100%;
    gap: 8px;
    overflow-x: auto;
    padding-bottom: 2px;
  }

  .dialog-composer-footer,
  .dialog-composer-actions {
    align-items: stretch;
  }

  .dialog-composer-footer {
    flex-direction: column;
  }

  .dialog-composer-tools,
  .dialog-composer-actions {
    width: 100%;
    flex-wrap: wrap;
  }

  .dialog-composer-actions {
    justify-content: flex-end;
  }

  .dialog-composer-hint {
    white-space: normal;
    overflow: visible;
    text-overflow: clip;
  }

  .model-trigger {
    max-width: min(100%, 260px);
  }

  .testcase-report-overview {
    grid-template-columns: 1fr;
  }

  .script-recording-grid {
    grid-template-columns: 1fr;
  }

  .defect-step-list {
    flex-direction: column;
    align-items: stretch;
  }

  .defect-step-list p,
  .defect-guide-card--note p {
    white-space: normal;
  }

  .defect-note-body {
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
  }

  .defect-chip-row {
    flex-wrap: wrap;
  }

  .script-recording-head,
  .defect-submit-head,
  .knowledge-workspace-head,
  .knowledge-ingest-head {
    align-items: flex-start;
  }

  .knowledge-workspace-head {
    flex-direction: column;
  }

  .knowledge-ingest-grid,
  .knowledge-ingest-summary {
    grid-template-columns: 1fr;
  }

  .results-head {
    flex-direction: column;
    align-items: stretch;
  }

  .results-head-actions {
    justify-content: flex-start;
  }

  .turn-nav-latest {
    margin-left: 0;
    width: 100%;
  }

  .turn-stack {
    max-height: min(36vh, 320px);
  }

  .timestamp-hero-card,
  .timestamp-tool-grid,
  .timestamp-convert-row,
  .lookup-tool-grid,
  .lookup-tool-card,
  .user-group-environment-grid {
    grid-template-columns: 1fr;
  }

  .user-group-tool-head,
  .user-group-query,
  .user-group-summary {
    align-items: stretch;
    flex-direction: column;
  }

  .user-group-environment-badges {
    align-self: flex-start;
  }

  .user-group-submit {
    flex-basis: auto;
    width: 100%;
  }

  .user-group-comparison {
    width: 100%;
    max-width: none;
    min-height: 64px;
    border: 0;
    border-top: 1px solid rgba(148, 163, 184, 0.15);
    border-bottom: 1px solid rgba(148, 163, 184, 0.15);
  }

  .user-group-result-filter {
    flex-basis: auto;
    min-width: 0;
  }

  .user-group-loading-copy {
    flex-direction: column;
  }

  .timestamp-live-values,
  .timestamp-result-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .timestamp-picker-popover {
    position: static;
    min-width: 0;
    margin-top: 8px;
  }

  .timestamp-picker-layout {
    grid-template-columns: 1fr;
  }

  .timestamp-time-row {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .timestamp-time-row label {
    grid-template-columns: 1fr;
    gap: 4px;
  }

  .testcase-featured-card {
    flex-direction: column;
  }

  .testcase-featured-actions {
    align-items: flex-start;
    min-width: 0;
  }

  .testcase-featured-path {
    text-align: left;
  }

  .branch-match-head--execute {
    grid-template-columns: 1fr;
  }

  .branch-match-head--execute .btn {
    justify-self: start;
  }

  .branch-match-list--execute {
    grid-template-columns: 1fr;
  }

  .branch-match-item--execute .branch-match-app {
    white-space: normal;
    overflow: visible;
    text-overflow: clip;
    word-break: break-word;
  }
}

.dialog-composer-body .question-textarea {
  flex: 1 1 auto;
  min-height: 128px;
  width: 100%;
  border: 0;
  border-radius: 0;
  background: transparent;
  padding: 2px 2px 12px;
  color: #e5edf7;
  font-size: 16px;
  outline: none;
  resize: none;
  box-shadow: none;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}

.dialog-composer-body .question-textarea::placeholder {
  color: #7f8da3;
}

.dialog-composer-body .question-textarea:focus {
  box-shadow: none;
}

.question-attach-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

@media (max-width: 760px) {
  .dialog-composer-body {
    min-height: 184px;
    padding: 12px;
    border-radius: 16px;
  }

  .dialog-composer-body .question-textarea {
    min-height: 104px;
    font-size: 15px;
  }

  .dialog-composer-footer {
    gap: 10px;
  }

  .dialog-composer-actions {
    justify-content: flex-start;
  }

  .model-trigger {
    max-width: min(100%, 220px);
  }

  .testcase-report-panel,
  .branch-match-card--execute,
  .test-risk-card {
    border-radius: 14px;
  }
}

.composer-toolbar {
  margin-top: 12px;
  padding: 10px 0 0;
  border-top: 1px solid rgba(255, 255, 255, 0.075);
}

.followup-btn {
  min-height: 40px;
  padding: 9px 13px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.055);
}

.question-attach-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
  padding: 7px 9px 7px 11px;
  border-radius: 999px;
  border: 1px solid rgba(125, 211, 252, 0.16);
  background: rgba(14, 165, 233, 0.08);
  font-size: 12px;
}

.question-attach-name {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 260px;
  font-weight: 700;
  color: #dbeafe;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.question-attach-meta {
  flex: 0 0 auto;
  color: #8fa0b8;
  font-variant-numeric: tabular-nums;
}

.question-attach-remove {
  flex: 0 0 auto;
  margin-left: 0;
  border: none;
  background: transparent;
  color: #fecdd3;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  padding: 4px 6px;
  border-radius: 6px;
}

.question-attach-remove:hover {
  background: rgba(251, 113, 133, 0.12);
}

.field-branch {
  margin-top: 20px;
}

.field-branch-dimmed {
  opacity: 0.28;
  pointer-events: none;
  transition: opacity 0.15s ease;
}

/*
 * 打开分支列表时抬升整行：须高于 .db-card 内 .combo-db-schema(102) / .combo-db-table(101) /
 * .combo-list-db(106)，否则在 .card 的 backdrop-filter 堆叠里会与库表下拉同级竞争，叠穿列表。
 */
.field-branch.field-branch-open {
  position: relative;
  z-index: 200;
}

.field-app {
  position: relative;
  z-index: 2;
}

.label {
  font-size: 13px;
  font-weight: 600;
  color: var(--muted);
}

.field-hint {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.45;
}

.field-hint.warn {
  color: #fecdd3;
}

.combo {
  position: relative;
}

.combo-app {
  z-index: 100;
}

.combo-branch {
  z-index: 1;
}

.combo-list-branch {
  top: calc(100% + 10px);
  z-index: 1;
  max-height: 260px;
}

.combo-list-app {
  z-index: 101;
}

.combo-trigger {
  width: 100%;
  text-align: left;
  cursor: pointer;
  font: inherit;
  color: inherit;
}

.combo-branch .combo-trigger {
  padding-right: 36px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='%2394a3b8' viewBox='0 0 16 16'%3E%3Cpath d='M4 6l4 4 4-4' stroke='%2394a3b8' stroke-width='1.5' fill='none'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
}

.combo-item.active {
  background: rgba(56, 189, 248, 0.22);
  color: #e0f2fe;
}

.combo-input {
  padding-right: 36px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='%2394a3b8' viewBox='0 0 16 16'%3E%3Cpath d='M4 6l4 4 4-4' stroke='%2394a3b8' stroke-width='1.5' fill='none'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
}

.combo-list {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(100% + 4px);
  margin: 0;
  padding: 6px;
  list-style: none;
  max-height: 220px;
  overflow: auto;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  /* 不透明底，避免与下方「分支」叠字 */
  background: #141824;
  box-shadow:
    0 12px 40px rgba(0, 0, 0, 0.55),
    0 0 0 1px rgba(0, 0, 0, 0.4);
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.combo-list::-webkit-scrollbar {
  display: none;
}

.combo-item {
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 14px;
  cursor: pointer;
  color: var(--text);
}

.combo-item:hover {
  background: rgba(255, 255, 255, 0.08);
}

.combo-item.combo-item-hint {
  cursor: default;
  font-size: 12px;
  color: var(--muted);
  pointer-events: none;
}

.combo-item.combo-item-hint:hover {
  background: transparent;
}

.combo-empty {
  margin: 0;
  padding: 10px;
  font-size: 13px;
  color: var(--muted);
  list-style: none;
}

.control {
  width: 100%;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--surface2);
  color: var(--text);
  padding: 12px 14px;
  font-size: 15px;
  outline: none;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.control:focus {
  border-color: rgba(56, 189, 248, 0.55);
  box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.2);
}

.control:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.textarea {
  resize: vertical;
  line-height: 1.55;
  font-family: inherit;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  width: 100%;
  padding-top: 4px;
  gap: 12px;
}

.btn {
  border: none;
  border-radius: 12px;
  padding: 12px 20px;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  transition:
    transform 0.12s,
    opacity 0.12s;
}

.btn:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.btn.primary {
  color: #0b1220;
  background: linear-gradient(135deg, var(--accent), #22d3ee);
  box-shadow: 0 12px 40px rgba(34, 211, 238, 0.25);
}

.btn.primary:not(:disabled):hover {
  transform: translateY(-1px);
}

.send-main {
  position: relative;
  flex: 0 0 auto;
  width: 56px;
  height: 56px;
  justify-content: center;
  padding: 0;
  border-radius: 50%;
  border: 1px solid rgba(103, 232, 249, 0.48);
  background:
    radial-gradient(circle at 34% 24%, rgba(255, 255, 255, 0.82), transparent 8%),
    linear-gradient(135deg, #67e8f9 0%, #22d3ee 48%, #14b8a6 100%);
  color: #04212a;
  box-shadow:
    0 16px 36px rgba(34, 211, 238, 0.26),
    0 0 0 7px rgba(34, 211, 238, 0.07),
    inset 0 1px 0 rgba(255, 255, 255, 0.58),
    inset 0 -10px 18px rgba(6, 78, 94, 0.16);
  overflow: hidden;
}

.send-main::before {
  content: '';
  position: absolute;
  inset: 7px;
  border-radius: inherit;
  border: 1px solid rgba(255, 255, 255, 0.32);
  pointer-events: none;
}

.send-main::after {
  content: '';
  position: absolute;
  inset: auto 12px 8px;
  height: 5px;
  border-radius: 999px;
  background: rgba(6, 78, 94, 0.18);
  filter: blur(4px);
  pointer-events: none;
}

.send-main:not(:disabled):hover {
  border-color: rgba(165, 243, 252, 0.72);
  box-shadow:
    0 20px 46px rgba(34, 211, 238, 0.34),
    0 0 0 8px rgba(34, 211, 238, 0.1),
    inset 0 1px 0 rgba(255, 255, 255, 0.66),
    inset 0 -10px 18px rgba(6, 78, 94, 0.12);
}

.send-main:not(:disabled):active {
  transform: translateY(0) scale(0.97);
}

.send-main-label {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.send-arrow {
  position: relative;
  z-index: 1;
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  line-height: 1;
  transform: translateY(-1px);
}

.send-arrow svg {
  width: 25px;
  height: 25px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.4;
  stroke-linecap: round;
  stroke-linejoin: round;
  filter: drop-shadow(0 1px 0 rgba(255, 255, 255, 0.36));
}

.btn.ghost {
  background: transparent;
  color: var(--text);
  border: 1px solid var(--border);
}

.btn.sm {
  padding: 8px 12px;
  font-size: 13px;
}

.spinner {
  width: 18px;
  height: 18px;
  border: 2px solid rgba(11, 18, 32, 0.25);
  border-top-color: #0b1220;
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.alert {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(251, 113, 133, 0.12);
  border: 1px solid rgba(251, 113, 133, 0.35);
  color: #fecdd3;
  font-size: 14px;
}

.badge {
  margin: 0;
  font-size: 13px;
  color: var(--success);
}

.notice {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(56, 189, 248, 0.1);
  border: 1px solid rgba(56, 189, 248, 0.35);
  color: #bae6fd;
  font-size: 14px;
}

.agile-upload-success {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.agile-open-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 30px;
  padding: 5px 12px;
  border-radius: 8px;
  border: 1px solid rgba(56, 189, 248, 0.42);
  background: rgba(56, 189, 248, 0.14);
  color: #e0f2fe;
  font-weight: 800;
  text-decoration: none;
}

.agile-open-link:hover {
  border-color: rgba(125, 211, 252, 0.72);
  background: rgba(56, 189, 248, 0.24);
  color: #ffffff;
}

.notice-wrap {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
}

.notice-wrap .notice-action {
  align-self: flex-start;
}

.kb-match-card {
  display: grid;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid rgba(148, 163, 184, 0.22);
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.42);
}

.kb-match-head,
.kb-match-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.kb-match-head {
  justify-content: space-between;
  color: #e2e8f0;
  font-weight: 800;
}

.kb-match-head small,
.kb-match-row small {
  color: #94a3b8;
  font-size: 12px;
}

.kb-match-group {
  display: grid;
  gap: 6px;
}

.kb-match-label {
  margin: 0;
  color: #93c5fd;
  font-size: 12px;
  font-weight: 800;
}

.kb-match-row {
  padding: 7px 8px;
  border-radius: 7px;
  background: rgba(15, 23, 42, 0.52);
}

.kb-address-row {
  display: grid;
  gap: 5px;
  padding: 8px;
  border: 1px solid rgba(103, 232, 249, 0.14);
  border-radius: 7px;
  background: rgba(8, 47, 73, 0.24);
}

.kb-address-label {
  color: #e0f2fe;
  font-size: 13px;
  font-weight: 800;
}

.kb-address-link,
.kb-address-code {
  min-width: 0;
  color: #67e8f9;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px;
  overflow-wrap: anywhere;
  word-break: break-all;
}

.kb-address-link {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.kb-address-row small {
  color: #94a3b8;
  font-size: 12px;
}

.kb-match-file {
  min-width: 0;
  flex: 1;
  color: #cbd5e1;
  font-size: 13px;
  overflow-wrap: anywhere;
}

.kb-match-score {
  flex: 0 0 auto;
  color: #86efac;
  font-size: 12px;
  font-weight: 800;
}

.results-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.results-head-main {
  min-width: 0;
  flex: 1 1 auto;
}

.results-head-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.turn-status-pill {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(56, 189, 248, 0.28);
  background: rgba(14, 165, 233, 0.12);
  color: #bae6fd;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.turn-status-pill--history {
  border-color: rgba(251, 191, 36, 0.28);
  background: rgba(245, 158, 11, 0.1);
  color: #fde68a;
}

.turn-history-hint {
  margin: 6px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}

.turn-nav-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.14);
  background: rgba(15, 23, 42, 0.42);
}

.turn-nav-counter {
  min-width: 4.5rem;
  text-align: center;
  color: #cbd5e1;
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.turn-nav-latest {
  margin-left: auto;
}

.turn-nav-btn:disabled {
  opacity: 0.38;
}

.results-head-actions {
  flex-shrink: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  justify-content: flex-end;
}

.kb-copy-notice {
  margin: 8px 0 0;
}

.analysis-body {
  flex: 0 0 auto;
  min-height: 120px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(0, 0, 0, 0.2);
  overflow: visible;
}

.analysis-body--hero {
  border-radius: 18px;
  border: 1px solid rgba(125, 211, 252, 0.16);
  background:
    radial-gradient(circle at 12% 0%, rgba(56, 189, 248, 0.1), transparent 42%),
    linear-gradient(180deg, rgba(15, 23, 42, 0.72), rgba(8, 14, 26, 0.82));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04);
  transition:
    border-color 0.2s ease,
    box-shadow 0.2s ease;
}

.analysis-body--hero-latest {
  border-color: rgba(56, 189, 248, 0.28);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.05),
    0 0 0 1px rgba(56, 189, 248, 0.06),
    0 12px 36px rgba(14, 165, 233, 0.08);
}

.analysis-loading {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 28px 24px;
  color: var(--muted);
  font-size: 14px;
}

.analysis-loading-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.analysis-loading-copy strong {
  color: #e2e8f0;
  font-size: 14px;
  font-weight: 700;
}

.analysis-loading-copy span {
  color: #94a3b8;
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

/* 隐藏滚动条，保留滚轮 / 触控板滚动 */
.analysis-body,
.sql-pre,
.db-table-wrap {
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.analysis-body::-webkit-scrollbar,
.sql-pre::-webkit-scrollbar,
.db-table-wrap::-webkit-scrollbar {
  width: 0;
  height: 0;
  display: none;
}

.empty {
  margin: 0;
  padding: 24px;
  color: var(--muted);
  font-size: 15px;
}

.analysis-rich {
  margin: 0;
  padding: 22px 22px 26px;
  counter-reset: analysis-step;
}

.analysis-section {
  counter-increment: analysis-step;
  position: relative;
  padding: 0 0 0 2.35rem;
  margin: 0 0 1.35rem;
}

.analysis-section:last-child {
  margin-bottom: 0;
}

.analysis-section::before {
  content: counter(analysis-step) '.';
  position: absolute;
  left: 0;
  top: 0.12em;
  min-width: 1.65rem;
  font-size: 15px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--accent);
  letter-spacing: -0.02em;
  line-height: 1.5;
}

.analysis-section-body {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: 'DM Sans', system-ui, -apple-system, 'Segoe UI', sans-serif;
  font-size: 15px;
  font-weight: 400;
  line-height: 1.72;
  letter-spacing: 0.01em;
  color: #e8ecf4;
}

.analysis-prose :deep(.analysis-pill) {
  display: inline;
  padding: 1px 6px;
  margin: 0 1px;
  border-radius: 6px;
  font-size: 0.92em;
  font-weight: 500;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
}

.analysis-prose :deep(.analysis-pill--path) {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-weight: 500;
  color: #a5f3fc;
  background: rgba(56, 189, 248, 0.12);
  border: 1px solid rgba(56, 189, 248, 0.28);
}

.analysis-prose :deep(.analysis-pill--branch) {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  color: #e9d5ff;
  background: rgba(167, 139, 250, 0.14);
  border: 1px solid rgba(167, 139, 250, 0.3);
}

.analysis-prose :deep(.analysis-pill--code) {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  color: #fde68a;
  background: rgba(251, 191, 36, 0.1);
  border: 1px solid rgba(251, 191, 36, 0.22);
}

.analysis-prose :deep(.analysis-pill--skill) {
  color: #c4b5fd;
  background: rgba(139, 92, 246, 0.12);
  border: 1px solid rgba(139, 92, 246, 0.22);
}

.analysis-prose :deep(.analysis-link) {
  color: #67e8f9;
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 3px;
  overflow-wrap: anywhere;
  word-break: break-all;
}

.analysis-sublist {
  margin: 0.2rem 0 0;
  padding: 0;
  list-style: none;
}

.analysis-subitem {
  position: relative;
  margin: 0 0 0.75rem;
  padding: 0 0 0 2.85rem;
}

.analysis-subitem:last-child {
  margin-bottom: 0;
}

.analysis-subidx {
  position: absolute;
  left: 0;
  top: 0.1em;
  font-size: 13px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--accent2);
  letter-spacing: -0.02em;
}

.analysis-subbody {
  padding-top: 0.02em;
}

.turn-timeline {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border-radius: 18px;
  border: 1px solid rgba(148, 163, 184, 0.12);
  background: rgba(15, 23, 42, 0.34);
}

.turn-timeline-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.turn-timeline-title {
  margin-top: 0;
  color: #e2e8f0;
}

.turn-timeline-sub {
  margin-top: 4px;
}

.turn-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: min(42vh, 420px);
  overflow: auto;
  padding-right: 2px;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.turn-stack::-webkit-scrollbar {
  width: 0;
  height: 0;
  display: none;
}

.turn-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  padding: 12px 14px 12px 16px;
  border: 1px solid rgba(148, 163, 184, 0.14);
  border-radius: 14px;
  background: rgba(2, 6, 23, 0.38);
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background 0.15s ease,
    transform 0.15s ease,
    box-shadow 0.15s ease;
}

.turn-card::before {
  content: '';
  position: absolute;
  left: 0;
  top: 10px;
  bottom: 10px;
  width: 3px;
  border-radius: 999px;
  background: transparent;
  transition: background 0.15s ease;
}

.turn-card:hover {
  border-color: rgba(125, 211, 252, 0.22);
  background: rgba(15, 23, 42, 0.52);
  transform: translateY(-1px);
}

.turn-card--active {
  border-color: rgba(56, 189, 248, 0.34);
  background:
    linear-gradient(135deg, rgba(14, 165, 233, 0.1), rgba(15, 23, 42, 0.5)),
    rgba(15, 23, 42, 0.56);
  box-shadow: 0 8px 24px rgba(14, 165, 233, 0.08);
}

.turn-card--active::before {
  background: linear-gradient(180deg, #38bdf8, #818cf8);
}

.turn-card--latest:not(.turn-card--active) {
  border-color: rgba(125, 211, 252, 0.18);
}

.turn-card--pending {
  cursor: default;
  border-style: dashed;
  opacity: 0.92;
}

.turn-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.turn-card-badge {
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.18);
  background: rgba(148, 163, 184, 0.08);
  color: #e2e8f0;
  font-size: 11px;
  font-weight: 700;
}

.turn-card-latest-tag {
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid rgba(56, 189, 248, 0.24);
  background: rgba(14, 165, 233, 0.12);
  color: #bae6fd;
  font-size: 11px;
  font-weight: 700;
}

.turn-card-row {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr);
  gap: 8px;
  align-items: start;
}

.turn-card-label {
  padding-top: 1px;
  color: #94a3b8;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.04em;
}

.turn-card-row--user .turn-card-label {
  color: #c4b5fd;
}

.turn-card-row--ai .turn-card-label {
  color: #7dd3fc;
}

.turn-card-text {
  margin: 0;
  color: #cbd5e1;
  font-size: 13px;
  line-height: 1.55;
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.turn-card-text--pending {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--muted);
}

.turn-alert {
  margin: 0;
}

.analysis-loading .spinner,
.turn-card-text--pending .spinner,
.btn.ghost .spinner {
  border-color: rgba(226, 232, 240, 0.22);
  border-top-color: #e2e8f0;
}

.sql-card {
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.06);
  background: linear-gradient(
    165deg,
    rgba(167, 139, 250, 0.06) 0%,
    rgba(15, 23, 42, 0.32) 42%,
    rgba(0, 0, 0, 0.16) 100%
  );
  padding: 18px;
  box-shadow: 0 4px 26px rgba(0, 0, 0, 0.22);
}

.sql-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
}

.pill {
  display: inline-flex;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: rgba(56, 189, 248, 0.09);
  color: #7dd3fc;
  border: 1px solid rgba(56, 189, 248, 0.22);
}

.tables {
  font-size: 13px;
  color: var(--muted);
}

.sql-stmt-block:not(:first-of-type) {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}

.sql-stmt-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}

.sql-stmt-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.sql-stmt-label {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: #94a3b8;
  padding: 5px 11px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.035);
  border: 1px solid rgba(255, 255, 255, 0.06);
}

.sql-editor-wrap {
  position: relative;
  margin-top: 2px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.07);
  background: linear-gradient(
    145deg,
    rgba(17, 24, 39, 0.96) 0%,
    rgba(8, 11, 18, 0.98) 52%,
    rgba(15, 23, 42, 0.93) 100%
  );
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 10px 32px rgba(0, 0, 0, 0.38);
  overflow: hidden;
}

.sql-highlight-layer {
  margin: 0;
  padding: 14px 16px;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, monospace;
  font-size: 13px;
  font-weight: 400;
  line-height: 1.62;
  letter-spacing: 0.02em;
  white-space: pre-wrap;
  word-break: break-word;
  overflow: hidden;
  box-sizing: border-box;
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
}

.sql-stmt-edit {
  position: relative;
  z-index: 1;
  display: block;
  width: 100%;
  box-sizing: border-box;
  margin: 0;
  padding: 14px 16px;
  min-height: 0;
  max-height: none;
  overflow: hidden;
  border: none;
  border-radius: 0;
  resize: none;
  font-family: 'IBM Plex Mono', 'JetBrains Mono', ui-monospace, monospace;
  font-size: 13px;
  font-weight: 400;
  line-height: 1.62;
  letter-spacing: 0.02em;
  background: transparent !important;
  color: transparent !important;
  caret-color: #e9d5ff;
  -webkit-text-fill-color: transparent;
  white-space: pre-wrap;
  word-break: break-word;
  field-sizing: content;
}

.sql-stmt-edit::selection {
  background: rgba(167, 139, 250, 0.38);
}

.sql-stmt-edit:focus {
  outline: none;
}

.sql-editor-wrap:focus-within {
  border-color: rgba(167, 139, 250, 0.34);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.06),
    0 0 0 1px rgba(167, 139, 250, 0.15),
    0 14px 40px rgba(0, 0, 0, 0.42);
}

.sql-stmt-edit::placeholder {
  color: transparent;
  -webkit-text-fill-color: rgba(148, 163, 184, 0.42);
}

.sql-run-err {
  margin: 8px 0 0;
  font-size: 13px;
  color: #fecdd3;
  line-height: 1.5;
}

.sql-exec-result {
  margin-top: 14px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.055);
  background: linear-gradient(180deg, rgba(30, 41, 59, 0.42) 0%, rgba(0, 0, 0, 0.18) 100%);
  overflow-x: auto;
  overflow-y: visible;
  max-height: none;
}

.sql-exec-meta {
  margin: 0;
  padding: 6px 10px 10px;
}

.sql-run-zero-hint {
  margin: 0;
  padding: 0 10px 10px;
  font-size: 12px;
  line-height: 1.55;
  color: var(--muted);
}

.sql-pre {
  margin: 12px 0 0;
  padding: 14px;
  border-radius: 10px;
  background: #0a0c10;
  border: 1px solid var(--border);
  overflow-x: auto;
  overflow-y: visible;
  max-height: none;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px;
  line-height: 1.55;
  color: #cbd5e1;
}

.db-card {
  position: relative;
  z-index: 1;
  isolation: isolate;
  margin-top: 8px;
  padding: 14px 14px 16px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(56, 189, 248, 0.05);
}

.db-card-title {
  margin: 0 0 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.db-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}

.db-preview-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: flex-end;
  margin-top: 12px;
}

.db-schema-row {
  align-items: stretch;
}

.db-field-schema {
  flex: 1 1 100%;
  width: 100%;
  margin: 0;
}

.db-field-schema .combo {
  width: 100%;
}

.combo-db-schema {
  position: relative;
  z-index: 102;
}

.combo-db-table {
  position: relative;
  z-index: 101;
}

.combo-list-db {
  max-height: min(42vh, 320px);
  z-index: 106;
}

.db-field-table-combo {
  flex: 1 1 220px;
  min-width: 160px;
}

.db-field-inline {
  flex: 1 1 140px;
  min-width: 120px;
  margin: 0;
}

.db-field-inline.db-limit {
  flex: 0 0 100px;
  max-width: 120px;
}

.db-table-wrap {
  margin-top: 14px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: rgba(0, 0, 0, 0.25);
  overflow: auto;
  max-height: min(38vh, 360px);
}

.db-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
}

.db-table th,
.db-table td {
  padding: 8px 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  text-align: left;
  vertical-align: top;
  white-space: nowrap;
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.db-table th {
  position: sticky;
  top: 0;
  background: #141824;
  color: #bae6fd;
  font-weight: 600;
  z-index: 1;
}

.db-preview-meta {
  margin: 0;
  padding: 8px 10px;
}
</style>

<style>
/* SQL 语法着色（v-html 注入的子节点不受 Vue scoped 影响） */
.sql-highlight-layer .sql-hl-kw {
  color: #fbcfe8;
  font-weight: 600;
}
.sql-highlight-layer .sql-hl-ident {
  color: #67e8f9;
  font-weight: 500;
}
.sql-highlight-layer .sql-hl-ident-plain {
  color: #a5b4fc;
  font-weight: 400;
}
.sql-highlight-layer .sql-hl-num {
  color: #fcd34d;
  font-weight: 500;
}
.sql-highlight-layer .sql-hl-string {
  color: #6ee7b7;
  font-weight: 400;
}
.sql-highlight-layer .sql-hl-comment {
  color: #64748b;
  font-style: italic;
}
.sql-highlight-layer .sql-hl-param {
  color: #fdba74;
  font-weight: 600;
}
.sql-highlight-layer .sql-hl-op {
  color: #94a3b8;
  font-weight: 400;
}
</style>
