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

const agentHealthBlock = blockBetween(server, 'function networkWatchAgentHealth()', 'async function fetchNetworkWatchHealth(')
const healthRouteBlock = blockBetween(server, "url.pathname === '/api/network-watch/health'", "url.pathname === '/api/network-watch/live/events'")
const healthFetchBlock = blockBetween(server, 'async function fetchNetworkWatchHealth(', 'async function proxyNetworkWatchSse(')

assert(agentHealthBlock.includes('bridgeProbeEnabled'), 'agent health exposes bridge DB probe switch')
assert(agentHealthBlock.includes('autoContextEnabled'), 'agent health exposes auto context switch')
assert(agentHealthBlock.includes('testUserRange: userIdRange'), 'agent health exposes test user range')
assert(agentHealthBlock.includes('whistle: {'), 'agent health exposes Whistle bridge status')
assert(server.includes('function startNetworkWatchWhistleBridge()'), 'server defines the Whistle session bridge')
assert(server.includes("/cgi-bin/get-data"), 'Whistle bridge reads the Whistle session endpoint')
assert(server.includes("captureSource: 'whistle'"), 'Whistle sessions are marked in monitor event context')
assert(server.includes('function networkWatchWhistleClientIp(item)'), 'Whistle bridge extracts source device IP')
assert(server.includes('NETWORK_WATCH_WHISTLE_CAPTURE_LOCAL'), 'Whistle bridge filters local traffic by default')
assert(server.includes('ignoredLocalCount'), 'Whistle bridge records ignored local traffic')
assert(agentHealthBlock.includes('appMapConfigured'), 'agent health exposes LPaas app-map configured flag')
assert(agentHealthBlock.includes('accessTokenConfigured'), 'agent health exposes LPaas token configured flag')
assert(!agentHealthBlock.includes('accessToken:') && !agentHealthBlock.includes('token:'), 'agent health does not expose token values')

assert(healthFetchBlock.includes('agent: networkWatchAgentHealth()'), 'health response merges agent-side monitor config')
assert(healthRouteBlock.includes('return fetchNetworkWatchHealth(req, res)'), 'network-watch health route uses enriched health handler')

assert(api.includes('agent?: {'), 'frontend NetworkWatchHealth type includes agent config')
assert(api.includes('testUserRange?: { start: number; end: number }'), 'frontend health type includes test user range')
assert(api.includes('whistle?: {'), 'frontend health type includes Whistle bridge status')
assert(api.includes('ignoredLocalCount?: number'), 'frontend health type includes ignored local Whistle count')
assert(api.includes('accessTokenConfigured?: boolean'), 'frontend health type only models token configured boolean')

assert(app.includes('function networkWatchHealthAutoText()'), 'frontend formats auto context health')
assert(app.includes('function networkWatchHealthUserRangeText()'), 'frontend formats test user range health')
assert(app.includes('function networkWatchHealthLpaasText()'), 'frontend formats LPaas health')
assert(app.includes('function networkWatchHealthWhistleText()'), 'frontend formats Whistle health')
assert(app.includes('最近客户端'), 'frontend displays the latest Whistle client IP')
assert(app.includes('<strong>自动识别：</strong>'), 'health card renders auto context config')
assert(app.includes('<strong>测试用户池：</strong>'), 'health card renders test user range')
assert(app.includes('<strong>Whistle：</strong>'), 'health card renders Whistle bridge status')
assert(app.includes('<strong>LPaas 日志：</strong>'), 'health card renders LPaas config summary')

if (process.exitCode) {
  console.error('\nnetwork-watch health config verification failed')
  process.exit(process.exitCode)
}

console.log('\nnetwork-watch health config verification passed')
