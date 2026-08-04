import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  NEWBIE_TRACKING_EVENTS,
  buildTrackingVerificationSql,
  classifyTrackingResults,
  normalizeTrackingDateRange,
  validateTrackingDefinitions
} from '../server/shence-hue.mjs'

assert.equal(NEWBIE_TRACKING_EVENTS.length, 11, 'newbie verification must cover all 11 events')
assert.deepEqual(normalizeTrackingDateRange({ startDate: '2026-07-24', endDate: '2026-07-30' }), {
  startDate: '2026-07-24',
  endDate: '2026-07-30',
  endExclusive: '2026-07-31',
  days: 7
})
assert.throws(
  () => normalizeTrackingDateRange({ startDate: '2026-06-01', endDate: '2026-07-30' }),
  /31 天/,
  'date range must be bounded'
)
assert.throws(
  () => validateTrackingDefinitions([{ event: 'events; DROP TABLE events', requiredProperties: [] }]),
  /事件名不合法/,
  'event names must not allow SQL injection'
)
assert.throws(
  () => validateTrackingDefinitions([{ event: 'newbie_safe', requiredProperties: ['unsafe-column'] }]),
  /不支持核验属性/,
  'property names must be safe identifiers'
)
assert.deepEqual(
  validateTrackingDefinitions([{ event: 'custom_event', label: '自定义事件', requiredProperties: ['custom_property'] }]),
  [{ event: 'custom_event', label: '自定义事件', requiredProperties: ['custom_property'], allowedButtonStatus: [] }],
  'reports may provide safe event and property definitions'
)
assert.throws(
  () => validateTrackingDefinitions([{ event: 'custom_event', requiredProperties: ['event'] }]),
  /不支持核验属性/,
  'reserved aggregate columns must not be accepted as properties'
)

const sql = buildTrackingVerificationSql({ startDate: '2026-07-24', endDate: '2026-07-30' })
assert.match(sql.summarySql, /FROM rawdata\.events/)
assert.match(sql.summarySql, /`date` >= '2026-07-24' AND `date` < '2026-07-31'/)
assert.match(sql.summarySql, /newbie_page_exposure/)
assert.match(sql.summarySql, /newbie_consult_click/)
assert.match(sql.summarySql, /activity_id_missing/)
assert.match(sql.statusSql, /GROUP BY event, button_status/)
assert.doesNotMatch(sql.statusSql, /newbie_challenge_click/, 'enum query should only include button events')

const genericSql = buildTrackingVerificationSql(
  { startDate: '2026-07-30', endDate: '2026-07-30' },
  [{ event: 'homepage_guide_exposure', label: '首页导购曝光', requiredProperties: ['resource_scene', 'merchant_id'] }]
)
assert.match(genericSql.summarySql, /resource_scene_missing/)
assert.match(genericSql.summarySql, /merchant_id_missing/)
assert.equal(genericSql.statusSql, '', 'enum SQL must be omitted when no button_status enum is configured')

const meta = [
  'event',
  'event_count',
  'latest_time',
  'button_status_missing',
  'activity_name_missing',
  'activity_id_missing',
  'content_missing'
].map((name) => ({ name }))
const classified = classifyTrackingResults({
  summaryResult: {
    meta,
    data: [
      ['newbie_page_exposure', 13, '2026-07-30&nbsp;12:00:00.123000000', 13, 13, 13, 13],
      ['newbie_trial_card_click', 5, '2026-07-30 13:00:00', 1, 5, 5, 5],
      ['newbie_consult_click', 7, '2026-07-30 14:00:00', 7, 7, 7, 2]
    ]
  },
  statusResult: {
    meta: [{ name: 'event' }, { name: 'button_status' }, { name: 'value_count' }],
    data: [
      ['newbie_trial_card_click', '立即使用', 3],
      ['newbie_trial_card_click', '未知按钮', 1],
      ['newbie_trial_card_click', null, 1]
    ]
  }
})
assert.equal(classified.results.find((item) => item.event === 'newbie_page_exposure').status, 'pass')
assert.equal(classified.results.find((item) => item.event === 'newbie_page_exposure').latestTime, '2026-07-30 12:00:00.123')
assert.equal(classified.results.find((item) => item.event === 'newbie_trial_card_click').status, 'issue')
assert.equal(classified.results.find((item) => item.event === 'newbie_trial_card_click').invalidButtonStatuses[0].value, '未知按钮')
assert.equal(classified.results.find((item) => item.event === 'newbie_consult_click').propertyIssues[0].property, 'content')
assert.equal(classified.results.find((item) => item.event === 'newbie_challenge_click').status, 'no_data')

const serverSource = await readFile(new URL('../server/index.mjs', import.meta.url), 'utf8')
const hueSource = await readFile(new URL('../server/shence-hue.mjs', import.meta.url), 'utf8')
assert.match(serverSource, /POST \/api\/tracking\/verify/)
assert.match(serverSource, /一键核验全部埋点/)
assert.match(serverSource, /tracking-result-table/)
assert.match(serverSource, /agent-tracking-definitions/)
assert.match(serverSource, /body\.definitions/)
assert.match(serverSource, /readTrackingDefinitions/)
assert.match(serverSource, /未配置已确认埋点事件/)
assert.doesNotMatch(serverSource, /LIMIT 100/i, 'generator rules must default detail SQL to LIMIT 10')
assert.match(serverSource, /LIMIT 10/)
assert.match(serverSource, /http:\/\/127\.0\.0\.1:8787\/api\/tracking\/verify/)
assert.doesNotMatch(serverSource, /SHENCE_HUE_PASSWORD\s*=/, 'server source must not contain Hue credentials')
assert.match(hueSource, /context\.\$data\.execute\(false\)/, 'queries should invoke the Hue API model directly')
assert.doesNotMatch(hueSource, /Execute or CTRL \+ ENTER/, 'queries must not click the Hue execute control')

const riskRules = await readFile(new URL('../config/testcase-risk-rules.md', import.meta.url), 'utf8')
assert.doesNotMatch(riskRules, /LIMIT 100/i)
assert.match(riskRules, /agent-tracking-definitions/)
assert.match(riskRules, /LIMIT 10/)

console.log('tracking verifier checks passed')
