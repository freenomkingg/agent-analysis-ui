const AGENT_BASE = process.env.AGENT_ANALYSIS_BASE_URL || 'http://127.0.0.1:8787'
const WATCH_BASE = process.env.NETWORK_WATCH_API_BASE || 'http://127.0.0.1:8791'

async function fetchJson(url) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3000)
  try {
    const res = await fetch(url, { signal: controller.signal })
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

function hasForbiddenTokenShape(value, path = 'root') {
  if (!value || typeof value !== 'object') return ''
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = hasForbiddenTokenShape(value[i], `${path}[${i}]`)
      if (hit) return hit
    }
    return ''
  }
  for (const [key, child] of Object.entries(value)) {
    if (/token/i.test(key) && key !== 'accessTokenConfigured') return `${path}.${key}`
    const hit = hasForbiddenTokenShape(child, `${path}.${key}`)
    if (hit) return hit
  }
  return ''
}

const [agentHealth, watchHealth, currentExecutionBefore] = await Promise.all([
  fetchJson(`${AGENT_BASE}/api/network-watch/health`).catch((error) => ({ ok: false, status: 0, payload: { error: error.message } })),
  fetchJson(`${WATCH_BASE}/api/health`).catch((error) => ({ ok: false, status: 0, payload: { error: error.message } })),
  fetchJson(`${WATCH_BASE}/api/executions/current`).catch((error) => ({ ok: false, status: 0, payload: { error: error.message } }))
])

assert(agentHealth.ok, `agent-analysis-ui network-watch health is reachable (${agentHealth.status || agentHealth.payload.error || 'no status'})`)
assert(watchHealth.ok, `network-watch-service health is reachable (${watchHealth.status || watchHealth.payload.error || 'no status'})`)

const agent = agentHealth.payload.agent || {}
assert(agentHealth.payload.ok === true, 'enriched health keeps upstream ok=true')
assert(agent.bridgeProbeEnabled === true, 'bridge DB probe is enabled')
assert(agent.autoContextEnabled === true, 'auto case context is enabled')
assert(Number(agent.autoContextMinScore) >= 1, 'auto context min score is present')
assert(Number(agent.autoContextMinLead) >= 0, 'auto context min lead is present')
assert(agent.testUserRange?.start === 1851901 && agent.testUserRange?.end === 1851999, 'runtime test user range is 1851901-1851999')
assert(agent.lpaasLog?.env === 'sit', 'runtime LPaas log env defaults to sit')
assert(typeof agent.lpaasLog?.appMapConfigured === 'boolean', 'runtime LPaas app-map flag is boolean')
assert(typeof agent.lpaasLog?.accessTokenConfigured === 'boolean', 'runtime LPaas token flag is boolean')
assert(!hasForbiddenTokenShape(agentHealth.payload), 'health payload does not expose token-like fields')

assert(currentExecutionBefore.ok, `current execution endpoint is reachable (${currentExecutionBefore.status || currentExecutionBefore.payload.error || 'no status'})`)
if (currentExecutionBefore.payload.current) {
  console.log(`ℹ active execution exists before smoke: ${currentExecutionBefore.payload.current.id} ${currentExecutionBefore.payload.current.caseId}`)
} else {
  console.log('✓ no active execution before read-only smoke')
}

const autoContextStatus = await fetchJson(`${AGENT_BASE}/api/network-watch/auto-context/status?limit=2`)
  .catch((error) => ({ ok: false, status: 0, payload: { error: error.message } }))
assert(autoContextStatus.ok, `auto-context status endpoint is reachable (${autoContextStatus.status || autoContextStatus.payload.error || 'no status'})`)
const decision = autoContextStatus.payload.decision || {}
assert(typeof decision.ready === 'boolean', 'auto-context decision exposes ready boolean')
assert(Array.isArray(decision.blockingReasons), 'auto-context decision exposes blocking reasons')
assert(typeof decision.eventCount === 'number', 'auto-context decision exposes event count')
assert(decision.userIdRange?.start === 1851901 && decision.userIdRange?.end === 1851999, 'auto-context decision uses test user range')
assert(
  !decision.detectedTesterUserId ||
    (Number(decision.detectedTesterUserId) >= 1851901 && Number(decision.detectedTesterUserId) <= 1851999),
  'auto-context detected tester user is in range when present'
)
assert(!hasForbiddenTokenShape(autoContextStatus.payload), 'auto-context status does not expose token-like fields')
if (decision.top?.caseId) {
  console.log(`ℹ auto-context top candidate: ${decision.top.caseId} score=${decision.top.score} lead=${decision.lead} ready=${decision.ready}`)
} else {
  console.log(`ℹ auto-context has no top candidate; reasons=${(decision.blockingReasons || []).join(',') || 'none'}`)
}

const currentExecutionAfter = await fetchJson(`${WATCH_BASE}/api/executions/current`)
  .catch((error) => ({ ok: false, status: 0, payload: { error: error.message } }))
assert(currentExecutionAfter.ok, `current execution endpoint remains reachable (${currentExecutionAfter.status || currentExecutionAfter.payload.error || 'no status'})`)
const beforeId = currentExecutionBefore.payload.current?.id || ''
const afterId = currentExecutionAfter.payload.current?.id || ''
assert(beforeId === afterId, 'read-only smoke did not create or switch active execution')
if (!afterId) console.log('✓ no active execution after read-only smoke')

if (process.exitCode) {
  console.error('\nnetwork-watch runtime smoke failed')
  process.exit(process.exitCode)
}

console.log('\nnetwork-watch runtime smoke passed')
