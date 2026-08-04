/**
 * 本地 API：8787
 * GET /api/apps — freenomwork 根目录下的一级子目录名（应用）
 * GET /api/branches?app= — 先节流触发 git fetch origin --prune（更新远程跟踪分支），再聚合：近期 commit 装饰 → origin/* → 本地 heads（默认最多 40 条）
 * GET /api/branch-apps — 按输入分支匹配工作区应用；refresh=1 时先同步所有应用 origin，再返回最终匹配结果
 * GET /api/branch-apps/scan?id= — 查询后台分支同步任务状态
 * 分析 / 追问前：在应用目录内 git 检出界面所选分支（可用 AGENT_UI_SKIP_GIT_CHECKOUT 关闭）；失败返回 409
 * GET /api/db/status — MySQL 连接状态（读 .env）
 * GET /api/db/schemas — 可见库列表（只读）
 * GET /api/db/tables?database= — 指定库下的表名（只读）
 * GET /api/db/preview?database=&table=&limit= — 指定库表预览（只读 SELECT … LIMIT）
 * POST /api/db/run-select — 执行单条只读 SELECT / WITH…SELECT（结果上限 500 行）
 * POST /api/user-groups/validate — 输入用户 ID，自动枚举并校验 SIT/UAT 实时命中的用户分群
 * POST /api/knowledge-base/save — 会话 Markdown 写入 OBSIDIAN_KB_DIR：规范化排版、语义文件名、按 reusable_question 去重；重复旧文件归档不删除
 * POST /api/knowledge-base/match — 知识库复用：递归读取可复用笔记；精确「除数字外相同」优先；措辞接近则模糊命中，减少轻微改写重复推理
 * POST /api/knowledge-base/gbrain/sync — 将 OBSIDIAN_KB_DIR 导入 GBrain 索引；不复制知识源，只重建检索层
 * POST /api/knowledge-base/ingest — 知识增量沉淀：输入一段信息，自动分类、预览归属；mode=write 时追加或新建 Obsidian 笔记
 * GET /api/testcase-reports?type=html|md — 列出 Obsidian 测试用例目录下的 HTML 报告或 Markdown 用例，按修改时间倒序
 * GET /api/code-preview?reference= — 只读预览工作区代码文件，供测试报告“代码位置”点击查看
 * POST /api/testcase-reports/supplement-case — 在测试用例 HTML/Markdown 中追加人工补充用例
 * GET /api/report-comments?reportName=&issueKey= — 查询测试执行报告问题卡留言
 * POST /api/report-comments — 给测试执行报告问题卡追加留言，供开发/测试在报告页内回复
 * POST /api/http-request/send — 测试报告内接口调试/压测的本地 HTTP 代理
 * GET /api/http-request/defaults — 测试报告内接口调试/压测的本地占位符与网关默认值
 * POST /api/tracking/verify — 服务端登录神策 Hue，批量核验报告配置的埋点及必填属性
 * POST /api/report-defects/submit — 从测试执行报告直接创建飞书项目缺陷；需求/经办人来自显式映射或报告页补齐
 * POST /api/test-risk/assess — 发布前风险体检：本地风险模式 + 历史线上缺陷样本，输出覆盖缺口与建议
 * POST /api/test-risk/refresh-marketing-defects — 手动刷新营销域 PROD 缺陷样本并导入 knowledge-db
 * GET /api/test-lifecycle/status — 当前测试生命周期、阶段状态与两个总控 Skill 的安装就绪度
 * POST /api/feishu-docs/generate — 直连 lark-cli docs +create/+update 生成飞书文档，不走通用 Agent 分析链路
 * POST /api/analyze — 可选 attachments[]：{ filename, mimeType, dataBase64 }，落盘至 tmp/agent-uploads 并并入 Agent 问题（PDF 抽取正文；HAR/chls 等抓包见类型说明）
 * GET /api/agile/case-upload-files — 列出本机 agile-case-upload 对接目录中的测试用例文件
 * POST /api/agile/upload-case-file-from-dir — 从本机 agile-case-upload 对接目录选中文件并上传到 Agile
 * POST /api/agile/upload-case-file — 上传本地测试用例文档到 Agile 平台，返回导入后的 caseId，并创建 sit/uat/pro 测试任务
 */
import http from 'node:http'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { existsSync, readFileSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { homedir, tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import MarkdownIt from 'markdown-it'
import {
  canMysqlConnect,
  hasMysqlDatabase,
  mysqlConfigForDatabase,
  mysqlConfiguredProfiles,
  mysqlEnvConfig,
  mysqlFindSchemasForTableAcrossProfiles,
  mysqlListSchemas,
  mysqlListTables,
  mysqlPreviewRows,
  mysqlRunSelect,
  mysqlStatus
} from './db.mjs'
import { createKnowledgeBaseService } from './knowledge-base.mjs'
import { routeSqlBlocks } from './sharding-router.mjs'
import { createUserGroupValidationService } from './user-group-validation.mjs'
import { NEWBIE_TRACKING_EVENTS, verifyTrackingEvents } from './shence-hue.mjs'
import {
  flowLayoutIssueSummary,
  hasNoFlowEdgesThroughNodes,
  hasNoMergedFlowBranches,
  hasNonOverlappingFlowNodes,
  hasSafeFlowNodeSpacing
} from './testcase-flow-layout.mjs'
import {
  enhanceTestcaseFlowPanelHtml,
  hasStableTestcaseFlowPanelStructure,
  hasStableTestcaseSqlPanelStructure
} from './testcase-artifact-quality.mjs'
import {
  TESTCASE_SOURCE_FILENAME,
  renderTestcaseArtifactsFromSourceFile
} from './testcase-source-renderer.mjs'
import {
  createManualTestSession,
  createTestLifecycleContext,
  evaluateLifecycleDefectGate,
  lifecycleIdentityMatches,
  lifecycleSummary,
  mergeTestLifecycleContext,
  normalizeLifecycleId,
  normalizeTestCases,
  normalizeTestOracles,
  validateTestLifecycleContext
} from './test-lifecycle.mjs'
import {
  buildLocalKnowledgeTestDataPlan,
  enforceTestDataMqEndpoint,
  TEST_DATA_RECIPE_CATALOG
} from './test-data-recipes.mjs'

const execFileAsync = promisify(execFile)
const userGroupValidationService = createUserGroupValidationService()

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = path.resolve(__dirname, '..')

function isClientDisconnectError(error) {
  return (
    error?.code === 'EPIPE' ||
    error?.code === 'ECONNRESET' ||
    error?.code === 'ERR_STREAM_DESTROYED' ||
    /(?:write EPIPE|socket hang up|aborted|stream destroyed)/i.test(String(error?.message || error || ''))
  )
}

function ignoreClosedStdStream(stream) {
  stream?.on?.('error', (error) => {
    if (isClientDisconnectError(error)) return
    throw error
  })
}

ignoreClosedStdStream(process.stdout)
ignoreClosedStdStream(process.stderr)

process.on('uncaughtException', (error) => {
  if (isClientDisconnectError(error)) {
    console.warn('[agent-analysis-ui] ignored client disconnect:', error?.code || error?.message || error)
    return
  }
  console.error('[agent-analysis-ui] uncaught exception:', error)
  process.exit(1)
})

const AGENT_UPLOAD_DIR = path.resolve(
  process.env.AGENT_UPLOAD_DIR || path.join(PROJECT_ROOT, 'tmp', 'agent-uploads')
)
const FEISHU_DOC_TMP_DIR = path.join(PROJECT_ROOT, 'tmp', 'feishu-docs')
const TESTCASE_GENERATE_TASK_DIR = path.join(PROJECT_ROOT, 'tmp', 'testcase-generate-tasks')
const TESTCASE_GENERATE_WORK_ROOT = path.join(PROJECT_ROOT, 'tmp', 'testcase-generate-work')
const TESTCASE_REFERENCE_IMAGE_DIRNAME = '__testcase-reference-images'
const TESTCASE_REFERENCE_IMAGE_MANIFEST = '__TESTCASE_REFERENCE_IMAGES.json'
const MAX_TESTCASE_REFERENCE_IMAGES = Math.max(1, Math.min(20, Number(process.env.TESTCASE_REFERENCE_IMAGE_MAX_COUNT || 8)))
const MAX_TESTCASE_REFERENCE_IMAGE_BYTES = Math.max(
  256 * 1024,
  Math.min(20 * 1024 * 1024, Number(process.env.TESTCASE_REFERENCE_IMAGE_MAX_BYTES || 8 * 1024 * 1024))
)
const MAX_TESTCASE_REFERENCE_IMAGE_TOTAL_BYTES = Math.max(
  MAX_TESTCASE_REFERENCE_IMAGE_BYTES,
  Math.min(40 * 1024 * 1024, Number(process.env.TESTCASE_REFERENCE_IMAGE_MAX_TOTAL_BYTES || 16 * 1024 * 1024))
)
const TESTCASE_GENERATE_EARLY_GATE_POLL_MS = Math.max(
  1_000,
  Number(process.env.TESTCASE_GENERATE_EARLY_GATE_POLL_MS || 2_000)
)
const TESTCASE_GENERATE_EARLY_GATE_STABLE_MS = Math.max(
  1_000,
  Number(process.env.TESTCASE_GENERATE_EARLY_GATE_STABLE_MS || 3_000)
)
const TESTCASE_GENERATE_ARTIFACT_IDLE_MS = Math.max(
  3_000,
  Number(process.env.TESTCASE_GENERATE_ARTIFACT_IDLE_MS || 6_000)
)
const TESTCASE_GENERATE_NO_ARTIFACT_WARN_MS = Math.max(
  15_000,
  Number(process.env.TESTCASE_GENERATE_NO_ARTIFACT_WARN_MS || 60 * 1000)
)
const AGILE_CASE_UPLOAD_DIR = process.env.AGILE_CASE_UPLOAD_DIR || '/Users/wangchengjun/Desktop/beifen/测试用例'
const KNOWLEDGE_DB_DIR = path.resolve(process.env.KNOWLEDGE_DB_DIR || path.join(PROJECT_ROOT, '..', 'knowledge-db'))
const TEST_RISK_DB_PATH = path.resolve(
  process.env.TEST_RISK_DB_PATH || path.join(KNOWLEDGE_DB_DIR, 'test-risk-patterns.sqlite')
)
const TEST_RISK_IMPORT_SCRIPT = path.resolve(
  process.env.TEST_RISK_IMPORT_SCRIPT || path.join(KNOWLEDGE_DB_DIR, 'import_feishu_defects.py')
)
const REQUEST_RUNNER_DEFAULTS_PATH = path.resolve(
  process.env.REQUEST_RUNNER_DEFAULTS_PATH || path.join(PROJECT_ROOT, 'config', 'request-runner-defaults.json')
)
const TEST_RISK_RUNS_DIR = path.resolve(process.env.TEST_RISK_RUNS_DIR || path.join(KNOWLEDGE_DB_DIR, 'runs'))
const MAX_ANALYZE_ATTACH_COUNT = 6
const MAX_REQUEST_BODY_BYTES = Number(process.env.AGENT_UI_MAX_BODY_BYTES || 56 * 1024 * 1024)
const MAX_AGILE_UPLOAD_BYTES = Number(process.env.AGILE_UPLOAD_MAX_BYTES || 30 * 1024 * 1024)
const MAX_FEISHU_DOC_ROWS = Number(process.env.FEISHU_DOC_MAX_ROWS || 80)
const FEISHU_DOC_WRITE_TIMEOUT_MS = Number(process.env.FEISHU_DOC_WRITE_TIMEOUT_MS || 45000)
const FEISHU_DOC_MEDIA_TIMEOUT_MS = Number(process.env.FEISHU_DOC_MEDIA_TIMEOUT_MS || 90000)
const AGILE_BASE_URL = String(process.env.AGILE_BASE_URL || 'https://agile.leoao-inc.com').replace(/\/$/, '')
const FEISHU_PROJECT_BASE_URL = String(process.env.FEISHU_PROJECT_BASE_URL || 'https://project.feishu.cn').replace(/\/$/, '')
const FEISHU_PROJECT_KEY = String(process.env.FEISHU_PROJECT_KEY || 'test-lefit').trim()
const FEISHU_WORK_ITEM_TYPE = String(process.env.FEISHU_WORK_ITEM_TYPE || 'issue').trim()
const FEISHU_PROJECT_MCP_DEFAULT_URL = 'https://project.feishu.cn/mcp_server/v1'
const FEISHU_PROJECT_MCP_PROTOCOL_VERSION = '2025-03-26'
const AGILE_CASE_UPLOAD_SCRIPT =
  process.env.AGILE_CASE_UPLOAD_SCRIPT ||
  '/Users/wangchengjun/.codex/skills/agile-case-upload/scripts/upload_agile_case_file.py'
const DEFAULT_AGILE_RECORD_OWNER = '王成军'
const REPORT_DEFECT_DEFAULT_TESTER = String(process.env.REPORT_DEFECT_TESTER || DEFAULT_AGILE_RECORD_OWNER).trim()
const AGILE_TEST_TASK_TITLES = ['sit', 'uat', 'pro']
const ANALYZE_ATTACH_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'application/pdf',
  'application/x-har',
  'application/x-charles-chls',
  'application/x-fiddler-saz',
  'application/x-pcap',
  'application/x-pcapng',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/x-xmind'
])

function agileCaseDetailUrl(caseId) {
  const id = String(caseId || '').trim()
  return id ? `${AGILE_BASE_URL}/#/case/caseDetail/${encodeURIComponent(id)}` : AGILE_BASE_URL
}

/** 与前端一致：按原始文件名后缀纠正浏览器常给的 octet-stream / json */
function normalizeAnalyzeAttachmentMime(filename, mimeRaw) {
  const lower = String(filename || '').toLowerCase()
  const m = String(mimeRaw || '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  if (lower.endsWith('.har')) {
    if (!m || m === 'application/octet-stream' || m === 'application/json' || m === 'text/plain') {
      return 'application/x-har'
    }
  }
  if (lower.endsWith('.chls')) {
    if (!m || m === 'application/octet-stream') return 'application/x-charles-chls'
  }
  if (lower.endsWith('.saz')) {
    if (!m || m === 'application/octet-stream') return 'application/x-fiddler-saz'
  }
  if (lower.endsWith('.pcapng')) {
    if (!m || m === 'application/octet-stream') return 'application/x-pcapng'
  }
  if (lower.endsWith('.pcap') || lower.endsWith('.cap')) {
    if (!m || m === 'application/octet-stream') return 'application/x-pcap'
  }
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'text/markdown'
  if (lower.endsWith('.csv')) return 'text/csv'
  if (lower.endsWith('.json')) return 'application/json'
  if (lower.endsWith('.xlsx')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  if (lower.endsWith('.xmind')) return 'application/x-xmind'
  return m
}

function safeAgentUploadBasename(name) {
  const base = path
    .basename(String(name || 'file'))
    .replace(/[^\w.\-\u4e00-\u9fff]+/g, '_')
    .replace(/_+/g, '_')
  if (!base || base === '.' || base === '..') return `file-${Date.now()}`
  return base.length > 120 ? `${base.slice(0, 110)}_${Date.now()}` : base
}

function safeAgileUploadFilename(name) {
  const base = path.basename(String(name || 'case-file')).replace(/[\r\n/\\]+/g, '_').trim()
  if (!base || base === '.' || base === '..') return `case-file-${Date.now()}.xmind`
  return base.length > 160 ? `${base.slice(0, 145)}_${Date.now()}${path.extname(base).slice(0, 10)}` : base
}

function agileCaseUploadType(name) {
  const ext = path.extname(String(name || '')).toLowerCase().replace(/^\./, '')
  if (!ext) return 'file'
  return ext
}

function isAgileCaseUploadFile(name) {
  const ext = path.extname(String(name || '')).toLowerCase()
  return new Set(['.xmind', '.md', '.html', '.htm', '.xlsx', '.xls', '.docx', '.doc', '.pdf']).has(ext)
}

function resolveAgileCaseUploadPath(name) {
  const safeName = path.basename(String(name || ''))
  if (!safeName || safeName === '.' || safeName === '..') throw new Error('文件名无效')
  const full = path.resolve(AGILE_CASE_UPLOAD_DIR, safeName)
  const root = path.resolve(AGILE_CASE_UPLOAD_DIR)
  if (full !== root && !full.startsWith(`${root}${path.sep}`)) throw new Error('文件路径越界')
  return { name: safeName, full }
}

async function listAgileCaseUploadFiles() {
  const entries = await readdir(AGILE_CASE_UPLOAD_DIR, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (entry.name.startsWith('.')) continue
    if (!isAgileCaseUploadFile(entry.name)) continue
    const full = path.join(AGILE_CASE_UPLOAD_DIR, entry.name)
    let st
    try {
      st = await stat(full)
    } catch {
      continue
    }
    files.push({
      name: entry.name,
      path: full,
      type: agileCaseUploadType(entry.name),
      size: st.size,
      mtimeMs: st.mtimeMs,
      mtime: st.mtime.toISOString()
    })
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return {
    dir: AGILE_CASE_UPLOAD_DIR,
    files
  }
}

/**
 * 将前端 base64 附件写入磁盘，PDF 尽力抽取正文；返回供 Agent 使用的完整问题串。
 */
async function buildAnalyzeQuestionWithAttachments(userQuestion, attachments) {
  const q = String(userQuestion || '').trim()
  const list = Array.isArray(attachments) ? attachments : []
  if (!list.length) return q
  if (list.length > MAX_ANALYZE_ATTACH_COUNT) {
    throw new Error(`附件最多 ${MAX_ANALYZE_ATTACH_COUNT} 个`)
  }
  await mkdir(AGENT_UPLOAD_DIR, { recursive: true })
  let pdfParseFn
  const blocks = []
  for (const raw of list) {
    const name = safeAgentUploadBasename(raw?.filename)
    const mimeRaw = normalizeAnalyzeAttachmentMime(name, raw?.mimeType)
    if (!ANALYZE_ATTACH_MIME.has(mimeRaw)) {
      throw new Error(
        `不支持的附件类型：${mimeRaw || '未知'}（支持用例 md/json/csv/xlsx/xmind、PDF、jpeg/png/gif/webp、HAR、Charles .chls、Fiddler .SAZ、pcap/pcapng/cap）`
      )
    }
    let buf
    try {
      buf = Buffer.from(String(raw?.dataBase64 || ''), 'base64')
    } catch {
      throw new Error(`附件解码失败：${name}`)
    }
    if (!buf.length) throw new Error(`附件为空：${name}`)
    const unique = `${Date.now()}-${randomBytes(4).toString('hex')}-${name}`
    const dest = path.join(AGENT_UPLOAD_DIR, unique)
    await writeFile(dest, buf)
    let extra = ''
    if (mimeRaw === 'application/pdf') {
      try {
        if (!pdfParseFn) {
          const mod = await import('pdf-parse')
          pdfParseFn = mod.default ?? mod
        }
        const data = await pdfParseFn(buf)
        let text = String(data?.text ?? '')
          .trim()
          .replace(/\s+/g, ' ')
        if (text.length > 80000) text = `${text.slice(0, 80000)}\n…（已截断）`
        extra = text ? `\n摘录：\n${text}` : '\n（未能从 PDF 解析出文本，请直接读文件）'
      } catch {
        extra = '\n（PDF 文本抽取异常，请直接读文件）'
      }
    } else if (mimeRaw.startsWith('image/')) {
      extra = '\n（图片请打开上述路径查看像素内容）'
    } else if (mimeRaw === 'application/x-har') {
      extra =
        '\n（HAR：Chrome/DevTools 等导出的 HTTP 归档，多为 JSON；请读文件分析 URL、状态码、耗时、请求体等）'
    } else if (mimeRaw === 'application/x-charles-chls') {
      extra =
        '\n（Charles .chls 会话；可能为专有格式，请在本地用 Charles 打开或按需解析二进制/结构）'
    } else if (mimeRaw === 'application/x-fiddler-saz') {
      extra = '\n（Fiddler .saz 为 zip 打包的会话；可解压后读其中的 raw 或 metadata）'
    } else if (mimeRaw === 'application/x-pcap' || mimeRaw === 'application/x-pcapng') {
      extra = '\n（pcap/pcapng：网络抓包二进制，请用 tshark/tcpdump 或 Wireshark 思路解析）'
    } else if (
      mimeRaw === 'text/markdown' ||
      mimeRaw === 'text/csv' ||
      mimeRaw === 'application/json' ||
      mimeRaw === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      mimeRaw === 'application/x-xmind'
    ) {
      extra = '\n（服务端测试用例文件；服务测试准入引擎会优先把它作为本次输入）'
    } else {
      extra = '\n（请根据类型读取该附件）'
    }
    blocks.push(`- ${dest}\n  类型：${mimeRaw}，原始文件名：${name}${extra}`)
  }
  const header =
    '【用户上传的附件（已保存到本机；请用工具读取路径下文件。PDF 附自动摘录；HAR/chls/SAZ/pcap 等抓包请按类型说明解析）】'
  const tail = blocks.join('\n')
  if (!q) return `${header}\n${tail}`
  return `${q}\n\n${header}\n${tail}`
}

function extractLarkDocUrls(text) {
  const raw = String(text || '').match(/https?:\/\/[^\s<>"'`]+\.feishu\.cn\/[^\s<>"'`]+/g) || []
  const seen = new Set()
  const urls = []
  for (const item of raw) {
    const u = item.replace(/[，。；、）)\]}]+$/u, '')
    if (!seen.has(u)) {
      seen.add(u)
      urls.push(u)
    }
    if (urls.length >= 6) break
  }
  return urls
}

function extractFigmaUrls(text) {
  const raw = String(text || '').match(/https?:\/\/(?:www\.)?figma\.com\/[^\s<>"'`]+/gi) || []
  const seen = new Set()
  const urls = []
  for (const item of raw) {
    const u = item.replace(/[，。；、）)\]}]+$/u, '')
    if (!/\/(?:file|design|proto|board|slides)\//i.test(u)) continue
    if (!seen.has(u)) {
      seen.add(u)
      urls.push(u)
    }
    if (urls.length >= 12) break
  }
  return urls
}

function buildFigmaDesignContextFromText(text) {
  const urls = extractFigmaUrls(text)
  if (!urls.length) return ''
  return [
    '',
    '【已识别的 Figma 设计稿线索】',
    ...urls.map((url) => `- ${url}`),
    '',
    '生成要求：',
    '- 脑图版 Markdown 的「需求背景」下必须保留 `Figma：` 裸链接节点；多个链接逐行写 `Figma：链接`。',
    '- 结合 Figma 链接和 PRD 正文推导页面入口、组件状态、按钮状态、弹窗/浮层、空态、加载态、异常态、返回/关闭、跨页面跳转和三端一致性测试点。',
    '- 无法实际访问 Figma 画面或缺少权限时，不阻塞生成；把需要确认的 frame、交互、视觉文案和状态口径写入「风险与待确认」，不要编造已确认设计。'
  ].join('\n')
}

function testcaseImageMimeFromBuffer(buffer, fallback = '') {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg'
  if (buffer.length >= 6 && /^GIF8[79]a$/.test(buffer.subarray(0, 6).toString('ascii'))) return 'image/gif'
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return /^image\/(?:png|jpeg|gif|webp)$/i.test(fallback) ? fallback.toLowerCase() : 'image/png'
}

function testcaseImageExtension(mimeType) {
  if (mimeType === 'image/jpeg') return '.jpg'
  if (mimeType === 'image/gif') return '.gif'
  if (mimeType === 'image/webp') return '.webp'
  return '.png'
}

function extractDocumentImageCandidates(markdown) {
  const text = String(markdown || '')
  const candidates = []
  const seen = new Set()
  const add = (candidate) => {
    const key = `${candidate.kind}:${candidate.value}`
    if (!candidate.value || seen.has(key) || candidates.length >= MAX_TESTCASE_REFERENCE_IMAGES) return
    seen.add(key)
    candidates.push(candidate)
  }
  for (const match of text.matchAll(/!\[([^\]]*)\]\((https:\/\/[^\s)]+)(?:\s+["'][^"']*["'])?\)/gi)) {
    add({ kind: 'url', value: match[2], label: match[1] || '文档图片', source: match[2] })
  }
  for (const match of text.matchAll(/<(?:img|image)\b[^>]*\b(?:token|file_token)=["']([^"']+)["'][^>]*>/gi)) {
    add({ kind: 'lark-token', value: match[1], label: '文档图片', source: '飞书文档' })
  }
  return candidates
}

function extractFigmaImageCandidates(text) {
  const accessToken = String(process.env.FIGMA_ACCESS_TOKEN || '').trim()
  const candidates = []
  for (const rawUrl of extractFigmaUrls(text)) {
    try {
      const url = new URL(rawUrl)
      const fileKey = url.pathname.match(/\/(?:file|design|proto)\/([^/]+)/i)?.[1] || ''
      const nodeId = String(url.searchParams.get('node-id') || '').replace(/-/g, ':')
      if (fileKey && nodeId) {
        candidates.push(accessToken
          ? { kind: 'figma', value: `${fileKey}#${nodeId}`, fileKey, nodeId, label: `Figma frame ${nodeId}`, source: rawUrl }
          : { kind: 'unavailable', value: rawUrl, label: `Figma frame ${nodeId}`, source: rawUrl, reason: '未配置 FIGMA_ACCESS_TOKEN' })
      } else {
        candidates.push({ kind: 'unavailable', value: rawUrl, label: 'Figma 设计稿', source: rawUrl, reason: '链接缺少可导出的 node-id' })
      }
    } catch {
      candidates.push({ kind: 'unavailable', value: rawUrl, label: 'Figma 设计稿', source: rawUrl, reason: '链接格式无效' })
    }
    if (candidates.length >= MAX_TESTCASE_REFERENCE_IMAGES) break
  }
  return candidates
}

async function downloadTestcaseImageUrl(url, headers = {}) {
  const response = await fetch(url, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(15_000)
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const declaredLength = Number(response.headers.get('content-length') || 0)
  if (declaredLength > MAX_TESTCASE_REFERENCE_IMAGE_BYTES) throw new Error('图片超过大小上限')
  const buffer = Buffer.from(await response.arrayBuffer())
  if (!buffer.length || buffer.length > MAX_TESTCASE_REFERENCE_IMAGE_BYTES) throw new Error('图片为空或超过大小上限')
  const mimeType = testcaseImageMimeFromBuffer(buffer, String(response.headers.get('content-type') || '').split(';')[0])
  return { buffer, mimeType }
}

async function materializeTestcaseReferenceImages(workDir, { attachments = [], documentText = '', contextText = '' } = {}) {
  const imageDir = path.join(workDir, TESTCASE_REFERENCE_IMAGE_DIRNAME)
  await mkdir(imageDir, { recursive: true })
  const saved = []
  const errors = []
  let totalBytes = 0
  const addBuffer = async ({ buffer, mimeType, label, source }) => {
    if (saved.length >= MAX_TESTCASE_REFERENCE_IMAGES) return
    if (totalBytes + buffer.length > MAX_TESTCASE_REFERENCE_IMAGE_TOTAL_BYTES) throw new Error('参考图片总大小超过上限')
    const detectedMime = testcaseImageMimeFromBuffer(buffer, mimeType)
    const filename = `reference-${String(saved.length + 1).padStart(2, '0')}${testcaseImageExtension(detectedMime)}`
    await writeFile(path.join(imageDir, filename), buffer)
    totalBytes += buffer.length
    saved.push({ filename, mimeType: detectedMime, label: compactText(label || `参考图 ${saved.length + 1}`, 120), source: compactText(source || '用户材料', 500) })
  }

  for (const raw of Array.isArray(attachments) ? attachments : []) {
    const mimeType = normalizeAnalyzeAttachmentMime(raw?.filename, raw?.mimeType)
    if (!mimeType.startsWith('image/') || saved.length >= MAX_TESTCASE_REFERENCE_IMAGES) continue
    try {
      const buffer = Buffer.from(String(raw?.dataBase64 || ''), 'base64')
      if (!buffer.length || buffer.length > MAX_TESTCASE_REFERENCE_IMAGE_BYTES) throw new Error('图片为空或超过大小上限')
      await addBuffer({ buffer, mimeType, label: raw?.filename || '上传图片', source: '用户上传' })
    } catch (error) {
      errors.push(`${raw?.filename || '上传图片'}：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const remaining = MAX_TESTCASE_REFERENCE_IMAGES - saved.length
  const candidates = [
    ...extractDocumentImageCandidates(documentText),
    ...extractFigmaImageCandidates(contextText)
  ].slice(0, remaining)

  const loadCandidate = async (candidate) => {
    let temporary = ''
    try {
      if (candidate.kind === 'url') {
        const image = await downloadTestcaseImageUrl(candidate.value)
        return { ok: true, ...image, label: candidate.label, source: candidate.source }
      }
      if (candidate.kind === 'lark-token') {
        temporary = path.join(imageDir, `.download-${randomBytes(4).toString('hex')}.bin`)
        await execFileAsync('lark-cli', ['docs', '+media-download', '--token', candidate.value, '--output', temporary], {
          timeout: 20_000,
          maxBuffer: 2 * 1024 * 1024
        })
        const buffer = await readFile(temporary)
        return { ok: true, buffer, mimeType: '', label: candidate.label, source: candidate.source }
      }
      if (candidate.kind === 'figma') {
        const api = new URL(`https://api.figma.com/v1/images/${encodeURIComponent(candidate.fileKey)}`)
        api.searchParams.set('ids', candidate.nodeId)
        api.searchParams.set('format', 'png')
        api.searchParams.set('scale', '1')
        const response = await fetch(api, {
          headers: { 'X-Figma-Token': String(process.env.FIGMA_ACCESS_TOKEN || '').trim() },
          signal: AbortSignal.timeout(15_000)
        })
        if (!response.ok) throw new Error(`Figma API HTTP ${response.status}`)
        const data = await response.json()
        const imageUrl = data?.images?.[candidate.nodeId]
        if (!imageUrl) throw new Error('Figma 未返回 frame 图片')
        const image = await downloadTestcaseImageUrl(imageUrl)
        return { ok: true, ...image, label: candidate.label, source: candidate.source }
      }
      if (candidate.kind === 'unavailable') throw new Error(`${candidate.reason}；来源 ${candidate.source}`)
      throw new Error('不支持的图片来源')
    } catch (error) {
      return { ok: false, error: `${candidate.label}：${error instanceof Error ? error.message : String(error)}` }
    } finally {
      if (temporary) await unlink(temporary).catch(() => {})
    }
  }

  // Keep image I/O out of the Agent's critical path without opening an unbounded
  // number of Feishu/Figma requests. Results are materialized in source order.
  const loaded = new Array(candidates.length)
  let candidateIndex = 0
  const workers = Array.from({ length: Math.min(3, candidates.length) }, async () => {
    while (candidateIndex < candidates.length) {
      const index = candidateIndex
      candidateIndex += 1
      loaded[index] = await loadCandidate(candidates[index])
    }
  })
  await Promise.all(workers)
  for (const result of loaded) {
    if (!result) continue
    if (!result.ok) {
      errors.push(result.error)
      continue
    }
    try {
      await addBuffer(result)
    } catch (error) {
      errors.push(`${result.label}：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const manifest = { images: saved, errors }
  await writeFile(path.join(workDir, TESTCASE_REFERENCE_IMAGE_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return manifest
}

function testcaseReferenceImagePrompt(manifest, workDir) {
  const images = Array.isArray(manifest?.images) ? manifest.images : []
  const errors = Array.isArray(manifest?.errors) ? manifest.errors : []
  if (!images.length && !errors.length) return ''
  return [
    '',
    '【参考图片资源】',
    ...images.map((item) => `- ${path.join(workDir, TESTCASE_REFERENCE_IMAGE_DIRNAME, item.filename)}（${item.label}；来源：${item.source}）`),
    errors.length ? `- 未下载的图片：${errors.join('；')}。不要阻塞生成，在风险与待确认中保留对应来源。` : '',
    '- 请读取相关图片补充页面状态和交互测试点；图片只作证据，不替代文字用例。发布器会自动把这些图片加入 HTML、完整 Markdown 和脑图版。'
  ].filter(Boolean).join('\n')
}

function extractLarkFetchContent(stdout) {
  const text = String(stdout || '').trim()
  if (!text) return ''
  try {
    const jsonText = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
    const data = JSON.parse(jsonText)
    const direct =
      data?.data?.document?.content ||
      data?.data?.document?.markdown ||
      data?.data?.content ||
      data?.data?.markdown ||
      data?.document?.content ||
      data?.document?.markdown ||
      data?.content ||
      data?.markdown ||
      ''
    if (direct) return String(direct).trim()
    const stack = [data]
    const seen = new Set()
    while (stack.length) {
      const item = stack.shift()
      if (!item || typeof item !== 'object' || seen.has(item)) continue
      seen.add(item)
      for (const [key, value] of Object.entries(item)) {
        if (
          typeof value === 'string' &&
          /^(?:content|markdown|text|body)$/i.test(key) &&
          value.trim().length >= 20
        ) {
          return value.trim()
        }
        if (value && typeof value === 'object') stack.push(value)
      }
    }
    return ''
  } catch {
    return text
  }
}

const larkDocContextCache = new Map()

async function fetchLarkDocMarkdown(docUrl, options = {}) {
  const maxChars = Math.max(1000, Number(options.maxChars || 50000))
  const cacheKey = `${docUrl}#${maxChars}`
  const cached = larkDocContextCache.get(cacheKey)
  if (cached && Date.now() - cached.time < 10 * 60 * 1000) return cached.content
  let stdout = ''
  try {
    const out = await execFileAsync(
      'lark-cli',
      ['docs', '+fetch', '--api-version', 'v2', '--doc', docUrl, '--doc-format', 'markdown', '--format', 'json'],
      { timeout: 45000, maxBuffer: 6 * 1024 * 1024 }
    )
    stdout = out.stdout
  } catch (e) {
    throw new Error(larkCliErrorMessage(e, '读取飞书文档'))
  }
  let content = extractLarkFetchContent(stdout)
  if (content.length > maxChars) content = `${content.slice(0, maxChars)}\n…（已截断，用例生成仅带入前 ${maxChars} 字以避免模型长时间等待；如关键内容在后文，请在输入框补充摘要或章节。）`
  larkDocContextCache.set(cacheKey, { time: Date.now(), content })
  return content
}

function extractFeishuPathToken(docUrl) {
  try {
    const parsed = new URL(String(docUrl || ''))
    const match = parsed.pathname.match(/\/(wiki|docx|doc)\/([^/?#]+)/i)
    if (!match) return { type: '', token: '' }
    return { type: match[1].toLowerCase(), token: decodeURIComponent(match[2]) }
  } catch {
    const match = String(docUrl || '').match(/\/(wiki|docx|doc)\/([^/?#\s]+)/i)
    return match ? { type: match[1].toLowerCase(), token: match[2] } : { type: '', token: '' }
  }
}

function stripSearchHighlight(value) {
  return String(value || '')
    .replace(/<\/?h[hb]?>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function compactSearchQuery(value) {
  return stripSearchHighlight(value)
    .replace(/[^\u4e00-\u9fffA-Za-z0-9【】（）()_\-\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function buildLarkDocSearchQueries(contextText, failedUrl) {
  const context = String(contextText || '').replace(/https?:\/\/[^\s<>"'`]+/g, ' ')
  const queries = []
  const add = (value) => {
    const text = compactSearchQuery(value)
    if (text.length >= 4) queries.push(text)
    const cjkOnly = text.replace(/[A-Za-z0-9【】（）()_\-\s]/g, '')
    if (cjkOnly.length >= 4) queries.push(cjkOnly)
    for (const match of text.matchAll(/[\u4e00-\u9fff]{4,18}/g)) queries.push(match[0])
  }

  for (const match of context.matchAll(/<title>([^<]{4,80})<\/title>/gi)) add(match[1])
  for (const match of context.matchAll(/^#{1,3}\s+(.{4,80})$/gm)) add(match[1])
  for (const match of context.matchAll(/(?:需求|PRD|技术|方案|系统|项目)[^\n。；;]{0,40}/g)) add(match[0])

  const { token } = extractFeishuPathToken(failedUrl)
  if (token) queries.push(token)

  const seen = new Set()
  return queries
    .map((item) => compactSearchQuery(item).replace(/(?:MVP|PRD|prd)$/i, '').trim())
    .filter((item) => item.length >= 4 && !/^(?:技术文档|产品文档|需求文档|测试用例|生成测试用例)$/.test(item))
    .filter((item) => {
      const key = item.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, 5)
}

function tokenConfusableKey(value) {
  return String(value || '')
    .replace(/[Il1]/g, 'l')
    .replace(/[O0]/g, '0')
}

function sameLengthDistance(a, b) {
  const left = String(a || '')
  const right = String(b || '')
  if (!left || left.length !== right.length) return Number.POSITIVE_INFINITY
  let count = 0
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) count += 1
  }
  return count
}

async function searchLikelyLarkDocCandidates(contextText, failedUrl) {
  const { token: failedToken } = extractFeishuPathToken(failedUrl)
  const queries = buildLarkDocSearchQueries(contextText, failedUrl)
  const candidates = []
  const seenUrls = new Set()
  for (const query of queries) {
    try {
      const out = await execFileAsync(
        'lark-cli',
        ['drive', '+search', '--query', query, '--doc-types', 'wiki,docx', '--page-size', '8', '--format', 'json'],
        { timeout: 20000, maxBuffer: 4 * 1024 * 1024 }
      )
      const parsed = parseJsonFromOutput(out.stdout)
      const results = parsed?.data?.results || parsed?.results || []
      for (const item of results) {
        const meta = item?.result_meta || {}
        const url = String(meta.url || item.url || '').trim()
        if (!url || seenUrls.has(url)) continue
        seenUrls.add(url)
        const candidateToken = String(meta.token || extractFeishuPathToken(url).token || '')
        const distance = sameLengthDistance(failedToken, candidateToken)
        const confusable =
          failedToken &&
          candidateToken &&
          failedToken !== candidateToken &&
          tokenConfusableKey(failedToken) === tokenConfusableKey(candidateToken)
        candidates.push({
          title: stripSearchHighlight(item.title_highlighted || meta.title || url),
          url,
          token: candidateToken,
          query,
          distance,
          confusable,
          updateTime: meta.update_time_iso || meta.edit_time_iso || ''
        })
      }
    } catch {
      /* Search diagnostics are best-effort; the original fetch error remains primary. */
    }
    if (candidates.some((item) => item.confusable || item.distance <= 2)) break
  }
  return candidates
    .sort((a, b) => {
      const aScore = (a.confusable ? -100 : 0) + Math.min(a.distance, 99)
      const bScore = (b.confusable ? -100 : 0) + Math.min(b.distance, 99)
      return aScore - bScore
    })
    .slice(0, 3)
}

async function diagnoseLarkDocFetchFailure(docUrl, contextText) {
  const { type, token } = extractFeishuPathToken(docUrl)
  const notes = []
  if (type === 'wiki' && token) {
    try {
      const out = await execFileAsync(
        'lark-cli',
        ['wiki', 'spaces', 'get_node', '--params', JSON.stringify({ token }), '--format', 'json'],
        { timeout: 15000, maxBuffer: 2 * 1024 * 1024 }
      )
      const parsed = parseJsonFromOutput(out.stdout)
      const node = parsed?.data?.node || parsed?.node
      if (node) {
        notes.push(
          `wiki 节点可解析：标题「${compactOneLine(node.title || '', 80) || '未返回标题'}」，类型 ${node.obj_type || 'unknown'}，真实 token ${node.obj_token || '未返回'}。`
        )
      }
    } catch (e) {
      const msg = larkCliErrorMessage(e, '解析 wiki 节点')
      notes.push(`wiki 节点解析失败：${compactText(msg, 600)}`)
    }
  }

  const candidates = await searchLikelyLarkDocCandidates(contextText, docUrl)
  if (candidates.length) {
    const likely = candidates.find((item) => item.confusable || item.distance <= 2)
    notes.push(
      [
        likely ? '相近文档搜索命中，疑似链接 token 字符写错：' : '相近文档搜索命中，可核对是否为正确文档：',
        ...candidates.map((item) => {
          const reason = item.confusable
            ? '（仅 I/l/1 或 O/0 等易混字符差异）'
            : Number.isFinite(item.distance) && item.distance <= 3
              ? `（token 差异 ${item.distance} 位）`
              : ''
          const updated = item.updateTime ? `，更新时间 ${item.updateTime}` : ''
          return `  - ${item.title || '未返回标题'}：${item.url}${reason}${updated}`
        })
      ].join('\n')
    )
  }
  return notes.join('\n')
}

async function buildLarkDocContextFromQuestion(question, options = {}) {
  const urls = extractLarkDocUrls(question)
  if (!urls.length) return ''
  const maxDocChars = Math.max(1000, Number(options.maxDocChars || 50000))
  const maxTotalChars = Math.max(maxDocChars, Number(options.maxTotalChars || maxDocChars * urls.length))
  const strict = options.strict === true
  let totalChars = 0
  const failures = []

  const blocks = await Promise.all(urls.map(async (docUrl) => {
    try {
      const content = await fetchLarkDocMarkdown(docUrl, { maxChars: maxDocChars })
      if (strict && !String(content || '').trim()) {
        throw new Error('读取成功但正文为空')
      }
      const room = Math.max(0, maxTotalChars - totalChars)
      if (room <= 0) return `### ${docUrl}\n\n（已跳过正文：飞书文档总摘录已达到 ${maxTotalChars} 字上限。）`
      const trimmed = content.length > room ? `${content.slice(0, room)}\n…（总摘录已截断）` : content
      totalChars += trimmed.length
      return `### ${docUrl}\n\n${trimmed || '（读取成功但内容为空）'}`
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      failures.push({ docUrl, message: msg })
      return `### ${docUrl}\n\n（lark-cli 读取失败：${msg}）`
    }
  }))

  if (strict && failures.length) {
    const diagnosticContext = [question, ...blocks].join('\n\n')
    const enrichedFailures = await Promise.all(
      failures.map(async (item) => ({
        ...item,
        diagnostic: await diagnoseLarkDocFetchFailure(item.docUrl, diagnosticContext).catch(() => '')
      }))
    )
    const details = enrichedFailures
      .map((item) => {
        const diagnostic = item.diagnostic ? `\n  诊断：${item.diagnostic.replace(/\n/g, '\n  ')}` : ''
        return `- ${item.docUrl}\n  ${item.message}${diagnostic}`
      })
      .join('\n')
    throw new Error(
      [
        '测试用例生成前置失败：输入里包含飞书文档链接，但后端未能读取到文档正文，因此不会启动 Agent 生成用例。',
        '',
        details,
        '',
        '请先确认 lark-cli 已登录且有该文档权限；如果文档需要特殊权限，请授权当前账号或把关键正文/摘要直接粘贴到输入框。'
      ].join('\n')
    )
  }

  return blocks.length ? `\n\n【已尝试通过 lark-cli 读取的飞书文档内容】\n${blocks.join('\n\n')}` : ''
}

async function expandKnowledgeIngestFeishuDocs(content) {
  const urls = extractLarkDocUrls(content)
  if (!urls.length) {
    return {
      content,
      source: '',
      docs: []
    }
  }
  const docs = []
  const blocks = []
  const maxDocChars = 50000
  const maxTotalChars = 120000
  let usedChars = 0
  for (const docUrl of urls) {
    try {
      const raw = await fetchLarkDocMarkdown(docUrl, { maxChars: maxDocChars })
      const title = compactOneLine(raw.match(/^#\s+(.+)$/m)?.[1] || docUrl, 120)
      const room = Math.max(0, maxTotalChars - usedChars)
      const body = room > 0 && raw.length > room ? `${raw.slice(0, room)}\n…（飞书文档正文已按总长度截断）` : raw
      usedChars += body.length
      docs.push({ url: docUrl, title, ok: true })
      blocks.push([`# ${title}`, '', `> 来源飞书文档：${docUrl}`, '', body || '（读取成功但内容为空）'].join('\n'))
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      docs.push({ url: docUrl, title: docUrl, ok: false, error: msg })
      blocks.push([`# 飞书文档读取失败`, '', `> 来源飞书文档：${docUrl}`, '', `读取失败：${msg}`].join('\n'))
    }
  }
  const originalText = String(content || '').trim()
  const expanded = [
    blocks.join('\n\n---\n\n'),
    originalText ? ['## 原始输入', '```text', originalText, '```'].join('\n') : ''
  ]
    .filter(Boolean)
    .join('\n\n')
  return {
    content: expanded || content,
    source: 'feishu-doc',
    docs
  }
}

function parseJsonFromOutput(text) {
  const raw = String(text || '').trim()
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(raw.slice(start, end + 1))
      } catch {
        return { raw }
      }
    }
    return { raw }
  }
}

function compactText(value, max = 8000) {
  const text = String(value || '').trim()
  if (!text || text.length <= max) return text
  return `${text.slice(0, max)}\n...（已截断）`
}

function compactOneLineForRisk(value, max = 220) {
  const text = String(value || '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text
}

function uniqueStrings(values, limit = 20) {
  const seen = new Set()
  const out = []
  for (const value of values) {
    const text = String(value || '').trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
    if (out.length >= limit) break
  }
  return out
}

const HTTP_REQUEST_PROXY_TIMEOUT_MS = Math.max(
  1000,
  Math.min(120_000, Number(process.env.HTTP_REQUEST_PROXY_TIMEOUT_MS || 30_000))
)
const HTTP_REQUEST_PROXY_MAX_RESPONSE_BYTES = Math.max(
  1024,
  Math.min(8 * 1024 * 1024, Number(process.env.HTTP_REQUEST_PROXY_MAX_RESPONSE_BYTES || 1024 * 1024))
)
const HTTP_REQUEST_PROXY_ALLOW_RE = new RegExp(
  process.env.HTTP_REQUEST_PROXY_ALLOW_PATTERN ||
    '^(localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|10(?:\\.\\d{1,3}){3}|172\\.(?:1[6-9]|2\\d|3[01])(?:\\.\\d{1,3}){2}|192\\.168(?:\\.\\d{1,3}){2}|(?:.*\\.)?leoao\\.com|(?:.*\\.)?leoao-inc\\.com|(?:.*\\.)?lefit\\.com)$',
  'i'
)
const HTTP_REQUEST_PROXY_BLOCKED_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'cookie',
  'set-cookie',
  'proxy-authorization',
  'proxy-authenticate',
  'transfer-encoding',
  'upgrade'
])

function normalizeHttpRequestHeaders(raw) {
  const out = {}
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      const name = String(key || '').trim()
      const lower = name.toLowerCase()
      if (!name || HTTP_REQUEST_PROXY_BLOCKED_HEADERS.has(lower)) continue
      if (value == null) continue
      out[name] = String(value)
    }
  }
  return out
}

function assertProxyTargetUrl(rawUrl) {
  const text = String(rawUrl || '').trim()
  if (!text) throw new Error('缺少请求 URL')
  if (/\{\{[^}]+\}\}/.test(text)) throw new Error('URL 仍包含占位符，请先替换真实参数')
  let target
  try {
    target = new URL(text)
  } catch {
    throw new Error('URL 格式不合法')
  }
  if (!/^https?:$/.test(target.protocol)) throw new Error('仅支持 HTTP/HTTPS 请求')
  if (!HTTP_REQUEST_PROXY_ALLOW_RE.test(target.hostname)) {
    throw new Error(`目标域名不在允许范围：${target.hostname}`)
  }
  return target
}

function requestRunnerDefaults() {
  try {
    const raw = readFileSync(REQUEST_RUNNER_DEFAULTS_PATH, 'utf8').trim()
    if (!raw) return { ok: true, path: REQUEST_RUNNER_DEFAULTS_PATH, defaults: {} }
    const parsed = JSON.parse(raw)
    return { ok: true, path: REQUEST_RUNNER_DEFAULTS_PATH, defaults: parsed && typeof parsed === 'object' ? parsed : {} }
  } catch (e) {
    return {
      ok: false,
      path: REQUEST_RUNNER_DEFAULTS_PATH,
      error: e instanceof Error ? e.message : String(e),
      defaults: {}
    }
  }
}

async function proxyHttpRequest(body) {
  const target = assertProxyTargetUrl(body?.url)
  const method = String(body?.method || 'GET').trim().toUpperCase()
  if (!/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(method)) throw new Error('HTTP Method 不支持')
  const headers = normalizeHttpRequestHeaders(body?.headers)
  const requestBody = typeof body?.body === 'string' ? body.body : ''
  const timeoutMs = Math.max(500, Math.min(HTTP_REQUEST_PROXY_TIMEOUT_MS, Number(body?.timeoutMs || HTTP_REQUEST_PROXY_TIMEOUT_MS)))
  const hasBody = !/^(GET|HEAD)$/i.test(method) && requestBody.length > 0
  const controller = new AbortController()
  const startedAt = Date.now()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const upstream = await fetch(target, {
      method,
      headers,
      body: hasBody ? requestBody : undefined,
      signal: controller.signal
    })
    const arrayBuffer = await upstream.arrayBuffer()
    const bytes = Buffer.from(arrayBuffer)
    const clipped = bytes.length > HTTP_REQUEST_PROXY_MAX_RESPONSE_BYTES
    const payload = clipped ? bytes.subarray(0, HTTP_REQUEST_PROXY_MAX_RESPONSE_BYTES) : bytes
    const responseHeaders = {}
    upstream.headers.forEach((value, key) => {
      if (!HTTP_REQUEST_PROXY_BLOCKED_HEADERS.has(String(key).toLowerCase())) responseHeaders[key] = value
    })
    return {
      ok: true,
      status: upstream.status,
      statusText: upstream.statusText,
      durationMs: Date.now() - startedAt,
      headers: responseHeaders,
      body: payload.toString('utf8'),
      clipped,
      size: bytes.length,
      target: target.href,
      method
    }
  } catch (e) {
    return {
      ok: false,
      error: e?.name === 'AbortError' ? `请求超时（${timeoutMs}ms）` : e instanceof Error ? e.message : String(e),
      durationMs: Date.now() - startedAt
    }
  } finally {
    clearTimeout(timer)
  }
}

function riskTextTokens(text) {
  const raw = String(text || '').toLowerCase()
  const latin = raw.match(/[a-z][a-z0-9_-]{1,}/gi) || []
  const zh = raw.match(/[\u4e00-\u9fff]{2,}/g) || []
  return uniqueStrings([...latin, ...zh], 300)
}

function riskTokenOverlapScore(queryTokens, patternTokens) {
  if (!queryTokens.length || !patternTokens.length) return { score: 0, matchedTerms: [] }
  const patternSet = new Set(patternTokens)
  const matchedTerms = queryTokens.filter((token) => patternSet.has(token))
  const score = matchedTerms.length / Math.max(4, Math.min(queryTokens.length, patternTokens.length))
  return { score: Math.min(1, score), matchedTerms: uniqueStrings(matchedTerms, 12) }
}

const DEFAULT_MARKETING_RISK_PATTERNS = [
  {
    pattern_key: 'new_old_config_compat',
    pattern_name: '新老配置/老数据兼容',
    domain: '营销/CMS/资源位',
    online_owner: '营销',
    source_type: 'built-in',
    source_ref: 'marketing online defects',
    trigger_condition: '新增策略字段、投放规则、分群、业务线、排序字段或后台配置后，线上仍存在老活动、老数据或旧页面请求。',
    risk_boundary: '老字段不能被置空、覆盖或强制按新逻辑重算；老活动编辑保存、老数据缺新字段、新老同时命中必须覆盖。',
    test_focus: '老活动单独在线、新活动单独在线、新老同时命中、编辑老活动保存、请求不传新字段、空开关/null/false、同权重排序、缓存影响。',
    example_case: '老活动 priority=20 与新活动派生 priority 同时命中用户，验证排序和老活动兼容表现。',
    tags: '营销,CMS,资源位,老数据,兼容性,排序,配置开关,编辑保存'
  },
  {
    pattern_key: 'client_param_compat',
    pattern_name: 'H5/App 参数与跳转兜底',
    domain: '营销/H5/App',
    online_owner: '营销',
    source_type: 'built-in',
    source_ref: 'marketing online defects',
    trigger_condition: '页面、短链、客户端版本、H5 容器、资源位或活动入口依赖 userKey/userId/storeId/brand/merchantId 等参数。',
    risk_boundary: '参数缺失、空字符串/null、短链 ?/& 拼接、旧端版本、风控参数取不到时必须有可控兜底或明确失败提示。',
    test_focus: '缺 userKey/userId/storeId、品牌/商户兜底、短链拼参、旧端版本、风控参数缺失、跳转无响应、接口未调用。',
    example_case: 'H5 历史原因偶现取不到风控参数时，服务端不能空指针，客户端应提示或降级。',
    tags: '营销,H5,App,参数,跳转,兜底,userKey,userId,storeId,merchantId'
  },
  {
    pattern_key: 'task_progress_event_order',
    pattern_name: '任务进度与事件时间顺序',
    domain: '营销/任务活动',
    online_owner: '营销',
    source_type: 'built-in',
    source_ref: 'marketing online defects',
    trigger_condition: '报名、完成、运动行为、购买行为、消息消费或周期配置会影响任务进度。',
    risk_boundary: '完成事件早于报名事件、消息延迟/乱序、周期跨天、重试白名单、状态缓存都可能导致进度漏加或状态错误。',
    test_focus: '报名后完成、完成先到后补报名、重复消息、周期边界、任务状态缓存、运动类型映射、重试白名单。',
    example_case: '完成时间晚于报名时间或消息乱序时，任务进度仍能补偿累计。',
    tags: '营销,任务,报名,进度,事件顺序,周期,缓存,消息'
  },
  {
    pattern_key: 'reward_settlement_idempotency',
    pattern_name: '奖励/乐币/清分幂等',
    domain: '营销/奖励结算',
    online_owner: '营销',
    source_type: 'built-in',
    source_ref: 'marketing online defects',
    trigger_condition: '发奖、领奖、乐币、优惠券、退款回收、清分或订单事件驱动奖励结算。',
    risk_boundary: '重复点击、并发请求、重复消息、退款时间偏移、缓存过期时间和订单关联字段不一致会造成多领、漏领或清分错误。',
    test_focus: '重复领取、并发领奖、退款消息延迟 1 秒、重复消息幂等、奖励上限、清分字段一致性、订单关联。',
    example_case: 'receivePrize 多次调用只能成功一次，重复消息不重复发奖。',
    tags: '营销,奖励,乐币,清分,退款,幂等,重复领取,并发'
  },
  {
    pattern_key: 'empty_optional_field_fallback',
    pattern_name: '空字段/默认值兜底',
    domain: '营销/后台配置',
    online_owner: '营销',
    source_type: 'built-in',
    source_ref: 'marketing online defects',
    trigger_condition: '后台配置可选字段、范围值、品牌、门店、图片、跳转地址、金额或数量可为空。',
    risk_boundary: '空值不能被错误保存为 0、字符串空、脏默认值或导致跳转失败；再次编辑回显不能污染其它活动。',
    test_focus: '字段缺省/null/空字符串、0 回显、未配置品牌/门店、保存后再次编辑、新建/编辑切换。',
    example_case: '下单实付价范围未配置时回显和保存均正确，不把空配置误写成错误值。',
    tags: '营销,空字段,默认值,后台,回显,null,保存'
  },
  {
    pattern_key: 'api_timeout_degrade',
    pattern_name: '接口超时/异常降级',
    domain: '营销/接口稳定性',
    online_owner: '营销',
    source_type: 'built-in',
    source_ref: 'marketing online defects',
    trigger_condition: '聚合卡片、CMS 配置读取、大促高峰、批量计价或底层服务调用存在超时/异常风险。',
    risk_boundary: '单个营销接口超时不能拖垮页面主链路；成功码变化、异常未包装、线程池打满必须有降级或用户可理解错误。',
    test_focus: '接口超时、线程池打满、底层返回 code=00000 兼容、try/catch 包装、页面主链路降级。',
    example_case: '我的 tab 邀请有奖卡片接口超时，页面其它模块仍可展示。',
    tags: '营销,超时,降级,线程池,异常,成功码,CMS'
  },
  {
    pattern_key: 'wecom_rpa_group_invite_chain',
    pattern_name: '企微建群/RPA拉群/长链路重试',
    domain: '私教/企微/Sonic/RPA',
    online_owner: '私教履约',
    source_type: 'built-in',
    source_ref: 'private coach invite post-launch review 2026-06-09',
    trigger_condition: '需求链路涉及企业微信建群、群聊搜索、福利官/私教助手拉人、Sonic/RPA/UIA 脚本、MQ 异步回调、PENDING/RETRYING 状态或长时间退避重试。',
    risk_boundary: '不能只验证正常建群和最终成功；必须覆盖企微外部服务失败、RPA 页面/控件变化、群名同步和重复匹配、重试终止、人工兜底、链路 traceId 可观测。',
    test_focus: 'CREATE_GROUP 4xx/5xx/超时/限流、INVITE_USER 搜群和加人失败、群名特殊字符/emoji/超长/重复前缀、Sonic 设备离线/排队、MQ 重复/乱序、最大重试次数/最大耗时、失败 MQ、人工处理入口、RPA 截图和控件树。',
    example_case: '刚建群后立即由 RPA 按群名搜索并点击查找成员，企微群列表未同步或存在多个相似群时必须失败可观测、可终止、可人工处理。',
    tags: '企微,企业微信,微信,群聊,建群,拉群,加人,福利官,私教助手,Sonic,RPA,UIA,MQ,回调,重试,PENDING,RETRYING,CREATE_GROUP,INVITE_USER,SET_ADMIN,APPLY_QR_CODE'
  },
  {
    pattern_key: 'group_segment_targeting',
    pattern_name: '资源位/分群/投放命中',
    domain: '营销/资源位投放',
    online_owner: '营销',
    source_type: 'built-in',
    source_ref: 'marketing online defects',
    trigger_condition: '资源位、首页头图、分群、城市、版本、疲劳度、CTR 或投放权重决定用户是否看到活动。',
    risk_boundary: '未配置分群、命中/不命中分群、旧端版本、资源位多条、轮播滚动、疲劳度缓存都可能影响展示。',
    test_focus: '未配置分群、命中分群、不命中分群、端版本参数、多资源位排序/滚动、疲劳度/CTR/缓存。',
    example_case: '同一位置存在多个资源位时需要展示滚动条并按预期排序。',
    tags: '营销,资源位,首页头图,分群,投放,版本,疲劳度,CTR'
  },
  {
    pattern_key: 'payment_order_idempotency',
    pattern_name: '下单/计价/限购幂等',
    domain: '营销/交易活动',
    online_owner: '营销',
    source_type: 'built-in',
    source_ref: 'marketing online defects',
    trigger_condition: '活动价、限购、兑换码、会员卡活动、膨胀金、自动续费或批量计价影响下单。',
    risk_boundary: '100ms 连续点击、创建订单与支付成功两阶段、活动 id 串用、批量计价循环调用会造成超卖、重复订单或价格错误。',
    test_focus: '连续下单、服务端幂等键、限购创建/支付双阶段、活动价切换、自动续费活动 id 清理、批量计价缓存。',
    example_case: '会员卡活动页 100ms 内连续点击 3 次，只能生成一笔有效订单。',
    tags: '营销,下单,计价,限购,幂等,自动续费,兑换码,活动价'
  },
  {
    pattern_key: 'backend_admin_save_consistency',
    pattern_name: '后台编辑缓存污染',
    domain: '营销/后台配置',
    online_owner: '营销',
    source_type: 'built-in',
    source_ref: 'marketing online defects',
    trigger_condition: '后台编辑活动、上传图片、切换活动、复制配置或新建/编辑共用表单状态。',
    risk_boundary: '编辑 A 活动后的临时图片、规则、缓存、表单状态不能带到 B 活动或新建活动。',
    test_focus: '编辑 A 后编辑 B、新建/编辑切换、上传组件清理、规则缓存清理、保存后回显。',
    example_case: '自动续费后台上传图片后，再编辑另一个没上传图片的活动，不能带出上一张图片。',
    tags: '营销,后台,编辑,缓存污染,图片,表单,保存'
  },
  {
    pattern_key: 'backend_immutable_after_save',
    pattern_name: '后台保存后关键字段不可变',
    domain: '营销/后台配置/兑换码',
    online_owner: '营销',
    source_type: 'built-in',
    source_ref: 'redeem template single-store/single-city review',
    trigger_condition: '后台模板、兑换码、活动或多步骤配置保存后，商户、业务线、会员卡类型、模板类型、渠道、门店/城市范围等关键归属字段不允许修改。',
    risk_boundary: '点击保存或下一步生成草稿后，后端保存接口必须拒绝修改关键归属字段；前端置灰不能替代后端校验，更新时重建 extra/config 容易覆盖旧值。',
    test_focus: '新增保存后再次编辑，逐字段尝试修改 merchantId/businessLine/useType/模板类型；多步骤下一步保存第一页后返回第一页或直接调保存接口修改；校验失败响应、详情回显和旧值未被覆盖。',
    example_case: '兑换码单店卡/单城卡模板保存成功后，直接调用 RedeemAdminApi.save 修改 merchantId、businessLine 或 useType，应被拒绝；训练次卡点击下一步保存第一页后同样不能改。',
    tags: '营销,后台,保存,编辑,下一步,草稿,多步骤,模板,兑换码,商户,业务线,会员卡类型,useType,merchantId,businessLine,不可修改'
  },
  {
    pattern_key: 'input_size_downstream_exhaustion',
    pattern_name: '未限制输入规模导致下游资源耗尽',
    domain: '接口稳定性/ES/线程池',
    online_owner: '平台稳定性',
    source_type: 'built-in',
    source_ref: 'postmortem: unbounded request exhausted thread pool and ES',
    trigger_condition: '搜索、查询、列表、分页、批量、导入导出、关键词、ids、query、DSL、content、备注、描述、筛选条件或聚合统计等接口，会调用 ES/Elasticsearch/OpenSearch、数据库大查询、远程 RPC、线程池、异步任务或 MQ。',
    risk_boundary: '接口没有最大长度、最大数量、最大页大小、最大时间跨度、查询超时、限流、熔断、线程池隔离或队列上限时，超长入参/超大数组/深分页/并发请求会打满线程池并拖垮 ES 或主链路。',
    test_focus: '超长字符串、多字节/emoji/特殊符号、超大 ids 数组、pageSize/limit 超限、深分页、大时间范围、高成本排序、ES 慢响应/429/503、线程池队列满、并发压测、快速失败、错误码、降级和可观测性。',
    example_case: '搜索接口 keyword 不限制长度且直接拼 ES 查询，高并发超长 keyword 打满业务线程池并触发 ES 慢查询/拒绝，页面主链路被拖垮。',
    tags: '搜索,查询,列表,分页,批量,导入,导出,关键词,keyword,query,DSL,content,ids,limit,pageSize,offset,ES,Elasticsearch,OpenSearch,线程池,executor,queue,bulk,scroll,聚合,全文检索,超长,大数组,并发,压测,限流,熔断,降级,超时,资源耗尽'
  },
  {
    pattern_key: 'cross_service_numeric_contract',
    pattern_name: '跨服务数值字段与单位契约',
    domain: '跨服务/RPC/MQ/数据契约',
    online_owner: '平台联调',
    source_type: 'built-in',
    source_ref: 'cross-service medal task missed coverage review 2026-07-17',
    trigger_condition: '需求通过 Dubbo/RPC/MQ/topic/tag 或上下游服务传递运动、计数、时长、距离、类型、枚举等数值字段。',
    risk_boundary: '必须同时核对生产端原始字段和单位、DTO/消息体契约、消费端换算与取整、阈值单位和枚举映射；单仓库静态实现不能证明跨服务链路通过。',
    test_focus: '米与公里、分钟与小时的单位换算，整数除法导致边界丢失，原始字段与 DTO 字段映射，生产端可接受但消费端过滤的枚举/运动类型，topic/tag 与消息结构一致性。',
    example_case: 'motiondata 生产 distance=9999 米，经 DTO 和消费端换算后不得因整数除法错误满足或错失 prize 的 10 公里阈值。',
    tags: '跨服务,跨系统,Dubbo,RPC,MQ,topic,tag,生产者,消费者,上游,下游,motiondata,prize,字段,单位,米,公里,分钟,小时,DTO,换算,取整,阈值,枚举,类型映射'
  },
  {
    pattern_key: 'derived_snapshot_recompute',
    pattern_name: '派生统计与快照删除重算',
    domain: '统计/缓存/快照/历史数据',
    online_owner: '数据链路',
    source_type: 'built-in',
    source_ref: 'derived medal aggregate missed coverage review 2026-07-17',
    trigger_condition: '任务或奖励依赖累计值、最大值、历史运动明细、统计快照、缓存、定时汇总或修正任务。',
    risk_boundary: '新增、更新、删除明细都必须使聚合结果一致；删除最大记录、部分明细失效、缓存未失效或历史窗口与任务有效期错位时不能继续使用旧快照。',
    test_focus: '新增/更新/删除后的重算，删除最大记录，缓存和快照失效，修正任务幂等，部分记录删除，历史累计窗口与任务有效期边界。',
    example_case: '用户删除历史最大跑步记录后，累计/最大值快照应重算，不能继续按删除前统计值发放勋章。',
    tags: '派生统计,累计,最大值,快照,缓存,重算,删除,更新,修正任务,历史数据,有效期,时间窗口,运动明细'
  }
]

function parseSqliteJsonRows(stdout) {
  const raw = String(stdout || '').trim()
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return raw
      .split(/\r?\n/)
      .map((line) => {
        try {
          return JSON.parse(line)
        } catch {
          return null
        }
      })
      .filter(Boolean)
  }
}

async function sqliteJsonQuery(dbPath, sql, timeoutMs = 15000) {
  if (!existsSync(dbPath)) return []
  try {
    const { stdout } = await execFileAsync('sqlite3', ['-json', dbPath, sql], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024 * 12
    })
    return parseSqliteJsonRows(stdout)
  } catch (e) {
    console.warn('[agent-analysis-ui] sqlite query failed:', e instanceof Error ? e.message : e)
    return []
  }
}

function normalizeRiskPatternRow(row) {
  return {
    pattern_key: String(row?.pattern_key || '').trim(),
    pattern_name: String(row?.pattern_name || '').trim(),
    domain: String(row?.domain || '').trim(),
    online_owner: String(row?.online_owner || '').trim(),
    source_type: String(row?.source_type || '').trim(),
    source_ref: String(row?.source_ref || '').trim(),
    trigger_condition: String(row?.trigger_condition || '').trim(),
    risk_boundary: String(row?.risk_boundary || '').trim(),
    test_focus: String(row?.test_focus || '').trim(),
    example_case: String(row?.example_case || '').trim(),
    tags: String(row?.tags || '').trim()
  }
}

async function loadRiskPatterns() {
  const rows = await sqliteJsonQuery(
    TEST_RISK_DB_PATH,
    "select pattern_key, pattern_name, domain, online_owner, source_type, source_ref, trigger_condition, risk_boundary, test_focus, example_case, tags from risk_patterns"
  )
  const normalized = rows.map(normalizeRiskPatternRow).filter((row) => row.pattern_key && row.pattern_name)
  const byKey = new Map()
  for (const row of [...DEFAULT_MARKETING_RISK_PATTERNS, ...normalized]) {
    byKey.set(row.pattern_key, row)
  }
  return [...byKey.values()]
}

async function loadRiskDefectSamples(patternKeys) {
  if (!patternKeys.length || !existsSync(TEST_RISK_DB_PATH)) return new Map()
  const escaped = patternKeys.map((key) => `'${String(key).replace(/'/g, "''")}'`).join(',')
  const rows = await sqliteJsonQuery(
    TEST_RISK_DB_PATH,
    `select external_id, title, severity, source_url, mapped_pattern_key, created_at
     from defect_sources
     where mapped_pattern_key in (${escaped})
     order by case when severity like '1%' then 1 when severity like '2%' then 2 when severity like '3%' then 3 else 9 end, external_id desc
     limit 120`
  )
  const grouped = new Map()
  for (const row of rows) {
    const key = String(row?.mapped_pattern_key || '').trim()
    if (!key) continue
    const arr = grouped.get(key) || []
    if (arr.length >= 3) continue
    arr.push({
      id: String(row?.external_id || '').trim(),
      title: compactOneLineForRisk(row?.title, 120),
      severity: String(row?.severity || '').trim(),
      url: String(row?.source_url || '').trim()
    })
    grouped.set(key, arr)
  }
  return grouped
}

async function readMarketingRiskKnowledgeText() {
  const file = path.join(OBSIDIAN_KB_DIR, '测试经验', '营销活动新老逻辑共存的兼容性测试边界.md')
  try {
    if (!existsSync(file)) return ''
    return compactText(await readFile(file, 'utf8'), 24000)
  } catch {
    return ''
  }
}

function buildRiskInputText(body) {
  const ctx = body?.collaborationContext && typeof body.collaborationContext === 'object' ? body.collaborationContext : {}
  const collaborationText = [
    ctx?.changeSummary ? `一句话变更点：${ctx.changeSummary}` : '',
    ctx?.impactScope ? `影响范围：${ctx.impactScope}` : '',
    ctx?.compatibilityNotes ? `兼容/灰度/开关/迁移/默认值：${ctx.compatibilityNotes}` : '',
    ctx?.stableTestData ? `稳定测试数据：${ctx.stableTestData}` : '',
    ctx?.defectFeedback ? `历史缺陷/漏测回灌：${ctx.defectFeedback}` : '',
    ctx?.releaseGate ? `发布前风险接受口径：${ctx.releaseGate}` : '',
    ctx?.userConfirmation ? `用户补充/纠正：${ctx.userConfirmation}` : '',
    ctx?.autoDetected ? '上下文来源：系统自动识别，用户只补充或确认不确定项' : ''
  ]
    .filter(Boolean)
    .join('\n')
  const appText = Array.isArray(body?.branchAppContexts)
    ? body.branchAppContexts
        .map((x) => [x?.app, x?.backendBranch, x?.frontendBranch].filter(Boolean).join(' '))
        .join('\n')
    : ''
  return [
    body?.prdLink ? `PRD：${body.prdLink}` : '',
    body?.techDocLink ? `技术文档：${body.techDocLink}` : '',
    collaborationText ? `协作输入：\n${collaborationText}` : '',
    body?.question ? `补充说明：\n${body.question}` : '',
    body?.testcaseMarkdown ? `测试用例：\n${body.testcaseMarkdown}` : '',
    body?.app ? `应用：${body.app}` : '',
    appText ? `分支匹配应用：\n${appText}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')
}

function riskPatternKeywords(pattern) {
  return riskTextTokens(
    [
      pattern.pattern_name,
      pattern.domain,
      pattern.online_owner,
      pattern.trigger_condition,
      pattern.risk_boundary,
      pattern.test_focus,
      pattern.example_case,
      pattern.tags
    ].join('\n')
  )
}

function riskRequiredCases(pattern) {
  const focus = String(pattern.test_focus || '')
  const byPattern = {
    new_old_config_compat: ['老数据/老活动单独在线', '新老数据同时命中', '编辑老数据保存且不丢旧字段', '请求缺少新字段或开关为空时兜底'],
    client_param_compat: ['关键参数缺失/null/空字符串', '旧端版本或 H5 容器取参失败', '短链拼接 ?/& 兼容', '品牌/商户/门店兜底'],
    task_progress_event_order: ['报名与完成事件乱序', '重复消息幂等', '周期跨天/跨周边界', '任务状态缓存刷新'],
    reward_settlement_idempotency: ['重复领取/并发领取', '退款消息延迟与重复消息', '奖励上限与缓存过期', '订单关联和清分字段一致'],
    empty_optional_field_fallback: ['可选字段为空保存', '0/null/空字符串回显', '再次编辑不写入脏默认值', '空品牌/门店跳转兜底'],
    api_timeout_degrade: ['底层接口超时', '主链路降级不阻塞', '成功码变化兼容', '异常包装不透堆栈'],
    wecom_rpa_group_invite_chain: [
      '企微建群 4xx/5xx/超时/限流',
      '群聊搜不到/多个相似群/刚建群同步延迟',
      '点击加人/查找成员/确定失败并保留截图和控件树',
      'Sonic 设备离线/排队/弱网下的 RPA p95',
      '重试达到最大次数或最大耗时后终止并发送失败 MQ',
      'traceId 可追踪阶段状态、失败原因和重试次数'
    ],
    group_segment_targeting: ['未配置分群', '命中/不命中分群', '端版本参数影响', '多资源位排序/轮播/疲劳度'],
    payment_order_idempotency: ['100ms 连续提交', '创建订单和支付成功双阶段限购', '活动价/活动 id 切换清理', '批量计价缓存和压测'],
    backend_admin_save_consistency: ['编辑 A 后切换 B', '上传组件状态清理', '新建/编辑复用表单清理', '保存后再次回显'],
    cross_service_numeric_contract: [
      '米与公里、分钟与小时的原始单位和阈值单位一致',
      '整数除法或取整不会丢失阈值边界',
      '生产端可接受的枚举或运动类型不会被消费端过滤',
      'topic/tag、消息体字段与 Dubbo DTO 契约一致'
    ],
    derived_snapshot_recompute: [
      '新增、更新、删除明细后累计值和快照正确重算',
      '删除最大记录后最大值和奖励资格重新计算',
      '缓存/快照失效与修正任务重复执行保持幂等',
      '历史累计窗口与任务有效期边界一致'
    ],
    input_size_downstream_exhaustion: [
      '超长字符串/emoji/特殊符号输入会被服务端快速拒绝',
      'ids/批量数组/pageSize/limit 超限会返回明确错误码',
      'ES 慢响应/429/503/超时不会拖垮主链路',
      '并发请求不会打满业务线程池、搜索线程池或队列',
      '日志包含 traceId、入参规模、限流/熔断/超时和下游耗时'
    ]
  }
  if (byPattern[pattern.pattern_key]) return byPattern[pattern.pattern_key]
  return focus
    .split(/[、,，；;]/)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 4)
}

function riskPatternAssistance(pattern) {
  const key = String(pattern?.pattern_key || '')
  if (key === 'new_old_config_compat') {
    return {
      riskPrompts: [
        '新玩法上线后旧玩法、旧入口、旧数据、旧端版本是否仍在运行。',
        '新旧逻辑同时命中时是否存在优先级、互斥、排序、重复处理或脏数据风险。',
        '灰度关闭或回滚后，新逻辑是否仍残留状态或影响旧链路。'
      ],
      simulationIdeas: [
        '准备旧数据单独在线、新数据单独在线、新旧数据同时在线三组数据。',
        '关闭新开关或灰度配置，验证旧链路仍按旧逻辑运行。',
        '用旧端/旧接口调用方缺少新字段的请求验证兼容兜底。',
        '编辑老数据后保存，再次回显并检查旧字段不丢失、新默认值不污染。'
      ],
      fixSuggestions: [
        '为新旧逻辑增加明确开关、优先级和互斥规则。',
        '新增字段必须有读取兜底和迁移/回滚策略，不要在编辑保存时覆盖老字段。',
        '接口层兼容旧调用方缺少新字段的请求，默认值逻辑集中处理并写清业务口径。'
      ],
      executionChecks: [
        '检查代码是否存在新旧逻辑分支、开关判断、默认值兜底和老字段兼容。',
        '检查用例是否覆盖旧玩法单独在线、新玩法单独在线、新旧同时命中、灰度关闭回滚。',
        '无法构造老数据时，必须列入人工补测并说明需要的历史配置/旧端版本。'
      ]
    }
  }
  if (key === 'empty_optional_field_fallback') {
    return {
      riskPrompts: [
        '非必填字段不传、null、空字符串、0、false、空数组/对象是否语义不同。',
        '后台保存、详情、列表、编辑回显、再次保存是否都有空值兜底。',
        '新增非必填字段对旧数据、旧接口调用方和计算/排序/过滤是否有影响。'
      ],
      simulationIdeas: [
        '同一接口分别构造字段缺失、null、空字符串、0、false、[]、{}。',
        '后台字段从有值改为空、从空改为有值、重复保存并再次回显。',
        '准备缺少新增字段的旧数据，验证读取、展示、计算、排序、导出不异常。',
        '多可选字段同时为空，验证默认值优先级和错误提示。'
      ],
      fixSuggestions: [
        '明确区分 undefined/null/空字符串/0/false 的业务语义，避免用简单 truthy 判断。',
        '服务端集中做空值归一化和默认值兜底，前端只做展示兜底和必要提示。',
        '新增非必填字段必须兼容老数据，并避免保存时写入脏默认值。'
      ],
      executionChecks: [
        '搜索代码中的非空判断、默认值赋值、DTO 校验、DB 默认值和前端回显逻辑。',
        '检查测试用例是否覆盖不传/null/空字符串/合法 0 或 false/有值改空。',
        '未明确空值业务口径时，报告中标记待确认而不是判定通过。'
      ]
    }
  }
  if (key === 'wecom_rpa_group_invite_chain') {
    return {
      riskPrompts: [
        '链路是否依赖真实企微页面、Sonic 设备、MQ 回调或外部企微服务。',
        '失败是否能终止、可观测、可人工处理，而不是一直静默重试。',
        'RPA 是否依赖固定文案、固定层级、群名前缀或截断群名。'
      ],
      simulationIdeas: [
        '用网关 Mock、Whistle 或 Charles 将企微建群接口改成 4xx、5xx、超时、限流和字段缺失。',
        '准备特殊群名、emoji、超长群名、多个相似前缀群、刚创建未同步群，验证搜群和误点。',
        '直接投递 Sonic/MQ 回调消息模拟 success=false、重复失败、乱序、成功后旧失败回调。',
        '在测试环境把最大重试次数和退避间隔降到 3 次、1/3/5 秒，快速验证终止态和失败 MQ。',
        '让 Sonic 设备离线、排队或弱网，采集 RPA 分段耗时和 p95。'
      ],
      fixSuggestions: [
        '为 SOP 重试增加最大次数、最大持续时间、终止状态、失败 MQ 和人工重试入口。',
        'RPA 每个关键步骤输出 traceId、截图、控件树、失败 step 和可识别错误码。',
        '搜群后做二次校验，优先使用群 ID/成员/完整群名校验，避免只按前缀或前 5 个字符误点。',
        '企微 4xx/业务不可恢复错误立即终止；5xx、超时、限流才按退避重试。',
        '把外部企微、Sonic、MQ 的 Mock/故障注入开关做成测试环境配置。'
      ],
      executionChecks: [
        '执行报告必须说明是否覆盖群聊找不到、查找成员点击失败、企微建群失败、RPA 性能差、无限重试体验。',
        '无法真实连企微或 Sonic 时，标记 blocked/risk，并给出人工补测步骤和需要截图/日志/MQ/traceId 证据。',
        '检查代码或配置是否存在重试上限、失败终止、失败原因落盘、用户/运营可见状态和人工处理入口。'
      ]
    }
  }
  if (key === 'input_size_downstream_exhaustion') {
    return {
      riskPrompts: [
        '接口是否涉及搜索、列表、分页、批量、导入导出、关键词、ids、query/DSL、content 或聚合统计。',
        '下游是否调用 ES/Elasticsearch/OpenSearch、数据库大查询、远程 RPC、线程池、异步任务、MQ 或文件解析。',
        '需求或接口契约是否明确最大长度、最大数量、最大页大小、最大时间跨度、超时、限流、熔断、降级和错误码。'
      ],
      simulationIdeas: [
        '构造超长 keyword/content/query/备注：边界长度、超限长度、emoji、多字节中文、换行、JSON/SQL/ES DSL 保留字符。',
        '构造超大 ids 数组、重复 ID、非法 ID、混合有效/无效 ID，以及 pageSize/limit 超限、offset 极大、时间范围过大。',
        '用 Mock/网关/Whistle/Charles 将 ES 或搜索服务改成慢响应、超时、429、503、拒绝执行，观察主链路是否快速失败或降级。',
        '用受控并发压测同一查询和不同查询，观察业务线程池、搜索线程池、队列、DB 连接池、ES 慢查询和拒绝计数。',
        '在测试环境降低线程池队列上限或 ES 超时时间，验证队列满时是否快速拒绝且错误码清晰。'
      ],
      fixSuggestions: [
        '服务端统一校验字符串长度、数组数量、分页大小、时间范围、排序字段白名单和请求体大小，不能只靠前端限制。',
        '为 ES/搜索请求设置 from+size 上限、track_total_hits 限制、聚合 bucket 上限、查询 timeout、source 字段裁剪和高成本查询白名单。',
        '高成本查询使用独立线程池/队列/隔离舱，队列满快速拒绝；避免异常重试放大流量。',
        '超限、限流、熔断、超时返回明确错误码和用户可理解文案，不暴露 ES DSL、堆栈或内部字段。',
        '日志和指标记录 traceId、入参规模、限流/熔断/超时、下游耗时、线程池活跃数、队列长度和拒绝原因。'
      ],
      executionChecks: [
        '检查 DTO/Controller/RPC 入参校验、网关限制、分页默认值和最大值、排序字段白名单、时间范围限制。',
        '检查 ES 查询构造是否限制 from+size、wildcard/regexp/fuzzy/script query、聚合 bucket、timeout、track_total_hits 和 source 字段。',
        '检查线程池是否隔离搜索/批量任务和主链路，队列是否有上限，拒绝策略是否快速失败。',
        '无法真实压测或故障注入时，标记 risk/blocked，并列出需要研发/运维提供的阈值、压测参数、ES 慢查询和线程池指标。'
      ]
    }
  }
  if (key === 'cross_service_numeric_contract') {
    return {
      riskPrompts: [
        '生产端原始字段、单位和枚举是什么，经过哪个 DTO、RPC 或消息体传给消费端。',
        '消费端是否做单位换算、整数除法、取整、阈值比较或类型过滤。',
        'topic/tag/字段名/字段类型在生产端和消费端是否完全一致。'
      ],
      simulationIdeas: [
        '构造 9999/10000/10001 米、59/60/61 分钟等阈值前中后数据，检查换算和取整。',
        '分别使用生产端支持的每个运动类型/枚举投递消息，检查消费端过滤结果。',
        '同时保留生产消息、消费日志、DTO 字段和值以及最终任务结果作为端到端证据。'
      ],
      fixSuggestions: [
        '跨服务数值统一声明单位并使用无损类型，换算集中在明确的一层完成。',
        '生产端与消费端共享或契约测试 DTO、枚举、topic/tag 和字段含义。',
        '阈值比较前避免整数除法，边界值增加自动化契约测试。'
      ],
      executionChecks: [
        '必须检查至少一个生产端和一个消费端仓库，记录双方代码路径与字段流转。',
        '只有双端契约证据或真实端到端消息证据才能判定通过；单仓库静态支持只能标记风险。'
      ]
    }
  }
  if (key === 'derived_snapshot_recompute') {
    return {
      riskPrompts: [
        '统计值来自实时明细、缓存、快照、定时汇总还是修正任务。',
        '明细新增、更新、删除时是否都触发失效或重算。',
        '历史统计窗口和任务生效/失效时间是否使用同一时间口径。'
      ],
      simulationIdeas: [
        '准备多条明细后删除最大记录，比较删除前后最大值、累计值和奖励资格。',
        '更新一条跨阈值明细并重复触发修正任务，检查重算正确且幂等。',
        '构造任务开始前、有效期内、结束后的历史明细，检查统计窗口。'
      ],
      fixSuggestions: [
        '新增、更新、删除统一发布数据变更事件并失效相关缓存/快照。',
        '聚合重算以有效明细为准，修正任务需幂等并记录统计版本和窗口。',
        '任务资格查询显式传递有效期，避免复用无时间边界的历史累计值。'
      ],
      executionChecks: [
        '检查删除和更新路径，而不只检查新增消息监听。',
        '检查缓存 key、失效策略、快照来源、修正任务及任务有效期过滤。'
      ]
    }
  }
  return {
    riskPrompts: [
      pattern?.trigger_condition ? `触发条件：${pattern.trigger_condition}` : '',
      pattern?.risk_boundary ? `风险边界：${pattern.risk_boundary}` : ''
    ].filter(Boolean),
    simulationIdeas: [
      pattern?.test_focus ? `围绕这些边界做数据造数、Mock 或异常返回：${pattern.test_focus}` : '',
      '如果依赖外部服务、异步消息、缓存或定时任务，优先用 Mock、重复消息、乱序消息、超时和空数据模拟。'
    ].filter(Boolean),
    fixSuggestions: [
      '补齐失败原因、状态流转、幂等控制、可观测日志和人工兜底。',
      '把不可稳定复现的外部依赖做成测试环境可控开关或 Mock。'
    ],
    executionChecks: [
      '执行报告需要明确真实执行、静态验证或人工补测的边界。',
      '未覆盖命中风险模式时，在人工补测清单中列出缺口。'
    ]
  }
}

function extractCollaborationConfirmItems(ctx = {}) {
  const out = []
  const changeSummary = String(ctx?.changeSummary || '').trim()
  const impactScope = String(ctx?.impactScope || '').trim()
  const compatibilityNotes = String(ctx?.compatibilityNotes || '').trim()
  const releaseGate = String(ctx?.releaseGate || '').trim()
  const defectFeedback = String(ctx?.defectFeedback || '').trim()
  const userConfirmation = String(ctx?.userConfirmation || '').trim()
  const isPending = (value) => /待确认|未确认|需要确认|待从/.test(String(value || ''))
  if (!changeSummary) out.push('缺少一句话变更点，需求边界可能过宽。')
  if (!impactScope || isPending(impactScope)) out.push('影响范围仍需确认，避免漏掉后台/H5/任务/奖励/缓存等联动。')
  if (!releaseGate || isPending(releaseGate)) out.push('发布前风险接受口径仍需确认：高风险缺口是否可继续、灰度范围、回滚方式和 P0/P1 必测链路。')
  if (/老|存量|新老|历史|兼容|灰度|开关|迁移|默认值|null|空/.test(`${changeSummary} ${impactScope} ${compatibilityNotes}`) && (!compatibilityNotes || isPending(compatibilityNotes))) {
    out.push('疑似涉及兼容/灰度/开关/默认值，需要确认老数据样本、新旧字段兜底和开关口径。')
  }
  if (ctx?.autoDetected && !userConfirmation) out.push('风险上下文由系统自动识别，建议确认或补充关键测试数据、灰度/回滚口径。')
  if (defectFeedback && !/触发|漏测|覆盖|模式|归属|原因/.test(defectFeedback)) {
    out.push('历史缺陷回灌信息偏散，建议补齐触发条件、漏测原因、后续必须覆盖和风险模式。')
  }
  return uniqueStrings(out, 6)
}

function buildCollaborationGaps(ctx = {}) {
  const gaps = []
  const stableTestData = String(ctx?.stableTestData || '').trim()
  const releaseGate = String(ctx?.releaseGate || '').trim()
  const defectFeedback = String(ctx?.defectFeedback || '').trim()
  const isPending = (value) => /待确认|未确认|需要确认|待从/.test(String(value || ''))
  if (!stableTestData || isPending(stableTestData)) {
    gaps.push({
      title: '稳定测试数据待确认',
      severity: 'medium',
      suggestion: '补充 SIT/UAT 账号、userId/storeId/merchantId、活动/模板/资源位和清理方式；不要填写敏感凭证。',
      source: '协作输入'
    })
  }
  if (!releaseGate || isPending(releaseGate)) {
    gaps.push({
      title: '发布前风险接受口径待确认',
      severity: 'high',
      suggestion: '明确高风险缺口是否允许继续、灰度范围、回滚方式和 P0/P1 必测链路。',
      source: '协作输入'
    })
  }
  if (defectFeedback && !/触发|漏测|覆盖|模式|归属|原因/.test(defectFeedback)) {
    gaps.push({
      title: '历史缺陷回灌不完整',
      severity: 'medium',
      suggestion: '按“缺陷标题 / 触发条件 / 漏测原因 / 后续必须覆盖 / 归属风险模式”补齐，便于下次召回。',
      source: '协作输入'
    })
  }
  return gaps
}

function buildRiskGaps({ patterns, confirmItems, collaborationGaps, hasTestcase }) {
  const gaps = []
  if (confirmItems.length) {
    gaps.push({
      title: '需求待确认项未关闭',
      severity: 'high',
      suggestion: `先确认：${confirmItems.slice(0, 3).join('；')}`,
      source: '需求材料'
    })
  }
  gaps.push(...(collaborationGaps || []))
  for (const item of patterns.slice(0, 5)) {
    const required = item.requiredCases || []
    if (!hasTestcase) {
      gaps.push({
        title: `生成用例需覆盖：${item.patternName}`,
        severity: item.score >= 0.72 ? 'high' : 'medium',
        suggestion: required.slice(0, 4).join('；') || item.testFocus,
        source: '历史线上缺陷'
      })
      continue
    }
    const missing = required.filter((req) => !new RegExp(req.replace(/[.*+?^${}()|[\]\\]/g, '.{0,8}'), 'i').test(item._testcaseText || ''))
    if (missing.length) {
      gaps.push({
        title: `用例可能未覆盖：${item.patternName}`,
        severity: item.score >= 0.72 ? 'high' : 'medium',
        suggestion: missing.slice(0, 4).join('；'),
        source: '用例覆盖校验'
      })
    }
  }
  return gaps.slice(0, 10).map(({ _testcaseText, ...gap }) => gap)
}

async function assessTestRisk(body = {}) {
  const inputText = compactText(buildRiskInputText(body), 120000)
  const testcaseText = String(body?.testcaseMarkdown || '')
  const queryTokens = riskTextTokens(inputText)
  const patterns = await loadRiskPatterns()
  const scoredRaw = patterns
    .map((pattern) => {
      const patternTokens = riskPatternKeywords(pattern)
      const overlap = riskTokenOverlapScore(queryTokens, patternTokens)
      const exactBoost =
        inputText.includes(pattern.pattern_name) ||
        String(pattern.tags || '')
          .split(/[、,，]/)
          .some((tag) => tag && inputText.includes(tag))
          ? 0.24
          : 0
      const marketingBoost = /营销|活动|任务|奖励|乐币|资源位|首页头图|cms|h5|优惠券|兑换码|投放|分群|清分|退款|限购/i.test(
        inputText
      )
        ? 0.12
        : 0
      const specializedBoost =
        pattern.pattern_key === 'cross_service_numeric_contract' && isCrossServiceTestText(inputText)
          ? 0.38
          : pattern.pattern_key === 'derived_snapshot_recompute' && /累计|最大值|历史(?:数据|明细|累计)|统计(?:值|快照|消息)|快照|缓存|重算|修正任务|删除(?:明细|记录)|有效期|时间窗口/i.test(inputText)
            ? 0.34
            : 0
      const score = Math.min(1, overlap.score * 0.78 + exactBoost + marketingBoost + specializedBoost)
      return {
        pattern,
        score,
        matchedTerms: overlap.matchedTerms
      }
    })
    .filter(
      (x) =>
        x.score >= 0.18 ||
        /营销|活动|任务|奖励|资源位|cms|h5/i.test(inputText) ||
        /搜索|查询|列表|分页|批量|导入|导出|关键词|keyword|query|dsl|content|ids|limit|pagesize|offset|es|elasticsearch|opensearch|线程池|executor|queue|bulk|scroll|聚合|全文检索|超长|大数组|并发|压测|限流|熔断|降级|超时|资源耗尽/i.test(inputText) ||
        /新玩法|旧玩法|新老|两套逻辑|兼容旧|灰度|开关|迁移|老数据|历史数据|存量|旧端|老配置|非必填|可选|选填|置空|为空|null|空字符串|缺省|默认值|兜底|未配置|可不传/i.test(inputText)
    )
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)

  const samples = await loadRiskDefectSamples(scoredRaw.map((x) => x.pattern.pattern_key))
  const resultPatterns = scoredRaw.map((item) => {
    const requiredCases = riskRequiredCases(item.pattern)
    const reason = item.matchedTerms.length
      ? `命中关键词：${item.matchedTerms.slice(0, 6).join('、')}`
      : '命中营销域历史风险兜底模式'
    return {
      patternKey: item.pattern.pattern_key,
      patternName: item.pattern.pattern_name,
      score: Number(item.score.toFixed(4)),
      reason,
      testFocus: item.pattern.test_focus,
      requiredCases,
      ...riskPatternAssistance(item.pattern),
      sampleDefects: samples.get(item.pattern.pattern_key) || [],
      _testcaseText: testcaseText
    }
  })

  const collaborationContext = body?.collaborationContext && typeof body.collaborationContext === 'object' ? body.collaborationContext : {}
  const confirmItems = uniqueStrings(
    extractCollaborationConfirmItems(collaborationContext),
    10
  )
  const gaps = buildRiskGaps({
    patterns: resultPatterns,
    confirmItems,
    collaborationGaps: buildCollaborationGaps(collaborationContext),
    hasTestcase: Boolean(testcaseText.trim())
  })
  const highGaps = gaps.filter((gap) => gap.severity === 'high').length
  const level = highGaps ? 'high' : gaps.length || resultPatterns.length >= 3 ? 'medium' : 'low'
  const conclusion =
    level === 'high'
      ? `发现 ${highGaps} 个高风险发布前缺口，建议补充确认或补用例后继续。`
      : level === 'medium'
        ? `命中 ${resultPatterns.length} 个历史风险模式，建议按清单补充覆盖。`
        : '未命中明显历史线上缺陷模式，仍建议保留主流程冒烟和人工补测。'
  const kbText = await readMarketingRiskKnowledgeText()
  return {
    summary: {
      level,
      conclusion,
      canContinue: true
    },
    patterns: resultPatterns.map(({ _testcaseText, ...item }) => item),
    gaps,
    confirmItems,
    meta: {
      sources: [
        existsSync(TEST_RISK_DB_PATH) ? TEST_RISK_DB_PATH : 'built-in-risk-patterns',
        kbText ? path.join(OBSIDIAN_KB_DIR, '测试经验', '营销活动新老逻辑共存的兼容性测试边界.md') : ''
      ].filter(Boolean),
      defectSampleCount: [...samples.values()].reduce((sum, arr) => sum + arr.length, 0),
      refreshedAt: await readLatestRiskRefreshDate(),
      collaborationContextReceived: Object.values(collaborationContext).some((value) => String(value || '').trim())
    }
  }
}

async function readLatestRiskRefreshDate() {
  try {
    if (!existsSync(TEST_RISK_RUNS_DIR)) return ''
    const files = await readdir(TEST_RISK_RUNS_DIR)
    const latest = files
      .filter((name) => /^marketing_online_defects_\d{8}\.json$/.test(name) || /^marketing_online_defects_deep_\d{8}\.json$/.test(name))
      .sort()
      .pop()
    if (!latest) return ''
    const raw = JSON.parse(await readFile(path.join(TEST_RISK_RUNS_DIR, latest), 'utf8'))
    return String(raw?.summary?.fetched_at || latest.match(/(\d{8})/)?.[1] || '')
  } catch {
    return ''
  }
}

function normalizeMeegleRows(payload, source) {
  const rows = []
  const walk = (value) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value.moql_field_list)) {
      const fieldMap = {}
      for (const field of value.moql_field_list) {
        const name = field?.name || field?.key
        if (!name) continue
        const v = field.value || {}
        fieldMap[name] =
          v.string_value ??
          v.long_value ??
          v.key_label_value?.label ??
          (Array.isArray(v.key_label_value_list) ? v.key_label_value_list.map((x) => x.label || x.key).join(',') : undefined) ??
          ''
      }
      const id = String(fieldMap['工作项id'] || fieldMap.work_item_id || '').trim()
      const title = String(fieldMap['名称'] || fieldMap.name || '').trim()
      if (id && title) {
        rows.push({
          id,
          title,
          desc: fieldMap['描述'] || '',
          stage: fieldMap['发现阶段'] || '',
          severity: fieldMap['严重程度'] || '',
          created: fieldMap['提出时间'] || '',
          updated: fieldMap['更新时间'] || '',
          status: fieldMap['状态'] || '',
          module: fieldMap['模块划分'] || '',
          prod_module: fieldMap['生产BUG_模块划分'] || '',
          business: fieldMap['业务线'] || '',
          prod_business: fieldMap['生产BUG_业务线'] || '',
          source,
          url: `${FEISHU_PROJECT_BASE_URL}/${FEISHU_PROJECT_KEY}/issue/detail/${id}`
        })
      }
      return
    }
    for (const key of ['data', 'items', 'work_items', 'records', 'result']) {
      if (value[key]) walk(value[key])
    }
  }
  walk(payload)
  return rows
}

function guessMarketingPatternKey(title) {
  const text = String(title || '')
  if (/老|存量|新老|历史|配置|回显|fallback|兼容/i.test(text)) return 'new_old_config_compat'
  if (/userKey|userId|storeId|merchantId|参数|跳转|短链|H5|App|品牌|门店/i.test(text)) return 'client_param_compat'
  if (/任务|报名|进度|完成|周期|状态|重试/i.test(text)) return 'task_progress_event_order'
  if (/奖励|乐币|清分|退款|领取|优惠券|奖品/i.test(text)) return 'reward_settlement_idempotency'
  if (/空|null|默认|未配置|0|回显/i.test(text)) return 'empty_optional_field_fallback'
  if (/搜索|查询|列表|分页|批量|导入|导出|关键词|keyword|query|dsl|content|ids|limit|pagesize|offset|es|elasticsearch|opensearch|线程池|executor|queue|bulk|scroll|聚合|全文检索|超长|大数组|并发|压测|限流|熔断|降级|超时|资源耗尽/i.test(text)) return 'input_size_downstream_exhaustion'
  if (/超时|线程池|降级|异常|成功码|压测/i.test(text)) return 'api_timeout_degrade'
  if (/资源位|首页头图|分群|投放|版本|轮播|滚动条/i.test(text)) return 'group_segment_targeting'
  if (/下单|计价|限购|订单|自动续费|兑换码|支付/i.test(text)) return 'payment_order_idempotency'
  if (/编辑|缓存|上传图片|后台/i.test(text)) return 'backend_admin_save_consistency'
  return 'other_marketing_online_defect'
}

async function refreshMarketingDefects() {
  const meegle = await resolveMeegleCommand()
  if (!meegle) throw new Error('未检测到 meegle CLI，请先安装 @lark-project/meegle 或确认 PATH。')
  await ensureMeegleReady(meegle)
  const queries = [
    {
      source: 'module_content_marketing',
      mql:
        "SELECT `工作项id`, `名称`, `描述`, `发现阶段`, `严重程度`, `提出时间`, `更新时间`, `状态`, `模块划分`, `生产BUG_模块划分`, `业务线`, `生产BUG_业务线` FROM `test-lefit`.`缺陷` WHERE `发现阶段` = 'PROD测试阶段' AND `模块划分` = '内容营销' LIMIT 500"
    },
    {
      source: 'prod_module_content_marketing',
      mql:
        "SELECT `工作项id`, `名称`, `描述`, `发现阶段`, `严重程度`, `提出时间`, `更新时间`, `状态`, `模块划分`, `生产BUG_模块划分`, `业务线`, `生产BUG_业务线` FROM `test-lefit`.`缺陷` WHERE `发现阶段` = 'PROD测试阶段' AND `生产BUG_模块划分` = '内容营销' LIMIT 200"
    }
  ]
  const rowsById = new Map()
  const meta = []
  for (const q of queries) {
    const output = await runMeegle(
      meegle,
      ['workitem', 'query', '--project-key', FEISHU_PROJECT_KEY, '--mql', q.mql, '--format', 'json'],
      { timeoutMs: 120000, maxBuffer: 1024 * 1024 * 32, env: meegleEnvWithMcpToken() }
    )
    const parsed = parseJsonFromOutput(output)
    const rows = normalizeMeegleRows(parsed, q.source)
    meta.push({ source: q.source, where: q.mql.match(/WHERE\s+(.+?)\s+LIMIT/i)?.[1] || '', rows: rows.length })
    for (const row of rows) {
      const existing = rowsById.get(row.id)
      row.pattern_key = guessMarketingPatternKey(row.title)
      row.pattern_name =
        DEFAULT_MARKETING_RISK_PATTERNS.find((p) => p.pattern_key === row.pattern_key)?.pattern_name || '其它营销线上缺陷'
      row.sources = uniqueStrings([...(existing?.sources || []), q.source], 8)
      rowsById.set(row.id, { ...existing, ...row })
    }
  }
  const rows = [...rowsById.values()].sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')))
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '')
  await mkdir(TEST_RISK_RUNS_DIR, { recursive: true })
  const file = path.join(TEST_RISK_RUNS_DIR, `marketing_online_defects_${date}.json`)
  const payload = {
    summary: {
      fetched_at: new Date().toISOString().slice(0, 10),
      meta,
      total_unique: rows.length,
      by_pattern: rows.reduce((acc, row) => {
        acc[row.pattern_key] = (acc[row.pattern_key] || 0) + 1
        return acc
      }, {})
    },
    rows
  }
  await writeFile(file, JSON.stringify(payload, null, 2), 'utf8')
  let imported = 0
  if (existsSync(TEST_RISK_IMPORT_SCRIPT)) {
    const python = process.env.PYTHON || process.env.PYTHON_BIN || 'python3'
    const { stdout } = await execFileAsync(python, [TEST_RISK_IMPORT_SCRIPT, file, '--db', TEST_RISK_DB_PATH], {
      cwd: WORKSPACE_ROOT,
      timeout: 120000,
      maxBuffer: 1024 * 1024 * 4
    })
    const parsed = parseJsonFromOutput(stdout)
    imported = Number(parsed.imported || 0)
  }
  return {
    ok: true,
    file,
    fetchedAt: payload.summary.fetched_at,
    totalUnique: rows.length,
    imported,
    message: `已刷新营销域线上缺陷 ${rows.length} 条${imported ? `，导入 ${imported} 条` : ''}。`
  }
}

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function markdownEscapeTableCell(value) {
  return String(value ?? '')
    .replace(/\r?\n/g, '<br>')
    .replace(/\|/g, '\\|')
    .trim()
}

function normalizeTextLines(value, maxLines = 40) {
  return String(value || '')
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, maxLines)
}

function extractTargetDocFromText(text) {
  const raw = String(text || '')
  const match = raw.match(/https?:\/\/[^\s<>"'`]+(?:feishu|larksuite)\.cn\/[^\s<>"'`]+/i)
  if (!match) return ''
  return match[0].replace(/[，。；、）)\]}]+$/u, '')
}

function stripTargetDocUrl(text, targetDoc) {
  if (!targetDoc) return text
  return String(text || '').replace(targetDoc, '').trim()
}

function deriveFeishuDocTitle(input) {
  const now = new Date()
  const stamp = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
    .format(now)
    .replace(/\//g, '-')
  const sources = [
    input.question,
    input.analysis,
    ...(Array.isArray(input.messages) ? input.messages.map((x) => x?.content) : [])
  ]
  for (const source of sources) {
    const lines = normalizeTextLines(source, 4)
    const explicit = lines
      .map((line) => line.match(/(?:文档标题|标题|主题|名称)[:：]\s*(.{2,80})/)?.[1]?.trim())
      .find(Boolean)
    if (explicit) return compactText(explicit, 80)
    const first = lines.find((line) => !/^https?:\/\//i.test(line) && line.length >= 4)
    if (first) return compactText(first.replace(/^[#>\-\s]+/, ''), 60)
  }
  return `飞书文档草稿 ${stamp}`
}

function extractIdsAndNumbers(text) {
  const raw = String(text || '')
  const matches =
    raw.match(
      /(?:[A-Za-z][A-Za-z0-9_-]{2,}|(?:订单|活动|用户|门店|城市|课程|商品|券|任务|奖品)?ID[:：]?\s*)?\b[A-Za-z0-9][A-Za-z0-9_-]{3,}\b|[-+]?\d+(?:\.\d+)?%?/g
    ) || []
  const ignored = new Set(['http', 'https', 'feishu', 'larksuite'])
  const out = []
  for (const rawItem of matches) {
    const item = rawItem.replace(/^(?:ID|id)[:：]?\s*/, '').trim()
    if (!item || ignored.has(item.toLowerCase())) continue
    if (/^[A-Za-z]{1,3}$/.test(item)) continue
    if (!out.includes(item)) out.push(item)
    if (out.length >= 30) break
  }
  return out
}

function cleanFeishuDocLine(line) {
  return String(line || '')
    .replace(/!\[[^\]]*]\([^)]+\)/g, '')
    .replace(/\[([^\]]+)]\((https?:\/\/[^)]+)\)/g, '$1 $2')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/^[\s>*#-]+/, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([:：])/g, '$1')
    .trim()
}

function isNoisyFeishuDocLine(line) {
  const text = String(line || '').trim()
  if (!text) return true
  if (/^\|.*\|$/.test(text)) return true
  if (/^[-:：| ]+$/.test(text)) return true
  if (/^https?:\/\/[^\s]+(?:feishu|larksuite)\.cn\//i.test(text)) return true
  if (/^(已创建|已更新|已追加|已通过).*飞书文档/.test(text)) return true
  if (/^(打开飞书文档|图片\s*\/\s*附件处理|图片后台插入|后台插入|已插入|未插入)/.test(text)) return true
  if (/^(生成飞书文档|正在创建飞书文档|正在直连|生成中)/.test(text)) return true
  if (/^(类型|内容|关联\s*ID|来源|备注)$/.test(text)) return true
  return false
}

function normalizeFeishuDocField(field) {
  const cleaned = cleanFeishuDocLine(field)
    .replace(/[：:]+$/g, '')
    .replace(/^(字段|内容|名称)$/u, (x) => (x === '名称' ? '名称' : x))
    .trim()
  if (!cleaned || cleaned.length > 28) return '内容'
  return cleaned
}

function parseFeishuDocMaterialLine(line) {
  const text = compactText(cleanFeishuDocLine(line), 1200)
  if (isNoisyFeishuDocLine(text)) return null

  const labeled = text.match(/^([^:：]{1,32})[:：]\s*(.*)$/u)
  if (labeled && !/^https?$/i.test(labeled[1])) {
    const field = normalizeFeishuDocField(labeled[1])
    const value = compactText(cleanFeishuDocLine(labeled[2]), 1200)
    if (!value) return null
    return { kind: 'info', field, value, note: '' }
  }

  const valueThenField = text.match(/^([A-Za-z0-9][A-Za-z0-9_-]{3,})\s+([\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z0-9_/ -]{0,24})$/u)
  if (valueThenField) {
    return {
      kind: 'info',
      field: normalizeFeishuDocField(valueThenField[2]),
      value: valueThenField[1],
      note: ''
    }
  }

  const fieldThenValue = text.match(/^([\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z0-9_/ -]{0,24})\s+([A-Za-z0-9][A-Za-z0-9_-]{3,})$/u)
  if (fieldThenValue) {
    return {
      kind: 'info',
      field: normalizeFeishuDocField(fieldThenValue[1]),
      value: fieldThenValue[2],
      note: ''
    }
  }

  const miniProgram = text.match(/^([\p{Script=Han}A-Za-z0-9_-]{1,20})小程序$/u)
  if (miniProgram) {
    return { kind: 'info', field: '小程序', value: miniProgram[1], note: '' }
  }

  const ids = extractIdsAndNumbers(text)
  if (ids.length === 1 && ids[0] === text) {
    return { kind: 'info', field: /^\d/.test(text) ? '数字 / ID' : '内容', value: text, note: '' }
  }

  return { kind: 'info', field: '补充', value: text, note: '' }
}

function feishuDocRowKey(row) {
  return `${row.field || ''}\u0000${row.value || ''}`
    .toLowerCase()
    .replace(/\s+/g, '')
}

function addFeishuDocRow(rows, seen, line) {
  const row = parseFeishuDocMaterialLine(line)
  if (!row) return
  const valueKey = String(row.value || '').toLowerCase().replace(/\s+/g, '')
  if (!valueKey) return
  const duplicated = rows.some((item) => {
    const itemValueKey = String(item.value || '').toLowerCase().replace(/\s+/g, '')
    return itemValueKey === valueKey && (item.field === row.field || item.field === '内容' || row.field === '内容')
  })
  const key = feishuDocRowKey(row)
  if (duplicated || seen.has(key)) return
  seen.add(key)
  rows.push(row)
}

function normalizeFeishuDocValueKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[()（）【】\[\]。；;，,、:：/|-]/g, '')
}

function finalizeFeishuDocRows(rows) {
  const infoRows = rows.filter((row) => row.kind !== 'media')
  const mediaRows = rows.filter((row) => row.kind === 'media')
  const explicitRows = infoRows.filter((row) => row.field !== '补充' && row.field !== '内容')
  const explicitValueKeys = explicitRows.map((row) => normalizeFeishuDocValueKey(row.value)).filter(Boolean)
  const usefulInfoRows = infoRows.filter((row) => {
    if (row.field !== '补充' && row.field !== '内容') return true
    const key = normalizeFeishuDocValueKey(row.value)
    if (!key) return false
    return !explicitValueKeys.some((explicit) => explicit && (explicit.includes(key) || key.includes(explicit)))
  })
  const merged = []
  const byField = new Map()
  for (const row of usefulInfoRows) {
    const field = row.field || '补充'
    const values = String(row.value || '')
      .split(/[；;]/)
      .map((x) => x.trim())
      .filter(Boolean)
    if (!values.length) continue
    let target = byField.get(field)
    if (!target) {
      target = { ...row, field, value: '' }
      byField.set(field, target)
      merged.push(target)
    }
    const existing = String(target.value || '')
      .split(/[；;]/)
      .map((x) => normalizeFeishuDocValueKey(x))
      .filter(Boolean)
    for (const value of values) {
      const key = normalizeFeishuDocValueKey(value)
      if (!key || existing.includes(key)) continue
      target.value = target.value ? `${target.value}；${value}` : value
      existing.push(key)
    }
  }
  return [...merged.filter((row) => row.value), ...mediaRows]
}

function classifyFeishuDocRows(input, attachments) {
  const rows = []
  const seen = new Set()
  const cleanedQuestion = stripTargetDocUrl(input.question, input.targetDoc)
  for (const line of normalizeTextLines(cleanedQuestion, 80)) {
    addFeishuDocRow(rows, seen, line)
  }

  if (!rows.length && input.analysis) {
    for (const line of normalizeTextLines(input.analysis, 16)) {
      addFeishuDocRow(rows, seen, line)
    }
  }

  if (!rows.length) {
    const recentMessages = Array.isArray(input.messages) ? input.messages.slice(-10) : []
    for (const msg of recentMessages) {
      for (const line of normalizeTextLines(msg?.content, 2)) {
        addFeishuDocRow(rows, seen, line)
      }
    }
  }

  for (const file of attachments) {
    const isImage = String(file.mimeType || '').startsWith('image/')
    rows.push({
      kind: 'media',
      field: isImage ? '图片' : '附件',
      value: file.filename,
      note: isImage ? '后台插入' : '已记录'
    })
  }

  if (!rows.length) {
    rows.push({
      kind: 'info',
      field: '内容',
      value: '暂无可整理素材',
      note: ''
    })
  }
  return finalizeFeishuDocRows(rows).slice(0, MAX_FEISHU_DOC_ROWS)
}

function buildFeishuDocContextRows(input) {
  const apps = Array.isArray(input.branchMatchedApps)
    ? input.branchMatchedApps
        .map((x) => `${x?.app || ''}${x?.backendBranch ? ` 后端=${x.backendBranch}` : ''}${x?.frontendBranch ? ` 前端=${x.frontendBranch}` : ''}`)
        .filter(Boolean)
        .join('；')
    : ''
  return [
    ['应用', apps || input.app],
    ['后端分支', input.backendBranch],
    ['前端分支', input.frontendBranch]
  ].filter(([, value]) => String(value || '').trim())
}

function primaryBranchesFromContexts(contexts) {
  const list = Array.isArray(contexts) ? contexts : []
  const backend = list.find((item) => item?.backendBranch)?.backendBranch || ''
  const frontend = list.find((item) => item?.frontendBranch)?.frontendBranch || ''
  return {
    backendBranch: String(backend || '').trim(),
    frontendBranch: String(frontend || '').trim()
  }
}

function branchAppContextsForReportMeta(contexts) {
  return normalizeBranchAppContexts(contexts).map((ctx) => ({
    app: ctx.app,
    backendBranch: ctx.backendBranch,
    frontendBranch: ctx.frontendBranch,
    matchedBy: ctx.matchedBy,
    source: ctx.source,
    requirementTitle: ctx.requirementTitle,
    storyId: ctx.storyId,
    owner: ctx.owner,
    ownerName: ctx.ownerName,
    ownerLayer: ctx.ownerLayer
  }))
}

function testcaseBranchContextMetaHtml(contexts) {
  const list = branchAppContextsForReportMeta(contexts)
  if (!list.length) return ''
  const branches = primaryBranchesFromContexts(list)
  const apps = [...new Set(list.map((ctx) => ctx.app).filter(Boolean))]
  const items = [
    `<meta name="agent-branch-app-contexts" content="${escapeHtmlAttr(JSON.stringify(list))}">`,
    apps.length ? `<meta name="agent-apps" content="${escapeHtmlAttr(apps.join('；'))}">` : '',
    branches.backendBranch ? `<meta name="backend-branch" content="${escapeHtmlAttr(branches.backendBranch)}">` : '',
    branches.frontendBranch ? `<meta name="frontend-branch" content="${escapeHtmlAttr(branches.frontendBranch)}">` : ''
  ].filter(Boolean)
  return items.length ? `  ${items.join('\n  ')}` : ''
}

function testcaseBranchContextBodyAttrs(contexts) {
  const list = branchAppContextsForReportMeta(contexts)
  if (!list.length) return ''
  const branches = primaryBranchesFromContexts(list)
  const apps = [...new Set(list.map((ctx) => ctx.app).filter(Boolean))]
  return [
    apps.length ? `data-agent-apps="${escapeHtmlAttr(apps.join('；'))}"` : '',
    branches.backendBranch ? `data-backend-branch="${escapeHtmlAttr(branches.backendBranch)}"` : '',
    branches.frontendBranch ? `data-frontend-branch="${escapeHtmlAttr(branches.frontendBranch)}"` : ''
  ].filter(Boolean).join(' ')
}

function buildFeishuDocXml({ title, rows, contextRows, append }) {
  const contextText = contextRows.map(([k, v]) => `${k}：${v}`).join('；')
  const infoRows = rows.filter((row) => row.kind !== 'media')
  const mediaRows = rows.filter((row) => row.kind === 'media')
  const contentRows = infoRows
    .map((row) => `<tr><td>${xmlEscape(row.field)}</td><td>${xmlEscape(row.value)}</td></tr>`)
    .join('')
  const media = mediaRows
    .map((row) => `<tr><td>${xmlEscape(row.value)}</td><td>${xmlEscape(row.note || '')}</td></tr>`)
    .join('')
  const prefix = append ? `<h2>${xmlEscape(title)}</h2>` : `<title>${xmlEscape(title)}</title>`
  const parts = [prefix]
  if (contextText) parts.push(`<p>${xmlEscape(contextText)}</p>`)
  if (contentRows) {
    parts.push('<table><tr><th>字段</th><th>内容</th></tr>', contentRows, '</table>')
  }
  if (media) {
    parts.push('<h3>素材</h3>', '<table><tr><th>文件</th><th>处理</th></tr>', media, '</table>')
  }
  if (!contentRows && !media) parts.push('<p>暂无可整理内容。</p>')
  return parts.join('')
}

function buildFeishuDocMarkdown({ title, rows, contextRows, append }) {
  const head = append ? `## ${title}` : `# ${title}`
  const contextText = contextRows.map(([k, v]) => `${k}：${v}`).join('；')
  const infoRows = rows.filter((row) => row.kind !== 'media')
  const mediaRows = rows.filter((row) => row.kind === 'media')
  const materialRows = infoRows
    .map((row) =>
      [
        row.field,
        row.value
      ]
        .map(markdownEscapeTableCell)
        .join(' | ')
    )
    .map((line) => `| ${line} |`)
    .join('\n')
  const media = mediaRows
    .map((row) =>
      [
        row.value,
        row.note || ''
      ]
        .map(markdownEscapeTableCell)
        .join(' | ')
    )
    .map((line) => `| ${line} |`)
    .join('\n')
  const parts = [head]
  if (contextText) parts.push('', contextText)
  if (materialRows) {
    parts.push('', '| 字段 | 内容 |', '| --- | --- |', materialRows)
  }
  if (media) {
    parts.push('', '### 素材', '', '| 文件 | 处理 |', '| --- | --- |', media)
  }
  if (!materialRows && !media) parts.push('', '暂无可整理内容。')
  return parts.join('\n')
}

function parseFeishuDocResult(text) {
  const parsed = parseJsonFromOutput(text)
  const doc = parsed?.data?.document || parsed?.document || parsed?.data || {}
  const url = doc.url || doc.doc_url || parsed?.url || parsed?.doc_url || ''
  const documentId = doc.document_id || doc.doc_id || doc.token || parsed?.document_id || parsed?.doc_id || ''
  return {
    raw: parsed?.raw || String(text || '').trim(),
    url: String(url || ''),
    documentId: String(documentId || '')
  }
}

function extractFeishuUrlFromText(text) {
  const match = String(text || '').match(/https?:\/\/[^\s<>"'`]+(?:feishu|larksuite)\.cn\/[^\s<>"'`]+/i)
  return match ? match[0].replace(/[，。；、）)\]}]+$/u, '') : ''
}

function larkCliErrorMessage(e, action) {
  const output = [e?.stdout, e?.stderr, e?.message].filter(Boolean).join('\n').trim()
  const parsedStderr = e?.stderr ? parseJsonFromOutput(e.stderr) : {}
  const parsedStdout = e?.stdout ? parseJsonFromOutput(e.stdout) : {}
  const err = parsedStderr?.error || parsedStdout?.error
  if (err?.type === 'confirmation_required') {
    return `${action}需要额外确认：${err.message || 'confirmation_required'}`
  }
  const msg =
    (typeof err === 'string' && err) ||
    err?.message ||
    parsedStderr?.message ||
    parsedStdout?.message ||
    parsedStderr?.msg ||
    parsedStdout?.msg ||
    output
  if (/unknown flag: --format/.test(msg)) {
    return `${action}失败：当前 lark-cli 不支持 --format 参数，已改为默认输出解析后仍失败。`
  }
  if (/Document version limit reached/i.test(msg)) {
    return `${action}失败：飞书文档版本额度已达限制（Document version limit reached）。这不是 Agent 慢路径，请清理飞书文档版本/换一个目标文档，或稍后重试。`
  }
  if (/auth|login|token|permission|scope|unauthorized|forbidden/i.test(msg)) {
    return `${action}失败：飞书 CLI 认证或权限不足。请按提示执行 lark-cli auth login 或补齐 scope。原始信息：${compactText(msg, 1200)}`
  }
  return `${action}失败：${compactText(msg || 'lark-cli 执行失败', 1600)}`
}

async function runLarkDocsCommand(args, { timeout = 120000, input } = {}) {
  if (input !== undefined) {
    return new Promise((resolve, reject) => {
      const child = spawn('lark-cli', args, {
        cwd: PROJECT_ROOT,
        env: process.env,
        stdio: ['pipe', 'pipe', 'pipe']
      })
      let stdout = ''
      let stderr = ''
      const timer = setTimeout(() => {
        child.kill('SIGTERM')
        const err = new Error(`lark-cli ${args.slice(0, 2).join(' ')} 超时`)
        err.stdout = stdout
        err.stderr = stderr
        reject(err)
      }, timeout)
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString()
      })
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString()
      })
      child.on('error', (err) => {
        clearTimeout(timer)
        err.stdout = stdout
        err.stderr = stderr
        reject(new Error(larkCliErrorMessage(err, `lark-cli ${args.slice(0, 2).join(' ')}`)))
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code === 0) {
          resolve([stdout, stderr].filter(Boolean).join('\n'))
          return
        }
        const err = new Error(`exit ${code}`)
        err.stdout = stdout
        err.stderr = stderr
        reject(new Error(larkCliErrorMessage(err, `lark-cli ${args.slice(0, 2).join(' ')}`)))
      })
      child.stdin.end(String(input || ''))
    })
  }
  try {
    const out = await execFileAsync('lark-cli', args, {
      timeout,
      maxBuffer: 10 * 1024 * 1024
    })
    return [out.stdout, out.stderr].filter(Boolean).join('\n')
  } catch (e) {
    throw new Error(larkCliErrorMessage(e, `lark-cli ${args.slice(0, 2).join(' ')}`))
  }
}

function looksLikeDocFormatError(message) {
  return /xml|markdown|content|format|parse|invalid|标签|格式|解析/i.test(String(message || ''))
}

function normalizeFeishuDocAttachmentMetas(attachments) {
  const list = Array.isArray(attachments) ? attachments : []
  if (list.length > MAX_ANALYZE_ATTACH_COUNT) {
    throw new Error(`附件最多 ${MAX_ANALYZE_ATTACH_COUNT} 个`)
  }
  return list.map((raw) => {
    const filename = safeAgentUploadBasename(raw?.filename)
    const mimeType = normalizeAnalyzeAttachmentMime(filename, raw?.mimeType)
    if (!ANALYZE_ATTACH_MIME.has(mimeType)) {
      throw new Error(`不支持的附件类型：${mimeType || '未知'}（文档模式支持 PDF、图片和抓包附件记录）`)
    }
    return {
      filename,
      mimeType,
      isImage: mimeType.startsWith('image/')
    }
  })
}

async function saveFeishuDocAttachments(attachments) {
  const list = Array.isArray(attachments) ? attachments : []
  if (list.length > MAX_ANALYZE_ATTACH_COUNT) {
    throw new Error(`附件最多 ${MAX_ANALYZE_ATTACH_COUNT} 个`)
  }
  if (!list.length) return []
  await mkdir(FEISHU_DOC_TMP_DIR, { recursive: true })
  const out = []
  for (const raw of list) {
    const name = safeAgentUploadBasename(raw?.filename)
    const mimeType = normalizeAnalyzeAttachmentMime(name, raw?.mimeType)
    if (!ANALYZE_ATTACH_MIME.has(mimeType)) {
      throw new Error(`不支持的附件类型：${mimeType || '未知'}（文档模式支持 PDF、图片和抓包附件记录；图片会追加插入文档）`)
    }
    const buf = Buffer.from(String(raw?.dataBase64 || ''), 'base64')
    if (!buf.length) throw new Error(`附件为空：${name}`)
    const filename = `${Date.now()}-${randomBytes(4).toString('hex')}-${name}`
    const fullPath = path.join(FEISHU_DOC_TMP_DIR, filename)
    await writeFile(fullPath, buf)
    out.push({
      filename: name,
      mimeType,
      path: fullPath,
      isImage: mimeType.startsWith('image/')
    })
  }
  return out
}

async function insertFeishuDocMedia(doc, files) {
  const media = []
  if (!doc) return media
  for (const file of files) {
    if (!file.isImage) {
      media.push({ filename: file.filename, type: 'file', ok: false, error: '当前直连模式只自动插入图片，其他附件先记录在素材表' })
      continue
    }
    try {
      await runLarkDocsCommand(
        [
          'docs',
          '+media-insert',
          '--doc',
          doc,
          '--file',
          file.path,
          '--type',
          'image',
          '--align',
          'center',
          '--caption',
          file.filename
        ],
        { timeout: FEISHU_DOC_MEDIA_TIMEOUT_MS }
      )
      media.push({ filename: file.filename, type: 'image', ok: true })
    } catch (e) {
      media.push({ filename: file.filename, type: 'image', ok: false, error: e instanceof Error ? e.message : String(e) })
    }
  }
  return media
}

async function insertFeishuDocMediaFromBody(body) {
  const doc = String(body?.doc || body?.documentId || body?.url || '').trim()
  if (!doc) throw new Error('doc 不能为空')
  const savedAttachments = await saveFeishuDocAttachments(body?.attachments)
  return insertFeishuDocMedia(doc, savedAttachments)
}

async function generateFeishuDocDirect(body) {
  const question = String(body?.question || '').trim()
  const analysis = compactText(body?.analysis, 12000)
  const messages = Array.isArray(body?.messages)
    ? body.messages
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
        .map((m) => ({ role: m.role, content: compactText(m.content, 5000) }))
    : []
  const explicitTargetDoc = String(body?.targetDoc || '').trim()
  const targetDoc = explicitTargetDoc || extractTargetDocFromText(question)
  const attachmentMetas = normalizeFeishuDocAttachmentMetas(body?.attachments)
  const title = deriveFeishuDocTitle({ question, analysis, messages })
  const input = {
    question,
    analysis,
    messages,
    targetDoc,
    app: compactText(body?.app, 120),
    backendBranch: compactText(body?.backendBranch, 160),
    frontendBranch: compactText(body?.frontendBranch, 160),
    branchMatchedApps: Array.isArray(body?.branchMatchedApps) ? body.branchMatchedApps : []
  }
  const rows = classifyFeishuDocRows(input, attachmentMetas)
  const contextRows = buildFeishuDocContextRows(input)
  const append = Boolean(targetDoc)
  const xml = buildFeishuDocXml({ title, rows, contextRows, append })
  const markdown = buildFeishuDocMarkdown({ title, rows, contextRows, append })

  let output
  let documentId = ''
  let url = targetDoc
  let usedFallback = false
  try {
    output = append
      ? await runLarkDocsCommand(['docs', '+update', '--api-version', 'v2', '--doc', targetDoc, '--command', 'append', '--content', '-'], {
          input: xml,
          timeout: FEISHU_DOC_WRITE_TIMEOUT_MS
        })
      : await runLarkDocsCommand(['docs', '+create', '--api-version', 'v2', '--content', '-'], {
          input: xml,
          timeout: FEISHU_DOC_WRITE_TIMEOUT_MS
        })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (!looksLikeDocFormatError(msg)) throw e
    usedFallback = true
    output = append
      ? await runLarkDocsCommand(
          ['docs', '+update', '--api-version', 'v2', '--doc', targetDoc, '--command', 'append', '--doc-format', 'markdown', '--content', '-'],
          { input: markdown, timeout: FEISHU_DOC_WRITE_TIMEOUT_MS }
        )
      : await runLarkDocsCommand(['docs', '+create', '--api-version', 'v2', '--doc-format', 'markdown', '--content', '-'], {
          input: markdown,
          timeout: FEISHU_DOC_WRITE_TIMEOUT_MS
        })
  }

  const parsed = parseFeishuDocResult(output)
  documentId = parsed.documentId
  url = parsed.url || extractFeishuUrlFromText(output) || targetDoc
  if (!append && !url) {
    throw new Error(`飞书文档已调用创建，但未从 lark-cli 输出中解析到链接：${compactText(output, 1500)}`)
  }
  const pendingMedia = attachmentMetas
    .filter((x) => x.isImage)
    .map((x) => ({ filename: x.filename, type: 'image', ok: false, pending: true }))
  const skippedMedia = attachmentMetas
    .filter((x) => !x.isImage)
    .map((x) => ({ filename: x.filename, type: 'file', ok: false, error: '非图片附件已记录在表格中' }))
  return {
    ok: true,
    title,
    url,
    documentId,
    mode: append ? 'append' : 'create',
    insertedMedia: [...pendingMedia, ...skippedMedia],
    message: [
      append ? '已追加到已有飞书文档' : '已创建飞书文档',
      usedFallback ? 'XML 写入失败后已自动降级为 Markdown 表格' : '',
      pendingMedia.length ? `${pendingMedia.length} 张图片将后台插入` : '',
      skippedMedia.length ? `${skippedMedia.length} 个非图片附件已记录在素材表` : ''
    ]
      .filter(Boolean)
      .join('；')
  }
}

function normalizeReportDefectInput(body) {
  const manualSeverity = compactText(body.severity, 80)
  const riskSeverity = compactText(body.riskLevel, 80)
  const severity = normalizeReportDefectSeverity(manualSeverity || riskSeverity)
  const title = compactText(body.issueTitle || body.title, 180)
  const reportName = compactText(body.reportName, 180)
  const reportUrl = compactText(body.reportUrl, 1000)
  const source = compactText(body.source || reportName || '测试执行报告', 180)
  const module = compactText(body.module, 180)
  const testcaseName = compactText(body.testcaseName || body.caseName || '', 180)
  const caseId = compactText(body.caseId || body.testcaseId || body.testId || '', 80)
  const codePath = compactText(body.codePath || body.filePath || '', 1000)
  const defectAnalysis = compactText(body.defectAnalysis || body.analysis || body.rootCause || '', 5000)
  const impact = compactText(body.impact, 3000)
  const evidence = compactText(body.evidence, 5000)
  const reproduceSteps = compactText(body.reproduceSteps, 3000)
  const suggestion = compactText(body.suggestion, 3000)
  const evidenceType = compactText(body.evidenceType || body.proofType || '', 120)
  const requirementBasis = compactText(body.requirementBasis || body.basis || '', 500)
  const requirementHint = compactText(body.requirementHint || body.requirementTitle || body.prdTitle || '', 500)
  const defectReady = normalizeExecutionDefectReadyFlag(body.defectReady ?? body.canSubmitDefect ?? body.confirmedDefect)
  const manualConfirmed = normalizeExecutionDefectReadyFlag(body.manualConfirmed ?? body.userConfirmed ?? body.confirmedByUser)
  const backendBranch = compactText(body.backendBranch || body.branchBackend || '', 240)
  const frontendBranch = compactText(body.frontendBranch || body.branchFrontend || '', 240)
  const tester = compactText(body.tester || body.qa || body.testOwner || body.testPerson || REPORT_DEFECT_DEFAULT_TESTER, 120)
  const description = buildReportDefectDescription({
    title,
    module,
    defectAnalysis,
    impact,
    evidence,
    reproduceSteps,
    suggestion
  })

  return {
    title,
    severity,
    manualSeverity,
    riskSeverity,
    riskLevel: riskSeverity || manualSeverity,
    source,
    reportName,
    reportUrl,
    module,
    testcaseName,
    caseId,
    codePath,
    defectAnalysis,
    impact,
    evidence,
    reproduceSteps,
    suggestion,
    description,
    evidenceType,
    requirementBasis,
    requirementHint,
    lifecycleId: normalizeLifecycleId(body.lifecycleId || ''),
    defectReady,
    manualConfirmed,
    backendBranch,
    frontendBranch,
    tester,
    owner: compactText(body.owner, 200),
    storyId: normalizeStoryId(body.storyId || body.linkedStory || body.requirement),
    watchers: []
  }
}

function normalizeStoryId(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  const urlMatch = raw.match(/(?:story|requirement|work_item|detail|issue|\/)(\d{5,})(?:\D|$)/i)
  if (urlMatch) return urlMatch[1]
  const numberMatch = raw.match(/\b\d{5,}\b/)
  return numberMatch ? numberMatch[0] : raw
}

function normalizeUserList(value) {
  if (Array.isArray(value)) {
    return value.map((x) => String(x || '').trim()).filter(Boolean)
  }
  return String(value || '')
    .split(/[,，、\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
}

function normalizeReportDefectSeverity(value) {
  const raw = String(value || '').trim().toLowerCase()
  if (/^\d$/.test(raw)) {
    const n = Number(raw)
    if (n >= 1 && n <= 5) return String(n)
  }
  if (/致命|阻断|crash|崩溃|白屏|资金|主流程无法|p0|fatal|blocker/.test(raw)) return '1'
  if (/高|严重|核心|主流程|金额|敏感|隐私|缺失|p1|high|critical/.test(raw)) return '2'
  if (/中|一般|普通|逻辑|边界|p2|medium/.test(raw)) return '3'
  if (/低|轻微|ui|ue|样式|文案|体验|p3|low/.test(raw)) return '4'
  if (/建议|优化|enhancement/.test(raw)) return '5'
  return '3'
}

function buildReportDefectDescription(input) {
  const lines = [
    input.title ? `【问题】${input.title}` : '',
    input.module ? `【模块】${input.module}` : '',
    input.impact ? `\n【影响范围】\n${input.impact}` : '',
    input.reproduceSteps ? `\n【复现/验证方式】\n${input.reproduceSteps}` : '',
    input.evidence ? `\n【证据】\n${input.evidence}` : '',
    input.defectAnalysis ? `\n【缺陷分析】\n${input.defectAnalysis}` : '',
    input.suggestion ? `\n【修复建议】\n${input.suggestion}` : ''
  ].filter(Boolean)
  return compactText(lines.join('\n'), 8000)
}

function stripHtmlText(text) {
  return String(text || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeDefectSearchTitle(value) {
  return String(value || '')
    .replace(/^测试执行报告\s*[·:：-]\s*/, '')
    .replace(/^测试用例\s*[·:：-]\s*/, '')
    .replace(/\.(html?|md)$/i, '')
    .replace(/^testcase[_-]execute[_-]report[_-]?\d{8}(?:[_-]\d{3,4})?[_-]?/i, '')
    .replace(/^testcase(?:_execute_report)?[_-]?\d{8}(?:[_-]\d{3,4})?[_-]?/i, '')
    .replace(/^testcase[_-]?/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function compactDefectTitleKeyword(value) {
  return normalizeDefectSearchTitle(value)
    .replace(/[\/\\｜|、，,；;:：\s_-]+/g, '')
    .trim()
}

function stripDefectTitleGlueWords(value) {
  return String(value || '')
    .replace(/支持|适用|相关|配置|优化|需求|测试用例|模板/g, '')
    .trim()
}

function defectTitleKeywordVariants(value) {
  const normalized = normalizeDefectSearchTitle(value)
  const compact = compactDefectTitleKeyword(value)
  const variants = [normalized, compact]
  const stripped = stripDefectTitleGlueWords(compact)
  if (stripped && stripped !== compact) variants.push(stripped)
  const parts = normalized.match(/[\u4e00-\u9fffA-Za-z0-9]{2,}/g) || []
  const usefulParts = parts.filter((part) => !/^testcase$/i.test(part) && !/^\d{3,8}$/.test(part))
  for (let i = 0; i < usefulParts.length; i++) {
    const part = usefulParts[i]
    if (part.length >= 4) variants.push(part)
    const next = usefulParts[i + 1]
    if (next && part.length + next.length >= 4) variants.push(`${part}${next}`)
  }
  const businessWords = compact.match(/兑换码模板|批量配置|单店卡|单城卡|会员卡|优惠券|价格等级|适用商品|支付宝安心生活|乐刻健身/g) || []
  variants.push(...businessWords)
  if (businessWords.length >= 2) {
    for (let i = 0; i < businessWords.length - 1; i++) variants.push(`${businessWords[i]}${businessWords[i + 1]}`)
  }
  return [...new Set(variants.map((x) => String(x || '').trim()).filter((x) => x.length >= 4))]
}

function branchRequirementKeywordVariants(value) {
  const raw = String(value || '').trim()
  if (!raw) return []
  const clean = raw.replace(/^origin\//i, '').replace(/^refs\/heads\//i, '')
  const tail = clean.split('/').filter(Boolean).pop() || clean
  const withoutDate = tail
    .replace(/^20\d{6}[-_]?/i, '')
    .replace(/[-_]20\d{6}[-_]?/i, '_')
    .replace(/[-_]+/g, ' ')
    .trim()
  return [
    clean,
    tail,
    withoutDate,
    ...defectTitleKeywordVariants(withoutDate || tail)
  ]
    .map((x) => String(x || '').trim())
    .filter((x) => x.length >= 3 && !/^(feature|bugfix|hotfix|master|main)$/i.test(x))
}

function meaningfulBranchRequirementTokens(...branches) {
  const ignored = new Set([
    'feature',
    'bugfix',
    'hotfix',
    'release',
    'master',
    'main',
    'origin',
    'refs',
    'heads',
    'yuzhen',
    'yuzhen02',
    'ruidu',
    'test',
    'dev',
    'sit',
    'uat',
    'prod',
    'mvp'
  ])
  const aliases = new Map([
    ['pingan', ['平安']],
    ['fenxiao', ['分销']],
    ['sale', ['销售', '分销']],
    ['sales', ['销售', '分销']],
    ['joint', ['联名']],
    ['card', ['卡', '会员卡']],
    ['lianka', ['联名卡']],
    ['lianmingka', ['联名卡']]
  ])
  const out = []
  for (const branch of branches) {
    const text = String(branch || '')
      .replace(/^origin\//i, '')
      .replace(/^refs\/heads\//i, '')
      .replace(/20\d{6}/g, ' ')
    const parts = text.match(/[\u4e00-\u9fff]{2,}|[A-Za-z][A-Za-z0-9]{2,}/g) || []
    for (const part of parts) {
      const lower = part.toLowerCase()
      if (ignored.has(lower) || /^\d+$/.test(lower)) continue
      if (/[\u4e00-\u9fff]/.test(part)) out.push(part)
      else out.push(...(aliases.get(lower) || [lower]))
    }
  }
  return [...new Set(out.filter((token) => String(token || '').trim().length >= 2))]
}

function requirementLooksRelevantToBranches(requirement, backendBranch, frontendBranch) {
  if (!requirement) return false
  if (requirement.mappingId && requirement.mappingId !== 'feishu-project-mcp') return true
  const tokens = meaningfulBranchRequirementTokens(backendBranch, frontendBranch)
  if (!tokens.length) return false
  const title = [
    requirement.requirementTitle,
    requirement.storyTitle,
    requirement.keyword,
    ...(Array.isArray(requirement.matchedApplications)
      ? requirement.matchedApplications.map((app) => `${app?.name || ''} ${app?.workBranch || ''}`)
      : [])
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  const hits = tokens.filter((token) => title.includes(String(token).toLowerCase()))
  const hasCjkToken = tokens.some((token) => /[\u4e00-\u9fff]/.test(token))
  return hits.length >= (hasCjkToken ? 1 : 2)
}

function deriveReportDefectKeywords(input) {
  const sources = [
    input.testcaseName,
    input.reportName,
    input.source,
    input.title,
    input.module
  ]
  const keywords = []
  for (const source of sources) {
    const normalized = normalizeDefectSearchTitle(source)
    if (!normalized) continue
    keywords.push(...defectTitleKeywordVariants(source))
  }
  return [...new Set(keywords.filter((x) => x.length >= 4))].slice(0, 8)
}

function looksLikeGeneratedTestcaseName(value) {
  return /(?:^|[\\/])?testcase[_-]?\d{8}|测试用例|\.md$/i.test(String(value || ''))
}

function deriveReportDefectStoryKeywords(input) {
  const primary = [input.testcaseName, input.reportName, input.source].filter(Boolean)
  const secondary = [input.title, input.module, input.requirementHint, input.requirementBasis].filter(Boolean)
  const sources = primary.length ? primary : secondary
  const keywords = []
  for (const source of sources) {
    const normalized = normalizeDefectSearchTitle(source)
    if (!normalized) continue
    keywords.push(...defectTitleKeywordVariants(source))
  }
  for (const source of secondary) {
    const normalized = normalizeDefectSearchTitle(source)
    if (!normalized) continue
    keywords.push(...defectTitleKeywordVariants(source))
  }
  keywords.push(...branchRequirementKeywordVariants(input.backendBranch))
  keywords.push(...branchRequirementKeywordVariants(input.frontendBranch))
  return [...new Set(keywords.filter((x) => x.length >= 4))].slice(0, 16)
}

function inferDefectLayer(input) {
  const codePath = String(input.codePath || '').toLowerCase()
  const caseText = [input.caseId, input.testcaseName].filter(Boolean).join(' ')
  if (/\b(?:BE|API|SQL|SQ)[_-]/i.test(caseText)) return 'server'
  if (/\b(?:FE|UI|WEB|H5)[_-]/i.test(caseText)) return 'fe'
  if (/\b(?:APP|MOBILE|ANDROID|IOS)[_-]/i.test(caseText)) return 'mobile'
  if (/\.(java|kt|go|py|sql|xml)\b/.test(codePath) || /lefit-operation|operation-biz|backend|server/.test(codePath)) return 'server'
  if (/\.(vue|tsx?|jsx?)\b/.test(codePath) || /fe-|fe_|frontend|leboom|h5/.test(codePath)) return 'fe'
  if (/ios|android|harmony|rn|react-native|leoao-mobile|mobile/.test(codePath)) return 'mobile'
  const text = [
    input.codePath,
    input.module,
    input.title,
    input.evidence,
    input.description,
    input.source,
    input.reportName,
    input.backendBranch,
    input.frontendBranch
  ].filter(Boolean).join('\n').toLowerCase()
  if (/ios|android|harmony|rn|react native|客户端|移动端|app\b|leoao-mobile/.test(text)) return 'mobile'
  if (/frontend|front-end|前端|fe-|fe_|\.vue\b|\.tsx?\b|\.jsx?\b|leboom|cms|h5|web\b|页面|样式|文案/.test(text)) return 'fe'
  if (/backend|后端|服务端|server|java|jsonrpc|rpc|dubbo|mapper|mysql|sql|lefit-operation|operation-biz|controller|service|apiimpl/.test(text)) return 'server'
  if (input.frontendBranch && !input.backendBranch) return 'fe'
  if (input.backendBranch && !input.frontendBranch) return 'server'
  return ''
}

function extractCodePathFromText(text) {
  const raw = String(text || '')
  const matches = raw.match(/(?:[\w.-]+\/)+(?:[\w.$-]+\.)+(?:java|kt|ts|tsx|js|jsx|vue|go|py|xml|sql|md)/gi) || []
  return matches[0] || ''
}

function extractCodeSymbolFromText(text) {
  const raw = String(text || '')
  const matches =
    raw.match(/\b[A-Z][A-Za-z0-9_$]{3,}(?:Controller|Service|ServiceImpl|Manager|ManagerImpl|Api|ApiImpl|Client|Handler|Mapper|Repository|VO|DTO|Cmd|Command|Enum|Config|Util|Test)?\b/g) || []
  const ignored = new Set(['JSON', 'HTTP', 'HTTPS', 'POST', 'GET', 'PUT', 'DELETE', 'PATCH', 'PRD', 'DB', 'SQL', 'Redis'])
  return matches.find((name) => !ignored.has(name) && name.length <= 80) || ''
}

async function findCodeFileInWorkspace(reference) {
  const raw = String(reference || '').trim()
  if (!raw) return ''
  const normalizedRaw = raw.replace(/\\/g, '/')
  const fileName = normalizedRaw.match(/([A-Za-z_$][\w$-]*\.(?:java|kt|ts|tsx|js|jsx|vue|go|py|xml|sql|md))\b/i)?.[1] || ''
  const symbol = extractCodeSymbolFromText(raw) || (fileName ? path.basename(fileName, path.extname(fileName)) : path.basename(raw, path.extname(raw)))
  if (!symbol || symbol.length < 4) return ''
  try {
    const { stdout } = await execFileAsync(
      'rg',
      ['--files', WORKSPACE_ROOT, '-g', '!**/node_modules/**', '-g', '!**/.git/**', '-g', '!**/dist/**', '-g', '!**/build/**'],
      { timeout: 12000, maxBuffer: 2 * 1024 * 1024 }
    )
    const wanted = symbol.toLowerCase()
    const files = stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((file) => /\.(java|kt|ts|tsx|js|jsx|vue|go|py|xml|sql)$/i.test(file))
      .filter((file) => {
        const base = path.basename(file).toLowerCase()
        return fileName ? base === fileName.toLowerCase() : base.includes(wanted)
      })
    return files[0] || ''
  } catch {
    return ''
  }
}

function normalizeCodePreviewReference(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  const file = extractCodePathFromText(raw) || raw
  return file
    .replace(/^[`'"]+|[`'"]+$/g, '')
    .replace(/[，,；;]\s*$/g, '')
    .trim()
}

function codePreviewSymbol(value) {
  const raw = String(value || '')
  const method = raw.match(/#([A-Za-z_$][\w$]*)\b/)
  if (method) return method[1]
  const named = raw.match(/\b(?:class|function|const|let|var)\s+([A-Za-z_$][\w$]*)\b/)
  if (named) return named[1]
  return extractCodeSymbolFromText(raw)
}

function findLineNumberForSymbol(text, symbol) {
  const name = String(symbol || '').trim()
  if (!name) return 1
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const patterns = [
    new RegExp(`\\b${escaped}\\s*\\(`),
    new RegExp(`\\b(?:class|interface|enum)\\s+${escaped}\\b`),
    new RegExp(`\\b${escaped}\\b`)
  ]
  const lines = String(text || '').split(/\r?\n/)
  for (const pattern of patterns) {
    const index = lines.findIndex((line) => pattern.test(line))
    if (index >= 0) return index + 1
  }
  return 1
}

async function buildCodePreview(reference, { context = 80 } = {}) {
  const normalized = normalizeCodePreviewReference(reference)
  if (!normalized) throw new Error('缺少代码位置')
  const direct = await resolveCodePathInWorkspace(normalized)
  const file = direct || (await findCodeFileInWorkspace(normalized))
  if (!file) throw new Error(`未在工作区找到代码文件：${normalized}`)
  const full = path.resolve(file)
  const root = path.resolve(WORKSPACE_ROOT)
  if (!full.startsWith(root + path.sep)) throw new Error('只能预览工作区内代码文件')
  if (!/\.(java|kt|ts|tsx|js|jsx|vue|go|py|xml|sql|md)$/i.test(full)) {
    throw new Error('当前文件类型不支持代码预览')
  }
  const raw = await readFile(full, 'utf8')
  const lines = raw.split(/\r?\n/)
  const symbol = codePreviewSymbol(reference)
  const targetLine = findLineNumberForSymbol(raw, symbol)
  const safeContext = Math.min(180, Math.max(20, Number(context) || 80))
  const start = Math.max(1, targetLine - Math.floor(safeContext / 2))
  const end = Math.min(lines.length, start + safeContext - 1)
  const snippet = lines.slice(start - 1, end).join('\n')
  return {
    ok: true,
    reference: normalized,
    file: full,
    relativePath: path.relative(WORKSPACE_ROOT, full),
    symbol,
    line: targetLine,
    startLine: start,
    endLine: end,
    totalLines: lines.length,
    language: path.extname(full).replace(/^\./, '').toLowerCase(),
    snippet
  }
}

function autoCompleteDefectBasics(input) {
  const next = { ...input }
  const description = next.description || ''
  if (!next.title) {
    const issueMatch = description.match(/【(?:问题|风险)】\s*([^\n]+)/)
    next.title = compactText(issueMatch?.[1] || next.module || next.source || next.reportName || '测试执行发现问题', 180)
  }
  if (!next.evidence) {
    const evidenceMatch = description.match(/【证据】\s*([\s\S]*?)(?:\n\n【|$)/)
    next.evidence = compactText(evidenceMatch?.[1] || '', 5000)
  }
  if (!next.impact) {
    const impactMatch = description.match(/【影响(?:范围)?】\s*([\s\S]*?)(?:\n\n【|$)/)
    next.impact = compactText(impactMatch?.[1] || '', 3000)
  }
  if (!next.suggestion) {
    const suggestionMatch = description.match(/【修复建议】\s*([\s\S]*?)(?:\n\n【|$)/)
    next.suggestion = compactText(suggestionMatch?.[1] || '', 3000)
  }
  if (!next.codePath) {
    const fileMatch = description.match(/【(?:文件|代码位置)】\s*([^\n]+)/)
    const codeSearchText = [
      description,
      next.evidence,
      next.defectAnalysis,
      next.reproduceSteps,
      next.suggestion,
      next.title
    ].filter(Boolean).join('\n')
    next.codePath = compactText(fileMatch?.[1] || extractCodePathFromText(codeSearchText) || extractCodeSymbolFromText(codeSearchText), 1000)
  }
  if (!next.description) {
    next.description = buildReportDefectDescription(next)
  }
  return next
}

function loadReportDefectRules() {
  try {
    if (!existsSync(REPORT_DEFECT_RULES_PATH)) return { rules: [] }
    const raw = readFileSync(REPORT_DEFECT_RULES_PATH, 'utf8').trim()
    if (!raw) return { rules: [] }
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return { rules: parsed }
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.rules)) return parsed
  } catch (e) {
    console.warn('[agent-analysis-ui] report-defect-rules load failed:', e instanceof Error ? e.message : e)
  }
  return { rules: [] }
}

function reportDefectSearchText(input) {
  return [
    input.reportName,
    input.source,
    input.module,
    input.title,
    input.riskLevel,
    input.impact,
    input.evidence,
    input.reproduceSteps,
    input.suggestion,
    input.description
  ]
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
}

function matchReportDefectRule(input) {
  const config = loadReportDefectRules()
  const searchText = reportDefectSearchText(input)
  const rules = Array.isArray(config.rules) ? config.rules : []
  for (const rawRule of rules) {
    if (!rawRule || rawRule.enabled === false) continue
    const keywords = Array.isArray(rawRule.keywords)
      ? rawRule.keywords.map((x) => String(x || '').trim()).filter(Boolean)
      : []
    if (!keywords.length) continue
    const matchMode = String(rawRule.match || rawRule.matchMode || 'any').toLowerCase() === 'all' ? 'all' : 'any'
    const hits = keywords.filter((keyword) => searchText.includes(keyword.toLowerCase()))
    const ok = matchMode === 'all' ? hits.length === keywords.length : hits.length > 0
    if (!ok) continue
    return {
      id: String(rawRule.id || rawRule.name || ''),
      name: String(rawRule.name || rawRule.id || '未命名规则'),
      keywords,
      hits,
      owner: String(rawRule.owner || '').trim(),
      ownerName: String(rawRule.ownerName || rawRule.owner_name || '').trim(),
      storyId: normalizeStoryId(rawRule.storyId || rawRule.linkedStory || rawRule.requirement),
      storyName: String(rawRule.storyName || rawRule.storyTitle || rawRule.requirementTitle || '').trim(),
      storyAutoNumber: String(rawRule.storyAutoNumber || rawRule.autoNumber || '').trim(),
      severity: rawRule.severity != null ? normalizeReportDefectSeverity(rawRule.severity) : '',
      watchers: normalizeUserList(rawRule.watchers)
    }
  }
  return null
}

function mergeReportDefectFields(input, rule) {
  const merged = { ...input }
  if (!merged.storyId && rule?.storyId) merged.storyId = rule.storyId
  if (!merged.owner && rule?.owner) merged.owner = rule.owner
  if (rule?.storyName || rule?.storyAutoNumber || rule?.ownerName) {
    merged.autoFill = {
      ...(merged.autoFill || {}),
      storyId: merged.storyId || rule.storyId || '',
      storyName: rule.storyName || merged.autoFill?.storyName || '',
      storyAutoNumber: rule.storyAutoNumber || merged.autoFill?.storyAutoNumber || '',
      owner: merged.owner || rule.owner || '',
      ownerName: rule.ownerName || merged.autoFill?.ownerName || '',
      storyMatchedBy: merged.autoFill?.storyMatchedBy || 'report-defect-rule'
    }
  }
  if (!merged.manualSeverity && rule?.severity) merged.severity = rule.severity
  merged.watchers = []
  return merged
}

async function prepareReportDefectFields(input, rule) {
  const withBasics = autoCompleteDefectBasics(input)
  const withRuleStory = { ...withBasics }
  if (!withRuleStory.storyId && rule?.storyId) withRuleStory.storyId = rule.storyId
  try {
    const auto = await autoFillReportDefectViaMcp(withRuleStory)
    return appendReportDefectAutoEvidence(mergeReportDefectFields(auto.input, rule))
  } catch (e) {
    console.warn('[agent-analysis-ui] report defect auto-fill failed:', e instanceof Error ? e.message : e)
    return appendReportDefectAutoEvidence(mergeReportDefectFields(withRuleStory, rule))
  }
}

function reportDefectMissingFields(input) {
  const missing = []
  if (!input.title) missing.push('issueTitle')
  if (!input.description) missing.push('description')
  if (!input.owner) missing.push('owner')
  if (!input.storyId) missing.push('storyId')
  return missing
}

function reportDefectPreviewPayload(input) {
  const auto = input?.autoFill || {}
  return {
    title: input.title,
    owner: input.owner,
    ownerName: auto.ownerName || input.ownerName || '',
    storyId: input.storyId,
    storyTitle: auto.storyName || input.storyTitle || input.requirementHint || '',
    storyName: auto.storyName || input.storyName || '',
    storyAutoNumber: auto.storyAutoNumber || input.storyAutoNumber || '',
    severity: input.severity,
    evidence: input.evidence,
    description: input.description,
    backendBranch: input.backendBranch,
    frontendBranch: input.frontendBranch,
    tester: input.tester,
    lifecycleId: input.lifecycleId,
    caseId: input.caseId,
    defectReady: input.defectReady
  }
}

function buildReportDefectAutoEvidence(input) {
  const auto = input?.autoFill || {}
  const lines = []
  if (auto.storyId) {
    lines.push(
      `关联需求自动匹配：${auto.storyName || auto.storyAutoNumber || auto.storyId}（ID: ${auto.storyId}，依据：${auto.storyMatchedBy || '需求匹配'}${auto.storyKeyword ? `，关键词：${auto.storyKeyword}` : ''}）`
    )
  }
  if (auto.owner || auto.ownerName || auto.codeAuthor || auto.codeAuthorEmail) {
    lines.push(
      `负责人自动推断：${auto.ownerName || auto.owner || '未命名'}${auto.owner ? `（${auto.owner}）` : ''}${auto.layer ? `，归属：${auto.layer}` : ''}${auto.roleMatched ? `，角色/来源：${auto.roleMatched}` : ''}${auto.codeAuthor || auto.codeAuthorEmail ? `，代码提交人：${[auto.codeAuthor, auto.codeAuthorEmail].filter(Boolean).join(' ')}` : ''}`
    )
  }
  return lines.join('\n')
}

function appendReportDefectAutoEvidence(input) {
  const autoEvidence = buildReportDefectAutoEvidence(input)
  const core = {
    ...input,
    description: buildReportDefectDescription(input)
  }
  if (!autoEvidence) return core
  return {
    ...core,
    autoEvidence
  }
}

function loadFeishuDefectPresetConfig() {
  try {
    if (!existsSync(FEISHU_DEFECT_CONFIG_PATH)) return {}
    const raw = readFileSync(FEISHU_DEFECT_CONFIG_PATH, 'utf8').trim()
    return raw ? JSON.parse(raw) : {}
  } catch (e) {
    throw new Error(`读取 feishu-defect-creator config.json 失败：${e instanceof Error ? e.message : String(e)}`)
  }
}

async function resolveMeegleCommand() {
  try {
    const { stdout } = await execFileAsync('which', ['meegle'], { timeout: 10000 })
    const bin = stdout.trim().split('\n')[0]
    if (bin) return [bin]
  } catch {
    /* fall through */
  }
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'
  try {
    await execFileAsync(npx, ['--yes', '@lark-project/meegle', '--help'], { timeout: 60000 })
    return [npx, '--yes', '@lark-project/meegle']
  } catch {
    return null
  }
}

async function runMeegle(meegle, args, options = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(meegle[0], [...meegle.slice(1), ...args], {
      timeout: options.timeoutMs || 120000,
      maxBuffer: options.maxBuffer || 1024 * 1024 * 8,
      env: options.env || process.env
    })
    return stdout || stderr || ''
  } catch (e) {
    const output = [e?.stdout, e?.stderr, e?.message].filter(Boolean).join('\n').trim()
    throw new Error(output || `meegle ${args.join(' ')} 执行失败`)
  }
}

function meegleEnvWithMcpToken() {
  const token = String(process.env.MEEGLE_USER_ACCESS_TOKEN || process.env.FEISHU_PROJECT_USER_ACCESS_TOKEN || '').trim()
  if (!token) return process.env
  return {
    ...process.env,
    MEEGLE_HOST: new URL(FEISHU_PROJECT_BASE_URL).host,
    MEEGLE_USER_ACCESS_TOKEN: token
  }
}

function hasMeegleAccessToken() {
  return Boolean(String(process.env.MEEGLE_USER_ACCESS_TOKEN || process.env.FEISHU_PROJECT_USER_ACCESS_TOKEN || '').trim())
}

function meegleAuthHint() {
  if (hasMeegleAccessToken()) {
    return '当前已配置 Meegle user access token，但未通过认证；请确认 FEISHU_PROJECT_USER_ACCESS_TOKEN / MEEGLE_USER_ACCESS_TOKEN 仍有效，或改用 meegle auth login --device-code。'
  }
  if (resolveFeishuProjectMcpConfig().configured) {
    return '当前 Feishu Project MCP token 可用，但它只能调用 MCP，不能作为 Meegle CLI 登录态；如需 Meegle 兜底，请执行 meegle auth login --device-code，或配置 FEISHU_PROJECT_USER_ACCESS_TOKEN / MEEGLE_USER_ACCESS_TOKEN。'
  }
  return '请配置 FEISHU_PROJECT_MCP_TOKEN 走 MCP 创建，或执行 meegle auth login --device-code 使用 Meegle 兜底。'
}

function extractUserKey(value) {
  if (!value || typeof value !== 'object') return ''
  const data = value.data ?? value
  if (typeof data?.user_key === 'string') return data.user_key
  if (typeof data?.userKey === 'string') return data.userKey
  if (typeof value.user_key === 'string') return value.user_key
  if (typeof value.userKey === 'string') return value.userKey
  return ''
}

async function ensureMeegleReady(meegle) {
  let statusText = ''
  try {
    statusText = await runMeegle(meegle, ['auth', 'status', '--format', 'json'], {
      timeoutMs: 30000,
      env: meegleEnvWithMcpToken()
    })
  } catch (e) {
    throw new Error(`meegle 状态检查失败：${meegleAuthHint()} ${e instanceof Error ? e.message : String(e)}`)
  }
  const status = parseJsonFromOutput(statusText)
  const raw = JSON.stringify(status)
  if (/authenticated/i.test(raw) && /false/i.test(raw)) {
    throw new Error(`meegle 未登录：${meegleAuthHint()}`)
  }
}

async function fetchMeegleCurrentUser(meegle) {
  const output = await runMeegle(meegle, ['user', 'me', '--format', 'json'], {
    timeoutMs: 30000,
    env: meegleEnvWithMcpToken()
  })
  const parsed = parseJsonFromOutput(output)
  const userKey = extractUserKey(parsed)
  if (!userKey) throw new Error('未从 meegle user me 返回中解析到报告人 user_key')
  return userKey
}

async function resolveMeegleUsers(meegle, users, label) {
  const parts = normalizeUserList(users)
  if (!parts.length) return []
  const direct = []
  const names = []
  for (const part of parts) {
    if (/^(ou_|user_)/.test(part)) direct.push(part)
    else names.push(part)
  }
  if (!names.length) return direct
  const output = await runMeegle(
    meegle,
    ['user', 'search', '--user-keys', JSON.stringify(names), '--format', 'json'],
    { timeoutMs: 60000, env: meegleEnvWithMcpToken() }
  )
  const parsed = parseJsonFromOutput(output)
  const data = Array.isArray(parsed?.data) ? parsed.data : Array.isArray(parsed) ? parsed : []
  const resolved = data.map((item) => extractUserKey(item)).filter(Boolean)
  const result = [...direct, ...resolved]
  if (result.length < parts.length) {
    throw new Error(`${label}解析失败：${parts.join('、')}。请填写准确姓名或 user_key。`)
  }
  return result
}

function extractWorkItemId(payload) {
  if (!payload || typeof payload !== 'object') return ''
  const candidates = [
    payload.work_item_id,
    payload.workItemId,
    payload.id,
    payload.data?.work_item_id,
    payload.data?.workItemId,
    payload.data?.id,
    payload.data?.work_item?.id,
    payload.data?.work_item?.work_item_id
  ]
  const hit = candidates.find((x) => x != null && String(x).trim())
  return hit != null ? String(hit).trim() : ''
}

function feishuWorkItemUrl(workItemId) {
  const id = String(workItemId || '').trim()
  return id ? `${FEISHU_PROJECT_BASE_URL}/${FEISHU_PROJECT_KEY}/issue/detail/${encodeURIComponent(id)}` : FEISHU_PROJECT_BASE_URL
}

function normalizeReportDefectCreateError(error) {
  const msg = error instanceof Error ? error.message : String(error || '')
  if (/user has not enabled this MCP feature/i.test(msg)) {
    return (
      '飞书项目 MCP token 已可用于查询，但当前账号未开启创建缺陷所需的 MCP feature。' +
      '请在飞书项目个人偏好中开启 MCP feature，或配置有效的 FEISHU_PROJECT_USER_ACCESS_TOKEN / MEEGLE_USER_ACCESS_TOKEN 后用 Meegle 兜底。'
    )
  }
  if (/Not Ipd Project|can't use this tool|is not IPD/i.test(msg)) {
    return 'Feishu Project MCP 的 create_workitem 工具不支持当前 test-lefit 空间的创建请求；如需 Meegle 兜底，请执行 meegle auth login --device-code，或配置 FEISHU_PROJECT_USER_ACCESS_TOKEN / MEEGLE_USER_ACCESS_TOKEN。'
  }
  return msg
}

function readJsonFileIfExists(file) {
  try {
    if (!file || !existsSync(file)) return null
    const raw = readFileSync(file, 'utf8').trim()
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function resolveFeishuProjectMcpConfigFromFile() {
  const configPath = process.env.FEISHU_PROJECT_MCP_CONFIG_PATH
    ? path.resolve(process.env.FEISHU_PROJECT_MCP_CONFIG_PATH)
    : path.join(homedir(), '.cursor', 'mcp.json')
  const parsed = readJsonFileIfExists(configPath)
  const servers = parsed?.mcpServers
  if (!servers || typeof servers !== 'object') return { url: '', token: '', source: '' }

  const entries = Object.entries(servers)
  const direct = servers.FeishuProjectMcp || servers.feishuProjectMcp || servers.feishu_project_mcp
  const matched =
    direct ||
    entries
      .map(([, value]) => value)
      .find((value) => String(value?.url || '').includes('project.feishu.cn/mcp_server'))
  const headers = matched?.headers && typeof matched.headers === 'object' ? matched.headers : {}
  const auth = String(headers.Authorization || headers.authorization || '').trim()
  const token = String(headers['X-Mcp-Token'] || headers['x-mcp-token'] || auth.replace(/^Bearer\s+/i, '') || '').trim()
  const url = String(matched?.url || '').trim().replace(/\/$/, '')
  return { url, token, source: configPath }
}

function resolveFeishuProjectMcpConfig() {
  const fileConfig = resolveFeishuProjectMcpConfigFromFile()
  const url = String(process.env.FEISHU_PROJECT_MCP_URL || fileConfig.url || FEISHU_PROJECT_MCP_DEFAULT_URL).trim().replace(/\/$/, '')
  const token = String(process.env.FEISHU_PROJECT_MCP_TOKEN || process.env.FEISHU_MCP_TOKEN || fileConfig.token || '').trim()
  return {
    url,
    token,
    configured: Boolean(url && token),
    source: token ? (process.env.FEISHU_PROJECT_MCP_TOKEN || process.env.FEISHU_MCP_TOKEN ? 'env' : fileConfig.source) : ''
  }
}

function extractMcpToolList(payload) {
  const rawTools = Array.isArray(payload?.tools)
    ? payload.tools
    : Array.isArray(payload?.data?.tools)
      ? payload.data.tools
      : []
  return rawTools
    .map((tool) => {
      const name = String(tool?.name || '').trim()
      if (!name) return null
      return {
        name,
        description: String(tool?.description || ''),
        inputSchema: tool?.inputSchema || tool?.input_schema || null
      }
    })
    .filter(Boolean)
}

function findMcpTool(tools, candidates, fallbackPattern) {
  const byExact = new Map(tools.map((tool) => [tool.name, tool]))
  for (const name of candidates) {
    const tool = byExact.get(name)
    if (tool) return tool
  }
  if (fallbackPattern) {
    return tools.find((tool) => fallbackPattern.test(`${tool.name}\n${tool.description}`)) || null
  }
  return null
}

async function callFeishuProjectMcp(config, method, params = {}) {
  const response = await fetch(config.url, {
    method: 'POST',
    signal: AbortSignal.timeout(Number(config.timeoutMs || 30_000)),
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'X-Mcp-Token': config.token,
      Authorization: `Bearer ${config.token}`
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      method,
      params
    })
  })
  const text = await response.text()
  let payload
  try {
    payload = text ? JSON.parse(text) : {}
  } catch {
    payload = { raw: text }
  }
  if (!response.ok) {
    const message =
      payload?.error?.message ||
      payload?.message ||
      payload?.error ||
      text ||
      `HTTP ${response.status}`
    throw new Error(`Feishu Project MCP ${method} 调用失败：${message}`)
  }
  if (payload?.error) {
    throw new Error(`Feishu Project MCP ${method} 返回错误：${payload.error.message || JSON.stringify(payload.error)}`)
  }
  return payload?.result ?? payload
}

async function createFeishuMcpSession(config) {
  const initialized = await callFeishuProjectMcp(config, 'initialize', {
    protocolVersion: FEISHU_PROJECT_MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: {
      name: 'agent-analysis-ui',
      version: '1.0.0'
    }
  })
  try {
    await callFeishuProjectMcp(config, 'notifications/initialized', {})
  } catch {
    // 部分 MCP HTTP 实现不要求 initialized 通知；忽略该兼容性差异。
  }
  return initialized
}

function mcpContentToText(result) {
  if (typeof result === 'string') return result
  const content = Array.isArray(result?.content) ? result.content : []
  const parts = content
    .map((item) => {
      if (typeof item?.text === 'string') return item.text
      if (item?.type === 'json' && item?.json != null) return JSON.stringify(item.json)
      return ''
    })
    .filter(Boolean)
  if (parts.length) return parts.join('\n')
  if (result?.structuredContent != null) return JSON.stringify(result.structuredContent)
  return JSON.stringify(result || {})
}

function parseMcpToolResult(result) {
  if (result && typeof result === 'object') {
    if (result.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent
    if (result.data && typeof result.data === 'object') return result.data
  }
  const text = mcpContentToText(result).trim()
  if (!text) return {}
  return parseJsonFromOutput(text)
}

function normalizeMcpListPayload(value) {
  if (Array.isArray(value)) return value
  if (Array.isArray(value?.list)) return value.list
  if (Array.isArray(value?.data?.list)) return value.data.list
  if (Array.isArray(value?.data)) return value.data
  return []
}

async function callFeishuProjectTool(config, toolName, args) {
  const result = await callFeishuProjectMcp(config, 'tools/call', {
    name: toolName,
    arguments: args
  })
  if (result?.isError) {
    throw new Error(mcpContentToText(result) || `Feishu Project MCP 工具 ${toolName} 执行失败`)
  }
  return result
}

function isLikelyUserKey(value) {
  return /^(ou_|user_|\d{8,}|[0-9a-z]{6,}_[0-9a-z_]+)$/i.test(String(value || '').trim())
}

function extractUserKeysFromAny(value) {
  const keys = []
  const visit = (node) => {
    if (node == null) return
    if (typeof node === 'string') {
      if (isLikelyUserKey(node)) keys.push(node)
      return
    }
    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }
    if (typeof node === 'object') {
      const direct = node.user_key || node.userKey || node.open_id || node.openId || node.id
      if (typeof direct === 'string' && isLikelyUserKey(direct)) keys.push(direct)
      Object.values(node).forEach(visit)
    }
  }
  visit(value)
  return [...new Set(keys)]
}

function extractMcpUsersFromAny(value) {
  const users = []
  const visit = (node) => {
    if (!node) return
    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }
    if (typeof node !== 'object') return
    const key = node.user_key || node.userKey || node.key || node.id
    if (typeof key === 'string' && isLikelyUserKey(key)) {
      users.push({
        key,
        name: String(node.name || node.name_cn || node.cn_name || node.username || ''),
        email: String(node.email || '')
      })
    }
    Object.values(node).forEach(visit)
  }
  visit(value)
  const seen = new Set()
  return users.filter((user) => {
    if (seen.has(user.key)) return false
    seen.add(user.key)
    return true
  })
}

function roleMembersFromStory(story, roleKeys) {
  const roles = story?.work_item_attribute?.role_members
  if (!Array.isArray(roles)) return []
  const wanted = new Set(roleKeys.map((x) => String(x).toLowerCase()))
  const members = []
  for (const role of roles) {
    const roleKey = String(role?.key || '').toLowerCase()
    const roleName = String(role?.name || '').toLowerCase()
    if (!wanted.has(roleKey) && ![...wanted].some((key) => roleName.includes(key))) continue
    members.push(
      ...extractMcpUsersFromAny(role?.members || []).map((member) => ({
        ...member,
        roleKey: String(role?.key || ''),
        roleName: String(role?.name || '')
      }))
    )
  }
  return members
}

function storyContainsUser(story, userKey) {
  if (!userKey) return false
  return extractMcpUsersFromAny(story).some((user) => user.key === userKey)
}

function normalizeCnName(value) {
  return String(value || '').replace(/\s+/g, '').trim().toLowerCase()
}

function storyContainsPersonName(story, name) {
  const normalized = normalizeCnName(name)
  if (!normalized) return false
  const text = JSON.stringify(story || {})
  return normalizeCnName(text).includes(normalized)
}

function storyMatchesTester(story, reporter, tester) {
  if (reporter && storyContainsUser(story, reporter)) return true
  if (tester && storyContainsPersonName(story, tester)) return true
  return false
}

function storyAutoNumber(story) {
  const fields = Array.isArray(story?.work_item_fields) ? story.work_item_fields : []
  const field = fields.find((item) => item?.key === 'auto_number' || item?.name === '自增数字')
  return String(field?.value || '').trim()
}

function storyIdFromBrief(story) {
  return String(
    story?.work_item_attribute?.work_item_id ||
      story?.work_item_id ||
      story?.id ||
      ''
  ).trim()
}

function storyNameFromBrief(story) {
  return String(story?.work_item_attribute?.work_item_name || story?.work_item_name || story?.name || '').trim()
}

function mcpSearchRowsFromAny(value) {
  const parsed = typeof value === 'string' ? parseJsonFromOutput(value) : value
  const rows = []
  const data = parsed?.data && typeof parsed.data === 'object' ? parsed.data : {}
  for (const groupRows of Object.values(data)) {
    if (Array.isArray(groupRows)) rows.push(...groupRows)
  }
  if (Array.isArray(parsed?.list)) rows.push(...parsed.list)
  return rows
}

function mcpSearchRowField(row, keysOrNames) {
  const wanted = new Set(keysOrNames.map((x) => String(x).toLowerCase()))
  const fields = Array.isArray(row?.moql_field_list) ? row.moql_field_list : []
  for (const field of fields) {
    const key = String(field?.key || '').toLowerCase()
    const name = String(field?.name || '').toLowerCase()
    if (!wanted.has(key) && !wanted.has(name)) continue
    const value = field?.value || {}
    return String(
      value.long_value ??
        value.string_value ??
        value.int_value ??
        value.double_value ??
        value.bool_value ??
        ''
    ).trim()
  }
  return ''
}

function mcpSearchRowToStory(row) {
  const id = mcpSearchRowField(row, ['work_item_id', '工作项id', 'id'])
  const name = mcpSearchRowField(row, ['name', '名称', 'work_item_name'])
  if (!id && !name) return null
  return {
    work_item_id: id,
    work_item_name: name,
    work_item_attribute: {
      work_item_id: id,
      work_item_name: name
    }
  }
}

function selectOwnerFromStory(story, input) {
  const layer = inferDefectLayer(input)
  const rolePriority =
    layer === 'fe'
      ? ['FE', '前端']
      : layer === 'mobile'
        ? ['role_397ce2', 'iOS', 'Android', 'Harmony', '移动端']
        : layer === 'server'
          ? ['Server', '服务端']
          : ['Server', '服务端', 'FE', '前端', 'role_397ce2', '移动端']
  const byLayer = roleMembersFromStory(story, rolePriority)
  if (byLayer.length) return { owner: byLayer[0].key, ownerName: byLayer[0].name, layer, roleMatched: byLayer[0].roleName || byLayer[0].roleKey || rolePriority[0] }
  const fallback = roleMembersFromStory(story, ['tech_owner', '技术TL', 'PM', '项目PM'])
  if (fallback.length) return { owner: fallback[0].key, ownerName: fallback[0].name, layer, roleMatched: fallback[0].roleName || fallback[0].roleKey || 'fallback' }
  return { owner: '', ownerName: '', layer, roleMatched: '' }
}

function ownerInfoFromMcpUser(user, layer, roleMatched) {
  if (!user?.key) return null
  return {
    owner: user.key,
    ownerName: user.name || user.email || user.key,
    layer,
    roleMatched
  }
}

function ownerFromStoryBranchAuthor(story, branch, layer, roleMatched = '分支作者') {
  const author = branchAuthorKeyword(branch)
  if (!author) return null
  const users = extractMcpUsersFromAny(story)
  const matched = users.find((user) => {
    const email = String(user.email || '').toLowerCase()
    const name = String(user.name || '').toLowerCase()
    const key = String(user.key || '').toLowerCase()
    return email.includes(author) || name.includes(author) || key.includes(author)
  })
  return matched ? ownerInfoFromMcpUser(matched, layer, roleMatched) : null
}

function firstStoryRoleOwner(story, roleKeys, layer, roleMatched) {
  const members = roleMembersFromStory(story, roleKeys)
  return members.length ? ownerInfoFromMcpUser(members[0], layer, members[0].roleName || members[0].roleKey || roleMatched) : null
}

function storyDeveloperOwners(story, { backendBranch = '', frontendBranch = '' } = {}) {
  const frontend =
    firstStoryRoleOwner(story, ['FE', '前端'], 'fe', '前端开发') ||
    ownerFromStoryBranchAuthor(story, frontendBranch, 'fe', '前端分支作者')
  const mobile =
    firstStoryRoleOwner(story, ['role_397ce2', 'iOS', 'Android', 'Harmony', '移动端'], 'mobile', '移动端开发') ||
    ownerFromStoryBranchAuthor(story, frontendBranch, 'mobile', '移动端分支作者') ||
    (frontend ? { ...frontend, layer: 'mobile', roleMatched: frontend.roleMatched || '前端开发' } : null)
  const backend =
    firstStoryRoleOwner(story, ['Server', '服务端'], 'server', '服务端开发') ||
    ownerFromStoryBranchAuthor(story, backendBranch, 'server', '后端分支作者')
  return { frontend, mobile, backend }
}

async function resolveCodePathInWorkspace(codePath) {
  const raw = String(codePath || '').trim()
  if (!raw) return null
  const candidates = []
  if (path.isAbsolute(raw)) candidates.push(raw)
  candidates.push(path.resolve(WORKSPACE_ROOT, raw))
  const parts = raw.split(/[\\/]/).filter(Boolean)
  for (let i = 1; i < Math.min(parts.length, 5); i++) {
    candidates.push(path.resolve(WORKSPACE_ROOT, parts.slice(i).join(path.sep)))
  }
  for (const full of candidates) {
    if (existsSync(full)) return full
  }
  try {
    const entries = await readdir(WORKSPACE_ROOT, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name === '.git') continue
      const nested = path.resolve(WORKSPACE_ROOT, entry.name, raw)
      if (existsSync(nested)) return nested
    }
  } catch {
    /* ignore unresolved nested workspace paths */
  }
  const normalizedRaw = raw.replace(/\\/g, '/')
  const partsForTail = normalizedRaw.split('/').filter(Boolean)
  const fileName = partsForTail.at(-1) || ''
  if (fileName && /\.[A-Za-z0-9]+$/.test(fileName)) {
    try {
      const { stdout } = await execFileAsync(
        'rg',
        ['--files', WORKSPACE_ROOT, '-g', '!**/node_modules/**', '-g', '!**/.git/**', '-g', '!**/dist/**', '-g', '!**/build/**'],
        { timeout: 12000, maxBuffer: 2 * 1024 * 1024 }
      )
      const suffixes = []
      for (let len = partsForTail.length; len >= 1; len -= 1) {
        suffixes.push(partsForTail.slice(-len).join('/').toLowerCase())
      }
      const files = stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .filter((file) => path.basename(file).toLowerCase() === fileName.toLowerCase())
      const matched = files.find((file) => {
        const normalizedFile = file.replace(/\\/g, '/').toLowerCase()
        return suffixes.some((suffix) => normalizedFile.endsWith(`/${suffix}`) || normalizedFile === suffix)
      })
      if (matched) return matched
    } catch {
      /* ignore unresolved short paths */
    }
  }
  return null
}

function findGitRootForFile(file) {
  let dir = path.dirname(file)
  for (let i = 0; i < 12; i++) {
    if (existsSync(path.join(dir, '.git'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir || !parent.startsWith(WORKSPACE_ROOT)) break
    dir = parent
  }
  return ''
}

async function recentCodeAuthors(codePath) {
  const file = (await resolveCodePathInWorkspace(codePath)) || (await findCodeFileInWorkspace(codePath))
  if (!file) return []
  const gitRoot = findGitRootForFile(file)
  if (!gitRoot) return []
  const rel = path.relative(gitRoot, file)
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', gitRoot, 'log', '--follow', '--format=%an <%ae>', '-n', '30', '--', rel],
      { timeout: 15000, maxBuffer: 1024 * 1024 }
    )
    const rows = stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const m = line.match(/^(.*?)\s*<([^>]+)>$/)
        return {
          name: String(m?.[1] || line).trim(),
          email: String(m?.[2] || '').trim().toLowerCase()
        }
      })
    const seen = new Set()
    return rows.filter((row) => {
      const key = row.email || row.name
      if (!key || seen.has(key)) return false
      seen.add(key)
      return true
    })
  } catch {
    return []
  }
}

function selectOwnerFromAuthors(roleUsers, authors) {
  if (!roleUsers.length || !authors.length) return null
  for (const author of authors) {
    const byEmail = roleUsers.find((user) => user.email && user.email.toLowerCase() === author.email)
    if (byEmail) return { user: byEmail, author }
    const byName = roleUsers.find((user) => user.name && (author.name.includes(user.name) || user.name.includes(author.name)))
    if (byName) return { user: byName, author }
  }
  return null
}

function selectDirectOwnerFromAuthors(authors) {
  if (!authors.length) return null
  const author = authors.find((item) => item.email || item.name) || null
  if (!author) return null
  return {
    owner: author.email || author.name,
    ownerName: author.name || author.email,
    codeAuthor: author.name,
    codeAuthorEmail: author.email,
    ownerSource: author.email ? 'git-author-email' : 'git-author-name'
  }
}

async function selectOwnerFromStoryAndCode(story, input) {
  const base = selectOwnerFromStory(story, input)
  const layer = base.layer || inferDefectLayer(input)
  const rolePriority =
    layer === 'fe'
      ? ['FE', '前端']
      : layer === 'mobile'
        ? ['role_397ce2', 'iOS', 'Android', 'Harmony', '移动端']
        : layer === 'server'
          ? ['Server', '服务端']
          : ['Server', '服务端', 'FE', '前端', 'role_397ce2', '移动端']
  const roleUsers = roleMembersFromStory(story, rolePriority)
  const authors = await recentCodeAuthors(input.codePath)
  const matched = selectOwnerFromAuthors(roleUsers, authors)
  if (matched) {
    return {
      owner: matched.user.key,
      ownerName: matched.user.name,
      layer,
      roleMatched: matched.user.roleName || matched.user.roleKey || rolePriority[0],
      codeAuthor: matched.author.name,
      codeAuthorEmail: matched.author.email
    }
  }
  const directAuthor = selectDirectOwnerFromAuthors(authors)
  if (!base.owner && directAuthor?.owner) {
    return {
      ...base,
      ...directAuthor,
      layer,
      roleMatched: 'git-author'
    }
  }
  const branchOwner =
    layer === 'fe'
      ? ownerFromStoryBranchAuthor(story, input.frontendBranch, layer, '前端分支作者')
      : layer === 'mobile'
        ? ownerFromStoryBranchAuthor(story, input.frontendBranch, layer, '移动端分支作者')
        : layer === 'server'
          ? ownerFromStoryBranchAuthor(story, input.backendBranch, layer, '后端分支作者')
          : null
  if (branchOwner?.owner) {
    return { ...branchOwner, codeAuthor: authors[0]?.name || '', codeAuthorEmail: authors[0]?.email || '' }
  }
  return { ...base, codeAuthor: authors[0]?.name || '', codeAuthorEmail: authors[0]?.email || '' }
}

function mcpFieldValueForCreate(value) {
  if (Array.isArray(value) || (value && typeof value === 'object')) return JSON.stringify(value)
  return String(value ?? '')
}

function buildFeishuDefectCreateFields(input, reporter, ownerKeys, watcherKeys) {
  return buildFeishuDefectFields(input, reporter, ownerKeys, watcherKeys)
    .filter((field) => field.field_key !== 'issue_reporter')
    .map((field) => {
      if (field.field_key === 'role_owners') {
        return { field_key: field.field_key, field_value: [{ role: 'operator', owners: ownerKeys }] }
      }
      if (field.field_key === 'watchers') {
        return { field_key: field.field_key, field_value: watcherKeys }
      }
      return field
    })
    .map((field) => ({ ...field, field_value: mcpFieldValueForCreate(field.field_value) }))
}

async function fetchMcpCurrentUser(config, tools) {
  const tool = findMcpTool(
    tools,
    ['getCurrentFeishuProjectUser', 'get_current_feishu_project_user', 'user_me', 'getCurrentUser'],
    /current.*user|当前.*用户|报告人|user.*me/i
  )
  if (tool) {
    const result = await callFeishuProjectTool(config, tool.name, argsForMcpTool(tool, { project_key: FEISHU_PROJECT_KEY }))
    const parsed = parseMcpToolResult(result)
    const key = extractUserKey(parsed) || extractUserKeysFromAny(parsed)[0] || ''
    if (key) return key
    const textKey = extractUserKeysFromAny(mcpContentToText(result))[0] || ''
    if (textKey) return textKey
  }

  const searchTool = findMcpTool(
    tools,
    ['search_user_info', 'searchUser', 'searchUsers', 'user_search', 'search_feishu_project_user'],
    /user.*search|search.*user|人员.*搜索|搜索.*人员|用户.*搜索|搜索.*用户/i
  )
  if (!searchTool) return ''
  const result = await callFeishuProjectTool(
    config,
    searchTool.name,
    argsForMcpTool(searchTool, { project_key: FEISHU_PROJECT_KEY, user_keys: ['current_login_user()'] })
  )
  return extractUserKeysFromAny(parseMcpToolResult(result))[0] || ''
}

async function resolveMcpUsers(config, tools, users, label) {
  const parts = normalizeUserList(users)
  if (!parts.length) return []
  const direct = []
  const names = []
  for (const part of parts) {
    if (isLikelyUserKey(part)) direct.push(part)
    else names.push(part)
  }
  if (!names.length) return direct
  const tool = findMcpTool(
    tools,
    ['searchUser', 'searchUsers', 'user_search', 'search_feishu_project_user'],
    /user.*search|search.*user|人员.*搜索|搜索.*人员|用户.*搜索|搜索.*用户/i
  )
  if (!tool) {
    throw new Error(`${label}包含姓名但当前 Feishu Project MCP 未暴露人员搜索工具，请填写 user_key：${names.join('、')}`)
  }

  const attempts = [
    { project_key: FEISHU_PROJECT_KEY, user_keys: names },
    { project_key: FEISHU_PROJECT_KEY, userKeys: names },
    { project_key: FEISHU_PROJECT_KEY, users: names },
    { project_key: FEISHU_PROJECT_KEY, keywords: names },
    { project_key: FEISHU_PROJECT_KEY, query: names.join(',') }
  ]
  let lastError = null
  for (const args of attempts) {
    try {
      const result = await callFeishuProjectTool(config, tool.name, argsForMcpTool(tool, args))
      const keys = extractUserKeysFromAny(parseMcpToolResult(result))
      const merged = [...direct, ...keys]
      if (merged.length >= parts.length) return [...new Set(merged)]
      lastError = new Error(`${label}解析结果不足`)
    } catch (e) {
      lastError = e
    }
  }
  throw new Error(`${label}解析失败：${parts.join('、')}。${lastError instanceof Error ? lastError.message : '请填写准确姓名或 user_key。'}`)
}

async function fetchMcpStoryByName(config, tools, keyword) {
  const tool = findMcpTool(tools, ['get_workitem_brief'], /workitem.*brief|工作项.*概况|按ID\/名称查询/i)
  if (!tool || !keyword) return null
  try {
    const result = await callFeishuProjectTool(
      config,
      tool.name,
      argsForMcpTool(tool, {
        project_key: FEISHU_PROJECT_KEY,
        name: keyword,
        fields: ['_all'],
        page_size: 120
      })
    )
    const story = parseMcpToolResult(result)
    return storyIdFromBrief(story) ? story : null
  } catch {
    return null
  }
}

async function fetchMcpStoryById(config, tools, storyId) {
  const tool = findMcpTool(tools, ['get_workitem_brief'], /workitem.*brief|工作项.*概况|按ID\/名称查询/i)
  if (!tool || !storyId) return null
  try {
    const result = await callFeishuProjectTool(
      config,
      tool.name,
      argsForMcpTool(tool, {
        project_key: FEISHU_PROJECT_KEY,
        work_item_id: storyId,
        fields: ['_all'],
        page_size: 120
      })
    )
    const story = parseMcpToolResult(result)
    return storyIdFromBrief(story) ? story : null
  } catch {
    return null
  }
}

function mqlQuote(value) {
  return String(value || '').replace(/'/g, "''")
}

function scoreStoryNameMatch(name, input, keyword) {
  const haystack = String(name || '').toLowerCase()
  const sources = [
    keyword,
    normalizeDefectSearchTitle(input.testcaseName),
    normalizeDefectSearchTitle(input.reportName),
    normalizeDefectSearchTitle(input.source)
  ].filter(Boolean)
  let score = 0
  for (const source of sources) {
    const normalized = source.toLowerCase()
    if (normalized && haystack.includes(normalized)) score += normalized.length + 20
    const tokens = normalized.match(/[\u4e00-\u9fffA-Za-z0-9]{2,}/g) || []
    for (const token of tokens) {
      if (/^testcase$/i.test(token) || /^\d{3,8}$/.test(token)) continue
      if (haystack.includes(token.toLowerCase())) score += token.length
    }
  }
  return score
}

async function fetchMcpStoryByMqlKeyword(config, tools, keyword, input) {
  const tool = findMcpTool(tools, ['search_by_mql'], /search.*mql|mql|数据.*查询/i)
  if (!tool || !keyword) return null
  const compactKeyword = String(keyword || '').replace(/\s+/g, '').trim()
  const candidates = [
    compactKeyword,
    ...defectTitleKeywordVariants(keyword),
    ...(compactKeyword.length > 8 ? [compactKeyword.slice(0, 8)] : []),
    ...(compactKeyword.includes('支付宝安心生活') ? ['支付宝安心生活'] : []),
    ...(compactKeyword.includes('支付宝') ? ['支付宝'] : [])
  ]
    .filter(Boolean)
    .filter((item) => item.length >= 4 && !/^(配置|优化|需求|测试用例|模板)$/.test(item))
  for (const item of [...new Set(candidates)]) {
    const mql = `SELECT \`工作项id\`, \`名称\` FROM \`${FEISHU_PROJECT_KEY}\`.\`story\` WHERE \`名称\` like '%${mqlQuote(item)}%' LIMIT 20`
    try {
      const result = await callFeishuProjectTool(
        config,
        tool.name,
        argsForMcpTool(tool, { project_key: FEISHU_PROJECT_KEY, mql })
      )
      const rows = mcpSearchRowsFromAny(parseMcpToolResult(result))
      const stories = rows.map(mcpSearchRowToStory).filter(Boolean)
      if (!stories.length) continue
      stories.sort((a, b) => scoreStoryNameMatch(storyNameFromBrief(b), input, keyword) - scoreStoryNameMatch(storyNameFromBrief(a), input, keyword))
      const selected = stories[0]
      const id = storyIdFromBrief(selected)
      return id ? (await fetchMcpStoryById(config, tools, id)) || selected : selected
    } catch {
      // Try the next keyword.
    }
  }
  return null
}

async function fetchMcpStoriesByMqlKeyword(config, tools, keyword, input) {
  const tool = findMcpTool(tools, ['search_by_mql'], /search.*mql|mql|数据.*查询/i)
  if (!tool || !keyword) return []
  const compactKeyword = String(keyword || '').replace(/\s+/g, '').trim()
  const candidates = [
    compactKeyword,
    ...defectTitleKeywordVariants(keyword),
    ...(compactKeyword.length > 8 ? [compactKeyword.slice(0, 8)] : []),
    ...(compactKeyword.includes('支付宝安心生活') ? ['支付宝安心生活'] : []),
    ...(compactKeyword.includes('支付宝') ? ['支付宝'] : [])
  ]
    .filter(Boolean)
    .filter((item) => item.length >= 4 && !/^(配置|优化|需求|测试用例|模板)$/.test(item))
  const found = []
  const seen = new Set()
  for (const item of [...new Set(candidates)]) {
    const mql = `SELECT \`工作项id\`, \`名称\` FROM \`${FEISHU_PROJECT_KEY}\`.\`story\` WHERE \`名称\` like '%${mqlQuote(item)}%' LIMIT 20`
    try {
      const result = await callFeishuProjectTool(
        config,
        tool.name,
        argsForMcpTool(tool, { project_key: FEISHU_PROJECT_KEY, mql })
      )
      const rows = mcpSearchRowsFromAny(parseMcpToolResult(result))
      const stories = rows.map(mcpSearchRowToStory).filter(Boolean)
      stories.sort((a, b) => scoreStoryNameMatch(storyNameFromBrief(b), input, keyword) - scoreStoryNameMatch(storyNameFromBrief(a), input, keyword))
      for (const story of stories) {
        const id = storyIdFromBrief(story)
        if (!id || seen.has(id)) continue
        seen.add(id)
        found.push((await fetchMcpStoryById(config, tools, id)) || story)
      }
    } catch {
      // Try the next keyword.
    }
  }
  return found
}

async function findReportDefectStory(config, tools, input, reporter) {
  if (input.storyId) {
    const story = await fetchMcpStoryById(config, tools, input.storyId)
    if (story) return { story, keyword: input.storyId, matchedBy: 'provided-story-id' }
  }
  const storyKeywords = deriveReportDefectStoryKeywords(input)
  let fallbackByName = null
  for (const keyword of storyKeywords) {
    const story = await fetchMcpStoryByName(config, tools, keyword)
    if (!story) continue
    if ((reporter || input.tester) && !storyMatchesTester(story, reporter, input.tester)) {
      fallbackByName ||= { story, keyword, matchedBy: 'testcase-name' }
      continue
    }
    return { story, keyword, matchedBy: 'testcase-name-and-tester' }
  }
  for (const keyword of storyKeywords) {
    const stories = await fetchMcpStoriesByMqlKeyword(config, tools, keyword, input)
    for (const story of stories) {
      if (!story) continue
      if ((reporter || input.tester) && !storyMatchesTester(story, reporter, input.tester)) {
        fallbackByName ||= { story, keyword, matchedBy: 'testcase-name-mql' }
        continue
      }
      return { story, keyword, matchedBy: 'testcase-name-mql-and-tester' }
    }
  }
  if (fallbackByName) return fallbackByName
  return { story: null, keyword: '', matchedBy: '' }
}

async function autoFillReportDefectViaMcp(input) {
  const config = resolveFeishuProjectMcpConfig()
  if (!config.configured) return { input, matchedStory: null }
  await createFeishuMcpSession(config)
  const toolsResult = await callFeishuProjectMcp(config, 'tools/list', {})
  const tools = extractMcpToolList(toolsResult)
  if (!tools.length) return { input, matchedStory: null }
  const reporter = await fetchMcpCurrentUser(config, tools).catch(() => '')
  const { story, keyword, matchedBy } = await findReportDefectStory(config, tools, input, reporter)
  if (!story) {
    const directOwner = input.owner ? null : selectDirectOwnerFromAuthors(await recentCodeAuthors(input.codePath))
    if (!directOwner?.owner) return { input, matchedStory: null, reporter }
    return {
      input: {
        ...input,
        owner: directOwner.owner,
        autoFill: {
          ...(input.autoFill || {}),
          owner: directOwner.owner,
          ownerName: directOwner.ownerName,
          roleMatched: directOwner.ownerSource || 'git-author',
          codeAuthor: directOwner.codeAuthor,
          codeAuthorEmail: directOwner.codeAuthorEmail,
          reporter
        }
      },
      matchedStory: null,
      reporter
    }
  }
  const storyId = storyIdFromBrief(story)
  const owner = await selectOwnerFromStoryAndCode(story, input)
  const auto = { ...input }
  if (!auto.storyId && storyId) auto.storyId = storyId
  if (!auto.owner && owner.owner) auto.owner = owner.owner
  auto.watchers = []
  auto.autoFill = {
    ...(auto.autoFill || {}),
    storyId,
    storyName: storyNameFromBrief(story),
    storyAutoNumber: storyAutoNumber(story),
    storyMatchedBy: matchedBy,
    storyKeyword: keyword,
    owner: owner.owner,
    ownerName: owner.ownerName,
    layer: owner.layer,
    roleMatched: owner.roleMatched,
    codeAuthor: owner.codeAuthor,
    codeAuthorEmail: owner.codeAuthorEmail,
    reporter
  }
  return {
    input: auto,
    matchedStory: story,
    reporter,
    tools
  }
}

function buildFeishuDefectFields(input, reporter, ownerKeys, watcherKeys) {
  const preset = loadFeishuDefectPresetConfig()
  return [
    { field_key: 'template', field_value: '77010' },
    { field_key: 'issue_stage', field_value: 'stage_test' },
    { field_key: 'field_367e34', field_value: '1jr232s9v' },
    { field_key: 'field_9c4631', field_value: '7pruc_nim' },
    ...(preset.field_b7e736?.value ? [{ field_key: 'field_b7e736', field_value: String(preset.field_b7e736.value) }] : []),
    ...(preset.field_4dba13?.value ? [{ field_key: 'field_4dba13', field_value: String(preset.field_4dba13.value) }] : []),
    ...(reporter ? [{ field_key: 'issue_reporter', field_value: JSON.stringify([reporter]) }] : []),
    { field_key: 'name', field_value: input.title },
    { field_key: 'description', field_value: input.description },
    { field_key: 'severity', field_value: input.severity },
    {
      field_key: 'role_owners',
      field_value: JSON.stringify([{ role: 'operator', owners: ownerKeys }])
    },
    { field_key: '_field_linked_story', field_value: input.storyId },
    ...(watcherKeys.length ? [{ field_key: 'watchers', field_value: JSON.stringify(watcherKeys) }] : [])
  ]
}

function buildFeishuDefectCreateArgs(input, reporter, ownerKeys, watcherKeys) {
  return {
    project_key: FEISHU_PROJECT_KEY,
    work_item_type: FEISHU_WORK_ITEM_TYPE,
    fields: buildFeishuDefectCreateFields(input, reporter, ownerKeys, watcherKeys)
  }
}

function argsForMcpTool(tool, args) {
  const props = tool?.inputSchema?.properties
  if (!props || typeof props !== 'object') return args
  const result = {}
  for (const key of Object.keys(props)) {
    if (Object.prototype.hasOwnProperty.call(args, key)) result[key] = args[key]
  }
  const required = Array.isArray(tool?.inputSchema?.required) ? tool.inputSchema.required : []
  for (const key of required) {
    if (Object.prototype.hasOwnProperty.call(args, key) && !Object.prototype.hasOwnProperty.call(result, key)) {
      result[key] = args[key]
    }
  }
  return Object.keys(result).length ? result : args
}

async function createReportFeishuDefectViaMcp(input, matchedRule) {
  const config = resolveFeishuProjectMcpConfig()
  if (!config.configured) return null
  await createFeishuMcpSession(config)
  const toolsResult = await callFeishuProjectMcp(config, 'tools/list', {})
  const tools = extractMcpToolList(toolsResult)
  if (!tools.length) throw new Error('Feishu Project MCP 已配置，但未返回可用工具列表')
  const createTool = findMcpTool(
    tools,
    [
      'createFeishuDefect',
      'create_feishu_defect',
      'create_workitem',
      'workitem_create',
      'work_item_create',
      'createWorkItem',
      'create_work_item'
    ],
    /^(?!create_fixed_view)(?=.*create|.*创建)(?=.*defect|.*issue|.*work.*item|.*缺陷|.*工作项)/i
  )
  if (!createTool) {
    throw new Error(`Feishu Project MCP 未暴露缺陷创建工具。当前工具：${tools.map((tool) => tool.name).join('、')}`)
  }

  const reporter = await fetchMcpCurrentUser(config, tools)
  const ownerKeys = await resolveMcpUsers(config, tools, [input.owner], '经办人')
  const watcherKeys = []
  if (!ownerKeys.length) throw new Error('经办人不能为空')
  await Promise.all([
    callFeishuProjectTool(
      config,
      findMcpTool(tools, ['list_workitem_field_config'], /field.*config|字段.*配置/i)?.name || 'list_workitem_field_config',
      {
        project_key: FEISHU_PROJECT_KEY,
        work_item_type: FEISHU_WORK_ITEM_TYPE,
        page_num: 1,
        field_keys: ['template', 'issue_stage', 'field_367e34', 'field_9c4631', 'field_b7e736', 'field_4dba13', 'name', 'description', 'severity', 'role_owners', 'watchers', '_field_linked_story']
      }
    ).catch(() => null),
    callFeishuProjectTool(
      config,
      findMcpTool(tools, ['list_workitem_role_config'], /role.*config|角色.*配置/i)?.name || 'list_workitem_role_config',
      {
        project_key: FEISHU_PROJECT_KEY,
        work_item_type: FEISHU_WORK_ITEM_TYPE,
        page_num: 1
      }
    ).catch(() => null)
  ])
  const args = argsForMcpTool(createTool, buildFeishuDefectCreateArgs(input, reporter, ownerKeys, watcherKeys))
  const result = await callFeishuProjectTool(config, createTool.name, args)
  const payload = parseMcpToolResult(result)
  const workItemId = extractWorkItemId(payload)
  return {
    ok: true,
    provider: 'feishu-project-mcp',
    workItemId,
    url: feishuWorkItemUrl(workItemId),
    title: input.title,
    owner: input.owner,
    ownerKeys,
    reporter,
    storyId: input.storyId,
    severity: input.severity,
    watchers: input.watchers,
    watcherKeys,
    matchedRule,
    payload
  }
}

async function createReportFeishuDefect(input, matchedRule) {
  try {
    const mcpCreated = await createReportFeishuDefectViaMcp(input, matchedRule)
    if (mcpCreated) return mcpCreated
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (!/Not Ipd Project|can't use this tool|is not IPD/i.test(msg)) throw e
    console.warn('[agent-analysis-ui] Feishu Project MCP create_workitem 不适用于当前空间，回退到 meegle:', msg)
  }

  const meegle = await resolveMeegleCommand()
  if (!meegle) {
    throw new Error(
      '未检测到 meegle CLI。当前 Feishu Project MCP 的 create_workitem 不适用于 test-lefit 非 IPD 空间；请安装 @lark-project/meegle，后端会用 FEISHU_PROJECT_MCP_TOKEN 注入登录态。'
    )
  }
  await ensureMeegleReady(meegle)
  const reporter = await fetchMeegleCurrentUser(meegle)
  const ownerKeys = await resolveMeegleUsers(meegle, [input.owner], '经办人')
  const watcherKeys = []
  if (!ownerKeys.length) throw new Error('经办人不能为空')

  const fields = buildFeishuDefectFields(input, reporter, ownerKeys, watcherKeys)
  const output = await runMeegle(
    meegle,
    [
      'workitem',
      'create',
      '--project-key',
      FEISHU_PROJECT_KEY,
      '--work-item-type',
      FEISHU_WORK_ITEM_TYPE,
      '--fields',
      JSON.stringify(fields),
      '--format',
      'json'
    ],
    { timeoutMs: 120000, env: meegleEnvWithMcpToken() }
  )
  const payload = parseJsonFromOutput(output)
  const workItemId = extractWorkItemId(payload)
  return {
    ok: true,
    provider: 'meegle',
    workItemId,
    url: feishuWorkItemUrl(workItemId),
    title: input.title,
    owner: input.owner,
    ownerKeys,
    reporter,
    storyId: input.storyId,
    severity: input.severity,
    watchers: input.watchers,
    watcherKeys,
    matchedRule,
    payload
  }
}

function resolveAgileCookie() {
  const fromEnv = String(process.env.AGILE_COOKIE || process.env.AGILE_CASE_COOKIE || '').trim()
  if (fromEnv) return fromEnv
  if (!existsSync(AGILE_CASE_UPLOAD_SCRIPT)) return ''

  try {
    const script = readFileSync(AGILE_CASE_UPLOAD_SCRIPT, 'utf8')
    const match = script.match(/BUILTIN_AGILE_COOKIE\s*=\s*(['"])([\s\S]*?)\1/)
    const cookie = String(match?.[2] || '').trim()
    if (cookie && cookie !== 'REPLACE_WITH_AGILE_COOKIE') return cookie
  } catch {
    // 读取内置上传脚本失败时，交由调用方返回明确错误。
  }
  return ''
}

function resolveAgileRecordOwner() {
  return String(process.env.AGILE_RECORD_OWNER || process.env.AGILE_OWNER || DEFAULT_AGILE_RECORD_OWNER).trim()
}

function agileTaskTimeRange() {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 7)
  end.setHours(23, 59, 59, 999)
  return {
    expectStartTime: start.getTime(),
    expectEndTime: end.getTime()
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function withTimeout(promise, timeoutMs, message = 'operation timed out') {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), Math.max(1, Number(timeoutMs) || 1))
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

async function requestAgileJson(apiPath, options = {}) {
  const cookie = resolveAgileCookie()
  if (!cookie) throw new Error('缺少 Agile Cookie，无法创建测试任务')

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 60000)
  try {
    const headers = {
      Accept: 'application/json',
      Cookie: cookie,
      ...(options.headers || {})
    }
    let body
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(options.body)
    }
    const resp = await fetch(`${AGILE_BASE_URL}${apiPath}`, {
      method: options.method || 'GET',
      headers,
      body,
      signal: controller.signal
    })
    const text = await resp.text()
    const payload = parseJsonFromOutput(text)
    if (!resp.ok) {
      throw new Error(payload?.msg || payload?.error || `Agile 请求失败 (${resp.status})`)
    }
    return payload
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error('Agile 请求超时')
    throw e
  } finally {
    clearTimeout(timeout)
  }
}

async function findAgileTestTaskByTitle(caseId, title) {
  const params = new URLSearchParams({ caseId: String(caseId) })
  const payload = await requestAgileJson(`/api/record/list?${params.toString()}`)
  const records = Array.isArray(payload?.data) ? payload.data : []
  const matched = records
    .filter((item) => item && String(item.title || '') === title && item.id !== undefined && item.id !== null)
    .sort((a, b) => Number(b.id || 0) - Number(a.id || 0))[0]
  if (!matched) return null
  return {
    title: String(matched.title || title),
    recordId: String(matched.id),
    caseId: String(caseId)
  }
}

async function createAgileTestTask(caseId, title, creator) {
  const { expectStartTime, expectEndTime } = agileTaskTimeRange()
  const payload = await requestAgileJson('/api/record/create', {
    method: 'POST',
    body: {
      title,
      owner: resolveAgileRecordOwner(),
      description: '',
      chooseContent: JSON.stringify({ priority: ['0'], resource: [] }),
      caseId: Number.isFinite(Number(caseId)) ? Number(caseId) : String(caseId),
      creator: creator || resolveAgileCaseCreator(),
      expectStartTime,
      expectEndTime
    }
  })
  if (payload?.code !== 200) {
    throw new Error(payload?.msg || `创建测试任务失败：${title}`)
  }

  await sleep(1500)
  const task = await findAgileTestTaskByTitle(caseId, title)
  if (!task && payload?.data === undefined) throw new Error(`创建测试任务后未查询到 recordId：${title}`)
  if (!task) {
    return {
      title,
      recordId: String(payload.data),
      caseId: String(caseId)
    }
  }
  return task
}

async function createAgileTestTasks(caseId, creator) {
  const tasks = []
  for (const title of AGILE_TEST_TASK_TITLES) {
    tasks.push(await createAgileTestTask(caseId, title, creator))
  }
  return tasks
}

async function uploadAgileCaseFilePath(full) {
  if (!existsSync(AGILE_CASE_UPLOAD_SCRIPT)) {
    throw new Error(`agile-case-upload 脚本不存在：${AGILE_CASE_UPLOAD_SCRIPT}`)
  }
  const st = await stat(full)
  if (!st.isFile()) throw new Error('请选择文件')
  if (st.size <= 0) throw new Error('文件为空')
  if (st.size > MAX_AGILE_UPLOAD_BYTES) {
    throw new Error(`文件超过 ${Math.round(MAX_AGILE_UPLOAD_BYTES / 1024 / 1024)}MB`)
  }

  try {
    const creator = resolveAgileCaseCreator()
    const args = [AGILE_CASE_UPLOAD_SCRIPT, full, '--json']
    if (creator) args.splice(2, 0, '--creator', creator)
    const { stdout } = await execFileAsync('python3', args, {
      timeout: 180000,
      maxBuffer: 2 * 1024 * 1024,
      env: {
        ...process.env,
        AGILE_BASE_URL
      }
    })
    const payload = parseJsonFromOutput(stdout)
    if (!payload?.ok) throw new Error(payload?.error || payload?.msg || 'Agile 上传失败')
    const caseId = String(payload.caseId || '')
    if (!caseId) throw new Error('Agile 上传成功但未返回 caseId')
    let testTasks = Array.isArray(payload.testTasks) ? payload.testTasks : []
    if (!testTasks.length) {
      try {
        testTasks = await createAgileTestTasks(caseId, creator)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        throw new Error(`Agile 上传成功（caseId ${caseId}），但创建 sit/uat/pro 测试任务失败：${msg}`)
      }
    }
    return {
      ok: true,
      caseId,
      caseUrl: agileCaseDetailUrl(caseId),
      filename: payload.filename || path.basename(full),
      size: Number(payload.size || st.size),
      uploadedAt: new Date().toISOString(),
      caseInfo: payload.caseInfo,
      testTasks,
      message: payload.message || '服务运行成功'
    }
  } catch (e) {
    const stderr = e?.stderr ? parseJsonFromOutput(e.stderr) : undefined
    const stdout = e?.stdout ? parseJsonFromOutput(e.stdout) : undefined
    const msg =
      stderr?.error ||
      stdout?.error ||
      stderr?.msg ||
      stdout?.msg ||
      (e instanceof Error ? e.message : String(e))
    throw new Error(msg)
  }
}

function resolveAgileCaseCreator() {
  const raw = String(process.env.AGILE_CREATOR || process.env.GIT_AUTHOR_EMAIL || '').trim()
  if (raw) return raw.includes('@') ? raw.replace(/@/g, '%40') : raw
  const user = String(process.env.USER || process.env.LOGNAME || '').trim()
  return user ? `${user}%40leoao.com` : ''
}

async function uploadAgileCaseFile(body) {
  const filename = safeAgileUploadFilename(body?.filename)
  const dataBase64 = String(body?.dataBase64 || '')
  if (!dataBase64) throw new Error('文件内容为空')
  const buf = Buffer.from(dataBase64, 'base64')
  if (!buf.length) throw new Error('文件内容为空')
  if (buf.length > MAX_AGILE_UPLOAD_BYTES) {
    throw new Error(`文件超过 ${Math.round(MAX_AGILE_UPLOAD_BYTES / 1024 / 1024)}MB`)
  }

  await mkdir(AGENT_UPLOAD_DIR, { recursive: true })
  const unique = `${Date.now()}-${randomBytes(4).toString('hex')}-${filename}`
  const tmp = path.join(AGENT_UPLOAD_DIR, unique)
  await writeFile(tmp, buf)
  try {
    return await uploadAgileCaseFilePath(tmp)
  } finally {
    try {
      await unlink(tmp)
    } catch {
      // 临时文件清理失败不影响上传结果。
    }
  }
}

async function uploadAgileCaseFileFromDir(body) {
  const { name, full } = resolveAgileCaseUploadPath(body?.name)
  if (!isAgileCaseUploadFile(name)) throw new Error('仅支持 xmind、md、html、Excel、Word、PDF 测试用例文件')
  return uploadAgileCaseFilePath(full)
}

/** 从项目根目录 `.env` 加载（不覆盖已在 shell 里 export 的变量） */
function loadDotEnv(rootDir) {
  const envPath = path.join(rootDir, '.env')
  if (!existsSync(envPath)) return
  const text = readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '')
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '').trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let val = line.slice(eq + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1)
    }
    if (process.env[key] === undefined) {
      process.env[key] = val.trim()
    }
  }
}

loadDotEnv(PROJECT_ROOT)

const PORT = Number(process.env.AGENT_UI_PORT || 8787)
const NETWORK_WATCH_API_BASE = String(process.env.NETWORK_WATCH_API_BASE || 'http://127.0.0.1:8791').replace(/\/$/, '')

const CURSOR_MODEL_ALIASES = {
  'composer-2': 'composer-2.5',
  'claude-4.6-sonnet': 'claude-sonnet-4-6'
}

/** Cursor SDK 的自动模型 id；界面「Auto」与此对齐 */
const CURSOR_AUTO_MODEL_ID = 'default'

const CURSOR_MODEL_OPTIONS = new Set([
  'gpt-5.5',
  'composer-2.5',
  'claude-sonnet-4-6',
  'claude-opus-4-7',
  'gpt-5.3-codex'
])

function normalizeCursorModelId(modelId) {
  const alias = (id) => CURSOR_MODEL_ALIASES[id] ?? id
  const requested = alias(String(modelId || '').trim())
  if (!requested || requested === 'auto') return CURSOR_AUTO_MODEL_ID
  if (requested === 'default') return CURSOR_AUTO_MODEL_ID
  if (CURSOR_MODEL_OPTIONS.has(requested)) return requested
  const envModel = alias(String(process.env.CURSOR_MODEL_ID || '').trim())
  if (!envModel || envModel === 'auto' || envModel === 'default') return CURSOR_AUTO_MODEL_ID
  if (CURSOR_MODEL_OPTIONS.has(envModel)) return envModel
  return CURSOR_AUTO_MODEL_ID
}

function resolveCursorRequestedModelId(modelId) {
  const raw = String(modelId || '').trim()
  return raw || 'auto'
}

function buildCursorModelMeta({ requestedModel, usedModel, fallbackFrom }) {
  return {
    requestedModel: requestedModel || 'auto',
    usedModel: usedModel || CURSOR_AUTO_MODEL_ID,
    ...(fallbackFrom ? { fallbackFrom } : {})
  }
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return
  const reason = signal.reason
  throw (reason instanceof Error ? reason : new Error(reason ? String(reason) : '任务已取消'))
}

function abortSignalPromise(signal) {
  return new Promise((_, reject) => {
    if (!signal) return
    const abort = () => {
      signal.removeEventListener('abort', abort)
      const reason = signal.reason
      reject(reason instanceof Error ? reason : new Error(reason ? String(reason) : '任务已取消'))
    }
    if (signal.aborted) {
      abort()
      return
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

async function cursorAgentPrompt(prompt, { cwd, modelId, apiKey = process.env.CURSOR_API_KEY, signal } = {}) {
  const { Agent } = await import('@cursor/sdk')
  if (!apiKey) throw new Error('缺少 CURSOR_API_KEY')

  const requestedModel = resolveCursorRequestedModelId(modelId)
  const primary = normalizeCursorModelId(requestedModel)
  const candidates =
    primary === CURSOR_AUTO_MODEL_ID ? [CURSOR_AUTO_MODEL_ID] : [primary, CURSOR_AUTO_MODEL_ID]

  let lastResult
  let usedModel = primary
  let fallbackFrom
  for (let i = 0; i < candidates.length; i++) {
    throwIfAborted(signal)
    const id = candidates[i]
    const promptPromise = Agent.prompt(prompt, {
      apiKey,
      model: { id },
      local: { cwd }
    })
    promptPromise.catch(() => {})
    const result = signal ? await Promise.race([promptPromise, abortSignalPromise(signal)]) : await promptPromise
    lastResult = result
    if (result?.status === 'finished') {
      usedModel = result?.model?.id || id
      if (i > 0) fallbackFrom = candidates[0]
      break
    }
    if (i < candidates.length - 1) {
      console.warn(
        `[agent-analysis-ui] Cursor 模型 ${id} 不可用，自动回退到 ${candidates[i + 1]}`
      )
    } else {
      usedModel = id
    }
  }

  const modelMeta = buildCursorModelMeta({ requestedModel, usedModel, fallbackFrom })
  throwIfCursorRunFailed(lastResult, modelMeta)
  return { result: lastResult, modelMeta }
}

const AGENT_PROVIDERS = new Set(['cursor', 'codex'])
const DEFAULT_AGENT_PROVIDER = 'codex'
const CODEX_PROVIDER_ENABLED = /^(1|true|yes)$/i.test(String(process.env.ENABLE_CODEX_PROVIDER || ''))

function normalizeAgentProvider(provider) {
  const requested = String(provider || process.env.AGENT_PROVIDER || '').trim().toLowerCase()
  if (requested === 'codex' && !CODEX_PROVIDER_ENABLED) return DEFAULT_AGENT_PROVIDER
  if (AGENT_PROVIDERS.has(requested)) return requested
  return DEFAULT_AGENT_PROVIDER
}

/** 应用列表目录：固定为名为 freenomwork 的目录；可用 WORKSPACE_ROOT 覆盖 */
function resolveFreenomworkRoot() {
  if (process.env.WORKSPACE_ROOT) {
    return path.resolve(process.env.WORKSPACE_ROOT)
  }
  const toolRoot = PROJECT_ROOT
  let dir = toolRoot
  for (let i = 0; i < 12; i++) {
    if (path.basename(dir) === 'freenomwork') return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return path.resolve(toolRoot, '..')
}

const WORKSPACE_ROOT = resolveFreenomworkRoot()

/** Obsidian 等知识库根目录：导出笔记直接写入此目录（单层 .md，无子目录） */
const OBSIDIAN_KB_DIR = path.resolve(
  process.env.OBSIDIAN_KB_DIR || '/Users/wangchengjun/Desktop/obsidian/知识库'
)
const OBSIDIAN_KB_ARCHIVE_DIR = path.resolve(
  process.env.OBSIDIAN_KB_ARCHIVE_DIR || path.join(OBSIDIAN_KB_DIR, '_归档重复')
)
const TESTCASE_AUTO_KB_DIR = path.resolve(
  process.env.TESTCASE_AUTO_KB_DIR || path.join(OBSIDIAN_KB_DIR, '测试经验', '测试用例生成沉淀')
)
const NETWORK_WATCH_KB_ENABLED = !/^(0|false|no)$/i.test(String(process.env.NETWORK_WATCH_KB_ENABLED || '1'))
const NETWORK_WATCH_KB_DIR = path.resolve(
  process.env.NETWORK_WATCH_KB_DIR || path.join(OBSIDIAN_KB_DIR, '测试经验', '实时主动监测沉淀')
)
const KNOWLEDGE_RAG_INDEX_PATH = path.resolve(
  process.env.KNOWLEDGE_RAG_INDEX_PATH || path.join(PROJECT_ROOT, 'tmp', 'knowledge-rag-index.json')
)
const knowledgeBase = createKnowledgeBaseService({
  kbDir: OBSIDIAN_KB_DIR,
  archiveDir: OBSIDIAN_KB_ARCHIVE_DIR,
  ragIndexPath: KNOWLEDGE_RAG_INDEX_PATH,
  gbrain: {
    enabled: process.env.GBRAIN_KB_ENABLED,
    priority: process.env.GBRAIN_KB_PRIORITY,
    mode: process.env.GBRAIN_KB_QUERY_MODE,
    command: process.env.GBRAIN_BIN,
    timeoutMs: process.env.GBRAIN_KB_TIMEOUT_MS,
    importTimeoutMs: process.env.GBRAIN_KB_IMPORT_TIMEOUT_MS,
    embedAfterImport: process.env.GBRAIN_KB_EMBED_AFTER_IMPORT,
    syncOnWrite: process.env.GBRAIN_KB_SYNC_ON_WRITE,
    noEmbed: process.env.GBRAIN_KB_IMPORT_NO_EMBED,
    extraArgs: process.env.GBRAIN_KB_QUERY_ARGS,
    importArgs: process.env.GBRAIN_KB_IMPORT_ARGS
  }
})

const OBSIDIAN_TESTCASE_DIR = path.resolve(
  process.env.OBSIDIAN_TESTCASE_DIR || '/Users/wangchengjun/Desktop/obsidian/测试用例'
)
const SERVICE_TEST_SKILLS_DIR = path.resolve(
  process.env.SERVICE_TEST_SKILLS_DIR || path.join(homedir(), '.codex', 'skills')
)
const SERVICE_TEST_AGENT_DIR = path.join(SERVICE_TEST_SKILLS_DIR, 'le-service-test-agent')
const SERVICE_TEST_AGENT_REQUIRED_VERSION = '2.0.0'
const TEST_LIFECYCLE_AGENT_DIR = path.join(SERVICE_TEST_SKILLS_DIR, 'le-test-lifecycle-agent')
const MANUAL_TEST_COPILOT_DIR = path.join(SERVICE_TEST_SKILLS_DIR, 'le-manual-test-copilot')
const TEST_LIFECYCLE_SKILL_REQUIRED_VERSION = '1.0.0'
const MANUAL_TEST_COPILOT_REQUIRED_VERSION = '1.0.0'
const TEST_LIFECYCLE_SKILL_CACHE_MS = Math.max(
  1_000,
  Number(process.env.TEST_LIFECYCLE_SKILL_CACHE_MS || 30_000)
)
const TEST_LIFECYCLE_ROOT = path.resolve(
  process.env.TEST_LIFECYCLE_ROOT || path.join(PROJECT_ROOT, 'tmp', 'test-lifecycle')
)
const TEST_LIFECYCLE_CURRENT_PATH = path.join(TEST_LIFECYCLE_ROOT, 'current.json')
const MANUAL_TEST_SESSION_ROOT = path.resolve(
  process.env.MANUAL_TEST_SESSION_ROOT || path.join(PROJECT_ROOT, 'tmp', 'manual-test-copilot')
)
const SERVICE_TEST_RUN_ROOT = path.resolve(
  process.env.SERVICE_TEST_RUN_ROOT || path.join(PROJECT_ROOT, 'tmp', 'service-test-runs')
)
const SERVICE_TEST_PYTHON = path.resolve(
  process.env.SERVICE_TEST_PYTHON || path.join(homedir(), '.codex', 'venvs', 'le-service-test', 'bin', 'python')
)
const TEST_DATA_BUILDER_DIR = path.resolve(
  process.env.TEST_DATA_BUILDER_DIR || path.join(SERVICE_TEST_SKILLS_DIR, 'le-test-data-builder')
)
const TEST_DATA_BUILDER_SCRIPT = path.resolve(
  process.env.TEST_DATA_BUILDER_SCRIPT || path.join(TEST_DATA_BUILDER_DIR, 'scripts', 'data_builder.py')
)
const TEST_DATA_RUN_ROOT = path.resolve(
  process.env.TEST_DATA_RUN_ROOT || path.join(PROJECT_ROOT, 'tmp', 'test-data-runs')
)
const TEST_DATA_LOCAL_KB_ROOT = path.resolve(
  process.env.TEST_DATA_LOCAL_KB_ROOT || path.join(homedir(), 'Desktop', 'obsidian')
)
const TEST_DATA_LOCAL_KB_DIR = path.resolve(
  process.env.TEST_DATA_LOCAL_KB_DIR || path.join(TEST_DATA_LOCAL_KB_ROOT, '知识库')
)
const TEST_DATA_LOCAL_RAG_INDEX_PATH = path.resolve(
  process.env.TEST_DATA_LOCAL_RAG_INDEX_PATH || path.join(PROJECT_ROOT, 'tmp', 'test-data-local-rag-index.json')
)
const testDataKnowledgeBase = createKnowledgeBaseService({
  kbDir: TEST_DATA_LOCAL_KB_DIR,
  archiveDir: path.join(TEST_DATA_LOCAL_KB_DIR, '_归档重复'),
  ragIndexPath: TEST_DATA_LOCAL_RAG_INDEX_PATH,
  gbrain: { enabled: false }
})
const TEST_DATA_PYTHON = path.resolve(process.env.TEST_DATA_PYTHON || SERVICE_TEST_PYTHON)
const TEST_DATA_PLANNER_MOCK = /^(1|true|yes)$/i.test(String(process.env.TEST_DATA_PLANNER_MOCK || '0'))
const TEST_DATA_LOCAL_RAG_LIMIT = Math.max(1, Math.min(10, Number(process.env.TEST_DATA_LOCAL_RAG_LIMIT || 6)))
const TEST_DATA_PLANNER_TIMEOUT_MS = Math.max(
  30_000,
  Number(process.env.TEST_DATA_PLANNER_TIMEOUT_MS || 5 * 60 * 1000)
)
const TEST_DATA_REPOSITORY_GIT_CONCURRENCY = Math.max(
  1,
  Math.min(16, Number(process.env.TEST_DATA_REPOSITORY_GIT_CONCURRENCY || 8))
)
const TEST_DATA_TASK_TTL_MS = Math.max(
  60 * 60 * 1000,
  Number(process.env.TEST_DATA_TASK_TTL_MS || 24 * 60 * 60 * 1000)
)
const TEST_DATA_INTERRUPTED_TASK_GRACE_MS = Math.max(
  5_000,
  Number(process.env.TEST_DATA_INTERRUPTED_TASK_GRACE_MS || 15_000)
)
const SERVICE_TEST_DUBBO_AUTH_FILE = path.resolve(
  process.env.DUBBO_AUTH_FILE || path.join(homedir(), '.leoao', 'auth.json')
)
const SERVICE_TEST_SUBMISSION_ENABLED = /^(1|true|yes)$/i.test(
  String(process.env.SERVICE_TEST_SUBMISSION_ENABLED || '0')
)
const SERVICE_TEST_INPUT_EXTENSIONS = new Set(['.md', '.markdown', '.json', '.csv', '.xlsx', '.xmind'])
const SERVICE_TEST_SKILL_NAMES = [
  'le-service-test-agent',
  'le-test-data-builder',
  'le-service-test-runner',
  'mq-send-executor',
  'le-issue-investigator',
  'aliyun-log-query'
]
const serviceTestMarkdown = new MarkdownIt({ html: false, linkify: true, breaks: false })
const TESTCASE_MINDMAP_DIR = path.resolve(
  process.env.TESTCASE_MINDMAP_DIR || '/Users/wangchengjun/Desktop/beifen/测试用例'
)
const XMD_STYLE_PROFILE_PATH = path.resolve(
  process.env.XMD_STYLE_PROFILE_PATH || path.join(PROJECT_ROOT, 'config', 'xmind-style-profile.json')
)
const MINDMAP_OUTPUT_RULES_PATH = path.resolve(
  process.env.MINDMAP_OUTPUT_RULES_PATH || path.join(PROJECT_ROOT, 'config', 'mindmap-output-rules.md')
)
const REPORT_DEFECT_RULES_PATH = path.resolve(
  process.env.REPORT_DEFECT_RULES_PATH || path.join(PROJECT_ROOT, 'config', 'report-defect-rules.json')
)
const TESTCASE_REPORT_COMMENTS_PATH = path.resolve(
  process.env.TESTCASE_REPORT_COMMENTS_PATH || path.join(PROJECT_ROOT, 'tmp', 'testcase-report-comments.json')
)
const REQUIREMENT_APP_BRANCH_MAP_PATH = path.resolve(
  process.env.REQUIREMENT_APP_BRANCH_MAP_PATH ||
    '/Users/wangchengjun/.codex/skills/defect-investigation-submit/references/requirement-app-branch-map.json'
)
const TESTCASE_RISK_RULES_PATH = path.resolve(
  process.env.TESTCASE_RISK_RULES_PATH || path.join(PROJECT_ROOT, 'config', 'testcase-risk-rules.md')
)
const TESTCASE_MONITOR_INDEX_PATH = path.resolve(
  process.env.TESTCASE_MONITOR_INDEX_PATH || path.join(PROJECT_ROOT, 'tmp', 'testcase-monitor-index.json')
)
const TESTCASE_REQUIREMENT_CASE_MAP_PATH = path.resolve(
  process.env.TESTCASE_REQUIREMENT_CASE_MAP_PATH || path.join(PROJECT_ROOT, 'tmp', 'testcase-requirement-case-map.json')
)
const TESTCASE_MONITOR_BASELINE_PATH = path.resolve(
  process.env.TESTCASE_MONITOR_BASELINE_PATH || path.join(PROJECT_ROOT, 'tmp', 'testcase-monitor-baselines.json')
)
const NETWORK_WATCH_REPORT_SELECTION_PATH = path.resolve(
  process.env.NETWORK_WATCH_REPORT_SELECTION_PATH || path.join(PROJECT_ROOT, 'tmp', 'network-watch-report-selection.json')
)

const AUTOCASE_SKILL_PATH = (() => {
  if (process.env.AUTOCASE_SKILL_PATH) return path.resolve(process.env.AUTOCASE_SKILL_PATH)
  const preferred = '/Users/wangchengjun/.codex/skills/autocase/SKILL.md'
  if (existsSync(preferred)) return path.resolve(preferred)
  return path.resolve('/Users/wangchengjun/.claude/skills/autocase/SKILL.md')
})()

function loadAutocaseSkillText() {
  try {
    if (!existsSync(AUTOCASE_SKILL_PATH)) return ''
    return readFileSync(AUTOCASE_SKILL_PATH, 'utf8').trim()
  } catch {
    return ''
  }
}

const AUTOCASE_SKILL_TEXT = loadAutocaseSkillText()

function loadMindmapOutputRulesText() {
  try {
    if (!existsSync(MINDMAP_OUTPUT_RULES_PATH)) return ''
    return readFileSync(MINDMAP_OUTPUT_RULES_PATH, 'utf8').trim()
  } catch {
    return ''
  }
}

const MINDMAP_OUTPUT_RULES_TEXT = loadMindmapOutputRulesText()

function loadTestcaseRiskRulesText() {
  try {
    if (!existsSync(TESTCASE_RISK_RULES_PATH)) return ''
    return readFileSync(TESTCASE_RISK_RULES_PATH, 'utf8').trim()
  } catch {
    return ''
  }
}

const TESTCASE_RISK_RULES_TEXT = loadTestcaseRiskRulesText()

const FEISHU_DEFECT_SKILL_PATH = (() => {
  if (process.env.FEISHU_DEFECT_SKILL_PATH) return path.resolve(process.env.FEISHU_DEFECT_SKILL_PATH)
  return path.resolve('/Users/wangchengjun/.codex/skills/feishu-defect-creator/SKILL.md')
})()

function loadFeishuDefectSkillText() {
  try {
    if (!existsSync(FEISHU_DEFECT_SKILL_PATH)) return ''
    return readFileSync(FEISHU_DEFECT_SKILL_PATH, 'utf8').trim()
  } catch {
    return ''
  }
}

const FEISHU_DEFECT_SKILL_TEXT = loadFeishuDefectSkillText()
const FEISHU_DEFECT_CONFIG_PATH = path.resolve(path.dirname(FEISHU_DEFECT_SKILL_PATH), 'config.json')

function loadXmindStyleProfile() {
  try {
    if (!existsSync(XMD_STYLE_PROFILE_PATH)) return null
    const raw = readFileSync(XMD_STYLE_PROFILE_PATH, 'utf8').trim()
    if (!raw) return null
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function buildXmindStylePrompt(profile) {
  if (!profile) {
    return '（未读取到 XMind 风格画像；仍需按历史脑图规则生成：需求背景 + 后台/用户端/前端/后端/供应链 + 风险与待确认，用户端承载 App/H5/小程序交互，前端承载 Web/H5 技术实现，短标题主干，参数逐行，测试点按 P0/P1/P2 展开。）'
  }
  const groupingOrder = Array.isArray(profile.groupingOrder) ? profile.groupingOrder.join(' -> ') : 'module -> scene -> priority -> case'
  const topLevelBuckets = Array.isArray(profile.preferredTopLevelBuckets) && profile.preferredTopLevelBuckets.length
    ? profile.preferredTopLevelBuckets.join(' / ')
    : '功能 / 边界 / 异常 / 集成 / 回归'
  const tailSections = Array.isArray(profile.tailSections) && profile.tailSections.length
    ? profile.tailSections.join(' / ')
    : '假设说明 / 执行前补充项 / 补充说明'
  const compactFields = Array.isArray(profile.compactFields) && profile.compactFields.length
    ? profile.compactFields.join(' / ')
    : 'smoke / coverage / cleanup / remarks'
  const styleNotes = Array.isArray(profile.moduleStyleNotes) ? profile.moduleStyleNotes : []
  const technicalFocus = Array.isArray(profile.technicalDocFocus) ? profile.technicalDocFocus : []
  return [
    '当前 Markdown 需要优先适配 XMind 直接导入，且采用“mixed”风格：主干短标题，关键步骤展开，非关键信息压缩或后置。',
    `建议分组顺序：${groupingOrder}`,
    `一级分组优先体现业务模块；若材料天然按专题聚类明显，可直接使用：${topLevelBuckets}`,
    `根节点命名模式：${profile.rootTitlePattern || '{requirement}-测试用例（{caseCount}条）'}`,
    `脑图测试点命名模式：${profile.caseTitlePattern || '{title}'}`,
    `步骤展开模式：${profile.stepExpandMode || 'key_only'}；预期展开模式：${profile.expectedExpandMode || 'key_only'}`,
    `辅助字段尽量压缩或后置：${compactFields}`,
    `文档性段落统一沉到底部章节：${tailSections}`,
    `高层节点尽量控制短句长度，建议不显著超过 ${profile.maxNodeTextLength || 24} 个字符。`,
    styleNotes.length ? `业务分组补充：${styleNotes.join(' ')}` : '',
    technicalFocus.length ? `技术文档吸收重点：${technicalFocus.join(' ')}` : '',
    '',
    '<xmind-style-profile-json>',
    JSON.stringify(profile, null, 2),
    '</xmind-style-profile-json>'
  ].filter(Boolean).join('\n')
}

const XMD_STYLE_PROFILE = loadXmindStyleProfile()
const XMD_STYLE_PROMPT = buildXmindStylePrompt(XMD_STYLE_PROFILE)


function normalizeTestcaseFileType(raw) {
  return String(raw || '').toLowerCase() === 'md' ? 'md' : 'html'
}

async function listTestcaseFiles(type = 'html') {
  if (!existsSync(OBSIDIAN_TESTCASE_DIR)) return []
  const names = await readdir(OBSIDIAN_TESTCASE_DIR)
  const resolvedDir = path.resolve(OBSIDIAN_TESTCASE_DIR)
  const rows = []
  const ext = normalizeTestcaseFileType(type)
  for (const name of names) {
    if (!name.toLowerCase().endsWith(`.${ext}`)) continue
    const full = path.resolve(OBSIDIAN_TESTCASE_DIR, name)
    if (!full.startsWith(resolvedDir + path.sep)) continue
    try {
      const st = await stat(full)
      if (!st.isFile()) continue
      let provider
      let modelId
      if (ext === 'html') {
        try {
          const text = await readFile(full, 'utf8')
          const providerMatch = text.match(/<meta\s+name="agent-provider"\s+content="(cursor|codex)"/i)
          const modelMatch = text.match(/<meta\s+name="agent-model-id"\s+content="([^"]*)"/i)
          provider = providerMatch?.[1]?.toLowerCase()
          modelId = modelMatch?.[1]?.trim() || undefined
        } catch {
          provider = undefined
          modelId = undefined
        }
      }
      rows.push({
        name,
        path: full,
        url: `/api/testcase-reports/file?type=${ext}&name=${encodeURIComponent(name)}`,
        type: ext,
        provider: provider === 'cursor' || provider === 'codex' ? provider : undefined,
        modelId,
        size: st.size,
        mtimeMs: st.mtimeMs,
        mtime: st.mtime.toISOString()
      })
    } catch {
      /* ignore unreadable files */
    }
  }
  return rows.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name))
}

function resolveTestcaseFile(name, type = 'html') {
  const ext = normalizeTestcaseFileType(type)
  const base = path.basename(String(name || '').trim())
  if (!base || !base.toLowerCase().endsWith(`.${ext}`)) return null
  const resolvedDir = path.resolve(OBSIDIAN_TESTCASE_DIR)
  const full = path.resolve(resolvedDir, base)
  if (!full.startsWith(resolvedDir + path.sep)) return null
  return full
}

function companionMarkdownForHtmlReportName(name) {
  const base = path.basename(String(name || '').trim())
  if (!/\.html?$/i.test(base)) return null
  return resolveTestcaseFile(base.replace(/\.html?$/i, '.md'), 'md')
}

let reportCommentsWriteQueue = Promise.resolve()

function cleanReportCommentText(value, max = 1200) {
  return String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[ \u00a0]+/g, ' ')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
    .slice(0, max)
}

function cleanReportCommentLine(value, max = 180) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

function normalizeReportCommentReportName(value) {
  const base = path.basename(String(value || '').trim())
  if (!base || !/\.html?$/i.test(base)) throw new Error('缺少有效的报告文件名')
  const full = resolveTestcaseFile(base, 'html')
  if (!full || !existsSync(full)) throw new Error(`测试执行报告不存在：${base}`)
  return base
}

function normalizeReportIssueKey(input) {
  const explicit = cleanReportCommentLine(input?.issueKey, 180)
  if (explicit) return randomHash(explicit)
  const title = cleanReportCommentLine(input?.issueTitle || input?.title, 240)
  const caseId = cleanReportCommentLine(input?.caseId, 120)
  const moduleName = cleanReportCommentLine(input?.module, 120)
  const impact = cleanReportCommentLine(input?.impact, 240)
  const seed = [title, caseId, moduleName, impact].filter(Boolean).join('\n')
  if (!seed) throw new Error('缺少问题标识，无法定位留言归属')
  return randomHash(seed)
}

function normalizeReportCommentMeta(input) {
  return {
    title: cleanReportCommentLine(input?.issueTitle || input?.title, 240),
    caseId: cleanReportCommentLine(input?.caseId, 120),
    module: cleanReportCommentLine(input?.module, 120)
  }
}

function normalizeReportCommentsStore(store) {
  const root = store && typeof store === 'object' ? store : {}
  if (!root.version) root.version = 1
  if (!root.reports || typeof root.reports !== 'object') root.reports = {}
  return root
}

async function readReportCommentsStore() {
  try {
    if (!existsSync(TESTCASE_REPORT_COMMENTS_PATH)) return normalizeReportCommentsStore({})
    const raw = (await readFile(TESTCASE_REPORT_COMMENTS_PATH, 'utf8')).trim()
    return normalizeReportCommentsStore(raw ? JSON.parse(raw) : {})
  } catch {
    return normalizeReportCommentsStore({})
  }
}

async function writeReportCommentsStore(store) {
  await mkdir(path.dirname(TESTCASE_REPORT_COMMENTS_PATH), { recursive: true })
  const tmp = `${TESTCASE_REPORT_COMMENTS_PATH}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, `${JSON.stringify(normalizeReportCommentsStore(store), null, 2)}\n`, 'utf8')
  await rename(tmp, TESTCASE_REPORT_COMMENTS_PATH)
}

async function withReportCommentsStore(updater) {
  const run = reportCommentsWriteQueue.then(async () => {
    const store = await readReportCommentsStore()
    const result = await updater(store)
    await writeReportCommentsStore(store)
    return result
  })
  reportCommentsWriteQueue = run.catch(() => {})
  return run
}

function publicReportComments(comments) {
  return Array.isArray(comments)
    ? comments.map((comment) => ({
        id: cleanReportCommentLine(comment?.id, 80),
        author: cleanReportCommentLine(comment?.author, 40) || '未署名',
        text: cleanReportCommentText(comment?.text, 1200),
        createdAt: cleanReportCommentLine(comment?.createdAt, 40)
      })).filter((comment) => comment.id && comment.text)
    : []
}

async function getReportIssueComments(input) {
  const reportName = normalizeReportCommentReportName(input?.reportName)
  const issueKey = normalizeReportIssueKey(input)
  const store = await readReportCommentsStore()
  const issue = store.reports?.[reportName]?.issues?.[issueKey]
  return {
    ok: true,
    reportName,
    issueKey,
    comments: publicReportComments(issue?.comments || [])
  }
}

async function appendReportIssueComment(input) {
  const reportName = normalizeReportCommentReportName(input?.reportName)
  const issueKey = normalizeReportIssueKey(input)
  const text = cleanReportCommentText(input?.text || input?.comment || input?.message, 1200)
  if (!text) throw new Error('留言内容不能为空')
  const author = cleanReportCommentLine(input?.author || input?.name, 40) || '未署名'
  const meta = normalizeReportCommentMeta(input)
  const now = new Date().toISOString()
  const comment = {
    id: `cmt_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`,
    author,
    text,
    createdAt: now
  }
  return withReportCommentsStore(async (store) => {
    const reports = store.reports
    const report = reports[reportName] || { issues: {} }
    if (!report.issues || typeof report.issues !== 'object') report.issues = {}
    const issue = report.issues[issueKey] || { comments: [] }
    issue.meta = { ...(issue.meta || {}), ...meta }
    issue.updatedAt = now
    issue.comments = publicReportComments([...(issue.comments || []), comment]).slice(-200)
    report.issues[issueKey] = issue
    report.updatedAt = now
    reports[reportName] = report
    return {
      ok: true,
      reportName,
      issueKey,
      comment,
      comments: publicReportComments(issue.comments)
    }
  })
}

function normalizeSupplementCaseText(value, max = 1800) {
  return String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[ \u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max)
}

function supplementCaseLines(value, fallback = '待补充') {
  const text = normalizeSupplementCaseText(value, 2200)
  const lines = text
    .split(/\n+/)
    .map((line) =>
      line
        .replace(/^\s*(?:[-*•]|\d+[.)、]|[一二三四五六七八九十]+[、.])\s*/, '')
        .trim()
    )
    .filter(Boolean)
  return lines.length ? lines : [fallback]
}

function supplementCaseOl(value, fallback = '待补充') {
  return `<ol>${supplementCaseLines(value, fallback).map((line) => `<li>${escapeHtmlText(line)}</li>`).join('')}</ol>`
}

function supplementCaseMarkdownList(value, fallback = '待补充') {
  return supplementCaseLines(value, fallback).map((line) => `  - ${line}`).join('\n')
}

function normalizeSupplementCaseTypes(raw, e2e = false) {
  const source = Array.isArray(raw) ? raw : String(raw || '').split(/[,\s]+/)
  const allowed = new Set(['client', 'frontend', 'backend', 'e2e'])
  const out = []
  for (const item of source) {
    const value = String(item || '').trim().toLowerCase()
    if (allowed.has(value) && !out.includes(value)) out.push(value)
  }
  if (e2e && !out.includes('e2e')) out.push('e2e')
  if (!out.length) out.push('client')
  return out
}

function supplementCaseTypeLabel(types) {
  const labels = {
    client: '用户端',
    frontend: '前端/后台',
    backend: '后端/接口',
    e2e: 'E2E'
  }
  return types.map((type) => labels[type] || type).join('、')
}

function supplementTextHas(text, pattern) {
  return pattern.test(String(text || ''))
}

function firstSupplementCaseLine(text) {
  return supplementCaseLines(text, '人工补充验证点')[0] || '人工补充验证点'
}

function inferSupplementCaseTitle(supplement) {
  const first = firstSupplementCaseLine(supplement)
    .replace(/^(?:补充|遗漏|场景|验证点|用例)\s*[:：-]?\s*/i, '')
    .trim()
  const title = first || '人工补充验证点'
  return compactOneLine(title.length > 44 ? `${title.slice(0, 44)}…` : title, 80)
}

function supplementContextSummary(contexts, backendBranch = '', frontendBranch = '', appsText = '') {
  const list = normalizeBranchAppContexts(contexts)
  const apps = [
    ...new Set(
      [
        ...list.map((ctx) => ctx.app),
        ...String(appsText || '').split(/[；;,\s]+/)
      ].map((x) => String(x || '').trim()).filter(Boolean)
    )
  ]
  const branches = primaryBranchesFromContexts(list)
  const backend = branches.backendBranch || String(backendBranch || '').trim()
  const frontend = branches.frontendBranch || String(frontendBranch || '').trim()
  const parts = []
  if (apps.length) parts.push(`关联应用：${apps.join('、')}`)
  if (backend) parts.push(`后端分支：${backend}`)
  if (frontend) parts.push(`前端分支：${frontend}`)
  return parts.join('；')
}

function inferSupplementCaseModule(supplement, contexts = []) {
  const text = String(supplement || '')
  const rules = [
    [/埋点|事件|曝光|点击|上报|analytics|sensors/i, '数据埋点/事件校验'],
    [/支付|下单|订单|购卡|续费|退款|结算|收银|资损/i, '交易链路/支付购卡'],
    [/会员|会员卡|权益|等级|保级|奖励|领取|VIP/i, '会员权益/等级'],
    [/门店|切换门店|定位|store|mStation/i, '门店场景/定位切换'],
    [/首页|导购|推荐|feed|商品|课程品牌页/i, '用户端/首页导购'],
    [/后台|CMS|配置|保存|编辑|回显|审核|模板|管理端/i, '后台配置/保存回显'],
    [/接口|API|RPC|参数|入参|返回|落库|SQL|库表|ES|线程|并发|超时|任务|job|定时/i, '后端接口/数据链路'],
    [/登录|权限|越权|鉴权|token|auth/i, '账号权限/鉴权'],
    [/小程序|App|H5|页面|弹窗|按钮|跳转|返回/i, '用户端交互/页面行为']
  ]
  const hit = rules.find(([pattern]) => supplementTextHas(text, pattern))
  if (hit) return hit[1]
  const list = normalizeBranchAppContexts(contexts)
  const firstApp = list[0]?.app || ''
  return firstApp ? `${firstApp}/人工补充` : '人工补充/遗漏覆盖'
}

function inferSupplementCasePriority(supplement) {
  const text = String(supplement || '')
  if (supplementTextHas(text, /P0|高优|高风险|主链路|核心链路|阻断|崩溃|白屏|支付|下单|购卡|续费|资损|安全|越权|漏发|错发|无法|失败|异常/i)) return 'P0'
  if (supplementTextHas(text, /P2|文案|样式|颜色|布局|提示|展示|排序|埋点|日志/i)) return 'P2'
  if (supplementTextHas(text, /P3|低优|低风险|非核心|辅助/i)) return 'P3'
  return 'P1'
}

function inferSupplementCaseTypes(supplement, contexts = [], backendBranch = '', frontendBranch = '') {
  const text = String(supplement || '')
  const list = normalizeBranchAppContexts(contexts)
  const apps = list.map((ctx) => ctx.app).join(' ')
  const out = []
  const add = (type) => {
    if (!out.includes(type)) out.push(type)
  }
  if (supplementTextHas(text, /端到端|全链路|跨端|前后端|联调|E2E/i)) add('e2e')
  if (supplementTextHas(text, /接口|API|RPC|参数|入参|返回|落库|SQL|库表|数据库|ES|缓存|MQ|任务|job|线程|并发|超时|服务端|后端/i)) add('backend')
  if (supplementTextHas(text, /后台|CMS|管理端|配置|保存|编辑|审核|模板|运营/i)) add('frontend')
  if (supplementTextHas(text, /用户端|小程序|App|H5|页面|弹窗|按钮|跳转|返回|首页|门店|支付页|详情页|课程|会员卡/i)) add('client')
  if (!out.length && supplementTextHas(apps, /admin|cms|manage|console|leda/i)) add('frontend')
  if (!out.length && supplementTextHas(apps, /mobile|mini|h5|course|station|member-card|tomato|fm/i)) add('client')
  if (!out.length && String(backendBranch || '').trim() && !String(frontendBranch || '').trim()) add('backend')
  if (!out.length) add('client')
  return out
}

function inferSupplementCaseData(supplement, caseTypes) {
  const text = String(supplement || '')
  const hits = [
    ...text.matchAll(/https?:\/\/[^\s，。；;]+/gi),
    ...text.matchAll(/\b(?:uid|userId|storeId|merchantId|activityId|accessKey|traceId|orderId|cardId|skuId|event|code)\s*[:=：]\s*[^\s，。；;]+/gi)
  ].map((match) => match[0])
  if (hits.length) return hits.slice(0, 8).join('\n')
  if (caseTypes.includes('backend')) return '接口请求参数、响应内容、traceId、日志与库表/缓存核验条件'
  if (caseTypes.includes('frontend')) return '后台配置项、测试账号、保存前后回显数据与影响端入口'
  return '测试账号、门店/城市、入口页面、命中该场景的配置和网络抓包'
}

function inferSupplementCaseSteps(supplement, caseTypes) {
  const scenario = firstSupplementCaseLine(supplement)
  if (caseTypes.includes('backend') && !caseTypes.includes('client')) {
    return [
      '按补充场景准备请求参数、账号或必要配置',
      '调用相关接口，或执行只读日志/SQL/缓存核验',
      '观察接口返回、错误码、traceId 日志和关键数据变更',
      `按场景复核：${scenario}`
    ].join('\n')
  }
  if (caseTypes.includes('frontend') && !caseTypes.includes('client')) {
    return [
      '登录后台或打开配置页面，准备命中该场景的数据',
      '按补充场景完成新增/编辑/保存/回显操作',
      '刷新页面或重新进入详情，复核前端展示与接口返回一致',
      `按场景复核：${scenario}`
    ].join('\n')
  }
  return [
    '准备测试账号、门店/城市、开关配置和必要测试数据',
    '打开对应 App/H5/小程序入口，进入补充场景所在页面',
    '执行补充场景中的关键操作，并结合抓包/日志观察请求',
    `按场景复核：${scenario}`
  ].join('\n')
}

function inferSupplementCaseExpected(supplement, caseTypes) {
  const scenario = firstSupplementCaseLine(supplement)
  const base = [`补充场景表现符合预期：${scenario}`]
  if (caseTypes.includes('backend')) base.push('接口返回、日志、库表/缓存数据一致，不出现脏数据、旧数据或超时错误')
  if (caseTypes.includes('frontend')) base.push('保存、回显、刷新后的展示一致，关键归属字段不被前端绕过')
  if (caseTypes.includes('client')) base.push('页面展示、跳转、状态刷新和异常提示正确，不沿用错误门店、账号或缓存状态')
  base.push('异常分支有明确兜底，不出现白屏、崩溃、重复提交或错误推荐')
  return base.join('\n')
}

function normalizeSupplementCasePayload(body) {
  const supplement = normalizeSupplementCaseText(body?.supplement || body?.note || body?.description || '', 2400)
  const branchAppContexts = normalizeBranchAppContexts(body?.branchAppContexts)
  const backendBranch = normalizeSupplementCaseText(body?.backendBranch || '', 240)
  const frontendBranch = normalizeSupplementCaseText(body?.frontendBranch || '', 240)
  const appsText = normalizeSupplementCaseText(body?.apps || body?.app || '', 500)
  const inferredCaseTypes = inferSupplementCaseTypes(supplement, branchAppContexts, backendBranch, frontendBranch)
  const title =
    normalizeSupplementCaseText(body?.title || '', 160) ||
    inferSupplementCaseTitle(supplement) ||
    '人工补充验证点'
  const priority = String(body?.priority || inferSupplementCasePriority(supplement)).trim().toUpperCase()
  const normalizedPriority = /^P[0-3]$/.test(priority) ? priority : 'P1'
  const hasManualTypes = Boolean(body?.caseTypes || body?.caseType || body?.e2e === true)
  const caseTypes = hasManualTypes
    ? normalizeSupplementCaseTypes(body?.caseTypes || body?.caseType, body?.e2e === true)
    : inferredCaseTypes
  const smoke = body?.smoke === true || body?.isSmoke === true || String(body?.smoke || '').toLowerCase() === 'true' || /冒烟/.test(supplement)
  const contextSummary = supplementContextSummary(branchAppContexts, backendBranch, frontendBranch, appsText)
  const remarks = [
    normalizeSupplementCaseText(body?.remarks || body?.remark || '', 1800),
    contextSummary ? `上下文：${contextSummary}` : '',
    '字段由系统根据补充场景自动补齐'
  ].filter(Boolean).join('\n')
  return {
    reportName: path.basename(String(body?.reportName || body?.name || '').trim()),
    title,
    module: normalizeSupplementCaseText(body?.module || inferSupplementCaseModule(supplement, branchAppContexts), 160),
    priority: normalizedPriority,
    caseTypes,
    smoke,
    supplement,
    preconditions: normalizeSupplementCaseText(
      body?.preconditions || body?.precondition || '当前测试环境可访问，测试账号、门店、开关和相关配置已准备完成',
      1400
    ),
    testData: normalizeSupplementCaseText(body?.testData || body?.data || inferSupplementCaseData(supplement, caseTypes), 1400),
    steps: normalizeSupplementCaseText(body?.steps || body?.operation || inferSupplementCaseSteps(supplement, caseTypes), 2200),
    expected: normalizeSupplementCaseText(body?.expected || body?.expect || inferSupplementCaseExpected(supplement, caseTypes), 2200),
    cleanup: normalizeSupplementCaseText(body?.cleanup || '恢复临时配置，清理补测账号、订单、缓存或测试数据', 1000),
    remarks: normalizeSupplementCaseText(remarks, 1800),
    branchAppContexts,
    backendBranch,
    frontendBranch,
    apps: appsText
  }
}

function nextSupplementCaseId(html, caseTypes) {
  const prefix = caseTypes.includes('e2e') ? 'E2E' : 'TC'
  const matcher = new RegExp(`\\b${prefix}_(\\d+)\\b`, 'gi')
  let max = 0
  for (const match of String(html || '').matchAll(matcher)) {
    max = Math.max(max, Number(match[1]) || 0)
  }
  return `${prefix}_${String(max + 1).padStart(3, '0')}`
}

function supplementCaseHtmlRow(item) {
  const typeTokens = [...item.caseTypes]
  if (item.smoke && !typeTokens.includes('smoke')) typeTokens.push('smoke')
  const classes = []
  if (item.smoke) classes.push('smoke-row')
  if (item.caseTypes.includes('e2e')) classes.push('e2e-row')
  const remarks = [item.remarks, item.supplement ? `[人工补充] ${item.supplement}` : '[人工补充]'].filter(Boolean).join('\n')
  return `<tr data-case-type="${escapeHtmlAttr(typeTokens.join(' '))}" class="${escapeHtmlAttr(classes.join(' '))}" data-manual-supplement="true"><td>${escapeHtmlText(item.id)}</td><td class="col-title"><strong>${escapeHtmlText(item.title)}</strong></td><td>${escapeHtmlText(item.module)}</td><td class="col-priority"><span class="badge ${item.priority.toLowerCase()}">${escapeHtmlText(item.priority)}</span></td><td>${supplementCaseOl(item.preconditions, '基于当前报告测试环境和账号准备补充数据')}</td><td>${supplementCaseOl(item.testData, '按补充点准备必要测试数据')}</td><td>${supplementCaseOl(item.steps || item.supplement, '执行人工补充验证点')}</td><td>${supplementCaseOl(item.expected, '补充验证点通过，结果符合 PRD/技术方案')}</td><td>${supplementCaseOl(item.cleanup, '按需清理补充测试数据')}</td><td>${escapeHtmlText(remarks)}</td></tr>`
}

function appendSupplementCaseToHtml(html, item) {
  const row = supplementCaseHtmlRow(item)
  const tableRe = /(<table\b(?=[^>]*\bclass=["'][^"']*\bcase-table\b)[^>]*>[\s\S]*?<tbody\b[^>]*>)([\s\S]*?)(<\/tbody>)/i
  if (!tableRe.test(html)) throw new Error('当前 HTML 未找到 table.case-table/tbody，无法追加补充用例')
  return String(html).replace(tableRe, (_match, head, body, tail) => `${head}${body}${row}\n${tail}`)
}

function appendSupplementCaseToMarkdown(markdown, item) {
  const typeLabel = supplementCaseTypeLabel(item.caseTypes)
  const section = [
    '',
    `### ${item.id} ${item.title}`,
    '',
    `- 模块/场景：${item.module}`,
    `- 优先级：${item.priority}`,
    `- 用例类型：${typeLabel}`,
    `- 冒烟标记：${item.smoke ? '是' : '否'}`,
    '- 覆盖层：人工补充',
    '- 前置条件：',
    supplementCaseMarkdownList(item.preconditions, '基于当前报告测试环境和账号准备补充数据'),
    '- 测试数据：',
    supplementCaseMarkdownList(item.testData, '按补充点准备必要测试数据'),
    '- 操作步骤：',
    supplementCaseMarkdownList(item.steps || item.supplement, '执行人工补充验证点'),
    '- 预期结果：',
    supplementCaseMarkdownList(item.expected, '补充验证点通过，结果符合 PRD/技术方案'),
    '- 后置清理：',
    supplementCaseMarkdownList(item.cleanup, '按需清理补充测试数据'),
    '- 备注：',
    supplementCaseMarkdownList([item.remarks, item.supplement ? `[人工补充] ${item.supplement}` : '[人工补充]'].filter(Boolean).join('\n'), '[人工补充]')
  ].join('\n')
  const text = String(markdown || '').trimEnd()
  const header = '## 人工补充用例'
  if (new RegExp(`^${header}$`, 'm').test(text)) {
    return `${text}\n${section}\n`
  }
  return `${text}\n\n${header}\n${section}\n`
}

function appendSupplementCaseToSmokeAggregate(markdown, item) {
  if (!item.smoke) return markdown
  const line = `- ${item.id} ${item.title}（${item.module}，${item.priority}，人工补充）`
  const text = String(markdown || '')
  if (/^##\s*冒烟聚合/m.test(text)) {
    return text.replace(/^##\s*冒烟聚合[^\n]*\n/im, (head) => `${head}${line}\n`)
  }
  return `## 冒烟聚合\n\n${line}\n\n${text}`
}

async function appendSupplementTestcase(body) {
  const payload = normalizeSupplementCasePayload(body)
  if (!payload.reportName) throw new Error('reportName 必填')
  const htmlPath = resolveTestcaseFile(payload.reportName, 'html')
  if (!htmlPath || !existsSync(htmlPath)) throw new Error('测试用例 HTML 文件不存在')
  const html = await readFile(htmlPath, 'utf8')
  const id = nextSupplementCaseId(html, payload.caseTypes)
  const rows = parseHtmlTestcaseRows(html)
  const currentSmoke = rows.filter((row) => row.smoke).length
  const afterTotal = rows.length + 1
  const afterSmoke = currentSmoke + (payload.smoke ? 1 : 0)
  const limit = testcaseSmokeLimit(afterTotal)
  if (payload.smoke && afterSmoke > limit) {
    throw new Error(`当前冒烟已达到 20% 上限：追加后会变成 ${afterSmoke}/${afterTotal}，上限 ${limit}。请先取消“冒烟”或把其它用例降级。`)
  }
  const item = { ...payload, id }
  await writeFile(htmlPath, appendSupplementCaseToHtml(html, item), 'utf8')
  const markdownPath = companionMarkdownForHtmlReportName(payload.reportName)
  let markdownUpdated = false
  if (markdownPath && existsSync(markdownPath)) {
    const markdown = await readFile(markdownPath, 'utf8')
    const next = appendSupplementCaseToMarkdown(appendSupplementCaseToSmokeAggregate(markdown, item), item)
    await writeFile(markdownPath, next, 'utf8')
    markdownUpdated = true
  }
  return {
    ok: true,
    reportName: payload.reportName,
    markdownUpdated,
    case: {
      id: item.id,
      title: item.title,
      module: item.module,
      priority: item.priority,
      caseTypes: item.caseTypes,
      smoke: item.smoke
    }
  }
}

async function deleteTestcaseFile(name, type = 'html') {
  const full = resolveTestcaseFile(name, type)
  if (!full || !existsSync(full)) throw new Error(`测试用例 ${normalizeTestcaseFileType(type).toUpperCase()} 文件不存在`)
  await unlink(full)
}

function normalizeMonitorText(value, max = 240) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function stripMarkdownFormatting(value) {
  return normalizeMonitorText(String(value || '').replace(/[`*_~]/g, ''))
}

function extractRequirementMetaFromMarkdown(text, fileName) {
  const title = text.match(/^#\s*(?:测试用例[:：]\s*)?(.+)$/m)?.[1]
  const requirementLine = text.match(/需求名称\/版本[:：]\s*(.+)$/m)?.[1]
    || text.match(/需求名称[:：]\s*(.+)$/m)?.[1]
  const storyId = text.match(/(?:需求|story|Story|PRD)\s*(?:ID|Id|id)[:：\s]+([A-Za-z0-9_-]+)/)?.[1]
  const fallback = path.basename(fileName, path.extname(fileName)).replace(/^testcase_\d{8}_?/, '')
  return {
    requirementId: storyId || '',
    requirementTitle: stripMarkdownFormatting(requirementLine || title || fallback)
  }
}

function extractMonitorSqlBlocks(text) {
  const blocks = []
  const seen = new Set()
  const add = ({ sql, title = 'SQL 核验' }) => {
    const normalizedSql = String(sql || '').trim()
    if (!/^(?:select|with|show|describe|desc)\b/i.test(normalizedSql)) return
    const key = normalizedSql.replace(/\s+/g, ' ').toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    const table = normalizedSql.match(/\bfrom\s+`?([^`\s.]+)`?\.`?([^`\s]+)`?/i)
      || normalizedSql.match(/\bfrom\s+`?([^`\s]+)`?/i)
    blocks.push({
      kind: 'sql',
      title: stripMarkdownFormatting(title),
      database: table?.[2] ? table[1] : '',
      table: table?.[2] || table?.[1] || '',
      sql: normalizedSql
    })
  }
  const sectionMatch = text.match(/##\s*(?:SQL\/SQ|库表\s*SQL|SQL|SQ)\s*(?:核验|清单)?([\s\S]*?)(?=\n##\s+|$)/i)
  const source = sectionMatch?.[1] || text
  const blockRe = /```sql\s*([\s\S]*?)```/gi
  let match
  while ((match = blockRe.exec(source))) {
    const sql = match[1].trim()
    const before = source.slice(Math.max(0, match.index - 180), match.index)
    const title = before.match(/#{3,5}\s*([^\n#]+)\s*$/m)?.[1] || before.match(/\n\s*(?:[-*]\s*)?([^\n]{4,80})\s*$/)?.[1] || 'SQL 核验'
    add({ sql, title })
  }
  const htmlPreRe = /<pre\b[^>]*>([\s\S]*?)<\/pre>/gi
  while ((match = htmlPreRe.exec(text))) {
    const sql = htmlCellText(match[1])
    const before = text.slice(Math.max(0, match.index - 420), match.index)
    const title = htmlCellText(before.match(/<h[3-5][^>]*>([\s\S]*?)<\/h[3-5]>\s*$/i)?.[1] || '') || 'SQL 核验'
    add({ sql, title })
  }
  return blocks
}

function extractMonitorApiPoints(text) {
  const points = []
  const seen = new Set()
  const add = (item) => {
    const key = [item.kind, item.method || '', item.path || '', item.rpc || '', item.interfaceId || '', item.title || ''].join('|')
    if (seen.has(key)) return
    seen.add(key)
    points.push(item)
  }

  const pathRe = /(?:接口路径|请求路径|path|url|URL|接口地址)\s*[:：]\s*`?((?:https?:\/\/[^\s`，。；;]+)|(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]+))`?/gi
  for (const match of text.matchAll(pathRe)) {
    const raw = String(match[1] || '').trim()
    if (!raw) continue
    let url = ''
    let pathOnly = raw
    try {
      const parsed = new URL(raw)
      url = parsed.href
      pathOnly = parsed.pathname
    } catch {
      pathOnly = raw
    }
    add({
      kind: 'api',
      title: `接口 ${pathOnly}`,
      path: pathOnly,
      url
    })
  }

  const methodPathRe = /\b(GET|POST|PUT|DELETE|PATCH)\s+((?:https?:\/\/[^\s`，。；;]+)|(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]+))/gi
  for (const match of text.matchAll(methodPathRe)) {
    const raw = String(match[2] || '').trim()
    let url = ''
    let pathOnly = raw
    try {
      const parsed = new URL(raw)
      url = parsed.href
      pathOnly = parsed.pathname
    } catch {
      pathOnly = raw
    }
    add({
      kind: 'api',
      title: `${match[1].toUpperCase()} ${pathOnly}`,
      method: match[1].toUpperCase(),
      path: pathOnly,
      url
    })
  }

  const rpcRe = /\b([A-Z][A-Za-z0-9_]*(?:Jsonrpc|JsonRpc|Api|Facade|Service|Controller)(?:Impl)?#[A-Za-z_][A-Za-z0-9_]*)\b/g
  for (const match of text.matchAll(rpcRe)) {
    const rpc = String(match[1] || '').trim()
    add({
      kind: 'api',
      title: `RPC ${rpc}`,
      rpc
    })
  }

  const interfaceIdRe = /(?:接口|api|API)\s*([0-9]{4,8})\b/g
  for (const match of text.matchAll(interfaceIdRe)) {
    const interfaceId = String(match[1] || '').trim()
    add({
      kind: 'api',
      title: `接口 ${interfaceId}`,
      interfaceId
    })
  }

  return points.slice(0, 20)
}

function extractMarkdownFieldBlock(body, fieldNames) {
  const names = fieldNames.map((item) => String(item || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  if (!names) return ''
  const re = new RegExp(`(?:^|\\n)\\s*(?:[-*]\\s*)?(?:${names})\\s*[:：]\\s*([\\s\\S]*?)(?=\\n\\s*(?:[-*]\\s*)?(?:前置条件|操作步骤|测试步骤|执行步骤|预期结果|后置清理|备注|优先级|覆盖层|测试数据)\\s*[:：]|\\n#{3,5}\\s+|$)`, 'i')
  return String(body.match(re)?.[1] || '').trim()
}

function splitMonitorStepLines(value) {
  const source = String(value || '').replace(/\r\n/g, '\n').trim()
  if (!source) return []
  const lines = source
    .split('\n')
    .map((line) => stripMarkdownFormatting(line.replace(/^\s*(?:[-*+]\s*)?(?:\d+[.)、]\s*)?/, '')))
    .filter(Boolean)
  if (lines.length > 1) return lines
  const inline = source
    .split(/(?:\s*(?:->|=>|→|；|;)\s*)/)
    .map((line) => stripMarkdownFormatting(line.replace(/^\s*(?:[-*+]\s*)?(?:\d+[.)、]\s*)?/, '')))
    .filter(Boolean)
  return inline.length ? inline : lines
}

function extractMonitorCaseSteps(body, caseId) {
  const actionBlock = extractMarkdownFieldBlock(body, ['操作步骤', '测试步骤', '执行步骤', '步骤'])
  const expectedBlock = extractMarkdownFieldBlock(body, ['预期结果', '预期'])
  const actions = splitMonitorStepLines(actionBlock)
  const expectedLines = splitMonitorStepLines(expectedBlock)
  if (!actions.length && !expectedLines.length) return []
  const count = Math.max(actions.length, expectedLines.length)
  const steps = []
  for (let i = 0; i < count; i += 1) {
    const action = actions[i] || actions[actions.length - 1] || ''
    const expected = expectedLines[i] || expectedLines[expectedLines.length - 1] || ''
    const title = normalizeMonitorText(action || expected || `步骤 ${i + 1}`, 120)
    steps.push({
      id: `${caseId}#S${String(i + 1).padStart(2, '0')}`,
      index: i + 1,
      title,
      action: normalizeMonitorText(action, 500),
      expected: normalizeMonitorText(expected, 500)
    })
  }
  return steps.slice(0, 30)
}

function monitorPointStepHintTokens(value) {
  const text = String(value || '').toLowerCase()
  const raw = text.match(/[\u4e00-\u9fff]{2,}|[a-z0-9_/-]{3,}/g) || []
  const stopWords = new Set(['点击', '进入', '查看', '页面', '完成', '验证', '接口', '请求', '用户', '状态', '数据', '核验', 'sql', 'select', 'where', 'from', 'limit', 'order'])
  return [...new Set(raw)]
    .map((token) => token.replace(/^\/+|\/+$/g, ''))
    .filter((token) => token.length >= 2 && !stopWords.has(token))
    .slice(0, 20)
}

function inferWatchPointStepHints(point, steps) {
  if (!Array.isArray(steps) || !steps.length) return []
  const haystack = [
    point?.title,
    point?.database,
    point?.table,
    point?.sql
  ].join('\n').toLowerCase()
  const scored = steps
    .map((step) => {
      const reasons = []
      let score = 0
      const tokens = [
        ...monitorPointStepHintTokens(step.title).map((token) => ({ token, source: 'title', weight: token.length >= 6 ? 4 : 3 })),
        ...monitorPointStepHintTokens(step.action).map((token) => ({ token, source: 'action', weight: token.length >= 6 ? 3 : 2 })),
        ...monitorPointStepHintTokens(step.expected).map((token) => ({ token, source: 'expected', weight: token.length >= 6 ? 4 : 3 }))
      ]
      for (const item of tokens) {
        if (!haystack.includes(item.token)) continue
        score += item.weight
        reasons.push(`${item.source}:${item.token}`)
      }
      return {
        stepId: step.id,
        stepIndex: step.index,
        stepTitle: step.title,
        score,
        reasons: [...new Set(reasons)].slice(0, 8)
      }
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.stepIndex - b.stepIndex)
  const best = scored[0]
  if (!best || best.score < 3) return []
  return scored.filter((item) => item.score >= Math.max(3, best.score - 2)).slice(0, 4)
}

function extractTestcaseMappingsFromMarkdown(text, filePath) {
  const fileName = path.basename(filePath)
  const meta = extractRequirementMetaFromMarkdown(text, fileName)
  const globalSqlBlocks = extractMonitorSqlBlocks(text)
  const globalApiPoints = extractMonitorApiPoints(text)
  const caseRe = /^#{3,5}\s+((?:TC|E2E|CASE)[A-Za-z0-9_-]*)\s+(.+)$/gim
  const matches = [...text.matchAll(caseRe)]
  const cases = []
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i]
    const start = match.index || 0
    const end = i + 1 < matches.length ? matches[i + 1].index || text.length : text.length
    const body = text.slice(start, end)
    const priority = body.match(/优先级[:：]\s*([^\n]+)/)?.[1] || ''
    const layer = body.match(/覆盖层[:：]\s*([^\n]+)/)?.[1] || ''
    const expected = body.match(/预期结果[:：]([\s\S]*?)(?=\n-\s*后置清理[:：]|\n-\s*备注[:：]|\n#{3,5}\s+|$)/)?.[1] || ''
    const caseId = match[1].trim()
    const steps = extractMonitorCaseSteps(body, caseId)
    const caseSql = extractMonitorSqlBlocks(body)
    const caseApi = extractMonitorApiPoints(body)
    const watchPoints = [
      ...(caseSql.length ? caseSql : globalSqlBlocks).slice(0, 12),
      ...caseApi.slice(0, 8)
    ].map((item) => ({
      ...item,
      stepHints: inferWatchPointStepHints(item, steps),
      expected: normalizeMonitorText(expected, 500)
    }))
    cases.push({
      id: caseId,
      title: stripMarkdownFormatting(match[2]),
      priority: stripMarkdownFormatting(priority, 40),
      layer: stripMarkdownFormatting(layer, 80),
      file: filePath,
      fileName,
      requirementId: meta.requirementId,
      requirementTitle: meta.requirementTitle,
      steps,
      watchPoints
    })
  }
  return {
    file: filePath,
    fileName,
    ...meta,
    cases,
    watchPoints: [...globalSqlBlocks, ...globalApiPoints],
    updatedAt: new Date().toISOString()
  }
}

function extractRequirementMetaFromHtml(html, fileName) {
  const title = htmlCellText(String(html || '').match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '')
    .replace(/^测试用例\s*[·:：-]\s*/, '')
    .trim()
  const h1 = htmlCellText(String(html || '').match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '')
    .replace(/^测试用例\s*[·:：-]\s*/, '')
    .trim()
  const fallback = sanitizeGeneratedTestcaseSlug(fileName)
  return {
    requirementId: '',
    requirementTitle: title || h1 || fallback
  }
}

function inferHtmlCaseDatabaseWatchPoints(testCase, steps = []) {
  const text = [testCase?.id, testCase?.title, testCase?.module, testCase?.markdown]
    .filter(Boolean)
    .join('\n')
  if (!/user[_\s-]?medal/i.test(text) || !/(获得|发放|user[_\s-]?key|分表|分片|勋章)/i.test(text)) return []
  const stepHints = steps
    .filter((step) => /(获得|发放|user[_\s-]?key|分表|分片|查询)/i.test([step.title, step.action, step.expected].filter(Boolean).join('\n')))
    .map((step) => ({
      stepId: step.id,
      stepIndex: step.index,
      stepTitle: step.title,
      score: 12,
      reasons: ['html-case:user_medal-shard']
    }))
  return [{
    kind: 'sql',
    title: '用户勋章分表落库核验',
    database: 'lefit_prize_0',
    table: 'user_medal_0',
    sql: 'SELECT id, user_id, user_key, medal_id, status, times, create_time, update_time FROM user_medal_0 WHERE user_id = :uid ORDER BY create_time DESC LIMIT 20',
    expected: '新获得记录按分片落表；user_key 写入或为空兼容。',
    stepHints
  }]
}

function extractTestcaseMappingsFromHtml(html, filePath) {
  const fileName = path.basename(filePath)
  const meta = extractRequirementMetaFromHtml(html, fileName)
  const plain = htmlCellText(html)
  const globalSqlBlocks = extractMonitorSqlBlocks(html)
  const globalApiPoints = extractMonitorApiPoints(plain)
  const parsedCases = [...extractHtmlCasesArray(html), ...extractHtmlTableCases(html)]
  const seen = new Set()
  const cases = []
  for (const parsed of parsedCases) {
    if (!parsed?.id || seen.has(parsed.id)) continue
    seen.add(parsed.id)
    const steps = extractMonitorCaseSteps(parsed.markdown || '', parsed.id)
    const caseSql = extractMonitorSqlBlocks(parsed.markdown || '')
    const caseApi = extractMonitorApiPoints(parsed.markdown || '')
    const inferredPoints = inferHtmlCaseDatabaseWatchPoints(parsed, steps)
    // HTML 执行报告会把文档级 SQL 一并带进每个 case 的 markdown。对已识别的
    // user_medal 分表场景，只保留专属、可直接执行的落库核验，避免无关 SQL 抢占监测。
    const sqlPoints = inferredPoints.length
      ? inferredPoints
      : (caseSql.length ? caseSql : globalSqlBlocks).slice(0, 12)
    const watchPoints = [
      ...sqlPoints,
      ...caseApi.slice(0, 8),
    ].map((item) => ({
      ...item,
      stepHints: item.stepHints?.length ? item.stepHints : inferWatchPointStepHints(item, steps),
      expected: normalizeMonitorText(parsed.markdown || '', 500)
    }))
    cases.push({
      id: parsed.id,
      title: String(parsed.title || parsed.id).replace(new RegExp(`^${parsed.id}\\s*`, 'i'), '').trim() || parsed.id,
      priority: parsed.priority || '',
      layer: parsed.module || '',
      file: filePath,
      fileName,
      requirementId: meta.requirementId,
      requirementTitle: meta.requirementTitle,
      steps,
      watchPoints
    })
  }
  return {
    file: filePath,
    fileName,
    ...meta,
    cases,
    watchPoints: [...globalSqlBlocks, ...globalApiPoints],
    updatedAt: new Date().toISOString()
  }
}

function replaceMonitorSqlParams(sql, context, runtimeParams = {}) {
  const userId = String(context?.testerUserId || '').trim()
  const replacements = {
    uid: userId,
    userId,
    user_id: userId,
    memberId: userId,
    member_id: userId,
    platformUserId: userId,
    platform_user_id: userId,
    ...runtimeParams.values
  }
  return String(sql || '').replace(/:([A-Za-z_][A-Za-z0-9_]*)\b/g, (raw, key) => {
    if (Object.prototype.hasOwnProperty.call(replacements, key) && replacements[key]) return replacements[key]
    return raw
  })
}

function addMonitorRuntimeParam(params, key, value, source) {
  const normalizedKey = String(key || '').trim()
  if (!normalizedKey) return
  const text = String(value ?? '').trim()
  if (!text || text.length > 200) return
  if (Object.prototype.hasOwnProperty.call(params.values, normalizedKey)) return
  params.values[normalizedKey] = text
  params.sources[normalizedKey] = source
}

function flattenMonitorObjectParams(value, params, source, prefix = '') {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.slice(0, 5).forEach((item, index) => flattenMonitorObjectParams(item, params, `${source}[${index}]`, prefix))
    return
  }
  for (const [key, raw] of Object.entries(value)) {
    const fullKey = prefix ? `${prefix}.${key}` : key
    if (raw && typeof raw === 'object') {
      flattenMonitorObjectParams(raw, params, source, fullKey)
      continue
    }
    addMonitorRuntimeParam(params, key, raw, source)
    addMonitorRuntimeParam(params, fullKey, raw, source)
  }
}

function extractMonitorTextParams(text, params, source) {
  const raw = String(text || '')
  if (!raw.trim()) return
  try {
    flattenMonitorObjectParams(JSON.parse(raw), params, source)
  } catch {
    /* not json */
  }
  for (const match of raw.matchAll(/["']?([A-Za-z_][A-Za-z0-9_]*)["']?\s*[:=]\s*["']?([^"',&\s}]{1,120})/g)) {
    addMonitorRuntimeParam(params, match[1], match[2], source)
  }
}

function addMonitorParamAliases(params) {
  const aliases = {
    platformUserId: ['platform_user_id', 'userId', 'user_id', 'memberId', 'member_id', 'uid'],
    platform_user_id: ['platformUserId', 'userId', 'user_id', 'memberId', 'member_id', 'uid'],
    orderNo: ['order_no', 'orderNo', 'orderId', 'order_id'],
    order_no: ['orderNo', 'orderId', 'order_id'],
    subOrderNo: ['sub_order_no', 'subOrderNo', 'orderItemNo', 'order_item_no'],
    sub_order_no: ['subOrderNo', 'orderItemNo', 'order_item_no'],
    userKey: ['user_key', 'userKey'],
    user_key: ['userKey'],
    salesManId: ['sales_man_id', 'salesManId'],
    sales_man_id: ['salesManId'],
    traceId: ['trace_id', 'traceId'],
    trace_id: ['traceId'],
    eventName: ['event', 'eventName']
  }
  for (const [target, candidates] of Object.entries(aliases)) {
    if (params.values[target]) continue
    for (const candidate of candidates) {
      if (!params.values[candidate]) continue
      addMonitorRuntimeParam(params, target, params.values[candidate], `alias:${candidate}`)
      break
    }
  }
}

async function collectMonitorRuntimeParams(execution) {
  const params = { values: {}, sources: {} }
  const autoParams = execution?.autoContext?.runtimeParams
  if (autoParams && typeof autoParams === 'object') {
    for (const [key, value] of Object.entries(autoParams.values || {})) {
      addMonitorRuntimeParam(params, key, value, autoParams.sources?.[key] || 'execution.autoContext.runtimeParams')
    }
  }
  if (!execution?.id) return params
  try {
    const res = await fetch(`${NETWORK_WATCH_API_BASE}/api/executions/${encodeURIComponent(execution.id)}/evidence?limit=60`)
    if (!res.ok) return params
    const evidence = await res.json()
    for (const event of evidence?.events || []) {
      try {
        const url = new URL(String(event?.request?.url || ''), 'http://local.invalid')
        for (const [key, value] of url.searchParams.entries()) addMonitorRuntimeParam(params, key, value, `event:${event.id}:query`)
      } catch {
        /* ignore bad url */
      }
      flattenMonitorObjectParams(event?.request?.headersSummary || {}, params, `event:${event?.id}:request.headers`)
      flattenMonitorObjectParams(event?.response?.headersSummary || {}, params, `event:${event?.id}:response.headers`)
      extractMonitorTextParams(event?.request?.bodySnippet, params, `event:${event?.id}:request.body`)
      extractMonitorTextParams(event?.response?.bodySnippet, params, `event:${event?.id}:response.body`)
    }
  } catch {
    /* runtime params are best-effort */
  }
  const userId = String(execution?.testerUserId || '').trim()
  for (const key of ['uid', 'userId', 'user_id', 'memberId', 'member_id', 'platformUserId', 'platform_user_id']) {
    addMonitorRuntimeParam(params, key, userId, 'execution.testerUserId')
  }
  addMonitorParamAliases(params)
  return params
}

function unresolvedSqlParams(sql) {
  return [...String(sql || '').matchAll(/:([A-Za-z_][A-Za-z0-9_]*)\b/g)].map((item) => item[1])
}

function stableJsonHash(value) {
  return randomHash(JSON.stringify(value ?? null))
}

function randomHash(text) {
  let hash = 2166136261
  const source = String(text || '')
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

async function postNetworkWatchFinding(payload) {
  const upstream = await fetch(`${NETWORK_WATCH_API_BASE}/api/findings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {})
  })
  const text = await upstream.text()
  let data = {}
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    data = { raw: text }
  }
  if (!upstream.ok) {
    throw new Error(data?.error || `监测结果上报失败（HTTP ${upstream.status}）`)
  }
  return data
}

const NETWORK_WATCH_KB_SENSITIVE_KEY_RE = /token|cookie|authorization|password|passwd|secret|access[_-]?key|access[_-]?token|refresh[_-]?token|session|credential|sign/i

function networkWatchKnowledgeNotePath(execution) {
  const createdAt = Date.parse(execution?.createdAt || execution?.startedAt || '')
  const date = new Date(Number.isFinite(createdAt) ? createdAt : Date.now()).toISOString().slice(0, 10).replace(/-/g, '')
  const caseKey = safeKnowledgeCaseSlug(execution?.caseId || 'network_watch')
  const titleKey = safeKnowledgeCaseSlug(execution?.caseTitle || '实时主动监测').slice(0, 48)
  const executionKey = safeKnowledgeCaseSlug(execution?.id || randomHash(`${caseKey}_${titleKey}`)).slice(0, 28)
  return path.join(NETWORK_WATCH_KB_DIR, `${date}_${caseKey}_${titleKey}_${executionKey}.md`)
}

function redactNetworkWatchValue(key, value) {
  if (NETWORK_WATCH_KB_SENSITIVE_KEY_RE.test(String(key || ''))) return '<redacted>'
  if (value && typeof value === 'object') return redactNetworkWatchObject(value)
  return redactNetworkWatchText(value)
}

function redactNetworkWatchObject(value) {
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redactNetworkWatchObject(item))
  if (!value || typeof value !== 'object') return redactNetworkWatchText(value)
  const out = {}
  for (const [key, raw] of Object.entries(value)) {
    out[key] = redactNetworkWatchValue(key, raw)
  }
  return out
}

function redactNetworkWatchText(value) {
  let text = String(value ?? '')
  if (!text) return text
  text = text.replace(/(authorization\s*[:=]\s*bearer\s+)[^\s"',;}]+/gi, '$1<redacted>')
  text = text.replace(/((?:token|accessToken|access_token|refreshToken|refresh_token|password|passwd|secret|cookie|sessionId|session_id)\s*["']?\s*[:=]\s*["']?)[^"',;&\s}]+/gi, '$1<redacted>')
  text = text.replace(/((?:token|accessToken|access_token|refreshToken|refresh_token|password|passwd|secret|cookie|sessionId|session_id)=)[^&\s]+/gi, '$1<redacted>')
  return text.length > 900 ? `${text.slice(0, 900)}...` : text
}

function markdownValue(value, fallback = '-') {
  const text = String(value ?? '').trim()
  return text || fallback
}

function markdownCode(value, lang = 'json') {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? {}, null, 2)
  return `\`\`\`${lang}\n${String(text || '').replace(/```/g, '`\\`\\`')}\n\`\`\``
}

function networkWatchParseBodySnippet(snippet) {
  const raw = String(snippet || '').trim()
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') return redactNetworkWatchObject(parsed)
  } catch {
    /* snippet may be truncated or not JSON */
  }
  const out = {}
  for (const match of raw.matchAll(/["']?([A-Za-z_][A-Za-z0-9_]*)["']?\s*[:=]\s*["']?([^"',&\s}]{1,120})/g)) {
    out[match[1]] = redactNetworkWatchValue(match[1], match[2])
    if (Object.keys(out).length >= 30) break
  }
  return out
}

function networkWatchEventApiKnowledge(event) {
  const req = event?.request || {}
  const res = event?.response || {}
  let query = {}
  try {
    const parsed = new URL(String(req.url || req.path || ''), 'http://local.invalid')
    query = redactNetworkWatchObject(Object.fromEntries(parsed.searchParams.entries()))
  } catch {
    query = {}
  }
  return {
    id: event?.id || '',
    method: req.method || '',
    host: req.host || '',
    path: req.path || '',
    status: res.status || 0,
    latency: res.latency || 0,
    pageTitle: event?.context?.pageTitle || '',
    pageUrl: redactNetworkWatchText(event?.context?.pageUrl || ''),
    stepTitle: event?.context?.stepTitle || '',
    query,
    requestHeaders: redactNetworkWatchObject(req.headersSummary || {}),
    requestBodyParams: networkWatchParseBodySnippet(req.bodySnippet),
    responseBodyParams: networkWatchParseBodySnippet(res.bodySnippet),
    responseErrorType: res.errorType || '',
    endedAt: event?.timestamps?.endedAt || event?.timestamps?.startedAt || ''
  }
}

function networkWatchKnowledgeWatchPoint(point, index) {
  return {
    index: index + 1,
    kind: point?.kind || '',
    title: point?.title || '',
    table: point?.table || '',
    database: point?.database || '',
    expected: point?.expected || '',
    sql: point?.sql ? redactNetworkWatchText(point.sql) : ''
  }
}

async function fetchNetworkWatchExecutionEvidenceForKnowledge(executionId) {
  if (!executionId) return null
  try {
    const res = await fetch(`${NETWORK_WATCH_API_BASE}/api/executions/${encodeURIComponent(executionId)}/evidence?limit=120`)
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

function networkWatchIssueEvidenceSnapshot(evidence) {
  const events = Array.isArray(evidence?.events) ? evidence.events : []
  const findings = Array.isArray(evidence?.findings) ? evidence.findings : []
  const candidates = Array.isArray(evidence?.candidates) ? evidence.candidates : []
  return redactNetworkWatchObject({
    summary: evidence?.summary || {},
    events: events.slice(0, 30).map((event) => ({
      ...networkWatchEventApiKnowledge(event),
      source: event?.source || '',
      captureSource: event?.context?.captureSource || '',
      noiseReason: event?.context?.noiseReason || '',
      stepAutoMatched: event?.context?.stepAutoMatched || null
    })),
    findings: findings.slice(0, 30).map((finding) => ({
      id: finding?.id || '',
      source: finding?.source || '',
      severity: finding?.severity || '',
      title: finding?.title || '',
      summary: finding?.summary || '',
      stepIndex: finding?.stepIndex,
      stepTitle: finding?.stepTitle || '',
      expected: finding?.expected || '',
      evidence: finding?.evidence || {}
    })),
    candidates: candidates.slice(0, 20).map((candidate) => ({
      fingerprint: candidate?.fingerprint || '',
      severity: candidate?.severity || '',
      triggerRuleIds: candidate?.triggerRuleIds || [],
      stepIndex: candidate?.stepIndex,
      stepTitle: candidate?.stepTitle || ''
    }))
  })
}

function shouldProbeDatabaseForNetworkWatchIssue(execution, feedback, evidence) {
  if (execution?.status !== 'active' || !networkWatchExecutionHasRunnableSqlProbe(execution)) return false
  if (networkWatchExecutionStepNeedsDatabaseCheck(execution)) return true
  const events = Array.isArray(evidence?.events) ? evidence.events : []
  const hasError = events.some((event) => Number(event?.response?.status || 0) >= 500 || event?.response?.errorType)
  const hasWriteIntent = events.some(networkWatchBridgeEventLooksLikeWriteIntent)
  if (hasError || hasWriteIntent) return true
  return /(数据库|查库|库表|落库|落表|数据校验|数据不对|记录缺失|写入失败|db|sql|mysql)/i.test(String(feedback || ''))
}

function networkWatchIssueEvidenceFallback(execution, evidence, dbProbe) {
  const summary = evidence?.summary || {}
  const eventCount = Number(summary.events || 0)
  const findingCount = Number(summary.findings || 0)
  const dbText = dbProbe?.error
    ? `数据库核验未完成：${dbProbe.error}`
    : dbProbe
      ? `数据库核验已自动执行，新增发现 ${Array.isArray(dbProbe.findings) ? dbProbe.findings.length : 0} 条。`
      : '未触发额外数据库核验：当前步骤、流量和反馈均未形成需要查库的证据。'
  const codeLocation = eventCount || findingCount
    ? '代码检索未在限定时间内返回可靠定位。为避免臆测，本次不输出文件路径或根因结论。'
    : '当前没有接口、Whistle 流量或监测发现可作为检索线索，因此未启动代码检索，避免在全工作区盲猜。'
  return `结论\n当前无法从监测证据证实代码缺陷。该执行已采集 ${eventCount} 条关联流量、${findingCount} 条监测发现；${eventCount === 0 ? '尚未捕获到可用于定位调用链的接口或 Whistle 流量。' : '已有流量证据，但代码检索未在时限内完成。'}\n\n证据\n- 当前用例：${execution.caseId} ${execution.caseTitle}\n- 当前步骤：S${execution.currentStepIndex || '-'} ${execution.currentStepTitle || '未识别'}\n- ${dbText}\n\n代码定位\n${codeLocation}\n\n下一步验证\n继续执行一次与问题相关的操作，确保受监控 Chrome 或 Whistle 能采集到请求；随后再次提交反馈。若页面没有网络请求，请补充页面报错、traceId、任务标识或实际调用入口。`
}

function networkWatchIssueHasCodeSearchSignal(feedback, evidence) {
  const events = Array.isArray(evidence?.events) ? evidence.events : []
  const findings = Array.isArray(evidence?.findings) ? evidence.findings : []
  if (events.length || findings.length) return true
  return /(traceId|trace_id|\/api\/|HTTP\s*\d{3}|异常码|错误码|stack|exception)/i.test(String(feedback || ''))
}

async function analyzeNetworkWatchExecutionIssue(executionId, feedback) {
  const evidence = await fetchNetworkWatchExecutionEvidenceForKnowledge(executionId)
  const execution = evidence?.execution
  if (!execution?.id || String(execution.id) !== String(executionId)) {
    throw new Error('未找到对应的监测执行或执行证据已过期')
  }

  let dbProbe = null
  const shouldProbeDatabase = shouldProbeDatabaseForNetworkWatchIssue(execution, feedback, evidence)
  if (shouldProbeDatabase) {
    try {
      dbProbe = await runNetworkWatchDbProbe()
    } catch (e) {
      dbProbe = { error: e instanceof Error ? e.message : String(e) }
    }
  }

  const refreshedEvidence = await fetchNetworkWatchExecutionEvidenceForKnowledge(executionId) || evidence
  const map = await readRequirementCaseMap()
  const mapping = findRequirementCaseMapping(map, {
    mappingId: execution.requirementCaseMappingId,
    caseId: execution.caseId,
    caseFile: execution.caseFile
  })
  const testcase = redactNetworkWatchObject({
    caseId: execution.caseId,
    caseTitle: execution.caseTitle,
    requirementId: execution.requirementId || mapping?.requirementId || '',
    requirementTitle: execution.requirementTitle || mapping?.requirementTitle || '',
    currentStep: {
      index: execution.currentStepIndex,
      title: execution.currentStepTitle || ''
    },
    steps: mapping?.steps || execution.steps || [],
    watchPoints: mapping?.watchPoints || execution.watchPoints || []
  })
  const evidenceSnapshot = networkWatchIssueEvidenceSnapshot(refreshedEvidence)
  const dbSummary = dbProbe
    ? redactNetworkWatchObject({
      message: dbProbe.message || '',
      error: dbProbe.error || '',
      probes: dbProbe.probes || [],
      findings: dbProbe.findings || []
    })
    : { skipped: '当前问题与步骤、流量均未显示需要额外查库，保留已有数据库证据' }
  const prompt = `你是测试问题诊断助手。开始前必须完整读取并遵守 ${path.join(MANUAL_TEST_COPILOT_DIR, 'SKILL.md')}。用户在实时监测执行中反馈了问题。请基于下列已脱敏的用例、流量抓包（可能来自 Whistle）、自动数据库探针和监测发现，结合工作区真实代码进行排查。

用户反馈：
${redactNetworkWatchText(feedback)}

用例上下文：
${truncateContext(JSON.stringify(testcase, null, 2), 24000)}

监测证据：
${truncateContext(JSON.stringify(evidenceSnapshot, null, 2), 48000)}

本次自动数据库核验：
${truncateContext(JSON.stringify(dbSummary, null, 2), 24000)}

要求：
1. 先使用 rg 等方式在当前工作区实际检索与接口 path、SQL 表名、领域关键词相关的代码；不要臆测不存在的代码。
2. 流量里 captureSource=whistle 表示代理抓包，source=browser_cdp 表示浏览器证据。数据库探针仅在当前执行存在可执行 SQL 监测点时自动触发。
3. 区分“已证实”“高概率”“尚缺证据”，不能把缺失证据写成根因。
4. 不要执行会写入业务数据的命令或接口。
5. 检索总时限约 60 秒；最多执行 3 次 rg，不运行测试、构建、安装依赖或全仓库无关键词扫描。没有足够的接口 path、表名或领域关键词时，明确说明无法可靠定位。
6. 用中文输出，按以下紧凑结构：\n结论\n证据\n代码定位\n下一步验证。每个代码定位给相对路径和关键函数/类/接口；没有定位到时明确说明。
`
  let analysis = ''
  let codeAnalysisError = ''
  const codeAnalysisSkipped = !networkWatchIssueHasCodeSearchSignal(feedback, refreshedEvidence)
  if (codeAnalysisSkipped) {
    analysis = networkWatchIssueEvidenceFallback(execution, refreshedEvidence, dbProbe)
  } else {
    try {
      const result = await runCodexExec({
        prompt,
        cwd: WORKSPACE_ROOT,
        timeoutMs: 90000
      })
      analysis = result.text || '代码诊断未返回文本结果'
    } catch (e) {
      codeAnalysisError = e instanceof Error ? e.message : String(e)
      analysis = networkWatchIssueEvidenceFallback(execution, refreshedEvidence, dbProbe)
    }
  }
  return {
    executionId: execution.id,
    analysis,
    evidenceSummary: {
      ...(refreshedEvidence?.summary || {}),
      dbProbeTriggered: Boolean(dbProbe && !dbProbe.error),
      dbProbeError: dbProbe?.error || '',
      codeAnalysisError,
      codeAnalysisSkipped
    }
  }
}

function buildNetworkWatchExecutionKnowledgeMarkdown(execution, { reason = 'execution-start', evidence = null, probes = [], findings = [] } = {}) {
  const userIdRange = execution?.userIdRange || networkWatchTestUserRange()
  const events = Array.isArray(evidence?.events) ? evidence.events : []
  const evidenceFindings = Array.isArray(evidence?.findings) ? evidence.findings : []
  const allFindings = [...evidenceFindings, ...(Array.isArray(findings) ? findings : [])]
  const apiKnowledge = events.map(networkWatchEventApiKnowledge).slice(0, 30)
  const pageKnowledge = apiKnowledge
    .filter((item) => item.pageTitle || item.pageUrl || item.stepTitle)
    .map((item) => ({
      pageTitle: item.pageTitle,
      pageUrl: item.pageUrl,
      stepTitle: item.stepTitle,
      api: `${item.method} ${item.path}`.trim(),
      status: item.status
    }))
    .slice(0, 20)
  const watchPoints = (Array.isArray(execution?.watchPoints) ? execution.watchPoints : [])
    .map(networkWatchKnowledgeWatchPoint)
  const sqlWatchPoints = watchPoints.filter((item) => item.kind === 'sql' || item.sql)
  const logProbes = allFindings
    .map((item) => item?.evidence?.logProbe)
    .filter(Boolean)
    .map((item) => ({
      order: item.order || '',
      reason: item.reason || '',
      queryTerms: redactNetworkWatchObject(item.queryTerms || []),
      appCandidates: item.appCandidates || [],
      searchUrls: redactNetworkWatchObject(item.searchUrls || [])
    }))
  const knowledgeJson = {
    version: 1,
    type: 'network_watch_execution_knowledge',
    capturedAt: new Date().toISOString(),
    reason,
    execution: {
      id: execution?.id || '',
      caseId: execution?.caseId || '',
      caseTitle: execution?.caseTitle || '',
      requirementId: execution?.requirementId || '',
      requirementTitle: execution?.requirementTitle || '',
      testerUserId: execution?.testerUserId || '',
      userIdRange,
      currentStepId: execution?.currentStepId || '',
      currentStepIndex: execution?.currentStepIndex,
      currentStepTitle: execution?.currentStepTitle || '',
      mappingSource: execution?.mappingSource || ''
    },
    pageKnowledge,
    apiKnowledge,
    watchPoints,
    dbProbe: {
      probes: Array.isArray(probes) ? probes.map((item) => redactNetworkWatchObject(item)).slice(0, 30) : [],
      findings: allFindings.map((item) => ({
        id: item?.id || '',
        source: item?.source || '',
        severity: item?.severity || '',
        title: item?.title || '',
        summary: item?.summary || '',
        classification: item?.evidence?.classification || ''
      })).slice(0, 30)
    },
    logProbes
  }
  const apiLines = apiKnowledge.length
    ? apiKnowledge.map((item) => `- \`${item.method || '-'} ${item.path || '-'}\` · status=${item.status || '-'} · host=${item.host || '-'} · page=${markdownValue(item.pageTitle)}`).join('\n')
    : '- 暂无已绑定接口流量；execution 启动后会先写入基础用例信息，绑定流量后覆盖补全。'
  const dbLines = sqlWatchPoints.length
    ? sqlWatchPoints.map((item) => `- **${markdownValue(item.title, `SQL 监测点 ${item.index}`)}** · table=${markdownValue(item.table)} · database=${markdownValue(item.database)} · expected=${markdownValue(item.expected)}`).join('\n')
    : '- 当前 execution 没有 SQL 监测点。'
  const findingLines = allFindings.length
    ? allFindings.map((item) => `- **${markdownValue(item?.severity)}** · ${markdownValue(item?.title)}：${markdownValue(item?.summary)}`).join('\n')
    : '- 暂无 DB/流量发现。'
  const logLines = logProbes.length
    ? logProbes.map((item, index) => `- logProbe ${index + 1} · ${markdownValue(item.order)} · app=${markdownValue((item.appCandidates || []).join(', '))}`).join('\n')
    : '- 暂无日志补证；仅在 DB 异常或探测失败后生成。'
  return `# ${markdownValue(execution?.caseId, '实时主动监测')} ${markdownValue(execution?.caseTitle, '执行知识沉淀')}

> [!abstract] 一页纵览
> - **主题：** 手动覆盖测试监测执行沉淀
> - **用例：** ${markdownValue(execution?.caseId)} / ${markdownValue(execution?.caseTitle)}
> - **需求：** ${markdownValue(execution?.requirementId)} / ${markdownValue(execution?.requirementTitle)}
> - **测试用户：** ${markdownValue(execution?.testerUserId)}（范围 ${userIdRange.start}-${userIdRange.end}）
> - **状态：** ${markdownValue(execution?.status)}

> [!tip] 复用要诀
> 下次启用监测时，优先复用本笔记里的页面线索、接口 path、query/body 顶层参数和 SQL 监测点；真实 token、cookie、password 统一使用占位或重新从环境获取。

---

## 页面知识

${pageKnowledge.length ? pageKnowledge.map((item) => `- **${markdownValue(item.pageTitle, '未知页面')}** · step=${markdownValue(item.stepTitle)} · api=\`${markdownValue(item.api)}\` · status=${markdownValue(item.status)}`).join('\n') : '- 暂无页面标题或页面 URL 信号；等待绑定流量后补全。'}

## 接口与参数

${apiLines}

${markdownCode(apiKnowledge, 'json')}

## DB 监测点

${dbLines}

${sqlWatchPoints.map((item) => item.sql ? `### ${markdownValue(item.title, `SQL 监测点 ${item.index}`)}\n\n${markdownCode(item.sql, 'sql')}` : '').filter(Boolean).join('\n\n') || ''}

## Findings 与日志补证

${findingLines}

${logLines}

## 待澄清

> [!question]
> - 若接口参数缺少业务 ID、订单号、traceId 或当前步骤信息，需要在用例映射 watchPoints / stepHints 中补齐。

## 页面知识 JSON 镜像

${markdownCode(knowledgeJson, 'page-knowledge-json')}
`
}

async function writeNetworkWatchExecutionKnowledge(execution, options = {}) {
  if (!NETWORK_WATCH_KB_ENABLED || !execution?.id) return null
  const notePath = networkWatchKnowledgeNotePath(execution)
  const evidence = options.evidence || await fetchNetworkWatchExecutionEvidenceForKnowledge(execution.id)
  const markdown = buildNetworkWatchExecutionKnowledgeMarkdown(execution, {
    ...options,
    evidence
  })
  await mkdir(path.dirname(notePath), { recursive: true })
  await writeFile(notePath, markdown, 'utf8')
  return { path: notePath, evidenceSummary: evidence?.summary || null }
}

async function readNetworkWatchReportSelection() {
  try {
    if (!existsSync(NETWORK_WATCH_REPORT_SELECTION_PATH)) return null
    const data = JSON.parse(await readFile(NETWORK_WATCH_REPORT_SELECTION_PATH, 'utf8'))
    return data && typeof data === 'object' ? data : null
  } catch {
    return null
  }
}

async function writeNetworkWatchReportSelection(body) {
  const caseId = String(body?.caseId || '').trim()
  if (!caseId) throw new Error('caseId 不能为空')
  const payload = {
    caseId,
    caseTitle: String(body?.caseTitle || '').trim(),
    module: String(body?.module || '').trim(),
    priority: String(body?.priority || '').trim(),
    checked: body?.checked === false ? false : true,
    reportTitle: String(body?.reportTitle || '').trim(),
    reportUrl: String(body?.reportUrl || '').trim(),
    source: String(body?.source || 'testcase-html-report').trim(),
    selectedAt: new Date().toISOString()
  }
  await mkdir(path.dirname(NETWORK_WATCH_REPORT_SELECTION_PATH), { recursive: true })
  await writeFile(NETWORK_WATCH_REPORT_SELECTION_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  return payload
}

function reportSelectionFileName(selection) {
  const rawUrl = String(selection?.reportUrl || '').trim()
  if (!rawUrl) return ''
  try {
    const parsed = new URL(rawUrl)
    return decodeURIComponent(parsed.searchParams.get('name') || path.basename(parsed.pathname)).trim()
  } catch {
    try {
      return decodeURIComponent(path.basename(rawUrl.split(/[?#]/)[0])).trim()
    } catch {
      return path.basename(rawUrl.split(/[?#]/)[0]).trim()
    }
  }
}

async function syncNetworkWatchReportSelection(selection) {
  if (!selection?.checked) return { execution: null, switched: false, reason: 'unchecked' }
  // 勾选 HTML 用例即视为一次新的监测配置，不能继续使用之前页面加载时的旧索引。
  const map = await readRequirementCaseMap({ refresh: true })
  const fileName = reportSelectionFileName(selection)
  const mapping = findRequirementCaseMapping(map, {
    caseId: selection.caseId,
    fileName,
    caseTitle: selection.caseTitle
  })
  if (!mapping) {
    return { execution: null, switched: false, reason: 'mapping-not-found', fileName }
  }

  const currentResponse = await fetch(`${NETWORK_WATCH_API_BASE}/api/executions/current`)
  if (!currentResponse.ok) throw new Error(`读取当前监测执行失败（HTTP ${currentResponse.status}）`)
  const current = (await currentResponse.json())?.current || null
  const sameCase = current
    && current.caseId === mapping.caseId
    && String(current.caseFile || '') === String(mapping.file || '')
  if (sameCase) return { execution: current, switched: false, reason: 'already-active', mapping }

  if (current?.id) {
    const finishResponse = await fetch(`${NETWORK_WATCH_API_BASE}/api/executions/${encodeURIComponent(current.id)}/finish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'cancelled' })
    })
    if (!finishResponse.ok) throw new Error(`结束旧监测执行失败（HTTP ${finishResponse.status}）`)
  }

  const started = await startNetworkWatchExecutionFromMapping({
    caseId: mapping.caseId,
    caseTitle: mapping.caseTitle,
    caseFile: mapping.file,
    requirementId: mapping.requirementId,
    requirementTitle: mapping.requirementTitle,
    steps: mapping.steps || [],
    currentStepId: mapping.steps?.[0]?.id,
    currentStepIndex: mapping.steps?.[0]?.index,
    currentStepTitle: mapping.steps?.[0]?.title,
    watchPoints: mapping.watchPoints || [],
    userIdRange: networkWatchTestUserRange(),
    mappingSource: 'testcase-html-report-selection'
  })
  if (started.status < 200 || started.status >= 300) {
    throw new Error(started.payload?.error || `启动监测执行失败（HTTP ${started.status}）`)
  }
  return { execution: started.payload, switched: true, reason: 'started', mapping }
}

function monitorFindingId(execution, point, kind) {
  const stepKey = execution?.currentStepId || execution?.currentStepIndex || ''
  return `finding_${randomHash([execution?.id || '', stepKey, kind, point?.title || '', point?.sql || '', point?.table || ''].join('|'))}`
}

function executionCurrentStepPayload(execution) {
  return {
    stepId: execution?.currentStepId,
    stepIndex: execution?.currentStepIndex,
    stepTitle: execution?.currentStepTitle
  }
}

function monitorStepTokens(value) {
  const text = String(value || '').toLowerCase()
  const raw = text.match(/[\u4e00-\u9fff]{2,}|[a-z0-9_/-]{3,}/g) || []
  const stopWords = new Set(['点击', '进入', '查看', '页面', '完成', '验证', '接口', '请求', '用户', '状态', '数据', '核验', 'select', 'where', 'from', 'limit'])
  return [...new Set(raw)]
    .map((token) => token.replace(/^\/+|\/+$/g, ''))
    .filter((token) => token.length >= 2 && !stopWords.has(token))
    .slice(0, 24)
}

function monitorCurrentStep(execution) {
  const steps = Array.isArray(execution?.steps) ? execution.steps : []
  if (!steps.length) return null
  if (execution.currentStepId) {
    const byId = steps.find((step) => step.id === execution.currentStepId)
    if (byId) return byId
  }
  if (execution.currentStepIndex) {
    const byIndex = steps.find((step) => step.index === execution.currentStepIndex)
    if (byIndex) return byIndex
  }
  return null
}

function scoreSqlPointForStep(point, step) {
  if (!step) return { score: 0, reasons: [] }
  const haystack = [
    point?.title,
    point?.database,
    point?.table,
    point?.expected,
    point?.sql
  ].join('\n').toLowerCase()
  const reasons = []
  let score = 0
  const titleTokens = monitorStepTokens(step.title)
  const actionTokens = monitorStepTokens(step.action)
  const expectedTokens = monitorStepTokens(step.expected)
  for (const token of titleTokens) {
    if (haystack.includes(token)) {
      score += token.length >= 6 ? 4 : 3
      reasons.push(`step-title:${token}`)
    }
  }
  for (const token of actionTokens) {
    if (haystack.includes(token)) {
      score += token.length >= 6 ? 3 : 2
      reasons.push(`step-action:${token}`)
    }
  }
  for (const token of expectedTokens) {
    if (haystack.includes(token)) {
      score += token.length >= 6 ? 4 : 3
      reasons.push(`step-expected:${token}`)
    }
  }
  return { score, reasons: [...new Set(reasons)].slice(0, 8) }
}

function selectSqlPointsForCurrentStep(execution, sqlPoints) {
  const currentStep = monitorCurrentStep(execution)
  const all = sqlPoints.map((point, index) => ({ point, originalIndex: index, score: 0, reasons: [] }))
  if (!currentStep || !all.length) {
    return {
      selected: all,
      scope: 'all',
      currentStep,
      reason: currentStep ? 'no-sql-points' : 'no-current-step',
      total: all.length,
      selectedCount: all.length
    }
  }
  const hinted = all
    .map((item) => {
      const hints = Array.isArray(item.point.stepHints) ? item.point.stepHints : []
      const hit = hints.find((hint) => hint.stepId === currentStep.id || hint.stepIndex === currentStep.index)
      return hit
        ? {
            ...item,
            score: Number(hit.score || 1),
            reasons: Array.isArray(hit.reasons) ? hit.reasons.map((reason) => `hint:${reason}`) : ['hint:step']
          }
        : null
    })
    .filter(Boolean)
  const hintableCount = all.filter((item) => Array.isArray(item.point.stepHints) && item.point.stepHints.length).length
  if (hinted.length && hinted.length < all.length) {
    return {
      selected: hinted,
      scope: 'step',
      currentStep,
      reason: 'watch-point-step-hints',
      total: all.length,
      selectedCount: hinted.length,
      scores: hinted.map(({ originalIndex, score, reasons }) => ({ originalIndex, score, reasons })).slice(0, 8)
    }
  }
  if (hintableCount && !hinted.length) {
    const scored = all
      .map((item) => ({ ...item, ...scoreSqlPointForStep(item.point, currentStep) }))
      .sort((a, b) => b.score - a.score || a.originalIndex - b.originalIndex)
    const selected = scored
      .filter((item) => item.score >= Math.max(4, (scored[0]?.score || 0) - 3))
      .sort((a, b) => a.originalIndex - b.originalIndex)
    const best = scored[0]
    const runnerUp = scored[1]
    const confident = best && best.score >= 4 && (!runnerUp || best.score - runnerUp.score >= 2)
    if (confident && selected.length && selected.length < all.length) {
      return {
        selected,
        scope: 'step',
        currentStep,
        reason: 'matched-current-step-without-hints',
        total: all.length,
        selectedCount: selected.length,
        scores: scored.map(({ originalIndex, score, reasons }) => ({ originalIndex, score, reasons })).slice(0, 8)
      }
    }
    return {
      selected: [],
      scope: 'step',
      currentStep,
      reason: 'current-step-no-sql-watchpoint',
      total: all.length,
      selectedCount: 0,
      scores: scored.map(({ originalIndex, score, reasons }) => ({ originalIndex, score, reasons })).slice(0, 8)
    }
  }
  const scored = all
    .map((item) => ({ ...item, ...scoreSqlPointForStep(item.point, currentStep) }))
    .sort((a, b) => b.score - a.score || a.originalIndex - b.originalIndex)
  const best = scored[0]
  const runnerUp = scored[1]
  const confident = best && best.score >= 4 && (!runnerUp || best.score - runnerUp.score >= 2 || best.score >= 8)
  if (!confident) {
    return {
      selected: all,
      scope: 'all',
      currentStep,
      reason: 'low-confidence-step-sql-match',
      total: all.length,
      selectedCount: all.length,
      scores: scored.map(({ originalIndex, score, reasons }) => ({ originalIndex, score, reasons })).slice(0, 8)
    }
  }
  const selected = scored
    .filter((item) => item.score >= Math.max(3, best.score - 3))
    .sort((a, b) => a.originalIndex - b.originalIndex)
  return {
    selected,
    scope: 'step',
    currentStep,
    reason: 'matched-current-step',
    total: all.length,
    selectedCount: selected.length,
    scores: scored.map(({ originalIndex, score, reasons }) => ({ originalIndex, score, reasons })).slice(0, 8)
  }
}

function sqlSelectionEvidence(selection) {
  return {
    scope: selection?.scope || 'all',
    reason: selection?.reason || '',
    total: selection?.total || 0,
    selectedCount: selection?.selectedCount || 0,
    currentStep: selection?.currentStep
      ? {
          id: selection.currentStep.id,
          index: selection.currentStep.index,
          title: selection.currentStep.title
        }
      : null,
    scores: selection?.scores || []
  }
}

function classifyDbProbeIssue(probe, renderedSql, unresolved = []) {
  const error = String(probe?.error || '').trim()
  const databaseSource = String(probe?.databaseSource || '').trim()
  const unresolvedParams = Array.isArray(unresolved) ? unresolved : []
  const lowerError = error.toLowerCase()
  const lowerSource = databaseSource.toLowerCase()

  if (unresolvedParams.length) {
    return {
      classification: 'monitor_param_missing',
      classificationLabel: '监测参数缺失',
      classificationReason: `SQL 占位符未替换：${unresolvedParams.map((item) => `:${item}`).join(', ')}`,
      actionableOwner: 'monitor_config',
      severity: 'low',
      titleKind: '监测配置需补齐'
    }
  }
  if (lowerSource.startsWith('table-not-found:')) {
    return {
      classification: 'monitor_table_not_found',
      classificationLabel: '库表未识别',
      classificationReason: `未在当前 MySQL 连接可见 schema 中找到表：${databaseSource.replace(/^table-not-found:/i, '')}`,
      actionableOwner: 'monitor_config',
      severity: 'low',
      titleKind: '监测配置/环境需处理'
    }
  }
  if (lowerSource.startsWith('ambiguous-table:')) {
    return {
      classification: 'monitor_database_ambiguous',
      classificationLabel: '库名不唯一',
      classificationReason: '同名表存在于多个库，监测点需要显式声明 database。',
      actionableOwner: 'monitor_config',
      severity: 'low',
      titleKind: '监测配置需补齐'
    }
  }
  if (lowerSource.startsWith('schema-lookup-error:')) {
    return {
      classification: 'db_environment',
      classificationLabel: '数据库环境异常',
      classificationReason: databaseSource.replace(/^schema-lookup-error:/i, '') || '查询 INFORMATION_SCHEMA 失败。',
      actionableOwner: 'environment',
      severity: 'low',
      titleKind: '数据库环境需处理'
    }
  }
  if (lowerSource === 'missing-table' || /未识别 sql 所属库名|未识别 SQL 所属库名/i.test(error)) {
    return {
      classification: 'monitor_database_missing',
      classificationLabel: '库名缺失',
      classificationReason: '监测 SQL 未声明库名，且无法从表名或环境配置推断。',
      actionableOwner: 'monitor_config',
      severity: 'low',
      titleKind: '监测配置需补齐'
    }
  }
  if (/access denied|er_access_denied|econnrefused|etimedout|timeout|enotfound|handshake|unknown database|too many connections|connection/i.test(error)) {
    return {
      classification: 'db_environment',
      classificationLabel: '数据库环境异常',
      classificationReason: error,
      actionableOwner: 'environment',
      severity: 'low',
      titleKind: '数据库环境需处理'
    }
  }
  if (/syntax|parse|er_parse_error|only select|read-only|not allowed|denied.*select|permission/i.test(error)) {
    return {
      classification: 'monitor_sql_invalid',
      classificationLabel: '监测 SQL 不可执行',
      classificationReason: error,
      actionableOwner: 'monitor_config',
      severity: 'low',
      titleKind: '监测 SQL 需修正'
    }
  }
  return {
    classification: 'monitor_probe_error',
    classificationLabel: '监测探测异常',
    classificationReason: error || `SQL 未能执行：${String(renderedSql || '').slice(0, 160)}`,
    actionableOwner: 'environment',
    severity: 'low',
    titleKind: '监测探测需处理'
  }
}

function uniqueMonitorValues(values, limit = 12) {
  const seen = new Set()
  const result = []
  for (const raw of values || []) {
    const text = String(raw ?? '').trim()
    if (!text || text.length < 3 || text.length > 160) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(text)
    if (result.length >= limit) break
  }
  return result
}

function lpaasLogEnv() {
  return String(process.env.NETWORK_WATCH_LOG_ENV || process.env.AGENT_UI_ENV || 'sit')
    .trim()
    .toLowerCase()
}

function lpaasLogTimeRange() {
  const lookbackMinutes = Math.max(1, Math.min(120, Number(process.env.NETWORK_WATCH_LPAAS_LOG_LOOKBACK_MINUTES || 15) || 15))
  const end = new Date()
  const start = new Date(end.getTime() - lookbackMinutes * 60_000)
  const format = (date) => {
    const pad = (value) => String(value).padStart(2, '0')
    return [
      date.getFullYear(),
      '-',
      pad(date.getMonth() + 1),
      '-',
      pad(date.getDate()),
      '+',
      pad(date.getHours()),
      ':',
      pad(date.getMinutes()),
      ':',
      pad(date.getSeconds())
    ].join('')
  }
  return {
    lookbackMinutes,
    startTime: format(start),
    endTime: format(end)
  }
}

function quoteLpaasMessageTerm(value) {
  return String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function buildLpaasMessageQuery(terms) {
  const selected = uniqueMonitorValues(terms, 5)
  if (!selected.length) return { terms: [], query: '', encodedQuery: '' }
  const query = selected.map((term) => `message:"${quoteLpaasMessageTerm(term)}"`).join(' or ')
  return {
    terms: selected,
    query,
    encodedQuery: encodeURIComponent(query).replace(/%3A/g, ':')
  }
}

function extractLpaasLogTerms(execution, point, runtimeParams, renderedSql = '') {
  const values = runtimeParams?.values || {}
  const priorityKeys = [
    'traceId',
    'trace_id',
    'subOrderNo',
    'sub_order_no',
    'orderNo',
    'order_no',
    'orderId',
    'order_id',
    'userKey',
    'user_key',
    'salesManId',
    'sales_man_id',
    'platformUserId',
    'platform_user_id',
    'userId',
    'user_id',
    'memberId',
    'member_id',
    'uid'
  ]
  const terms = []
  for (const key of priorityKeys) {
    const value = String(values[key] || '').trim()
    if (value) terms.push(value)
  }
  const userId = String(execution?.testerUserId || '').trim()
  if (userId) terms.push(userId)
  const sqlText = String(renderedSql || '')
  for (const match of sqlText.matchAll(/'([^']{4,120})'|"([^"]{4,120})"|(\b18519\d{2}\b|\b[A-Z][A-Z0-9_-]{5,}\b)/g)) {
    terms.push(match[1] || match[2] || match[3])
  }
  const contextText = [
    point?.title,
    point?.expected,
    execution?.caseId,
    execution?.caseTitle,
    execution?.currentStepTitle
  ].join('\n')
  for (const match of contextText.matchAll(/\b(?:traceId|trace_id|orderNo|order_no|subOrderNo|sub_order_no|userKey|salesManId)\s*[=:：]\s*([A-Za-z0-9_-]{4,120})/gi)) {
    terms.push(match[1])
  }
  return uniqueMonitorValues(terms, 10)
}

function inferLpaasAppCandidates(execution, point) {
  const text = [
    point?.title,
    point?.expected,
    point?.sql,
    point?.table,
    execution?.requirementTitle,
    execution?.caseTitle,
    execution?.currentStepTitle
  ].join('\n').toLowerCase()
  const candidates = []
  const add = (name, pattern) => {
    if (pattern.test(text)) candidates.push(name)
  }
  add('consumer-gateway', /\bconsumer-gateway\b|\bgateway\b|网关/)
  add('member-order', /\bmember-order\b|member_order|订单|order/)
  add('selling', /\bselling\b|分销|sales/)
  add('lefit-prize', /\blefit-prize\b|奖品|抽奖|prize/)
  add('lefit-operation', /\blefit-operation\b|运营|operation/)
  add('member', /\bmember\b|会员/)
  return uniqueMonitorValues(candidates, 6)
}

function parseLpaasAppMap() {
  const raw = String(process.env.NETWORK_WATCH_LPAAS_APP_MAP_JSON || process.env.LPAAS_APP_MAP_JSON || '').trim()
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function findLpaasAppConfig(appMap, env, appName) {
  if (!appMap || !appName) return null
  const envMap = appMap[env] || appMap[String(env || '').toUpperCase()] || appMap.default || appMap
  const item = envMap?.[appName] || envMap?.[appName.replace(/-/g, '_')] || appMap?.[appName]
  if (!item || typeof item !== 'object') return null
  const appId = String(item.appId || item.id || '').trim()
  const storeId = String(item.storeId || item.logStoreId || item.logId || '').trim()
  return appId && storeId ? { appId, storeId, source: 'NETWORK_WATCH_LPAAS_APP_MAP_JSON' } : null
}

function lpaasLogBaseUrl() {
  const raw = String(process.env.NETWORK_WATCH_LPAAS_BASE_URL || process.env.LPAAS_BASE_URL || 'https://lpaas.leoao-inc.com/api/edas/')
  return raw.endsWith('/') ? raw : `${raw}/`
}

function buildLpaasLogSearchUrl({ appConfig, query, timeRange, internal = 30000 }) {
  if (!appConfig?.appId || !appConfig?.storeId || !query) return ''
  const url = new URL('log/search', lpaasLogBaseUrl())
  url.searchParams.set('startTime', timeRange.startTime)
  url.searchParams.set('endTime', timeRange.endTime)
  url.searchParams.set('internal', String(internal))
  url.searchParams.set('appId', appConfig.appId)
  url.searchParams.set('storeId', appConfig.storeId)
  url.searchParams.set('query', query)
  url.searchParams.set('desc', 'false')
  url.searchParams.set('analysis', 'false')
  return url.toString()
}

function summarizeLpaasLogPayload(payload) {
  const records = []
  const visit = (value, depth = 0) => {
    if (!value || depth > 4 || records.length >= 3) return
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1)
      return
    }
    if (typeof value !== 'object') return
    const message = value.message || value.msg || value.content || value.log || value.body || value.text
    if (message) records.push(compactText(String(message), 300))
    for (const key of ['records', 'logs', 'data', 'result', 'list']) visit(value[key], depth + 1)
  }
  visit(payload)
  const count =
    Number(payload?.result?.total ?? payload?.result?.count ?? payload?.total ?? payload?.count ?? payload?.data?.total ?? records.length) || records.length
  return {
    ok: true,
    count,
    samples: records
  }
}

async function fetchLpaasLogProbeResult({ env, appName, appConfig, query, timeRange }) {
  const token = String(process.env.NETWORK_WATCH_LPAAS_ACCESS_TOKEN || process.env.LPAAS_ACCESS_TOKEN || '').trim()
  const searchUrl = buildLpaasLogSearchUrl({ appConfig, query, timeRange })
  if (!appConfig?.appId || !appConfig?.storeId) {
    return { attempted: false, status: 'missing_app_config', message: '未配置 appId/logStoreId，已生成查询建议。' }
  }
  if (!searchUrl) {
    return { attempted: false, status: 'missing_search_url', message: '日志查询 URL 构造失败。' }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    const headers = token ? { 'X-Access-Token': token, 'x-access-token': token } : {}
    const res = await fetch(searchUrl, { headers, signal: controller.signal })
    const text = await res.text()
    let payload = null
    try {
      payload = text ? JSON.parse(text) : null
    } catch {
      payload = null
    }
    if (!res.ok) {
      return {
        attempted: true,
        status: 'http_error',
        httpStatus: res.status,
        message: `LPaas 日志查询失败（HTTP ${res.status}）`
      }
    }
    return {
      attempted: true,
      status: 'ok',
      httpStatus: res.status,
      appName,
      appConfigSource: appConfig.source || '',
      searchUrl,
      ...summarizeLpaasLogPayload(payload || { raw: text })
    }
  } catch (e) {
    return {
      attempted: true,
      status: 'request_error',
      message: e instanceof Error ? e.message : String(e)
    }
  } finally {
    clearTimeout(timer)
  }
}

async function buildNetworkWatchLogProbe(execution, point, runtimeParams, renderedSql, reason) {
  const env = lpaasLogEnv()
  const terms = extractLpaasLogTerms(execution, point, runtimeParams, renderedSql)
  const queryInfo = buildLpaasMessageQuery(terms)
  const appCandidates = inferLpaasAppCandidates(execution, point)
  const timeRange = lpaasLogTimeRange()
  const appMap = parseLpaasAppMap()
  const appCandidateConfigs = appCandidates.map((appName) => ({
    appName,
    appConfig: findLpaasAppConfig(appMap, env, appName)
  }))
  const searchUrlTemplates = appCandidates.map((appName) => ({
    appName,
    compatibleWith: 'MessageLogComponent.fetchMessageLog(env, appname, message)',
    query: queryInfo.query
  }))
  const searchUrls = appCandidateConfigs
    .map(({ appName, appConfig }) => ({
      appName,
      appConfigSource: appConfig?.source || '',
      url: buildLpaasLogSearchUrl({ appConfig, query: queryInfo.query, timeRange })
    }))
    .filter((item) => item.url)
  const probe = {
    enabled: Boolean(queryInfo.query),
    reason,
    env,
    order: 'db_probe_first_then_lpaas_log',
    queryTerms: queryInfo.terms,
    query: queryInfo.query,
    encodedQuery: queryInfo.encodedQuery,
    appCandidates,
    timeRange,
    status: queryInfo.query ? 'prepared' : 'missing_query_terms',
    searchUrlTemplates,
    searchUrls,
    source: 'ops-mcp-server.MessageLogComponent-compatible',
    reference: {
      messageLogComponent: '/Users/wangchengjun/Desktop/freenomwork/biefen/ops-mcp-server/src/main/java/com/lefit/mcp/ops/components/MessageLogComponent.java',
      lpaasLogComponent: '/Users/wangchengjun/Desktop/freenomwork/biefen/ops-mcp-server/src/main/java/com/lefit/mcp/ops/components/LpaasLogComponent.java'
    }
  }
  if (!queryInfo.query) {
    probe.message = '没有提取到 traceId/orderNo/userId 等稳定日志关键词。'
    return probe
  }
  if (!appCandidates.length) {
    probe.status = 'missing_app_candidates'
    probe.message = '未从监测点或用例文本推断出应用名，已保留日志关键词。'
    return probe
  }
  const appName = appCandidates[0]
  const appConfig = appCandidateConfigs.find((item) => item.appName === appName)?.appConfig || null
  probe.searchResult = await fetchLpaasLogProbeResult({
    env,
    appName,
    appConfig,
    query: queryInfo.query,
    timeRange
  })
  if (probe.searchResult?.attempted) probe.status = probe.searchResult.status || 'searched'
  return probe
}

function normalizeRequirementCaseMapEntry(item, report) {
  const requirementId = String(item.requirementId || report?.requirementId || '').trim()
  const requirementTitle = String(item.requirementTitle || report?.requirementTitle || '').trim()
  const watchPoints = Array.isArray(item.watchPoints) ? item.watchPoints : []
  const steps = Array.isArray(item.steps) ? item.steps : []
  const apiWatchPoints = watchPoints.filter((point) => point?.kind === 'api').length
  const sqlWatchPoints = watchPoints.filter((point) => point?.kind === 'sql' || point?.kind === 'table').length
  return {
    id: `${item.fileName || report?.fileName || 'unknown'}::${item.id}`,
    caseId: item.id,
    caseTitle: item.title,
    priority: item.priority || '',
    layer: item.layer || '',
    file: item.file || report?.file || '',
    fileName: item.fileName || report?.fileName || '',
    requirementId,
    requirementTitle,
    requirementKey: requirementId || requirementTitle || '',
    steps,
    watchPoints,
    monitorSummary: {
      totalWatchPoints: watchPoints.length,
      apiWatchPoints,
      sqlWatchPoints,
      steps: steps.length
    },
    updatedAt: new Date().toISOString()
  }
}

function buildRequirementCaseMapFromIndex(index) {
  const cases = []
  const requirements = new Map()
  for (const report of index?.reports || []) {
    const reportCases = Array.isArray(report.cases) ? report.cases : []
    for (const item of reportCases) {
      if (!item?.id) continue
      const entry = normalizeRequirementCaseMapEntry(item, report)
      cases.push(entry)
      const requirementKey = entry.requirementKey || `file:${entry.fileName || entry.file || 'unknown'}`
      const existing = requirements.get(requirementKey) || {
        requirementKey,
        requirementId: entry.requirementId,
        requirementTitle: entry.requirementTitle || report.requirementTitle || '',
        files: new Set(),
        caseIds: [],
        watchPointCount: 0
      }
      if (entry.fileName) existing.files.add(entry.fileName)
      existing.caseIds.push(entry.caseId)
      existing.watchPointCount += entry.watchPoints.length
      requirements.set(requirementKey, existing)
    }
  }
  return {
    version: 1,
    sourceIndexPath: TESTCASE_MONITOR_INDEX_PATH,
    updatedAt: index?.updatedAt || new Date().toISOString(),
    userIdRange: index?.userIdRange || networkWatchTestUserRange(),
    dir: index?.dir || OBSIDIAN_TESTCASE_DIR,
    requirements: [...requirements.values()].map((item) => ({
      ...item,
      files: [...item.files],
      caseCount: item.caseIds.length
    })),
    cases
  }
}

async function writeRequirementCaseMap(map) {
  await writeFile(TESTCASE_REQUIREMENT_CASE_MAP_PATH, `${JSON.stringify(map, null, 2)}\n`, 'utf8')
}

async function readRequirementCaseMap({ refresh = false } = {}) {
  if (!refresh && existsSync(TESTCASE_REQUIREMENT_CASE_MAP_PATH)) {
    try {
      return JSON.parse(await readFile(TESTCASE_REQUIREMENT_CASE_MAP_PATH, 'utf8'))
    } catch {
      /* rebuild below */
    }
  }
  const index = await readTestcaseMonitorIndex({ refresh })
  const map = buildRequirementCaseMapFromIndex(index)
  await writeRequirementCaseMap(map)
  return map
}

function findRequirementCaseMapping(map, body) {
  const caseId = String(body?.caseId || '').trim()
  const caseFile = String(body?.caseFile || '').trim()
  const fileName = String(body?.fileName || (caseFile ? path.basename(caseFile) : '')).trim()
  const mappingId = String(body?.mappingId || body?.requirementCaseMappingId || '').trim()
  const cases = Array.isArray(map?.cases) ? map.cases : []
  if (mappingId) {
    const hit = cases.find((item) => item.id === mappingId)
    if (hit) return hit
  }
  if (caseId && fileName) {
    const hit = cases.find((item) => item.caseId === caseId && item.fileName === fileName)
    if (hit) return hit
  }
  if (caseId && caseFile) {
    const hit = cases.find((item) => item.caseId === caseId && item.file === caseFile)
    if (hit) return hit
  }
  if (caseId) return cases.find((item) => item.caseId === caseId) || null
  return null
}

function monitorSuggestionTokens(value, max = 24) {
  const text = String(value || '').toLowerCase()
  const raw = text.match(/[\u4e00-\u9fff]{2,}|[a-z0-9_./:-]{3,}/g) || []
  const stopWords = new Set([
    '点击', '进入', '查看', '页面', '完成', '验证', '接口', '请求', '用户', '状态', '数据', '核验',
    '测试', '用例', '预期', '操作', '步骤', '返回', '成功', '失败', 'http', 'https', 'select', 'where', 'from', 'limit',
    'get', 'post', 'put', 'delete', 'patch', 'ack', 'ok', 'true', 'false', 'null', 'undefined'
  ])
  return [...new Set(raw)]
    .map((token) => token.replace(/^\/+|\/+$/g, ''))
    .filter((token) => token.length >= 2 && !stopWords.has(token))
    .slice(0, max)
}

function networkWatchEventMatchText(event) {
  return [
    event?.request?.method,
    event?.request?.url,
    event?.request?.host,
    event?.request?.path,
    event?.request?.bodySummary,
    event?.request?.bodySnippet,
    event?.response?.bodySummary,
    event?.response?.bodySnippet,
    event?.context?.pageTitle,
    event?.context?.pageUrl
  ].filter(Boolean).join('\n').toLowerCase()
}

function addCaseSuggestionHit(hits, scoreRef, reason, weight) {
  scoreRef.score += weight
  hits.set(reason, (hits.get(reason) || 0) + weight)
}

function scoreCaseAgainstRecentEvents(item, events) {
  const hits = new Map()
  const scoreRef = { score: 0 }
  const caseTokens = [
    ...monitorSuggestionTokens(item.caseId, 4),
    ...monitorSuggestionTokens(item.caseTitle, 16),
    ...monitorSuggestionTokens(item.requirementTitle, 12)
  ]
  const stepTokens = (Array.isArray(item.steps) ? item.steps : []).flatMap((step) =>
    monitorSuggestionTokens([step.title, step.action, step.expected].join(' '), 12)
  )
  const watchPoints = Array.isArray(item.watchPoints) ? item.watchPoints : []
  for (const event of events) {
    const haystack = networkWatchEventMatchText(event)
    if (!haystack) continue
    const requestPath = String(event?.request?.path || '').toLowerCase()
    const requestMethod = String(event?.request?.method || '').toUpperCase()
    for (const point of watchPoints) {
      if (point?.kind === 'api') {
        const pathText = String(point.path || '').toLowerCase()
        const urlText = String(point.url || '').toLowerCase()
        const rpcText = String(point.rpc || '').toLowerCase()
        const interfaceId = String(point.interfaceId || '').toLowerCase()
        if (pathText && (requestPath === pathText || haystack.includes(pathText))) {
          const methodBonus = point.method && String(point.method).toUpperCase() === requestMethod ? 2 : 0
          addCaseSuggestionHit(hits, scoreRef, `api:${point.path}`, 8 + methodBonus)
        }
        if (urlText && haystack.includes(urlText)) addCaseSuggestionHit(hits, scoreRef, `api-url:${point.url}`, 8)
        if (rpcText && haystack.includes(rpcText)) addCaseSuggestionHit(hits, scoreRef, `rpc:${point.rpc}`, 7)
        if (interfaceId && haystack.includes(interfaceId)) addCaseSuggestionHit(hits, scoreRef, `interface:${point.interfaceId}`, 6)
      }
      if (point?.kind === 'sql' || point?.kind === 'table') {
        const table = String(point.table || '').toLowerCase()
        if (table && haystack.includes(table)) addCaseSuggestionHit(hits, scoreRef, `table:${point.table}`, 4)
      }
      for (const token of monitorSuggestionTokens(point?.title || '', 8)) {
        if (haystack.includes(token)) addCaseSuggestionHit(hits, scoreRef, `watch:${token}`, token.length >= 6 ? 3 : 2)
      }
    }
    for (const token of caseTokens) {
      if (haystack.includes(token)) addCaseSuggestionHit(hits, scoreRef, `case:${token}`, token.length >= 6 ? 3 : 2)
    }
    for (const token of stepTokens.slice(0, 40)) {
      if (haystack.includes(token)) addCaseSuggestionHit(hits, scoreRef, `step:${token}`, token.length >= 6 ? 2 : 1)
    }
  }
  return {
    score: scoreRef.score,
    reasons: [...hits.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([reason, weight]) => ({ reason, weight }))
      .slice(0, 8)
  }
}

function extractMonitorRuntimeParamsFromEvents(events, sourcePrefix = 'autoContext.event') {
  const params = { values: {}, sources: {} }
  for (const event of Array.isArray(events) ? events : []) {
    const eventId = event?.id || 'unknown'
    try {
      const url = new URL(String(event?.request?.url || ''), 'http://local.invalid')
      for (const [key, value] of url.searchParams.entries()) addMonitorRuntimeParam(params, key, value, `${sourcePrefix}:${eventId}:query`)
    } catch {
      /* ignore bad url */
    }
    flattenMonitorObjectParams(event?.request?.headersSummary || {}, params, `${sourcePrefix}:${eventId}:request.headers`)
    flattenMonitorObjectParams(event?.response?.headersSummary || {}, params, `${sourcePrefix}:${eventId}:response.headers`)
    extractMonitorTextParams(event?.request?.bodySnippet, params, `${sourcePrefix}:${eventId}:request.body`)
    extractMonitorTextParams(event?.response?.bodySnippet, params, `${sourcePrefix}:${eventId}:response.body`)
  }
  addMonitorParamAliases(params)
  return params
}

function summarizeNetworkWatchEventsForAutoContext(events) {
  return (Array.isArray(events) ? events : []).slice(0, 8).map((event) => ({
    id: event?.id || '',
    method: event?.request?.method || '',
    path: event?.request?.path || '',
    status: event?.response?.status || 0,
    endedAt: event?.timestamps?.endedAt || event?.timestamps?.startedAt || '',
    pageTitle: event?.context?.pageTitle || ''
  }))
}

const NETWORK_WATCH_TEST_USER_RANGE = { start: 1851901, end: 1851999 }

function networkWatchTestUserRange() {
  const raw = String(process.env.NETWORK_WATCH_TEST_USER_RANGE || '').trim()
  const match = raw.match(/^(\d+)\s*[-,~]\s*(\d+)$/)
  if (!match) return NETWORK_WATCH_TEST_USER_RANGE
  const start = Number(match[1])
  const end = Number(match[2])
  if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0 || end < start) return NETWORK_WATCH_TEST_USER_RANGE
  return { start, end }
}

function isNetworkWatchTestUserId(value, range = networkWatchTestUserRange()) {
  const text = String(value || '').trim()
  if (!/^\d+$/.test(text)) return false
  const id = Number(text)
  return Number.isFinite(id) && id >= range.start && id <= range.end
}

function pickTesterUserIdFromRuntimeParams(runtimeParams, range = networkWatchTestUserRange()) {
  const values = runtimeParams?.values || {}
  for (const key of ['platformUserId', 'platform_user_id', 'userId', 'user_id', 'memberId', 'member_id', 'uid']) {
    const value = String(values[key] || '').trim()
    if (isNetworkWatchTestUserId(value, range)) return value
  }
  return ''
}

function networkWatchEventTime(event) {
  const time = Date.parse(event?.timestamps?.endedAt || event?.timestamps?.startedAt || '')
  return Number.isFinite(time) ? time : 0
}

function selectRecentNetworkWatchEventBurst(rawEvents, { includeBound = false } = {}) {
  const candidates = (Array.isArray(rawEvents) ? rawEvents : [])
    .filter((event) => includeBound || !event?.context?.executionId)
    .map((event) => ({ event, time: networkWatchEventTime(event) }))
    .filter((item) => item.time > 0)
    .sort((a, b) => b.time - a.time)
  if (!candidates.length) return []
  const newest = candidates[0].time
  const selected = []
  let previous = newest
  for (const item of candidates) {
    if (newest - item.time > 45_000) break
    if (selected.length && previous - item.time > 20_000) break
    selected.push(item.event)
    previous = item.time
    if (selected.length >= 8) break
  }
  return selected
}

async function attachNetworkWatchEventsToExecution(executionId, eventSummaries = []) {
  const eventIds = (Array.isArray(eventSummaries) ? eventSummaries : [])
    .map((event) => String(event?.id || '').trim())
    .filter(Boolean)
  if (!executionId || !eventIds.length) return { attached: 0 }
  const upstream = await fetch(`${NETWORK_WATCH_API_BASE}/api/events/attach`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ executionId, eventIds })
  })
  const text = await upstream.text()
  let payload = {}
  try {
    payload = text ? JSON.parse(text) : {}
  } catch {
    payload = { raw: text }
  }
  if (!upstream.ok) throw new Error(payload?.error || `attach events HTTP ${upstream.status}`)
  return payload
}

async function suggestNetworkWatchCases({ limit = 5, eventLimit = 80 } = {}) {
  const [map, recent] = await Promise.all([
    readRequirementCaseMap(),
    fetch(`${NETWORK_WATCH_API_BASE}/api/events/recent?limit=${encodeURIComponent(String(eventLimit))}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`recent events HTTP ${res.status}`)
        return res.json()
      })
  ])
  const rawEvents = Array.isArray(recent?.events) ? recent.events : []
  let events = selectRecentNetworkWatchEventBurst(rawEvents)
  const usedBoundEventsFallback = events.length === 0
  if (usedBoundEventsFallback) {
    events = selectRecentNetworkWatchEventBurst(rawEvents, { includeBound: true })
  }
  const cases = Array.isArray(map?.cases) ? map.cases : []
  const suggestions = cases
    .map((item) => {
      const scored = scoreCaseAgainstRecentEvents(item, events)
      return {
        ...item,
        score: scored.score,
        confidence: scored.score >= 16 ? 'high' : scored.score >= 8 ? 'medium' : 'low',
        reasons: scored.reasons
      }
    })
    .filter((item) => item.score >= 5)
    .sort((a, b) => b.score - a.score || String(a.caseId || '').localeCompare(String(b.caseId || '')))
    .slice(0, limit)
  return {
    updatedAt: new Date().toISOString(),
    eventCount: events.length,
    usedBoundEventsFallback,
    runtimeParams: extractMonitorRuntimeParamsFromEvents(events, 'caseSuggestion.event'),
    eventSummaries: summarizeNetworkWatchEventsForAutoContext(events),
    suggestions
  }
}

function evaluateNetworkWatchAutoContextDecision(suggestionResult, currentExecution = null) {
  const top = suggestionResult?.suggestions?.[0] || null
  const runnerUp = suggestionResult?.suggestions?.[1] || null
  const lead = Number(top?.score || 0) - Number(runnerUp?.score || 0)
  const userIdRange = networkWatchTestUserRange()
  const detectedTesterUserId = pickTesterUserIdFromRuntimeParams(suggestionResult?.runtimeParams, userIdRange)
  const checks = {
    enabled: NETWORK_WATCH_AUTO_CONTEXT_ENABLED,
    noActiveExecution: !currentExecution,
    hasFreshUnboundEvents: Boolean(suggestionResult?.eventCount && !suggestionResult?.usedBoundEventsFallback),
    hasCandidate: Boolean(top),
    confidenceOk: Boolean(top && ['high', 'medium'].includes(top.confidence)),
    scoreOk: Number(top?.score || 0) >= NETWORK_WATCH_AUTO_CONTEXT_MIN_SCORE,
    leadOk: lead >= NETWORK_WATCH_AUTO_CONTEXT_MIN_LEAD,
    testerUserInRange: Boolean(detectedTesterUserId)
  }
  const blockingReasons = []
  if (!checks.enabled) blockingReasons.push('auto-context-disabled')
  if (!checks.noActiveExecution) blockingReasons.push('active-execution-exists')
  if (!checks.hasFreshUnboundEvents) blockingReasons.push(suggestionResult?.usedBoundEventsFallback ? 'only-bound-events' : 'no-recent-events')
  if (!checks.hasCandidate) blockingReasons.push('no-case-candidate')
  if (checks.hasCandidate && !checks.confidenceOk) blockingReasons.push('candidate-confidence-low')
  if (checks.hasCandidate && !checks.scoreOk) blockingReasons.push('candidate-score-below-threshold')
  if (checks.hasCandidate && !checks.leadOk) blockingReasons.push('candidate-lead-below-threshold')
  if (!checks.testerUserInRange) blockingReasons.push('no-in-range-test-user')
  return {
    ready: blockingReasons.length === 0,
    blockingReasons,
    checks,
    thresholds: {
      minScore: NETWORK_WATCH_AUTO_CONTEXT_MIN_SCORE,
      minLead: NETWORK_WATCH_AUTO_CONTEXT_MIN_LEAD
    },
    top: top
      ? {
          id: top.id,
          caseId: top.caseId,
          caseTitle: top.caseTitle,
          confidence: top.confidence,
          score: top.score,
          reasons: top.reasons || []
        }
      : null,
    runnerUp: runnerUp
      ? {
          caseId: runnerUp.caseId,
          caseTitle: runnerUp.caseTitle,
          confidence: runnerUp.confidence,
          score: runnerUp.score
        }
      : null,
    lead,
    eventCount: Number(suggestionResult?.eventCount || 0),
    usedBoundEventsFallback: Boolean(suggestionResult?.usedBoundEventsFallback),
    detectedTesterUserId,
    userIdRange,
    updatedAt: new Date().toISOString()
  }
}

async function getNetworkWatchAutoContextStatus({ limit = 2, eventLimit = 40 } = {}) {
  const [currentRes, suggestionResult] = await Promise.all([
    fetch(`${NETWORK_WATCH_API_BASE}/api/executions/current`).then(async (res) => (res.ok ? res.json() : { current: null })),
    suggestNetworkWatchCases({ limit, eventLimit })
  ])
  const currentExecution = currentRes?.current || null
  return {
    currentExecution: currentExecution
      ? {
          id: currentExecution.id,
          caseId: currentExecution.caseId,
          caseTitle: currentExecution.caseTitle,
          testerUserId: currentExecution.testerUserId || ''
        }
      : null,
    suggestionResult,
    decision: evaluateNetworkWatchAutoContextDecision(suggestionResult, currentExecution)
  }
}

function hydrateNetworkWatchExecutionBodyFromMapping(body, mapping) {
  if (!mapping) return body || {}
  const mappedBody = body || {}
  const mappingSource = String(mappedBody.mappingSource || '')
  const shouldUseMappedWatchPoints = /^(testcase-html-report-selection|testcase-requirement-case-map)$/.test(mappingSource)
  return {
    ...mappedBody,
    caseId: mappedBody.caseId || mapping.caseId,
    caseTitle: mappedBody.caseTitle || mapping.caseTitle,
    caseFile: mappedBody.caseFile || mapping.file,
    requirementId: mappedBody.requirementId || mapping.requirementId,
    requirementTitle: mappedBody.requirementTitle || mapping.requirementTitle,
    watchPoints: !shouldUseMappedWatchPoints && Array.isArray(mappedBody.watchPoints) && mappedBody.watchPoints.length
      ? mappedBody.watchPoints
      : mapping.watchPoints,
    steps: Array.isArray(mappedBody.steps) && mappedBody.steps.length ? mappedBody.steps : mapping.steps,
    requirementCaseMappingId: mapping.id,
    mappingSource: mappedBody.mappingSource || 'testcase-requirement-case-map'
  }
}

async function startNetworkWatchExecutionFromMapping(body, { captureBaseline = true } = {}) {
  let mappedBody = body || {}
  const shouldRefreshMapping = /^(testcase-html-report-selection|testcase-requirement-case-map)$/.test(String(mappedBody?.mappingSource || ''))
  const map = await readRequirementCaseMap({ refresh: shouldRefreshMapping })
  const mapping = findRequirementCaseMapping(map, mappedBody)
  mappedBody = hydrateNetworkWatchExecutionBodyFromMapping(mappedBody, mapping)
  const requestedLifecycleId = normalizeLifecycleId(mappedBody.lifecycleId || '')
  let lifecycle = requestedLifecycleId
    ? await readTestLifecycleContext(requestedLifecycleId)
    : await readTestLifecycleContext()
  const mappedRequirementId = String(mappedBody.requirementId || mapping?.requirementId || '')
  if (lifecycle?.requirement?.storyId && mappedRequirementId && lifecycle.requirement.storyId !== mappedRequirementId) {
    lifecycle = null
  }
  if (!lifecycle) {
    lifecycle = await createOrReuseTestLifecycleContext({
      lifecycleId: requestedLifecycleId,
      requirementContext: {
        storyId: mappedRequirementId,
        title: mappedBody.requirementTitle || mapping?.requirementTitle || '',
        notes: '由手工测试实时监测入口创建'
      },
      source: { entry: 'network-watch' },
      stages: { execution: 'running', evidence: 'running' }
    })
  }
  const mappedContracts = lifecycleContractsFromCases([{
    caseId: mappedBody.caseId || mapping?.caseId,
    title: mappedBody.caseTitle || mapping?.caseTitle,
    actions: mappedBody.steps || mapping?.steps || [],
    expected: mappedBody.expected || mapping?.expected || [],
    observability: {
      apis: (mappedBody.watchPoints || mapping?.watchPoints || []).filter((item) => item?.kind === 'api'),
      database: (mappedBody.watchPoints || mapping?.watchPoints || []).filter((item) => item?.kind === 'sql' || item?.kind === 'table'),
      redis: [],
      mq: (mappedBody.watchPoints || mapping?.watchPoints || []).filter((item) => item?.kind === 'mq'),
      logs: (mappedBody.watchPoints || mapping?.watchPoints || []).filter((item) => item?.kind === 'log')
    }
  }], lifecycle.requirement, mappedBody.caseFile || mapping?.file || 'manual-test-session')
  lifecycle = await updateTestLifecycleContext(lifecycle.lifecycleId, {
    cases: mergeLifecycleContracts(lifecycle.cases, mappedContracts.cases, 'caseId'),
    oracles: mergeLifecycleContracts(lifecycle.oracles, mappedContracts.oracles, 'oracleId'),
    stages: { execution: 'running', evidence: 'running' }
  }) || lifecycle
  mappedBody = { ...mappedBody, lifecycleId: lifecycle.lifecycleId }
  const upstream = await fetch(`${NETWORK_WATCH_API_BASE}/api/executions/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(mappedBody || {})
  })
  const text = await upstream.text()
  let payload
  try {
    payload = text ? JSON.parse(text) : {}
  } catch {
    payload = { raw: text }
  }
  if (upstream.ok && payload?.id && captureBaseline) {
    try {
      payload.dbBaseline = await captureNetworkWatchDbBaseline(payload)
    } catch (e) {
      payload.dbBaselineError = e instanceof Error ? e.message : String(e)
    }
  }
  if (upstream.ok && payload?.id) {
    const session = createManualTestSession({ context: lifecycle, execution: payload, mapping })
    const sessionPath = manualTestSessionPath(payload.id)
    await writeJsonSafe(sessionPath, session)
    payload.lifecycleId = lifecycle.lifecycleId
    payload.manualSessionPath = sessionPath
    await updateTestLifecycleContext(lifecycle.lifecycleId, {
      stages: { execution: 'running', evidence: 'running' },
      artifacts: {
        manualExecutionId: payload.id,
        manualSessionPath: sessionPath
      }
    })
    try {
      const knowledge = await writeNetworkWatchExecutionKnowledge(payload, {
        reason: mappedBody?.mappingSource === 'auto-case-suggestion' ? 'auto-context-start' : 'execution-start'
      })
      if (knowledge?.path) payload.knowledgeNotePath = knowledge.path
    } catch (e) {
      payload.knowledgeNoteError = e instanceof Error ? e.message : String(e)
      console.warn(`[agent-analysis-ui] network-watch knowledge capture failed: ${payload.knowledgeNoteError}`)
    }
  }
  return { status: upstream.status, payload, mapping, requestBody: mappedBody }
}

async function readMonitorBaselines() {
  try {
    if (!existsSync(TESTCASE_MONITOR_BASELINE_PATH)) return {}
    return JSON.parse(await readFile(TESTCASE_MONITOR_BASELINE_PATH, 'utf8'))
  } catch {
    return {}
  }
}

async function writeMonitorBaselines(data) {
  await writeFile(TESTCASE_MONITOR_BASELINE_PATH, `${JSON.stringify(data || {}, null, 2)}\n`, 'utf8')
}

const monitorSchemaTableCache = new Map()

async function inferMonitorDatabaseForPoint(point) {
  const explicit = String(point?.database || '').trim()
  if (explicit) return { database: explicit, source: 'watchPoint.database', profile: mysqlConfigForDatabase(explicit).profile || '' }
  const configured = String(mysqlEnvConfig().database || '').trim()
  if (configured) return { database: configured, source: 'MYSQL_DATABASE', profile: mysqlEnvConfig().profile || '' }
  const table = String(point?.table || '').trim()
  if (!table) return { database: '', source: 'missing-table' }
  if (monitorSchemaTableCache.has(table)) return monitorSchemaTableCache.get(table)
  try {
    const { hits, errors } = await mysqlFindSchemasForTableAcrossProfiles(table)
    const result = hits.length === 1
      ? { database: hits[0].database, source: hits[0].source || `table-lookup:${table}`, profile: hits[0].profile || '' }
      : {
          database: '',
          source: hits.length > 1
            ? `ambiguous-table:${table}`
            : errors.length
              ? `schema-lookup-error:${errors.join(' | ')}`
              : `table-not-found:${table}`,
          candidates: hits.map((hit) => `${hit.profile ? `${hit.profile}:` : ''}${hit.database}`)
        }
    monitorSchemaTableCache.set(table, result)
    return result
  } catch (e) {
    return { database: '', source: `schema-lookup-error:${e instanceof Error ? e.message : String(e)}` }
  }
}

async function executeMonitorSqlPoint(execution, point, index, runtimeParams = {}) {
  const databaseResolution = await inferMonitorDatabaseForPoint(point)
  const database = databaseResolution.database
  const mysqlConfig = databaseResolution.profile ? mysqlEnvConfig({ profile: databaseResolution.profile }) : mysqlConfigForDatabase(database)
  const renderedSql = replaceMonitorSqlParams(point.sql, execution, runtimeParams)
  const unresolved = unresolvedSqlParams(renderedSql)
  const probe = {
    index,
    title: point.title || `SQL 监测点 ${index + 1}`,
    database,
    databaseProfile: mysqlConfig.profile || databaseResolution.profile || '',
    databaseSource: databaseResolution.source,
    databaseCandidates: databaseResolution.candidates || [],
    table: point.table || '',
    unresolved,
    rowCount: 0,
    ok: false,
    error: '',
    hash: '',
    columns: [],
    sampleRows: []
  }
  if (!database) throw Object.assign(new Error(`未识别 SQL 所属库名（${databaseResolution.source}）`), { probe, renderedSql })
  if (unresolved.length) throw Object.assign(new Error(`SQL 仍有未替换占位符：${unresolved.map((item) => `:${item}`).join(', ')}`), { probe, renderedSql })
  const result = await mysqlRunSelect(mysqlConfig, database, renderedSql)
  probe.ok = true
  probe.rowCount = result.rowCount
  probe.hash = stableJsonHash(result.rows)
  probe.columns = result.columns
  probe.sampleRows = result.rows.slice(0, 5)
  probe.mysqlMeta = result.meta
  probe.paramSources = runtimeParams.sources || {}
  return { probe, result, renderedSql }
}

async function captureNetworkWatchDbBaseline(execution) {
  const watchPoints = Array.isArray(execution?.watchPoints) ? execution.watchPoints : []
  const sqlPoints = watchPoints.filter((item) => item?.kind === 'sql' && item.sql)
  const snapshots = []
  const runtimeParams = await collectMonitorRuntimeParams(execution)
  for (const [index, point] of sqlPoints.entries()) {
    try {
      const { probe, renderedSql } = await executeMonitorSqlPoint(execution, point, index, runtimeParams)
      snapshots.push({
        index,
        title: probe.title,
        database: probe.database,
        databaseSource: probe.databaseSource || '',
        databaseCandidates: probe.databaseCandidates || [],
        table: probe.table,
        rowCount: probe.rowCount,
        hash: probe.hash,
        ok: true,
        error: '',
        sql: renderedSql,
        paramSources: runtimeParams.sources || {},
        capturedAt: new Date().toISOString()
      })
    } catch (e) {
      const probe = e?.probe || {}
      snapshots.push({
        index,
        title: probe.title || point.title || `SQL 监测点 ${index + 1}`,
        database: probe.database || point.database || '',
        databaseSource: probe.databaseSource || '',
        databaseCandidates: probe.databaseCandidates || [],
        table: probe.table || point.table || '',
        rowCount: 0,
        hash: '',
        ok: false,
        error: e instanceof Error ? e.message : String(e),
        sql: e?.renderedSql || replaceMonitorSqlParams(point.sql, execution, runtimeParams),
        paramSources: runtimeParams.sources || {},
        capturedAt: new Date().toISOString()
      })
    }
  }
  const all = await readMonitorBaselines()
  all[execution.id] = {
    executionId: execution.id,
    caseId: execution.caseId,
    testerUserId: execution.testerUserId || '',
    capturedAt: new Date().toISOString(),
    snapshots
  }
  await writeMonitorBaselines(all)
  return all[execution.id]
}

async function runNetworkWatchDbProbe() {
  const currentRes = await fetch(`${NETWORK_WATCH_API_BASE}/api/executions/current`)
  if (!currentRes.ok) throw new Error('无法读取当前执行上下文')
  const currentData = await currentRes.json()
  const execution = currentData?.current
  if (!execution) throw new Error('当前没有正在执行的监测上下文')
  const watchPoints = Array.isArray(execution.watchPoints) ? execution.watchPoints : []
  const sqlPoints = watchPoints.filter((item) => item?.kind === 'sql' && item.sql)
  if (!sqlPoints.length) {
    return { execution, findings: [], probes: [], message: '当前用例没有可自动执行的 SQL 监测点' }
  }

  const probes = []
  const findings = []
  const baselines = await readMonitorBaselines()
  const baseline = baselines[execution.id]
  const sqlSelection = selectSqlPointsForCurrentStep(execution, sqlPoints)
  const sqlSelectionSummary = sqlSelectionEvidence(sqlSelection)
  const runtimeParams = await collectMonitorRuntimeParams(execution)
  const executionStartedAt = Date.parse(execution.startedAt || '') || 0
  const recentEvidence = await fetchNetworkWatchExecutionEvidenceForKnowledge(execution.id)
  const hasPostStartWrite = (recentEvidence?.events || []).some((event) => {
    const eventAt = Date.parse(event?.timestamps?.endedAt || event?.timestamps?.startedAt || '') || 0
    return eventAt >= executionStartedAt && networkWatchBridgeEventLooksLikeWriteIntent(event)
  })
  for (const selectedPoint of sqlSelection.selected) {
    const index = selectedPoint.originalIndex
    const point = selectedPoint.point
    let renderedSql = replaceMonitorSqlParams(point.sql, execution, runtimeParams)
    let probe = {
      index,
      title: point.title || `SQL 监测点 ${index + 1}`,
      database: point.database || mysqlEnvConfig().database || '',
      databaseSource: point.database ? 'watchPoint.database' : (mysqlEnvConfig().database ? 'MYSQL_DATABASE' : ''),
      databaseCandidates: [],
      table: point.table || '',
      unresolved: unresolvedSqlParams(renderedSql),
      rowCount: 0,
      ok: false,
      error: '',
      hash: '',
      paramSources: runtimeParams.sources || {}
    }
    try {
      const executed = await executeMonitorSqlPoint(execution, point, index, runtimeParams)
      probe = executed.probe
      renderedSql = executed.renderedSql
      const result = executed.result
      const expected = String(point.expected || '')
      const shouldHaveRows = hasPostStartWrite && /落库|落表|生成|新增|写入|保存|状态|到账|完成|存在|记录|流水/.test(`${point.title || ''} ${expected}`)
      const baselineSnapshot = baseline?.snapshots?.find((item) => item.index === index)
      const changedFromBaseline = baselineSnapshot?.ok
        ? baselineSnapshot.rowCount !== result.rowCount || baselineSnapshot.hash !== probe.hash
        : false
      if (shouldHaveRows && result.rowCount === 0) {
        const logProbe = await buildNetworkWatchLogProbe(execution, point, runtimeParams, renderedSql, 'db_probe_zero_rows')
        const finding = await postNetworkWatchFinding({
          id: monitorFindingId(execution, point, 'zero_rows'),
          executionId: execution.id,
          ...executionCurrentStepPayload(execution),
          source: 'db_probe',
          severity: 'medium',
          title: `${execution.caseId} 数据监测未命中`,
          summary: `${probe.title} 查询成功但返回 0 行，可能未落库、用户 ID 不匹配或 SQL 条件需补齐。`,
          watchPointTitle: probe.title,
          expected: point.expected,
          evidence: {
            classification: 'business_data_missing',
            classificationLabel: '业务数据未命中',
            classificationReason: 'SQL 查询成功但没有返回预期业务数据。',
            actionableOwner: 'business',
            currentStep: executionCurrentStepPayload(execution),
            sqlSelection: sqlSelectionSummary,
            database: probe.database,
            databaseSource: probe.databaseSource || '',
            databaseCandidates: probe.databaseCandidates || [],
            table: point.table || '',
            sql: renderedSql,
            paramSources: runtimeParams.sources || {},
            rowCount: result.rowCount,
            columns: result.columns,
            mysqlMeta: result.meta,
            logProbe
          }
        })
        findings.push(finding)
      } else if (shouldHaveRows && baselineSnapshot?.ok && !changedFromBaseline) {
        const logProbe = await buildNetworkWatchLogProbe(execution, point, runtimeParams, renderedSql, 'db_probe_no_change')
        const finding = await postNetworkWatchFinding({
          id: monitorFindingId(execution, point, 'no_change'),
          executionId: execution.id,
          ...executionCurrentStepPayload(execution),
          source: 'db_probe',
          severity: 'high',
          title: `${execution.caseId} 数据未发生预期变化`,
          summary: `${probe.title} 与执行前 baseline 一致，rowCount=${result.rowCount}，可能没有触发落库或 SQL 没命中当前测试用户。`,
          watchPointTitle: probe.title,
          expected: point.expected,
          evidence: {
            classification: 'business_data_no_change',
            classificationLabel: '业务数据未变化',
            classificationReason: 'SQL 查询成功，但结果与执行前 baseline 一致。',
            actionableOwner: 'business',
            currentStep: executionCurrentStepPayload(execution),
            sqlSelection: sqlSelectionSummary,
            database: probe.database,
            databaseSource: probe.databaseSource || '',
            databaseCandidates: probe.databaseCandidates || [],
            table: point.table || '',
            sql: renderedSql,
            paramSources: runtimeParams.sources || {},
            rowCount: result.rowCount,
            hash: probe.hash,
            baseline: baselineSnapshot,
            columns: result.columns,
            mysqlMeta: result.meta,
            logProbe
          }
        })
        findings.push(finding)
      }
    } catch (e) {
      probe = e?.probe || probe
      renderedSql = e?.renderedSql || renderedSql
      probe.error = e instanceof Error ? e.message : String(e)
      probe.paramSources = runtimeParams.sources || {}
      const unresolved = probe.unresolved || unresolvedSqlParams(renderedSql)
      const issue = classifyDbProbeIssue(probe, renderedSql, unresolved)
      const logProbe = await buildNetworkWatchLogProbe(execution, point, runtimeParams, renderedSql, `db_probe_error:${issue.classification}`)
      const finding = await postNetworkWatchFinding({
        id: monitorFindingId(execution, point, `error:${probe.error}`),
        executionId: execution.id,
        ...executionCurrentStepPayload(execution),
        source: 'db_probe',
        severity: issue.severity,
        title: `${execution.caseId} ${issue.titleKind}`,
        summary: `${probe.title} 自动探测失败：${issue.classificationLabel}。${issue.classificationReason}`,
        watchPointTitle: probe.title,
        expected: point.expected,
        evidence: {
          classification: issue.classification,
          classificationLabel: issue.classificationLabel,
          classificationReason: issue.classificationReason,
          actionableOwner: issue.actionableOwner,
          currentStep: executionCurrentStepPayload(execution),
          sqlSelection: sqlSelectionSummary,
          database: probe.database,
          databaseSource: probe.databaseSource || '',
          databaseCandidates: probe.databaseCandidates || [],
          table: point.table || '',
          sql: renderedSql,
          paramSources: runtimeParams.sources || {},
          unresolved: probe.unresolved || unresolvedSqlParams(renderedSql),
          error: probe.error,
          logProbe
        }
      })
      findings.push(finding)
    }
    probes.push(probe)
  }
  const scopeText = sqlSelection.scope === 'step'
    ? `当前步骤筛选 ${sqlSelection.selectedCount}/${sqlSelection.total}`
    : `全量 ${sqlSelection.total}`
  const result = {
    execution,
    findings,
    probes,
    sqlSelection: sqlSelectionSummary,
    message: `已执行 ${probes.length} 个 SQL 监测点（${scopeText}），发现 ${findings.length} 个问题`
  }
  try {
    const knowledge = await writeNetworkWatchExecutionKnowledge(execution, {
      reason: 'db-probe',
      findings,
      probes
    })
    if (knowledge?.path) result.knowledgeNotePath = knowledge.path
  } catch (e) {
    result.knowledgeNoteError = e instanceof Error ? e.message : String(e)
    console.warn(`[agent-analysis-ui] network-watch knowledge refresh after DB probe failed: ${result.knowledgeNoteError}`)
  }
  return result
}

const NETWORK_WATCH_BRIDGE_PROBE_ENABLED = !/^(0|false|no)$/i.test(String(process.env.NETWORK_WATCH_BRIDGE_PROBE_ENABLED || '1'))
const NETWORK_WATCH_AUTO_CONTEXT_ENABLED = !/^(0|false|no)$/i.test(String(process.env.NETWORK_WATCH_AUTO_CONTEXT_ENABLED || '1'))
const NETWORK_WATCH_AUTO_CONTEXT_MIN_SCORE = Number(process.env.NETWORK_WATCH_AUTO_CONTEXT_MIN_SCORE || 12)
const NETWORK_WATCH_AUTO_CONTEXT_MIN_LEAD = Number(process.env.NETWORK_WATCH_AUTO_CONTEXT_MIN_LEAD || 3)
const NETWORK_WATCH_WHISTLE_ENABLED = !/^(0|false|no)$/i.test(String(process.env.NETWORK_WATCH_WHISTLE_ENABLED || '1'))
const NETWORK_WATCH_WHISTLE_BASE = String(process.env.NETWORK_WATCH_WHISTLE_BASE || 'http://127.0.0.1:8900').replace(/\/$/, '')
const NETWORK_WATCH_WHISTLE_POLL_MS = Math.max(500, Math.min(30_000, Number(process.env.NETWORK_WATCH_WHISTLE_POLL_MS || 1500)))
const NETWORK_WATCH_WHISTLE_PAGE_SIZE = Math.max(1, Math.min(100, Number(process.env.NETWORK_WATCH_WHISTLE_PAGE_SIZE || 50)))
// 无线设备会携带局域网 IP；默认过滤本机浏览器和工具的 127.0.0.1 噪声。
const NETWORK_WATCH_WHISTLE_CAPTURE_LOCAL = /^(1|true|yes)$/i.test(String(process.env.NETWORK_WATCH_WHISTLE_CAPTURE_LOCAL || '0'))
const networkWatchBridgeProbeTimers = new Map()
const networkWatchBridgeProbeRunning = new Set()
let networkWatchAutoContextTimer
let networkWatchAutoContextRunning = false
let networkWatchAutoContextLastStartedAt = 0
let networkWatchBridgeAbort
let networkWatchWhistleTimer
let networkWatchWhistleRunning = false
let networkWatchWhistleCursor = ''
let networkWatchWhistlePrimed = false
const networkWatchWhistleSeenIds = new Set()
const networkWatchWhistleStatus = {
  available: false,
  lastPollAt: '',
  lastSessionAt: '',
  lastError: '',
  ingestedCount: 0,
  ignoredLocalCount: 0,
  lastClientIp: ''
}

function networkWatchWhistleText(value, max = 400) {
  return redactNetworkWatchText(String(value || '')).slice(0, max)
}

function networkWatchWhistleHeaders(headers) {
  const source = headers && typeof headers === 'object' ? headers : {}
  const allowed = new Set(['content-type', 'x-request-id', 'x-trace-id', 'traceparent'])
  const out = {}
  for (const [key, value] of Object.entries(source)) {
    if (!allowed.has(String(key).toLowerCase())) continue
    out[key] = networkWatchWhistleText(Array.isArray(value) ? value.join('; ') : value, 160)
  }
  return out
}

function networkWatchWhistlePayloadItems(payload) {
  const root = payload?.data && typeof payload.data === 'object' ? payload.data : {}
  const data = root?.data && typeof root.data === 'object' ? root.data : {}
  return Object.values(data).filter((item) => item && typeof item === 'object')
}

function networkWatchWhistleCursorFromPayload(payload) {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : {}
  return String(data.lastId || data.endId || '').trim()
}

function networkWatchWhistleClientIp(item) {
  const request = item?.req && typeof item.req === 'object' ? item.req : {}
  const raw = String(item?.clientIp || request?.clientIp || request?.ip || request?.remoteAddress || '').trim()
  return raw.replace(/^::ffff:/i, '')
}

function isNetworkWatchWhistleLocalClient(clientIp) {
  return !clientIp || clientIp === '127.0.0.1' || clientIp === '::1' || /^localhost$/i.test(clientIp)
}

function networkWatchWhistleEvent(item) {
  const request = item?.req && typeof item.req === 'object' ? item.req : {}
  const response = item?.res && typeof item.res === 'object' ? item.res : {}
  const url = String(item?.url || '').trim()
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    parsed = null
  }
  const startedMs = Number(item?.startTime || 0)
  const endedMs = Number(item?.endTime || 0)
  const startedAt = Number.isFinite(startedMs) && startedMs > 0 ? new Date(startedMs).toISOString() : new Date().toISOString()
  const endedAt = Number.isFinite(endedMs) && endedMs > 0 ? new Date(endedMs).toISOString() : startedAt
  const requestBody = networkWatchWhistleText(request.body || request.base64 || '')
  const responseBody = networkWatchWhistleText(response.body || response.base64 || '')
  const sessionId = String(item?.id || `${url}:${startedAt}`)
  const clientIp = networkWatchWhistleClientIp(item)
  return {
    id: `whistle_${sessionId}`,
    source: 'proxy_user',
    sessionId: `whistle:${parsed?.host || 'unknown'}`,
    request: {
      method: String(request.method || 'GET').toUpperCase(),
      url,
      host: parsed?.host || String(request.headers?.host || 'unknown'),
      path: parsed ? `${parsed.pathname}${parsed.search}` : String(request.path || '/'),
      headersSummary: networkWatchWhistleHeaders(request.headers),
      bodySummary: requestBody,
      bodySnippet: requestBody
    },
    response: {
      status: Number(response.statusCode || 0),
      headersSummary: networkWatchWhistleHeaders(response.headers),
      bodySummary: responseBody,
      bodySnippet: responseBody,
      latency: Number.isFinite(endedMs - startedMs) && endedMs >= startedMs ? endedMs - startedMs : 0
    },
    context: {
      captureSource: 'whistle',
      whistleSessionId: sessionId,
      clientIp
    },
    timestamps: { startedAt, endedAt },
    traceFingerprintInputs: ['whistle', sessionId, url, String(response.statusCode || 0)]
  }
}

async function pollNetworkWatchWhistle() {
  if (!NETWORK_WATCH_WHISTLE_ENABLED || networkWatchWhistleRunning) return
  networkWatchWhistleRunning = true
  try {
    const params = new URLSearchParams({ count: String(NETWORK_WATCH_WHISTLE_PAGE_SIZE) })
    if (networkWatchWhistleCursor) params.set('startTime', networkWatchWhistleCursor)
    const response = await fetch(`${NETWORK_WATCH_WHISTLE_BASE}/cgi-bin/get-data?${params}`, { signal: AbortSignal.timeout(4_000) })
    if (!response.ok) throw new Error(`Whistle HTTP ${response.status}`)
    const payload = await response.json()
    const cursor = networkWatchWhistleCursorFromPayload(payload)
    const sessions = networkWatchWhistlePayloadItems(payload)
      .sort((a, b) => Number(a?.startTime || 0) - Number(b?.startTime || 0))
    networkWatchWhistleStatus.available = true
    networkWatchWhistleStatus.lastPollAt = new Date().toISOString()
    networkWatchWhistleStatus.lastError = ''
    if (!networkWatchWhistlePrimed) {
      networkWatchWhistlePrimed = true
      networkWatchWhistleCursor = cursor || networkWatchWhistleCursor
      return
    }
    for (const item of sessions) {
      const sessionId = String(item?.id || '').trim()
      if (!sessionId || networkWatchWhistleSeenIds.has(sessionId)) continue
      networkWatchWhistleSeenIds.add(sessionId)
      if (networkWatchWhistleSeenIds.size > 5000) networkWatchWhistleSeenIds.clear()
      const event = networkWatchWhistleEvent(item)
      networkWatchWhistleStatus.lastClientIp = String(event.context.clientIp || '')
      if (!NETWORK_WATCH_WHISTLE_CAPTURE_LOCAL && isNetworkWatchWhistleLocalClient(event.context.clientIp)) {
        networkWatchWhistleStatus.ignoredLocalCount += 1
        continue
      }
      const accepted = await fetch(`${NETWORK_WATCH_API_BASE}/api/debug/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(4_000)
      })
      if (!accepted.ok) throw new Error(`写入 Whistle 会话失败（HTTP ${accepted.status}）`)
      networkWatchWhistleStatus.lastSessionAt = event.timestamps.endedAt
      networkWatchWhistleStatus.ingestedCount += 1
    }
    networkWatchWhistleCursor = cursor || networkWatchWhistleCursor
  } catch (e) {
    networkWatchWhistleStatus.available = false
    networkWatchWhistleStatus.lastError = e instanceof Error ? e.message : String(e)
  } finally {
    networkWatchWhistleRunning = false
  }
}

function startNetworkWatchWhistleBridge() {
  if (!NETWORK_WATCH_WHISTLE_ENABLED || networkWatchWhistleTimer) return
  const poll = async () => {
    await pollNetworkWatchWhistle()
    networkWatchWhistleTimer = setTimeout(poll, NETWORK_WATCH_WHISTLE_POLL_MS)
  }
  poll().catch(() => {})
}

function networkWatchBridgeEventMatchesActiveExecution(event, execution) {
  if (!event || !execution) return false
  return event?.context?.executionId === execution.id
}

function networkWatchBridgeEventLooksLikeWriteIntent(event) {
  const text = [
    event?.request?.method,
    event?.request?.path,
    event?.request?.url,
    event?.request?.bodySnippet,
    event?.response?.bodySnippet
  ].join('\n')
  return /(POST|PUT|PATCH|DELETE|create|save|submit|finish|callback|pay|order|write|insert|update|完成|保存|提交|领取|支付|下单|复制|回调|落库|写入)/i.test(text)
}

function networkWatchExecutionHasRunnableSqlProbe(execution) {
  return Array.isArray(execution?.watchPoints) && execution.watchPoints.some((point) => point?.kind === 'sql' && point?.sql)
}

function networkWatchExecutionStepNeedsDatabaseCheck(execution) {
  const currentStep = (execution?.steps || []).find((step) => step?.id === execution?.currentStepId)
  const hasStepBoundSqlPoint = Array.isArray(execution?.watchPoints) && execution.watchPoints.some((point) => {
    if (point?.kind !== 'sql' || !point?.sql || !currentStep) return false
    return Array.isArray(point.stepHints) && point.stepHints.some((hint) =>
      hint?.stepId === currentStep.id || Number(hint?.stepIndex) === Number(currentStep.index)
    )
  })
  if (hasStepBoundSqlPoint) return true
  const text = [execution?.currentStepTitle, currentStep?.title, currentStep?.action, currentStep?.expected]
    .filter(Boolean)
    .join('\n')
  return /(数据库|查库|库表|落库|落表|分表|分片|数据校验|数据对比|\b(?:db|sql|mysql)\b)/i.test(text)
}

function shouldNetworkWatchBridgeProbeDatabase(execution, reason) {
  if (!networkWatchExecutionHasRunnableSqlProbe(execution)) return false
  if (reason === 'write-intent' || reason === 'error-event' || reason === 'auto-step') return true
  return networkWatchExecutionStepNeedsDatabaseCheck(execution)
}

function networkWatchBridgeProbeSchedule(event) {
  if (!NETWORK_WATCH_BRIDGE_PROBE_ENABLED || event?.context?.noiseReason) return
  const executionId = String(event?.context?.executionId || '').trim()
  if (!executionId) return
  const status = Number(event?.response?.status || 0)
  let delayMs = 1800
  let reason = 'event'
  if (event?.context?.stepAutoMatched) {
    delayMs = 500
    reason = 'auto-step'
  } else if (status >= 500 || event?.response?.errorType) {
    delayMs = 700
    reason = 'error-event'
  } else if (networkWatchBridgeEventLooksLikeWriteIntent(event)) {
    delayMs = 900
    reason = 'write-intent'
  }
  const existing = networkWatchBridgeProbeTimers.get(executionId)
  if (existing) clearTimeout(existing)
  networkWatchBridgeProbeTimers.set(
    executionId,
    setTimeout(async () => {
      networkWatchBridgeProbeTimers.delete(executionId)
      if (networkWatchBridgeProbeRunning.has(executionId)) return
      networkWatchBridgeProbeRunning.add(executionId)
      try {
        const currentRes = await fetch(`${NETWORK_WATCH_API_BASE}/api/executions/current`)
        const current = currentRes.ok ? await currentRes.json() : null
        const execution = current?.current
        if (!networkWatchBridgeEventMatchesActiveExecution(event, execution)) return
        if (!shouldNetworkWatchBridgeProbeDatabase(execution, reason)) return
        const result = await runNetworkWatchDbProbe()
        console.log(`[agent-analysis-ui] network-watch bridge DB probe: ${reason} · ${result.message}`)
      } catch (e) {
        console.warn(`[agent-analysis-ui] network-watch bridge DB probe skipped: ${e instanceof Error ? e.message : String(e)}`)
      } finally {
        networkWatchBridgeProbeRunning.delete(executionId)
      }
    }, delayMs)
  )
}

function networkWatchEventHasExecution(event) {
  return Boolean(String(event?.context?.executionId || '').trim())
}

function networkWatchAutoContextSchedule(event) {
  if (!NETWORK_WATCH_AUTO_CONTEXT_ENABLED || event?.context?.noiseReason || networkWatchEventHasExecution(event)) return
  if (networkWatchAutoContextTimer) clearTimeout(networkWatchAutoContextTimer)
  networkWatchAutoContextTimer = setTimeout(() => {
    networkWatchAutoContextTimer = undefined
    networkWatchAutoContextMaybeStart().catch((e) => {
      console.warn(`[agent-analysis-ui] network-watch auto context skipped: ${e instanceof Error ? e.message : String(e)}`)
    })
  }, 900)
}

async function networkWatchAutoContextMaybeStart() {
  if (networkWatchAutoContextRunning) return null
  if (Date.now() - networkWatchAutoContextLastStartedAt < 30_000) return null
  networkWatchAutoContextRunning = true
  try {
    const currentRes = await fetch(`${NETWORK_WATCH_API_BASE}/api/executions/current`)
    const current = currentRes.ok ? await currentRes.json() : null
    if (current?.current) return null
    const suggestionResult = await suggestNetworkWatchCases({ limit: 2, eventLimit: 40 })
    const decision = evaluateNetworkWatchAutoContextDecision(suggestionResult, null)
    if (!decision.ready) return null
    const top = suggestionResult.suggestions?.[0]
    const runnerUp = suggestionResult.suggestions?.[1]
    const step = Array.isArray(top.steps) ? top.steps[0] : null
    const userIdRange = decision.userIdRange
    const detectedTesterUserId = decision.detectedTesterUserId
    const lead = decision.lead
    const started = await startNetworkWatchExecutionFromMapping({
      caseId: top.caseId,
      caseFile: top.file,
      caseTitle: top.caseTitle,
      requirementId: top.requirementId,
      requirementTitle: top.requirementTitle,
      testerUserId: detectedTesterUserId,
      userIdRange,
      steps: top.steps || [],
      currentStepId: step?.id,
      currentStepIndex: step?.index,
      currentStepTitle: step?.title,
      watchPoints: top.watchPoints || [],
      mappingSource: 'auto-case-suggestion',
      autoContext: {
        score: top.score,
        confidence: top.confidence,
        reasons: top.reasons,
        eventCount: suggestionResult.eventCount,
        runnerUpScore: runnerUp?.score || 0,
        detectedTesterUserId,
        runtimeParams: suggestionResult.runtimeParams,
        eventSummaries: suggestionResult.eventSummaries || []
      }
    })
    if (started.status >= 200 && started.status < 300 && started.payload?.id) {
      networkWatchAutoContextLastStartedAt = Date.now()
      try {
        const attached = await attachNetworkWatchEventsToExecution(started.payload.id, suggestionResult.eventSummaries || [])
        started.payload.autoContext = {
          ...(started.payload.autoContext || {}),
          attachedEventCount: attached.attached || 0
        }
      } catch (e) {
        console.warn(`[agent-analysis-ui] network-watch auto context attach events failed: ${e instanceof Error ? e.message : String(e)}`)
      }
      try {
        const knowledge = await writeNetworkWatchExecutionKnowledge(started.payload, {
          reason: 'auto-context-events-attached'
        })
        if (knowledge?.path) started.payload.knowledgeNotePath = knowledge.path
      } catch (e) {
        console.warn(`[agent-analysis-ui] network-watch auto context knowledge refresh failed: ${e instanceof Error ? e.message : String(e)}`)
      }
      console.log(`[agent-analysis-ui] network-watch auto context started: ${top.caseId} score=${top.score} lead=${lead}`)
      networkWatchBridgeProbeSchedule({
        context: { executionId: started.payload.id },
        request: { method: 'AUTO', path: '/auto-context', url: '/auto-context', bodySnippet: '' },
        response: { status: 200, bodySnippet: '' }
      })
    }
    return started.payload
  } finally {
    networkWatchAutoContextRunning = false
  }
}

async function startNetworkWatchBridge() {
  if (!NETWORK_WATCH_BRIDGE_PROBE_ENABLED || networkWatchBridgeAbort) return
  const controller = new AbortController()
  networkWatchBridgeAbort = controller
  try {
    const upstream = await fetch(`${NETWORK_WATCH_API_BASE}/api/live/events`, {
      headers: { Accept: 'text/event-stream' },
      signal: controller.signal
    })
    if (!upstream.ok || !upstream.body) {
      throw new Error(`live events HTTP ${upstream.status}`)
    }
    console.log('[agent-analysis-ui] network-watch bridge: live events connected')
    const reader = upstream.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (!controller.signal.aborted) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const chunks = buffer.split(/\n\n/)
      buffer = chunks.pop() || ''
      for (const chunk of chunks) {
        const parsed = parseSseChunk(chunk)
        if (parsed.type !== 'event' || !parsed.data) continue
        try {
          const event = JSON.parse(parsed.data)
          networkWatchAutoContextSchedule(event)
          networkWatchBridgeProbeSchedule(event)
        } catch {
          /* ignore malformed bridge event */
        }
      }
    }
  } catch (e) {
    if (!controller.signal.aborted) {
      console.warn(`[agent-analysis-ui] network-watch bridge disconnected: ${e instanceof Error ? e.message : String(e)}`)
      networkWatchBridgeAbort = undefined
      setTimeout(() => startNetworkWatchBridge(), 3000)
    }
  }
}

function parseSseChunk(chunk) {
  const lines = String(chunk || '').split(/\r?\n/)
  let type = 'message'
  const data = []
  for (const line of lines) {
    if (line.startsWith('event:')) type = line.slice('event:'.length).trim()
    if (line.startsWith('data:')) data.push(line.slice('data:'.length).trim())
  }
  return { type, data: data.join('\n') }
}

async function buildTestcaseMonitorIndex() {
  const files = await listTestcaseFiles('html')
  const reports = []
  for (const file of files) {
    try {
      const text = await readFile(file.path, 'utf8')
      const report = extractTestcaseMappingsFromHtml(text, file.path)
      if (report.cases.length || report.watchPoints.length) reports.push(report)
    } catch {
      /* ignore unreadable testcase file */
    }
  }
  const index = {
    version: 1,
    source: 'html',
    userIdRange: networkWatchTestUserRange(),
    dir: OBSIDIAN_TESTCASE_DIR,
    updatedAt: new Date().toISOString(),
    reports
  }
  await writeFile(TESTCASE_MONITOR_INDEX_PATH, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
  await writeRequirementCaseMap(buildRequirementCaseMapFromIndex(index))
  return index
}

async function readTestcaseMonitorIndex({ refresh = false } = {}) {
  if (!refresh && existsSync(TESTCASE_MONITOR_INDEX_PATH)) {
    try {
      const cached = JSON.parse(await readFile(TESTCASE_MONITOR_INDEX_PATH, 'utf8'))
      if (cached?.source === 'html') return cached
    } catch {
      /* rebuild below */
    }
  }
  return buildTestcaseMonitorIndex()
}

function escapeHtmlText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function escapeHtmlAttr(value) {
  return escapeHtmlText(value).replace(/'/g, '&#39;')
}

function reportDefectRuntimeCss() {
  return `<style data-agent-report-defect-runtime>
    th {
      position: static !important;
      top: auto !important;
      z-index: auto !important;
    }
    .timeline-item .command-block {
      grid-column: 1 / -1 !important;
      width: 100% !important;
    }
    body:has(.report-shell) {
      color: #1f2937;
      background:
        linear-gradient(180deg, #f7fafc 0%, #eef4f7 48%, #edf2f7 100%) !important;
      font-feature-settings: "tnum";
    }
    .report-shell {
      max-width: 1440px !important;
      padding: 28px 28px 60px !important;
    }
    .report-hero {
      border: 1px solid #d8e3ee !important;
      border-radius: 10px !important;
      background:
        linear-gradient(135deg, rgba(255, 255, 255, 0.98) 0%, rgba(248, 251, 252, 0.98) 100%) !important;
      box-shadow: 0 14px 36px rgba(15, 23, 42, 0.07) !important;
    }
    .hero-kicker {
      color: #0f766e !important;
      letter-spacing: 0.08em !important;
    }
    .report-hero h1,
    .report-shell h1 {
      color: #111827 !important;
      font-size: clamp(24px, 2.4vw, 34px) !important;
      line-height: 1.22 !important;
      letter-spacing: 0 !important;
    }
    .hero-summary {
      color: #4b5563 !important;
      line-height: 1.75 !important;
    }
    .chip {
      border-color: #d8e3ee !important;
      background: #f8fafc !important;
      color: #374151 !important;
      border-radius: 7px !important;
      font-weight: 800 !important;
    }
    .status-board {
      gap: 10px !important;
    }
    .status-tile,
    .metric-card {
      border: 1px solid #dce6f0 !important;
      border-radius: 9px !important;
      background: #ffffff !important;
      box-shadow: 0 8px 20px rgba(15, 23, 42, 0.045) !important;
    }
    .status-tile strong,
    .metric-card strong {
      letter-spacing: 0 !important;
    }
    .metric-grid {
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)) !important;
      gap: 12px !important;
    }
    .section {
      margin-top: 26px !important;
    }
    .section h2 {
      display: flex;
      align-items: center;
      gap: 10px;
      color: #111827 !important;
      font-size: 20px !important;
      line-height: 1.35 !important;
      letter-spacing: 0 !important;
    }
    .section h2::before {
      content: "";
      width: 4px;
      height: 18px;
      border-radius: 999px;
      background: #0f766e;
      flex: 0 0 auto;
    }
    .panel,
    .table-wrap,
    .manual-board {
      border: 1px solid #dce6f0 !important;
      border-radius: 10px !important;
      background: #ffffff !important;
      box-shadow: 0 9px 24px rgba(15, 23, 42, 0.05) !important;
    }
    .table-wrap {
      overflow-x: auto !important;
      overflow-y: visible !important;
      max-height: none !important;
    }
    table {
      font-size: 13px !important;
      table-layout: fixed !important;
      min-width: 1360px !important;
    }
    table th:nth-child(1), table td:nth-child(1) { width: 108px !important; }
    table th:nth-child(2), table td:nth-child(2) { width: 220px !important; }
    table th:nth-child(3), table td:nth-child(3) { width: 150px !important; }
    table th:nth-child(4), table td:nth-child(4) { width: 86px !important; }
    table th:nth-child(5), table td:nth-child(5) { width: 260px !important; }
    table th:nth-child(6), table td:nth-child(6) { width: 330px !important; }
    table th:nth-child(7), table td:nth-child(7) { width: 300px !important; }
    th {
      background: #f5f8fb !important;
      color: #374151 !important;
      font-weight: 900 !important;
    }
    td {
      color: #334155 !important;
      background: #ffffff;
    }
    tbody tr:nth-child(even) td {
      background: #fbfdff !important;
    }
    tbody tr:hover td {
      background: #f4f8fc !important;
    }
    .command-block,
    .evidence-block {
      border: 1px solid #d7e2ee !important;
      border-left: 4px solid #64748b !important;
      border-radius: 9px !important;
      background: #f8fafc !important;
      color: #243244 !important;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75);
    }
    .command-block pre,
    .evidence-block pre {
      color: #243244 !important;
      font-size: 12.5px !important;
      line-height: 1.72 !important;
    }
    .issue-stack {
      display: grid !important;
      gap: 16px !important;
    }
    .issue-card {
      border: 1px solid #dce6f0 !important;
      border-left: 5px solid #dc2626 !important;
      border-radius: 10px !important;
      background: #ffffff !important;
      box-shadow: 0 10px 26px rgba(15, 23, 42, 0.055) !important;
      padding: 18px !important;
      overflow: hidden !important;
    }
    .issue-card::before {
      display: none !important;
    }
    .issue-card + .issue-card {
      margin-top: 0 !important;
    }
    .issue-card-head {
      padding-bottom: 12px !important;
      border-bottom: 1px solid #edf2f7 !important;
    }
    .issue-card h3 {
      color: #111827 !important;
      font-size: 18px !important;
      line-height: 1.45 !important;
      letter-spacing: 0 !important;
    }
    .issue-case {
      color: #667085 !important;
    }
    .issue-meta-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
      gap: 10px !important;
      margin-top: 14px !important;
    }
    .issue-meta {
      border: 1px solid #e2e8f0 !important;
      border-radius: 9px !important;
      background: #f8fafc !important;
      padding: 11px 12px !important;
    }
    .issue-meta span {
      color: #64748b !important;
      font-size: 12px !important;
    }
    .issue-meta strong {
      color: #1f2937 !important;
      line-height: 1.65 !important;
    }
    .manual-board {
      padding: 18px !important;
    }
    .manual-grid {
      grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
      gap: 14px !important;
      align-items: stretch !important;
    }
    .manual-card {
      min-width: 0 !important;
      border: 1px solid #dce6f0 !important;
      border-radius: 9px !important;
      background: #ffffff !important;
      box-shadow: 0 7px 18px rgba(15, 23, 42, 0.045) !important;
    }
    .manual-card-head {
      display: flex !important;
      align-items: flex-start !important;
      justify-content: space-between !important;
      gap: 12px !important;
    }
    .manual-card h3 {
      color: #172033 !important;
      font-size: 15px !important;
      line-height: 1.5 !important;
      letter-spacing: 0 !important;
      word-break: normal !important;
      overflow-wrap: break-word !important;
    }
    .manual-meta {
      color: #667085 !important;
      line-height: 1.6 !important;
      word-break: normal !important;
      overflow-wrap: break-word !important;
    }
    .manual-body {
      border-color: #e2e8f0 !important;
      background: #f8fafc !important;
      color: #334155 !important;
      line-height: 1.75 !important;
      word-break: normal !important;
      overflow-wrap: break-word !important;
    }
    .risk-pattern-grid {
      display: grid !important;
      grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
      gap: 16px !important;
      align-items: stretch !important;
      margin-top: 14px !important;
    }
    .risk-pattern-card {
      min-width: 0 !important;
      border: 1px solid #dce6f0 !important;
      border-radius: 10px !important;
      background: #ffffff !important;
      box-shadow: 0 9px 24px rgba(15, 23, 42, 0.05) !important;
      padding: 16px !important;
      overflow: hidden !important;
    }
    .risk-pattern-head {
      display: grid !important;
      grid-template-columns: minmax(0, 1fr) auto !important;
      gap: 10px !important;
      align-items: start !important;
    }
    .risk-pattern-head > div {
      min-width: 0 !important;
    }
    .risk-pattern-head > .badge {
      justify-self: end !important;
      max-width: 180px !important;
      white-space: nowrap !important;
      overflow: hidden !important;
      text-overflow: ellipsis !important;
    }
    .risk-pattern-score {
      display: inline-flex !important;
      width: auto !important;
      color: #0891b2 !important;
      font-size: 12px !important;
      font-weight: 900 !important;
      line-height: 1.4 !important;
      white-space: nowrap !important;
    }
    .risk-pattern-card h3 {
      margin: 6px 0 0 !important;
      color: #111827 !important;
      font-size: 18px !important;
      line-height: 1.45 !important;
      letter-spacing: 0 !important;
      white-space: normal !important;
      word-break: normal !important;
      overflow-wrap: break-word !important;
    }
    .risk-pattern-keywords {
      display: flex !important;
      flex-wrap: wrap !important;
      align-items: center !important;
      gap: 6px !important;
      margin-top: 10px !important;
      min-width: 0 !important;
    }
    .risk-pattern-keywords span,
    .risk-pattern-keywords em {
      display: inline-flex !important;
      align-items: center !important;
      max-width: 100% !important;
      min-height: 24px !important;
      border-radius: 999px !important;
      line-height: 1.35 !important;
      white-space: nowrap !important;
    }
    .risk-pattern-keywords span {
      color: #b42318 !important;
      background: #fff1f0 !important;
      font-size: 12px !important;
      font-weight: 900 !important;
      padding: 3px 8px !important;
    }
    .risk-pattern-keywords em {
      border: 1px solid #fed7d2 !important;
      background: #fff5f5 !important;
      color: #c2410c !important;
      font-style: normal !important;
      font-size: 12px !important;
      font-weight: 900 !important;
      padding: 3px 8px !important;
      overflow: hidden !important;
      text-overflow: ellipsis !important;
    }
    .risk-pattern-card p,
    .risk-pattern-card li {
      color: #475467 !important;
      font-size: 14px !important;
      line-height: 1.72 !important;
      word-break: normal !important;
      overflow-wrap: break-word !important;
    }
    .risk-defect-list {
      display: grid !important;
      gap: 7px !important;
      margin-top: 12px !important;
      padding-top: 12px !important;
      border-top: 1px solid #e2e8f0 !important;
    }
    .risk-defect-list a {
      display: block !important;
      color: #2563eb !important;
      font-weight: 900 !important;
      line-height: 1.45 !important;
      overflow-wrap: anywhere !important;
    }
    .issue-card-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .issue-card-actions .defect-submit-button,
    .issue-card-actions button[data-defect-title] {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      min-height: 38px;
      border-radius: 9px;
      font: inherit;
      font-size: 13px;
      font-weight: 900;
      line-height: 1.2;
      cursor: pointer;
      padding: 9px 14px;
      transition: transform 0.16s ease, box-shadow 0.16s ease, border-color 0.16s ease, background 0.16s ease;
    }
    .issue-card-actions .defect-submit-button::before,
    .issue-card-actions button[data-defect-title]::before {
      content: "";
      width: 14px;
      height: 14px;
      flex: 0 0 auto;
      background: currentColor;
      -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 3v12'/%3E%3Cpath d='m7 8 5-5 5 5'/%3E%3Cpath d='M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4'/%3E%3C/svg%3E") center / contain no-repeat;
      mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 3v12'/%3E%3Cpath d='m7 8 5-5 5 5'/%3E%3Cpath d='M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4'/%3E%3C/svg%3E") center / contain no-repeat;
    }
    .issue-card-actions .defect-submit-button:hover,
    .issue-card-actions button[data-defect-title]:hover {
      transform: translateY(-1px);
    }
    .issue-card-actions .defect-submit-button:disabled,
    .issue-card-actions button[data-defect-title]:disabled {
      cursor: not-allowed;
      opacity: 0.62;
      transform: none;
    }
    .issue-card-actions .defect-submit-button--confirm,
    .issue-card-actions .defect-submit-button--auto,
    .issue-card-actions button[data-defect-submit-mode="confirm"],
    .issue-card-actions button[data-defect-submit-mode="auto"] {
      border: 1px solid rgba(37, 99, 235, 0.3);
      background: linear-gradient(180deg, #eff6ff 0%, #dbeafe 100%);
      color: #175cd3;
      box-shadow: 0 8px 18px rgba(37, 99, 235, 0.11);
    }
    .defect-action-note {
      display: inline-flex;
      align-items: center;
      min-height: 28px;
      border: 1px solid #dbe7f5;
      border-radius: 999px;
      background: #f8fafc;
      color: #475467;
      font-size: 12px;
      font-weight: 800;
      padding: 4px 10px;
    }
    .issue-comment-thread {
      margin-top: 16px;
      overflow: hidden;
      border: 1px solid #dbe7f5;
      border-radius: 10px;
      background: #ffffff;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.78);
    }
    .issue-comment-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      border-bottom: 1px solid #e4ecf5;
      padding: 12px 14px;
    }
    .issue-comment-title {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      color: #172033;
      font-size: 13px;
      font-weight: 950;
      line-height: 1.35;
    }
    .issue-comment-title::before {
      content: "";
      width: 18px;
      height: 18px;
      flex: 0 0 auto;
      border-radius: 7px;
      background: #0f766e;
      -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='18' height='18' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.1' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z'/%3E%3Cpath d='M8 9h8'/%3E%3Cpath d='M8 13h5'/%3E%3C/svg%3E") center / contain no-repeat;
      mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='18' height='18' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.1' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z'/%3E%3Cpath d='M8 9h8'/%3E%3Cpath d='M8 13h5'/%3E%3C/svg%3E") center / contain no-repeat;
    }
    .issue-comment-count {
      display: inline-flex;
      align-items: center;
      min-height: 24px;
      border: 1px solid #d8e3ee;
      border-radius: 999px;
      background: #ffffff;
      color: #475467;
      font-size: 12px;
      font-weight: 900;
      padding: 3px 9px;
      white-space: nowrap;
    }
    .issue-comment-list {
      display: grid;
      gap: 10px;
      padding: 14px;
    }
    .issue-comment-empty {
      border: 1px dashed #cbd8e6;
      border-radius: 9px;
      background: rgba(255, 255, 255, 0.72);
      color: #64748b;
      font-size: 13px;
      font-weight: 800;
      line-height: 1.6;
      padding: 12px;
    }
    .issue-comment-item {
      display: grid;
      grid-template-columns: 32px minmax(0, 1fr);
      gap: 10px;
      align-items: start;
    }
    .issue-comment-avatar {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 32px;
      height: 32px;
      border: 1px solid #b7d4d0;
      border-radius: 9px;
      background: linear-gradient(135deg, #ecfdf5 0%, #e0f2fe 100%);
      color: #0f766e;
      font-size: 13px;
      font-weight: 950;
      box-shadow: 0 5px 12px rgba(15, 118, 110, 0.08);
    }
    .issue-comment-body {
      min-width: 0;
      border: 1px solid #e1e9f2;
      border-radius: 9px;
      background: #ffffff;
      padding: 10px 12px;
      box-shadow: 0 5px 14px rgba(15, 23, 42, 0.035);
    }
    .issue-comment-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
    }
    .issue-comment-author {
      color: #172033;
      font-size: 13px;
      font-weight: 950;
      line-height: 1.35;
    }
    .issue-comment-time {
      color: #667085;
      font-size: 12px;
      font-weight: 800;
      line-height: 1.35;
    }
    .issue-comment-text {
      color: #2f3b4c;
      font-size: 13px;
      line-height: 1.7;
      white-space: pre-wrap;
      word-break: normal;
      overflow-wrap: anywhere;
    }
    .issue-comment-form {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 10px;
      align-items: start;
      background: #ffffff;
      padding: 12px 14px 14px;
    }
    .issue-comment-input {
      width: 100%;
      min-width: 0;
      box-sizing: border-box;
      border: 1px solid #cfdbea;
      border-radius: 9px;
      background: #f8fafc;
      color: #1f2937;
      font: inherit;
      font-size: 13px;
      line-height: 1.45;
      outline: none;
      transition: border-color 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
    }
    .issue-comment-input {
      min-height: 42px;
      resize: vertical;
      padding: 9px 11px;
    }
    .issue-comment-input:focus {
      border-color: #14b8a6;
      background: #ffffff;
      box-shadow: 0 0 0 3px rgba(20, 184, 166, 0.13);
    }
    .issue-comment-send {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      min-height: 40px;
      border: 1px solid rgba(15, 118, 110, 0.28);
      border-radius: 9px;
      background: linear-gradient(180deg, #0f766e 0%, #0b625c 100%);
      color: #ffffff;
      font: inherit;
      font-size: 13px;
      font-weight: 950;
      line-height: 1.2;
      padding: 9px 14px;
      cursor: pointer;
      white-space: nowrap;
      box-shadow: 0 8px 18px rgba(15, 118, 110, 0.16);
      transition: transform 0.16s ease, box-shadow 0.16s ease, opacity 0.16s ease;
    }
    .issue-comment-send::before {
      content: "";
      width: 14px;
      height: 14px;
      flex: 0 0 auto;
      background: currentColor;
      -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m22 2-7 20-4-9-9-4Z'/%3E%3Cpath d='M22 2 11 13'/%3E%3C/svg%3E") center / contain no-repeat;
      mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m22 2-7 20-4-9-9-4Z'/%3E%3Cpath d='M22 2 11 13'/%3E%3C/svg%3E") center / contain no-repeat;
    }
    .issue-comment-send:hover {
      transform: translateY(-1px);
      box-shadow: 0 10px 22px rgba(15, 118, 110, 0.2);
    }
    .issue-comment-send:disabled {
      cursor: not-allowed;
      opacity: 0.62;
      transform: none;
      box-shadow: none;
    }
    .issue-comment-status {
      grid-column: 1 / -1;
      min-height: 18px;
      color: #64748b;
      font-size: 12px;
      font-weight: 850;
      line-height: 1.45;
    }
    .issue-comment-status.success { color: #047857; }
    .issue-comment-status.error { color: #b42318; }
    .issue-meta[data-code-preview-ready="true"] strong,
    .code-preview-link-list {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      gap: 7px;
      min-width: 0;
    }
    .code-preview-trigger {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      max-width: 100%;
      min-height: 30px;
      border: 1px solid #c7d7fe;
      border-radius: 8px;
      background: linear-gradient(180deg, #f8fbff 0%, #edf4ff 100%);
      color: #1d4ed8;
      font: inherit;
      font-size: 12px;
      font-weight: 900;
      line-height: 1.35;
      padding: 5px 9px;
      cursor: pointer;
      text-align: left;
      box-shadow: 0 5px 13px rgba(37, 99, 235, 0.08);
      transition: transform 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
    }
    .code-preview-trigger::before {
      content: "";
      width: 14px;
      height: 14px;
      flex: 0 0 auto;
      background: currentColor;
      -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.15' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m16 18 6-6-6-6'/%3E%3Cpath d='m8 6-6 6 6 6'/%3E%3Cpath d='m14.5 4-5 16'/%3E%3C/svg%3E") center / contain no-repeat;
      mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.15' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m16 18 6-6-6-6'/%3E%3Cpath d='m8 6-6 6 6 6'/%3E%3Cpath d='m14.5 4-5 16'/%3E%3C/svg%3E") center / contain no-repeat;
    }
    .code-preview-trigger:hover {
      transform: translateY(-1px);
      border-color: #93b4fd;
      background: #eff6ff;
      box-shadow: 0 8px 18px rgba(37, 99, 235, 0.13);
    }
    .code-preview-trigger span {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .code-preview-backdrop {
      position: fixed;
      inset: 0;
      z-index: 10000;
      display: none;
      align-items: center;
      justify-content: center;
      padding: 28px;
      background: rgba(15, 23, 42, 0.36);
      backdrop-filter: blur(7px);
    }
    .code-preview-backdrop.is-open { display: flex; }
    .code-preview-modal {
      width: min(1120px, calc(100vw - 56px));
      max-height: min(84vh, 760px);
      display: grid;
      grid-template-rows: auto 1fr auto;
      overflow: hidden;
      border: 1px solid #d8e3ee;
      border-radius: 10px;
      background: #ffffff;
      color: #1f2937;
      box-shadow: 0 28px 70px rgba(15, 23, 42, 0.24);
    }
    .code-preview-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      border-bottom: 1px solid #dce6f0;
      background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%);
      padding: 15px 18px 13px;
    }
    .code-preview-head h3 {
      margin: 0;
      color: #111827;
      font-size: 15px;
      line-height: 1.45;
      letter-spacing: 0;
      word-break: break-all;
    }
    .code-preview-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 7px;
      margin-top: 8px;
    }
    .code-preview-meta span {
      display: inline-flex;
      align-items: center;
      min-height: 24px;
      border: 1px solid #d8e3ee;
      border-radius: 7px;
      background: #f8fafc;
      color: #475467;
      font-size: 12px;
      font-weight: 800;
      padding: 3px 9px;
    }
    .code-preview-close {
      width: 32px;
      height: 32px;
      flex: 0 0 auto;
      border: 1px solid #d8e3ee;
      border-radius: 8px;
      background: #ffffff;
      color: #475467;
      cursor: pointer;
      font-size: 20px;
      line-height: 1;
      box-shadow: 0 4px 12px rgba(15, 23, 42, 0.06);
    }
    .code-preview-close:hover {
      background: #f1f5f9;
      color: #111827;
    }
    .code-preview-body {
      min-height: 260px;
      overflow: auto;
      background: #0b1020;
    }
    .code-preview-lines {
      margin: 0;
      padding: 14px 0;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
      font-size: 13px;
      line-height: 1.72;
    }
    .code-preview-line {
      display: grid;
      grid-template-columns: 58px minmax(0, 1fr);
      gap: 16px;
      min-width: max-content;
      padding: 0 18px;
    }
    .code-preview-line-number {
      user-select: none;
      color: #64748b;
      text-align: right;
    }
    .code-preview-line-code {
      white-space: pre;
      color: #d7e3f4;
    }
    .code-preview-token--keyword { color: #c084fc; font-weight: 850; }
    .code-preview-token--annotation { color: #facc15; font-weight: 850; }
    .code-preview-token--type { color: #67e8f9; font-weight: 850; }
    .code-preview-token--string { color: #86efac; }
    .code-preview-token--number { color: #fbbf24; }
    .code-preview-token--method { color: #93c5fd; font-weight: 780; }
    .code-preview-token--comment { color: #94a3b8; font-style: italic; }
    .code-preview-line.is-current {
      background: rgba(20, 184, 166, 0.17);
      box-shadow: inset 3px 0 0 #14b8a6;
    }
    .code-preview-line.is-current .code-preview-line-number {
      color: #99f6e4;
      font-weight: 900;
    }
    .code-preview-status {
      border-top: 1px solid #dce6f0;
      background: #f8fafc;
      color: #64748b;
      font-size: 12px;
      font-weight: 800;
      line-height: 1.55;
      padding: 10px 18px;
    }
    .code-preview-status.error {
      background: #fff5f5;
      color: #b42318;
    }
    .defect-modal-backdrop {
      position: fixed;
      inset: 0;
      z-index: 9999;
      display: none;
      align-items: center;
      justify-content: center;
      padding: 20px;
      background: rgba(15, 23, 42, 0.52);
    }
    .defect-modal-backdrop.is-open { display: flex; }
    .defect-modal {
      width: min(920px, 100%);
      max-height: min(88vh, 820px);
      overflow: auto;
      border: 1px solid #d9e2ef;
      border-radius: 10px;
      background: #fff;
      box-shadow: 0 30px 90px rgba(15, 23, 42, 0.28);
      padding: 24px;
    }
    .defect-modal h3 {
      margin: 0;
      color: #101828;
      font-size: 22px;
      line-height: 1.35;
      letter-spacing: 0;
    }
    .defect-confirm-notice {
      margin-top: 14px;
      border: 1px solid #fedf89;
      border-radius: 8px;
      background: #fffaeb;
      color: #93370d;
      font-size: 13px;
      font-weight: 800;
      line-height: 1.6;
      padding: 10px 12px;
    }
    .defect-modal p {
      margin: 8px 0 0;
      color: #667085;
      font-size: 13px;
      line-height: 1.65;
    }
    .defect-review-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 14px;
    }
    .defect-review-strip span {
      display: inline-flex;
      align-items: center;
      min-height: 26px;
      border: 1px solid #dbe7f5;
      border-radius: 999px;
      background: #f8fafc;
      color: #344054;
      font-size: 12px;
      font-weight: 800;
      padding: 4px 10px;
    }
    .defect-review-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
      margin-top: 16px;
    }
    .defect-review-item {
      min-width: 0;
      border: 1px solid #e4eaf2;
      border-radius: 8px;
      background: #f8fafc;
      padding: 10px 12px;
    }
    .defect-review-item--wide { grid-column: 1 / -1; }
    .defect-review-item span {
      display: block;
      margin-bottom: 5px;
      color: #667085;
      font-size: 12px;
      font-weight: 800;
    }
    .defect-review-item strong {
      display: block;
      color: #1d2939;
      font-size: 13px;
      line-height: 1.6;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .defect-form-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
      margin-top: 16px;
      padding-top: 16px;
      border-top: 1px solid #e4eaf2;
    }
    .defect-field {
      display: grid;
      gap: 6px;
      color: #344054;
      font-size: 13px;
      font-weight: 800;
    }
    .defect-field input,
    .defect-field select {
      width: 100%;
      min-height: 40px;
      border: 1px solid #d0d5dd;
      border-radius: 8px;
      background: #fff;
      color: #101828;
      font: inherit;
      padding: 8px 10px;
    }
    .defect-field input:focus,
    .defect-field select:focus {
      outline: 2px solid rgba(37, 99, 235, 0.18);
      border-color: rgba(37, 99, 235, 0.48);
    }
    .defect-modal-actions {
      display: flex;
      justify-content: flex-end;
      gap: 10px;
      margin-top: 16px;
    }
    .defect-modal-actions button {
      min-height: 38px;
      border: 1px solid #d0d5dd;
      border-radius: 8px;
      background: #fff;
      color: #344054;
      font: inherit;
      font-weight: 800;
      padding: 8px 14px;
      cursor: pointer;
    }
    .defect-modal-actions .primary {
      border-color: #2563eb;
      background: #2563eb;
      color: #fff;
      box-shadow: 0 8px 18px rgba(37, 99, 235, 0.18);
    }
    .defect-modal-actions button:disabled { cursor: not-allowed; opacity: 0.62; }
    .defect-modal-status,
    .defect-inline-status {
      margin-top: 12px;
      border: 1px solid #cfe0f7;
      border-radius: 8px;
      background: #eff6ff;
      color: #2563eb;
      font-size: 13px;
      font-weight: 800;
      line-height: 1.55;
      padding: 10px 12px;
    }
    .defect-modal-status.error,
    .defect-inline-status.error {
      border-color: rgba(180, 35, 24, 0.24);
      background: #fef3f2;
      color: #b42318;
    }
    .defect-modal-status.success,
    .defect-inline-status.success {
      border-color: rgba(6, 118, 71, 0.24);
      background: #ecfdf3;
      color: #067647;
    }
    @media (max-width: 760px) {
      .defect-modal { padding: 18px; }
      .defect-review-grid,
      .defect-form-grid { grid-template-columns: 1fr; }
      .manual-grid,
      .risk-pattern-grid { grid-template-columns: 1fr !important; }
      .issue-comment-head {
        flex-direction: column;
        align-items: flex-start;
      }
      .issue-comment-form {
        display: grid;
        grid-template-columns: 1fr;
      }
      .issue-comment-send {
        width: 100%;
      }
      .code-preview-backdrop { padding: 12px; }
      .code-preview-head { padding: 14px; }
      .code-preview-line {
        grid-template-columns: 46px minmax(0, 1fr);
        gap: 10px;
        padding: 0 12px;
      }
    }
  </style>`
}

function testcaseExecutionMemoryRuntimeCss() {
  return `<style data-agent-testcase-execution-memory-runtime>
    main.wrap,
    main.page,
    main.container,
    main.report-shell,
    body > .wrap,
    body > .page,
    body > .container,
    body > .report-shell {
      width: 100% !important;
      max-width: none !important;
      margin-left: 0 !important;
      margin-right: 0 !important;
      padding-left: clamp(16px, 2vw, 36px) !important;
      padding-right: clamp(16px, 2vw, 36px) !important;
    }
    .case-toolbar {
      gap: 10px !important;
      align-items: center !important;
      flex-wrap: wrap !important;
    }
    .case-toolbar > .restore-btn {
      display: none !important;
    }
    .case-execution-memory {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-height: 38px;
      margin-left: auto;
      border: 1px solid rgba(37, 99, 235, 0.14);
      border-radius: 10px;
      background: linear-gradient(180deg, #f8fbff 0%, #eef5ff 100%);
      color: #334155;
      font-size: 13px;
      font-weight: 850;
      line-height: 1.35;
      padding: 7px 9px 7px 12px;
      box-shadow: 0 8px 20px rgba(37, 99, 235, 0.08);
    }
    .case-execution-memory strong {
      color: #1d4ed8;
      font-variant-numeric: tabular-nums;
    }
    .case-execution-memory button {
      min-height: 28px;
      border: 1px solid rgba(37, 99, 235, 0.16);
      border-radius: 8px;
      background: #ffffff;
      color: #2563eb;
      font: inherit;
      font-size: 12px;
      font-weight: 900;
      padding: 4px 9px;
      cursor: pointer;
      transition: transform 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;
    }
    .case-execution-memory button:hover {
      transform: translateY(-1px);
      border-color: rgba(37, 99, 235, 0.36);
      box-shadow: 0 7px 15px rgba(37, 99, 235, 0.12);
    }
    .case-table thead th {
      text-align: center !important;
      vertical-align: middle !important;
    }
    .case-table tr.case-executed td {
      background: #f8fbff !important;
    }
    .case-table tr.case-executed td:first-child {
      box-shadow: inset 3px 0 0 #2563eb;
    }
    .case-table tr.case-deleted {
      display: none !important;
    }
    .case-table col.col-priority {
      width: 116px !important;
    }
    .case-table col.col-action {
      width: 96px !important;
    }
    .case-table th.col-action,
    .case-table td.col-action {
      width: 96px !important;
      text-align: center !important;
      vertical-align: middle !important;
    }
    .case-table th.col-priority,
    .case-table td.col-priority,
    .case-table th:nth-child(4),
    .case-table td:nth-child(4) {
      width: 116px !important;
    }
    .case-execution-cell {
      display: grid;
      grid-template-columns: 28px minmax(0, 1fr);
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .case-execution-check {
      position: relative;
      width: 28px;
      height: 28px;
      flex: 0 0 auto;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%);
      color: transparent;
      cursor: pointer;
      box-shadow: 0 4px 11px rgba(15, 23, 42, 0.06);
      transition: transform 0.16s ease, border-color 0.16s ease, background 0.16s ease, box-shadow 0.16s ease, color 0.16s ease;
    }
    .case-execution-check::before {
      content: "";
      width: 15px;
      height: 15px;
      background: currentColor;
      -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M20 6 9 17l-5-5'/%3E%3C/svg%3E") center / contain no-repeat;
      mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M20 6 9 17l-5-5'/%3E%3C/svg%3E") center / contain no-repeat;
    }
    .case-execution-check:hover {
      transform: translateY(-1px);
      border-color: #93b4fd;
      box-shadow: 0 7px 16px rgba(37, 99, 235, 0.12);
    }
    .case-execution-check.is-checked {
      border-color: #2563eb;
      background: linear-gradient(180deg, #3b82f6 0%, #2563eb 100%);
      color: #ffffff;
      box-shadow: 0 8px 18px rgba(37, 99, 235, 0.2);
    }
    .case-execution-priority {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 26px;
      min-width: 38px;
      max-width: 100%;
      border-radius: 999px;
      border: 1px solid #e2e8f0;
      background: #ffffff;
      color: #334155;
      font-size: 13px;
      font-weight: 900;
      line-height: 1.2;
      padding: 4px 9px;
      white-space: nowrap;
    }
    .case-execution-check.is-checked + .case-execution-priority {
      border-color: rgba(37, 99, 235, 0.2);
      background: #eff6ff;
      color: #1d4ed8;
    }
    .case-delete-btn {
      min-height: 30px;
      border: 1px solid rgba(180, 35, 24, 0.18);
      border-radius: 8px;
      background: #fff7f7;
      color: #b42318;
      font: inherit;
      font-size: 12px;
      font-weight: 900;
      padding: 5px 10px;
      cursor: pointer;
      transition: transform 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
    }
    .case-delete-btn:hover {
      transform: translateY(-1px);
      border-color: rgba(180, 35, 24, 0.34);
      background: #fff1f1;
      box-shadow: 0 7px 15px rgba(180, 35, 24, 0.10);
    }
    .case-supplement-open {
      border-color: rgba(14, 165, 198, 0.26) !important;
      background: linear-gradient(135deg, #0ea5c6 0%, #2563eb 100%) !important;
      color: #ffffff !important;
      box-shadow: 0 9px 18px rgba(37, 99, 235, 0.16);
    }
    .case-supplement-backdrop {
      position: fixed;
      inset: 0;
      z-index: 10020;
      display: none;
      align-items: center;
      justify-content: center;
      padding: 26px;
      background: rgba(15, 23, 42, 0.34);
      backdrop-filter: blur(8px);
    }
    .case-supplement-backdrop.is-open {
      display: flex;
    }
    .case-supplement-modal {
      width: min(760px, calc(100vw - 42px));
      max-height: min(86vh, 680px);
      display: grid;
      grid-template-rows: auto 1fr auto;
      overflow: hidden;
      border: 1px solid #d8e3ee;
      border-radius: 14px;
      background: #ffffff;
      color: #172033;
      box-shadow: 0 26px 70px rgba(15, 23, 42, 0.24);
    }
    .case-supplement-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      border-bottom: 1px solid #e2e8f0;
      background: linear-gradient(180deg, #ffffff 0%, #f8fbff 100%);
      padding: 18px 20px 15px;
    }
    .case-supplement-head h3 {
      margin: 0;
      color: #111827;
      font-size: 18px;
      line-height: 1.35;
      letter-spacing: 0;
    }
    .case-supplement-head p {
      margin: 6px 0 0;
      color: #64748b;
      font-size: 13px;
      line-height: 1.6;
    }
    .case-supplement-close {
      width: 34px;
      height: 34px;
      flex: 0 0 auto;
      border: 1px solid #d8e3ee;
      border-radius: 9px;
      background: #ffffff;
      color: #475467;
      cursor: pointer;
      font-size: 22px;
      line-height: 1;
      box-shadow: 0 4px 12px rgba(15, 23, 42, 0.06);
    }
    .case-supplement-body {
      overflow: auto;
      padding: 18px 20px 16px;
    }
    .case-supplement-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 13px;
    }
    .case-supplement-field {
      display: grid;
      gap: 7px;
      min-width: 0;
    }
    .case-supplement-field.wide {
      grid-column: 1 / -1;
    }
    .case-supplement-field span {
      color: #475467;
      font-size: 12px;
      font-weight: 900;
    }
    .case-supplement-field input,
    .case-supplement-field select,
    .case-supplement-field textarea {
      width: 100%;
      min-width: 0;
      border: 1px solid #d8e3ee;
      border-radius: 9px;
      background: #fbfdff;
      color: #172033;
      font: inherit;
      font-size: 13px;
      line-height: 1.55;
      padding: 9px 10px;
      outline: none;
      transition: border-color 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
    }
    .case-supplement-field textarea {
      min-height: 86px;
      resize: vertical;
    }
    .case-supplement-field--scenario textarea {
      min-height: 220px;
      border-radius: 12px;
      background:
        linear-gradient(#ffffff, #ffffff) padding-box,
        linear-gradient(135deg, rgba(37, 99, 235, 0.58), rgba(14, 165, 198, 0.42)) border-box;
      border: 1px solid transparent;
      color: #111827;
      font-size: 14px;
      line-height: 1.75;
      padding: 14px 15px;
      box-shadow: inset 0 1px 0 rgba(15, 23, 42, 0.03);
    }
    .case-supplement-auto-card {
      display: grid;
      gap: 8px;
      margin-top: 14px;
      border: 1px solid rgba(37, 99, 235, 0.14);
      border-radius: 12px;
      background: linear-gradient(180deg, #f8fbff 0%, #f3f8ff 100%);
      color: #475467;
      font-size: 13px;
      line-height: 1.65;
      padding: 12px 14px;
    }
    .case-supplement-auto-card strong {
      color: #1d4ed8;
      font-size: 13px;
    }
    .case-supplement-auto-card span {
      display: block;
    }
    .case-supplement-context {
      margin-top: 10px;
      border: 1px dashed #cbd5e1;
      border-radius: 10px;
      background: #fbfdff;
      color: #64748b;
      font-size: 12px;
      font-weight: 800;
      line-height: 1.55;
      padding: 10px 12px;
    }
    .case-supplement-context.is-ready {
      border-color: rgba(6, 118, 71, 0.28);
      background: #f0fdf4;
      color: #067647;
    }
    .case-supplement-field input:focus,
    .case-supplement-field select:focus,
    .case-supplement-field textarea:focus {
      border-color: #93b4fd;
      background: #ffffff;
      box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.10);
    }
    .case-supplement-checks {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .case-supplement-checks label {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 32px;
      border: 1px solid #d8e3ee;
      border-radius: 999px;
      background: #f8fafc;
      color: #334155;
      font-size: 12px;
      font-weight: 850;
      padding: 5px 10px;
      cursor: pointer;
    }
    .case-supplement-checks input {
      width: 14px;
      height: 14px;
      accent-color: #2563eb;
    }
    .case-supplement-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      border-top: 1px solid #e2e8f0;
      background: #f8fafc;
      padding: 13px 20px;
    }
    .case-supplement-status {
      min-width: 0;
      color: #64748b;
      font-size: 12px;
      font-weight: 850;
      line-height: 1.5;
    }
    .case-supplement-status.success {
      color: #047857;
    }
    .case-supplement-status.error {
      color: #b42318;
    }
    .case-supplement-actions button {
      min-height: 36px;
      border: 1px solid #d8e3ee;
      border-radius: 9px;
      background: #ffffff;
      color: #334155;
      font: inherit;
      font-size: 13px;
      font-weight: 900;
      cursor: pointer;
      padding: 8px 13px;
    }
    .case-supplement-actions .primary {
      border-color: rgba(37, 99, 235, 0.24);
      background: linear-gradient(135deg, #2563eb 0%, #0ea5c6 100%);
      color: #ffffff;
      box-shadow: 0 9px 18px rgba(37, 99, 235, 0.16);
    }
    .case-supplement-actions button:disabled {
      cursor: not-allowed;
      opacity: 0.65;
    }
    @media (max-width: 860px) {
      .case-execution-memory {
        width: 100%;
        margin-left: 0;
        justify-content: space-between;
      }
      .case-supplement-grid {
        grid-template-columns: 1fr;
      }
      .case-supplement-actions {
        align-items: stretch;
        flex-direction: column;
      }
    }
  </style>`
}

function testcaseExecutionMemoryRuntimeScript() {
  return `<script data-agent-testcase-execution-memory-runtime>
    (function () {
      if (window.__agentTestcaseExecutionMemoryRuntimeV2) return;
      window.__agentTestcaseExecutionMemoryRuntimeV2 = true;
      function textFromNode(node) {
        return node ? String(node.textContent || '').replace(/\\s+/g, ' ').trim() : '';
      }
      function escapeHtml(text) {
        return String(text == null ? '' : text).replace(/[&<>"']/g, function (ch) {
          return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
        });
      }
      function storageKey() {
        var path = location.pathname + location.search;
        var title = document.title || '';
        return 'agent-analysis-ui:testcase-execution-memory:v1:' + path + ':' + title;
      }
      function deleteStorageKey() {
        var path = location.pathname + location.search;
        var title = document.title || '';
        return 'agent-analysis-ui:testcase-deleted-cases:v1:' + path + ':' + title;
      }
      function legacyDeleteStorageKey() {
        return 'testcase-hidden:' + location.href;
      }
      function readState() {
        try {
          var raw = localStorage.getItem(storageKey());
          var parsed = raw ? JSON.parse(raw) : {};
          return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (e) {
          return {};
        }
      }
      function writeState(state) {
        try {
          localStorage.setItem(storageKey(), JSON.stringify(state || {}));
        } catch (e) {
          /* localStorage may be unavailable in file previews. */
        }
      }
      function readDeletedState() {
        try {
          var raw = localStorage.getItem(deleteStorageKey());
          var parsed = raw ? JSON.parse(raw) : {};
          var state = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
          var legacyRaw = localStorage.getItem(legacyDeleteStorageKey());
          var legacyIds = legacyRaw ? JSON.parse(legacyRaw) : [];
          if (Array.isArray(legacyIds)) {
            legacyIds.forEach(function (caseId) {
              if (caseId) state[String(caseId)] = state[String(caseId)] || { caseId: String(caseId), source: 'legacy' };
            });
          }
          return state;
        } catch (e) {
          return {};
        }
      }
      function writeDeletedState(state) {
        try {
          localStorage.setItem(deleteStorageKey(), JSON.stringify(state || {}));
        } catch (e) {
          /* localStorage may be unavailable in file previews. */
        }
      }
      function priorityColumnIndex(table) {
        var headers = Array.prototype.slice.call(table.querySelectorAll('thead th'));
        for (var i = 0; i < headers.length; i += 1) {
          if (/优先级/.test(textFromNode(headers[i])) || headers[i].classList.contains('col-priority')) return i;
        }
        return -1;
      }
      function caseIdForRow(row, index) {
        var first = row.querySelector('td');
        var text = textFromNode(first);
        if (text) return text;
        return row.getAttribute('data-case-id') || row.id || 'case-' + index;
      }
      function rowSelectionPayload(row, priority, checked) {
        var cells = row.querySelectorAll('td');
        return {
          caseId: row.dataset.caseExecutionId || caseIdForRow(row, 0),
          caseTitle: textFromNode(cells[1]),
          module: textFromNode(cells[2]),
          priority: priority || textFromNode(cells[3]),
          checked: checked,
          reportTitle: document.title || '',
          reportUrl: location.href,
          source: 'testcase-html-report'
        };
      }
      function notifyNetworkWatchSelection(payload) {
        try {
          localStorage.setItem('agent-analysis-ui:network-watch:selected-test:v1', JSON.stringify(payload || {}));
        } catch (e) {
          /* localStorage may be unavailable. */
        }
        try {
          window.dispatchEvent(new CustomEvent('agent-network-watch-test-selected', { detail: payload }));
        } catch (e) {
          /* CustomEvent may be unavailable in old previews. */
        }
        try {
          fetch('http://127.0.0.1:8787/api/network-watch/report-selection', {
            method: 'POST',
            mode: 'cors',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload || {})
          }).catch(function () {});
        } catch (e) {
          /* agent-analysis-ui may not be running. */
        }
      }
      function rowsForTable(table) {
        return Array.prototype.slice.call(table.querySelectorAll('tbody tr')).filter(function (row) {
          return row.querySelectorAll('td').length;
        });
      }
      function updateSummary(root, rows, state) {
        var total = rows.length;
        var done = rows.filter(function (row) { return state[row.dataset.caseExecutionId]; }).length;
        var summary = root.querySelector('[data-case-execution-summary]');
        if (summary) {
          summary.innerHTML = '<strong>' + done + '</strong><span>/ ' + total + ' 已执行</span>';
        }
      }
      function updateDeleteSummary(root, rows, deletedState) {
        var deleted = rows.filter(function (row) { return deletedState[row.dataset.caseExecutionId]; }).length;
        var summary = root.querySelector('[data-case-delete-summary]');
        if (summary) {
          summary.innerHTML = deleted ? '<strong>' + deleted + '</strong><span> 已删除</span>' : '<span>未删除</span>';
        }
      }
      function applyDeletedRows(rows, deletedState) {
        rows.forEach(function (row) {
          var deleted = Boolean(deletedState[row.dataset.caseExecutionId]);
          row.classList.toggle('case-deleted', deleted);
          row.classList.toggle('hidden-case', deleted);
        });
      }
      function ensureDeleteColumn(table, rows, deletedState) {
        if (!table || table.dataset.caseDeleteReady === 'true') return;
        table.dataset.caseDeleteReady = 'true';
        var colgroup = table.querySelector('colgroup');
        var headers = Array.prototype.slice.call(table.querySelectorAll('thead th'));
        var actionIndex = headers.findIndex(function (header) { return textFromNode(header) === '操作'; });
        var actionHeader = actionIndex >= 0 ? headers[actionIndex] : null;
        if (actionHeader) actionHeader.classList.add('col-action');
        var cols = colgroup ? Array.prototype.slice.call(colgroup.querySelectorAll('col')) : [];
        if (actionIndex >= 0 && cols[actionIndex]) cols[actionIndex].classList.add('col-action');
        if (colgroup && actionIndex < 0 && !colgroup.querySelector('col.col-action')) {
          var col = document.createElement('col');
          col.className = 'col-action';
          colgroup.appendChild(col);
        }
        var headerRow = table.querySelector('thead tr');
        if (headerRow && !headerRow.querySelector('th.col-action')) {
          var th = document.createElement('th');
          th.className = 'col-action';
          th.textContent = '操作';
          headerRow.appendChild(th);
        }
        rows.forEach(function (row) {
          var caseId = row.dataset.caseExecutionId || caseIdForRow(row, 0);
          var cells = row.querySelectorAll('td');
          var td = actionIndex >= 0 ? cells[actionIndex] : null;
          if (!td) {
            td = document.createElement('td');
            td.innerHTML = '<button type="button" class="case-delete-btn" title="从当前报告视图删除此用例">删除</button>';
            row.appendChild(td);
          }
          td.classList.add('col-action');
          var button = td.querySelector('.case-delete-btn, .delete-btn');
          if (!button) {
            button = document.createElement('button');
            button.type = 'button';
            button.textContent = '删除';
            td.appendChild(button);
          }
          button.classList.add('case-delete-btn');
          if (button.dataset.caseDeleteEnhanced === 'true') return;
          button.dataset.caseDeleteEnhanced = 'true';
          button.onclick = null;
          button.title = '从当前报告视图删除此用例';
          button.addEventListener('click', function (event) {
            event.preventDefault();
            event.stopPropagation();
            if (!confirm('删除当前报告视图中的用例 ' + caseId + '？可通过“恢复删除”找回。')) return;
            deletedState[caseId] = { deletedAt: new Date().toISOString(), caseId: caseId };
            writeDeletedState(deletedState);
            row.classList.add('case-deleted');
            updateDeleteSummary(document, rows, deletedState);
          });
        });
        applyDeletedRows(rows, deletedState);
      }
      function removeLegacyRestoreButtons(toolbar) {
        if (!toolbar) return;
        Array.prototype.slice.call(toolbar.children || []).forEach(function (child) {
          if (child.classList && child.classList.contains('restore-btn')) child.remove();
        });
      }
      function reportFileName() {
        try {
          var params = new URLSearchParams(location.search || '');
          var name = params.get('name') || '';
          if (name) return name;
        } catch (e) {
          /* ignore */
        }
        var title = (document.title || '').replace(/^测试用例\\s*[·:：-]\\s*/, '').trim();
        return /\\.html?$/i.test(title) ? title : '';
      }
      function fieldValue(form, name) {
        var field = form && form.elements ? form.elements[name] : null;
        return field ? String(field.value || '').trim() : '';
      }
      function metaContent(name) {
        var node = document.querySelector('meta[name="' + name + '"]');
        return node ? String(node.getAttribute('content') || '').trim() : '';
      }
      function parseJsonMeta(name) {
        var raw = metaContent(name);
        if (!raw) return [];
        try {
          var parsed = JSON.parse(raw);
          return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
          return [];
        }
      }
      function pageSupplementContext() {
        var contexts = parseJsonMeta('agent-branch-app-contexts');
        var defectBranchNode = document.querySelector('[data-defect-backend-branch], [data-defect-frontend-branch]');
        var backendBranch = document.body.dataset.backendBranch || metaContent('backend-branch') || (defectBranchNode ? defectBranchNode.dataset.defectBackendBranch : '') || '';
        var frontendBranch = document.body.dataset.frontendBranch || metaContent('frontend-branch') || (defectBranchNode ? defectBranchNode.dataset.defectFrontendBranch : '') || '';
        var apps = document.body.dataset.agentApps || metaContent('agent-apps') || '';
        if (!contexts.length && apps && (backendBranch || frontendBranch)) {
          contexts = String(apps).split(/[；;,\\s]+/).map(function (app) {
            return {
              app: app,
              backendBranch: backendBranch,
              frontendBranch: frontendBranch
            };
          }).filter(function (item) { return item.app; });
        }
        return {
          branchAppContexts: contexts,
          backendBranch: backendBranch,
          frontendBranch: frontendBranch,
          apps: apps,
          reportTitle: document.title || '',
          reportUrl: location.href
        };
      }
      function pageSupplementContextText() {
        var ctx = pageSupplementContext();
        var apps = [];
        ctx.branchAppContexts.forEach(function (item) {
          if (item && item.app && apps.indexOf(item.app) < 0) apps.push(item.app);
        });
        String(ctx.apps || '').split(/[；;,\\s]+/).forEach(function (app) {
          if (app && apps.indexOf(app) < 0) apps.push(app);
        });
        var parts = [];
        if (apps.length) parts.push('应用 ' + apps.join('、'));
        if (ctx.backendBranch) parts.push('后端 ' + ctx.backendBranch);
        if (ctx.frontendBranch) parts.push('前端 ' + ctx.frontendBranch);
        return parts.join('；');
      }
      function checkedCaseTypes(form) {
        var values = [];
        form.querySelectorAll('input[name="caseTypes"]:checked').forEach(function (input) {
          if (values.indexOf(input.value) < 0) values.push(input.value);
        });
        return values;
      }
      function ensureSupplementModal() {
        var existing = document.querySelector('.case-supplement-backdrop[data-agent-case-supplement]');
        if (existing) return existing;
        var wrap = document.createElement('div');
        wrap.className = 'case-supplement-backdrop';
        wrap.setAttribute('data-agent-case-supplement', 'true');
	        wrap.innerHTML =
	          '<div class="case-supplement-modal" role="dialog" aria-modal="true">' +
	            '<div class="case-supplement-head">' +
	              '<div><h3>补充遗漏用例</h3><p>只写漏掉的场景，系统会自动补全用例字段并同步写入 HTML/Markdown。</p></div>' +
	              '<button type="button" class="case-supplement-close" data-case-supplement-close aria-label="关闭">×</button>' +
	            '</div>' +
	            '<form class="case-supplement-body" data-case-supplement-form>' +
	              '<label class="case-supplement-field case-supplement-field--scenario"><span>补充场景</span><textarea name="supplement" placeholder="写清楚漏掉的一个场景。例如：切换门店后重新进入首页，导购模块应按新门店重新推荐，不应沿用旧门店商品。"></textarea></label>' +
	              '<div class="case-supplement-auto-card"><strong>自动补全</strong><span>提交后会推导标题、模块、优先级、用例类型、前置条件、测试数据、操作步骤、预期结果和后置清理。</span><span>如果要标成冒烟，在场景里写“冒烟”即可；否则默认只作为普通补充用例。</span></div>' +
	              '<div class="case-supplement-context" data-case-supplement-context>正在读取报告上下文…</div>' +
	            '</form>' +
	            '<div class="case-supplement-actions">' +
	              '<div class="case-supplement-status" data-case-supplement-status>填写一个场景即可，其他字段由系统补齐。</div>' +
	              '<div><button type="button" data-case-supplement-close>取消</button> <button type="button" class="primary" data-case-supplement-submit>添加到用例</button></div>' +
	            '</div>' +
	          '</div>';
        document.body.appendChild(wrap);
        wrap.querySelectorAll('[data-case-supplement-close]').forEach(function (button) {
          button.addEventListener('click', function () { wrap.classList.remove('is-open'); });
        });
        wrap.addEventListener('click', function (event) {
          if (event.target === wrap) wrap.classList.remove('is-open');
        });
        wrap.querySelector('[data-case-supplement-submit]').addEventListener('click', function () {
          submitSupplementCase(wrap);
        });
        return wrap;
      }
      function openSupplementModal() {
	        var modal = ensureSupplementModal();
	        var status = modal.querySelector('[data-case-supplement-status]');
	        status.className = 'case-supplement-status';
	        status.textContent = '填写一个场景即可，其他字段由系统补齐。';
	        var context = pageSupplementContextText();
	        var contextNode = modal.querySelector('[data-case-supplement-context]');
	        if (contextNode) {
	          contextNode.className = 'case-supplement-context' + (context ? ' is-ready' : '');
	          contextNode.textContent = context ? ('已读取上下文：' + context) : '当前报告未携带分支/应用上下文，将只按场景内容补全用例。';
	        }
	        modal.classList.add('is-open');
	        var first = modal.querySelector('[name="supplement"]');
	        if (first) first.focus();
	      }
      function submitSupplementCase(modal) {
        var form = modal.querySelector('[data-case-supplement-form]');
        var status = modal.querySelector('[data-case-supplement-status]');
	        var submit = modal.querySelector('[data-case-supplement-submit]');
	        var supplement = fieldValue(form, 'supplement');
	        if (!supplement) {
	          status.className = 'case-supplement-status error';
	          status.textContent = '先写一个遗漏场景，我再帮你补成完整用例。';
	          return;
	        }
        var name = reportFileName();
        if (!name) {
          status.className = 'case-supplement-status error';
          status.textContent = '当前 URL 没有报告文件名，无法写回。请从平台报告列表打开。';
          return;
        }
	        var payload = {
	          reportName: name,
	          supplement: supplement
	        };
	        Object.assign(payload, pageSupplementContext());
        status.className = 'case-supplement-status';
        status.textContent = '正在写入用例文件...';
        if (submit) submit.disabled = true;
        fetch('/api/testcase-reports/supplement-case', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }).then(function (res) {
          return res.text().then(function (text) {
            var data = {};
            try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { error: text }; }
            if (!res.ok) throw new Error(data.error || data.message || '写入失败');
            return data;
          });
        }).then(function (data) {
          status.className = 'case-supplement-status success';
          status.textContent = '已添加 ' + escapeHtml(data.case && data.case.id ? data.case.id : '补充用例') + '，正在刷新报告...';
          window.setTimeout(function () { window.location.reload(); }, 700);
        }).catch(function (error) {
          status.className = 'case-supplement-status error';
          status.textContent = error && error.message ? error.message : '写入失败';
          if (submit) submit.disabled = false;
        });
      }
      function ensureSupplementButton(toolbar) {
        if (!toolbar || toolbar.querySelector('[data-case-supplement-open]')) return;
        var host = toolbar.querySelector('.case-execution-memory') || toolbar;
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'case-supplement-open';
        button.setAttribute('data-case-supplement-open', 'true');
        button.textContent = '补充用例';
        button.addEventListener('click', function (event) {
          event.preventDefault();
          event.stopPropagation();
          openSupplementModal();
        });
        host.appendChild(button);
      }
      function enhanceTestcaseExecutionMemory() {
        var table = document.querySelector('table.case-table');
        if (!table || table.dataset.caseExecutionMemoryReady === 'true') return;
        var priorityIndex = priorityColumnIndex(table);
        if (priorityIndex < 0) return;
        var rows = rowsForTable(table);
        if (!rows.length) return;
        var state = readState();
        var deletedState = readDeletedState();
        table.dataset.caseExecutionMemoryReady = 'true';
        rows.forEach(function (row, index) {
          var cells = row.querySelectorAll('td');
          var cell = cells[priorityIndex];
          if (!cell || cell.querySelector('.case-execution-check')) return;
          var caseId = caseIdForRow(row, index);
          row.dataset.caseExecutionId = caseId;
          var priority = textFromNode(cell) || row.getAttribute('data-priority') || '';
          cell.innerHTML =
            '<div class="case-execution-cell">' +
              '<button type="button" class="case-execution-check" aria-label="标记 ' + caseId.replace(/"/g, '&quot;') + ' 已执行" title="点击标记执行状态"></button>' +
              '<span class="case-execution-priority">' + priority.replace(/[&<>"']/g, function (ch) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]; }) + '</span>' +
            '</div>';
          var check = cell.querySelector('.case-execution-check');
          function applyChecked() {
            var checked = Boolean(state[caseId]);
            check.classList.toggle('is-checked', checked);
            check.setAttribute('aria-pressed', checked ? 'true' : 'false');
            check.title = checked ? '已执行，点击取消标记' : '未执行，点击标记已执行';
            row.classList.toggle('case-executed', checked);
          }
          check.addEventListener('click', function (event) {
            event.preventDefault();
            event.stopPropagation();
            var checked = !state[caseId];
            if (!checked) delete state[caseId];
            else state[caseId] = { checkedAt: new Date().toISOString(), caseId: caseId };
            writeState(state);
            notifyNetworkWatchSelection(rowSelectionPayload(row, priority, checked));
            applyChecked();
            updateSummary(document, rows, state);
          });
          applyChecked();
        });
        ensureDeleteColumn(table, rows, deletedState);
        var toolbar = document.querySelector('#casePanel .case-toolbar, .case-toolbar');
        removeLegacyRestoreButtons(toolbar);
        if (toolbar && !toolbar.querySelector('.case-execution-memory')) {
          var memory = document.createElement('div');
          memory.className = 'case-execution-memory';
          memory.innerHTML =
            '<span data-case-execution-summary></span>' +
            '<span data-case-delete-summary></span>' +
            '<button type="button" data-case-delete-restore>恢复删除</button>' +
            '<button type="button" data-case-execution-reset>清空标记</button>';
          toolbar.appendChild(memory);
          var restoreDeleted = memory.querySelector('[data-case-delete-restore]');
          restoreDeleted.addEventListener('click', function () {
            var deletedCount = rows.filter(function (row) { return deletedState[row.dataset.caseExecutionId]; }).length;
            if (!deletedCount) return;
            if (!confirm('恢复当前报告已删除的 ' + deletedCount + ' 条用例？')) return;
            deletedState = {};
            writeDeletedState(deletedState);
            try { localStorage.removeItem(legacyDeleteStorageKey()); } catch (e) {}
            applyDeletedRows(rows, deletedState);
            updateDeleteSummary(document, rows, deletedState);
          });
          var reset = memory.querySelector('[data-case-execution-reset]');
          reset.addEventListener('click', function () {
            if (!confirm('清空当前报告的用例执行勾选状态？')) return;
            state = {};
            writeState(state);
            rows.forEach(function (row) {
              row.classList.remove('case-executed');
              var check = row.querySelector('.case-execution-check');
              if (check) {
                check.classList.remove('is-checked');
                check.setAttribute('aria-pressed', 'false');
                check.title = '未执行，点击标记已执行';
              }
            });
            updateSummary(document, rows, state);
          });
        }
        if (toolbar) ensureSupplementButton(toolbar);
        updateSummary(document, rows, state);
        updateDeleteSummary(document, rows, deletedState);
      }
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', enhanceTestcaseExecutionMemory);
      } else {
        enhanceTestcaseExecutionMemory();
      }
    })();
  </script>`
}

function reportDefectRuntimeScript() {
  return `<script data-agent-report-defect-runtime>
    (function () {
      if (window.__agentReportDefectRuntimeV2) return;
      window.__agentReportDefectRuntimeV2 = true;
      var currentPayload = null;
      var currentStatus = null;
      function severityFromRisk(risk) {
        if (/致命|阻断|崩溃|白屏/.test(risk || '')) return '1';
        if (/高|严重|失败|缺陷/.test(risk || '')) return '2';
        if (/中|一般/.test(risk || '')) return '3';
        if (/低|轻微|样式|文案|信息不足|无法验证/.test(risk || '')) return '4';
        return '3';
      }
      function normalizedRiskLabel(risk) {
        var text = String(risk || '').trim();
        if (/可能|疑似|中|低|信息不足|无法验证|未执行|跳过|阻塞|环境|账号|外部|人工|未闭环|不闭环|不能闭环|不可闭环|无法证明|未提供|当前仓库/.test(text)) return '可能存在的风险';
        if (/高|严重|致命|阻断|失败|fail|bug|缺陷|异常|不一致|错误/.test(text)) return '高风险';
        return '可能存在的风险';
      }
      function canSubmitRisk(risk) {
        return normalizedRiskLabel(risk) === '高风险';
      }
      function canSubmitDefectButton(button) {
        return false;
      }
      function requiresManualConfirm(button) {
        return true;
      }
      function escapeHtml(text) {
        return String(text || '').replace(/[&<>"']/g, function (ch) {
          return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
        });
      }
      function fieldText(value, fallback) {
        var text = String(value || '').trim();
        return text || fallback || '-';
      }
      function textFromNode(node) {
        return node ? String(node.textContent || '').replace(/\\s+/g, ' ').trim() : '';
      }
      function findMetaText(card, label) {
        var items = card ? card.querySelectorAll('.issue-meta') : [];
        for (var i = 0; i < items.length; i += 1) {
          var name = textFromNode(items[i].querySelector('span'));
          if (name.indexOf(label) >= 0) return textFromNode(items[i].querySelector('strong') || items[i]);
        }
        return '';
      }
      function splitCodePreviewReferences(value) {
        var raw = String(value || '').replace(/\\u00a0/g, ' ').trim();
        if (!raw || raw === '-') return [];
        var matches = raw.match(/(?:[\\w.$@-]+\\/)+(?:[\\w.$@-]+\\.)+(?:java|kt|ts|tsx|js|jsx|vue|go|py|xml|sql|md)(?:#[A-Za-z_$][\\w$]*)?/gi) || [];
        var parts = matches.length ? matches : raw.split(/[;\\n；]+/);
        var seen = {};
        return parts
          .map(function (item) { return String(item || '').replace(/^[\\s\\x60'"]+|[\\s\\x60'"]+$/g, '').replace(/[，,。；;]+$/g, '').trim(); })
          .filter(function (item) { return item && item !== '-' && !seen[item] && (seen[item] = true); });
      }
      function tokenSpan(className, value) {
        return '<span class="code-preview-token--' + className + '">' + escapeHtml(value) + '</span>';
      }
      function highlightPlainCodeSegment(segment) {
        var keywords = /^(public|private|protected|class|interface|enum|extends|implements|static|final|void|return|if|else|for|while|switch|case|break|continue|new|try|catch|throw|throws|import|package|null|true|false|this|super)$/;
        var types = /^(String|Long|Integer|Boolean|BigDecimal|Map|List|Set|Optional|Resource|Autowired|Service|Override|Slf4j|GameService|GameManager|UserManager|PrizeManager|OrderManager|GameTaskManager|UserScoreManager)$/;
        var out = '';
        var tokenRe = /(@[A-Za-z_$][\\w$]*|\\b\\d+(?:\\.\\d+)?L?\\b|\\b[A-Za-z_$][\\w$]*\\b)/g;
        var last = 0;
        var match;
        while ((match = tokenRe.exec(segment))) {
          var token = match[0];
          out += escapeHtml(segment.slice(last, match.index));
          if (token.charAt(0) === '@') {
            out += tokenSpan('annotation', token);
          } else if (/^\\d/.test(token)) {
            out += tokenSpan('number', token);
          } else if (keywords.test(token)) {
            out += tokenSpan('keyword', token);
          } else if (types.test(token) || /^[A-Z][A-Za-z0-9_$]*$/.test(token)) {
            out += tokenSpan('type', token);
          } else if (/^[a-zA-Z_$][\\w$]*$/.test(token) && segment.slice(tokenRe.lastIndex).trim().charAt(0) === '(') {
            out += tokenSpan('method', token);
          } else {
            out += escapeHtml(token);
          }
          last = tokenRe.lastIndex;
        }
        out += escapeHtml(segment.slice(last));
        return out;
      }
      function highlightCodeLine(line) {
        var source = String(line || '');
        var commentIndex = source.indexOf('//');
        var codeSource = commentIndex >= 0 ? source.slice(0, commentIndex) : source;
        var comment = commentIndex >= 0 ? source.slice(commentIndex) : '';
        var out = '';
        var stringRe = /("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*')/g;
        var last = 0;
        var match;
        while ((match = stringRe.exec(codeSource))) {
          out += highlightPlainCodeSegment(codeSource.slice(last, match.index));
          out += tokenSpan('string', match[0]);
          last = stringRe.lastIndex;
        }
        out += highlightPlainCodeSegment(codeSource.slice(last));
        if (comment) out += tokenSpan('comment', comment);
        return out || ' ';
      }
      function renderCodeLines(snippet, startLine, currentLine) {
        var lines = String(snippet || '').split(/\\r?\\n/);
        if (!lines.length) lines = [''];
        return '<div class="code-preview-lines">' + lines.map(function (line, index) {
          var lineNo = Number(startLine || 1) + index;
          return '<div class="code-preview-line' + (lineNo === Number(currentLine || 0) ? ' is-current' : '') + '">' +
            '<span class="code-preview-line-number">' + lineNo + '</span>' +
            '<span class="code-preview-line-code">' + highlightCodeLine(line) + '</span>' +
          '</div>';
        }).join('') + '</div>';
      }
      function ensureCodePreviewModal() {
        var existing = document.querySelector('.code-preview-backdrop[data-agent-code-preview-modal]');
        if (existing) return existing;
        var wrap = document.createElement('div');
        wrap.className = 'code-preview-backdrop';
        wrap.setAttribute('data-agent-code-preview-modal', 'true');
        wrap.innerHTML =
          '<div class="code-preview-modal" role="dialog" aria-modal="true">' +
            '<div class="code-preview-head">' +
              '<div><h3 data-role="title">代码预览</h3><div class="code-preview-meta" data-role="meta"></div></div>' +
              '<button type="button" class="code-preview-close" data-role="close" aria-label="关闭">×</button>' +
            '</div>' +
            '<div class="code-preview-body" data-role="body"></div>' +
            '<div class="code-preview-status" data-role="status">点击代码位置后在这里查看工作区源码。</div>' +
          '</div>';
        document.body.appendChild(wrap);
        wrap.querySelector('[data-role="close"]').addEventListener('click', function () { wrap.classList.remove('is-open'); });
        wrap.addEventListener('click', function (event) { if (event.target === wrap) wrap.classList.remove('is-open'); });
        document.addEventListener('keydown', function (event) {
          if (event.key === 'Escape') wrap.classList.remove('is-open');
        });
        return wrap;
      }
      function showCodePreview(reference) {
        var modal = ensureCodePreviewModal();
        var title = modal.querySelector('[data-role="title"]');
        var meta = modal.querySelector('[data-role="meta"]');
        var body = modal.querySelector('[data-role="body"]');
        var status = modal.querySelector('[data-role="status"]');
        title.textContent = '代码预览';
        meta.innerHTML = '<span>' + escapeHtml(reference) + '</span>';
        body.innerHTML = '';
        status.className = 'code-preview-status';
        status.textContent = '正在读取工作区代码...';
        modal.classList.add('is-open');
        fetch('/api/code-preview?context=140&reference=' + encodeURIComponent(reference), {
          headers: { 'Accept': 'application/json' }
        }).then(function (res) {
          return res.text().then(function (text) {
            var data = {};
            try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { error: text }; }
            if (!res.ok || data.ok === false) {
              var err = new Error(data.error || data.message || '代码预览失败');
              err.data = data;
              throw err;
            }
            return data;
          });
        }).then(function (data) {
          title.textContent = data.relativePath || data.reference || '代码预览';
          meta.innerHTML =
            '<span>' + escapeHtml((data.startLine || 1) + '-' + (data.endLine || 1) + ' / ' + (data.totalLines || 0) + ' 行') + '</span>' +
            (data.symbol ? '<span>符号：' + escapeHtml(data.symbol) + '</span>' : '') +
            (data.language ? '<span>' + escapeHtml(String(data.language).toUpperCase()) + '</span>' : '');
          body.innerHTML = renderCodeLines(data.snippet || '', data.startLine || 1, data.line || 0);
          status.className = 'code-preview-status';
          status.textContent = '只读预览：' + (data.file || data.relativePath || data.reference || '');
          var current = body.querySelector('.code-preview-line.is-current');
          if (current) current.scrollIntoView({ block: 'center' });
        }).catch(function (err) {
          var data = err.data || {};
          body.innerHTML = '';
          status.className = 'code-preview-status error';
          status.textContent = data.error || data.message || err.message || '代码预览失败';
        });
      }
      function fetchCodePreview(reference, context) {
        return fetch('/api/code-preview?context=' + encodeURIComponent(context || 40) + '&reference=' + encodeURIComponent(reference), {
          headers: { 'Accept': 'application/json' }
        }).then(function (res) {
          return res.text().then(function (text) {
            var data = {};
            try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { error: text }; }
            if (!res.ok || data.ok === false) {
              var err = new Error(data.error || data.message || '代码预览失败');
              err.data = data;
              throw err;
            }
            return data;
          });
        });
      }
      function prepareCodePreviewLinks() {
        document.querySelectorAll('.issue-meta').forEach(function (meta) {
          if (meta.dataset.codePreviewReady === 'true') return;
          var label = textFromNode(meta.querySelector('span'));
          if (label.indexOf('代码位置') < 0) return;
          var strong = meta.querySelector('strong');
          var value = meta.getAttribute('data-code-preview-ref') || textFromNode(strong || meta);
          var refs = splitCodePreviewReferences(value);
          if (!refs.length) return;
          if (!strong) {
            strong = document.createElement('strong');
            meta.appendChild(strong);
          }
          meta.dataset.codePreviewReady = 'checking';
          strong.innerHTML = '<span class="code-preview-missing">正在校验源码位置...</span>';
          Promise.all(refs.map(function (ref) {
            return fetchCodePreview(ref, 24)
              .then(function (data) { return { ok: true, ref: ref, data: data }; })
              .catch(function (err) { return { ok: false, ref: ref, error: err && err.message ? err.message : String(err || '') }; });
          })).then(function (items) {
            var found = items.filter(function (item) { return item.ok; });
            var card = meta.closest('.issue-card, .risk-card, article');
            var defectButton = card ? card.querySelector('[data-defect-title]') : null;
            if (!found.length) {
              strong.innerHTML = '<span class="code-preview-missing">源码未命中，不能作为代码证据：' + escapeHtml(refs.join('；')) + '</span>';
              meta.dataset.codePreviewReady = 'missing';
              meta.dataset.codePreviewMissing = 'true';
              meta.removeAttribute('data-code-preview-ref');
              if (defectButton) defectButton.dataset.defectCodePath = '';
              return;
            }
            var list = document.createElement('div');
            list.className = 'code-preview-link-list';
            found.forEach(function (item) {
              var ref = item.data.relativePath || item.data.reference || item.ref;
              var button = document.createElement('button');
              button.type = 'button';
              button.className = 'code-preview-trigger';
              button.dataset.codePreviewRef = ref;
              button.title = item.data.file || ref;
              button.innerHTML = '<span>' + escapeHtml(ref) + '</span>';
              list.appendChild(button);
            });
            strong.innerHTML = '';
            strong.appendChild(list);
            meta.dataset.codePreviewReady = 'true';
            meta.dataset.codePreviewRef = found[0].data.relativePath || found[0].data.file || found[0].ref;
            if (defectButton) defectButton.dataset.defectCodePath = found[0].data.relativePath || found[0].data.file || found[0].ref;
          });
          return;
        });
      }
      function normalizeRiskPatternCards() {
        document.querySelectorAll('.risk-pattern-card').forEach(function (card) {
          var head = card.querySelector('.risk-pattern-head');
          if (!head) return;
          var score = head.querySelector('span:not(.badge)');
          if (score && !score.classList.contains('risk-pattern-score')) score.classList.add('risk-pattern-score');
          var badge = head.querySelector('.badge');
          if (badge && /命中关键词[:：]/.test(badge.textContent || '') && !card.querySelector('.risk-pattern-keywords')) {
            var raw = String(badge.textContent || '').replace(/^\\s*命中关键词[:：]\\s*/, '').trim();
            var keywords = raw.split(/[、,，\\s]+/).map(function (item) { return item.trim(); }).filter(Boolean).slice(0, 6);
            badge.textContent = '历史风险模式';
            if (keywords.length) {
              var wrap = document.createElement('div');
              wrap.className = 'risk-pattern-keywords';
              wrap.innerHTML = '<span>命中关键词：</span>' + keywords.map(function (keyword) {
                return '<em>' + escapeHtml(keyword) + '</em>';
              }).join('');
              head.insertAdjacentElement('afterend', wrap);
            }
          }
        });
      }
      function removeCoverageSection() {
        document.querySelectorAll('.section').forEach(function (section) {
          var title = textFromNode(section.querySelector('h2'));
          if (title.indexOf('覆盖边界') >= 0) section.remove();
        });
      }
      function ensureCardDefectButton(card) {
        if (!card || card.querySelector('[data-defect-title]')) return;
        var title = textFromNode(card.querySelector('h3'));
        if (!title || /未发现明确失败问题|无问题空态/.test(title)) return;
        var actions = card.querySelector('.issue-card-actions');
        if (!actions) {
          actions = document.createElement('div');
          actions.className = 'issue-card-actions';
          card.appendChild(actions);
        }
        var caseText = textFromNode(card.querySelector('.issue-case'));
        var caseParts = caseText.split(/\\s*[·•]\\s*/);
        var analysis = '';
        var paragraphs = card.querySelectorAll('p');
        for (var i = 0; i < paragraphs.length; i += 1) {
          var paragraphText = textFromNode(paragraphs[i]);
          if (/分析/.test(paragraphText)) {
            analysis = paragraphText.replace(/^.*?分析[:：]\\s*/, '');
            break;
          }
        }
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'defect-submit-button defect-submit-button--auto';
        button.dataset.defectTitle = title;
        button.dataset.defectRiskLevel = textFromNode(card.querySelector('.badge')) || '高风险';
        button.dataset.defectSource = document.title || '测试执行报告';
        button.dataset.defectTestcaseName = document.title.replace(/^测试执行报告 · /, '').trim() || document.title || '测试执行报告';
        button.dataset.defectCaseId = caseParts[0] || '';
        button.dataset.defectModule = caseParts.slice(1).join(' · ') || '';
        button.dataset.defectImpact = findMetaText(card, '影响范围');
        button.dataset.defectCodePath = findMetaText(card, '代码位置');
        button.dataset.defectEvidenceType = findMetaText(card, '证据类型');
        button.dataset.defectRequirementBasis = findMetaText(card, '需求依据');
        button.dataset.defectEvidence = textFromNode(card.querySelector('.evidence-block pre')) || textFromNode(card.querySelector('.evidence-block'));
        button.dataset.defectAnalysis = analysis;
        button.dataset.defectReproduce = analysis;
        button.dataset.defectSuggestion = '';
        button.dataset.defectReady = 'false';
        button.dataset.defectSubmitMode = 'auto';
        button.textContent = '提交到飞书缺陷';
        actions.innerHTML = '';
        actions.appendChild(button);
        var note = document.createElement('span');
        note.className = 'defect-action-note';
        note.textContent = '自动补齐后同步';
        actions.appendChild(note);
      }
      function ensureCardDefectButtons() {
        document.querySelectorAll('.issue-card').forEach(ensureCardDefectButton);
      }
      function payloadFromButton(button) {
        var card = button.closest('.issue-card, .risk-card, article') || document.body;
        var codeNode = card.querySelector('code');
        var reportName = document.title.replace(/^测试执行报告 · /, '').trim() || document.title || '测试执行报告';
        var riskLevel = button.dataset.defectRiskLevel || button.dataset.defectSeverity || '';
        riskLevel = normalizedRiskLabel(riskLevel);
        var pageBackendBranch = document.body.dataset.backendBranch || document.querySelector('meta[name="backend-branch"]')?.content || '';
        var pageFrontendBranch = document.body.dataset.frontendBranch || document.querySelector('meta[name="frontend-branch"]')?.content || '';
        return {
          reportName: reportName,
          testcaseName: button.dataset.defectTestcaseName || reportName,
          caseId: button.dataset.defectCaseId || '',
          reportUrl: window.location.href,
          issueTitle: button.dataset.defectTitle || '',
          riskLevel: riskLevel,
          severity: severityFromRisk(riskLevel),
          source: button.dataset.defectSource || document.title || '测试执行报告',
          module: button.dataset.defectModule || '',
          codePath: button.dataset.defectCodePath || '',
          impact: button.dataset.defectImpact || '',
          evidence: button.dataset.defectEvidence || '',
          defectAnalysis: button.dataset.defectAnalysis || '',
          reproduceSteps: button.dataset.defectReproduce || '',
          suggestion: button.dataset.defectSuggestion || '',
          evidenceType: button.dataset.defectEvidenceType || '',
          requirementBasis: button.dataset.defectRequirementBasis || '',
          defectReady: button.dataset.defectReady || '',
          manualConfirmed: button.dataset.defectManualConfirmed || '',
          backendBranch: button.dataset.defectBackendBranch || pageBackendBranch,
          frontendBranch: button.dataset.defectFrontendBranch || pageFrontendBranch,
          tester: button.dataset.defectTester || '王成军',
          description: button.dataset.defectDescription || ''
        };
      }
      function prepareDefectButtons() {
        ensureCardDefectButtons();
        document.querySelectorAll('[data-defect-title]').forEach(function (button) {
          var risk = normalizedRiskLabel(button.dataset.defectRiskLevel || button.dataset.defectSeverity || '');
          button.dataset.defectRiskLevel = risk;
          var direct = false;
          button.dataset.defectSubmitMode = 'auto';
          if (!button.classList.contains('defect-submit-button')) button.classList.add('defect-submit-button');
          button.classList.remove('defect-submit-button--confirm');
          button.classList.add('defect-submit-button--auto');
          button.textContent = '提交到飞书缺陷';
          var card = button.closest('.issue-card, .risk-card, article') || document.body;
          var badge = card.querySelector('.badge.fail, .badge.risk, .badge');
          if (badge && /高风险|中风险|低风险|风险|中|低/.test(badge.textContent || '')) {
            badge.textContent = risk;
            if (risk !== '高风险') {
              badge.classList.remove('fail');
              badge.classList.add('risk');
            }
          }
          var actions = button.closest('.issue-card-actions') || button.parentElement;
          if (!actions) return;
          var existingNote = actions.querySelector('.defect-action-note');
          if (existingNote) {
            existingNote.textContent = '补齐后自动同步';
          } else {
            var note = document.createElement('span');
            note.className = 'defect-action-note';
            note.textContent = '补齐后自动同步';
            actions.appendChild(note);
          }
        });
      }
      function renderStatus(card, className, html) {
        var status = card && card.querySelector ? card.querySelector('.defect-inline-status') : null;
        if (!status && card) {
          status = document.createElement('div');
          var comments = card.querySelector('.issue-comment-thread');
          if (comments && comments.parentElement === card) {
            card.insertBefore(status, comments);
          } else {
            card.appendChild(status);
          }
        }
        if (!status) return null;
        status.className = 'defect-inline-status' + (className ? ' ' + className : '');
        status.innerHTML = html;
        return status;
      }
      function postDefect(payload) {
        return fetch('/api/report-defects/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }).then(function (res) {
          return res.text().then(function (text) {
            var data = {};
            try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { message: text }; }
            if (!res.ok) {
              var err = new Error(data.error || data.message || '提交失败');
              err.data = data;
              throw err;
            }
            return data;
          });
        });
      }
      function previewDefect(payload) {
        return postDefect(Object.assign({}, payload, { dryRun: true }));
      }
      function missingLabel(name) {
        return ({ owner: '经办人', storyId: '关联需求', severity: '严重程度', evidence: '证据', description: '缺陷描述' })[name] || name;
      }
      function renderReview(modal, payload, missingFields) {
        var missing = Array.isArray(missingFields) && missingFields.length
          ? missingFields.map(missingLabel).join('、')
          : '已自动补齐必要字段';
        modal.querySelector('[data-role="review"]').innerHTML =
          (payload.manualConfirmed ? '<div class="defect-confirm-notice">这是人工确认提交：系统不会再用自动门禁阻断，但请确认这是真实缺陷，且经办人与关联需求填写正确。</div>' : '') +
          '<div class="defect-review-strip">' +
            '<span>缺失项：' + escapeHtml(missing) + '</span>' +
            '<span>风险：' + escapeHtml(fieldText(payload.riskLevel, '未标注')) + '</span>' +
            '<span>严重程度：' + escapeHtml(fieldText(payload.severity, '3')) + '</span>' +
          '</div>' +
          '<div class="defect-review-grid">' +
            '<div class="defect-review-item defect-review-item--wide"><span>标题</span><strong>' + escapeHtml(fieldText(payload.issueTitle || payload.title)) + '</strong></div>' +
            '<div class="defect-review-item"><span>模块</span><strong>' + escapeHtml(fieldText(payload.module)) + '</strong></div>' +
            '<div class="defect-review-item"><span>影响范围</span><strong>' + escapeHtml(fieldText(payload.impact)) + '</strong></div>' +
            '<div class="defect-review-item defect-review-item--wide"><span>证据</span><strong>' + escapeHtml(fieldText(payload.evidence)) + '</strong></div>' +
            '<div class="defect-review-item defect-review-item--wide"><span>缺陷分析</span><strong>' + escapeHtml(fieldText(payload.defectAnalysis || payload.analysis)) + '</strong></div>' +
            '<div class="defect-review-item"><span>复现/验证</span><strong>' + escapeHtml(fieldText(payload.reproduceSteps || payload.reproduce)) + '</strong></div>' +
            '<div class="defect-review-item"><span>修复建议</span><strong>' + escapeHtml(fieldText(payload.suggestion)) + '</strong></div>' +
          '</div>';
      }
      function ensureModal() {
        var existing = document.querySelector('.defect-modal-backdrop[data-agent-report-defect-modal]');
        if (existing) return existing;
        document.querySelectorAll('.defect-modal-backdrop:not([data-agent-report-defect-modal])').forEach(function (node) {
          node.remove();
        });
        var wrap = document.createElement('div');
        wrap.className = 'defect-modal-backdrop';
        wrap.setAttribute('data-agent-report-defect-modal', 'true');
        wrap.innerHTML =
          '<div class="defect-modal" role="dialog" aria-modal="true">' +
            '<h3>补齐飞书缺陷信息</h3>' +
            '<p>系统只自动补齐经办人、关联需求和严重程度；缺陷正文只保留核心问题信息。</p>' +
            '<div data-role="review"></div>' +
            '<div class="defect-form-grid">' +
              '<label class="defect-field"><span>经办人</span><input name="owner" placeholder="姓名、邮箱或 user_key" autocomplete="off"></label>' +
              '<label class="defect-field"><span>关联需求</span><input name="storyId" placeholder="需求 ID 或飞书项目链接" autocomplete="off"></label>' +
              '<label class="defect-field"><span>严重程度</span><select name="severity"><option value="2">2 - 严重</option><option value="1">1 - 致命</option><option value="3">3 - 一般</option><option value="4">4 - 轻微</option><option value="5">5 - 建议</option></select></label>' +
            '</div>' +
            '<div class="defect-modal-status" hidden></div>' +
            '<div class="defect-modal-actions"><button type="button" data-role="cancel">取消</button><button type="button" class="primary" data-role="submit">提交缺陷</button></div>' +
          '</div>';
        document.body.appendChild(wrap);
        wrap.querySelector('[data-role="cancel"]').addEventListener('click', function () { wrap.classList.remove('is-open'); });
        wrap.addEventListener('click', function (event) { if (event.target === wrap) wrap.classList.remove('is-open'); });
        wrap.querySelector('[data-role="submit"]').addEventListener('click', function () { submitModal(wrap); });
        return wrap;
      }
      function showModal(payload, status, message, missingFields) {
        currentPayload = payload;
        currentStatus = status;
        var modal = ensureModal();
        modal.querySelector('[name="owner"]').value = payload.owner || '';
        modal.querySelector('[name="storyId"]').value = payload.storyId || '';
        modal.querySelector('[name="severity"]').value = payload.severity || '3';
        renderReview(modal, payload, missingFields || []);
        var modalStatus = modal.querySelector('.defect-modal-status');
        modalStatus.hidden = false;
        modalStatus.className = 'defect-modal-status';
        modalStatus.textContent = message || '请确认信息后提交。';
        modal.classList.add('is-open');
        var firstMissing = missingFields && missingFields.indexOf('storyId') >= 0 ? 'storyId' : 'owner';
        var input = modal.querySelector('[name="' + firstMissing + '"]') || modal.querySelector('[name="owner"]');
        if (input) input.focus();
      }
      function submitModal(modal) {
        var status = modal.querySelector('.defect-modal-status');
        var submitButton = modal.querySelector('[data-role="submit"]');
        var payload = Object.assign({}, currentPayload || {}, {
          owner: modal.querySelector('[name="owner"]').value,
          storyId: modal.querySelector('[name="storyId"]').value,
          severity: modal.querySelector('[name="severity"]').value,
          manualConfirmed: true
        });
        currentPayload = payload;
        renderReview(modal, payload, []);
        status.hidden = false;
        status.className = 'defect-modal-status';
        status.textContent = '正在提交到飞书项目...';
        if (submitButton) submitButton.disabled = true;
        postDefect(payload).then(function (data) {
          var html = '缺陷已创建：<a href="' + escapeHtml(data.url || '#') + '" target="_blank" rel="noreferrer">' + escapeHtml(data.workItemId || data.title || '打开飞书缺陷') + '</a>';
          status.className = 'defect-modal-status success';
          status.innerHTML = html;
          if (currentStatus) {
            currentStatus.className = 'defect-inline-status success';
            currentStatus.innerHTML = html;
          }
          window.setTimeout(function () { modal.classList.remove('is-open'); }, 900);
        }).catch(function (err) {
          var data = err.data || {};
          status.className = 'defect-modal-status error';
          status.textContent = data.error || data.message || err.message || '提交失败';
          if (submitButton) submitButton.disabled = false;
          if (data.payload) {
            currentPayload = Object.assign({}, payload, data.payload || {});
            renderReview(modal, currentPayload, data.missingFields || []);
          }
        });
      }
      function submitPreparedDefect(payload, status, button, card) {
        var submitPayload = Object.assign({}, payload, { manualConfirmed: true });
        if (status) {
          status.className = 'defect-inline-status';
          status.innerHTML = '字段已补齐，正在提交到飞书项目...';
        }
        postDefect(submitPayload).then(function (data) {
          var html = '缺陷已创建：<a href="' + escapeHtml(data.url || '#') + '" target="_blank" rel="noreferrer">' + escapeHtml(data.workItemId || data.title || '打开飞书缺陷') + '</a>';
          renderStatus(card, 'success', html);
        }).catch(function (err) {
          var data = err.data || {};
          if (button) button.disabled = false;
          if (data.missingFields) {
            var nextPayload = Object.assign({}, submitPayload, data.payload || {});
            var msg = data.message || '自动补齐后仍缺少必填字段，请补齐后提交。';
            renderStatus(card, '', escapeHtml(msg));
            showModal(nextPayload, status, msg, data.missingFields || []);
            return;
          }
          renderStatus(card, 'error', escapeHtml(data.error || data.message || err.message || '提交失败'));
        });
      }
      function clientHash(text) {
        var hash = 2166136261;
        var source = String(text || '');
        for (var i = 0; i < source.length; i += 1) {
          hash ^= source.charCodeAt(i);
          hash = Math.imul(hash, 16777619);
        }
        return ('00000000' + (hash >>> 0).toString(16)).slice(-8);
      }
      function cleanFileName(value) {
        return String(value || '').split(/[?#]/)[0].split(/[\\\\/]/).pop().trim();
      }
      function reportNameForComments() {
        try {
          var url = new URL(window.location.href);
          var name = cleanFileName(url.searchParams.get('name') || '');
          if (/\\.html?$/i.test(name)) return name;
        } catch (e) {}
        var meta = document.querySelector('meta[name="agent-report-name"]');
        var metaName = cleanFileName(meta && meta.getAttribute('content'));
        if (/\\.html?$/i.test(metaName)) return metaName;
        var bodyName = cleanFileName(document.body && document.body.dataset ? document.body.dataset.reportName : '');
        if (/\\.html?$/i.test(bodyName)) return bodyName;
        return '';
      }
      function issueCommentPayload(card) {
        var button = card ? card.querySelector('[data-defect-title]') : null;
        var caseText = textFromNode(card && card.querySelector('.issue-case'));
        var caseParts = caseText.split(/\\s*[·•]\\s*/).filter(Boolean);
        var issueTitle = (button && button.dataset.defectTitle) || (card && card.dataset.issueTitle) || textFromNode(card && card.querySelector('h3'));
        var caseId = (button && button.dataset.defectCaseId) || (card && card.dataset.issueCaseId) || caseParts[0] || '';
        var moduleName = (button && button.dataset.defectModule) || (card && card.dataset.issueModule) || caseParts.slice(1).join(' · ') || '';
        var impact = (button && button.dataset.defectImpact) || findMetaText(card, '影响范围');
        var seed = [issueTitle, caseId, moduleName, impact].join('\\n');
        if (card && !card.dataset.issueCommentKey) card.dataset.issueCommentKey = clientHash(seed);
        return {
          reportName: reportNameForComments(),
          issueKey: (card && card.dataset.issueCommentKey) || clientHash(seed),
          issueTitle: issueTitle,
          caseId: caseId,
          module: moduleName,
          impact: impact
        };
      }
      function fetchCommentJson(url, options) {
        return fetch(url, options || {}).then(function (res) {
          return res.text().then(function (text) {
            var data = {};
            try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { error: text }; }
            if (!res.ok || data.ok === false) {
              var err = new Error(data.error || data.message || '留言服务请求失败');
              err.data = data;
              throw err;
            }
            return data;
          });
        });
      }
      function setCommentStatus(thread, className, text) {
        var status = thread && thread.querySelector('[data-role="comment-status"]');
        if (!status) return;
        status.className = 'issue-comment-status' + (className ? ' ' + className : '');
        status.textContent = text || '';
      }
      function reportCommentParams(payload) {
        var params = new URLSearchParams();
        Object.keys(payload || {}).forEach(function (key) {
          if (payload[key]) params.set(key, payload[key]);
        });
        return params.toString();
      }
      function prepareIssueCommentTarget(card, thread) {
        var payload = issueCommentPayload(card);
        if (!payload.reportName) {
          setCommentStatus(thread, 'error', '当前报告不是从报告服务打开，留言无法持久化。请从报告列表打开该 HTML。');
          return;
        }
        thread.dataset.issueKey = payload.issueKey;
      }
      function submitIssueComment(thread) {
        if (!thread) return;
        var card = thread.closest('.issue-card, .risk-card, article') || document.body;
        var input = thread.querySelector('[data-role="comment-input"]');
        var button = thread.querySelector('[data-issue-comment-submit]');
        var text = String(input && input.value || '').trim();
        if (!text) {
          setCommentStatus(thread, 'error', '先写一点要同步给开发/测试的信息。');
          if (input) input.focus();
          return;
        }
        var payload = Object.assign(issueCommentPayload(card), {
          text: text
        });
        if (!payload.reportName) {
          setCommentStatus(thread, 'error', '当前报告不是从报告服务打开，留言无法持久化。请从报告列表打开该 HTML。');
          return;
        }
        if (button) button.disabled = true;
        setCommentStatus(thread, '', '正在同步留言...');
        fetchCommentJson('/api/report-comments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify(payload)
        }).then(function (data) {
          if (input) input.value = '';
          setCommentStatus(thread, 'success', '已同步，打开同一份报告即可看到这条留言。');
        }).catch(function (err) {
          var data = err.data || {};
          setCommentStatus(thread, 'error', data.error || data.message || err.message || '留言同步失败');
        }).finally(function () {
          if (button) button.disabled = false;
        });
      }
      function ensureIssueCommentThread(card) {
        if (!card || card.classList.contains('empty-state')) return;
        var title = textFromNode(card.querySelector('h3'));
        if (!title || /未发现明确失败问题|无问题空态/.test(title)) return;
        if (card.querySelector('.issue-comment-thread[data-agent-report-comments]')) return;
        var thread = document.createElement('div');
        thread.className = 'issue-comment-thread';
        thread.setAttribute('data-agent-report-comments', 'true');
        thread.innerHTML =
          '<div class="issue-comment-form">' +
            '<textarea class="issue-comment-input" data-role="comment-input" maxlength="1200" rows="2" placeholder="写给开发或测试的确认信息，支持 Cmd/Ctrl + Enter 发送"></textarea>' +
            '<button type="button" class="issue-comment-send" data-issue-comment-submit>发送</button>' +
            '<div class="issue-comment-status" data-role="comment-status"></div>' +
          '</div>';
        var actions = card.querySelector('.issue-card-actions');
        if (actions && actions.parentElement === card) {
          actions.insertAdjacentElement('afterend', thread);
        } else {
          card.appendChild(thread);
        }
        prepareIssueCommentTarget(card, thread);
      }
      function prepareIssueComments() {
        document.querySelectorAll('.issue-card').forEach(ensureIssueCommentThread);
      }
      document.addEventListener('click', function (event) {
        var commentButton = event.target && event.target.closest ? event.target.closest('[data-issue-comment-submit]') : null;
        if (commentButton) {
          event.preventDefault();
          event.stopPropagation();
          submitIssueComment(commentButton.closest('.issue-comment-thread'));
          return;
        }
        var codeButton = event.target && event.target.closest ? event.target.closest('[data-code-preview-ref]') : null;
        if (codeButton) {
          event.preventDefault();
          event.stopPropagation();
          showCodePreview(codeButton.dataset.codePreviewRef || codeButton.textContent || '');
          return;
        }
        var button = event.target && event.target.closest ? event.target.closest('[data-defect-title]') : null;
        if (!button) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        var card = button.closest('.issue-card, .risk-card, article') || document.body;
        var risk = normalizedRiskLabel(button.dataset.defectRiskLevel || button.dataset.defectSeverity || '');
        var payload = Object.assign(payloadFromButton(button), {
          riskLevel: risk,
          severity: severityFromRisk(risk),
          manualConfirmed: false
        });
        button.disabled = true;
        var status = renderStatus(card, '', '正在匹配需求和经办人...');
        previewDefect(payload).then(function (data) {
          var nextPayload = Object.assign({}, payload, data.payload || {});
          var missing = [];
          if (!nextPayload.owner) missing.push('owner');
          if (!nextPayload.storyId) missing.push('storyId');
          if (!nextPayload.severity) missing.push('severity');
          if (missing.length) {
            button.disabled = false;
            var msg = '自动补齐后仍缺少必填字段，请补齐后提交。';
            renderStatus(card, '', escapeHtml(msg));
            showModal(nextPayload, status, msg, missing);
            return;
          }
          submitPreparedDefect(nextPayload, status, button, card);
        }).catch(function (err) {
          var data = err.data || {};
          button.disabled = false;
          if (data.missingFields) {
            var nextPayload = Object.assign({}, payload, data.payload || {});
            var msg = data.message || '自动补齐后仍需确认字段。';
            renderStatus(card, '', escapeHtml(msg));
            showModal(nextPayload, status, msg, data.missingFields || []);
            return;
          }
          renderStatus(card, 'error', escapeHtml(data.error || data.message || err.message || '提交失败'));
        });
      }, true);
      document.addEventListener('keydown', function (event) {
        var input = event.target && event.target.closest ? event.target.closest('.issue-comment-input') : null;
        if (!input || event.key !== 'Enter' || (!event.metaKey && !event.ctrlKey)) return;
        event.preventDefault();
        submitIssueComment(input.closest('.issue-comment-thread'));
      });
      function prepareReportRuntime() {
        normalizeRiskPatternCards();
        removeCoverageSection();
        prepareDefectButtons();
        prepareIssueComments();
        prepareCodePreviewLinks();
      }
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', prepareReportRuntime);
      } else {
        prepareReportRuntime();
      }
    })();
  </script>`
}

function injectReportDefectRuntime(content) {
  const raw = String(content || '')
  const hasDefectRuntime = /\bdata-defect-title\b|\bissue-card\b|\brisk-card\b/.test(raw)
  const hasCaseExecutionMemory = /class=["'][^"']*\bcase-table\b/i.test(raw) && /优先级/.test(raw)
  if (!hasDefectRuntime && !hasCaseExecutionMemory) return raw
  let cleaned = raw
    .replace(/<style\b[^>]*data-agent-report-defect-runtime[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*data-agent-report-defect-runtime[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*data-agent-testcase-execution-memory-runtime[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*data-agent-testcase-execution-memory-runtime[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b(?![^>]*data-agent-report-defect-runtime)[^>]*>[\s\S]*?\/api\/report-defects\/submit[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b(?![^>]*data-agent-report-defect-runtime)[^>]*>[\s\S]*?\/api\/code-preview[\s\S]*?<\/script>/gi, '')
  const css = [
    hasDefectRuntime ? reportDefectRuntimeCss() : '',
    hasCaseExecutionMemory ? testcaseExecutionMemoryRuntimeCss() : ''
  ].filter(Boolean).join('\n')
  const script = [
    hasDefectRuntime ? reportDefectRuntimeScript() : '',
    hasCaseExecutionMemory ? testcaseExecutionMemoryRuntimeScript() : ''
  ].filter(Boolean).join('\n')
  cleaned = /<\/head>/i.test(cleaned)
    ? cleaned.replace(/<\/head>/i, `${css}\n</head>`)
    : `${css}\n${cleaned}`
  return /<\/body>/i.test(cleaned)
    ? cleaned.replace(/<\/body>/i, `${script}\n</body>`)
    : `${cleaned}\n${script}`
}

function compactOneLine(value, max = 160) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function testcaseReportStamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}_${p(date.getHours())}${p(date.getMinutes())}`
}

function safeReportSlug(name) {
  const base = path.basename(String(name || 'testcase'), path.extname(String(name || '')))
    .replace(/<\/?title>/gi, '')
    .replace(/<[^>]+>/g, '')
  const cleaned = base
    .replace(/^testcase[_-]?\d{8}(?:[_-]\d{3,4})?[_-]?/i, '')
    .replace(/[^\w\-\u4e00-\u9fff]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
  return (cleaned || 'testcase').slice(0, 48)
}

function extractSelectedMarkdownFromQuestion(question) {
  const text = String(question || '')
  const fileName =
    text.match(/已选择 Markdown 用例：(.+)/)?.[1]?.trim() ||
    text.match(/已选择的 Obsidian Markdown 用例[\s\S]*?已选择 Markdown 用例：(.+)/)?.[1]?.trim() ||
    text.match(/已选择测试用例：(.+)/)?.[1]?.trim() ||
    ''
  const pathLine = text.match(/文件路径：(.+)/)?.[1]?.trim() || ''
  const content = extractPromptFencedBlock(text, '#### Markdown 原文', 'markdown', [
    '同名 HTML 用例：',
    'HTML 用例区：',
    '#### HTML 测试用例区',
    '### 用户说明'
  ])
  const htmlName =
    text.match(/同名 HTML 用例：(.+)/)?.[1]?.trim() ||
    text.match(/已选择 HTML 用例：(.+)/)?.[1]?.trim() ||
    ''
  const htmlPath = text.match(/HTML 文件路径：(.+)/)?.[1]?.trim() || ''
  const htmlContent = extractPromptFencedBlock(text, '#### HTML 测试用例区', 'html', ['### 用户说明']) ||
    extractPromptFencedBlock(text, '#### HTML 测试用例区（包含流程梳理 / 库表 SQL / 测试用例 Tab 执行上下文）', 'html', ['### 用户说明'])
  return { fileName, path: pathLine, content, htmlName, htmlPath, htmlContent }
}

function extractPromptFencedBlock(text, heading, lang = '', nextMarkers = []) {
  const source = String(text || '')
  const headingIndex = source.indexOf(heading)
  if (headingIndex < 0) return ''
  const fenceRe = new RegExp('```' + lang + '\\s*\\n?', 'i')
  const afterHeading = source.slice(headingIndex + heading.length)
  const open = afterHeading.match(fenceRe)
  if (!open || open.index == null) return ''
  const contentStart = headingIndex + heading.length + open.index + open[0].length
  const tail = source.slice(contentStart)
  const markerPositions = nextMarkers
    .map((marker) => tail.indexOf(`\n${marker}`))
    .filter((index) => index >= 0)
  const searchEnd = markerPositions.length ? Math.min(...markerPositions) : tail.length
  const scoped = tail.slice(0, searchEnd)
  const closeIndex = scoped.lastIndexOf('\n```')
  const raw = closeIndex >= 0 ? scoped.slice(0, closeIndex) : scoped
  return raw.trim()
}

function normalizeExecutableCaseId(value, fallbackIndex = 0) {
  const raw = compactOneLine(value, 80)
  const match = raw.match(/\b(?:TC|E2E|FE|BE|API|UI|ADMIN|WEB|H5|APP|SQL|SQ)[_-][A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*\b/i)
  if (match) return match[0].replace(/-/g, '_').toUpperCase()
  return `TC_${String(fallbackIndex || 1).padStart(3, '0')}`
}

function isExecutableCaseId(value) {
  return /\b(?:TC|E2E|FE|BE|API|UI|ADMIN|WEB|H5|APP|SQL|SQ)[_-][A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*\b/i.test(String(value || ''))
}

function testcaseListText(value) {
  if (Array.isArray(value)) return value.map((x) => `- ${compactOneLine(x, 500)}`).join('\n')
  return compactOneLine(value || '', 500)
}

function normalizeParsedTestcaseCase(item, index, source = 'parsed') {
  const normalizedItem = Array.isArray(item)
    ? {
        id: item[0],
        title: item[1],
        module: item[2],
        priority: item[3],
        pre: item[4],
        data: item[5],
        steps: item[6],
        expected: item[7],
        cleanup: item[8],
        remark: item[9]
      }
    : item || {}
  const id = normalizeExecutableCaseId(normalizedItem?.id || normalizedItem?.caseId || normalizedItem?.用例ID || normalizedItem?.['用例 ID'], index + 1)
  const titleRaw = normalizedItem?.title || normalizedItem?.name || normalizedItem?.标题 || normalizedItem?.['标题/描述'] || normalizedItem?.description || normalizedItem?.描述 || id
  const title = compactOneLine(String(titleRaw || '').replace(new RegExp(`^${id}\\s*[-:：]?\\s*`, 'i'), ''), 180) || id
  const module = compactOneLine(normalizedItem?.module || normalizedItem?.scene || normalizedItem?.模块 || normalizedItem?.场景 || normalizedItem?.['模块/场景'] || '未分组', 160)
  const priority = compactOneLine(normalizedItem?.priority || normalizedItem?.优先级 || '', 24)
  const pre = testcaseListText(normalizedItem?.pre ?? normalizedItem?.preconditions ?? normalizedItem?.前置条件)
  const data = testcaseListText(normalizedItem?.data ?? normalizedItem?.testData ?? normalizedItem?.测试数据 ?? normalizedItem?.['测试数据/数据准备/请求参数'])
  const steps = testcaseListText(normalizedItem?.steps ?? normalizedItem?.操作步骤)
  const expected = testcaseListText(normalizedItem?.expected ?? normalizedItem?.预期结果)
  const cleanup = testcaseListText(normalizedItem?.cleanup ?? normalizedItem?.后置清理)
  const remark = testcaseListText(normalizedItem?.remark ?? normalizedItem?.备注)
  const markdown = [
    `#### ${id} ${title}`,
    module ? `- 模块/场景：${module}` : '',
    priority ? `- 优先级：${priority}` : '',
    pre ? `- 前置条件：\n${pre}` : '',
    data ? `- 测试数据：\n${data}` : '',
    steps ? `- 操作步骤：\n${steps}` : '',
    expected ? `- 预期结果：\n${expected}` : '',
    cleanup ? `- 后置清理：\n${cleanup}` : '',
    remark ? `- 备注：\n${remark}` : ''
  ].filter(Boolean).join('\n')
  return { id, title: `${id} ${title}`, module, priority, source, order: index + 1, markdown }
}

function extractHtmlCasesArray(html) {
  const text = String(html || '')
  const match = text.match(/\b(?:const|let|var)\s+cases\s*=\s*(\[[\s\S]*?\n\s*\]);(?:\s*(?:function|const|let|var|document|render|\n)|\s*$)/)
  if (!match) return []
  try {
    const script = new vm.Script(`(${match[1]})`, { timeout: 1000 })
    const value = script.runInNewContext(Object.create(null), { timeout: 1000 })
    if (!Array.isArray(value)) return []
    return value
      .filter((item) => {
        if (Array.isArray(item)) return isExecutableCaseId(item[0])
        return item && typeof item === 'object' && isExecutableCaseId(item.id || item.caseId)
      })
      .map((item, index) => normalizeParsedTestcaseCase(item, index, 'html-cases'))
  } catch {
    return []
  }
}

function decodeHtmlEntities(value) {
  return String(value || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n)
      return Number.isFinite(code) ? String.fromCodePoint(code) : _
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => {
      const code = Number.parseInt(n, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : _
    })
}

function htmlCellText(value) {
  return decodeHtmlEntities(
    String(value || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|li|div|tr|h\d)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  )
}

function extractHtmlTableCases(html) {
  const text = String(html || '')
  const panelMatch = text.match(/<section[^>]+id=["']casePanel["'][\s\S]*?<\/section>\s*<\/main>/i) ||
    text.match(/<section[^>]+id=["']casePanel["'][\s\S]*?(?=<\/main>)/i)
  const scope = panelMatch?.[0] || text
  const tableRe = /<table\b[\s\S]*?<\/table>/gi
  const cases = []
  let tableMatch
  while ((tableMatch = tableRe.exec(scope))) {
    const table = tableMatch[0]
    if (!/用例\s*ID|case\s*id/i.test(htmlCellText(table))) continue
    const headers = [...table.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => htmlCellText(m[1]))
    if (!headers.length) continue
    const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
    for (const row of rows) {
      const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => htmlCellText(m[1]))
      if (!cells.length) continue
      const obj = {}
      headers.forEach((header, index) => {
        if (header) obj[header] = cells[index] || ''
      })
      const id = obj['用例 ID'] || obj['用例ID'] || obj.caseId || obj['Case ID'] || cells[0]
      if (!isExecutableCaseId(id)) continue
      cases.push(normalizeParsedTestcaseCase(obj, cases.length, 'html-table'))
    }
  }
  return cases
}

function splitMarkdownTableRow(line) {
  const trimmed = String(line || '').trim()
  if (!trimmed.includes('|')) return []
  return trimmed
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim().replace(/<br\s*\/?>/gi, '\n'))
}

function isMarkdownTableSeparator(cells) {
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.replace(/\s+/g, '')))
}

function extractMarkdownTableCases(markdown) {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n')
  const cases = []
  for (let i = 0; i < lines.length; i += 1) {
    const headers = splitMarkdownTableRow(lines[i])
    if (!headers.length || !headers.some((h) => /用例\s*ID|case\s*id/i.test(h))) continue
    const sep = splitMarkdownTableRow(lines[i + 1] || '')
    if (!isMarkdownTableSeparator(sep)) continue
    for (let j = i + 2; j < lines.length; j += 1) {
      const cells = splitMarkdownTableRow(lines[j])
      if (!cells.length) break
      const obj = {}
      headers.forEach((header, index) => {
        if (header) obj[header] = cells[index] || ''
      })
      const id = obj['用例 ID'] || obj['用例ID'] || obj.caseId || obj['Case ID'] || cells[0]
      if (isExecutableCaseId(id)) cases.push(normalizeParsedTestcaseCase(obj, cases.length, 'markdown-table'))
    }
  }
  return cases
}

function mergeParsedTestcases(...groups) {
  const seen = new Set()
  const merged = []
  for (const group of groups) {
    for (const item of group || []) {
      const key = String(item.id || '').toUpperCase()
      if (!key || seen.has(key)) continue
      seen.add(key)
      merged.push({ ...item, order: merged.length + 1 })
    }
  }
  return merged
}

function extractMarkdownSection(markdown, headingNames, max = 9000) {
  const text = String(markdown || '').replace(/\r\n?/g, '\n')
  const names = Array.isArray(headingNames) ? headingNames : [headingNames]
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^(#{2,6})\s+(.+?)\s*$/)
    if (!match) continue
    const title = match[2].trim()
    if (!names.some((name) => title.includes(name))) continue
    const level = match[1].length
    const chunk = [lines[i]]
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j].match(/^(#{2,6})\s+(.+?)\s*$/)
      if (next && next[1].length <= level) break
      chunk.push(lines[j])
    }
    const value = chunk.join('\n').trim()
    return value.length > max ? `${value.slice(0, max)}\n\n...（章节已截断）` : value
  }
  return ''
}

function extractHtmlPanelText(html, panelId, max = 7000) {
  const text = String(html || '')
  const re = new RegExp(`<section[^>]+id=["']${panelId}["'][\\s\\S]*?(?=<section[^>]+id=["'][^"']+Panel["']|<\\/main>|<script\\b)`, 'i')
  const match = text.match(re)
  if (!match) return ''
  const value = htmlCellText(match[0])
  return value.length > max ? `${value.slice(0, max)}\n\n...（HTML 面板已截断）` : value
}

function buildTestcaseExecutionReferenceContext(selected) {
  const flow = extractMarkdownSection(selected.content, ['流程梳理', '业务流程图', '主业务流程图']) ||
    extractHtmlPanelText(selected.htmlContent, 'flowPanel')
  const sql = extractMarkdownSection(selected.content, ['库表 SQL', 'SQL/SQ', 'SQL 核验', 'SQ 核验']) ||
    extractHtmlPanelText(selected.htmlContent, 'sqlPanel')
  const parts = []
  if (flow) {
    parts.push([
      '### 全局流程/导图上下文',
      '执行每条用例前必须先对照这段主链路；它只作为上下文，不拆成待执行用例。',
      '```markdown',
      flow,
      '```'
    ].join('\n'))
  }
  if (sql) {
    parts.push([
      '### 全局库表 SQL/SQ 核验上下文',
      '涉及数据落库、状态、奖励、配置、日志或 traceId 时，优先参考这些 SQL/SQ 作为核验证据或人工补测步骤；它只作为上下文，不拆成待执行用例。',
      '```markdown',
      sql,
      '```'
    ].join('\n'))
  }
  return parts.join('\n\n')
}

function splitMarkdownTestCases(markdown) {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n')
  const cases = []
  const caseIdRe = /\b(?:TC|E2E|FE|BE|API|UI|ADMIN|WEB|H5|APP|SQL|SQ)[_-][A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*\b/i
  const headingRe = /^(#{2,6})\s+((?:TC|E2E|FE|BE|API|UI|ADMIN|WEB|H5|APP|SQL|SQ)[_-][A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*[^\n]*)\s*$/i
  let current = null
  let moduleStack = []
  for (const line of lines) {
    const heading = line.match(/^(#{2,6})\s+(.+?)\s*$/)
    const tc = line.match(headingRe)
    if (tc) {
      if (current) cases.push(current)
      const level = tc[1].length
      const title = tc[2].trim()
      const id = title.match(caseIdRe)?.[0] || `TC_${cases.length + 1}`
      current = {
        id,
        title,
        module: moduleStack.map((x) => x.title).join(' / ') || '未分组',
        level,
        markdown: [line]
      }
      continue
    }
    if (heading && current && heading[1].length <= current.level) {
      cases.push(current)
      current = null
    }
    if (heading && !current) {
      const level = heading[1].length
      const title = heading[2].trim()
      moduleStack = moduleStack.filter((x) => x.level < level)
      if (!/^文档信息$/.test(title)) moduleStack.push({ level, title })
    } else if (heading && current) {
      // TC 内部小标题属于该用例内容，不更新模块栈。
    }
    if (current) current.markdown.push(line)
  }
  if (current) cases.push(current)
  return cases.map((item, idx) => ({
    ...item,
    order: idx + 1,
    markdown: item.markdown.join('\n').trim()
  }))
}

async function hydrateSelectedTestcaseSelection(selected) {
  const next = { ...selected }
  const selectedName = path.basename(String(next.fileName || next.path || '').trim())
  const normalizedMarkdownName = selectedName
    ? selectedName.replace(/-脑图版\.md$/i, '.md')
    : ''
  if (!next.content && normalizedMarkdownName) {
    const full = resolveTestcaseFile(normalizedMarkdownName, 'md')
    if (full && existsSync(full)) {
      next.fileName = normalizedMarkdownName
      next.path = full
      next.content = (await readFile(full, 'utf8')).trim()
    }
  }
  const markdownCases = splitMarkdownTestCases(next.content)
  if (!markdownCases.length && normalizedMarkdownName && normalizedMarkdownName !== selectedName) {
    const full = resolveTestcaseFile(normalizedMarkdownName, 'md')
    if (full && existsSync(full)) {
      next.fileName = normalizedMarkdownName
      next.path = full
      next.content = (await readFile(full, 'utf8')).trim()
    }
  }
  const htmlName =
    path.basename(String(next.htmlName || next.htmlPath || '').trim()) ||
    (normalizedMarkdownName ? normalizedMarkdownName.replace(/\.md$/i, '.html') : '')
  if (!next.htmlContent && htmlName) {
    const full = resolveTestcaseFile(htmlName, 'html')
    if (full && existsSync(full)) {
      next.htmlName = htmlName
      next.htmlPath = full
      next.htmlContent = (await readFile(full, 'utf8')).trim()
    }
  }
  return next
}

function extractExecutableTestcases(selected) {
  return mergeParsedTestcases(
    splitMarkdownTestCases(selected.content),
    extractMarkdownTableCases(selected.content),
    extractHtmlCasesArray(selected.htmlContent),
    extractHtmlTableCases(selected.htmlContent)
  ).map((testcase) => ({
    ...testcase,
    requiresCrossSystemEvidence: isCrossServiceTestText(
      [testcase.id, testcase.title, testcase.module, testcase.markdown].filter(Boolean).join('\n')
    )
  }))
}

function isCrossServiceTestText(value) {
  const text = String(value || '')
  return /跨服务|跨系统|上下游|生产者|消费者|生产端|消费端|Dubbo|\bRPC\b|\bMQ\b|RocketMQ|ONS|topic|tag|消息体|事件总线|消息监听|消息消费|motiondata|lefit-motiondata|lefit-prize/i.test(text)
}

function crossServiceEvidenceNames(value) {
  const text = String(value || '').toLowerCase()
  const names = new Set(text.match(/\blefit-[a-z0-9-]+\b/g) || [])
  if (/motiondata|运动数据/.test(text) && !names.has('lefit-motiondata')) names.add('motiondata')
  if (/\bprize\b|奖品服务|勋章服务|奖励服务/.test(text) && !names.has('lefit-prize')) names.add('prize')
  if (/生产者|生产端|上游|producer/.test(text)) names.add('producer-side')
  if (/消费者|消费端|下游|consumer/.test(text)) names.add('consumer-side')
  return names
}

function hasCrossSystemClosureEvidence(value) {
  const text = String(value || '')
  const names = crossServiceEvidenceNames(text)
  const hasBothSides =
    names.size >= 2 ||
    (/(?:生产者|生产端|上游|producer)/i.test(text) && /(?:消费者|消费端|下游|consumer)/i.test(text))
  const hasContractEvidence = /字段|field|单位|unit|DTO|契约|contract|topic|tag|消息体|payload|枚举|enum|类型映射|换算|转换|conversion|取整|阈值|threshold|端到端|E2E|实际消息|消费日志/i.test(text)
  return hasBothSides && hasContractEvidence
}

function normalizedRiskCoverageText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\b(?:tc|be|fe|e2e|risk)[_-]?[a-z0-9_-]*\b/gi, '')
    .replace(/[\s`*_#|:：,，、。；;\/\\()（）\[\]<>《》"'!?！？+-]/g, '')
}

function isRiskRequirementCovered(requiredCase, cases) {
  const required = normalizedRiskCoverageText(requiredCase)
  if (!required) return true
  return (cases || []).some((testcase) => {
    const testcaseText = normalizedRiskCoverageText(
      [testcase.title, testcase.module, testcase.markdown].filter(Boolean).join('\n')
    )
    if (!testcaseText) return false
    if (testcaseText.includes(required) || required.includes(testcaseText)) return true
    const terms = String(requiredCase || '')
      .split(/[、,，；;\/]/)
      .map(normalizedRiskCoverageText)
      .filter((term) => term.length >= 3)
    return terms.length >= 2 && terms.filter((term) => testcaseText.includes(term)).length >= Math.ceil(terms.length * 0.75)
  })
}

function buildRiskSupplementalTestcases(cases, testRisk, limit = 8) {
  const existing = Array.isArray(cases) ? cases : []
  const max = Math.min(12, Math.max(0, Number(limit) || 0))
  if (!max) return []
  const supplements = []
  const seen = new Set()
  for (const pattern of Array.isArray(testRisk?.patterns) ? testRisk.patterns : []) {
    for (const requiredCase of Array.isArray(pattern?.requiredCases) ? pattern.requiredCases : []) {
      const title = compactOneLine(requiredCase, 180)
      const key = normalizedRiskCoverageText(title)
      if (!title || !key || seen.has(key) || isRiskRequirementCovered(title, [...existing, ...supplements])) continue
      seen.add(key)
      const index = supplements.length + 1
      const id = `BE_RISK_${String(index).padStart(3, '0')}`
      const module = `执行前风险补充 / ${compactOneLine(pattern.patternName || pattern.patternKey || '历史风险', 100)}`
      const markdown = [
        `#### ${id} ${title}`,
        `- 模块/场景：${module}`,
        '- 优先级：P1',
        `- 前置条件：命中执行前风险模式「${compactOneLine(pattern.patternName || pattern.patternKey || '历史风险', 100)}」；需要准备可核验的代码、契约、日志或只读数据。`,
        `- 操作步骤：按风险要求验证：${title}。检查相关生产端、消费端、数据变更路径及边界值。`,
        `- 预期结果：${title}；证据可定位、可复核，未形成闭环时不得判定通过。`,
        '- 备注：[执行前自动补例] 来源于项目风险规则，不修改原始测试用例文件。'
      ].join('\n')
      supplements.push({
        id,
        title: `${id} ${title}`,
        module,
        priority: 'P1',
        source: 'preflight-risk',
        riskPatternKey: pattern.patternKey || '',
        requiresCrossSystemEvidence: isCrossServiceTestText(`${pattern.patternKey || ''}\n${pattern.patternName || ''}\n${title}\n${pattern.testFocus || ''}`),
        order: existing.length + index,
        markdown
      })
      if (supplements.length >= max) return supplements
    }
  }
  return supplements
}

function buildPreflightRiskExecutionContext(testRisk, supplementalCases = []) {
  const patterns = Array.isArray(testRisk?.patterns) ? testRisk.patterns : []
  if (!patterns.length && !supplementalCases.length) return ''
  const lines = [
    '### 执行前风险体检',
    testRisk?.summary?.conclusion || '已完成执行前风险体检。',
    ...patterns.slice(0, 5).map((item) => `- ${item.patternName || item.patternKey}：${(item.requiredCases || []).join('；')}`)
  ]
  if (supplementalCases.length) lines.push(`- 已自动补充 ${supplementalCases.length} 条可执行风险用例（${supplementalCases.map((item) => item.id).join('、')}）。`)
  return lines.join('\n')
}

function generationGateRiskPatterns(testRisk) {
  const alwaysGate = new Set(['cross_service_numeric_contract', 'derived_snapshot_recompute'])
  return (Array.isArray(testRisk?.patterns) ? testRisk.patterns : [])
    .filter((pattern) => alwaysGate.has(String(pattern?.patternKey || '')) || Number(pattern?.score || 0) >= 0.65)
    .filter((pattern) => Array.isArray(pattern?.requiredCases) && pattern.requiredCases.length)
    .slice(0, 4)
}

function buildTestcaseGenerationRiskContext(testRisk) {
  const patterns = generationGateRiskPatterns(testRisk)
  if (!patterns.length) return ''
  return [
    '### 生成期风险覆盖门禁（必须落实为正式用例）',
    testRisk?.summary?.conclusion || '已完成生成前风险体检。',
    '以下每一项必须出现在 HTML 与完整 Markdown 的正式测试用例中，不能只写在风险说明、待确认或流程图里。',
    '用例标题或备注必须保留对应必测项原文，并标注 `[风险补例:<patternKey>]`，以便发布器校验。',
    ...patterns.flatMap((pattern) => [
      `- ${pattern.patternName || pattern.patternKey}（${pattern.patternKey}，命中 ${Math.round(Number(pattern.score || 0) * 100)}%）`,
      ...(pattern.requiredCases || []).map((requiredCase) => `  - ${requiredCase}`)
    ])
  ].join('\n')
}

function generatedTestcaseRiskCoverageFailures(artifacts, testRisk) {
  const patterns = generationGateRiskPatterns(testRisk)
  if (!patterns.length) return []
  const failures = []
  for (const artifact of Array.isArray(artifacts) ? artifacts : []) {
    const name = String(artifact?.name || '测试用例产物')
    const text = String(artifact?.text || '')
    const type = String(artifact?.type || '').toLowerCase()
    let formalCaseText = ''
    if (type === 'html') {
      const markerIndex = text.indexOf('id="casePanel"')
      const startIndex = markerIndex >= 0 ? text.lastIndexOf('<section', markerIndex) : -1
      const endIndex = markerIndex >= 0 ? text.indexOf('</main>', markerIndex) : -1
      formalCaseText = startIndex >= 0 ? text.slice(startIndex, endIndex >= 0 ? endIndex : text.length) : ''
    } else {
      formalCaseText = splitMarkdownTestCases(text).map((testcase) => testcase.markdown).join('\n\n')
    }
    const cases = formalCaseText ? [{ title: '', module: '', markdown: formalCaseText }] : []
    for (const pattern of patterns) {
      const missing = (pattern.requiredCases || []).filter((requiredCase) => !isRiskRequirementCovered(requiredCase, cases))
      const marker = `[风险补例:${pattern.patternKey}]`
      if (missing.length || !formalCaseText.includes(marker)) {
        const details = [
          missing.length ? `缺少：${missing.join('；')}` : '',
          !formalCaseText.includes(marker) ? `缺少标记 ${marker}` : ''
        ].filter(Boolean).join('；')
        failures.push(`${name} 未把「${pattern.patternName || pattern.patternKey}」落实为正式用例：${details}`)
      }
    }
  }
  return failures
}

function parseCaseAgentResult(testcase, payload, rawText) {
  const source = payload && typeof payload === 'object' ? payload : {}
  const parsedOk = Boolean(payload && typeof payload === 'object')
  const statusRaw = String(source.status || source.result || '').toLowerCase()
  let status =
    statusRaw.includes('fail') || statusRaw.includes('失败')
      ? 'fail'
      : statusRaw.includes('block') || statusRaw.includes('阻塞')
        ? 'blocked'
        : statusRaw.includes('skip') || statusRaw.includes('未执行') || statusRaw.includes('跳过')
          ? 'skip'
          : statusRaw.includes('risk') || statusRaw.includes('风险')
            ? 'risk'
            : parsedOk
              ? 'pass'
              : 'skip'
  const issues = Array.isArray(source.issues)
    ? source.issues.map((x, i) => ({
        title: compactOneLine(x?.title || `${testcase.id} 风险 ${i + 1}`, 120),
        riskLevel: normalizeExecutionRiskLevel(x?.riskLevel || x?.severity || status, status),
        impact: compactOneLine(x?.impact || testcase.title, 260),
        evidence: compactOneLine(x?.evidence || x?.reason || '', 600),
        codePath: compactOneLine(x?.codePath || x?.filePath || x?.path || source.codePath || '', 360),
        analysis: compactOneLine(x?.analysis || x?.defectAnalysis || x?.rootCause || source.analysis || source.note || '', 800),
        reproduce: compactOneLine(x?.reproduce || x?.reproduceSteps || testcase.markdown, 600),
        suggestion: compactOneLine(x?.suggestion || x?.fix || '', 600),
        evidenceType: compactOneLine(x?.evidenceType || x?.proofType || '', 80),
        requirementBasis: compactOneLine(x?.requirementBasis || x?.basis || '', 240),
        defectReady: normalizeExecutionDefectReadyFlag(x?.defectReady ?? x?.canSubmitDefect ?? x?.confirmedDefect)
      }))
    : []
  const statusContext = [
    statusRaw,
    source.method,
    source.verification,
    source.evidence,
    source.summary,
    source.note,
    source.remark,
    rawText
  ].filter(Boolean).join('\n')
  if (status === 'blocked' && isExecutionPreconditionGap(statusContext)) {
    status = 'skip'
  }
  return normalizeCaseExecutionOutcome({
    id: testcase.id,
    title: compactOneLine(source.title || testcase.title, 180),
    module: compactOneLine(source.module || testcase.module, 120),
    priority: compactOneLine(source.priority || '', 24),
    status,
    method: compactOneLine(source.method || source.verification || '单条 Agent 静态/命令验证', 160),
    evidence: compactOneLine(source.evidence || source.summary || rawText || '', 800),
    note: compactOneLine(
      source.note || source.remark || (parsedOk ? '' : '单条执行未返回合法 JSON，需人工复核该用例。'),
      500
    ),
    requiresCrossSystemEvidence: testcase.requiresCrossSystemEvidence === true,
    issues,
    raw: rawText
  })
}

function isExecutionPreconditionGap(value) {
  const text = String(value || '')
  return /执行器|执行进程失败|批次执行|单条执行|未返回合法 JSON|未配置 Cursor|Codex CLI|Cursor Agent|输出超过限制|执行超时|账号|登录态|外部环境|测试环境|预发|压测环境|数据库写权限|真实设备|当前仓库无法|本仓库无法|未部署|运营后台|低代码|Leda|Sonic|RPA|企微|MQ|RocketMQ|ONS|支付宝|沙箱|真实用户|可写 DB|无.*权限|缺少.*环境|无法真实执行/.test(text)
}

function hasExecutionSupportEvidence(value) {
  const text = String(value || '')
  if (hasExecutionNegativeFinding(text)) return false
  return /代码(?:审查|走读|静态检查).*(?:通过|一致|满足|支撑|已实现|覆盖)|代码.*(?:已实现|存在.*校验|满足.*预期|与.*一致)|接口契约.*(?:一致|支撑|满足)|配置.*(?:存在|支撑|已配置|生效)|静态(?:验证|代码审查|检查).*(?:通过|支撑|满足)|单测.*(?:通过|覆盖|存在|断言)|测试通过|断言通过|契约一致|已通过|已覆盖|实现与.*一致|满足(?:用例|预期|要求)|支撑(?:核心|主链路|预期)/i.test(text)
}

function hasExecutionNegativeFinding(value) {
  const normalized = String(value || '')
    .replace(/未发现(?:明显)?(?:问题|异常|缺陷|不一致|风险)/g, '')
    .replace(/没有发现(?:明显)?(?:问题|异常|缺陷|不一致|风险)/g, '')
    .replace(/无(?:明显)?(?:问题|异常|缺陷|不一致|风险)/g, '')
  return /不(?:满足|支持|符合|一致|通过|生效)|未(?:实现|覆盖|配置|校验|返回|通过|生效)|缺少|缺失|遗漏|没有.*(?:校验|限制|拦截|判断)|无.*(?:校验|限制|拦截|判断)|失败|异常|错误|报错|断言失败|命令失败|高风险|缺陷|bug|不一致|可绕过|越权|串(?:门店|商户)|污染/i.test(normalized)
}

function hasConfirmedExecutionDefect(result) {
  return result.issues.some((issue) => shouldSubmitExecutionIssue(issue, result))
}

function normalizeCaseExecutionOutcome(result) {
  const text = [
    result.method,
    result.evidence,
    result.note,
    ...result.issues.flatMap((issue) => [
      issue.title,
      issue.riskLevel,
      issue.evidence,
      issue.analysis,
      issue.evidenceType,
      issue.requirementBasis
    ])
  ].filter(Boolean).join('\n')

  if (
    result.requiresCrossSystemEvidence === true &&
    (result.status === 'pass' ||
      ((result.status === 'blocked' || result.status === 'skip') && hasExecutionSupportEvidence(text))) &&
    !hasCrossSystemClosureEvidence(text) &&
    !hasConfirmedExecutionDefect(result)
  ) {
    return {
      ...result,
      status: 'risk',
      note: compactOneLine(
        [result.note, '该用例涉及跨服务链路，但证据未同时闭环生产端、消费端及字段/单位/消息契约，禁止仅凭单仓库静态实现判定通过。']
          .filter(Boolean)
          .join('；'),
        500
      )
    }
  }

  if (
    (result.status === 'blocked' || result.status === 'skip') &&
    hasExecutionSupportEvidence(text) &&
    (result.requiresCrossSystemEvidence !== true || hasCrossSystemClosureEvidence(text)) &&
    !hasConfirmedExecutionDefect(result)
  ) {
    return {
      ...result,
      status: 'pass',
      note: compactOneLine(
        [result.note, '已按代码/配置/接口契约证据判定核心预期通过；真实环境或跨系统协同链路仍作为人工补测项保留。']
          .filter(Boolean)
          .join('；'),
        500
      )
    }
  }
  if (result.status === 'fail' && isExecutionPreconditionGap(text) && !hasConfirmedExecutionDefect(result)) {
    return {
      ...result,
      status: 'skip',
      note: compactOneLine(
        [result.note, '失败原因属于环境/账号/外部依赖或执行器缺口，未达到确认缺陷门槛，已归类为未执行/待补测。']
          .filter(Boolean)
          .join('；'),
        500
      )
    }
  }
  if (result.status === 'blocked' && isExecutionPreconditionGap(text)) {
    return {
      ...result,
      status: 'skip',
      note: compactOneLine(
        [result.note, '阻塞原因属于环境/账号/外部依赖缺口，已归类为未执行/待补测，不计业务阻塞。']
          .filter(Boolean)
          .join('；'),
        500
      )
    }
  }
  if (result.status === 'fail' && !hasConfirmedExecutionDefect(result)) {
    return {
      ...result,
      status: 'risk',
      note: compactOneLine(
        [result.note, '失败结论缺少明确需求依据和可复现缺陷证据，已归类为待确认风险，禁止直接转缺陷。']
          .filter(Boolean)
          .join('；'),
        500
      )
    }
  }
  return result
}

function normalizeExecutionRiskLevel(value, status = '') {
  const text = String(value || '').trim()
  const statusText = String(status || '').toLowerCase()
  if (/可能|疑似|中|低|信息不足|无法验证|未执行|跳过|阻塞|blocked|skip|环境|账号|外部|人工|未闭环|不闭环|不能闭环|不可闭环|无法证明|未提供|当前仓库/.test(text)) {
    return '可能存在的风险'
  }
  if (/高|严重|致命|阻断|失败|fail|bug|缺陷|异常|不一致|错误/.test(text)) return '高风险'
  if (statusText === 'fail') return '高风险'
  return '可能存在的风险'
}

function normalizeExecutionDefectReadyFlag(value) {
  if (value === true || value === false) return value
  const text = String(value ?? '').trim()
  if (!text) return null
  if (/^(true|yes|y|1|是|可提交|已确认|confirmed)$/i.test(text)) return true
  if (/^(false|no|n|0|否|不可提交|待确认|未确认|risk|blocked)$/i.test(text)) return false
  return null
}

function executionIssueUncertaintyText(issue, result) {
  return [
    issue?.title,
    issue?.riskLevel,
    issue?.impact,
    issue?.evidence,
    issue?.analysis,
    issue?.reproduce,
    issue?.suggestion,
    issue?.evidenceType,
    issue?.requirementBasis,
    result?.method,
    result?.evidence,
    result?.note
  ].filter(Boolean).join('\n')
}

function isExecutionIssueUnconfirmed(issue, result) {
  const text = executionIssueUncertaintyText(issue, result)
  return /可能|疑似|风险规则|规则命中|覆盖缺口|待确认|需确认|人工补测|人工验证|无法验证|无法闭环|不能闭环|不可闭环|未闭环|未执行|未能实际执行|阻塞|blocked|skip|环境|账号|外部|设备|MQ|RPA|Sonic|企微|当前仓库无法|本仓库无法|未提供|假设|以.*为准|配置快照缺失|PRD未说明|技术方案未说明/.test(text)
}

function hasExecutionIssueConfirmedBasis(issue) {
  const evidenceType = String(issue?.evidenceType || '').trim()
  const basis = String(issue?.requirementBasis || '').trim()
  const ready = normalizeExecutionDefectReadyFlag(issue?.defectReady)
  if (ready !== true) return false
  if (!/代码不一致|命令失败|断言失败|接口契约不一致|配置错误|已复现|confirmed|code_mismatch|command_failure|assertion_failure|contract_mismatch|config_error/i.test(evidenceType)) {
    return false
  }
  if (!basis || /仅测试用例|用例假设|风险规则|覆盖缺口|待确认|未确认|testcase only|assumption|risk rule/i.test(basis)) {
    return false
  }
  return true
}

function shouldSubmitExecutionIssue(issue, result) {
  const level = normalizeExecutionRiskLevel(issue?.riskLevel, result?.status)
  if (level !== '高风险') return false
  if (!hasExecutionIssueConfirmedBasis(issue)) return false
  return !isExecutionIssueUnconfirmed(issue, result)
}

function executionIssueSortWeight(issue) {
  const text = String(issue?.riskLevel || '').trim()
  if (/高风险|高|严重|致命|阻断|失败|fail|bug|缺陷|异常|不一致|错误/.test(text)) return 0
  return 1
}

function testcaseCaseExecutionPrompt({ testcase, selected, userQuestion, contextSummary, referenceContext, preflightRiskContext }) {
  return [
    '你是测试执行 Agent。当前任务只允许执行/分析下面这一条测试用例，不要分析其它用例。',
    '',
    `用例文件：${selected.fileName || '未知 Markdown'}`,
    `用例序号：${testcase.order}`,
    `用例 ID：${testcase.id}`,
    `模块路径：${testcase.module}`,
    contextSummary ? `代码分支上下文：\n${contextSummary}` : '',
    preflightRiskContext || '',
    referenceContext || '',
    '',
    '执行要求：',
    '- 只针对本条用例确认代码、配置、接口契约或可运行命令是否支撑预期。',
    '- “流程/导图”和“库表 SQL/SQ”只作为全局上下文：用于理解主链路、数据核验、traceId/log/SQL 证据和人工补测步骤；不要把它们当作额外测试用例，也不要因为它们存在就跳过本条用例。',
    '- 可运行局部只读检查、构建、lint、单测；不要修改业务代码，不要执行破坏性命令。',
    '- 单服务用例：如果当前仓库的代码、配置、接口契约或只读命令已能证明核心预期成立，即使真实账号、设备或数据库写权限缺失，也可标记 pass，并在 note 写清剩余人工补测项。',
    '- 跨服务用例：必须从工作区同时检查生产端和消费端，核对原始字段/单位、DTO 或消息契约、换算/取整、阈值和枚举过滤；只有双端证据或真实端到端证据闭环才能标记 pass。单仓库静态支持必须标记 risk 或 skip。即使依赖仓库未切到同名分支，也要读取其当前分支并明确记录版本差异。',
    '- 只有核心预期完全无法通过当前材料判断、且没有可替代的静态/契约/命令证据时才标记 blocked；纯环境缺口、账号缺口、设备缺口、外部服务缺口、压测/真机/跨系统协同补测应标记 skip，不要算业务阻塞。',
    '- 风险分级必须区分：确认代码/接口/配置存在问题或断言失败时标为“高风险”；信息不足、账号/环境/外部服务不可用、当前仓库无法闭环验证、只是疑似或可能影响时标为“可能存在的风险”，不要当成真实缺陷。',
    '- 命中后台保存、编辑、下一步、草稿、多步骤表单、模板配置或“保存后不可修改”时，必须定位新增/编辑保存入口，逐字段核对商户、业务线、会员卡类型/useType、模板类型等关键归属字段是否有后端不可变校验；只看到前端禁用不能判定通过。',
    '- 只有同时满足“明确需求/技术方案/用户说明依据”与“代码不一致、命令失败、断言失败、接口契约不一致或配置错误证据”时，defectReady 才能为 true；仅由测试用例假设、风险规则命中、覆盖缺口、无法执行或需人工补测得到的问题，defectReady 必须为 false。',
    '- 输出必须是 JSON 对象，不要 Markdown 围栏。',
    '',
    '输出 JSON 格式：',
    '{"id":"TC_xxx","title":"...","module":"...","priority":"P0/P1/P2","status":"pass/fail/blocked/skip/risk","method":"验证方式","evidence":"证据摘要","note":"备注或人工补测","issues":[{"title":"问题标题","riskLevel":"高风险/可能存在的风险","impact":"影响范围","evidence":"证据","codePath":"相关代码路径或类名","analysis":"缺陷分析/归因依据","reproduce":"复现或验证步骤","suggestion":"修复建议","evidenceType":"代码不一致/命令失败/断言失败/接口契约不一致/配置错误/风险规则/覆盖缺口/环境阻塞/测试用例假设","requirementBasis":"PRD/技术方案/用户说明/接口契约中的明确依据；不要只写测试用例","defectReady":false}]}',
    '',
    '### 本条用例 Markdown',
    '```markdown',
    testcase.markdown,
    '```',
    '',
    '### 用户补充说明',
    userQuestion || '无'
  ].filter(Boolean).join('\n')
}

function testcaseBatchExecutionPrompt({ batch, selected, userQuestion, contextSummary, referenceContext, preflightRiskContext }) {
  const caseBlocks = batch
    .map((testcase, index) =>
      [
        `## 用例 ${index + 1}`,
        `用例序号：${testcase.order}`,
        `用例 ID：${testcase.id}`,
        `模块路径：${testcase.module}`,
        '```markdown',
        testcase.markdown,
        '```'
      ].join('\n')
    )
    .join('\n\n')
  return [
    '你是测试执行 Agent。当前任务只允许执行/分析下面这一批测试用例，不要分析批次外的其它用例。',
    '',
    `用例文件：${selected.fileName || '未知 Markdown'}`,
    `本批用例数：${batch.length}`,
    contextSummary ? `代码分支上下文：\n${contextSummary}` : '',
    preflightRiskContext || '',
    TESTCASE_RISK_RULES_TEXT
      ? `\n### 项目内测试风险规则\n${TESTCASE_RISK_RULES_TEXT}`
      : '',
    referenceContext || '',
    '',
    '执行要求：',
    '- 逐条判断每条用例是否被当前仓库代码、配置、接口契约或可运行命令支撑。',
    '- “流程/导图”和“库表 SQL/SQ”只作为全局上下文：用于理解主链路、数据核验、traceId/log/SQL 证据和人工补测步骤；不要把它们当作额外测试用例，也不要因为它们存在就跳过输入数组中的任何用例。',
    '- 可运行局部只读检查、构建、lint、单测；不要修改业务代码，不要执行破坏性命令。',
    '- 单服务用例：如果当前仓库的代码、配置、接口契约或只读命令已能证明核心预期成立，即使真实账号、设备或数据库写权限缺失，也可标记 pass，并在 note 写清剩余人工补测项。',
    '- 跨服务用例：必须从工作区同时检查生产端和消费端，核对原始字段/单位、DTO 或消息契约、换算/取整、阈值和枚举过滤；只有双端证据或真实端到端证据闭环才能标记 pass。单仓库静态支持必须标记 risk 或 skip。即使依赖仓库未切到同名分支，也要读取其当前分支并明确记录版本差异。',
    '- 只有核心预期完全无法通过当前材料判断、且没有可替代的静态/契约/命令证据时才标记 blocked；纯环境缺口、账号缺口、设备缺口、外部服务缺口、压测/真机/跨系统协同补测应标记 skip，不要算业务阻塞。',
    '- 风险分级必须区分：确认代码/接口/配置存在问题或断言失败时标为“高风险”；信息不足、账号/环境/外部服务不可用、当前仓库无法闭环验证、只是疑似或可能影响时标为“可能存在的风险”，不要当成真实缺陷。',
    '- 如果命中项目内测试风险规则，note 或 issues 中必须给出风险提示、可尝试的模拟方式、修复建议；不能只写“需人工验证”。',
    '- 命中后台保存、编辑、下一步、草稿、多步骤表单、模板配置或“保存后不可修改”时，必须定位新增/编辑保存入口，逐字段核对商户、业务线、会员卡类型/useType、模板类型等关键归属字段是否有后端不可变校验；只看到前端禁用不能判定通过。',
    '- 只有同时满足“明确需求/技术方案/用户说明依据”与“代码不一致、命令失败、断言失败、接口契约不一致或配置错误证据”时，defectReady 才能为 true；仅由测试用例假设、风险规则命中、覆盖缺口、无法执行或需人工补测得到的问题，defectReady 必须为 false。',
    '- 输出必须是 JSON 数组，不要 Markdown 围栏；数组元素顺序需与输入用例顺序保持一致。',
    '',
    '输出 JSON 格式：',
    '[{"id":"TC_xxx","title":"...","module":"...","priority":"P0/P1/P2","status":"pass/fail/blocked/skip/risk","method":"验证方式","evidence":"证据摘要","note":"备注或人工补测","issues":[{"title":"问题标题","riskLevel":"高风险/可能存在的风险","impact":"影响范围","evidence":"证据","codePath":"相关代码路径或类名","analysis":"缺陷分析/归因依据","reproduce":"复现或验证步骤","suggestion":"修复建议","evidenceType":"代码不一致/命令失败/断言失败/接口契约不一致/配置错误/风险规则/覆盖缺口/环境阻塞/测试用例假设","requirementBasis":"PRD/技术方案/用户说明/接口契约中的明确依据；不要只写测试用例","defectReady":false}]}]',
    '',
    '### 本批测试用例 Markdown',
    caseBlocks,
    '',
    '### 用户补充说明',
    userQuestion || '无'
  ].filter(Boolean).join('\n')
}

async function runSingleTestcaseAgent({ provider, app, branch, cwd, useAppContext, modelId, branchAppContexts, testcase, selected, userQuestion, contextSummary, referenceContext, preflightRiskContext }) {
  const prompt = testcaseCaseExecutionPrompt({ testcase, selected, userQuestion, contextSummary, referenceContext, preflightRiskContext })
  try {
    if (provider === 'codex') {
      const result = await runCodexExec({ prompt, cwd, modelId })
      const parsed = extractJsonObject(result.text)
      return parseCaseAgentResult(testcase, parsed, result.text)
    }
    if (process.env.CURSOR_API_KEY) {
      const { result, modelMeta } = await cursorAgentPrompt(prompt, { cwd, modelId })
      const text = typeof result?.result === 'string' ? result.result : JSON.stringify(result ?? {})
      const parsed = extractJsonObject(text)
      const out = parseCaseAgentResult(testcase, parsed, text)
      if (modelMeta.fallbackFrom) {
        out.note = [out.note, `模型 ${modelMeta.fallbackFrom} 不可用，已自动切换为 ${modelMeta.usedModel}`]
          .filter(Boolean)
          .join('；')
      }
      return out
    }
    return parseCaseAgentResult(
      testcase,
      {
        status: 'blocked',
        method: '未配置 Cursor/Codex 执行环境',
        evidence: '未配置 CURSOR_API_KEY；无法启动真实单条 Agent 执行。',
        note: '配置 Agent 后可重试。'
      },
      ''
    )
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return parseCaseAgentResult(
      testcase,
      {
        status: 'skip',
        method: `${provider === 'codex' ? 'Codex CLI' : 'Cursor Agent'} 单条执行异常`,
        evidence: msg,
        note: '该用例因执行器异常未完成，不计为业务阻塞；建议降低并发或单条重试。'
      },
      msg
    )
  }
}

function splitIntoChunks(items, size) {
  const chunkSize = Math.max(1, size)
  const chunks = []
  for (let i = 0; i < items.length; i += chunkSize) chunks.push(items.slice(i, i + chunkSize))
  return chunks
}

function extractJsonArray(text) {
  const raw = String(text || '').trim()
  if (!raw) return null
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start < 0 || end <= start) return null
  try {
    const value = JSON.parse(raw.slice(start, end + 1))
    return Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

async function runTestcaseBatchAgent({ provider, cwd, modelId, batch, selected, userQuestion, contextSummary, referenceContext, preflightRiskContext }) {
  const prompt = testcaseBatchExecutionPrompt({ batch, selected, userQuestion, contextSummary, referenceContext, preflightRiskContext })
  try {
    if (provider === 'codex') {
      const result = await runCodexExec({ prompt, cwd, modelId })
      const parsed = extractJsonArray(result.text)
      if (!parsed?.length) throw new Error('批次执行未返回合法 JSON 数组')
      return batch.map((testcase, index) => parseCaseAgentResult(testcase, parsed[index], result.text))
    }
    if (process.env.CURSOR_API_KEY) {
      const { result, modelMeta } = await cursorAgentPrompt(prompt, { cwd, modelId })
      const text = typeof result?.result === 'string' ? result.result : JSON.stringify(result ?? {})
      const parsed = extractJsonArray(text)
      if (!parsed?.length) throw new Error('批次执行未返回合法 JSON 数组')
      return batch.map((testcase, index) => {
        const out = parseCaseAgentResult(testcase, parsed[index], text)
        if (modelMeta.fallbackFrom && index === 0) {
          out.note = [out.note, `模型 ${modelMeta.fallbackFrom} 不可用，已自动切换为 ${modelMeta.usedModel}`]
            .filter(Boolean)
            .join('；')
        }
        return out
      })
    }
    throw new Error('未配置 Cursor/Codex 执行环境')
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    const retryConcurrency = Math.min(2, Math.max(1, Number(process.env.TESTCASE_EXECUTE_SINGLE_RETRY_CONCURRENCY || 2)))
    return mapWithConcurrency(batch, retryConcurrency, async (testcase) => {
      const out = await runSingleTestcaseAgent({
        provider,
        cwd,
        modelId,
        testcase,
        selected,
        userQuestion,
        contextSummary,
        referenceContext,
        preflightRiskContext
      })
      out.note = compactOneLine(
        [out.note, `批量执行失败后已拆为单条重试；原批次错误：${msg}`].filter(Boolean).join('；'),
        500
      )
      return out
    })
  }
}

function testcaseStatusText(status) {
  return status === 'pass'
    ? '通过'
    : status === 'fail'
      ? '失败'
      : status === 'blocked'
        ? '阻塞'
        : status === 'skip'
          ? '未执行'
          : '风险'
}

function riskPatternDisplayKeywords(item) {
  const raw = [
    item?.matchedTerms,
    item?.keywords,
    item?.tags,
    item?.reason,
    item?.patternKey
  ]
    .flatMap((value) => Array.isArray(value) ? value : String(value || '').split(/[,，、\s]+/))
    .map((value) => String(value || '').replace(/^命中关键词[:：]?/i, '').trim())
    .filter(Boolean)
  return [...new Set(raw)].slice(0, 5)
}

function buildRiskSummaryHtml(testRisk) {
  if (!testRisk?.summary) {
    return `
    <section class="section"><h2>发布前风险结论</h2><div class="callout risk-gate risk-gate--medium"><p><strong>历史缺陷覆盖未校验。</strong> 本报告仍可继续使用，但建议回到工作台补跑风险体检。</p></div></section>`
  }
  const level = testRisk.summary.level || 'medium'
  const patterns = Array.isArray(testRisk.patterns) ? testRisk.patterns : []
  const gaps = Array.isArray(testRisk.gaps) ? testRisk.gaps : []
  const patternCards = patterns.length
    ? patterns.slice(0, 5).map((item) => {
        const required = Array.isArray(item.requiredCases) ? item.requiredCases.slice(0, 4) : []
        const defects = Array.isArray(item.sampleDefects) ? item.sampleDefects.slice(0, 3) : []
        const keywords = riskPatternDisplayKeywords(item)
        return `
          <article class="risk-pattern-card">
            <div class="risk-pattern-head">
              <div>
                <span class="risk-pattern-score">${escapeHtmlText(Math.round((Number(item.score) || 0) * 100))}% 命中</span>
                <h3>${escapeHtmlText(item.patternName || item.patternKey || '历史风险模式')}</h3>
              </div>
              <span class="badge ${level === 'high' ? 'fail' : 'risk'}">${escapeHtmlText(item.reason || '历史缺陷模式')}</span>
            </div>
            ${keywords.length ? `<div class="risk-pattern-keywords"><span>命中关键词：</span>${keywords.map((keyword) => `<em>${escapeHtmlText(keyword)}</em>`).join('')}</div>` : ''}
            <p>${escapeHtmlText(item.testFocus || '')}</p>
            ${required.length ? `<ul class="compact-list">${required.map((x) => `<li>${escapeHtmlText(x)}</li>`).join('')}</ul>` : ''}
            ${
              defects.length
                ? `<div class="risk-defect-list">${defects
                    .map((d) => `<a href="${escapeHtmlAttr(d.url || '#')}" target="_blank" rel="noreferrer">${escapeHtmlText(d.id || '')} ${escapeHtmlText(d.title || '')}</a>`)
                    .join('')}</div>`
                : ''
            }
          </article>`
      }).join('')
    : '<article class="risk-pattern-card"><h3>未命中明显历史风险模式</h3><p>仍建议保留核心主链路冒烟和人工补测。</p></article>'
  const gapItems = gaps.length
    ? gaps.slice(0, 8).map((gap) => `<li><strong>${escapeHtmlText(gap.title || '覆盖缺口')}</strong>：${escapeHtmlText(gap.suggestion || '')}</li>`).join('')
    : '<li>当前风险体检未发现明确覆盖缺口。</li>'
  return `
    <section class="section"><h2>发布前风险结论</h2>
      <div class="callout risk-gate risk-gate--${escapeHtmlText(level)}">
        <p><strong>${escapeHtmlText(testRisk.summary.conclusion || '已完成发布前风险体检。')}</strong></p>
        <p>策略：强提示可继续。高风险缺口不会阻断本报告生成，但必须在上线前人工确认。</p>
      </div>
      <div class="risk-pattern-grid">${patternCards}</div>
      <div class="panel risk-gap-panel"><h3>覆盖缺口 / 发布前确认</h3><ul class="compact-list">${gapItems}</ul></div>
    </section>`
}

function buildTestcaseExecutionHtmlReport({ selected, results, reportName, provider, modelId, concurrency, userQuestion, contextSummary, branchAppContexts, testRisk }) {
  const counts = {
    pass: results.filter((x) => x.status === 'pass').length,
    fail: results.filter((x) => x.status === 'fail').length,
    blocked: results.filter((x) => x.status === 'blocked').length,
    skip: results.filter((x) => x.status === 'skip').length,
    risk: results.filter((x) => x.status === 'risk').length
  }
  const issues = results.flatMap((r) =>
    r.issues.map((issue) => ({
      ...issue,
      riskLevel: normalizeExecutionRiskLevel(issue.riskLevel, r.status),
      canSubmitDefect: shouldSubmitExecutionIssue(issue, r),
      caseId: r.id,
      module: r.module
    }))
  )
    .map((issue, index) => ({ ...issue, originalIndex: index }))
    .sort((a, b) => executionIssueSortWeight(a) - executionIssueSortWeight(b) || a.originalIndex - b.originalIndex)
  const reportBranches = primaryBranchesFromContexts(branchAppContexts)
  const branchContextMeta = testcaseBranchContextMetaHtml(branchAppContexts)
  const branchContextBodyAttrs = testcaseBranchContextBodyAttrs(branchAppContexts)
  const branchFallbackMeta = branchContextMeta
    ? ''
    : [
        reportBranches.backendBranch ? `  <meta name="backend-branch" content="${escapeHtmlAttr(reportBranches.backendBranch)}">` : '',
        reportBranches.frontendBranch ? `  <meta name="frontend-branch" content="${escapeHtmlAttr(reportBranches.frontendBranch)}">` : ''
      ].filter(Boolean).join('\n')
  const rows = results.map((r) => `
              <tr>
                <td><code>${escapeHtmlText(r.id)}</code></td>
                <td>${escapeHtmlText(r.title)}</td>
                <td>${escapeHtmlText(r.module)}</td>
                <td><span class="badge ${r.status}">${testcaseStatusText(r.status)}</span></td>
                <td>${escapeHtmlText(r.method)}</td>
                <td>${escapeHtmlText(r.evidence)}</td>
                <td>${escapeHtmlText(r.note || '-')}</td>
              </tr>`).join('')
  const issueCards = issues.length
    ? issues.map((issue) => `
          <article class="issue-card"
            data-issue-title="${escapeHtmlAttr(issue.title || '')}"
            data-issue-case-id="${escapeHtmlAttr(issue.caseId || '')}"
            data-issue-module="${escapeHtmlAttr(issue.module || '')}">
            <div class="issue-card-head">
              <div>
                <h3>${escapeHtmlText(issue.title)}</h3>
                <div class="issue-case">${escapeHtmlText(issue.caseId)} · ${escapeHtmlText(issue.module)}</div>
              </div>
              <span class="badge ${issue.canSubmitDefect ? 'fail' : 'risk'}">${escapeHtmlText(issue.riskLevel || '低风险')}</span>
            </div>
            <div class="issue-meta-grid">
              <div class="issue-meta"><span>影响范围</span><strong>${escapeHtmlText(issue.impact || '-')}</strong></div>
              <div class="issue-meta" data-code-preview-ref="${escapeHtmlAttr(issue.codePath || '')}"><span>代码位置</span><strong>${issue.codePath ? `<code>${escapeHtmlText(issue.codePath)}</code>` : '-'}</strong></div>
              <div class="issue-meta"><span>证据类型</span><strong>${escapeHtmlText(issue.evidenceType || (issue.canSubmitDefect ? '已确认缺陷证据' : '待补充证据'))}</strong></div>
              <div class="issue-meta"><span>需求依据</span><strong>${escapeHtmlText(issue.requirementBasis || '未提供明确 PRD/技术方案/用户说明依据')}</strong></div>
            </div>
            ${issue.analysis ? `<p><strong>${issue.canSubmitDefect ? '缺陷分析' : '风险/待确认分析'}：</strong>${escapeHtmlText(issue.analysis)}</p>` : ''}
            <div class="evidence-block"><pre>${escapeHtmlText(issue.evidence || '-')}</pre></div>
            <div class="issue-card-actions">
              <button type="button" class="danger defect-submit-button defect-submit-button--auto"
                data-defect-title="${escapeHtmlAttr(issue.title)}"
                data-defect-risk-level="${escapeHtmlAttr(issue.riskLevel || '风险')}"
                data-defect-source="${escapeHtmlAttr(selected.fileName || reportName)}"
                data-defect-testcase-name="${escapeHtmlAttr(selected.fileName || reportName)}"
                data-defect-case-id="${escapeHtmlAttr(issue.caseId || '')}"
                data-defect-module="${escapeHtmlAttr(issue.module || '')}"
                data-defect-code-path=""
                data-defect-impact="${escapeHtmlAttr(issue.impact || '')}"
                data-defect-evidence="${escapeHtmlAttr(issue.evidence || '')}"
                data-defect-analysis="${escapeHtmlAttr(issue.analysis || '')}"
                data-defect-reproduce="${escapeHtmlAttr(issue.reproduce || '')}"
                data-defect-suggestion="${escapeHtmlAttr(issue.suggestion || '')}"
                data-defect-evidence-type="${escapeHtmlAttr(issue.evidenceType || '')}"
                data-defect-requirement-basis="${escapeHtmlAttr(issue.requirementBasis || '')}"
                data-defect-ready="${issue.canSubmitDefect ? 'true' : 'false'}"
                data-defect-backend-branch="${escapeHtmlAttr(reportBranches.backendBranch)}"
                data-defect-frontend-branch="${escapeHtmlAttr(reportBranches.frontendBranch)}"
                data-defect-tester="${escapeHtmlAttr(REPORT_DEFECT_DEFAULT_TESTER)}"
                data-defect-submit-mode="auto">提交到飞书缺陷</button>
              <span class="defect-action-note">补齐后自动同步</span>
            </div>
          </article>`).join('')
    : '<article class="issue-card empty-state"><h3>未发现明确失败问题</h3><p>当前逐条执行未识别出可直接提交的缺陷；仍需结合真实环境账号、数据和外部服务做人工确认。</p></article>'
  const manualResults = results.filter((x) => x.status !== 'pass')
  const manualStatusCounts = ['fail', 'risk', 'blocked', 'skip']
    .map((status) => ({ status, count: manualResults.filter((x) => x.status === status).length }))
    .filter((x) => x.count > 0)
  const manualSummary = manualStatusCounts.length
    ? `<div class="manual-summary">${manualStatusCounts.map((x) => `<span class="manual-stat"><span class="badge ${x.status}">${testcaseStatusText(x.status)}</span><strong>${x.count}</strong></span>`).join('')}</div>`
    : ''
  const manualCards = manualResults.length
    ? manualResults.map((x) => `
          <article class="manual-card manual-card--${escapeHtmlText(x.status)}">
            <div class="manual-card-head">
              <div>
                <div class="manual-id">${escapeHtmlText(x.id)}</div>
                <h3>${escapeHtmlText(x.title || '未命名用例')}</h3>
              </div>
              <span class="badge ${x.status}">${testcaseStatusText(x.status)}</span>
            </div>
            <p class="manual-meta">${escapeHtmlText(x.module || '未标注模块')} · ${escapeHtmlText(x.method || '人工验证')}</p>
            <div class="manual-body">${escapeHtmlText(x.note || x.evidence || '需人工确认')}</div>
          </article>`).join('')
    : '<article class="manual-empty"><h3>暂无必须人工补测项</h3><p>建议抽样验证 P0 主链路，并在真实账号、外部服务和数据库写权限齐备后做一次冒烟回归。</p></article>'
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="agent-provider" content="${escapeHtmlText(provider)}">
  <meta name="agent-model-id" content="${escapeHtmlText(modelId || '')}">
  <meta name="agent-report-name" content="${escapeHtmlText(reportName)}">
${branchContextMeta ? `${branchContextMeta}\n` : ''}${branchFallbackMeta ? `${branchFallbackMeta}\n` : ''}  <title>测试执行报告 · ${escapeHtmlText(selected.fileName || reportName)}</title>
  <style>
    :root {
      --page-bg: #f4f7fb;
      --panel: #ffffff;
      --panel-soft: #f8fafc;
      --text: #172033;
      --muted: #667085;
      --line: #d9e2ef;
      --brand: #2563eb;
      --brand-2: #0891b2;
      --brand-soft: #eaf1ff;
      --pass: #16803c;
      --pass-soft: #e7f8ef;
      --fail: #c62828;
      --fail-soft: #fff0ee;
      --blocked: #b45309;
      --blocked-soft: #fff4e5;
      --skip: #64748b;
      --skip-soft: #eef2f6;
      --risk: #c2410c;
      --risk-soft: #fff1e8;
      --shadow: 0 18px 42px rgba(15, 23, 42, 0.08);
      --shadow-soft: 0 8px 22px rgba(15, 23, 42, 0.05);
    }

    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; background: var(--page-bg); }
    body {
      margin: 0;
      color: var(--text);
      background:
        radial-gradient(circle at 12% 0%, rgba(37, 99, 235, 0.10), transparent 28%),
        radial-gradient(circle at 90% 6%, rgba(8, 145, 178, 0.10), transparent 24%),
        linear-gradient(180deg, #f8fbff 0%, var(--page-bg) 44%, #eef3f9 100%);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", Arial, sans-serif;
      font-size: 14px;
      line-height: 1.65;
    }
    li, small {
      white-space: normal;
      overflow-wrap: break-word;
      word-break: normal;
      line-break: auto;
    }
    code, pre {
      white-space: pre-wrap;
      overflow-wrap: break-word;
      word-break: normal;
    }
    code {
      border: 1px solid var(--line);
      border-radius: 6px;
      padding: 1px 6px;
      background: var(--panel-soft);
      color: #263244;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.92em;
    }
    pre {
      margin: 0;
      white-space: pre-wrap;
      overflow-x: auto;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      line-height: 1.65;
    }
    a { color: var(--brand); }
    .report-shell {
      max-width: 1240px;
      margin: 0 auto;
      padding: 28px 28px 56px;
    }
    .report-hero {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 360px;
      gap: 20px;
      align-items: stretch;
      margin-bottom: 18px;
      padding: 28px;
      border: 1px solid var(--line);
      border-radius: 12px;
      background:
        radial-gradient(circle at top right, rgba(8, 145, 178, 0.16), transparent 34%),
        linear-gradient(135deg, #ffffff 0%, #f8fbff 100%);
      box-shadow: var(--shadow);
    }
    .hero-kicker {
      margin: 0 0 8px;
      color: var(--brand-2);
      font-size: 12px;
      font-weight: 900;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    h1 {
      margin: 0;
      font-size: 32px;
      line-height: 1.2;
      letter-spacing: 0;
    }
    .hero-summary {
      max-width: 780px;
      margin: 12px 0 0;
      color: #475467;
      font-size: 15px;
    }
    .hero-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 18px;
    }
    .chip {
      display: inline-flex;
      align-items: center;
      max-width: 100%;
      padding: 5px 10px;
      border-radius: 999px;
      border: 1px solid #dbe7f5;
      background: #f8fafc;
      color: #344054;
      font-size: 12px;
      font-weight: 800;
      line-height: 1.35;
      overflow-wrap: anywhere;
    }
    .status-board {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
      align-content: start;
    }
    .status-tile {
      min-width: 0;
      min-height: 92px;
      padding: 14px;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.88);
      box-shadow: 0 8px 18px rgba(15, 23, 42, 0.04);
    }
    .status-tile strong {
      display: block;
      margin-bottom: 8px;
      font-size: 30px;
      line-height: 1;
    }
    .status-tile span {
      color: var(--muted);
      font-size: 12px;
      font-weight: 900;
    }
    .status-tile--pass strong { color: var(--pass); }
    .status-tile--risk strong { color: var(--risk); }
    .status-tile--blocked strong { color: var(--blocked); }
    .status-board .status-tile:nth-child(2) strong { color: var(--pass); }
    .status-board .status-tile:nth-child(3) strong { color: var(--risk); }
    .status-board .status-tile:nth-child(4) strong { color: var(--blocked); }
    .metric-grid {
      display: grid;
      grid-template-columns: repeat(6, minmax(0, 1fr));
      gap: 12px;
      margin: 18px 0 22px;
    }
    .metric-card {
      min-width: 0;
      min-height: 96px;
      padding: 16px;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: var(--panel);
      box-shadow: var(--shadow-soft);
    }
    .metric-card strong {
      display: block;
      color: var(--brand);
      font-size: 28px;
      line-height: 1;
    }
    .metric-card span {
      display: block;
      margin-top: 10px;
      color: var(--muted);
      font-size: 12px;
      font-weight: 900;
    }
    .section { margin-top: 22px; }
    .section h2 {
      margin: 0 0 12px;
      font-size: 21px;
      line-height: 1.35;
      letter-spacing: 0;
    }
    .section-title-row {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 12px;
      margin: 0 0 12px;
    }
    .section-title-row h2 { margin: 0 0 4px; }
    .section-title-row p {
      margin: 0;
      color: var(--muted);
      font-size: 13px;
      font-weight: 700;
    }
    .section-title-row > span {
      display: inline-flex;
      align-items: center;
      min-height: 30px;
      padding: 4px 12px;
      border: 1px solid #dbe7f5;
      border-radius: 999px;
      background: var(--brand-soft);
      color: var(--brand);
      font-size: 13px;
      font-weight: 900;
      white-space: nowrap;
    }
    .panel {
      border: 1px solid var(--line);
      border-radius: 12px;
      background: var(--panel);
      box-shadow: var(--shadow-soft);
      padding: 18px;
    }
    .panel + .panel { margin-top: 12px; }
    .table-wrap {
      width: 100%;
      overflow-x: auto;
      overflow-y: visible;
      max-height: none;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: var(--panel);
      box-shadow: var(--shadow-soft);
    }
    table {
      width: 100%;
      min-width: 1360px;
      table-layout: fixed;
      border-collapse: collapse;
      font-size: 13px;
    }
    table th:nth-child(1), table td:nth-child(1) { width: 108px; }
    table th:nth-child(2), table td:nth-child(2) { width: 220px; }
    table th:nth-child(3), table td:nth-child(3) { width: 150px; }
    table th:nth-child(4), table td:nth-child(4) { width: 86px; }
    table th:nth-child(5), table td:nth-child(5) { width: 260px; }
    table th:nth-child(6), table td:nth-child(6) { width: 330px; }
    table th:nth-child(7), table td:nth-child(7) { width: 300px; }
    th, td {
      padding: 11px 12px;
      border-bottom: 1px solid var(--line);
      border-right: 1px solid var(--line);
      text-align: left;
      vertical-align: top;
      overflow-wrap: break-word;
      word-break: normal;
      line-break: auto;
    }
    th {
      background: #f8fafc;
      color: #344054;
      font-weight: 900;
    }
    tr:last-child td { border-bottom: 0; }
    th:last-child, td:last-child { border-right: 0; }
    tbody tr:hover td { background: #fbfdff; }
    .badge {
      display: inline-flex;
      align-items: center;
      min-height: 23px;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 900;
      line-height: 1.35;
      white-space: nowrap;
    }
    .badge.pass { color: var(--pass); background: var(--pass-soft); }
    .badge.fail { color: var(--fail); background: var(--fail-soft); }
    .badge.blocked { color: var(--blocked); background: var(--blocked-soft); }
    .badge.skip { color: var(--skip); background: var(--skip-soft); }
    .badge.risk { color: var(--risk); background: var(--risk-soft); }
    .timeline { display: grid; gap: 12px; }
    .timeline-item {
      display: grid;
      grid-template-columns: 180px minmax(0, 1fr);
      gap: 14px;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: var(--panel);
      box-shadow: var(--shadow-soft);
      padding: 16px;
    }
    .timeline-item h3 {
      margin: 0;
      color: #344054;
      font-size: 15px;
      line-height: 1.4;
    }
    .timeline-item p { margin: 0; color: #475467; }
    .timeline-item .command-block {
      grid-column: 1 / -1;
      width: 100%;
    }
    .command-block, .evidence-block {
      margin-top: 10px;
      border: 1px solid #263040;
      border-radius: 10px;
      background: #111827;
      color: #e5e7eb;
      padding: 14px;
      overflow: auto;
    }
    .callout {
      border: 1px solid #cfe0f7;
      border-left: 4px solid var(--brand);
      border-radius: 10px;
      background: linear-gradient(180deg, #f7fbff 0%, #eef6ff 100%);
      padding: 14px 16px;
    }
    .issue-stack { display: grid; gap: 14px; }
    .issue-card {
      position: relative;
      overflow: hidden;
      border: 1px solid var(--line);
      border-radius: 12px;
      background: var(--panel);
      box-shadow: var(--shadow-soft);
      padding: 16px;
    }
    .issue-card::before {
      content: "";
      position: absolute;
      inset: 0 auto 0 0;
      width: 4px;
      background: var(--fail);
    }
    .issue-card + .issue-card { margin-top: 14px; }
    .issue-card h3 {
      margin: 0;
      font-size: 17px;
      line-height: 1.45;
    }
    .issue-card p { margin: 8px 0 0; color: #475467; }
    .issue-card-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }
    .issue-case {
      margin-top: 6px;
      color: var(--muted);
      font-size: 12px;
      font-weight: 800;
    }
    .issue-meta-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
      margin-top: 12px;
    }
    .issue-meta {
      min-width: 0;
      padding: 10px 12px;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: var(--panel-soft);
    }
    .issue-meta span {
      display: block;
      margin-bottom: 4px;
      color: var(--muted);
      font-size: 12px;
      font-weight: 900;
    }
    .issue-meta strong {
      color: #263244;
      font-size: 13px;
      font-weight: 800;
    }
    .issue-card-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 14px;
    }
    .issue-card-actions button {
      min-height: 36px;
      border: 1px solid rgba(180, 35, 24, 0.28);
      border-radius: 9px;
      background: linear-gradient(180deg, #fff7f6 0%, var(--fail-soft) 100%);
      color: var(--fail);
      font: inherit;
      font-size: 13px;
      font-weight: 900;
      cursor: pointer;
      padding: 8px 13px;
      box-shadow: 0 6px 14px rgba(180, 35, 24, 0.08);
    }
    .issue-card-actions button:hover { transform: translateY(-1px); }
    .issue-card-actions button:disabled { cursor: not-allowed; opacity: 0.62; transform: none; }
    .empty-state {
      color: var(--muted);
      background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%);
    }
    .empty-state::before { background: var(--pass); }
    .compact-list { margin: 0; padding-left: 18px; }
    .compact-list li + li { margin-top: 6px; }
    .manual-board {
      border: 1px solid var(--line);
      border-radius: 12px;
      background:
        radial-gradient(circle at top right, rgba(37, 99, 235, 0.08), transparent 28%),
        linear-gradient(180deg, #ffffff 0%, #f8fafc 100%);
      box-shadow: var(--shadow);
      padding: 18px;
    }
    .manual-summary {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 16px;
    }
    .manual-stat {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      padding: 8px 11px;
      border: 1px solid var(--line);
      border-radius: 999px;
      background: #fff;
      box-shadow: 0 5px 14px rgba(15, 23, 42, 0.04);
    }
    .manual-stat strong { font-size: 17px; line-height: 1; }
    .manual-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
      gap: 14px;
      align-items: stretch;
    }
    .manual-card {
      position: relative;
      overflow: hidden;
      min-width: 0;
      border: 1px solid var(--line);
      border-radius: 11px;
      background: #fff;
      padding: 15px;
      box-shadow: var(--shadow-soft);
    }
    .manual-card::before {
      content: "";
      position: absolute;
      inset: 0 0 auto 0;
      height: 4px;
      background: var(--brand);
    }
    .manual-card--fail::before { background: var(--fail); }
    .manual-card--risk::before { background: var(--risk); }
    .manual-card--blocked::before { background: var(--blocked); }
    .manual-card--skip::before { background: var(--skip); }
    .manual-card-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }
    .manual-card h3 {
      margin: 5px 0 0;
      font-size: 15px;
      line-height: 1.45;
    }
    .manual-id {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: var(--brand);
      font-size: 12px;
      font-weight: 900;
      letter-spacing: 0.02em;
    }
    .manual-meta {
      margin: 11px 0 0;
      color: var(--muted);
      font-size: 12px;
      font-weight: 700;
    }
    .manual-body {
      margin-top: 11px;
      padding: 11px 12px;
      border: 1px solid #e7edf6;
      border-radius: 9px;
      background: var(--panel-soft);
      color: #344054;
      line-height: 1.7;
    }
    .manual-empty {
      border: 1px dashed var(--line);
      border-radius: 10px;
      background: #fff;
      padding: 16px;
      color: var(--muted);
    }
    .manual-empty h3 { margin: 0 0 6px; color: var(--text); font-size: 15px; }
    .manual-empty p { margin: 0; }
    .risk-gate {
      margin-bottom: 14px;
    }
    .risk-gate p {
      margin: 0;
      color: #344054;
    }
    .risk-gate p + p {
      margin-top: 6px;
      color: var(--muted);
      font-size: 13px;
    }
    .risk-gate--high {
      border-color: rgba(198, 40, 40, 0.28);
      border-left-color: var(--fail);
      background: linear-gradient(180deg, #fff7f6 0%, var(--fail-soft) 100%);
    }
    .risk-pattern-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
      gap: 14px;
      margin-top: 14px;
    }
    .risk-pattern-card {
      min-width: 0;
      border: 1px solid var(--line);
      border-radius: 12px;
      background: var(--panel);
      box-shadow: var(--shadow-soft);
      padding: 15px;
    }
    .risk-pattern-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }
    .risk-pattern-head span:first-child {
      display: block;
      margin-bottom: 4px;
      color: var(--brand-2);
      font-size: 12px;
      font-weight: 900;
    }
    .risk-pattern-card h3 {
      margin: 0;
      font-size: 16px;
      line-height: 1.4;
    }
    .risk-pattern-card p {
      margin: 10px 0;
      color: #475467;
    }
    .risk-defect-list {
      display: grid;
      gap: 6px;
      margin-top: 10px;
      padding-top: 10px;
      border-top: 1px solid var(--line);
      font-size: 12px;
      font-weight: 800;
    }
    .risk-gap-panel {
      margin-top: 14px;
    }
    .risk-gap-panel h3 {
      margin: 0 0 10px;
      font-size: 16px;
    }
    .defect-inline-status {
      margin-top: 12px;
      border: 1px solid #cfe0f7;
      border-radius: 9px;
      padding: 10px 12px;
      background: var(--brand-soft);
      color: var(--brand);
      font-size: 13px;
      font-weight: 800;
    }
    .defect-inline-status.error {
      border-color: rgba(198, 40, 40, 0.24);
      background: var(--fail-soft);
      color: var(--fail);
    }
    .defect-inline-status.success {
      border-color: rgba(22, 128, 60, 0.24);
      background: var(--pass-soft);
      color: var(--pass);
    }
    ${reportDefectRuntimeCss().replace(/^<style[^>]*>|<\/style>$/g, '')}
    @media (max-width: 760px) {
      .report-shell {
        max-width: none;
        width: 100%;
        padding: 16px 12px 36px;
      }
      .report-hero {
        grid-template-columns: 1fr;
        padding: 20px;
      }
      .status-board, .metric-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      h1 { font-size: 24px; }
      .panel, .manual-board { padding: 14px; }
      .timeline-item { grid-template-columns: 1fr; }
      .issue-meta-grid, .defect-form-grid { grid-template-columns: 1fr; }
      .section-title-row {
        align-items: flex-start;
        flex-direction: column;
      }
      .manual-grid,
      .risk-pattern-grid { grid-template-columns: 1fr !important; }
    }
    @media print {
      body { background: #fff; color: #000; }
      .report-shell { max-width: none; padding: 0; }
      .report-hero, .panel, .metric-card, .timeline-item, .issue-card, .manual-board, .manual-card {
        box-shadow: none;
        break-inside: avoid;
      }
      .table-wrap { overflow: visible; max-height: none; }
      table { min-width: 0; font-size: 11px; }
      .command-block, .evidence-block {
        background: #fff;
        color: #000;
        border-color: #999;
      }
    }
  </style>
</head>
<body${branchContextBodyAttrs ? ` ${branchContextBodyAttrs}` : ''}>
  <main class="report-shell">
    <section class="report-hero">
      <div class="hero-copy">
        <p class="hero-kicker">TESTCASE EXECUTION</p>
        <h1>${escapeHtmlText(selected.fileName || reportName)}</h1>
        <div class="hero-meta">
          <span class="chip">逐条用例执行</span>
          <span class="chip">并发 ${concurrency} 个 ${escapeHtmlText(provider === 'codex' ? 'Codex CLI' : 'Cursor Agent')} 进程</span>
          <span class="chip">模型 ${escapeHtmlText(modelId || '默认')}</span>
        </div>
        <p class="hero-summary">完整测试用例按批次送入 Agent 执行或静态验证；业务阻塞与环境/账号/真机待补测分开统计。</p>
      </div>
      <div class="status-board">
        <div class="status-tile"><strong>${results.length}</strong><span>总用例</span></div>
        <div class="status-tile status-tile--pass"><strong>${counts.pass}</strong><span>通过</span></div>
        <div class="status-tile status-tile--risk"><strong>${counts.fail + counts.risk}</strong><span>失败/风险</span></div>
        <div class="status-tile status-tile--blocked"><strong>${counts.blocked}</strong><span>业务阻塞</span></div>
      </div>
    </section>
    <section class="metric-grid">
      <div class="metric-card"><strong>${counts.pass}</strong><span>pass</span></div>
      <div class="metric-card"><strong>${counts.fail}</strong><span>fail</span></div>
      <div class="metric-card"><strong>${counts.blocked}</strong><span>blocked</span></div>
      <div class="metric-card"><strong>${counts.skip}</strong><span>未执行/待补测</span></div>
      <div class="metric-card"><strong>${counts.risk}</strong><span>risk</span></div>
      <div class="metric-card"><strong>${issues.length}</strong><span>问题数</span></div>
    </section>
    <section class="section"><h2>执行命令与策略</h2><div class="timeline">
      <article class="timeline-item"><h3>分批拆分执行</h3><p>从完整测试用例 Markdown 标题、Markdown 表格或 HTML「测试用例」Tab 中识别 <code>TC_PIC_001</code>、<code>FE_001</code>、<code>BE_001</code>、<code>E2E_001</code> 等用例 ID，按批次构建 prompt；最多 ${concurrency} 个 Agent 并发执行。</p><div class="command-block"><pre>provider=${escapeHtmlText(provider)}
model=${escapeHtmlText(modelId || 'default')}
case_count=${results.length}
source=${escapeHtmlText(selected.path || selected.fileName || '')}
html_source=${escapeHtmlText(selected.htmlPath || selected.htmlName || '')}</pre></div></article>
    </div></section>
    <section class="section"><h2>用例逐条结论</h2><div class="table-wrap"><table><thead><tr><th>用例 ID</th><th>标题</th><th>模块/场景</th><th>结论</th><th>验证方式</th><th>证据</th><th>备注/人工补测</th></tr></thead><tbody>${rows}</tbody></table></div></section>
    <section class="section"><h2>发现的问题</h2><div class="issue-stack">${issueCards}</div></section>
    ${buildRiskSummaryHtml(testRisk)}
    <section class="section"><div class="section-title-row"><div><h2>人工补测清单</h2><p>只保留需要人介入确认的用例，按状态卡片化展示，便于逐项跟进。</p></div><span>${manualResults.length} 项</span></div><div class="manual-board">${manualSummary}<div class="manual-grid">${manualCards}</div></div></section>
  </main>
  <script>
    (function () {
      var currentPayload = null;
      var currentStatus = null;
      function severityFromRisk(risk) {
        if (/致命|阻断|崩溃|白屏/.test(risk || '')) return '1';
        if (/高|严重/.test(risk || '')) return '2';
        if (/中|一般/.test(risk || '')) return '3';
        if (/低|轻微|样式|文案/.test(risk || '')) return '4';
        return '3';
      }
      function escapeHtml(text) {
        return String(text || '').replace(/[&<>"]/g, function (ch) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]; });
      }
      function payloadFromButton(button) {
        var card = button.closest('.issue-card, .risk-card, article') || document.body;
        var codeNode = card.querySelector('code');
        return {
          reportName: document.title.replace(/^测试执行报告 · /, ''),
          testcaseName: button.dataset.defectTestcaseName || document.title.replace(/^测试执行报告 · /, ''),
          caseId: button.dataset.defectCaseId || '',
          reportUrl: window.location.href,
          issueTitle: button.dataset.defectTitle || '',
          riskLevel: button.dataset.defectRiskLevel || '',
          severity: severityFromRisk(button.dataset.defectRiskLevel || ''),
          source: button.dataset.defectSource || document.title || '测试执行报告',
          module: button.dataset.defectModule || '',
          codePath: button.dataset.defectCodePath || (codeNode ? codeNode.textContent : ''),
          impact: button.dataset.defectImpact || '',
          evidence: button.dataset.defectEvidence || '',
          defectAnalysis: button.dataset.defectAnalysis || '',
          reproduceSteps: button.dataset.defectReproduce || '',
          suggestion: button.dataset.defectSuggestion || '',
          description: button.dataset.defectDescription || ''
        };
      }
      function renderStatus(card, className, html) {
        var status = card.querySelector('.defect-inline-status');
        if (!status) {
          status = document.createElement('div');
          card.appendChild(status);
        }
        status.className = 'defect-inline-status' + (className ? ' ' + className : '');
        status.innerHTML = html;
        return status;
      }
      function postDefect(payload) {
        return fetch('/api/report-defects/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }).then(function (res) {
          return res.text().then(function (text) {
            var data = {};
            try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { message: text }; }
            if (!res.ok) {
              var err = new Error(data.error || data.message || '提交失败');
              err.data = data;
              throw err;
            }
            return data;
          });
        });
      }
      function ensureModal() {
        var existing = document.querySelector('.defect-modal-backdrop');
        if (existing) return existing;
        var wrap = document.createElement('div');
        wrap.className = 'defect-modal-backdrop';
        wrap.innerHTML =
          '<div class="defect-modal" role="dialog" aria-modal="true">' +
          '<h3>补齐飞书缺陷字段</h3>' +
          '<p>系统只自动补齐经办人、关联需求和严重程度；缺陷正文只保留核心问题信息。</p>' +
          '<div class="defect-form-grid">' +
          '<label class="defect-field"><span>经办人</span><input name="owner" placeholder="姓名、邮箱或 user_key" autocomplete="off"></label>' +
          '<label class="defect-field"><span>关联需求</span><input name="storyId" placeholder="需求 ID 或飞书项目链接" autocomplete="off"></label>' +
          '<label class="defect-field"><span>严重程度</span><select name="severity"><option value="2">2 - 严重</option><option value="1">1 - 致命</option><option value="3">3 - 一般</option><option value="4">4 - 轻微</option><option value="5">5 - 建议</option></select></label>' +
          '</div><div class="defect-modal-status" hidden></div>' +
          '<div class="defect-modal-actions"><button type="button" data-role="cancel">取消</button><button type="button" class="primary" data-role="submit">提交缺陷</button></div>' +
          '</div>';
        document.body.appendChild(wrap);
        wrap.querySelector('[data-role="cancel"]').addEventListener('click', function () { wrap.classList.remove('is-open'); });
        wrap.addEventListener('click', function (event) { if (event.target === wrap) wrap.classList.remove('is-open'); });
        wrap.querySelector('[data-role="submit"]').addEventListener('click', function () { submitModal(wrap); });
        return wrap;
      }
      function showModal(payload, status, message) {
        currentPayload = payload;
        currentStatus = status;
        var modal = ensureModal();
        modal.querySelector('[name="owner"]').value = payload.owner || '';
        modal.querySelector('[name="storyId"]').value = payload.storyId || '';
        modal.querySelector('[name="severity"]').value = payload.severity || '3';
        var modalStatus = modal.querySelector('.defect-modal-status');
        modalStatus.hidden = false;
        modalStatus.className = 'defect-modal-status';
        modalStatus.textContent = message || '请补齐必填字段后提交。';
        modal.classList.add('is-open');
        modal.querySelector('[name="owner"]').focus();
      }
      function submitModal(modal) {
        var status = modal.querySelector('.defect-modal-status');
        var payload = Object.assign({}, currentPayload || {}, {
          owner: modal.querySelector('[name="owner"]').value,
          storyId: modal.querySelector('[name="storyId"]').value,
          severity: modal.querySelector('[name="severity"]').value
        });
        status.hidden = false;
        status.className = 'defect-modal-status';
        status.textContent = '正在提交到飞书项目...';
        postDefect(payload).then(function (data) {
          var html = '缺陷已创建：<a href="' + escapeHtml(data.url || '#') + '" target="_blank" rel="noreferrer">' + escapeHtml(data.workItemId || data.title || '打开飞书缺陷') + '</a>';
          status.className = 'defect-modal-status success';
          status.innerHTML = html;
          if (currentStatus) {
            currentStatus.className = 'defect-inline-status success';
            currentStatus.innerHTML = html;
          }
          window.setTimeout(function () { modal.classList.remove('is-open'); }, 1000);
        }).catch(function (err) {
          var data = err.data || {};
          status.className = 'defect-modal-status error';
          status.textContent = data.error || data.message || err.message || '提交失败';
        });
      }
      document.querySelectorAll('[data-defect-title]').forEach(function (button) {
        button.addEventListener('click', function () {
          var card = button.closest('.issue-card');
          var payload = payloadFromButton(button);
          button.disabled = true;
          var status = renderStatus(card, '', '正在提交到飞书项目...');
          postDefect(payload).then(function (data) {
            renderStatus(card, 'success', '缺陷已创建：<a href="' + escapeHtml(data.url || '#') + '" target="_blank" rel="noreferrer">' + escapeHtml(data.workItemId || data.title || '打开飞书缺陷') + '</a>');
          }).catch(function (err) {
            button.disabled = false;
            var data = err.data || {};
            if (data.missingFields) {
              var nextPayload = Object.assign({}, payload, data.payload || {});
              renderStatus(card, '', escapeHtml(data.message || '自动补齐后仍需确认字段。'));
              showModal(nextPayload, status, data.message || '自动补齐后仍需确认字段。');
              return;
            }
            renderStatus(card, 'error', escapeHtml(data.error || data.message || err.message || '提交失败'));
          });
        });
      });
    })();
  </script>
</body>
</html>`
}

async function runParallelTestcaseExecute({ provider, app, branch, question, cwd, useAppContext, modelId, branchAppContexts, onProgress }) {
  const selected = await hydrateSelectedTestcaseSelection(extractSelectedMarkdownFromQuestion(question))
  if (!selected.content && !selected.htmlContent) {
    return { analysis: '无法生成测试执行报告：未从请求中解析到完整测试用例原文。', sql: [], meta: { mode: provider, provider } }
  }
  const extractedCases = extractExecutableTestcases(selected)
  if (!extractedCases.length) {
    return { analysis: '无法生成测试执行报告：未识别到可执行用例。请确认选中的不是脑图版，并且 Markdown 或 HTML「测试用例」Tab 中包含 TC_SSC_001、TC_PIC_001、FE_001、BE_001、E2E_001 等用例 ID。', sql: [], meta: { mode: provider, provider } }
  }
  const userQuestion = String(question || '').split('### 用户说明')[1]?.trim() || ''
  const contextSummary = buildBranchContextSummary(branchAppContexts)
  const referenceContext = buildTestcaseExecutionReferenceContext(selected)
  onProgress?.({
    stage: 'preparing',
    testcaseCount: extractedCases.length,
    message: '正在执行发布前风险体检并补齐缺失用例…'
  })
  let testRisk = null
  try {
    testRisk = await assessTestRisk({
      question: userQuestion,
      testcaseMarkdown: selected.content,
      app,
      branchAppContexts
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    testRisk = {
      summary: {
        level: 'medium',
        conclusion: `执行前风险体检失败：${msg}`,
        canContinue: true
      },
      patterns: [],
      gaps: [
        {
          title: '历史缺陷覆盖未校验',
          severity: 'medium',
          suggestion: '本次执行仍可继续，但上线前建议重试风险体检。',
          source: 'test-risk'
        }
      ],
      confirmItems: [],
      meta: { sources: [], defectSampleCount: 0 }
    }
  }
  const supplementalCases = buildRiskSupplementalTestcases(
    extractedCases,
    testRisk,
    Number(process.env.TESTCASE_EXECUTE_RISK_SUPPLEMENT_LIMIT || 8)
  )
  const cases = [...extractedCases, ...supplementalCases].map((testcase, index) => ({ ...testcase, order: index + 1 }))
  const preflightRiskContext = buildPreflightRiskExecutionContext(testRisk, supplementalCases)
  const batchSize = Math.min(10, Math.max(1, Number(process.env.TESTCASE_EXECUTE_BATCH_SIZE || 8)))
  const batches = splitIntoChunks(cases, batchSize)
  const concurrency = Math.min(4, Math.max(1, Number(process.env.TESTCASE_EXECUTE_CONCURRENCY || 4)))
  onProgress?.({
    stage: 'running',
    testcaseCount: cases.length,
    batchCount: batches.length,
    batchSize,
    completedBatches: 0,
    completedCases: 0,
    message: `已拆分 ${cases.length} 条用例，准备执行 ${batches.length} 个批次…`
  })
  let completedBatches = 0
  let completedCases = 0
  const batchResults = await mapWithConcurrency(batches, concurrency, async (batch) => {
    const result = await runTestcaseBatchAgent({
      provider,
      cwd,
      modelId,
      batch,
      selected,
      userQuestion,
      contextSummary,
      referenceContext,
      preflightRiskContext
    })
    completedBatches += 1
    completedCases += batch.length
    onProgress?.({
      stage: 'running',
      testcaseCount: cases.length,
      batchCount: batches.length,
      batchSize,
      completedBatches,
      completedCases,
      message: `已完成 ${completedBatches}/${batches.length} 个批次，已处理 ${completedCases}/${cases.length} 条用例…`
    })
    return result
  })
  const results = batchResults.flat()
  onProgress?.({
    stage: 'finalizing',
    testcaseCount: cases.length,
    batchCount: batches.length,
    batchSize,
    completedBatches,
    completedCases,
    message: '批次执行完成，正在汇总报告…'
  })
  await mkdir(OBSIDIAN_TESTCASE_DIR, { recursive: true })
  const reportName = `testcase_execute_report_${testcaseReportStamp()}_${safeReportSlug(selected.fileName)}.html`
  const reportPath = path.join(OBSIDIAN_TESTCASE_DIR, reportName)
  const html = injectReportDefectRuntime(buildTestcaseExecutionHtmlReport({
    selected,
    results,
    reportName,
    provider,
    modelId,
    concurrency,
    userQuestion,
    contextSummary,
    branchAppContexts,
    testRisk
  }))
  await writeFile(reportPath, html, 'utf8')
  const pass = results.filter((x) => x.status === 'pass').length
  const fail = results.filter((x) => x.status === 'fail').length
  const blocked = results.filter((x) => x.status === 'blocked').length
  const skip = results.filter((x) => x.status === 'skip').length
  const risk = results.filter((x) => x.status === 'risk').length
  onProgress?.({
    stage: 'complete',
    testcaseCount: results.length,
    batchCount: batches.length,
    batchSize,
    completedBatches: batches.length,
    completedCases: results.length,
    message: `执行完成：${results.length} 条用例已汇总。`
  })
  return {
    analysis: [
      '已生成测试执行报告。',
      '',
      '## 生成文件',
      `- [HTML 测试报告](file://${reportPath})`,
      '',
      `摘要：原始 ${extractedCases.length} 条，执行前补充 ${supplementalCases.length} 条，共 ${results.length} 条用例，按 ${batches.length} 个批次执行（每批最多 ${batchSize} 条，并发 ${concurrency} 个进程）；通过 ${pass}，失败 ${fail}，风险 ${risk}，业务阻塞 ${blocked}，未执行/待补测 ${skip}。`,
      '',
      `发布前风险：${testRisk.summary?.conclusion || '历史风险体检未返回结论。'}`
    ].join('\n'),
    sql: [],
    meta: {
      mode: provider,
      provider,
      message: `测试用例已按 ${batches.length} 个批次执行（每批最多 ${batchSize} 条，并发 ${concurrency} 个进程）后汇总。`,
      reportPath,
      testcaseCount: results.length,
      originalTestcaseCount: extractedCases.length,
      supplementalTestcaseCount: supplementalCases.length,
      batchCount: batches.length,
      batchSize,
      pass,
      fail,
      risk,
      blocked,
      skip,
      testRisk
    }
  }
}


const EXCLUDE_DIRS = new Set(
  (process.env.EXCLUDE_APP_DIRS || 'agent-analysis-ui,node_modules,dist')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
)

function defaultRepoMap() {
  return {
    'fe-marketing': path.join(WORKSPACE_ROOT, 'fe-marketing'),
    'leoao-mobile': path.join(WORKSPACE_ROOT, 'leoao-mobile'),
    'lefit-crm': path.join(WORKSPACE_ROOT, 'lefit-crm')
  }
}

function loadRepoMap() {
  if (process.env.REPO_MAP) {
    try {
      return { ...defaultRepoMap(), ...JSON.parse(process.env.REPO_MAP) }
    } catch {
      return defaultRepoMap()
    }
  }
  return defaultRepoMap()
}

function corsHeaders(req) {
  const configured = String(process.env.AGENT_UI_ALLOWED_ORIGINS || '*')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
  const origin = String(req?.headers?.origin || '')
  const allowAny = configured.includes('*')
  const allowOrigin = allowAny ? '*' : configured.includes(origin) ? origin : configured[0] || 'http://127.0.0.1:5179'
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin'
  }
}

function json(req, res, status, body) {
  const data = JSON.stringify(body)
  if (res.destroyed || res.writableEnded) return false
  try {
    res.writeHead(status, {
      ...corsHeaders(req),
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(data)
    })
    res.end(data)
    return true
  } catch (e) {
    if (isClientDisconnectError(e)) return false
    throw e
  }
}

async function proxyNetworkWatch(req, res, targetPath) {
  try {
    const hasJsonBody = req.method === 'POST' || req.method === 'PATCH'
    const body =
      hasJsonBody
        ? await readBody(req).catch(() => ({}))
        : undefined
    const upstream = await fetch(`${NETWORK_WATCH_API_BASE}${targetPath}`, {
      method: req.method,
      headers: { 'Content-Type': 'application/json' },
      body: hasJsonBody ? JSON.stringify(body || {}) : undefined
    })
    const text = await upstream.text()
    let payload
    try {
      payload = text ? JSON.parse(text) : {}
    } catch {
      payload = { raw: text }
    }
    json(req, res, upstream.status, payload)
  } catch (e) {
    json(req, res, 502, {
      error: e instanceof Error ? e.message : '实时监测服务不可达'
    })
  }
}

function networkWatchAgentHealth() {
  const userIdRange = networkWatchTestUserRange()
  const lpaasTokenConfigured = Boolean(String(process.env.NETWORK_WATCH_LPAAS_ACCESS_TOKEN || process.env.LPAAS_ACCESS_TOKEN || '').trim())
  const lpaasAppMapConfigured = Boolean(parseLpaasAppMap())
  return {
    bridgeProbeEnabled: NETWORK_WATCH_BRIDGE_PROBE_ENABLED,
    autoContextEnabled: NETWORK_WATCH_AUTO_CONTEXT_ENABLED,
    autoContextMinScore: NETWORK_WATCH_AUTO_CONTEXT_MIN_SCORE,
    autoContextMinLead: NETWORK_WATCH_AUTO_CONTEXT_MIN_LEAD,
    testUserRange: userIdRange,
    knowledgeCapture: {
      enabled: NETWORK_WATCH_KB_ENABLED,
      dir: NETWORK_WATCH_KB_DIR
    },
    whistle: {
      enabled: NETWORK_WATCH_WHISTLE_ENABLED,
      baseUrl: NETWORK_WATCH_WHISTLE_BASE,
      pollMs: NETWORK_WATCH_WHISTLE_POLL_MS,
      captureLocal: NETWORK_WATCH_WHISTLE_CAPTURE_LOCAL,
      ...networkWatchWhistleStatus
    },
    lpaasLog: {
      env: lpaasLogEnv(),
      lookbackMinutes: lpaasLogTimeRange().lookbackMinutes,
      appMapConfigured: lpaasAppMapConfigured,
      accessTokenConfigured: lpaasTokenConfigured,
      baseUrlConfigured: Boolean(String(process.env.NETWORK_WATCH_LPAAS_BASE_URL || process.env.LPAAS_BASE_URL || '').trim())
    }
  }
}

async function fetchNetworkWatchHealth(req, res) {
  try {
    const upstream = await fetch(`${NETWORK_WATCH_API_BASE}/api/health`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' }
    })
    const text = await upstream.text()
    let payload
    try {
      payload = text ? JSON.parse(text) : {}
    } catch {
      payload = { raw: text }
    }
    return json(req, res, upstream.status, {
      ...payload,
      agent: networkWatchAgentHealth()
    })
  } catch (e) {
    return json(req, res, 502, {
      ok: false,
      error: e instanceof Error ? e.message : '实时监测服务不可达',
      agent: networkWatchAgentHealth()
    })
  }
}

async function proxyNetworkWatchSse(req, res, targetPath) {
  const controller = new AbortController()
  req.on('close', () => controller.abort())
  try {
    const upstream = await fetch(`${NETWORK_WATCH_API_BASE}${targetPath}`, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'text/event-stream' }
    })
    if (!upstream.ok || !upstream.body) {
      const text = await upstream.text().catch(() => '')
      return json(req, res, upstream.status || 502, {
        error: text || `实时事件流连接失败（HTTP ${upstream.status || 502}）`
      })
    }
    res.writeHead(200, {
      ...corsHeaders(req),
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    })
    Readable.fromWeb(upstream.body)
      .on('error', (err) => {
        if (!controller.signal.aborted) res.destroy(err)
      })
      .pipe(res)
  } catch (e) {
    if (controller.signal.aborted) return
    json(req, res, 502, {
      error: e instanceof Error ? e.message : '实时事件流不可达'
    })
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let tooLarge = false
    req.on('data', (c) => {
      if (tooLarge) return
      size += c.length
      if (size > MAX_REQUEST_BODY_BYTES) {
        tooLarge = true
        reject(new Error(`请求体超过限制（${Math.round(MAX_REQUEST_BODY_BYTES / 1024 / 1024)}MB）`))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      if (tooLarge) return
      try {
        const raw = Buffer.concat(chunks).toString('utf8')
        resolve(raw ? JSON.parse(raw) : {})
      } catch (e) {
        reject(e)
      }
    })
    req.on('error', reject)
  })
}

function assertSafeAppName(app) {
  if (!app || typeof app !== 'string') return null
  const t = app.trim()
  if (!t || /[/\\\\]/.test(t) || t === '.' || t === '..') return null
  return t
}

function resolveAppDir(app) {
  const name = assertSafeAppName(app)
  if (!name) return null
  const repoMap = loadRepoMap()
  if (repoMap[name]) return repoMap[name]
  return path.join(WORKSPACE_ROOT, name)
}

async function listWorkspaceApps() {
  const entries = await readdir(WORKSPACE_ROOT, { withFileTypes: true })
  const names = []
  for (const e of entries) {
    if (!e.isDirectory()) continue
    if (e.name.startsWith('.')) continue
    if (EXCLUDE_DIRS.has(e.name)) continue
    names.push(e.name)
  }
  names.sort((a, b) => a.localeCompare(b))
  return names
}

async function isGitWorkTree(dir) {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', dir, 'rev-parse', '--is-inside-work-tree'],
      { maxBuffer: 65536, timeout: 2000 }
    )
    return stdout.trim() === 'true'
  } catch {
    return false
  }
}

async function isBranchScanCandidateRepo(dir) {
  if (!(await isGitWorkTree(dir))) return false
  if (BRANCH_SCAN_ALL_GIT_REPOS) return true
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', dir, 'remote', 'get-url', 'origin'],
      { maxBuffer: 256 * 1024, timeout: 2000 }
    )
    return BRANCH_SCAN_REMOTE_ALLOW_RE.test(stdout.trim())
  } catch {
    return false
  }
}

async function listBranchScanApps() {
  const apps = await listWorkspaceApps()
  const flags = await mapWithConcurrency(apps, BRANCH_SCAN_QUERY_CONCURRENCY, async (app) => {
    const dir = resolveAppDir(app)
    if (!dir) return null
    return (await isBranchScanCandidateRepo(dir)) ? app : null
  })
  return flags.filter(Boolean)
}

/** 从 git log 的 %D 装饰里拆分支名 */
function parseRefDecorations(line) {
  const out = []
  const raw = line.replace(/^\s*\(|\)\s*$/g, '').trim()
  if (!raw) return out
  for (let part of raw.split(',')) {
    part = part.trim()
    if (!part || part.startsWith('tag: ')) continue
    let name = part
    const headArrow = 'HEAD -> '
    if (part.includes(headArrow)) {
      name = part.slice(part.indexOf(headArrow) + headArrow.length).trim()
    }
    if (name === 'HEAD' || name.includes('detached')) continue
    name = name.replace(/^origin\//, '')
    if (name && !out.includes(name)) out.push(name)
  }
  return out
}

/** 节流更新 refs/remotes/origin/*；未 fetch 过时列表里没有纯远端分支 */
const ORIGIN_FETCH_MIN_INTERVAL_MS = 45_000
const originFetchLastAttemptByPath = new Map()
const BRANCH_SCAN_FETCH_TIMEOUT_MS = Number(process.env.BRANCH_SCAN_FETCH_TIMEOUT_MS || 5_000)
const BRANCH_SCAN_REFRESH_BUDGET_MS = Number(process.env.BRANCH_SCAN_REFRESH_BUDGET_MS || 60_000)
const BRANCH_SCAN_FETCH_CONCURRENCY = Number(process.env.BRANCH_SCAN_FETCH_CONCURRENCY || 8)
const BRANCH_SCAN_QUERY_CONCURRENCY = 16
const BRANCH_SCAN_TASK_TTL_MS = Number(process.env.BRANCH_SCAN_TASK_TTL_MS || 10 * 60 * 1000)
const BRANCH_REQUIREMENT_MCP_TIMEOUT_MS = Number(process.env.BRANCH_REQUIREMENT_MCP_TIMEOUT_MS || 8_000)
const BRANCH_SCAN_ALL_GIT_REPOS = /^(1|true|yes)$/i.test(String(process.env.BRANCH_SCAN_ALL_GIT_REPOS || ''))
const BRANCH_SCAN_REMOTE_ALLOW_RE = new RegExp(
  process.env.BRANCH_SCAN_REMOTE_ALLOW_PATTERN || 'gitlab\\.leoao-inc\\.com|leoao-inc\\.com',
  'i'
)
const branchScanTasks = new Map()
const testcaseExecuteTasks = new Map()
const testcaseGenerateTasks = new Map()
const testDataTasks = new Map()

async function refreshOriginRemoteRefs(repoPath, { force = false, timeoutMs = 120_000 } = {}) {
  const now = Date.now()
  const last = originFetchLastAttemptByPath.get(repoPath) ?? 0
  if (!force && now - last < ORIGIN_FETCH_MIN_INTERVAL_MS) return
  originFetchLastAttemptByPath.set(repoPath, now)
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', repoPath, 'rev-parse', '--is-inside-work-tree'],
      { maxBuffer: 65536 }
    )
    if (stdout.trim() !== 'true') return
  } catch {
    return
  }
  try {
    await execFileAsync(
      'git',
      ['-C', repoPath, 'fetch', 'origin', '--prune', '--no-tags'],
      { maxBuffer: 32 * 1024 * 1024, timeout: timeoutMs }
    )
  } catch {
    /* 离线、未配置 origin 等：沿用已有远程跟踪引用 */
  }
}

/** 分支匹配重扫：只拉取待匹配分支，避免全量 fetch */
async function refreshOriginBranchRefs(repoPath, branchNames, { force = false, deadline = 0 } = {}) {
  const names = [...new Set(branchNames.map(assertSafeGitBranchName).filter(Boolean))]
  if (!names.length) return { ok: true, fetched: 0, skipped: true, error: '' }

  const now = Date.now()
  const last = originFetchLastAttemptByPath.get(repoPath) ?? 0
  if (!force && now - last < ORIGIN_FETCH_MIN_INTERVAL_MS) return { ok: true, fetched: 0, skipped: true, error: 'fetch throttled' }
  originFetchLastAttemptByPath.set(repoPath, now)

  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', repoPath, 'rev-parse', '--is-inside-work-tree'],
      { maxBuffer: 65536 }
    )
    if (stdout.trim() !== 'true') return { ok: false, fetched: 0, skipped: true, error: 'not a git work tree' }
  } catch {
    return { ok: false, fetched: 0, skipped: true, error: 'not a git work tree' }
  }

  let fetched = 0
  let lastError = ''
  for (const name of names) {
    const remaining = deadline ? deadline - Date.now() : BRANCH_SCAN_FETCH_TIMEOUT_MS
    if (remaining <= 250) {
      lastError = 'scan deadline reached'
      break
    }
    const timeout = Math.max(250, Math.min(Math.max(BRANCH_SCAN_FETCH_TIMEOUT_MS, 15_000), remaining))
    try {
      await execFileAsync(
        'git',
        ['-C', repoPath, 'fetch', 'origin', `+refs/heads/${name}:refs/remotes/origin/${name}`, '--prune', '--no-tags'],
        { maxBuffer: 8 * 1024 * 1024, timeout }
      )
      fetched += 1
    } catch {
      lastError = `origin 上未找到或无法拉取 ${name}`
    }
  }
  return { ok: fetched > 0 || !lastError, fetched, skipped: false, error: lastError }
}

async function branchesFromRecentCommits(repoPath) {
  const { stdout } = await execFileAsync('git', ['-C', repoPath, 'log', '-10', '--pretty=format:%D'], {
    maxBuffer: 1024 * 1024
  })
  const ordered = []
  const seen = new Set()
  for (const line of stdout.split('\n')) {
    for (const b of parseRefDecorations(line)) {
      if (!seen.has(b)) {
        seen.add(b)
        ordered.push(b)
      }
    }
  }
  return ordered
}

async function recentLocalBranches(repoPath, limit) {
  const { stdout } = await execFileAsync(
    'git',
    ['-C', repoPath, 'for-each-ref', '--sort=-committerdate', 'refs/heads/', '--format=%(refname:short)'],
    { maxBuffer: 1024 * 1024 }
  )
  return stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .slice(0, limit)
}

/** 远程跟踪分支（去掉 origin/），按提交时间 */
async function recentOriginBranches(repoPath, limit) {
  const { stdout } = await execFileAsync(
    'git',
    [
      '-C',
      repoPath,
      'for-each-ref',
      '--sort=-committerdate',
      'refs/remotes/origin/',
      '--format=%(refname:short)'
    ],
    { maxBuffer: 1024 * 1024 }
  )
  return stdout
    .trim()
    .split('\n')
    .filter((b) => b && !b.endsWith('/HEAD'))
    .map((b) => b.replace(/^origin\//, ''))
    .filter(Boolean)
    .slice(0, limit)
}

/**
 * 先 fetch 更新远程跟踪分支，再合并：recent commit 的装饰 → origin 近期分支 → 本地 heads。
 * 原先先本地再 origin，易把名额占满导致「仅远端存在」的特性分支不出现；且不 fetch 则 refs/remotes/origin 永远陈旧。
 */
async function getBranchesForApp(repoPath) {
  const need = 40
  const merged = []
  const seen = new Set()

  const addList = async (list) => {
    for (const b of list) {
      if (merged.length >= need) break
      if (b && !seen.has(b)) {
        seen.add(b)
        merged.push(b)
      }
    }
  }

  await refreshOriginRemoteRefs(repoPath)

  try {
    await addList(await branchesFromRecentCommits(repoPath))
  } catch {
    /* 非 git 目录或 git 失败 */
  }
  try {
    if (merged.length < need) await addList(await recentOriginBranches(repoPath, need))
  } catch {
    /* 无 origin 等 */
  }
  try {
    if (merged.length < need) await addList(await recentLocalBranches(repoPath, need))
  } catch {
    /* 无 .git 等 */
  }

  return merged.slice(0, need)
}

async function mapWithConcurrency(items, limit, mapper) {
  if (!items.length) return []
  const workerCount = Math.max(1, Math.min(limit, items.length))
  const results = new Array(items.length)
  let cursor = 0
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < items.length) {
      const index = cursor++
      results[index] = await mapper(items[index], index)
    }
  })
  await Promise.all(workers)
  return results
}

function gitProcStdout(err) {
  if (!err?.stdout) return ''
  return Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : String(err.stdout)
}

function branchNearMissKey(value) {
  return String(value || '')
    .replace(/^origin\//i, '')
    .replace(/^refs\/heads\//i, '')
    .replace(/^refs\/remotes\/origin\//i, '')
    .toLowerCase()
}

function branchNearMissDistance(a, b) {
  const left = branchNearMissKey(a)
  const right = branchNearMissKey(b)
  if (!left || !right) return Number.POSITIVE_INFINITY
  const maxLen = Math.max(left.length, right.length)
  if (maxLen > 0 && Math.abs(left.length - right.length) > Math.max(4, Math.floor(maxLen * 0.25))) {
    return Number.POSITIVE_INFINITY
  }
  const dp = Array.from({ length: left.length + 1 }, () => new Array(right.length + 1).fill(0))
  for (let i = 0; i <= left.length; i += 1) dp[i][0] = i
  for (let j = 0; j <= right.length; j += 1) dp[0][j] = j
  for (let i = 1; i <= left.length; i += 1) {
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      )
    }
  }
  return dp[left.length][right.length]
}

function branchNearMissTokens(branch) {
  const text = branchNearMissKey(branch)
  return new Set((text.match(/20\d{6}|[\u4e00-\u9fff]{2,}|[a-z][a-z0-9_-]{2,}/g) || []).filter(Boolean))
}

async function findNearMissBranches(repoPath, branchNames, limit = 3) {
  const names = [...new Set(branchNames.map(assertSafeGitBranchName).filter(Boolean))]
  if (!names.length) return []
  let refs = []
  try {
    const { stdout } = await execFileAsync(
      'git',
      [
        '-C',
        repoPath,
        'for-each-ref',
        '--sort=-committerdate',
        '--format=%(refname:short)',
        'refs/heads/',
        'refs/remotes/origin/'
      ],
      { maxBuffer: 2 * 1024 * 1024, timeout: 3000 }
    )
    refs = stdout
      .split('\n')
      .map((line) => line.trim().replace(/^origin\//, ''))
      .filter((line) => line && !line.endsWith('/HEAD'))
  } catch {
    return []
  }
  const uniqueRefs = [...new Set(refs)]
  const out = []
  for (const target of names) {
    const targetTokens = branchNearMissTokens(target)
    const candidates = uniqueRefs
      .map((ref) => {
        const distance = branchNearMissDistance(target, ref)
        const refTokens = branchNearMissTokens(ref)
        const sharedTokens = [...targetTokens].filter((token) => refTokens.has(token)).length
        const sameTail = target.split('/').pop() === ref.split('/').pop()
        return { ref, distance, sharedTokens, sameTail }
      })
      .filter((item) => {
        if (item.ref === target) return false
        if (Number.isFinite(item.distance) && item.distance <= 3) return true
        return item.sameTail && item.sharedTokens >= 2
      })
      .sort((a, b) => {
        if (a.sameTail !== b.sameTail) return a.sameTail ? -1 : 1
        if (a.sharedTokens !== b.sharedTokens) return b.sharedTokens - a.sharedTokens
        return a.distance - b.distance
      })
      .slice(0, limit)
      .map((item) => item.ref)
    if (candidates.length) out.push({ branch: target, candidates })
  }
  return out
}

/** 单次 show-ref 检查多个分支是否存在于本地或 origin 远程跟踪引用（默认不 fetch） */
async function gitBranchesExistInRepo(repoPath, branchNames) {
  const names = [...new Set(branchNames.map(assertSafeGitBranchName).filter(Boolean))]
  const result = Object.fromEntries(names.map((name) => [name, false]))
  if (!names.length) return result

  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', repoPath, 'rev-parse', '--is-inside-work-tree'],
      { maxBuffer: 64 * 1024 }
    )
    if (stdout.trim() !== 'true') return result
  } catch {
    return result
  }

  const refs = []
  for (const name of names) {
    refs.push(`refs/heads/${name}`)
    refs.push(`refs/remotes/origin/${name}`)
  }

  let stdout = ''
  try {
    const out = await execFileAsync('git', ['-C', repoPath, 'show-ref', ...refs], {
      maxBuffer: 512 * 1024
    })
    stdout = out.stdout
  } catch (err) {
    stdout = gitProcStdout(err)
  }

  for (const line of stdout.split('\n')) {
    const [, ref = ''] = line.trim().split(/\s+/)
    if (!ref) continue
    const local = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ''
    const remote =
      ref.startsWith('refs/remotes/origin/') ? ref.slice('refs/remotes/origin/'.length) : ''
    const name = local || remote
    if (Object.hasOwn(result, name)) result[name] = true
  }

  return result
}

function buildBranchAppMatch(app, dir, exists, backendBranch, frontendBranch) {
  const item = { app, path: dir, backendBranch: '', frontendBranch: '' }
  if (backendBranch && exists[backendBranch]) item.backendBranch = backendBranch
  if (frontendBranch && exists[frontendBranch]) item.frontendBranch = frontendBranch
  if (!item.backendBranch && !item.frontendBranch) return null
  return item
}

function appLayerFromName(app) {
  const name = String(app || '').toLowerCase()
  if (/api|service|operation|user-grade|prize|group|ec|biz/.test(name)) return 'server'
  if (/mobile|android|ios|harmony|app/.test(name)) return 'mobile'
  if (/cms|crm|admin|web|h5|fe-|station|leboom/.test(name)) return 'fe'
  return 'server'
}

function appNameLooksRelevant(app, text) {
  const name = String(app || '').toLowerCase()
  const value = String(text || '').toLowerCase()
  if (!name || !value) return false
  if (value.includes(name)) return true
  if (name === 'leoao-mobile' && /leoao[-_\s]?mobile|移动端|客户端|app|会员等级|等级跃迁|保级|v5|grade|level/.test(value)) return true
  if (name === 'lefit-user-grade' && /会员等级|等级跃迁|保级|v5|grade|level/.test(value)) return true
  if (name === 'lefit-operation' && /营销|交易|operation|后台|服务端/.test(value)) return true
  if (name === 'lefit-operation-biz' && /营销|交易|operation|后台|服务端/.test(value)) return true
  if (name === 'lefit-cms' && /cms|后台|管理端/.test(value)) return true
  if (name === 'Leboom-CMS'.toLowerCase() && /cms|后台|管理端/.test(value)) return true
  return false
}

function branchAuthorKeyword(branch) {
  const raw = String(branch || '').trim()
  const parts = raw.split('/').filter(Boolean)
  const candidate = parts.find((part) => /^[a-z][a-z0-9._-]{2,}$/i.test(part) && !/^(feature|bugfix|hotfix|release|sit|uat|prod|master|main)$/i.test(part))
  return String(candidate || '').toLowerCase()
}

function storyRoleTextFromRequirement(requirement) {
  return [
    requirement?.requirementTitle,
    requirement?.storyTitle,
    requirement?.keyword,
    requirement?.ownerName,
    requirement?.ownerRoleMatched,
    requirement?.ownerLayer,
    ...(Array.isArray(requirement?.matchedApplications)
      ? requirement.matchedApplications.map((app) => `${app?.name || ''} ${app?.layer || ''} ${app?.workBranch || ''}`)
      : [])
  ]
    .filter(Boolean)
    .join('\n')
}

async function requirementFallbackApps(requirement, backendBranch, frontendBranch, existingMatches = []) {
  if (!requirement) return []
  const apps = await listWorkspaceApps().catch(() => [])
  if (!apps.length) return []
  const existing = new Set(existingMatches.map((item) => item?.app).filter(Boolean))
  const text = storyRoleTextFromRequirement(requirement)
  const backendAuthor = branchAuthorKeyword(backendBranch)
  const frontendAuthor = branchAuthorKeyword(frontendBranch)
  const ownerName = String(requirement.ownerName || '').trim().toLowerCase()
  const mappedApps = new Map(
    (Array.isArray(requirement?.matchedApplications) ? requirement.matchedApplications : [])
      .map((item) => [String(item?.name || '').trim(), String(item?.matchedAs || item?.layer || '').toLowerCase()])
      .filter(([name]) => Boolean(name))
  )
  const ownerCandidates = requirement?.ownerCandidates && typeof requirement.ownerCandidates === 'object'
    ? requirement.ownerCandidates
    : {}
  const fallback = []
  for (const app of apps) {
    if (existing.has(app)) continue
    const dir = resolveAppDir(app)
    const layer = appLayerFromName(app)
    const isFrontend = layer === 'fe' || layer === 'mobile'
    const matchesFrontendAuthor = frontendAuthor && ownerName && ownerName.includes(frontendAuthor)
    const matchesBackendAuthor = backendAuthor && ownerName && ownerName.includes(backendAuthor)
    const relevantByName = appNameLooksRelevant(app, text)
    const mappedAs = mappedApps.get(app) || ''
    const shouldAddFrontend =
      frontendBranch &&
      isFrontend &&
      (mappedAs.includes('front') || mappedAs.includes('fe') || relevantByName || (matchesFrontendAuthor && relevantByName))
    const shouldAddBackend =
      backendBranch &&
      !isFrontend &&
      (mappedAs.includes('back') || mappedAs.includes('server') || relevantByName || (matchesBackendAuthor && relevantByName))
    if (!shouldAddFrontend && !shouldAddBackend) continue
    const ownerInfo =
      shouldAddFrontend
        ? layer === 'mobile'
          ? ownerCandidates.mobile || ownerCandidates.frontend || null
          : ownerCandidates.frontend || ownerCandidates.mobile || null
        : ownerCandidates.backend || null
    fallback.push({
      app,
      path: dir,
      backendBranch: shouldAddBackend ? backendBranch : '',
      frontendBranch: shouldAddFrontend ? frontendBranch : '',
      matchedBy: 'requirement-fallback',
      source: requirement.matchedBy || requirement.mappingId || 'requirement',
      skipCheckout: true,
      requirementTitle: requirement.requirementTitle || requirement.storyTitle || '',
      storyId: requirement.storyId || '',
      owner: ownerInfo?.owner || requirement.owner || '',
      ownerName: ownerInfo?.ownerName || requirement.ownerName || '',
      ownerLayer: ownerInfo?.layer || requirement.ownerLayer || ''
    })
  }
  return fallback
}

function makeBranchScanId() {
  return `bscan_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
}

function makeTestcaseExecuteTaskId() {
  return `texec_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
}

function makeTestcaseGenerateTaskId() {
  return `tgen_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
}

function makeTestDataTaskId() {
  return `seed_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
}

function cleanupBranchScanTasks() {
  const cutoff = Date.now() - BRANCH_SCAN_TASK_TTL_MS
  for (const [id, task] of branchScanTasks) {
    if ((task.updatedAt || task.createdAt || 0) < cutoff) branchScanTasks.delete(id)
  }
}

function cleanupTestcaseExecuteTasks() {
  const cutoff = Date.now() - BRANCH_SCAN_TASK_TTL_MS
  for (const [id, task] of testcaseExecuteTasks) {
    if ((task.updatedAt || task.createdAt || 0) < cutoff) testcaseExecuteTasks.delete(id)
  }
}

function cleanupTestcaseGenerateTasks() {
  const cutoff = Date.now() - Math.max(BRANCH_SCAN_TASK_TTL_MS, 60 * 60 * 1000)
  for (const [id, task] of testcaseGenerateTasks) {
    if ((task.updatedAt || task.createdAt || 0) < cutoff) testcaseGenerateTasks.delete(id)
  }
}

function cleanupTestDataTasks() {
  const cutoff = Date.now() - TEST_DATA_TASK_TTL_MS
  for (const [id, task] of testDataTasks) {
    if ((task.updatedAt || task.createdAt || 0) < cutoff) testDataTasks.delete(id)
  }
}

function createAgentTask(store, makeId, cleanup, base = {}) {
  cleanup()
  const now = Date.now()
  const task = {
    id: makeId(),
    status: 'running',
    stage: 'queued',
    createdAt: now,
    updatedAt: now,
    finishedAt: 0,
    message: '任务已创建，等待执行…',
    testcaseCount: 0,
    batchCount: 0,
    batchSize: 0,
    completedBatches: 0,
    completedCases: 0,
    result: null,
    error: '',
    ...base
  }
  store.set(task.id, task)
  return task
}

function createTestcaseExecuteTask(base = {}) {
  const task = createAgentTask(testcaseExecuteTasks, makeTestcaseExecuteTaskId, cleanupTestcaseExecuteTasks, base)
  void persistTestcaseExecuteTaskMeta(task)
  return task
}

function createTestcaseGenerateTask(base = {}) {
  const task = createAgentTask(testcaseGenerateTasks, makeTestcaseGenerateTaskId, cleanupTestcaseGenerateTasks, base)
  void persistTestcaseGenerateTaskMeta(task)
  return task
}

function testDataRunDir(id) {
  const safeId = String(id || '').replace(/[^\w.-]/g, '_')
  return path.join(TEST_DATA_RUN_ROOT, safeId)
}

function testDataTaskMetaPath(id) {
  return path.join(testDataRunDir(id), 'task.json')
}

function testDataArtifactPaths(runDir) {
  return {
    context: path.join(runDir, 'test_data_context.json'),
    lifecycle: path.join(runDir, 'test_context.json'),
    knowledge: path.join(runDir, 'knowledge.json'),
    codeFacts: path.join(runDir, 'code_facts.json'),
    plan: path.join(runDir, 'data_plan.json'),
    dryRun: path.join(runDir, 'dry_run.json'),
    executionSummary: path.join(runDir, 'execution_summary.json'),
    verification: path.join(runDir, 'verification.json'),
    rollback: path.join(runDir, 'rollback.sql')
  }
}

function safeTestDataArtifacts(runDir) {
  const paths = testDataArtifactPaths(runDir)
  return Object.fromEntries(Object.entries(paths).map(([key, file]) => [key, { path: file, ready: existsSync(file) }]))
}

function redactTestDataValue(value) {
  if (Array.isArray(value)) return value.map(redactTestDataValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    /password|token|cookie|authorization|secret|verification.?code/i.test(key)
      ? '[REDACTED]'
      : redactTestDataValue(item)
  ]))
}

function summarizeTestDataExecution(summary) {
  const nodes = Array.isArray(summary?.nodes) ? summary.nodes : []
  return {
    taskId: compactText(summary?.task_id || '', 120),
    environment: compactText(summary?.environment || '', 20),
    dryRun: summary?.dry_run === true,
    dataPrefix: compactText(summary?.data_prefix || '', 160),
    status: compactText(summary?.status || '', 40),
    nodes: nodes.slice(0, 120).map((node) => ({
      id: compactText(node?.node_id || '', 160),
      status: compactText(node?.status || '', 40),
      path: compactText(node?.path || '', 80),
      attempts: Number(node?.attempts || 0),
      error: compactText(node?.error || '', 500),
      blocker: node?.blocker && typeof node.blocker === 'object'
        ? {
            node: compactText(node.blocker.node || '', 160),
            attemptedPaths: Array.isArray(node.blocker.attempted_paths)
              ? node.blocker.attempted_paths.map((item) => compactText(item, 40)).filter(Boolean).slice(0, 12)
              : [],
            nextAction: compactText(node.blocker.next_action || '', 300)
          }
        : null
    }))
  }
}

function summarizeTestDataVerification(verification) {
  const assertions = Array.isArray(verification?.assertions) ? verification.assertions : []
  return {
    taskId: compactText(verification?.task_id || '', 120),
    status: compactText(verification?.status || '', 40),
    assertionCount: assertions.length,
    passed: assertions.filter((item) => item?.status === 'passed').length,
    planned: assertions.filter((item) => item?.status === 'planned').length,
    failed: assertions.filter((item) => item?.status === 'failed').length
  }
}

function summarizeTestDataPlan(plan) {
  const nodes = Array.isArray(plan?.nodes) ? plan.nodes : []
  const kinds = [...new Set(nodes.flatMap((node) =>
    (Array.isArray(node?.entry_points) ? node.entry_points : []).map((entry) => compactText(entry?.kind || '', 40)).filter(Boolean)
  ))]
  const rollbackAvailable = nodes.some((node) =>
    (Array.isArray(node?.rollback) && node.rollback.some((item) => typeof item === 'string' && item.trim())) ||
    (Array.isArray(node?.fallback?.db_operations) && node.fallback.db_operations.some((item) => typeof item?.rollback === 'string' && item.rollback.trim()))
  )
  return {
    goal: compactText(plan?.goal || '', 600),
    nodeCount: nodes.length,
    entryPointKinds: kinds,
    rollbackAvailable,
    recipe: plan?.recipe && typeof plan.recipe === 'object'
      ? {
          id: compactText(plan.recipe.id || '', 120),
          name: compactText(plan.recipe.name || '', 120),
          version: compactText(plan.recipe.version || '', 40),
          fastPath: plan.recipe.fast_path === true,
          inputs: redactTestDataValue(plan.recipe.inputs || {}),
          sourceFiles: Array.isArray(plan.recipe.source_files)
            ? plan.recipe.source_files.map((item) => compactText(item, 500)).filter(Boolean).slice(0, 10)
            : [],
          verificationSteps: Array.isArray(plan.recipe.verification_steps)
            ? plan.recipe.verification_steps.map((item) => compactText(item, 600)).filter(Boolean).slice(0, 12)
            : []
        }
      : null,
    previewNodes: nodes.slice(0, 12).map((node) => {
      const entry = Array.isArray(node?.entry_points) ? node.entry_points[0] || {} : {}
      const body = node?.payload?.body ?? node?.payload ?? entry?.body ?? null
      return {
        id: compactText(node?.id || '', 160),
        name: compactText(entry?.name || '', 160),
        kind: compactText(entry?.kind || '', 40),
        url: compactText(entry?.url || '', 1000),
        topic: compactText(entry?.topic || '', 200),
        tag: compactText(entry?.tag || '', 200),
        delayTime: compactText(entry?.delayTime ?? '', 40),
        body: redactTestDataValue(body),
        preconditions: Array.isArray(node?.preconditions)
          ? node.preconditions.map((item) => compactText(item, 600)).filter(Boolean).slice(0, 12)
          : [],
        cleanupLimitations: Array.isArray(node?.cleanup_limitations)
          ? node.cleanup_limitations.map((item) => compactText(item, 600)).filter(Boolean).slice(0, 12)
          : []
      }
    })
  }
}

function normalizeTestDataRollback(plan) {
  const next = plan && typeof plan === 'object' ? plan : {}
  next.nodes = (Array.isArray(next.nodes) ? next.nodes : []).map((rawNode, index) => {
    const node = rawNode && typeof rawNode === 'object' ? { ...rawNode } : { id: `node_${index + 1}` }
    const limitations = Array.isArray(node.cleanup_limitations)
      ? node.cleanup_limitations.map((item) => compactText(item, 1200)).filter(Boolean)
      : []
    node.rollback = (Array.isArray(node.rollback) ? node.rollback : []).flatMap((item) => {
      if (typeof item === 'string' && item.trim()) return [item.trim()]
      if (!item || typeof item !== 'object') return []
      const statement = compactText(item.sql || item.statement || item.command || '', 8000)
      if (statement) return [statement]
      const reason = compactText(item.reason || item.description || '', 1200)
      limitations.push(`${compactText(item.kind || 'rollback', 80)}: ${reason || '未提供可执行回滚语句'}`)
      return []
    })
    const fallback = node.fallback && typeof node.fallback === 'object' ? { ...node.fallback } : { enabled: false, db_operations: [] }
    fallback.db_operations = (Array.isArray(fallback.db_operations) ? fallback.db_operations : []).map((rawOperation) => {
      const operation = rawOperation && typeof rawOperation === 'object' ? { ...rawOperation } : {}
      if (operation.rollback && typeof operation.rollback !== 'string') {
        const statement = compactText(operation.rollback?.sql || operation.rollback?.statement || '', 8000)
        if (statement) operation.rollback = statement
        else {
          limitations.push(`${compactText(operation.table || 'DB operation', 160)}: ${compactText(operation.rollback?.reason || '未提供可执行回滚 SQL', 1200)}`)
          delete operation.rollback
        }
      }
      return operation
    })
    node.fallback = fallback
    node.cleanup_limitations = [...new Set(limitations)]
    return node
  })
  return next
}

function testDataTaskAnalysis(task) {
  const knowledge = task.knowledge || {}
  const context = task.contextSnapshot || {}
  const plan = task.planSummary || {}
  const execution = task.execution || {}
  const lines = [
    '# 测试造数任务',
    '',
    `- 状态：${task.message || task.status}`,
    `- 环境：${String(task.environment || 'sit').toUpperCase()}`,
    `- 任务 ID：${task.id}`,
    `- 数据前缀：${task.dataPrefix || '-'}`,
    `- 飞书 US：${context.storyId || context.requirementTitle || '未关联'}`,
    `- 测试生命周期：${task.lifecycleId || '未关联'}`,
    `- 分支应用：${context.repositoryCount || 0} 个`,
    `- 已有用例/数据配方：${context.caseCount || 0}/${context.dataRecipeCount || 0}`,
    `- 知识证据：复用 ${knowledge.reuseFound ? '命中' : '未命中'}，RAG ${knowledge.ragHitCount || 0} 条，来源文件 ${knowledge.sourceCount || 0} 个`,
    `- 计划节点：${plan.nodeCount || 0} 个${plan.entryPointKinds?.length ? `（${plan.entryPointKinds.join('、')}）` : ''}`,
    `- 回滚方案：${plan.rollbackAvailable ? '已提供' : '未提供，产物会标明清理限制'}`,
    `- 阶段耗时：${testDataTimingText(task)}`,
    '',
    `运行目录：${task.runDir}`
  ]
  if (task.status === 'awaiting_confirmation') {
    lines.splice(2, 0, '> dry-run 已完成。只有 SIT 可在页面显式确认后执行写入；UAT/PROD 始终只读。', '')
  }
  if (execution.status) {
    lines.push('', `执行结果：${execution.status}；验证：${task.verification?.status || '-'}`)
  }
  if (task.error) lines.push('', `阻塞原因：${task.error}`)
  return lines.join('\n')
}

function testDataTimingSnapshot(task, now = Date.now()) {
  const raw = task?.timings && typeof task.timings === 'object' ? task.timings : {}
  const phases = raw.phases && typeof raw.phases === 'object' ? raw.phases : {}
  const normalizedPhases = Object.fromEntries(Object.entries(phases).map(([stage, phase]) => {
    const startedAt = Number(phase?.startedAt || 0)
    const endedAt = Number(phase?.endedAt || 0)
    return [stage, {
      startedAt,
      endedAt,
      durationMs: startedAt ? Math.max(0, (endedAt || now) - startedAt) : 0
    }]
  }))
  const totalStartedAt = Number(raw.totalStartedAt || task?.createdAt || now)
  const totalEndedAt = Number(task?.finishedAt || 0)
  return {
    totalStartedAt,
    totalEndedAt,
    totalElapsedMs: Math.max(0, (totalEndedAt || now) - totalStartedAt),
    currentStage: compactText(raw.currentStage || task?.stage || '', 80),
    phases: normalizedPhases
  }
}

function testDataTimingText(task) {
  const snapshot = testDataTimingSnapshot(task)
  const labels = {
    queued: '排队',
    collecting_context: '本地知识库检索',
    planning: '计划生成',
    dry_run: 'dry-run',
    executing: '执行与验证',
    awaiting_confirmation: '等待确认',
    dry_run_complete: '只读完成',
    complete: '完成',
    blocked: '阻塞',
    error: '失败'
  }
  const parts = Object.entries(snapshot.phases)
    .filter(([, phase]) => phase.startedAt)
    .map(([stage, phase]) => `${labels[stage] || stage} ${(phase.durationMs / 1000).toFixed(1)}s`)
  return parts.length ? parts.join(' · ') : '待记录'
}

function transitionTestDataTiming(task, nextStage, now = Date.now()) {
  const current = task?.timings && typeof task.timings === 'object' ? task.timings : {}
  const phases = { ...(current.phases || {}) }
  const previousStage = current.currentStage || task.stage
  if (previousStage && previousStage !== nextStage && phases[previousStage]?.startedAt && !phases[previousStage]?.endedAt) {
    phases[previousStage] = {
      ...phases[previousStage],
      endedAt: now,
      durationMs: Math.max(0, now - Number(phases[previousStage].startedAt || now))
    }
  }
  if (nextStage && (!phases[nextStage]?.startedAt || phases[nextStage]?.endedAt)) {
    phases[nextStage] = { startedAt: now, endedAt: 0, durationMs: 0 }
  }
  return {
    totalStartedAt: Number(current.totalStartedAt || task.createdAt || now),
    currentStage: nextStage || previousStage || '',
    phases
  }
}

function safeTestDataTask(task) {
  return {
    id: task.id,
    status: task.status,
    stage: task.stage,
    message: task.message,
    environment: task.environment,
    executeAllowed: task.environment === 'sit' && task.status === 'awaiting_confirmation',
    executionConfirmedAt: task.executionConfirmedAt || 0,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    finishedAt: task.finishedAt || 0,
    timings: testDataTimingSnapshot(task),
    lifecycleId: task.lifecycleId || '',
    runDir: task.runDir,
    dataPrefix: task.dataPrefix || '',
    contextSnapshot: task.contextSnapshot || {},
    knowledge: task.knowledge || {},
    planSummary: task.planSummary || {},
    execution: task.execution || null,
    verification: task.verification || null,
    artifacts: safeTestDataArtifacts(task.runDir),
    error: task.error || '',
    analysis: testDataTaskAnalysis(task)
  }
}

async function persistTestDataTask(task) {
  await writeJsonSafe(testDataTaskMetaPath(task.id), safeTestDataTask(task))
}

async function createTestDataTask(base = {}) {
  cleanupTestDataTasks()
  const now = Date.now()
  const id = makeTestDataTaskId()
  const task = {
    id,
    status: 'running',
    stage: 'queued',
    message: '任务已创建，正在收集造数上下文…',
    environment: 'sit',
    runDir: testDataRunDir(id),
    dataPrefix: `MKT_AI_${randomBytes(4).toString('hex')}`,
    createdAt: now,
    updatedAt: now,
    finishedAt: 0,
    timings: {
      totalStartedAt: now,
      currentStage: 'queued',
      phases: { queued: { startedAt: now, endedAt: 0, durationMs: 0 } }
    },
    executionConfirmedAt: 0,
    contextSnapshot: {},
    knowledge: {},
    planSummary: {},
    execution: null,
    verification: null,
    error: '',
    ...base
  }
  await mkdir(task.runDir, { recursive: true })
  testDataTasks.set(task.id, task)
  await persistTestDataTask(task)
  return task
}

async function updateTestDataTask(task, patch = {}) {
  if (patch.stage && patch.stage !== task.stage) {
    task.timings = transitionTestDataTiming(task, patch.stage)
  }
  updateAgentTask(task, patch)
  testDataTasks.set(task.id, task)
  await persistTestDataTask(task)
  return task
}

async function restoreTestDataTask(id) {
  if (!/^seed_[\w.-]+$/.test(String(id || ''))) return null
  const persisted = await readJsonSafe(testDataTaskMetaPath(id))
  if (!persisted?.id || !persisted?.runDir) return null
  const task = { ...persisted }
  if (task.status === 'running' && Date.now() - Number(task.updatedAt || task.createdAt || 0) > TEST_DATA_INTERRUPTED_TASK_GRACE_MS) {
    const now = Date.now()
    task.timings = transitionTestDataTiming(task, 'error', now)
    task.status = 'error'
    task.stage = 'error'
    task.updatedAt = now
    task.finishedAt = now
    task.message = '造数规划进程因服务重启中断，请重新发起；已生成的只读产物仍保留。'
    task.error = task.message
    await persistTestDataTask(task)
  }
  testDataTasks.set(task.id, task)
  return task
}

function updateAgentTask(task, patch = {}) {
  Object.assign(task, patch)
  task.updatedAt = Date.now()
  return task
}

function updateTestcaseExecuteTask(task, patch = {}) {
  const next = updateAgentTask(task, patch)
  void persistTestcaseExecuteTaskMeta(next)
  return next
}

function updateTestcaseGenerateTask(task, patch = {}) {
  const next = updateAgentTask(task, patch)
  void persistTestcaseGenerateTaskMeta(next)
  return next
}

function serviceTestRunDir(id) {
  const safeId = String(id || '').replace(/[^\w.-]/g, '_')
  return path.join(SERVICE_TEST_RUN_ROOT, safeId)
}

function serviceTestTaskMetaPath(id) {
  return path.join(serviceTestRunDir(id), 'task.json')
}

async function readJsonSafe(file, fallback = null) {
  try {
    const raw = await readFile(file, 'utf8')
    return raw.trim() ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

async function writeJsonSafe(file, value) {
  await mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(temporary, file)
}

function testLifecycleContextPath(lifecycleId) {
  const safeId = normalizeLifecycleId(lifecycleId)
  return safeId ? path.join(TEST_LIFECYCLE_ROOT, safeId, 'test_context.json') : ''
}

function skillVersionReadiness(name, directory, requiredVersion) {
  const skillPath = path.join(directory, 'SKILL.md')
  const versionPath = path.join(directory, 'VERSION')
  const skillExists = existsSync(skillPath)
  const versionExists = existsSync(versionPath)
  const installedVersion = versionExists ? readFileSync(versionPath, 'utf8').trim() : ''
  return {
    name,
    ready: skillExists && installedVersion === requiredVersion,
    requiredVersion,
    installedVersion,
    skillPath,
    missing: [!skillExists ? 'SKILL.md' : '', !versionExists ? 'VERSION' : ''].filter(Boolean)
  }
}

let testLifecycleSkillCache = { checkedAt: 0, value: null }

function testLifecycleSkillReadiness(force = false) {
  const now = Date.now()
  if (!force && testLifecycleSkillCache.value && now - testLifecycleSkillCache.checkedAt < TEST_LIFECYCLE_SKILL_CACHE_MS) {
    return testLifecycleSkillCache.value
  }
  const value = {
    lifecycle: skillVersionReadiness('le-test-lifecycle-agent', TEST_LIFECYCLE_AGENT_DIR, TEST_LIFECYCLE_SKILL_REQUIRED_VERSION),
    manualCopilot: skillVersionReadiness('le-manual-test-copilot', MANUAL_TEST_COPILOT_DIR, MANUAL_TEST_COPILOT_REQUIRED_VERSION)
  }
  testLifecycleSkillCache = { checkedAt: now, value }
  return value
}

async function readTestLifecycleContext(lifecycleId = '') {
  const target = lifecycleId ? testLifecycleContextPath(lifecycleId) : TEST_LIFECYCLE_CURRENT_PATH
  if (!target) return null
  const context = await readJsonSafe(target)
  if (!context) return null
  if (validateTestLifecycleContext(context).length === 0) return context
  const migrated = createTestLifecycleContext(context)
  return validateTestLifecycleContext(migrated).length === 0 ? migrated : null
}

async function persistTestLifecycleContext(context, additionalPaths = []) {
  const errors = validateTestLifecycleContext(context)
  if (errors.length) throw new Error(`测试生命周期上下文不合法：${errors.join('；')}`)
  const lifecyclePath = testLifecycleContextPath(context.lifecycleId)
  const targets = [...new Set([lifecyclePath, TEST_LIFECYCLE_CURRENT_PATH, ...additionalPaths].filter(Boolean))]
  await Promise.all(targets.map((target) => writeJsonSafe(target, context)))
  return { context, lifecyclePath }
}

async function updateTestLifecycleContext(lifecycleId, patch, additionalPaths = []) {
  if (!normalizeLifecycleId(lifecycleId)) return null
  const current = await readTestLifecycleContext(lifecycleId)
  if (!current) return null
  const next = mergeTestLifecycleContext(current, patch)
  await persistTestLifecycleContext(next, additionalPaths)
  return next
}

function lifecycleRequirementContext(raw = {}) {
  const value = raw && typeof raw === 'object' ? raw : {}
  return {
    storyId: normalizeStoryId(value.storyId || value.requirementId || ''),
    title: compactText(value.title || value.requirementTitle || '', 300),
    prdUrl: compactText(value.prdUrl || value.url || '', 1000),
    techDocUrl: compactText(value.techDocUrl || '', 1000),
    notes: compactText(value.notes || '', 4000)
  }
}

async function createOrReuseTestLifecycleContext({ lifecycleId = '', requirementContext = {}, environment = 'sit', repositories = [], source = {}, stages = {}, authorization = {}, preloadedContext } = {}) {
  const requested = preloadedContext === undefined
    ? await readTestLifecycleContext(lifecycleId)
    : preloadedContext
  const normalizedRequirement = lifecycleRequirementContext(requirementContext)
  const existing = requested && lifecycleIdentityMatches(requested, {
    requirement: normalizedRequirement,
    repositories
  }) ? requested : null
  const requirementPatch = existing
    ? Object.fromEntries(Object.entries(normalizedRequirement).filter(([, value]) => Boolean(value)))
    : normalizedRequirement
  const context = existing
    ? mergeTestLifecycleContext(existing, {
        requirement: requirementPatch,
        environment,
        repositories: repositories.length ? repositories : existing.repositories,
        source: { ...(existing.source || {}), ...source },
        authorization: { ...(existing.authorization || {}), ...authorization },
        stages
      })
    : createTestLifecycleContext({
        requirement: normalizedRequirement,
        environment,
        repositories,
        source,
        authorization,
        stages
      })
  await persistTestLifecycleContext(context)
  return context
}

function testDataSourceFiles(reuse, rag) {
  return [...new Set([
    ...(Array.isArray(reuse?.sourceFiles) ? reuse.sourceFiles : []),
    ...(Array.isArray(reuse?.meta?.sourceFiles) ? reuse.meta.sourceFiles : []),
    reuse?.sourceFile,
    reuse?.meta?.sourceFile,
    ...(Array.isArray(rag?.hits) ? rag.hits.map((item) => item?.chunk?.file) : [])
  ].map((item) => String(item || '').trim()).filter(Boolean))]
}

function buildTestDataKnowledgeEvidence(task, query, rag) {
  const sourceFiles = testDataSourceFiles(null, rag)
  const localEvidence = sourceFiles.slice(0, 20).map((file) => ({
    ref: path.join(TEST_DATA_LOCAL_KB_DIR, file),
    summary: '本地 Obsidian 知识库 RAG 命中来源'
  }))
  const queries = [
    {
      source: 'gbrain_local',
      query,
      status: 'unavailable',
      evidence: [],
      version: null,
      updated_at: null,
      confidence: 0,
      usable_for: []
    },
    {
      source: 'local_structured_kb',
      query,
      status: existsSync(TEST_DATA_LOCAL_KB_DIR) ? (rag?.found ? 'ok' : 'empty') : 'unavailable',
      evidence: localEvidence,
      version: null,
      updated_at: new Date().toISOString(),
      confidence: rag?.found ? Math.max(0, Math.min(1, Number(rag?.hits?.[0]?.score || 0))) : 0,
      usable_for: ['entry', 'precondition', 'verification', 'rollback']
    },
    {
      source: 'company_brain(remote_mcp)',
      query,
      status: 'unavailable',
      evidence: [],
      version: null,
      updated_at: null,
      confidence: 0,
      usable_for: []
    },
    {
      source: 'current_code',
      query,
      status: 'unavailable',
      evidence: [],
      version: null,
      updated_at: null,
      confidence: 0,
      usable_for: []
    }
  ]
  return {
    task_id: task.id,
    queries,
    conflicts: [],
    resolution: rag?.found ? 'complementary' : 'unresolved',
    gaps: [
      ...(!rag?.found ? ['本地 Obsidian 知识库未命中可复用造数经验'] : []),
      '当前任务按用户要求仅使用本地知识库，未查询公司脑或当前代码'
    ]
  }
}

function testDataRepositoryContext(repositories) {
  const seen = new Set()
  return (Array.isArray(repositories) ? repositories : []).slice(0, 120).flatMap((repo) => {
    const app = compactText(repo?.app || '', 160)
    const repoPath = String(repo?.path || resolveAppDir(app) || '').trim()
    const key = repoPath ? `path:${path.resolve(repoPath)}` : `app:${app}`
    if (!app || seen.has(key)) return []
    seen.add(key)
    return [{
      app,
      path: repoPath && existsSync(repoPath) ? repoPath : '',
      revision: null,
      workBranch: compactText(repo?.workBranch || repo?.backendBranch || repo?.frontendBranch || '', 300),
      backendBranch: compactText(repo?.backendBranch || '', 300),
      frontendBranch: compactText(repo?.frontendBranch || '', 300),
      layer: compactText(repo?.layer || '', 40)
    }]
  })
}

async function testDataRepositoryFacts(repositories) {
  const uniqueRepositories = []
  const repositoryIndexes = new Map()
  for (const repo of repositories.slice(0, 120)) {
    const repoPath = String(repo.path || '').trim()
    const key = repoPath
      ? `path:${path.resolve(repoPath)}`
      : `logical:${compactText(repo.app || '', 160)}:${compactText(repo.workBranch || repo.backendBranch || repo.frontendBranch || '', 300)}:${compactText(repo.layer || '', 40)}`
    const existingIndex = repositoryIndexes.get(key)
    if (existingIndex === undefined) {
      repositoryIndexes.set(key, uniqueRepositories.length)
      uniqueRepositories.push(repo)
      continue
    }
    const current = uniqueRepositories[existingIndex]
    uniqueRepositories[existingIndex] = {
      ...current,
      ...Object.fromEntries(Object.entries(repo).filter(([, value]) => value !== undefined && value !== null && value !== '')),
      backendBranch: current.backendBranch || repo.backendBranch,
      frontendBranch: current.frontendBranch || repo.frontendBranch
    }
  }

  return mapWithConcurrency(uniqueRepositories, TEST_DATA_REPOSITORY_GIT_CONCURRENCY, async (repo) => {
    const explicitPath = String(repo.path || '').trim()
    const resolvedPath = explicitPath || resolveAppDir(repo.app)
    const repoPath = resolvedPath && existsSync(resolvedPath) ? resolvedPath : ''
    let revision = null
    if (repoPath) {
      try {
        const { stdout } = await execFileAsync('git', ['-C', repoPath, 'rev-parse', 'HEAD'], {
          timeout: 3000,
          maxBuffer: 128 * 1024
        })
        revision = stdout.trim() || null
      } catch {
        revision = null
      }
    }
    return {
      app: compactText(repo.app || '', 160),
      path: repoPath,
      revision,
      workBranch: compactText(repo.workBranch || repo.backendBranch || repo.frontendBranch || '', 300),
      backendBranch: compactText(repo.backendBranch || '', 300),
      frontendBranch: compactText(repo.frontendBranch || '', 300),
      layer: compactText(repo.layer || '', 40)
    }
  })
}

function buildTestDataPlannerPrompt(task, contextPath) {
  const paths = testDataArtifactPaths(task.runDir)
  return [
    '你是测试造数计划代理。本次只规划并 dry-run，禁止调用会产生副作用的 HTTP、Dubbo、MQ、Job、Consumer、内部接口或数据库写入。',
    '',
    `必须先完整读取 Skill：${path.join(TEST_DATA_BUILDER_DIR, 'SKILL.md')}`,
    `随后只读取聚合上下文：${contextPath}`,
    '',
    '工作要求：',
    `1. 只使用 ${contextPath} 中已嵌入的本地 Obsidian 知识库命中正文，知识库根目录为 ${TEST_DATA_LOCAL_KB_DIR}。`,
    '2. 禁止查询 GBrain、公司脑、网络或当前项目代码；禁止执行 find，rg 只能用于当前运行目录的三个 JSON 产物，不得扫描用户目录或仓库。',
    '3. 复用本地知识中的已验证入口、消息模板、环境规则和验证步骤；用户目标中明确给出的 ID 应替换对应模板变量。',
    '4. 按依赖图拆分数据节点，入口优先级为 HTTP/Dubbo/MQ/Job/Consumer/internal，DB 只能作为单节点 fallback。',
    '5. 本地知识未给出的 URL、方法、参数、MQ body、表字段或回滚键不得猜测；写入 gaps/unknowns，并让计划停留在可解释的阻塞节点。',
    `5. task_id 必须是 ${task.id}，data_prefix 必须是 ${task.dataPrefix}，environment 必须是 ${task.environment.toUpperCase()}。`,
    '6. 每个节点都必须含 depends_on、entry_points、preconditions、payload、retry、fallback、assertions、rollback、status。rollback 只能是 SQL/命令字符串数组，不可回滚的原因写入 cleanup_limitations。',
    '7. assertions 必须在执行前定义；DB fallback 每条操作必须具备 task_id/data_prefix/generated_ids 范围键。',
    '',
    '只允许在当前运行目录生成或更新以下 JSON 文件，不要修改其他文件：',
    `- ${paths.plan}：符合 data_plan_contract.md，并将已有 ${paths.knowledge} 的完整对象嵌入顶层 knowledge 字段`,
    '',
    '完成前自行解析 data_plan.json，确认无注释、无 Markdown 代码围栏、无未解析占位符。最后只简短报告已生成文件和仍有的事实缺口。'
  ].join('\n')
}

async function writeMockTestDataPlan(task, context, knowledge, codeFacts) {
  const paths = testDataArtifactPaths(task.runDir)
  const plan = {
    task_id: task.id,
    environment: task.environment.toUpperCase(),
    goal: context.goal,
    data_prefix: task.dataPrefix,
    knowledge,
    nodes: [{
      id: 'prepare_mock_test_data',
      depends_on: [],
      entry_points: [{
        kind: 'internal',
        name: 'integration verification command',
        command: ['/usr/bin/printf', 'mock test data prepared'],
        confidence: 1
      }],
      preconditions: [],
      payload: { task_id: task.id, data_prefix: task.dataPrefix },
      retry: { max_attempts: 1, retryable_errors: [] },
      fallback: { enabled: false, db_operations: [] },
      assertions: [{ actual_path: 'kind', expected: 'internal' }],
      rollback: [],
      status: 'pending'
    }]
  }
  await Promise.all([
    writeJsonSafe(paths.knowledge, knowledge),
    writeJsonSafe(paths.codeFacts, codeFacts),
    writeJsonSafe(paths.plan, plan)
  ])
}

async function runTestDataBuilder(task, execute = false) {
  if (execute && task.environment !== 'sit') {
    throw new Error(`${String(task.environment).toUpperCase()} 环境只允许只读分析，禁止执行造数写入`)
  }
  const paths = testDataArtifactPaths(task.runDir)
  const guardedPlan = enforceTestDataMqEndpoint(
    normalizeTestDataRollback(await readJsonSafe(paths.plan))
  )
  if (!guardedPlan?.nodes?.length) throw new Error('测试造数计划不存在或没有可执行节点')
  await writeJsonSafe(paths.plan, guardedPlan)
  let processError = ''
  try {
    await execFileAsync(
      TEST_DATA_PYTHON,
      [TEST_DATA_BUILDER_SCRIPT, '--plan', paths.plan, '--output-dir', task.runDir, ...(execute ? ['--execute'] : [])],
      {
        cwd: task.runDir,
        timeout: Number(process.env.TEST_DATA_BUILDER_TIMEOUT_MS || 15 * 60 * 1000),
        maxBuffer: 16 * 1024 * 1024,
        env: {
          ...process.env,
          PATH: `${path.dirname(TEST_DATA_PYTHON)}:${process.env.PATH || ''}`
        }
      }
    )
  } catch (error) {
    processError = compactText(error instanceof Error ? error.message : String(error), 1200)
  }
  const rawSummary = await readJsonSafe(paths.executionSummary)
  const rawVerification = await readJsonSafe(paths.verification)
  if (!rawSummary || !rawVerification) {
    throw new Error(processError || 'le-test-data-builder 未生成 execution_summary.json 或 verification.json')
  }
  await Promise.all([
    writeJsonSafe(paths.executionSummary, redactTestDataValue(rawSummary)),
    writeJsonSafe(paths.verification, redactTestDataValue(rawVerification))
  ])
  return {
    execution: summarizeTestDataExecution(rawSummary),
    verification: summarizeTestDataVerification(rawVerification),
    processError
  }
}

async function runTestDataPlanningTask(task, config) {
  try {
    await updateTestDataTask(task, {
      stage: 'collecting_context',
      message: `正在检索本地知识库 ${TEST_DATA_LOCAL_KB_DIR}…`
    })
    const userQuestion = await buildAnalyzeQuestionWithAttachments(config.goal, config.attachments)
    const knowledgeQuery = compactText([
      userQuestion,
      config.collaborationContext?.stableTestData
    ].filter(Boolean).join('\n'), 6000)
    const ragPromise = TEST_DATA_PLANNER_MOCK
      ? Promise.resolve({
          found: true,
          hits: [{
            chunk: { file: '集成验证/测试造数.md', title: '测试造数', section: '已验证模板' },
            score: 1,
            reason: 'integration local knowledge hit'
          }],
          analysis: 'integration local RAG context',
          meta: { elapsedMs: 0, mode: 'knowledge-base-rag' }
        })
      : testDataKnowledgeBase.searchRag(knowledgeQuery, {
          app: '',
          limit: TEST_DATA_LOCAL_RAG_LIMIT,
          threshold: 0.3
        }).catch((error) => ({
          found: false,
          hits: [],
          meta: { elapsedMs: 0, mode: 'knowledge-base-rag' },
          error: compactText(error instanceof Error ? error.message : String(error), 500)
        }))
    const [rag, lifecycle] = await Promise.all([
      ragPromise,
      readTestLifecycleContext(task.lifecycleId)
    ])
    const effectiveBranchContexts = config.branchAppContexts
    const repositories = testDataRepositoryContext(effectiveBranchContexts)
    const cases = Array.isArray(lifecycle?.cases) ? lifecycle.cases : []
    const dataRecipes = cases
      .filter((item) => item?.dataRecipe && typeof item.dataRecipe === 'object' && Object.keys(item.dataRecipe).length)
      .map((item) => ({ caseId: item.caseId, title: item.title, dataRecipe: item.dataRecipe }))
      .slice(0, 200)
    const sourceFiles = testDataSourceFiles(null, rag)
    const knowledge = buildTestDataKnowledgeEvidence(task, knowledgeQuery, rag)
    const codeFacts = {
      repositories: repositories.map((repo) => ({ path: repo.path, revision: repo.revision })),
      entry_points: [],
      preconditions: [],
      state_transitions: [],
      database_facts: [],
      verification_queries: [],
      unknowns: ['用户指定本地知识库模式，本次未扫描当前分支代码']
    }
    const context = {
      schemaVersion: 1,
      taskId: task.id,
      dataPrefix: task.dataPrefix,
      environment: task.environment.toUpperCase(),
      goal: userQuestion,
      requirement: lifecycle?.requirement || config.requirementContext,
      lifecycle: {
        lifecycleId: lifecycle?.lifecycleId || task.lifecycleId,
        stages: lifecycle?.stages || {},
        cases: cases.slice(0, 200),
        oracles: Array.isArray(lifecycle?.oracles) ? lifecycle.oracles.slice(0, 200) : [],
        dataRecipes,
        artifacts: lifecycle?.artifacts || {}
      },
      repositories,
      collaborationContext: config.collaborationContext || {},
      previousContext: {
        analysis: compactText(config.previousContext?.analysis || '', 16000),
        conversation: Array.isArray(config.previousContext?.conversation)
          ? config.previousContext.conversation.slice(-20).map((item) => ({
              role: item?.role === 'assistant' ? 'assistant' : 'user',
              content: compactText(item?.content || '', 3000)
            }))
          : []
      },
      knowledgeRetrieval: {
        mode: 'local-obsidian-only',
        root: TEST_DATA_LOCAL_KB_DIR,
        rag: {
          found: rag?.found === true,
          elapsedMs: Number(rag?.meta?.elapsedMs || 0),
          analysis: compactText(rag?.analysis || '', 30000),
          hits: Array.isArray(rag?.hits) ? rag.hits.slice(0, TEST_DATA_LOCAL_RAG_LIMIT).map((item) => ({
            file: item?.chunk?.file || '',
            title: item?.chunk?.title || item?.chunk?.section || '',
            score: Number(item?.score || 0),
            reason: compactText(item?.reason || '', 300)
          })) : []
        }
      },
      safety: {
        phase: 'dry-run',
        writesAllowed: false,
        executionRequiresExplicitConfirmation: true,
        nonSitWritesForbidden: true
      }
    }
    const paths = testDataArtifactPaths(task.runDir)
    await Promise.all([
      writeJsonSafe(paths.context, context),
      writeJsonSafe(paths.knowledge, knowledge),
      writeJsonSafe(paths.codeFacts, codeFacts)
    ])
    if (lifecycle) await persistTestLifecycleContext(lifecycle, [paths.lifecycle])

    await updateTestDataTask(task, {
      stage: 'planning',
      message: `本地知识库已命中 ${sourceFiles.length} 个文件 / ${Array.isArray(rag?.hits) ? rag.hits.length : 0} 个片段，正在直接生成造数计划…`,
      contextSnapshot: {
        storyId: lifecycle?.requirement?.storyId || config.requirementContext?.storyId || '',
        requirementTitle: lifecycle?.requirement?.title || config.requirementContext?.title || '',
        repositoryCount: repositories.length,
        repositories: repositories.map((repo) => ({
          app: repo.app,
          workBranch: repo.workBranch,
          backendBranch: repo.backendBranch,
          frontendBranch: repo.frontendBranch
        })),
        caseCount: cases.length,
        dataRecipeCount: dataRecipes.length,
        stableTestData: compactText(config.collaborationContext?.stableTestData || '', 1000),
        previousConversationCount: context.previousContext.conversation.length
      },
      knowledge: {
        mode: 'local-obsidian-only',
        root: TEST_DATA_LOCAL_KB_DIR,
        retrievalElapsedMs: Number(rag?.meta?.elapsedMs || 0),
        reuseFound: rag?.found === true,
        ragHitCount: Array.isArray(rag?.hits) ? rag.hits.length : 0,
        sourceCount: sourceFiles.length,
        sourceFiles: sourceFiles.slice(0, 20),
        sources: knowledge.queries
          .filter((item) => item.source === 'local_structured_kb')
          .map((item) => ({ source: item.source, status: item.status, confidence: item.confidence }))
      }
    })

    let plannerMode = 'agent'
    if (TEST_DATA_PLANNER_MOCK) {
      await writeMockTestDataPlan(task, context, knowledge, codeFacts)
      plannerMode = 'mock'
    } else {
      const localPlan = buildLocalKnowledgeTestDataPlan(task, context, knowledge, rag, {
        kbDir: TEST_DATA_LOCAL_KB_DIR
      })
      if (localPlan) {
        await writeJsonSafe(paths.plan, localPlan)
        plannerMode = 'local-knowledge-recipe'
      } else {
        await runCodexExec({
          prompt: buildTestDataPlannerPrompt(task, paths.context),
          cwd: task.runDir,
          modelId: config.modelId,
          timeoutMs: TEST_DATA_PLANNER_TIMEOUT_MS,
          reasoningEffort: process.env.TEST_DATA_PLANNER_REASONING_EFFORT || 'low',
          ephemeral: true
        })
      }
    }

    const plan = enforceTestDataMqEndpoint(
      normalizeTestDataRollback(await readJsonSafe(paths.plan))
    )
    if (!plan || !Array.isArray(plan.nodes) || !plan.nodes.length) {
      throw new Error('规划代理未生成有效 data_plan.json，或计划没有任何数据节点')
    }
    plan.task_id = task.id
    plan.data_prefix = task.dataPrefix
    plan.environment = task.environment.toUpperCase()
    plan.goal = compactText(plan.goal || userQuestion, 4000)
    plan.knowledge = await readJsonSafe(paths.knowledge, knowledge)
    await writeJsonSafe(paths.plan, plan)
    await updateTestDataTask(task, {
      stage: 'dry_run',
      message: '造数计划已生成，正在调用 le-test-data-builder 做无副作用校验…',
      planSummary: { ...summarizeTestDataPlan(plan), plannerMode },
      knowledge: { ...task.knowledge, plannerMode }
    })
    const result = await runTestDataBuilder(task, false)
    const sit = task.environment === 'sit'
    await updateTestDataTask(task, {
      status: sit ? 'awaiting_confirmation' : 'complete',
      stage: sit ? 'awaiting_confirmation' : 'dry_run_complete',
      finishedAt: sit ? 0 : Date.now(),
      message: sit
        ? 'dry-run 已通过；确认计划与范围后可在 SIT 执行造数。'
        : `${task.environment.toUpperCase()} 仅允许只读分析，dry-run 已完成，正式写入已禁用。`,
      execution: result.execution,
      verification: result.verification,
      error: result.processError && result.execution.status === 'blocked' ? result.processError : ''
    })
    await updateTestLifecycleContext(task.lifecycleId, {
      repositories: effectiveBranchContexts,
      stages: { data: sit ? 'running' : 'skipped' },
      artifacts: {
        testDataRunDir: task.runDir,
        testDataTaskId: task.id,
        testDataPlan: paths.plan,
        testDataKnowledge: paths.knowledge,
        testDataDryRun: paths.dryRun,
        testDataRollback: paths.rollback
      }
    }, [paths.lifecycle])
  } catch (error) {
    const message = compactText(error instanceof Error ? error.message : String(error), 1600)
    await updateTestDataTask(task, {
      status: 'error',
      stage: 'error',
      finishedAt: Date.now(),
      message,
      error: message
    })
    await updateTestLifecycleContext(task.lifecycleId, {
      stages: { data: 'blocked' },
      openQuestions: [message],
      artifacts: { testDataRunDir: task.runDir, testDataTaskId: task.id }
    }, [testDataArtifactPaths(task.runDir).lifecycle]).catch(() => null)
  }
}

async function runConfirmedTestDataTask(task) {
  const paths = testDataArtifactPaths(task.runDir)
  try {
    const result = await runTestDataBuilder(task, true)
    const executionStatus = result.execution.status
    const complete = executionStatus === 'success' && result.verification.status === 'passed'
    const blockerDetails = (result.execution.nodes || [])
      .map((node) => compactText(node.error || '', 500))
      .filter(Boolean)
      .join('；')
    await updateTestDataTask(task, {
      status: complete ? 'complete' : 'blocked',
      stage: complete ? 'complete' : 'blocked',
      finishedAt: Date.now(),
      message: complete
        ? 'SIT 测试数据已构造并通过验证。'
        : `造数执行结果为 ${executionStatus || 'blocked'}，已保留成功节点、证据和回滚产物。`,
      execution: result.execution,
      verification: result.verification,
      error: complete ? '' : (blockerDetails || result.processError || '部分数据节点未完成，请查看阻塞节点和验证产物。')
    })
    await updateTestLifecycleContext(task.lifecycleId, {
      stages: { data: complete ? 'complete' : 'blocked', evidence: complete ? 'complete' : 'running' },
      artifacts: {
        testDataRunDir: task.runDir,
        testDataTaskId: task.id,
        testDataExecutionSummary: paths.executionSummary,
        testDataVerification: paths.verification,
        testDataRollback: paths.rollback
      },
      ...(complete ? {} : { openQuestions: [task.error || '测试造数存在未完成节点'] })
    }, [paths.lifecycle])
  } catch (error) {
    const message = compactText(error instanceof Error ? error.message : String(error), 1600)
    await updateTestDataTask(task, {
      status: 'error',
      stage: 'error',
      finishedAt: Date.now(),
      message,
      error: message
    })
    await updateTestLifecycleContext(task.lifecycleId, {
      stages: { data: 'blocked' },
      openQuestions: [message]
    }, [paths.lifecycle]).catch(() => null)
  }
}

function lifecycleOracleBasis(requirement = {}, fallbackRef = '') {
  if (requirement.prdUrl) return { sourceType: 'prd', sourceRef: requirement.prdUrl, confidence: 'confirmed' }
  if (requirement.techDocUrl) return { sourceType: 'tech_doc', sourceRef: requirement.techDocUrl, confidence: 'confirmed' }
  if (requirement.storyId) return { sourceType: 'prd', sourceRef: `feishu-story:${requirement.storyId}`, confidence: 'confirmed' }
  return { sourceType: 'testcase', sourceRef: fallbackRef || 'generated-testcase', confidence: 'unconfirmed' }
}

function lifecycleContractsFromCases(rawCases, requirement = {}, fallbackRef = '') {
  const basis = lifecycleOracleBasis(requirement, fallbackRef)
  const oracles = []
  const cases = (Array.isArray(rawCases) ? rawCases : []).map((item, index) => {
    const caseId = compactText(item.caseId || item.case_id || item.id || `TC_${String(index + 1).padStart(3, '0')}`, 160)
    const expected = Array.isArray(item.expected)
      ? item.expected
      : serviceTestFieldItems(item.expected || serviceTestMarkdownField(item.markdown, ['预期结果', '期望结果']))
    const oracleId = `ORACLE_${caseId.replace(/[^A-Za-z0-9_.-]/g, '_')}`
    oracles.push({
      oracleId,
      statement: expected.length ? expected.join('；') : `验证 ${compactText(item.title || caseId, 500)} 的明确预期`,
      ...basis
    })
    return {
      caseId,
      title: compactText(String(item.title || caseId).replace(new RegExp(`^${caseId}\\s*[-:：]?\\s*`, 'i'), ''), 1000) || caseId,
      priority: item.priority || 'P2',
      layer: item.layer || item.coverage_layer || 'server',
      preconditions: item.preconditions || serviceTestFieldItems(serviceTestMarkdownField(item.markdown, ['前置条件'])),
      actions: item.actions || item.steps || serviceTestFieldItems(serviceTestMarkdownField(item.markdown, ['操作步骤', '测试步骤', '步骤'])),
      expected,
      oracleRefs: [oracleId],
      dataRecipe: item.dataRecipe || item.data_recipe || {
        requirements: item.data_requirements || []
      },
      observability: item.observability || {},
      result: item.result || item.status || 'not_run'
    }
  })
  return {
    cases: normalizeTestCases(cases),
    oracles: normalizeTestOracles(oracles)
  }
}

async function lifecycleContractsFromGeneratedFiles(generatedFiles, requirement = {}) {
  const files = Array.isArray(generatedFiles) ? generatedFiles : []
  const markdownPath = files.find((file) => /\.md$/i.test(file) && !isGeneratedMindmapMarkdownName(file))
  const htmlPath = files.find((file) => /\.html$/i.test(file))
  const [content, htmlContent] = await Promise.all([
    markdownPath ? readFile(markdownPath, 'utf8').catch(() => '') : '',
    htmlPath ? readFile(htmlPath, 'utf8').catch(() => '') : ''
  ])
  const parsed = extractExecutableTestcases({ content, htmlContent })
  return lifecycleContractsFromCases(parsed, requirement, markdownPath || htmlPath || 'generated-testcase')
}

function mergeLifecycleExecutionResults(cases, results) {
  const byId = new Map((Array.isArray(results) ? results : []).map((item) => [
    compactText(item.caseId || item.case_id || item.id, 160),
    item
  ]))
  return normalizeTestCases((Array.isArray(cases) ? cases : []).map((testCase) => {
    const result = byId.get(testCase.caseId)
    return result ? { ...testCase, result: result.result || result.status || testCase.result } : testCase
  }))
}

function mergeLifecycleContracts(current, incoming, key) {
  const byId = new Map()
  for (const item of [...(Array.isArray(current) ? current : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    const id = compactText(item?.[key], 200)
    if (!id) continue
    byId.set(id, { ...(byId.get(id) || {}), ...item })
  }
  return [...byId.values()]
}

function manualTestSessionPath(executionId) {
  const safeId = String(executionId || '').replace(/[^A-Za-z0-9_.-]/g, '_')
  return safeId ? path.join(MANUAL_TEST_SESSION_ROOT, safeId, 'manual_test_session.json') : ''
}

async function updateManualTestSession(executionId, patch = {}) {
  const sessionPath = manualTestSessionPath(executionId)
  const current = sessionPath ? await readJsonSafe(sessionPath) : null
  if (!current) return null
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() }
  await writeJsonSafe(sessionPath, next)
  return next
}

function safeTestcaseExecuteTask(task) {
  return {
    id: task.id,
    status: task.status,
    stage: task.stage,
    message: task.message,
    testcaseCount: task.testcaseCount || 0,
    batchCount: task.batchCount || 0,
    batchSize: task.batchSize || 0,
    completedBatches: task.completedBatches || 0,
    completedCases: task.completedCases || 0,
    smokeCaseCount: task.smokeCaseCount || 0,
    currentCaseId: task.currentCaseId || '',
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    finishedAt: task.finishedAt || 0,
    error: task.error || '',
    result: task.result || null,
    engine: task.engine || 'legacy',
    mode: task.mode || 'full',
    environment: task.environment || 'sit',
    runDir: task.runDir || '',
    pendingAction: task.pendingAction || null,
    agentMessage: task.agentMessage || '',
    artifacts: task.artifacts || null,
    lifecycleId: task.lifecycleId || '',
    lifecyclePath: task.lifecyclePath || '',
    provider: task.provider,
    modelId: task.modelId
  }
}

async function persistTestcaseExecuteTaskMeta(task) {
  if (!task?.id || task.engine !== 'service-agent') return
  try {
    await writeJsonSafe(serviceTestTaskMetaPath(task.id), safeTestcaseExecuteTask(task))
  } catch (error) {
    console.warn('[agent-analysis-ui] service test task persistence:', error instanceof Error ? error.message : error)
  }
}

async function restoreTestcaseExecuteTask(id) {
  const meta = await readJsonSafe(serviceTestTaskMetaPath(id))
  if (!meta?.id) return null
  if (meta.status === 'running') {
    meta.status = 'blocked'
    meta.stage = 'awaiting_confirmation'
    meta.message = '服务曾在任务执行中重启。产物已保留，可点击“继续只读执行”恢复。'
    meta.pendingAction = meta.pendingAction || {
      type: 'resume_after_restart',
      title: '恢复中断任务',
      summary: '从现有 run_state.json 和任务产物继续，不重复已完成步骤。',
      risk: 'low',
      requiresConfirmation: false
    }
    meta.updatedAt = Date.now()
    await writeJsonSafe(serviceTestTaskMetaPath(id), meta)
  }
  testcaseExecuteTasks.set(id, meta)
  return meta
}

function serviceTestChildEnv() {
  const db = mysqlEnvConfig()
  const env = {
    PATH: `${path.dirname(SERVICE_TEST_PYTHON)}:${process.env.PATH || ''}`,
    DUBBO_AUTH_FILE: SERVICE_TEST_DUBBO_AUTH_FILE,
    BUG_CATCHER_REPOS_ROOT: WORKSPACE_ROOT,
    BUG_CATCHER_ALIYUN_LOG_QUERY_SCRIPT: path.join(SERVICE_TEST_SKILLS_DIR, 'aliyun-log-query', 'scripts', 'query_sls.py')
  }
  const mappings = {
    DB_HOST: db.host,
    DB_PORT: db.port,
    DB_USER: db.user,
    DB_PASSWORD: db.password,
    DB_NAME: db.database
  }
  for (const [key, value] of Object.entries(mappings)) {
    if (value !== undefined && value !== null && String(value) !== '') env[key] = String(value)
  }
  return env
}

const SERVICE_TEST_PREFLIGHT_CACHE_MS = Math.min(
  30 * 60 * 1000,
  Math.max(30_000, Number(process.env.SERVICE_TEST_PREFLIGHT_CACHE_MS || 5 * 60 * 1000))
)
let serviceTestPreflightCache = null
let serviceTestPreflightPromise = null

async function serviceTestPreflight(force = false) {
  if (!force && serviceTestPreflightCache && Date.now() - serviceTestPreflightCache.checkedAt < SERVICE_TEST_PREFLIGHT_CACHE_MS) {
    return serviceTestPreflightCache
  }
  if (serviceTestPreflightPromise) return serviceTestPreflightPromise

  const missingSkills = SERVICE_TEST_SKILL_NAMES.filter((name) => !existsSync(path.join(SERVICE_TEST_SKILLS_DIR, name, 'SKILL.md')))
  const versionPath = path.join(SERVICE_TEST_AGENT_DIR, 'VERSION')
  const installedAgentVersion = existsSync(versionPath) ? readFileSync(versionPath, 'utf8').trim() : ''
  const agentVersionReady = installedAgentVersion === SERVICE_TEST_AGENT_REQUIRED_VERSION
  const skillsCheck = {
    key: 'skills',
    label: '服务端测试 Skills',
    ready: missingSkills.length === 0 && agentVersionReady,
    detail: missingSkills.length
      ? `缺少：${missingSkills.join('、')}`
      : agentVersionReady
        ? `已安装 ${SERVICE_TEST_SKILL_NAMES.length} 个；主入口 v${installedAgentVersion}`
        : `主入口版本不匹配：已安装 ${installedAgentVersion || '未知'}，要求 v${SERVICE_TEST_AGENT_REQUIRED_VERSION}`,
    required: true
  }
  const lifecycleSkills = testLifecycleSkillReadiness()
  const lifecycleSkillsReady = Object.values(lifecycleSkills).every((item) => item.ready)
  const lifecycleSkillsCheck = {
    key: 'testLifecycleSkills',
    label: '测试生命周期 Skills',
    ready: lifecycleSkillsReady,
    detail: lifecycleSkillsReady
      ? `le-test-lifecycle-agent v${lifecycleSkills.lifecycle.installedVersion}；le-manual-test-copilot v${lifecycleSkills.manualCopilot.installedVersion}`
      : Object.values(lifecycleSkills)
          .filter((item) => !item.ready)
          .map((item) => `${item.name} ${item.installedVersion ? `v${item.installedVersion}` : '未安装'}（要求 v${item.requiredVersion}）`)
          .join('；'),
    required: true
  }

  serviceTestPreflightPromise = (async () => {
    const [pythonCheck, codexState, mysqlCheck, networkWatchCheck, feishuState, meegleState] = await Promise.all([
      (async () => {
        try {
          const { stdout } = await execFileAsync(
            SERVICE_TEST_PYTHON,
            ['-c', 'import requests, pymysql, aliyun.log; print("ok")'],
            { timeout: 10_000, env: { ...process.env, ...serviceTestChildEnv() } }
          )
          return { key: 'python', label: '隔离 Python 运行时', ready: stdout.trim() === 'ok', detail: SERVICE_TEST_PYTHON, required: true }
        } catch (error) {
          return { key: 'python', label: '隔离 Python 运行时', ready: false, detail: error instanceof Error ? error.message : String(error), required: true }
        }
      })(),
      (async () => {
        let browserReady = /^(1|true|yes)$/i.test(String(process.env.SERVICE_TEST_BROWSER_PLUGIN_AVAILABLE || '0'))
        let browserDetail = browserReady ? '已通过环境配置显式启用' : ''
        try {
          const [{ stdout, stderr }, features] = await Promise.all([
            execFileAsync(resolveCodexBin(), ['--version'], { timeout: 10_000 }),
            execFileAsync(resolveCodexBin(), ['features', 'list'], { timeout: 10_000 })
          ])
          const featureText = String(features.stdout || features.stderr || '')
          if (/^browser_use\s+\S+\s+true$/m.test(featureText) && /^in_app_browser\s+\S+\s+true$/m.test(featureText)) {
            browserReady = true
            browserDetail = 'Codex 内置 browser_use / in_app_browser 已启用'
          }
          return {
            check: { key: 'codex', label: 'Codex 总控执行器', ready: true, detail: String(stdout || stderr).trim() || resolveCodexBin(), required: true },
            browserReady,
            browserDetail
          }
        } catch (error) {
          return {
            check: { key: 'codex', label: 'Codex 总控执行器', ready: false, detail: error instanceof Error ? error.message : String(error), required: true },
            browserReady,
            browserDetail
          }
        }
      })(),
      (async () => {
        const db = mysqlEnvConfig()
        const state = await mysqlStatus(db)
        return {
          key: 'mysql',
          label: 'MySQL 测试数据通道',
          ready: state.connected === true,
          detail: state.connected ? `${db.host}:${db.port}（默认只读，写入仍需确认）` : state.message || '连接失败',
          required: false
        }
      })(),
      (async () => {
        try {
          const response = await fetch(`${NETWORK_WATCH_API_BASE}/api/health`, { signal: AbortSignal.timeout(2500) })
          return { key: 'networkWatch', label: '实时证据服务', ready: response.ok, detail: response.ok ? NETWORK_WATCH_API_BASE : `HTTP ${response.status}`, required: false }
        } catch {
          return { key: 'networkWatch', label: '实时证据服务', ready: false, detail: `${NETWORK_WATCH_API_BASE} 未启动；不影响纯同步接口用例`, required: false }
        }
      })(),
      (async () => {
        const config = resolveFeishuProjectMcpConfig()
        if (!config.configured) return { ready: false, detail: '未配置 Feishu Project MCP' }
        try {
          const probeConfig = { ...config, timeoutMs: 8_000 }
          await createFeishuMcpSession(probeConfig)
          const toolsResult = await callFeishuProjectMcp(probeConfig, 'tools/list', {})
          const availableTools = extractMcpToolList(toolsResult)
          return {
            ready: availableTools.length > 0,
            detail: availableTools.length
              ? `已连接，可用工具 ${availableTools.length} 个；需求读取和匹配优先走 MCP`
              : '已连接，但未返回可用工具'
          }
        } catch (error) {
          return { ready: false, detail: compactText(error instanceof Error ? error.message : String(error), 360) }
        }
      })(),
      (async () => {
        let ready = false
        try {
          const { stdout, stderr } = await execFileAsync('meegle', ['auth', 'status', '--format', 'json'], {
            timeout: 10_000,
            env: meegleEnvWithMcpToken()
          })
          const output = String(stdout || stderr)
          ready = !/(?:authenticated|logged_in)\s*["']?\s*:\s*false/i.test(output) && /true|authenticated/i.test(output)
        } catch {
          /* optional fallback */
        }
        return { ready }
      })()
    ])

    const feishuCheck = { key: 'feishuProjectMcp', label: '飞书项目 MCP', ready: feishuState.ready, detail: feishuState.detail, required: false }
    const meegleDetail = meegleState.ready
      ? '已登录，可作为 MCP 备用通道'
      : feishuState.ready
        ? 'MCP 已可用；Meegle 仅作为备用写入通道'
        : '未登录；作为 MCP 不可用时的备用通道'
    const browserCheck = {
      key: 'browserPlugin',
      label: 'Codex 浏览器能力',
      ready: codexState.browserReady,
      detail: codexState.browserReady ? `${codexState.browserDetail}；提测时再校验飞书登录页` : '当前后台 Codex 未启用内置浏览器能力',
      required: false
    }
    const submissionReady = SERVICE_TEST_SUBMISSION_ENABLED && (feishuState.ready || meegleState.ready) && codexState.browserReady
    const checks = [
      skillsCheck,
      lifecycleSkillsCheck,
      pythonCheck,
      codexState.check,
      mysqlCheck,
      networkWatchCheck,
      feishuCheck,
      ...(!feishuState.ready ? [{ key: 'meegle', label: 'Meegle 备用通道', ready: meegleState.ready, detail: meegleDetail, required: false }] : []),
      browserCheck,
      { key: 'faultInjection', label: 'JMock / 故障注入', ready: false, detail: '当前环境未接入；相关用例会明确阻塞', required: false },
      {
        key: 'submission',
        label: '自动提测',
        ready: submissionReady,
        detail: SERVICE_TEST_SUBMISSION_ENABLED ? '需求匹配后实时校验当前节点、审批配置和浏览器登录态' : '默认硬关闭（SERVICE_TEST_SUBMISSION_ENABLED=0）',
        required: false
      }
    ]
    serviceTestPreflightCache = {
      ready: checks.filter((item) => item.required).every((item) => item.ready),
      checkedAt: Date.now(),
      submissionEnabled: SERVICE_TEST_SUBMISSION_ENABLED,
      checks
    }
    return serviceTestPreflightCache
  })()

  try {
    return await serviceTestPreflightPromise
  } finally {
    serviceTestPreflightPromise = null
  }
}

function serviceTestInputPathFromQuestion(question) {
  const selected = extractSelectedMarkdownFromQuestion(question)
  if (selected.path && SERVICE_TEST_INPUT_EXTENSIONS.has(path.extname(selected.path).toLowerCase())) {
    return { path: path.resolve(selected.path), content: selected.content, name: selected.fileName || path.basename(selected.path) }
  }
  const source = String(question || '')
  const attachmentRe = /^- (\/[^\n]+)\n\s+类型：([^，\n]+)/gm
  let match
  while ((match = attachmentRe.exec(source))) {
    const file = path.resolve(match[1].trim())
    if (SERVICE_TEST_INPUT_EXTENSIONS.has(path.extname(file).toLowerCase())) {
      return { path: file, content: '', name: path.basename(file) }
    }
  }
  if (selected.content) return { path: '', content: selected.content, name: selected.fileName || 'selected-testcase.md' }
  return null
}

function assertServiceTestInputPath(file) {
  const resolved = path.resolve(file)
  const allowedRoots = [path.resolve(OBSIDIAN_TESTCASE_DIR), path.resolve(AGENT_UPLOAD_DIR), path.resolve(SERVICE_TEST_RUN_ROOT)]
  if (!allowedRoots.some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`))) {
    throw new Error('服务端测试输入路径不在允许的测试用例或上传目录中')
  }
  if (!existsSync(resolved)) throw new Error(`测试用例文件不存在：${resolved}`)
  return resolved
}

function serviceTestMarkdownField(block, names) {
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  return String(block || '').match(new RegExp(`^-\\s*(?:${escaped})[：:]\\s*(.+)$`, 'im'))?.[1]?.trim() || ''
}

function serviceTestFieldItems(value) {
  return String(value || '')
    .split(/(?:\r?\n)+|\s*[；;]\s*/)
    .map((item) => item.replace(/^\s*\d+[.、)]\s*/, '').trim())
    .filter(Boolean)
}

function structuredMarkdownServiceDraft(markdown, sourceFile) {
  const text = String(markdown || '')
  const headingRe = /^#{3,4}\s+((?:TC|E2E|BE)[_-]\d+)\s+(.+?)\s*$/gim
  const headings = []
  let match
  while ((match = headingRe.exec(text))) {
    headings.push({ caseId: match[1].toUpperCase(), title: match[2].trim(), start: match.index, bodyStart: headingRe.lastIndex })
  }
  if (!headings.length) return null

  const parsed = headings.map((heading, index) => {
    const bodyEnd = headings[index + 1]?.start ?? text.length
    const block = text.slice(heading.bodyStart, bodyEnd)
    const coverageLayer = serviceTestMarkdownField(block, ['覆盖层'])
    const module = serviceTestMarkdownField(block, ['模块/场景', '模块', '场景'])
    const priority = serviceTestMarkdownField(block, ['优先级']).match(/P[0-3]/i)?.[0]?.toUpperCase() || 'P2'
    const smokeText = serviceTestMarkdownField(block, ['冒烟标记', '是否冒烟', '冒烟'])
    const line = text.slice(0, heading.start).split('\n').length
    return {
      case_id: heading.caseId,
      title: heading.title,
      module,
      priority,
      smoke: /^(?:是|true|1|yes|冒烟)$/i.test(smokeText),
      case_type: serviceTestMarkdownField(block, ['用例类型']),
      coverage_layer: coverageLayer,
      preconditions: serviceTestFieldItems(serviceTestMarkdownField(block, ['前置条件'])),
      steps: serviceTestFieldItems(serviceTestMarkdownField(block, ['操作步骤', '测试步骤', '步骤'])),
      expected: serviceTestFieldItems(serviceTestMarkdownField(block, ['预期结果', '期望结果'])),
      data_requirements: serviceTestFieldItems(serviceTestMarkdownField(block, ['测试数据', '数据准备'])),
      cleanup: serviceTestMarkdownField(block, ['后置清理']),
      remarks: serviceTestMarkdownField(block, ['备注']),
      target_resolution: { explicit: false, sources: [] },
      oracle_sources: [{ type: 'test_case', ref: `${sourceFile}:${line}` }],
      completion_records: [],
      source: { file: sourceFile, format: 'md', row: line }
    }
  })

  const hasCoverageMetadata = parsed.some((item) => item.coverage_layer)
  const serviceSignal = /后端|服务端|后台|接口|RPC|Dubbo|MQ|Job|Consumer|数据库|任务|缓存|快照/i
  const included = []
  const excluded = []
  for (const item of parsed) {
    const explicitService = /后端|服务端/.test(item.coverage_layer)
    const inferredService = !item.coverage_layer && serviceSignal.test(`${item.case_id} ${item.module} ${item.title}`)
    const selected = hasCoverageMetadata ? explicitService || inferredService : true
    if (selected) included.push(item)
    else excluded.push({
      case_id: item.case_id,
      coverage_layer: item.coverage_layer || '未标注',
      reason: '覆盖层未包含后端/服务端'
    })
  }
  if (!included.length) return null
  return {
    schema_version: '2.0',
    source_file: sourceFile,
    normalization_review: {
      machine_result: 'structured_markdown_service_scope',
      machine_case_count: parsed.length,
      reviewed_service_case_count: included.length,
      requires_ai_reparse: false,
      review_guidance: '结构和服务端范围已确定；仅复核执行入口、数据与独立预期，不要重新解析整份 Markdown。',
      excluded_non_service_cases: excluded
    },
    case_count: included.length,
    smoke_case_count: included.filter((item) => item.smoke).length,
    cases: included
  }
}

async function prepareServiceTestInput(task, question, context = {}) {
  const runDir = serviceTestRunDir(task.id)
  const inputDir = path.join(runDir, 'input')
  await mkdir(inputDir, { recursive: true })
  const selected = serviceTestInputPathFromQuestion(question)
  if (!selected) throw new Error('请选择 Markdown 测试用例，或上传 .md/.json/.csv/.xlsx/.xmind 用例文件')
  const extension = SERVICE_TEST_INPUT_EXTENSIONS.has(path.extname(selected.name).toLowerCase())
    ? path.extname(selected.name).toLowerCase()
    : '.md'
  const inputPath = path.join(inputDir, `original${extension}`)
  if (selected.content && extension === '.md') await writeFile(inputPath, `${selected.content.trim()}\n`, 'utf8')
  else await copyFile(assertServiceTestInputPath(selected.path), inputPath)

  const draftPath = path.join(runDir, 'service_case_draft.json')
  let draft = null
  if (extension === '.md' || extension === '.markdown') {
    draft = structuredMarkdownServiceDraft(await readFile(inputPath, 'utf8'), inputPath)
    if (draft) await writeJsonSafe(draftPath, draft)
  }
  if (!draft) {
    await execFileAsync(SERVICE_TEST_PYTHON, [
      path.join(SERVICE_TEST_AGENT_DIR, 'scripts', 'case_normalizer.py'),
      '--input', inputPath,
      '--output', draftPath
    ], { timeout: 120_000, env: { ...process.env, ...serviceTestChildEnv() } })
    draft = await readJsonSafe(draftPath, {})
  }
  if (!Array.isArray(draft.cases) || !draft.cases.length) throw new Error('用例标准化后没有识别到可执行用例')
  const smokeCaseCount = draft.cases.filter((item) => item?.smoke === true).length
  await writeJsonSafe(path.join(runDir, 'coverage_scope.json'), {
    included_service_case_ids: draft.cases.map((item) => item.case_id),
    excluded_non_service_cases: draft.normalization_review?.excluded_non_service_cases || [],
    smoke_case_ids: draft.cases.filter((item) => item?.smoke === true).map((item) => item.case_id)
  })

  const environmentContext = {
    task_id: task.id,
    lifecycle_id: task.lifecycleId || '',
    lifecycle_context: task.lifecyclePath || '',
    mode: task.mode,
    skill_version: SERVICE_TEST_AGENT_REQUIRED_VERSION,
    environment: task.environment,
    allow_sit_writes: task.allowSitWrites === true,
    requirement_id: task.requirementId || '',
    requirement_title: task.requirementTitle || '',
    requirement_url: task.requirementUrl || '',
    input_file: inputPath,
    normalized_cases: draftPath,
    workspace_root: WORKSPACE_ROOT,
    repository_cwd: context.cwd || WORKSPACE_ROOT,
    branch_app_contexts: context.branchAppContexts || [],
    obsidian_kb_dir: OBSIDIAN_KB_DIR,
    obsidian_testcase_dir: OBSIDIAN_TESTCASE_DIR,
    submission_enabled: SERVICE_TEST_SUBMISSION_ENABLED,
    user_notes: compactText(context.userNotes || '', 4000)
  }
  await writeJsonSafe(path.join(runDir, 'environment_context.json'), environmentContext)
  if (task.lifecycleId) {
    const currentLifecycle = await readTestLifecycleContext(task.lifecycleId)
    const contracts = lifecycleContractsFromCases(
      draft.cases,
      currentLifecycle?.requirement || { storyId: task.requirementId, title: task.requirementTitle },
      draftPath
    )
    const lifecycle = await updateTestLifecycleContext(
      task.lifecycleId,
      {
        repositories: context.branchAppContexts || [],
        cases: contracts.cases,
        oracles: contracts.oracles,
        stages: { execution: 'running', evidence: 'running' },
        artifacts: { serviceTestRunDir: runDir, serviceCaseDraft: draftPath }
      },
      [path.join(runDir, 'test_context.json')]
    )
    if (lifecycle) task.lifecyclePath = testLifecycleContextPath(lifecycle.lifecycleId)
  }
  await writeFile(
    path.join(runDir, 'INDEX.md'),
    [
      '# 服务端测试任务',
      '',
      `- task_id: \`${task.id}\``,
      `- lifecycle_id: \`${task.lifecycleId || '未关联'}\``,
      `- mode: \`${task.mode}\``,
      `- skill_version: \`${SERVICE_TEST_AGENT_REQUIRED_VERSION}\``,
      `- environment: \`${task.environment}\``,
      `- input: \`${inputPath}\``,
      `- normalized: \`${draftPath}\``,
      `- repository: \`${context.cwd || WORKSPACE_ROOT}\``,
      `- knowledge: \`${OBSIDIAN_KB_DIR}\``,
      '',
      '所有执行状态、证据和报告必须保存在本目录。'
    ].join('\n'),
    'utf8'
  )
  return { runDir, inputPath, draftPath, testcaseCount: draft.cases.length, smokeCaseCount }
}

async function refreshServiceTestTaskProgress(task) {
  if (!task || task.engine !== 'service-agent') return task
  const runDir = serviceTestRunDir(task.id)
  const [draft, runState, manifest] = await Promise.all([
    readJsonSafe(path.join(runDir, 'service_case_draft.json'), {}),
    readJsonSafe(path.join(runDir, 'run_state.json'), {}),
    readJsonSafe(path.join(runDir, 'execution_manifest.json'), {})
  ])
  const draftCases = Array.isArray(draft?.cases) ? draft.cases : []
  const stateCases = runState?.cases && typeof runState.cases === 'object' ? runState.cases : {}
  const stateEntries = Object.entries(stateCases)
  const completedCases = stateEntries.filter(([, item]) => item?.execution_exhausted === true).length
  const currentCaseId = stateEntries.find(([, item]) => item?.execution_exhausted !== true)?.[0] || ''
  const testcaseCount = draftCases.length || Number(manifest?.selected_case_count) || task.testcaseCount || 0
  const smokeCaseCount = draftCases.filter((item) => item?.smoke === true).length || Number(manifest?.smoke_case_count) || task.smokeCaseCount || 0
  const scopeText = testcaseCount ? `${testcaseCount} 条服务端用例（冒烟 ${smokeCaseCount} 条）` : '服务端用例'

  if (task.status !== 'running') {
    const patch = { testcaseCount, smokeCaseCount, completedCases, currentCaseId }
    const changed = Object.entries(patch).some(([key, value]) => task[key] !== value)
    if (changed) updateTestcaseExecuteTask(task, patch)
    return task
  }

  let stage = task.stage
  let message = task.message
  if (existsSync(path.join(runDir, 'final_service_test_report.json'))) {
    stage = 'finalizing'
    message = '逐例执行已结束，正在校验并发布报告…'
  } else if (stateEntries.length) {
    stage = 'running'
    message = currentCaseId
      ? `正在执行 ${currentCaseId}；已完成 ${completedCases}/${testcaseCount} 条。`
      : `已完成 ${completedCases}/${testcaseCount} 条，正在汇总执行结果…`
  } else if (existsSync(path.join(runDir, 'execution_manifest.json'))) {
    stage = 'compiling'
    message = `${scopeText}已编译，正在初始化逐例执行队列…`
  } else if (existsSync(path.join(runDir, 'data_builder_result.json'))) {
    stage = 'compiling'
    message = '测试数据结果已就绪，正在编译执行清单…'
  } else if (existsSync(path.join(runDir, 'data_plan.json'))) {
    stage = 'preparing_data'
    message = `正在为${scopeText}准备和校验 SIT 数据…`
  } else if (existsSync(path.join(runDir, 'code_facts.json')) || existsSync(path.join(runDir, 'knowledge.json'))) {
    stage = 'resolving'
    message = `正在复核${scopeText}的执行入口、代码契约和独立预期…`
  } else if (draftCases.length) {
    stage = 'reviewing'
    message = `已识别${scopeText}，正在做执行前快速复核…`
  }

  const patch = { testcaseCount, smokeCaseCount, completedCases, currentCaseId, stage, message }
  const changed = Object.entries(patch).some(([key, value]) => task[key] !== value)
  if (changed) updateTestcaseExecuteTask(task, patch)
  return task
}

function serviceTestAgentPrompt(task, decision = null) {
  const runDir = serviceTestRunDir(task.id)
  const pendingPath = path.join(runDir, 'pending_action.json')
  const confirmationPath = path.join(runDir, 'confirmation.json')
  const continuation = decision
    ? `这是续跑任务。用户决策记录在 ${confirmationPath}。从现有 run_state.json 和产物继续，禁止重复已完成步骤。`
    : '这是首次执行。先读取 service_case_draft.json 与 environment_context.json。'
  return [
    '你是“服务端测试准入”总控 Agent。必须先完整读取测试生命周期总控 Skill，再读取服务端执行 Skill：',
    path.join(TEST_LIFECYCLE_AGENT_DIR, 'SKILL.md'),
    path.join(SERVICE_TEST_AGENT_DIR, 'SKILL.md'),
    '',
    `任务目录：${runDir}`,
    task.lifecyclePath ? `共享测试上下文：${task.lifecyclePath}` : '共享测试上下文：未关联；按服务端 Skill 的门禁执行并如实记录缺口。',
    continuation,
    '',
    '适配器硬性规则：',
    `1. 所有状态、证据、中间文件和最终报告只能写入任务目录 ${runDir}。业务仓库只读，不修改代码。`,
    '2. 使用已安装 Skill 自带脚本，不临时重写标准 runner、builder、MQ 或报告生成器。',
    `3. 在任何 MQ 发送、共享/批量/高风险数据库写入、登录动作、飞书写入或外部副作用前，先写 ${pendingPath}，JSON 至少包含 type、title、summary、risk、requiresConfirmation=true、proposedCommand（可选且不得含密钥），然后立即停止。`,
    '4. SIT 写入即使 allow_sit_writes=true，也只代表允许提出操作，仍需本任务确认；UAT/PROD 写入始终阻塞。',
    `5. 自动提测当前${SERVICE_TEST_SUBMISSION_ENABLED ? '已开启门禁' : '硬关闭'}。没有明确的 submission 专项确认时，禁止操作飞书项目、完成节点或发起审批。`,
    '6. 不得在文件、报告或最终消息中输出 token、Cookie、数据库密码或完整个人敏感信息。',
    '7. 遇到缺少 JMock/故障注入、浏览器插件、Meegle 登录或运行态登录前置，按 Skill 记录真实 blocker，禁止假装执行成功。',
    '8. 只有 report_generator.py 成功返回后才算报告门禁通过；不得手工伪造 final_service_test_report.*。',
    `9. 完成或暂停前，把不含敏感信息的简要说明写入 ${path.join(runDir, 'agent_status.json')}。`,
    '10. service_case_draft.json 已由适配器完成正式用例结构化和服务端范围过滤。若 normalization_review.requires_ai_reparse=false，禁止重新通读原 Markdown 做结构提取或重写用例范围；只复核执行入口、测试数据和独立预期缺口。',
    '11. 优先复用 environment_context.json、coverage_scope.json 和 draft 中已有字段；仅对 unresolved 项检索代码或知识，避免重复扫描所有仓库。',
    '',
    '现在执行任务。'
  ].join('\n')
}

function normalizeServicePendingAction(raw) {
  if (!raw || typeof raw !== 'object') return null
  return {
    type: compactText(redactNetworkWatchText(raw.type || 'external_action'), 80),
    title: compactText(redactNetworkWatchText(raw.title || '需要确认的外部操作'), 120),
    summary: compactText(redactNetworkWatchText(raw.summary || raw.reason || '继续前需要用户确认。'), 1200),
    risk: compactText(raw.risk || 'medium', 32),
    requiresConfirmation: raw.requiresConfirmation !== false,
    proposedCommand: compactText(redactNetworkWatchText(raw.proposedCommand || ''), 500)
  }
}

function serviceTestReportHtml(title, markdown) {
  const body = serviceTestMarkdown.render(markdown)
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>body{margin:0;background:#f5f7fa;color:#1f2937;font:14px/1.65 system-ui,-apple-system,sans-serif}main{max-width:1120px;margin:0 auto;padding:32px 24px 64px}h1,h2,h3{color:#111827}h1{font-size:28px}h2{margin-top:32px;padding-bottom:8px;border-bottom:1px solid #dbe2ea}table{width:100%;border-collapse:collapse;background:#fff}th,td{padding:10px;border:1px solid #dbe2ea;text-align:left;vertical-align:top;overflow-wrap:anywhere}th{background:#eef3f8}code,pre{white-space:pre-wrap;overflow-wrap:anywhere}blockquote{margin-left:0;padding-left:14px;border-left:3px solid #2563eb;color:#475569}</style></head><body><main>${body}</main></body></html>`
}

async function publishServiceTestReport(task) {
  const runDir = serviceTestRunDir(task.id)
  const markdownPath = path.join(runDir, 'final_service_test_report.md')
  const jsonPath = path.join(runDir, 'final_service_test_report.json')
  if (!existsSync(markdownPath) || !existsSync(jsonPath)) return null
  const markdown = await readFile(markdownPath, 'utf8')
  const report = await readJsonSafe(jsonPath)
  if (!report?.quality_conclusion || !Array.isArray(report.results)) return null
  await mkdir(OBSIDIAN_TESTCASE_DIR, { recursive: true })
  const slug = safeReportSlug(`服务端准入_${task.id}`)
  const stamp = testcaseReportStamp()
  const publishedMd = path.join(OBSIDIAN_TESTCASE_DIR, `testcase_${stamp}_${slug}.md`)
  const publishedHtml = path.join(OBSIDIAN_TESTCASE_DIR, `testcase_${stamp}_${slug}.html`)
  await writeFile(publishedMd, markdown, 'utf8')
  await writeFile(publishedHtml, serviceTestReportHtml(`服务端测试准入 - ${task.id}`, markdown), 'utf8')
  return {
    runState: path.join(runDir, 'run_state.json'),
    reportMarkdown: markdownPath,
    reportJson: jsonPath,
    publishedMarkdown: publishedMd,
    publishedHtml,
    qualityConclusion: report.quality_conclusion,
    submissionConclusion: report.submission_conclusion || '',
    releaseConclusion: report.release_conclusion || report.quality_conclusion,
    smokeSummary: report.smoke_summary || null,
    fullSummary: report.full_summary || null,
    submissionGate: report.submission_gate || null,
    caseResults: report.results
  }
}

async function runServiceTestAgentTask(task, options = {}) {
  const runDir = serviceTestRunDir(task.id)
  try {
    updateTestcaseExecuteTask(task, {
      status: 'running',
      stage: options.resume ? 'running' : 'normalizing',
      message: options.resume ? '正在从已有状态继续服务端测试…' : '正在标准化测试用例…',
      error: '',
      finishedAt: 0,
      pendingAction: null
    })
    if (!options.resume) {
      const prepared = await prepareServiceTestInput(task, options.question, options.context)
      task.runDir = prepared.runDir
      updateTestcaseExecuteTask(task, {
        testcaseCount: prepared.testcaseCount,
        smokeCaseCount: prepared.smokeCaseCount,
        stage: 'running',
        message: `已识别 ${prepared.testcaseCount} 条服务端用例（冒烟 ${prepared.smokeCaseCount} 条），正在快速复核并执行…`
      })
    }
    if (/^(1|true|yes)$/i.test(String(process.env.SERVICE_TEST_EXECUTION_MOCK || '0'))) {
      await writeJsonSafe(path.join(runDir, 'pending_action.json'), {
        type: 'mock_confirmation',
        title: '集成验证确认点',
        summary: 'Mock 模式不会执行真实外部操作。',
        risk: 'low',
        requiresConfirmation: true
      })
    } else {
      const result = await runCodexExec({
        prompt: serviceTestAgentPrompt(task, options.decision || null),
        cwd: runDir,
        modelId: task.modelId,
        timeoutMs: Math.min(Math.max(Number(process.env.SERVICE_TEST_CODEX_TIMEOUT_MS || 60 * 60 * 1000), 5 * 60 * 1000), 2 * 60 * 60 * 1000),
        env: serviceTestChildEnv()
      })
      task.agentMessage = compactText(result.text || '', 4000)
    }
    const pending = normalizeServicePendingAction(await readJsonSafe(path.join(runDir, 'pending_action.json')))
    if (pending) {
      updateTestcaseExecuteTask(task, {
        status: 'awaiting_confirmation',
        stage: 'awaiting_confirmation',
        message: pending.title,
        pendingAction: pending,
        agentMessage: task.agentMessage || pending.summary
      })
      await updateTestLifecycleContext(task.lifecycleId, {
        stages: { execution: 'blocked' },
        openQuestions: [pending.summary]
      }, [path.join(runDir, 'test_context.json')])
      return
    }
    updateTestcaseExecuteTask(task, { stage: 'finalizing', message: '正在校验并发布服务端测试报告…' })
    const artifacts = await publishServiceTestReport(task)
    if (!artifacts) {
      updateTestcaseExecuteTask(task, {
        status: 'blocked',
        stage: 'report_blocked',
        finishedAt: Date.now(),
        message: 'Agent 已停止，但报告门禁尚未通过。可继续只读执行补齐证据。',
        pendingAction: {
          type: 'continue_evidence',
          title: '报告门禁未通过',
          summary: task.agentMessage || '缺少完整执行结果或强制证据。',
          risk: 'low',
          requiresConfirmation: false
        }
      })
      await updateTestLifecycleContext(task.lifecycleId, {
        stages: { execution: 'complete', evidence: 'blocked', report: 'blocked' },
        artifacts: { serviceTestRunDir: runDir }
      }, [path.join(runDir, 'test_context.json')])
      return
    }
    updateTestcaseExecuteTask(task, {
      status: 'complete',
      stage: 'complete',
      finishedAt: Date.now(),
      completedCases: task.testcaseCount,
      artifacts,
      message: `服务端测试完成：提测 ${artifacts.submissionConclusion || '未判定'}；上线 ${artifacts.releaseConclusion || artifacts.qualityConclusion}`,
      result: {
        analysis: `服务端测试准入已完成。\n\n提测结论：${artifacts.submissionConclusion || '未判定'}\n上线结论：${artifacts.releaseConclusion || artifacts.qualityConclusion}\n\nMarkdown 报告：${artifacts.publishedMarkdown}\nHTML 报告：${artifacts.publishedHtml}`,
        sql: [],
        meta: { provider: 'codex', mode: 'codex', message: `服务端测试完成：提测 ${artifacts.submissionConclusion || '未判定'}；上线 ${artifacts.releaseConclusion || artifacts.qualityConclusion}` }
      }
    })
    const currentLifecycle = await readTestLifecycleContext(task.lifecycleId)
    await updateTestLifecycleContext(task.lifecycleId, {
      cases: mergeLifecycleExecutionResults(currentLifecycle?.cases, artifacts.caseResults),
      stages: { execution: 'complete', evidence: 'complete', report: 'complete' },
      artifacts: {
        serviceTestRunDir: runDir,
        serviceReportMarkdown: artifacts.publishedMarkdown,
        serviceReportHtml: artifacts.publishedHtml
      }
    }, [path.join(runDir, 'test_context.json')])
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[agent-analysis-ui] service test agent:', error)
    updateTestcaseExecuteTask(task, {
      status: 'error',
      stage: 'error',
      finishedAt: Date.now(),
      error: message,
      message
    })
    await updateTestLifecycleContext(task.lifecycleId, {
      stages: { execution: 'blocked' },
      openQuestions: [message]
    }, [path.join(runDir, 'test_context.json')]).catch(() => null)
  }
}

function testcaseGenerateTaskMetaPath(id) {
  return path.join(TESTCASE_GENERATE_TASK_DIR, `${String(id || '').replace(/[^\w.-]/g, '_')}.json`)
}

async function persistTestcaseGenerateTaskMeta(task) {
  try {
    await mkdir(TESTCASE_GENERATE_TASK_DIR, { recursive: true })
    const meta = {
      id: task.id,
      status: task.status,
      stage: task.stage,
      message: task.message,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      finishedAt: task.finishedAt || 0,
      error: task.error || '',
      provider: task.provider,
      modelId: task.modelId,
      workDir: task.workDir || '',
      lifecycleId: task.lifecycleId || '',
      lifecyclePath: task.lifecyclePath || ''
    }
    await writeFile(testcaseGenerateTaskMetaPath(task.id), JSON.stringify(meta, null, 2), 'utf8')
  } catch {
    /* 任务状态持久化只用于重启后的友好提示，失败不影响生成 */
  }
}

async function readTestcaseGenerateTaskMeta(id) {
  try {
    return JSON.parse(await readFile(testcaseGenerateTaskMetaPath(id), 'utf8'))
  } catch {
    return null
  }
}

function isGeneratedTestcaseArtifactName(name) {
  return /^testcase_\d{8}_.+\.(html|md)$/i.test(String(name || ''))
}

function isGeneratedMindmapMarkdownName(name) {
  return /^testcase_\d{8}_.+-脑图版\.md$/i.test(String(name || ''))
}

function hasTestcaseFlowSection(text) {
  return /流程梳理|业务流程图|主流程图|链路流程图|flowPanel|flow-visual|flowchart|sequenceDiagram|mermaid/i.test(
    String(text || '')
  )
}

function hasTestcaseSqlSection(text) {
  return /库表\s*(SQL|SQ)|SQL\s*(排查|核验|脚本|清单|用例)|SQ\s*(排查|核验|脚本|清单|用例)|sqlPanel|TC_SQL|```sql|\bSELECT\b[\s\S]{0,180}\bFROM\b/i.test(
    String(text || '')
  )
}

function hasTrackingEvidence(text) {
  const value = String(text || '')
  return /埋点|曝光|点击|上报|button_type|product_name|category_code|resource_scene|resource_style|resource_brand|\bevent\b|track|tracking|exposure|click/i.test(value)
}

function hasEventsTrackingSql(text) {
  const value = String(text || '')
  return /\bFROM\s+events\b[\s\S]{0,300}\bWHERE\s+event\s*=/i.test(value)
}

function hasFixedTestcaseMainTabs(text) {
  const value = String(text || '')
  return (
    /class=["'][^"']*\bmain-tabs\b/i.test(value) &&
    /class=["'][^"']*\bmain-tab\b/i.test(value) &&
    /data-panel=["']flowPanel["']/i.test(value) &&
    /data-panel=["']sqlPanel["']/i.test(value) &&
    /data-panel=["']casePanel["']/i.test(value) &&
    />\s*流程梳理\s*</.test(value) &&
    />\s*库表\s*(?:SQL|SQ)\s*</i.test(value) &&
    />\s*测试用例\s*</.test(value)
  )
}

function hasFixedTestcaseFlowPanel(text) {
  const value = String(text || '')
  return (
    /id=["']flowPanel["'][^>]*class=["'][^"']*\bpanel\b/i.test(value) &&
    /主业务流程图/.test(value) &&
    /class=["'][^"']*\bflow-visual\b/i.test(value) &&
    /<(?:svg|pre|div)[\s\S]{0,4000}(?:flow-arrow|flow-node|flowchart|sequenceDiagram|mermaid)/i.test(value)
  )
}

function hasLabeledFlowDecisionBranches(text) {
  const value = String(text || '')
  if (!/\bflow-decision\b/i.test(value)) return true
  return /\bflow-branch-label\b/i.test(value)
}

function hasFixedTestcaseSqlPanel(text) {
  const value = String(text || '')
  return (
    /id=["']sqlPanel["'][^>]*class=["'][^"']*\bpanel\b/i.test(value) &&
    /(SQL|SQ)\s*(排查路径|核验|查询|清单)|库表视觉关系|query-grid|sql-details/i.test(value)
  )
}

function extractHtmlSectionFragment(html, panelId) {
  const safePanelId = String(panelId || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (!safePanelId) return ''
  const re = new RegExp(
    `<section\\b[^>]*id=["']${safePanelId}["'][\\s\\S]*?(?=<section\\b[^>]*id=["'](?:flowPanel|sqlPanel|casePanel)["']|<script\\b|<\\/main>|<\\/body>|<\\/html>)`,
    'i'
  )
  return String(html || '').match(re)?.[0] || ''
}

function countMatches(text, pattern) {
  return [...String(text || '').matchAll(pattern)].length
}

function hasColorfulSqlQueryCards(text) {
  const sqlPanel = extractHtmlSectionFragment(text, 'sqlPanel') || String(text || '')
  const queryPanelCount = countMatches(sqlPanel, /class=["'][^"']*\bquery-panel\b/gi)
  if (queryPanelCount < 2) return true
  return /--sql-accent|data-sql-tone|sql-tone|query-panel:nth-child|agent-sql-panel-enhancer-css/i.test(sqlPanel)
}

function hasSqlCopyControls(text) {
  const sqlPanel = extractHtmlSectionFragment(text, 'sqlPanel') || String(text || '')
  const codeBlockCount = countMatches(sqlPanel, /<pre\b[^>]*class=["'][^"']*\bcode-block\b/gi)
  if (!codeBlockCount) return true
  return (
    /sql-copy-btn|copy-sql|data-copy-sql|复制\s*(?:SQL|SQ|查询)/i.test(sqlPanel) &&
    /navigator\.clipboard|execCommand\(["']copy["']\)|agent-sql-panel-enhancer-js/i.test(String(text || ''))
  )
}

function stripHtmlForInterfaceDetection(text) {
  return String(text || '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
}

function extractImportantInterfaceAnchors(text, max = 6) {
  const value = stripHtmlForInterfaceDetection(text)
  const items = []
  const seen = new Set()
  const push = (raw, kind = 'rpc') => {
    const clean = String(raw || '').trim().replace(/[，。；;、)）\]}]+$/g, '')
    if (!clean) return
    const key = clean.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    items.push({ raw: clean, kind })
  }
  for (const match of value.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s+((?:https?:\/\/|{{gateway}}|\/)[^\s<>"']+)/gi)) {
    push(`${match[1].toUpperCase()} ${match[2]}`, 'http')
    if (items.length >= max) return items
  }
  for (const match of value.matchAll(/\b([A-Z][A-Za-z0-9_]*(?:Jsonrpc|JsonRpc|JSONRPC)\/[A-Za-z_][A-Za-z0-9_]*)\b/g)) {
    push(match[1], 'jsonrpc')
    if (items.length >= max) return items
  }
  for (const match of value.matchAll(/\b([A-Z][A-Za-z0-9_]*(?:Api|Rpc|RPC|Controller)#[A-Za-z_][A-Za-z0-9_]*)\b/g)) {
    push(match[1], 'rpc')
    if (items.length >= max) return items
  }
  return items
}

function hasInterfaceEvidence(text) {
  return extractImportantInterfaceAnchors(text, 1).length > 0
}

function hasInterfaceRequestCards(text) {
  const sqlPanel = extractHtmlSectionFragment(text, 'sqlPanel') || String(text || '')
  return /关键接口请求|request-grid|request-panel|request-details|request-block|data-copy-request|request-copy-btn|curl\s+--location|Apifox cURL/i.test(sqlPanel)
}

function findHtmlSectionByIdRange(html, panelId) {
  const value = String(html || '')
  const safePanelId = String(panelId || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (!safePanelId) return null
  const openRe = new RegExp(`<section\\b(?=[^>]*\\bid=["']${safePanelId}["'])[^>]*>`, 'i')
  const open = openRe.exec(value)
  if (!open) return null
  const tagRe = /<\/?section\b[^>]*>/gi
  tagRe.lastIndex = open.index
  let depth = 0
  let match
  while ((match = tagRe.exec(value))) {
    const tag = match[0]
    if (/^<\//.test(tag)) {
      depth -= 1
      if (depth === 0) {
        return {
          start: open.index,
          openEnd: open.index + open[0].length,
          closeStart: match.index,
          closeEnd: match.index + tag.length
        }
      }
    } else {
      depth += 1
    }
  }
  return null
}

function interfaceMethodName(raw) {
  const value = String(raw || '').trim()
  if (/^(GET|POST|PUT|PATCH|DELETE)\s+/i.test(value)) return value.replace(/^(GET|POST|PUT|PATCH|DELETE)\s+/i, '').split(/[/?#]/).filter(Boolean).pop() || '接口'
  if (value.includes('#')) return value.split('#').pop() || '接口'
  if (value.includes('/')) return value.split('/').pop() || '接口'
  return value || '接口'
}

function interfaceEndpoint(anchor) {
  const raw = String(anchor?.raw || '').trim()
  if (/^(GET|POST|PUT|PATCH|DELETE)\s+/i.test(raw)) return raw.replace(/^(GET|POST|PUT|PATCH|DELETE)\s+/i, '')
  if (anchor?.kind === 'jsonrpc' || /Jsonrpc\//i.test(raw)) return `{{gateway}}/jsonrpc/${raw}`
  if (raw.includes('#')) {
    const [service, method] = raw.split('#')
    return `{{gateway}}/rpc/${service}/${method}`
  }
  if (raw.startsWith('/')) return `{{gateway}}${raw}`
  return `{{gateway}}/api/${raw}`
}

function interfaceHttpMethod(anchor) {
  const raw = String(anchor?.raw || '').trim()
  const match = raw.match(/^(GET|POST|PUT|PATCH|DELETE)\s+/i)
  if (match) return match[1].toUpperCase()
  return 'POST'
}

function interfaceRequestHttpMethod(anchor) {
  const raw = String(anchor?.raw || '').trim()
  return anchor?.kind === 'jsonrpc' || /Jsonrpc\//i.test(raw) ? 'POST' : interfaceHttpMethod(anchor)
}

function curlShellArg(value) {
  const text = String(value ?? '')
  return "'" + text.replace(/'/g, "'\\''") + "'"
}

function joinCurlSegments(segments) {
  return segments.map((line, index) => (index < segments.length - 1 ? `${line} \\` : line)).join('\n')
}

function interfaceRequestBody(anchor, methodName, httpMethod) {
  const raw = String(anchor?.raw || '').trim()
  if (anchor?.kind === 'jsonrpc' || /Jsonrpc\//i.test(raw)) {
    return [
      '{',
      '  "jsonrpc": "2.0",',
      `  "method": "${methodName}",`,
      '  "params": {',
      '    "userId": "{{uid}}",',
      '    "bizKey": "{{bizKey}}"',
      '  },',
      '  "id": "{{traceId}}"',
      '}'
    ].join('\n')
  }
  if (httpMethod === 'GET' || httpMethod === 'DELETE') return ''
  return [
    '{',
    '  "userId": "{{uid}}",',
    '  "bizKey": "{{bizKey}}",',
    '  "traceId": "{{traceId}}"',
    '}'
  ].join('\n')
}

function interfaceRequestText(anchor) {
  const raw = String(anchor?.raw || '').trim()
  const endpoint = interfaceEndpoint(anchor)
  const methodName = interfaceMethodName(raw)
  const httpMethod = interfaceRequestHttpMethod(anchor)
  const body = interfaceRequestBody(anchor, methodName, httpMethod)
  const segments = [
    `curl --location --request ${httpMethod} ${curlShellArg(endpoint)}`,
    `  --header ${curlShellArg('Content-Type: application/json')}`,
    `  --header ${curlShellArg('Authorization: Bearer {{token}}')}`,
    `  --header ${curlShellArg('X-Trace-Id: {{traceId}}')}`
  ]
  if (anchor?.kind === 'jsonrpc' || /Jsonrpc\//i.test(raw)) {
    segments.push(`  --header ${curlShellArg('X-User-Id: {{uid}}')}`)
  }
  if (body) {
    segments.push(`  --data-raw ${curlShellArg(body)}`)
  }
  return joinCurlSegments(segments)
}

function renderInterfaceRequestSection(anchors) {
  const cards = anchors.slice(0, 6).map((anchor) => {
    const method = interfaceMethodName(anchor.raw)
    const httpMethod = interfaceRequestHttpMethod(anchor)
    const endpoint = interfaceEndpoint(anchor)
    const text = interfaceRequestText(anchor)
    return `
            <div class="request-panel">
              <div class="request-head">
                <span class="method-badge">${escapeHtmlText(httpMethod)}</span>
                <div class="request-title">${escapeHtmlText(method)} 请求</div>
                <button type="button" class="sql-copy-btn request-copy-btn" data-copy-request="${escapeHtmlAttr(text)}" title="复制 Apifox cURL">复制 cURL</button>
              </div>
              <div class="request-endpoint-row">
                <div class="request-endpoint">${escapeHtmlText(endpoint)}</div>
                <div class="request-env-inline">
                  <select class="request-env request-env--inline" aria-label="接口环境">
                    <option value="sit">sit</option>
                    <option value="uat">uat</option>
                    <option value="pro">pro</option>
                  </select>
                  <span class="request-resolved-url">${escapeHtmlText(endpoint)}</span>
                </div>
              </div>
              <details class="request-details" open>
                <summary>Apifox cURL</summary>
                <pre class="code-block request-block">${escapeHtmlText(text)}</pre>
              </details>
              <ul class="request-assertions">
                <li>替换真实网关、token、用户和业务参数后执行。</li>
                <li>断言响应成功码、核心返回字段和错误码。</li>
                <li>结合本区 SQL/SQ 校验落库、状态流转、幂等和副作用。</li>
              </ul>
              <ul class="request-meta">
                <li>关键接口</li>
                <li>参数待确认</li>
                <li>Apifox 可导入</li>
              </ul>
              <details class="request-runner">
                <summary>接口调试 / 压测</summary>
                <div class="request-runner-note">选择环境后自动替换 {{gateway}}；token 和业务参数仍需按实际账号补齐。</div>
                <div class="request-runner-grid">
                  <label>协议
                    <input class="request-protocol" type="text" value="HTTP" readonly />
                  </label>
                  <label class="request-env-field">环境
                    <select class="request-env">
                      <option value="sit">sit</option>
                      <option value="uat">uat</option>
                      <option value="pro">pro</option>
                    </select>
                  </label>
                  <label>Method
                    <select class="request-method">
                      <option>GET</option>
                      <option selected>POST</option>
                      <option>PUT</option>
                      <option>PATCH</option>
                      <option>DELETE</option>
                    </select>
                  </label>
                  <label class="request-url-field">URL
                    <input class="request-url" type="text" placeholder="替换 {{gateway}} 后发送" />
                  </label>
                  <label>并发
                    <input class="request-concurrency" type="number" min="1" max="50" value="1" />
                  </label>
                  <label>总请求
                    <input class="request-total" type="number" min="1" max="1000" value="10" />
                  </label>
                  <label>间隔 ms
                    <input class="request-interval" type="number" min="0" max="60000" value="0" />
                  </label>
                  <label>超时 ms
                    <input class="request-timeout" type="number" min="500" max="120000" value="30000" />
                  </label>
                </div>
                <label class="request-editor-label">Headers JSON
                  <textarea class="request-headers-editor" rows="4" spellcheck="false"></textarea>
                </label>
                <label class="request-editor-label">Body
                  <textarea class="request-body-editor" rows="7" spellcheck="false"></textarea>
                </label>
                <div class="request-runner-actions">
                  <button type="button" class="sql-copy-btn request-send-btn">发送一次</button>
                  <button type="button" class="sql-copy-btn request-load-btn">开始压测</button>
                  <button type="button" class="sql-copy-btn request-stop-btn" disabled>停止</button>
                  <button type="button" class="sql-copy-btn request-result-copy-btn">复制结果</button>
                </div>
                <pre class="request-runner-output" aria-live="polite">等待执行</pre>
              </details>
            </div>`
  }).join('\n')
  return `
        <section class="request-section">
          <div class="request-section-head">
            <div>
              <h3>关键接口请求</h3>
              <p>按 Apifox 可导入的 cURL 整理，复制后可直接导入，再替换网关、token 和业务参数；真实域名、鉴权头和字段以联调环境为准。</p>
            </div>
          </div>
          <div class="request-grid">${cards}
          </div>
        </section>
`
}

function enhanceGeneratedTestcaseInterfaceRequestsHtml(html) {
  let out = String(html || '')
  if (!/id=["']sqlPanel["']/i.test(out)) return out
  if (!hasInterfaceEvidence(out) || hasInterfaceRequestCards(out)) return out
  const anchors = extractImportantInterfaceAnchors(out, 6)
  if (!anchors.length) return out
  const range = findHtmlSectionByIdRange(out, 'sqlPanel')
  if (!range) return out
  const section = renderInterfaceRequestSection(anchors)
  return `${out.slice(0, range.closeStart)}${section}${out.slice(range.closeStart)}`
}

const TESTCASE_SQL_PANEL_ENHANCER_CSS = `
/* agent-sql-panel-enhancer-css */
#sqlPanel .query-grid {
  align-items: stretch;
  gap: 18px;
}
#sqlPanel .query-panel {
  --sql-accent: #3b6f7f;
  --sql-accent-2: #6f8f9a;
  --sql-soft: #fbfcfb;
  --sql-line: #dde6e3;
  --sql-tint: rgba(59, 111, 127, 0.07);
  position: relative;
  overflow: hidden;
  border: 1px solid var(--sql-line);
  border-left: 3px solid var(--sql-line);
  border-radius: 14px;
  background: #ffffff;
  box-shadow: 0 5px 16px rgba(15, 23, 42, 0.035);
}
#sqlPanel .query-panel::before {
  content: none;
}
#sqlPanel .query-panel:nth-child(6n+1) { --sql-accent: #3f6f8f; --sql-accent-2: #6f8da3; --sql-soft: #f7fafc; --sql-line: #d8e4ec; --sql-tint: rgba(63, 111, 143, 0.08); }
#sqlPanel .query-panel:nth-child(6n+2) { --sql-accent: #3d7b71; --sql-accent-2: #6d948a; --sql-soft: #f7fbf9; --sql-line: #d6e6e1; --sql-tint: rgba(61, 123, 113, 0.08); }
#sqlPanel .query-panel:nth-child(6n+3) { --sql-accent: #9a6a35; --sql-accent-2: #a98a60; --sql-soft: #fcfaf6; --sql-line: #eadfce; --sql-tint: rgba(154, 106, 53, 0.08); }
#sqlPanel .query-panel:nth-child(6n+4) { --sql-accent: #9a5668; --sql-accent-2: #aa7c8b; --sql-soft: #fcf8f9; --sql-line: #ead7dd; --sql-tint: rgba(154, 86, 104, 0.08); }
#sqlPanel .query-panel:nth-child(6n+5) { --sql-accent: #6d668f; --sql-accent-2: #8c86a8; --sql-soft: #faf9fc; --sql-line: #dfdceb; --sql-tint: rgba(109, 102, 143, 0.08); }
#sqlPanel .query-panel:nth-child(6n+6) { --sql-accent: #64748b; --sql-accent-2: #8492a6; --sql-soft: #f8fafc; --sql-line: #dbe2ea; --sql-tint: rgba(100, 116, 139, 0.08); }
#sqlPanel .query-panel h3,
#sqlPanel .query-head h3 {
  color: var(--sql-accent);
  letter-spacing: 0;
}
#sqlPanel .sql-details summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 44px;
  color: var(--sql-accent);
  list-style: none;
  background: #ffffff;
  border-radius: 10px 10px 0 0;
}
#sqlPanel .sql-details summary::-webkit-details-marker {
  display: none;
}
#sqlPanel .sql-summary-label {
  min-width: 0;
  overflow-wrap: break-word;
}
#sqlPanel .sql-copy-btn {
  flex: 0 0 auto;
  margin-left: auto;
  min-width: 56px;
  border: 1px solid var(--sql-line);
  border-radius: 999px;
  padding: 6px 11px;
  background: rgba(255, 255, 255, 0.92);
  color: var(--sql-accent);
  font-size: 12px;
  font-weight: 800;
  line-height: 1;
  cursor: pointer;
  box-shadow: 0 4px 10px rgba(15, 23, 42, 0.055);
  transition: background 0.16s ease, border-color 0.16s ease, transform 0.16s ease;
  white-space: nowrap;
}
#sqlPanel .sql-copy-btn:empty::before {
  content: "复制";
}
#sqlPanel .sql-copy-btn:hover {
  background: var(--sql-tint);
  border-color: var(--sql-accent);
  transform: translateY(-1px);
}
#sqlPanel .sql-copy-btn.copied {
  border-color: #9fc8b7;
  background: #eef8f3;
  color: #2f6b55;
}
#sqlPanel .code-block {
  background: #111827;
  color: #d8dee9;
  font-family: "JetBrains Mono", "Cascadia Code", "SFMono-Regular", "Menlo", "Consolas", "Liberation Mono", monospace;
  font-size: 13px;
  line-height: 1.65;
  letter-spacing: 0;
  tab-size: 2;
  border-radius: 10px;
  scrollbar-width: thin;
  scrollbar-color: #5d6878 #111827;
}
#sqlPanel .code-block::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}
#sqlPanel .code-block::-webkit-scrollbar-track {
  background: #111827;
  border-radius: 999px;
}
#sqlPanel .code-block::-webkit-scrollbar-thumb {
  background: #566171;
  border: 2px solid #111827;
  border-radius: 999px;
}
#sqlPanel .code-block::-webkit-scrollbar-thumb:hover {
  background: #6b7686;
}
#sqlPanel .sql-keyword { color: #93c5d6; font-weight: 800; }
#sqlPanel .sql-function { color: #b9b1d6; font-weight: 750; }
#sqlPanel .sql-identifier { color: #dce4ef; }
#sqlPanel .sql-number { color: #d9b47f; }
#sqlPanel .sql-param { color: #d9a9bd; font-weight: 800; }
#sqlPanel .sql-string { color: #a9d3b2; }
#sqlPanel .sql-comment { color: #8f9bad; font-style: italic; }
#sqlPanel .code-http-method { color: #93c5fd; font-weight: 850; }
#sqlPanel .code-curl { color: #7dd3fc; font-weight: 850; }
#sqlPanel .code-flag { color: #c4b5fd; font-weight: 760; }
#sqlPanel .code-header { color: #f0c987; font-weight: 780; }
#sqlPanel .code-json-key { color: #8dd3c7; font-weight: 780; }
#sqlPanel .code-json-string { color: #b7d99a; }
#sqlPanel .code-placeholder { color: #f0a6ca; font-weight: 820; }
#sqlPanel .code-punct { color: #7f8ca3; }
#sqlPanel .request-section {
  margin-top: 26px;
  padding-top: 24px;
  border-top: 1px solid #e5e7eb;
}
#sqlPanel .request-section-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
#sqlPanel .request-section-head h3 {
  margin: 0;
  color: #1f2937;
  font-size: 18px;
  letter-spacing: 0;
}
#sqlPanel .request-section-head p {
  margin: 6px 0 0;
  color: #64748b;
  font-size: 13px;
}
#sqlPanel .request-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 360px), 1fr));
  align-items: stretch;
  gap: 18px;
  margin-top: 16px;
}
#sqlPanel .request-panel {
  --sql-accent: #52677a;
  --sql-accent-2: #6f7f8e;
  --sql-soft: #fbfcfd;
  --sql-line: #dfe7ec;
  --sql-tint: rgba(82, 103, 122, 0.07);
  position: relative;
  overflow: hidden;
  border: 1px solid var(--sql-line);
  border-left: 2px solid #d7e2e8;
  border-radius: 14px;
  background: #ffffff;
  box-shadow: 0 5px 16px rgba(15, 23, 42, 0.035);
  box-sizing: border-box;
  min-height: 100%;
  padding: 16px;
  display: flex;
  flex-direction: column;
}
#sqlPanel .request-panel::before {
  content: none;
}
#sqlPanel .request-head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  padding-right: 0;
  order: 1;
}
#sqlPanel .method-badge {
  flex: 0 0 auto;
  border-radius: 999px;
  padding: 5px 10px;
  border: 1px solid var(--sql-line);
  color: var(--sql-accent);
  background: #ffffff;
  font-size: 12px;
  font-weight: 900;
  letter-spacing: 0;
}
#sqlPanel .request-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 15px;
  font-weight: 900;
  color: #1f2937;
  line-height: 1.35;
}
#sqlPanel .request-endpoint-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 8px 0 10px;
  order: 2;
}
#sqlPanel .request-endpoint {
  display: block;
  margin: 0;
  min-width: 0;
  max-width: 100%;
  border: 1px solid var(--sql-line);
  border-radius: 10px;
  background: #fbfcfd;
  padding: 8px 10px;
  color: var(--sql-accent);
  font-family: "JetBrains Mono", "Cascadia Code", "SFMono-Regular", "Menlo", "Consolas", "Liberation Mono", monospace;
  font-size: 12px;
  line-height: 1.55;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  overflow-wrap: normal;
  word-break: normal;
}
#sqlPanel .request-env-inline {
  display: grid;
  grid-template-columns: minmax(150px, 220px) minmax(0, 1fr);
  gap: 8px;
  align-items: center;
  border: 1px solid var(--sql-line);
  border-radius: 10px;
  background: #ffffff;
  padding: 7px;
  max-width: 100%;
}
#sqlPanel .request-env-inline select,
#sqlPanel .request-resolved-url {
  width: 100%;
  min-width: 0;
  border: 1px solid var(--sql-line);
  border-radius: 8px;
  background: #fbfcfd;
  color: #334155;
  padding: 7px 8px;
  font-size: 12px;
}
#sqlPanel .request-resolved-url {
  display: block;
  font-family: "JetBrains Mono", "Cascadia Code", "SFMono-Regular", "Menlo", "Consolas", "Liberation Mono", monospace;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
#sqlPanel .request-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 12px 0 0;
  padding: 0;
  list-style: none;
  order: 4;
}
#sqlPanel .request-meta li {
  border: 1px solid var(--sql-line);
  border-radius: 999px;
  padding: 4px 8px;
  background: #ffffff;
  color: #475569;
  font-size: 12px;
  font-weight: 700;
}
#sqlPanel .request-details {
  margin-top: 12px;
  border: 0;
  border-radius: 12px;
  background: transparent;
  overflow: hidden;
  order: 5;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
}
#sqlPanel .request-details summary {
  display: none;
}
#sqlPanel .request-details summary::-webkit-details-marker {
  display: none;
}
#sqlPanel .request-details > .sql-copy-btn.request-copy-btn {
  position: static;
  inset: auto;
  align-self: flex-end;
  margin: 0 0 8px auto;
  z-index: auto;
}
#sqlPanel .request-block {
  display: block;
  margin: 0;
  box-sizing: border-box;
  border-radius: 12px;
  width: 100%;
  height: 100%;
  max-height: none;
  min-height: 100%;
  overflow: auto;
  white-space: pre;
  flex: 1 1 auto;
}
#sqlPanel .request-assertions,
#sqlPanel .request-panel > ul:not(.request-meta) {
  margin: 12px 0 0;
  padding-left: 18px;
  color: #334155;
  font-size: 13px;
  line-height: 1.65;
  order: 3;
}
#sqlPanel .request-assertions li + li,
#sqlPanel .request-panel > ul:not(.request-meta) li + li {
  margin-top: 3px;
}
#sqlPanel .request-runner {
  margin-top: 12px;
  border: 1px solid var(--sql-line);
  border-radius: 12px;
  background: #fbfcfd;
  overflow: hidden;
  order: 6;
}
#sqlPanel .request-runner summary {
  padding: 10px 12px;
  color: var(--sql-accent);
  font-size: 13px;
  font-weight: 900;
  cursor: pointer;
  list-style: none;
}
#sqlPanel .request-runner summary::-webkit-details-marker {
  display: none;
}
#sqlPanel .request-runner[open] summary {
  border-bottom: 1px solid var(--sql-line);
}
#sqlPanel .request-runner-note {
  margin: 10px 12px 0;
  border: 1px solid var(--sql-line);
  border-radius: 9px;
  background: #ffffff;
  color: #64748b;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 1.55;
}
#sqlPanel .request-runner-grid {
  display: grid;
  grid-template-columns: 86px 170px 104px minmax(260px, 1fr) repeat(4, minmax(82px, 0.35fr));
  gap: 10px;
  padding: 12px;
}
#sqlPanel .request-env-field select {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", Arial, sans-serif;
  font-weight: 850;
}
#sqlPanel .request-runner label,
#sqlPanel .request-editor-label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: #475569;
  font-size: 12px;
  font-weight: 800;
}
#sqlPanel .request-runner input,
#sqlPanel .request-runner select,
#sqlPanel .request-runner textarea {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--sql-line);
  border-radius: 9px;
  padding: 8px 9px;
  background: #ffffff;
  color: #1f2937;
  font: 12px/1.5 "JetBrains Mono", "Cascadia Code", "SFMono-Regular", "Menlo", "Consolas", "Liberation Mono", monospace;
  outline: none;
}
#sqlPanel .request-runner input:focus,
#sqlPanel .request-runner select:focus,
#sqlPanel .request-runner textarea:focus {
  border-color: var(--sql-accent);
  box-shadow: 0 0 0 3px var(--sql-tint);
}
#sqlPanel .request-runner input[readonly] {
  background: #f8fafc;
  color: #64748b;
}
#sqlPanel .request-runner .request-input-error {
  border-color: #d9a3a3;
  box-shadow: 0 0 0 3px rgba(159, 64, 64, 0.09);
}
#sqlPanel .request-editor-label {
  padding: 0 12px 12px;
}
#sqlPanel .request-runner-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 0 12px 12px;
}
#sqlPanel .request-runner .sql-copy-btn {
  position: static;
  right: auto;
  top: auto;
  margin-left: 0;
  min-height: 34px;
}
#sqlPanel .request-stop-btn:not(:disabled) {
  border-color: #d9a3a3;
  color: #9f4040;
}
#sqlPanel .request-runner-output {
  margin: 0 12px 12px;
  max-height: 260px;
  overflow: auto;
  border-radius: 10px;
  background: #111827;
  color: #d8dee9;
  padding: 10px;
  font: 12px/1.55 "JetBrains Mono", "Cascadia Code", "SFMono-Regular", "Menlo", "Consolas", "Liberation Mono", monospace;
  white-space: pre-wrap;
}
#sqlPanel .tracking-verifier {
  margin: 0 0 26px;
  padding: 18px 0 22px;
  border-top: 1px solid #dbe5e2;
  border-bottom: 1px solid #dbe5e2;
  scroll-margin-top: 76px;
}
#sqlPanel .tracking-verifier-head {
  display: block;
}
#sqlPanel .tracking-verifier-head > div:first-child {
  min-width: 0;
}
#sqlPanel .tracking-verifier-title {
  margin: 0;
  color: #1f2937;
  font-size: 18px;
  letter-spacing: 0;
}
#sqlPanel .tracking-verifier-subtitle {
  margin: 5px 0 0;
  color: #64748b;
  font-size: 13px;
}
#sqlPanel .tracking-controls {
  display: flex;
  align-items: flex-end;
  gap: 10px;
  flex-wrap: wrap;
  max-width: 100%;
  margin-top: 14px;
}
#sqlPanel .tracking-controls label {
  display: flex;
  flex-direction: column;
  gap: 5px;
  color: #475569;
  font-size: 12px;
  font-weight: 750;
}
#sqlPanel .tracking-controls input {
  box-sizing: border-box;
  min-height: 38px;
  border: 1px solid #cfdcd8;
  border-radius: 7px;
  background: #ffffff;
  color: #1f2937;
  padding: 7px 9px;
  font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}
#sqlPanel .tracking-run-btn {
  min-height: 38px;
  border: 1px solid #315f6b;
  border-radius: 7px;
  background: #315f6b;
  color: #ffffff;
  padding: 8px 14px;
  font-size: 13px;
  font-weight: 800;
  cursor: pointer;
  white-space: nowrap;
}
#sqlPanel .tracking-run-btn:hover:not(:disabled) {
  background: #244e58;
}
#sqlPanel .tracking-run-btn:disabled {
  cursor: wait;
  opacity: 0.65;
}
#sqlPanel .tracking-run-btn[data-empty="1"]:disabled {
  cursor: not-allowed;
}
#sqlPanel .tracking-status {
  min-height: 22px;
  margin: 12px 0 0;
  color: #52616b;
  font-size: 13px;
  line-height: 1.55;
}
#sqlPanel .tracking-status[data-tone="error"] { color: #9f4040; }
#sqlPanel .tracking-status[data-tone="success"] { color: #2f6b55; }
#sqlPanel .tracking-result-wrap {
  margin-top: 10px;
  overflow-x: auto;
  border: 1px solid #dce5e2;
  border-radius: 7px;
}
#sqlPanel .tracking-result-table {
  width: 100%;
  min-width: 1050px;
  border-collapse: collapse;
  table-layout: fixed;
  background: #ffffff;
  font-size: 12px;
}
#sqlPanel .tracking-result-table th,
#sqlPanel .tracking-result-table td {
  border-bottom: 1px solid #e6ecea;
  padding: 9px 10px;
  text-align: left;
  vertical-align: top;
  overflow-wrap: anywhere;
  line-height: 1.5;
}
#sqlPanel .tracking-result-table th {
  background: #f5f8f7;
  color: #475569;
  font-weight: 850;
  white-space: nowrap;
}
#sqlPanel .tracking-result-table tbody tr:last-child td { border-bottom: 0; }
#sqlPanel .tracking-event-name {
  display: block;
  color: #1f2937;
  font-family: "JetBrains Mono", "SFMono-Regular", Menlo, Consolas, monospace;
  font-size: 11px;
}
#sqlPanel .tracking-event-label { display: block; margin-top: 2px; color: #64748b; }
#sqlPanel .tracking-result-pass { color: #2f6b55; font-weight: 800; }
#sqlPanel .tracking-result-no-data { color: #8a5a23; font-weight: 800; }
#sqlPanel .tracking-result-issue { color: #9f4040; font-weight: 800; }
@media (max-width: 860px) {
  #sqlPanel .request-grid {
    grid-template-columns: 1fr;
  }
  #sqlPanel .request-runner-grid {
    grid-template-columns: 1fr 1fr;
  }
  #sqlPanel .request-env-inline {
    grid-template-columns: 1fr;
  }
  #sqlPanel .request-url-field {
    grid-column: 1 / -1;
  }
  #sqlPanel .tracking-controls,
  #sqlPanel .tracking-controls label,
  #sqlPanel .tracking-controls input,
  #sqlPanel .tracking-run-btn {
    width: 100%;
  }
}
`

const TESTCASE_SQL_PANEL_ENHANCER_SCRIPT = `
<script data-agent-sql-panel-enhancer="1">
(function(){
  /* agent-sql-panel-enhancer-js */
  var newbieTrackingDefinitions = ${JSON.stringify(NEWBIE_TRACKING_EVENTS)};
  function escapeHtml(text) {
    return String(text || '').replace(/[&<>"']/g, function(ch) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
    });
  }
  function tokenSuffix(index) {
    var n = Number(index) + 1;
    var out = '';
    while (n > 0) {
      n -= 1;
      out = String.fromCharCode(65 + (n % 26)) + out;
      n = Math.floor(n / 26);
    }
    return out || 'A';
  }
  function tokenFor(prefix, index) {
    return '__' + prefix + '_' + tokenSuffix(index) + '__';
  }
  function restoreTokens(raw, prefix, placeholders) {
    placeholders.forEach(function(html, index) {
      raw = raw.split(tokenFor(prefix, index)).join(html);
    });
    return raw;
  }
  function highlightSql(text) {
    var raw = escapeHtml(text);
    var placeholders = [];
    function hold(html) {
      var token = tokenFor('AGENTSQLHOLD', placeholders.length);
      placeholders.push(html);
      return token;
    }
    raw = raw.replace(/(--.*?$)/gm, function(m) {
      return hold('<span class="sql-comment">' + m + '</span>');
    });
    raw = raw.replace(/('(?:''|[^'])*')/g, function(m) {
      return hold('<span class="sql-string">' + m + '</span>');
    });
    raw = raw.replace(/(:[A-Za-z_][A-Za-z0-9_]*)\\b/g, '<span class="sql-param">$1</span>');
    raw = raw.replace(/\\b(SELECT|FROM|WHERE|AND|OR|JOIN|LEFT|RIGHT|INNER|OUTER|ON|ORDER|BY|GROUP|HAVING|LIMIT|OFFSET|AS|IN|EXISTS|NOT|NULL|IS|DESC|ASC|CASE|WHEN|THEN|ELSE|END|DISTINCT|UNION|ALL)\\b/g, '<span class="sql-keyword">$1</span>');
    raw = raw.replace(/\\b(COUNT|SUM|AVG|MIN|MAX|COALESCE|IFNULL|DATE_FORMAT|NOW|CURDATE|JSON_EXTRACT)\\b(?=\\s*\\()/g, '<span class="sql-function">$1</span>');
    raw = raw.replace(/\\b(\\d+(?:\\.\\d+)?)\\b/g, '<span class="sql-number">$1</span>');
    return restoreTokens(raw, 'AGENTSQLHOLD', placeholders);
  }
  function highlightCode(text) {
    var raw = escapeHtml(text);
    var placeholders = [];
    function hold(html) {
      var token = tokenFor('AGENTCODEHOLD', placeholders.length);
      placeholders.push(html);
      return token;
    }
    raw = raw.replace(/(&quot;(?:jsonrpc|method|params|userId|brandType|bizKey|source|id|days|reason|refundOrderNo|prizeId|prizeDetailId|traceId|token|uid|Content-Type|Authorization|X-User-Id|X-Trace-Id)[A-Za-z0-9_-]*&quot;)(\\s*:)/g, function(_, key, punct) {
      return hold('<span class="code-json-key">' + key + '</span>') + hold('<span class="code-punct">' + punct + '</span>');
    });
    raw = raw.replace(/(&quot;[^&\\n]*\\{\\{[^&\\n]+\\}\\}[^&\\n]*&quot;)/g, function(m) {
      return hold('<span class="code-placeholder">' + m + '</span>');
    });
    raw = raw.replace(/(\\{\\{[A-Za-z0-9_:-]+\\}\\})/g, function(m) {
      return hold('<span class="code-placeholder">' + m + '</span>');
    });
    raw = raw.replace(/(&quot;[^&\\n]*&quot;)/g, function(m) {
      return hold('<span class="code-json-string">' + m + '</span>');
    });
    raw = raw.replace(/\\b(curl)\\b/g, function(m) {
      return hold('<span class="code-curl">' + m + '</span>');
    });
    raw = raw.replace(/\\b(GET|POST|PUT|PATCH|DELETE)\\b/g, function(m) {
      return hold('<span class="code-http-method">' + m + '</span>');
    });
    raw = raw.replace(/(--(?:location|request|header|data-raw|url|compressed)\\b)/g, function(m) {
      return hold('<span class="code-flag">' + m + '</span>');
    });
    raw = raw.replace(/\\b(Content-Type|Authorization|X-User-Id|X-Trace-Id)\\b/g, function(m) {
      return hold('<span class="code-header">' + m + '</span>');
    });
    raw = raw.replace(/\\b(true|false|null)\\b/g, function(m) {
      return hold('<span class="sql-keyword">' + m + '</span>');
    });
    raw = raw.replace(/([{}[\\](),:])/g, '<span class="code-punct">$1</span>');
    return restoreTokens(raw, 'AGENTCODEHOLD', placeholders);
  }
  function highlightSqlBlocks() {
    document.querySelectorAll('#sqlPanel .sql-details pre.code-block').forEach(function(pre) {
      if (pre.getAttribute('data-sql-highlighted') === '1') return;
      pre.setAttribute('data-plain-sql', pre.textContent || '');
      pre.innerHTML = highlightSql(pre.textContent || '');
      pre.setAttribute('data-sql-highlighted', '1');
    });
  }
  function highlightRequestBlocks() {
    document.querySelectorAll('#sqlPanel .request-details pre.request-block').forEach(function(pre) {
      if (pre.getAttribute('data-request-highlighted') === '1') return;
      pre.setAttribute('data-plain-request', pre.textContent || '');
      pre.innerHTML = highlightCode(pre.textContent || '');
      pre.setAttribute('data-request-highlighted', '1');
    });
  }
  function setCopyState(button, text) {
    var original = button.getAttribute('data-original-text') || button.textContent;
    button.setAttribute('data-original-text', original);
    button.textContent = text;
    button.classList.add('copied');
    window.setTimeout(function(){
      button.textContent = original;
      button.classList.remove('copied');
    }, 1400);
  }
  function copyFallback(text) {
    var textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    var ok = document.execCommand('copy');
    textarea.remove();
    if (!ok) throw new Error('copy failed');
  }
  async function copyText(text, button) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        copyFallback(text);
      }
      setCopyState(button, '已复制');
    } catch (err) {
      setCopyState(button, '复制失败');
    }
  }
  function ensureCopyButtonText(button, text) {
    if (!button) return;
    if (!(button.textContent || '').trim()) button.textContent = text || '复制';
    if (!button.getAttribute('data-original-text')) button.setAttribute('data-original-text', button.textContent || text || '复制');
  }
  function bindCopyButton(button, getText) {
    if (!button || button.getAttribute('data-copy-bound') === '1') return;
    ensureCopyButtonText(button, '复制');
    button.setAttribute('data-copy-bound', '1');
    button.addEventListener('click', function(event){
      event.preventDefault();
      event.stopPropagation();
      copyText(getText(), button);
    });
  }
  function requestRunnerHtml() {
    return [
      '<details class="request-runner">',
      '<summary>接口调试 / 压测</summary>',
      '<div class="request-runner-note">读取本地默认值后会自动替换网关、token 和常用参数；内部 MQ/Dubbo 默认不启用通用压测。</div>',
      '<div class="request-runner-grid">',
      '<label>协议<input class="request-protocol" type="text" value="HTTP" readonly /></label>',
      '<label class="request-env-field">环境<select class="request-env"><option value="sit">sit</option><option value="uat">uat</option><option value="pro">pro</option></select></label>',
      '<label>Method<select class="request-method"><option>GET</option><option selected>POST</option><option>PUT</option><option>PATCH</option><option>DELETE</option></select></label>',
      '<label class="request-url-field">URL<input class="request-url" type="text" placeholder="替换 {{gateway}} 后发送" /></label>',
      '<label>并发<input class="request-concurrency" type="number" min="1" max="50" value="1" /></label>',
      '<label>总请求<input class="request-total" type="number" min="1" max="1000" value="10" /></label>',
      '<label>间隔 ms<input class="request-interval" type="number" min="0" max="60000" value="0" /></label>',
      '<label>超时 ms<input class="request-timeout" type="number" min="500" max="120000" value="30000" /></label>',
      '</div>',
      '<label class="request-editor-label">Headers JSON<textarea class="request-headers-editor" rows="4" spellcheck="false"></textarea></label>',
      '<label class="request-editor-label">Body<textarea class="request-body-editor" rows="7" spellcheck="false"></textarea></label>',
      '<div class="request-runner-actions">',
      '<button type="button" class="sql-copy-btn request-send-btn">发送一次</button>',
      '<button type="button" class="sql-copy-btn request-load-btn">开始压测</button>',
      '<button type="button" class="sql-copy-btn request-stop-btn" disabled>停止</button>',
      '<button type="button" class="sql-copy-btn request-result-copy-btn">复制结果</button>',
      '</div>',
      '<pre class="request-runner-output" aria-live="polite">等待执行</pre>',
      '</details>'
    ].join('');
  }
  function ensureRequestRunner(panel) {
    var runner = panel.querySelector('.request-runner');
    if (runner) return runner;
    var pre = panel.querySelector('.request-details pre.request-block, .request-details pre, pre.request-block');
    if (!pre || !/\\bcurl\\b/i.test(pre.getAttribute('data-plain-request') || pre.textContent || '')) return null;
    var template = document.createElement('template');
    template.innerHTML = requestRunnerHtml();
    runner = template.content.firstElementChild;
    var detail = panel.querySelector('.request-details');
    if (detail && detail.parentElement) {
      detail.insertAdjacentElement('afterend', runner);
    } else {
      panel.appendChild(runner);
    }
    return runner;
  }
  function shellWords(text) {
    var normalized = String(text || '').replace(/\\\\\\r?\\n/g, ' ');
    var out = [];
    var cur = '';
    var quote = '';
    for (var i = 0; i < normalized.length; i += 1) {
      var ch = normalized[i];
      if (quote) {
        if (ch === quote) {
          quote = '';
        } else if (quote === '"' && ch === '\\\\' && i + 1 < normalized.length) {
          cur += normalized[i + 1];
          i += 1;
        } else {
          cur += ch;
        }
        continue;
      }
      if (/\\s/.test(ch)) {
        if (cur) {
          out.push(cur);
          cur = '';
        }
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        continue;
      }
      if (ch === '\\\\' && i + 1 < normalized.length) {
        cur += normalized[i + 1];
        i += 1;
        continue;
      }
      cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  }
  function parseCurlRequest(text) {
    var words = shellWords(text);
    var req = { method: 'GET', url: '', headers: {}, body: '' };
    for (var i = 0; i < words.length; i += 1) {
      var word = words[i];
      if (word === '--request' || word === '-X') {
        req.method = String(words[i + 1] || req.method).toUpperCase();
        i += 1;
      } else if (word.indexOf('--request=') === 0) {
        req.method = String(word.slice(10) || req.method).toUpperCase();
      } else if (word === '--url') {
        req.url = words[i + 1] || req.url;
        i += 1;
      } else if (word.indexOf('--url=') === 0) {
        req.url = word.slice(6) || req.url;
      } else if (word === '--header' || word === '-H') {
        var header = words[i + 1] || '';
        var splitAt = header.indexOf(':');
        if (splitAt > 0) req.headers[header.slice(0, splitAt).trim()] = header.slice(splitAt + 1).trim();
        i += 1;
      } else if (word.indexOf('--header=') === 0) {
        var inlineHeader = word.slice(9);
        var inlineSplitAt = inlineHeader.indexOf(':');
        if (inlineSplitAt > 0) req.headers[inlineHeader.slice(0, inlineSplitAt).trim()] = inlineHeader.slice(inlineSplitAt + 1).trim();
      } else if (word === '--data-raw' || word === '--data' || word === '--data-binary' || word === '-d') {
        req.body = words[i + 1] || '';
        if (!req.method || req.method === 'GET') req.method = 'POST';
        i += 1;
      } else if (word.indexOf('--data-raw=') === 0 || word.indexOf('--data=') === 0 || word.indexOf('--data-binary=') === 0) {
        req.body = word.slice(word.indexOf('=') + 1);
        if (!req.method || req.method === 'GET') req.method = 'POST';
      } else if (!req.url && (/^https?:\\/\\//i.test(word) || /^\\{\\{[^}]+\\}\\}/.test(word) || /^\\//.test(word))) {
        req.url = word;
      }
    }
    return req;
  }
  function requestProxyUrl() {
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') return '/api/http-request/send';
    return 'http://127.0.0.1:8787/api/http-request/send';
  }
  function requestDefaultsUrl() {
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') return '/api/http-request/defaults';
    return 'http://127.0.0.1:8787/api/http-request/defaults';
  }
  var requestRunnerDefaultsPromise = null;
  var requestRunnerFallbackEnvironments = {
    sit: { gateway: 'https://sit-lens.leoao.com', label: 'sit - https://sit-lens.leoao.com' },
    uat: { gateway: 'https://uat-lens.leoao.com', label: 'uat - https://uat-lens.leoao.com' },
    pro: { gateway: 'https://lens.leoao.com', label: 'pro - https://lens.leoao.com' }
  };
  function loadRequestRunnerDefaults() {
    if (requestRunnerDefaultsPromise) return requestRunnerDefaultsPromise;
    requestRunnerDefaultsPromise = fetch(requestDefaultsUrl())
      .then(function(response){ return response.ok ? response.json() : { defaults: {} }; })
      .then(function(json){ return json && json.defaults && typeof json.defaults === 'object' ? json.defaults : {}; })
      .catch(function(){ return {}; });
    return requestRunnerDefaultsPromise;
  }
  function normalizedRequestDefaults(defaults) {
    defaults = defaults && typeof defaults === 'object' ? defaults : {};
    var environments = Object.assign({}, requestRunnerFallbackEnvironments);
    Object.keys(defaults.environments && typeof defaults.environments === 'object' ? defaults.environments : {}).forEach(function(name) {
      var env = defaults.environments[name];
      if (env && typeof env === 'object') environments[name] = Object.assign({}, environments[name] || {}, env);
    });
    return {
      activeEnv: defaults.activeEnv || 'sit',
      environments: environments,
      placeholders: defaults.placeholders && typeof defaults.placeholders === 'object' ? defaults.placeholders : {},
      protocolPolicy: defaults.protocolPolicy && typeof defaults.protocolPolicy === 'object' ? defaults.protocolPolicy : {}
    };
  }
  function activeDefaults(defaults, selectedEnvName) {
    defaults = normalizedRequestDefaults(defaults);
    var envName = selectedEnvName || defaults.activeEnv || 'sit';
    var env = defaults.environments && defaults.environments[envName] && typeof defaults.environments[envName] === 'object'
      ? defaults.environments[envName]
      : {};
    var placeholders = Object.assign(
      {},
      defaults.placeholders || {},
      env.placeholders && typeof env.placeholders === 'object' ? env.placeholders : {}
    );
    if (env.gateway) placeholders.gateway = env.gateway;
    if (env.token) placeholders.token = env.token;
    return {
      envName: envName,
      headers: Object.assign({}, env.headers && typeof env.headers === 'object' ? env.headers : {}),
      placeholders: placeholders,
      protocolPolicy: defaults.protocolPolicy || {},
      environments: defaults.environments || {}
    };
  }
  function ensureRequestEnvControl(runner) {
    if (!runner) return null;
    var select = runner.querySelector('.request-env');
    if (select) return select;
    var grid = runner.querySelector('.request-runner-grid');
    if (!grid) return null;
    var label = document.createElement('label');
    label.className = 'request-env-field';
    label.innerHTML = '环境<select class="request-env"></select>';
    var protocolLabel = grid.querySelector('label');
    if (protocolLabel && protocolLabel.nextSibling) {
      grid.insertBefore(label, protocolLabel.nextSibling);
    } else {
      grid.insertBefore(label, grid.firstChild);
    }
    return label.querySelector('.request-env');
  }
  function requestEnvControls(panel) {
    return Array.prototype.slice.call((panel || document).querySelectorAll('.request-env'));
  }
  function compactEndpointText(text) {
    var value = String(text || '').replace(/\\s+/g, ' ').trim();
    var endpointMatch = value.match(/endpoint\\s*[:：]\\s*([^｜|\\n]+)/i);
    if (endpointMatch && endpointMatch[1]) value = endpointMatch[1].trim();
    value = value.replace(/^endpoint\\s*[:：]\\s*/i, '').replace(/（[^）]*待确认[^）]*）/g, '').trim();
    if (value.length > 120) value = value.slice(0, 117) + '...';
    return value;
  }
  function ensureInlineRequestEnvControl(panel) {
    if (!panel) return null;
    var row = panel.querySelector('.request-endpoint-row');
    if (!row) {
      var endpointText = '';
      var endpointNode = panel.querySelector('.request-endpoint');
      if (endpointNode) endpointText = endpointNode.textContent || '';
      if (!endpointText) {
        var paragraphs = Array.prototype.slice.call(panel.querySelectorAll('p'));
        var endpointParagraph = paragraphs.find(function(node) {
          return /endpoint|method|接口|path/i.test(node.textContent || '');
        });
        endpointText = endpointParagraph ? endpointParagraph.textContent || '' : '';
      }
      endpointText = compactEndpointText(endpointText);
      row = document.createElement('div');
      row.className = 'request-endpoint-row request-endpoint-row--generated';
      row.innerHTML = '<div class="request-endpoint"></div>';
      var endpointLabel = row.querySelector('.request-endpoint');
      if (endpointLabel) endpointLabel.textContent = endpointText || '接口地址待确认';
      var anchor = panel.querySelector('.request-details, .request-runner, .request-assertions, .request-meta');
      if (anchor && anchor.parentElement) {
        anchor.parentElement.insertBefore(row, anchor);
      } else {
        panel.appendChild(row);
      }
    }
    var existing = row.querySelector('.request-env-inline');
    if (existing) return existing.querySelector('.request-env');
    var wrap = document.createElement('div');
    wrap.className = 'request-env-inline';
    wrap.innerHTML = '<select class="request-env request-env--inline" aria-label="接口环境"></select><span class="request-resolved-url"></span>';
    row.appendChild(wrap);
    return wrap.querySelector('.request-env');
  }
  function updateRequestEnvOptions(select, defaultsRaw) {
    if (!select) return;
    var defaults = normalizedRequestDefaults(defaultsRaw);
    var current = select.value || defaults.activeEnv || 'sit';
    select.innerHTML = '';
    Object.keys(defaults.environments).forEach(function(name) {
      var env = defaults.environments[name] || {};
      var gateway = env.gateway || '';
      var option = document.createElement('option');
      option.value = name;
      option.textContent = name + (gateway ? ' - ' + gateway : '');
      select.appendChild(option);
    });
    select.value = defaults.environments[current] ? current : (defaults.activeEnv || 'sit');
  }
  function updateAllRequestEnvOptions(panel, defaultsRaw, selectedEnvName) {
    requestEnvControls(panel).forEach(function(select) {
      updateRequestEnvOptions(select, defaultsRaw);
      if (selectedEnvName) select.value = selectedEnvName;
    });
  }
  function requestNowTokens() {
    var now = new Date();
    return {
      timestamp: String(Date.now()),
      isoDate: now.toISOString(),
      date: now.toISOString().slice(0, 10)
    };
  }
  function resolveTemplateValue(value, placeholders) {
    var merged = Object.assign({}, requestNowTokens(), placeholders || {});
    return String(value == null ? '' : value).replace(/\\{\\{\\s*([A-Za-z0-9_:-]+)\\s*\\}\\}/g, function(full, name) {
      if (Object.prototype.hasOwnProperty.call(merged, name) && merged[name] != null && String(merged[name]) !== '') return String(merged[name]);
      return full;
    });
  }
  function resolveTemplateObject(raw, placeholders) {
    var out = {};
    Object.keys(raw || {}).forEach(function(key) {
      out[key] = resolveTemplateValue(raw[key], placeholders);
    });
    return out;
  }
  function panelTextWithoutRunner(panel) {
    if (!panel) return '';
    var clone = panel.cloneNode(true);
    clone.querySelectorAll('.request-runner').forEach(function(node){ node.remove(); });
    return clone.textContent || '';
  }
  function detectRequestProtocol(panel, parsed, requestText) {
    var text = [
      panelTextWithoutRunner(panel),
      requestText || '',
      parsed && parsed.url ? parsed.url : '',
      parsed && parsed.body ? parsed.body : ''
    ].join('\\n').toLowerCase();
    if (/\\bdubbo\\b|rpc\\s*\\/|\\bgrpc\\b/.test(text)) return 'dubbo';
    if (/\\bmq\\b|内部事件|rocketmq|kafka|topic|tag_|\\/mq\\//i.test(text)) return 'mq';
    if (/mock/.test(text)) return 'mock';
    return 'http';
  }
  function protocolPolicy(defaults, protocol) {
    var policy = defaults.protocolPolicy && defaults.protocolPolicy[protocol] ? defaults.protocolPolicy[protocol] : null;
    if (policy) return policy;
    if (protocol === 'mq' || protocol === 'dubbo') return { allowSend: protocol === 'mq', allowLoad: false, note: '内部链路不能用通用 HTTP Runner 直接压测。' };
    return { allowSend: true, allowLoad: true, note: '' };
  }
  function clampNumber(value, min, max, fallback) {
    var n = Number(value);
    if (!Number.isFinite(n)) n = fallback;
    return Math.max(min, Math.min(max, Math.floor(n)));
  }
  function prettyJson(value) {
    try {
      return JSON.stringify(value, null, 2);
    } catch (e) {
      return String(value == null ? '' : value);
    }
  }
  function parseRunnerHeaders(panel) {
    var textarea = panel.querySelector('.request-headers-editor');
    var text = textarea ? String(textarea.value || '').trim() : '';
    if (!text) return {};
    var parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Headers 必须是 JSON 对象');
    return parsed;
  }
  function validateRunnerHeaders(panel) {
    var textarea = panel.querySelector('.request-headers-editor');
    if (!textarea) return true;
    try {
      parseRunnerHeaders(panel);
      textarea.classList.remove('request-input-error');
      textarea.title = '';
      return true;
    } catch (error) {
      textarea.classList.add('request-input-error');
      textarea.title = error && error.message ? error.message : 'Headers JSON 格式不正确';
      return false;
    }
  }
  function runnerPayload(panel) {
    var method = panel.querySelector('.request-method');
    var url = panel.querySelector('.request-url');
    var body = panel.querySelector('.request-body-editor');
    var timeout = panel.querySelector('.request-timeout');
    var targetUrl = url ? String(url.value || '').trim() : '';
    if (!targetUrl) throw new Error('请先填写 URL');
    if (/\\{\\{[^}]+\\}\\}/.test(targetUrl)) throw new Error('URL 仍有占位符，请先替换真实参数');
    var parsedHeaders = parseRunnerHeaders(panel);
    var requestBody = body ? body.value : '';
    var unresolvedParts = [];
    if (/\\{\\{[^}]+\\}\\}/.test(JSON.stringify(parsedHeaders))) unresolvedParts.push('Headers');
    if (/\\{\\{[^}]+\\}\\}/.test(String(requestBody || ''))) unresolvedParts.push('Body');
    if (unresolvedParts.length) throw new Error(unresolvedParts.join('、') + ' 仍有占位符，请先替换 token、用户或业务参数');
    return {
      method: method ? method.value : 'GET',
      url: targetUrl,
      headers: parsedHeaders,
      body: requestBody,
      timeoutMs: clampNumber(timeout && timeout.value, 500, 120000, 30000)
    };
  }
  function setRunnerOutput(panel, text) {
    var output = panel.querySelector('.request-runner-output');
    if (output) output.textContent = text;
  }
  function setRunnerNote(panel, text) {
    var note = panel.querySelector('.request-runner-note');
    if (note) note.textContent = text || '';
  }
  async function sendRunnerRequest(panel, signal) {
    var payload = runnerPayload(panel);
    var response = await fetch(requestProxyUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: signal
    });
    var json;
    try {
      json = await response.json();
    } catch (e) {
      json = { ok: false, error: '代理响应不是 JSON' };
    }
    if (!response.ok && json && !json.error) json.error = response.status + ' ' + response.statusText;
    return json;
  }
  function formatSingleResult(result) {
    if (!result || result.ok === false) {
      return '请求失败\\n' + (result && result.error ? result.error : '未知错误') + (result && result.durationMs != null ? '\\n耗时：' + result.durationMs + 'ms' : '');
    }
    var body = String(result.body || '');
    return [
      'HTTP ' + result.status + ' ' + (result.statusText || ''),
      (result.method || '') + ' ' + (result.target || ''),
      '耗时：' + result.durationMs + 'ms',
      '大小：' + (result.size == null ? '-' : result.size + ' bytes') + (result.clipped ? '（已截断）' : ''),
      '',
      body || '无响应体'
    ].join('\\n');
  }
  function percentile(values, p) {
    if (!values.length) return 0;
    var sorted = values.slice().sort(function(a, b){ return a - b; });
    var index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
    return sorted[index];
  }
  function loadSummary(results, startedAt, stopped, total) {
    var done = results.length;
    var okCount = results.filter(function(item){ return item.ok && Number(item.status) < 400; }).length;
    var failCount = done - okCount;
    var durations = results.map(function(item){ return Number(item.durationMs || 0); }).filter(function(item){ return item >= 0; });
    var elapsed = Math.max(1, Date.now() - startedAt);
    var statuses = {};
    var errors = [];
    results.forEach(function(item) {
      var key = item && item.ok ? String(item.status || '-') : 'ERR';
      statuses[key] = (statuses[key] || 0) + 1;
      if (item && item.ok === false && item.error && errors.length < 5) errors.push(item.error);
      if (item && item.ok && Number(item.status) >= 400 && errors.length < 5) errors.push('HTTP ' + item.status);
    });
    var avg = durations.length ? Math.round(durations.reduce(function(sum, n){ return sum + n; }, 0) / durations.length) : 0;
    var stateText = stopped ? (done >= Number(total || 0) ? '已完成' : '已停止') : '执行中';
    return [
      stateText + '：' + done + ' 个结果',
      '成功/失败：' + okCount + '/' + failCount,
      'QPS：' + (done / (elapsed / 1000)).toFixed(2),
      '耗时 ms：avg ' + avg + ' / p50 ' + percentile(durations, 0.5) + ' / p95 ' + percentile(durations, 0.95) + ' / min ' + (durations.length ? Math.min.apply(Math, durations) : 0) + ' / max ' + (durations.length ? Math.max.apply(Math, durations) : 0),
      '状态码：' + Object.keys(statuses).sort().map(function(key){ return key + '=' + statuses[key]; }).join(', '),
      errors.length ? '最近错误：\\n- ' + errors.join('\\n- ') : '最近错误：无'
    ].join('\\n');
  }
  async function delay(ms) {
    if (ms <= 0) return;
    await new Promise(function(resolve){ window.setTimeout(resolve, ms); });
  }
  async function runLoadTest(panel) {
    var state = panel.__requestRunnerState || (panel.__requestRunnerState = {});
    if (state.running) return;
    var loadButton = panel.querySelector('.request-load-btn');
    var stopButton = panel.querySelector('.request-stop-btn');
    var sendButton = panel.querySelector('.request-send-btn');
    var concurrency = clampNumber(panel.querySelector('.request-concurrency') && panel.querySelector('.request-concurrency').value, 1, 50, 1);
    var total = clampNumber(panel.querySelector('.request-total') && panel.querySelector('.request-total').value, 1, 1000, 10);
    var intervalMs = clampNumber(panel.querySelector('.request-interval') && panel.querySelector('.request-interval').value, 0, 60000, 0);
    runnerPayload(panel);
    state.running = true;
    state.stop = false;
    state.controllers = [];
    var startedAt = Date.now();
    var results = [];
    var nextIndex = 0;
    if (loadButton) loadButton.disabled = true;
    if (sendButton) sendButton.disabled = true;
    if (stopButton) stopButton.disabled = false;
    setRunnerOutput(panel, '压测开始：并发 ' + concurrency + '，总请求 ' + total + '，间隔 ' + intervalMs + 'ms');
    async function worker() {
      while (!state.stop && nextIndex < total) {
        nextIndex += 1;
        var controller = new AbortController();
        state.controllers.push(controller);
        var requestStartedAt = Date.now();
        var result = await sendRunnerRequest(panel, controller.signal).catch(function(error) {
          var aborted = error && error.name === 'AbortError';
          return { ok: false, error: aborted ? '请求已停止' : (error && error.message ? error.message : String(error)), durationMs: Date.now() - requestStartedAt };
        });
        state.controllers = state.controllers.filter(function(item){ return item !== controller; });
        results.push(result);
        setRunnerOutput(panel, loadSummary(results, startedAt, state.stop || results.length >= total, total));
        if (intervalMs > 0 && !state.stop) await delay(intervalMs);
      }
    }
    try {
      var workers = [];
      for (var i = 0; i < Math.min(concurrency, total); i += 1) workers.push(worker());
      await Promise.all(workers);
      setRunnerOutput(panel, loadSummary(results, startedAt, true, total));
    } finally {
      state.running = false;
      state.controllers = [];
      if (loadButton) loadButton.disabled = false;
      if (sendButton) sendButton.disabled = false;
      if (stopButton) stopButton.disabled = true;
    }
  }
  function setupRequestRunner(panel) {
    if (!panel || panel.getAttribute('data-request-runner-bound') === '1') return;
    var pre = panel.querySelector('.request-details pre.request-block, .request-details pre, pre.request-block');
    if (!pre || !/\\bcurl\\b/i.test(pre.getAttribute('data-plain-request') || pre.textContent || '')) return;
    var runner = ensureRequestRunner(panel);
    if (!runner) return;
    panel.setAttribute('data-request-runner-bound', '1');
    var rawRequestText = pre.getAttribute('data-plain-request') || pre.textContent || '';
    var parsed = parseCurlRequest(rawRequestText);
    var method = panel.querySelector('.request-method');
    var protocolInput = panel.querySelector('.request-protocol');
    var envSelect = ensureRequestEnvControl(runner);
    ensureInlineRequestEnvControl(panel);
    var url = panel.querySelector('.request-url');
    var headers = panel.querySelector('.request-headers-editor');
    var body = panel.querySelector('.request-body-editor');
    var protocol = detectRequestProtocol(panel, parsed, rawRequestText);
    if (protocolInput) protocolInput.value = protocol.toUpperCase();
    if (method && parsed.method) {
      var known = Array.prototype.some.call(method.options, function(option){ return option.value === parsed.method; });
      if (!known) method.appendChild(new Option(parsed.method, parsed.method));
      method.value = parsed.method;
    }
    if (url) url.value = parsed.url || '';
    if (headers) headers.value = prettyJson(parsed.headers || {});
    if (body) body.value = parsed.body || '';
    var sendButton = panel.querySelector('.request-send-btn');
    var loadButton = panel.querySelector('.request-load-btn');
    var stopButton = panel.querySelector('.request-stop-btn');
    var copyResultButton = panel.querySelector('.request-result-copy-btn');
    function resolvedRequestText(defaults) {
      return resolveTemplateValue(rawRequestText, defaults.placeholders);
    }
    function applyRunnerDefaults(defaultsRaw, selectedEnvName) {
      updateAllRequestEnvOptions(panel, defaultsRaw, selectedEnvName);
      var defaults = activeDefaults(defaultsRaw, selectedEnvName || (envSelect && envSelect.value));
      requestEnvControls(panel).forEach(function(select) {
        if (select.value !== defaults.envName) select.value = defaults.envName;
      });
      var freshParsed = parseCurlRequest(rawRequestText);
      var mergedHeaders = Object.assign({}, freshParsed.headers || {}, defaults.headers || {});
      var resolvedUrl = resolveTemplateValue(freshParsed.url || '', defaults.placeholders);
      if (headers) headers.value = prettyJson(resolveTemplateObject(mergedHeaders, defaults.placeholders));
      if (url) url.value = resolvedUrl;
      if (body) body.value = resolveTemplateValue(freshParsed.body || '', defaults.placeholders);
      panel.__requestRunnerResolvedCurl = resolvedRequestText(defaults);
      var resolvedUrlLabel = panel.querySelector('.request-resolved-url');
      if (resolvedUrlLabel) {
        resolvedUrlLabel.textContent = resolvedUrl || '待补 URL';
        resolvedUrlLabel.title = resolvedUrl || '';
      }
      var policy = protocolPolicy(defaults, protocol);
      var env = defaults.environments && defaults.environments[defaults.envName] ? defaults.environments[defaults.envName] : {};
      var gateway = env && env.gateway ? env.gateway : '';
      setRunnerNote(panel, (policy.note ? policy.note + ' ' : '') + '当前环境：' + defaults.envName + (gateway ? ' · ' + gateway : '') + '；压测前请确认 token 与业务参数已替换。');
      if (sendButton) {
        sendButton.disabled = policy.allowSend === false;
        sendButton.title = policy.allowSend === false ? (policy.note || '当前协议不支持通用 HTTP 调试') : '';
      }
      if (loadButton) {
        loadButton.disabled = policy.allowLoad === false;
        loadButton.title = policy.allowLoad === false ? (policy.note || '当前协议不支持通用压测') : '';
        loadButton.textContent = policy.allowLoad === false ? '不可压测' : '开始压测';
      }
      validateRunnerHeaders(panel);
    }
    loadRequestRunnerDefaults().then(function(defaultsRaw) {
      applyRunnerDefaults(defaultsRaw);
      requestEnvControls(panel).forEach(function(select) {
        select.addEventListener('change', function() {
          applyRunnerDefaults(defaultsRaw, select.value);
        });
      });
    });
    if (headers) {
      headers.addEventListener('input', function(){ validateRunnerHeaders(panel); });
      validateRunnerHeaders(panel);
    }
    if (sendButton) {
      sendButton.addEventListener('click', async function(event) {
        event.preventDefault();
        var state = panel.__requestRunnerState || (panel.__requestRunnerState = {});
        if (state.singleController) state.singleController.abort();
        state.singleController = new AbortController();
        sendButton.disabled = true;
        if (stopButton) stopButton.disabled = false;
        setRunnerOutput(panel, '发送中...');
        try {
          setRunnerOutput(panel, formatSingleResult(await sendRunnerRequest(panel, state.singleController.signal)));
        } catch (error) {
          var aborted = error && error.name === 'AbortError';
          setRunnerOutput(panel, '请求失败\\n' + (aborted ? '请求已停止' : (error && error.message ? error.message : String(error))));
        } finally {
          sendButton.disabled = false;
          if (!state.running && stopButton) stopButton.disabled = true;
          state.singleController = null;
        }
      });
    }
    if (loadButton) {
      loadButton.addEventListener('click', function(event) {
        event.preventDefault();
        runLoadTest(panel).catch(function(error) {
          var state = panel.__requestRunnerState || {};
          state.running = false;
          state.controllers = [];
          if (loadButton) loadButton.disabled = false;
          if (sendButton) sendButton.disabled = false;
          if (stopButton) stopButton.disabled = true;
          setRunnerOutput(panel, '压测失败\\n' + (error && error.message ? error.message : String(error)));
        });
      });
    }
    if (stopButton) {
      stopButton.addEventListener('click', function(event) {
        event.preventDefault();
        var state = panel.__requestRunnerState || (panel.__requestRunnerState = {});
        state.stop = true;
        if (state.singleController) state.singleController.abort();
        (state.controllers || []).forEach(function(controller){ controller.abort(); });
        stopButton.disabled = true;
        setRunnerOutput(panel, '正在停止，等待已发出的请求返回...');
      });
    }
    if (copyResultButton) {
      bindCopyButton(copyResultButton, function(){
        var output = panel.querySelector('.request-runner-output');
        return output ? output.textContent || '' : '';
      });
    }
  }
  function equalizeRequestBlocks() {
    var panels = Array.prototype.slice.call(document.querySelectorAll('#sqlPanel .request-panel'))
      .filter(function(panel) { return panel.offsetParent !== null; });
    panels.forEach(function(panel) {
      var block = panel.querySelector('.request-block');
      if (!block) return;
      block.style.height = '';
      block.style.minHeight = '';
    });
    var rows = [];
    panels.forEach(function(panel) {
      var rect = panel.getBoundingClientRect();
      var row = rows.find(function(item) { return Math.abs(item.top - rect.top) <= 4; });
      if (!row) {
        row = { top: rect.top, panels: [] };
        rows.push(row);
      }
      row.panels.push(panel);
    });
    rows.forEach(function(row) {
      var height = row.panels.reduce(function(maxHeight, panel) {
        var block = panel.querySelector('.request-block');
        if (!block) return maxHeight;
        return Math.max(maxHeight, Math.ceil(block.getBoundingClientRect().height), block.scrollHeight);
      }, 0);
      row.panels.forEach(function(panel) {
        var block = panel.querySelector('.request-block');
        if (!block || height <= 0) return;
        block.style.height = height + 'px';
        block.style.minHeight = height + 'px';
      });
    });
  }
  function scheduleEqualizeRequestBlocks() {
    window.requestAnimationFrame(function() {
      equalizeRequestBlocks();
      window.setTimeout(equalizeRequestBlocks, 80);
    });
  }
  function trackingVerifyUrl() {
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') return '/api/tracking/verify';
    return 'http://127.0.0.1:8787/api/tracking/verify';
  }
  function trackingDateValue(date) {
    var offset = date.getTimezoneOffset() * 60000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 10);
  }
  function trackingTextList(items, emptyText) {
    return items && items.length ? items.join('、') : emptyText;
  }
  function normalizeTrackingDefinitions(items) {
    if (!Array.isArray(items)) return [];
    var seen = {};
    return items.map(function(item) {
      var event = String(item && item.event || '').trim();
      if (!/^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(event) || seen[event]) return null;
      seen[event] = true;
      return {
        event: event,
        label: String(item && item.label || event).trim() || event,
        requiredProperties: Array.isArray(item && item.requiredProperties) ? item.requiredProperties.map(String) : [],
        allowedButtonStatus: Array.isArray(item && item.allowedButtonStatus) ? item.allowedButtonStatus.map(String) : []
      };
    }).filter(Boolean);
  }
  function extractTrackingDefinitions(panel) {
    var events = [];
    var seen = {};
    function add(event) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(event) || seen[event]) return;
      seen[event] = true;
      events.push({ event: event, label: event, requiredProperties: [], allowedButtonStatus: [] });
    }
    panel.querySelectorAll('pre.code-block, pre').forEach(function(pre) {
      var sql = pre.getAttribute('data-plain-sql') || pre.textContent || '';
      var match;
      var equalPattern = /\\bevent\\s*=\\s*'([A-Za-z][A-Za-z0-9_]{0,127})'/gi;
      while ((match = equalPattern.exec(sql))) add(match[1]);
      var inPattern = /\\bevent\\s+IN\\s*\\(([^)]*)\\)/gi;
      while ((match = inPattern.exec(sql))) {
        var valuePattern = /'([A-Za-z][A-Za-z0-9_]{0,127})'/g;
        var valueMatch;
        while ((valueMatch = valuePattern.exec(match[1]))) add(valueMatch[1]);
      }
    });
    return events;
  }
  function readTrackingDefinitions(panel) {
    var config = document.getElementById('agent-tracking-definitions');
    if (config) {
      try {
        return normalizeTrackingDefinitions(JSON.parse(config.textContent || '[]'));
      } catch (error) {
        return [];
      }
    }
    var reportText = (document.title || '') + ' ' + (panel.textContent || '');
    if (/新人专区|newbie_/i.test(reportText)) return normalizeTrackingDefinitions(newbieTrackingDefinitions);
    return extractTrackingDefinitions(panel);
  }
  function renderTrackingRows(tbody, results) {
    if (!results || !results.length) {
      tbody.innerHTML = '<tr><td colspan="6">未配置已确认埋点事件</td></tr>';
      return;
    }
    tbody.innerHTML = results.map(function(item) {
      var propertyText = item.propertyIssues
        ? (item.requiredProperties && item.requiredProperties.length ? trackingTextList(item.propertyIssues.map(function(issue) { return issue.property + ' 缺失 ' + issue.missingCount + ' 条'; }), '完整') : '不校验')
        : trackingTextList(item.requiredProperties, '无自定义必填属性');
      var enumText = item.invalidButtonStatuses
        ? trackingTextList(item.invalidButtonStatuses.map(function(issue) { return (issue.value || '(空)') + '（' + issue.count + ' 条）'; }), item.allowedButtonStatus && item.allowedButtonStatus.length ? '合法' : '不校验')
        : trackingTextList(item.allowedButtonStatus, '不校验');
      var conclusion = item.conclusion || '待核验';
      var conclusionClass = item.status === 'pass' ? 'tracking-result-pass' : item.status === 'no_data' ? 'tracking-result-no-data' : item.status === 'issue' ? 'tracking-result-issue' : '';
      return '<tr>' +
        '<td><span class="tracking-event-name">' + escapeHtml(item.event) + '</span><span class="tracking-event-label">' + escapeHtml(item.label) + '</span></td>' +
        '<td>' + (item.count == null ? '—' : escapeHtml(String(item.count))) + '</td>' +
        '<td>' + escapeHtml(item.latestTime || '—') + '</td>' +
        '<td>' + escapeHtml(propertyText) + '</td>' +
        '<td>' + escapeHtml(enumText) + '</td>' +
        '<td class="' + conclusionClass + '">' + escapeHtml(conclusion) + '</td>' +
      '</tr>';
    }).join('');
  }
  function setupTrackingVerifier() {
    var panel = document.getElementById('sqlPanel');
    if (!panel || panel.querySelector('.tracking-verifier')) return;
    var trackingDefinitions = readTrackingDefinitions(panel);
    var eventCount = trackingDefinitions.length;
    var section = document.createElement('section');
    section.className = 'tracking-verifier';
    section.innerHTML = '<div class="tracking-verifier-head">' +
      '<div><h3 class="tracking-verifier-title">神策埋点一键核验</h3><p class="tracking-verifier-subtitle">' + (eventCount ? eventCount + ' 个已确认事件 · 数据量、最新上报、必填属性与枚举' : '当前报告暂无已确认埋点事件') + '</p></div>' +
      '<div class="tracking-controls"><label>开始日期<input class="tracking-start-date" type="date"></label><label>结束日期<input class="tracking-end-date" type="date"></label><button type="button" class="tracking-run-btn">一键核验全部埋点</button></div>' +
      '</div><p class="tracking-status">' + (eventCount ? '选择日期后执行，默认查询最近 7 天。' : '未配置已确认埋点事件，补充报告配置后即可执行。') + '</p>' +
      '<div class="tracking-result-wrap"><table class="tracking-result-table"><colgroup><col style="width:24%"><col style="width:8%"><col style="width:17%"><col style="width:19%"><col style="width:17%"><col style="width:15%"></colgroup>' +
      '<thead><tr><th>事件</th><th>条数</th><th>最新上报时间</th><th>必填属性</th><th>button_status</th><th>结论</th></tr></thead><tbody></tbody></table></div>';
    var title = panel.querySelector('.section-title');
    if (title && title.nextSibling) panel.insertBefore(section, title.nextSibling); else panel.insertBefore(section, panel.firstChild);
    var endInput = section.querySelector('.tracking-end-date');
    var startInput = section.querySelector('.tracking-start-date');
    var now = new Date();
    var start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
    endInput.value = trackingDateValue(now);
    startInput.value = trackingDateValue(start);
    var tbody = section.querySelector('tbody');
    renderTrackingRows(tbody, trackingDefinitions);
    var button = section.querySelector('.tracking-run-btn');
    var status = section.querySelector('.tracking-status');
    if (!eventCount) button.setAttribute('data-empty', '1');
    button.disabled = !eventCount;
    button.addEventListener('click', async function() {
      if (!startInput.value || !endInput.value) {
        status.textContent = '请先选择开始和结束日期。';
        status.setAttribute('data-tone', 'error');
        return;
      }
      button.disabled = true;
      button.textContent = '核验中…';
      status.textContent = '正在建立神策会话并调用 Hue API 执行分区聚合查询，通常需要几十秒。';
      status.removeAttribute('data-tone');
      try {
        var response = await fetch(trackingVerifyUrl(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ startDate: startInput.value, endDate: endInput.value, definitions: trackingDefinitions })
        });
        var payload = await response.json().catch(function() { return {}; });
        if (!response.ok || !payload.ok) throw new Error(payload.error || ('核验失败（HTTP ' + response.status + '）'));
        renderTrackingRows(tbody, payload.results || []);
        status.textContent = '核验完成：通过 ' + payload.summary.passed + '，无数据 ' + payload.summary.noData + '，属性或枚举异常 ' + payload.summary.issues + '。';
        status.setAttribute('data-tone', payload.summary.noData || payload.summary.issues ? 'error' : 'success');
      } catch (error) {
        status.textContent = error && error.message ? error.message : '核验失败，请确认本地服务已启动。';
        status.setAttribute('data-tone', 'error');
      } finally {
        button.disabled = !eventCount;
        button.textContent = '一键核验全部埋点';
      }
    });
  }
  function enhanceSqlPanel() {
    setupTrackingVerifier();
    highlightSqlBlocks();
    highlightRequestBlocks();
    document.querySelectorAll('#sqlPanel .sql-details').forEach(function(detail, index){
      var summary = detail.querySelector('summary');
      var pre = detail.querySelector('pre.code-block, pre');
      if (!summary || !pre) return;
      var copyButtons = Array.prototype.slice.call(detail.querySelectorAll('.sql-copy-btn'));
      var existing = copyButtons[0] || null;
      copyButtons.slice(1).forEach(function(button){ button.remove(); });
      if (existing) {
        if (existing.parentElement !== summary) summary.appendChild(existing);
        bindCopyButton(existing, function(){
          return pre.getAttribute('data-plain-sql') || pre.textContent || '';
        });
        return;
      }
      var labelText = (summary.textContent || '').replace(/^\\s*[▸▾]\\s*/, '').trim() || '查看 SQL';
      summary.textContent = '';
      var label = document.createElement('span');
      label.className = 'sql-summary-label';
      label.textContent = labelText;
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'sql-copy-btn';
      button.textContent = '复制';
      button.title = '复制 SQL/SQ';
      button.setAttribute('data-copy-sql', String(index + 1));
      bindCopyButton(button, function(){
        return pre.getAttribute('data-plain-sql') || pre.textContent || '';
      });
      summary.append(label, button);
    });
    document.querySelectorAll('#sqlPanel .request-details').forEach(function(detail, index){
      var summary = detail.querySelector('summary');
      var pre = detail.querySelector('pre.request-block, pre');
      if (!summary || !pre) return;
      detail.open = true;
      pre.setAttribute('data-plain-request', pre.textContent || '');
      var panel = detail.closest('.request-panel');
      var head = panel && panel.querySelector('.request-head');
      var headButton = head && head.querySelector('.request-copy-btn');
      var detailButtons = Array.prototype.slice.call(detail.querySelectorAll('.request-copy-btn, .sql-copy-btn'));
      var button = headButton || detailButtons[0] || document.createElement('button');
      detailButtons.forEach(function(candidate){
        if (candidate !== button) candidate.remove();
      });
      button.type = 'button';
      button.classList.add('sql-copy-btn', 'request-copy-btn');
      button.textContent = '复制 cURL';
      button.setAttribute('data-original-text', '复制 cURL');
      button.title = '复制 Apifox cURL';
      button.setAttribute('data-copy-request', String(index + 1));
      if (head) {
        if (button.parentElement !== head) head.appendChild(button);
      } else if (button.parentElement !== detail || button.nextElementSibling !== pre) {
        detail.insertBefore(button, pre);
      }
      bindCopyButton(button, function(){
        var panel = detail.closest('.request-panel');
        return panel && panel.__requestRunnerResolvedCurl
          ? panel.__requestRunnerResolvedCurl
          : (pre.getAttribute('data-plain-request') || pre.textContent || '');
      });
    });
    document.querySelectorAll('#sqlPanel .request-panel').forEach(function(panel) {
      setupRequestRunner(panel);
    });
    document.querySelectorAll('#sqlPanel .request-details').forEach(function(detail) {
      var panel = detail.closest('.request-panel');
      if (panel) setupRequestRunner(panel);
    });
    scheduleEqualizeRequestBlocks();
    if (!window.__agentRequestBlockEqualizerBound) {
      window.__agentRequestBlockEqualizerBound = true;
      window.addEventListener('resize', scheduleEqualizeRequestBlocks);
      document.addEventListener('click', function(event) {
        if (event.target && event.target.closest && event.target.closest('.main-tab, [role="tab"], #sqlPanel summary, #sqlPanel .request-env')) {
          scheduleEqualizeRequestBlocks();
        }
      });
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', enhanceSqlPanel);
  } else {
    enhanceSqlPanel();
  }
})();
</script>`

function injectBeforeClosingTag(text, tagName, snippet) {
  const re = new RegExp(`</${tagName}>`, 'i')
  if (re.test(text)) return text.replace(re, `${snippet}\n</${tagName}>`)
  return `${text}\n${snippet}`
}

function removeExistingSqlPanelEnhancer(html) {
  return String(html || '')
    .replace(/\/\*\s*agent-sql-panel-enhancer-css\s*\*\/[\s\S]*?(?=<\/style>)/gi, '')
    .replace(/<script\b[^>]*data-agent-sql-panel-enhancer=["']1["'][^>]*>[\s\S]*?<\/script>/gi, '')
}

function enhanceGeneratedTestcaseSqlPanelHtml(html) {
  let out = removeExistingSqlPanelEnhancer(html)
  if (!/id=["']sqlPanel["']/i.test(out)) return out
  out = enhanceGeneratedTestcaseInterfaceRequestsHtml(out)
  const css = `${TESTCASE_SQL_PANEL_ENHANCER_CSS}\n`
  out = /<\/style>/i.test(out)
    ? out.replace(/<\/style>/i, `${css}</style>`)
    : injectBeforeClosingTag(out, 'head', `<style>\n${css}</style>`)
  out = injectBeforeClosingTag(out, 'body', TESTCASE_SQL_PANEL_ENHANCER_SCRIPT)
  return out
}

function enhanceGeneratedTestcaseExecutionMemoryHtml(html) {
  return injectReportDefectRuntime(html)
}

function removeExistingTestcaseBranchContextMeta(html) {
  return String(html || '')
    .replace(/<meta\s+name=["'](?:agent-branch-app-contexts|agent-apps|backend-branch|frontend-branch)["'][^>]*>\s*/gi, '')
}

function injectTestcaseBranchContextMeta(html, contexts) {
  const meta = testcaseBranchContextMetaHtml(contexts)
  const bodyAttrs = testcaseBranchContextBodyAttrs(contexts)
  if (!meta && !bodyAttrs) return html
  let out = removeExistingTestcaseBranchContextMeta(html)
  if (meta) {
    out = /<\/head>/i.test(out)
      ? out.replace(/<\/head>/i, `${meta}\n</head>`)
      : `${meta}\n${out}`
  }
  if (bodyAttrs) {
    out = out.replace(/<body\b([^>]*)>/i, (_match, attrs = '') => {
      const cleaned = String(attrs || '')
        .replace(/\sdata-agent-apps=(["']).*?\1/gi, '')
        .replace(/\sdata-backend-branch=(["']).*?\1/gi, '')
        .replace(/\sdata-frontend-branch=(["']).*?\1/gi, '')
      return `<body${cleaned} ${bodyAttrs}>`
    })
  }
  return out
}

async function enhanceGeneratedTestcaseHtmlArtifacts(workDir, htmlArtifacts, { branchAppContexts = [] } = {}) {
  await Promise.all(
    htmlArtifacts.map(async (name) => {
      const full = path.join(workDir, name)
      const original = await readFile(full, 'utf8')
      const enhanced = injectTestcaseBranchContextMeta(
        enhanceGeneratedTestcaseExecutionMemoryHtml(
          enhanceTestcaseFlowPanelHtml(enhanceGeneratedTestcaseSqlPanelHtml(original))
        ),
        branchAppContexts
      )
      if (enhanced !== original) await writeFile(full, enhanced, 'utf8')
    })
  )
}

function testcaseSmokeLimit(total) {
  const count = Number(total) || 0
  if (count <= 0) return 0
  return Math.max(1, Math.ceil(count * 0.2))
}

function parseHtmlTestcaseRows(html) {
  const rows = []
  const text = String(html || '')
  const matcher = /<tr\b[^>]*>[\s\S]*?<\/tr>/gi
  let match
  while ((match = matcher.exec(text))) {
    const raw = match[0]
    const id = raw.match(/\b(?:TC|E2E)_\d+\b/i)?.[0]?.toUpperCase()
    if (!id) continue
    const typeText = raw.match(/\bdata-case-type\s*=\s*["']([^"']*)["']/i)?.[1] || ''
    const classText = raw.match(/\bclass\s*=\s*["']([^"']*)["']/i)?.[1] || ''
    const plain = stripHtmlText(raw)
    rows.push({
      id,
      index: rows.length,
      priority: plain.match(/\bP[0-3]\b/i)?.[0]?.toUpperCase() || '',
      smoke: /\bsmoke\b/i.test(typeText) || /\bsmoke-row\b/i.test(classText),
      e2e: /^E2E_/i.test(id),
      text: plain
    })
  }
  return rows
}

function parseMarkdownTestcaseBlocks(markdown) {
  const blocks = []
  const text = String(markdown || '')
  const matcher = /^###\s+((?:TC|E2E)_\d+)\b[\s\S]*?(?=^###\s+(?:TC|E2E)_\d+\b|^##\s+|(?![\s\S]))/gim
  let match
  while ((match = matcher.exec(text))) {
    const raw = match[0]
    const id = match[1].toUpperCase()
    blocks.push({
      id,
      index: blocks.length,
      priority: raw.match(/优先级[：:]\s*(P[0-3])/i)?.[1]?.toUpperCase() || raw.match(/\bP[0-3]\b/i)?.[0]?.toUpperCase() || '',
      smoke: /冒烟标记[：:]\s*是/.test(raw),
      e2e: /^E2E_/i.test(id),
      text: raw.replace(/\s+/g, ' ').trim()
    })
  }
  return blocks
}

function testcaseSmokeStatsFromItems(items) {
  const total = items.length
  const smoke = items.filter((item) => item.smoke).length
  return { total, smoke, limit: testcaseSmokeLimit(total) }
}

function testcaseSmokeRatioFailure(name, items) {
  const stats = testcaseSmokeStatsFromItems(items)
  if (!stats.total || stats.smoke <= stats.limit) return ''
  return `${name} 冒烟用例过多：${stats.smoke}/${stats.total}，20% 硬上限为 ${stats.limit} 条；P0 不等于冒烟，E2E 也必须计入冒烟预算`
}

function testcaseSmokeCandidateScore(item) {
  const text = String(item.text || '')
  let score = 0
  if (item.priority === 'P0') score += 100
  else if (item.priority === 'P1') score += 45
  else if (item.priority === 'P2') score += 10
  if (item.e2e) score += 18
  if (/主链路|完整链路|核心|阻断|准入|交易|支付|购卡|领取|配置生效|保存|推荐|登录|权益/.test(text)) score += 18
  if (/边界|异常|错误码|低频|兼容|文案|样式|埋点|弱网|灰度|回滚|性能|容量|压测|待确认|穷举/.test(text)) score -= 30
  return score
}

function chooseTestcaseSmokeKeepIds(items) {
  const stats = testcaseSmokeStatsFromItems(items)
  if (!stats.total || stats.smoke <= stats.limit) return null
  const chosen = items
    .filter((item) => item.smoke)
    .map((item) => ({ item, score: testcaseSmokeCandidateScore(item) }))
    .sort((a, b) => b.score - a.score || a.item.index - b.item.index)
    .slice(0, stats.limit)
    .map(({ item }) => item.id)
  return new Set(chosen)
}

function rewriteHtmlTestcaseSmokeRows(html, keepIds) {
  return String(html || '').replace(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi, (row) => {
    const id = row.match(/\b(?:TC|E2E)_\d+\b/i)?.[0]?.toUpperCase()
    if (!id) return row
    const shouldSmoke = keepIds.has(id)
    let next = row
    const rewriteTokenAttr = (token, value) => {
      const tokens = String(value || '').split(/\s+/).filter(Boolean).filter((part) => part.toLowerCase() !== token)
      if (shouldSmoke && !tokens.includes(token)) tokens.push(token)
      return tokens.join(' ')
    }
    if (/\bdata-case-type\s*=\s*["'][^"']*["']/i.test(next)) {
      next = next.replace(/\bdata-case-type\s*=\s*(["'])([^"']*)\1/i, (_m, quote, value) => {
        return `data-case-type=${quote}${rewriteTokenAttr('smoke', value)}${quote}`
      })
    } else if (shouldSmoke) {
      next = next.replace(/<tr\b/i, '<tr data-case-type="smoke"')
    }
    if (/\bclass\s*=\s*["'][^"']*["']/i.test(next)) {
      next = next.replace(/\bclass\s*=\s*(["'])([^"']*)\1/i, (_m, quote, value) => {
        return `class=${quote}${rewriteTokenAttr('smoke-row', value)}${quote}`
      })
    } else if (shouldSmoke) {
      next = next.replace(/<tr\b/i, '<tr class="smoke-row"')
    }
    return next
  })
}

function rewriteMarkdownTestcaseSmoke(markdown, keepIds, sourceItems) {
  const original = String(markdown || '')
  const order = new Map(sourceItems.map((item, index) => [item.id, index]))
  const aggregateLines = new Map()
  const aggregateMatch = original.match(/^##\s*冒烟聚合[^\n]*\n[\s\S]*?(?=^##\s+|(?![\s\S]))/im)
  if (aggregateMatch) {
    for (const line of aggregateMatch[0].split(/\r?\n/)) {
      const id = line.match(/\b(?:TC|E2E)_\d+\b/i)?.[0]?.toUpperCase()
      if (id) aggregateLines.set(id, line)
    }
  }
  const keepInOrder = [...keepIds].sort((a, b) => (order.get(a) ?? 9999) - (order.get(b) ?? 9999))
  const nextAggregate = [
    '## 冒烟聚合',
    '',
    ...keepInOrder.map((id) => aggregateLines.get(id) || `- ${id}`)
  ].join('\n')
  let out = aggregateMatch
    ? original.replace(/^##\s*冒烟聚合[^\n]*\n[\s\S]*?(?=^##\s+|(?![\s\S]))/im, `${nextAggregate}\n\n`)
    : original.replace(/(^###\s+(?:TC|E2E)_\d+\b)/im, `${nextAggregate}\n\n$1`)
  out = out.replace(
    /(^###\s+((?:TC|E2E)_\d+)\b[\s\S]*?^- 冒烟标记[：:]\s*)(?:是|否)/gim,
    (_match, prefix, id) => `${prefix}${keepIds.has(id.toUpperCase()) ? '是' : '否'}`
  )
  return out
}

async function normalizeGeneratedTestcaseSmokeArtifacts(workDir, { htmlArtifacts = [], markdownArtifacts = [] }) {
  let sourceItems = []
  for (const name of htmlArtifacts) {
    const rows = parseHtmlTestcaseRows(await readFile(path.join(workDir, name), 'utf8'))
    if (rows.length > sourceItems.length) sourceItems = rows
  }
  if (!sourceItems.length) {
    for (const name of markdownArtifacts) {
      const blocks = parseMarkdownTestcaseBlocks(await readFile(path.join(workDir, name), 'utf8'))
      if (blocks.length > sourceItems.length) sourceItems = blocks
    }
  }
  const keepIds = chooseTestcaseSmokeKeepIds(sourceItems)
  if (!keepIds) return null
  const before = testcaseSmokeStatsFromItems(sourceItems)
  for (const name of htmlArtifacts) {
    const full = path.join(workDir, name)
    const original = await readFile(full, 'utf8')
    const next = rewriteHtmlTestcaseSmokeRows(original, keepIds)
    if (next !== original) await writeFile(full, next, 'utf8')
  }
  for (const name of markdownArtifacts) {
    const full = path.join(workDir, name)
    const original = await readFile(full, 'utf8')
    const items = parseMarkdownTestcaseBlocks(original)
    const next = rewriteMarkdownTestcaseSmoke(original, keepIds, items.length ? items : sourceItems)
    if (next !== original) await writeFile(full, next, 'utf8')
  }
  return `冒烟用例超过 20% 硬上限，已自动从 ${before.smoke}/${before.total} 收敛到 ${keepIds.size}/${before.total}。`
}

function extractCssBlocks(text, selectorPattern) {
  const value = String(text || '')
  const blocks = []
  const matcher = new RegExp(`${selectorPattern}[^{}]*\\{[^}]*\\}`, 'gi')
  for (const match of value.matchAll(matcher)) blocks.push(match[0])
  return blocks
}

function hasUsableTestcaseTableLayout(text) {
  const value = String(text || '')
  if (!/>\s*操作步骤\s*</.test(value) || !/>\s*预期结果\s*</.test(value)) return false

  const tableWrapBlocks = extractCssBlocks(value, '\\.table-wrap')
  if (!tableWrapBlocks.length) return false
  const hasBadTableWrap = tableWrapBlocks.some((block) =>
    /(?:^|[;{])\s*overflow\s*:\s*auto\b/i.test(block) ||
    /(?:^|[;{])\s*overflow-y\s*:\s*(?:auto|scroll)\b/i.test(block) ||
    block
      .split(';')
      .some((decl) => {
        const match = decl.match(/\bmax-height\s*:\s*([^;]+)/i)
        return match && match[1].trim().toLowerCase() !== 'none'
      })
  )
  if (hasBadTableWrap) return false

  const broadBreakBlocks = [
    ...extractCssBlocks(value, 'table\\s*,\\s*th\\s*,\\s*td'),
    ...extractCssBlocks(value, '\\.case-table\\s+th\\s*,\\s*\\.case-table\\s+td'),
    ...extractCssBlocks(value, 'th\\s*,\\s*td')
  ]
  const hasDangerousBreak = broadBreakBlocks.some((block) =>
    /overflow-wrap\s*:\s*anywhere/i.test(block) ||
    /word-break\s*:\s*(?:break-all|break-word)/i.test(block)
  )
  if (hasDangerousBreak) return false

  const tableWidthMatches = [
    ...value.matchAll(/table(?:\.[\w-]+)?\s*\{[^}]*\bmin-width\s*:\s*(\d+)px/gi)
  ]
  const hasWideTable = tableWidthMatches.some((match) => Number(match[1]) >= 2500)
  const stepWidthMatches = [
    ...value.matchAll(/\.(?:col-steps|steps)\s*\{[^}]*\b(?:width|min-width)\s*:\s*(\d+)px/gi),
    ...value.matchAll(/<col[^>]+(?:col-steps|steps)[^>]+(?:width|style)=["'][^"']*(\d+)px/gi)
  ]
  const expectWidthMatches = [
    ...value.matchAll(/\.(?:col-expect|expect)\s*\{[^}]*\b(?:width|min-width)\s*:\s*(\d+)px/gi),
    ...value.matchAll(/<col[^>]+(?:col-expect|expect)[^>]+(?:width|style)=["'][^"']*(\d+)px/gi)
  ]
  const hasStableStepColumn = stepWidthMatches.some((match) => Number(match[1]) >= 500)
  const hasStableExpectColumn = expectWidthMatches.some((match) => Number(match[1]) >= 400)
  const hasColumnGroup = /<colgroup[\s\S]{0,2000}<\/colgroup>/i.test(value)

  return hasWideTable && hasStableStepColumn && hasStableExpectColumn && hasColumnGroup
}

function hasUsableInterfaceRequestLayout(text) {
  const value = String(text || '')
  if (!/request-panel|request-details|request-block|关键接口请求|Apifox cURL/i.test(value)) return true
  const endpointBlocks = extractCssBlocks(value, '\\.request-endpoint')
  const endpointRowBlocks = extractCssBlocks(value, '\\.request-endpoint-row')
  const envInlineBlocks = extractCssBlocks(value, '\\.request-env-inline')
  if (!endpointBlocks.length || !endpointRowBlocks.length || !envInlineBlocks.length) return false
  const hasDangerousEndpointBreak = [...endpointBlocks, ...envInlineBlocks].some((block) =>
    /overflow-wrap\s*:\s*anywhere/i.test(block) ||
    /word-break\s*:\s*(?:break-all|break-word)/i.test(block)
  )
  if (hasDangerousEndpointBreak) return false
  const hasNarrowTwoColumnEndpointRow = endpointRowBlocks.some((block) =>
    /grid-template-columns\s*:\s*minmax\(\s*0\s*,\s*1fr\s*\)\s+minmax\(\s*(?:1[0-9]{2}|2[0-9]{2})px/i.test(block)
  )
  if (hasNarrowTwoColumnEndpointRow) return false
  const hasNoWrapEndpoint = endpointBlocks.some((block) =>
    /white-space\s*:\s*nowrap/i.test(block) &&
    /text-overflow\s*:\s*ellipsis/i.test(block)
  )
  const hasToolRow = envInlineBlocks.some((block) =>
    /grid-template-columns\s*:\s*minmax\(\s*150px\s*,\s*220px\s*\)\s+minmax\(\s*0\s*,\s*1fr\s*\)/i.test(block) ||
    /display\s*:\s*flex/i.test(block)
  )
  return hasNoWrapEndpoint && hasToolRow
}

function hasPreferredTestcaseCasePanelStyle(text) {
  const value = String(text || '')
  const casePanelMatch = value.match(/<section[^>]+id=["']casePanel["'][\s\S]*?<\/section>\s*(?:<script|\s*<\/main>|\s*<\/body>)/i)
  const casePanel = casePanelMatch?.[0] || value
  return (
    /class=["'][^"']*\bcase-toolbar\b/i.test(casePanel) &&
    /class=["'][^"']*\bcase-tab\b/i.test(casePanel) &&
    /data-case-filter=["']all["']/i.test(casePanel) &&
    /data-case-filter=["']frontend["']/i.test(casePanel) &&
    /data-case-filter=["']backend["']/i.test(casePanel) &&
    /data-case-filter=["'](?:smoke|e2e)["']/i.test(casePanel) &&
    /class=["'][^"']*\bcase-table\b/i.test(casePanel) &&
    /<h2>\s*测试用例明细\s*<\/h2>/i.test(casePanel) &&
    /class=["'][^"']*\bbadge\b[^"']*\bp0\b/i.test(value) &&
    /class=["'][^"']*\bbadge\b[^"']*\bp1\b/i.test(value)
  )
}

function hasConsistentV5KeepLevelFlow(text) {
  const value = String(text || '')
  const plain = value.replace(/<[^>]+>/g, '').replace(/\s+/g, '')
  const isV5KeepLevel = /V5/.test(plain) && /保级/.test(plain) && /消费/.test(plain) && /活跃/.test(plain)
  if (!isV5KeepLevel) return true
  const hasMetBranch = /(已达标|达标可领取|达标后|达标分支|满足门槛|满足条件).{0,120}(领取|待领取|领奖|保级奖励)|(?:领取|待领取|领奖|保级奖励).{0,80}(已达标|满足门槛|满足条件)/.test(plain)
  const hasUnmetBranch = /(未达标|未满足|不满足|任一条件未达标|未完成).{0,140}(去保级|进度|未完成|跳转)|(?:去保级|进度).{0,80}(未达标|未满足|不满足|未完成)/.test(plain)
  return hasMetBranch && hasUnmetBranch
}

function hasCleanMindmapSourceLinks(text) {
  const value = String(text || '')
  const sourceLines = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s*(?:PRD|技术文档|Figma)：/.test(line))
  if (!sourceLines.length) return true
  return sourceLines.every((line) => {
    const label = line.match(/^[-*]\s*(PRD|技术文档|Figma)：/)?.[1] || ''
    const content = line.replace(/^[-*]\s*(?:PRD|技术文档|Figma)：/, '').trim()
    if (!content && label === 'Figma') return true
    return content === '<待补充>' || /^https?:\/\/\S+$/.test(content)
  })
}

function generatedTestcaseArtifactBuckets(names) {
  const artifacts = names.filter(isGeneratedTestcaseArtifactName)
  return {
    artifacts,
    htmlArtifacts: artifacts.filter((name) => /\.html$/i.test(name)),
    markdownArtifacts: artifacts.filter((name) => /\.md$/i.test(name) && !isGeneratedMindmapMarkdownName(name)),
    mindmapArtifacts: artifacts.filter(isGeneratedMindmapMarkdownName)
  }
}

async function listGeneratedTestcaseArtifacts(workDir) {
  const names = await readdir(workDir).catch(() => [])
  const buckets = generatedTestcaseArtifactBuckets(names)
  const stats = new Map()
  await Promise.all(
    buckets.artifacts.map(async (name) => {
      try {
        stats.set(name, await stat(path.join(workDir, name)))
      } catch {
        /* ignore file removed while scanning */
      }
    })
  )
  return { ...buckets, stats }
}

async function testcaseSourceStat(workDir) {
  try {
    return await stat(path.join(workDir, TESTCASE_SOURCE_FILENAME))
  } catch {
    return null
  }
}

function testcaseGenerateGateNotice() {
  return [
    '# 测试用例单源生成契约',
    '',
    `只写入 ${TESTCASE_SOURCE_FILENAME}。后端校验这个结构化源后，会确定性渲染 HTML、完整 Markdown 和脑图版 Markdown；不要手工创建或修改三份展示产物。`,
    '',
    '- cases 是正式用例唯一来源；每条用例必须保留全部字段，steps 与 expected 数量一致。',
    '- flow、sql、requests 与 cases 同属一个 JSON，不要在不同文件重复组织内容。',
    '- mindmap.sections 是脑图版唯一来源；只存层级树，不存 Markdown 文本。',
    '- 脑图主干顺序固定为：需求背景、后台、用户端、前端、后端、供应链、风险与待确认；无内容的中间主干省略。',
    '- 脑图节点通过隐藏的 caseIds 关联正式用例；渲染后不会显示编号，但每条正式用例都必须被脑图覆盖。',
    '- 脑图不写正式字段名，不展示 TC/FE/BE/E2E 编号；参数逐行，测试点按 P0/P1/P2 展开。',
    '- 冒烟用例必须是 P0，且不超过完整用例总数的 20%；E2E 计入预算。',
    '',
    'JSON 写完后不要自行渲染或反复补丁；后端会立即校验并生成最终产物。'
  ].join('\n')
}

async function writeTestcaseGenerateGateNotice(workDir) {
  await writeFile(path.join(workDir, '__TESTCASE_GENERATION_GATE.md'), testcaseGenerateGateNotice(), 'utf8')
}

function testcaseEarlyGateErrorMessage(reason, elapsedMs = 0) {
  const elapsed = elapsedMs > 0 ? `（已运行约 ${Math.round(elapsedMs / 1000)} 秒）` : ''
  const isNoArtifact = /没有生成任何|未生成 testcase_YYYYMMDD|还没有产出 testcase-source\.json/i.test(String(reason || ''))
  if (isNoArtifact) {
    return [
      `测试用例生成已提前终止${elapsed}：${reason}`,
      '',
      '这说明 Agent 在限定时间内没有把目标测试用例文件写入指定临时目录，通常不是“文档读不了”，而是生成过程停在思考/检索/模型排队，或写到了错误目录/错误文件名。',
      `请重新生成；如果再次出现，优先切换模型或降低输入规模，并检查 Agent 是否把唯一结构化源写入 ${TESTCASE_SOURCE_FILENAME}。HTML 与两份 Markdown 不应由 Agent 手工创建。`
    ].join('\n')
  }
  return [
    `测试用例生成已提前终止${elapsed}：${reason}`,
    '',
    '这类问题属于产物结构检查失败。当前生成流程已改为产物优先，正常生成不会因为结构风险提前终止；如果看到这条错误，请检查 Agent 进程或运行时异常。'
  ].join('\n')
}

function testcaseGenerateGateWarningMessage(reason, elapsedMs = 0) {
  const elapsed = elapsedMs > 0 ? `已运行约 ${Math.round(elapsedMs / 1000)} 秒，` : ''
  return `${elapsed}${reason}。当前策略是产物优先：不中断生成，等 Agent 结束后尽量发布已有 HTML/Markdown，并把结构问题作为警告展示。`
}

function isProbablyCompleteHtmlArtifact(text) {
  const value = String(text || '').trim()
  if (!value) return false
  if (/<\/html>\s*$/i.test(value)) return true
  return /<html\b/i.test(value) && /<\/body>\s*$/i.test(value)
}

function abortControllerWithReason(controller, reason) {
  try {
    controller.abort(reason)
  } catch {
    controller.abort()
  }
}

function validateEarlyTestcaseHtmlTemplate(name, text) {
  const failures = []
  if (!hasTestcaseFlowSection(text)) failures.push(`${name} 缺少流程梳理/流程图`)
  if (!hasTestcaseSqlSection(text)) failures.push(`${name} 缺少库表 SQL/SQ 核验`)
  if (!hasFixedTestcaseMainTabs(text)) failures.push(`${name} 未使用固定 Tab：流程梳理 / 库表 SQL / 测试用例`)
  if (!hasFixedTestcaseFlowPanel(text)) failures.push(`${name} 未使用固定主业务流程图样式`)
  if (!hasLabeledFlowDecisionBranches(text)) failures.push(`${name} 主业务流程图判断节点缺少可见分支条件标签，例如 是/否、命中/未命中、有/无`)
  if (!hasNonOverlappingFlowNodes(text)) failures.push(`${name} 主业务流程图存在节点重叠：${flowLayoutIssueSummary(text)}`)
  if (!hasSafeFlowNodeSpacing(text)) failures.push(`${name} 主业务流程图节点间距不足 24px：${flowLayoutIssueSummary(text)}`)
  if (!hasNoFlowEdgesThroughNodes(text)) failures.push(`${name} 主业务流程图连线穿过节点：${flowLayoutIssueSummary(text)}`)
  if (!hasNoMergedFlowBranches(text)) failures.push(`${name} 主业务流程图不同分支共用同一段连线：${flowLayoutIssueSummary(text)}`)
  if (!hasFixedTestcaseSqlPanel(text)) failures.push(`${name} 未使用固定库表 SQL/SQ 面板样式`)
  if (!hasColorfulSqlQueryCards(text)) failures.push(`${name} SQL/SQ 查询卡片缺少低饱和分区色，不能退回单一深色代码块视觉`)
  if (!hasSqlCopyControls(text)) failures.push(`${name} SQL/SQ 代码块缺少右上角复制按钮或剪贴板脚本`)
    if (hasInterfaceEvidence(text) && !hasInterfaceRequestCards(text)) failures.push(`${name} 涉及关键接口但 SQL/SQ 面板缺少 Apifox cURL 式“关键接口请求”卡片`)
    if (!hasUsableTestcaseTableLayout(text)) failures.push(`${name} 用例表格列宽/换行规则不可读，操作步骤列可能被压成逐字竖排`)
  if (!hasPreferredTestcaseCasePanelStyle(text)) failures.push(`${name} 未使用固定“测试用例”Tab 清晰表格样式：case-toolbar/case-tab/case-table/badge`)
  const smokeFailure = testcaseSmokeRatioFailure(name, parseHtmlTestcaseRows(text))
  if (smokeFailure) failures.push(smokeFailure)
  if (!failures.length) return
  throw new Error(
    `HTML 模板结构不达标：${failures.join('；')}。生成期质量观察只检查固定结构；埋点 SQL、V5 保级语义、脑图来源等业务内容仍会在最终发布时作为警告展示。`
  )
}

async function validateStableTestcaseArtifactsForPublish(workDir, buckets, testRisk = null, { skipIdle = false } = {}) {
  if (!buckets.htmlArtifacts.length || !buckets.markdownArtifacts.length || !buckets.mindmapArtifacts.length) return false
  const now = Date.now()
  const required = [...buckets.htmlArtifacts, ...buckets.markdownArtifacts, ...buckets.mindmapArtifacts]
  if (!skipIdle && required.some((name) => {
    const fileStat = buckets.stats.get(name)
    return !fileStat || fileStat.size <= 0 || now - fileStat.mtimeMs < TESTCASE_GENERATE_ARTIFACT_IDLE_MS
  })) return false

  const riskArtifacts = []
  for (const name of buckets.htmlArtifacts) {
    const text = await readFile(path.join(workDir, name), 'utf8')
    if (!isProbablyCompleteHtmlArtifact(text)) return false
    validateEarlyTestcaseHtmlTemplate(name, text)
    riskArtifacts.push({ name, type: 'html', text })
  }
  for (const name of buckets.markdownArtifacts) {
    const text = await readFile(path.join(workDir, name), 'utf8')
    if (!hasTestcaseFlowSection(text) || !hasTestcaseSqlSection(text)) return false
    riskArtifacts.push({ name, type: 'markdown', text })
  }
  for (const name of buckets.mindmapArtifacts) {
    const text = await readFile(path.join(workDir, name), 'utf8')
    if (!text.trim() || !hasCleanMindmapSourceLinks(text)) return false
  }
  return generatedTestcaseRiskCoverageFailures(riskArtifacts, testRisk).length === 0
}

function startTestcaseGenerateEarlyGate({ workDir, abortController, onProgress, testRisk = null }) {
  const startedAt = Date.now()
  let stopped = false
  let timer = null
  let lastMessage = ''
  let earlyHtmlValidated = false
  let warnedNoArtifact = false
  let warnedNoHtmlArtifact = false
  let warnedBadHtml = false
  let warnedScanError = false
  let artifactsReady = false
  let renderedSourceMtimeMs = 0
  let reportedSourceErrorMtimeMs = 0
  let resolveGate
  let resolveArtifactsReady
  const artifactsReadyPromise = new Promise((resolve) => {
    resolveArtifactsReady = resolve
  })

  const progress = (patch) => {
    const message = String(patch?.message || '')
    if (message && message === lastMessage) return
    lastMessage = message
    try {
      onProgress?.(patch)
    } catch {
      /* progress updates should not affect generation */
    }
  }

  const fail = (reject, reason) => {
    stopped = true
    if (timer) clearTimeout(timer)
    const err = new Error(testcaseEarlyGateErrorMessage(reason, Date.now() - startedAt))
    err.code = 'TESTCASE_GENERATE_EARLY_GATE_FAILED'
    abortControllerWithReason(abortController, err)
    reject(err)
  }

  const warn = (reason) => {
    progress({
      stage: 'running',
      message: testcaseGenerateGateWarningMessage(reason, Date.now() - startedAt)
    })
  }

  const promise = new Promise((resolve, reject) => {
    resolveGate = resolve
    const scan = async () => {
      if (stopped) {
        return
      }
      try {
        const elapsed = Date.now() - startedAt
        const sourceStat = await testcaseSourceStat(workDir)
        if (
          sourceStat &&
          sourceStat.size > 0 &&
          Date.now() - sourceStat.mtimeMs >= TESTCASE_GENERATE_EARLY_GATE_STABLE_MS &&
          sourceStat.mtimeMs !== renderedSourceMtimeMs
        ) {
          try {
            progress({
              stage: 'rendering',
              message: `已发现 ${TESTCASE_SOURCE_FILENAME}，正在校验完整性并生成三份展示产物。`
            })
            await renderTestcaseArtifactsFromSourceFile(workDir)
            renderedSourceMtimeMs = sourceStat.mtimeMs
            reportedSourceErrorMtimeMs = 0
            earlyHtmlValidated = false
            progress({
              stage: 'validating',
              message: '结构化源校验通过，HTML、完整 Markdown 和脑图版已原子生成，正在执行发布门禁。'
            })
          } catch (error) {
            if (reportedSourceErrorMtimeMs !== sourceStat.mtimeMs) {
              reportedSourceErrorMtimeMs = sourceStat.mtimeMs
              progress({
                stage: 'source-invalid',
                message: error instanceof Error ? error.message : String(error)
              })
            }
          }
        }
        let buckets = await listGeneratedTestcaseArtifacts(workDir)
        if (!buckets.artifacts.length && !sourceStat) {
          if (!warnedNoArtifact && elapsed >= TESTCASE_GENERATE_NO_ARTIFACT_WARN_MS) {
            warnedNoArtifact = true
            warn(`临时目录还没有产出 ${TESTCASE_SOURCE_FILENAME}`)
          }
        } else if (!earlyHtmlValidated && !buckets.htmlArtifacts.length) {
          if (!warnedNoHtmlArtifact && elapsed >= TESTCASE_GENERATE_NO_ARTIFACT_WARN_MS) {
            warnedNoHtmlArtifact = true
            warn(`临时目录已有 ${buckets.artifacts.length} 个文件，但还没有 HTML 用例产物`)
          }
        } else if (!earlyHtmlValidated && buckets.htmlArtifacts.length) {
          progress({
            stage: 'early-gate',
            message: `已发现 HTML 产物 ${buckets.htmlArtifacts.join('、')}，正在等待文件稳定后做模板检查。`
          })
          const now = Date.now()
          const stableHtml = buckets.htmlArtifacts.find((name) => {
            const st = buckets.stats.get(name)
            return st && now - st.mtimeMs >= TESTCASE_GENERATE_EARLY_GATE_STABLE_MS
          })
          if (stableHtml) {
            const html = await readFile(path.join(workDir, stableHtml), 'utf8')
            const stableForMs = now - (buckets.stats.get(stableHtml)?.mtimeMs || now)
            if (isProbablyCompleteHtmlArtifact(html)) {
              try {
                validateEarlyTestcaseHtmlTemplate(stableHtml, html)
                earlyHtmlValidated = true
                progress({
                  stage: 'running',
                  message: `HTML 模板检查已通过：${stableHtml}，继续生成完整 Markdown 与脑图版。`
                })
              } catch (e) {
                const msg = e instanceof Error ? e.message : String(e)
                if (!warnedBadHtml) {
                  warnedBadHtml = true
                  warn(msg)
                }
              }
            } else if (stableForMs >= TESTCASE_GENERATE_EARLY_GATE_STABLE_MS * 3 && /<html\b|<!doctype/i.test(html)) {
              if (!warnedBadHtml) {
                warnedBadHtml = true
                warn(`${stableHtml} 已稳定但不是完整 HTML 文档，缺少 </html> 或 </body>`)
              }
            }
          }
        }
        if (!artifactsReady) {
          try {
            artifactsReady = await validateStableTestcaseArtifactsForPublish(workDir, buckets, testRisk, {
              skipIdle: renderedSourceMtimeMs > 0
            })
          } catch (error) {
            artifactsReady = false
            if (renderedSourceMtimeMs > 0) {
              progress({
                stage: 'artifact-invalid',
                message: `本地渲染产物未通过发布门禁：${error instanceof Error ? error.message : String(error)}`
              })
            }
          }
          if (artifactsReady) {
            progress({
              stage: 'finalizing',
              message: '单一结构化源及三份渲染产物已通过发布前检查，正在提前收尾并发布产物。'
            })
            resolveArtifactsReady?.(buckets)
          }
        }
      } catch (e) {
        if (!warnedScanError) {
          warnedScanError = true
          warn(`生成期产物扫描暂时失败：${e instanceof Error ? e.message : String(e)}`)
        }
      }
      timer = setTimeout(scan, TESTCASE_GENERATE_EARLY_GATE_POLL_MS)
    }
    timer = setTimeout(scan, TESTCASE_GENERATE_EARLY_GATE_POLL_MS)
  })

  return {
    promise,
    artifactsReady: artifactsReadyPromise,
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      resolveGate?.()
    },
    failure: promise.then(
      () => new Promise(() => {}),
      (err) => {
        throw err
      }
    )
  }
}

async function validateGeneratedTestcaseArtifactContent(workDir, { htmlArtifacts, markdownArtifacts, mindmapArtifacts = [], testRisk = null }) {
  const failures = []
  const warnings = []
  const riskArtifacts = []
  for (const name of htmlArtifacts) {
    const text = await readFile(path.join(workDir, name), 'utf8')
    riskArtifacts.push({ name, type: 'html', text })
    if (!hasTestcaseFlowSection(text)) failures.push(`${name} 缺少流程梳理/流程图`)
    if (!hasTestcaseSqlSection(text)) failures.push(`${name} 缺少库表 SQL/SQ 核验`)
    if (!hasFixedTestcaseMainTabs(text)) failures.push(`${name} 未使用固定 Tab：流程梳理 / 库表 SQL / 测试用例`)
    if (!hasFixedTestcaseFlowPanel(text)) failures.push(`${name} 未使用固定主业务流程图样式`)
    if (!hasStableTestcaseFlowPanelStructure(text)) failures.push(`${name} 主业务流程图未满足稳定结构合同：至少 5 个节点、1 个判断、2 个分支标签和统一样式层`)
    if (!hasLabeledFlowDecisionBranches(text)) failures.push(`${name} 主业务流程图判断节点缺少可见分支条件标签，例如 是/否、命中/未命中、有/无`)
    if (!hasNonOverlappingFlowNodes(text)) failures.push(`${name} 主业务流程图存在节点重叠：${flowLayoutIssueSummary(text)}`)
    if (!hasSafeFlowNodeSpacing(text)) failures.push(`${name} 主业务流程图节点间距不足 24px：${flowLayoutIssueSummary(text)}`)
    if (!hasNoFlowEdgesThroughNodes(text)) failures.push(`${name} 主业务流程图连线穿过节点：${flowLayoutIssueSummary(text)}`)
    if (!hasNoMergedFlowBranches(text)) failures.push(`${name} 主业务流程图不同分支共用同一段连线：${flowLayoutIssueSummary(text)}`)
    if (!hasFixedTestcaseSqlPanel(text)) failures.push(`${name} 未使用固定库表 SQL/SQ 面板样式`)
    if (!hasStableTestcaseSqlPanelStructure(text)) failures.push(`${name} 库表 SQL/SQ 未满足稳定结构合同：trace-map、query-grid、query-panel、sql-details 与统一增强层必须完整`)
    if (!hasColorfulSqlQueryCards(text)) failures.push(`${name} SQL/SQ 查询卡片缺少低饱和分区色，不能退回单一深色代码块视觉`)
    if (!hasSqlCopyControls(text)) failures.push(`${name} SQL/SQ 代码块缺少右上角复制按钮或剪贴板脚本`)
    if (hasInterfaceEvidence(text) && !hasInterfaceRequestCards(text)) failures.push(`${name} 涉及关键接口但 SQL/SQ 面板缺少 Apifox cURL 式“关键接口请求”卡片`)
    if (hasTrackingEvidence(text) && !hasEventsTrackingSql(text)) warnings.push(`${name} 涉及埋点但库表 SQL/SQ 未补 events 表事件属性查询`)
    if (!hasUsableTestcaseTableLayout(text)) failures.push(`${name} 用例表格列宽/换行规则不可读，操作步骤列可能被压成逐字竖排`)
    if (!hasUsableInterfaceRequestLayout(text)) failures.push(`${name} 关键接口请求卡片布局不可读：endpoint/环境下拉不能放入窄列或逐字断行，必须使用单行省略 endpoint + 独立环境工具条`)
    if (!hasPreferredTestcaseCasePanelStyle(text)) failures.push(`${name} 未使用固定“测试用例”Tab 清晰表格样式：case-toolbar/case-tab/case-table/badge`)
    const smokeFailure = testcaseSmokeRatioFailure(name, parseHtmlTestcaseRows(text))
    if (smokeFailure) warnings.push(smokeFailure)
    if (!hasConsistentV5KeepLevelFlow(text)) warnings.push(`${name} V5 保级流程图缺少明确的“达标 -> 领取奖励 / 未达标 -> 去保级或进度”分支`)
  }
  for (const name of markdownArtifacts) {
    const text = await readFile(path.join(workDir, name), 'utf8')
    riskArtifacts.push({ name, type: 'markdown', text })
    if (!hasTestcaseFlowSection(text)) failures.push(`${name} 缺少流程梳理/流程图`)
    if (!hasTestcaseSqlSection(text)) failures.push(`${name} 缺少库表 SQL/SQ 核验`)
    if (hasTrackingEvidence(text) && !hasEventsTrackingSql(text)) warnings.push(`${name} 涉及埋点但库表 SQL/SQ 未补 events 表事件属性查询`)
    const smokeFailure = testcaseSmokeRatioFailure(name, parseMarkdownTestcaseBlocks(text))
    if (smokeFailure) warnings.push(smokeFailure)
    if (!hasConsistentV5KeepLevelFlow(text)) warnings.push(`${name} V5 保级流程缺少明确的“达标 -> 领取奖励 / 未达标 -> 去保级或进度”分支`)
  }
  for (const name of mindmapArtifacts) {
    const text = await readFile(path.join(workDir, name), 'utf8')
    if (!hasCleanMindmapSourceLinks(text)) warnings.push(`${name} 脑图版需求背景的 PRD/技术文档/Figma 只能拼接裸链接或 <待补充>，不要写文档标题`)
  }
  const riskCoverageFailures = generatedTestcaseRiskCoverageFailures(riskArtifacts, testRisk)
  if (riskCoverageFailures.length) {
    const error = new Error(
      `测试用例生成期风险门禁未通过：${riskCoverageFailures.join('；')}。请把每个必测项补成正式用例，并在标题或备注保留必测项原文与 [风险补例:patternKey] 标记后重新生成。`
    )
    error.code = 'TESTCASE_RISK_COVERAGE_GAP'
    throw error
  }
  if (failures.length) {
    const error = new Error(
      `测试用例产物缺少固定内容或可读性不达标：${failures.join('；')}。请重新生成，并在 HTML 与完整 Markdown 中保留「流程梳理/流程图」和「库表 SQL/SQ 核验」；HTML 主业务流程图的每个判断节点出边必须标注可见分支条件（是/否、命中/未命中、有/无等）；涉及埋点时必须在库表 SQL/SQ 区从 events 表按 event 查询属性并补空值检查；V5 保级类判断必须明确“达标 -> 领取奖励 / 未达标 -> 去保级或进度”；测试用例 Tab 必须使用 case-toolbar/case-tab/case-table 的清晰宽表模式，表格必须使用 colgroup、2600px 左右总宽和正常换行，不能出现逐字竖排；脑图版 PRD/技术文档/Figma 资料来源只写裸链接。`
    )
    error.code = 'TESTCASE_ARTIFACT_QUALITY_GAP'
    throw error
  }
  return warnings
}

function sanitizeGeneratedTestcaseSlug(value) {
  const text = String(value || '')
    .replace(/<\/?title>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\.(html|md)$/i, '')
    .replace(/^testcase[_-]?\d{8}[_-]?/i, '')
    .replace(/脑图版|完整测试用例|测试用例|用例|报告|case/gi, '')
    .replace(/[\/\\:*?"<>|#%{}[\]`]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .trim()
  return text || '测试用例'
}

function safeKnowledgeCaseSlug(value) {
  const text = sanitizeGeneratedTestcaseSlug(value)
    .replace(/[^\w\-\u4e00-\u9fff]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80)
  return text || '测试用例'
}

function markdownLinkForFile(filePath) {
  return `[${path.basename(filePath)}](file://${filePath})`
}

function testcaseKbCompact(value, max = 900) {
  const text = String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function extractMarkdownSectionText(markdown, headings, max = 1200) {
  const text = String(markdown || '')
  for (const heading of headings) {
    const safe = String(heading || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`^#{2,4}\\s*.*${safe}.*$`, 'im')
    const match = re.exec(text)
    if (!match) continue
    const rest = text.slice(match.index + match[0].length)
    const next = rest.search(/\n#{2,4}\s+/)
    const body = next === -1 ? rest : rest.slice(0, next)
    return testcaseKbCompact(body.replace(/```[\s\S]*?```/g, '[代码块略]'), max)
  }
  return ''
}

function testcaseKbTitleFromContent(markdown, html, fallback) {
  const mdTitle = String(markdown || '').match(/^#\s+(.{1,120})$/m)?.[1]
  if (mdTitle) return sanitizeGeneratedTestcaseSlug(mdTitle)
  const htmlTitle = String(html || '').match(/<title[^>]*>([\s\S]{1,160}?)<\/title>/i)?.[1]
  if (htmlTitle) return sanitizeGeneratedTestcaseSlug(stripHtmlText(htmlTitle))
  return sanitizeGeneratedTestcaseSlug(fallback)
}

function testcaseKbBulletList(items, emptyText = '暂无') {
  const values = items.map((item) => String(item || '').trim()).filter(Boolean)
  return values.length ? values.map((item) => `- ${item}`).join('\n') : `- ${emptyText}`
}

function extractTestcaseKbSummaryFromHtml(html) {
  const flow = stripHtmlText(extractHtmlSectionFragment(html, 'flowPanel') || '')
  const sql = stripHtmlText(extractHtmlSectionFragment(html, 'sqlPanel') || '')
  const cases = stripHtmlText(extractHtmlSectionFragment(html, 'casePanel') || '')
  const interfaceAnchors = extractImportantInterfaceAnchors(html, 8).map((item) => item.raw)
  const smokeCount = (String(html || '').match(/\bsmoke\b|冒烟/g) || []).length
  return {
    flow: testcaseKbCompact(flow, 900),
    sql: testcaseKbCompact(sql, 900),
    cases: testcaseKbCompact(cases, 900),
    interfaceAnchors,
    smokeCount
  }
}

function buildAutoTestcaseKnowledgeMarkdown({ title, generatedFiles, markdownText, htmlText, warnings }) {
  const htmlSummary = extractTestcaseKbSummaryFromHtml(htmlText)
  const flow = extractMarkdownSectionText(markdownText, ['流程梳理', '业务流程'], 1000) || htmlSummary.flow
  const sql = extractMarkdownSectionText(markdownText, ['库表 SQL', 'SQL/SQ', 'SQL 核验', 'SQ 核验'], 1000) || htmlSummary.sql
  const smoke = extractMarkdownSectionText(markdownText, ['冒烟聚合', '冒烟用例'], 700)
  const risk = extractMarkdownSectionText(markdownText, ['风险', '补测', '待确认'], 700)
  const filesByExt = {
    html: generatedFiles.filter((file) => /\.html$/i.test(file)),
    md: generatedFiles.filter((file) => /\.md$/i.test(file) && !isGeneratedMindmapMarkdownName(file)),
    mindmap: generatedFiles.filter((file) => /\.md$/i.test(file) && isGeneratedMindmapMarkdownName(file))
  }
  const now = new Date().toISOString()
  return [
    '---',
    'kb_status: active',
    'source: agent-analysis-ui:testcase-generate',
    `created: ${now}`,
    `updated: ${now}`,
    `requirement: "${String(title || '测试用例').replace(/"/g, '\\"')}"`,
    'tags:',
    '  - 测试用例',
    '  - 自动生成沉淀',
    '  - testcase-generate',
    '---',
    '',
    `# ${title} - 测试用例生成沉淀`,
    '',
    '## 复用问题',
    `下次遇到「${title}」或同类需求时，优先复用本次测试用例的流程梳理、库表 SQL/SQ、接口请求、冒烟比例和风险补测口径。`,
    '',
    '## 产物链接',
    testcaseKbBulletList([
      ...filesByExt.html.map((file) => `HTML：${markdownLinkForFile(file)}`),
      ...filesByExt.md.map((file) => `Markdown：${markdownLinkForFile(file)}`),
      ...filesByExt.mindmap.map((file) => `脑图版：${markdownLinkForFile(file)}`)
    ], '本次没有发布产物链接'),
    '',
    '## 复用要点',
    '- 流程梳理、库表 SQL/SQ、测试用例三段必须同时保留。',
    '- 涉及关键接口时，库表 SQL 区保留 Apifox cURL 和环境下拉；真实 path、token、业务参数必须待确认后再调试或压测。',
    '- 冒烟用例是最小提测准入集，按完整用例数 `ceil(total * 20%)` 做硬上限；P0 不等于冒烟，E2E 冒烟也计入预算。',
    '- 外部或上游可控入参进入查询、批量、ES、线程池、异步任务链路时，必须补输入规模、并发、限流、降级和观测项。',
    '',
    '## 流程梳理摘要',
    flow || '暂无自动摘要，请打开产物查看完整流程图。',
    '',
    '## 库表 SQL/SQ 摘要',
    sql || '暂无自动摘要，请打开产物查看完整 SQL/SQ 区。',
    '',
    '## 关键接口锚点',
    testcaseKbBulletList(htmlSummary.interfaceAnchors, '未识别到关键接口锚点'),
    '',
    '## 冒烟与风险',
    smoke ? `### 冒烟\n${smoke}` : `### 冒烟\n- HTML 中识别到约 ${htmlSummary.smokeCount} 处冒烟标记，具体以 Markdown/HTML 用例表为准。`,
    '',
    risk ? `### 风险/补测\n${risk}` : '### 风险/补测\n- 以产物中的待确认、风险补测和发布警告为准。',
    '',
    warnings.length ? `## 发布警告\n${warnings.map((item) => `- ${item}`).join('\n')}` : '',
    '',
    '## 检索关键词',
    testcaseKbBulletList([
      title,
      ...htmlSummary.interfaceAnchors.slice(0, 5),
      '流程梳理',
      '库表 SQL',
      '冒烟用例',
      '压测',
      '风险补测'
    ])
  ].filter((line) => line !== '').join('\n')
}

async function writeAutoTestcaseKnowledgeNote({ generatedFiles, warnings = [], preferredTitle = '' }) {
  if (!generatedFiles.length) return null
  const markdownFile = generatedFiles.find((file) => /\.md$/i.test(file) && !isGeneratedMindmapMarkdownName(file))
  const htmlFile = generatedFiles.find((file) => /\.html$/i.test(file))
  const markdownText = markdownFile && existsSync(markdownFile) ? await readFile(markdownFile, 'utf8').catch(() => '') : ''
  const htmlText = htmlFile && existsSync(htmlFile) ? await readFile(htmlFile, 'utf8').catch(() => '') : ''
  const title = testcaseKbTitleFromContent(markdownText, htmlText, preferredTitle || generatedFiles[0])
  const date = testcaseReportStamp().slice(0, 8)
  const fileName = `${date}_${safeKnowledgeCaseSlug(title)}_测试用例生成沉淀.md`
  const target = path.join(TESTCASE_AUTO_KB_DIR, fileName)
  await mkdir(TESTCASE_AUTO_KB_DIR, { recursive: true })
  const markdown = buildAutoTestcaseKnowledgeMarkdown({
    title,
    generatedFiles,
    markdownText,
    htmlText,
    warnings
  })
  await writeFile(target, `${markdown.trim()}\n`, 'utf8')
  return target
}

async function titleFromArtifactFile(filePath) {
  try {
    const text = await readFile(filePath, 'utf8')
    const htmlTitle = text.match(/<title[^>]*>([\s\S]{1,120}?)<\/title>/i)?.[1]
    if (htmlTitle) return sanitizeGeneratedTestcaseSlug(htmlTitle)
    const mdTitle = text.match(/^#\s+(.{1,120})$/m)?.[1]
    if (mdTitle) return sanitizeGeneratedTestcaseSlug(mdTitle)
  } catch {
    /* fallback to filename */
  }
  return sanitizeGeneratedTestcaseSlug(path.basename(filePath, path.extname(filePath)))
}

async function fallbackGeneratedTestcaseArtifactBuckets(workDir, names) {
  const visibleFiles = names.filter((name) => !name.startsWith('__') && /\.(html|md)$/i.test(name))
  const htmlArtifacts = visibleFiles.filter((name) => /\.html$/i.test(name))
  const mdArtifacts = visibleFiles.filter((name) => /\.md$/i.test(name))
  const mindmapArtifacts = mdArtifacts.filter((name) => /脑图|mindmap|xmind/i.test(name))
  const markdownArtifacts = mdArtifacts.filter((name) => !mindmapArtifacts.includes(name))
  const preferredSlug =
    sanitizeGeneratedTestcaseSlug(
      htmlArtifacts[0] ||
        markdownArtifacts[0] ||
        mindmapArtifacts[0] ||
        (visibleFiles[0] ? await titleFromArtifactFile(path.join(workDir, visibleFiles[0])) : '')
    )
  return {
    htmlArtifacts,
    markdownArtifacts,
    mindmapArtifacts,
    preferredSlug,
    usedFallbackNames: true
  }
}

async function ensurePublishableTestcaseArtifactNames(workDir, buckets) {
  const date = testcaseReportStamp().slice(0, 8)
  const slug = sanitizeGeneratedTestcaseSlug(
    buckets.preferredSlug ||
      buckets.htmlArtifacts[0] ||
      buckets.markdownArtifacts[0] ||
      buckets.mindmapArtifacts[0] ||
      '测试用例'
  )
  const mappings = []
  const add = (source, target) => {
    if (!source) return
    mappings.push({
      source,
      target: isGeneratedTestcaseArtifactName(source) ? source : target
    })
  }
  buckets.htmlArtifacts.forEach((source, index) => {
    add(source, `testcase_${date}_${slug}${index ? `_${index + 1}` : ''}.html`)
  })
  buckets.markdownArtifacts.forEach((source, index) => {
    add(source, `testcase_${date}_${slug}${index ? `_${index + 1}` : ''}.md`)
  })
  buckets.mindmapArtifacts.forEach((source, index) => {
    add(source, `testcase_${date}_${slug}${index ? `_${index + 1}` : ''}-脑图版.md`)
  })

  const usedTargets = new Set()
  return mappings.map((item) => {
    let target = item.target
    if (usedTargets.has(target)) {
      const ext = path.extname(target)
      const base = path.basename(target, ext)
      let i = 2
      while (usedTargets.has(`${base}_${i}${ext}`)) i += 1
      target = `${base}_${i}${ext}`
    }
    usedTargets.add(target)
    return { ...item, target }
  })
}

async function readTestcaseReferenceImageManifest(workDir) {
  try {
    const parsed = JSON.parse(await readFile(path.join(workDir, TESTCASE_REFERENCE_IMAGE_MANIFEST), 'utf8'))
    return {
      images: Array.isArray(parsed?.images) ? parsed.images : [],
      errors: Array.isArray(parsed?.errors) ? parsed.errors : []
    }
  } catch {
    return { images: [], errors: [] }
  }
}

function testcaseReferenceAssetsFolder(preferredSlug) {
  const date = testcaseReportStamp().slice(0, 8)
  return `testcase_${date}_${safeKnowledgeCaseSlug(preferredSlug || '测试用例')}-assets`
}

function appendTestcaseReferenceImagesMarkdown(markdown, images, assetsFolder, { mindmap = false, errors = [] } = {}) {
  const original = String(markdown || '').trimEnd()
  if ((!images.length && !errors.length) || /<!-- testcase-reference-images -->/.test(original)) return `${original}\n`
  const imageLines = images.flatMap((item, index) => {
    const label = String(item.label || `参考图 ${index + 1}`).replace(/[\[\]\r\n]/g, ' ').trim()
    const source = String(item.source || '用户材料').replace(/[\r\n]/g, ' ').trim()
    const relative = `./${assetsFolder}/${item.filename}`
    return [
      `### ${label}`,
      '',
      `![${label}](${relative})`,
      '',
      `- 来源：${source}`,
      ''
    ]
  })
  const errorLines = errors.map((item) => `- ${String(item || '').replace(/[\r\n]/g, ' ').trim()}`).filter((item) => item !== '- ')
  const section = mindmap
    ? [
        '<!-- testcase-reference-images -->',
        '  - 参考图片',
        ...images.flatMap((item, index) => {
          const label = String(item.label || `参考图 ${index + 1}`).replace(/[\[\]\r\n]/g, ' ').trim()
          const source = String(item.source || '用户材料').replace(/[\r\n]/g, ' ').trim()
          const relative = `./${assetsFolder}/${item.filename}`
          return [
            `    - ${label}`,
            `      - 来源：${source}`,
            `      - ![${label}](${relative})`,
            `      - 参考图路径：${relative}`
          ]
        }),
        ...(errorLines.length ? ['    - 待补充', ...errorLines.map((item) => `      ${item}`)] : [])
      ]
    : [
        '## 参考图片',
        '',
        '<!-- testcase-reference-images -->',
        '',
        ...imageLines,
        ...(errorLines.length ? ['### 待补充', '', ...errorLines, ''] : [])
      ]
  return `${original}\n\n${section.join('\n').trim()}\n`
}

async function injectTestcaseReferenceImagesHtml(html, images, workDir) {
  const original = String(html || '')
  if (!images.length || /id=["']testcaseReferenceImages["']/.test(original)) return original
  const figures = []
  for (const [index, item] of images.entries()) {
    const buffer = await readFile(path.join(workDir, TESTCASE_REFERENCE_IMAGE_DIRNAME, item.filename))
    const mimeType = testcaseImageMimeFromBuffer(buffer, item.mimeType)
    const rawLabel = String(item.label || `参考图 ${index + 1}`)
    const label = escapeHtmlText(rawLabel)
    const sourceText = String(item.source || '用户材料')
    const source = /^https?:\/\//i.test(sourceText)
      ? `<a href="${escapeHtmlAttr(sourceText)}" target="_blank" rel="noopener noreferrer">查看来源</a>`
      : escapeHtmlText(sourceText)
    figures.push(
      `<figure class="testcase-reference-image"><img src="data:${mimeType};base64,${buffer.toString('base64')}" alt="${escapeHtmlAttr(rawLabel)}" loading="lazy"><figcaption><strong>${label}</strong><span>${source}</span></figcaption></figure>`
    )
  }
  const style = `<style id="testcaseReferenceImageStyles">
.testcase-reference-media{margin-bottom:18px}
.testcase-reference-media h2{margin:0 0 12px;font-size:1.1rem;color:#312e81;letter-spacing:0}
.testcase-reference-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px}
.testcase-reference-image{margin:0;min-width:0;border:1px solid var(--border,#e2e8f0);border-radius:8px;overflow:hidden;background:#f8fafc}
.testcase-reference-image img{display:block;width:100%;max-height:520px;object-fit:contain;background:#f1f5f9}
.testcase-reference-image figcaption{display:flex;justify-content:space-between;gap:12px;padding:10px 12px;font-size:13px;color:var(--muted,#64748b)}
.testcase-reference-image figcaption strong{color:var(--text,#1e293b)}.testcase-reference-image a{color:var(--primary,#4f46e5)}
@media(max-width:760px){.testcase-reference-grid{grid-template-columns:1fr}.testcase-reference-image figcaption{flex-direction:column}}
@media print{.testcase-reference-image{break-inside:avoid}.testcase-reference-image img{max-height:360px}}
</style>`
  const section = `<div id="testcaseReferenceImages" class="section testcase-reference-media" aria-label="参考图片"><h2>参考图片</h2><div class="testcase-reference-grid">${figures.join('')}</div></div>`
  let out = /<\/head>/i.test(original) ? original.replace(/<\/head>/i, `${style}\n</head>`) : `${style}\n${original}`
  const sqlPanelIndex = out.search(/<section\b[^>]*id=["']sqlPanel["']/i)
  const flowPanelIndex = out.search(/<section\b[^>]*id=["']flowPanel["']/i)
  if (flowPanelIndex >= 0 && sqlPanelIndex > flowPanelIndex) {
    const flowCloseIndex = out.lastIndexOf('</section>', sqlPanelIndex)
    if (flowCloseIndex > flowPanelIndex) {
      out = `${out.slice(0, flowCloseIndex)}${section}\n${out.slice(flowCloseIndex)}`
      return out
    }
  }
  out = /<\/main>/i.test(out) ? out.replace(/<\/main>/i, `${section}\n</main>`) : injectBeforeClosingTag(out, 'body', section)
  return out
}

async function enrichGeneratedTestcaseReferenceImages(workDir, { htmlArtifacts, markdownArtifacts, mindmapArtifacts, preferredSlug }) {
  const manifest = await readTestcaseReferenceImageManifest(workDir)
  if (!manifest.images.length && !manifest.errors.length) return { ...manifest, assetsFolder: '' }
  const assetsFolder = manifest.images.length ? testcaseReferenceAssetsFolder(preferredSlug) : ''
  for (const name of htmlArtifacts) {
    const full = path.join(workDir, name)
    const original = await readFile(full, 'utf8')
    const next = await injectTestcaseReferenceImagesHtml(original, manifest.images, workDir)
    if (next !== original) await writeFile(full, next, 'utf8')
  }
  for (const name of markdownArtifacts) {
    const full = path.join(workDir, name)
    const original = await readFile(full, 'utf8')
    await writeFile(full, appendTestcaseReferenceImagesMarkdown(original, manifest.images, assetsFolder, { errors: manifest.errors }), 'utf8')
  }
  for (const name of mindmapArtifacts) {
    const full = path.join(workDir, name)
    const original = await readFile(full, 'utf8')
    await writeFile(full, appendTestcaseReferenceImagesMarkdown(original, manifest.images, assetsFolder, { mindmap: true, errors: manifest.errors }), 'utf8')
  }
  return { ...manifest, assetsFolder }
}

async function publishTestcaseReferenceImageAssets(workDir, imageInfo) {
  if (!imageInfo?.assetsFolder || !imageInfo.images?.length) return []
  const published = []
  for (const destRoot of [OBSIDIAN_TESTCASE_DIR, TESTCASE_MINDMAP_DIR]) {
    const destDir = path.join(destRoot, imageInfo.assetsFolder)
    await mkdir(destDir, { recursive: true })
    for (const item of imageInfo.images) {
      const target = path.join(destDir, item.filename)
      await copyFile(path.join(workDir, TESTCASE_REFERENCE_IMAGE_DIRNAME, item.filename), target)
      published.push(target)
    }
  }
  return published
}

async function publishGeneratedTestcaseArtifacts(workDir, payload, { branchAppContexts = [], testRisk = null } = {}) {
  const sourceStat = await testcaseSourceStat(workDir)
  if (sourceStat?.size > 0) {
    await renderTestcaseArtifactsFromSourceFile(workDir)
  }
  const names = await readdir(workDir).catch(() => [])
  const fixedBuckets = generatedTestcaseArtifactBuckets(names)
  const fallbackBuckets = await fallbackGeneratedTestcaseArtifactBuckets(workDir, names)
  const htmlArtifacts = fixedBuckets.htmlArtifacts.length ? fixedBuckets.htmlArtifacts : fallbackBuckets.htmlArtifacts
  const markdownArtifacts = fixedBuckets.markdownArtifacts.length ? fixedBuckets.markdownArtifacts : fallbackBuckets.markdownArtifacts
  const mindmapArtifacts = fixedBuckets.mindmapArtifacts.length ? fixedBuckets.mindmapArtifacts : fallbackBuckets.mindmapArtifacts
  const warnings = []

  if (!htmlArtifacts.length && !markdownArtifacts.length && !mindmapArtifacts.length) {
    throw new Error(`测试用例产物不完整：临时目录 ${workDir} 没有可发布的 HTML/Markdown 文件。请检查 Agent 是否实际写入了文件。`)
  }
  const missingArtifacts = [
    !htmlArtifacts.length ? 'HTML 测试用例' : '',
    !markdownArtifacts.length ? '完整 Markdown 测试用例' : '',
    !mindmapArtifacts.length ? '脑图版 Markdown' : ''
  ].filter(Boolean)
  if (missingArtifacts.length) {
    const error = new Error(`测试用例产物不完整：缺少 ${missingArtifacts.join('、')}，为避免发布格式不稳定的半成品，本次不发布。`)
    error.code = 'TESTCASE_ARTIFACT_QUALITY_GAP'
    throw error
  }
  if (fallbackBuckets.usedFallbackNames && (!fixedBuckets.htmlArtifacts.length || !fixedBuckets.markdownArtifacts.length || !fixedBuckets.mindmapArtifacts.length)) {
    warnings.push('部分产物文件名未使用 testcase_YYYYMMDD_* 规范，发布器已尽量识别并重命名发布。')
  }
  const referenceImages = await enrichGeneratedTestcaseReferenceImages(workDir, {
    htmlArtifacts,
    markdownArtifacts,
    mindmapArtifacts,
    preferredSlug: fallbackBuckets.preferredSlug || htmlArtifacts[0] || markdownArtifacts[0] || mindmapArtifacts[0]
  })
  if (referenceImages.errors.length) warnings.push(`${referenceImages.errors.length} 张文档/Figma 图片未能下载，已保留可用图片和来源线索。`)
  if (htmlArtifacts.length) {
    await enhanceGeneratedTestcaseHtmlArtifacts(workDir, htmlArtifacts, { branchAppContexts })
  }
  const smokeNormalization = await normalizeGeneratedTestcaseSmokeArtifacts(workDir, { htmlArtifacts, markdownArtifacts })
  if (smokeNormalization) warnings.push(smokeNormalization)
  try {
    const validationWarnings = await validateGeneratedTestcaseArtifactContent(workDir, { htmlArtifacts, markdownArtifacts, mindmapArtifacts, testRisk })
    warnings.push(...validationWarnings)
  } catch (e) {
    if (e?.code === 'TESTCASE_RISK_COVERAGE_GAP' || e?.code === 'TESTCASE_ARTIFACT_QUALITY_GAP') throw e
    warnings.push(e instanceof Error ? e.message : String(e))
  }
  await mkdir(OBSIDIAN_TESTCASE_DIR, { recursive: true })
  await mkdir(TESTCASE_MINDMAP_DIR, { recursive: true })
  const mappings = await ensurePublishableTestcaseArtifactNames(workDir, {
    htmlArtifacts,
    markdownArtifacts,
    mindmapArtifacts,
    preferredSlug: fallbackBuckets.preferredSlug
  })
  for (const item of mappings) {
    const destDir = isGeneratedMindmapMarkdownName(item.target) ? TESTCASE_MINDMAP_DIR : OBSIDIAN_TESTCASE_DIR
    await copyFile(path.join(workDir, item.source), path.join(destDir, item.target))
  }
  const referenceImageFiles = await publishTestcaseReferenceImageAssets(workDir, referenceImages)
  const generatedFiles = mappings.map((item) => {
    const destDir = isGeneratedMindmapMarkdownName(item.target) ? TESTCASE_MINDMAP_DIR : OBSIDIAN_TESTCASE_DIR
    return path.join(destDir, item.target)
  })
  try {
    await buildTestcaseMonitorIndex()
  } catch (e) {
    warnings.push(`测试用例监测索引刷新失败：${e instanceof Error ? e.message : String(e)}`)
  }
  let knowledgeNote = null
  try {
    knowledgeNote = await writeAutoTestcaseKnowledgeNote({
      generatedFiles,
      warnings,
      preferredTitle: fallbackBuckets.preferredSlug || htmlArtifacts[0] || markdownArtifacts[0] || mindmapArtifacts[0] || ''
    })
  } catch (e) {
    warnings.push(`自动沉淀到个人知识库失败：${e instanceof Error ? e.message : String(e)}`)
  }
  const analysis = [
    String(payload?.analysis || '').split(workDir).join(OBSIDIAN_TESTCASE_DIR),
    '',
    '## 实际发布文件',
    ...generatedFiles.map((file) => `- [${path.basename(file)}](file://${file})`),
    knowledgeNote ? `- [${path.basename(knowledgeNote)}](file://${knowledgeNote})` : '',
    warnings.length ? `\n## 发布警告\n${warnings.map((item) => `- ${item}`).join('\n')}` : ''
  ].filter(Boolean).join('\n')
  const warningSuffix = warnings.length ? `；存在 ${warnings.length} 条结构/完整性警告，已保留产物` : ''
  return {
    ...payload,
    analysis,
    meta: {
      ...(payload?.meta && typeof payload.meta === 'object' ? payload.meta : {}),
      message: `测试用例生成完成，已尽量发布产物${warningSuffix}`,
      generatedFiles,
      referenceImageFiles,
      knowledgeNote,
      warnings
    }
  }
}

function mergeBranchAppMatches(...groups) {
  const byApp = new Map()
  for (const group of groups) {
    for (const item of group.filter(Boolean)) {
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

async function resolveWorkspaceAppName(input) {
  const name = assertSafeAppName(input)
  if (!name) return ''
  const apps = await listWorkspaceApps()
  if (apps.includes(name)) return name
  const lower = name.toLowerCase()
  return apps.find((app) => app.toLowerCase() === lower) || ''
}

async function defaultBranchForDirectApp(app) {
  const dir = resolveAppDir(app)
  if (!dir) return 'master'
  try {
    const exists = await gitBranchesExistInRepo(dir, ['master', 'main'])
    if (exists.master) return 'master'
    if (exists.main) return 'main'
  } catch {
    /* fall through to the project default */
  }
  return 'master'
}

async function resolveBranchInputPlan(backendBranch, frontendBranch) {
  const [backendApp, frontendApp] = await Promise.all([
    resolveWorkspaceAppName(backendBranch),
    resolveWorkspaceAppName(frontendBranch)
  ])
  const directMatches = []
  const directLabels = []

  if (backendApp) {
    const branch = await defaultBranchForDirectApp(backendApp)
    directMatches.push({
      app: backendApp,
      path: resolveAppDir(backendApp),
      backendBranch: branch,
      frontendBranch: ''
    })
    directLabels.push(`后端 ${backendApp} -> ${branch}`)
  }
  if (frontendApp) {
    const branch = await defaultBranchForDirectApp(frontendApp)
    directMatches.push({
      app: frontendApp,
      path: resolveAppDir(frontendApp),
      backendBranch: '',
      frontendBranch: branch
    })
    directLabels.push(`前端 ${frontendApp} -> ${branch}`)
  }

  return {
    backendBranch: backendApp ? '' : backendBranch,
    frontendBranch: frontendApp ? '' : frontendBranch,
    directMatches: mergeBranchAppMatches(directMatches),
    directLabels,
    directOnly: directMatches.length > 0
  }
}

async function getLocalBranchAppSnapshots(backendBranch, frontendBranch) {
  const apps = await listBranchScanApps()
  const branchesToCheck = [...new Set([backendBranch, frontendBranch].filter(Boolean))]
  if (!branchesToCheck.length) return { branchesToCheck, snapshots: [], matches: [] }

  const localSnapshots = await mapWithConcurrency(apps, BRANCH_SCAN_QUERY_CONCURRENCY, async (app) => {
    const dir = resolveAppDir(app)
    if (!dir) return null
    try {
      const exists = await gitBranchesExistInRepo(dir, branchesToCheck)
      return { app, dir, exists }
    } catch {
      return null
    }
  })

  const snapshots = localSnapshots.filter(Boolean)
  const localMatches = localSnapshots
    .map((item) =>
      item ? buildBranchAppMatch(item.app, item.dir, item.exists, backendBranch, frontendBranch) : null
    )
    .filter(Boolean)

  return {
    branchesToCheck,
    snapshots,
    matches: mergeBranchAppMatches(localMatches)
  }
}

function branchMatchesCoverBranches(matches, branchesToCheck) {
  const locallyMatchedBranches = new Set()
  for (const item of matches) {
    if (item.backendBranch) locallyMatchedBranches.add(item.backendBranch)
    if (item.frontendBranch) locallyMatchedBranches.add(item.frontendBranch)
  }
  return branchesToCheck.every((branch) => locallyMatchedBranches.has(branch))
}

function branchScanStatsMessage(stats, total) {
  if (!stats) return ''
  const parts = [
    `已扫描 ${stats.scanned ?? 0} 个仓库`,
    `匹配 ${total ?? stats.matched ?? 0} 个应用`
  ]
  if (stats.fetched) parts.push(`新增同步 ${stats.fetched} 个仓库`)
  if (stats.skippedByDeadline) parts.push(`${stats.skippedByDeadline} 个仓库因超时未完成`)
  if (stats.failed) parts.push(`${stats.failed} 个仓库未命中目标分支或拉取失败`)
  if (Array.isArray(stats.nearMissApps) && stats.nearMissApps.length) {
    const hints = stats.nearMissApps
      .slice(0, 3)
      .map((item) => `${item.app || '未知应用'} 有相近分支 ${Array.isArray(item.candidates) ? item.candidates.slice(0, 2).join(' / ') : ''}`.trim())
      .filter(Boolean)
    if (hints.length) parts.push(`疑似分支名不一致：${hints.join('；')}`)
  }
  return parts.join('，') + '。'
}

async function refreshBranchAppSnapshots(snapshots, branchesToCheck, backendBranch, frontendBranch, deadline) {
  const stats = {
    scanned: snapshots.length,
    fetched: 0,
    matched: 0,
    failed: 0,
    skippedByDeadline: 0,
    failedApps: [],
    nearMissApps: []
  }
  const refreshedMatches = await mapWithConcurrency(
    snapshots,
    BRANCH_SCAN_FETCH_CONCURRENCY,
    async (item) => {
      if (Date.now() >= deadline) {
        stats.skippedByDeadline += 1
        return null
      }
      const missingBranches = branchesToCheck.filter((branch) => !item.exists[branch])
      if (!missingBranches.length) {
        stats.matched += 1
        return buildBranchAppMatch(item.app, item.dir, item.exists, backendBranch, frontendBranch)
      }
      try {
        const fetchResult = await refreshOriginBranchRefs(item.dir, missingBranches, { force: true, deadline })
        if (fetchResult.fetched) stats.fetched += 1
        if (!fetchResult.ok && fetchResult.error) {
          stats.failed += 1
          stats.failedApps.push({ app: item.app, error: fetchResult.error })
        }
        const exists = await gitBranchesExistInRepo(item.dir, branchesToCheck)
        const match = buildBranchAppMatch(item.app, item.dir, exists, backendBranch, frontendBranch)
        if (match) stats.matched += 1
        if (!match) {
          const nearMisses = await findNearMissBranches(item.dir, missingBranches).catch(() => [])
          for (const nearMiss of nearMisses) {
            stats.nearMissApps.push({
              app: item.app,
              branch: nearMiss.branch,
              candidates: nearMiss.candidates
            })
          }
        }
        return match
      } catch {
        stats.failed += 1
        stats.failedApps.push({ app: item.app, error: 'scan failed' })
        return null
      }
    }
  )
  return { matches: refreshedMatches.filter(Boolean), stats }
}

function startBackgroundBranchScan({ backendBranch, frontendBranch, branchesToCheck, snapshots, initialMatches }) {
  cleanupBranchScanTasks()
  const id = makeBranchScanId()
  const now = Date.now()
  const shouldRunRefresh = branchesToCheck.length > 0 && snapshots.length > 0
  const task = {
    id,
    status: shouldRunRefresh ? 'running' : 'complete',
    createdAt: now,
    updatedAt: now,
    backendBranch,
    frontendBranch,
    apps: mergeBranchAppMatches(initialMatches),
    total: initialMatches.length,
    stats: null,
    error: '',
    finishedAt: shouldRunRefresh ? 0 : now
  }
  branchScanTasks.set(id, task)

  if (!shouldRunRefresh) return task

  const deadline = Date.now() + BRANCH_SCAN_REFRESH_BUDGET_MS
  void (async () => {
    try {
      const refreshed = await refreshBranchAppSnapshots(
        snapshots,
        branchesToCheck,
        backendBranch,
        frontendBranch,
        deadline
      )
      const apps = mergeBranchAppMatches(task.apps, refreshed.matches)
      task.apps = apps
      task.total = apps.length
      task.stats = refreshed.stats
      task.status = 'complete'
      task.finishedAt = Date.now()
      task.updatedAt = task.finishedAt
    } catch (e) {
      task.status = 'error'
      task.error = e instanceof Error ? e.message : String(e)
      task.finishedAt = Date.now()
      task.updatedAt = task.finishedAt
    }
  })()

  return task
}

async function matchBranchAppsAcrossWorkspace(backendBranch, frontendBranch, { refreshOrigin = false } = {}) {
  const { branchesToCheck, snapshots, matches: localMatches } = await getLocalBranchAppSnapshots(
    backendBranch,
    frontendBranch
  )

  if (!refreshOrigin) {
    return {
      apps: mergeBranchAppMatches(localMatches),
      stats: {
        scanned: snapshots.length,
        fetched: 0,
        matched: localMatches.length,
        failed: 0,
        skippedByDeadline: 0,
        failedApps: [],
        nearMissApps: []
      }
    }
  }

  const deadline = Date.now() + BRANCH_SCAN_REFRESH_BUDGET_MS
  const refreshed = await refreshBranchAppSnapshots(
    snapshots,
    branchesToCheck,
    backendBranch,
    frontendBranch,
    deadline
  )

  return {
    apps: mergeBranchAppMatches(localMatches, refreshed.matches),
    stats: refreshed.stats
  }
}

function normalizeBranchValue(value) {
  return String(value || '')
    .trim()
    .replace(/^origin\//, '')
}

function loadRequirementAppBranchMappings() {
  return loadRequirementAppBranchMapFile().mappings
}

function loadRequirementAppBranchMapFile() {
  try {
    if (!existsSync(REQUIREMENT_APP_BRANCH_MAP_PATH)) {
      return { version: 1, updated_at: '', mappings: [] }
    }
    const raw = readFileSync(REQUIREMENT_APP_BRANCH_MAP_PATH, 'utf8').trim()
    if (!raw) return { version: 1, updated_at: '', mappings: [] }
    const parsed = JSON.parse(raw)
    return {
      ...parsed,
      version: Number(parsed?.version || 1),
      updated_at: String(parsed?.updated_at || ''),
      mappings: Array.isArray(parsed?.mappings) ? parsed.mappings : []
    }
  } catch (e) {
    console.warn('[agent-analysis-ui] requirement app branch map load failed:', e instanceof Error ? e.message : e)
    return { version: 1, updated_at: '', mappings: [] }
  }
}

function formatLocalDate(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

async function saveRequirementAppBranchMapFile(data) {
  const dir = path.dirname(REQUIREMENT_APP_BRANCH_MAP_PATH)
  const tmp = path.join(dir, `.requirement-app-branch-map.${process.pid}.${Date.now()}.tmp`)
  await mkdir(dir, { recursive: true })
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  await rename(tmp, REQUIREMENT_APP_BRANCH_MAP_PATH)
}

function normalizeRequirementBranchMappingForApi(mapping) {
  const apps = Array.isArray(mapping?.applications) ? mapping.applications : []
  return {
    mappingId: String(mapping?.mapping_id || ''),
    requirementTitle: String(mapping?.requirement_title || '').trim(),
    storyId: normalizeStoryId(mapping?.story?.id || mapping?.story_id || ''),
    storyTitle: String(mapping?.story?.title || '').trim(),
    storyUrl: String(mapping?.story?.url || '').trim(),
    applications: apps
      .map((app) => ({
        name: String(app?.name || '').trim(),
        layer: String(app?.layer || '').trim(),
        workBranch: normalizeBranchValue(app?.work_branch),
        baseBranch: normalizeBranchValue(app?.base_branch)
      }))
      .filter((app) => app.workBranch || app.name)
  }
}

function listRequirementBranchMappingOptions() {
  const data = loadRequirementAppBranchMapFile()
  return {
    mappings: data.mappings.map(normalizeRequirementBranchMappingForApi),
    source: REQUIREMENT_APP_BRANCH_MAP_PATH,
    updatedAt: data.updated_at || ''
  }
}

function requirementMappingKey(requirement) {
  const storyId = normalizeStoryId(requirement?.storyId || requirement?.story_id || requirement?.story?.id || '')
  if (storyId) return `story-${storyId}`
  const title = String(requirement?.requirementTitle || requirement?.requirement_title || requirement?.storyTitle || '')
    .trim()
    .toLowerCase()
  return title
    ? `title-${title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80)}`
    : ''
}

function normalizeRequirementMappingApp(item, fallbackLayer) {
  const name = String(item?.name || item?.app || '').trim()
  const workBranch = assertSafeGitBranchName(item?.workBranch || item?.work_branch || '')
  const layer = String(item?.layer || fallbackLayer || '').trim() || fallbackLayer
  if (!workBranch) return null
  return {
    name,
    layer,
    repo: String(item?.repo || '').trim(),
    repo_path: String(item?.repo_path || '').trim(),
    work_branch: workBranch,
    base_branch: normalizeBranchValue(item?.baseBranch || item?.base_branch || 'master') || 'master',
    source: String(item?.source || 'agent-analysis-ui').trim()
  }
}

async function upsertRequirementBranchMapping(body) {
  const requirement = body?.requirement && typeof body.requirement === 'object' ? body.requirement : {}
  const backendBranch = assertSafeGitBranchName(body?.backendBranch || '') || ''
  const frontendBranch = assertSafeGitBranchName(body?.frontendBranch || '') || ''
  if (!backendBranch && !frontendBranch) throw new Error('请先填写后端或前端分支')

  const title = String(
    requirement.requirementTitle ||
      requirement.requirement_title ||
      requirement.storyTitle ||
      requirement.story?.title ||
      ''
  ).trim()
  if (!title) throw new Error('缺少需求标题，无法保存映射')

  const key = requirementMappingKey(requirement)
  const requirementMappingId = String(requirement.mappingId || requirement.mapping_id || '').trim()
  const titleCandidates = new Set(
    [
      requirement.documentTitle,
      requirement.document_title,
      requirement.requirementTitle,
      requirement.requirement_title,
      requirement.storyTitle,
      requirement.story?.title
    ]
      .map((value) => String(value || '').trim().toLowerCase())
      .filter(Boolean)
  )
  const data = loadRequirementAppBranchMapFile()
  const mappings = data.mappings
  let mapping = mappings.find((item) => {
    if (!item) return false
    const itemKey = requirementMappingKey({
      requirementTitle: item.requirement_title,
      storyId: item?.story?.id || item?.story_id
    })
    return key ? itemKey === key : String(item.requirement_title || '').trim() === title
  })
  if (!mapping && requirementMappingId && requirementMappingId !== 'feishu-project-mcp') {
    mapping = mappings.find((item) => String(item?.mapping_id || '').trim() === requirementMappingId)
  }
  if (!mapping && titleCandidates.size) {
    mapping = mappings.find((item) => {
      const itemTitles = [item?.requirement_title, item?.story?.title]
        .map((value) => String(value || '').trim().toLowerCase())
        .filter(Boolean)
      return itemTitles.some((itemTitle) => titleCandidates.has(itemTitle))
    })
  }
  if (!mapping) {
    mapping = {
      mapping_id: key || `requirement-${Date.now()}`,
      requirement_title: title,
      aliases: [],
      story: {
        id: normalizeStoryId(requirement.storyId || requirement.story_id || ''),
        title: String(requirement.storyTitle || requirement.story?.title || '').trim(),
        url: String(requirement.storyUrl || requirement.story?.url || '').trim()
      },
      applications: [],
      evidence: [],
      notes: '由 agent-analysis-ui 缺陷提交页保存，用于后续分支下拉和需求匹配。'
    }
    mappings.push(mapping)
  }

  mapping.requirement_title = String(mapping.requirement_title || title).trim() || title
  mapping.story = {
    ...(mapping.story && typeof mapping.story === 'object' ? mapping.story : {}),
    id: normalizeStoryId(mapping?.story?.id || requirement.storyId || requirement.story_id || ''),
    title: String(mapping?.story?.title || requirement.storyTitle || '').trim(),
    url: String(mapping?.story?.url || requirement.storyUrl || '').trim()
  }
  if (!Array.isArray(mapping.applications)) mapping.applications = []

  const matchedApps = Array.isArray(requirement.matchedApplications) ? requirement.matchedApplications : []
  const appsToAdd = []
  for (const app of matchedApps) {
    const matchedAs = String(app?.matchedAs || '').toLowerCase()
    const fallbackLayer = matchedAs === 'frontend' ? 'frontend' : matchedAs === 'backend' ? 'backend' : app?.layer || ''
    appsToAdd.push(normalizeRequirementMappingApp(app, fallbackLayer))
  }
  if (backendBranch) appsToAdd.push(normalizeRequirementMappingApp({ workBranch: backendBranch, source: 'agent-analysis-ui' }, 'backend'))
  if (frontendBranch) appsToAdd.push(normalizeRequirementMappingApp({ workBranch: frontendBranch, source: 'agent-analysis-ui' }, 'frontend'))

  const seen = new Set(
    mapping.applications.map((app) => `${normalizeBranchValue(app?.work_branch)}\n${String(app?.layer || '').toLowerCase()}`)
  )
  for (const app of appsToAdd) {
    if (!app) continue
    const appKey = `${normalizeBranchValue(app.work_branch)}\n${String(app.layer || '').toLowerCase()}`
    if (seen.has(appKey)) continue
    seen.add(appKey)
    mapping.applications.push(app)
  }

  data.updated_at = formatLocalDate()
  data.mappings = mappings
  await saveRequirementAppBranchMapFile(data)
  return listRequirementBranchMappingOptions()
}

function requirementMappingMatchesBranch(mapping, backendBranch, frontendBranch) {
  const apps = Array.isArray(mapping?.applications) ? mapping.applications : []
  const backend = normalizeBranchValue(backendBranch)
  const frontend = normalizeBranchValue(frontendBranch)
  const hits = []
  for (const app of apps) {
    const appName = String(app?.name || '').trim()
    const workBranch = normalizeBranchValue(app?.work_branch)
    const layer = String(app?.layer || '').toLowerCase()
    const isBackend = layer === 'backend' || layer === 'server'
    const isFrontend = layer === 'frontend' || layer === 'fe'
    if (backend && (workBranch === backend || appName === backend) && (isBackend || !isFrontend)) {
      hits.push({ ...app, matchedAs: 'backend' })
    }
    if (frontend && (workBranch === frontend || appName === frontend) && (isFrontend || !isBackend)) {
      hits.push({ ...app, matchedAs: 'frontend' })
    }
  }
  return hits
}

function findRequirementByBranches(backendBranch, frontendBranch) {
  const mappings = loadRequirementAppBranchMappings()
  const candidates = []
  for (const mapping of mappings) {
    const hits = requirementMappingMatchesBranch(mapping, backendBranch, frontendBranch)
    if (!hits.length) continue
    candidates.push({
      mappingId: String(mapping.mapping_id || ''),
      requirementTitle: String(mapping?.story?.title || '').trim(),
      documentTitle: String(mapping.requirement_title || '').trim(),
      documentUrl: String(mapping?.story?.url || '').trim(),
      storyId: normalizeStoryId(mapping?.story?.id || mapping?.story_id || ''),
      storyTitle: String(mapping?.story?.title || '').trim(),
      storyUrl: String(mapping?.story?.url || '').trim(),
      mappingOnly: !normalizeStoryId(mapping?.story?.id || mapping?.story_id || ''),
      matchedApplications: hits.map((app) => ({
        name: String(app?.name || ''),
        layer: String(app?.layer || ''),
        workBranch: String(app?.work_branch || ''),
        matchedAs: app?.matchedAs || ''
      }))
    })
  }
  candidates.sort((a, b) => {
    const storyDifference = Number(Boolean(b.storyId)) - Number(Boolean(a.storyId))
    return storyDifference || b.matchedApplications.length - a.matchedApplications.length
  })
  return candidates[0] || null
}

function branchMappingFallbackApps(backendBranch, frontendBranch, existingMatches = []) {
  const local = findRequirementByBranches(backendBranch, frontendBranch)
  if (!local?.matchedApplications?.length) return []
  const existing = new Set(existingMatches.map((item) => item?.app).filter(Boolean))
  const out = []
  for (const app of local.matchedApplications) {
    const name = assertSafeAppName(app.name)
    if (!name || existing.has(name)) continue
    const matchedAs = String(app.matchedAs || '').toLowerCase()
    out.push({
      app: name,
      path: resolveAppDir(name),
      backendBranch: matchedAs === 'backend' ? backendBranch : '',
      frontendBranch: matchedAs === 'frontend' ? frontendBranch : '',
      matchedBy: 'branch-mapping',
      source: local.documentTitle || local.requirementTitle || local.mappingId || 'branch-map',
      skipCheckout: true,
      requirementTitle: local.documentTitle || local.requirementTitle || local.storyTitle || '',
      storyId: local.storyId || ''
    })
  }
  return out
}

async function findRequirementByBranchesViaMcp(backendBranch, frontendBranch, localMapping = null) {
  const config = resolveFeishuProjectMcpConfig()
  if (!config.configured) return null
  await createFeishuMcpSession(config)
  const toolsResult = await callFeishuProjectMcp(config, 'tools/list', {})
  const tools = extractMcpToolList(toolsResult)
  if (!tools.length) return null
  const localTitle = String(localMapping?.documentTitle || localMapping?.requirementTitle || localMapping?.storyTitle || '').trim()
  const input = {
    reportName: [localTitle, backendBranch, frontendBranch].filter(Boolean).join(' '),
    testcaseName: localTitle || [backendBranch, frontendBranch].filter(Boolean).join(' '),
    source: '分支需求匹配',
    title: localTitle,
    module: localTitle,
    backendBranch,
    frontendBranch,
    tester: REPORT_DEFECT_DEFAULT_TESTER
  }
  const { story, keyword, matchedBy } = await findReportDefectStory(config, tools, input, '')
  if (!story) return null
  const storyId = storyIdFromBrief(story)
  const storyTitle = storyNameFromBrief(story)
  const owner = await selectOwnerFromStoryAndCode(story, input).catch(() => ({ owner: '', ownerName: '', layer: '', roleMatched: '' }))
  const ownerCandidates = storyDeveloperOwners(story, { backendBranch, frontendBranch })
  return {
    mappingId: 'feishu-project-mcp',
    requirementTitle: storyTitle || '已匹配需求',
    storyId,
    storyTitle,
    storyUrl: localMapping?.documentUrl || '',
    documentTitle: localMapping?.documentTitle || '',
    documentUrl: localMapping?.documentUrl || '',
    mappingOnly: false,
    matchedBy,
    keyword,
    tester: REPORT_DEFECT_DEFAULT_TESTER,
    owner: owner.owner || '',
    ownerName: owner.ownerName || '',
    ownerLayer: owner.layer || '',
    ownerRoleMatched: owner.roleMatched || '',
    ownerCandidates,
    matchedApplications: []
  }
}

async function resolveRequirementByBranches(backendBranch, frontendBranch) {
  const local = findRequirementByBranches(backendBranch, frontendBranch)
  if (local?.storyId && requirementLooksRelevantToBranches(local, backendBranch, frontendBranch)) return local
  const requirement = await withTimeout(
    findRequirementByBranchesViaMcp(backendBranch, frontendBranch, local),
    BRANCH_REQUIREMENT_MCP_TIMEOUT_MS,
    'branch requirement MCP match timed out'
  ).catch(() => null)
  if (requirementLooksRelevantToBranches(requirement, backendBranch, frontendBranch)) return requirement
  return local || null
}

function normalizeBranchAppContexts(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const app = assertSafeAppName(item.app)
    if (!app) continue
    const backendBranch = assertSafeGitBranchName(item.backendBranch) || ''
    const frontendBranch = assertSafeGitBranchName(item.frontendBranch) || ''
    if (!backendBranch && !frontendBranch) continue
    const key = `${app}\n${backendBranch}\n${frontendBranch}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      app,
      backendBranch,
      frontendBranch,
      skipCheckout: item.skipCheckout === true,
      matchedBy: compactText(item.matchedBy || '', 80),
      source: compactText(item.source || '', 120),
      requirementTitle: compactText(item.requirementTitle || '', 180),
      storyId: normalizeStoryId(item.storyId || ''),
      owner: compactText(item.owner || '', 120),
      ownerName: compactText(item.ownerName || '', 120),
      ownerLayer: compactText(item.ownerLayer || '', 40)
    })
    if (out.length >= 120) break
  }
  return out
}

function branchContextLabel(ctx) {
  const parts = []
  if (ctx.backendBranch) parts.push(`后端 ${ctx.backendBranch}`)
  if (ctx.frontendBranch) parts.push(`前端 ${ctx.frontendBranch}`)
  return parts.join('；') || '未指定分支'
}

function buildBranchContextSummary(contexts) {
  const list = Array.isArray(contexts) ? contexts : []
  if (!list.length) return ''
  return list
    .map((c, i) => `${i + 1}. ${c.app}（${branchContextLabel(c)}）\n   路径：${resolveAppDir(c.app)}`)
    .join('\n')
}

async function checkoutBranchAppContexts(contexts) {
  const list = normalizeBranchAppContexts(contexts)
  if (!list.length) return { ok: true, skipped: true, reason: 'no branch matched apps' }
  const appGroups = [...list.reduce((groups, ctx) => {
    const group = groups.get(ctx.app) || []
    group.push(ctx)
    groups.set(ctx.app, group)
    return groups
  }, new Map()).values()]
  const concurrency = Math.min(6, Math.max(1, Number(process.env.AGENT_CONTEXT_CHECKOUT_CONCURRENCY || 3)))
  const groupedResults = await mapWithConcurrency(appGroups, concurrency, async (group) => {
    const results = []
    for (const ctx of group) {
      const dir = resolveAppDir(ctx.app)
      if (!dir) return { ok: false, error: `无法解析应用目录：${ctx.app}` }
      if (ctx.skipCheckout) {
        results.push({
          app: ctx.app,
          skipped: true,
          reason: ctx.matchedBy || 'requirement-fallback',
          branch: branchForSingleAppContext(ctx)
        })
        continue
      }
      const branches = [...new Set([ctx.backendBranch, ctx.frontendBranch].filter(Boolean))]
      for (const branchName of branches) {
        const co = await checkoutWorkspaceBranch(dir, branchName)
        if (!co.ok) return { ok: false, error: `${ctx.app}: ${co.error}` }
        results.push({ app: ctx.app, branch: branchName, ...co })
      }
    }
    return { ok: true, results }
  })
  const failure = groupedResults.find((result) => !result.ok)
  if (failure) return failure
  return { ok: true, multi: true, results: groupedResults.flatMap((result) => result.results) }
}

function branchForSingleAppContext(ctx) {
  return ctx?.backendBranch || ctx?.frontendBranch || 'master'
}

async function resolveAgentWorkspaceContext({ useAppContext, app, branch, branchAppContexts, crossServiceText = '' }) {
  const useWorkspaceRootForCrossService = isCrossServiceTestText(crossServiceText)
  if (branchAppContexts.length === 1) {
    const ctx = branchAppContexts[0]
    const cwd = resolveAppDir(ctx.app)
    if (!cwd) return { ok: false, error: `无法解析应用目录：${ctx.app}` }
    const branchName = branchForSingleAppContext(ctx)
    if (ctx.skipCheckout) {
      return {
        ok: true,
        cwd: useWorkspaceRootForCrossService ? WORKSPACE_ROOT : cwd,
        co: { ok: true, skipped: true, reason: ctx.matchedBy || 'requirement-fallback', app: ctx.app },
        agentApp: ctx.app,
        agentBranch: branchName,
        branchAppContexts: useWorkspaceRootForCrossService ? [ctx] : []
      }
    }
    const co = await checkoutWorkspaceBranch(cwd, branchName)
    if (!co.ok) return { ok: false, error: `${ctx.app}: ${co.error}` }
    return {
      ok: true,
      cwd: useWorkspaceRootForCrossService ? WORKSPACE_ROOT : cwd,
      co: { ...co, app: ctx.app },
      agentApp: ctx.app,
      agentBranch: branchName,
      branchAppContexts: useWorkspaceRootForCrossService ? [ctx] : []
    }
  }

  if (branchAppContexts.length > 1) {
    const co = await checkoutBranchAppContexts(branchAppContexts)
    if (!co.ok) return { ok: false, error: co.error }
    return {
      ok: true,
      cwd: WORKSPACE_ROOT,
      co,
      agentApp: '多应用上下文',
      agentBranch: '多分支',
      branchAppContexts
    }
  }

  if (useAppContext) {
    const cwd = resolveAppDir(app)
    if (!cwd) return { ok: false, error: 'invalid app' }
    const co = await checkoutWorkspaceBranch(cwd, branch)
    if (!co.ok) return { ok: false, error: co.error }
    return {
      ok: true,
      cwd: useWorkspaceRootForCrossService ? WORKSPACE_ROOT : cwd,
      co,
      agentApp: app,
      agentBranch: branch,
      branchAppContexts: useWorkspaceRootForCrossService
        ? [{ app, backendBranch: branch, frontendBranch: '', matchedBy: 'cross-service-workspace' }]
        : []
    }
  }

  return {
    ok: true,
    cwd: WORKSPACE_ROOT,
    co: { ok: true, skipped: true, reason: 'workspace-root-mode' },
    agentApp: 'freenomwork',
    agentBranch: '(未限定)',
    branchAppContexts: []
  }
}

/** 防止路径/引用注入；与界面下列表风格一致（可含 /，无 ..） */
function assertSafeGitBranchName(branch) {
  const raw = String(branch ?? '')
    .trim()
    .replace(/^refs\/heads\//i, '')
    .replace(/^refs\/remotes\/origin\//i, '')
    .replace(/^origin\//i, '')
  if (!raw || raw.length > 240) return null
  if (/[\n\r\0]/.test(raw)) return null
  if (raw.startsWith('-') || raw === '.' || raw === '..') return null
  if (/\.\./.test(raw)) return null
  if (/^HEAD$/i.test(raw)) return null
  if (raw.startsWith('refs/')) return null
  if (raw.includes('@{')) return null
  return raw
}

function gitProcErrorMessage(err) {
  if (!err) return ''
  const stderr = err.stderr != null ? (Buffer.isBuffer(err.stderr) ? err.stderr.toString('utf8') : String(err.stderr)) : ''
  const stdout = err.stdout != null ? (Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : String(err.stdout)) : ''
  return (stderr || stdout || (err instanceof Error ? err.message : String(err)) || '').trim()
}

/**
 * 在调用 Cursor 本地 Agent 前，将应用仓库检出到所选分支，保证读到的文件与分支一致。
 * - 设 AGENT_UI_SKIP_GIT_CHECKOUT=1/true 则跳过（仍把分支写进 prompt）。
 * - 非 git 目录：跳过。
 * - 远程分支为准：fetch origin 后强制 switch/reset 到 origin/&lt;branch&gt;，覆盖 tracked 本地修改。
 */
async function checkoutWorkspaceBranch(repoPath, branch) {
  const skip = String(process.env.AGENT_UI_SKIP_GIT_CHECKOUT || '')
    .trim()
    .toLowerCase()
  if (skip === '1' || skip === 'true' || skip === 'yes') {
    return { ok: true, skipped: true, reason: 'AGENT_UI_SKIP_GIT_CHECKOUT' }
  }

  const name = assertSafeGitBranchName(branch)
  if (!name) {
    return { ok: false, error: '非法分支名，请从列表中选择有效分支。' }
  }

  let inside = false
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'rev-parse', '--is-inside-work-tree'], {
      maxBuffer: 64 * 1024
    })
    inside = stdout.trim() === 'true'
  } catch {
    inside = false
  }
  if (!inside) {
    return { ok: true, skipped: true, reason: 'not a git repository' }
  }

  const headShort = async () => {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'rev-parse', '--short', 'HEAD'], {
      maxBuffer: 64 * 1024
    })
    return stdout.trim()
  }

  const trackedDirtyFiles = async () => {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', repoPath, 'status', '--porcelain', '--untracked-files=no'],
      { maxBuffer: 1024 * 1024 }
    )
    return stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => line.replace(/^[ MADRCU?!]{1,2}\s+/, '').trim())
      .filter(Boolean)
  }

  const remoteRef = `refs/remotes/origin/${name}`
  const remoteBranch = `origin/${name}`
  const localRef = `refs/heads/${name}`
  const refspec = `+refs/heads/${name}:${remoteRef}`
  let overwrittenFiles = []
  try {
    overwrittenFiles = await trackedDirtyFiles()
  } catch {
    overwrittenFiles = []
  }

  const refExists = async (ref) => {
    try {
      await execFileAsync('git', ['-C', repoPath, 'show-ref', '--verify', '--quiet', ref], {
        maxBuffer: 64 * 1024
      })
      return true
    } catch {
      return false
    }
  }

  const checkoutFromRef = async (ref, { warning = '', fetched = false, forceSynced = false } = {}) => {
    await execFileAsync('git', ['-C', repoPath, 'reset', '--hard'], {
      maxBuffer: 1024 * 1024
    })
    await execFileAsync('git', ['-C', repoPath, 'switch', '-C', name, ref], {
      maxBuffer: 1024 * 1024
    })
    await execFileAsync('git', ['-C', repoPath, 'reset', '--hard', ref], {
      maxBuffer: 1024 * 1024
    })
    const rev = await headShort()
    return {
      ok: true,
      rev,
      branch: name,
      fetched,
      forceSynced,
      ...(warning ? { warning } : {}),
      overwrittenFiles: overwrittenFiles.slice(0, 20)
    }
  }

  try {
    await execFileAsync('git', ['-C', repoPath, 'fetch', 'origin', refspec, '--prune', '--no-tags'], {
      maxBuffer: 32 * 1024 * 1024,
      timeout: 180_000
    })
  } catch (eFetch) {
    const fetchError = gitProcErrorMessage(eFetch) || '请确认 origin 上存在该分支且网络/权限正常。'
    const warning = `远程分支「${name}」同步失败，已使用本地可用分支继续。${fetchError}`
    if (await refExists(remoteRef)) {
      try {
        return await checkoutFromRef(remoteBranch, { warning, fetched: false, forceSynced: false })
      } catch (eSwitch) {
        return {
          ok: false,
          error: `无法使用本地远程分支「${name}」切换工作区。${gitProcErrorMessage(eSwitch) || '请检查工作区状态。'}`
        }
      }
    }
    if (await refExists(localRef)) {
      try {
        await execFileAsync('git', ['-C', repoPath, 'switch', name], {
          maxBuffer: 1024 * 1024
        })
        const rev = await headShort()
        return {
          ok: true,
          rev,
          branch: name,
          fetched: false,
          forceSynced: false,
          warning,
          overwrittenFiles: overwrittenFiles.slice(0, 20)
        }
      } catch (eSwitch) {
        return {
          ok: false,
          error: `无法使用本地分支「${name}」切换工作区。${gitProcErrorMessage(eSwitch) || '请检查工作区状态。'}`
        }
      }
    }
    return {
      ok: true,
      skipped: true,
      branch: name,
      reason: `远程分支「${name}」同步失败，且本地没有该分支引用；已跳过 checkout，仅把分支写入本次上下文。${fetchError}`,
      warning: fetchError
    }
  }

  if (!(await refExists(remoteRef))) {
    return {
      ok: false,
      error: `origin 上未找到远程分支「${name}」，无法强制同步。`
    }
  }

  try {
    return await checkoutFromRef(remoteBranch, { fetched: true, forceSynced: true })
  } catch (eSwitch) {
    return {
      ok: false,
      error: `已同步远程分支「${name}」，但无法强制切换工作区。${gitProcErrorMessage(eSwitch) || '请检查是否有未跟踪文件与目标分支文件冲突。'}`
    }
  }
}

function attachGitCheckoutMeta(body, co) {
  if (!body || typeof body !== 'object') return body
  const prev = body.meta && typeof body.meta === 'object' ? body.meta : {}
  let gitCheckout
  if (!co) {
    gitCheckout = { skipped: true }
  } else if (co.skipped) {
    gitCheckout = {
      skipped: true,
      ...(co.reason ? { reason: co.reason } : {}),
      ...(co.warning ? { warning: co.warning } : {}),
      ...(co.branch ? { branch: co.branch } : {})
    }
  } else {
    gitCheckout = {
      rev: co.rev,
      branch: co.branch,
      ...(co.fetched ? { fetched: true } : {}),
      ...(co.forceSynced ? { forceSynced: true } : {}),
      ...(co.warning ? { warning: co.warning } : {}),
      ...(Array.isArray(co.overwrittenFiles) && co.overwrittenFiles.length
        ? { overwrittenFiles: co.overwrittenFiles }
        : {})
    }
  }
  const gitCheckouts = co?.multi && Array.isArray(co.results) ? co.results : undefined
  return { ...body, meta: { ...prev, gitCheckout, ...(gitCheckouts ? { gitCheckouts } : {}) } }
}

function mockResponse(body) {
  const { app, branch, question, useAppContext, branchAppContexts } = body
  const ws = useAppContext === false
  const ctxSummary = buildBranchContextSummary(branchAppContexts)
  return {
    analysis: [
      `【演示模式】未配置 CURSOR_API_KEY 或未安装 @cursor/sdk，以下为占位输出。`,
      ``,
      ctxSummary
        ? `多应用上下文：\n${ctxSummary}`
        : ws
        ? `工作区：freenomwork 根目录（未绑定单应用/分支）`
        : `应用：${app}`,
      ctxSummary ? '' : ws ? `分支：（未限定）` : `分支：${branch}`,
      ``,
      `对你问题的快速梳理（示例）：`,
      `- 先确认问题是否与环境、发布分支或配置相关。`,
      ws
        ? `- 在 freenomwork 根目录下搜索相关子项目与脚本，梳理调用链。`
        : ctxSummary
        ? `- 按上方多应用清单同时检查跨端或跨服务改动。`
        : `- 在 ${app} 仓库检出 ${branch}，搜索与现象相关的关键字与调用链。`,
      `- 若涉及接口：核对入参、幂等、与下游超时/重试。`,
      ``,
      `你的问题摘要：`,
      question
    ].join('\n'),
    sql: [
      {
        database: ws ? `workspace_db` : `${app}_db`,
        tables: ['example_order', 'example_task'],
        description: '若需要补偿一条任务记录并更新订单状态，可参考（请按实际表结构修改）',
        statements: [
          [
            `BEGIN;`,
            `-- 示例：插入任务`,
            `INSERT INTO example_task (biz_id, status, created_at)`,
            `VALUES ('DEMO-001', 0, NOW());`,
            ``,
            `-- 示例：更新订单状态`,
            `UPDATE example_order SET status = 2, updated_at = NOW() WHERE id = 10001;`,
            `COMMIT;`
          ].join('\n')
        ]
      }
    ],
    meta: { mode: 'mock', message: '配置 CURSOR_API_KEY 并 npm install @cursor/sdk 后可走真实 Agent。' }
  }
}

function extractJsonObject(text) {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) return null
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
}

function normalizeAgentPayload(parsed, fallbackText) {
  if (parsed && typeof parsed.analysis === 'string') {
    const sql = Array.isArray(parsed.sql) ? parsed.sql : []
    return {
      analysis: parsed.analysis,
      sql: sql.map((s) => ({
        database: String(s.database ?? 'unknown'),
        tables: Array.isArray(s.tables) ? s.tables.map(String) : [],
        description: s.description ? String(s.description) : undefined,
        statements: Array.isArray(s.statements)
          ? s.statements.map(String)
          : typeof s.statements === 'string'
            ? [s.statements]
            : []
      })),
      meta: { mode: 'cursor' }
    }
  }
  return {
    analysis: fallbackText,
    sql: [],
    meta: { mode: 'cursor', message: '未能解析 JSON，已返回原始文本。' }
  }
}

const AGENT_SYSTEM = `你是资深工程师，根据用户给出的应用、分支与问题做根因分析。
若涉及数据库增删改查，请给出「数据库逻辑名、相关表、简短说明」以及可直接参考的 SQL（MySQL 风格即可，用占位符标明不确定字段）。
凡是 SELECT / WITH … SELECT 这类只读查询，FROM、JOIN 涉及的业务表必须写成 MySQL 完全限定表名：\`库名\`.\`表名\`（两侧为反引号），示例：\`lefit_operation\`.\`game\`，避免依赖会话默认库；information_schema 等系统库可保留系统写法。
必须严格只输出一个 JSON 对象，不要 Markdown 围栏，不要其它文字。analysis 里每条主要结论单独成段，段与段之间用一个空行分隔（JSON 字符串中写 \\n\\n）；不要在段首手写 1.2.3.，界面会自动编号。格式：
{"analysis":"第一段……\\n\\n第二段……","sql":[{"database":"库名","tables":["表1"],"description":"说明","statements":["SQL1","SQL2"]}]}
若没有 SQL，sql 用 []。`

const TESTCASE_AUTOCASE_COMPACT_CONTRACT = `
- 先识别 PRD、技术方案、接口文档、代码差异、截图与用户补充材料，明确事实、假设、冲突和待确认项。
- 用例必须覆盖主流程、异常流程、边界/等价类、状态流转、接口契约、数据一致性、回归、用户端交互恢复路径，以及命中的专项风险。
- 每条正式用例保留稳定 ID、标题、模块/场景、优先级、用例类型、冒烟标记、覆盖层、前置条件、测试数据、步骤、预期、清理和备注；步骤与预期逐条对应。
- 前端、后端、用户端和跨系统链路按材料实际归属拆分；未知实现不编造，写入假设或待确认。
- 冒烟只保留最小提测准入集，必须是 P0，且不超过完整用例总数的 20%。
- HTML、完整 Markdown 和脑图版必须表达同一业务事实；正式字段以 HTML/完整 Markdown 为准，脑图版按下方脑图规则组织。
- 生成后自检：用例 ID、标题、步骤、预期、风险补例和三份产物口径一致。`

const TESTCASE_RISK_COMPACT_CONTRACT = `
- 项目风险规则由后端在生成前完成匹配；本次命中的规则会在提示末尾逐条注入，并在发布时做机器校验。
- 命中的 requiredCases 必须落实为正式用例，不得只写风险提示；备注保留对应的 [风险补例:patternKey] 标记。
- 通用高风险链路至少检查幂等、并发、异步/回调、上下游联动、配置开关、定时任务、缓存/快照重算、精度/时间单位、可观测性、用户端返回/关闭/切换/重新选择和三端一致性。
- 出现 Figma、设计稿或截图时，把页面入口、组件和按钮状态、弹窗/浮层、空态、加载态、异常态及跳转恢复转成正式测试点；无法读取画面时列出具体待确认 frame。`

const TESTCASE_GENERATE_SYSTEM = `你是资深测试架构师，负责根据需求文档、PRD、技术方案、接口说明、截图或用户补充材料生成结构化测试用例，并把产物写入本机文件系统。

你必须遵守内部用例生成 skill 的精简执行契约。完整 skill 来自：
${AUTOCASE_SKILL_PATH}

<autocase-contract>
${TESTCASE_AUTOCASE_COMPACT_CONTRACT}
</autocase-contract>

以下是当前本地 XMind 风格画像。若与“只要能导入即可”的宽松写法冲突，以这里的直接导入可读性优先：

<xmind-style-profile>
${XMD_STYLE_PROMPT}
</xmind-style-profile>

脑图版 Markdown 必须遵守以下历史规则；若与 XMind 风格画像摘要冲突，以这份规则为准：

<mindmap-output-rules>
${MINDMAP_OUTPUT_RULES_TEXT || '（未读取到 config/mindmap-output-rules.md；仍需按历史规则生成：需求背景 + 后台/用户端/前端/后端/供应链 + 风险与待确认，用户端承载 App/H5/小程序交互，前端承载 Web/H5 技术实现，参数逐行，测试点按 P0/P1/P2 展开。）'}
</mindmap-output-rules>

项目内测试风险规则仍参与生成，但不重复注入整份规则文件；后端会把本次命中的规则和必测项追加到提示末尾，并在发布时校验：

<testcase-risk-contract>
${TESTCASE_RISK_COMPACT_CONTRACT}
</testcase-risk-contract>

固定输出位置：
${OBSIDIAN_TESTCASE_DIR}

固定产物：
1. 完整测试用例 HTML：testcase_YYYYMMDD_{需求简称}.html
2. 完整测试用例 Markdown：testcase_YYYYMMDD_{需求简称}.md
3. 脑图版 Markdown：testcase_YYYYMMDD_{需求简称}-脑图版.md

执行要求：
- 生成顺序硬要求：先创建上述 3 个目标文件名，优先把 HTML 固定骨架（main-tabs / flowPanel / sqlPanel / casePanel / case-toolbar / case-table / colgroup）写完整并确保能离线打开，再填充业务内容。后端会在生成中途扫描临时目录并提示结构风险；当前策略是产物优先，不会因结构风险中断生成，但最终结果会展示警告。
- 若输出目录不存在，先创建该目录。
- 只生成上述 3 个文件，不生成 XML，不生成冒烟单独 HTML，不生成其它临时说明文件。
- 完整测试用例 HTML 和完整测试用例 Markdown 最终发布到 ${OBSIDIAN_TESTCASE_DIR}；脑图版 Markdown 最终发布到 ${TESTCASE_MINDMAP_DIR}。当前运行可能先写入临时目录，文件名必须保持上述格式，发布器会自动分发。
- HTML 必须是单文件、自包含、可离线打开；排版风格参考 /Users/wangchengjun/Desktop/obsidian/测试用例/testcase_20260513.html，可使用页头、概览卡片、筛选工具、模块分区、用例卡片或列表，但用例内容要易读。
- HTML 模板样式必须固定为 2026-06-12 好版本 \`testcase_20260612_私教自动拉群极致梳理.html\` 的工作台模板，不允许每次重新设计版式：蓝紫渐变头图 + 指标卡 + 资料与假设 + sticky 主 Tab + 流程梳理 + 库表 SQL/SQ + 测试用例明细表格。可以替换文案、节点、SQL 和用例数据，但禁止把 Tab、流程图、SQL 面板退化成普通卡片流或纯文字区块。
- HTML 主内容必须使用固定 Tab 结构：\`<div class="main-tabs">\` 内三个按钮，文案和顺序固定为 \`流程梳理\`、\`库表 SQL\`、\`测试用例\`，并通过 \`data-panel="flowPanel"\`、\`data-panel="sqlPanel"\`、\`data-panel="casePanel"\` 绑定三个 \`section.panel\`。首个 Tab 默认 active。
- \`流程梳理\` 面板必须使用固定结构：\`<section id="flowPanel" class="panel active">\`，第一块 \`section\` 的标题固定为 \`主业务流程图\`，图容器必须是 \`<div class="flow-visual">\`。流程图优先使用内联 SVG，复用 \`flow-node\`、\`flow-node-strong\`、\`flow-decision\`、\`flow-text\`、\`flow-arrow\`、\`flow-branch-label\`、\`flow-note-row\`、\`flow-note\` 等 class；如果业务链路太短，也必须画出 5 个以上节点和至少 1 个判断/异常分支。SVG 箭头样式必须给 \`.flow-arrow\` 设置 \`fill:none\`，所有折线路径用 \`path.flow-arrow\` 时禁止产生黑色填充块。复杂链路必须优先用泳道/分层布局（如“实时链路”“刷数链路”分区），每条泳道内部从左到右，判断分支就近回归主链路；禁止跨泳道大斜线、超宽单行硬排、节点互相遮挡或连线穿过文字。所有 SVG 节点必须预留至少 24px 视觉间距，分支超过 3 个时加宽 viewBox 或拆成上下两层；禁止通过运行时脚本替换成更紧凑的流程图，除非替换后的 \`flow-*\` 或 \`fc-*\` 节点同样通过重叠检测。禁止只输出横向小卡片流程、普通列表或纯 Mermaid 代码块作为 HTML 主流程图。
- \`流程梳理\` 的内容覆盖至少：用户入口/后台配置 -> 用户端/前端动作 -> 接口/任务 -> 数据写入/状态变化 -> 奖励/通知/回流/失败分支。没有后端资料时也要在 SVG 中画出用户端交互流程和“后端待确认”节点，不能省略。
- 流程图判断节点必须做语义自检：判断必须带来真实分流，\`是/否\` 两个分支至少先经过不同业务动作后才允许汇合，不能两条线直接指向同一个处理节点或同一类“继续处理”。每条从 \`flow-decision\` 出来的箭头旁边都必须放置可见 \`text.flow-branch-label\`，明确写出 \`是/否\`、\`命中/未命中\`、\`有/无\`、\`成功/失败\`、\`已达标/未达标\` 等条件；分支标签应使用小号圆角 pill，放在箭头上方、下方或侧边留白处，避免压住箭头线、箭头头部、节点边框或节点文字。不能只在判断菱形内写问题，也不能只在图下说明区解释分支。\`是否为空/是否存在/是否成功/是否达标/是否满足/是否通过/是否有资格\` 这类判断，必须分别画出“已有/命中/成功/达标后的动作”和“缺失/未命中/失败/未达标后的动作”；涉及补数据、反查、查询外部服务时，还必须补第二个判断如\`反查是否成功\`，失败分支连接到记录失败、重试、跳过、中止或人工排查，不能回到正常主链路。V5 保级类流程必须明确画出：\`消费&活跃是否达标\`，\`是/已达标 -> 领取保级奖励或待领取\`，\`否/未达标 -> 展示去保级、进度或跳转完成\`。
- \`流程梳理\` 面板除了主图，还必须包含至少一个结构化说明区：\`grid-2\`、\`kv-table\`、\`flow-note-row\` 三者至少使用其一，用于承载阶段说明、代码锚点、判断点或异常分支。
- 完整 Markdown 中必须有 \`## 流程梳理\`，并用 \`flowchart TD\` 或分层步骤保留同一条主链路；涉及 V5 保级时，Markdown 也必须写明 \`达标 -> 领取奖励\` 和 \`未达标 -> 去保级/进度\`。
- \`库表 SQL/SQ\` 面板必须使用固定结构：\`<section id="sqlPanel" class="panel">\`，第一块标题优先为 \`SQL 排查路径\` 或 \`SQL/SQ 排查路径\`，使用 \`trace-map\` + \`trace-step\` 展示排查步骤；再用 \`query-grid\` + \`query-panel\` + \`sql-details\` + \`pre.code-block\` 展示可复制 SQL/SQ。
- SQL/SQ 查询卡片必须使用素雅低饱和分区色：每个 \`query-panel\` 用不同 \`--sql-accent\`、\`--sql-soft\` 或 \`data-sql-tone\` 轻量区分查询类型，优先使用灰蓝、松绿、沙棕、豆沙、灰紫等低饱和色；禁止高饱和大面积渐变、粗重彩色边框、全部白卡 + 单一深色代码块，禁止只靠标题蓝色区分。
- SQL/SQ 代码字体必须适合阅读：\`pre.code-block\` 使用 \`JetBrains Mono\`、\`Cascadia Code\`、\`SFMono-Regular\`、\`Menlo\`、\`Consolas\` 这类等宽字体栈，字号 13px 左右、行高 1.6 左右、letter-spacing 为 0；必须对 SQL 关键词、函数、占位符、数字、字符串、注释做多色 token 高亮，禁止整块代码只有一种浅色文字。
- 每个包含 \`pre.code-block\` 的 \`sql-details summary\` 右上角必须有复制按钮，按钮 class 固定包含 \`sql-copy-btn\`，文案为「复制」或「复制 SQL」，按钮必须可见且不能是空白块；并带 \`navigator.clipboard.writeText\` + \`document.execCommand('copy')\` 兜底脚本；点击复制时只复制对应 SQL/SQ 代码块，不折叠 details。
- \`库表 SQL/SQ\`必须在 HTML 和完整 Markdown 中出现，内容必须包含 SQL/SQ 排查路径、数据核验点或待确认清单。涉及后端、任务、奖励、订单、配置、状态、埋点、回流、门店/品牌/分群等数据时，至少给出 2 条可复制的只读 SQL/SQ 模板，使用占位符如 \`:uid\`、\`:activityId\`、\`:traceId\`。
- SQL/SQ 示例必须适合窄卡片阅读：长表名统一加短表别名，字段用别名限定；占位符使用短名如 \`:uid\`、\`:lastId\`、\`:limit\`、\`:minConsume\`、\`:minActive\`，禁止使用 \`:consumeAmountThreshold\`、\`:activeDaysThreshold\` 这类过长占位符撑破代码块。
- 需求、技术文档或用例中出现关键接口、类方法、RPC、JsonRPC、HTTP path、\`Api#method\`、\`Rpc#method\` 时，\`库表 SQL/SQ\` 面板必须追加 \`关键接口请求\` 子区：使用 \`request-grid\` + \`request-panel\` + \`request-details\` + \`pre.code-block.request-block\`，代码块必须是 Apifox 可直接导入的 cURL，格式形如 \`curl --location --request POST '{{gateway}}/rpc/Service/method' --header 'Content-Type: application/json' --header 'Authorization: Bearer {{token}}' --data-raw '{...}'\`；同时展示 \`method\`、\`endpoint\`、关键断言，并只提供一个复制整段 cURL 的按钮，禁止拆分成多个复制入口。未知网关、token、环境、账号、业务 ID 用 \`{{gateway}}\`、\`{{token}}\`、\`{{uid}}\`、\`{{traceId}}\`、\`{{bizKey}}\` 这类占位符，并在文案标注“待确认”，禁止编造真实域名和鉴权值。
- \`关键接口请求\` 卡片布局必须防止 endpoint 竖排：\`.request-endpoint\` 单独一行、\`white-space: nowrap; overflow: hidden; text-overflow: ellipsis;\`；环境下拉和完整 URL 使用独立的 \`.request-env-inline\` 工具条，推荐 \`grid-template-columns: minmax(150px, 220px) minmax(0, 1fr)\`。禁止把 endpoint 与环境控件放进 \`minmax(0,1fr) minmax(240px,...)\` 这类窄双列；禁止在 \`.request-endpoint\` 或 \`.request-env-inline\` 使用 \`overflow-wrap:anywhere\`、\`word-break:break-all\`、\`word-break:break-word\`，否则会把 URL/接口名逐字竖排。
- \`关键接口请求\` 卡片必须底部对齐：\`.request-grid\` 使用 \`align-items: stretch\`；\`.request-panel\` 使用纵向 flex 布局并填满所在网格高度；断言区在上，\`.request-details\` / \`.request-runner\` 在下方贴底；同一行卡片的 cURL 深色块底边必须齐平。移动端 \`.request-env-inline\` 必须改为单列，避免完整 URL 被挤成几个字符。
- \`关键接口请求\` 卡片必须与 SQL 卡片一样使用素雅低饱和分区色，优先覆盖核心查询、提交/领取、状态变更、回滚/退款/回收等接口；每个请求卡至少包含 2-3 条断言，说明响应码/字段、落库状态、幂等或副作用如何用本区 SQL/SQ 验证。
- 所有诊断、排查、抽样和明细 SQL/SQ 默认使用 \`LIMIT 10\`，除非需求明确要求其它数量；埋点事件详情和属性空值检查同样固定使用 10 条上限，不要沿用旧的 100 条上限。
- 每份完整测试用例 HTML 都必须在 \`</body>\` 前提供结构化埋点配置：\`<script type="application/json" id="agent-tracking-definitions">[...]</script>\`。数组元素固定为 \`{"event":"事件英文名","label":"中文名称","requiredProperties":["必填属性英文名"],"allowedButtonStatus":["允许枚举"]}\`；\`allowedButtonStatus\` 仅在文档明确给出 \`button_status\` 枚举时填写。没有已确认埋点时也必须输出空数组 \`[]\`，不能猜测事件名。发布器会自动注入统一的「神策埋点一键核验」界面，并把该配置安全提交给本地 Hue API 核验服务，生成内容不要另写一套执行按钮或任意 SQL 执行脚本。
- PRD/技术文档/ORD/用例中出现埋点事件、曝光、点击、上报、event、track、button_type、product_name、category_code、resource_scene、resource_style、merchant_id、resource_cardname 等内容时，\`库表 SQL/SQ\` 必须追加「埋点事件属性核验」query-panel：严格使用 PRD/技术文档埋点表里的事件英文变量名和属性英文变量名，从 \`events\` 表按 \`event\` 查询属性；曝光和点击事件只有文档明确给出时才分别查询，不要用 \`:exposureEvent\`、\`:clickEvent\` 或泛化字段占位替代已知事件名/属性名；SQL 代码块必须保留真实单引号 \`'\` 和反引号 \`\`\`，禁止把 SQL 中的引号渲染成 \`&#39;\`、\`&quot;\` 等 HTML 实体；再追加「埋点必填属性空值检查」query-panel，对 PRD/技术文档要求的必填属性使用 \`IS NULL\` 检查。首页导购模块固定使用 Android 口径且不要再写已废弃的 \`resource_brand\`，展示商户字段统一使用 \`merchant_id\`：曝光事件 \`SELECT resource_scene,resource_style,merchant_id FROM events WHERE event = 'homepage_guide_exposure' AND \`$lib\` = 'Android' LIMIT 10;\`；背景图点击 \`SELECT resource_scene,merchant_id FROM events WHERE event = 'homepage_guide_banner_click' AND \`$lib\` = 'Android' LIMIT 10;\`；商品点击 \`SELECT resource_scene,merchant_id,resource_cardname FROM events WHERE event = 'homepage_guide_product_click' AND \`$lib\` = 'Android' LIMIT 10;\`；按钮点击 \`SELECT resource_scene,resource_style,merchant_id FROM events WHERE event = 'homepage_guide_button_click' AND \`$lib\` = 'Android' LIMIT 10;\`。首页导购空值检查必须按上述事件分别检查对应字段，例如曝光检查 \`resource_scene/resource_style/merchant_id\`，商品点击检查 \`resource_scene/merchant_id/resource_cardname\`。通用样式示例：\`SELECT product_name, category_code FROM events WHERE event = 'le_coins_exchange_page_exposure' LIMIT 10;\`、\`SELECT product_name, category_code FROM events WHERE event = 'le_coins_exchange_page_click' LIMIT 10;\`、\`SELECT product_name, category_code FROM events WHERE event = 'le_coins_exchange_page_exposure' AND product_name IS NULL LIMIT 10;\`。如果事件名或属性名未知，不能省略埋点核验，必须在 SQL/SQ 待确认清单写明需要补充的事件名和属性名；对应 HTML 的 \`agent-tracking-definitions\` 必须保持 \`[]\`，待确认后再填写。
- 纯前端、小程序组件或暂未拿到库表名的需求也不能删除 SQL/SQ 区块；必须输出“SQL/SQ 待确认清单”，列出需要研发补充的库表、字段、traceId、日志或埋点查询口径，并给出可执行前置的数据核验问题。
- HTML 的库表 SQL/SQ 区块要能复制查看；必须使用 \`details.sql-details\` + \`pre.code-block\` + \`button.sql-copy-btn\`。完整 Markdown 中必须有 \`## 库表 SQL\` 或 \`## SQL/SQ 核验\`，SQL 使用 \`\`\`sql 代码块；没有明确 SQL 时使用待确认列表但标题仍必须保留。
- HTML 明细表格严禁展示低信息密度辅助列：用例类型、覆盖层、冒烟/冒烟标记；这些字段只可用于筛选、分区、标签或 Markdown 明细，不要作为表格列，也不要保留空白占位列。
- HTML 明细表格优先展示：用例 ID、标题/描述、模块/场景、优先级、前置条件、测试数据/数据准备/请求参数、操作步骤、预期结果、后置清理、备注。
- 命中端上、用户端、客户端、三端、iOS、Android、鸿蒙、Harmony、H5、小程序、App、弹窗、返回、关闭、取消、切换、门店、兑换中心、确认按钮、倒计时、置灰、重复点击、弱网等词时，必须在 HTML 和完整 Markdown 中生成“用户端交互”专项用例，模块/场景优先写为 \`用户端交互/页面入口\`、\`用户端交互/弹窗恢复路径\`、\`用户端交互/三端一致性\`。这些用例不依赖三端代码齐全才生成；代码只作为定位补充，不能替代产品交互预期。
- 用户端交互专项必须按用户触点拆分：入口点击、页面/弹窗展示、返回按钮、右上角关闭 icon、取消/返回 CTA、切换门店/重新选择、确认按钮可点/置灰/倒计时、重复点击、防抖、弱网/接口失败、返回后状态刷新、切后台恢复。涉及多端时，至少补一条 iOS/Android/鸿蒙或 H5/小程序一致性用例；如果端范围未知，在前置条件和备注标 \`<待确认三端范围>\`。
- 隐性用户端风险必须靠业务逻辑主动推导：当材料出现权益、兑换、兑换码、卡、券、奖励、库存、门店、适用门店、可用范围、当前门店、切换门店、兑换中心等对象时，即使文档没有明说，也要补风险/待确认用例覆盖单个权益、多个权益、当前门店可兑、当前门店不可兑、无可兑门店、返回/关闭/切换门店是否让用户脱离卡死状态、确认按钮是否误触发兑换。能从材料确定的预期写明确；不能确定的预期必须在备注标 \`[风险推导][待确认]\`，不要伪装成 PRD 已确认。
- HTML 的「测试用例」Tab 固定使用 2026-06-22 V5 报告的清晰表格模式：\`case-toolbar\` 筛选条 + \`case-tab\` 胶囊按钮 + \`table.case-table\` 宽表 + \`colgroup\` 固定列宽。视觉基线是浅灰页面、白色卡片、浅蓝表头、所有表头文字居中、13-14px 表格文字、克制行高、P0/P1 胶囊标签；禁止生成大字号稀疏表、普通浏览器表格或卡片堆叠用例。
- HTML 用例明细表格的「优先级」列必须保持可定位结构：表头文本为「优先级」或 class 包含 \`col-priority\`，每行优先级单元格保留 P0/P1/P2/P3 文本，供运行时自动增强为“执行勾选小方块 + 优先级胶囊”。勾选状态按报告 URL + 用例 ID 存入浏览器 \`localStorage\`，用于记忆哪些用例已执行；生成内容不要手写另一套执行状态控件，避免和运行时冲突。
- HTML 用例筛选条必须包含 \`case-toolbar\`，按钮 class 固定为 \`case-tab\`，至少有 \`data-case-filter="all"\`、\`client\`、\`frontend\`、\`backend\`、\`smoke\` 或 \`e2e\`；存在用户端交互用例时必须有 \`data-case-filter="client"\`，按钮文案可写「用户端」。激活按钮使用蓝紫渐变或蓝色主色填充，未激活按钮为白底/浅灰边框。
- HTML 用例明细表格必须使用稳定列宽：\`table.case-table { min-width: 2600px; width: 100%; table-layout: fixed; border-collapse: collapse; }\`，并在 \`table\` 里输出 \`<colgroup>\` 固定列宽。内容列固定为：用例 ID 120px、标题/描述 260px、模块/场景 190px、优先级 90px、前置条件 250px、测试数据 300px、操作步骤 520px、预期结果 420px、后置清理 190px、备注 260px；运行时会在最后追加 96px 的「操作」列，承载删除按钮。
- HTML 用例明细表最后一列必须支持删除当前视图中的用例：操作列表头写「操作」，行内按钮文案写「删除」。删除状态按报告 URL + 用例 ID 存入浏览器 \`localStorage\`，刷新后继续隐藏；「恢复删除」只在右侧执行状态操作区保留一个入口，筛选按钮区禁止生成独立 \`.restore-btn\`。删除只影响当前报告视图，不代表从正式 Markdown/源文件永久移除。
- HTML 报告主容器必须使用 \`width: 100%\`、\`max-width: none\`，桌面端左右仅保留 16-36px 响应式边距；用例宽表在 \`.table-wrap\` 内横向滚动，禁止用 1240/1360/1440/1480px 固定上限缩窄整页。
- HTML 的「操作步骤」列必须显著放宽，\`col-steps\` 或 \`steps\` 列宽不得小于 500px，推荐 520px；「预期结果」列不得小于 400px；前置条件/测试数据等短列适当压缩；单元格只能正常按词/标点换行，避免步骤内容被挤成逐字竖排。
- HTML 表格普通单元格禁止使用会导致中文逐字断行的 CSS：不得在 \`table\`、\`th\`、\`td\`、\`.case-table th/td\` 上设置 \`overflow-wrap:anywhere\`、\`word-break:break-all\` 或 \`word-break:break-word\`。普通表格文本使用 \`word-break: normal; overflow-wrap: break-word; line-break: auto;\`；长 URL 或代码单独放到 \`code/pre\` 内处理。
- HTML 明细表格容器只能负责横向滚动：\`.table-wrap\` 必须使用 \`overflow-x: auto; overflow-y: visible; max-height: none;\`，禁止设置固定高度、限制高度的 \`max-height\`、\`overflow: auto\` 或 \`overflow-y: auto/scroll\`；纵向阅读必须使用整张网页滚动到底部，不要在表格区域生成独立纵向滚动条。
- HTML 用例明细表头禁止使用 \`position: sticky\`、\`top\` 或悬浮定位；\`th\` 必须是普通表头，避免表头遮挡首行用例内容。
- 完整测试用例 Markdown 用于 Obsidian/归档/人工查看，必须保持与 HTML 同等用例细度和字段完整度。
- 完整测试用例 Markdown 的章节顺序必须包含：\`## 流程梳理\`、\`## 库表 SQL\` 或 \`## SQL/SQ 核验\`、\`## 冒烟聚合\`、业务模块用例。不要只输出文档信息、覆盖维度和用例列表。
- 脑图版 Markdown 用于 XMind 直接导入，必须使用层级标题、分点列表和缩进表达；不要把用例主体写成表格。
- 脑图版 Markdown 必须优先写成“脑图友好”结构，而不是纯文档结构：主干节点保持短标题，关键步骤展开成子节点，其余细节压缩到末级节点或尾部章节。
- 这次只允许调整“风格/层级组织”，不允许降低原有测试用例细度：不要减少用例数量，不要合并原本独立的步骤/预期/字段，不要把详细断言压缩成摘要。
- 脑图版 Markdown 是“测试点脑图”，不是正式用例表；必须按历史 \`mindmap-output-rules.md\` 风格生成：顶部精简、参数逐行、测试点展开、复合规则按条件分支拆开。
- 脑图版 Markdown 固定骨架优先为：\`需求背景\`、\`后台\`、\`用户端\`、\`前端\`、\`后端\`、\`供应链\`、\`风险与待确认\`；\`用户端\` 专门承载 App、H5、小程序等用户侧交互，\`前端\` 保留技术归属含义：后台 Web/CMS、独立 Web 前端、H5 代码实现或组件实现可放在前端；\`供应链\` 只有资料明确出现供应、履约、结算、库存、售后费用等内容时才输出，没有明确内容时不要生成空节点。
- 脑图版 \`需求背景\` 下的 \`PRD：\`、\`技术文档：\`、\`Figma：\` 后面只能拼接裸链接，例如 \`PRD：https://...\`、\`Figma：https://www.figma.com/design/...\`；不要写文档标题、文档名、说明文字或 Markdown 链接。PRD/技术文档没有链接时只写 \`<待补充>\`，Figma 没有链接时省略。
- 输入材料、飞书文档正文或附件摘录出现 Figma/设计稿/原型/截图/frame/prototype 时，脑图版必须结合设计稿线索补充页面入口、页面标题、按钮状态、弹窗/浮层、空态、加载态、异常态、返回/关闭、跨页面跳转和三端一致性测试点；无法访问 Figma 时不要编造画面，把需要授权、截图或确认的 frame 写入 \`风险与待确认\`。
- \`后台\`、\`用户端\`、\`前端\`、\`后端\` 下二级是大功能模块，三级是小功能点，小功能点后用一句话写业务规则；四级只放条件分支、明确接口、对应参数、展开后的测试点、必要截图。用户端下必须优先拆页面入口、弹窗、返回/关闭、切换门店/重新选择、确认按钮状态、三端一致性等小功能点。
- 复合规则必须拆成“条件维度 -> 状态/分支”节点，再接测试点；接口和参数仍放在功能点下，不要把接口混进条件分支里。
- 找不到明确接口名时，不写接口节点，也不写参数节点；相关缺口放到末尾“风险与待确认”。
- 参数只写新增或改动内容，必须展开成子节点，一个参数一行，不要把多个参数写在同一行。
- 测试点必须展开为 \`测试点 -> P0/P1/P2\`，不要压缩在同一行。
- 脑图版 Markdown 不输出 \`模块/场景\`、\`优先级\`、\`用例类型\`、\`冒烟标记\`、\`覆盖层\`、\`前置条件\`、\`测试数据\`、\`操作步骤\`、\`预期结果\`、\`后置清理\`、\`备注\` 这些正式字段名；这些字段只保留在完整 Markdown/HTML。
- 脑图版 Markdown 不输出证据标签、技术补充分组、背景代码信息节点，也不输出大段 \`改动类型\`、\`位置/入口\`、\`业务规则\` 分组；业务规则直接写在小功能点后的一句话里。
- 脑图版 Markdown 严禁输出 FE_001、BE_001、E2E_001、TC_001 等用例编号节点；完整 Markdown 可以保留用例 ID。
- 脑图版 Markdown 禁止输出内容为空的章节或节点；如果“假设说明”“执行前补充项”“补充说明”等尾部章节没有任何有效内容，整节必须省略，不要保留空标题。
- 脑图节点标题尽量采用短句命名，避免把长段前置条件或完整断言句直接写进高层标题。
- 操作步骤与预期结果保持原有细度，默认逐条展开；风格调整只改变挂载位置与标题样式，不改变断言密度。
- 冒烟标记、覆盖层、后置清理、备注等辅助信息不要挤占主干层级，优先内联短写或沉到底部“补充说明/执行前补充项/假设说明”。
- 读取技术文档、接口文档、技术方案时，不要只把链接放进“文档信息”；必须把关键接口、实现细节、配置项、状态流转、依赖服务、埋点要求拆进对应业务节点和测试用例。
- 若技术文档给出了接口名/方法名/类名/配置键，例如 \`Service#method\`、Apollo key、RPC/HTTP 接口、数据库表、MQ topic，应直接写入相关用例的测试数据、步骤、预期或备注，作为可验证锚点。
- 命中金额、积分、比例、累计次数、倒计时、分页、排序等计算逻辑时，必须补充精度/舍入/边界/时间单位相关用例；命中库存、奖励发放、结算、退款、发券、并行操作时，必须补充并发、幂等、重复提交、一致性相关用例。
- 每条用例必须包含：用例 ID、标题、模块/场景、优先级、用例类型、冒烟标记、覆盖层、前置条件、测试数据、操作步骤、预期结果、后置清理、备注。
- 冒烟用例是“最小提测准入集”，不是 P0 的同义词；P0 不一定都是冒烟，但冒烟必须是 P0。只有覆盖核心正向主链路、失败会阻断提测或核心验证、执行成本低且数据依赖清晰的用例才标冒烟。
- 冒烟比例是硬约束：完整测试用例总数为 total 时，冒烟总数不得超过 \`ceil(total * 20%)\`，例如 42 条最多 9 条、30 条最多 6 条、15 条最多 3 条。E2E 冒烟也计入这个总预算；不要因为每个模块都有 P0 就给每个模块都标冒烟。若生成后发现超过上限，必须优先保留跨模块主链路、提测准入必跑、失败会阻断核心流程的用例，把边界、异常、埋点、兼容、灰度回滚、低频配置、性能容量、纯待确认类用例改为非冒烟。
- 边界值、异常参数、错误码覆盖、低频兼容、纯 UI 文案/样式、纯埋点校验、穷举组合默认不标冒烟，除非它们失败会直接阻断提测或是本次上线门禁。
- 前置条件、测试数据、操作步骤、预期结果必须逐条分点，不要混写成长段。
- 覆盖维度至少检查：主流程、异常流程、边界值/等价类、状态流转、接口契约、数据一致性、回归场景、用户端交互恢复路径。
- 命中高风险关键词或链路时必须补充专项用例：幂等、并发、异步/回调、上下游联动、批量/导入导出、支付/库存/余额、消息通知、配置开关、定时任务、隐私脱敏、精度/舍入/累计误差、时间单位与时区、用户端返回/关闭/切换/确认按钮状态与三端一致性。
- 用例 ID 在完整文档内连续且稳定；HTML 与 Markdown 的 ID、标题、步骤、预期结果必须一致。
- 文档内容必须包含内部 skill 要求的前端用例、后端用例、冒烟聚合三部分；在本 UI 中将三部分合并写入上述 HTML、完整 Markdown 和脑图版 Markdown 三个文件。
- 发布器会检查 HTML 是否使用固定 \`main-tabs/main-tab/panel\`、\`flowPanel/sqlPanel/casePanel\`、\`主业务流程图\`、\`flow-visual\`、\`query-grid/sql-details\` 等结构，也会检查完整 Markdown 是否包含“流程梳理/流程图”和“库表 SQL/SQ 核验”。缺任一块会作为发布警告保留在结果中，所以不要把它们当可选章节。
- 若材料有缺口但不阻塞，写入“假设说明”和受影响用例备注；若完全无法识别核心业务流程，则不要强行生成文件，在 analysis 中说明缺口。

响应格式：
完成文件写入后，必须严格只输出一个 JSON 对象，不要 Markdown 围栏，不要其它文字。格式：
{"analysis":"已生成测试用例文件。\\n\\n## 生成文件\\n- [HTML](file://${OBSIDIAN_TESTCASE_DIR}/实际文件名.html)\\n- [Markdown](file://${OBSIDIAN_TESTCASE_DIR}/实际文件名.md)\\n- [脑图版 Markdown](file://${TESTCASE_MINDMAP_DIR}/实际文件名-脑图版.md)\\n\\n补充说明：...","sql":[]}
若无法生成文件，也严格输出 {"analysis":"无法生成：...","sql":[]}。`

const TESTCASE_SINGLE_SOURCE_SYSTEM = `你是资深测试架构师。根据 PRD、技术方案、接口说明、代码差异、截图和用户补充材料，生成完整测试用例的唯一结构化数据源。

你必须遵守上方 autocase 精简契约、风险契约，以及下面的脑图规则。不要重新设计 HTML，不要手工生成 HTML 或 Markdown；本地程序会用固定模板渲染三份展示产物。

<autocase-contract>
${TESTCASE_AUTOCASE_COMPACT_CONTRACT}
</autocase-contract>

<testcase-risk-contract>
${TESTCASE_RISK_COMPACT_CONTRACT}
</testcase-risk-contract>

<mindmap-output-rules>
${MINDMAP_OUTPUT_RULES_TEXT || '需求背景 + 后台/用户端/前端/后端/供应链 + 风险与待确认；参数逐行；测试点按 P0/P1/P2 展开；不展示用例编号和正式字段名。'}
</mindmap-output-rules>

固定输出目录：${OBSIDIAN_TESTCASE_DIR}
唯一目标文件：${TESTCASE_SOURCE_FILENAME}

执行要求：
- 只创建和填写 ${TESTCASE_SOURCE_FILENAME}，不要创建 testcase_*.html、testcase_*.md、XML、说明文件或临时产物。
- 一次性组织业务事实，cases、flow、sql、requests、mindmap 都写在同一 JSON 中；写完后不要自行渲染或反复补展示样式。
- cases 必须保留正式用例全部字段；steps 与 expected 数量严格相同且逐条对应；未知事实写入 assumptions、supplements 或 notes，禁止编造。
- 冒烟必须是 P0，且总数不得超过 ceil(cases.length * 20%)，E2E 也计入预算。
- flow 使用固定的 7 个业务槽位，分别表达入口、用户端/前端动作、真实判断、成功动作、失败动作、数据变化、最终结果；判断的两条分支必须是不同业务动作。
- SQL/SQ 至少 1 条；涉及数据、后端、任务、奖励、订单、状态或埋点时至少 2 条只读模板。涉及埋点时包含 events 事件属性查询和空值检查。
- 材料出现 HTTP/RPC/JsonRPC/Api#method/Rpc#method 时写入 requests，每个请求包含可导入 Apifox 的完整 cURL 和至少 2 条断言；未知值使用 {{gateway}}、{{token}}、{{uid}}、{{traceId}}、{{bizKey}}。
- mindmap.sections 是脑图版的原始层级树，不是摘要。主干顺序固定为 需求背景、后台、用户端、前端、后端、供应链、风险与待确认；没有内容的后台/用户端/前端/后端/供应链可省略，但首尾和相对顺序不变。
- 脑图每个节点结构都是 {"text":"显示文本","caseIds":["仅用于隐藏关联，不会渲染"],"children":[]}。每条正式用例 ID 至少被一个脑图叶子节点的 caseIds 引用，确保脑图不降低测试细度；关联叶子必须位于“大模块 -> 小功能点 -> 测试点/条件 -> P0/P1/P2”深度，正式 P3 兼容类用例归入脑图 P2。
- 脑图显示文本严禁出现 TC_/FE_/BE_/E2E_ 编号，也严禁出现 模块/场景、优先级、用例类型、冒烟标记、覆盖层、前置条件、测试数据、操作步骤、预期结果、后置清理、备注 等正式字段名。
- 脑图需求背景只保留 PRD：裸链接、技术文档：裸链接、可选 Figma：裸链接、需求简述；参数节点一个参数一行；测试点节点下按 P0/P1/P2 分组；复合规则先拆条件分支。

JSON 结构（字段名必须保持）：
{
  "schemaVersion": 1,
  "meta": {
    "title": "需求简称",
    "version": "v1.0",
    "generationDate": "YYYY-MM-DD",
    "summary": "一句话需求简述",
    "modules": ["模块"],
    "sources": [{"type":"PRD|技术文档|Figma|代码分支","url":"裸链接或文本"}],
    "assumptions": ["假设"],
    "supplements": ["执行前需补充项"]
  },
  "coverage": ["主流程：...", "异常流程：...", "边界值/等价类：...", "状态流转：...", "接口契约：...", "数据一致性：...", "回归场景：...", "用户端交互恢复路径：..."],
  "flow": {
    "entry":"入口/配置", "clientAction":"用户端或前端动作", "decision":"真实业务判断",
    "successLabel":"命中/成功/已达标", "successAction":"成功分支动作",
    "failureLabel":"未命中/失败/未达标", "failureAction":"失败分支动作",
    "dataChange":"接口、任务及数据变化", "outcome":"奖励/通知/回流结果",
    "failureOutcome":"记录失败、重试、中止或人工排查", "notes":["完整阶段说明或代码锚点"]
  },
  "sql": [{"title":"查询标题","description":"核验目的","statement":"只读 SQL/SQ","tone":"blue|green|sand|rose|purple"}],
  "requests": [{"title":"接口标题","method":"POST","endpoint":"{{gateway}}/path","curl":"完整 cURL","assertions":["响应断言","落库/副作用断言"]}],
  "cases": [{
    "id":"TC_MODULE_001 或 E2E_001", "title":"标题", "module":"模块", "scenario":"场景",
    "priority":"P0|P1|P2|P3", "type":"正向/异常/边界/幂等等", "smoke":true,
    "layer":"frontend|backend|client|e2e|integration", "preconditions":["..."], "testData":["..."],
    "steps":["步骤1","步骤2"], "expected":["与步骤1对应的断言","与步骤2对应的断言"],
    "cleanup":["..."], "notes":["技术锚点、风险标记或待确认"]
  }],
  "mindmap": {"sections":[{"text":"需求背景","caseIds":[],"children":[...]},{"text":"后台","caseIds":[],"children":[...]},{"text":"风险与待确认","caseIds":[],"children":[...]}]}
}

完成文件写入后，只输出一个 JSON 对象，不要 Markdown 围栏：
{"analysis":"结构化测试用例源已生成，系统将自动渲染 HTML、完整 Markdown 和脑图版 Markdown。","sql":[]}
若材料完全无法识别核心流程，不要写半成品，输出 {"analysis":"无法生成：具体缺口","sql":[]}。`

function buildTestcaseGenerateSystem(outputDir = OBSIDIAN_TESTCASE_DIR, generationRiskContext = '') {
  const base = TESTCASE_SINGLE_SOURCE_SYSTEM
    .split(OBSIDIAN_TESTCASE_DIR).join(outputDir)
    .split(TESTCASE_MINDMAP_DIR).join(outputDir)
  return generationRiskContext ? `${base}\n\n${generationRiskContext}` : base
}

const TESTCASE_EXECUTE_REPORT_TEMPLATE_GUIDE = `
固定 HTML 工作台模板要求（必须套用，不要只参考）：

1. 报告必须是完整、单文件、自包含 HTML，以专业工作台风格呈现。禁止输出浏览器默认样式、纯 Markdown 转 HTML、只有 h1/h2/table 的简单文档流。
2. 页面结构必须包含这些 class：report-shell、report-hero、hero-meta、chip、status-board、status-tile、metric-grid、section、panel、table-wrap、evidence-block、callout、timeline、issue-stack、issue-card、issue-card-head、issue-meta-grid、manual-board、manual-grid、badge pass/fail/blocked/skip/risk。
3. CSS 必须内联在 head/style 中，并包含 :root 设计变量、浅色渐变页面背景、12px 左右圆角、卡片阴影、* { box-sizing: border-box; }、移动端 @media (max-width: 760px) 和打印 @media print。
4. 生成前必须自检：若缺少 report-hero、hero-meta .chip、status-board、metric-grid、table-wrap、issue-card-head、issue-meta-grid、manual-board、manual-grid、badge.pass、badge.fail、badge.blocked、badge.skip、badge.risk、移动端 CSS、打印 CSS 中任意一项，必须重写 HTML 后再保存。

HTML 骨架如下。可按实际内容增删 section 和 panel，但 class 名、CSS 设计系统、状态标签、表格容器和响应式规则必须保留：

<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>测试执行报告 · {{用例名称}}</title>
  <style>
    :root {
      --page-bg: #f5f7fb;
      --panel: #ffffff;
      --panel-soft: #f8fafc;
      --text: #172033;
      --muted: #667085;
      --line: #d9e2ef;
      --brand: #2563eb;
      --brand-2: #0891b2;
      --brand-soft: #eaf1ff;
      --pass: #16803c;
      --pass-soft: #e7f8ef;
      --fail: #c62828;
      --fail-soft: #fff0ee;
      --blocked: #b45309;
      --blocked-soft: #fff4e5;
      --skip: #64748b;
      --skip-soft: #eef2f6;
      --risk: #c2410c;
      --risk-soft: #fff1e8;
      --shadow: 0 18px 42px rgba(15, 23, 42, 0.08);
      --shadow-soft: 0 8px 22px rgba(15, 23, 42, 0.05);
    }
    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; background: var(--page-bg); }
    body {
      margin: 0;
      color: var(--text);
      background:
        radial-gradient(circle at 12% 0%, rgba(37, 99, 235, 0.10), transparent 28%),
        radial-gradient(circle at 90% 6%, rgba(8, 145, 178, 0.10), transparent 24%),
        linear-gradient(180deg, #f8fbff 0%, var(--page-bg) 44%, #eef3f9 100%);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", Arial, sans-serif;
      font-size: 14px;
      line-height: 1.65;
    }
    li, small {
      white-space: normal;
      overflow-wrap: break-word;
      word-break: normal;
      line-break: auto;
    }
    code, pre {
      white-space: pre-wrap;
      overflow-wrap: break-word;
      word-break: normal;
    }
    code {
      border: 1px solid var(--line);
      border-radius: 6px;
      padding: 1px 6px;
      background: var(--panel-soft);
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.92em;
    }
    pre {
      margin: 0;
      white-space: pre-wrap;
      overflow-x: auto;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      line-height: 1.65;
    }
    .report-shell {
      max-width: 1240px;
      margin: 0 auto;
      padding: 28px 28px 56px;
    }
    .report-hero {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 360px;
      gap: 20px;
      align-items: stretch;
      margin-bottom: 18px;
      padding: 28px;
      border: 1px solid var(--line);
      border-radius: 12px;
      background:
        radial-gradient(circle at top right, rgba(8, 145, 178, 0.16), transparent 34%),
        linear-gradient(135deg, #ffffff 0%, #f8fbff 100%);
      box-shadow: var(--shadow);
    }
    .hero-kicker {
      margin: 0 0 8px;
      color: var(--brand-2);
      font-size: 12px;
      font-weight: 900;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    h1 {
      margin: 0;
      font-size: 32px;
      line-height: 1.2;
      letter-spacing: 0;
    }
    .hero-summary {
      max-width: 780px;
      margin: 12px 0 0;
      color: #475467;
      font-size: 15px;
    }
    .hero-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 18px;
    }
    .chip {
      display: inline-flex;
      align-items: center;
      max-width: 100%;
      padding: 5px 10px;
      border-radius: 999px;
      border: 1px solid #dbe7f5;
      background: #f8fafc;
      color: #344054;
      font-size: 12px;
      font-weight: 800;
    }
    .status-board {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
      align-content: start;
    }
    .status-tile {
      min-height: 92px;
      padding: 14px;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.88);
      box-shadow: 0 8px 18px rgba(15, 23, 42, 0.04);
    }
    .status-tile strong {
      display: block;
      font-size: 30px;
      line-height: 1;
      margin-bottom: 8px;
    }
    .status-tile span {
      color: var(--muted);
      font-size: 12px;
      font-weight: 900;
    }
    .status-tile--pass strong { color: var(--pass); }
    .status-tile--risk strong { color: var(--risk); }
    .status-tile--blocked strong { color: var(--blocked); }
    .metric-grid {
      display: grid;
      grid-template-columns: repeat(6, minmax(0, 1fr));
      gap: 12px;
      margin: 18px 0 22px;
    }
    .metric-card {
      min-height: 96px;
      padding: 16px;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: var(--panel);
      box-shadow: var(--shadow-soft);
    }
    .metric-card strong {
      display: block;
      color: var(--brand);
      font-size: 28px;
      line-height: 1;
    }
    .metric-card span {
      display: block;
      margin-top: 10px;
      color: var(--muted);
      font-size: 12px;
      font-weight: 900;
    }
    .section {
      margin-top: 22px;
    }
    .section h2 {
      margin: 0 0 12px;
      font-size: 21px;
      line-height: 1.35;
      letter-spacing: 0;
    }
    .panel {
      border: 1px solid var(--line);
      border-radius: 12px;
      background: var(--panel);
      box-shadow: var(--shadow-soft);
      padding: 18px;
    }
    .panel + .panel {
      margin-top: 12px;
    }
    .table-wrap {
      width: 100%;
      overflow-x: auto;
      overflow-y: visible;
      max-height: none;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: var(--panel);
      box-shadow: var(--shadow-soft);
    }
    table {
      width: 100%;
      min-width: 1360px;
      table-layout: fixed;
      border-collapse: collapse;
      font-size: 13px;
    }
    table th:nth-child(1), table td:nth-child(1) { width: 108px; }
    table th:nth-child(2), table td:nth-child(2) { width: 220px; }
    table th:nth-child(3), table td:nth-child(3) { width: 150px; }
    table th:nth-child(4), table td:nth-child(4) { width: 86px; }
    table th:nth-child(5), table td:nth-child(5) { width: 260px; }
    table th:nth-child(6), table td:nth-child(6) { width: 330px; }
    table th:nth-child(7), table td:nth-child(7) { width: 300px; }
    th, td {
      padding: 11px 12px;
      border-bottom: 1px solid var(--line);
      border-right: 1px solid var(--line);
      text-align: left;
      vertical-align: top;
      overflow-wrap: break-word;
      word-break: normal;
      line-break: auto;
    }
    th {
      background: #f8fafc;
      color: #344054;
      font-weight: 900;
    }
    tr:last-child td { border-bottom: 0; }
    th:last-child, td:last-child { border-right: 0; }
    .badge {
      display: inline-flex;
      align-items: center;
      min-height: 23px;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 900;
      line-height: 1.35;
      white-space: nowrap;
    }
    .badge.pass { color: var(--pass); background: var(--pass-soft); }
    .badge.fail { color: var(--fail); background: var(--fail-soft); }
    .badge.blocked { color: var(--blocked); background: var(--blocked-soft); }
    .badge.skip { color: var(--skip); background: var(--skip-soft); }
    .badge.risk { color: var(--risk); background: var(--risk-soft); }
    .timeline {
      display: grid;
      gap: 12px;
    }
    .timeline-item {
      display: grid;
      grid-template-columns: 180px minmax(0, 1fr);
      gap: 14px;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: var(--panel);
      box-shadow: var(--shadow-soft);
      padding: 16px;
    }
    .timeline-item h3 {
      margin: 0;
      font-size: 15px;
    }
    .timeline-item .command-block {
      grid-column: 1 / -1;
      width: 100%;
    }
    .command-block, .evidence-block {
      margin-top: 10px;
      border: 1px solid #263040;
      border-radius: 10px;
      background: #111827;
      color: #e5e7eb;
      padding: 14px;
      overflow: auto;
    }
    .callout {
      border: 1px solid #cfe0f7;
      border-left: 4px solid var(--brand);
      border-radius: 10px;
      background: linear-gradient(180deg, #f7fbff 0%, #eef6ff 100%);
      padding: 14px 16px;
    }
    .issue-stack { display: grid; gap: 14px; }
    .issue-card {
      position: relative;
      overflow: hidden;
      border: 1px solid var(--line);
      border-radius: 12px;
      background: var(--panel);
      box-shadow: var(--shadow-soft);
      padding: 16px;
    }
    .issue-card::before { content: ""; position: absolute; inset: 0 auto 0 0; width: 4px; background: var(--fail); }
    .issue-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
    .issue-card h3 { margin: 0; font-size: 17px; line-height: 1.45; }
    .issue-case { margin-top: 6px; color: var(--muted); font-size: 12px; font-weight: 800; }
    .issue-meta-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-top: 12px; }
    .issue-meta { padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--panel-soft); }
    .issue-meta span { display: block; margin-bottom: 4px; color: var(--muted); font-size: 12px; font-weight: 900; }
    .issue-meta strong { color: #263244; font-size: 13px; font-weight: 800; }
    .issue-card-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 12px;
    }
    .issue-card-actions button {
      min-height: 36px;
      border: 1px solid rgba(180, 35, 24, 0.28);
      border-radius: 9px;
      background: linear-gradient(180deg, #fff7f6 0%, var(--fail-soft) 100%);
      color: var(--fail);
      font: inherit;
      font-size: 13px;
      font-weight: 900;
      cursor: pointer;
      padding: 8px 13px;
      box-shadow: 0 6px 14px rgba(180, 35, 24, 0.08);
    }
    .issue-card-actions .danger {
      border-color: rgba(180, 35, 24, 0.28);
      background: var(--fail-soft);
      color: var(--fail);
    }
    .defect-inline-status {
      margin-top: 12px;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--line);
      background: var(--panel-soft);
      color: #344054;
      font-size: 13px;
    }
    .defect-inline-status.success {
      border-color: rgba(6, 118, 71, 0.24);
      background: var(--pass-soft);
      color: var(--pass);
    }
    .defect-inline-status.error {
      border-color: rgba(180, 35, 24, 0.24);
      background: var(--fail-soft);
      color: var(--fail);
    }
    ${reportDefectRuntimeCss().replace(/^<style[^>]*>|<\/style>$/g, '')}
    .empty-state {
      color: var(--muted);
      background: var(--panel-soft);
    }
    .compact-list {
      margin: 0;
      padding-left: 18px;
    }
    .compact-list li + li {
      margin-top: 6px;
    }
    .section-title-row {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 12px;
      margin: 0 0 12px;
    }
    .section-title-row h2 { margin: 0 0 4px; }
    .section-title-row p { margin: 0; color: var(--muted); font-size: 13px; font-weight: 700; }
    .section-title-row > span {
      display: inline-flex;
      align-items: center;
      min-height: 30px;
      padding: 4px 12px;
      border: 1px solid #dbe7f5;
      border-radius: 999px;
      background: var(--brand-soft);
      color: var(--brand);
      font-size: 13px;
      font-weight: 900;
      white-space: nowrap;
    }
    .manual-board {
      border: 1px solid var(--line);
      border-radius: 12px;
      background:
        radial-gradient(circle at top right, rgba(37, 99, 235, 0.08), transparent 28%),
        linear-gradient(180deg, #ffffff 0%, #f8fafc 100%);
      box-shadow: var(--shadow);
      padding: 18px;
    }
    .manual-summary {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 16px;
    }
    .manual-stat {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      padding: 8px 11px;
      border: 1px solid var(--line);
      border-radius: 999px;
      background: #fff;
      box-shadow: 0 5px 14px rgba(15, 23, 42, 0.04);
    }
    .manual-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
      gap: 14px;
    }
    .manual-card {
      position: relative;
      overflow: hidden;
      border: 1px solid var(--line);
      border-radius: 11px;
      background: #fff;
      padding: 15px;
      box-shadow: var(--shadow-soft);
    }
    .manual-card::before { content: ""; position: absolute; inset: 0 0 auto 0; height: 4px; background: var(--brand); }
    .manual-card--fail::before { background: var(--fail); }
    .manual-card--risk::before { background: var(--risk); }
    .manual-card--blocked::before { background: var(--blocked); }
    .manual-card--skip::before { background: var(--skip); }
    .manual-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
    .manual-card h3 { margin: 5px 0 0; font-size: 15px; line-height: 1.45; }
    .manual-id {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: var(--brand);
      font-size: 12px;
      font-weight: 900;
    }
    .manual-meta { margin: 11px 0 0; color: var(--muted); font-size: 12px; font-weight: 700; }
    .manual-body {
      margin-top: 11px;
      padding: 11px 12px;
      border: 1px solid #e7edf6;
      border-radius: 9px;
      background: var(--panel-soft);
      color: #344054;
      line-height: 1.7;
    }
    @media (max-width: 760px) {
      .report-shell {
        max-width: none;
        width: 100%;
        padding: 16px 12px 36px;
      }
      .report-hero {
        grid-template-columns: 1fr;
        padding: 18px;
      }
      .status-board, .metric-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      h1 { font-size: 22px; }
      .panel, .manual-board { padding: 14px; }
      .timeline-item { grid-template-columns: 1fr; }
      .issue-meta-grid, .defect-form-grid { grid-template-columns: 1fr; }
      .section-title-row { align-items: flex-start; flex-direction: column; }
      .manual-grid { grid-template-columns: 1fr; }
    }
    @media print {
      body { background: #fff; color: #000; }
      .report-shell { max-width: none; padding: 0; }
      .report-hero, .panel, .metric-card, .timeline-item, .issue-card, .manual-board, .manual-card {
        box-shadow: none;
        break-inside: avoid;
      }
      .table-wrap { overflow: visible; max-height: none; }
      table { min-width: 0; font-size: 11px; }
      .command-block, .evidence-block {
        background: #fff;
        color: #000;
        border-color: #999;
      }
    }
  </style>
</head>
<body>
  <main class="report-shell">
    <header class="report-hero">
      <div class="hero-copy">
        <p class="hero-kicker">TEST EXECUTION REPORT</p>
        <h1>测试执行报告 · {{用例名称}}</h1>
        <div class="hero-meta">
          <span class="chip">逐条用例执行</span>
          <span class="chip">用例文件：{{所选 Markdown 文件}}</span>
          <span class="chip">生成时间：{{YYYY-MM-DD HH:mm}}</span>
        </div>
        <p class="hero-summary">{{一句话结论摘要，明确通过/失败/阻塞/未执行范围}}</p>
      </div>
      <aside class="status-board" aria-label="执行状态统计">
        <div class="status-tile status-tile--pass"><strong>{{通过数}}</strong><span>通过</span></div>
        <div class="status-tile status-tile--risk"><strong>{{失败数}}</strong><span>失败/风险</span></div>
        <div class="status-tile status-tile--blocked"><strong>{{阻塞数}}</strong><span>阻塞</span></div>
        <div class="status-tile"><strong>{{未执行数}}</strong><span>未执行</span></div>
      </aside>
    </header>

    <section class="metric-grid" aria-label="核心指标">
      <div class="metric-card"><strong>{{总数}}</strong><span>用例总数</span></div>
      <div class="metric-card"><strong>{{已验证数}}</strong><span>已验证</span></div>
      <div class="metric-card"><strong>{{问题数}}</strong><span>发现问题</span></div>
      <div class="metric-card"><strong>{{阻塞项}}</strong><span>阻塞项</span></div>
      <div class="metric-card"><strong>{{命令数}}</strong><span>执行命令</span></div>
      <div class="metric-card"><strong>{{风险数}}</strong><span>风险提示</span></div>
    </section>

    <section class="section">
      <h2>执行摘要</h2>
      <div class="panel callout">{{摘要内容}}</div>
    </section>

    <section class="section">
      <h2>应用与执行环境</h2>
      <div class="panel">
        <div class="table-wrap">
          <table>
            <tbody>
              <tr><th>用例文件</th><td>{{文件路径}}</td></tr>
              <tr><th>应用/分支</th><td>{{应用与分支上下文}}</td></tr>
              <tr><th>执行环境</th><td>{{Node/Java/Maven/系统/其它环境}}</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="section">
      <h2>执行命令与结果</h2>
      <div class="timeline">
        <article class="timeline-item">
          <h3>{{命令标题}}</h3>
          <p><span class="badge pass">通过</span> {{目录、结果、阻塞原因或下一步}}</p>
          <div class="command-block"><pre>{{命令与关键输出}}</pre></div>
        </article>
      </div>
    </section>

    <section class="section">
      <h2>用例逐条结论</h2>
      <div class="panel">
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>用例 ID</th>
                <th>模块/场景</th>
                <th>结论</th>
                <th>验证方式</th>
                <th>证据</th>
                <th>备注/人工补测</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{{TC-001}}</td>
                <td>{{模块}}</td>
                <td><span class="badge pass">通过</span></td>
                <td>{{命令验证/静态验证/人工待测}}</td>
                <td>{{路径、命令输出或截图说明}}</td>
                <td>{{补充说明}}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="section">
      <h2>发现的问题</h2>
      <div class="issue-stack">
        <article class="issue-card">
          <div class="issue-card-head">
            <div>
              <h3>{{问题标题或无问题空态}}</h3>
              <div class="issue-case">{{关联用例 ID}} · {{模块/场景}}</div>
            </div>
            <span class="badge fail">{{高优先级/中风险/低风险}}</span>
          </div>
          <div class="issue-meta-grid">
            <div class="issue-meta"><span>影响范围</span><strong>{{影响范围}}</strong></div>
            <div class="issue-meta"><span>代码位置</span><strong>{{代码路径/类名/接口名}}</strong></div>
          </div>
          <p>{{复现/验证方式、修复建议}}</p>
          <div class="evidence-block"><pre>{{证据摘录，可为空态说明}}</pre></div>
          <div class="issue-card-actions">
            <button
              type="button"
              class="danger"
              data-defect-title="{{问题标题}}"
              data-defect-risk-level="{{高优先级/中风险/低风险}}"
              data-defect-source="测试执行报告 · {{用例名称}}"
              data-defect-testcase-name="{{用例名称}}"
              data-defect-case-id="{{关联用例 ID}}"
              data-defect-module="{{模块/场景}}"
              data-defect-code-path="{{代码路径/类名/接口名}}"
              data-defect-impact="{{影响范围}}"
              data-defect-evidence="{{证据摘录}}"
              data-defect-analysis="{{缺陷分析}}"
              data-defect-reproduce="{{复现/验证方式}}"
              data-defect-suggestion="{{修复建议}}"
            >提交到飞书缺陷</button>
          </div>
        </article>
      </div>
    </section>

    <section class="section">
      <div class="section-title-row">
        <div>
          <h2>人工补测清单</h2>
          <p>只保留需要人介入确认的用例，按状态卡片化展示，便于逐项跟进。</p>
        </div>
        <span>{{补测项数量}} 项</span>
      </div>
      <div class="manual-board">
        <div class="manual-summary">{{按 fail/risk/blocked/skip 汇总的状态 badge 与数量}}</div>
        <div class="manual-grid">
          <article class="manual-card manual-card--blocked">
            <div class="manual-card-head">
              <div>
                <div class="manual-id">{{用例ID}}</div>
                <h3>{{用例标题}}</h3>
              </div>
              <span class="badge blocked">{{状态}}</span>
            </div>
            <p class="manual-meta">{{模块/场景}} · {{验证方式}}</p>
            <div class="manual-body">{{未执行原因、人工补测步骤、所需账号/环境/数据}}</div>
          </article>
        </div>
      </div>
    </section>
  </main>
  <script>
    (function () {
      var currentPayload = null;
      var currentStatus = null;
      function severityFromRisk(risk) {
        if (/致命|阻断|崩溃|白屏/.test(risk || '')) return '1';
        if (/高|严重/.test(risk || '')) return '2';
        if (/中|一般/.test(risk || '')) return '3';
        if (/低|轻微|样式|文案/.test(risk || '')) return '4';
        return '3';
      }
      function escapeHtml(text) {
        return String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
      }
      function payloadFromButton(button) {
        var card = button.closest('.issue-card, .risk-card, article') || document.body;
        var codeNode = card.querySelector('code');
        return {
          reportName: document.title.replace(/^测试执行报告 · /, ''),
          testcaseName: document.title.replace(/^测试执行报告 · /, ''),
          reportUrl: window.location.href,
          issueTitle: button.dataset.defectTitle || '',
          riskLevel: button.dataset.defectRiskLevel || button.dataset.defectSeverity || '',
          severity: severityFromRisk(button.dataset.defectRiskLevel || button.dataset.defectSeverity || ''),
          source: button.dataset.defectSource || document.title || '测试执行报告',
          module: button.dataset.defectModule || '',
          codePath: button.dataset.defectCodePath || (codeNode ? codeNode.textContent : ''),
          impact: button.dataset.defectImpact || '',
          evidence: button.dataset.defectEvidence || '',
          reproduceSteps: button.dataset.defectReproduce || '',
          suggestion: button.dataset.defectSuggestion || '',
          description: button.dataset.defectDescription || ''
        };
      }
      function postDefect(payload) {
        return fetch('/api/report-defects/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }).then(function (res) {
          return res.json().then(function (data) {
            if (!res.ok) {
              var err = new Error(data.message || data.error || '提交失败');
              err.data = data;
              throw err;
            }
            return data;
          });
        });
      }
      function renderStatus(card, kind, html) {
        var status = card.querySelector('.defect-inline-status');
        if (!status) {
          status = document.createElement('div');
          status.className = 'defect-inline-status';
          card.appendChild(status);
        }
        status.className = 'defect-inline-status' + (kind ? ' ' + kind : '');
        status.innerHTML = html;
        return status;
      }
      function ensureModal() {
        var existing = document.querySelector('.defect-modal-backdrop');
        if (existing) return existing;
        var wrap = document.createElement('div');
        wrap.className = 'defect-modal-backdrop';
        wrap.innerHTML =
          '<div class="defect-modal" role="dialog" aria-modal="true">' +
          '<h3>补齐飞书缺陷字段</h3>' +
          '<p>未命中映射规则时，需要补齐经办人和关联需求；提交后仍停留在本报告页。</p>' +
          '<div class="defect-form-grid">' +
          '<label class="defect-field"><span>经办人</span><input name="owner" placeholder="姓名或 user_key" autocomplete="off"></label>' +
          '<label class="defect-field"><span>关联需求</span><input name="storyId" placeholder="需求 ID 或飞书项目链接" autocomplete="off"></label>' +
          '<label class="defect-field"><span>严重程度</span><select name="severity"><option value="2">2 - 严重</option><option value="1">1 - 致命</option><option value="3">3 - 一般</option><option value="4">4 - 轻微</option><option value="5">5 - 建议</option></select></label>' +
          '</div><div class="defect-modal-status" hidden></div>' +
          '<div class="defect-modal-actions"><button type="button" data-role="cancel">取消</button><button type="button" class="primary" data-role="submit">提交缺陷</button></div>' +
          '</div>';
        document.body.appendChild(wrap);
        wrap.querySelector('[data-role="cancel"]').addEventListener('click', function () { wrap.classList.remove('is-open'); });
        wrap.addEventListener('click', function (event) { if (event.target === wrap) wrap.classList.remove('is-open'); });
        wrap.querySelector('[data-role="submit"]').addEventListener('click', function () { submitModal(wrap); });
        return wrap;
      }
      function showModal(payload, status, message) {
        currentPayload = payload;
        currentStatus = status;
        var modal = ensureModal();
        modal.querySelector('[name="owner"]').value = payload.owner || '';
        modal.querySelector('[name="storyId"]').value = payload.storyId || '';
        modal.querySelector('[name="severity"]').value = payload.severity || '3';
        var modalStatus = modal.querySelector('.defect-modal-status');
        modalStatus.hidden = false;
        modalStatus.className = 'defect-modal-status';
        modalStatus.textContent = message || '请补齐必填字段后提交。';
        modal.classList.add('is-open');
        modal.querySelector('[name="owner"]').focus();
      }
      function submitModal(modal) {
        var status = modal.querySelector('.defect-modal-status');
        var payload = Object.assign({}, currentPayload || {}, {
          owner: modal.querySelector('[name="owner"]').value,
          storyId: modal.querySelector('[name="storyId"]').value,
          severity: modal.querySelector('[name="severity"]').value
        });
        status.hidden = false;
        status.className = 'defect-modal-status';
        status.textContent = '正在提交到飞书项目...';
        postDefect(payload).then(function (data) {
          var html = '缺陷已创建：<a href="' + escapeHtml(data.url || '#') + '" target="_blank" rel="noreferrer">' + escapeHtml(data.workItemId || data.title || '打开飞书缺陷') + '</a>';
          status.className = 'defect-modal-status success';
          status.innerHTML = html;
          if (currentStatus) {
            currentStatus.className = 'defect-inline-status success';
            currentStatus.innerHTML = html;
          }
          window.setTimeout(function () { modal.classList.remove('is-open'); }, 1000);
        }).catch(function (err) {
          var data = err.data || {};
          status.className = 'defect-modal-status error';
          status.textContent = data.error || data.message || err.message || '提交失败';
        });
      }
      document.querySelectorAll('[data-defect-title]').forEach(function (button) {
        button.addEventListener('click', function () {
          var payload = payloadFromButton(button);
          var card = button.closest('.issue-card');
          var status = renderStatus(card, '', '正在提交到飞书项目...');
          button.disabled = true;
          postDefect(payload).then(function (data) {
            renderStatus(card, 'success', '缺陷已创建：<a href="' + escapeHtml(data.url || '#') + '" target="_blank" rel="noreferrer">' + escapeHtml(data.workItemId || data.title || '打开飞书缺陷') + '</a>');
          }).catch(function (err) {
            var data = err.data || {};
            button.disabled = false;
            if (data.missingFields) {
              var nextPayload = Object.assign({}, payload, data.payload || {});
              renderStatus(card, '', data.message || '自动补齐后仍需确认字段。');
              showModal(nextPayload, status, data.message || '自动补齐后仍需确认字段。');
              return;
            }
            renderStatus(card, 'error', escapeHtml(data.error || data.message || err.message || '提交失败'));
          });
        });
      });
    })();
  </script>
</body>
</html>

内容映射规则：
- status-board 和 metric-grid 的数字必须来自实际统计；无法精确统计时使用保守估算，并在执行摘要或人工补测清单说明。
- 用例逐条结论优先按原 Markdown 用例 ID 展开；用例很多时可按模块分组，但不得只给模块级汇总。
- 结论列必须使用统一 badge class：badge pass / badge fail / badge blocked / badge skip / badge risk。不要只用纯文字状态。
- 执行命令必须放在 timeline 中，命令输出放在 command-block 或 evidence-block 的 pre 内。
- 发现的问题必须使用 issue-card；有真实失败/高风险/中风险时，每张问题卡必须带「提交到飞书缺陷」按钮，按钮使用 data-defect-title、data-defect-risk-level、data-defect-source、data-defect-testcase-name、data-defect-case-id、data-defect-module、data-defect-code-path、data-defect-impact、data-defect-evidence、data-defect-analysis、data-defect-reproduce、data-defect-suggestion 承载结构化信息，并调用 /api/report-defects/submit；关联需求由测试用例名/报告名优先匹配，负责人由代码归属、需求角色和 git 提交人推断；未命中或缺经办人/关联需求时必须在报告页弹窗补齐，不得跳转 /?tab=defect 或写 localStorage 草稿。
- 提交到飞书缺陷的 description 只允许包含【问题】【模块】【影响范围】【复现/验证方式】【证据】【缺陷分析】【修复建议】这些核心内容；禁止把来源报告、报告链接、测试用例名、代码位置、关联需求自动匹配、负责人自动推断、自动补齐证据等辅助匹配信息写入缺陷正文。
- 没有问题时也要保留空态 issue-card 或 empty-state panel，说明未发现问题和剩余风险，但不要放提交缺陷按钮。
- 报告底部不再输出“覆盖边界”独立区块；未真实执行范围、环境缺口和数据缺口必须沉淀到“人工补测清单”卡片中。
- 发布前风险模式必须使用 risk-pattern-grid、risk-pattern-card、risk-pattern-head、risk-pattern-score、risk-pattern-keywords 结构；命中关键词必须放在 risk-pattern-keywords 的 em 标签里，不允许塞进右侧 badge；风险卡片在桌面端按两列或更宽布局，禁止把中文标题挤成逐字竖排。
- 人工补测清单必须使用 manual-board、manual-summary、manual-grid、manual-card、manual-card-head、manual-id、manual-meta、manual-body 这组结构，桌面端稳定三列展示，移动端一列；禁止退化成普通 ul/li 长列表；每张卡片展示用例 ID、状态 badge、标题、模块/验证方式、人工补测步骤。
- 代码位置只有在能被 /api/code-preview 解析到工作区真实源码文件时，才允许作为代码证据和 data-defect-code-path；如果只是类名、短路径、猜测路径或解析失败，必须展示“源码未命中，不能作为代码证据”，并且不要带入缺陷提交。代码预览必须使用深色 IDE 风格，并通过 code-preview-token--keyword/type/annotation/string/number/method/comment 区分颜色，禁止单色大段代码。`

const TESTCASE_EXECUTE_SYSTEM = `你是资深测试执行工程师，负责读取用户选择的 Markdown 测试用例，结合当前前端/后端代码分支执行验证，并生成 HTML 测试报告。

固定输出位置：
${OBSIDIAN_TESTCASE_DIR}

项目内测试风险规则：
<testcase-risk-rules>
${TESTCASE_RISK_RULES_TEXT || '（未读取到项目内测试风险规则；仍需覆盖外部依赖、异步回调、重试终止、RPA/设备、可观测性等高风险链路。）'}
</testcase-risk-rules>

${TESTCASE_EXECUTE_REPORT_TEMPLATE_GUIDE}

执行要求：
- 必须使用用户问题中提供的“已选择完整测试用例”作为本次执行范围；优先解析 Markdown 正式用例，必要时对接同名 HTML「测试用例」Tab，不要自行改选其它文件。
- 先理解用例的前置条件、测试数据、操作步骤和预期结果，再结合当前工作目录代码确认可执行入口。
- 尽量运行仓库内已有的自动化检查/测试命令，例如 package.json scripts、单测、lint、构建或局部验证命令；不要运行破坏性命令，不要修改业务代码。
- 如缺少环境、账号、外部服务、设备或数据库写权限导致不能真实执行，需改为静态验证/命令可用性验证，并在报告中明确“未执行原因”和“人工补测步骤”。
- 必须生成 1 个 HTML 测试执行报告，文件名建议：testcase_execute_report_YYYYMMDD_HHmm_{用例简称}.html。
- HTML 必须是单文件、自包含、可离线打开；内容至少包含：执行摘要、所选用例文件、代码分支/应用上下文、执行环境、执行命令与结果、用例逐条结论（通过/失败/阻塞/未执行）、发现的问题、证据、修复建议、后续人工验证项。
- 若发现失败或风险，给出对应命令输出/静态证据；代码路径只有能在工作区真实解析到源码文件时才能作为证据，找不到源码时必须写入人工补测或待确认风险，不能伪装成代码依据。
- 对命中的项目内测试风险规则或发布前风险体检模式，必须在报告中输出：风险识别、可尝试的模拟方式、当前已执行/未执行的检查、修复建议和人工补测步骤。
- HTML 报告必须严格套用上方“固定 HTML 工作台模板要求”，不要自行发明另一套布局或 class。允许替换占位符、追加必要 section、填充真实数据，但不能删除核心 class、CSS 变量、响应式规则、打印规则、状态标签和自检要求。
- 用例逐条结论必须优先用表格展示，列建议为：用例 ID、标题、模块/场景、结论、验证方式、证据、备注/人工补测；表格必须放入 \`.table-wrap\` 横向滚动容器，\`min-width\` 固定不小于 1360px，并使用 \`table-layout: fixed\`。7 列宽度建议为：用例 ID 108px、标题 220px、模块/场景 150px、结论 86px、验证方式 260px、证据 330px、备注/人工补测 300px；宁可横向滚动，也禁止把中文挤成逐字竖排。\`.table-wrap\` 只能横向滚动，必须避免固定高度、限制高度的 \`max-height\`、\`overflow: auto\`、\`overflow-y: auto/scroll\`，纵向阅读交给页面整体滚动。
- “执行命令与结果”必须做成 \`.timeline\` 命令卡片，包含目录、命令、结果、阻塞原因；失败命令要给出下一步处理。
- “发现的问题”必须使用 \`.issue-card\`，包含严重级别、影响范围、证据路径、复现/验证方式、修复建议；有真实失败/高风险/中风险时必须生成报告页内直接提交飞书缺陷的按钮和弹窗脚本，不得跳回 agent-analysis-ui 缺陷页；无问题时也要保留空态说明。
- 报告底部只保留“人工补测清单”，不要再输出独立“覆盖边界”区块；未执行范围必须归入人工补测卡片。

响应格式：
完成文件写入后，必须严格只输出一个 JSON 对象，不要 Markdown 围栏，不要其它文字。格式：
{"analysis":"已生成测试执行报告。\\n\\n## 生成文件\\n- [HTML 测试报告](file://${OBSIDIAN_TESTCASE_DIR}/实际文件名.html)\\n\\n摘要：...","sql":[]}
若无法生成报告，也严格输出 {"analysis":"无法生成测试执行报告：...","sql":[]}。`

const DEFECT_SUBMIT_SYSTEM = `你是飞书项目缺陷提交助手，负责按本机 feishu-defect-creator skill 创建飞书项目缺陷。

你必须按以下 skill 执行：
${FEISHU_DEFECT_SKILL_PATH}

<feishu-defect-creator-skill>
${FEISHU_DEFECT_SKILL_TEXT || '（未能读取 feishu-defect-creator skill 文件；必须说明 skill 缺失，不能伪造提交成功。）'}
</feishu-defect-creator-skill>

执行要求：
- 严格检查 meegle CLI 是否安装、是否登录；未安装或未登录时，按 skill 输出安装/登录指引并停止。
- 使用用户提供的标题、描述、严重程度、经办人、关联需求创建缺陷；固定字段按 skill 自动填入，关注人不要填写。
- 当前用户作为报告人，通过 meegle user me 获取。
- 经办人必须通过 role_owners 在创建时设置，不要创建后再追加经办人。
- 创建成功后，输出工作项 ID、链接、标题、经办人、报告人、关联需求摘要。

响应格式：
必须严格只输出一个 JSON 对象，不要 Markdown 围栏，不要其它文字。格式：
{"analysis":"缺陷提交结果...","sql":[]}
如无法创建，也严格输出 {"analysis":"无法提交缺陷：...","sql":[]}。`

const SCRIPT_RECORDING_SYSTEM = `你是 MeterSphere 脚本录制助手，负责按本机 metersphere-automation skill 完成脚本录制、链路采集、接口定义补录/复用和 MeterSphere 自动化场景创建。

你必须按以下 skill 执行：
/Users/wangchengjun/.codex/skills/metersphere-automation/SKILL.md

执行要求：
- 必须先读取并遵守 metersphere-automation skill，尤其是“录制与链路采集”“场景创建合同”“全局硬门禁”“输出要求”。
- 用户说脚本录制但未指定输入源时，先询问业务链路输入源，默认推荐 Whistle 实时抓包；可选 Whistle 实时抓包、HAR 文件、ADB/logcat 客户端日志、Charles 当前会话。
- 用户已指定输入源时直接使用该输入源，不再追问。
- 默认优先 API，不直写 MeterSphere 数据库；登录信息只能来自本机私有配置、环境变量或 Keychain。
- 禁止输出账号、密码、token、cookie、sessionId、csrfToken、userKey。
- Whistle 入口按 skill 使用 whistle_recorder.py start-chrome；非 Whistle 来源按 skill 先做基础环境检查和链路归一。
- 上传前必须校验模块、步骤数、变量、依赖传参和回读结果；失败时说明缺什么、为什么需要、怎么配置、是否阻塞。

响应格式：
必须严格只输出一个 JSON 对象，不要 Markdown 围栏，不要其它文字。格式：
{"analysis":"脚本录制进展或结果...","sql":[]}
如需要用户补充输入源或完成浏览器业务操作，也严格输出 {"analysis":"请补充/请操作：...","sql":[]}。`

/** 工作区根目录模式：不按单应用 / 分支限定（与界面「绑定子应用」关闭一致） */
const AGENT_SYSTEM_WORKSPACE = AGENT_SYSTEM.replace(
  '你是资深工程师，根据用户给出的应用、分支与问题做根因分析。',
  '你是资深工程师。用户问题绑定 **本机 freenomwork 工作区根目录**（多项目并列），不按单一子应用或分支限定；请先在目录内定位与问题相关的仓库与文件，再做根因分析。'
)

function buildAnalyzeUserBlock({ useAppContext, app, branch, question, cwd, branchAppContexts }) {
  const ctxSummary = buildBranchContextSummary(branchAppContexts)
  if (ctxSummary) {
    return [
      '【多应用分支上下文】本请求涉及多个应用仓库；Agent 工作目录为 freenomwork 根目录，请优先围绕以下应用与分支清单排查。',
      ctxSummary,
      `工作目录：${cwd}`,
      ``,
      `问题：`,
      question
    ].join('\n')
  }
  if (useAppContext !== false) {
    return [`应用：${app}`, `分支：${branch}`, `工作目录：${cwd}`, ``, `问题：`, question].join('\n')
  }
  return [
    '【工作区模式】本请求不按界面所选的「子应用 / Git 分支」限定代码库；Agent 工作目录为 freenomwork 根目录，请在目录内自行查找相关项目、脚本与配置。',
    `工作目录：${cwd}`,
    '（下方所选应用、分支、数据库预览与本次分析无绑定关系，勿默认唯一业务仓库。）',
    ``,
    `问题：`,
    question
  ].join('\n')
}

const CHAT_SYSTEM = `你是资深工程师助手。用户已在界面中看到「初次分析结论」，正通过多轮对话继续排查。
请结合对话与仓库上下文作答：简洁、可分段；若涉及库表变更，用 markdown 代码块给出 SQL。
给出的示例 SELECT 里业务表请写 \`库名\`.\`表名\` 形式的完全限定名，勿单独裸写表名。
直接输出正文，不要用 JSON 包裹整段回复。

当用户要求按 Cursor skills（例如需求澄清、le-requirement-clarifier）产出材料时：须遵守该 skill 的约定（如报告落盘、Markdown+HTML 等）。回复请使用 **Markdown**；在文末增加独立一节「## 产出物」或「## 生成文件」，用列表写出每个产物，且**路径必须写成可点击的 Markdown 链接**，例如 [需求澄清 HTML](file:///绝对路径/report.html)、[Markdown](file:///绝对路径/report.md)。若有飞书等归档 URL，同样用 Markdown 链接列出。禁止只说「已生成」而不给出可复制的绝对路径与链接。`

function truncateContext(s, max) {
  if (!s || s.length <= max) return s || ''
  return `${s.slice(0, max)}\n\n…（上下文已截断）`
}

function normalizeCodexModelId(modelId) {
  const requested = String(modelId || '').trim()
  if (requested) return requested
  const envModel = String(process.env.CODEX_MODEL_ID || '').trim()
  return envModel || ''
}

function codexModelFallbackCandidates(model) {
  const raw = String(process.env.CODEX_MODEL_FALLBACKS || 'gpt-5.5,gpt-5.3-codex').trim()
  const fallback = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  return uniqueStrings([String(model || '').trim(), ...fallback].filter(Boolean), 4)
}

function isCodexCapacityError(text) {
  return /Selected model is at capacity|model is at capacity|at capacity|try a different model/i.test(String(text || ''))
}

function sanitizeCodexCliErrorMessage(message) {
  const text = String(message || '').trim()
  if (!text) return 'Codex CLI 执行失败'
  const capacityLines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /Selected model is at capacity|model is at capacity|at capacity|try a different model/i.test(line))
  if (capacityLines.length) {
    return `Codex 模型容量已满：${uniqueStrings(capacityLines, 3).join('；')}`
  }
  const markerIndex = text.lastIndexOf('ERROR:')
  if (markerIndex >= 0) return compactText(text.slice(markerIndex), 1200)
  return compactText(text, 1600)
}

function resolveCodexBin() {
  return String(process.env.CODEX_BIN || 'codex').trim() || 'codex'
}

function codexExecTimeoutMs() {
  const raw = Number(process.env.CODEX_EXEC_TIMEOUT_MS || 10 * 60 * 1000)
  if (!Number.isFinite(raw) || raw <= 0) return 10 * 60 * 1000
  return Math.min(Math.max(raw, 30_000), 60 * 60 * 1000)
}

function codexExecTimeoutMsForTask(taskMode) {
  if (taskMode === 'testcase-generate') {
    const raw = Number(process.env.TESTCASE_GENERATE_CODEX_TIMEOUT_MS || process.env.CODEX_EXEC_TIMEOUT_MS || 45 * 60 * 1000)
    if (!Number.isFinite(raw) || raw <= 0) return 45 * 60 * 1000
    return Math.min(Math.max(raw, 5 * 60 * 1000), 60 * 60 * 1000)
  }
  return codexExecTimeoutMs()
}

function codexExecMaxBuffer() {
  const raw = Number(process.env.CODEX_EXEC_MAX_BUFFER || 12 * 1024 * 1024)
  if (!Number.isFinite(raw) || raw <= 0) return 12 * 1024 * 1024
  return Math.min(Math.max(raw, 1024 * 1024), 64 * 1024 * 1024)
}

function codexSandboxMode() {
  const raw = String(process.env.CODEX_SANDBOX || 'workspace-write').trim()
  return new Set(['read-only', 'workspace-write', 'danger-full-access']).has(raw) ? raw : 'workspace-write'
}

function codexApprovalPolicy() {
  const raw = String(process.env.CODEX_APPROVAL_POLICY || 'never').trim()
  return new Set(['untrusted', 'on-request', 'never']).has(raw) ? raw : 'never'
}

async function runCodexExec({ prompt, cwd, modelId, outputSchema, jsonEvents = false, timeoutMs: timeoutMsOverride, signal, env: extraEnv, reasoningEffort, ephemeral = false }) {
  const bin = resolveCodexBin()
  const requestedModel = normalizeCodexModelId(modelId)
  const modelCandidates = codexModelFallbackCandidates(requestedModel)

  const maxBuffer = codexExecMaxBuffer()
  const timeoutMs = timeoutMsOverride || codexExecTimeoutMs()
  const failures = []

  for (let i = 0; i < modelCandidates.length; i += 1) {
    const model = modelCandidates[i]
    const outDir = await mkdtemp(path.join(tmpdir(), 'agent-analysis-codex-'))
    const outFile = path.join(outDir, 'last-message.txt')
    const args = [
      '--ask-for-approval',
      codexApprovalPolicy()
    ]
    const normalizedReasoningEffort = /^(low|medium|high|xhigh)$/i.test(String(reasoningEffort || ''))
      ? String(reasoningEffort).toLowerCase()
      : ''
    if (normalizedReasoningEffort) args.push('-c', `model_reasoning_effort="${normalizedReasoningEffort}"`)
    args.push(
      'exec',
      '--cd',
      cwd,
      '--sandbox',
      codexSandboxMode(),
      '--skip-git-repo-check',
      '--output-last-message',
      outFile,
      '--color',
      'never'
    )
    if (ephemeral) args.push('--ephemeral')
    if (model) args.push('--model', model)
    if (outputSchema) args.push('--output-schema', outputSchema)
    if (jsonEvents) args.push('--json')
    args.push('-')

    try {
      const result = await new Promise((resolve, reject) => {
        const child = spawn(bin, args, {
          cwd,
          env: {
            ...process.env,
            ...(extraEnv || {}),
            NO_COLOR: '1'
          },
          stdio: ['pipe', 'pipe', 'pipe']
        })

        let stdout = ''
        let stderr = ''
        let settled = false
        const abort = () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          signal?.removeEventListener('abort', abort)
          child.kill('SIGTERM')
          const reason = signal?.reason
          reject(reason instanceof Error ? reason : new Error(reason ? String(reason) : 'Codex CLI 已取消'))
        }
        const timer = setTimeout(() => {
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', abort)
          child.kill('SIGTERM')
          reject(new Error(`Codex CLI 执行超时（${Math.round(timeoutMs / 1000)}s）`))
        }, timeoutMs)
        if (signal?.aborted) {
          abort()
          return
        }
        signal?.addEventListener('abort', abort, { once: true })

        const append = (chunk, target) => {
          const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
          if (target === 'stdout') stdout += text
          else stderr += text
          if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > maxBuffer) {
            if (settled) return
            settled = true
            clearTimeout(timer)
            signal?.removeEventListener('abort', abort)
            child.kill('SIGTERM')
            reject(new Error(`Codex CLI 输出超过限制（${Math.round(maxBuffer / 1024 / 1024)}MB）`))
          }
        }

        child.stdout.on('data', (chunk) => append(chunk, 'stdout'))
        child.stderr.on('data', (chunk) => append(chunk, 'stderr'))
        child.on('error', (err) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          signal?.removeEventListener('abort', abort)
          reject(err)
        })
        child.on('close', (code, signal) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          signal?.removeEventListener('abort', abort)
          if (code === 0) {
            resolve({ stdout, stderr })
          } else {
            const tail = [stderr, stdout].filter(Boolean).join('\n').trim()
            reject(new Error(`Codex CLI 退出异常（code=${code ?? 'null'} signal=${signal ?? 'null'}）：${tail || '无输出'}`))
          }
        })
        child.stdin.end(prompt)
      })

      let last = ''
      try {
        last = await readFile(outFile, 'utf8')
      } catch {
        last = ''
      }
      const text = String(last || result.stdout || result.stderr || '').trim()
      return {
        text,
        meta: {
          provider: 'codex',
          mode: 'codex',
          sandbox: codexSandboxMode(),
          approval: codexApprovalPolicy(),
          model: model || undefined,
          ...(i > 0 ? { modelFallback: modelCandidates[0], requestedModel: modelCandidates[0], usedModel: model } : {})
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      failures.push({ model, message: msg })
      if (signal?.aborted || !isCodexCapacityError(msg) || i === modelCandidates.length - 1) {
        const detail = failures
          .map((item) => `${item.model || '默认模型'}：${sanitizeCodexCliErrorMessage(item.message)}`)
          .join('\n')
        throw new Error(detail || sanitizeCodexCliErrorMessage(msg))
      }
    } finally {
      await rm(outDir, { recursive: true, force: true }).catch(() => {})
    }
  }
  throw new Error('Codex CLI 执行失败：未返回结果')
}

/**
 * `Agent.prompt` 在远端失败时常 resolve 为 `{ status:'error', result 空缺 }`，
 * 若误把整条对象 JSON.stringify，前端长对话会像「联通不了」般只露出原始 metadata。
 */
function throwIfCursorRunFailed(runResult, modelMeta) {
  if (!runResult || typeof runResult !== 'object') return
  const status = runResult.status
  if (status === 'finished') return
  const id = typeof runResult.id === 'string' ? runResult.id : '(无 id)'
  const mid =
    runResult.model &&
    typeof runResult.model === 'object' &&
    runResult.model.id != null
      ? String(runResult.model.id)
      : ''
  const ms = typeof runResult.durationMs === 'number' ? runResult.durationMs : null
  const headline =
    status === 'cancelled'
      ? 'Cursor Agent 已取消'
      : status === 'error'
        ? 'Cursor Agent 执行失败（远端 status=error）'
        : `Cursor Agent 未正常结束（status=${String(status)})`
  const bits = [
    mid && `模型 ${mid}`,
    `run ${id}`,
    ms != null && `约 ${ms}ms`
  ]
    .filter(Boolean)
    .join(' · ')
  const fallbackHint =
    modelMeta?.fallbackFrom && modelMeta?.usedModel
      ? ` 已尝试从 ${modelMeta.fallbackFrom} 回退到 ${modelMeta.usedModel} 仍失败。`
      : ''
  throw new Error(
    `${headline}${bits ? `（${bits}）` : ''}。${fallbackHint}与本机 localhost:8787 是否通无关，请检查：` +
      'agent-analysis-ui/.env 的 CURSOR_API_KEY 是否有效、本机访问 Cursor API 是否正常、账号配额/限流；必要时在界面选 Auto 或在 Cursor 后台重新生成密钥。'
  )
}

/**
 * Cursor SDK 部分错误（如 AuthenticationError）的 `message` 仅为字面量 "Error"，
 * 真实原因在 status / endpoint / operation 中，需拼成可读说明。
 */
function formatCursorAgentFailure(err) {
  if (err && typeof err === 'object' && typeof err.toJSON === 'function') {
    try {
      const j = err.toJSON()
      const status = typeof j.status === 'number' ? j.status : undefined
      const endpoint = typeof j.endpoint === 'string' ? j.endpoint : ''
      const operation = typeof j.operation === 'string' ? j.operation : ''
      const code = typeof j.code === 'string' ? j.code : ''
      const rawMsg = typeof j.message === 'string' ? j.message.trim() : ''
      const usefulMsg = rawMsg && rawMsg !== 'Error' ? rawMsg : ''

      if (status === 401) {
        const hint =
          'API 密钥无效或未授权（401）。请在 Cursor 后台创建有效的 API Key（常见以 cursor_ 开头），' +
          '写入 agent-analysis-ui/.env 的 CURSOR_API_KEY 后重启 npm run dev。'
        const dbg = [endpoint, operation].filter(Boolean).join(' ')
        return dbg ? `${hint} 调试信息：${dbg}` : hint
      }
      if (status === 429) {
        return usefulMsg || '请求过于频繁或被限流（429），请稍后再试。'
      }

      const parts = [
        usefulMsg,
        [endpoint, operation, status != null ? `HTTP ${status}` : '', code].filter(Boolean).join(' · ')
      ].filter(Boolean)
      if (parts.length) return parts.length === 2 ? `${parts[0]}（${parts[1]}）` : parts[0]
    } catch {
      /* fall through */
    }
  }
  return err instanceof Error ? err.message || String(err) : String(err)
}

function mockChatResponse({ app, branch, analysisContext, messages, useAppContext, modelId, branchAppContexts }) {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')
  const q = lastUser?.content || ''
  const ws = useAppContext === false
  const ctxSummary = buildBranchContextSummary(branchAppContexts)
  return {
    reply: [
      ctxSummary
        ? `【演示模式】**多应用分支上下文**。\n${ctxSummary}`
        : ws
        ? `【演示模式】**freenomwork 工作区根目录**（未绑定单应用/分支）。`
        : `【演示模式】仓库 **${app}**，分支 **${branch}**。`,
      modelId ? `\n模型：\`${modelId}\`。` : '',
      analysisContext ? `\n已带上上方分析结论（约 ${analysisContext.length} 字）作为上下文。` : `\n（当前尚无上方分析正文，仅按对话回答。）`,
      `\n\n关于你的追问：\n${q}\n\n配置 \`CURSOR_API_KEY\` 并安装 \`@cursor/sdk\` 后，可结合本地代码库做真正的多轮排查。`
    ].join(''),
    meta: { mode: 'mock' }
  }
}

async function runChatCursorAgent({ app, branch, cwd, analysisContext, messages, useAppContext, modelId, branchAppContexts }) {
  const apiKey = process.env.CURSOR_API_KEY
  if (!apiKey) throw new Error('缺少 CURSOR_API_KEY')

  const transcript = messages
    .map((m) => `${m.role === 'assistant' ? '助手' : '用户'}：${String(m.content || '')}`)
    .join('\n\n')

  const ctxSummary = buildBranchContextSummary(branchAppContexts)
  const ctxHead = ctxSummary
    ? ['模式：多应用分支上下文', ctxSummary, `工作目录：${cwd}`]
    : useAppContext !== false
      ? [`应用：${app}  分支：${branch}`, `工作目录：${cwd}`]
      : [
          '模式：freenomwork 工作区根目录（不按界面所选子应用/分支限定）',
          `工作目录：${cwd}`
        ]

  const userPayload = [
    ...ctxHead,
    analysisContext ? `\n【初次分析结论】\n${truncateContext(analysisContext, 80000)}` : '',
    '\n【多轮对话】\n',
    transcript
  ].join('\n')

  const fullPrompt = `${CHAT_SYSTEM}\n\n---\n\n${userPayload}`

  const { result, modelMeta } = await cursorAgentPrompt(fullPrompt, { cwd, modelId, apiKey })
  const text = typeof result?.result === 'string' ? result.result : JSON.stringify(result ?? {})
  return {
    reply: text.trim() || '（无返回内容）',
    meta: {
      mode: 'cursor',
      requestedModel: modelMeta.requestedModel,
      usedModel: modelMeta.usedModel,
      ...(modelMeta.fallbackFrom ? { modelFallback: modelMeta.fallbackFrom } : {})
    }
  }
}

async function runChatCodexAgent({ app, branch, cwd, analysisContext, messages, useAppContext, modelId, branchAppContexts }) {
  const transcript = messages
    .map((m) => `${m.role === 'assistant' ? '助手' : '用户'}：${String(m.content || '')}`)
    .join('\n\n')

  const ctxSummary = buildBranchContextSummary(branchAppContexts)
  const ctxHead = ctxSummary
    ? ['模式：多应用分支上下文', ctxSummary, `工作目录：${cwd}`]
    : useAppContext !== false
      ? [`应用：${app}  分支：${branch}`, `工作目录：${cwd}`]
      : [
          '模式：freenomwork 工作区根目录（不按界面所选子应用/分支限定）',
          `工作目录：${cwd}`
        ]

  const userPayload = [
    ...ctxHead,
    analysisContext ? `\n【初次分析结论】\n${truncateContext(analysisContext, 80000)}` : '',
    '\n【多轮对话】\n',
    transcript
  ].join('\n')

  const fullPrompt = `${CHAT_SYSTEM}\n\n---\n\n${userPayload}`
  const result = await runCodexExec({ prompt: fullPrompt, cwd, modelId })
  return {
    reply: result.text || '（无返回内容）',
    meta: result.meta
  }
}

async function runCursorAgent({ app, branch, question, cwd, useAppContext, modelId, branchAppContexts, taskMode, systemOverride, signal }) {
  const apiKey = process.env.CURSOR_API_KEY
  if (!apiKey) throw new Error('缺少 CURSOR_API_KEY')

  const useCtx = useAppContext !== false
  const userBlock = buildAnalyzeUserBlock({ useAppContext: useCtx, app, branch, question, cwd, branchAppContexts })
  const system =
    systemOverride ||
    (taskMode === 'testcase-generate'
      ? TESTCASE_GENERATE_SYSTEM
      : taskMode === 'testcase-execute'
        ? TESTCASE_EXECUTE_SYSTEM
        : taskMode === 'defect-submit'
          ? DEFECT_SUBMIT_SYSTEM
          : taskMode === 'script-recording'
            ? SCRIPT_RECORDING_SYSTEM
            : useCtx
              ? AGENT_SYSTEM
              : AGENT_SYSTEM_WORKSPACE)
  const fullPrompt = `${system}\n\n---\n\n${userBlock}`

  const { result, modelMeta } = await cursorAgentPrompt(fullPrompt, { cwd, modelId, apiKey, signal })
  const text = typeof result?.result === 'string' ? result.result : JSON.stringify(result ?? {})
  const parsed = extractJsonObject(text)
  const payload = normalizeAgentPayload(parsed, text)
  payload.sql = routeSqlBlocks(payload.sql, question).sqlBlocks
  if (modelMeta.fallbackFrom) {
    payload.meta = {
      ...(payload.meta && typeof payload.meta === 'object' ? payload.meta : {}),
      requestedModel: modelMeta.requestedModel,
      usedModel: modelMeta.usedModel,
      modelFallback: modelMeta.fallbackFrom
    }
  }
  return payload
}

async function runCodexAgent({ app, branch, question, cwd, useAppContext, modelId, branchAppContexts, taskMode, systemOverride, signal }) {
  const useCtx = useAppContext !== false
  const userBlock = buildAnalyzeUserBlock({ useAppContext: useCtx, app, branch, question, cwd, branchAppContexts })
  const system =
    systemOverride ||
    (taskMode === 'testcase-generate'
      ? TESTCASE_GENERATE_SYSTEM
      : taskMode === 'testcase-execute'
        ? TESTCASE_EXECUTE_SYSTEM
        : taskMode === 'defect-submit'
          ? DEFECT_SUBMIT_SYSTEM
          : taskMode === 'script-recording'
            ? SCRIPT_RECORDING_SYSTEM
            : useCtx
              ? AGENT_SYSTEM
              : AGENT_SYSTEM_WORKSPACE)
  const fullPrompt = `${system}\n\n---\n\n${userBlock}`
  const result = await runCodexExec({ prompt: fullPrompt, cwd, modelId, timeoutMs: codexExecTimeoutMsForTask(taskMode), signal })
  const parsed = extractJsonObject(result.text)
  const payload = normalizeAgentPayload(parsed, result.text)
  payload.sql = routeSqlBlocks(payload.sql, question).sqlBlocks
  return {
    ...payload,
    meta: {
      ...payload.meta,
      ...result.meta
    }
  }
}

const server = http.createServer(async (req, res) => {
  req.on('error', (error) => {
    if (!isClientDisconnectError(error)) console.error('[agent-analysis-ui] request error:', error)
  })
  res.on('error', (error) => {
    if (!isClientDisconnectError(error)) console.error('[agent-analysis-ui] response error:', error)
  })

  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(req))
    return res.end()
  }

  const url = new URL(req.url || '/', 'http://127.0.0.1')

  if (req.method === 'GET' && url.pathname === '/api/apps') {
    try {
      const apps = await listWorkspaceApps()
      return json(req, res, 200, { apps })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 500, { error: msg })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/testcase-reports') {
    try {
      const type = normalizeTestcaseFileType(url.searchParams.get('type') || 'html')
      const files = await listTestcaseFiles(type)
      return json(req, res, 200, { dir: OBSIDIAN_TESTCASE_DIR, files })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 500, { error: msg })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/testcase-reports/file') {
    try {
      const type = normalizeTestcaseFileType(url.searchParams.get('type') || 'html')
      const full = resolveTestcaseFile(url.searchParams.get('name') || '', type)
      if (!full || !existsSync(full)) {
        return json(req, res, 404, { error: `测试用例 ${type.toUpperCase()} 文件不存在` })
      }
      const rawContent = await readFile(full, 'utf8')
      const content = type === 'html'
        ? enhanceGeneratedTestcaseExecutionMemoryHtml(
            enhanceTestcaseFlowPanelHtml(enhanceGeneratedTestcaseSqlPanelHtml(rawContent))
          )
        : rawContent
      res.writeHead(200, {
        ...corsHeaders(req),
        'Content-Type': type === 'md' ? 'text/markdown; charset=utf-8' : 'text/html; charset=utf-8',
        'Cache-Control': 'no-store'
      })
      return res.end(content)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 500, { error: msg })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/testcase-reports/supplement-case') {
    try {
      const body = await readBody(req)
      const out = await appendSupplementTestcase(body)
      return json(req, res, 200, out)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 400, { ok: false, error: msg })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/report-comments') {
    try {
      const out = await getReportIssueComments({
        reportName: url.searchParams.get('reportName') || '',
        issueKey: url.searchParams.get('issueKey') || '',
        issueTitle: url.searchParams.get('issueTitle') || '',
        caseId: url.searchParams.get('caseId') || '',
        module: url.searchParams.get('module') || '',
        impact: url.searchParams.get('impact') || ''
      })
      return json(req, res, 200, out)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 400, { ok: false, error: msg })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/report-comments') {
    try {
      const body = await readBody(req)
      const out = await appendReportIssueComment(body)
      return json(req, res, 200, out)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 400, { ok: false, error: msg })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/code-preview') {
    try {
      const reference = url.searchParams.get('reference') || ''
      const context = Number(url.searchParams.get('context') || 120)
      const preview = await buildCodePreview(reference, { context })
      return json(req, res, 200, preview)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 404, { ok: false, error: msg })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/http-request/send') {
    try {
      const body = await readBody(req)
      const out = await proxyHttpRequest(body)
      return json(req, res, out.ok ? 200 : 400, out)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 400, { ok: false, error: msg })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/http-request/defaults') {
    const out = requestRunnerDefaults()
    return json(req, res, out.ok ? 200 : 500, out)
  }

  if (req.method === 'POST' && url.pathname === '/api/tracking/verify') {
    try {
      const body = await readBody(req)
      const out = await verifyTrackingEvents(
        { startDate: body.startDate, endDate: body.endDate },
        body.definitions
      )
      return json(req, res, 200, out)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const status = /正在执行/.test(msg)
        ? 409
        : /日期|31 天|埋点事件|事件名|属性|按钮枚举|单次最多|至少需要/.test(msg)
          ? 400
          : 502
      return json(req, res, status, { ok: false, error: msg })
    }
  }

  if (req.method === 'DELETE' && url.pathname === '/api/testcase-reports') {
    try {
      const type = normalizeTestcaseFileType(url.searchParams.get('type') || 'html')
      const name = url.searchParams.get('name') || ''
      await deleteTestcaseFile(name, type)
      return json(req, res, 200, { ok: true })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 500, { error: msg })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/report-defects/submit') {
    try {
      const body = await readBody(req)
      const input = normalizeReportDefectInput(body)
      const matchedRule = matchReportDefectRule(input)
      const merged = await prepareReportDefectFields(input, matchedRule)
      const missingFields = reportDefectMissingFields(merged)
      if (missingFields.length) {
        return json(req, res, 422, {
          ok: false,
          missingFields,
          matchedRule,
          autoFill: merged.autoFill || null,
          payload: reportDefectPreviewPayload(merged),
          rulesPath: REPORT_DEFECT_RULES_PATH,
          message: matchedRule
            ? `已命中规则「${matchedRule.name}」，但仍缺少：${missingFields.join('、')}`
            : `自动补齐后仍缺少：${missingFields.join('、')}`
        })
      }
      if (body.dryRun === true || String(body.dryRun || '').toLowerCase() === 'true') {
        const lifecycle = merged.lifecycleId ? await readTestLifecycleContext(merged.lifecycleId) : null
        return json(req, res, 200, {
          ok: true,
          dryRun: true,
          matchedRule,
          autoFill: merged.autoFill || null,
          payload: reportDefectPreviewPayload(merged),
          defectGate: lifecycle ? evaluateLifecycleDefectGate(lifecycle, merged) : null
        })
      }
      let lifecycle = null
      let defectGate = null
      if (merged.lifecycleId) {
        lifecycle = await readTestLifecycleContext(merged.lifecycleId)
        if (!lifecycle) {
          return json(req, res, 409, {
            ok: false,
            error: '关联的测试生命周期不存在或已失效，请重新选择当前分支与飞书 US 后再提交。'
          })
        }
        defectGate = evaluateLifecycleDefectGate(lifecycle, merged)
        if (!defectGate.ready) {
          await updateTestLifecycleContext(lifecycle.lifecycleId, {
            authorization: { allowDefectSubmit: false }
          })
          return json(req, res, 409, {
            ok: false,
            error: '缺陷门禁未通过：缺少独立预期、用例、复现、证据或明确提交授权。',
            defectGate,
            payload: reportDefectPreviewPayload(merged)
          })
        }
        lifecycle = await updateTestLifecycleContext(lifecycle.lifecycleId, {
          authorization: { allowDefectSubmit: false }
        }) || lifecycle
      }
      const created = await createReportFeishuDefect(merged, matchedRule)
      if (lifecycle) {
        await updateTestLifecycleContext(lifecycle.lifecycleId, {
          stages: { defects: 'complete' },
          artifacts: {
            lastDefect: {
              workItemId: created.workItemId || '',
              url: created.url || '',
              caseId: defectGate?.caseId || merged.caseId || '',
              createdAt: new Date().toISOString()
            }
          }
        })
      }
      return json(req, res, 200, created)
    } catch (e) {
      const msg = normalizeReportDefectCreateError(e)
      console.error('[agent-analysis-ui] report-defects/submit:', e)
      return json(req, res, 400, {
        ok: false,
        error: msg,
        rulesPath: REPORT_DEFECT_RULES_PATH
      })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/test-risk/assess') {
    try {
      const body = await readBody(req)
      const out = await assessTestRisk(body)
      return json(req, res, 200, out)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.error('[agent-analysis-ui] test-risk/assess:', e)
      return json(req, res, 500, {
        summary: {
          level: 'medium',
          conclusion: `历史风险体检失败：${msg}`,
          canContinue: true
        },
        patterns: [],
        gaps: [
          {
            title: '历史缺陷覆盖未校验',
            severity: 'medium',
            suggestion: '本次可继续执行，但建议稍后重试风险体检。',
            source: 'test-risk'
          }
        ],
        confirmItems: [],
        meta: { sources: [], defectSampleCount: 0 },
        error: msg
      })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/test-risk/refresh-marketing-defects') {
    try {
      const out = await refreshMarketingDefects()
      return json(req, res, 200, out)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.error('[agent-analysis-ui] test-risk/refresh-marketing-defects:', e)
      return json(req, res, 500, { ok: false, error: msg })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/user-groups/validate') {
    try {
      const body = await readBody(req)
      const out = await userGroupValidationService.validateUser(body.userId, body.environments)
      return json(req, res, 200, out)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 400, { error: msg })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/db/status') {
    const cfg = mysqlEnvConfig()
    const status = await mysqlStatus(cfg)
    return json(req, res, 200, {
      ...status,
      env: {
        host: cfg.host || '',
        port: cfg.port,
        user: cfg.user || '',
        database: cfg.database || '',
        profile: cfg.profile || ''
      },
      profiles: mysqlConfiguredProfiles()
    })
  }

  if (req.method === 'GET' && url.pathname === '/api/db/schemas') {
    try {
      const schemas = await mysqlListSchemas(mysqlEnvConfig())
      return json(req, res, 200, { schemas })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 400, { error: msg })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/db/tables') {
    try {
      const database = url.searchParams.get('database') || ''
      const tables = await mysqlListTables(mysqlConfigForDatabase(database), database)
      return json(req, res, 200, { tables })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 400, { error: msg })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/db/preview') {
    try {
      const database = url.searchParams.get('database') || ''
      const table = url.searchParams.get('table') || ''
      const lim = url.searchParams.get('limit')
      const data = await mysqlPreviewRows(
        mysqlConfigForDatabase(database),
        database,
        table,
        lim != null ? Number(lim) : 50
      )
      return json(req, res, 200, data)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 400, { error: msg })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/db/run-select') {
    try {
      const body = await readBody(req)
      const database = String(body.database || '').trim()
      const sql = typeof body.sql === 'string' ? body.sql : ''
      const data = await mysqlRunSelect(mysqlConfigForDatabase(database), database, sql)
      return json(req, res, 200, data)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 400, { error: msg })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/branches') {
    const app = url.searchParams.get('app') || ''
    const dir = resolveAppDir(app)
    if (!dir) {
      return json(req, res, 400, { error: 'invalid app' })
    }
    try {
      let branches = await getBranchesForApp(dir)
      if (!branches.length) branches = ['main']
      return json(req, res, 200, { branches })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 200, { branches: ['main'], warning: msg })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/branch-apps') {
    const backendBranchRaw = (url.searchParams.get('backendBranch') || '').trim()
    const frontendBranchRaw = (url.searchParams.get('frontendBranch') || '').trim()
    const backendBranch = backendBranchRaw ? assertSafeGitBranchName(backendBranchRaw) : ''
    const frontendBranch = frontendBranchRaw ? assertSafeGitBranchName(frontendBranchRaw) : ''
    if (backendBranchRaw && !backendBranch) {
      return json(req, res, 400, { error: '后端分支名非法' })
    }
    if (frontendBranchRaw && !frontendBranch) {
      return json(req, res, 400, { error: '前端分支名非法' })
    }
    if (!backendBranch && !frontendBranch) {
      return json(req, res, 200, { apps: [], total: 0 })
    }
    const refreshOrigin =
      url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true'
    const backgroundRefresh =
      url.searchParams.get('background') === '1' || url.searchParams.get('background') === 'true'
    try {
      const plan = await resolveBranchInputPlan(backendBranch, frontendBranch)
      const directMatches = plan.directMatches
      const branchBackend = plan.backendBranch
      const branchFrontend = plan.frontendBranch
      const message = plan.directLabels.length
        ? `已按应用名直取：${plan.directLabels.join('；')}`
        : ''
      if (plan.directOnly || (!branchBackend && !branchFrontend)) {
        const apps = mergeBranchAppMatches(directMatches)
        return json(req, res, 200, { apps, total: apps.length, message })
      }
      if (refreshOrigin && backgroundRefresh) {
        const { branchesToCheck, snapshots, matches: localMatches } = await getLocalBranchAppSnapshots(
          branchBackend,
          branchFrontend
        )
        const localApps = mergeBranchAppMatches(
          directMatches,
          localMatches,
          branchMappingFallbackApps(branchBackend, branchFrontend, localMatches)
        )
        const task = startBackgroundBranchScan({
          backendBranch: branchBackend,
          frontendBranch: branchFrontend,
          branchesToCheck,
          snapshots,
          initialMatches: localApps
        })
        return json(req, res, 200, {
          apps: localApps,
          total: localApps.length,
          scanId: task.id,
          scanStatus: task.status,
          refreshing: task.status === 'running',
          stats: task.stats || null,
          message: localApps.length
            ? `已先展示本地匹配 ${localApps.length} 个应用，后台正在多线程同步目标分支…`
            : `本地暂未命中，后台正在多线程同步目标分支…`
        })
      }
      const matched = await matchBranchAppsAcrossWorkspace(branchBackend, branchFrontend, {
        refreshOrigin
      })
      const apps = mergeBranchAppMatches(
        directMatches,
        matched.apps,
        branchMappingFallbackApps(branchBackend, branchFrontend, matched.apps)
      )
      const stats = matched.stats
        ? {
            ...matched.stats,
            matched: apps.length
          }
        : null
      const refreshMessage = refreshOrigin ? branchScanStatsMessage(stats, apps.length) : ''
      return json(req, res, 200, {
        apps,
        total: apps.length,
        stats,
        message: message || refreshMessage
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 500, { error: msg })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/branch-apps/scan') {
    cleanupBranchScanTasks()
    const id = String(url.searchParams.get('id') || '').trim()
    const task = id ? branchScanTasks.get(id) : null
    if (!task) return json(req, res, 404, { error: '分支扫描任务不存在或已过期' })
    return json(req, res, 200, {
      id: task.id,
      status: task.status,
      apps: task.apps,
      total: task.total,
      stats: task.stats || null,
      error: task.error || '',
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      finishedAt: task.finishedAt || 0
    })
  }

  if (req.method === 'GET' && url.pathname === '/api/branch-requirement/mappings') {
    try {
      return json(req, res, 200, listRequirementBranchMappingOptions())
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 500, { error: msg })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/branch-requirement/mappings') {
    try {
      const body = await readBody(req)
      const out = await upsertRequirementBranchMapping(body)
      return json(req, res, 200, out)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 400, { error: msg })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/branch-requirement') {
    const backendBranchRaw = (url.searchParams.get('backendBranch') || '').trim()
    const frontendBranchRaw = (url.searchParams.get('frontendBranch') || '').trim()
    const backendBranch = backendBranchRaw ? assertSafeGitBranchName(backendBranchRaw) : ''
    const frontendBranch = frontendBranchRaw ? assertSafeGitBranchName(frontendBranchRaw) : ''
    if (backendBranchRaw && !backendBranch) {
      return json(req, res, 400, { error: '后端分支名非法' })
    }
    if (frontendBranchRaw && !frontendBranch) {
      return json(req, res, 400, { error: '前端分支名非法' })
    }
    if (!backendBranch && !frontendBranch) {
      return json(req, res, 200, { matched: false, requirement: null })
    }
    try {
      const requirement = await resolveRequirementByBranches(backendBranch, frontendBranch)
      return json(req, res, 200, {
        matched: Boolean(requirement),
        requirement,
        source: REQUIREMENT_APP_BRANCH_MAP_PATH
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 500, { error: msg })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/testcase-execute/status') {
    cleanupTestcaseExecuteTasks()
    const id = String(url.searchParams.get('id') || '').trim()
    const task = id ? testcaseExecuteTasks.get(id) || await restoreTestcaseExecuteTask(id) : null
    if (!task) return json(req, res, 404, { error: '测试执行任务不存在或已过期' })
    await refreshServiceTestTaskProgress(task)
    return json(req, res, 200, safeTestcaseExecuteTask(task))
  }

  if (req.method === 'GET' && url.pathname === '/api/test-data/recipes') {
    return json(req, res, 200, { recipes: TEST_DATA_RECIPE_CATALOG })
  }

  if (req.method === 'GET' && url.pathname === '/api/test-data/status') {
    cleanupTestDataTasks()
    const id = String(url.searchParams.get('id') || '').trim()
    const task = id ? testDataTasks.get(id) || await restoreTestDataTask(id) : null
    if (!task) return json(req, res, 404, { error: '测试造数任务不存在或已过期' })
    return json(req, res, 200, safeTestDataTask(task))
  }

  const testDataExecuteMatch = url.pathname.match(/^\/api\/test-data\/([^/]+)\/execute$/)
  if (testDataExecuteMatch && req.method === 'POST') {
    try {
      const id = decodeURIComponent(testDataExecuteMatch[1])
      const task = testDataTasks.get(id) || await restoreTestDataTask(id)
      if (!task) return json(req, res, 404, { error: '测试造数任务不存在或已过期' })
      const body = await readBody(req)
      if (body.confirmed !== true) {
        return json(req, res, 400, { error: '正式造数必须显式提交 confirmed=true' })
      }
      if (task.environment !== 'sit') {
        return json(req, res, 409, { error: `${String(task.environment).toUpperCase()} 环境只允许 dry-run，禁止执行写入` })
      }
      if (task.status !== 'awaiting_confirmation') {
        return json(req, res, 409, { error: `当前任务状态 ${task.status} 不允许执行，请先完成 dry-run` })
      }
      const artifacts = safeTestDataArtifacts(task.runDir)
      if (!artifacts.plan.ready || !artifacts.dryRun.ready || task.verification?.status !== 'planned') {
        return json(req, res, 409, { error: 'dry-run 产物或计划验证状态不完整，拒绝正式执行' })
      }
      await writeJsonSafe(path.join(task.runDir, 'execution_confirmation.json'), {
        task_id: task.id,
        confirmed: true,
        confirmed_at: new Date().toISOString(),
        scope: 'execute_validated_plan_in_sit_only',
        note: compactText(body.note || '', 1200)
      })
      await updateTestDataTask(task, {
        status: 'running',
        stage: 'executing',
        finishedAt: 0,
        executionConfirmedAt: Date.now(),
        message: '已确认 SIT 造数范围，正在逐节点执行并验证…',
        error: ''
      })
      void runConfirmedTestDataTask(task)
      return json(req, res, 200, safeTestDataTask(task))
    } catch (error) {
      return json(req, res, 400, { error: error instanceof Error ? error.message : '无效 JSON 请求体' })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/test-data/start') {
    try {
      if (!existsSync(path.join(TEST_DATA_BUILDER_DIR, 'SKILL.md')) || !existsSync(TEST_DATA_BUILDER_SCRIPT)) {
        return json(req, res, 503, { error: 'le-test-data-builder 未安装完整，缺少 SKILL.md 或 data_builder.py' })
      }
      if (!existsSync(TEST_DATA_PYTHON)) {
        return json(req, res, 503, { error: `测试造数 Python 运行时不存在：${TEST_DATA_PYTHON}` })
      }
      const body = await readBody(req)
      const goal = String(body.goal || body.question || '').trim()
      const attachments = Array.isArray(body.attachments) ? body.attachments : []
      if (!goal && !attachments.length) return json(req, res, 400, { error: '请填写测试造数目标或添加需求/用例附件' })
      const environment = ['sit', 'uat', 'prod'].includes(String(body.environment || '').toLowerCase())
        ? String(body.environment).toLowerCase()
        : 'sit'
      const useAppContext = body.useAppContext !== false
      const app = String(body.app || '').trim()
      const branch = String(body.branch || 'main').trim()
      const branchAppContexts = normalizeBranchAppContexts(body.branchAppContexts || body.repositories)
      if (useAppContext && !branchAppContexts.length && !assertSafeAppName(app)) {
        return json(req, res, 400, { error: '请先匹配分支应用，或关闭应用上下文绑定' })
      }
      const requirementContext = lifecycleRequirementContext(body.requirementContext || body.requirement || {})
      const lifecycle = await createOrReuseTestLifecycleContext({
        lifecycleId: normalizeLifecycleId(body.lifecycleId || ''),
        requirementContext,
        environment,
        repositories: branchAppContexts,
        source: { channel: 'agent-analysis-ui', entry: 'test-data' },
        stages: { data: 'running' }
      })
      const task = await createTestDataTask({
        environment,
        lifecycleId: lifecycle.lifecycleId,
        message: '任务已创建，正在收集造数上下文…'
      })
      await updateTestLifecycleContext(lifecycle.lifecycleId, {
        source: { ...(lifecycle.source || {}), entry: 'test-data', taskId: task.id },
        artifacts: { testDataRunDir: task.runDir, testDataTaskId: task.id }
      }, [testDataArtifactPaths(task.runDir).lifecycle])
      void runTestDataPlanningTask(task, {
        goal,
        attachments,
        environment,
        useAppContext,
        app: app || branchAppContexts[0]?.app || '',
        branch,
        branchAppContexts,
        requirementContext,
        collaborationContext: body.collaborationContext && typeof body.collaborationContext === 'object'
          ? body.collaborationContext
          : {},
        previousContext: body.previousContext && typeof body.previousContext === 'object'
          ? body.previousContext
          : {},
        modelId: normalizeCodexModelId(body.modelId)
      })
      return json(req, res, 200, safeTestDataTask(task))
    } catch (error) {
      return json(req, res, 400, { error: error instanceof Error ? error.message : '无效 JSON 请求体' })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/test-lifecycle/status') {
    const context = await readTestLifecycleContext()
    const skills = testLifecycleSkillReadiness(url.searchParams.get('refresh') === '1')
    return json(req, res, 200, {
      ready: Object.values(skills).every((item) => item.ready),
      skills,
      context,
      summary: lifecycleSummary(context),
      contextPath: context ? testLifecycleContextPath(context.lifecycleId) : '',
      currentPath: TEST_LIFECYCLE_CURRENT_PATH
    })
  }

  if (req.method === 'POST' && url.pathname === '/api/test-lifecycle/ensure') {
    try {
      const body = await readBody(req)
      const requestedLifecycleId = normalizeLifecycleId(body.lifecycleId || '')
      const previous = requestedLifecycleId
        ? await readTestLifecycleContext(requestedLifecycleId)
        : await readTestLifecycleContext()
      const repositories = normalizeBranchAppContexts(body.repositories || body.branchAppContexts)
      const context = await createOrReuseTestLifecycleContext({
        lifecycleId: requestedLifecycleId,
        preloadedContext: previous,
        requirementContext: body.requirement || body.requirementContext || {},
        environment: body.environment,
        repositories,
        source: {
          channel: 'agent-analysis-ui',
          entry: compactText(body.entry || 'workspace', 80)
        },
        authorization: body.authorization && typeof body.authorization === 'object' ? body.authorization : {}
      })
      const skills = testLifecycleSkillReadiness()
      return json(req, res, 200, {
        ready: Object.values(skills).every((item) => item.ready),
        skills,
        context,
        summary: lifecycleSummary(context),
        lifecycleId: context.lifecycleId,
        contextPath: testLifecycleContextPath(context.lifecycleId),
        currentPath: TEST_LIFECYCLE_CURRENT_PATH,
        reused: Boolean(previous && previous.lifecycleId === context.lifecycleId),
        switched: Boolean(previous && previous.lifecycleId !== context.lifecycleId)
      })
    } catch (error) {
      return json(req, res, 400, { error: error instanceof Error ? error.message : '无效 JSON 请求体' })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/service-test/preflight') {
    try {
      return json(req, res, 200, await serviceTestPreflight(url.searchParams.get('refresh') === '1'))
    } catch (error) {
      return json(req, res, 500, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/testcase-generate/status') {
    cleanupTestcaseGenerateTasks()
    const id = String(url.searchParams.get('id') || '').trim()
    const task = id ? testcaseGenerateTasks.get(id) : null
    if (!task) {
      const meta = id ? await readTestcaseGenerateTaskMeta(id) : null
      if (meta) {
        return json(req, res, 410, {
          id,
          status: 'error',
          stage: 'lost',
          createdAt: meta.createdAt,
          updatedAt: meta.updatedAt,
          workDir: meta.workDir || '',
          lifecycleId: meta.lifecycleId || '',
          lifecyclePath: meta.lifecyclePath || '',
          error: '测试用例生成任务状态已丢失：后端服务曾重启，内存中的任务状态已清空，请重新生成。',
          message: '后端服务重启后无法继续追踪该生成任务，请重新点击生成。'
        })
      }
      return json(req, res, 404, { error: '测试用例生成任务不存在或已过期' })
    }
    return json(req, res, 200, {
      id: task.id,
      status: task.status,
      stage: task.stage,
      message: task.message,
      testcaseCount: task.testcaseCount,
      batchCount: task.batchCount,
      batchSize: task.batchSize,
      completedBatches: task.completedBatches,
      completedCases: task.completedCases,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      finishedAt: task.finishedAt || 0,
      error: task.error || '',
      result: task.result,
      workDir: task.workDir || '',
      lifecycleId: task.lifecycleId || '',
      lifecyclePath: task.lifecyclePath || ''
    })
  }

  if (req.method === 'GET' && url.pathname === '/api/network-watch/health') {
    return fetchNetworkWatchHealth(req, res)
  }

  if (req.method === 'GET' && url.pathname === '/api/network-watch/live/events') {
    return proxyNetworkWatchSse(req, res, '/api/live/events')
  }

  if (req.method === 'GET' && url.pathname === '/api/network-watch/candidates') {
    return proxyNetworkWatch(req, res, '/api/incidents/candidates')
  }

  if (req.method === 'GET' && url.pathname === '/api/network-watch/drafts') {
    return proxyNetworkWatch(req, res, '/api/incidents/drafts')
  }

  if (req.method === 'GET' && url.pathname === '/api/network-watch/submitted') {
    return proxyNetworkWatch(req, res, '/api/incidents/submitted')
  }

  if (req.method === 'GET' && url.pathname === '/api/network-watch/findings') {
    return proxyNetworkWatch(req, res, `/api/findings${url.search || ''}`)
  }

  if (req.method === 'POST' && url.pathname === '/api/network-watch/db-probe/run') {
    try {
      const result = await runNetworkWatchDbProbe()
      return json(req, res, 200, result)
    } catch (e) {
      return json(req, res, 400, { error: e instanceof Error ? e.message : '执行 DB 监测失败' })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/network-watch/browser/launch') {
    return proxyNetworkWatch(req, res, '/api/browser/launch')
  }

  if (req.method === 'GET' && url.pathname === '/api/network-watch/testcase-monitor-index') {
    try {
      const refresh = url.searchParams.get('refresh') === '1'
      const index = await readTestcaseMonitorIndex({ refresh })
      return json(req, res, 200, index)
    } catch (e) {
      return json(req, res, 500, { error: e instanceof Error ? e.message : '读取测试用例监测索引失败' })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/network-watch/requirement-case-map') {
    try {
      const refresh = url.searchParams.get('refresh') === '1'
      const map = await readRequirementCaseMap({ refresh })
      return json(req, res, 200, map)
    } catch (e) {
      return json(req, res, 500, { error: e instanceof Error ? e.message : '读取需求-用例映射失败' })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/network-watch/case-suggestions') {
    try {
      const limit = Math.min(12, Math.max(1, Number(url.searchParams.get('limit') || 5)))
      const eventLimit = Math.min(200, Math.max(1, Number(url.searchParams.get('eventLimit') || 80)))
      const out = await suggestNetworkWatchCases({ limit, eventLimit })
      return json(req, res, 200, out)
    } catch (e) {
      return json(req, res, 500, { error: e instanceof Error ? e.message : '识别候选用例失败' })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/network-watch/auto-context/status') {
    try {
      const limit = Math.min(12, Math.max(1, Number(url.searchParams.get('limit') || 2)))
      const eventLimit = Math.min(200, Math.max(1, Number(url.searchParams.get('eventLimit') || 40)))
      const out = await getNetworkWatchAutoContextStatus({ limit, eventLimit })
      return json(req, res, 200, out)
    } catch (e) {
      return json(req, res, 500, { error: e instanceof Error ? e.message : '读取自动识别状态失败' })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/network-watch/report-selection') {
    const selection = await readNetworkWatchReportSelection()
    return json(req, res, 200, { selection })
  }

  if (req.method === 'POST' && url.pathname === '/api/network-watch/report-selection') {
    try {
      const body = await readBody(req).catch(() => ({}))
      const selection = await writeNetworkWatchReportSelection(body || {})
      const sync = await syncNetworkWatchReportSelection(selection)
      return json(req, res, 200, {
        ok: true,
        selection,
        execution: sync.execution,
        autoStarted: sync.switched,
        syncReason: sync.reason,
        mappingFound: Boolean(sync.mapping)
      })
    } catch (e) {
      return json(req, res, 400, { ok: false, error: e instanceof Error ? e.message : '保存报告选中 Test 失败' })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/network-watch/executions/current') {
    return proxyNetworkWatch(req, res, '/api/executions/current')
  }

  if (req.method === 'GET' && url.pathname === '/api/network-watch/executions') {
    return proxyNetworkWatch(req, res, `/api/executions${url.search || ''}`)
  }

  const executionEvidence = url.pathname.match(/^\/api\/network-watch\/executions\/([^/]+)\/evidence$/)
  if (req.method === 'GET' && executionEvidence) {
    return proxyNetworkWatch(req, res, `/api/executions/${encodeURIComponent(executionEvidence[1])}/evidence${url.search || ''}`)
  }

  const analyzeExecutionIssue = url.pathname.match(/^\/api\/network-watch\/executions\/([^/]+)\/analyze-issue$/)
  if (req.method === 'POST' && analyzeExecutionIssue) {
    try {
      const body = await readBody(req)
      const feedback = String(body?.feedback || '').trim()
      if (!feedback) return json(req, res, 400, { error: '请描述当前用例遇到的问题' })
      if (feedback.length > 6000) return json(req, res, 400, { error: '问题描述不能超过 6000 个字符' })
      const result = await analyzeNetworkWatchExecutionIssue(decodeURIComponent(analyzeExecutionIssue[1]), feedback)
      return json(req, res, 200, result)
    } catch (e) {
      return json(req, res, 500, { error: e instanceof Error ? e.message : '用例问题诊断失败' })
    }
  }

  const updateExecutionStep = url.pathname.match(/^\/api\/network-watch\/executions\/([^/]+)\/current-step$/)
  if (req.method === 'PATCH' && updateExecutionStep) {
    try {
      const executionId = decodeURIComponent(updateExecutionStep[1])
      const body = await readBody(req).catch(() => ({}))
      const upstream = await fetch(`${NETWORK_WATCH_API_BASE}/api/executions/${encodeURIComponent(executionId)}/current-step`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {})
      })
      const raw = await upstream.text()
      const payload = raw ? JSON.parse(raw) : {}
      if (upstream.ok) {
        const current = await readJsonSafe(manualTestSessionPath(executionId))
        await updateManualTestSession(executionId, {
          currentStep: {
            id: payload.currentStepId || body.currentStepId || body.stepId || current?.currentStep?.id || '',
            index: Number(payload.currentStepIndex || body.currentStepIndex || body.stepIndex || current?.currentStep?.index || 1),
            title: payload.currentStepTitle || body.currentStepTitle || body.stepTitle || current?.currentStep?.title || ''
          }
        })
      }
      return json(req, res, upstream.status, payload)
    } catch (e) {
      return json(req, res, 502, { error: e instanceof Error ? e.message : '实时监测服务不可达' })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/network-watch/executions/start') {
    try {
      const body = await readBody(req).catch(() => ({}))
      const started = await startNetworkWatchExecutionFromMapping(body || {})
      return json(req, res, started.status, started.payload)
    } catch (e) {
      return json(req, res, 502, { error: e instanceof Error ? e.message : '实时监测服务不可达' })
    }
  }

  const finishExecution = url.pathname.match(/^\/api\/network-watch\/executions\/([^/]+)\/finish$/)
  if (req.method === 'POST' && finishExecution) {
    try {
      const executionId = decodeURIComponent(finishExecution[1])
      const body = await readBody(req).catch(() => ({}))
      const upstream = await fetch(`${NETWORK_WATCH_API_BASE}/api/executions/${encodeURIComponent(executionId)}/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {})
      })
      const raw = await upstream.text()
      const payload = raw ? JSON.parse(raw) : {}
      if (upstream.ok) {
        const status = String(payload.status || body.status || 'completed')
        let evidenceSnapshot = null
        try {
          const evidenceResponse = await fetch(`${NETWORK_WATCH_API_BASE}/api/executions/${encodeURIComponent(executionId)}/evidence`)
          if (evidenceResponse.ok) evidenceSnapshot = await evidenceResponse.json()
        } catch {
          /* 保留已有会话证据，Network Watch 下次恢复后仍可重新获取。 */
        }
        const findings = Array.isArray(evidenceSnapshot?.findings) ? evidenceSnapshot.findings : []
        const session = await updateManualTestSession(executionId, {
          status,
          finishedAt: new Date().toISOString(),
          ...(evidenceSnapshot
            ? {
                evidence: {
                  events: Array.isArray(evidenceSnapshot.events) ? evidenceSnapshot.events : [],
                  database: findings.filter((item) => item?.source === 'db_probe'),
                  logs: findings.filter((item) => item?.source === 'log'),
                  findings
                },
                defectGate: {
                  ready: false,
                  reasons: findings.length ? ['evidence-requires-diagnosis'] : ['no-failure-evidence']
                }
              }
            : {})
        })
        if (session?.lifecycleId) {
          const completed = /^(complete|completed|passed|failed)$/i.test(status)
          const currentLifecycle = await readTestLifecycleContext(session.lifecycleId)
          await updateTestLifecycleContext(session.lifecycleId, {
            cases: mergeLifecycleExecutionResults(currentLifecycle?.cases, [{
              caseId: session.caseId,
              result: completed ? (findings.length ? 'needs_confirmation' : 'passed') : 'blocked'
            }]),
            stages: {
              execution: completed ? 'complete' : 'blocked',
              evidence: completed ? 'complete' : 'blocked'
            },
            artifacts: { manualSessionPath: manualTestSessionPath(executionId) }
          })
        }
        payload.lifecycleId = session?.lifecycleId || payload.lifecycleId || ''
        payload.manualSessionPath = manualTestSessionPath(executionId)
      }
      return json(req, res, upstream.status, payload)
    } catch (e) {
      return json(req, res, 502, { error: e instanceof Error ? e.message : '实时监测服务不可达' })
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/agile/case-upload-files') {
    try {
      const data = await listAgileCaseUploadFiles()
      return json(req, res, 200, data)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 400, { error: msg })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/agile/upload-case-file-from-dir') {
    try {
      const body = await readBody(req)
      const data = await uploadAgileCaseFileFromDir(body)
      return json(req, res, 200, data)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 400, { ok: false, error: msg })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/agile/upload-case-file') {
    try {
      const body = await readBody(req)
      const data = await uploadAgileCaseFile(body)
      return json(req, res, 200, data)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return json(req, res, 400, { ok: false, error: msg })
    }
  }

  const confirmDraft = url.pathname.match(/^\/api\/network-watch\/drafts\/([^/]+)\/confirm$/)
  if (req.method === 'POST' && confirmDraft) {
    return proxyNetworkWatch(req, res, `/api/incidents/${encodeURIComponent(confirmDraft[1])}/confirm`)
  }

  const submitDraft = url.pathname.match(/^\/api\/network-watch\/drafts\/([^/]+)\/submit-feishu$/)
  if (req.method === 'POST' && submitDraft) {
    return proxyNetworkWatch(req, res, `/api/incidents/${encodeURIComponent(submitDraft[1])}/submit-feishu`)
  }

  if (req.method === 'POST' && url.pathname === '/api/chat') {
    try {
      const body = await readBody(req)
      const useAppContext = body.useAppContext !== false
      const app = String(body.app || '').trim()
      const branch = String(body.branch || 'main').trim()
      const provider = normalizeAgentProvider(body.provider)
      const modelId = provider === 'codex' ? normalizeCodexModelId(body.modelId) : resolveCursorRequestedModelId(body.modelId)
      const branchAppContexts = normalizeBranchAppContexts(body.branchAppContexts)
      const analysisContext = typeof body.analysisContext === 'string' ? body.analysisContext : ''
      const messages = Array.isArray(body.messages) ? body.messages : []
      if (useAppContext && !branchAppContexts.length && !assertSafeAppName(app)) {
        return json(req, res, 400, { error: 'invalid app' })
      }
      if (!messages.length) {
        return json(req, res, 400, { error: 'messages 必填' })
      }
      const last = messages[messages.length - 1]
      if (!last || last.role !== 'user' || !String(last.content || '').trim()) {
        return json(req, res, 400, { error: '最后一条须为用户消息且非空' })
      }

      const ws = await resolveAgentWorkspaceContext({ useAppContext, app, branch, branchAppContexts })
      if (!ws.ok) return json(req, res, 409, { error: ws.error })
      const { cwd, co, agentApp, agentBranch } = ws
      const effectiveBranchAppContexts = ws.branchAppContexts

      const normalized = messages
        .slice(-40)
        .map((m) => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: String(m.content || '').slice(0, 48000)
        }))

      const finalizeChatPayload = (payload) => attachGitCheckoutMeta(payload, co)

      if (provider === 'codex') {
        try {
          const out = await runChatCodexAgent({
            app: agentApp,
            branch: agentBranch,
            cwd,
            analysisContext: truncateContext(analysisContext, 80000),
            messages: normalized,
            useAppContext,
            modelId,
            branchAppContexts: effectiveBranchAppContexts
          })
          return json(req, res, 200, finalizeChatPayload(out))
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          console.error('[agent-analysis-ui] chat Codex CLI:', e)
          return json(
            req,
            res,
            200,
            finalizeChatPayload(
              {
                reply: `Codex CLI 对话失败：${msg}`,
                meta: { mode: 'error', provider: 'codex' }
              }
            )
          )
        }
      }

      if (process.env.CURSOR_API_KEY) {
        try {
          const out = await runChatCursorAgent({
            app: agentApp,
            branch: agentBranch,
            cwd,
            analysisContext: truncateContext(analysisContext, 80000),
            messages: normalized,
            useAppContext,
            modelId,
            branchAppContexts: effectiveBranchAppContexts
          })
          return json(req, res, 200, finalizeChatPayload(out))
        } catch (e) {
          const brief = e instanceof Error ? e.message : String(e)
          if (brief.includes('Cannot find package') || brief.includes('@cursor/sdk')) {
            return json(
              req,
              res,
              200,
              finalizeChatPayload(
                {
                  ...mockChatResponse({
                    app: agentApp,
                    branch: agentBranch,
                    analysisContext,
                    messages: normalized,
                    useAppContext,
                    modelId,
                    branchAppContexts
                  }),
                  meta: {
                    mode: 'mock',
                    message: '已设置 CURSOR_API_KEY 但未安装 @cursor/sdk'
                  }
                }
              )
            )
          }
          const msg = formatCursorAgentFailure(e)
          console.error('[agent-analysis-ui] chat Agent:', typeof e?.toJSON === 'function' ? e.toJSON() : e)
          return json(
            req,
            res,
            200,
            finalizeChatPayload(
              {
                reply: `对话请求失败：${msg}`,
                meta: { mode: 'error' }
              }
            )
          )
        }
      }

      return json(
        req,
        res,
        200,
        attachGitCheckoutMeta(
          mockChatResponse({
            app: agentApp,
            branch: agentBranch,
            analysisContext,
            messages: normalized,
            useAppContext,
            modelId,
            branchAppContexts
          }),
          co
        )
      )
    } catch (e) {
      return json(req, res, 400, { error: '无效 JSON 请求体' })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/knowledge-base/match') {
    try {
      const body = await readBody(req)
      const app = String(body.app || '').trim()
      const question = String(body.question || '').trim()
      if ((app && !assertSafeAppName(app)) || !question) {
        return json(req, res, 400, { found: false, error: 'question 必填，app 如填写必须是安全应用名' })
      }
      const out = await knowledgeBase.findReuse(app, question)
      return json(req, res, 200, out)
    } catch (e) {
      return json(req, res, 400, { found: false, error: '无效 JSON 请求体' })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/knowledge-base/rag/search') {
    try {
      const body = await readBody(req)
      const question = String(body.question || '').trim()
      const app = String(body.app || '').trim()
      if ((app && !assertSafeAppName(app)) || !question) {
        return json(req, res, 400, { found: false, error: 'question 必填，app 如填写必须是安全应用名' })
      }
      const out = await knowledgeBase.searchRag(question, {
        app,
        limit: Number(body.limit || 5),
        threshold: Number(body.threshold || process.env.KB_RAG_MIN_SCORE || 0.42)
      })
      return json(req, res, 200, out)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.error('[agent-analysis-ui] knowledge-base/rag/search:', e)
      return json(req, res, 500, { found: false, error: msg })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/knowledge-base/gbrain/sync') {
    try {
      const out = await knowledgeBase.syncGbrain()
      const status = out.ok || out.skipped ? 200 : 500
      return json(req, res, status, out)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.error('[agent-analysis-ui] knowledge-base/gbrain/sync:', e)
      return json(req, res, 500, { ok: false, error: msg })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/knowledge-base/save') {
    try {
      const body = await readBody(req)
      const markdown = typeof body.markdown === 'string' ? body.markdown : ''
      const rawName = body.filename != null ? String(body.filename) : ''
      if (!markdown.trim()) {
        return json(req, res, 400, { ok: false, error: 'markdown 不能为空' })
      }
      const saved = await knowledgeBase.saveNote(markdown, rawName)
      return json(req, res, 200, {
        ok: true,
        path: saved.path,
        filename: saved.filename,
        archived: saved.archived,
        deduped: saved.archived.map((x) => x.from)
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.error('[agent-analysis-ui] knowledge-base/save:', e)
      return json(req, res, 500, { ok: false, error: msg })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/knowledge-base/ingest') {
    try {
      const body = await readBody(req)
      const content = typeof body.content === 'string' ? body.content : ''
      if (!content.trim()) {
        return json(req, res, 400, { ok: false, error: 'content 不能为空' })
      }
      const mode = String(body.mode || 'preview').trim().toLowerCase() === 'write' ? 'write' : 'preview'
      const app = String(body.app || '').trim()
      if (app && !assertSafeAppName(app)) {
        return json(req, res, 400, { ok: false, error: 'app 如填写必须是安全应用名' })
      }
      const expanded = await expandKnowledgeIngestFeishuDocs(content)
      const baseSource = String(body.source || 'manual').trim() || 'manual'
      const source = expanded.source ? `${baseSource}+${expanded.source}` : baseSource
      const out = await knowledgeBase.ingestKnowledge({
        content: expanded.content,
        mode,
        source,
        app
      })
      return json(req, res, 200, {
        ...out,
        feishuDocs: expanded.docs,
        message: expanded.docs.length
          ? `已读取 ${expanded.docs.filter((doc) => doc.ok).length}/${expanded.docs.length} 个飞书文档后识别归属`
          : out.message
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.error('[agent-analysis-ui] knowledge-base/ingest:', e)
      return json(req, res, 500, { ok: false, error: msg })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/feishu-docs/generate') {
    try {
      const body = await readBody(req)
      const hasText =
        String(body?.question || '').trim() ||
        String(body?.analysis || '').trim() ||
        (Array.isArray(body?.messages) && body.messages.some((m) => String(m?.content || '').trim()))
      const hasAttachments = Array.isArray(body?.attachments) && body.attachments.length > 0
      if (!hasText && !hasAttachments) {
        return json(req, res, 400, { ok: false, error: '当前没有可生成文档的素材' })
      }
      const out = await generateFeishuDocDirect(body)
      return json(req, res, 200, out)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.error('[agent-analysis-ui] feishu-docs/generate:', e)
      return json(req, res, 500, { ok: false, error: msg })
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/feishu-docs/media/insert') {
    try {
      const body = await readBody(req)
      const insertedMedia = await insertFeishuDocMediaFromBody(body)
      const failed = insertedMedia.filter((x) => !x.ok)
      return json(req, res, 200, {
        ok: true,
        insertedMedia,
        message: failed.length ? `${failed.length} 个图片/附件未插入` : '图片已插入飞书文档'
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.error('[agent-analysis-ui] feishu-docs/media/insert:', e)
      return json(req, res, 500, { ok: false, error: msg })
    }
  }

  const testcaseExecuteResumeMatch = url.pathname.match(/^\/api\/testcase-execute\/([^/]+)\/resume$/)
  if (testcaseExecuteResumeMatch && req.method === 'POST') {
    try {
      const id = decodeURIComponent(testcaseExecuteResumeMatch[1])
      const task = testcaseExecuteTasks.get(id) || await restoreTestcaseExecuteTask(id)
      if (!task || task.engine !== 'service-agent') return json(req, res, 404, { error: '服务端测试任务不存在' })
      const body = await readBody(req)
      const decision = String(body.decision || '').trim()
      const note = compactText(redactNetworkWatchText(body.note || ''), 1200)
      if (!['continue_readonly', 'confirm', 'cancel'].includes(decision)) {
        return json(req, res, 400, { error: 'decision 必须是 continue_readonly、confirm 或 cancel' })
      }
      if (task.status === 'running') return json(req, res, 409, { error: '任务仍在执行中' })
      if (decision === 'cancel') {
        updateTestcaseExecuteTask(task, {
          status: 'cancelled',
          stage: 'cancelled',
          finishedAt: Date.now(),
          message: '任务已取消，已有产物仍保留。',
          pendingAction: null
        })
        await updateTestLifecycleContext(task.lifecycleId, {
          stages: { execution: 'blocked' },
          openQuestions: ['服务端测试任务已由用户取消']
        }, [path.join(task.runDir, 'test_context.json')])
        return json(req, res, 200, safeTestcaseExecuteTask(task))
      }
      if (decision === 'confirm' && !note) return json(req, res, 400, { error: '确认外部操作时必须填写确认说明' })
      const pending = task.pendingAction || normalizeServicePendingAction(await readJsonSafe(path.join(task.runDir, 'pending_action.json')))
      if (decision === 'confirm' && !pending) return json(req, res, 409, { error: '当前没有可确认的外部操作' })
      if (decision === 'confirm' && /submission|feishu|approval/i.test(String(pending?.type || '')) && !SERVICE_TEST_SUBMISSION_ENABLED) {
        return json(req, res, 409, { error: '自动提测当前被 SERVICE_TEST_SUBMISSION_ENABLED=0 硬关闭' })
      }
      if (
        decision === 'confirm' &&
        task.environment !== 'sit' &&
        /write|database|mq|mutation|data/i.test(`${pending?.type || ''} ${pending?.title || ''}`)
      ) {
        return json(req, res, 409, { error: `${String(task.environment).toUpperCase()} 环境不允许从工作台确认写入或 MQ 操作` })
      }
      const confirmation = {
        task_id: task.id,
        decision,
        note,
        confirmed_at: new Date().toISOString(),
        action: pending || null,
        scope: decision === 'confirm' ? 'only_the_pending_action_above' : 'read_only_only'
      }
      await writeJsonSafe(path.join(task.runDir, 'confirmation.json'), confirmation)
      const pendingFile = path.join(task.runDir, 'pending_action.json')
      if (existsSync(pendingFile)) {
        await rename(pendingFile, path.join(task.runDir, `pending_action.${Date.now()}.resolved.json`))
      }
      void runServiceTestAgentTask(task, { resume: true, decision })
      return json(req, res, 200, safeTestcaseExecuteTask(task))
    } catch (error) {
      return json(req, res, 400, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  if (url.pathname === '/api/testcase-execute/start' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      const executionEngine = body.executionEngine === 'legacy' ? 'legacy' : 'service-agent'
      const mode = 'full'
      const environment = ['sit', 'uat', 'prod'].includes(String(body.environment || '').toLowerCase())
        ? String(body.environment).toLowerCase()
        : 'sit'
      const requirementContext = body.requirementContext && typeof body.requirementContext === 'object'
        ? {
            storyId: normalizeStoryId(body.requirementContext.storyId || ''),
            url: compactText(body.requirementContext.url || '', 500),
            title: compactText(body.requirementContext.title || '', 240)
          }
        : { storyId: '', url: '', title: '' }
      const requestedLifecycleId = normalizeLifecycleId(body.lifecycleId || '')
      const currentLifecycle = requestedLifecycleId
        ? await readTestLifecycleContext(requestedLifecycleId)
        : await readTestLifecycleContext()
      const useAppContext = body.useAppContext !== false
      const app = String(body.app || '').trim()
      const branch = String(body.branch || 'main').trim()
      const provider = executionEngine === 'service-agent' ? 'codex' : normalizeAgentProvider(body.provider)
      const modelId = provider === 'codex' ? normalizeCodexModelId(body.modelId) : resolveCursorRequestedModelId(body.modelId)
      const branchAppContexts = normalizeBranchAppContexts(body.branchAppContexts)
      const rawQuestion = String(body.question || '').trim()
      const userQuestion = await buildAnalyzeQuestionWithAttachments(rawQuestion, body.attachments)
      if (useAppContext && !branchAppContexts.length && !assertSafeAppName(app)) {
        return json(req, res, 400, { error: 'invalid app' })
      }
      if (!userQuestion) return json(req, res, 400, { error: 'question 不能为空' })
      if (executionEngine === 'service-agent' && !serviceTestInputPathFromQuestion(userQuestion)) {
        return json(req, res, 400, { error: '服务端准入 Agent 需要选中 Markdown 用例，或上传 .md/.json/.csv/.xlsx/.xmind 用例文件' })
      }

      const lifecycle = await createOrReuseTestLifecycleContext({
        lifecycleId: currentLifecycle?.lifecycleId || requestedLifecycleId,
        requirementContext,
        environment,
        repositories: branchAppContexts,
        source: { entry: 'testcase-execute' },
        stages: { execution: 'pending' }
      })
      const task = createTestcaseExecuteTask({
        stage: 'queued',
        message: '任务已创建，正在并行检查执行环境与仓库上下文…',
        provider,
        modelId,
        engine: executionEngine,
        mode,
        environment,
        allowSitWrites: environment === 'sit',
        requirementId: requirementContext.storyId,
        requirementUrl: requirementContext.url,
        requirementTitle: requirementContext.title,
        lifecycleId: lifecycle.lifecycleId,
        lifecyclePath: testLifecycleContextPath(lifecycle.lifecycleId)
      })

      void (async () => {
        try {
          updateTestcaseExecuteTask(task, {
            stage: 'preparing',
            message: '正在并行检查执行环境与仓库上下文…'
          })
          const [ws, preflight] = await Promise.all([
            resolveAgentWorkspaceContext({
              useAppContext,
              app,
              branch,
              branchAppContexts,
              crossServiceText: userQuestion
            }),
            executionEngine === 'service-agent' ? serviceTestPreflight() : Promise.resolve(null)
          ])
          if (!ws.ok) throw new Error(ws.error)
          if (preflight && !preflight.ready) {
            throw new Error(`服务端准入核心依赖未就绪：${preflight.checks.filter((item) => item.required && !item.ready).map((item) => item.label).join('、')}`)
          }
          const { cwd, co, agentApp, agentBranch } = ws
          const effectiveBranchAppContexts = ws.branchAppContexts
          if (executionEngine === 'service-agent') {
            await runServiceTestAgentTask(task, {
              question: userQuestion,
              context: {
                cwd,
                branchAppContexts: effectiveBranchAppContexts,
                userNotes: rawQuestion
              }
            })
            return
          }
          updateTestcaseExecuteTask(task, { message: '仓库上下文已就绪，正在准备测试用例…' })
          const out = await runParallelTestcaseExecute({
            provider,
            app: agentApp,
            branch: agentBranch,
            question: userQuestion,
            cwd,
            useAppContext,
            modelId,
            branchAppContexts: effectiveBranchAppContexts,
            onProgress: (progress) => updateTestcaseExecuteTask(task, progress)
          })
          updateTestcaseExecuteTask(task, {
            status: 'complete',
            stage: 'complete',
            finishedAt: Date.now(),
            message: out.meta?.message || '测试执行完成',
            result: attachGitCheckoutMeta(out, co)
          })
          await updateTestLifecycleContext(task.lifecycleId, {
            repositories: effectiveBranchAppContexts,
            stages: { execution: 'complete', evidence: 'complete', report: 'complete' }
          })
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          console.error('[agent-analysis-ui] testcase execute task:', e)
          updateTestcaseExecuteTask(task, {
            status: 'error',
            stage: 'error',
            finishedAt: Date.now(),
            error: msg,
            message: msg
          })
          await updateTestLifecycleContext(task.lifecycleId, {
            stages: { execution: 'blocked' },
            openQuestions: [msg]
          }).catch(() => null)
        }
      })()

      return json(req, res, 200, safeTestcaseExecuteTask(task))
    } catch (error) {
      return json(req, res, 400, { error: error instanceof Error ? error.message : '无效 JSON 请求体' })
    }
  }

  if (req.url === '/api/testcase-generate/start' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      const useAppContext = body.useAppContext !== false
      const app = String(body.app || '').trim()
      const branch = String(body.branch || 'main').trim()
      const provider = normalizeAgentProvider(body.provider)
      const modelId = provider === 'codex' ? normalizeCodexModelId(body.modelId) : resolveCursorRequestedModelId(body.modelId)
      const branchAppContexts = normalizeBranchAppContexts(body.branchAppContexts)
      const userQuestion = String(body.question || '').trim()
      const attachments = Array.isArray(body.attachments) ? body.attachments : []
      const requirementContext = lifecycleRequirementContext(body.requirementContext)
      if (useAppContext && !branchAppContexts.length && !assertSafeAppName(app)) {
        return json(req, res, 400, { error: 'invalid app' })
      }
      if (!userQuestion && !attachments.length) return json(req, res, 400, { error: 'question 不能为空' })

      await mkdir(TESTCASE_GENERATE_WORK_ROOT, { recursive: true })
      const testcaseWorkDir = await mkdtemp(path.join(TESTCASE_GENERATE_WORK_ROOT, `${makeTestcaseGenerateTaskId()}-`))
      await writeTestcaseGenerateGateNotice(testcaseWorkDir)
      const task = createTestcaseGenerateTask({
        stage: 'queued',
        message: '任务已创建，正在后台读取材料并准备生成…',
        provider,
        modelId,
        workDir: testcaseWorkDir
      })
      const lifecycle = await createOrReuseTestLifecycleContext({
        lifecycleId: normalizeLifecycleId(body.lifecycleId || ''),
        requirementContext,
        environment: body.environment,
        repositories: branchAppContexts,
        source: { entry: 'testcase-generate', taskId: task.id },
        stages: { caseDesign: 'running' }
      })
      task.lifecycleId = lifecycle.lifecycleId
      task.lifecyclePath = testLifecycleContextPath(lifecycle.lifecycleId)
      await persistTestcaseGenerateTaskMeta(task)
      await persistTestLifecycleContext(lifecycle, [path.join(testcaseWorkDir, 'test_context.json')])

      void (async () => {
        const abortController = new AbortController()
        let earlyGate = null
        try {
          updateTestcaseGenerateTask(task, {
            stage: 'preflight',
            message: '正在读取附件和飞书文档…'
          })
          let agentQuestion = await buildAnalyzeQuestionWithAttachments(userQuestion, attachments)
          const larkDocContext = await buildLarkDocContextFromQuestion(agentQuestion, {
            maxDocChars: 18000,
            maxTotalChars: 60000,
            strict: true
          })
          agentQuestion = `${agentQuestion}${larkDocContext}${buildFigmaDesignContextFromText(`${agentQuestion}\n${larkDocContext}`)}`.trim()

          updateTestcaseGenerateTask(task, {
            stage: 'preflight',
            message: '正在并行完成风险评估、仓库解析和参考图收集…'
          })
          const [generationTestRisk, ws, referenceImages] = await Promise.all([
            assessTestRisk({ question: agentQuestion, app, branchAppContexts }).catch((error) => {
              console.warn('[agent-analysis-ui] testcase generation preflight risk:', error instanceof Error ? error.message : String(error))
              return null
            }),
            resolveAgentWorkspaceContext({
              useAppContext,
              app,
              branch,
              branchAppContexts,
              crossServiceText: agentQuestion
            }),
            materializeTestcaseReferenceImages(testcaseWorkDir, {
              attachments,
              documentText: larkDocContext,
              contextText: agentQuestion
            })
          ])
          if (!ws.ok) throw new Error(ws.error)
          const { cwd, co, agentApp, agentBranch } = ws
          const effectiveBranchAppContexts = ws.branchAppContexts
          const generationRiskContext = buildTestcaseGenerationRiskContext(generationTestRisk)
          const testcaseGenerateSystem = `${buildTestcaseGenerateSystem(testcaseWorkDir, generationRiskContext)}\n\n测试生命周期集成要求：\n- 共享上下文位于 ${path.join(testcaseWorkDir, 'test_context.json')}，仅在需要核对已提供上下文时读取。\n- 本阶段只负责 caseDesign，不执行测试或提交缺陷。\n- 当前提示已内嵌生成契约，不要重复读取完整 skill 或历史 HTML 模板。`

          agentQuestion = `${agentQuestion}${testcaseReferenceImagePrompt(referenceImages, testcaseWorkDir)}`.trim()
          updateTestcaseGenerateTask(task, {
            stage: 'preflight',
            message: generationRiskContext
              ? `已收集 ${referenceImages.images.length} 张参考图片；风险体检命中 ${generationGateRiskPatterns(generationTestRisk).length} 个门禁模式，正在调用精简 autocase 生成链路…`
              : `已收集 ${referenceImages.images.length} 张参考图片，正在调用精简 autocase 生成链路…`
          })
          earlyGate = startTestcaseGenerateEarlyGate({
            workDir: testcaseWorkDir,
            abortController,
            onProgress: (progress) => updateTestcaseGenerateTask(task, progress),
            testRisk: generationTestRisk
          })
          updateTestcaseGenerateTask(task, {
            stage: 'running',
            message: `正在生成唯一结构化源 ${TESTCASE_SOURCE_FILENAME}；完成后由本地模板一次渲染三份产物。`
          })
          const agentPromise =
            provider === 'codex'
              ? runCodexAgent({
                  app: agentApp,
                  branch: agentBranch,
                  question: agentQuestion,
                  cwd,
                  useAppContext,
                  modelId,
                  branchAppContexts: effectiveBranchAppContexts,
                  taskMode: 'testcase-generate',
                  systemOverride: testcaseGenerateSystem,
                  signal: abortController.signal
                })
              : runCursorAgent({
                  app: agentApp,
                  branch: agentBranch,
                  question: agentQuestion,
                  cwd,
                  useAppContext,
                  modelId,
                  branchAppContexts: effectiveBranchAppContexts,
                  taskMode: 'testcase-generate',
                  systemOverride: testcaseGenerateSystem,
                  signal: abortController.signal
                })
          const agentOutcome = agentPromise.then(
            (value) => ({ source: 'agent', value }),
            (error) => ({ source: 'agent-error', error })
          )
          const firstOutcome = await Promise.race([
            agentOutcome,
            earlyGate.artifactsReady.then(() => ({ source: 'artifacts' }))
          ])
          let rawOut
          if (firstOutcome.source === 'artifacts') {
            abortControllerWithReason(abortController, new Error('测试用例产物已稳定并通过检查，结束 Agent 收尾等待'))
            rawOut = {
              analysis: '结构化测试用例源已生成，系统已完成三份展示产物的确定性渲染与校验。',
              sql: [],
              meta: { provider, model: modelId, artifactFirst: true }
            }
            void agentOutcome
          } else if (firstOutcome.source === 'agent-error') {
            throw firstOutcome.error
          } else {
            rawOut = firstOutcome.value
          }
          earlyGate.stop()
          updateTestcaseGenerateTask(task, {
            stage: 'publishing',
            message: 'Agent 已结束，正在校验单一结构化源并发布三份展示产物…'
          })
          const out = await publishGeneratedTestcaseArtifacts(testcaseWorkDir, rawOut, {
            branchAppContexts: effectiveBranchAppContexts,
            testRisk: generationTestRisk
          })
          updateTestcaseGenerateTask(task, {
            status: 'complete',
            stage: 'complete',
            finishedAt: Date.now(),
            message: out.meta?.message || '测试用例生成完成',
            result: attachGitCheckoutMeta(out, co)
          })
          const currentLifecycle = await readTestLifecycleContext(task.lifecycleId)
          const contracts = await lifecycleContractsFromGeneratedFiles(
            out.meta?.generatedFiles || [],
            currentLifecycle?.requirement || requirementContext
          )
          await updateTestLifecycleContext(task.lifecycleId, {
            repositories: effectiveBranchAppContexts,
            cases: contracts.cases,
            oracles: contracts.oracles,
            stages: { caseDesign: 'complete' },
            artifacts: {
              testcaseGenerateWorkDir: testcaseWorkDir,
              generatedFiles: out.meta?.generatedFiles || []
            }
          }, [path.join(testcaseWorkDir, 'test_context.json')])
        } catch (e) {
          earlyGate?.stop()
          const msg = e instanceof Error ? e.message : String(e)
          console.error('[agent-analysis-ui] testcase generate task:', e)
          updateTestcaseGenerateTask(task, {
            status: 'error',
            stage: 'error',
            finishedAt: Date.now(),
            error: msg,
            message: msg
          })
          await updateTestLifecycleContext(task.lifecycleId, {
            stages: { caseDesign: 'blocked' },
            openQuestions: [msg]
          }, [path.join(testcaseWorkDir, 'test_context.json')]).catch(() => null)
        }
      })()

      return json(req, res, 200, {
        id: task.id,
        status: task.status,
        stage: task.stage,
        message: task.message,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        lifecycleId: task.lifecycleId,
        lifecyclePath: task.lifecyclePath
      })
    } catch {
      return json(req, res, 400, { error: '无效 JSON 请求体' })
    }
  }

  if (req.url === '/api/analyze' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      const useAppContext = body.useAppContext !== false
      const app = String(body.app || '').trim()
      const branch = String(body.branch || 'main').trim()
      const provider = normalizeAgentProvider(body.provider)
      const modelId = provider === 'codex' ? normalizeCodexModelId(body.modelId) : resolveCursorRequestedModelId(body.modelId)
      const branchAppContexts = normalizeBranchAppContexts(body.branchAppContexts)
      if (body.taskMode === 'feishu-doc-generate') {
        return json(req, res, 400, {
          error: '生成飞书文档已改为直连接口，请调用 /api/feishu-docs/generate，不要走 /api/analyze。'
        })
      }
      if (body.taskMode === 'testcase-generate') {
        return json(req, res, 400, {
          error: '生成测试用例已改为后台任务，请调用 /api/testcase-generate/start，不要走 /api/analyze。'
        })
      }
      const taskMode =
        body.taskMode === 'testcase-execute'
          ? 'testcase-execute'
            : body.taskMode === 'defect-submit'
            ? 'defect-submit'
            : body.taskMode === 'script-recording'
              ? 'script-recording'
              : ''
      const userQuestion = String(body.question || '').trim()
      const attachments = Array.isArray(body.attachments) ? body.attachments : []
      if (useAppContext && !branchAppContexts.length && !assertSafeAppName(app)) {
        return json(req, res, 400, { error: 'app 须为工作区下的目录名' })
      }
      if (!userQuestion && !attachments.length) {
        return json(req, res, 400, {
          error: '请填写问题描述或上传至少一个附件（PDF / 图片 / HAR / chls / SAZ / pcap 等）'
        })
      }

      let agentQuestion
      try {
        agentQuestion = await buildAnalyzeQuestionWithAttachments(userQuestion, attachments)
        if (taskMode === 'testcase-generate') {
          const larkDocContext = await buildLarkDocContextFromQuestion(agentQuestion, { strict: true })
          agentQuestion = `${agentQuestion}${larkDocContext}${buildFigmaDesignContextFromText(`${agentQuestion}\n${larkDocContext}`)}`.trim()
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        return json(req, res, 400, { error: msg })
      }

      const ws = await resolveAgentWorkspaceContext({ useAppContext, app, branch, branchAppContexts })
      if (!ws.ok) return json(req, res, 409, { error: ws.error })
      const { cwd, co, agentApp, agentBranch } = ws
      const effectiveBranchAppContexts = ws.branchAppContexts
      const finalizeAnalyzePayload = async (payload) => attachGitCheckoutMeta(payload, co)

      if (taskMode === 'testcase-execute') {
        try {
          const out = await runParallelTestcaseExecute({
            provider,
            app: agentApp,
            branch: agentBranch,
            question: agentQuestion,
            cwd,
            useAppContext,
            modelId,
            branchAppContexts: effectiveBranchAppContexts
          })
          return json(req, res, 200, await finalizeAnalyzePayload(out))
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          console.error('[agent-analysis-ui] testcase execute:', e)
          return json(
            req,
            res,
            200,
            await finalizeAnalyzePayload(
              {
                analysis: `测试用例逐条执行失败：${msg}`,
                sql: [],
                meta: { mode: 'error', provider }
              },
              co
            )
          )
        }
      }

      if (provider === 'codex') {
        try {
          const out = await runCodexAgent({
            app: agentApp,
            branch: agentBranch,
            question: agentQuestion,
            cwd,
            useAppContext,
            modelId,
            branchAppContexts: effectiveBranchAppContexts,
            taskMode
          })
          return json(req, res, 200, await finalizeAnalyzePayload(out))
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          console.error('[agent-analysis-ui] analyze Codex CLI:', e)
          return json(
            req,
            res,
            200,
            attachGitCheckoutMeta(
              {
                analysis: `Codex CLI 调用失败：${msg}`,
                sql: [],
                meta: { mode: 'error', provider: 'codex' }
              },
              co
            )
          )
        }
      }

      if (process.env.CURSOR_API_KEY) {
        try {
          const out = await runCursorAgent({
            app: agentApp,
            branch: agentBranch,
            question: agentQuestion,
            cwd,
            useAppContext,
            modelId,
            branchAppContexts: effectiveBranchAppContexts,
            taskMode
          })
          return json(req, res, 200, await finalizeAnalyzePayload(out))
        } catch (e) {
          const brief = e instanceof Error ? e.message : String(e)
          if (brief.includes('Cannot find package') || brief.includes('@cursor/sdk')) {
            return json(
              req,
              res,
              200,
              await finalizeAnalyzePayload(
                {
                  ...mockResponse({
                    app: agentApp,
                    branch: agentBranch,
                    question: agentQuestion,
                    useAppContext,
                    branchAppContexts
                  }),
                  meta: {
                    mode: 'mock',
                    message: '已设置 CURSOR_API_KEY 但未安装 @cursor/sdk，请在该目录执行：npm install @cursor/sdk'
                  }
                }
              )
            )
          }
          const msg = formatCursorAgentFailure(e)
          console.error('[agent-analysis-ui] analyze Agent:', typeof e?.toJSON === 'function' ? e.toJSON() : e)
          return json(
            req,
            res,
            200,
            await finalizeAnalyzePayload(
              {
                analysis: `Agent 调用失败：${msg}`,
                sql: [],
                meta: { mode: 'error' }
              }
            )
          )
        }
      }

      return json(
        req,
        res,
        200,
        await finalizeAnalyzePayload(
          mockResponse({
            app: agentApp,
            branch: agentBranch,
            question: agentQuestion,
            useAppContext,
            branchAppContexts
          })
        )
      )
    } catch (e) {
      return json(req, res, 400, { error: '无效 JSON 请求体' })
    }
  }

  if (url.pathname.startsWith('/api')) {
    return json(req, res, 404, {
      ok: false,
      error:
        'API 路由不存在或未加载当前代码。请在本项目根目录执行 npm run dev（会启动 node --watch server），并确认请求的是 dev/preview 页（5179/4173）且 8787 为最新 API 进程。'
    })
  }
  res.writeHead(404)
  res.end()
})

server.on('error', (error) => {
  if (isClientDisconnectError(error)) return
  if (error?.code === 'EADDRINUSE') {
    console.error(`[agent-analysis-ui] 端口 ${PORT} 已被占用；请关闭旧的 API 进程或执行 npm run dev:server 重新释放端口。`)
  } else {
    console.error('[agent-analysis-ui] API server error:', error)
  }
  process.exit(1)
})

server.on('clientError', (error, socket) => {
  if (!isClientDisconnectError(error)) {
    console.error('[agent-analysis-ui] HTTP client error:', error)
  }
  if (socket?.writable && !socket.destroyed) {
    try {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
    } catch {
      /* ignore closed socket */
    }
  }
})

server.on('connection', (socket) => {
  socket.on('error', (error) => {
    if (!isClientDisconnectError(error)) console.error('[agent-analysis-ui] socket error:', error)
  })
})

function shutdownAgentAnalysisServer(signal) {
  console.log(`[agent-analysis-ui] ${signal} received, shutting down`)
  try {
    networkWatchBridgeAbort?.abort()
  } catch {
    /* ignore */
  }
  if (networkWatchWhistleTimer) clearTimeout(networkWatchWhistleTimer)
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 1500).unref()
}

process.once('SIGINT', () => shutdownAgentAnalysisServer('SIGINT'))
process.once('SIGTERM', () => shutdownAgentAnalysisServer('SIGTERM'))

server.listen(PORT, () => {
  const key = process.env.CURSOR_API_KEY
  const keyOk = Boolean(key && String(key).trim())
  const sdkPkg = path.join(PROJECT_ROOT, 'node_modules', '@cursor', 'sdk', 'package.json')
  const sdkOk = existsSync(sdkPkg)
  const provider = normalizeAgentProvider(process.env.AGENT_PROVIDER)
  const dbCfg = mysqlEnvConfig()
  const dbConn = canMysqlConnect(dbCfg)
  console.log(`[agent-analysis-ui] API http://127.0.0.1:${PORT}`)
  console.log(
    `[agent-analysis-ui] 默认 Agent Provider = ${provider}（可在界面切换；AGENT_PROVIDER 可设 cursor/codex）`
  )
  console.log(
    `[agent-analysis-ui] Codex CLI: ${resolveCodexBin()} · sandbox=${codexSandboxMode()} · approval=${codexApprovalPolicy()} · timeout=${Math.round(codexExecTimeoutMs() / 1000)}s`
  )
  console.log(`[agent-analysis-ui] WORKSPACE_ROOT (freenomwork) = ${WORKSPACE_ROOT}`)
  console.log(`[agent-analysis-ui] OBSIDIAN_KB_DIR (知识库 .md 写入) = ${OBSIDIAN_KB_DIR}`)
  console.log(
    `[agent-analysis-ui] GBrain KB: ${process.env.GBRAIN_KB_ENABLED === '1' || /^true$/i.test(String(process.env.GBRAIN_KB_ENABLED || '')) ? `已启用 · priority=${process.env.GBRAIN_KB_PRIORITY || 'fallback'} · mode=${process.env.GBRAIN_KB_QUERY_MODE || 'think'} · bin=${process.env.GBRAIN_BIN || 'gbrain'}` : '未启用（GBRAIN_KB_ENABLED=1 可开启，仅作为索引层）'}`
  )
  console.log(
    `[agent-analysis-ui] CURSOR_API_KEY: ${keyOk ? `已加载（长度 ${String(key).trim().length}）` : '未读到 — 检查 .env 文件名是否在 agent-analysis-ui 根目录、变量名是否为 CURSOR_API_KEY，并已重启 npm run dev'}`
  )
  console.log(
    `[agent-analysis-ui] @cursor/sdk: ${sdkOk ? '已安装' : '未安装 — 请在 agent-analysis-ui 目录执行 npm install'}`
  )
  console.log(
    `[agent-analysis-ui] MySQL 预览: ${dbConn ? `已配置连接 ${dbCfg.host}:${dbCfg.port}${hasMysqlDatabase(dbCfg) ? ` · 默认库 ${dbCfg.database}` : ' · 库名在界面选择'}（改 .env 后请重启）` : '未配置 — 见 .env.example 中 MYSQL_*'}`
  )
  console.log(
    `[agent-analysis-ui] Agile 上传: 使用 agile-case-upload 脚本 · ${AGILE_CASE_UPLOAD_SCRIPT}`
  )
  const skipCo = String(process.env.AGENT_UI_SKIP_GIT_CHECKOUT || '')
    .trim()
    .toLowerCase()
  console.log(
    `[agent-analysis-ui] 分析/追问前 Git 检出: ${
      skipCo === '1' || skipCo === 'true' || skipCo === 'yes' ? '已关闭（AGENT_UI_SKIP_GIT_CHECKOUT）' : '开启（非 git 目录则跳过）'
    }`
  )
  console.log(`[agent-analysis-ui] 分析问题附件目录 = ${AGENT_UPLOAD_DIR}`)
  console.log(`[agent-analysis-ui] Agile 测试用例上传目录 = ${AGILE_CASE_UPLOAD_DIR}`)
  startNetworkWatchBridge()
  startNetworkWatchWhistleBridge()
})
