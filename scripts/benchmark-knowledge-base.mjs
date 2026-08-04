import path from 'node:path'
import { createKnowledgeBaseService } from '../server/knowledge-base.mjs'

const kbDir = path.resolve(process.env.OBSIDIAN_KB_DIR || '/Users/wangchengjun/Desktop/obsidian/知识库')
const archiveDir = path.resolve(process.env.OBSIDIAN_KB_ARCHIVE_DIR || path.join(kbDir, '_归档重复'))
const ragIndexPath = path.resolve(process.env.KNOWLEDGE_RAG_INDEX_PATH || 'tmp/knowledge-rag-index.json')

const giftCardLedaSit =
  'https://prod-leda-next-designer.leoao-inc.com/?pageId=34a60fda985bd072&referrer=%252Ftemplate-manage&env=sit'
const storeSigninSit =
  'https://sit-h5-app.leoao.com/fit-juice/third-party-signin.html?storeId=11'
const diamondLedaSit = 'https://sit-leboompro-cms.leoao-inc.com/intelligent/leda/441'
const diamondLedaUat = 'https://uat-leboom-pro.leoao-inc.com/leda/441'
const homeTabApi = 'com.lefit.dubbo.cms.api.front.SchemeFrontJsonRpc/getUserScheme'
const homeTabRedis = 'db2@r-bp1rdidon55qftvp1t.redis.rds.aliyuncs.com:6379'
const storeListSit = 'https://sit-scenes-cms.leoao-inc.com/siteList'

const cases = [
  { question: '项目中发放乐币的代码场景有哪些', expected: '乐币发放场景梳理.md' },
  { question: '乐币消耗分库分表怎么查结算统计口径', expected: '乐币消耗与结算.md' },
  { question: '按埋点事件名生成 events 表查询 SQL', expected: '埋点相关的查询格式.md' },
  { question: '对支付宝安心生活接入 PRD 做需求澄清', expected: '支付宝安心生活需求澄清.md' },
  {
    question: 'agent-analysis-ui 与 Obsidian 知识库近期做了哪些优化如何沿用',
    expected: 'agent-analysis-ui与知识库流程优化.md'
  },
  { question: '1851951的乐币消耗查询', expected: '其余事项-id的乐币消耗查询.md' },
  {
    question: '私教自动拉群福利官私教助手CRM SOP流程接口参数',
    expected: 'requirements/2026-05-13-private-coach-auto-group-intake.md'
  },
  {
    question: '后台资源位配置路径总览 Ninja Leboom CMS',
    expected: '代码地图/后台资源位配置路径总览-Ninja-Leboom-CMS.md'
  },
  {
    question: '用户端赠送体验卡-乐搭模板（sit）',
    expected: '测试项目沉淀-配置地址映射.md',
    mustInclude: giftCardLedaSit,
    mustNotInclude: storeSigninSit
  },
  {
    question: '赠送体验卡 leda sit',
    expected: '测试项目沉淀-配置地址映射.md',
    mustInclude: giftCardLedaSit
  },
  {
    question: '体验卡乐搭模版 sit',
    expected: '测试项目沉淀-配置地址映射.md',
    mustInclude: giftCardLedaSit
  },
  {
    question: '模拟门店 团课 私教 平台训练营 签到 sit',
    expected: '测试项目沉淀-配置地址映射.md',
    mustInclude: storeSigninSit
  },
  {
    question: '新增邀请好友任务制活动',
    expected: 'MeterSphere场景模板/运营后台-邀请有奖任务制活动-create.md',
    mustNotInclude: giftCardLedaSit
  },
  {
    question: '首页头图接口',
    expected: 'MeterSphere场景模板/CMS-首页头图资源位-homeTab.md',
    mustInclude: homeTabApi,
    mustNotInclude: [homeTabRedis, '首页头图缓存 Redis']
  },
  {
    question: '金刚位乐搭后台',
    expected: '测试项目沉淀-配置地址映射.md',
    mustInclude: [diamondLedaSit, diamondLedaUat],
    addressCount: 3
  },
  {
    question: '金刚位乐搭后台 uat',
    expected: '测试项目沉淀-配置地址映射.md',
    mustInclude: diamondLedaUat,
    firstAddress: diamondLedaUat,
    addressCount: 3
  },
  {
    question: '门店id',
    expected: '测试项目沉淀-配置地址映射.md',
    mustInclude: storeListSit
  },
  {
    question: '门店ID怎么查',
    expected: '测试项目沉淀-配置地址映射.md',
    mustInclude: storeListSit
  },
  { question: '完全不存在的月球订单查询', expected: '' }
]

const ragCases = [
  { question: '完全不存在的月球订单查询', expectedFound: false },
  { question: '随便问一个没有沉淀的活动问题', expectedFound: false },
  { question: '查一个不存在的 userId 12345678 的火星积分', expectedFound: false },
  {
    question: '首页头图接口',
    expectedFound: true,
    expectedSource: 'MeterSphere场景模板/CMS-首页头图资源位-homeTab.md'
  },
  {
    question: 'agent-analysis-ui 知识库 优化 复用',
    expectedFound: true,
    expectedSource: 'agent-analysis-ui与知识库流程优化.md'
  }
]

const rounds = Number.parseInt(process.env.KB_BENCH_ROUNDS || '3', 10) || 3
const kb = createKnowledgeBaseService({ kbDir, archiveDir, ragIndexPath })
const rows = []
const ragRows = []

for (let round = 0; round < rounds; round++) {
  for (const testCase of cases) {
    const { question, expected, mustInclude, mustNotInclude, firstAddress, addressCount } = testCase
    const started = Date.now()
    const out = await kb.findReuse('', question)
    const sources = out.sourceFiles || (out.sourceFile ? [out.sourceFile] : [])
    const analysis = String(out.analysis || '')
    const requiredIncludes = Array.isArray(mustInclude) ? mustInclude : mustInclude ? [mustInclude] : []
    const requiredExcludes = Array.isArray(mustNotInclude) ? mustNotInclude : mustNotInclude ? [mustNotInclude] : []
    const includesOk = requiredIncludes.every((item) => analysis.includes(item))
    const excludesOk = requiredExcludes.every((item) => !analysis.includes(item))
    const addresses = out.meta?.addressMatches?.map((item) => item.address) ?? []
    const firstAddressOk = firstAddress ? addresses[0] === firstAddress : true
    const addressCountOk = typeof addressCount === 'number' ? addresses.length === addressCount : true
    rows.push({
      question,
      expected,
      found: Boolean(out.found),
      sources,
      ok: (expected ? sources.includes(expected) : !out.found) && includesOk && excludesOk && firstAddressOk && addressCountOk,
      mustInclude,
      mustNotInclude,
      firstAddress,
      addressCount,
      includesOk,
      excludesOk,
      firstAddressOk,
      addressCountOk,
      score: out.meta?.similarity,
      matchType: out.meta?.matchType,
      elapsedMs: out.meta?.elapsedMs,
      wallMs: Date.now() - started
    })
  }
}

for (const testCase of ragCases) {
  const started = Date.now()
  const out = await kb.searchRag(testCase.question, { limit: 5 })
  const sources = out.meta?.sourceFiles ?? []
  ragRows.push({
    question: testCase.question,
    expectedFound: testCase.expectedFound,
    expectedSource: testCase.expectedSource,
    found: Boolean(out.found),
    sources,
    ok:
      Boolean(out.found) === testCase.expectedFound &&
      (!testCase.expectedSource || sources.includes(testCase.expectedSource)),
    score: out.meta?.similarity,
    elapsedMs: out.meta?.elapsedMs,
    wallMs: Date.now() - started
  })
}

const failed = rows.filter((row) => !row.ok)
const failedRag = ragRows.filter((row) => !row.ok)
const avgWall = rows.reduce((sum, row) => sum + row.wallMs, 0) / Math.max(1, rows.length)
const maxWall = rows.reduce((max, row) => Math.max(max, row.wallMs), 0)

console.log(
  JSON.stringify(
    {
      kbDir,
      total: rows.length,
      failed,
      ragTotal: ragRows.length,
      failedRag,
      avgWallMs: Number(avgWall.toFixed(1)),
      maxWallMs: maxWall,
      sample: rows.slice(0, cases.length),
      ragSample: ragRows
    },
    null,
    2
  )
)

if (failed.length || failedRag.length) process.exitCode = 1
