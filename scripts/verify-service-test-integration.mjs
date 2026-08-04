import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const port = Number(process.env.SERVICE_TEST_VERIFY_PORT || 18879)
const baseUrl = `http://127.0.0.1:${port}`
const temporaryTestcaseDir = await mkdtemp(path.join(tmpdir(), 'agent-analysis-ui-testcases-'))

function request(route, options = {}) {
  return fetch(`${baseUrl}${route}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  })
}

async function waitForServer() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await request('/api/service-test/preflight')
      if (response.ok) return response.json()
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error('验证服务启动超时')
}

async function waitForTask(id, accepted) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const response = await request(`/api/testcase-execute/status?id=${encodeURIComponent(id)}`)
    assert.equal(response.ok, true, `任务状态接口返回 ${response.status}`)
    const task = await response.json()
    if (accepted.includes(task.status)) return task
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(`任务 ${id} 未进入 ${accepted.join('/')}`)
}

const child = spawn(process.execPath, ['server/index.mjs'], {
  cwd: projectRoot,
  env: {
    ...process.env,
    AGENT_UI_PORT: String(port),
    AGENT_UI_ALLOWED_ORIGINS: '*',
    SERVICE_TEST_EXECUTION_MOCK: '1',
    TESTCASE_EXECUTE_RISK_SUPPLEMENT_LIMIT: '0',
    CURSOR_API_KEY: '',
    OBSIDIAN_TESTCASE_DIR: temporaryTestcaseDir,
    TEST_LIFECYCLE_ROOT: path.join(temporaryTestcaseDir, 'test-lifecycle'),
    MANUAL_TEST_SESSION_ROOT: path.join(temporaryTestcaseDir, 'manual-test-copilot'),
    AGENT_UPLOAD_DIR: path.join(temporaryTestcaseDir, 'agent-uploads'),
    NETWORK_WATCH_WHISTLE_ENABLED: '0',
    NETWORK_WATCH_BRIDGE_PROBE_ENABLED: '0'
  },
  stdio: ['ignore', 'pipe', 'pipe']
})

let stderr = ''
child.stderr.on('data', (chunk) => {
  stderr += String(chunk)
})

try {
  const preflight = await waitForServer()
  assert.equal(typeof preflight.ready, 'boolean')
  assert.equal(Array.isArray(preflight.checks), true)
  assert.equal(preflight.checks.some((item) => item.key === 'skills' && item.required), true)
  assert.equal(preflight.checks.some((item) => item.key === 'skills' && item.detail.includes('v2.0.0')), true)
  assert.equal(preflight.checks.some((item) => item.key === 'submission' && item.ready === false), true)

  const cachedPreflightResponse = await request('/api/service-test/preflight')
  assert.equal(cachedPreflightResponse.ok, true)
  const cachedPreflight = await cachedPreflightResponse.json()
  assert.equal(cachedPreflight.checkedAt, preflight.checkedAt, 'repeated preflight should reuse the cached probe')

  const [refreshAResponse, refreshBResponse] = await Promise.all([
    request('/api/service-test/preflight?refresh=1'),
    request('/api/service-test/preflight?refresh=1')
  ])
  assert.equal(refreshAResponse.ok, true)
  assert.equal(refreshBResponse.ok, true)
  const [refreshA, refreshB] = await Promise.all([refreshAResponse.json(), refreshBResponse.json()])
  assert.equal(refreshA.checkedAt, refreshB.checkedAt, 'concurrent refreshes should share one in-flight probe')

  const invalid = await request('/api/testcase-execute/start', {
    method: 'POST',
    body: JSON.stringify({
      executionEngine: 'service-agent',
      useAppContext: false,
      question: '没有用例文件'
    })
  })
  assert.equal(invalid.status, 400)

  const markdown = [
    '| 用例编号 | 用例标题 | 优先级 | 操作步骤 | 预期结果 |',
    '|---|---|---|---|---|',
    '| BE_VERIFY_001 | 集成验证 | P0 | 调用健康检查 | 返回成功 |'
  ].join('\n')
  const startedResponse = await request('/api/testcase-execute/start', {
    method: 'POST',
    body: JSON.stringify({
      executionEngine: 'service-agent',
      mode: 'smoke',
      environment: 'sit',
      useAppContext: false,
      question: '集成验证',
      attachments: [{
        filename: 'service-test-verify.md',
        mimeType: 'text/markdown',
        dataBase64: Buffer.from(markdown).toString('base64')
      }]
    })
  })
  assert.equal(startedResponse.ok, true)
  const started = await startedResponse.json()
  const awaiting = await waitForTask(started.id, ['awaiting_confirmation', 'error'])
  assert.notEqual(awaiting.status, 'error', awaiting.error || awaiting.message)
  assert.equal(awaiting.engine, 'service-agent')
  assert.equal(awaiting.mode, 'full')
  assert.equal(awaiting.testcaseCount, 1)
  assert.equal(awaiting.pendingAction?.type, 'mock_confirmation')
  assert.equal(existsSync(path.join(awaiting.runDir, 'task.json')), true)
  const persisted = JSON.parse(await readFile(path.join(awaiting.runDir, 'task.json'), 'utf8'))
  assert.equal(persisted.status, 'awaiting_confirmation')
  assert.equal(JSON.stringify(persisted).includes('DB_PASSWORD'), false)

  const resumedResponse = await request(`/api/testcase-execute/${encodeURIComponent(started.id)}/resume`, {
    method: 'POST',
    body: JSON.stringify({ decision: 'continue_readonly' })
  })
  assert.equal(resumedResponse.ok, true)
  await waitForTask(started.id, ['awaiting_confirmation'])

  const cancelledResponse = await request(`/api/testcase-execute/${encodeURIComponent(started.id)}/resume`, {
    method: 'POST',
    body: JSON.stringify({ decision: 'cancel' })
  })
  assert.equal(cancelledResponse.ok, true)
  const cancelled = await cancelledResponse.json()
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(existsSync(path.join(cancelled.runDir, 'service_case_draft.json')), true)

  const structuredMarkdown = [
    '# 混合端测试用例',
    '',
    '## 用户端与前端',
    '',
    '### TC_001 纯用户端页面展示',
    '',
    '- 优先级：P0',
    '- 冒烟标记：是',
    '- 覆盖层：用户端',
    '- 操作步骤：打开页面',
    '- 预期结果：页面展示成功',
    '',
    '### TC_002 服务端主接口',
    '',
    '- 模块/场景：后端/主流程',
    '- 优先级：P0',
    '- 冒烟标记：是',
    '- 覆盖层：后端',
    '- 操作步骤：调用接口',
    '- 预期结果：返回成功',
    '',
    '## 跨模块联动',
    '',
    '### E2E_001 服务端联动主链路',
    '',
    '- 优先级：P0',
    '- 冒烟标记：是',
    '- 覆盖层：用户端、后端',
    '- 操作步骤：触发联动',
    '- 预期结果：服务端状态一致'
  ].join('\n')
  const structuredStartedAt = Date.now()
  const structuredResponse = await request('/api/testcase-execute/start', {
    method: 'POST',
    body: JSON.stringify({
      executionEngine: 'service-agent',
      environment: 'sit',
      useAppContext: false,
      question: '结构化 Markdown 快速范围识别',
      attachments: [{
        filename: 'structured-service-test.md',
        mimeType: 'text/markdown',
        dataBase64: Buffer.from(structuredMarkdown).toString('base64')
      }]
    })
  })
  assert.equal(structuredResponse.ok, true)
  const structuredStarted = await structuredResponse.json()
  const structuredAwaiting = await waitForTask(structuredStarted.id, ['awaiting_confirmation', 'error'])
  assert.notEqual(structuredAwaiting.status, 'error', structuredAwaiting.error || structuredAwaiting.message)
  assert.equal(structuredAwaiting.mode, 'full')
  assert.equal(structuredAwaiting.testcaseCount, 2, 'only cases with backend coverage should enter service execution')
  assert.equal(structuredAwaiting.smokeCaseCount, 2)
  assert.ok(Date.now() - structuredStartedAt < 5_000, 'structured Markdown normalization should finish before the Agent starts')
  const structuredDraft = JSON.parse(await readFile(path.join(structuredAwaiting.runDir, 'service_case_draft.json'), 'utf8'))
  assert.equal(structuredDraft.normalization_review?.requires_ai_reparse, false)
  assert.deepEqual(structuredDraft.cases.map((item) => item.case_id), ['TC_002', 'E2E_001'])
  await request(`/api/testcase-execute/${encodeURIComponent(structuredStarted.id)}/resume`, {
    method: 'POST',
    body: JSON.stringify({ decision: 'cancel' })
  })

  const legacyMarkdown = [
    '# Legacy 执行兼容验证',
    '',
    ...Array.from({ length: 9 }, (_, index) => [
      `### BE_LEGACY_${String(index + 1).padStart(3, '0')} 旧引擎用例 ${index + 1}`,
      '',
      '- 模块/场景：后端/兼容验证',
      '- 优先级：P1',
      '- 操作步骤：检查兼容路径',
      '- 预期结果：旧版批量执行正常完成',
      ''
    ]).flat()
  ].flat().join('\n')
  const legacyResponse = await request('/api/testcase-execute/start', {
    method: 'POST',
    body: JSON.stringify({
      executionEngine: 'legacy',
      provider: 'cursor',
      environment: 'sit',
      useAppContext: false,
      question: [
        '已选择 Markdown 用例：legacy-execution-verify.md',
        '',
        '#### Markdown 原文',
        '```markdown',
        legacyMarkdown,
        '```',
        '',
        '### 用户说明',
        '验证旧版批量执行兼容性'
      ].join('\n')
    })
  })
  assert.equal(legacyResponse.ok, true)
  const legacyStarted = await legacyResponse.json()
  const legacyCompleted = await waitForTask(legacyStarted.id, ['complete', 'error'])
  assert.notEqual(legacyCompleted.status, 'error', legacyCompleted.error || legacyCompleted.message)
  assert.equal(legacyCompleted.engine, 'legacy')
  assert.equal(legacyCompleted.testcaseCount, 9)
  assert.equal(legacyCompleted.batchSize, 8)
  assert.equal(legacyCompleted.batchCount, 2)
  assert.equal(legacyCompleted.result?.meta?.batchSize, 8)
  assert.match(legacyCompleted.result?.meta?.message || '', /并发 4 个进程/)
  assert.equal(existsSync(legacyCompleted.result?.meta?.reportPath || ''), true)

  console.log('service-test integration verification passed')
} finally {
  child.kill('SIGTERM')
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 3000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
  await rm(temporaryTestcaseDir, { recursive: true, force: true })
  if (stderr.trim()) process.stderr.write(stderr)
}
