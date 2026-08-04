export const TEST_DATA_TALOS_MQ_URL = 'https://sit-api-talos.leoao-inc.com/tool/invoke'
const MOTION_SUMMARY_URL = 'https://sit-less.leoao-inc.com/gw/fw/v2/com.lefit.motiondata.api.front.SportHomepageApi/getTotalExerciseRecord'
const RECIPE_VERSION = '1.0.0'
const MAX_RUNNING_SECONDS_PER_MESSAGE = 6 * 60 * 60
const MAX_RUNNING_SECONDS_PER_TASK = 24 * 60 * 60

const SOURCE_FILES = {
  openDoor: '排查手册/勋章前置活动-MQ消息投递模板.md',
  running: '排查手册/勋章前置活动-MQ消息投递模板.md',
  medal: '排查手册/勋章-motiondata-快速执行卡.md',
  medalDetail: '排查手册/指定账号-motiondata真实落库-勋章联动链路.md'
}

export const TEST_DATA_RECIPE_CATALOG = [
  {
    id: 'open-door-mq',
    name: '开门',
    description: '按已验证门禁消息模板发送开门事件',
    prompt: 'userId=，发送开门消息',
    requiredInputs: ['userId']
  },
  {
    id: 'treadmill-running-mq',
    name: '跑步机',
    description: '构造真实跑步 motiondata 上游消息',
    prompt: 'userId=，userKey=，跑步机 1 分钟',
    requiredInputs: ['userId', 'userKey']
  },
  {
    id: 'motion-medal-trigger',
    name: '勋章',
    description: '通过真实跑步链路触发符合条件的运动勋章',
    prompt: 'userId=，userKey=，跑步 1 分钟并触发勋章',
    requiredInputs: ['userId', 'userKey', '目标增量']
  }
].map((recipe) => ({ ...recipe, version: RECIPE_VERSION }))

function shanghaiClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(now).reduce((out, item) => {
    if (item.type !== 'literal') out[item.type] = item.value
    return out
  }, {})
  const day = `${parts.year}-${parts.month}-${parts.day}`
  return { day, dateTime: `${day} ${parts.hour}:${parts.minute}:${parts.second}` }
}

function inputText(context) {
  return [
    String(context?.goal || '').trim(),
    String(context?.collaborationContext?.stableTestData || '').trim()
  ].filter(Boolean).join('\n')
}

function parseUserId(text) {
  const named = text.match(/(?:user\s*id|用户(?:id|ID)?|账号)\s*[:=：,，]?\s*(\d{5,12})(?!\d)/i)
  if (named) return named[1]
  return text.match(/(?<!\d)(\d{5,12})(?!\d)/)?.[1] || ''
}

function parseUserKey(text) {
  return text.match(/user\s*key\s*[:=：]\s*([A-Za-z0-9_-]{3,80})/i)?.[1] || ''
}

function parseStoreId(text, fallback) {
  return text.match(/store\s*id\s*[:=：]\s*(\d{2,12})/i)?.[1] || fallback
}

function parseRunningSeconds(text, fallback = 60) {
  const exact = text.match(/runing\s*time\s*[:=：]\s*(\d{1,8})/i)
  if (exact) return Number(exact[1])
  const duration = text.match(/(\d+(?:\.\d+)?)\s*(小时|分钟|秒)/)
  if (!duration) return fallback
  const amount = Number(duration[1])
  const unit = duration[2]
  return Math.max(1, Math.round(amount * (unit === '小时' ? 3600 : unit === '分钟' ? 60 : 1)))
}

function parseDistanceMeters(text, fallback = 1) {
  const exact = text.match(/distance\s*[:=：]\s*(\d+(?:\.\d+)?)/i)
  const distance = exact || text.match(/(?:距离\s*)?(\d+(?:\.\d+)?)\s*(公里|千米|km|米)/i)
  if (!distance) return fallback
  const amount = Number(distance[1])
  const unit = String(distance[2] || '米').toLowerCase()
  return Math.max(1, Math.round(amount * (['公里', '千米', 'km'].includes(unit) ? 1000 : 1)))
}

function splitRunningSeconds(total) {
  if (!Number.isFinite(total) || total < 1) throw new Error('跑步时长必须大于 0 秒')
  if (total > MAX_RUNNING_SECONDS_PER_TASK) {
    throw new Error('快速跑步配方单次最多增加 24 小时，请缩小目标后分批确认')
  }
  const chunks = []
  let remaining = total
  while (remaining > 0) {
    const seconds = Math.min(MAX_RUNNING_SECONDS_PER_MESSAGE, remaining)
    chunks.push(seconds)
    remaining -= seconds
  }
  return chunks
}

function recipeError(recipe, missing) {
  throw new Error(`快速配方“${recipe.name}”缺少 ${missing}。请按“${recipe.prompt}”补齐后重试。`)
}

function recipeMetadata(recipe, inputs, sourceFiles, verificationSteps) {
  return {
    id: recipe.id,
    name: recipe.name,
    version: recipe.version,
    fast_path: true,
    inputs,
    source_files: sourceFiles,
    verification_steps: verificationSteps
  }
}

function basePlan(task, context, knowledge, recipe) {
  return {
    task_id: task.id,
    environment: String(task.environment || '').toUpperCase(),
    goal: String(context?.goal || '').trim(),
    data_prefix: task.dataPrefix,
    mode: 'dry-run',
    planner_mode: 'local-knowledge-recipe',
    knowledge,
    recipe,
    nodes: []
  }
}

function mqEntry({ name, topic, tag, body, source }) {
  return {
    kind: 'mq',
    name,
    url: TEST_DATA_TALOS_MQ_URL,
    topic,
    tag,
    body,
    delayTime: '0',
    timeout_seconds: 15,
    confidence: 0.98,
    source
  }
}

function mqAssertions(topic, tag) {
  return [
    { actual_path: 'kind', expected: 'mq' },
    { actual_path: 'topic', expected: topic },
    { actual_path: 'tag', expected: tag },
    { actual_path: 'url', expected: TEST_DATA_TALOS_MQ_URL }
  ]
}

export function enforceTestDataMqEndpoint(plan) {
  const next = plan && typeof plan === 'object' ? plan : {}
  let normalizedCount = 0
  next.nodes = (Array.isArray(next.nodes) ? next.nodes : []).map((rawNode) => {
    const node = rawNode && typeof rawNode === 'object' ? { ...rawNode } : rawNode
    const entries = Array.isArray(node?.entry_points) ? node.entry_points : []
    const hasMq = entries.some((entry) => entry?.kind === 'mq')
    if (!hasMq) return node
    node.entry_points = entries.map((rawEntry) => {
      const entry = rawEntry && typeof rawEntry === 'object' ? { ...rawEntry } : rawEntry
      if (entry?.kind !== 'mq') return entry
      if (String(entry.url || '').replace(/\/+$/, '') !== TEST_DATA_TALOS_MQ_URL) normalizedCount += 1
      entry.url = TEST_DATA_TALOS_MQ_URL
      return entry
    })
    node.assertions = [
      ...(Array.isArray(node.assertions) ? node.assertions : [])
        .filter((assertion) => assertion?.actual_path !== 'url'),
      { actual_path: 'url', expected: TEST_DATA_TALOS_MQ_URL }
    ]
    return node
  })
  next.runtime_contract = {
    ...(next.runtime_contract && typeof next.runtime_contract === 'object' ? next.runtime_contract : {}),
    talos_mq_url: TEST_DATA_TALOS_MQ_URL,
    mq_endpoint_policy: 'canonical-only',
    normalized_mq_endpoint_count: normalizedCount
  }
  return next
}

function buildOpenDoorPlan(task, context, knowledge, recipe, kbDir) {
  const text = inputText(context)
  const userIdText = parseUserId(text)
  if (!userIdText) recipeError(recipe, 'userId')
  const environment = String(task.environment || '').toUpperCase()
  const sit = environment === 'SIT'
  const storeId = parseStoreId(text, sit ? '1906' : '4107')
  const clock = shanghaiClock()
  const recordId = `${task.dataPrefix}_${Date.now()}`
  const body = {
    storeId,
    deviceId: task.dataPrefix,
    idxDt: clock.day,
    updatedAt: clock.dateTime,
    userId: Number.isSafeInteger(Number(userIdText)) ? Number(userIdText) : userIdText,
    createdAt: clock.dateTime,
    deviceType: 'MOCK',
    id: recordId,
    lockCode: recordId,
    merchantId: '1'
  }
  const topic = sit ? 'IOT_TOPIC_SIT' : 'IOT_TOPIC_UAT'
  const tag = 'iot_enter_door_user_history'
  const source = `${kbDir}/${SOURCE_FILES.openDoor}`
  const metadata = recipeMetadata(recipe, { userId: userIdText, storeId }, [SOURCE_FILES.openDoor], [
    '查询门禁消费者日志确认消息反序列化和业务处理成功',
    '按 userId + idxDt + merchantId 核验每日幂等结果'
  ])
  const plan = basePlan(task, context, knowledge, metadata)
  plan.nodes.push({
    id: `emit_open_door_event_${userIdText}`,
    depends_on: [],
    entry_points: [mqEntry({ name: '开门快速配方', topic, tag, body, source })],
    preconditions: [
      `目标用户 ${userIdText}`,
      `目标门店 ${storeId}`,
      '正式投递前确认当日 userId + idxDt + merchantId 幂等键'
    ],
    payload: { body },
    retry: { max_attempts: 1, retryable_errors: [] },
    fallback: { enabled: false, db_operations: [] },
    assertions: mqAssertions(topic, tag),
    rollback: [],
    cleanup_limitations: ['已消费 MQ 消息不可撤回；执行后按精确业务 ID 处理可恢复副作用。'],
    status: 'pending'
  })
  return plan
}

function buildMotionPreflightNode(userIdText) {
  return {
    id: `read_motion_baseline_${userIdText}`,
    depends_on: [],
    entry_points: [{
      kind: 'http',
      name: '读取当前运动累计值',
      method: 'POST',
      url: MOTION_SUMMARY_URL,
      headers: { 'Content-Type': 'application/json' },
      timeout_seconds: 15,
      confidence: 0.98
    }],
    preconditions: ['只读预检成功后才允许发送跑步消息'],
    payload: { userId: Number(userIdText) },
    retry: { max_attempts: 1, retryable_errors: [] },
    fallback: { enabled: false, db_operations: [] },
    assertions: [{ actual_path: 'status_code', expected: 200 }],
    rollback: [],
    cleanup_limitations: [],
    status: 'pending'
  }
}

function buildRunningPlan(task, context, knowledge, recipe, kbDir, medalMode) {
  const text = inputText(context)
  const userIdText = parseUserId(text)
  const userKey = parseUserKey(text)
  if (!userIdText) recipeError(recipe, 'userId')
  if (!userKey) recipeError(recipe, 'userKey')
  const environment = String(task.environment || '').toUpperCase()
  const sit = environment === 'SIT'
  const storeId = parseStoreId(text, sit ? '1907' : '4107')
  const totalSeconds = parseRunningSeconds(text)
  const chunks = splitRunningSeconds(totalSeconds)
  const distance = parseDistanceMeters(text)
  const topic = sit ? 'IOT_TOPIC_SIT' : 'IOT_TOPIC_UAT'
  const tag = 'iot_running_history'
  const sourceFiles = medalMode
    ? [SOURCE_FILES.medal, SOURCE_FILES.medalDetail, SOURCE_FILES.running]
    : [SOURCE_FILES.running, SOURCE_FILES.medalDetail]
  const metadata = recipeMetadata(recipe, {
    userId: userIdText,
    userKey,
    storeId,
    runningSeconds: totalSeconds,
    distanceMeters: distance,
    messageCount: chunks.length
  }, sourceFiles, medalMode
    ? [
        '对比执行前后的 motiondata 明细与累计值',
        '等待默认 60 秒延迟窗口后核验 user_medal 实际新增全集',
        '需要 push 时查询 sendMedalPush 日志证据'
      ]
    : [
        '查询 queryUserMotionRecordSummary 核验当天跑步明细',
        '再次查询 getTotalExerciseRecord 核验累计增量'
      ])
  const plan = basePlan(task, context, knowledge, metadata)
  if (sit) plan.nodes.push(buildMotionPreflightNode(userIdText))

  const clock = shanghaiClock()
  const source = `${kbDir}/${SOURCE_FILES.running}`
  chunks.forEach((seconds, index) => {
    const suffix = `${Date.now()}_${index + 1}`
    const outerId = `${task.dataPrefix}_${suffix}`
    const body = {
      distance: String(distance),
      idxDate: clock.day,
      merchantId: '1',
      runingTime: String(seconds),
      ctime: String(Date.now() + index),
      id: outerId,
      cityId: '0',
      storeId,
      mtime: String(Date.now() + index),
      deviceId: `CODEX-${environment}-RUN-${storeId}`,
      userId: userIdText,
      userKey,
      cal: '0'
    }
    const previousId = index > 0 ? `emit_running_event_${userIdText}_${index}` : ''
    plan.nodes.push({
      id: `emit_running_event_${userIdText}_${index + 1}`,
      depends_on: previousId ? [previousId] : (sit ? [`read_motion_baseline_${userIdText}`] : []),
      entry_points: [mqEntry({
        name: medalMode ? '勋章 motiondata 快速配方' : '跑步机快速配方',
        topic,
        tag,
        body,
        source
      })],
      preconditions: [
        `目标用户 ${userIdText} / userKey ${userKey}`,
        `本条增加 ${seconds} 秒，单条不超过 21600 秒`,
        `使用唯一 outerId ${outerId}`,
        ...(medalMode ? ['延迟任务会补发同类型全部已达阈值勋章，不按单个 medalId 过滤'] : [])
      ],
      payload: { body },
      retry: { max_attempts: 1, retryable_errors: [] },
      fallback: { enabled: false, db_operations: [] },
      assertions: mqAssertions(topic, tag),
      rollback: [],
      cleanup_limitations: [
        '跑步消息会增加真实 motiondata 累计；不得通过删除单表假装完整回滚。',
        ...(medalMode ? ['可能联动多个 user_medal 和 push，执行前必须核对全阈值影响。'] : [])
      ],
      status: 'pending'
    })
  })
  return plan
}

function matchedRecipe(goal) {
  if (/(?:勋章|medal)/i.test(goal)) return TEST_DATA_RECIPE_CATALOG[2]
  if (/(?:跑步机|跑步消息|跑步造数|motiondata|运动数据)/i.test(goal)) return TEST_DATA_RECIPE_CATALOG[1]
  if (/(?:开门消息|发.{0,4}开门|门禁消息)/i.test(goal)) return TEST_DATA_RECIPE_CATALOG[0]
  return null
}

function evidenceSupportsRecipe(recipe, rag) {
  const evidence = String(rag?.analysis || '')
  if (recipe.id === 'open-door-mq') {
    return /IOT_TOPIC_(?:SIT|UAT)/.test(evidence) && /iot_enter_door_user_history/.test(evidence)
  }
  return /IOT_TOPIC_(?:SIT|UAT)/.test(evidence) && /iot_running_history/.test(evidence) && /userKey/.test(evidence)
}

export function buildLocalKnowledgeTestDataPlan(task, context, knowledge, rag, options = {}) {
  const goal = String(context?.goal || '').trim()
  const recipe = matchedRecipe(goal)
  if (!recipe) return null
  if (String(task.environment || '').toUpperCase() === 'PROD') {
    throw new Error(`快速配方“${recipe.name}”禁止生成生产写入计划，请切换到 SIT 或 UAT 只读规划`)
  }
  if (!evidenceSupportsRecipe(recipe, rag)) return null
  const kbDir = String(options.kbDir || '').replace(/\/$/, '')
  if (recipe.id === 'open-door-mq') return buildOpenDoorPlan(task, context, knowledge, recipe, kbDir)
  return buildRunningPlan(task, context, knowledge, recipe, kbDir, recipe.id === 'motion-medal-trigger')
}
