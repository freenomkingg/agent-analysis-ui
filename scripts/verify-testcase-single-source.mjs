import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  TESTCASE_SOURCE_FILENAME,
  parseAndValidateTestcaseSource,
  renderTestcaseArtifactsFromSourceFile
} from '../server/testcase-source-renderer.mjs'
import {
  hasStableTestcaseFlowPanelStructure,
  hasStableTestcaseSqlPanelStructure
} from '../server/testcase-artifact-quality.mjs'
import {
  hasNoFlowEdgesThroughNodes,
  hasNoMergedFlowBranches,
  hasNonOverlappingFlowNodes,
  hasSafeFlowNodeSpacing
} from '../server/testcase-flow-layout.mjs'

const source = {
  schemaVersion: 1,
  meta: {
    title: '单源渲染验证',
    version: 'v1.0',
    generationDate: '2026-08-04',
    summary: '验证结构化用例一次生成三份展示产物',
    modules: ['用户端', '服务端'],
    sources: [
      { type: 'PRD', url: 'https://example.com/prd' },
      { type: '技术文档', url: 'https://example.com/tech' }
    ],
    assumptions: ['测试环境已部署'],
    supplements: ['补充测试账号']
  },
  coverage: ['主流程：覆盖成功闭环', '异常流程：覆盖接口失败', '边界值/等价类：覆盖空值', '状态流转：覆盖成功与失败', '接口契约：覆盖请求响应', '数据一致性：覆盖落库', '回归场景：覆盖历史重复提交', '用户端交互恢复路径：覆盖重试'],
  flow: {
    entry: '用户进入页面',
    clientAction: '提交业务请求',
    decision: '请求是否成功',
    successLabel: '成功',
    successAction: '展示成功状态',
    failureLabel: '失败',
    failureAction: '展示失败并允许重试',
    dataChange: '服务端写入业务状态',
    outcome: '页面刷新最终结果',
    failureOutcome: '记录 traceId 并排查',
    notes: ['用户入口 -> 接口 -> 数据写入 -> 页面回流', '失败分支不得误写成功状态']
  },
  sql: [
    { title: '业务状态核验', description: '按业务键确认状态', statement: 'SELECT id, status FROM demo_order WHERE id = :bizKey;', tone: 'blue' },
    { title: '重复写入核验', description: '确认幂等', statement: 'SELECT biz_key, COUNT(*) AS cnt FROM demo_order WHERE biz_key = :bizKey GROUP BY biz_key;', tone: 'green' }
  ],
  requests: [{
    title: 'DemoApi#create',
    method: 'POST',
    endpoint: '{{gateway}}/rpc/DemoApi/create',
    curl: "curl --location --request POST '{{gateway}}/rpc/DemoApi/create' --header 'Authorization: Bearer {{token}}' --data-raw '{\"bizKey\":\"{{bizKey}}\"}'",
    assertions: ['响应码和业务状态正确', 'demo_order 只写入一条记录']
  }],
  cases: [
    {
      id: 'TC_DEMO_001', title: '成功提交并展示结果', module: '用户端', scenario: '主流程', priority: 'P0', type: '正向', smoke: true, layer: 'frontend',
      preconditions: ['用户已登录'], testData: ['bizKey：唯一值'], steps: ['进入页面并提交', '查询最终状态'], expected: ['请求成功且页面展示处理中', '页面展示完成且数据库状态一致'], cleanup: ['删除测试记录'], notes: ['核心准入用例']
    },
    {
      id: 'TC_DEMO_002', title: '接口失败后可以重试', module: '服务端', scenario: '异常恢复', priority: 'P1', type: '异常', smoke: false, layer: 'backend',
      preconditions: ['可模拟接口失败'], testData: ['traceId：测试值'], steps: ['触发接口失败', '恢复依赖后重试'], expected: ['展示失败提示且不写成功状态', '重试成功且只写一条记录'], cleanup: ['恢复依赖并删除记录'], notes: ['覆盖重试和幂等']
    }
  ],
  mindmap: {
    sections: [
      { text: '需求背景', caseIds: [], children: [{ text: 'PRD：https://example.com/prd', caseIds: [], children: [] }, { text: '技术文档：https://example.com/tech', caseIds: [], children: [] }, { text: '需求简述：验证单源渲染', caseIds: [], children: [] }] },
      { text: '用户端', caseIds: [], children: [{ text: '提交模块', caseIds: [], children: [{ text: '提交页面：提交后展示最终状态', caseIds: [], children: [{ text: '测试点', caseIds: [], children: [{ text: 'P0：成功提交后展示最终状态', caseIds: ['TC_DEMO_001'], children: [] }] }] }] }] },
      { text: '后端', caseIds: [], children: [{ text: '服务端处理', caseIds: [], children: [{ text: '异常恢复：失败后允许安全重试', caseIds: [], children: [{ text: '条件维度', caseIds: [], children: [{ text: '接口失败', caseIds: [], children: [{ text: '测试点', caseIds: [], children: [{ text: 'P1：依赖恢复后重试且保持幂等', caseIds: ['TC_DEMO_002'], children: [] }] }] }] }] }] }] },
      { text: '风险与待确认', caseIds: [], children: [{ text: '测试账号需要执行前补充', caseIds: [], children: [] }] }
    ]
  }
}

const normalized = parseAndValidateTestcaseSource(JSON.stringify(source))
assert.equal(normalized.cases.length, 2)
assert.equal(normalized.meta.sources[0].url, 'https://example.com/prd')

const workDir = await mkdtemp(path.join(tmpdir(), 'testcase-single-source-'))
try {
  await writeFile(path.join(workDir, TESTCASE_SOURCE_FILENAME), JSON.stringify(source, null, 2), 'utf8')
  const rendered = await renderTestcaseArtifactsFromSourceFile(workDir)
  const html = await readFile(path.join(workDir, rendered.names.html), 'utf8')
  const markdown = await readFile(path.join(workDir, rendered.names.markdown), 'utf8')
  const mindmap = await readFile(path.join(workDir, rendered.names.mindmap), 'utf8')

  assert.match(html, /蓝紫|linear-gradient\(135deg,#4338ca/)
  assert.match(html, /\.hero\{border-radius:18px/)
  assert.match(html, /\.main-tabs\{[^}]*border-radius:14px/)
  assert.match(html, /class="main-tabs"/)
  assert.match(html, /class="case-table"/)
  assert.match(html, /<col class="col-steps" style="width:520px">/)
  assert.match(html, /request-grid/)
  assert.equal(hasStableTestcaseFlowPanelStructure(html), true)
  assert.equal(hasStableTestcaseSqlPanelStructure(html), true)
  assert.equal(hasNonOverlappingFlowNodes(html), true)
  assert.equal(hasSafeFlowNodeSpacing(html), true)
  assert.equal(hasNoFlowEdgesThroughNodes(html), true)
  assert.equal(hasNoMergedFlowBranches(html), true)

  assert.match(markdown, /## 流程梳理/)
  assert.match(markdown, /## SQL\/SQ 核验/)
  assert.match(markdown, /## 冒烟聚合/)
  assert.match(markdown, /### TC_DEMO_001 成功提交并展示结果/)
  assert.match(markdown, /- 后置清理:/)

  assert.match(mindmap, /^# 中心主题：单源渲染验证\n\n- 需求背景/m)
  assert.ok(mindmap.indexOf('- 用户端') < mindmap.indexOf('- 后端'))
  assert.ok(mindmap.indexOf('- 后端') < mindmap.indexOf('- 风险与待确认'))
  assert.match(mindmap, /      - 测试点\n        - P0：成功提交后展示最终状态/)
  assert.doesNotMatch(mindmap, /TC_DEMO_|E2E_|模块\/场景|操作步骤|预期结果/)

  const incomplete = structuredClone(source)
  incomplete.mindmap.sections[1].children[0].children[0].children[0].children[0].caseIds = []
  assert.throws(() => parseAndValidateTestcaseSource(JSON.stringify(incomplete)), /脑图层级未覆盖/)
} finally {
  await rm(workDir, { recursive: true, force: true })
}

const server = await readFile(new URL('../server/index.mjs', import.meta.url), 'utf8')
assert.match(server, /const base = TESTCASE_SINGLE_SOURCE_SYSTEM/)
assert.match(server, /renderTestcaseArtifactsFromSourceFile\(workDir\)/)
assert.match(server, /skipIdle: renderedSourceMtimeMs > 0/)
assert.match(server, /不要重复读取完整 skill 或历史 HTML 模板/)

console.log('testcase single-source checks passed')
