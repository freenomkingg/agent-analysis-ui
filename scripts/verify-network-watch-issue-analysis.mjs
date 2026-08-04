import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const [server, app, api] = await Promise.all([
  readFile(path.join(root, 'server', 'index.mjs'), 'utf8'),
  readFile(path.join(root, 'src', 'App.vue'), 'utf8'),
  readFile(path.join(root, 'src', 'api', 'networkWatch.ts'), 'utf8')
])

function assert(condition, message) {
  if (condition) console.log(`✓ ${message}`)
  else {
    console.error(`✗ ${message}`)
    process.exitCode = 1
  }
}

assert(server.includes('async function analyzeNetworkWatchExecutionIssue'), 'server defines testcase-bound issue diagnosis')
assert(server.includes('shouldProbeDatabaseForNetworkWatchIssue'), 'server decides DB probe from generic execution evidence')
assert(server.includes('networkWatchBridgeEventLooksLikeWriteIntent'), 'DB decision considers write traffic')
assert(server.includes('readRequirementCaseMap()'), 'diagnosis loads testcase mapping')
assert(server.includes('redactNetworkWatchObject') && server.includes('redactNetworkWatchText(feedback)'), 'diagnosis redacts evidence and feedback')
assert(server.includes("req.method === 'POST' && analyzeExecutionIssue"), 'server exposes diagnosis route')
assert(server.includes('不要执行会写入业务数据的命令或接口'), 'diagnosis prompt prohibits write operations')
assert(api.includes('export function analyzeNetworkWatchIssue'), 'frontend API exposes diagnosis request')
assert(app.includes('问题反馈与诊断'), 'monitor result panel exposes testcase feedback')
assert(app.includes('analyzeMonitorIssue'), 'monitor feedback invokes diagnosis')
assert(app.includes('v-if="testCaseTab === \'reports\'" class="composer-toolbar'), 'monitor no longer renders legacy bottom composer')

if (process.exitCode) {
  console.error('\nnetwork-watch issue analysis verification failed')
  process.exit(process.exitCode)
}

console.log('\nnetwork-watch issue analysis verification passed')
