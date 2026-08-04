import { jsonRequest, requestJson } from './http'

export async function fetchWorkspaceApps(): Promise<string[]> {
  const data = await requestJson<{ apps?: string[] }>('/api/apps', {
    action: '加载应用列表',
    connectionMessage: '无法连接后端，请确认已运行 npm run dev（需同时启动 API 端口 8787）'
  })
  return Array.isArray(data.apps) ? data.apps : []
}

export async function fetchRecentBranches(app: string): Promise<string[]> {
  const q = new URLSearchParams({ app })
  const data = await requestJson<{ branches?: string[] }>(`/api/branches?${q}`, {
    action: '加载分支',
    connectionMessage: '无法连接后端加载分支，请确认 npm run dev 已启动且 API 8787 可用'
  })
  return Array.isArray(data.branches) ? data.branches : []
}

export type BranchMatchedApp = {
  app: string
  path: string
  backendBranch?: string
  frontendBranch?: string
  matchedBy?: string
  source?: string
  skipCheckout?: boolean
  requirementTitle?: string
  storyId?: string
  owner?: string
  ownerName?: string
  ownerLayer?: string
}

export type BranchAppsScanStatus = 'running' | 'complete' | 'error'

export type BranchScanStats = {
  scanned?: number
  fetched?: number
  matched?: number
  failed?: number
  skippedByDeadline?: number
  failedApps?: Array<{ app?: string; error?: string }>
  nearMissApps?: Array<{ app?: string; branch?: string; candidates?: string[] }>
}

export type BranchMatchedAppsResponse = {
  apps: BranchMatchedApp[]
  total?: number
  scanId?: string
  scanStatus?: BranchAppsScanStatus
  refreshing?: boolean
  stats?: BranchScanStats | null
  message?: string
}

export type BranchAppsScanState = {
  id: string
  status: BranchAppsScanStatus
  apps: BranchMatchedApp[]
  total: number
  stats?: BranchScanStats | null
  error?: string
  createdAt?: number
  updatedAt?: number
  finishedAt?: number
}

export type BranchMatchedRequirement = {
  mappingId: string
  requirementTitle: string
  documentTitle?: string
  documentUrl?: string
  mappingOnly?: boolean
  storyId?: string
  storyTitle?: string
  storyUrl?: string
  matchedBy?: string
  keyword?: string
  tester?: string
  owner?: string
  ownerName?: string
  ownerLayer?: string
  ownerRoleMatched?: string
  ownerCandidates?: Record<string, {
    owner?: string
    ownerName?: string
    layer?: string
    roleMatched?: string
  } | null>
  matchedApplications?: Array<{
    name?: string
    layer?: string
    workBranch?: string
    matchedAs?: string
  }>
}

export type BranchRequirementResponse = {
  matched: boolean
  requirement: BranchMatchedRequirement | null
  source?: string
}

export type BranchRequirementMappingOption = {
  mappingId: string
  requirementTitle: string
  storyId?: string
  storyTitle?: string
  storyUrl?: string
  applications: Array<{
    name?: string
    layer?: string
    workBranch?: string
    baseBranch?: string
  }>
}

export type BranchRequirementMappingsResponse = {
  mappings: BranchRequirementMappingOption[]
  source?: string
  updatedAt?: string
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
  const data = await requestJson<BranchMatchedAppsResponse>(`/api/branch-apps?${q}`, {
    action: '扫描分支',
    connectionMessage: '无法连接后端扫描分支，请确认 npm run dev 已启动且 API 8787 可用'
  })
  return {
    ...data,
    apps: Array.isArray(data.apps) ? data.apps : []
  }
}

export async function fetchBranchScanState(scanId: string): Promise<BranchAppsScanState> {
  const q = new URLSearchParams({ id: scanId })
  const data = await requestJson<BranchAppsScanState>(`/api/branch-apps/scan?${q}`, {
    action: '查询分支同步状态',
    connectionMessage: '无法连接后端查询分支同步状态，请确认 API 8787 可用'
  })
  return {
    ...data,
    apps: Array.isArray(data.apps) ? data.apps : [],
    total: Number(data.total || 0)
  }
}

export async function fetchBranchRequirement(payload: {
  backendBranch?: string
  frontendBranch?: string
}): Promise<BranchRequirementResponse> {
  const q = new URLSearchParams()
  if (payload.backendBranch?.trim()) q.set('backendBranch', payload.backendBranch.trim())
  if (payload.frontendBranch?.trim()) q.set('frontendBranch', payload.frontendBranch.trim())
  const data = await requestJson<BranchRequirementResponse>(`/api/branch-requirement?${q}`, {
    action: '匹配需求',
    connectionMessage: '无法连接后端匹配需求，请确认 npm run dev 已启动且 API 8787 可用'
  })
  return {
    matched: data.matched === true,
    requirement: data.requirement ?? null,
    source: data.source
  }
}

export async function fetchBranchRequirementMappings(): Promise<BranchRequirementMappingsResponse> {
  const data = await requestJson<BranchRequirementMappingsResponse>('/api/branch-requirement/mappings', {
    action: '加载分支映射',
    connectionMessage: '无法连接后端加载分支映射，请确认 npm run dev 已启动且 API 8787 可用'
  })
  return {
    ...data,
    mappings: Array.isArray(data.mappings) ? data.mappings : []
  }
}

export async function saveBranchRequirementMapping(payload: {
  requirement?: BranchMatchedRequirement | null
  backendBranch?: string
  frontendBranch?: string
}): Promise<BranchRequirementMappingsResponse> {
  const data = await requestJson<BranchRequirementMappingsResponse>('/api/branch-requirement/mappings', {
    ...jsonRequest(payload),
    action: '保存分支映射',
    connectionMessage: '无法连接后端保存分支映射，请确认 npm run dev 已启动且 API 8787 可用'
  })
  return {
    ...data,
    mappings: Array.isArray(data.mappings) ? data.mappings : []
  }
}
