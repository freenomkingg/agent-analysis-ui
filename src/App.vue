<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  analyzeIssue,
  fetchTestcaseGenerateTaskState,
  fetchTestcaseExecuteTaskState,
  startTestcaseGenerate,
  startTestcaseExecute,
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
import { generateFeishuDoc, insertFeishuDocMedia, type FeishuDocGenerateResponse } from '@/api/feishuDocs'
import { ingestKnowledgeBase, saveKnowledgeBaseNote, type KnowledgeIngestResponse } from '@/api/knowledgeBase'
import {
  matchKnowledgeBase,
  type KnowledgeBaseAddressMatch,
  type KnowledgeBaseMatchedSource
} from '@/api/knowledgeBaseMatch'
import {
  confirmNetworkWatchDraft,
  fetchNetworkWatchCandidates,
  fetchNetworkWatchDrafts,
  fetchNetworkWatchHealth,
  fetchNetworkWatchSubmitted,
  launchNetworkWatchBrowser,
  submitNetworkWatchDraft,
  type NetworkWatchCandidate,
  type NetworkWatchDraft,
  type NetworkWatchHealth,
  type NetworkWatchSubmitted
} from '@/api/networkWatch'
import {
  deleteTestcaseReport,
  fetchTestcaseFileText,
  fetchTestcaseReports,
  type TestcaseReportFile
} from '@/api/testcaseReports'
import { submitReportDefect, type ReportDefectPayload } from '@/api/reportDefects'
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
  fetchBranchMatchedApps,
  fetchBranchScanState,
  fetchRecentBranches,
  fetchWorkspaceApps,
  type BranchMatchedApp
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
let branchScanToken = 0
let branchScanPollTimer: ReturnType<typeof window.setTimeout> | undefined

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
const FEISHU_DOC_LINKS_STORAGE_KEY = 'agent-analysis-ui.feishu-doc-links.v1'
const FEISHU_DOC_SELECTED_STORAGE_KEY = 'agent-analysis-ui.feishu-doc-selected-url.v1'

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
    { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', caption: '更快' },
    { id: 'gpt-5.5', label: 'GPT-5.5', caption: '1M Medium' }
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
type HandledClipboardEvent = ClipboardEvent & { __questionImagesHandled?: boolean }
type FeishuDocLink = {
  id: string
  url: string
  title: string
  displayName: string
  createdAt: string
  updatedAt: string
}
const questionAttachments = ref<QuestionAttachRow[]>([])
const questionDragging = ref(false)
const questionFileInputRef = ref<HTMLInputElement | null>(null)
/** 底部工作区 Tab：生成 / 上传 / 执行 / 文档 / 知识库；none 为直接沟通（不套测试专用模板） */
const testCaseTab = ref<TestCaseWorkspaceTab>('generate')
const cityNameQuery = ref('')
const cityIdQuery = ref('')
const timestampNowMs = ref(Date.now())
const timestampPickedValue = ref(formatDateTimeLocalValue(new Date()))
const timestampCalendarMonth = ref(startOfMonth(new Date()))
const timestampPickerOpen = ref(false)
const timestampInput = ref('')
const timestampInputUnit = ref<'auto' | 'seconds' | 'milliseconds'>('auto')
let timestampClockTimer: ReturnType<typeof window.setInterval> | undefined

function toggleTestCaseTab(tab: Exclude<TestCaseWorkspaceTab, 'none'>) {
  testCaseTab.value = testCaseTab.value === tab ? 'none' : tab
  if (testCaseTab.value === 'reports') void loadTestcaseReports()
  if (testCaseTab.value === 'execute') void loadTestcaseCaseFiles()
  if (testCaseTab.value === 'upload') void loadAgileCaseUploadFiles()
  if (testCaseTab.value === 'monitor') void loadNetworkWatchDashboard()
}
const loading = ref(false)
const testcaseGenerateTask = ref<TestcaseExecuteTaskState | null>(null)
const testcaseExecuteTask = ref<TestcaseExecuteTaskState | null>(null)
const testcaseGeneratePromptEcho = ref('')
const testcaseExecutePromptEcho = ref('')
const taskProgressNow = ref(Date.now())
let testcaseGeneratePollTimer: ReturnType<typeof window.setTimeout> | undefined
let testcaseExecutePollTimer: ReturnType<typeof window.setTimeout> | undefined
let taskProgressClockTimer: ReturnType<typeof window.setInterval> | undefined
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
const feishuDocLinks = ref<FeishuDocLink[]>(loadFeishuDocLinks())
const selectedFeishuDocUrl = ref(loadSelectedFeishuDocUrl())
if (selectedFeishuDocUrl.value && !feishuDocLinks.value.some((item) => normalizeDocUrl(item.url) === selectedFeishuDocUrl.value)) {
  selectedFeishuDocUrl.value = ''
}
const editingFeishuDocLinkId = ref('')
const editingFeishuDocLinkName = ref('')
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
const networkWatchDrafts = ref<NetworkWatchDraft[]>([])
const networkWatchSubmitted = ref<NetworkWatchSubmitted[]>([])
const networkWatchLoading = ref(false)
const networkWatchError = ref<string | null>(null)
const networkWatchLaunchUrl = ref('https://example.com')
const networkWatchLaunchMessage = ref<string | null>(null)
const networkWatchLaunching = ref(false)
const networkWatchDraftActionId = ref<string | null>(null)
const networkWatchDraftActionKind = ref<'confirm' | 'submit' | null>(null)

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

function loadFeishuDocLinks(): FeishuDocLink[] {
  try {
    const raw = localStorage.getItem(FEISHU_DOC_LINKS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map((x) => ({
        id: typeof x.id === 'string' ? x.id : '',
        url: typeof x.url === 'string' ? x.url : '',
        title: typeof x.title === 'string' ? x.title : '',
        displayName: typeof x.displayName === 'string' ? x.displayName : '',
        createdAt: typeof x.createdAt === 'string' ? x.createdAt : '',
        updatedAt: typeof x.updatedAt === 'string' ? x.updatedAt : ''
      }))
      .filter((x) => x.id && x.url)
      .sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt))
      .slice(0, 80)
  } catch {
    return []
  }
}

function loadSelectedFeishuDocUrl(): string {
  try {
    const url = normalizeDocUrl(localStorage.getItem(FEISHU_DOC_SELECTED_STORAGE_KEY) || '')
    return isFeishuDocUrl(url) ? url : ''
  } catch {
    return ''
  }
}

function saveFeishuDocLinks() {
  try {
    localStorage.setItem(FEISHU_DOC_LINKS_STORAGE_KEY, JSON.stringify(feishuDocLinks.value))
  } catch {
    /* localStorage 配额或隐私模式 */
  }
}

function saveSelectedFeishuDocUrl() {
  try {
    if (selectedFeishuDocUrl.value) {
      localStorage.setItem(FEISHU_DOC_SELECTED_STORAGE_KEY, selectedFeishuDocUrl.value)
    } else {
      localStorage.removeItem(FEISHU_DOC_SELECTED_STORAGE_KEY)
    }
  } catch {
    /* localStorage 配额或隐私模式 */
  }
}

function isFeishuDocUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return /(?:feishu|larksuite)\.cn$/i.test(u.hostname) && /\/(?:docx?|wiki|mindnotes|sheets|base)\//i.test(u.pathname)
  } catch {
    return false
  }
}

function normalizeDocUrl(url: string): string {
  try {
    const u = new URL(url)
    u.hash = ''
    return u.toString()
  } catch {
    return url
  }
}

function extractFeishuDocLinks(text: string): Array<{ url: string; title: string }> {
  const found = new Map<string, { url: string; title: string }>()
  const markdownLinkPattern = /\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+)\)/g
  for (const match of text.matchAll(markdownLinkPattern)) {
    const title = (match[1] || '').trim()
    const url = normalizeDocUrl((match[2] || '').trim())
    if (isFeishuDocUrl(url)) found.set(url, { url, title })
  }

  const urlPattern = /https?:\/\/[^\s<>"'，。；、)]+/g
  for (const match of text.matchAll(urlPattern)) {
    const url = normalizeDocUrl((match[0] || '').trim())
    if (isFeishuDocUrl(url) && !found.has(url)) found.set(url, { url, title: '' })
  }

  const titleMatch = text.match(/(?:文档标题|标题|文档名称)[:：]\s*([^\n\r]{1,80})/)
  const fallbackTitle = titleMatch?.[1]?.trim() || ''
  return [...found.values()].map((item) => ({
    ...item,
    title: item.title || fallbackTitle || '飞书文档'
  }))
}

function rememberFeishuDocLinks(text: string) {
  const links = extractFeishuDocLinks(text)
  if (!links.length) return
  const now = new Date().toISOString()
  const byUrl = new Map(feishuDocLinks.value.map((item) => [item.url, item]))
  for (const link of links) {
    const existing = byUrl.get(link.url)
    if (existing) {
      existing.title = link.title || existing.title
      existing.displayName = existing.displayName || link.title || existing.title || '飞书文档'
      existing.updatedAt = now
      continue
    }
    byUrl.set(link.url, {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      url: link.url,
      title: link.title,
      displayName: link.title || '飞书文档',
      createdAt: now,
      updatedAt: now
    })
  }
  feishuDocLinks.value = [...byUrl.values()]
    .sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt))
    .slice(0, 80)
  saveFeishuDocLinks()
}

function rememberFeishuDocLink(link: { url: string; title?: string }) {
  const url = normalizeDocUrl(link.url.trim())
  if (!isFeishuDocUrl(url)) return
  const title = link.title?.trim() || '飞书文档'
  const now = new Date().toISOString()
  const existing = feishuDocLinks.value.find((item) => item.url === url)
  if (existing) {
    feishuDocLinks.value = feishuDocLinks.value.map((item) =>
      item.url === url
        ? {
            ...item,
            title: title || item.title,
            displayName: item.displayName || title || item.title || '飞书文档',
            updatedAt: now
          }
        : item
    )
  } else {
    feishuDocLinks.value = [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        url,
        title,
        displayName: title,
        createdAt: now,
        updatedAt: now
      },
      ...feishuDocLinks.value
    ]
  }
  feishuDocLinks.value = feishuDocLinks.value
    .sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt))
    .slice(0, 80)
  saveFeishuDocLinks()
  selectedFeishuDocUrl.value = url
  saveSelectedFeishuDocUrl()
}

function selectFeishuDocLink(doc: FeishuDocLink) {
  const url = normalizeDocUrl(doc.url)
  selectedFeishuDocUrl.value = selectedFeishuDocUrl.value === url ? '' : url
  saveSelectedFeishuDocUrl()
}

function isSelectedFeishuDoc(doc: FeishuDocLink): boolean {
  return Boolean(selectedFeishuDocUrl.value && normalizeDocUrl(doc.url) === selectedFeishuDocUrl.value)
}

function renameFeishuDocLink(id: string, value: string) {
  const name = value.trim()
  feishuDocLinks.value = feishuDocLinks.value.map((item) =>
    item.id === id
      ? { ...item, displayName: name || item.title || '飞书文档', updatedAt: new Date().toISOString() }
      : item
  )
  saveFeishuDocLinks()
}

function startRenameFeishuDocLink(doc: FeishuDocLink) {
  editingFeishuDocLinkId.value = doc.id
  editingFeishuDocLinkName.value = doc.displayName || doc.title || '飞书文档'
}

function finishRenameFeishuDocLink(id: string) {
  if (editingFeishuDocLinkId.value !== id) return
  renameFeishuDocLink(id, editingFeishuDocLinkName.value)
  editingFeishuDocLinkId.value = ''
  editingFeishuDocLinkName.value = ''
}

function cancelRenameFeishuDocLink() {
  editingFeishuDocLinkId.value = ''
  editingFeishuDocLinkName.value = ''
}

function removeFeishuDocLink(id: string) {
  if (editingFeishuDocLinkId.value === id) cancelRenameFeishuDocLink()
  const removed = feishuDocLinks.value.find((item) => item.id === id)
  feishuDocLinks.value = feishuDocLinks.value.filter((item) => item.id !== id)
  if (removed && selectedFeishuDocUrl.value === normalizeDocUrl(removed.url)) {
    selectedFeishuDocUrl.value = ''
    saveSelectedFeishuDocUrl()
  }
  saveFeishuDocLinks()
}

function flushSessionToStorage() {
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

function shouldMigrateSavedProviderToCodex(provider: AgentProvider | undefined): boolean {
  if (provider !== 'cursor') return false
  try {
    if (localStorage.getItem(PROVIDER_MIGRATION_STORAGE_KEY) === 'done') return false
    localStorage.setItem(PROVIDER_MIGRATION_STORAGE_KEY, 'done')
    return true
  } catch {
    return true
  }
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

const hasDisplayedConclusion = computed(() => Boolean(displayedAssistant.value.trim()) || loading.value)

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
watch(question, persistDebounced)
watch(generatePrdLink, persistDebounced)
watch(generateTechDocLink, persistDebounced)
watch(testCollaborationContext, persistDebounced, { deep: true })
watch(testRiskAssessment, persistDebounced, { deep: true })
watch(analysis, persistDebounced)
watch(
  [backendBranch, frontendBranch],
  () => {
    branchScanToken += 1
    branchScanError.value = null
    branchScanInfo.value = ''
    if (!branchScanReady.value) {
      branchMatchedApps.value = []
      branchScanLoading.value = false
      branchScanRefreshing.value = false
      stopBranchScanPolling()
      persistDebounced()
      return
    }
    scanBranchMatchedAppsDebounced()
  }
)

const questionPlaceholder = computed(() => {
  switch (testCaseTab.value) {
    case 'generate':
      return '粘贴需求与技术说明、飞书文档/知识库链接、摘要；也可补充测试数据、灰度范围、老数据兼容、非必填参数置空、是否允许带缺口继续…'
    case 'upload':
      return '从 /Users/wangchengjun/Desktop/beifen/测试用例 选择文件并上传到 Agile。'
    case 'execute':
      return '说明要跑的用例范围、环境（sit/uat）、命令入口、标签/套件筛选、报告路径…'
    case 'reports':
      return '测试用例 HTML 报告列表模式：点击上方链接查看文件，或刷新目录…'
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
    case 'doc':
      return '持续输入要沉淀到飞书文档的数字、图片、文字、ID、结论或目标文档线索；默认优先整理成清晰表格。'
    case 'tools':
      return '小工具模式：当前提供时间戳转换、城市名与城市 ID 互查。'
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

const hasConversation = computed(() => chatMessages.value.length > 0)
function formatKbScore(score?: number): string {
  if (typeof score !== 'number' || Number.isNaN(score)) return '-'
  return `${Math.round(score * 100)}%`
}
const sendMainLabel = computed(() => {
  if (testCaseTab.value === 'generate') return loading.value ? '生成中…' : '生成测试用例'
  if (testCaseTab.value === 'reports') return testcaseReportsLoading.value ? '刷新中…' : '刷新列表'
  if (testCaseTab.value === 'upload') return agileUploadLoading.value ? '上传中…' : '上传到 Agile'
  if (testCaseTab.value === 'execute' && testcaseCaseFilesLoading.value) return '读取用例中…'
  if (testCaseTab.value === 'recording') return loading.value ? '录制中…' : '开始脚本录制'
  if (testCaseTab.value === 'monitor') return networkWatchLoading.value ? '刷新中…' : '刷新监测面板'
  if (testCaseTab.value === 'defect') return loading.value ? '提交中…' : '提交缺陷到飞书'
  if (testCaseTab.value === 'doc') return loading.value ? '生成中…' : '生成飞书文档'
  if (testCaseTab.value === 'tools') return '小工具'
  if (testCaseTab.value === 'knowledge' && knowledgeWorkspaceMode.value === 'ingest') {
    return knowledgeIngestLoading.value ? '识别中…' : knowledgeIngestPreview.value ? '刷新预览' : '识别归属'
  }
  if (testCaseTab.value === 'knowledge') return loading.value ? '匹配中…' : '复用知识库'
  return loading.value ? '分析中…' : '调用 Agent 分析'
})
const sendMainTitle = computed(() => {
  if (testCaseTab.value === 'generate') return loading.value ? '正在生成测试用例' : '根据 PRD、技术文档和补充说明生成测试用例'
  if (testCaseTab.value === 'reports') return '刷新测试用例报告列表'
  if (testCaseTab.value === 'upload') return '上传选中的测试用例文件到 Agile'
  if (testCaseTab.value === 'execute' && testcaseCaseFilesLoading.value) return '正在读取 Markdown 测试用例'
  if (testCaseTab.value === 'recording') return '通过 metersphere-automation skill 执行脚本录制并生成 MeterSphere 场景'
  if (testCaseTab.value === 'monitor') return '刷新实时监测面板'
  if (testCaseTab.value === 'defect') return '通过 feishu-defect-creator skill 提交飞书项目缺陷'
  if (testCaseTab.value === 'doc') return '直连 lark-cli docs 创建或更新飞书文档，不走 Agent 分析'
  if (testCaseTab.value === 'tools') return '小工具模式无需调用 Agent'
  if (testCaseTab.value === 'knowledge' && knowledgeWorkspaceMode.value === 'ingest') return '自动识别知识类型、目标笔记和写入方式，先预览再确认'
  if (testCaseTab.value === 'knowledge') return loading.value ? '正在匹配知识库' : '优先复用知识库，未命中再调用 Agent'
  return loading.value ? '分析中' : '调用 Agent 分析'
})
const analysisLoadingTitle = computed(() => {
  if (testcaseGenerateTask.value) return '正在生成测试用例…'
  if (testcaseExecuteTask.value) return '正在执行测试用例分析…'
  if (testCaseTab.value === 'doc') return '正在创建飞书文档…'
  return '正在生成分析结论…'
})
const analysisLoadingSubtitle = computed(() => {
  if (testcaseGenerateTask.value) {
    const elapsed = formatElapsedDuration(taskProgressNow.value - (testcaseGenerateTask.value.createdAt || Date.now()))
    const message = testcaseGenerateTask.value.message || '正在调用完整 autocase 生成链路，完成后会展示生成文件。'
    return `已耗时 ${elapsed} · ${message}`
  }
  if (testcaseExecuteTask.value) return testcaseExecuteProgressText.value
  if (testCaseTab.value === 'doc') return '正在直连 lark-cli docs，不调用 Agent。'
  return '请稍候，正在调用 Agent。'
})
const branchMatchedAppsVisible = computed(() => branchMatchedApps.value.slice(0, 80))
const branchScanReady = computed(() => Boolean(backendBranch.value.trim() || frontendBranch.value.trim()))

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
    branchMatchedApps.value.map((item) => `${item.app} ${item.backendBranch || ''} ${item.frontendBranch || ''}`).join('\n'),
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
    }
  }
  return [...byApp.values()].sort((a, b) => a.app.localeCompare(b.app))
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
          ? `origin 同步完成，已匹配 ${branchMatchedApps.value.length} 个应用。`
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
  branchScanRefreshing.value = false
  try {
    const result = await fetchBranchMatchedApps({
      backendBranch: requestedBackendBranch,
      frontendBranch: requestedFrontendBranch,
      refresh,
      background: refresh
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
      branchScanInfo.value = result.message || `origin 已是最新匹配状态。`
    } else if (result.message) {
      branchScanInfo.value = result.message
    }
  } catch (e) {
    if (!isCurrentScan()) return
    branchMatchedApps.value = []
    branchScanRefreshing.value = false
    branchScanError.value = e instanceof Error ? e.message : '分支扫描失败'
  } finally {
    if (isCurrentScan()) branchScanLoading.value = false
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
  testcaseGenerateTask.value = null
  testcaseExecuteTask.value = null
  stopTestcaseGeneratePolling()
  stopTestcaseExecutePolling()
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
        const restoredProvider =
          saved.providerTouched === true
            ? saved.provider
            : shouldMigrateSavedProviderToCodex(saved.provider)
              ? DEFAULT_AGENT_PROVIDER
              : DEFAULT_AGENT_PROVIDER
        if (restoredProvider === 'cursor' || restoredProvider === 'codex') {
          selectedProvider.value = restoredProvider
        }
        providerTouched.value = saved.providerTouched === true
        if (shouldMigrateSavedCursorModelToAuto(selectedProvider.value, saved.modelId)) {
          selectedModelId.value = 'auto'
        } else if (saved.modelId) {
          selectedModelId.value = resolveModelId(selectedProvider.value, saved.modelId)
        } else {
          selectedModelId.value = modelOptionsByProvider[selectedProvider.value][0].id
        }
        const visible = branchOptionsVisible.value
        if (saved.branch && visible.includes(saved.branch)) {
          branch.value = saved.branch
        }
        bindAppContext.value = saved.bindAppContext !== false
        backendBranch.value = (saved.backendBranch ?? '').trim()
        frontendBranch.value = (saved.frontendBranch ?? '').trim()
        branchMatchedApps.value = saved.branchMatchedApps ?? []
        question.value = saved.question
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
        testCaseTab.value = saved.testCaseTab ?? 'generate'
      }
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '加载应用列表失败'
  } finally {
    appsLoading.value = false
    skipSessionPersist.value = false
  }
  if (branchScanReady.value && !branchMatchedApps.value.length) void scanBranchMatchedApps()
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
    testcaseCaseFiles.value = data.files
    if (
      selectedTestcaseCaseName.value &&
      !data.files.some((file) => file.name === selectedTestcaseCaseName.value)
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
  const ok = window.confirm(`删除 Markdown 用例「${file.name}」？此操作不可撤销。`)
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

async function loadNetworkWatchDashboard() {
  networkWatchLoading.value = true
  networkWatchError.value = null
  try {
    const [health, candidates, drafts, submitted] = await Promise.all([
      fetchNetworkWatchHealth(),
      fetchNetworkWatchCandidates(),
      fetchNetworkWatchDrafts(),
      fetchNetworkWatchSubmitted()
    ])
    networkWatchHealth.value = health
    networkWatchCandidates.value = candidates
    networkWatchDrafts.value = drafts
    networkWatchSubmitted.value = submitted
  } catch (e) {
    networkWatchError.value = e instanceof Error ? e.message : '实时监测面板加载失败'
  } finally {
    networkWatchLoading.value = false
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

function feishuDocAttachmentMime(file: File): string {
  const byType = (file.type || '').split(';')[0]?.trim().toLowerCase()
  if (byType) return byType
  const lower = file.name.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.pdf')) return 'application/pdf'
  if (lower.endsWith('.har')) return 'application/x-har'
  if (lower.endsWith('.chls')) return 'application/x-charles-chls'
  if (lower.endsWith('.saz')) return 'application/x-fiddler-saz'
  if (lower.endsWith('.pcapng')) return 'application/x-pcapng'
  if (lower.endsWith('.pcap') || lower.endsWith('.cap')) return 'application/x-pcap'
  return 'application/octet-stream'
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

async function buildTestcaseCaseFileContext(): Promise<string> {
  if (testcaseCaseFilesError.value) {
    return `测试用例目录读取失败：${testcaseCaseFilesError.value}`
  }
  const selected = selectedTestcaseCaseFile()
  if (!selected) {
    return `测试用例目录：${testcaseReportsDir.value}\n当前未选择 .md 测试用例文件。`
  }
  const content = truncateTestcaseMarkdown(await fetchTestcaseFileText(selected.name, 'md'))
  return [
    `测试用例目录：${testcaseReportsDir.value}`,
    `已选择 Markdown 用例：${selected.name}`,
    `文件路径：${selected.path}`,
    `修改时间：${formatReportTime(selected.mtime) || selected.mtime}`,
    '',
    '#### Markdown 原文',
    '```markdown',
    content || '（文件为空）',
    '```'
  ].join('\n')
}

async function buildExecuteAgentQuestion(): Promise<string> {
  const extra = question.value.trim()
  return [
    '【任务】测试用例执行与问题分析：请结合当前仓库上下文、上方前端/后端分支匹配结果、用户说明，以及桌面 Obsidian 测试用例 Markdown，判断执行链路是否有问题。',
    '',
    '### 分析要求',
    '- 先解析下方已选择 Markdown 测试用例原文，提炼用例范围、前置条件、步骤和预期结果。',
    '- 结合界面传入的前端分支、后端分支或多应用分支上下文，检查代码实现/配置/脚本/接口契约是否支撑这些用例执行。',
    '- 尽量执行仓库中可运行的自动化检查/测试命令；若测试依赖环境、账号或外部服务无法运行，改为静态验证并在报告中说明阻塞原因。',
    '- 最后必须生成一个 HTML 格式测试执行报告，写入测试用例目录。',
    '- HTML 报告必须使用工作台式报告布局：首屏 report-hero + status-board，下面是 metric-grid 指标卡、执行命令时间线、用例逐条结论表、问题卡片、覆盖边界和人工补测清单。',
    '- HTML 必须内置完整 CSS：浅灰白背景、深灰正文、蓝色主色配合绿/橙/红状态色；状态标签统一使用 pass/fail/blocked/skip/risk；卡片圆角不超过 8px，边框清晰，阴影克制。',
    '- 表格必须放进横向滚动容器，结论表至少包含用例 ID、模块/场景、结论、验证方式、证据、备注/人工补测；所有 th/td/li/code/pre/small 必须可换行，避免长路径、命令、枚举串撑破页面。',
    '- 不要输出浏览器默认样式、纯 Markdown 转 HTML 或简单文档流；报告要像可直接归档/评审的测试执行工作台。',
    '',
    '### 已选择的 Obsidian Markdown 用例',
    await buildTestcaseCaseFileContext(),
    '',
    '### 用户说明',
    extra || '（请结合所选 Markdown 用例与代码理解）',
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
    branchMatchedApps.value.length
      ? `匹配应用：${branchMatchedApps.value.map((x) => `${x.app}${x.backendBranch ? ` 后端=${x.backendBranch}` : ''}${x.frontendBranch ? ` 前端=${x.frontendBranch}` : ''}`).join('；')}`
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
    branchMatchedApps.value.length
      ? `匹配应用：${branchMatchedApps.value.map((x) => `${x.app}${x.backendBranch ? ` 后端=${x.backendBranch}` : ''}${x.frontendBranch ? ` 前端=${x.frontendBranch}` : ''}`).join('；')}`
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
    severity: ''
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
    const payload = buildStandaloneDefectPayload()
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

function buildFeishuDocResultText(data: FeishuDocGenerateResponse): string {
  const lines = [
    `已${data.mode === 'append' ? '更新' : '创建'}飞书文档：${data.title}`,
    '',
    `[打开飞书文档](${data.url})`,
    data.message ? `\n${data.message}` : ''
  ].filter(Boolean)
  const media = data.insertedMedia ?? []
  if (media.length) {
    lines.push('')
    lines.push('图片 / 附件处理：')
    for (const item of media) {
      const status = item.pending ? '后台插入中' : item.ok ? '已插入' : '未插入'
      lines.push(`- ${status}：${item.filename}${item.error ? `（${item.error}）` : ''}`)
    }
  }
  return lines.join('\n')
}

async function insertFeishuDocImagesInBackground(doc: string, files: File[]) {
  const imageFiles = files.filter((file) => feishuDocAttachmentMime(file).startsWith('image/'))
  if (!doc || !imageFiles.length) return
  try {
    const payload = await filesToAnalyzePayload(imageFiles)
    const data = await insertFeishuDocMedia({ doc, attachments: payload })
    const summary = data.message || '图片后台插入完成'
    notice.value = notice.value ? `${notice.value}；${summary}` : summary
  } catch (e) {
    const msg = e instanceof Error ? e.message : '图片后台插入失败'
    notice.value = notice.value ? `${notice.value}；图片后台插入失败：${msg}` : `图片后台插入失败：${msg}`
  }
}

async function runFeishuDocGenerate() {
  error.value = null
  chatError.value = null
  notice.value = null
  testcaseGenerateTask.value = null
  testcaseExecuteTask.value = null
  stopTestcaseGeneratePolling()
  stopTestcaseExecutePolling()
  const qUser = question.value.trim()
  if (!qUser && !analysis.value.trim() && !chatMessages.value.length && !questionAttachments.value.length) {
    error.value = '当前没有可生成文档的素材；请先分析问题，或在下方补充文档主题/标题/素材。'
    return
  }
  loading.value = true
  const currentAnalysis = displayedAssistant.value.trim() || analysis.value.trim()
  analysis.value = ''
  sqlBlocks.value = []
  sqlRunResults.value = {}
  metaMode.value = ''
  kbMatchDetails.value = null
  try {
    const attachedFiles = questionAttachments.value.map((x) => x.file)
    const attachmentsPayload =
      attachedFiles.length > 0
        ? attachedFiles.map((file) => ({
            filename: file.name,
            mimeType: feishuDocAttachmentMime(file),
            dataBase64: ''
          }))
        : undefined
    const data = await generateFeishuDoc({
      question: qUser,
      targetDoc: selectedFeishuDocUrl.value || undefined,
      analysis: currentAnalysis,
      messages: chatMessages.value.slice(-30),
      app: branchMatchedApps.value.length ? '多应用上下文' : appChosen.value || '',
      backendBranch: backendBranch.value.trim(),
      frontendBranch: frontendBranch.value.trim(),
      branchMatchedApps: branchMatchedApps.value,
      attachments: attachmentsPayload
    })
    rememberFeishuDocLink({ url: data.url, title: data.title })
    const resultText = buildFeishuDocResultText(data)
    analysis.value = resultText
    metaMode.value = 'feishu-doc-direct'
    chatMessages.value = [
      ...chatMessages.value,
      { role: 'user', content: qUser || '生成飞书文档' },
      { role: 'assistant', content: resultText }
    ]
    activeTurnIndex.value = conversationTurns.value.length - 1
    questionAttachments.value = []
    notice.value = data.message || '已通过飞书文档直连接口完成'
    void insertFeishuDocImagesInBackground(data.documentId || data.url, attachedFiles)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '生成飞书文档失败'
  } finally {
    loading.value = false
  }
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
    testRiskError.value = '请先选择一份 Markdown 用例。'
    return
  }
  try {
    const testcaseMarkdown = await fetchTestcaseFileText(selected.name, 'md')
    await runTestRiskAssessment({ testcaseMarkdown })
  } catch (e) {
    testRiskError.value = e instanceof Error ? e.message : '读取 Markdown 用例失败'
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
      error.value = '当前没有可整理的分析结论；请先分析问题，或在下方简单描述要提交的缺陷。'
      return
    }
    void submitStandaloneDefect()
    return
  }
  if (testCaseTab.value === 'doc') {
    if (!qUser && !analysis.value.trim() && !chatMessages.value.length && !questionAttachments.value.length) {
      error.value = '当前没有可生成文档的素材；请先分析问题，或在下方补充文档主题/标题/素材。'
      return
    }
    void runFeishuDocGenerate()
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
  if (testCaseTab.value === 'execute') {
    if (!testcaseCaseFiles.value.length && !testcaseCaseFilesLoading.value) {
      await loadTestcaseCaseFiles()
    }
    if (!selectedTestcaseCaseFile()) {
      error.value = '请先选择一个 Markdown 测试用例。'
      return
    }
    let executeQuestion = ''
    try {
      executeQuestion = await buildExecuteAgentQuestion()
      const selected = selectedTestcaseCaseFile()
      const testcaseMarkdown = selected ? await fetchTestcaseFileText(selected.name, 'md') : ''
      await runTestRiskAssessment({ testcaseMarkdown, silent: true })
    } catch (e) {
      error.value = e instanceof Error ? e.message : '读取 Markdown 测试用例失败'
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

function testcaseExecuteStageLabel(stage?: string): string {
  if (stage === 'queued') return '排队中'
  if (stage === 'preparing') return '准备上下文'
  if (stage === 'running') return '批次执行中'
  if (stage === 'finalizing') return '汇总报告中'
  if (stage === 'complete') return '执行完成'
  if (stage === 'error') return '执行失败'
  return '执行中'
}

const testcaseExecuteProgressText = computed(() => {
  const task = testcaseExecuteTask.value
  if (!task || !loading) return ''
  const stage = testcaseExecuteStageLabel(task.stage)
  const cases = task.testcaseCount ?? 0
  const doneCases = task.completedCases ?? 0
  const batches = task.batchCount ?? 0
  const doneBatches = task.completedBatches ?? 0
  const detail =
    cases > 0
      ? `已处理 ${doneCases}/${cases} 条`
      : batches > 0
        ? `已完成 ${doneBatches}/${batches} 个批次`
        : ''
  return [stage, detail, task.message || '正在生成分析结论…'].filter(Boolean).join(' · ')
})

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
      stopTaskProgressClock()
      if (state.status === 'complete' && state.result) {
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
      stopTaskProgressClock()
      if (state.status === 'complete' && state.result) {
        const data = state.result
        analysis.value = data.analysis
        sqlBlocks.value = data.sql ?? []
        metaMode.value = data.meta?.mode ?? ''
        chatMessages.value = [
          { role: 'user', content: testcaseExecutePromptEcho.value || '测试执行分析' },
          { role: 'assistant', content: data.analysis }
        ].filter((m) => m.content.trim())
        notice.value = data.meta?.message ?? state.message ?? null
      } else if (state.status === 'error') {
        error.value = state.error || state.message || '测试执行失败'
      }
    } catch (e) {
      if (attempt < 2) {
        pollTestcaseExecuteTask(taskId, attempt + 1)
        return
      }
      loading.value = false
      stopTaskProgressClock()
      error.value = e instanceof Error ? e.message : '测试执行进度查询失败'
    }
  }, attempt < 4 ? 900 : 1500)
}

async function runAnalyze(opts?: { agentQuestion?: string; kbQuestion?: string; taskMode?: 'testcase-generate' | 'testcase-execute' | 'defect-submit' | 'script-recording' }) {
  error.value = null
  chatError.value = null
  notice.value = null
  testcaseExecuteTask.value = null
  testcaseGenerateTask.value = null
  stopTestcaseExecutePolling()
  stopTestcaseGeneratePolling()
  stopTaskProgressClock()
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

    if (opts?.taskMode === 'testcase-generate') {
      testcaseExecuteTask.value = null
      stopTestcaseExecutePolling()
      testcaseGeneratePromptEcho.value = qUser || qAgent
      const started = await startTestcaseGenerate({
        app: !standaloneSkillMode && bindAppContext.value && !branchMatchedApps.value.length ? appChosen.value : '',
        branch: !standaloneSkillMode && branchMatchedApps.value.length ? 'multi' : branch.value.trim() || 'main',
        provider: selectedProvider.value,
        modelId: selectedModelId.value,
        question: qAgent,
        useAppContext: !standaloneSkillMode && bindAppContext.value && Boolean(branchMatchedApps.value.length || appChosen.value),
        branchAppContexts: !standaloneSkillMode && bindAppContext.value ? branchMatchedApps.value : [],
        attachments: attachmentsPayload
      })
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

    if (opts?.taskMode === 'testcase-execute') {
      testcaseGenerateTask.value = null
      stopTestcaseGeneratePolling()
      testcaseExecutePromptEcho.value = qUser || qAgent
      const started = await startTestcaseExecute({
        app: !standaloneSkillMode && bindAppContext.value && !branchMatchedApps.value.length ? appChosen.value : '',
        branch: !standaloneSkillMode && branchMatchedApps.value.length ? 'multi' : branch.value.trim() || 'main',
        provider: selectedProvider.value,
        modelId: selectedModelId.value,
        question: qAgent,
        useAppContext: !standaloneSkillMode && bindAppContext.value && Boolean(branchMatchedApps.value.length || appChosen.value),
        branchAppContexts: !standaloneSkillMode && bindAppContext.value ? branchMatchedApps.value : []
      })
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
      stopTaskProgressClock()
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
  if (out.duplicate) return `这段内容已沉淀过，目标：${target}，不会重复写入。`
  return `已生成归属预览，尚未写入。准备${action}：${target}`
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
          <div v-else-if="loading && !displayedAssistant.trim()" class="analysis-loading">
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
                  class="testcase-tab testcase-tab--doc"
                  :class="{ 'testcase-tab--active': testCaseTab === 'doc' }"
                  :aria-selected="testCaseTab === 'doc'"
                  @click="toggleTestCaseTab('doc')"
                >
                  生成飞书文档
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
                  @click="testCaseTab = 'none'"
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
                  accept=".pdf,.har,.chls,.saz,.pcap,.pcapng,.cap,application/pdf,application/json,application/octet-stream,image/jpeg,image/png,image/gif,image/webp"
                  @change="onQuestionFileChange"
                />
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
                  <p>通过 `network-watch-service` 查看代理、浏览器、候选事故、AI 草稿和飞书提单结果。</p>
                </div>
                <button type="button" class="btn ghost sm" :disabled="networkWatchLoading" @click="loadNetworkWatchDashboard">
                  {{ networkWatchLoading ? '刷新中…' : '刷新' }}
                </button>
              </div>
              <p v-if="networkWatchError" class="alert testcase-report-error">{{ networkWatchError }}</p>
              <p v-else-if="networkWatchLaunchMessage" class="notice">{{ networkWatchLaunchMessage }}</p>
              <div class="monitor-launch-row">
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
              <div class="monitor-grid">
                <section class="monitor-card">
                  <div class="monitor-card-head">
                    <h4>健康状态</h4>
                    <span class="badge" :class="{ 'badge--ok': networkWatchHealth?.ok }">
                      {{ networkWatchHealth?.ok ? '服务正常' : '待检查' }}
                    </span>
                  </div>
                  <div class="monitor-item"><strong>更新时间：</strong>{{ formatReportTime(networkWatchHealth?.updatedAt || '') || '暂无' }}</div>
                  <div class="monitor-item"><strong>AI 草稿：</strong>{{ networkWatchHealth?.aiEnabled ? '已启用' : '未启用' }}</div>
                  <div class="monitor-item"><strong>飞书提单：</strong>{{ networkWatchHealth?.feishuEnabled ? '已启用' : '未启用' }}</div>
                  <pre class="monitor-pre">{{ JSON.stringify(networkWatchHealth?.proxy ?? {}, null, 2) }}</pre>
                </section>
                <section class="monitor-card">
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
                    </div>
                    <pre class="monitor-pre">{{ candidate.triggerRuleIds.join(', ') || '无规则标识' }}</pre>
                  </article>
                </section>
                <section class="monitor-card">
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
                <section class="monitor-card">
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
                  <p>时间戳转换、常用 ID 互查。城市映射收录 {{ CITY_ID_MAPPINGS.length }} 个城市，商户映射收录 {{ MERCHANT_ID_MAPPINGS.length }} 条记录。</p>
                </div>
              </div>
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
                  <h3>飞书缺陷提交</h3>
                  <p>复用测试报告里的缺陷提交链路；你只补充现象和真实操作用户信息。</p>
                </div>
                <span class="defect-submit-pill">test-lefit</span>
              </div>
              <div class="defect-guide-grid" aria-label="飞书缺陷提交流程">
                <article class="defect-guide-card defect-guide-card--flow">
                  <span class="defect-guide-kicker">提交流程</span>
                  <ol class="defect-step-list">
                    <li>
                      <span class="defect-step-index">1</span>
                      <p>描述缺陷现象，补充真实操作账号、环境、时间、traceId 或截图。</p>
                    </li>
                    <li>
                      <span class="defect-step-index">2</span>
                      <p>系统复用报告页逻辑，自动整理标题、描述、证据、复现步骤和定级。</p>
                    </li>
                    <li>
                      <span class="defect-step-index">3</span>
                      <p>自动匹配关联需求、负责人；缺口很少时才提示补字段。</p>
                    </li>
                  </ol>
                </article>
                <article class="defect-guide-card defect-guide-card--note">
                  <span class="defect-guide-kicker">你只需提供</span>
                  <div class="defect-note-body">
                    <div class="defect-chip-row">
                      <span>现象描述</span>
                      <span>操作用户</span>
                      <span>环境/时间</span>
                      <span>截图/traceId</span>
                    </div>
                    <p>定级、负责人、关联需求、证据摘要、复现步骤和修复建议会按测试报告同一套逻辑自动补齐。</p>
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
            <div v-if="testCaseTab === 'doc'" class="testcase-report-panel feishu-doc-panel">
              <div class="testcase-report-head feishu-doc-head">
                <div>
                  <span class="feishu-doc-eyebrow">Feishu Docs</span>
                  <h3>生成飞书文档</h3>
                  <p>表格整理，快速生成。</p>
                </div>
                <span class="feishu-doc-pill">表格优先</span>
              </div>
              <div class="feishu-doc-chip-row feishu-doc-chip-row--compact" aria-label="支持素材">
                <span>数字</span>
                <span>图片</span>
                <span>文字</span>
                <span>ID</span>
                <span>已有链接可追加</span>
              </div>
              <section class="feishu-doc-links" aria-label="已生成飞书文档链接">
                <div class="feishu-doc-links-head">
                  <div>
                    <span class="feishu-doc-kicker">链接</span>
                  </div>
                </div>
                <p v-if="!feishuDocLinks.length" class="field-hint feishu-doc-link-empty">
                  暂无已生成文档链接。
                </p>
                <div v-else class="feishu-doc-link-list">
                  <article
                    v-for="doc in feishuDocLinks"
                    :key="doc.id"
                    class="feishu-doc-link-item"
                    :class="{ 'feishu-doc-link-item--selected': isSelectedFeishuDoc(doc) }"
                  >
                    <button
                      type="button"
                      class="feishu-doc-link-select"
                      :class="{ 'feishu-doc-link-select--checked': isSelectedFeishuDoc(doc) }"
                      :aria-pressed="isSelectedFeishuDoc(doc)"
                      :title="isSelectedFeishuDoc(doc) ? '当前追加到此文档' : '选择为追加目标'"
                      @click="selectFeishuDocLink(doc)"
                    >
                      <span aria-hidden="true" />
                    </button>
                    <div class="feishu-doc-link-main">
                      <input
                        v-if="editingFeishuDocLinkId === doc.id"
                        v-model="editingFeishuDocLinkName"
                        class="control feishu-doc-link-edit"
                        type="text"
                        autofocus
                        @keyup.enter="finishRenameFeishuDocLink(doc.id)"
                        @keyup.esc="cancelRenameFeishuDocLink"
                        @blur="finishRenameFeishuDocLink(doc.id)"
                      />
                      <a v-else :href="doc.url" target="_blank" rel="noreferrer" :title="doc.url" class="feishu-doc-link-title">
                        {{ doc.displayName || doc.title || '打开飞书文档' }}
                      </a>
                      <span class="feishu-doc-link-time">
                        {{ isSelectedFeishuDoc(doc) ? '当前追加' : formatReportTime(doc.updatedAt || doc.createdAt) }}
                      </span>
                    </div>
                    <div class="feishu-doc-link-actions">
                      <button
                        type="button"
                        class="feishu-doc-link-action"
                        @click="editingFeishuDocLinkId === doc.id ? finishRenameFeishuDocLink(doc.id) : startRenameFeishuDocLink(doc)"
                      >
                        {{ editingFeishuDocLinkId === doc.id ? '保存' : '改名' }}
                      </button>
                      <button type="button" class="feishu-doc-link-remove" title="移除链接记录" @click="removeFeishuDocLink(doc.id)">
                        删除
                      </button>
                    </div>
                  </article>
                </div>
              </section>
            </div>
            <div v-if="testCaseTab === 'execute'" class="testcase-report-panel testcase-case-panel">
              <div class="testcase-report-head">
                <div>
                  <h3>测试用例 Markdown</h3>
                  <p>执行区会读取桌面测试用例目录中的 Markdown 文件。先选中一份用例，再继续生成执行分析与 HTML 报告。</p>
                </div>
                <button type="button" class="btn ghost sm" :disabled="testcaseCaseFilesLoading" @click="loadTestcaseCaseFiles">
                  {{ testcaseCaseFilesLoading ? '刷新中…' : '刷新' }}
                </button>
              </div>
              <div class="testcase-report-overview testcase-report-overview--cases">
                <article class="testcase-overview-card">
                  <span class="testcase-overview-label">当前选中</span>
                  <strong class="testcase-overview-value testcase-overview-value--sm">
                    {{ selectedTestcaseCaseName || '未选择' }}
                  </strong>
                  <span class="testcase-overview-sub">
                    {{ selectedTestcaseCaseName ? '可继续执行分析' : '请先选一份 Markdown 用例' }}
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
                    <p>{{ testRiskAssessment?.summary.conclusion || testRiskError || '执行前会读取选中的 Markdown 用例，并把发布前风险结论写入 HTML 报告。' }}</p>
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
              <p v-else-if="testcaseCaseFilesLoading" class="field-hint">正在读取 Markdown 测试用例…</p>
              <p v-else-if="!testcaseCaseFiles.length" class="field-hint">目录下暂无 Markdown 测试用例。</p>
              <template v-else>
                <div class="form-context-fields branch-context-fields branch-context-fields--execute" :class="{ 'form-context-fields--muted': !bindAppContext }">
                  <label class="field branch-input-field">
                    <span class="label">后端分支名 / 应用名</span>
                    <input
                      v-model.trim="backendBranch"
                      class="control"
                      type="text"
                      placeholder="feature/backend-branch 或 lefit-cms，可留空"
                      autocomplete="off"
                    />
                  </label>

                  <label class="field branch-input-field">
                    <span class="label">前端分支名 / 应用名</span>
                    <input
                      v-model.trim="frontendBranch"
                      class="control"
                      type="text"
                      placeholder="feature/frontend-branch、origin/feature/... 或 leoao-mobile，可留空"
                      autocomplete="off"
                    />
                  </label>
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
                      <span v-if="branchScanInfo" class="branch-match-status">{{ branchScanInfo }}</span>
                    </p>
                    <ul class="branch-match-list branch-match-list--execute">
                      <li v-for="item in branchMatchedAppsVisible" :key="item.app" class="branch-match-item branch-match-item--execute">
                        <span class="branch-match-app" :title="item.app">{{ item.app }}</span>
                        <span v-if="item.backendBranch" class="branch-tag branch-tag--backend">后端 {{ item.backendBranch }}</span>
                        <span v-if="item.frontendBranch" class="branch-tag branch-tag--frontend">前端 {{ item.frontendBranch }}</span>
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
                    <h4>Markdown 用例列表</h4>
                    <p>按修改时间倒序排列；点击卡片选中，选中态会用于后续执行分析。</p>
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
            <template v-if="testCaseTab === 'generate'">
              <div class="form-context-fields branch-context-fields branch-context-fields--execute" :class="{ 'form-context-fields--muted': !bindAppContext }">
                <label class="field branch-input-field">
                  <span class="label">后端分支名 / 应用名</span>
                  <input
                    v-model.trim="backendBranch"
                    class="control"
                    type="text"
                    placeholder="feature/backend-branch 或 lefit-cms，可留空"
                    autocomplete="off"
                  />
                </label>

                <label class="field branch-input-field">
                  <span class="label">前端分支名 / 应用名</span>
                  <input
                    v-model.trim="frontendBranch"
                    class="control"
                    type="text"
                    placeholder="feature/frontend-branch、origin/feature/... 或 leoao-mobile，可留空"
                    autocomplete="off"
                  />
                </label>
              </div>
              <section class="branch-match-card branch-match-card--execute">
                <div class="branch-match-head branch-match-head--execute">
                  <div class="branch-match-copy branch-match-copy--execute">
                    <h3 class="branch-match-title">匹配应用</h3>
                    <p class="field-hint branch-match-desc branch-match-desc--execute">
                      {{ contextModeText }}；可填分支名或应用名。填应用名时直接取该应用 master 分支，命中后本次测试用例生成会携带这些应用上下文。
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
                <p v-else-if="!branchScanReady" class="field-hint">填写任意一个分支名或应用名后会自动匹配应用，并在生成时带入上下文。</p>
                <p v-else-if="branchScanLoading && !branchMatchedApps.length" class="field-hint">正在快速检查本地分支引用…</p>
                <p v-else-if="branchScanRefreshing && !branchMatchedApps.length" class="field-hint branch-match-status-line">
                  <span class="branch-sync-dot" aria-hidden="true" />
                  {{ branchScanInfo || '正在后台同步 origin…' }}
                </p>
                <p v-else-if="!branchMatchedApps.length" class="field-hint warn">暂未匹配到应用；本次测试用例生成将不会附带应用绑定结果。</p>
                <template v-else>
                  <p class="branch-match-summary" :class="{ 'branch-match-summary--syncing': branchScanRefreshing }">
                    <span v-if="branchScanRefreshing" class="branch-sync-dot" aria-hidden="true" />
                    已匹配 {{ branchMatchedApps.length }} 个应用，将随本次测试用例生成带入。
                    <span v-if="branchScanInfo" class="branch-match-status">{{ branchScanInfo }}</span>
                  </p>
                  <ul class="branch-match-list branch-match-list--execute">
                    <li v-for="item in branchMatchedAppsVisible" :key="item.app" class="branch-match-item branch-match-item--execute">
                      <span class="branch-match-app" :title="item.app">{{ item.app }}</span>
                      <span v-if="item.backendBranch" class="branch-tag branch-tag--backend">后端 {{ item.backendBranch }}</span>
                      <span v-if="item.frontendBranch" class="branch-tag branch-tag--frontend">前端 {{ item.frontendBranch }}</span>
                    </li>
                  </ul>
                </template>
                <p v-if="branchScanInfo && !branchMatchedApps.length" class="field-hint branch-match-status-line">{{ branchScanInfo }}</p>
                <p v-if="branchMatchedApps.length > branchMatchedAppsVisible.length" class="field-hint branch-match-footnote">
                  仅展示前 {{ branchMatchedAppsVisible.length }} 个，生成会携带全部 {{ branchMatchedApps.length }} 个应用。
                </p>
              </section>
            </template>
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
            <div v-if="testCaseTab !== 'upload' && testCaseTab !== 'tools'" class="dialog-composer">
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
                      支持粘贴/拖放图片；PDF / HAR / Charles / pcap 最多 {{ ANALYZE_ATTACH_MAX_FILES }} 个，总计 {{ formatAttachSize(ANALYZE_ATTACH_MAX_TOTAL_BYTES) }}
                    </span>
                  </div>
                  <div class="dialog-composer-actions">
                    <button
                      v-if="!(testCaseTab === 'knowledge' && knowledgeWorkspaceMode === 'ingest')"
                      type="button"
                      class="btn ghost followup-btn"
                      :disabled="testCaseTab === 'reports' || testCaseTab === 'monitor' || loading || chatLoading || !hasConversation"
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
                      :disabled="loading || chatLoading || testcaseReportsLoading || testcaseCaseFilesLoading || agileUploadFilesLoading || agileUploadLoading || networkWatchLoading || networkWatchLaunching || knowledgeIngestLoading || knowledgeIngestWriting"
                      @click="beginAnalyze"
                    >
                      <span v-if="loading || testcaseReportsLoading || testcaseCaseFilesLoading || agileUploadFilesLoading || agileUploadLoading || networkWatchLoading" class="spinner" aria-hidden="true" />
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

            <div v-if="testCaseTab === 'reports' || testCaseTab === 'monitor'" class="composer-toolbar actions actions-with-testcase composer-toolbar--legacy">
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
                  :disabled="testCaseTab === 'reports' || testCaseTab === 'monitor' || testCaseTab === 'upload' || loading || chatLoading || !hasConversation"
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
                  :disabled="loading || chatLoading || testcaseReportsLoading || testcaseCaseFilesLoading || agileUploadFilesLoading || agileUploadLoading || networkWatchLoading || networkWatchLaunching"
                  @click="beginAnalyze"
                >
                  <span v-if="loading || testcaseReportsLoading || testcaseCaseFilesLoading || agileUploadFilesLoading || agileUploadLoading || networkWatchLoading" class="spinner" aria-hidden="true" />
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

.branch-match-status {
  color: #93c5fd;
  font-weight: 600;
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

.testcase-tab--doc {
  color: #99f6e4;
  background: rgba(20, 184, 166, 0.14);
  border-color: rgba(94, 234, 212, 0.42);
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

.testcase-tab--active.testcase-tab--doc {
  color: #f0fdfa;
  background: rgba(20, 184, 166, 0.28);
  border-color: rgba(153, 246, 228, 0.65);
  box-shadow: 0 0 0 1px rgba(45, 212, 191, 0.22);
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

.feishu-doc-panel {
  gap: 14px;
  min-height: 0;
  border-color: rgba(94, 234, 212, 0.2);
  background:
    radial-gradient(circle at top right, rgba(20, 184, 166, 0.14), transparent 34%),
    linear-gradient(180deg, rgba(15, 23, 42, 0.68), rgba(15, 23, 42, 0.5));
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

.monitor-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.18);
  background: rgba(2, 6, 23, 0.34);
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

.feishu-doc-head {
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

.feishu-doc-head h3 {
  color: #ccfbf1;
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

.feishu-doc-eyebrow {
  display: block;
  margin-bottom: 5px;
  color: #5eead4;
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

.feishu-doc-pill {
  flex: 0 0 auto;
  padding: 7px 11px;
  border: 1px solid rgba(94, 234, 212, 0.24);
  border-radius: 999px;
  background: rgba(20, 184, 166, 0.12);
  color: #99f6e4;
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

.feishu-doc-kicker {
  display: block;
  margin-bottom: 10px;
  color: #5eead4;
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

.feishu-doc-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 6px;
}

.feishu-doc-chip-row--compact {
  margin: -2px 0 8px;
}

.feishu-doc-chip-row span {
  padding: 5px 9px;
  border: 1px solid rgba(94, 234, 212, 0.18);
  border-radius: 999px;
  background: rgba(20, 184, 166, 0.1);
  color: #ccfbf1;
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

.feishu-doc-links {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border: 1px solid rgba(94, 234, 212, 0.14);
  border-radius: 16px;
  background: rgba(15, 23, 42, 0.38);
}

.feishu-doc-links-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.feishu-doc-links-head p,
.feishu-doc-link-empty {
  margin: 0;
  color: #94a3b8;
  font-size: 12px;
  line-height: 1.5;
}

.feishu-doc-link-list {
  display: grid;
  gap: 8px;
}

.feishu-doc-link-item {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 56px;
  padding: 10px 12px;
  border: 1px solid rgba(148, 163, 184, 0.12);
  border-radius: 12px;
  background: rgba(2, 6, 23, 0.32);
}

.feishu-doc-link-item--selected {
  border-color: rgba(94, 234, 212, 0.44);
  background: rgba(20, 184, 166, 0.1);
}

.feishu-doc-link-select {
  display: inline-grid;
  place-items: center;
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid rgba(148, 163, 184, 0.26);
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.72);
  cursor: pointer;
}

.feishu-doc-link-select span {
  width: 12px;
  height: 12px;
  border-radius: 999px;
  background: transparent;
}

.feishu-doc-link-select--checked {
  border-color: rgba(94, 234, 212, 0.88);
  background: rgba(20, 184, 166, 0.16);
}

.feishu-doc-link-select--checked span {
  background: #5eead4;
  box-shadow: 0 0 12px rgba(94, 234, 212, 0.42);
}

.feishu-doc-link-main {
  display: grid;
  gap: 3px;
  flex: 1 1 auto;
  min-width: 0;
}

.feishu-doc-link-title {
  overflow: hidden;
  color: #99f6e4;
  font-size: 14px;
  font-weight: 700;
  text-decoration: none;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.feishu-doc-link-title:hover {
  text-decoration: underline;
}

.feishu-doc-link-time {
  color: #64748b;
  font-size: 12px;
}

.feishu-doc-link-edit {
  width: min(520px, 100%);
  min-height: 34px;
  padding: 7px 9px;
}

.feishu-doc-link-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}

.feishu-doc-link-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 0 10px;
  border: 1px solid rgba(94, 234, 212, 0.16);
  border-radius: 9px;
  background: rgba(15, 23, 42, 0.3);
  color: #ccfbf1;
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
  text-decoration: none;
  cursor: pointer;
}

.feishu-doc-link-action:hover {
  border-color: rgba(94, 234, 212, 0.36);
  background: rgba(20, 184, 166, 0.12);
}

.feishu-doc-link-remove {
  min-height: 32px;
  padding: 0 10px;
  border: 1px solid rgba(248, 113, 113, 0.22);
  border-radius: 9px;
  background: rgba(127, 29, 29, 0.16);
  color: #fecaca;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

.feishu-doc-link-remove:hover {
  border-color: rgba(252, 165, 165, 0.5);
  background: rgba(127, 29, 29, 0.26);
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

  .feishu-doc-link-item {
    flex-direction: column;
    align-items: stretch;
  }

  .feishu-doc-link-actions {
    justify-content: flex-start;
    flex-wrap: wrap;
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
  .knowledge-ingest-head,
  .feishu-doc-head {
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
  .lookup-tool-card {
    grid-template-columns: 1fr;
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
