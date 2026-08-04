import path from 'node:path'
import { readFile, rename, writeFile } from 'node:fs/promises'

export const TESTCASE_SOURCE_FILENAME = 'testcase-source.json'
export const TESTCASE_SOURCE_SCHEMA_VERSION = 1

const MINDMAP_SECTION_ORDER = ['需求背景', '后台', '用户端', '前端', '后端', '供应链', '风险与待确认']
const FORBIDDEN_MINDMAP_FIELDS = [
  '模块/场景', '优先级', '用例类型', '冒烟标记', '覆盖层', '前置条件', '测试数据',
  '操作步骤', '预期结果', '后置清理', '备注'
]

function text(value) {
  return String(value ?? '').trim()
}

function list(value) {
  return Array.isArray(value) ? value.map(text).filter(Boolean) : []
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/\n/g, '&#10;')
}

function sanitizeSlug(value) {
  return text(value)
    .replace(/[\\/:*?"<>|#%{}[\]`]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || '测试用例'
}

function normalizeDate(value) {
  const compact = text(value).replace(/[^\d]/g, '')
  if (/^20\d{6}$/.test(compact)) return compact
  const now = new Date()
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
}

function displayDate(value) {
  const compact = normalizeDate(value)
  return `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`
}

function normalizeTreeNode(value, location, errors) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${location} 必须是对象`)
    return null
  }
  const nodeText = text(value.text)
  if (!nodeText) errors.push(`${location}.text 不能为空`)
  const children = Array.isArray(value.children)
    ? value.children.map((child, index) => normalizeTreeNode(child, `${location}.children[${index}]`, errors)).filter(Boolean)
    : []
  const caseIds = list(value.caseIds).map((id) => id.toUpperCase())
  return { text: nodeText, caseIds, children }
}

function walkTree(nodes, visit, depth = 0) {
  for (const node of nodes) {
    visit(node, depth)
    walkTree(node.children || [], visit, depth + 1)
  }
}

function normalizeSource(raw) {
  const errors = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('testcase-source.json 顶层必须是 JSON 对象')
  }
  if (Number(raw.schemaVersion) !== TESTCASE_SOURCE_SCHEMA_VERSION) {
    errors.push(`schemaVersion 必须为 ${TESTCASE_SOURCE_SCHEMA_VERSION}`)
  }

  const meta = {
    title: text(raw.meta?.title),
    version: text(raw.meta?.version) || 'v1.0',
    generationDate: displayDate(raw.meta?.generationDate),
    summary: text(raw.meta?.summary),
    modules: list(raw.meta?.modules),
    assumptions: list(raw.meta?.assumptions),
    supplements: list(raw.meta?.supplements),
    sources: (Array.isArray(raw.meta?.sources) ? raw.meta.sources : []).map((source) => {
      if (typeof source === 'string') return { type: '资料', url: source }
      return { type: text(source?.type) || '资料', url: text(source?.url) || '<待补充>' }
    }).filter((source) => source.url),
  }
  if (!meta.title) errors.push('meta.title 不能为空')
  if (!meta.summary) errors.push('meta.summary 不能为空')

  const coverage = list(raw.coverage)
  if (coverage.length < 8) errors.push('coverage 必须逐项覆盖主流程、异常、边界、状态、接口、数据一致性、回归和用户端恢复路径')
  const flow = {
    entry: text(raw.flow?.entry),
    clientAction: text(raw.flow?.clientAction),
    decision: text(raw.flow?.decision),
    successLabel: text(raw.flow?.successLabel) || '是',
    successAction: text(raw.flow?.successAction),
    failureLabel: text(raw.flow?.failureLabel) || '否',
    failureAction: text(raw.flow?.failureAction),
    dataChange: text(raw.flow?.dataChange),
    outcome: text(raw.flow?.outcome),
    failureOutcome: text(raw.flow?.failureOutcome) || '记录失败并重试/排查',
    notes: list(raw.flow?.notes)
  }
  for (const key of ['entry', 'clientAction', 'decision', 'successAction', 'failureAction', 'dataChange', 'outcome']) {
    if (!flow[key]) errors.push(`flow.${key} 不能为空`)
  }
  if (!flow.notes.length) errors.push('flow.notes 至少需要 1 条完整阶段说明或代码锚点')

  const sql = Array.isArray(raw.sql) ? raw.sql.map((item, index) => ({
    title: text(item?.title) || `核验查询 ${index + 1}`,
    description: text(item?.description),
    statement: text(item?.statement),
    tone: text(item?.tone) || ['blue', 'green', 'sand', 'rose', 'purple'][index % 5]
  })) : []
  if (!sql.length) errors.push('sql 至少需要 1 条只读 SQL/SQ 核验')
  sql.forEach((item, index) => {
    if (!item.statement) errors.push(`sql[${index}].statement 不能为空`)
    if (/\b(?:INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|TRUNCATE|CREATE)\b/i.test(item.statement)) {
      errors.push(`sql[${index}].statement 只能包含只读 SQL/SQ`)
    }
  })

  const requests = Array.isArray(raw.requests) ? raw.requests.map((item, index) => ({
    title: text(item?.title) || `关键接口 ${index + 1}`,
    method: text(item?.method).toUpperCase() || 'POST',
    endpoint: text(item?.endpoint) || '{{gateway}}/{{path}}',
    curl: text(item?.curl),
    assertions: list(item?.assertions)
  })) : []

  const cases = Array.isArray(raw.cases) ? raw.cases.map((item, index) => ({
    id: text(item?.id).toUpperCase(),
    title: text(item?.title),
    module: text(item?.module),
    scenario: text(item?.scenario),
    priority: text(item?.priority).toUpperCase(),
    type: text(item?.type),
    smoke: item?.smoke === true,
    layer: text(item?.layer).toLowerCase(),
    preconditions: list(item?.preconditions),
    testData: list(item?.testData),
    steps: list(item?.steps),
    expected: list(item?.expected),
    cleanup: list(item?.cleanup),
    notes: list(item?.notes)
  })) : []
  if (!cases.length) errors.push('cases 至少需要 1 条正式用例')
  const ids = new Set()
  cases.forEach((item, index) => {
    const base = `cases[${index}]`
    if (!/^(?:TC|E2E)_[A-Z0-9]*_?\d+$/i.test(item.id)) errors.push(`${base}.id 必须是 TC_... 或 E2E_... 格式`)
    if (ids.has(item.id)) errors.push(`${base}.id ${item.id} 重复`)
    ids.add(item.id)
    for (const key of ['title', 'module', 'scenario', 'priority', 'type', 'layer']) {
      if (!item[key]) errors.push(`${base}.${key} 不能为空`)
    }
    if (!/^P[0-3]$/.test(item.priority)) errors.push(`${base}.priority 必须是 P0/P1/P2/P3`)
    for (const key of ['preconditions', 'testData', 'steps', 'expected', 'cleanup', 'notes']) {
      if (!item[key].length) errors.push(`${base}.${key} 至少需要 1 项`)
    }
    if (item.steps.length !== item.expected.length) {
      errors.push(`${base} 操作步骤与预期结果必须逐条对应，当前 ${item.steps.length}/${item.expected.length}`)
    }
    if (item.smoke && item.priority !== 'P0') errors.push(`${base} 冒烟用例必须是 P0`)
  })
  const smokeCount = cases.filter((item) => item.smoke).length
  const smokeLimit = cases.length ? Math.max(1, Math.ceil(cases.length * 0.2)) : 0
  if (smokeCount > smokeLimit) errors.push(`冒烟用例 ${smokeCount}/${cases.length} 超过 20% 上限 ${smokeLimit}`)
  const interfaceEvidence = JSON.stringify({ flow, sql, cases }).match(
    /\b(?:GET|POST|PUT|PATCH|DELETE)\s+(?:https?:\/\/|\{\{gateway\}\}|\/)|\b[A-Z][A-Za-z0-9_]*(?:Api|Rpc|RPC|Jsonrpc|JsonRpc|Controller)#[A-Za-z_][A-Za-z0-9_]*\b/
  )
  if (interfaceEvidence && !requests.length) errors.push('材料包含明确接口锚点，requests 至少需要 1 个 Apifox cURL 请求卡')
  requests.forEach((request, index) => {
    if (!request.curl) errors.push(`requests[${index}].curl 不能为空`)
    if (request.curl && !/^curl\s+/i.test(request.curl)) errors.push(`requests[${index}].curl 必须是完整 cURL`)
    if (request.assertions.length < 2) errors.push(`requests[${index}].assertions 至少需要 2 条`)
  })

  const sections = Array.isArray(raw.mindmap?.sections)
    ? raw.mindmap.sections.map((section, index) => normalizeTreeNode(section, `mindmap.sections[${index}]`, errors)).filter(Boolean)
    : []
  if (!sections.length) errors.push('mindmap.sections 不能为空')
  const names = sections.map((section) => section.text)
  if (names[0] !== '需求背景') errors.push('脑图版第一主干必须是“需求背景”')
  if (names.at(-1) !== '风险与待确认') errors.push('脑图版最后主干必须是“风险与待确认”')
  let previousOrder = -1
  for (const name of names) {
    const order = MINDMAP_SECTION_ORDER.indexOf(name)
    if (order === -1) errors.push(`脑图版主干“${name}”不在固定骨架中`)
    else if (order <= previousOrder) errors.push('脑图版主干顺序必须保持：需求背景、后台、用户端、前端、后端、供应链、风险与待确认')
    previousOrder = Math.max(previousOrder, order)
  }
  const representedCases = new Set()
  const casesById = new Map(cases.map((item) => [item.id, item]))
  walkTree(sections, (node, depth) => {
    if (/\b(?:FE|BE|E2E|TC)_[A-Z0-9_]*\d+\b/i.test(node.text)) errors.push(`脑图节点不能展示用例编号：${node.text}`)
    for (const field of FORBIDDEN_MINDMAP_FIELDS) {
      if (node.text === field || node.text.startsWith(`${field}：`) || node.text.startsWith(`${field}:`)) {
        errors.push(`脑图节点不能展示正式字段“${field}”`)
      }
    }
    for (const caseId of node.caseIds) {
      if (!ids.has(caseId)) errors.push(`脑图节点引用了不存在的用例 ${caseId}`)
      if (node.children.length) errors.push(`脑图用例关联只能挂在叶子测试点：${node.text}`)
      if (depth < 4) errors.push(`脑图用例关联层级过浅，必须位于“大模块 -> 小功能点 -> 测试点/条件 -> P0/P1/P2 叶子”：${node.text}`)
      const priority = node.text.match(/^(P[0-2])[：:]/)?.[1]
      if (!priority) errors.push(`承载用例关联的脑图叶子必须以 P0/P1/P2 开头：${node.text}`)
      const formalPriority = casesById.get(caseId)?.priority
      const expectedMindmapPriority = formalPriority === 'P3' ? 'P2' : formalPriority
      if (priority && expectedMindmapPriority !== priority) {
        errors.push(`脑图叶子 ${node.text} 与正式用例 ${caseId} 的优先级不一致`)
      }
      representedCases.add(caseId)
    }
    const sourceLine = node.text.match(/^(PRD|技术文档|Figma)：(.+)$/)
    if (sourceLine && sourceLine[2] !== '<待补充>' && !/^https?:\/\/\S+$/.test(sourceLine[2])) {
      errors.push(`脑图资料来源只能写裸链接或 <待补充>：${node.text}`)
    }
  })
  const backgroundText = []
  walkTree(sections[0] ? [sections[0]] : [], (node) => backgroundText.push(node.text))
  if (!backgroundText.some((item) => /^PRD：(?:https?:\/\/\S+|<待补充>)$/.test(item))) errors.push('脑图需求背景必须包含 PRD：裸链接或 <待补充>')
  if (!backgroundText.some((item) => /^技术文档：(?:https?:\/\/\S+|<待补充>)$/.test(item))) errors.push('脑图需求背景必须包含 技术文档：裸链接或 <待补充>')
  if (!backgroundText.some((item) => /^需求简述：\S+/.test(item))) errors.push('脑图需求背景必须包含一句话需求简述')
  const missingMindmapCases = cases.map((item) => item.id).filter((id) => !representedCases.has(id))
  if (missingMindmapCases.length) {
    errors.push(`脑图层级未覆盖 ${missingMindmapCases.length} 条正式用例：${missingMindmapCases.slice(0, 8).join('、')}`)
  }

  if (errors.length) {
    const error = new Error(`结构化测试用例源校验失败：${errors.join('；')}`)
    error.code = 'TESTCASE_SOURCE_INVALID'
    throw error
  }
  return { schemaVersion: TESTCASE_SOURCE_SCHEMA_VERSION, meta, coverage, flow, sql, requests, cases, mindmap: { sections } }
}

export function parseAndValidateTestcaseSource(jsonText) {
  let raw
  try {
    raw = JSON.parse(String(jsonText || ''))
  } catch (error) {
    const wrapped = new Error(`testcase-source.json 不是有效 JSON：${error instanceof Error ? error.message : String(error)}`)
    wrapped.code = 'TESTCASE_SOURCE_INVALID'
    throw wrapped
  }
  return normalizeSource(raw)
}

function htmlList(items, ordered = false) {
  const tag = ordered ? 'ol' : 'ul'
  return `<${tag}>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</${tag}>`
}

function mdList(items) {
  return items.map((item) => `  - ${item}`).join('\n')
}

function renderMindmapNodes(nodes, depth = 0) {
  const indent = '  '.repeat(depth)
  const lines = []
  for (const node of nodes) {
    lines.push(`${indent}- ${node.text}`)
    lines.push(...renderMindmapNodes(node.children || [], depth + 1))
  }
  return lines
}

export function renderTestcaseMindmapMarkdown(source) {
  return [
    `# 中心主题：${source.meta.title}`,
    '',
    ...renderMindmapNodes(source.mindmap.sections),
    ''
  ].join('\n')
}

export function renderTestcaseMarkdown(source) {
  const moduleGroups = new Map()
  for (const item of source.cases) {
    if (!moduleGroups.has(item.module)) moduleGroups.set(item.module, [])
    moduleGroups.get(item.module).push(item)
  }
  const flow = source.flow
  const lines = [
    `# 测试用例：${source.meta.title} ${source.meta.version}`,
    '',
    '## 文档信息',
    `- 需求名称/版本：${source.meta.title} ${source.meta.version}`,
    `- 生成日期：${source.meta.generationDate}`,
    '- 涉及模块：',
    ...(source.meta.modules.length ? source.meta.modules.map((item) => `  - ${item}`) : ['  - <待补充>']),
    '- 资料来源：',
    ...(source.meta.sources.length ? source.meta.sources.map((item) => `  - ${item.type}：${item.url}`) : ['  - PRD：<待补充>', '  - 技术文档：<待补充>']),
    '- 假设说明：',
    ...(source.meta.assumptions.length ? source.meta.assumptions.map((item) => `  - ${item}`) : ['  - 无']),
    '',
    '## 覆盖维度自检',
    ...(source.coverage.length ? source.coverage.map((item) => `- ${item}`) : ['- 主流程、异常流程、边界值、状态流转、接口契约、数据一致性、回归场景均已覆盖']),
    '',
    '## 流程梳理',
    '',
    '```mermaid',
    'flowchart TD',
    `  A[${flow.entry}] --> B[${flow.clientAction}]`,
    `  B --> C{${flow.decision}}`,
    `  C -- ${flow.successLabel} --> D[${flow.successAction}]`,
    `  C -- ${flow.failureLabel} --> E[${flow.failureAction}]`,
    `  D --> F[${flow.dataChange}]`,
    `  F --> G[${flow.outcome}]`,
    `  E --> H[${flow.failureOutcome}]`,
    '```',
    '',
    ...flow.notes.map((item) => `- ${item}`),
    '',
    '## SQL/SQ 核验',
    '',
    '### SQL/SQ 排查路径',
    ...source.sql.map((item) => `- ${item.title}${item.description ? `：${item.description}` : ''}`),
    ''
  ]
  for (const item of source.sql) {
    lines.push(`### ${item.title}`, '', '```sql', item.statement, '```', '')
  }
  if (source.requests.length) {
    lines.push('### 关键接口请求', '')
    for (const request of source.requests) {
      lines.push(`#### ${request.title}`, `- Method：${request.method}`, `- Endpoint：${request.endpoint}`, '- 关键断言：', ...request.assertions.map((item) => `  - ${item}`), '', '```bash', request.curl || buildFallbackCurl(request), '```', '')
    }
  }
  lines.push('## 冒烟聚合', '', ...source.cases.filter((item) => item.smoke).map((item) => `- ${item.id} ${item.title}`), '')
  for (const [moduleName, cases] of moduleGroups) {
    lines.push(`## 模块：${moduleName}`, '')
    for (const item of cases) {
      lines.push(
        `### ${item.id} ${item.title}`,
        `- 模块/场景：${item.module}/${item.scenario}`,
        `- 优先级：${item.priority}`,
        `- 用例类型：${item.type}`,
        `- 冒烟标记：${item.smoke ? '是' : '否'}`,
        `- 覆盖层：${item.layer}`,
        '- 前置条件:', mdList(item.preconditions),
        '- 测试数据:', mdList(item.testData),
        '- 操作步骤:', mdList(item.steps),
        '- 预期结果:', mdList(item.expected),
        '- 后置清理:', mdList(item.cleanup),
        '- 备注:', mdList(item.notes),
        ''
      )
    }
  }
  if (source.meta.supplements.length) lines.push('## 执行前补充项', '', ...source.meta.supplements.map((item) => `- ${item}`), '')
  return lines.join('\n')
}

function buildFallbackCurl(request) {
  const payload = request.method === 'GET' ? '' : ` \\\n+  --header 'Content-Type: application/json' \\\n+  --header 'Authorization: Bearer {{token}}' \\\n+  --data-raw '{"uid":"{{uid}}","bizKey":"{{bizKey}}","traceId":"{{traceId}}"}'`
  return `curl --location --request ${request.method} '${request.endpoint}'${payload}`
}

function flowSvg(flow) {
  const nodes = [flow.entry, flow.clientAction, flow.decision, flow.successAction, flow.failureAction, flow.dataChange, flow.outcome, flow.failureOutcome]
  const nodeText = (value, x, y) => `<text class="flow-text" x="${x}" y="${y}" text-anchor="middle">${escapeHtml(value.slice(0, 18))}</text>`
  return `<svg viewBox="0 0 1480 420" role="img" aria-label="主业务流程图">
  <defs><marker id="arrow" markerWidth="10" markerHeight="10" refX="9" refY="3" orient="auto"><path d="M0,0 L0,6 L9,3 z" fill="#71869c"></path></marker></defs>
  <rect class="flow-node-strong" x="30" y="90" width="180" height="70" rx="8"></rect>${nodeText(nodes[0], 120, 130)}
  <path class="flow-arrow" d="M210 125 H280"></path>
  <rect class="flow-node" x="280" y="90" width="180" height="70" rx="8"></rect>${nodeText(nodes[1], 370, 130)}
  <path class="flow-arrow" d="M460 125 H530"></path>
  <polygon class="flow-decision" points="620,70 710,125 620,180 530,125"></polygon>${nodeText(nodes[2], 620, 130)}
  <path class="flow-arrow" d="M710 125 H780"></path><text class="flow-branch-label" x="745" y="110">${escapeHtml(flow.successLabel)}</text>
  <rect class="flow-node-strong" x="780" y="90" width="180" height="70" rx="8"></rect>${nodeText(nodes[3], 870, 130)}
  <path class="flow-arrow" d="M960 125 H1030"></path>
  <rect class="flow-node" x="1030" y="90" width="180" height="70" rx="8"></rect>${nodeText(nodes[5], 1120, 130)}
  <path class="flow-arrow" d="M1210 125 H1280"></path>
  <rect class="flow-node-strong" x="1280" y="90" width="170" height="70" rx="8"></rect>${nodeText(nodes[6], 1365, 130)}
  <path class="flow-arrow" d="M620 180 V285 H780"></path><text class="flow-branch-label" x="660" y="270">${escapeHtml(flow.failureLabel)}</text>
  <rect class="flow-node" x="780" y="250" width="180" height="70" rx="8"></rect>${nodeText(nodes[4], 870, 290)}
  <path class="flow-arrow" d="M960 285 H1030"></path>
  <rect class="flow-node" x="1030" y="250" width="220" height="70" rx="8"></rect>${nodeText(nodes[7], 1140, 290)}
  </svg>`
}

const HTML_STYLE = `
:root{--primary:#4f46e5;--primary-2:#06b6d4;--bg:#f5f7fb;--card:#fff;--line:#dbe3f0;--text:#172033;--muted:#62708a;--soft:#eef4ff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",Arial,sans-serif;line-height:1.55;letter-spacing:0}.page{width:100%;max-width:none;margin:0;padding:24px clamp(16px,2.5vw,36px)}
.hero{border-radius:18px;padding:30px 34px;color:#fff;background:linear-gradient(135deg,#4338ca 0%,#6366f1 48%,#06b6d4 100%);box-shadow:0 18px 40px rgba(67,56,202,.22)}.hero h1{margin:0 0 10px;font-size:30px;letter-spacing:0}.hero p{margin:4px 0;color:rgba(255,255,255,.9)}
.metric-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:14px;margin:18px 0}.metric-card,.info-card,.section-card,.query-panel,.request-panel{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;box-shadow:0 8px 22px rgba(15,23,42,.04)}.metric-card .num{font-size:24px;font-weight:750;color:var(--primary)}.metric-card .label,.muted{color:var(--muted);font-size:13px}.info-grid,.grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin:16px 0}h2,h3{margin:0 0 14px;letter-spacing:0}h2{font-size:21px}h3{font-size:17px}
.main-tabs{position:sticky;top:0;z-index:5;display:flex;gap:10px;margin:18px 0;padding:12px;background:rgba(245,247,251,.94);backdrop-filter:blur(10px);border:1px solid var(--line);border-radius:14px}.main-tab,.case-tab{border:1px solid var(--line);background:#fff;color:var(--text);border-radius:999px;padding:9px 16px;cursor:pointer;font-weight:700}.main-tab.active,.case-tab.active{color:#fff;border-color:transparent;background:linear-gradient(135deg,var(--primary),var(--primary-2))}.panel{display:none}.panel.active{display:block}
.flow-visual{width:100%;overflow-x:auto;background:#fff;border:1px solid var(--line);border-radius:14px;padding:18px}.flow-visual svg{display:block;width:100%;min-width:1180px;height:auto;overflow:visible}.flow-node,.flow-node-strong,.flow-decision{fill:#fff;stroke:#8ea3b8;stroke-width:1.5}.flow-node-strong{fill:#edf5ff;stroke:#3974b8}.flow-decision{fill:#fff7e8;stroke:#ad7728}.flow-text{fill:#24364b;font-size:13px;font-weight:600}.flow-arrow{fill:none;stroke:#71869c;stroke-width:1.6;marker-end:url(#arrow)}.flow-branch-label{fill:#415a73;font-size:11px;font-weight:700}.flow-note-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;margin-top:12px}.flow-note{padding:10px 12px;border:1px solid #dce5ee;border-left:3px solid #4f7fa8;border-radius:10px;background:#f8fafc;color:#42566d}
.trace-map{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin-bottom:16px}.trace-step{border:1px solid var(--line);border-left:4px solid var(--primary);background:#fff;border-radius:10px;padding:12px;min-height:76px}.query-grid,.request-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:stretch}.query-panel,.request-panel{border-top:3px solid var(--sql-accent,#6683a3);background:var(--sql-soft,#f5f8fb)}.query-panel[data-sql-tone="green"],.request-panel:nth-child(2n){--sql-accent:#668f7b;--sql-soft:#f2f8f5}.query-panel[data-sql-tone="sand"]{--sql-accent:#a88b63;--sql-soft:#faf7f1}.query-panel[data-sql-tone="rose"]{--sql-accent:#a87981;--sql-soft:#faf4f5}.query-panel[data-sql-tone="purple"]{--sql-accent:#81769a;--sql-soft:#f7f5fa}.sql-details{position:relative}.sql-details summary,.request-details summary{cursor:pointer;font-weight:700;color:#405f82;padding-right:80px}.sql-copy-btn{position:absolute;right:0;top:-4px;border:1px solid #b8c6d5;background:#fff;color:#40566d;border-radius:6px;padding:5px 10px;cursor:pointer}pre.code-block{margin:12px 0 0;padding:14px;border-radius:10px;background:#0f172a;color:#dbeafe;overflow-x:auto;font-family:"JetBrains Mono","Cascadia Code",SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;line-height:1.6;letter-spacing:0;white-space:pre}.request-panel{display:flex;flex-direction:column;height:100%;min-height:100%}.request-head{display:flex;gap:8px;align-items:center}.request-copy-btn{position:static;margin-left:auto}.method-badge{font-size:12px;font-weight:800;color:#fff;background:#526f8d;border-radius:5px;padding:3px 7px}.request-endpoint-row{margin:10px 0}.request-endpoint{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:monospace}.request-env-inline{display:grid;grid-template-columns:minmax(150px,220px) minmax(0,1fr);gap:8px;margin-top:8px}.request-details{margin-top:auto}.request-assertions{margin:10px 0 14px}
.case-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-bottom:14px;padding:12px;background:#f8fafc;border:1px solid var(--line);border-radius:12px}.case-toolbar input,.case-toolbar select{height:36px;border:1px solid var(--line);border-radius:9px;padding:0 10px;background:#fff;color:var(--text)}.table-wrap{width:100%;overflow-x:auto;overflow-y:visible;max-height:none;border:1px solid var(--line);border-radius:12px;background:#fff}table.case-table{min-width:2600px;width:100%;table-layout:fixed;border-collapse:collapse;font-size:13px}.case-table th,.case-table td{border-bottom:1px solid #e5edf7;border-right:1px solid #edf2f7;padding:11px 12px;vertical-align:top;word-break:normal;overflow-wrap:break-word;line-break:auto}.case-table th{background:#eef2ff;text-align:left}.case-table tbody tr:hover{background:#f8fbff}.case-table ul,.case-table ol{margin:0;padding-left:18px}.smoke-row td:first-child{box-shadow:inset 4px 0 #34a574}.e2e-row td:nth-child(2){box-shadow:inset 4px 0 #7667bd}.badge{display:inline-flex;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:700}.badge.p0{background:#fef2f2;color:#b91c1c}.badge.p1{background:#fff7ed;color:#c2410c}.badge.p2,.badge.p3{background:#eff6ff;color:#1d4ed8}.badge.smoke{background:#ecfdf5;color:#047857;margin-left:5px}
/* agent-flow-panel-enhancer-css */ /* agent-sql-panel-enhancer-css */
@media(max-width:760px){.page{padding:12px}.metric-grid,.info-grid,.grid-2,.query-grid,.request-grid{grid-template-columns:1fr}.hero{padding:22px}.main-tabs{overflow-x:auto}.request-env-inline{grid-template-columns:1fr}}
@media print{.main-tabs,.case-toolbar,.sql-copy-btn{display:none!important}.panel{display:block!important}.table-wrap{overflow:visible}body{background:#fff}}
`

function requestCards(source) {
  return source.requests.map((request) => {
    const curl = request.curl || buildFallbackCurl(request)
    return `<article class="request-panel"><div class="request-head"><span class="method-badge">${escapeHtml(request.method)}</span><strong>${escapeHtml(request.title)}</strong><button class="sql-copy-btn request-copy-btn" type="button" data-copy-request title="复制 Apifox cURL">复制 cURL</button></div><div class="request-endpoint-row"><div class="request-endpoint">${escapeHtml(request.endpoint)}</div><div class="request-env-inline"><select aria-label="接口环境"><option>sit</option><option>uat</option><option>pro</option></select><span>${escapeHtml(request.endpoint)}</span></div></div>${htmlList(request.assertions)}<details class="request-details" open><summary>Apifox cURL</summary><pre class="code-block request-block">${escapeHtml(curl)}</pre></details></article>`
  }).join('')
}

export function renderTestcaseHtml(source) {
  const smoke = source.cases.filter((item) => item.smoke).length
  const p0 = source.cases.filter((item) => item.priority === 'P0').length
  const e2e = source.cases.filter((item) => /^E2E_/i.test(item.id)).length
  const layers = new Set(source.cases.map((item) => item.layer)).size
  const sqlCards = source.sql.map((item) => `<article class="query-panel" data-sql-tone="${escapeAttr(item.tone)}"><h3>${escapeHtml(item.title)}</h3>${item.description ? `<p class="muted">${escapeHtml(item.description)}</p>` : ''}<details class="sql-details" open><summary>查看 SQL/SQ</summary><button type="button" class="sql-copy-btn" data-copy-sql>复制 SQL</button><pre class="code-block">${escapeHtml(item.statement)}</pre></details></article>`).join('')
  const rows = source.cases.map((item) => `<tr class="${item.smoke ? 'smoke-row ' : ''}${/^E2E_/i.test(item.id) ? 'e2e-row' : ''}" data-layer="${escapeAttr(item.layer)}" data-priority="${item.priority}" data-smoke="${item.smoke ? 'yes' : 'no'}" data-case-type="${item.smoke ? 'smoke' : ''}"><td>${escapeHtml(item.id)}</td><td><strong>${escapeHtml(item.title)}</strong></td><td>${escapeHtml(item.module)} / ${escapeHtml(item.scenario)}</td><td><span class="badge ${item.priority.toLowerCase()}">${item.priority}</span>${item.smoke ? '<span class="badge smoke">冒烟</span>' : ''}</td><td>${htmlList(item.preconditions)}</td><td>${htmlList(item.testData)}</td><td>${htmlList(item.steps, true)}</td><td>${htmlList(item.expected, true)}</td><td>${htmlList(item.cleanup)}</td><td>${htmlList(item.notes)}</td></tr>`).join('')
  const sourceInfo = source.meta.sources.length ? source.meta.sources.map((item) => `${item.type}：${item.url}`) : ['PRD：<待补充>', '技术文档：<待补充>']
  const documentInfo = [`涉及模块：${source.meta.modules.join('、') || '<待补充>'}`, ...sourceInfo]
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(source.meta.title)} - 测试用例</title><style>${HTML_STYLE}</style></head><body><main class="page">
  <header class="hero"><h1>${escapeHtml(source.meta.title)} - 测试用例</h1><p>${escapeHtml(source.meta.summary)}</p><p>版本 ${escapeHtml(source.meta.version)} · 生成日期 ${escapeHtml(source.meta.generationDate)}</p></header>
  <section class="metric-grid"><div class="metric-card"><div class="num">${source.cases.length}</div><div class="label">完整用例</div></div><div class="metric-card"><div class="num">${p0}</div><div class="label">P0</div></div><div class="metric-card"><div class="num">${smoke}</div><div class="label">冒烟准入</div></div><div class="metric-card"><div class="num">${e2e}</div><div class="label">E2E</div></div><div class="metric-card"><div class="num">${layers}</div><div class="label">覆盖层</div></div></section>
  <section class="info-grid"><article class="info-card"><h2>文档信息</h2>${htmlList(documentInfo)}</article><article class="info-card"><h2>覆盖概览</h2>${htmlList(source.coverage.length ? source.coverage : ['主流程、异常流程、边界、状态、接口与数据一致性'])}</article><article class="info-card"><h2>假设与执行前补充</h2>${htmlList([...source.meta.assumptions, ...source.meta.supplements].length ? [...source.meta.assumptions, ...source.meta.supplements] : ['无'])}</article></section>
  <nav class="main-tabs"><button class="main-tab active" data-panel="flowPanel">流程梳理</button><button class="main-tab" data-panel="sqlPanel">库表 SQL</button><button class="main-tab" data-panel="casePanel">测试用例</button></nav>
  <section id="flowPanel" class="panel active"><section class="section-card"><h2>主业务流程图</h2><div class="flow-visual">${flowSvg(source.flow)}</div><div class="flow-note-row">${source.flow.notes.map((item) => `<div class="flow-note">${escapeHtml(item)}</div>`).join('')}</div></section></section>
  <section id="sqlPanel" class="panel"><section class="section-card"><h2>SQL/SQ 排查路径</h2><div class="trace-map">${source.sql.map((item, index) => `<div class="trace-step"><strong>${index + 1}. ${escapeHtml(item.title)}</strong><span class="muted">${escapeHtml(item.description || '按业务键核验数据状态与副作用')}</span></div>`).join('')}</div><div class="query-grid">${sqlCards}</div>${source.requests.length ? `<h2 style="margin-top:22px">关键接口请求</h2><div class="request-grid">${requestCards(source)}</div>` : ''}</section></section>
  <section id="casePanel" class="panel"><section class="section-card"><h2>测试用例明细</h2><div class="case-toolbar"><button class="case-tab active" data-case-filter="all">全部</button><button class="case-tab" data-case-filter="frontend">前端</button><button class="case-tab" data-case-filter="backend">后端</button><button class="case-tab" data-case-filter="smoke">冒烟</button><button class="case-tab" data-case-filter="e2e">E2E</button><select id="priorityFilter"><option value="all">全部优先级</option><option>P0</option><option>P1</option><option>P2</option><option>P3</option></select><input id="caseSearch" type="search" placeholder="搜索用例"></div><div class="table-wrap"><table class="case-table"><colgroup><col style="width:120px"><col style="width:260px"><col style="width:190px"><col style="width:90px"><col style="width:250px"><col style="width:300px"><col class="col-steps" style="width:520px"><col class="col-expect" style="width:420px"><col style="width:190px"><col style="width:260px"></colgroup><thead><tr><th>用例 ID</th><th>标题/描述</th><th>模块/场景</th><th>优先级</th><th>前置条件</th><th>测试数据/请求</th><th>操作步骤</th><th>预期结果</th><th>后置清理</th><th>备注</th></tr></thead><tbody>${rows}</tbody></table></div></section></section>
  </main><script>/* agent-sql-panel-enhancer-js */
  document.querySelectorAll('.main-tab').forEach(function(btn){btn.addEventListener('click',function(){document.querySelectorAll('.main-tab').forEach(function(x){x.classList.remove('active')});document.querySelectorAll('section.panel').forEach(function(x){x.classList.remove('active')});btn.classList.add('active');document.getElementById(btn.dataset.panel).classList.add('active')})});
  var currentCaseFilter='all';function applyCaseFilters(){var priority=document.getElementById('priorityFilter').value;var keyword=document.getElementById('caseSearch').value.trim().toLowerCase();document.querySelectorAll('.case-table tbody tr').forEach(function(row){var layer=row.dataset.layer;var smoke=row.dataset.smoke==='yes';var selected=currentCaseFilter==='all'||currentCaseFilter===layer||(currentCaseFilter==='smoke'&&smoke)||(currentCaseFilter==='e2e'&&layer==='e2e');row.style.display=selected&&(priority==='all'||row.dataset.priority===priority)&&(!keyword||row.innerText.toLowerCase().includes(keyword))?'':'none'})}document.querySelectorAll('.case-tab').forEach(function(btn){btn.addEventListener('click',function(){document.querySelectorAll('.case-tab').forEach(function(x){x.classList.remove('active')});btn.classList.add('active');currentCaseFilter=btn.dataset.caseFilter;applyCaseFilters()})});document.getElementById('priorityFilter').addEventListener('change',applyCaseFilters);document.getElementById('caseSearch').addEventListener('input',applyCaseFilters);
  function copyCode(button){var code=button.closest('details,article').querySelector('pre');var value=code?code.innerText:'';if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(value)}else{var area=document.createElement('textarea');area.value=value;document.body.appendChild(area);area.select();document.execCommand('copy');area.remove()}}document.querySelectorAll('[data-copy-sql],[data-copy-request]').forEach(function(button){button.addEventListener('click',function(event){event.preventDefault();copyCode(button)})});
  </script></body></html>`
}

async function atomicWrite(target, content) {
  const temporary = `${target}.rendering-${process.pid}-${Date.now()}`
  await writeFile(temporary, content, 'utf8')
  await rename(temporary, target)
}

export async function renderTestcaseArtifactsFromSourceFile(workDir, sourceName = TESTCASE_SOURCE_FILENAME) {
  const sourcePath = path.join(workDir, sourceName)
  const source = parseAndValidateTestcaseSource(await readFile(sourcePath, 'utf8'))
  const date = normalizeDate(source.meta.generationDate)
  const slug = sanitizeSlug(source.meta.title)
  const names = {
    html: `testcase_${date}_${slug}.html`,
    markdown: `testcase_${date}_${slug}.md`,
    mindmap: `testcase_${date}_${slug}-脑图版.md`
  }
  await Promise.all([
    atomicWrite(path.join(workDir, names.html), renderTestcaseHtml(source)),
    atomicWrite(path.join(workDir, names.markdown), renderTestcaseMarkdown(source)),
    atomicWrite(path.join(workDir, names.mindmap), renderTestcaseMindmapMarkdown(source))
  ])
  return { source, names }
}
