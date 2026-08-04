import { randomBytes } from 'node:crypto'

export const TEST_LIFECYCLE_SCHEMA_VERSION = 1
export const TEST_LIFECYCLE_STAGE_NAMES = [
  'context',
  'caseDesign',
  'data',
  'execution',
  'evidence',
  'defects',
  'report'
]

const STAGE_STATUS = new Set(['pending', 'running', 'complete', 'blocked', 'skipped'])
export const TEST_CASE_RESULTS = ['passed', 'failed', 'blocked', 'not_run', 'needs_confirmation']
export const TEST_ORACLE_SOURCE_TYPES = [
  'prd',
  'tech_doc',
  'user_confirmation',
  'testcase',
  'api_contract',
  'stable_history',
  'independent_calculation',
  'implementation_only'
]

const CASE_RESULT_SET = new Set(TEST_CASE_RESULTS)
const ORACLE_SOURCE_TYPE_SET = new Set(TEST_ORACLE_SOURCE_TYPES)
const ORACLE_CONFIDENCE_SET = new Set(['confirmed', 'provisional', 'unconfirmed', 'disputed'])
const CASE_PRIORITY_SET = new Set(['P0', 'P1', 'P2', 'P3'])
const INDEPENDENT_ORACLE_SOURCE_TYPES = new Set([
  'prd',
  'tech_doc',
  'user_confirmation',
  'api_contract',
  'stable_history',
  'independent_calculation'
])

function compact(value, max = 2000) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function uniqueStrings(values, max = 50) {
  const out = []
  const seen = new Set()
  for (const value of Array.isArray(values) ? values : []) {
    const item = compact(value, 1000)
    if (!item || seen.has(item)) continue
    seen.add(item)
    out.push(item)
    if (out.length >= max) break
  }
  return out
}

function serializableValue(value, fallback) {
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return fallback
  }
}

function structuredList(value, max = 100) {
  return (Array.isArray(value) ? value : [])
    .filter((item) => item !== null && item !== undefined && (typeof item === 'object' || compact(item)))
    .slice(0, max)
    .map((item) => typeof item === 'string' ? compact(item, 4000) : serializableValue(item, {}))
}

function stableContractId(value, prefix, index) {
  const normalized = compact(value, 160).replace(/[^A-Za-z0-9_.-]/g, '_')
  return normalized || `${prefix}_${String(index + 1).padStart(3, '0')}`
}

function normalizeCaseResult(value) {
  const raw = compact(value, 40).toLowerCase()
  const aliases = {
    pass: 'passed',
    success: 'passed',
    fail: 'failed',
    failure: 'failed',
    error: 'failed',
    skip: 'not_run',
    skipped: 'not_run',
    pending: 'not_run',
    risk: 'needs_confirmation',
    unknown: 'needs_confirmation',
    '通过': 'passed',
    '成功': 'passed',
    '失败': 'failed',
    '阻塞': 'blocked',
    '未执行': 'not_run',
    '跳过': 'not_run',
    '待确认': 'needs_confirmation',
    '数据不足': 'needs_confirmation'
  }
  return CASE_RESULT_SET.has(raw) ? raw : aliases[raw] || 'not_run'
}

export function normalizeTestOracles(value) {
  return (Array.isArray(value) ? value : [])
    .filter((item) => item && typeof item === 'object')
    .slice(0, 500)
    .map((item, index) => {
      const sourceType = compact(item.sourceType || item.source_type, 80).toLowerCase()
      const confidence = compact(item.confidence, 40).toLowerCase()
      return {
        oracleId: stableContractId(item.oracleId || item.oracle_id, 'ORACLE', index),
        statement: compact(item.statement || item.expected || item.title, 4000) || `Oracle ${index + 1} requires confirmation`,
        sourceType: ORACLE_SOURCE_TYPE_SET.has(sourceType) ? sourceType : 'testcase',
        sourceRef: compact(item.sourceRef || item.source_ref || item.ref, 2000) || 'legacy-test-context',
        confidence: ORACLE_CONFIDENCE_SET.has(confidence) ? confidence : 'unconfirmed'
      }
    })
}

export function normalizeTestCases(value) {
  return (Array.isArray(value) ? value : [])
    .filter((item) => item && typeof item === 'object')
    .slice(0, 5000)
    .map((item, index) => {
      const priority = compact(item.priority, 20).toUpperCase()
      const observability = item.observability && typeof item.observability === 'object' ? item.observability : {}
      return {
        caseId: stableContractId(item.caseId || item.case_id || item.id, 'TC', index),
        title: compact(item.title || item.name, 1000) || stableContractId(item.caseId || item.case_id || item.id, 'TC', index),
        priority: CASE_PRIORITY_SET.has(priority) ? priority : 'P2',
        layer: compact(item.layer || item.coverage_layer || 'server', 80).toLowerCase(),
        preconditions: structuredList(item.preconditions || item.precondition),
        actions: structuredList(item.actions || item.steps),
        expected: structuredList(item.expected || item.expected_results),
        oracleRefs: uniqueStrings(item.oracleRefs || item.oracle_refs, 100),
        dataRecipe: item.dataRecipe && typeof item.dataRecipe === 'object'
          ? serializableValue(item.dataRecipe, {})
          : item.data_recipe && typeof item.data_recipe === 'object'
            ? serializableValue(item.data_recipe, {})
            : {},
        observability: {
          apis: structuredList(observability.apis || item.api_assertions),
          database: structuredList(observability.database || item.database_assertions),
          redis: structuredList(observability.redis || item.redis_assertions),
          mq: structuredList(observability.mq || item.mq_assertions),
          logs: structuredList(observability.logs || item.log_assertions)
        },
        result: normalizeCaseResult(item.result || item.status)
      }
    })
}

function isoNow() {
  return new Date().toISOString()
}

export function makeLifecycleId() {
  return `tl_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
}

export function normalizeLifecycleId(value) {
  return compact(value, 96).replace(/[^A-Za-z0-9_.-]/g, '_')
}

export function lifecycleRepositories(branchAppContexts = []) {
  return (Array.isArray(branchAppContexts) ? branchAppContexts : [])
    .filter((item) => item && typeof item === 'object')
    .flatMap((item) => {
      const common = {
        app: compact(item.app, 160),
        path: compact(item.path, 1000),
        baseBranch: compact(item.baseBranch || 'master', 400)
      }
      if (item.backendBranch || item.frontendBranch) {
        return [
          item.backendBranch ? { ...common, workBranch: compact(item.backendBranch, 400), layer: 'server' } : null,
          item.frontendBranch ? { ...common, workBranch: compact(item.frontendBranch, 400), layer: 'client' } : null
        ].filter(Boolean)
      }
      return [{
        ...common,
        workBranch: compact(item.workBranch, 400),
        layer: compact(item.layer || 'server', 40)
      }]
    })
    .filter((item) => item.app || item.path || item.workBranch)
}

function comparableText(value) {
  return compact(value, 2000).toLowerCase().replace(/[\s/#?&=._-]+/g, '')
}

function repositoryBranchConflicts(currentRepositories, incomingRepositories) {
  const current = lifecycleRepositories(currentRepositories)
  const incoming = lifecycleRepositories(incomingRepositories)
  for (const next of incoming) {
    const sameRepository = current.find((item) =>
      comparableText(item.app || item.path) === comparableText(next.app || next.path) &&
      comparableText(item.layer) === comparableText(next.layer)
    )
    if (sameRepository?.workBranch && next.workBranch && sameRepository.workBranch !== next.workBranch) return true
  }
  return false
}

export function lifecycleIdentityMatches(context, input = {}) {
  if (!context) return false
  const current = context.requirement || {}
  const incoming = input.requirement && typeof input.requirement === 'object' ? input.requirement : input
  const currentStory = comparableText(current.storyId)
  const incomingStory = comparableText(incoming.storyId || incoming.requirementId)
  if (currentStory && incomingStory) return currentStory === incomingStory

  const currentPrd = comparableText(current.prdUrl)
  const incomingPrd = comparableText(incoming.prdUrl || incoming.url)
  if (currentPrd && incomingPrd) return currentPrd === incomingPrd

  const currentTitle = comparableText(current.title)
  const incomingTitle = comparableText(incoming.title || incoming.requirementTitle)
  if (currentTitle && incomingTitle) {
    const sameTitle = currentTitle === incomingTitle ||
      (Math.min(currentTitle.length, incomingTitle.length) >= 8 && (currentTitle.includes(incomingTitle) || incomingTitle.includes(currentTitle)))
    if (!sameTitle) return false
  }

  return !repositoryBranchConflicts(context.repositories, input.repositories)
}

export function createTestLifecycleContext(input = {}) {
  const timestamp = isoNow()
  const requirement = input.requirement && typeof input.requirement === 'object' ? input.requirement : {}
  const authorization = input.authorization && typeof input.authorization === 'object' ? input.authorization : {}
  const stages = Object.fromEntries(TEST_LIFECYCLE_STAGE_NAMES.map((name) => [name, name === 'context' ? 'complete' : 'pending']))
  for (const [name, status] of Object.entries(input.stages || {})) {
    if (name in stages && STAGE_STATUS.has(status)) stages[name] = status
  }
  return {
    schemaVersion: TEST_LIFECYCLE_SCHEMA_VERSION,
    lifecycleId: normalizeLifecycleId(input.lifecycleId) || makeLifecycleId(),
    status: compact(input.status || 'active', 32),
    source: input.source && typeof input.source === 'object' ? input.source : {},
    requirement: {
      storyId: compact(requirement.storyId, 160),
      title: compact(requirement.title, 300),
      prdUrl: compact(requirement.prdUrl, 1000),
      techDocUrl: compact(requirement.techDocUrl, 1000),
      notes: compact(requirement.notes, 4000)
    },
    environment: ['sit', 'uat', 'prod'].includes(String(input.environment || '').toLowerCase())
      ? String(input.environment).toLowerCase()
      : 'sit',
    repositories: lifecycleRepositories(input.repositories),
    authorization: {
      allowSitWrites: authorization.allowSitWrites === true,
      allowSharedWrites: authorization.allowSharedWrites === true,
      allowMq: authorization.allowMq === true,
      allowDefectSubmit: authorization.allowDefectSubmit === true,
      allowSubmission: authorization.allowSubmission === true
    },
    oracles: normalizeTestOracles(input.oracles),
    cases: normalizeTestCases(input.cases),
    stages,
    artifacts: input.artifacts && typeof input.artifacts === 'object' ? input.artifacts : {},
    openQuestions: uniqueStrings(input.openQuestions),
    createdAt: input.createdAt || timestamp,
    updatedAt: input.updatedAt || timestamp
  }
}

export function mergeTestLifecycleContext(current, patch = {}) {
  const base = createTestLifecycleContext(current || {})
  const requirement = patch.requirement && typeof patch.requirement === 'object'
    ? { ...base.requirement, ...patch.requirement }
    : base.requirement
  const stages = { ...base.stages }
  for (const [name, status] of Object.entries(patch.stages || {})) {
    if (name in stages && STAGE_STATUS.has(status)) stages[name] = status
  }
  return createTestLifecycleContext({
    ...base,
    ...patch,
    lifecycleId: base.lifecycleId,
    requirement,
    repositories: patch.repositories || base.repositories,
    authorization: { ...base.authorization, ...(patch.authorization || {}) },
    oracles: patch.oracles || base.oracles,
    cases: patch.cases || base.cases,
    stages,
    artifacts: { ...base.artifacts, ...(patch.artifacts || {}) },
    openQuestions: patch.openQuestions || base.openQuestions,
    createdAt: base.createdAt,
    updatedAt: undefined
  })
}

export function validateTestLifecycleContext(context) {
  const errors = []
  if (context?.schemaVersion !== TEST_LIFECYCLE_SCHEMA_VERSION) errors.push('schemaVersion must be 1')
  if (!normalizeLifecycleId(context?.lifecycleId)) errors.push('lifecycleId is required')
  if (!['sit', 'uat', 'prod'].includes(context?.environment)) errors.push('environment is invalid')
  for (const name of TEST_LIFECYCLE_STAGE_NAMES) {
    if (!STAGE_STATUS.has(context?.stages?.[name])) errors.push(`stages.${name} is invalid`)
  }
  const oracleIds = new Set()
  for (const [index, oracle] of (Array.isArray(context?.oracles) ? context.oracles : []).entries()) {
    if (!compact(oracle?.oracleId)) errors.push(`oracles[${index}].oracleId is required`)
    if (oracleIds.has(oracle?.oracleId)) errors.push(`oracles[${index}].oracleId must be unique`)
    oracleIds.add(oracle?.oracleId)
    if (!compact(oracle?.statement)) errors.push(`oracles[${index}].statement is required`)
    if (!ORACLE_SOURCE_TYPE_SET.has(oracle?.sourceType)) errors.push(`oracles[${index}].sourceType is invalid`)
    if (!compact(oracle?.sourceRef)) errors.push(`oracles[${index}].sourceRef is required`)
    if (!ORACLE_CONFIDENCE_SET.has(oracle?.confidence)) errors.push(`oracles[${index}].confidence is invalid`)
  }
  const caseIds = new Set()
  for (const [index, testCase] of (Array.isArray(context?.cases) ? context.cases : []).entries()) {
    if (!compact(testCase?.caseId)) errors.push(`cases[${index}].caseId is required`)
    if (caseIds.has(testCase?.caseId)) errors.push(`cases[${index}].caseId must be unique`)
    caseIds.add(testCase?.caseId)
    if (!compact(testCase?.title)) errors.push(`cases[${index}].title is required`)
    if (!CASE_RESULT_SET.has(testCase?.result)) errors.push(`cases[${index}].result is invalid`)
    for (const key of ['apis', 'database', 'redis', 'mq', 'logs']) {
      if (!Array.isArray(testCase?.observability?.[key])) errors.push(`cases[${index}].observability.${key} must be an array`)
    }
  }
  return errors
}

export function evaluateLifecycleDefectGate(context, input = {}) {
  const cases = Array.isArray(context?.cases) ? context.cases : []
  const requestedCaseId = compact(input.caseId || input.testcaseId, 200)
  const defectCandidates = cases.filter((item) => item.result === 'failed' || item.result === 'needs_confirmation')
  const testCase = requestedCaseId
    ? cases.find((item) => item.caseId === requestedCaseId)
    : defectCandidates.length === 1 ? defectCandidates[0] : null
  const caseId = testCase?.caseId || requestedCaseId
  const oracleMap = new Map((Array.isArray(context?.oracles) ? context.oracles : []).map((item) => [item.oracleId, item]))
  const independentOracle = (testCase?.oracleRefs || [])
    .map((id) => oracleMap.get(id))
    .find((oracle) => oracle?.confidence === 'confirmed' && INDEPENDENT_ORACLE_SOURCE_TYPES.has(oracle.sourceType))
  const evidence = compact(input.evidence, 5000)
  const reproduceSteps = compact(input.reproduceSteps || input.reproduce, 3000)
  const requirementId = compact(input.storyId || context?.requirement?.storyId, 200)
  const owner = compact(input.owner, 200)
  const reasons = []
  if (!testCase) reasons.push('case-not-linked')
  else if (!['failed', 'needs_confirmation'].includes(testCase.result)) reasons.push('case-result-not-defect-candidate')
  if (!independentOracle) reasons.push('independent-oracle-missing')
  if (!reproduceSteps) reasons.push('reproduction-missing')
  if (!evidence) reasons.push('evidence-missing')
  if (!requirementId) reasons.push('requirement-missing')
  if (!owner) reasons.push('owner-missing')
  if (input.defectReady !== true) reasons.push('defect-not-confirmed')
  if (context?.authorization?.allowDefectSubmit !== true) reasons.push('defect-submit-not-authorized')
  return {
    ready: reasons.length === 0,
    reasons,
    caseId,
    oracleId: independentOracle?.oracleId || ''
  }
}

export function lifecycleSummary(context) {
  if (!context) return null
  const stages = context.stages || {}
  const completed = TEST_LIFECYCLE_STAGE_NAMES.filter((name) => stages[name] === 'complete').length
  const activeStage = TEST_LIFECYCLE_STAGE_NAMES.find((name) => stages[name] === 'running')
    || TEST_LIFECYCLE_STAGE_NAMES.find((name) => stages[name] === 'blocked')
    || TEST_LIFECYCLE_STAGE_NAMES.find((name) => stages[name] === 'pending')
    || 'report'
  return {
    lifecycleId: context.lifecycleId,
    status: context.status,
    requirementTitle: context.requirement?.title || context.requirement?.storyId || '',
    environment: context.environment,
    activeStage,
    completedStages: completed,
    totalStages: TEST_LIFECYCLE_STAGE_NAMES.length,
    caseCount: Array.isArray(context.cases) ? context.cases.length : 0,
    updatedAt: context.updatedAt
  }
}

export function createManualTestSession({ context, execution, mapping, sessionId }) {
  const timestamp = isoNow()
  const currentStep = {
    id: compact(execution?.currentStepId, 160),
    index: Number(execution?.currentStepIndex || 1),
    title: compact(execution?.currentStepTitle, 500)
  }
  return {
    schemaVersion: TEST_LIFECYCLE_SCHEMA_VERSION,
    sessionId: compact(sessionId, 120) || `manual_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`,
    lifecycleId: normalizeLifecycleId(context?.lifecycleId),
    executionId: compact(execution?.id, 160),
    caseId: compact(execution?.caseId || mapping?.caseId, 200),
    caseTitle: compact(execution?.caseTitle || mapping?.caseTitle, 600),
    caseFile: compact(execution?.caseFile || mapping?.file, 1200),
    requirementId: compact(execution?.requirementId || mapping?.requirementId, 200),
    requirementTitle: compact(execution?.requirementTitle || mapping?.requirementTitle, 600),
    status: compact(execution?.status || 'active', 32),
    testerUserId: compact(execution?.testerUserId, 80),
    userIdRange: execution?.userIdRange || null,
    currentStep,
    steps: Array.isArray(execution?.steps) ? execution.steps : Array.isArray(mapping?.steps) ? mapping.steps : [],
    watchPoints: Array.isArray(execution?.watchPoints) ? execution.watchPoints : Array.isArray(mapping?.watchPoints) ? mapping.watchPoints : [],
    evidence: { events: [], database: [], logs: [], findings: [] },
    defectGate: { ready: false, reasons: ['evidence-not-reviewed'] },
    createdAt: timestamp,
    updatedAt: timestamp
  }
}
