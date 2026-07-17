import assert from 'node:assert/strict'
import {
  buildRiskSupplementalCases,
  buildTestcaseGenerationRiskContext,
  enforceCrossSystemOutcome,
  generatedRiskCoverageFailures,
  generationGateRiskPatterns,
  isCrossServiceTestText
} from '../server/testcase-risk-gates.mjs'

assert.equal(isCrossServiceTestText('motiondata 通过 Dubbo 把运动统计传给 prize'), true)
assert.equal(isCrossServiceTestText('校验页面按钮文案'), false)

const singleRepo = enforceCrossSystemOutcome({
  status: 'pass',
  requiresCrossSystemEvidence: true,
  method: 'lefit-prize 单仓库代码审查',
  evidence: '阈值代码已实现'
})
assert.equal(singleRepo.status, 'risk')

const closed = enforceCrossSystemOutcome({
  status: 'pass',
  requiresCrossSystemEvidence: true,
  method: '双仓库契约审查',
  evidence: 'lefit-motiondata 生产端 distance 字段单位为米，lefit-prize 消费端 DTO 按 double 换算公里并比较阈值'
})
assert.equal(closed.status, 'pass')

const risk = {
  patterns: [{
    patternKey: 'cross_service_numeric_contract',
    patternName: '跨服务数值字段与单位契约',
    score: 0.5,
    requiredCases: ['整数除法或取整不会丢失阈值边界', '生产端可接受的枚举或运动类型不会被消费端过滤']
  }]
}
assert.equal(generationGateRiskPatterns(risk).length, 1)
assert.match(buildTestcaseGenerationRiskContext(risk), /风险补例/)
assert.equal(buildRiskSupplementalCases([], risk).length, 2)

const incomplete = '# 用例\n\n### BE_001 边界\n- 备注：[风险补例:cross_service_numeric_contract]\n- 预期：整数除法或取整不会丢失阈值边界'
assert.equal(generatedRiskCoverageFailures([{ name: 'case.md', type: 'markdown', text: incomplete }], risk).length, 1)

const complete = `${incomplete}\n\n### BE_002 枚举\n- 备注：[风险补例:cross_service_numeric_contract]\n- 预期：生产端可接受的枚举或运动类型不会被消费端过滤`
assert.equal(generatedRiskCoverageFailures([{ name: 'case.md', type: 'markdown', text: complete }], risk).length, 0)

console.log('testcase risk gate checks passed')
