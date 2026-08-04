import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const serverPath = path.join(root, 'server', 'index.mjs')
const appPath = path.join(root, 'src', 'App.vue')
const apiPath = path.join(root, 'src', 'api', 'networkWatch.ts')

const [server, app, api] = await Promise.all([
  readFile(serverPath, 'utf8'),
  readFile(appPath, 'utf8'),
  readFile(apiPath, 'utf8')
])

function assert(condition, message) {
  if (!condition) {
    console.error(`✗ ${message}`)
    process.exitCode = 1
  } else {
    console.log(`✓ ${message}`)
  }
}

function blockBetween(source, startNeedle, endNeedle) {
  const start = source.indexOf(startNeedle)
  if (start < 0) return ''
  const end = source.indexOf(endNeedle, start + startNeedle.length)
  return source.slice(start, end < 0 ? undefined : end)
}

const evaluatorBlock = blockBetween(server, 'function evaluateNetworkWatchAutoContextDecision(', 'async function getNetworkWatchAutoContextStatus(')
const autoStartBlock = blockBetween(server, 'async function networkWatchAutoContextMaybeStart()', 'async function startNetworkWatchBridge()')
const routeBlock = blockBetween(server, "url.pathname === '/api/network-watch/auto-context/status'", "url.pathname === '/api/network-watch/executions/current'")

assert(server.includes('function evaluateNetworkWatchAutoContextDecision('), 'server defines shared auto-context decision evaluator')
assert(evaluatorBlock.includes('blockingReasons'), 'decision evaluator reports blocking reasons')
assert(evaluatorBlock.includes('no-in-range-test-user'), 'decision evaluator blocks when no test user is in range')
assert(evaluatorBlock.includes('candidate-score-below-threshold'), 'decision evaluator reports score threshold block')
assert(evaluatorBlock.includes('candidate-lead-below-threshold'), 'decision evaluator reports lead threshold block')
assert(server.includes('async function getNetworkWatchAutoContextStatus('), 'server exposes auto-context status builder')
assert(routeBlock.includes('getNetworkWatchAutoContextStatus'), 'server exposes auto-context status API route')
assert(autoStartBlock.includes('evaluateNetworkWatchAutoContextDecision(suggestionResult, null)'), 'auto start reuses shared decision evaluator')
assert(autoStartBlock.includes('if (!decision.ready) return null'), 'auto start only proceeds when decision is ready')

assert(api.includes('export type NetworkWatchAutoContextStatus'), 'frontend API models auto-context status')
assert(api.includes('/api/network-watch/auto-context/status'), 'frontend API fetches auto-context status route')

assert(app.includes('const networkWatchAutoContextStatus = ref<NetworkWatchAutoContextStatus | null>(null)'), 'frontend stores auto-context status')
assert(app.includes('function networkWatchAutoContextStatusText()'), 'frontend formats auto-context blocking reasons')
assert(app.includes('function networkWatchAutoContextTopText()'), 'frontend formats top candidate decision details')
assert(app.includes('monitor-auto-context-state'), 'frontend renders auto-context status in suggestions panel')
assert(app.includes('fetchNetworkWatchAutoContextStatus(5)'), 'dashboard refreshes auto-context status')

if (process.exitCode) {
  console.error('\nnetwork-watch auto-context status verification failed')
  process.exit(process.exitCode)
}

console.log('\nnetwork-watch auto-context status verification passed')
