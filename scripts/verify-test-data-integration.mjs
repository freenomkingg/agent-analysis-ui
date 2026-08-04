import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  buildLocalKnowledgeTestDataPlan,
  enforceTestDataMqEndpoint,
  TEST_DATA_RECIPE_CATALOG
} from '../server/test-data-recipes.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'agent-analysis-ui-test-data-'))
const port = Number(process.env.TEST_DATA_VERIFY_PORT || 18883)
const baseUrl = `http://127.0.0.1:${port}`

const recipeEvidence = {
  analysis: 'IOT_TOPIC_SIT IOT_TOPIC_UAT iot_enter_door_user_history iot_running_history userKey'
}
const recipeTask = { id: 'seed_recipe_verify', environment: 'sit', dataPrefix: 'MKT_AI_RECIPE' }
const recipeKnowledge = { queries: [] }
const recipeOptions = { kbDir: '/tmp/local-kb' }

assert.deepEqual(TEST_DATA_RECIPE_CATALOG.map((item) => item.id), [
  'open-door-mq',
  'treadmill-running-mq',
  'motion-medal-trigger'
])

const openDoorPlan = buildLocalKnowledgeTestDataPlan(
  recipeTask,
  { goal: 'userId=1851904，发送开门消息' },
  recipeKnowledge,
  recipeEvidence,
  recipeOptions
)
assert.equal(openDoorPlan.recipe.id, 'open-door-mq')
assert.equal(openDoorPlan.nodes[0].entry_points[0].url, 'https://sit-api-talos.leoao-inc.com/tool/invoke')
assert.equal(openDoorPlan.nodes[0].entry_points[0].topic, 'IOT_TOPIC_SIT')
assert.equal(openDoorPlan.nodes[0].entry_points[0].tag, 'iot_enter_door_user_history')

const historicalTypoPlan = structuredClone(openDoorPlan)
historicalTypoPlan.nodes[0].entry_points[0].url = 'https://sit-api-talos.leaoao-inc.com/tool/invoke'
historicalTypoPlan.nodes[0].assertions = historicalTypoPlan.nodes[0].assertions.filter((item) => item.actual_path !== 'url')
const guardedHistoricalPlan = enforceTestDataMqEndpoint(historicalTypoPlan)
assert.equal(guardedHistoricalPlan.nodes[0].entry_points[0].url, 'https://sit-api-talos.leoao-inc.com/tool/invoke')
assert.deepEqual(
  guardedHistoricalPlan.nodes[0].assertions.find((item) => item.actual_path === 'url'),
  { actual_path: 'url', expected: 'https://sit-api-talos.leoao-inc.com/tool/invoke' }
)
assert.equal(guardedHistoricalPlan.runtime_contract.mq_endpoint_policy, 'canonical-only')
assert.equal(guardedHistoricalPlan.runtime_contract.normalized_mq_endpoint_count, 1)

const treadmillPlan = buildLocalKnowledgeTestDataPlan(
  recipeTask,
  { goal: 'userId=1806618，userKey=UK1806618，跑步机 10 小时' },
  recipeKnowledge,
  recipeEvidence,
  recipeOptions
)
assert.equal(treadmillPlan.recipe.id, 'treadmill-running-mq')
assert.equal(treadmillPlan.nodes.length, 3)
assert.deepEqual(treadmillPlan.nodes.slice(1).map((node) => node.payload.body.runingTime), ['21600', '14400'])
assert.equal(new Set(treadmillPlan.nodes.slice(1).map((node) => node.payload.body.id)).size, 2)
assert.equal(treadmillPlan.nodes[1].depends_on[0], 'read_motion_baseline_1806618')

const medalPlan = buildLocalKnowledgeTestDataPlan(
  recipeTask,
  { goal: 'userId=1806618，userKey=UK1806618，跑步 1 分钟并触发勋章' },
  recipeKnowledge,
  recipeEvidence,
  recipeOptions
)
assert.equal(medalPlan.recipe.id, 'motion-medal-trigger')
assert.match(medalPlan.nodes[1].cleanup_limitations.join(' '), /多个 user_medal/)
assert.throws(() => buildLocalKnowledgeTestDataPlan(
  recipeTask,
  { goal: 'userId=1806618，跑步机 1 分钟' },
  recipeKnowledge,
  recipeEvidence,
  recipeOptions
), /缺少 userKey/)

function request(route, options = {}) {
  return fetch(`${baseUrl}${route}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  })
}

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await request('/api/test-lifecycle/status')
      if (response.ok) return
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error('测试造数集成验证服务启动超时')
}

async function waitForTask(id, accepted) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const response = await request(`/api/test-data/status?id=${encodeURIComponent(id)}`)
    assert.equal(response.ok, true, `任务状态接口返回 ${response.status}`)
    const task = await response.json()
    if (accepted.includes(task.status)) return task
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
  throw new Error(`测试造数任务 ${id} 未进入 ${accepted.join('/')}`)
}

async function start(environment, storyId) {
  const response = await request('/api/test-data/start', {
    method: 'POST',
    body: JSON.stringify({
      goal: '构造 1 个可验证、可隔离、可清理的营销活动测试对象',
      environment,
      useAppContext: false,
      app: '',
      branch: 'main',
      branchAppContexts: [],
      requirementContext: { storyId, title: '测试造数集成验证' },
      collaborationContext: {
        stableTestData: '固定测试用户 10001',
        changeSummary: '验证测试造数闭环'
      },
      previousContext: {
        analysis: '前序分析确认需要隔离前缀',
        conversation: [{ role: 'user', content: '沿用当前 US 和分支上下文' }]
      }
    })
  })
  const text = await response.text()
  assert.equal(response.ok, true, `启动接口返回 ${response.status}: ${text}`)
  return JSON.parse(text)
}

const child = spawn(process.execPath, ['server/index.mjs'], {
  cwd: projectRoot,
  env: {
    ...process.env,
    AGENT_UI_PORT: String(port),
    AGENT_UI_ALLOWED_ORIGINS: '*',
    TEST_DATA_PLANNER_MOCK: '1',
    TEST_DATA_RUN_ROOT: path.join(temporaryRoot, 'test-data-runs'),
    TEST_LIFECYCLE_ROOT: path.join(temporaryRoot, 'test-lifecycle'),
    MANUAL_TEST_SESSION_ROOT: path.join(temporaryRoot, 'manual-test-copilot'),
    AGENT_UPLOAD_DIR: path.join(temporaryRoot, 'agent-uploads'),
    NETWORK_WATCH_WHISTLE_ENABLED: '0',
    NETWORK_WATCH_BRIDGE_PROBE_ENABLED: '0'
  },
  stdio: ['ignore', 'pipe', 'pipe']
})

let stderr = ''
child.stderr.on('data', (chunk) => { stderr += String(chunk) })

try {
  await waitForServer()

  const recipesResponse = await request('/api/test-data/recipes')
  assert.equal(recipesResponse.ok, true)
  const recipesPayload = await recipesResponse.json()
  assert.equal(recipesPayload.recipes.length, 3)

  const sitStarted = await start('sit', 'US-DATA-SIT')
  assert.match(sitStarted.id, /^seed_/)
  const sitDryRun = await waitForTask(sitStarted.id, ['awaiting_confirmation', 'error'])
  assert.notEqual(sitDryRun.status, 'error', sitDryRun.error || sitDryRun.message)
  assert.equal(sitDryRun.executeAllowed, true)
  assert.equal(sitDryRun.verification.status, 'planned')
  assert.equal(sitDryRun.execution.dryRun, true)
  assert.equal(sitDryRun.contextSnapshot.storyId, 'US-DATA-SIT')
  assert.equal(sitDryRun.contextSnapshot.stableTestData, '固定测试用户 10001')
  assert.equal(sitDryRun.contextSnapshot.previousConversationCount, 1)
  assert.equal(sitDryRun.knowledge.reuseFound, true)
  assert.equal(sitDryRun.knowledge.mode, 'local-obsidian-only')
  assert.match(sitDryRun.knowledge.root, /Desktop\/obsidian\/知识库$/)
  assert.equal(sitDryRun.knowledge.sources.length, 1)
  assert.equal(sitDryRun.knowledge.sources[0].source, 'local_structured_kb')
  assert.equal(typeof sitDryRun.timings.totalElapsedMs, 'number')
  assert.equal(sitDryRun.timings.phases.collecting_context.durationMs >= 0, true)
  assert.equal(sitDryRun.timings.phases.planning.durationMs >= 0, true)
  assert.equal(sitDryRun.planSummary.nodeCount, 1)
  assert.equal(sitDryRun.dataPrefix.startsWith('MKT_AI_'), true)
  for (const key of ['knowledge', 'plan', 'dryRun', 'executionSummary', 'verification', 'rollback']) {
    assert.equal(sitDryRun.artifacts[key].ready, true, `${key} 产物应已生成`)
    assert.equal(existsSync(sitDryRun.artifacts[key].path), true)
  }

  const withoutConfirmation = await request(`/api/test-data/${encodeURIComponent(sitStarted.id)}/execute`, {
    method: 'POST',
    body: JSON.stringify({ confirmed: false })
  })
  assert.equal(withoutConfirmation.status, 400)

  const executeResponse = await request(`/api/test-data/${encodeURIComponent(sitStarted.id)}/execute`, {
    method: 'POST',
    body: JSON.stringify({ confirmed: true, note: '集成测试确认' })
  })
  assert.equal(executeResponse.ok, true)
  const sitComplete = await waitForTask(sitStarted.id, ['complete', 'blocked', 'error'])
  assert.equal(sitComplete.status, 'complete', sitComplete.error || sitComplete.message)
  assert.equal(sitComplete.execution.status, 'success')
  assert.equal(sitComplete.execution.dryRun, false)
  assert.equal(sitComplete.verification.status, 'passed')
  const confirmation = JSON.parse(await readFile(path.join(sitComplete.runDir, 'execution_confirmation.json'), 'utf8'))
  assert.equal(confirmation.confirmed, true)

  const sitLifecycle = await request('/api/test-lifecycle/status').then((response) => response.json())
  assert.equal(sitLifecycle.context.lifecycleId, sitComplete.lifecycleId)
  assert.equal(sitLifecycle.context.stages.data, 'complete')
  assert.equal(sitLifecycle.context.artifacts.testDataTaskId, sitStarted.id)

  const uatStarted = await start('uat', 'US-DATA-UAT')
  const uatDryRun = await waitForTask(uatStarted.id, ['complete', 'error'])
  assert.notEqual(uatDryRun.status, 'error', uatDryRun.error || uatDryRun.message)
  assert.equal(uatDryRun.environment, 'uat')
  assert.equal(uatDryRun.executeAllowed, false)
  assert.equal(uatDryRun.verification.status, 'planned')
  const uatExecute = await request(`/api/test-data/${encodeURIComponent(uatStarted.id)}/execute`, {
    method: 'POST',
    body: JSON.stringify({ confirmed: true })
  })
  assert.equal(uatExecute.status, 409)
  const uatLifecycle = await request('/api/test-lifecycle/status').then((response) => response.json())
  assert.equal(uatLifecycle.context.stages.data, 'skipped')

  const serverSource = await readFile(path.join(projectRoot, 'server', 'index.mjs'), 'utf8')
  const planningSource = serverSource.slice(
    serverSource.indexOf('async function runTestDataPlanningTask'),
    serverSource.indexOf('async function runConfirmedTestDataTask')
  )
  assert.match(planningSource, /testDataKnowledgeBase\.searchRag/)
  assert.doesNotMatch(planningSource, /knowledgeBase\.findReuse/)
  assert.doesNotMatch(planningSource, /resolveAgentWorkspaceContext/)
  assert.match(planningSource, /local-obsidian-only/)
  assert.match(serverSource, /le-test-data-builder/)
  assert.match(serverSource, /normalizeTestDataRollback/)
  assert.match(serverSource, /enforceTestDataMqEndpoint/)
  assert.match(serverSource, /confirmed !== true/)
  assert.doesNotMatch(serverSource, /sit-api-talos\.leaoao-inc\.com/)
  const recipeSource = await readFile(path.join(projectRoot, 'server', 'test-data-recipes.mjs'), 'utf8')
  assert.match(recipeSource, /sit-api-talos\.leoao-inc\.com\/tool\/invoke/)
  assert.doesNotMatch(recipeSource, /sit-api-talos\.leaoao-inc\.com/)
  const builderDir = path.resolve(
    process.env.TEST_DATA_BUILDER_DIR || path.join(homedir(), '.codex', 'skills', 'le-test-data-builder')
  )
  const mqAdapterSource = await readFile(path.join(builderDir, 'scripts', 'execution', 'async_adapter.py'), 'utf8')
  assert.match(mqAdapterSource, /DEFAULT_TALOS_MQ_URL = "https:\/\/sit-api-talos\.leoao-inc\.com\/tool\/invoke"/)
  assert.match(mqAdapterSource, /def resolve_talos_mq_url/)
  assert.doesNotMatch(mqAdapterSource, /sit-api-talos\.leaoao-inc\.com/)
  const appSource = await readFile(path.join(projectRoot, 'src', 'App.vue'), 'utf8')
  assert.match(appSource, /测试造数/)
  assert.match(appSource, /executeCurrentTestData/)
  assert.match(appSource, /testDataTask\.knowledge\.sources/)
  console.log('test-data integration verification passed')
} catch (error) {
  if (stderr) console.error(stderr)
  throw error
} finally {
  child.kill('SIGTERM')
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 3000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
  await rm(temporaryRoot, { recursive: true, force: true })
}
