import { createRequire } from 'node:module'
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
const marker = `agent-smoke-${Date.now()}-${Math.random().toString(16).slice(2)}`
const eventId = `evt_${marker}`
const sessionId = `session_${marker}`

async function fetchJson(url, options = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3000)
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

function cleanupDebugRows() {
  const db = new Database(dbPath)
  try {
    const tables = ['normalized_events', 'incident_candidates', 'incident_drafts', 'monitor_findings']
    for (const table of tables) {
      db.prepare(`delete from ${table} where payload like ?`).run(`%${marker}%`)
    }
    db.prepare('delete from normalized_events where id = ? or session_id = ?').run(eventId, sessionId)
  } finally {
    db.close()
  }
}

function countDebugRows() {
  const db = new Database(dbPath, { readonly: true })
  try {
    return {
      events: db.prepare('select count(*) as count from normalized_events where id = ? or session_id = ? or payload like ?').get(eventId, sessionId, `%${marker}%`).count,
      candidates: db.prepare('select count(*) as count from incident_candidates where payload like ?').get(`%${marker}%`).count,
      drafts: db.prepare('select count(*) as count from incident_drafts where payload like ?').get(`%${marker}%`).count,
      findings: db.prepare('select count(*) as count from monitor_findings where payload like ?').get(`%${marker}%`).count
    }
  } finally {
    db.close()
  }
}

cleanupDebugRows()

const currentBefore = await fetchJson(`${WATCH_BASE}/api/executions/current`).catch((error) => ({ ok: false, status: 0, payload: { error: error.message } }))
assert(currentBefore.ok, `current execution endpoint is reachable before injection (${currentBefore.status || currentBefore.payload.error || 'no status'})`)

const eventBody = {
  id: eventId,
  source: 'proxy_user',
  sessionId,
  request: {
    method: 'POST',
    url: `https://smoke.local/rpc/MemberGoodsJsonrpc/createOrder?platformUserId=1851988&case=TC_ORDER_001&marker=${marker}`,
    host: 'smoke.local',
    path: '/rpc/MemberGoodsJsonrpc/createOrder',
    headersSummary: { 'x-smoke-marker': marker },
    bodySummary: `TC_ORDER_001 带 saleCode 下单写入 bizExt MemberGoodsJsonrpc#createOrder platformUserId=1851988 orderNo=${marker}`,
    bodySnippet: JSON.stringify({
      platformUserId: '1851988',
      userId: '1851988',
      orderNo: marker,
      subOrderNo: marker,
      traceId: marker,
      caseId: 'TC_ORDER_001',
      rpc: 'MemberGoodsJsonrpc#createOrder',
      action: '带 saleCode 下单写入 bizExt',
      saleCode: 'SMOKE_SALE_CODE',
      bizExt: {
        pingAnJointCardSaleCode: 'SMOKE_SALE_CODE'
      }
    })
  },
  response: {
    status: 200,
    headersSummary: {},
    bodySummary: `ok ${marker}`,
    bodySnippet: JSON.stringify({ code: 0, message: 'ok', marker }),
    latency: 12
  },
  context: {
    pageTitle: 'TC_ORDER_001 smoke',
    pageUrl: `https://smoke.local/order?marker=${marker}`
  },
  traceFingerprintInputs: [marker]
}

try {
  const injected = await fetchJson(`${WATCH_BASE}/api/debug/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(eventBody)
  }).catch((error) => ({ ok: false, status: 0, payload: { error: error.message } }))
  assert(injected.ok, `debug event injection succeeds (${injected.status || injected.payload.error || 'no status'})`)

  const status = await fetchJson(`${AGENT_BASE}/api/network-watch/auto-context/status?limit=5`)
    .catch((error) => ({ ok: false, status: 0, payload: { error: error.message } }))
  assert(status.ok, `auto-context status is reachable after injection (${status.status || status.payload.error || 'no status'})`)
  const decision = status.payload.decision || {}
  assert(decision.eventCount >= 1, 'auto-context decision sees injected recent event burst')
  assert(decision.detectedTesterUserId === '1851988', 'auto-context extracts in-range tester user from injected event')
  assert(
    decision.top?.caseId === 'TC_ORDER_001',
    `auto-context top candidate matches injected case signal (actual: ${decision.top?.caseId || 'none'})`
  )
  assert(Array.isArray(decision.blockingReasons), 'auto-context decision remains explainable after injection')

  const currentAfter = await fetchJson(`${WATCH_BASE}/api/executions/current`)
    .catch((error) => ({ ok: false, status: 0, payload: { error: error.message } }))
  assert(currentAfter.ok, `current execution endpoint is reachable after injection (${currentAfter.status || currentAfter.payload.error || 'no status'})`)
  assert((currentBefore.payload.current?.id || '') === (currentAfter.payload.current?.id || ''), 'debug-event smoke does not start or switch active execution directly')

  const countsBeforeCleanup = countDebugRows()
  assert(countsBeforeCleanup.events >= 1, 'injected debug event is present before cleanup')
} finally {
  cleanupDebugRows()
}

const countsAfterCleanup = countDebugRows()
assert(countsAfterCleanup.events === 0, 'debug event rows are cleaned up')
assert(countsAfterCleanup.candidates === 0, 'debug candidate rows are cleaned up')
assert(countsAfterCleanup.drafts === 0, 'debug draft rows are cleaned up')
assert(countsAfterCleanup.findings === 0, 'debug finding rows are cleaned up')

const currentFinal = await fetchJson(`${WATCH_BASE}/api/executions/current`).catch((error) => ({ ok: false, status: 0, payload: { error: error.message } }))
assert(currentFinal.ok, `current execution endpoint remains reachable after cleanup (${currentFinal.status || currentFinal.payload.error || 'no status'})`)
assert((currentBefore.payload.current?.id || '') === (currentFinal.payload.current?.id || ''), 'cleanup leaves active execution unchanged')

if (process.exitCode) {
  console.error('\nnetwork-watch debug-event smoke failed')
  process.exit(process.exitCode)
}

console.log('\nnetwork-watch debug-event smoke passed')
