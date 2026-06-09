import { execFileSync } from 'node:child_process'
import path from 'node:path'

function readXmindContentJson(file) {
  const raw = execFileSync('unzip', ['-p', file, 'content.json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return JSON.parse(raw)
}

function attached(topic) {
  return topic?.children?.attached ?? []
}

function normalizeBucketTitle(title) {
  return String(title || '')
    .trim()
    .replace(/（\d+）$/u, '')
    .replace(/\(\d+\)$/u, '')
}

function detectTopicShape(rootTopic) {
  const l1 = attached(rootTopic)
  const l1Titles = l1.map((node) => String(node.title || '').trim()).filter(Boolean)
  const l2Titles = l1.flatMap((node) => attached(node).map((child) => String(child.title || '').trim()))
  const hasPriorityLayer = l2Titles.some((title) => /^P\d(?:\b|（|\()/.test(title))
  const tcTitles = []
  const visit = (node) => {
    const title = String(node?.title || '').trim()
    if (/^TC[-_ ]?\d+/i.test(title)) tcTitles.push(title)
    for (const child of attached(node)) visit(child)
  }
  visit(rootTopic)
  return {
    rootTitle: String(rootTopic?.title || '').trim(),
    topLevelTitles: l1Titles,
    hasPriorityLayer,
    tcSample: tcTitles.slice(0, 6)
  }
}

function summarize(file) {
  const sheets = readXmindContentJson(file)
  const rootTopic = sheets?.[0]?.rootTopic
  if (!rootTopic) {
    throw new Error(`未找到 rootTopic: ${file}`)
  }
  return {
    file: path.resolve(file),
    ...detectTopicShape(rootTopic)
  }
}

const files = process.argv.slice(2)

if (!files.length) {
  console.error('Usage: node scripts/extract-xmind-style-profile.mjs <sample1.xmind> [sample2.xmind ...]')
  process.exit(1)
}

const summaries = files.map(summarize)
const preferredTopLevelBuckets = Array.from(
  new Set(
    summaries.flatMap((item) =>
      item.topLevelTitles
        .map(normalizeBucketTitle)
        .filter((title) => /功能|边界|异常|集成|回归/.test(title))
    )
  )
)

const profile = {
  version: 1,
  profileName: 'generated-from-xmind-samples',
  sourceSamples: summaries.map((item) => item.file),
  rootTitlePattern: '{requirement}-测试用例（{caseCount}条）',
  groupingOrder: ['module', 'scene', 'priority', 'case'],
  preferredTopLevelBuckets:
    preferredTopLevelBuckets.length > 0 ? preferredTopLevelBuckets : ['功能', '边界', '异常', '集成', '回归'],
  caseTitlePattern: '{caseId} {title}',
  nodeStyle: 'mixed',
  stepExpandMode: 'key_only',
  expectedExpandMode: 'key_only',
  fieldVisibility: {
    preconditions: 'node',
    testData: 'node',
    cleanup: 'tail',
    remarks: 'tail',
    smoke: 'inline',
    coverage: 'tail'
  },
  compactFields: ['smoke', 'coverage', 'cleanup', 'remarks'],
  maxNodeTextLength: 24,
  tailSections: ['假设说明', '执行前补充项', '补充说明'],
  sampleSummaries: summaries
}

process.stdout.write(`${JSON.stringify(profile, null, 2)}\n`)
