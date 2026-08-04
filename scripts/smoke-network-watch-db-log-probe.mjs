import { createRequire } from 'node:module'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const workspaceRoot = path.resolve(root, '..')
const watchRoot = process.env.NETWORK_WATCH_SERVICE_ROOT || path.join(workspaceRoot, 'network-watch-service')
const watchRequire = createRequire(path.join(watchRoot, 'package.json'))
const Database = watchRequire('better-sqlite3')

const AGENT_BASE = process.env.AGENT_ANALYSIS_BASE_URL || 'http://127.0.0.1:8787'
const WATCH_BASE = process.env.NETWORK_WATCH_API_BASE || 'http://127.0.0.1:8791'
const dbPath = process.env.NETWORK_WATCH_DB_PATH || path.join(watchRoot, 'data', 'network-watch.db')
const baselinePath = path.join(root, 'tmp', 'testcase-monitor-baselines.json')
const marker = `agent-db-log-smoke-${Date.now()}-${Math.random().toString(16).slice(2)}`
const missingTable = `agent_missing_table_${Date.now()}`
let executionId = ''
const knowledgeNotePaths = new Set()

async function fetchJson(url, options = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    const res = await fetch(url, { ...options, signal: controller.signal })
    const text = await res.text()
    let payload = {}
    try {
      payload = text ? JSON.parse(text) : {}
    } catch {
      payload = { raw: text }
    }
    return { ok: res.ok, status: res.status, payload }
  } finally {
    clearTimeout(timer)
  }
}

function assert(condition, message) {
  if (!condition) {
    console.error(`✗ ${message}`)
    process.exitCode = 1
  } else {
    console.log(`✓ ${message}`)
  }
}

function cleanupSqliteRows() {
  const db = new Database(dbPath)
  try {
    db.prepare('delete from monitor_findings where execution_id = ? or payload like ?').run(executionId || marker, `%${marker}%`)
    db.prepare('delete from execution_contexts where id = ? or payload like ?').run(executionId || marker, `%${marker}%`)
    db.prepare('delete from normalized_events where execution_id = ? or payload like ?').run(executionId || marker, `%${marker}%`)
    db.prepare('delete from incident_candidates where execution_id = ? or payload like ?').run(executionId || marker, `%${marker}%`)
    db.prepare('delete from incident_drafts where payload like ?').run(`%${marker}%`)
  } finally {
    db.close()
  }
}

function countSqliteRows() {
  const db = new Database(dbPath, { readonly: true })
  try {
    return {
      executions: db.prepare('select count(*) as count from execution_contexts where id = ? or payload like ?').get(executionId || marker, `%${marker}%`).count,
      findings: db.prepare('select count(*) as count from monitor_findings where execution_id = ? or payload like ?').get(executionId || marker, `%${marker}%`).count,
      events: db.prepare('select count(*) as count from normalized_events where execution_id = ? or payload like ?').get(executionId || marker, `%${marker}%`).count,
      candidates: db.prepare('select count(*) as count from incident_candidates where execution_id = ? or payload like ?').get(executionId || marker, `%${marker}%`).count,
      drafts: db.prepare('select count(*) as count from incident_drafts where payload like ?').get(`%${marker}%`).count
    }
  } finally {
    db.close()
  }
}

async function cleanupBaseline() {
  if (!existsSync(baselinePath) || !executionId) return
  const raw = await readFile(baselinePath, 'utf8').catch(() => '')
  if (!raw.trim()) return
  const data = JSON.parse(raw)
  if (Object.prototype.hasOwnProperty.call(data, executionId)) {
    delete data[executionId]
    await writeFile(baselinePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  }
}

async function cleanupAll() {
  cleanupSqliteRows()
  await cleanupBaseline()
  for (const notePath of knowledgeNotePaths) {
    await unlink(notePath).catch(() => null)
  }
}

await cleanupAll()

const currentBefore = await fetchJson(`${WATCH_BASE}/api/executions/current`).catch((error) => ({ ok: false, status: 0, payload: { error: error.message } }))
assert(currentBefore.ok, `current execution endpoint is reachable before DB smoke (${currentBefore.status || currentBefore.payload.error || 'no status'})`)
assert(!currentBefore.payload.current, 'no active execution before DB smoke')

const startBody = {
  caseId: `SMOKE_DB_LOG_${Date.now()}`,
  caseTitle: `DB logProbe smoke ${marker}`,
  testerUserId: '1851988',
  userIdRange: { start: 1851901, end: 1851999 },
  steps: [
    {
      id: 'S01',
      index: 1,
      title: '下单写入 bizExt',
      action: 'MemberGoodsJsonrpc#createOrder 带 saleCode 下单写入 bizExt',
      expected: 'sales_order 写入 pingAnJointCardSaleCode'
    }
  ],
  currentStepId: 'S01',
  currentStepIndex: 1,
  currentStepTitle: '下单写入 bizExt',
  watchPoints: [
    {
      kind: 'sql',
      title: `traceId=${marker} 查 gateway/member-order/selling 日志并校验落库`,
      table: missingTable,
      sql: `SELECT * FROM ${missingTable} WHERE platform_user_id = :platformUserId AND trace_id = :traceId LIMIT 1`,
      expected: '下单后应写入 sales_order 记录，异常时补查 gateway/member-order/selling 日志。'
    }
  ],
  autoContext: {
    runtimeParams: {
      values: {
        platformUserId: '1851988',
        userId: '1851988',
        traceId: marker,
        orderNo: marker,
        subOrderNo: marker,
        salesManId: marker
      },
      sources: {
        platformUserId: 'smoke',
        traceId: 'smoke',
        orderNo: 'smoke',
        subOrderNo: 'smoke',
        salesManId: 'smoke'
      }
    },
    smokeMarker: marker
  }
}

try {
  const started = await fetchJson(`${AGENT_BASE}/api/network-watch/executions/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(startBody)
  }).catch((error) => ({ ok: false, status: 0, payload: { error: error.message } }))
  assert(started.ok, `temporary execution starts (${started.status || started.payload.error || 'no status'})`)
  executionId = started.payload.id || ''
  assert(Boolean(executionId), 'temporary execution id is returned')
  if (started.payload.knowledgeNotePath) knowledgeNotePaths.add(started.payload.knowledgeNotePath)
  assert(Boolean(started.payload.knowledgeNotePath), 'execution start returns knowledge note path')
  assert(started.payload.knowledgeNotePath && existsSync(started.payload.knowledgeNotePath), 'execution start creates knowledge note')
  const startNote = started.payload.knowledgeNotePath ? await readFile(started.payload.knowledgeNotePath, 'utf8') : ''
  assert(startNote.includes('page-knowledge-json'), 'start knowledge note includes page-knowledge-json mirror')

  const probe = await fetchJson(`${AGENT_BASE}/api/network-watch/db-probe/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}'
  }).catch((error) => ({ ok: false, status: 0, payload: { error: error.message } }))
  assert(probe.ok, `DB probe API returns successfully (${probe.status || probe.payload.error || 'no status'})`)
  assert(Array.isArray(probe.payload.findings) && probe.payload.findings.length >= 1, 'DB probe creates at least one finding')
  const finding = probe.payload.findings?.[0] || {}
  const logProbe = finding.evidence?.logProbe
  assert(Boolean(logProbe), 'DB finding evidence includes logProbe')
  assert(logProbe?.order === 'db_probe_first_then_lpaas_log', 'logProbe records DB-first order')
  assert(Array.isArray(logProbe?.queryTerms) && logProbe.queryTerms.includes(marker), 'logProbe includes runtime marker as query term')
  assert(Array.isArray(logProbe?.appCandidates) && logProbe.appCandidates.includes('consumer-gateway'), 'logProbe infers gateway app candidate')
  assert(Array.isArray(logProbe?.appCandidates) && logProbe.appCandidates.includes('member-order'), 'logProbe infers member-order app candidate')
  assert(logProbe?.source === 'ops-mcp-server.MessageLogComponent-compatible', 'logProbe is MessageLogComponent-compatible')
  if (probe.payload.knowledgeNotePath) knowledgeNotePaths.add(probe.payload.knowledgeNotePath)
  assert(Boolean(probe.payload.knowledgeNotePath), 'DB probe returns refreshed knowledge note path')
  assert(probe.payload.knowledgeNotePath && existsSync(probe.payload.knowledgeNotePath), 'DB probe keeps knowledge note on disk')
  const probeNote = probe.payload.knowledgeNotePath ? await readFile(probe.payload.knowledgeNotePath, 'utf8') : ''
  assert(probeNote.includes('Findings 与日志补证'), 'refreshed knowledge note includes findings/log section')
  assert(probeNote.includes(marker), 'refreshed knowledge note includes runtime trace marker')

  const countsBeforeCleanup = countSqliteRows()
  assert(countsBeforeCleanup.executions >= 1, 'temporary execution exists before cleanup')
  assert(countsBeforeCleanup.findings >= 1, 'temporary finding exists before cleanup')
} finally {
  if (executionId) {
    await fetchJson(`${WATCH_BASE}/api/executions/${encodeURIComponent(executionId)}/finish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'cancelled' })
    }).catch(() => null)
  }
  await cleanupAll()
}

const countsAfterCleanup = countSqliteRows()
assert(countsAfterCleanup.executions === 0, 'temporary execution is cleaned up')
assert(countsAfterCleanup.findings === 0, 'temporary finding is cleaned up')
assert(countsAfterCleanup.events === 0, 'temporary events are cleaned up')
assert(countsAfterCleanup.candidates === 0, 'temporary candidates are cleaned up')
assert(countsAfterCleanup.drafts === 0, 'temporary drafts are cleaned up')

if (existsSync(baselinePath) && executionId) {
  const data = JSON.parse(await readFile(baselinePath, 'utf8'))
  assert(!Object.prototype.hasOwnProperty.call(data, executionId), 'temporary baseline is cleaned up')
}

const currentFinal = await fetchJson(`${WATCH_BASE}/api/executions/current`).catch((error) => ({ ok: false, status: 0, payload: { error: error.message } }))
assert(currentFinal.ok, `current execution endpoint remains reachable after DB smoke (${currentFinal.status || currentFinal.payload.error || 'no status'})`)
assert(!currentFinal.payload.current, 'no active execution after DB smoke cleanup')

if (process.exitCode) {
  console.error('\nnetwork-watch DB logProbe smoke failed')
  process.exit(process.exitCode)
}

console.log('\nnetwork-watch DB logProbe smoke passed')
