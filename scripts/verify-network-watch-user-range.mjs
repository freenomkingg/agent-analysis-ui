import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const serverPath = path.join(root, 'server', 'index.mjs')
const server = await readFile(serverPath, 'utf8')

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

const autoContextBlock = blockBetween(server, 'async function networkWatchAutoContextMaybeStart()', 'async function startNetworkWatchBridge()')
const evaluatorBlock = blockBetween(server, 'function evaluateNetworkWatchAutoContextDecision(', 'async function getNetworkWatchAutoContextStatus(')
const pickerBlock = blockBetween(server, 'function pickTesterUserIdFromRuntimeParams(', 'function networkWatchEventTime(')

assert(server.includes('const NETWORK_WATCH_TEST_USER_RANGE = { start: 1851901, end: 1851999 }'), 'default test user range is 1851901-1851999')
assert(server.includes('function networkWatchTestUserRange()'), 'server centralizes network-watch test user range')
assert(server.includes('NETWORK_WATCH_TEST_USER_RANGE'), 'test user range can be reused consistently')
assert(server.includes('process.env.NETWORK_WATCH_TEST_USER_RANGE'), 'test user range supports environment override')
assert(server.includes('function isNetworkWatchTestUserId('), 'server defines range membership check')

assert(pickerBlock.includes('isNetworkWatchTestUserId(value, range)'), 'runtime user picker only accepts users inside test range')
assert(!pickerBlock.includes('/^\\d{4,}$/.test(value)'), 'runtime user picker no longer accepts arbitrary numeric IDs')

assert(evaluatorBlock.includes('const userIdRange = networkWatchTestUserRange()'), 'auto context decision reads the configured test user range')
assert(evaluatorBlock.includes('no-in-range-test-user'), 'auto context decision blocks without an in-range tester user')
assert(autoContextBlock.includes('if (!decision.ready) return null'), 'auto context skips execution when shared decision is not ready')
assert(autoContextBlock.includes('testerUserId: detectedTesterUserId'), 'auto context starts execution with the detected in-range tester user')
assert(autoContextBlock.includes('userIdRange,'), 'auto context passes the same test user range downstream')

if (process.exitCode) {
  console.error('\nnetwork-watch user range verification failed')
  process.exit(process.exitCode)
}

console.log('\nnetwork-watch user range verification passed')
