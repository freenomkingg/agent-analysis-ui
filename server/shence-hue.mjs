import { chromium } from 'playwright'

export const NEWBIE_TRACKING_EVENTS = Object.freeze([
  { event: 'newbie_page_exposure', label: '新人专区页面曝光', requiredProperties: [] },
  {
    event: 'newbie_trial_card_exposure',
    label: '体验卡模块曝光',
    requiredProperties: ['button_status'],
    allowedButtonStatus: ['领取体验卡', '预约门店', '立即使用']
  },
  {
    event: 'newbie_trial_card_click',
    label: '体验卡按钮点击',
    requiredProperties: ['button_status'],
    allowedButtonStatus: ['领取体验卡', '预约门店', '立即使用']
  },
  {
    event: 'newbie_group_class_exposure',
    label: '团课模块曝光',
    requiredProperties: ['button_status'],
    allowedButtonStatus: ['去使用']
  },
  {
    event: 'newbie_group_class_click',
    label: '团课按钮点击',
    requiredProperties: ['button_status'],
    allowedButtonStatus: ['去使用']
  },
  {
    event: 'newbie_pt_exposure',
    label: '私教模块曝光',
    requiredProperties: ['button_status'],
    allowedButtonStatus: ['去领取', '去使用']
  },
  {
    event: 'newbie_pt_click',
    label: '私教按钮点击',
    requiredProperties: ['button_status'],
    allowedButtonStatus: ['去领取', '去使用']
  },
  {
    event: 'newbie_challenge_exposure',
    label: '挑战赛模块曝光',
    requiredProperties: ['activity_name', 'activity_id']
  },
  {
    event: 'newbie_challenge_click',
    label: '挑战赛按钮点击',
    requiredProperties: ['activity_name', 'activity_id']
  },
  { event: 'newbie_consult_exposure', label: '咨询模块曝光', requiredProperties: ['content'] },
  { event: 'newbie_consult_click', label: '咨询按钮点击', requiredProperties: ['content'] }
])

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TRACKING_IDENTIFIER_RE = /^\$?[A-Za-z_][A-Za-z0-9_]{0,127}$/
const TRACKING_EVENT_RE = /^[A-Za-z][A-Za-z0-9_]{0,127}$/
const RESERVED_TRACKING_COLUMNS = new Set(['event', 'date', 'time'])

function sqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

function parseIsoDate(value, fieldName) {
  const raw = String(value || '').trim()
  if (!DATE_RE.test(raw)) throw new Error(`${fieldName} 必须是 YYYY-MM-DD 日期`)
  const date = new Date(`${raw}T00:00:00Z`)
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw) {
    throw new Error(`${fieldName} 不是有效日期`)
  }
  return date
}

export function normalizeTrackingDateRange(input = {}) {
  const endRaw = String(input.endDate || '').trim()
  const startRaw = String(input.startDate || '').trim()
  const start = parseIsoDate(startRaw, '开始日期')
  const end = parseIsoDate(endRaw, '结束日期')
  const days = Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1
  if (days < 1) throw new Error('结束日期不能早于开始日期')
  if (days > 31) throw new Error('单次核验最多查询 31 天')
  const endExclusive = new Date(end.getTime() + 86_400_000).toISOString().slice(0, 10)
  return { startDate: startRaw, endDate: endRaw, endExclusive, days }
}

export function validateTrackingDefinitions(definitions = NEWBIE_TRACKING_EVENTS) {
  if (!Array.isArray(definitions) || definitions.length < 1) throw new Error('至少需要配置 1 个埋点事件')
  if (definitions.length > 30) throw new Error('单次最多核验 30 个埋点事件')
  const seen = new Set()
  return definitions.map((item) => {
    const event = String(item?.event || '').trim()
    if (!item || !TRACKING_EVENT_RE.test(event)) {
      throw new Error('埋点事件名不合法')
    }
    if (seen.has(event)) throw new Error(`埋点事件重复：${event}`)
    seen.add(event)
    const requiredProperties = Array.isArray(item.requiredProperties)
      ? [...new Set(item.requiredProperties.map((property) => String(property).trim()))]
      : []
    if (requiredProperties.length > 12) throw new Error(`${event} 的必填属性不能超过 12 个`)
    for (const property of requiredProperties) {
      if (!TRACKING_IDENTIFIER_RE.test(property) || RESERVED_TRACKING_COLUMNS.has(property.toLowerCase())) {
        throw new Error(`不支持核验属性：${property}`)
      }
    }
    const label = String(item.label || event).trim().slice(0, 120) || event
    const allowedButtonStatus = Array.isArray(item.allowedButtonStatus)
      ? [...new Set(item.allowedButtonStatus.map((value) => String(value).trim()).filter(Boolean))]
      : []
    if (allowedButtonStatus.length && !requiredProperties.includes('button_status')) {
      throw new Error(`${event} 配置了按钮枚举但未要求 button_status`)
    }
    if (allowedButtonStatus.length > 20) throw new Error(`${event} 的按钮枚举不能超过 20 个`)
    if (allowedButtonStatus.some((value) => value.length > 80)) throw new Error(`${event} 的按钮枚举值过长`)
    return {
      event,
      label,
      requiredProperties: [...requiredProperties],
      allowedButtonStatus
    }
  })
}

export function buildTrackingVerificationSql(rangeInput, definitions = NEWBIE_TRACKING_EVENTS) {
  const range = normalizeTrackingDateRange(rangeInput)
  const events = validateTrackingDefinitions(definitions)
  const propertyColumns = [...new Set(events.flatMap((item) => item.requiredProperties))]
  if (propertyColumns.length > 24) throw new Error('单次核验的必填属性合计不能超过 24 个')
  const eventList = events.map((item) => sqlString(item.event)).join(', ')
  const dateWhere = `\`date\` >= ${sqlString(range.startDate)} AND \`date\` < ${sqlString(range.endExclusive)}`
  const missingColumns = propertyColumns.map((property) => (
    `SUM(CASE WHEN \`${property}\` IS NULL OR TRIM(CAST(\`${property}\` AS STRING)) = '' THEN 1 ELSE 0 END) AS \`${property}_missing\``
  ))
  const statusEvents = events.filter((item) => item.allowedButtonStatus.length).map((item) => sqlString(item.event)).join(', ')
  const selectColumns = [
    'event',
    'COUNT(*) AS event_count',
    'MAX(`time`) AS latest_time',
    ...missingColumns
  ].join(',\n  ')

  return {
    range,
    summarySql: `SELECT
  ${selectColumns}
FROM rawdata.events
WHERE ${dateWhere}
  AND event IN (${eventList})
GROUP BY event
ORDER BY event`,
    statusSql: statusEvents ? `SELECT
  event,
  button_status,
  COUNT(*) AS value_count
FROM rawdata.events
WHERE ${dateWhere}
  AND event IN (${statusEvents})
GROUP BY event, button_status
ORDER BY event, button_status` : ''
  }
}

function rowsToObjects(queryResult) {
  const columns = Array.isArray(queryResult?.meta)
    ? queryResult.meta.map((item) => String(item?.name || item || ''))
    : []
  const rows = Array.isArray(queryResult?.data) ? queryResult.data : []
  return rows.map((row) => Object.fromEntries(columns.map((name, index) => [name, row[index]])))
}

function numeric(value) {
  const out = Number(value)
  return Number.isFinite(out) ? out : 0
}

function hueText(value) {
  return value == null ? '' : String(value).replace(/&nbsp;|&#160;/gi, ' ').replace(/(\.\d{3})\d+$/, '$1')
}

export function classifyTrackingResults({ summaryResult, statusResult }, definitions = NEWBIE_TRACKING_EVENTS) {
  const events = validateTrackingDefinitions(definitions)
  const summaries = new Map(rowsToObjects(summaryResult).map((row) => [String(row.event), row]))
  const statusRows = rowsToObjects(statusResult)
  const statusesByEvent = new Map()
  for (const row of statusRows) {
    const key = String(row.event || '')
    if (!statusesByEvent.has(key)) statusesByEvent.set(key, [])
    statusesByEvent.get(key).push({ value: row.button_status == null ? '' : String(row.button_status), count: numeric(row.value_count) })
  }

  const results = events.map((definition) => {
    const row = summaries.get(definition.event)
    const count = numeric(row?.event_count)
    const propertyIssues = definition.requiredProperties.map((property) => ({
      property,
      missingCount: numeric(row?.[`${property}_missing`])
    })).filter((item) => item.missingCount > 0)
    const invalidButtonStatuses = (statusesByEvent.get(definition.event) || []).filter((item) => (
      item.value && !definition.allowedButtonStatus.includes(item.value)
    ))
    let status = 'pass'
    let conclusion = '有数据，属性校验通过'
    if (count === 0) {
      status = 'no_data'
      conclusion = '无数据'
    } else if (propertyIssues.length || invalidButtonStatuses.length) {
      status = 'issue'
      const reasons = []
      if (propertyIssues.length) reasons.push('必填属性缺失')
      if (invalidButtonStatuses.length) reasons.push('button_status 存在非法值')
      conclusion = reasons.join('；')
    }
    return {
      ...definition,
      count,
      latestTime: hueText(row?.latest_time),
      propertyIssues,
      invalidButtonStatuses,
      status,
      conclusion
    }
  })

  return {
    results,
    summary: {
      total: results.length,
      passed: results.filter((item) => item.status === 'pass').length,
      noData: results.filter((item) => item.status === 'no_data').length,
      issues: results.filter((item) => item.status === 'issue').length
    }
  }
}

export function shenceHueConfig(env = process.env) {
  return {
    baseUrl: String(env.SHENCE_HUE_BASE_URL || 'https://shence.leoao-inc.com').replace(/\/$/, ''),
    username: String(env.SHENCE_HUE_USERNAME || '').trim(),
    password: String(env.SHENCE_HUE_PASSWORD || ''),
    project: String(env.SHENCE_HUE_PROJECT || 'default').trim(),
    editorId: String(env.SHENCE_HUE_EDITOR_ID || '33752').trim(),
    browserChannel: String(env.SHENCE_HUE_BROWSER_CHANNEL || 'chrome').trim(),
    headless: !/^(0|false|no)$/i.test(String(env.SHENCE_HUE_HEADLESS || '1'))
  }
}

function assertHueConfig(config) {
  if (!config.username || !config.password) {
    throw new Error('神策 Hue 未配置，请在本地 .env 填写 SHENCE_HUE_USERNAME 和 SHENCE_HUE_PASSWORD 后重启服务')
  }
}

async function loginHue(page, config) {
  const editorPath = `/hue4/hue/editor?editor=${encodeURIComponent(config.editorId)}&project=${encodeURIComponent(config.project)}`
  const loginUrl = `${config.baseUrl}/login/index.html?to=${encodeURIComponent(editorPath)}`
  await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  const username = page.getByPlaceholder('请输入用户名')
  const editor = page.locator('.single-snippet-editor.ace_editor').first()
  const destination = await Promise.race([
    username.waitFor({ state: 'visible', timeout: 45_000 }).then(() => 'login'),
    editor.waitFor({ state: 'visible', timeout: 45_000 }).then(() => 'editor')
  ])
  if (destination === 'login') {
    await username.fill(config.username)
    await page.getByPlaceholder('请输入密码').fill(config.password)
    await page.getByRole('button', { name: /登\s*录/ }).click()
  }
  await editor.waitFor({ state: 'visible', timeout: 60_000 })
  if (!new URL(page.url()).pathname.includes('/hue4/hue/editor')) {
    throw new Error('神策登录后未进入 Hue 编辑器')
  }
}

async function runHueSqlViaApi(page, sql) {
  await page.evaluate((value) => {
    const editorElement = document.querySelector('.single-snippet-editor.ace_editor')
    if (!editorElement || !globalThis.ace) throw new Error('未找到 Hue SQL 编辑器')
    globalThis.ace.edit(editorElement).setValue(value, -1)
  }, sql)
  const resultResponse = page.waitForResponse(
    (response) => response.url().includes('/hue4/notebook/api/fetch_result_data') && response.request().method() === 'POST',
    { timeout: 180_000 }
  )
  const waitMs = await page.evaluate(() => {
    const editorElement = document.querySelector('.single-snippet-editor.ace_editor')
    const context = globalThis.ko?.contextFor?.(editorElement)
    const lastExecuted = Number(context?.$data?.lastExecuted?.() || 0)
    return Math.max(0, 1_050 - (Date.now() - lastExecuted))
  })
  if (waitMs) await page.waitForTimeout(waitMs)
  await page.evaluate(() => {
    const editorElement = document.querySelector('.single-snippet-editor.ace_editor')
    const context = globalThis.ko?.contextFor?.(editorElement)
    if (typeof context?.$data?.execute !== 'function') throw new Error('Hue 查询接口模型未就绪')
    context.$data.execute(false)
  })
  const response = await resultResponse
  const payload = await response.json()
  if (!response.ok() || Number(payload?.status) !== 0 || !payload?.result) {
    throw new Error(String(payload?.message || payload?.error || 'Hue SQL 执行失败'))
  }
  return payload.result
}

let verificationInFlight = false

export async function verifyTrackingEvents(rangeInput, definitions = NEWBIE_TRACKING_EVENTS, options = {}) {
  if (verificationInFlight) throw new Error('已有一项埋点核验正在执行，请稍后再试')
  const validatedDefinitions = validateTrackingDefinitions(definitions)
  const { range, summarySql, statusSql } = buildTrackingVerificationSql(rangeInput, validatedDefinitions)
  const config = { ...shenceHueConfig(), ...(options.config || {}) }
  assertHueConfig(config)
  verificationInFlight = true
  let browser
  try {
    browser = await chromium.launch({ headless: config.headless, channel: config.browserChannel || 'chrome' })
    const context = await browser.newContext({ ignoreHTTPSErrors: true })
    const page = await context.newPage()
    await loginHue(page, config)
    const summaryResult = await runHueSqlViaApi(page, summarySql)
    const statusResult = statusSql
      ? await runHueSqlViaApi(page, statusSql)
      : { meta: [], data: [] }
    const classified = classifyTrackingResults({ summaryResult, statusResult }, validatedDefinitions)
    return {
      ok: true,
      executionMode: 'hue_api',
      range: { startDate: range.startDate, endDate: range.endDate, days: range.days },
      checkedAt: new Date().toISOString(),
      ...classified
    }
  } finally {
    verificationInFlight = false
    await browser?.close().catch(() => {})
  }
}

export function verifyNewbieTrackingEvents(rangeInput, options = {}) {
  return verifyTrackingEvents(rangeInput, NEWBIE_TRACKING_EVENTS, options)
}
