import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const serverPath = new URL('../server/index.mjs', import.meta.url)
const source = await readFile(serverPath, 'utf8')

function extractFunction(name) {
  const match = new RegExp(`^function\\s+${name}\\s*\\(`, 'm').exec(source)
  if (!match) throw new Error(`Function not found: ${name}`)
  const start = match.index
  const open = source.indexOf('{', start)
  if (open < 0) throw new Error(`Function body not found: ${name}`)
  let depth = 0
  let quote = ''
  let escaped = false
  let lineComment = false
  let blockComment = false
  let regex = false
  let regexClass = false
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i]
    const next = source[i + 1]
    if (regex) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '[') {
        regexClass = true
      } else if (ch === ']') {
        regexClass = false
      } else if (ch === '/' && !regexClass) {
        regex = false
      }
      continue
    }
    if (lineComment) {
      if (ch === '\n') lineComment = false
      continue
    }
    if (blockComment) {
      if (ch === '*' && next === '/') {
        blockComment = false
        i += 1
      }
      continue
    }
    if (quote) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === quote) {
        quote = ''
      }
      continue
    }
    if (ch === '/' && next === '/') {
      lineComment = true
      i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      blockComment = true
      i += 1
      continue
    }
    if (ch === '/') {
      let previous = i - 1
      while (previous >= open && /\s/.test(source[previous])) previous -= 1
      if (previous < open || /[(:,=!?&|;{}\[]/.test(source[previous])) {
        regex = true
        regexClass = false
        escaped = false
        continue
      }
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '{') depth += 1
    if (ch === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`Function body was not closed: ${name}`)
}

const functionNames = [
  'compactOneLine',
  'isCrossServiceTestText',
  'crossServiceEvidenceNames',
  'hasCrossSystemClosureEvidence',
  'normalizedRiskCoverageText',
  'isRiskRequirementCovered',
  'buildRiskSupplementalTestcases',
  'splitMarkdownTestCases',
  'generationGateRiskPatterns',
  'buildTestcaseGenerationRiskContext',
  'generatedTestcaseRiskCoverageFailures',
  'isExecutionPreconditionGap',
  'hasExecutionSupportEvidence',
  'hasExecutionNegativeFinding',
  'hasConfirmedExecutionDefect',
  'normalizeCaseExecutionOutcome',
  'normalizeExecutionRiskLevel',
  'normalizeExecutionDefectReadyFlag',
  'executionIssueUncertaintyText',
  'isExecutionIssueUnconfirmed',
  'hasExecutionIssueConfirmedBasis',
  'shouldSubmitExecutionIssue'
]

const context = {
  module: { exports: {} },
  process: { env: {} }
}
vm.createContext(context)
new vm.Script(
  `${functionNames.map(extractFunction).join('\n\n')}
module.exports = { ${functionNames.join(', ')} }`,
  { filename: 'testcase-execution-gates.vm.js' }
).runInContext(context)

const {
  isCrossServiceTestText,
  hasCrossSystemClosureEvidence,
  buildRiskSupplementalTestcases,
  generationGateRiskPatterns,
  buildTestcaseGenerationRiskContext,
  generatedTestcaseRiskCoverageFailures,
  normalizeCaseExecutionOutcome,
  shouldSubmitExecutionIssue
} = context.module.exports

function result(overrides = {}) {
  return {
    id: 'TC-001',
    title: '测试用例',
    module: '模块',
    priority: 'P1',
    status: 'pass',
    method: '静态验证',
    evidence: '',
    note: '',
    issues: [],
    ...overrides
  }
}

const envFailure = normalizeCaseExecutionOutcome(result({
  status: 'fail',
  method: 'Codex CLI 单条执行异常',
  evidence: '执行器执行超时，未配置 Cursor/Codex CLI。',
  note: '该用例因执行器异常未完成。'
}))
assert.equal(envFailure.status, 'skip', '执行器/环境失败应进入未执行/待补测')

const staticSupport = normalizeCaseExecutionOutcome(result({
  status: 'blocked',
  method: '静态代码审查',
  evidence: '静态代码审查通过，接口契约一致，配置存在，支撑核心预期。',
  note: '真实账号和支付宝沙箱仍需人工补测。'
}))
assert.equal(staticSupport.status, 'pass', '有明确静态/契约支撑证据时应通过')

const crossServiceStaticOnly = normalizeCaseExecutionOutcome(result({
  requiresCrossSystemEvidence: true,
  status: 'blocked',
  method: 'lefit-prize 单仓库静态代码审查',
  evidence: 'lefit-prize 代码审查通过，任务阈值校验已实现。'
}))
assert.equal(crossServiceStaticOnly.status, 'risk', '跨服务静态支持缺少生产端/消费端闭环证据时应归为风险，不得转通过')

const crossServiceClosed = normalizeCaseExecutionOutcome(result({
  requiresCrossSystemEvidence: true,
  status: 'pass',
  method: '双仓库契约审查',
  evidence: 'lefit-motiondata 生产端输出 distance 字段，单位为米；lefit-prize 消费端按 double 换算公里并校验阈值，DTO 字段契约一致。'
}))
assert.equal(crossServiceClosed.status, 'pass', '跨服务双端字段与单位契约闭环后应允许通过')
assert.equal(hasCrossSystemClosureEvidence(crossServiceClosed.evidence), true, '应识别双服务契约证据')

assert.equal(isCrossServiceTestText('通过 Dubbo RPC 查询运动统计并由 prize 消费'), true, '应识别 RPC 跨服务文本')
assert.equal(isCrossServiceTestText('校验当前页面按钮文案和置灰状态'), false, '普通单端 UI 用例不应误判为跨服务')

const baseCases = [{
  id: 'BE_001',
  title: 'topic/tag、消息体字段与 Dubbo DTO 契约一致',
  module: '消息契约',
  markdown: '验证 topic/tag、消息体字段与 Dubbo DTO 契约一致'
}]
const supplemental = buildRiskSupplementalTestcases(baseCases, {
  patterns: [{
    patternKey: 'cross_service_numeric_contract',
    patternName: '跨服务数值字段与单位契约',
    testFocus: '生产端和消费端字段单位换算',
    requiredCases: [
      'topic/tag、消息体字段与 Dubbo DTO 契约一致',
      '整数除法或取整不会丢失阈值边界',
      '生产端可接受的枚举或运动类型不会被消费端过滤'
    ]
  }]
}, 8)
assert.equal(supplemental.length, 2, '风险补例应跳过已有覆盖并补充缺失场景')
assert.equal(supplemental[0].id, 'BE_RISK_001', '风险补例应使用稳定、可执行的用例 ID')
assert.equal(supplemental.every((item) => item.requiresCrossSystemEvidence), true, '跨服务风险补例应携带跨系统证据门禁')

const generationRisk = {
  summary: { conclusion: '命中跨服务风险。' },
  patterns: [
    {
      patternKey: 'cross_service_numeric_contract',
      patternName: '跨服务数值字段与单位契约',
      score: 0.52,
      requiredCases: ['整数除法或取整不会丢失阈值边界', '生产端可接受的枚举或运动类型不会被消费端过滤']
    },
    {
      patternKey: 'generic_low_score',
      patternName: '低分泛化规则',
      score: 0.64,
      requiredCases: ['不应进入硬门禁']
    }
  ]
}
assert.deepEqual(
  generationGateRiskPatterns(generationRisk).map((item) => item.patternKey),
  ['cross_service_numeric_contract'],
  '生成期硬门禁应保留专项规则并排除低分泛化规则'
)
assert.match(
  buildTestcaseGenerationRiskContext(generationRisk),
  /\[风险补例:<patternKey>\]/,
  '生成 Prompt 应要求可机器校验的风险补例标记'
)

const incompleteGeneratedMarkdown = `# 用例\n\n### BE_001 整数边界\n- 备注：[风险补例:cross_service_numeric_contract]\n- 预期结果：整数除法或取整不会丢失阈值边界`
assert.equal(
  generatedTestcaseRiskCoverageFailures([{ name: 'case.md', type: 'markdown', text: incompleteGeneratedMarkdown }], generationRisk).length,
  1,
  '生成产物缺少任一风险必测项时应被门禁拦截'
)

const completeGeneratedMarkdown = `${incompleteGeneratedMarkdown}\n\n### BE_002 枚举映射\n- 备注：[风险补例:cross_service_numeric_contract]\n- 预期结果：生产端可接受的枚举或运动类型不会被消费端过滤`
assert.equal(
  generatedTestcaseRiskCoverageFailures([{ name: 'case.md', type: 'markdown', text: completeGeneratedMarkdown }], generationRisk).length,
  0,
  '完整 Markdown 把全部风险项落实为正式用例后应通过门禁'
)

const ambiguousFail = normalizeCaseExecutionOutcome(result({
  status: 'fail',
  method: '代码审查',
  evidence: '代码已实现入口，但缺少后端不可变校验，接口契约不一致。',
  issues: [{
    title: '疑似缺少不可变校验',
    riskLevel: '高风险',
    evidence: '代码已实现入口，但缺少后端不可变校验。',
    analysis: '模型未给出 defectReady 和明确需求依据。',
    evidenceType: '',
    requirementBasis: '',
    defectReady: null
  }]
}))
assert.equal(ambiguousFail.status, 'risk', '未确认失败不能被支持性词误转为通过')

const confirmedIssue = {
  title: '保存接口缺少商户不可变校验',
  riskLevel: '高风险',
  evidence: 'SaveCommand 缺少 merchantId 不可变校验。',
  analysis: '代码实现与技术方案明确要求不一致。',
  reproduce: '调用保存接口修改 merchantId。',
  suggestion: '后端保存入口增加不可变校验。',
  evidenceType: '代码不一致',
  requirementBasis: '技术方案明确要求保存后商户不可修改',
  defectReady: true
}
const confirmedFail = normalizeCaseExecutionOutcome(result({
  status: 'fail',
  method: '代码审查',
  evidence: 'SaveCommand 缺少 merchantId 不可变校验。',
  issues: [confirmedIssue]
}))
assert.equal(confirmedFail.status, 'fail', '确认缺陷应保留失败状态')
assert.equal(shouldSubmitExecutionIssue(confirmedIssue, confirmedFail), true, '确认缺陷应允许报告页提交')

const uncertainIssue = {
  title: '当前仓库无法闭环验证',
  riskLevel: '高风险',
  evidence: '当前仓库无法闭环，需要人工补测。',
  analysis: '风险规则命中。',
  defectReady: false,
  evidenceType: '风险规则',
  requirementBasis: '仅测试用例假设'
}
assert.equal(shouldSubmitExecutionIssue(uncertainIssue, result({ issues: [uncertainIssue] })), false, '测试执行报告中的不确定风险应被缺陷门禁拦截')

const unconfirmedReadyIssue = {
  title: '当前仓库无法闭环验证',
  riskLevel: '高风险',
  evidence: '当前仓库无法闭环，需要人工补测。',
  analysis: '风险规则命中。',
  defectReady: true,
  evidenceType: '代码不一致',
  requirementBasis: '技术方案明确要求保存后商户不可修改'
}
assert.equal(shouldSubmitExecutionIssue(unconfirmedReadyIssue, result({ issues: [unconfirmedReadyIssue] })), false, '带有无法闭环信号的问题即使 defectReady=true 也不能自动提交')

assert.equal(shouldSubmitExecutionIssue(confirmedIssue, confirmedFail), true, '确认缺陷应通过测试执行报告门禁')

console.log('testcase execution gate checks passed')
