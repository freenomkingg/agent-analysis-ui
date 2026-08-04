export type DbStatus =
  | {
      configured: false
      message?: string
      env?: { host: string; port: number; user: string; database: string; profile?: string }
      profiles?: DbProfiles
    }
  | {
      configured: true
      connected: true
      version?: string
      database?: string
      env?: { host: string; port: number; user: string; database: string; profile?: string }
      profiles?: DbProfiles
    }
  | {
      configured: true
      connected: false
      error?: string
      env?: { host: string; port: number; user: string; database: string; profile?: string }
      profiles?: DbProfiles
    }

export type DbProfiles = {
  activeProfile: string
  profilesPath: string
  profiles: Array<{
    name: string
    active: boolean
    host: string
    port: number
    user: string
    database: string
    source: string
    schemaHintCount: number
  }>
}

export async function fetchDbStatus(): Promise<DbStatus> {
  let res: Response
  try {
    res = await fetch('/api/db/status')
  } catch {
    throw new Error('无法连接后端，请确认已 npm run dev')
  }
  if (!res.ok) throw new Error(`数据库状态失败（HTTP ${res.status}）`)
  return (await res.json()) as DbStatus
}

export async function fetchDbSchemas(): Promise<string[]> {
  let res: Response
  try {
    res = await fetch('/api/db/schemas')
  } catch {
    throw new Error('无法连接后端')
  }
  const data = (await res.json()) as { schemas?: string[]; error?: string }
  if (!res.ok) throw new Error(data.error || `加载库列表失败（HTTP ${res.status}）`)
  return Array.isArray(data.schemas) ? data.schemas : []
}

export async function fetchDbTables(database: string): Promise<string[]> {
  const q = new URLSearchParams({ database })
  let res: Response
  try {
    res = await fetch(`/api/db/tables?${q}`)
  } catch {
    throw new Error('无法连接后端')
  }
  const data = (await res.json()) as { tables?: string[]; error?: string }
  if (!res.ok) throw new Error(data.error || `加载表列表失败（HTTP ${res.status}）`)
  return Array.isArray(data.tables) ? data.tables : []
}

export type DbPreview = {
  columns: string[]
  rows: Record<string, unknown>[]
  rowCount: number
  limit: number
  table: string
  database: string
}

export async function fetchDbPreview(database: string, table: string, limit = 50): Promise<DbPreview> {
  const q = new URLSearchParams({ database, table, limit: String(limit) })
  let res: Response
  try {
    res = await fetch(`/api/db/preview?${q}`)
  } catch {
    throw new Error('无法连接后端')
  }
  const data = (await res.json()) as DbPreview & { error?: string }
  if (!res.ok) throw new Error(data.error || `预览失败（HTTP ${res.status}）`)
  return data
}

export type DbRunSelectResult = {
  columns: string[]
  rows: Record<string, unknown>[]
  rowCount: number
  truncated?: boolean
  totalRows?: number
  /** 服务端本次 TCP 连接信息（用于核对是否与 GUI 客户端一致） */
  meta?: {
    mysqlHost: string
    mysqlPort: number
    mysqlUser: string
    connectionSchema: string
    sessionDatabase: string
    profile?: string
  }
}

/** 执行单条只读 SELECT（服务端校验），需传入左侧选择的库名 */
export async function runDbSelect(database: string, sql: string): Promise<DbRunSelectResult> {
  let res: Response
  try {
    res = await fetch('/api/db/run-select', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ database, sql })
    })
  } catch {
    throw new Error('无法连接后端')
  }
  const data = (await res.json()) as DbRunSelectResult & { error?: string }
  if (!res.ok) throw new Error(data.error || `执行失败（HTTP ${res.status}）`)
  return data
}
