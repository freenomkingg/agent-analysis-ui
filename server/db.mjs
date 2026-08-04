/**
 * MySQL：连接信息来自 .env 或本地 profile；库名由请求指定。
 * 预览：INFORMATION_SCHEMA / SELECT … LIMIT。
 * run-select：单条只读 SELECT / WITH…SELECT（服务端校验）。
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { escapeId } from 'mysql2'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = path.resolve(__dirname, '..')

function compactString(value) {
  return String(value ?? '').trim()
}

function parsePort(value, fallback = 3306) {
  const port = Number(value || fallback)
  return Number.isFinite(port) && port > 0 ? port : fallback
}

function normalizeMysqlConfig(raw = {}, source = '') {
  const host = compactString(raw.host || raw.hostname || raw.MYSQL_HOST || raw.DB_HOST)
  const user = compactString(raw.user || raw.username || raw.MYSQL_USER || raw.DB_USER)
  const password =
    raw.password ?? raw.pass ?? raw.MYSQL_PASSWORD ?? raw.DB_PASSWORD ?? ''
  const database = compactString(raw.database || raw.db || raw.schema || raw.name || raw.MYSQL_DATABASE || raw.DB_NAME)
  const port = parsePort(raw.port || raw.MYSQL_PORT || raw.DB_PORT)
  const schemaHints = raw.schemaHints && typeof raw.schemaHints === 'object' && !Array.isArray(raw.schemaHints)
    ? raw.schemaHints
    : {}
  return {
    host,
    user,
    password: password != null ? String(password) : '',
    database,
    port,
    profile: compactString(raw.profile || raw.name || ''),
    source,
    schemaHints
  }
}

function readJsonFile(file) {
  try {
    if (!existsSync(file)) return null
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function mysqlProfilesPath() {
  return path.resolve(
    process.env.MYSQL_PROFILES_PATH ||
      process.env.DB_PROFILES_PATH ||
      path.join(PROJECT_ROOT, 'config', 'db-profiles.local.json')
  )
}

export function mysqlProfileStore() {
  const fromJson = compactString(process.env.MYSQL_PROFILES_JSON || process.env.DB_PROFILES_JSON)
  let parsed = null
  if (fromJson) {
    try {
      parsed = JSON.parse(fromJson)
    } catch {
      parsed = null
    }
  }
  const fromFile = readJsonFile(mysqlProfilesPath())
  const data = parsed || fromFile || {}
  const profilesRaw = data.profiles && typeof data.profiles === 'object' ? data.profiles : data
  const activeProfile = compactString(
    process.env.MYSQL_ACTIVE_PROFILE ||
      process.env.DB_ACTIVE_PROFILE ||
      data.activeProfile ||
      data.activeEnv ||
      process.env.AGENT_UI_ENV ||
      'sit'
  )
  const profiles = {}
  for (const [name, profile] of Object.entries(profilesRaw || {})) {
    if (!profile || typeof profile !== 'object') continue
    const normalized = normalizeMysqlConfig({ ...profile, profile: name }, parsed ? 'MYSQL_PROFILES_JSON' : mysqlProfilesPath())
    if (normalized.host || normalized.user) profiles[name] = normalized
  }
  return { activeProfile, profiles, path: mysqlProfilesPath(), configured: Object.keys(profiles).length > 0 }
}

function legacyMysqlEnvConfig() {
  return normalizeMysqlConfig({
    host: process.env.MYSQL_HOST || process.env.DB_HOST,
    port: process.env.MYSQL_PORT || process.env.DB_PORT,
    user: process.env.MYSQL_USER || process.env.DB_USER,
    password: process.env.MYSQL_PASSWORD || process.env.DB_PASSWORD,
    database: process.env.MYSQL_DATABASE || process.env.DB_NAME || process.env.DATABASE_NAME,
    profile: 'env'
  }, '.env')
}

export function mysqlEnvConfig(options = {}) {
  const store = mysqlProfileStore()
  const requestedProfile = compactString(options.profile)
  const profileName = requestedProfile || store.activeProfile
  const profile = profileName ? store.profiles[profileName] : null
  if (profile) return { ...profile, profile: profileName }
  const legacy = legacyMysqlEnvConfig()
  return { ...legacy, profile: requestedProfile || legacy.profile || 'env' }
}

export function mysqlConfiguredProfiles() {
  const store = mysqlProfileStore()
  const legacy = legacyMysqlEnvConfig()
  const entries = Object.entries(store.profiles).map(([name, cfg]) => ({
    name,
    active: name === store.activeProfile,
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    database: cfg.database,
    source: cfg.source,
    schemaHintCount: Object.keys(cfg.schemaHints || {}).length
  }))
  if (!entries.length && (legacy.host || legacy.user)) {
    entries.push({
      name: 'env',
      active: true,
      host: legacy.host,
      port: legacy.port,
      user: legacy.user,
      database: legacy.database,
      source: legacy.source,
      schemaHintCount: 0
    })
  }
  return {
    activeProfile: store.configured ? store.activeProfile : 'env',
    profilesPath: store.path,
    profiles: entries
  }
}

export function mysqlConfigForDatabase(schema) {
  const target = compactString(schema)
  const store = mysqlProfileStore()
  for (const [name, cfg] of Object.entries(store.profiles)) {
    if (target && cfg.database === target) return { ...cfg, profile: name }
    const hints = cfg.schemaHints || {}
    if (target && Object.values(hints).map(compactString).includes(target)) return { ...cfg, profile: name }
  }
  return mysqlEnvConfig()
}

export function mysqlConfigForTable(table) {
  const safeTable = compactString(table)
  if (!safeTable) return mysqlEnvConfig()
  const store = mysqlProfileStore()
  for (const [name, cfg] of Object.entries(store.profiles)) {
    const hinted = compactString(cfg.schemaHints?.[safeTable])
    if (hinted) return { ...cfg, database: hinted, profile: name }
  }
  return mysqlEnvConfig()
}

/** 能否尝试 TCP 登录 */
export function canMysqlConnect(c) {
  return Boolean(c.host && c.user)
}

/** .env 是否指定了默认 schema（连接时可带上，非必填） */
export function hasMysqlDatabase(c) {
  return Boolean(String(c.database || '').trim())
}

/**
 * 请求参数里的 schema 名：交给服务端占位符绑定；额外禁止引号、反引号、空白与空字节。
 */
export function assertSafeSchemaName(name) {
  const s = String(name || '').trim()
  if (!s || s.length > 64) throw new Error('库名长度须为 1–64')
  if (/[\0`'"\s]/.test(s)) throw new Error('库名含非法字符')
  return s
}

/** URL / 查询参数里的表名：仅字母数字下划线 */
export function assertSafeTableName(name) {
  const s = String(name || '').trim()
  if (!/^[a-zA-Z0-9_]{1,64}$/.test(s)) {
    throw new Error('表名仅允许字母、数字、下划线，长度 1–64')
  }
  return s
}

export function clampLimit(n, fallback = 50) {
  const x = Number(n)
  if (!Number.isFinite(x)) return fallback
  return Math.min(200, Math.max(1, Math.floor(x)))
}

export async function withMysqlConnection(config, fn) {
  const mysql = await import('mysql2/promise')
  const opts = {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    connectTimeout: 10000
  }
  if (hasMysqlDatabase(config)) opts.database = config.database.trim()
  const conn = await mysql.createConnection(opts)
  try {
    return await fn(conn)
  } finally {
    await conn.end()
  }
}

export async function mysqlStatus(config) {
  if (!canMysqlConnect(config)) {
    return {
      configured: false,
      message:
        '请在 agent-analysis-ui/.env 中配置 MYSQL_HOST、MYSQL_USER、MYSQL_PASSWORD（MYSQL_PORT 默认 3306）。库名可在界面「加载库列表」中选择；可选 MYSQL_DATABASE 作为默认选中项。'
    }
  }
  try {
    return await withMysqlConnection(config, async (conn) => {
      const [rows] = await conn.query('SELECT VERSION() AS version, DATABASE() AS db')
      const row = rows[0] || {}
      const sessionDb = String(row.db || '').trim()
      const defaultDb = sessionDb || String(config.database || '').trim()
      return {
        configured: true,
        connected: true,
        version: String(row.version || ''),
        database: defaultDb || '(未指定默认库，请在界面选择库名)'
      }
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return {
      configured: true,
      connected: false,
      error: msg
    }
  }
}

/** 当前账号可见的全部 schema（用于界面下拉切换） */
export async function mysqlListSchemas(config) {
  if (!canMysqlConnect(config)) {
    throw new Error('请先配置 MYSQL_HOST、MYSQL_USER')
  }
  return withMysqlConnection(config, async (conn) => {
    const [rows] = await conn.query(
      'SELECT SCHEMA_NAME AS name FROM INFORMATION_SCHEMA.SCHEMATA ORDER BY SCHEMA_NAME'
    )
    return rows.map((r) => String(r.name))
  })
}

export async function mysqlListTables(config, schema) {
  const sch = assertSafeSchemaName(schema)
  if (!canMysqlConnect(config)) {
    throw new Error('请先配置 MYSQL_HOST、MYSQL_USER')
  }
  return withMysqlConnection(config, async (conn) => {
    const [rows] = await conn.query(
      'SELECT TABLE_NAME AS name FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME',
      [sch]
    )
    return rows.map((r) => String(r.name))
  })
}

export async function mysqlFindSchemasForTable(config, table) {
  const safeTable = assertSafeTableName(table)
  if (!canMysqlConnect(config)) {
    throw new Error('请先配置 MYSQL_HOST、MYSQL_USER')
  }
  return withMysqlConnection(config, async (conn) => {
    const [rows] = await conn.query(
      `SELECT TABLE_SCHEMA AS name
       FROM INFORMATION_SCHEMA.TABLES
       WHERE TABLE_NAME = ?
         AND TABLE_SCHEMA NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys')
       ORDER BY TABLE_SCHEMA`,
      [safeTable]
    )
    return rows.map((r) => String(r.name))
  })
}

export async function mysqlFindSchemasForTableAcrossProfiles(table) {
  const safeTable = assertSafeTableName(table)
  const store = mysqlProfileStore()
  const configs = Object.keys(store.profiles).length
    ? Object.entries(store.profiles).map(([name, cfg]) => ({ ...cfg, profile: name }))
    : [mysqlEnvConfig()]
  const hits = []
  const errors = []
  for (const cfg of configs) {
    const hinted = compactString(cfg.schemaHints?.[safeTable])
    if (hinted) {
      hits.push({ database: hinted, profile: cfg.profile || '', source: `profile-hint:${cfg.profile || 'env'}:${safeTable}` })
      continue
    }
    try {
      const schemas = await mysqlFindSchemasForTable(cfg, safeTable)
      for (const database of schemas) {
        hits.push({ database, profile: cfg.profile || '', source: `table-lookup:${cfg.profile || 'env'}:${safeTable}` })
      }
    } catch (e) {
      errors.push(`${cfg.profile || cfg.host || 'env'}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return { hits, errors }
}

function stripSqlComments(sql) {
  return String(sql || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
}

/** 仅允许单条 SELECT / WITH…SELECT，拒绝多语句与危险关键字 */
export function assertReadOnlySelectSql(sql) {
  let s = stripSqlComments(sql).trim()
  s = s.replace(/;+\s*$/g, '').trim()
  if (!s) throw new Error('SQL 为空')
  if (s.length > 12000) throw new Error('SQL 过长（上限 12000 字符）')
  if (/;\s*\S/.test(s)) throw new Error('仅允许单条语句，请勿用分号连接多条')
  const forbid =
    /\b(insert|update|delete|drop|alter|create|truncate|replace|grant|revoke|merge|handler|call|exec|execute)\b/i
  if (forbid.test(s)) throw new Error('仅允许只读查询（检测到不允许的关键字）')
  if (/\binto\s+(outfile|dumpfile)\b/i.test(s)) throw new Error('不允许 INTO OUTFILE / DUMPFILE')
  const head = s.slice(0, 280).trimStart()
  if (!/^\(?\s*(with|select)\b/i.test(head)) {
    throw new Error('仅允许 SELECT 或 WITH … SELECT')
  }
  return s
}

function normalizeRowPackets(rows, fields) {
  let columns = []
  if (Array.isArray(fields) && fields.length > 0) {
    columns = fields.map((f) => f.name)
  } else if (rows.length > 0) {
    columns = Object.keys(rows[0])
  }
  const normalized = rows.map((r) => {
    const o = { ...r }
    for (const k of Object.keys(o)) {
      const v = o[k]
      if (v != null && typeof v === 'object' && !(v instanceof Date)) {
        try {
          o[k] = JSON.stringify(v)
        } catch {
          o[k] = String(v)
        }
      } else if (v instanceof Date) {
        o[k] = v.toISOString()
      }
    }
    return o
  })
  return { columns, rows: normalized }
}

const RUN_SELECT_MAX_ROWS = 500

export async function mysqlRunSelect(config, schema, sql) {
  const sch = assertSafeSchemaName(schema)
  const safeSql = assertReadOnlySelectSql(sql)
  if (!canMysqlConnect(config)) {
    throw new Error('请先配置 MYSQL_HOST、MYSQL_USER')
  }
  const mysql = await import('mysql2/promise')
  const conn = await mysql.createConnection({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: sch,
    connectTimeout: 12000
  })
  try {
    const [rows, fields] = await conn.query(safeSql)
    if (!Array.isArray(rows)) {
      throw new Error('该语句未返回结果集')
    }
    const { columns, rows: normalized } = normalizeRowPackets(rows, fields)
    const totalRows = normalized.length
    const truncated = totalRows > RUN_SELECT_MAX_ROWS
    const capped = truncated ? normalized.slice(0, RUN_SELECT_MAX_ROWS) : normalized

    /** 便于排查「客户端有数据、界面 0 行」：多为连的不是同一实例 / 账号 / 或 WHERE 确实无匹配 */
    let sessionDatabase = ''
    try {
      const [dbRows] = await conn.query('SELECT DATABASE() AS db')
      sessionDatabase = String(dbRows[0]?.db ?? '').trim()
    } catch {
      sessionDatabase = ''
    }

    return {
      columns,
      rows: capped,
      rowCount: capped.length,
      truncated,
      totalRows,
      meta: {
        mysqlHost: config.host,
        mysqlPort: config.port,
        mysqlUser: config.user,
        connectionSchema: sch,
        sessionDatabase: sessionDatabase || sch,
        profile: config.profile || ''
      }
    }
  } finally {
    await conn.end()
  }
}

export async function mysqlPreviewRows(config, schema, table, limit) {
  const sch = assertSafeSchemaName(schema)
  const safeTable = assertSafeTableName(table)
  const lim = clampLimit(limit)
  if (!canMysqlConnect(config)) {
    throw new Error('请先配置 MYSQL_HOST、MYSQL_USER')
  }
  return withMysqlConnection(config, async (conn) => {
    const sql = `SELECT * FROM ${escapeId(sch)}.${escapeId(safeTable)} LIMIT ${lim}`
    const [rows, fields] = await conn.query(sql)
    const { columns, rows: normalized } = normalizeRowPackets(rows, fields)
    return {
      columns,
      rows: normalized,
      rowCount: normalized.length,
      limit: lim,
      table: safeTable,
      database: sch
    }
  })
}
