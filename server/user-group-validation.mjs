const ENVIRONMENTS = {
  sit: 'https://sit-less.leoao-inc.com',
  uat: 'https://uat-less.leoao-inc.com'
}

const CATALOG_TTL_MS = 5 * 60 * 1000
const VALIDATE_BATCH_SIZE = 50
const VALIDATE_WORKERS = 3
const REQUEST_TIMEOUT_MS = 15_000

function normalizeGroup(item) {
  const id = Number(item?.id)
  if (!Number.isSafeInteger(id) || id <= 0) return null
  return {
    id,
    name: String(item?.instanceName || `分群 ${id}`).trim(),
    description: String(item?.instanceDesc || '').trim(),
    realtimeFlag: Number(item?.realtimeFlag || 0),
    totalNum: Number(item?.totalNum || 0)
  }
}

async function fetchJson(fetchImpl, url, body) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  const text = await response.text()
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(`分群服务返回了无效 JSON（HTTP ${response.status}）`)
  }
  if (!response.ok) {
    throw new Error(data?.message || data?.result?.msg || `分群服务请求失败（HTTP ${response.status}）`)
  }
  return data
}

function environmentUrl(environment, facade, method) {
  const origin = ENVIRONMENTS[environment]
  return `${origin}/gw/fw/v2/com.lefit.dubbo.usrgroup.facade.${facade}/${method}`
}

export function createUserGroupValidationService(options = {}) {
  const fetchImpl = options.fetchImpl || fetch
  const catalogCache = new Map()

  async function loadCatalog(environment) {
    const cached = catalogCache.get(environment)
    if (cached && Date.now() - cached.loadedAt < CATALOG_TTL_MS) return cached.groups

    const data = await fetchJson(
      fetchImpl,
      environmentUrl(environment, 'UsrgroupQueryFacade', 'queryAllUserGroupBasicInfoV1'),
      { filterPfm: false }
    )
    if (!Array.isArray(data)) throw new Error('分群目录返回结构异常')
    const groups = data.map(normalizeGroup).filter(Boolean)
    if (!groups.length) throw new Error('当前环境没有可校验的分群')
    catalogCache.set(environment, { groups, loadedAt: Date.now() })
    return groups
  }

  async function requestValidation(environment, userId, groups) {
    const data = await fetchJson(
      fetchImpl,
      environmentUrl(environment, 'UserGroupReactorApi', 'validate'),
      { userId: String(userId), groupIdList: groups.map((group) => group.id) }
    )
    const result = data?.result
    if (Number(result?.code) !== 0 || !Array.isArray(result?.data)) {
      throw new Error(result?.msg || result?.message || '分群校验失败')
    }
    return result.data
  }

  // 目录中偶尔会残留无法校验的旧分群。二分失败批次，只隔离坏 ID，不丢掉整批结果。
  async function validateBatch(environment, userId, groups) {
    try {
      return { rows: await requestValidation(environment, userId, groups), failedIds: [] }
    } catch (error) {
      if (groups.length === 1) {
        return {
          rows: [],
          failedIds: [groups[0].id],
          errors: [error instanceof Error ? error.message : String(error)]
        }
      }
      const middle = Math.ceil(groups.length / 2)
      const [left, right] = await Promise.all([
        validateBatch(environment, userId, groups.slice(0, middle)),
        validateBatch(environment, userId, groups.slice(middle))
      ])
      return {
        rows: [...left.rows, ...right.rows],
        failedIds: [...left.failedIds, ...right.failedIds],
        errors: [...(left.errors || []), ...(right.errors || [])]
      }
    }
  }

  async function validateEnvironment(environment, userId) {
    const startedAt = Date.now()
    try {
      const groups = await loadCatalog(environment)
      const batches = []
      for (let index = 0; index < groups.length; index += VALIDATE_BATCH_SIZE) {
        batches.push(groups.slice(index, index + VALIDATE_BATCH_SIZE))
      }

      let cursor = 0
      const outputs = []
      async function worker() {
        while (cursor < batches.length) {
          const batch = batches[cursor]
          cursor += 1
          outputs.push(await validateBatch(environment, userId, batch))
        }
      }
      await Promise.all(Array.from({ length: Math.min(VALIDATE_WORKERS, batches.length) }, () => worker()))

      const rows = outputs.flatMap((item) => item.rows)
      const failedIds = [...new Set(outputs.flatMap((item) => item.failedIds))]
      const groupById = new Map(groups.map((group) => [group.id, group]))
      const matched = rows
        .filter((row) => row?.result === true)
        .map((row) => groupById.get(Number(row.groupId)))
        .filter(Boolean)
        .sort((a, b) => b.id - a.id)

      return {
        environment,
        status: failedIds.length ? 'partial' : 'ok',
        catalogCount: groups.length,
        checkedCount: rows.length,
        matchedCount: matched.length,
        unmatchedCount: Math.max(0, rows.length - matched.length),
        failedCount: failedIds.length,
        matched,
        elapsedMs: Date.now() - startedAt
      }
    } catch (error) {
      return {
        environment,
        status: 'error',
        catalogCount: 0,
        checkedCount: 0,
        matchedCount: 0,
        unmatchedCount: 0,
        failedCount: 0,
        matched: [],
        error: error instanceof Error ? error.message : String(error),
        elapsedMs: Date.now() - startedAt
      }
    }
  }

  async function validateUser(userId, environments = ['sit', 'uat']) {
    const normalizedUserId = String(userId ?? '').trim()
    if (!/^[1-9]\d{0,18}$/.test(normalizedUserId)) {
      throw new Error('请输入有效的数字用户 ID')
    }
    const selected = [...new Set(environments)]
      .map((item) => String(item).toLowerCase())
      .filter((item) => Object.hasOwn(ENVIRONMENTS, item))
    if (!selected.length) throw new Error('至少选择一个环境')

    const startedAt = Date.now()
    const results = await Promise.all(selected.map((environment) => validateEnvironment(environment, normalizedUserId)))
    return {
      userId: normalizedUserId,
      checkedAt: new Date().toISOString(),
      elapsedMs: Date.now() - startedAt,
      environments: results
    }
  }

  return { validateUser }
}
