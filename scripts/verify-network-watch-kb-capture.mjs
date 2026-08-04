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

const startBlock = blockBetween(server, 'async function startNetworkWatchExecutionFromMapping', 'async function readMonitorBaselines')
const autoBlock = blockBetween(server, 'async function networkWatchAutoContextMaybeStart', 'async function startNetworkWatchBridge')
const dbProbeBlock = blockBetween(server, 'async function runNetworkWatchDbProbe', 'const NETWORK_WATCH_BRIDGE_PROBE_ENABLED')
const markdownBlock = blockBetween(server, 'function buildNetworkWatchExecutionKnowledgeMarkdown', 'async function writeNetworkWatchExecutionKnowledge')
const writerBlock = blockBetween(server, 'async function writeNetworkWatchExecutionKnowledge', 'function monitorFindingId')
const healthBlock = blockBetween(server, 'function networkWatchAgentHealth()', 'async function fetchNetworkWatchHealth(')

assert(server.includes('NETWORK_WATCH_KB_ENABLED'), 'network-watch KB capture has an enable switch')
assert(server.includes("path.join(OBSIDIAN_KB_DIR, '测试经验', '实时主动监测沉淀')"), 'network-watch KB capture defaults to Obsidian monitor folder')
assert(server.includes('NETWORK_WATCH_KB_SENSITIVE_KEY_RE'), 'network-watch KB capture defines sensitive-key redaction')
assert(server.includes('redactNetworkWatchText'), 'network-watch KB capture redacts sensitive text snippets')
assert(server.includes('authorization\\s*[:=]\\s*bearer'), 'network-watch KB capture redacts bearer authorization values')
assert(server.includes('token|accessToken|access_token|refreshToken'), 'network-watch KB capture redacts common token fields')

assert(markdownBlock.includes('## 页面知识'), 'knowledge note includes page knowledge section')
assert(markdownBlock.includes('## 接口与参数'), 'knowledge note includes API and parameter section')
assert(markdownBlock.includes('## DB 监测点'), 'knowledge note includes DB watch point section')
assert(markdownBlock.includes('## Findings 与日志补证'), 'knowledge note includes findings and log probe section')
assert(markdownBlock.includes('page-knowledge-json'), 'knowledge note writes page-knowledge-json mirror')
assert(server.includes('requestHeaders: redactNetworkWatchObject') && server.includes('requestBodyParams: networkWatchParseBodySnippet'), 'knowledge note captures request headers and body params after redaction')

assert(writerBlock.includes('mkdir(path.dirname(notePath), { recursive: true })'), 'knowledge writer creates target directory')
assert(writerBlock.includes('writeFile(notePath, markdown'), 'knowledge writer persists markdown file')
assert(writerBlock.includes('fetchNetworkWatchExecutionEvidenceForKnowledge'), 'knowledge writer enriches notes from execution evidence')

assert(startBlock.includes('writeNetworkWatchExecutionKnowledge(payload'), 'execution start writes a knowledge note')
assert(startBlock.includes('payload.knowledgeNotePath'), 'execution start returns knowledge note path')
assert(autoBlock.includes("reason: 'auto-context-events-attached'"), 'auto context refreshes the note after attaching traffic events')
assert(dbProbeBlock.includes("reason: 'db-probe'"), 'DB probe refreshes the note after findings/log probes')
assert(dbProbeBlock.includes('result.knowledgeNotePath'), 'DB probe returns refreshed knowledge note path')

assert(healthBlock.includes('knowledgeCapture'), 'health response exposes knowledge capture status')
assert(api.includes('knowledgeCapture?: {'), 'frontend health type models knowledge capture status')
assert(app.includes('function networkWatchHealthKnowledgeText()'), 'frontend formats knowledge capture health')
assert(app.includes('<strong>知识沉淀：</strong>'), 'health card renders knowledge capture status')

if (process.exitCode) {
  console.error('\nnetwork-watch KB capture verification failed')
  process.exit(process.exitCode)
}

console.log('\nnetwork-watch KB capture verification passed')
