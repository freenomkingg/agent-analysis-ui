/**
 * 本地 API：8787
 * GET /api/apps — freenomwork 根目录下的一级子目录名（应用）
 * GET /api/branches?app= — 先节流触发 git fetch origin --prune（更新远程跟踪分支），再聚合：近期 commit 装饰 → origin/* → 本地 heads（默认最多 40 条）
 * GET /api/branch-apps — 按输入分支匹配工作区应用；refresh=1&background=1 时先返回本地结果，再后台同步 origin
 * GET /api/branch-apps/scan?id= — 查询后台分支同步任务状态
 * 分析 / 追问前：在应用目录内 git 检出界面所选分支（可用 AGENT_UI_SKIP_GIT_CHECKOUT 关闭）；失败返回 409
 * GET /api/db/status — MySQL 连接状态（读 .env）
 * GET /api/db/schemas — 可见库列表（只读）
 * GET /api/db/tables?database= — 指定库下的表名（只读）
 * GET /api/db/preview?database=&table=&limit= — 指定库表预览（只读 SELECT … LIMIT）
 * POST /api/db/run-select — 执行单条只读 SELECT / WITH…SELECT（结果上限 500 行）
 * POST /api/knowledge-base/save — 会话 Markdown 写入 OBSIDIAN_KB_DIR：规范化排版、语义文件名、按 reusable_question 去重；重复旧文件归档不删除
 * POST /api/knowledge-base/match — 知识库复用：递归读取可复用笔记；精确「除数字外相同」优先；措辞接近则模糊命中，减少轻微改写重复推理
 * POST /api/knowledge-base/ingest — 知识增量沉淀：输入一段信息，自动分类、预览归属；mode=write 时追加或新建 Obsidian 笔记
 * GET /api/testcase-reports?type=html|md — 列出 Obsidian 测试用例目录下的 HTML 报告或 Markdown 用例，按修改时间倒序
 * POST /api/report-defects/submit — 从测试执行报告直接创建飞书项目缺陷；需求/经办人来自显式映射或报告页补齐
 * POST /api/test-risk/assess — 发布前风险体检：本地风险模式 + 历史线上缺陷样本，输出覆盖缺口与建议
 * POST /api/test-risk/refresh-marketing-defects — 手动刷新营销域 PROD 缺陷样本并导入 knowledge-db
 * POST /api/feishu-docs/generate — 直连 lark-cli docs +create/+update 生成飞书文档，不走通用 Agent 分析链路
 * POST /api/analyze — 可选 attachments[]：{ filename, mimeType, dataBase64 }，落盘至 tmp/agent-uploads 并并入 Agent 问题（PDF 抽取正文；HAR/chls 等抓包见类型说明）
 * GET /api/agile/case-upload-files — 列出本机 agile-case-upload 对接目录中的测试用例文件
 * POST /api/agile/upload-case-file-from-dir — 从本机 agile-case-upload 对接目录选中文件并上传到 Agile
 * POST /api/agile/upload-case-file — 上传本地测试用例文档到 Agile 平台，返回导入后的 caseId，并创建 sit/uat 测试任务
 */
import http from 'node:http'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { existsSync, readFileSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { homedir, tmpdir } from 'node:os'
import {
  canMysqlConnect,
  hasMysqlDatabase,
  mysqlEnvConfig,
  mysqlListSchemas,
  mysqlListTables,
  mysqlPreviewRows,
  mysqlRunSelect,
  mysqlStatus
} from './db.mjs'
import { createKnowledgeBaseService } from './knowledge-base.mjs'
import { routeSqlBlocks } from './sharding-router.mjs'
import {
  TESTCASE_CHAIN_RISK_PATTERNS,
  buildRiskSupplementalCases,
  buildTestcaseGenerationRiskContext,
  enforceCrossSystemOutcome,
  generatedRiskCoverageFailures,
  generationGateRiskPatterns,
  isCrossServiceTestText,
  specializedTestcaseRiskBoost,
  testcaseChainRequiredCases
} from './testcase-risk-gates.mjs'

const execFileAsync = promisify(execFile)

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = path.resolve(__dirname, '..')

const AGENT_UPLOAD_DIR = path.join(PROJECT_ROOT, 'tmp', 'agent-uploads')
const FEISHU_DOC_TMP_DIR = path.join(PROJECT_ROOT, 'tmp', 'feishu-docs')
const TESTCASE_GENERATE_TASK_DIR = path.join(PROJECT_ROOT, 'tmp', 'testcase-generate-tasks')
const TESTCASE_GENERATE_WORK_ROOT = path.join(PROJECT_ROOT, 'tmp', 'testcase-generate-work')
const AGILE_CASE_UPLOAD_DIR = process.env.AGILE_CASE_UPLOAD_DIR || '/Users/wangchengjun/Desktop/beifen/测试用例'
const KNOWLEDGE_DB_DIR = path.resolve(process.env.KNOWLEDGE_DB_DIR || path.join(PROJECT_ROOT, '..', 'knowledge-db'))
const TEST_RISK_DB_PATH = path.resolve(
  process.env.TEST_RISK_DB_PATH || path.join(KNOWLEDGE_DB_DIR, 'test-risk-patterns.sqlite')
)
const TEST_RISK_IMPORT_SCRIPT = path.resolve(
  process.env.TEST_RISK_IMPORT_SCRIPT || path.join(KNOWLEDGE_DB_DIR, 'import_feishu_defects.py')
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
const AGILE_TEST_TASK_TITLES = ['sit', 'uat']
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
  'application/x-pcapng'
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
        `不支持的附件类型：${mimeRaw || '未知'}（支持 PDF、jpeg/png/gif/webp、HAR、Charles .chls、Fiddler .SAZ、pcap/pcapng/cap）`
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

function extractLarkFetchContent(stdout) {
  const text = String(stdout || '').trim()
  if (!text) return ''
  try {
    const jsonText = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
    const data = JSON.parse(jsonText)
    return String(data?.data?.document?.content || '').trim()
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
  const { stdout } = await execFileAsync(
    'lark-cli',
    ['docs', '+fetch', '--api-version', 'v2', '--doc', docUrl, '--doc-format', 'markdown', '--format', 'json'],
    { timeout: 45000, maxBuffer: 6 * 1024 * 1024 }
  )
  let content = extractLarkFetchContent(stdout)
  if (content.length > maxChars) content = `${content.slice(0, maxChars)}\n…（已截断，用例生成仅带入前 ${maxChars} 字以避免模型长时间等待；如关键内容在后文，请在输入框补充摘要或章节。）`
  larkDocContextCache.set(cacheKey, { time: Date.now(), content })
  return content
}

async function buildLarkDocContextFromQuestion(question, options = {}) {
  const urls = extractLarkDocUrls(question)
  if (!urls.length) return ''
  const maxDocChars = Math.max(1000, Number(options.maxDocChars || 50000))
  const maxTotalChars = Math.max(maxDocChars, Number(options.maxTotalChars || maxDocChars * urls.length))
  let totalChars = 0

  const blocks = await Promise.all(urls.map(async (docUrl) => {
    try {
      const content = await fetchLarkDocMarkdown(docUrl, { maxChars: maxDocChars })
      const room = Math.max(0, maxTotalChars - totalChars)
      if (room <= 0) return `### ${docUrl}\n\n（已跳过正文：飞书文档总摘录已达到 ${maxTotalChars} 字上限。）`
      const trimmed = content.length > room ? `${content.slice(0, room)}\n…（总摘录已截断）` : content
      totalChars += trimmed.length
      return `### ${docUrl}\n\n${trimmed || '（读取成功但内容为空）'}`
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return `### ${docUrl}\n\n（lark-cli 读取失败：${msg}）`
    }
  }))

  return blocks.length ? `\n\n【已尝试通过 lark-cli 读取的飞书文档内容】\n${blocks.join('\n\n')}` : ''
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
  ...TESTCASE_CHAIN_RISK_PATTERNS,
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
    risk_boundary: '不能只验证正常建群和最终成功；必须覆盖企微外部服务失败、RPA 页面/控件变化、群名同步和重复匹配、重试终止、人工兜底、全链路 traceId 可观测。',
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
  const chainCases = testcaseChainRequiredCases(pattern.pattern_key)
  if (chainCases) return chainCases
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
    backend_admin_save_consistency: ['编辑 A 后切换 B', '上传组件状态清理', '新建/编辑复用表单清理', '保存后再次回显']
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
      const score = Math.min(1, overlap.score * 0.78 + exactBoost + marketingBoost + specializedTestcaseRiskBoost(pattern.pattern_key, inputText))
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
  const descriptionRaw = compactText(body.description, 8000)
  const description = descriptionRaw || buildReportDefectDescription({
    title,
    source,
    reportName,
    reportUrl,
    testcaseName,
    caseId,
    module,
    codePath,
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
    input.source ? `【来源】${input.source}` : '',
    input.reportName ? `【报告】${input.reportName}` : '',
    input.reportUrl ? `【报告链接】${input.reportUrl}` : '',
    input.testcaseName ? `【测试用例】${input.testcaseName}${input.caseId ? ` / ${input.caseId}` : ''}` : '',
    input.module ? `【模块】${input.module}` : '',
    input.codePath ? `【代码位置】${input.codePath}` : '',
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
  const secondary = [input.title, input.module].filter(Boolean)
  const sources = primary.length ? primary : secondary
  const keywords = []
  for (const source of sources) {
    const normalized = normalizeDefectSearchTitle(source)
    if (!normalized) continue
    keywords.push(...defectTitleKeywordVariants(source))
  }
  return [...new Set(keywords.filter((x) => x.length >= 4))].slice(0, 16)
}

function inferDefectLayer(input) {
  const codePath = String(input.codePath || '').toLowerCase()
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
    input.reportName
  ].filter(Boolean).join('\n').toLowerCase()
  if (/ios|android|harmony|rn|react native|客户端|移动端|app\b|leoao-mobile/.test(text)) return 'mobile'
  if (/frontend|front-end|前端|fe-|fe_|\.vue\b|\.tsx?\b|\.jsx?\b|leboom|cms|h5|web\b|页面|样式|文案/.test(text)) return 'fe'
  if (/backend|后端|服务端|server|java|jsonrpc|rpc|dubbo|mapper|mysql|sql|lefit-operation|operation-biz|controller|service|apiimpl/.test(text)) return 'server'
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
  const symbol = extractCodeSymbolFromText(raw) || path.basename(raw, path.extname(raw))
  if (!symbol || symbol.length < 4) return ''
  try {
    const { stdout } = await execFileAsync(
      'rg',
      ['--files', WORKSPACE_ROOT, '-g', `*${symbol}*`, '-g', '!**/node_modules/**', '-g', '!**/.git/**', '-g', '!**/dist/**', '-g', '!**/build/**'],
      { timeout: 12000, maxBuffer: 2 * 1024 * 1024 }
    )
    const files = stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((file) => /\.(java|kt|ts|tsx|js|jsx|vue|go|py|xml|sql)$/i.test(file))
    return files[0] || ''
  } catch {
    return ''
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
      storyId: normalizeStoryId(rawRule.storyId || rawRule.linkedStory || rawRule.requirement),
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
  if (!autoEvidence) return input
  const evidence = compactText([input.evidence, autoEvidence].filter(Boolean).join('\n'), 5000)
  const description = compactText(
    input.description && input.description.includes(autoEvidence)
      ? input.description
      : [input.description, `\n【自动补齐证据】\n${autoEvidence}`].filter(Boolean).join('\n'),
    8000
  )
  return { ...input, evidence, description }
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
    members.push(...extractMcpUsersFromAny(role?.members || []))
  }
  return members
}

function storyContainsUser(story, userKey) {
  if (!userKey) return false
  return extractMcpUsersFromAny(story).some((user) => user.key === userKey)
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
  if (byLayer.length) return { owner: byLayer[0].key, ownerName: byLayer[0].name, layer, roleMatched: rolePriority[0] }
  const fallback = roleMembersFromStory(story, ['tech_owner', '技术TL', 'PM', '项目PM'])
  if (fallback.length) return { owner: fallback[0].key, ownerName: fallback[0].name, layer, roleMatched: 'fallback' }
  return { owner: '', ownerName: '', layer, roleMatched: '' }
}

function resolveCodePathInWorkspace(codePath) {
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
  const file = resolveCodePathInWorkspace(codePath) || (await findCodeFileInWorkspace(codePath))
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
      roleMatched: rolePriority[0],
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
    if (reporter && !storyContainsUser(story, reporter)) {
      fallbackByName ||= { story, keyword, matchedBy: 'testcase-name' }
      continue
    }
    return { story, keyword, matchedBy: 'testcase-name-and-current-qa' }
  }
  for (const keyword of storyKeywords) {
    const story = await fetchMcpStoryByMqlKeyword(config, tools, keyword, input)
    if (!story) continue
    if (reporter && !storyContainsUser(story, reporter)) {
      fallbackByName ||= { story, keyword, matchedBy: 'testcase-name-mql' }
      continue
    }
    return { story, keyword, matchedBy: 'testcase-name-mql-and-current-qa' }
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

  if (payload?.data !== undefined && payload?.data !== null) {
    return {
      title,
      recordId: String(payload.data),
      caseId: String(caseId)
    }
  }

  await sleep(1500)
  const task = await findAgileTestTaskByTitle(caseId, title)
  if (!task) throw new Error(`创建测试任务后未查询到 recordId：${title}`)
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
        throw new Error(`Agile 上传成功（caseId ${caseId}），但创建 sit/uat 测试任务失败：${msg}`)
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

async function cursorAgentPrompt(prompt, { cwd, modelId, apiKey = process.env.CURSOR_API_KEY } = {}) {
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
    const id = candidates[i]
    const result = await Agent.prompt(prompt, {
      apiKey,
      model: { id },
      local: { cwd }
    })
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

function normalizeAgentProvider(provider) {
  const requested = String(provider || process.env.AGENT_PROVIDER || '').trim().toLowerCase()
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
const knowledgeBase = createKnowledgeBaseService({
  kbDir: OBSIDIAN_KB_DIR,
  archiveDir: OBSIDIAN_KB_ARCHIVE_DIR
})

const OBSIDIAN_TESTCASE_DIR = path.resolve(
  process.env.OBSIDIAN_TESTCASE_DIR || '/Users/wangchengjun/Desktop/obsidian/测试用例'
)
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
const TESTCASE_RISK_RULES_PATH = path.resolve(
  process.env.TESTCASE_RISK_RULES_PATH || path.join(PROJECT_ROOT, 'config', 'testcase-risk-rules.md')
)

const AUTOCASE_SKILL_PATH = (() => {
  if (process.env.AUTOCASE_SKILL_PATH) return path.resolve(process.env.AUTOCASE_SKILL_PATH)
  const preferred = '/Users/wangchengjun/.claude/skills/autocase/SKILL.md'
  if (existsSync(preferred)) return path.resolve(preferred)
  return path.resolve('/Users/wangchengjun/.codex/skills/autocase/SKILL.md')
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
    return '（未读取到 XMind 风格画像；仍需按历史脑图规则生成：需求背景 + 后台/前端/后端/供应链 + 风险与待确认，短标题主干，参数逐行，测试点按 P0/P1/P2 展开。）'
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

async function deleteTestcaseFile(name, type = 'html') {
  const full = resolveTestcaseFile(name, type)
  if (!full || !existsSync(full)) throw new Error(`测试用例 ${normalizeTestcaseFileType(type).toUpperCase()} 文件不存在`)
  await unlink(full)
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
    }
  </style>`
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
      function escapeHtml(text) {
        return String(text || '').replace(/[&<>"']/g, function (ch) {
          return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
        });
      }
      function fieldText(value, fallback) {
        var text = String(value || '').trim();
        return text || fallback || '-';
      }
      function payloadFromButton(button) {
        var card = button.closest('.issue-card, .risk-card, article') || document.body;
        var codeNode = card.querySelector('code');
        var reportName = document.title.replace(/^测试执行报告 · /, '').trim() || document.title || '测试执行报告';
        var riskLevel = button.dataset.defectRiskLevel || button.dataset.defectSeverity || '';
        riskLevel = normalizedRiskLabel(riskLevel);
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
          codePath: button.dataset.defectCodePath || (codeNode ? codeNode.textContent : ''),
          impact: button.dataset.defectImpact || '',
          evidence: button.dataset.defectEvidence || '',
          defectAnalysis: button.dataset.defectAnalysis || '',
          reproduceSteps: button.dataset.defectReproduce || '',
          suggestion: button.dataset.defectSuggestion || '',
          description: button.dataset.defectDescription || ''
        };
      }
      function downgradeNonHighRiskButtons() {
        document.querySelectorAll('[data-defect-title]').forEach(function (button) {
          var risk = normalizedRiskLabel(button.dataset.defectRiskLevel || button.dataset.defectSeverity || '');
          button.dataset.defectRiskLevel = risk;
          var card = button.closest('.issue-card, .risk-card, article') || document.body;
          var badge = card.querySelector('.badge.fail, .badge.risk, .badge');
          if (badge && /高风险|中风险|低风险|风险|中|低/.test(badge.textContent || '')) {
            badge.textContent = risk;
            if (risk !== '高风险') {
              badge.classList.remove('fail');
              badge.classList.add('risk');
            }
          }
          if (canSubmitRisk(risk)) return;
          var actions = button.closest('.issue-card-actions') || button.parentElement;
          if (!actions) return;
          actions.innerHTML = '<span class="defect-inline-status">可能存在的风险：当前证据不足以证明真实缺陷，先保留人工补测；建议补充环境、账号、数据或日志后再提交。</span>';
        });
      }
      function renderStatus(card, className, html) {
        var status = card && card.querySelector ? card.querySelector('.defect-inline-status') : null;
        if (!status && card) {
          status = document.createElement('div');
          card.appendChild(status);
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
      function missingLabel(name) {
        return ({ owner: '经办人', storyId: '关联需求', severity: '严重程度' })[name] || name;
      }
      function renderReview(modal, payload, missingFields) {
        var missing = Array.isArray(missingFields) && missingFields.length
          ? missingFields.map(missingLabel).join('、')
          : '已自动补齐必要字段';
        modal.querySelector('[data-role="review"]').innerHTML =
          '<div class="defect-review-strip">' +
            '<span>缺失项：' + escapeHtml(missing) + '</span>' +
            '<span>风险：' + escapeHtml(fieldText(payload.riskLevel, '未标注')) + '</span>' +
            '<span>严重程度：' + escapeHtml(fieldText(payload.severity, '3')) + '</span>' +
          '</div>' +
          '<div class="defect-review-grid">' +
            '<div class="defect-review-item defect-review-item--wide"><span>标题</span><strong>' + escapeHtml(fieldText(payload.issueTitle || payload.title)) + '</strong></div>' +
            '<div class="defect-review-item"><span>用例</span><strong>' + escapeHtml(fieldText([payload.caseId, payload.testcaseName].filter(Boolean).join(' · '))) + '</strong></div>' +
            '<div class="defect-review-item"><span>模块</span><strong>' + escapeHtml(fieldText(payload.module)) + '</strong></div>' +
            '<div class="defect-review-item"><span>影响范围</span><strong>' + escapeHtml(fieldText(payload.impact)) + '</strong></div>' +
            '<div class="defect-review-item"><span>代码位置</span><strong>' + escapeHtml(fieldText(payload.codePath)) + '</strong></div>' +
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
            '<h3>确认飞书缺陷信息</h3>' +
            '<p>系统会先按测试用例名匹配需求，并按代码归属、提交人或规则推断负责人；只在缺必要字段时需要补齐。</p>' +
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
          severity: modal.querySelector('[name="severity"]').value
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
      document.addEventListener('click', function (event) {
        var button = event.target && event.target.closest ? event.target.closest('[data-defect-title]') : null;
        if (!button) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        var risk = normalizedRiskLabel(button.dataset.defectRiskLevel || button.dataset.defectSeverity || '');
        if (!canSubmitRisk(risk)) {
          var riskCard = button.closest('.issue-card, .risk-card, article') || document.body;
          renderStatus(riskCard, '', '可能存在的风险：当前证据不足以证明真实缺陷，先保留人工补测；建议补充环境、账号、数据或日志后再提交。');
          return;
        }
        var card = button.closest('.issue-card, .risk-card, article') || document.body;
        var payload = payloadFromButton(button);
        button.disabled = true;
        var status = renderStatus(card, '', '正在提交到飞书项目...');
        postDefect(payload).then(function (data) {
          renderStatus(card, 'success', '缺陷已创建：<a href="' + escapeHtml(data.url || '#') + '" target="_blank" rel="noreferrer">' + escapeHtml(data.workItemId || data.title || '打开飞书缺陷') + '</a>');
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
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', downgradeNonHighRiskButtons);
      } else {
        downgradeNonHighRiskButtons();
      }
    })();
  </script>`
}

function injectReportDefectRuntime(content) {
  const raw = String(content || '')
  if (!/\bdata-defect-title\b/.test(raw)) return raw
  const cleaned = raw
    .replace(/<style\b[^>]*data-agent-report-defect-runtime[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*data-agent-report-defect-runtime[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b(?![^>]*data-agent-report-defect-runtime)[^>]*>[\s\S]*?\/api\/report-defects\/submit[\s\S]*?<\/script>/gi, '')
  const css = reportDefectRuntimeCss()
  const script = reportDefectRuntimeScript()
  const withCss = /<\/head>/i.test(cleaned)
    ? cleaned.replace(/<\/head>/i, `${css}\n</head>`)
    : `${css}\n${cleaned}`
  return /<\/body>/i.test(withCss)
    ? withCss.replace(/<\/body>/i, `${script}\n</body>`)
    : `${withCss}\n${script}`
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
    ''
  const pathLine = text.match(/文件路径：(.+)/)?.[1]?.trim() || ''
  const fence = text.match(/#### Markdown 原文\s*```markdown\s*([\s\S]*?)\s*```/i)
  const content = fence?.[1]?.trim() || ''
  return { fileName, path: pathLine, content }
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

function parseCaseAgentResult(testcase, payload, rawText) {
  const source = payload && typeof payload === 'object' ? payload : {}
  const parsedOk = Boolean(payload && typeof payload === 'object')
  const statusRaw = String(source.status || source.result || '').toLowerCase()
  const status =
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
              : 'blocked'
  const issues = Array.isArray(source.issues)
    ? source.issues.map((x, i) => ({
        title: compactOneLine(x?.title || `${testcase.id} 风险 ${i + 1}`, 120),
        riskLevel: normalizeExecutionRiskLevel(x?.riskLevel || x?.severity || status, status),
        impact: compactOneLine(x?.impact || testcase.title, 260),
        evidence: compactOneLine(x?.evidence || x?.reason || '', 600),
        codePath: compactOneLine(x?.codePath || x?.filePath || x?.path || source.codePath || '', 360),
        analysis: compactOneLine(x?.analysis || x?.defectAnalysis || x?.rootCause || source.analysis || source.note || '', 800),
        reproduce: compactOneLine(x?.reproduce || x?.reproduceSteps || testcase.markdown, 600),
        suggestion: compactOneLine(x?.suggestion || x?.fix || '', 600)
      }))
    : []
  return enforceCrossSystemOutcome({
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

function shouldSubmitExecutionIssue(issue, result) {
  const level = normalizeExecutionRiskLevel(issue?.riskLevel, result?.status)
  return level === '高风险'
}

function testcaseCaseExecutionPrompt({ testcase, selected, userQuestion, contextSummary }) {
  return [
    '你是测试执行 Agent。当前任务只允许执行/分析下面这一条测试用例，不要分析其它用例。',
    '',
    `用例文件：${selected.fileName || '未知 Markdown'}`,
    `用例序号：${testcase.order}`,
    `用例 ID：${testcase.id}`,
    `模块路径：${testcase.module}`,
    contextSummary ? `代码分支上下文：\n${contextSummary}` : '',
    '',
    '执行要求：',
    '- 只针对本条用例确认代码、配置、接口契约或可运行命令是否支撑预期。',
    '- 跨服务用例必须同时检查生产端和消费端，核对原始字段/单位、DTO/消息契约、换算/取整、阈值和枚举过滤；只有双端或真实端到端证据才能标记 pass。',
    '- 可运行局部只读检查、构建、lint、单测；不要修改业务代码，不要执行破坏性命令。',
    '- 若依赖账号、外部环境、数据库写权限或真实设备导致不能真实执行，标记 blocked 或 skip，并给出人工补测步骤。',
    '- 风险分级必须区分：确认代码/接口/配置存在问题或断言失败时标为“高风险”；信息不足、账号/环境/外部服务不可用、当前仓库无法闭环验证、只是疑似或可能影响时标为“可能存在的风险”，不要当成真实缺陷。',
    '- 输出必须是 JSON 对象，不要 Markdown 围栏。',
    '',
    '输出 JSON 格式：',
    '{"id":"TC_xxx","title":"...","module":"...","priority":"P0/P1/P2","status":"pass/fail/blocked/skip/risk","method":"验证方式","evidence":"证据摘要","note":"备注或人工补测","issues":[{"title":"问题标题","riskLevel":"高风险/可能存在的风险","impact":"影响范围","evidence":"证据","codePath":"相关代码路径或类名","analysis":"缺陷分析/归因依据","reproduce":"复现或验证步骤","suggestion":"修复建议"}]}',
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

function testcaseBatchExecutionPrompt({ batch, selected, userQuestion, contextSummary }) {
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
    TESTCASE_RISK_RULES_TEXT
      ? `\n### 项目内测试风险规则\n${TESTCASE_RISK_RULES_TEXT}`
      : '',
    '',
    '执行要求：',
    '- 逐条判断每条用例是否被当前仓库代码、配置、接口契约或可运行命令支撑。',
    '- 跨服务用例必须同时检查生产端和消费端，核对原始字段/单位、DTO/消息契约、换算/取整、阈值和枚举过滤；只有双端或真实端到端证据才能标记 pass。',
    '- 可运行局部只读检查、构建、lint、单测；不要修改业务代码，不要执行破坏性命令。',
    '- 若依赖账号、外部环境、数据库写权限或真实设备导致不能真实执行，标记 blocked 或 skip，并给出人工补测步骤。',
    '- 风险分级必须区分：确认代码/接口/配置存在问题或断言失败时标为“高风险”；信息不足、账号/环境/外部服务不可用、当前仓库无法闭环验证、只是疑似或可能影响时标为“可能存在的风险”，不要当成真实缺陷。',
    '- 如果命中项目内测试风险规则，note 或 issues 中必须给出风险提示、可尝试的模拟方式、修复建议；不能只写“需人工验证”。',
    '- 输出必须是 JSON 数组，不要 Markdown 围栏；数组元素顺序需与输入用例顺序保持一致。',
    '',
    '输出 JSON 格式：',
    '[{"id":"TC_xxx","title":"...","module":"...","priority":"P0/P1/P2","status":"pass/fail/blocked/skip/risk","method":"验证方式","evidence":"证据摘要","note":"备注或人工补测","issues":[{"title":"问题标题","riskLevel":"高风险/可能存在的风险","impact":"影响范围","evidence":"证据","codePath":"相关代码路径或类名","analysis":"缺陷分析/归因依据","reproduce":"复现或验证步骤","suggestion":"修复建议"}]}]',
    '',
    '### 本批测试用例 Markdown',
    caseBlocks,
    '',
    '### 用户补充说明',
    userQuestion || '无'
  ].filter(Boolean).join('\n')
}

async function runSingleTestcaseAgent({ provider, app, branch, cwd, useAppContext, modelId, branchAppContexts, testcase, selected, userQuestion, contextSummary }) {
  const prompt = testcaseCaseExecutionPrompt({ testcase, selected, userQuestion, contextSummary })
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
        status: 'blocked',
        method: `${provider === 'codex' ? 'Codex CLI' : 'Cursor Agent'} 单条执行异常`,
        evidence: msg,
        note: '该用例执行进程失败，已保留为阻塞项。'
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

async function runTestcaseBatchAgent({ provider, cwd, modelId, batch, selected, userQuestion, contextSummary }) {
  const prompt = testcaseBatchExecutionPrompt({ batch, selected, userQuestion, contextSummary })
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
    return batch.map((testcase) =>
      parseCaseAgentResult(
        testcase,
        {
          status: 'blocked',
          method: `${provider === 'codex' ? 'Codex CLI' : 'Cursor Agent'} 批量执行异常`,
          evidence: msg,
          note: '该批次执行进程失败，已保留为阻塞项。'
        },
        msg
      )
    )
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
        return `
          <article class="risk-pattern-card">
            <div class="risk-pattern-head">
              <div>
                <span>${escapeHtmlText(Math.round((Number(item.score) || 0) * 100))}% 命中</span>
                <h3>${escapeHtmlText(item.patternName || item.patternKey || '历史风险模式')}</h3>
              </div>
              <span class="badge ${level === 'high' ? 'fail' : 'risk'}">${escapeHtmlText(item.reason || '历史缺陷模式')}</span>
            </div>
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

function buildTestcaseExecutionHtmlReport({ selected, results, reportName, provider, modelId, concurrency, userQuestion, contextSummary, testRisk }) {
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
          <article class="issue-card">
            <div class="issue-card-head">
              <div>
                <h3>${escapeHtmlText(issue.title)}</h3>
                <div class="issue-case">${escapeHtmlText(issue.caseId)} · ${escapeHtmlText(issue.module)}</div>
              </div>
              <span class="badge ${issue.canSubmitDefect ? 'fail' : 'risk'}">${escapeHtmlText(issue.riskLevel || '低风险')}</span>
            </div>
            <div class="issue-meta-grid">
              <div class="issue-meta"><span>影响范围</span><strong>${escapeHtmlText(issue.impact || '-')}</strong></div>
              <div class="issue-meta"><span>代码位置</span><strong>${issue.codePath ? `<code>${escapeHtmlText(issue.codePath)}</code>` : '-'}</strong></div>
            </div>
            ${issue.analysis ? `<p><strong>缺陷分析：</strong>${escapeHtmlText(issue.analysis)}</p>` : ''}
            <div class="evidence-block"><pre>${escapeHtmlText(issue.evidence || '-')}</pre></div>
            ${issue.canSubmitDefect ? `<div class="issue-card-actions">
              <button type="button" class="danger"
                data-defect-title="${escapeHtmlAttr(issue.title)}"
                data-defect-risk-level="${escapeHtmlAttr(issue.riskLevel || '风险')}"
                data-defect-source="${escapeHtmlAttr(selected.fileName || reportName)}"
                data-defect-testcase-name="${escapeHtmlAttr(selected.fileName || reportName)}"
                data-defect-case-id="${escapeHtmlAttr(issue.caseId || '')}"
                data-defect-module="${escapeHtmlAttr(issue.module || '')}"
                data-defect-code-path="${escapeHtmlAttr(issue.codePath || '')}"
                data-defect-impact="${escapeHtmlAttr(issue.impact || '')}"
                data-defect-evidence="${escapeHtmlAttr(issue.evidence || '')}"
                data-defect-analysis="${escapeHtmlAttr(issue.analysis || '')}"
                data-defect-reproduce="${escapeHtmlAttr(issue.reproduce || '')}"
                data-defect-suggestion="${escapeHtmlAttr(issue.suggestion || '')}">提交到飞书缺陷</button>
            </div>` : `<div class="issue-card-actions"><span class="defect-inline-status">可能存在的风险：当前证据不足以证明真实缺陷，先保留人工补测；建议按复现/验证方式补充环境、账号、数据或日志后再提交。</span></div>`}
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
  <title>测试执行报告 · ${escapeHtmlText(selected.fileName || reportName)}</title>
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
    table, th, td, li, code, pre, small {
      white-space: normal;
      overflow-wrap: anywhere;
      word-break: break-word;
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
      min-width: 1080px;
      border-collapse: collapse;
      font-size: 13px;
    }
    th, td {
      padding: 11px 12px;
      border-bottom: 1px solid var(--line);
      border-right: 1px solid var(--line);
      text-align: left;
      vertical-align: top;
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
    <section class="report-hero">
      <div class="hero-copy">
        <p class="hero-kicker">TESTCASE EXECUTION</p>
        <h1>${escapeHtmlText(selected.fileName || reportName)}</h1>
        <div class="hero-meta">
          <span class="chip">逐条用例执行</span>
          <span class="chip">并发 ${concurrency} 个 ${escapeHtmlText(provider === 'codex' ? 'Codex CLI' : 'Cursor Agent')} 进程</span>
          <span class="chip">模型 ${escapeHtmlText(modelId || '默认')}</span>
        </div>
        <p class="hero-summary">Markdown 用例按批次送入 Agent 执行或静态验证，最后汇总为本报告。</p>
      </div>
      <div class="status-board">
        <div class="status-tile"><strong>${results.length}</strong><span>总用例</span></div>
        <div class="status-tile status-tile--pass"><strong>${counts.pass}</strong><span>通过</span></div>
        <div class="status-tile status-tile--risk"><strong>${counts.fail + counts.risk}</strong><span>失败/风险</span></div>
        <div class="status-tile status-tile--blocked"><strong>${counts.blocked + counts.skip}</strong><span>阻塞/未执行</span></div>
      </div>
    </section>
    <section class="metric-grid">
      <div class="metric-card"><strong>${counts.pass}</strong><span>pass</span></div>
      <div class="metric-card"><strong>${counts.fail}</strong><span>fail</span></div>
      <div class="metric-card"><strong>${counts.blocked}</strong><span>blocked</span></div>
      <div class="metric-card"><strong>${counts.skip}</strong><span>skip</span></div>
      <div class="metric-card"><strong>${counts.risk}</strong><span>risk</span></div>
      <div class="metric-card"><strong>${issues.length}</strong><span>问题数</span></div>
    </section>
    <section class="section"><h2>执行命令与策略</h2><div class="timeline">
      <article class="timeline-item"><h3>分批拆分执行</h3><p>从 Markdown 中识别 <code>TC-001</code>、<code>TC_001</code> 或 <code>E2E_001</code> 标题，按批次构建 prompt；最多 ${concurrency} 个 Agent 并发执行。</p><div class="command-block"><pre>provider=${escapeHtmlText(provider)}
model=${escapeHtmlText(modelId || 'default')}
case_count=${results.length}
source=${escapeHtmlText(selected.path || selected.fileName || '')}</pre></div></article>
    </div></section>
    <section class="section"><h2>用例逐条结论</h2><div class="table-wrap"><table><thead><tr><th>用例 ID</th><th>标题</th><th>模块/场景</th><th>结论</th><th>验证方式</th><th>证据</th><th>备注/人工补测</th></tr></thead><tbody>${rows}</tbody></table></div></section>
    <section class="section"><h2>发现的问题</h2><div class="issue-stack">${issueCards}</div></section>
    ${buildRiskSummaryHtml(testRisk)}
    <section class="section"><h2>覆盖边界</h2><div class="callout"><ul class="compact-list"><li>本报告将测试用例按批次输入 Agent 执行，兼顾上下文完整度与总耗时。</li><li>真实外部环境、账号、数据库写权限、支付宝侧数据等仍需人工补测确认。</li><li>用户补充说明：${escapeHtmlText(userQuestion || '无')}</li><li>分支上下文：${escapeHtmlText(contextSummary || '未绑定应用上下文')}</li></ul></div></section>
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
          '<p>系统会先按测试用例名匹配需求，并按代码归属/提交人推负责人；未补齐时在这里确认。</p>' +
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
  const selected = extractSelectedMarkdownFromQuestion(question)
  if (!selected.content) {
    return { analysis: '无法生成测试执行报告：未从请求中解析到 Markdown 原文。', sql: [], meta: { mode: provider, provider } }
  }
  const extractedCases = splitMarkdownTestCases(selected.content)
  if (!extractedCases.length) {
    return { analysis: '无法生成测试执行报告：未识别到 TC-001、TC_001 或 E2E_001 格式的测试用例标题。', sql: [], meta: { mode: provider, provider } }
  }
  const userQuestion = String(question || '').split('### 用户说明')[1]?.trim() || ''
  const contextSummary = buildBranchContextSummary(branchAppContexts)
  let testRisk = null
  try {
    testRisk = await assessTestRisk({ question: userQuestion, testcaseMarkdown: selected.content, app, branchAppContexts })
  } catch (e) {
    testRisk = { summary: { level: 'medium', conclusion: `执行前风险体检失败：${e instanceof Error ? e.message : String(e)}`, canContinue: true }, patterns: [], gaps: [] }
  }
  const annotatedCases = extractedCases.map((testcase) => ({
    ...testcase,
    requiresCrossSystemEvidence: isCrossServiceTestText(`${testcase.title}\n${testcase.module}\n${testcase.markdown}`)
  }))
  const cases = [...annotatedCases, ...buildRiskSupplementalCases(annotatedCases, testRisk, Number(process.env.TESTCASE_EXECUTE_RISK_SUPPLEMENT_LIMIT || 8))]
    .map((testcase, index) => ({ ...testcase, order: index + 1 }))
  const batchSize = Math.min(10, Math.max(1, Number(process.env.TESTCASE_EXECUTE_BATCH_SIZE || 6)))
  const batches = splitIntoChunks(cases, batchSize)
  const concurrency = Math.min(4, Math.max(1, Number(process.env.TESTCASE_EXECUTE_CONCURRENCY || 3)))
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
      contextSummary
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
    testRisk
  }))
  await writeFile(reportPath, html, 'utf8')
  const pass = results.filter((x) => x.status === 'pass').length
  const fail = results.filter((x) => x.status === 'fail').length
  const blocked = results.filter((x) => x.status === 'blocked').length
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
      `摘要：共 ${results.length} 条用例，按 ${batches.length} 个批次执行（每批最多 ${batchSize} 条，并发 ${concurrency} 个进程）；通过 ${pass}，失败 ${fail}，风险 ${risk}，阻塞/未执行 ${blocked + results.filter((x) => x.status === 'skip').length}。`,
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
      batchCount: batches.length,
      batchSize,
      pass,
      fail,
      risk,
      blocked,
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
  res.writeHead(status, {
    ...corsHeaders(req),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data)
  })
  res.end(data)
}

async function proxyNetworkWatch(req, res, targetPath) {
  try {
    const body =
      req.method === 'POST'
        ? await readBody(req).catch(() => ({}))
        : undefined
    const upstream = await fetch(`${NETWORK_WATCH_API_BASE}${targetPath}`, {
      method: req.method,
      headers: { 'Content-Type': 'application/json' },
      body: req.method === 'POST' ? JSON.stringify(body || {}) : undefined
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
const BRANCH_SCAN_REFRESH_BUDGET_MS = Number(process.env.BRANCH_SCAN_REFRESH_BUDGET_MS || 10_000)
const BRANCH_SCAN_FETCH_CONCURRENCY = 10
const BRANCH_SCAN_QUERY_CONCURRENCY = 16
const BRANCH_SCAN_TASK_TTL_MS = Number(process.env.BRANCH_SCAN_TASK_TTL_MS || 10 * 60 * 1000)
const branchScanTasks = new Map()
const testcaseExecuteTasks = new Map()
const testcaseGenerateTasks = new Map()

async function refreshOriginRemoteRefs(repoPath, { force = false } = {}) {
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
      { maxBuffer: 32 * 1024 * 1024, timeout: 120_000 }
    )
  } catch {
    /* 离线、未配置 origin 等：沿用已有远程跟踪引用 */
  }
}

/** 分支匹配重扫：只拉取待匹配分支，避免全量 fetch */
async function refreshOriginBranchRefs(repoPath, branchNames, { force = false, deadline = 0 } = {}) {
  const names = [...new Set(branchNames.map(assertSafeGitBranchName).filter(Boolean))]
  if (!names.length) return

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

  for (const name of names) {
    const remaining = deadline ? deadline - Date.now() : BRANCH_SCAN_FETCH_TIMEOUT_MS
    if (remaining <= 250) break
    const timeout = Math.max(250, Math.min(BRANCH_SCAN_FETCH_TIMEOUT_MS, remaining))
    try {
      await execFileAsync(
        'git',
        ['-C', repoPath, 'fetch', 'origin', `+refs/heads/${name}:refs/remotes/origin/${name}`, '--no-tags'],
        { maxBuffer: 8 * 1024 * 1024, timeout }
      )
    } catch {
      /* 离线、未配置 origin、远端无此分支等：沿用已有远程跟踪引用 */
    }
  }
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

function makeBranchScanId() {
  return `bscan_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
}

function makeTestcaseExecuteTaskId() {
  return `texec_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
}

function makeTestcaseGenerateTaskId() {
  return `tgen_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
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
  return createAgentTask(testcaseExecuteTasks, makeTestcaseExecuteTaskId, cleanupTestcaseExecuteTasks, base)
}

function createTestcaseGenerateTask(base = {}) {
  const task = createAgentTask(testcaseGenerateTasks, makeTestcaseGenerateTaskId, cleanupTestcaseGenerateTasks, base)
  void persistTestcaseGenerateTaskMeta(task)
  return task
}

function updateAgentTask(task, patch = {}) {
  Object.assign(task, patch)
  task.updatedAt = Date.now()
  return task
}

function updateTestcaseExecuteTask(task, patch = {}) {
  return updateAgentTask(task, patch)
}

function updateTestcaseGenerateTask(task, patch = {}) {
  const next = updateAgentTask(task, patch)
  void persistTestcaseGenerateTaskMeta(next)
  return next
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
      modelId: task.modelId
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

async function publishGeneratedTestcaseArtifacts(workDir, payload, { testRisk = null } = {}) {
  const names = await readdir(workDir).catch(() => [])
  const artifacts = names.filter(isGeneratedTestcaseArtifactName)
  const htmlArtifacts = artifacts.filter((name) => /\.html$/i.test(name))
  const markdownArtifacts = artifacts.filter((name) => /\.md$/i.test(name) && !isGeneratedMindmapMarkdownName(name))
  const mindmapArtifacts = artifacts.filter(isGeneratedMindmapMarkdownName)
  if (!htmlArtifacts.length || !markdownArtifacts.length || !mindmapArtifacts.length) {
    throw new Error(`测试用例产物不完整：临时目录 ${workDir} 需要同时生成 testcase_YYYYMMDD_*.html、testcase_YYYYMMDD_*.md 和 testcase_YYYYMMDD_*-脑图版.md`)
  }
  const riskArtifacts = []
  for (const name of [...htmlArtifacts, ...markdownArtifacts]) {
    riskArtifacts.push({
      name,
      type: name.endsWith('.html') ? 'html' : 'markdown',
      text: await readFile(path.join(workDir, name), 'utf8')
    })
  }
  const riskFailures = generatedRiskCoverageFailures(riskArtifacts, testRisk)
  if (riskFailures.length) throw new Error(`测试用例生成期风险门禁未通过：${riskFailures.join('；')}`)
  await mkdir(OBSIDIAN_TESTCASE_DIR, { recursive: true })
  await mkdir(TESTCASE_MINDMAP_DIR, { recursive: true })
  const obsidianArtifacts = [...htmlArtifacts, ...markdownArtifacts]
  for (const name of obsidianArtifacts) {
    await copyFile(path.join(workDir, name), path.join(OBSIDIAN_TESTCASE_DIR, name))
  }
  for (const name of mindmapArtifacts) {
    await copyFile(path.join(workDir, name), path.join(TESTCASE_MINDMAP_DIR, name))
  }
  const generatedFiles = [
    ...obsidianArtifacts.map((name) => path.join(OBSIDIAN_TESTCASE_DIR, name)),
    ...mindmapArtifacts.map((name) => path.join(TESTCASE_MINDMAP_DIR, name))
  ]
  const analysis = [
    String(payload?.analysis || '').split(workDir).join(OBSIDIAN_TESTCASE_DIR),
    '',
    '## 实际发布文件',
    ...generatedFiles.map((file) => `- [${path.basename(file)}](file://${file})`)
  ].join('\n')
  return {
    ...payload,
    analysis,
    meta: {
      ...(payload?.meta && typeof payload.meta === 'object' ? payload.meta : {}),
      message: `测试用例生成完成，HTML/Markdown 已写入 ${OBSIDIAN_TESTCASE_DIR}，脑图版 Markdown 已写入 ${TESTCASE_MINDMAP_DIR}`,
      generatedFiles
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
  const apps = await listWorkspaceApps()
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

async function refreshBranchAppSnapshots(snapshots, branchesToCheck, backendBranch, frontendBranch, deadline) {
  const refreshedMatches = await mapWithConcurrency(
    snapshots,
    BRANCH_SCAN_FETCH_CONCURRENCY,
    async (item) => {
      if (Date.now() >= deadline) return null
      const missingBranches = branchesToCheck.filter((branch) => !item.exists[branch])
      if (!missingBranches.length) {
        return buildBranchAppMatch(item.app, item.dir, item.exists, backendBranch, frontendBranch)
      }
      try {
        await refreshOriginBranchRefs(item.dir, missingBranches, { force: true, deadline })
        const exists = await gitBranchesExistInRepo(item.dir, branchesToCheck)
        return buildBranchAppMatch(item.app, item.dir, exists, backendBranch, frontendBranch)
      } catch {
        return null
      }
    }
  )
  return refreshedMatches.filter(Boolean)
}

function startBackgroundBranchScan({ backendBranch, frontendBranch, branchesToCheck, snapshots, initialMatches }) {
  cleanupBranchScanTasks()
  const id = makeBranchScanId()
  const now = Date.now()
  const task = {
    id,
    status: branchMatchesCoverBranches(initialMatches, branchesToCheck) ? 'complete' : 'running',
    createdAt: now,
    updatedAt: now,
    backendBranch,
    frontendBranch,
    apps: mergeBranchAppMatches(initialMatches),
    total: initialMatches.length,
    error: '',
    finishedAt: branchMatchesCoverBranches(initialMatches, branchesToCheck) ? now : 0
  }
  branchScanTasks.set(id, task)

  if (task.status === 'complete') return task

  const deadline = Date.now() + BRANCH_SCAN_REFRESH_BUDGET_MS
  void (async () => {
    try {
      const refreshedMatches = await refreshBranchAppSnapshots(
        snapshots,
        branchesToCheck,
        backendBranch,
        frontendBranch,
        deadline
      )
      const apps = mergeBranchAppMatches(task.apps, refreshedMatches)
      task.apps = apps
      task.total = apps.length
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

  if (!refreshOrigin) return mergeBranchAppMatches(localMatches)

  if (branchMatchesCoverBranches(localMatches, branchesToCheck)) {
    return mergeBranchAppMatches(localMatches)
  }

  const deadline = Date.now() + BRANCH_SCAN_REFRESH_BUDGET_MS
  const refreshedMatches = await refreshBranchAppSnapshots(
    snapshots,
    branchesToCheck,
    backendBranch,
    frontendBranch,
    deadline
  )

  return mergeBranchAppMatches(localMatches, refreshedMatches)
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
    out.push({ app, backendBranch, frontendBranch })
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
  const results = []
  for (const ctx of list) {
    const dir = resolveAppDir(ctx.app)
    if (!dir) {
      return { ok: false, error: `无法解析应用目录：${ctx.app}` }
    }
    const branches = [...new Set([ctx.backendBranch, ctx.frontendBranch].filter(Boolean))]
    for (const branchName of branches) {
      const co = await checkoutWorkspaceBranch(dir, branchName)
      if (!co.ok) return { ok: false, error: `${ctx.app}: ${co.error}` }
      results.push({ app: ctx.app, branch: branchName, ...co })
    }
  }
  return { ok: true, multi: true, results }
}

function branchForSingleAppContext(ctx) {
  return ctx?.backendBranch || ctx?.frontendBranch || 'master'
}

async function resolveAgentWorkspaceContext({ useAppContext, app, branch, branchAppContexts, crossServiceText = '' }) {
  const crossService = isCrossServiceTestText(crossServiceText)
  if (branchAppContexts.length === 1) {
    const ctx = branchAppContexts[0]
    const cwd = resolveAppDir(ctx.app)
    if (!cwd) return { ok: false, error: `无法解析应用目录：${ctx.app}` }
    const branchName = branchForSingleAppContext(ctx)
    const co = await checkoutWorkspaceBranch(cwd, branchName)
    if (!co.ok) return { ok: false, error: `${ctx.app}: ${co.error}` }
    return {
      ok: true,
      cwd: crossService ? WORKSPACE_ROOT : cwd,
      co: { ...co, app: ctx.app },
      agentApp: ctx.app,
      agentBranch: branchName,
      branchAppContexts: crossService ? [ctx] : []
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
      cwd: crossService ? WORKSPACE_ROOT : cwd,
      co,
      agentApp: app,
      agentBranch: branch,
      branchAppContexts: crossService ? [{ app, backendBranch: branch, frontendBranch: '' }] : []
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
 * - 本地无分支时尝试 fetch origin 再 switch / 从 origin/&lt;branch&gt; 创建。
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

  const switchLocal = () =>
    execFileAsync('git', ['-C', repoPath, 'switch', name], { maxBuffer: 1024 * 1024 })

  try {
    await switchLocal()
    const rev = await headShort()
    return { ok: true, rev, branch: name }
  } catch (e0) {
    const firstMsg = gitProcErrorMessage(e0)
    const refspec = `refs/heads/${name}:refs/heads/${name}`
    try {
      await execFileAsync(
        'git',
        ['-C', repoPath, 'fetch', 'origin', refspec, '--no-tags'],
        { maxBuffer: 32 * 1024 * 1024, timeout: 180_000 }
      )
    } catch (eFetch) {
      try {
        await execFileAsync('git', ['-C', repoPath, 'fetch', 'origin', name, '--no-tags'], {
          maxBuffer: 32 * 1024 * 1024,
          timeout: 180_000
        })
        await execFileAsync('git', ['-C', repoPath, 'switch', '-C', name, `origin/${name}`], {
          maxBuffer: 1024 * 1024
        })
        const rev = await headShort()
        return { ok: true, rev, branch: name, fetched: true }
      } catch (e2) {
        const parts = [firstMsg, gitProcErrorMessage(eFetch), gitProcErrorMessage(e2)].filter(Boolean)
        return {
          ok: false,
          error: `无法检出分支「${name}」。${parts.join(' · ') || '请确认远端存在该分支且本地无未提交冲突。'}`
        }
      }
    }
    try {
      await switchLocal()
      const rev = await headShort()
      return { ok: true, rev, branch: name, fetched: true }
    } catch (e3) {
      return {
        ok: false,
        error: `无法检出分支「${name}」。${gitProcErrorMessage(e3) || firstMsg}`
      }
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
    gitCheckout = { skipped: true, ...(co.reason ? { reason: co.reason } : {}) }
  } else {
    gitCheckout = {
      rev: co.rev,
      branch: co.branch,
      ...(co.fetched ? { fetched: true } : {})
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

const TESTCASE_GENERATE_SYSTEM = `你是资深测试架构师，负责根据需求文档、PRD、技术方案、接口说明、截图或用户补充材料生成结构化测试用例，并把产物写入本机文件系统。

你必须按内部用例生成 skill 执行。该 skill 来自：
${AUTOCASE_SKILL_PATH}

内部 skill 内容如下；若与本 UI 的固定输出位置/固定产物数量冲突，以本系统提示的“固定输出位置”和“固定产物”为准，但用例设计、缺口检测、覆盖维度、自检标准必须遵守 skill：

<autocase-skill>
${AUTOCASE_SKILL_TEXT || '（未能读取 autocase skill 文件；仍需按 autocase 的文档识别、缺口检测、用例设计、输出自检流程执行。）'}
</autocase-skill>

以下是当前本地 XMind 风格画像。若与“只要能导入即可”的宽松写法冲突，以这里的直接导入可读性优先：

<xmind-style-profile>
${XMD_STYLE_PROMPT}
</xmind-style-profile>

脑图版 Markdown 必须遵守以下历史规则；若与 XMind 风格画像摘要冲突，以这份规则为准：

<mindmap-output-rules>
${MINDMAP_OUTPUT_RULES_TEXT || '（未读取到 config/mindmap-output-rules.md；仍需按历史规则生成：需求背景 + 后台/前端/后端/供应链 + 风险与待确认，参数逐行，测试点按 P0/P1/P2 展开。）'}
</mindmap-output-rules>

固定输出位置：
${OBSIDIAN_TESTCASE_DIR}

固定产物：
1. 完整测试用例 HTML：testcase_YYYYMMDD_{需求简称}.html
2. 完整测试用例 Markdown：testcase_YYYYMMDD_{需求简称}.md
3. 脑图版 Markdown：testcase_YYYYMMDD_{需求简称}-脑图版.md

执行要求：
- 若输出目录不存在，先创建该目录。
- 只生成上述 3 个文件，不生成 XML，不生成冒烟单独 HTML，不生成其它临时说明文件。
- 完整测试用例 HTML 和完整测试用例 Markdown 最终发布到 ${OBSIDIAN_TESTCASE_DIR}；脑图版 Markdown 最终发布到 ${TESTCASE_MINDMAP_DIR}。当前运行可能先写入临时目录，文件名必须保持上述格式，发布器会自动分发。
- HTML 必须是单文件、自包含、可离线打开；排版风格参考 /Users/wangchengjun/Desktop/obsidian/测试用例/testcase_20260513.html，可使用页头、概览卡片、筛选工具、模块分区、用例卡片或列表，但用例内容要易读。
- HTML 模板样式必须固定为当前工作台表格模板，不允许每次重新设计版式：顶部信息区 + 指标卡 + 筛选工具条 + 用例明细表格；可以调整颜色变量和内容数量，但禁止改变主结构、表格列顺序和基础交互方式。
- HTML 明细表格严禁展示低信息密度辅助列：用例类型、覆盖层、冒烟/冒烟标记；这些字段只可用于筛选、分区、标签或 Markdown 明细，不要作为表格列，也不要保留空白占位列。
- HTML 明细表格优先展示：用例 ID、标题/描述、模块/场景、优先级、前置条件、测试数据/数据准备/请求参数、操作步骤、预期结果、后置清理、备注。
- HTML 的「操作步骤」列必须显著放宽，建议占表格宽度 30%-36% 或 min-width: 360px；前置条件/测试数据等短列适当压缩；单元格允许正常换行，避免步骤内容被挤成逐字竖排。
- HTML 明细表格容器只能负责横向滚动：\`.table-wrap\` 必须使用 \`overflow-x: auto; overflow-y: visible; max-height: none;\`，禁止设置固定高度、限制高度的 \`max-height\`、\`overflow: auto\` 或 \`overflow-y: auto/scroll\`；纵向阅读必须使用整张网页滚动到底部，不要在表格区域生成独立纵向滚动条。
- HTML 用例明细表头禁止使用 \`position: sticky\`、\`top\` 或悬浮定位；\`th\` 必须是普通表头，避免表头遮挡首行用例内容。
- 完整测试用例 Markdown 用于 Obsidian/归档/人工查看，必须保持与 HTML 同等用例细度和字段完整度。
- 脑图版 Markdown 用于 XMind 直接导入，必须使用层级标题、分点列表和缩进表达；不要把用例主体写成表格。
- 脑图版 Markdown 必须优先写成“脑图友好”结构，而不是纯文档结构：主干节点保持短标题，关键步骤展开成子节点，其余细节压缩到末级节点或尾部章节。
- 这次只允许调整“风格/层级组织”，不允许降低原有测试用例细度：不要减少用例数量，不要合并原本独立的步骤/预期/字段，不要把详细断言压缩成摘要。
- 脑图版 Markdown 是“测试点脑图”，不是正式用例表；必须按历史 \`mindmap-output-rules.md\` 风格生成：顶部精简、参数逐行、测试点展开、复合规则按条件分支拆开。
- 脑图版 Markdown 固定骨架优先为：\`需求背景\`、\`后台\`、\`前端\`、\`后端\`、\`供应链\`、\`风险与待确认\`；\`供应链\` 只有资料明确出现供应、履约、结算、库存、售后费用等内容时才输出，没有明确内容时不要生成空节点。
- \`后台\`、\`前端\`、\`后端\` 下二级是大功能模块，三级是小功能点，小功能点后用一句话写业务规则；四级只放条件分支、明确接口、对应参数、展开后的测试点、必要截图。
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
- 前置条件、测试数据、操作步骤、预期结果必须逐条分点，不要混写成长段。
- 覆盖维度至少检查：主流程、异常流程、边界值/等价类、状态流转、接口契约、数据一致性、回归场景。
- 命中高风险关键词或链路时必须补充专项用例：幂等、并发、异步/回调、上下游联动、批量/导入导出、支付/库存/余额、消息通知、配置开关、定时任务、隐私脱敏、精度/舍入/累计误差、时间单位与时区。
- 用例 ID 在完整文档内连续且稳定；HTML 与 Markdown 的 ID、标题、步骤、预期结果必须一致。
- 文档内容必须包含内部 skill 要求的前端用例、后端用例、冒烟聚合三部分；在本 UI 中将三部分合并写入上述 HTML、完整 Markdown 和脑图版 Markdown 三个文件。
- 若材料有缺口但不阻塞，写入“假设说明”和受影响用例备注；若完全无法识别核心业务流程，则不要强行生成文件，在 analysis 中说明缺口。

响应格式：
完成文件写入后，必须严格只输出一个 JSON 对象，不要 Markdown 围栏，不要其它文字。格式：
{"analysis":"已生成测试用例文件。\\n\\n## 生成文件\\n- [HTML](file://${OBSIDIAN_TESTCASE_DIR}/实际文件名.html)\\n- [Markdown](file://${OBSIDIAN_TESTCASE_DIR}/实际文件名.md)\\n- [脑图版 Markdown](file://${TESTCASE_MINDMAP_DIR}/实际文件名-脑图版.md)\\n\\n补充说明：...","sql":[]}
若无法生成文件，也严格输出 {"analysis":"无法生成：...","sql":[]}。`

function buildTestcaseGenerateSystem(outputDir = OBSIDIAN_TESTCASE_DIR, generationRiskContext = '') {
  const base = TESTCASE_GENERATE_SYSTEM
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
    table, th, td, li, code, pre, small {
      white-space: normal;
      overflow-wrap: anywhere;
      word-break: break-word;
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
      min-width: 1080px;
      border-collapse: collapse;
      font-size: 13px;
    }
    th, td {
      padding: 11px 12px;
      border-bottom: 1px solid var(--line);
      border-right: 1px solid var(--line);
      text-align: left;
      vertical-align: top;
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
- status-board 和 metric-grid 的数字必须来自实际统计；无法精确统计时使用保守估算，并在覆盖边界说明。
- 用例逐条结论优先按原 Markdown 用例 ID 展开；用例很多时可按模块分组，但不得只给模块级汇总。
- 结论列必须使用统一 badge class：badge pass / badge fail / badge blocked / badge skip / badge risk。不要只用纯文字状态。
- 执行命令必须放在 timeline 中，命令输出放在 command-block 或 evidence-block 的 pre 内。
- 发现的问题必须使用 issue-card；有真实失败/高风险/中风险时，每张问题卡必须带「提交到飞书缺陷」按钮，按钮使用 data-defect-title、data-defect-risk-level、data-defect-source、data-defect-testcase-name、data-defect-case-id、data-defect-module、data-defect-code-path、data-defect-impact、data-defect-evidence、data-defect-analysis、data-defect-reproduce、data-defect-suggestion 承载结构化信息，并调用 /api/report-defects/submit；关联需求由测试用例名/报告名优先匹配，负责人由代码归属、需求角色和 git 提交人推断；未命中或缺经办人/关联需求时必须在报告页弹窗补齐，不得跳转 /?tab=defect 或写 localStorage 草稿。
- 没有问题时也要保留空态 issue-card 或 empty-state panel，说明未发现问题和剩余风险，但不要放提交缺陷按钮。
- 报告底部必须保留覆盖边界与人工补测清单，明确哪些用例未真实执行以及原因。
- 人工补测清单必须使用 manual-board、manual-summary、manual-grid、manual-card、manual-card-head、manual-id、manual-meta、manual-body 这组结构，禁止退化成一整段普通 ul/li 长列表；每张卡片展示用例 ID、状态 badge、标题、模块/验证方式、人工补测步骤。`

const TESTCASE_EXECUTE_SYSTEM = `你是资深测试执行工程师，负责读取用户选择的 Markdown 测试用例，结合当前前端/后端代码分支执行验证，并生成 HTML 测试报告。

固定输出位置：
${OBSIDIAN_TESTCASE_DIR}

项目内测试风险规则：
<testcase-risk-rules>
${TESTCASE_RISK_RULES_TEXT || '（未读取到项目内测试风险规则；仍需覆盖外部依赖、异步回调、重试终止、RPA/设备、可观测性等高风险链路。）'}
</testcase-risk-rules>

${TESTCASE_EXECUTE_REPORT_TEMPLATE_GUIDE}

执行要求：
- 必须使用用户问题中提供的“已选择 Markdown 用例”原文作为本次执行范围，不要自行改选其它 md。
- 先理解用例的前置条件、测试数据、操作步骤和预期结果，再结合当前工作目录代码确认可执行入口。
- 尽量运行仓库内已有的自动化检查/测试命令，例如 package.json scripts、单测、lint、构建或局部验证命令；不要运行破坏性命令，不要修改业务代码。
- 如缺少环境、账号、外部服务、设备或数据库写权限导致不能真实执行，需改为静态验证/命令可用性验证，并在报告中明确“未执行原因”和“人工补测步骤”。
- 必须生成 1 个 HTML 测试执行报告，文件名建议：testcase_execute_report_YYYYMMDD_HHmm_{用例简称}.html。
- HTML 必须是单文件、自包含、可离线打开；内容至少包含：执行摘要、所选用例文件、代码分支/应用上下文、执行环境、执行命令与结果、用例逐条结论（通过/失败/阻塞/未执行）、发现的问题、证据、修复建议、后续人工验证项。
- 若发现失败或风险，给出对应代码路径/命令输出/静态证据；若未发现明显问题，也要说明验证覆盖边界。
- 对命中的项目内测试风险规则或发布前风险体检模式，必须在报告中输出：风险识别、可尝试的模拟方式、当前已执行/未执行的检查、修复建议和人工补测步骤。
- HTML 报告必须严格套用上方“固定 HTML 工作台模板要求”，不要自行发明另一套布局或 class。允许替换占位符、追加必要 section、填充真实数据，但不能删除核心 class、CSS 变量、响应式规则、打印规则、状态标签和自检要求。
- 用例逐条结论必须优先用表格展示，列建议为：用例 ID、模块/场景、结论、验证方式、证据、备注/人工补测；表格必须放入 \`.table-wrap\` 横向滚动容器，\`min-width\` 不小于 980px；\`.table-wrap\` 只能横向滚动，必须避免固定高度、限制高度的 \`max-height\`、\`overflow: auto\`、\`overflow-y: auto/scroll\`，纵向阅读交给页面整体滚动。
- “执行命令与结果”必须做成 \`.timeline\` 命令卡片，包含目录、命令、结果、阻塞原因；失败命令要给出下一步处理。
- “发现的问题”必须使用 \`.issue-card\`，包含严重级别、影响范围、证据路径、复现/验证方式、修复建议；有真实失败/高风险/中风险时必须生成报告页内直接提交飞书缺陷的按钮和弹窗脚本，不得跳回 agent-analysis-ui 缺陷页；无问题时也要保留空态说明。
- 报告底部要有“覆盖边界”和“人工补测清单”，避免隐藏未执行范围。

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
    const raw = Number(process.env.TESTCASE_GENERATE_CODEX_TIMEOUT_MS || process.env.CODEX_EXEC_TIMEOUT_MS || 25 * 60 * 1000)
    if (!Number.isFinite(raw) || raw <= 0) return 25 * 60 * 1000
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

async function runCodexExec({ prompt, cwd, modelId, outputSchema, jsonEvents = false, timeoutMs: timeoutMsOverride }) {
  const bin = resolveCodexBin()
  const outDir = await mkdtemp(path.join(tmpdir(), 'agent-analysis-codex-'))
  const outFile = path.join(outDir, 'last-message.txt')
  const args = [
    '--ask-for-approval',
    codexApprovalPolicy(),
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
  ]
  const model = normalizeCodexModelId(modelId)
  if (model) args.push('--model', model)
  if (outputSchema) args.push('--output-schema', outputSchema)
  if (jsonEvents) args.push('--json')
  args.push('-')

  const maxBuffer = codexExecMaxBuffer()
  const timeoutMs = timeoutMsOverride || codexExecTimeoutMs()

  try {
    const result = await new Promise((resolve, reject) => {
      const child = spawn(bin, args, {
        cwd,
        env: {
          ...process.env,
          NO_COLOR: '1'
        },
        stdio: ['pipe', 'pipe', 'pipe']
      })

      let stdout = ''
      let stderr = ''
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        child.kill('SIGTERM')
        reject(new Error(`Codex CLI 执行超时（${Math.round(timeoutMs / 1000)}s）`))
      }, timeoutMs)

      const append = (chunk, target) => {
        const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
        if (target === 'stdout') stdout += text
        else stderr += text
        if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > maxBuffer) {
          if (settled) return
          settled = true
          clearTimeout(timer)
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
        reject(err)
      })
      child.on('close', (code, signal) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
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
        model: model || undefined
      }
    }
  } finally {
    await rm(outDir, { recursive: true, force: true }).catch(() => {})
  }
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

async function runCursorAgent({ app, branch, question, cwd, useAppContext, modelId, branchAppContexts, taskMode, systemOverride }) {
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

  const { result, modelMeta } = await cursorAgentPrompt(fullPrompt, { cwd, modelId, apiKey })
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

async function runCodexAgent({ app, branch, question, cwd, useAppContext, modelId, branchAppContexts, taskMode, systemOverride }) {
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
  const result = await runCodexExec({ prompt: fullPrompt, cwd, modelId, timeoutMs: codexExecTimeoutMsForTask(taskMode) })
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
      const content = type === 'html' ? injectReportDefectRuntime(rawContent) : rawContent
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
          payload: {
            owner: merged.owner,
            storyId: merged.storyId,
            severity: merged.severity
          },
          rulesPath: REPORT_DEFECT_RULES_PATH,
          message: matchedRule
            ? `已命中规则「${matchedRule.name}」，但仍缺少：${missingFields.join('、')}`
            : `自动补齐后仍缺少：${missingFields.join('、')}`
        })
      }
      if (body.dryRun === true || String(body.dryRun || '').toLowerCase() === 'true') {
        return json(req, res, 200, {
          ok: true,
          dryRun: true,
          matchedRule,
          autoFill: merged.autoFill || null,
          payload: {
            title: merged.title,
            owner: merged.owner,
            storyId: merged.storyId,
            severity: merged.severity,
            codePath: merged.codePath,
            evidence: merged.evidence,
            description: merged.description
          }
        })
      }
      const created = await createReportFeishuDefect(merged, matchedRule)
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

  if (req.method === 'GET' && url.pathname === '/api/db/status') {
    const cfg = mysqlEnvConfig()
    const status = await mysqlStatus(cfg)
    return json(req, res, 200, {
      ...status,
      env: {
        host: cfg.host || '',
        port: cfg.port,
        user: cfg.user || '',
        database: cfg.database || ''
      }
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
      const tables = await mysqlListTables(mysqlEnvConfig(), database)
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
        mysqlEnvConfig(),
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
      const data = await mysqlRunSelect(mysqlEnvConfig(), database, sql)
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
    const background =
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
      if (refreshOrigin && background) {
        const { branchesToCheck, snapshots, matches } = await getLocalBranchAppSnapshots(
          branchBackend,
          branchFrontend
        )
        const initialMatches = mergeBranchAppMatches(directMatches, matches)
        const task = startBackgroundBranchScan({
          backendBranch: branchBackend,
          frontendBranch: branchFrontend,
          branchesToCheck,
          snapshots,
          initialMatches
        })
        return json(req, res, 200, {
          apps: initialMatches,
          total: initialMatches.length,
          scanId: task.id,
          scanStatus: task.status,
          refreshing: task.status === 'running',
          message
        })
      }
      const matches = await matchBranchAppsAcrossWorkspace(branchBackend, branchFrontend, {
        refreshOrigin
      })
      const apps = mergeBranchAppMatches(directMatches, matches)
      return json(req, res, 200, { apps, total: apps.length, message })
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
      error: task.error || '',
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      finishedAt: task.finishedAt || 0
    })
  }

  if (req.method === 'GET' && url.pathname === '/api/testcase-execute/status') {
    cleanupTestcaseExecuteTasks()
    const id = String(url.searchParams.get('id') || '').trim()
    const task = id ? testcaseExecuteTasks.get(id) : null
    if (!task) return json(req, res, 404, { error: '测试执行任务不存在或已过期' })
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
      result: task.result
    })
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
      result: task.result
    })
  }

  if (req.method === 'GET' && url.pathname === '/api/network-watch/health') {
    return proxyNetworkWatch(req, res, '/api/health')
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

  if (req.method === 'POST' && url.pathname === '/api/network-watch/browser/launch') {
    return proxyNetworkWatch(req, res, '/api/browser/launch')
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
      const out = await knowledgeBase.ingestKnowledge({
        content,
        mode,
        source: String(body.source || 'manual').trim() || 'manual',
        app
      })
      return json(req, res, 200, out)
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

  if (req.url === '/api/testcase-execute/start' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      const useAppContext = body.useAppContext !== false
      const app = String(body.app || '').trim()
      const branch = String(body.branch || 'main').trim()
      const provider = normalizeAgentProvider(body.provider)
      const modelId = provider === 'codex' ? normalizeCodexModelId(body.modelId) : resolveCursorRequestedModelId(body.modelId)
      const branchAppContexts = normalizeBranchAppContexts(body.branchAppContexts)
      const userQuestion = String(body.question || '').trim()
      if (useAppContext && !branchAppContexts.length && !assertSafeAppName(app)) {
        return json(req, res, 400, { error: 'invalid app' })
      }
      if (!userQuestion) return json(req, res, 400, { error: 'question 不能为空' })

      const ws = await resolveAgentWorkspaceContext({ useAppContext, app, branch, branchAppContexts, crossServiceText: userQuestion })
      if (!ws.ok) return json(req, res, 409, { error: ws.error })
      const { cwd, co, agentApp, agentBranch } = ws
      const effectiveBranchAppContexts = ws.branchAppContexts
      const task = createTestcaseExecuteTask({
        stage: 'queued',
        message: '任务已创建，等待执行…',
        provider,
        modelId
      })

      void (async () => {
        try {
          updateTestcaseExecuteTask(task, {
            stage: 'preparing',
            message: '正在准备仓库上下文与测试用例…'
          })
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
        }
      })()

      return json(req, res, 200, {
        id: task.id,
        status: task.status,
        stage: task.stage,
        message: task.message,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt
      })
    } catch {
      return json(req, res, 400, { error: '无效 JSON 请求体' })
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
      if (useAppContext && !branchAppContexts.length && !assertSafeAppName(app)) {
        return json(req, res, 400, { error: 'invalid app' })
      }
      if (!userQuestion && !attachments.length) return json(req, res, 400, { error: 'question 不能为空' })

      let agentQuestion
      try {
        agentQuestion = await buildAnalyzeQuestionWithAttachments(userQuestion, attachments)
        agentQuestion = `${agentQuestion}${await buildLarkDocContextFromQuestion(agentQuestion, {
          maxDocChars: 18000,
          maxTotalChars: 60000
        })}`.trim()
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        return json(req, res, 400, { error: msg })
      }

      let generationTestRisk = null
      try {
        generationTestRisk = await assessTestRisk({ question: agentQuestion, app, branchAppContexts })
      } catch (e) {
        console.warn('[agent-analysis-ui] testcase generation preflight risk:', e instanceof Error ? e.message : String(e))
      }
      const generationRiskContext = buildTestcaseGenerationRiskContext(generationTestRisk)
      const ws = await resolveAgentWorkspaceContext({ useAppContext, app, branch, branchAppContexts, crossServiceText: agentQuestion })
      if (!ws.ok) return json(req, res, 409, { error: ws.error })
      const { cwd, co, agentApp, agentBranch } = ws
      const effectiveBranchAppContexts = ws.branchAppContexts
      await mkdir(TESTCASE_GENERATE_WORK_ROOT, { recursive: true })
      const testcaseWorkDir = await mkdtemp(path.join(TESTCASE_GENERATE_WORK_ROOT, `${makeTestcaseGenerateTaskId()}-`))
      const testcaseGenerateSystem = buildTestcaseGenerateSystem(testcaseWorkDir, generationRiskContext)
      const task = createTestcaseGenerateTask({
        stage: 'queued',
        message: '任务已创建，等待生成测试用例…',
        provider,
        modelId,
        workDir: testcaseWorkDir
      })

      void (async () => {
        try {
          updateTestcaseGenerateTask(task, {
            stage: 'running',
            message: '正在调用完整 autocase 生成链路，生成 HTML 和 Markdown…'
          })
          const rawOut =
            provider === 'codex'
              ? await runCodexAgent({
                  app: agentApp,
                  branch: agentBranch,
                  question: agentQuestion,
                  cwd,
                  useAppContext,
                  modelId,
                  branchAppContexts: effectiveBranchAppContexts,
                  taskMode: 'testcase-generate',
                  systemOverride: testcaseGenerateSystem
                })
              : await runCursorAgent({
                  app: agentApp,
                  branch: agentBranch,
                  question: agentQuestion,
                  cwd,
                  useAppContext,
                  modelId,
                  branchAppContexts: effectiveBranchAppContexts,
                  taskMode: 'testcase-generate',
                  systemOverride: testcaseGenerateSystem
                })
          updateTestcaseGenerateTask(task, {
            stage: 'publishing',
            message: '正在复制生成文件到测试用例目录…'
          })
          const out = await publishGeneratedTestcaseArtifacts(testcaseWorkDir, rawOut, { testRisk: generationTestRisk })
          updateTestcaseGenerateTask(task, {
            status: 'complete',
            stage: 'complete',
            finishedAt: Date.now(),
            message: out.meta?.message || '测试用例生成完成',
            result: attachGitCheckoutMeta(out, co)
          })
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          console.error('[agent-analysis-ui] testcase generate task:', e)
          updateTestcaseGenerateTask(task, {
            status: 'error',
            stage: 'error',
            finishedAt: Date.now(),
            error: msg,
            message: msg
          })
        }
      })()

      return json(req, res, 200, {
        id: task.id,
        status: task.status,
        stage: task.stage,
        message: task.message,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt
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
          agentQuestion = `${agentQuestion}${await buildLarkDocContextFromQuestion(agentQuestion)}`.trim()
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
})
