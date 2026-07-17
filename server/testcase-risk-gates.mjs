export const TESTCASE_CHAIN_RISK_PATTERNS = [
  {
    pattern_key: 'cross_service_numeric_contract',
    pattern_name: '跨服务数值字段与单位契约',
    domain: '跨服务/RPC/MQ/数据契约',
    online_owner: '平台联调',
    source_type: 'built-in',
    source_ref: 'cross-service missed coverage review 2026-07-17',
    trigger_condition: '需求通过 Dubbo/RPC/MQ/topic/tag 或上下游服务传递运动、计数、时长、距离、类型、枚举等数值字段。',
    risk_boundary: '必须同时核对生产端原始字段和单位、DTO/消息体契约、消费端换算与取整、阈值单位和枚举映射；单仓库静态实现不能证明跨服务链路通过。',
    test_focus: '米与公里、分钟与小时的单位换算，整数除法导致边界丢失，原始字段与 DTO 字段映射，生产端可接受但消费端过滤的枚举/运动类型，topic/tag 与消息结构一致性。',
    example_case: 'motiondata 生产 distance=9999 米，经 DTO 和消费端换算后不得因整数除法错误满足或错失 prize 的 10 公里阈值。',
    tags: '跨服务,跨系统,Dubbo,RPC,MQ,topic,tag,生产者,消费者,上游,下游,motiondata,prize,字段,单位,米,公里,分钟,小时,DTO,换算,取整,阈值,枚举,类型映射'
  },
  {
    pattern_key: 'derived_snapshot_recompute',
    pattern_name: '派生统计与快照删除重算',
    domain: '统计/缓存/快照/历史数据',
    online_owner: '数据链路',
    source_type: 'built-in',
    source_ref: 'derived aggregate missed coverage review 2026-07-17',
    trigger_condition: '任务或奖励依赖累计值、最大值、历史运动明细、统计快照、缓存、定时汇总或修正任务。',
    risk_boundary: '新增、更新、删除明细都必须使聚合结果一致；删除最大记录、部分明细失效、缓存未失效或历史窗口与任务有效期错位时不能继续使用旧快照。',
    test_focus: '新增/更新/删除后的重算，删除最大记录，缓存和快照失效，修正任务幂等，部分记录删除，历史累计窗口与任务有效期边界。',
    example_case: '用户删除历史最大跑步记录后，累计/最大值快照应重算，不能继续按删除前统计值发放勋章。',
    tags: '派生统计,累计,最大值,快照,缓存,重算,删除,更新,修正任务,历史数据,有效期,时间窗口,运动明细'
  }
]

const REQUIRED_CASES = {
  cross_service_numeric_contract: [
    '米与公里、分钟与小时的原始单位和阈值单位一致',
    '整数除法或取整不会丢失阈值边界',
    '生产端可接受的枚举或运动类型不会被消费端过滤',
    'topic/tag、消息体字段与 Dubbo DTO 契约一致'
  ],
  derived_snapshot_recompute: [
    '新增、更新、删除明细后累计值和快照正确重算',
    '删除最大记录后最大值和奖励资格重新计算',
    '缓存/快照失效与修正任务重复执行保持幂等',
    '历史累计窗口与任务有效期边界一致'
  ]
}

export function testcaseChainRequiredCases(patternKey) {
  return REQUIRED_CASES[String(patternKey || '')] || null
}

export function isCrossServiceTestText(value) {
  return /跨服务|跨系统|上下游|生产者|消费者|生产端|消费端|Dubbo|\bRPC\b|\bMQ\b|RocketMQ|ONS|\btopic\b|\btag\b|消息体|消息监听|消息消费|motiondata|lefit-motiondata|lefit-prize/i.test(String(value || ''))
}

export function specializedTestcaseRiskBoost(patternKey, inputText) {
  if (patternKey === 'cross_service_numeric_contract' && isCrossServiceTestText(inputText)) return 0.38
  if (patternKey === 'derived_snapshot_recompute' && /累计|最大值|历史(?:数据|明细|累计)|统计(?:值|快照|消息)|快照|缓存|重算|修正任务|删除(?:明细|记录)|有效期|时间窗口/i.test(String(inputText || ''))) return 0.34
  return 0
}

function normalizedCoverageText(value) {
  return String(value || '').toLowerCase().replace(/[\s`*_#|:：,，、。；;\/\\()（）\[\]<>《》"'!?！？+-]/g, '')
}

function requirementCovered(requiredCase, caseText) {
  const required = normalizedCoverageText(requiredCase)
  const actual = normalizedCoverageText(caseText)
  if (!required) return true
  if (actual.includes(required)) return true
  const terms = String(requiredCase || '').split(/[、,，；;\/]/).map(normalizedCoverageText).filter((term) => term.length >= 3)
  return terms.length >= 2 && terms.filter((term) => actual.includes(term)).length >= Math.ceil(terms.length * 0.75)
}

export function buildRiskSupplementalCases(cases, testRisk, limit = 8) {
  const existing = Array.isArray(cases) ? cases : []
  const existingText = existing.map((item) => `${item.title || ''}\n${item.markdown || ''}`).join('\n')
  const out = []
  for (const pattern of Array.isArray(testRisk?.patterns) ? testRisk.patterns : []) {
    for (const requiredCase of Array.isArray(pattern?.requiredCases) ? pattern.requiredCases : []) {
      if (requirementCovered(requiredCase, `${existingText}\n${out.map((item) => item.markdown).join('\n')}`)) continue
      const index = out.length + 1
      const id = `BE_RISK_${String(index).padStart(3, '0')}`
      out.push({
        id,
        title: `${id} ${requiredCase}`,
        module: `执行前风险补充 / ${pattern.patternName || pattern.patternKey}`,
        order: existing.length + index,
        requiresCrossSystemEvidence: isCrossServiceTestText(`${pattern.patternKey}\n${pattern.patternName}\n${requiredCase}`),
        markdown: `### ${id} ${requiredCase}\n- 优先级：P1\n- 操作步骤：验证 ${requiredCase}\n- 预期结果：${requiredCase}\n- 备注：[执行前自动补例]`
      })
      if (out.length >= limit) return out
    }
  }
  return out
}

function crossServiceEvidenceNames(value) {
  const text = String(value || '').toLowerCase()
  const names = new Set(text.match(/\blefit-[a-z0-9-]+\b/g) || [])
  if (/motiondata|运动数据/.test(text) && !names.has('lefit-motiondata')) names.add('motiondata')
  if (/\bprize\b|奖品服务|勋章服务|奖励服务/.test(text) && !names.has('lefit-prize')) names.add('prize')
  if (/生产者|生产端|上游|producer/.test(text)) names.add('producer-side')
  if (/消费者|消费端|下游|consumer/.test(text)) names.add('consumer-side')
  return names
}

export function hasCrossSystemClosureEvidence(value) {
  const text = String(value || '')
  const names = crossServiceEvidenceNames(text)
  const hasBothSides = names.size >= 2 || (/(?:生产者|生产端|上游|producer)/i.test(text) && /(?:消费者|消费端|下游|consumer)/i.test(text))
  const hasContract = /字段|field|单位|unit|DTO|契约|contract|topic|tag|消息体|payload|枚举|enum|类型映射|换算|取整|阈值|threshold|端到端|E2E|消费日志/i.test(text)
  return hasBothSides && hasContract
}

export function enforceCrossSystemOutcome(result) {
  if (!result?.requiresCrossSystemEvidence || result.status !== 'pass') return result
  const text = [result.method, result.evidence, result.note].filter(Boolean).join('\n')
  if (hasCrossSystemClosureEvidence(text)) return result
  return { ...result, status: 'risk', note: [result.note, '跨服务证据未同时闭环生产端、消费端及字段/单位/消息契约，禁止按单仓库静态实现判定通过。'].filter(Boolean).join('；') }
}

export function generationGateRiskPatterns(testRisk) {
  const alwaysGate = new Set(['cross_service_numeric_contract', 'derived_snapshot_recompute'])
  return (Array.isArray(testRisk?.patterns) ? testRisk.patterns : [])
    .filter((pattern) => alwaysGate.has(String(pattern?.patternKey || '')) || Number(pattern?.score || 0) >= 0.65)
    .filter((pattern) => Array.isArray(pattern?.requiredCases) && pattern.requiredCases.length)
    .slice(0, 4)
}

export function buildTestcaseGenerationRiskContext(testRisk) {
  const patterns = generationGateRiskPatterns(testRisk)
  if (!patterns.length) return ''
  return [
    '### 生成期风险覆盖门禁（必须落实为正式用例）',
    '以下每一项必须出现在 HTML 与完整 Markdown 的正式测试用例中，不能只写在风险说明、待确认或流程图里。',
    '用例标题或备注必须保留必测项原文，并标注 `[风险补例:<patternKey>]`。',
    ...patterns.flatMap((pattern) => [
      `- ${pattern.patternName || pattern.patternKey}（${pattern.patternKey}）`,
      ...pattern.requiredCases.map((item) => `  - ${item}`)
    ])
  ].join('\n')
}

function formalCaseText(text, type) {
  if (type === 'html') {
    const marker = text.indexOf('id="casePanel"')
    const start = marker >= 0 ? text.lastIndexOf('<section', marker) : -1
    const end = marker >= 0 ? text.indexOf('</main>', marker) : -1
    return start >= 0 ? text.slice(start, end >= 0 ? end : text.length) : ''
  }
  const matches = [...String(text || '').matchAll(/^#{2,6}\s+(?:(?:TC|E2E|FE|BE|API|UI|ADMIN|WEB|H5|APP|SQL|SQ)[_-][A-Za-z0-9_-]+)[^\n]*$/gim)]
  return matches.map((match, index) => text.slice(match.index, matches[index + 1]?.index ?? text.length)).join('\n')
}

export function generatedRiskCoverageFailures(artifacts, testRisk) {
  const failures = []
  for (const artifact of artifacts || []) {
    const caseText = formalCaseText(String(artifact.text || ''), String(artifact.type || '').toLowerCase())
    for (const pattern of generationGateRiskPatterns(testRisk)) {
      const missing = pattern.requiredCases.filter((item) => !requirementCovered(item, caseText))
      const marker = `[风险补例:${pattern.patternKey}]`
      if (missing.length || !caseText.includes(marker)) {
        failures.push(`${artifact.name} 未落实「${pattern.patternName || pattern.patternKey}」：${missing.join('；')}${caseText.includes(marker) ? '' : `；缺少 ${marker}`}`)
      }
    }
  }
  return failures
}
