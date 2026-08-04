import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')

const serverPath = path.join(root, 'server', 'index.mjs')
const appPath = path.join(root, 'src', 'App.vue')

const [server, app] = await Promise.all([
  readFile(serverPath, 'utf8'),
  readFile(appPath, 'utf8')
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

const zeroRowsBlock = blockBetween(server, "buildNetworkWatchLogProbe(execution, point, runtimeParams, renderedSql, 'db_probe_zero_rows')", 'findings.push(finding)')
const noChangeBlock = blockBetween(server, "buildNetworkWatchLogProbe(execution, point, runtimeParams, renderedSql, 'db_probe_no_change')", 'findings.push(finding)')
const errorBlock = blockBetween(server, 'buildNetworkWatchLogProbe(execution, point, runtimeParams, renderedSql, `db_probe_error:${issue.classification}`)', 'findings.push(finding)')

assert(server.includes('async function buildNetworkWatchLogProbe('), 'server defines log probe builder')
assert(server.includes('source: \'ops-mcp-server.MessageLogComponent-compatible\''), 'log probe declares MessageLogComponent-compatible source')
assert(server.includes('lpaasLogComponent:'), 'log probe keeps LpaasLogComponent reference')
assert(server.includes('function buildLpaasLogSearchUrl('), 'server builds reusable LPaas search URLs')
assert(server.includes('searchUrls,'), 'log probe evidence includes concrete searchUrls when app mapping exists')
assert(server.includes('NETWORK_WATCH_LPAAS_ACCESS_TOKEN') && server.includes('LPAAS_ACCESS_TOKEN'), 'real LPaas search only uses environment tokens')
assert(!server.includes('auth.token.access-token='), 'server source does not embed properties token values')

assert(zeroRowsBlock.includes('logProbe'), 'zero-row business finding includes logProbe evidence')
assert(noChangeBlock.includes('logProbe'), 'no-change business finding includes logProbe evidence')
assert(errorBlock.includes('logProbe'), 'DB probe error finding includes logProbe evidence')

assert(app.includes('function networkWatchFindingLogProbeText('), 'frontend defines finding log probe summary')
assert(app.includes('class="monitor-log-probe"'), 'frontend renders log probe summary in Findings')
assert(app.includes('日志链接'), 'frontend summary exposes available log search links')
assert(app.includes('.monitor-log-probe'), 'frontend styles log probe summary')

if (process.exitCode) {
  console.error('\nnetwork-watch log probe verification failed')
  process.exit(process.exitCode)
}

console.log('\nnetwork-watch log probe verification passed')
