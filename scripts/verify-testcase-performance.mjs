import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const server = await readFile(new URL('../server/index.mjs', import.meta.url), 'utf8')
const app = await readFile(new URL('../src/App.vue', import.meta.url), 'utf8')

function section(start, end) {
  const from = server.indexOf(start)
  const to = server.indexOf(end, from + start.length)
  assert.notEqual(from, -1, `missing section start: ${start}`)
  assert.notEqual(to, -1, `missing section end: ${end}`)
  return server.slice(from, to)
}

assert.match(server, /TESTCASE_GENERATE_EARLY_GATE_POLL_MS \|\| 2_000/, 'generation artifacts should be scanned every 2 seconds by default')
assert.match(server, /TESTCASE_GENERATE_ARTIFACT_IDLE_MS \|\| 6_000/, 'complete artifacts should use the shortened 6 second stability window')
assert.match(server, /TESTCASE_EXECUTE_BATCH_SIZE \|\| 8/, 'legacy execution should process 8 cases per batch by default')
assert.match(server, /TESTCASE_EXECUTE_CONCURRENCY \|\| 4/, 'legacy execution should use 4 concurrent batches by default')
assert.match(server, /TEST_DATA_REPOSITORY_GIT_CONCURRENCY \|\| 8/, 'repository revision probes should use a bounded default concurrency')

const preflight = section('async function serviceTestPreflight(force = false)', 'function serviceTestInputPathFromQuestion')
assert.match(preflight, /serviceTestPreflightPromise/, 'concurrent preflight requests should share one in-flight probe')
assert.match(preflight, /await Promise\.all\(/, 'independent preflight probes should run concurrently')
assert.match(preflight, /SERVICE_TEST_PREFLIGHT_CACHE_MS/, 'preflight should reuse a bounded cache')

const checkout = section('async function checkoutBranchAppContexts(contexts)', 'function branchForSingleAppContext')
assert.match(checkout, /mapWithConcurrency\(appGroups, concurrency/, 'different repositories should be prepared concurrently')
assert.match(checkout, /groups\.get\(ctx\.app\)/, 'contexts must be grouped by repository to avoid concurrent Git operations in one worktree')

const testDataFacts = section('async function testDataRepositoryFacts(repositories)', 'function buildTestDataPlannerPrompt')
assert.match(testDataFacts, /repositoryIndexes/, 'test-data repository probes should deduplicate resolved paths')
assert.match(testDataFacts, /mapWithConcurrency\(uniqueRepositories, TEST_DATA_REPOSITORY_GIT_CONCURRENCY/, 'test-data Git probes should use bounded concurrency')

const testDataPlanning = section('async function runTestDataPlanningTask(task, config)', 'async function runConfirmedTestDataTask')
assert.match(testDataPlanning, /testDataKnowledgeBase\.searchRag/, 'test-data planning should use the dedicated local Obsidian RAG index')
assert.doesNotMatch(testDataPlanning, /knowledgeBase\.findReuse/, 'test-data planning should not duplicate local retrieval with a second reuse query')
assert.doesNotMatch(testDataPlanning, /resolveAgentWorkspaceContext/, 'local-only test-data planning should not checkout or scan repositories')
assert.doesNotMatch(testDataPlanning, /testDataRepositoryFacts/, 'local-only test-data planning should not probe Git revisions')
assert.match(testDataPlanning, /TEST_DATA_PLANNER_TIMEOUT_MS/, 'test-data planning should use the bounded fast-planner timeout')
assert.match(testDataPlanning, /TEST_DATA_PLANNER_REASONING_EFFORT \|\| 'low'/, 'structured test-data planning should not inherit an xhigh global reasoning setting')
assert.match(testDataPlanning, /ephemeral: true/, 'test-data planning should avoid persistent Codex session overhead')
assert.match(testDataPlanning, /buildLocalKnowledgeTestDataPlan/, 'verified local recipes should bypass the planning agent')

const lifecycleLoader = app.slice(app.indexOf('async function loadTestLifecycleStatus'), app.indexOf('function combinedLifecycleStatus'))
assert.match(lifecycleLoader, /testLifecycleStatusPromise/, 'concurrent lifecycle status requests should share one in-flight request')
assert.match(lifecycleLoader, /TEST_LIFECYCLE_STATUS_CACHE_MS/, 'lifecycle status should reuse a short-lived frontend cache')
assert.match(lifecycleLoader, /testLifecycleStatusRequestId/, 'stale lifecycle responses should not overwrite newer state')
const lifecycleEnsure = app.slice(app.indexOf('async function ensureCurrentTestLifecycle'), app.indexOf('function selectBranchMemoryOption'))
assert.match(lifecycleEnsure, /testLifecycleStatus\.value = ensured/, 'lifecycle ensure should consume the returned full status without another request')
assert.doesNotMatch(lifecycleEnsure, /fetchTestLifecycleStatus\(/, 'lifecycle ensure should not immediately issue a duplicate status request')

const executeStart = section("if (url.pathname === '/api/testcase-execute/start'", "if (req.url === '/api/testcase-generate/start'")
assert.match(executeStart, /const \[ws, preflight\] = await Promise\.all\(/, 'workspace preparation and service preflight should overlap')
assert.ok(executeStart.indexOf('return json(req, res, 200, safeTestcaseExecuteTask(task))') > executeStart.indexOf('void (async () =>'), 'execution start should return the background task without awaiting it')

const executeUiStart = app.slice(app.indexOf("if (testCaseTab.value === 'execute')"), app.indexOf("if (testCaseTab.value === 'knowledge')", app.indexOf("if (testCaseTab.value === 'execute')")))
assert.doesNotMatch(executeUiStart, /runTestRiskAssessment/, 'starting execution should not wait for a duplicate UI-only risk assessment')

console.log('testcase performance checks passed')
