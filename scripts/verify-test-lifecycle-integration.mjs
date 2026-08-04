import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  createManualTestSession,
  createTestLifecycleContext,
  evaluateLifecycleDefectGate,
  lifecycleIdentityMatches,
  lifecycleSummary,
  mergeTestLifecycleContext,
  normalizeTestCases,
  validateTestLifecycleContext
} from '../server/test-lifecycle.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'agent-analysis-ui-lifecycle-'))
const port = Number(process.env.TEST_LIFECYCLE_VERIFY_PORT || 18882)
const baseUrl = `http://127.0.0.1:${port}`

const context = createTestLifecycleContext({
  lifecycleId: 'tl_verify',
  requirement: { storyId: 'REQ-1', title: '生命周期集成验证' },
  environment: 'sit',
  repositories: [{ app: 'demo-service', path: '/tmp/demo-service', backendBranch: 'feature/verify' }],
  stages: { caseDesign: 'running' }
})
assert.deepEqual(validateTestLifecycleContext(context), [])
assert.equal(context.lifecycleId, 'tl_verify')
assert.equal(context.stages.context, 'complete')
assert.equal(context.stages.caseDesign, 'running')

const merged = mergeTestLifecycleContext(context, {
  stages: { caseDesign: 'complete', execution: 'running' },
  artifacts: { generatedFiles: ['/tmp/testcase.md'] }
})
assert.equal(merged.createdAt, context.createdAt)
assert.equal(merged.stages.caseDesign, 'complete')
assert.equal(merged.stages.execution, 'running')
assert.deepEqual(merged.artifacts.generatedFiles, ['/tmp/testcase.md'])
assert.equal(lifecycleSummary(merged).activeStage, 'execution')

const contracted = createTestLifecycleContext({
  lifecycleId: 'tl_contract',
  requirement: { storyId: 'REQ-1', title: '生命周期集成验证' },
  authorization: { allowDefectSubmit: true },
  oracles: [{
    oracleId: 'ORACLE_001',
    statement: '提交后状态必须成功',
    sourceType: 'prd',
    sourceRef: 'https://example.test/prd/REQ-1',
    confidence: 'confirmed'
  }],
  cases: [{
    caseId: 'TC_001',
    title: '验证主链路',
    priority: 'P0',
    oracleRefs: ['ORACLE_001'],
    observability: { apis: ['/api/verify'] },
    result: 'fail'
  }]
})
assert.equal(contracted.cases[0].result, 'failed')
assert.deepEqual(Object.keys(contracted.cases[0].observability), ['apis', 'database', 'redis', 'mq', 'logs'])
assert.equal(lifecycleIdentityMatches(contracted, { requirement: { storyId: 'REQ-1' } }), true)
assert.equal(lifecycleIdentityMatches(contracted, { requirement: { storyId: 'REQ-2' } }), false)
assert.equal(normalizeTestCases([{ id: 'TC_ALIAS', title: '别名结果', status: '待确认' }])[0].result, 'needs_confirmation')
assert.equal(evaluateLifecycleDefectGate(contracted, {
  caseId: 'TC_001',
  storyId: 'REQ-1',
  owner: 'ou_owner',
  evidence: '接口返回状态与 PRD 不一致',
  reproduceSteps: '1. 提交请求 2. 检查响应',
  defectReady: true
}).ready, true)
assert.ok(evaluateLifecycleDefectGate(contracted, { caseId: 'TC_001' }).reasons.includes('evidence-missing'))

const session = createManualTestSession({
  context: merged,
  execution: {
    id: 'exec_verify',
    caseId: 'TC_001',
    caseTitle: '验证主链路',
    status: 'active',
    currentStepIndex: 2,
    currentStepTitle: '提交请求'
  },
  mapping: { watchPoints: [{ type: 'api', path: '/api/verify' }] }
})
assert.equal(session.lifecycleId, 'tl_verify')
assert.equal(session.executionId, 'exec_verify')
assert.equal(session.currentStep.index, 2)
assert.equal(session.defectGate.ready, false)

const child = spawn(process.execPath, ['server/index.mjs'], {
  cwd: projectRoot,
  env: {
    ...process.env,
    AGENT_UI_PORT: String(port),
    AGENT_UI_ALLOWED_ORIGINS: '*',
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

async function waitForStatus() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/test-lifecycle/status`)
      if (response.ok) return response.json()
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`生命周期状态接口启动超时\n${stderr}`)
}

try {
  const status = await waitForStatus()
  assert.equal(status.ready, true)
  assert.equal(status.context, null)
  assert.equal(status.skills.lifecycle.name, 'le-test-lifecycle-agent')
  assert.equal(status.skills.lifecycle.installedVersion, '1.0.0')
  assert.equal(status.skills.manualCopilot.name, 'le-manual-test-copilot')
  assert.equal(status.skills.manualCopilot.installedVersion, '1.0.0')

  const ensure = async (payload) => {
    const response = await fetch(`${baseUrl}/api/test-lifecycle/ensure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  const first = await ensure({
    requirement: { storyId: 'US-1001', title: '同需求复用' },
    repositories: [{ app: 'demo-service', backendBranch: 'feature/us-1001' }],
    entry: 'workspace'
  })
  const reused = await ensure({
    lifecycleId: first.lifecycleId,
    requirement: { storyId: 'US-1001', title: '同需求复用' },
    repositories: [{ app: 'demo-service', backendBranch: 'feature/us-1001-v2' }],
    entry: 'testcase-generate'
  })
  assert.equal(reused.lifecycleId, first.lifecycleId)
  assert.equal(reused.reused, true)
  assert.equal(reused.ready, true)
  assert.equal(reused.context.lifecycleId, first.lifecycleId)
  assert.equal(reused.summary.lifecycleId, first.lifecycleId)
  assert.equal(reused.skills.lifecycle.ready, true)
  assert.equal(reused.currentPath, path.join(temporaryRoot, 'test-lifecycle', 'current.json'))
  const switched = await ensure({
    lifecycleId: first.lifecycleId,
    requirement: { storyId: 'US-2002', title: '不同需求隔离' },
    repositories: [{ app: 'demo-service', backendBranch: 'feature/us-2002' }],
    entry: 'workspace'
  })
  assert.notEqual(switched.lifecycleId, first.lifecycleId)
  assert.equal(switched.switched, true)

  const serverSource = await readFile(path.join(projectRoot, 'server', 'index.mjs'), 'utf8')
  assert.match(serverSource, /manual_test_session\.json/)
  assert.match(serverSource, /test_context\.json/)
  assert.match(serverSource, /MANUAL_TEST_COPILOT_DIR/)
  assert.match(serverSource, /TEST_LIFECYCLE_AGENT_DIR/)
  assert.match(serverSource, /preloadedContext: previous/)
  assert.match(serverSource, /process\.env\.AGENT_UPLOAD_DIR/)

  const appSource = await readFile(path.join(projectRoot, 'src', 'App.vue'), 'utf8')
  assert.match(appSource, /test-lifecycle-strip/)
  assert.match(appSource, /ensureCurrentTestLifecycle\('testcase-generate'\)/)
  assert.match(appSource, /findRememberedLifecycleId/)
  assert.match(appSource, /testLifecycleStatus\.value = ensured/)
  assert.match(appSource, /testLifecycleStatusPromise/)
  const branchHistorySource = await readFile(path.join(projectRoot, 'src', 'utils', 'branchContextHistory.ts'), 'utf8')
  assert.match(branchHistorySource, /lifecycleId\?: string/)
  console.log('test-lifecycle integration verification passed')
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
