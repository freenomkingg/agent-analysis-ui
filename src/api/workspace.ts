export async function fetchWorkspaceApps(): Promise<string[]> {
  let res: Response
  try {
    res = await fetch('/api/apps')
  } catch {
    throw new Error('无法连接后端，请确认已运行 npm run dev（需同时启动 API 端口 8787）')
  }
  if (!res.ok) throw new Error(`加载应用列表失败（HTTP ${res.status}）`)
  const data = (await res.json()) as { apps?: string[] }
  return Array.isArray(data.apps) ? data.apps : []
}

export async function fetchRecentBranches(app: string): Promise<string[]> {
  const q = new URLSearchParams({ app })
  let res: Response
  try {
    res = await fetch(`/api/branches?${q}`)
  } catch {
    throw new Error('无法连接后端加载分支，请确认 npm run dev 已启动且 API 8787 可用')
  }
  if (!res.ok) throw new Error(`加载分支失败（HTTP ${res.status}）`)
  const data = (await res.json()) as { branches?: string[] }
  return Array.isArray(data.branches) ? data.branches : []
}

export type BranchMatchedApp = {
  app: string
  path: string
  backendBranch?: string
  frontendBranch?: string
}

export type BranchAppsScanStatus = 'running' | 'complete' | 'error'

export type BranchMatchedAppsResponse = {
  apps: BranchMatchedApp[]
  total?: number
  scanId?: string
  scanStatus?: BranchAppsScanStatus
  refreshing?: boolean
  message?: string
}

export type BranchAppsScanState = {
  id: string
  status: BranchAppsScanStatus
  apps: BranchMatchedApp[]
  total: number
  error?: string
  createdAt?: number
  updatedAt?: number
  finishedAt?: number
}

export async function fetchBranchMatchedApps(payload: {
  backendBranch?: string
  frontendBranch?: string
  refresh?: boolean
  background?: boolean
}): Promise<BranchMatchedAppsResponse> {
  const q = new URLSearchParams()
  if (payload.backendBranch?.trim()) q.set('backendBranch', payload.backendBranch.trim())
  if (payload.frontendBranch?.trim()) q.set('frontendBranch', payload.frontendBranch.trim())
  if (payload.refresh) q.set('refresh', '1')
  if (payload.background) q.set('background', '1')
  let res: Response
  try {
    res = await fetch(`/api/branch-apps?${q}`)
  } catch {
    throw new Error('无法连接后端扫描分支，请确认 npm run dev 已启动且 API 8787 可用')
  }
  if (!res.ok) {
    const text = await res.text()
    let msg = text.trim() || `扫描分支失败（HTTP ${res.status}）`
    try {
      const j = JSON.parse(text) as { error?: string }
      if (j.error?.trim()) msg = j.error.trim()
    } catch {
      /* 非 JSON 时用原文 */
    }
    throw new Error(msg)
  }
  const data = (await res.json()) as BranchMatchedAppsResponse
  return {
    ...data,
    apps: Array.isArray(data.apps) ? data.apps : []
  }
}

export async function fetchBranchScanState(scanId: string): Promise<BranchAppsScanState> {
  const q = new URLSearchParams({ id: scanId })
  let res: Response
  try {
    res = await fetch(`/api/branch-apps/scan?${q}`)
  } catch {
    throw new Error('无法连接后端查询分支同步状态，请确认 API 8787 可用')
  }
  if (!res.ok) {
    const text = await res.text()
    let msg = text.trim() || `查询分支同步状态失败（HTTP ${res.status}）`
    try {
      const j = JSON.parse(text) as { error?: string }
      if (j.error?.trim()) msg = j.error.trim()
    } catch {
      /* 非 JSON 时用原文 */
    }
    throw new Error(msg)
  }
  const data = (await res.json()) as BranchAppsScanState
  return {
    ...data,
    apps: Array.isArray(data.apps) ? data.apps : [],
    total: Number(data.total || 0)
  }
}
