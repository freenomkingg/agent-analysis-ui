export type NetworkWatchHealth = {
  ok: boolean
  updatedAt?: string
  proxy?: Record<string, unknown>
  aiEnabled?: boolean
  feishuEnabled?: boolean
}

export type NetworkWatchDraft = {
  id: string
  title: string
  summary: string
  status: string
  evidenceSummary: string
  reproSteps: string
  suggestedLabels?: string[]
  submissionMeta?: Record<string, unknown> | null
}

export type NetworkWatchCandidate = {
  id: string
  fingerprint: string
  severity: string
  triggerRuleIds: string[]
  eventIds: string[]
  lastSeenAt: string
}

export type NetworkWatchSubmitted = {
  id: string
  provider: string
  draftId: string
  payload: Record<string, unknown>
  createdAt: string
}

async function getJson<T>(url: string): Promise<T> {
  let res: Response
  try {
    res = await fetch(url)
  } catch {
    throw new Error('无法连接实时监测服务，请确认 network-watch-service 已启动')
  }
  const text = await res.text()
  let data: any = {}
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    data = { raw: text }
  }
  if (!res.ok) {
    throw new Error(data?.error || `请求失败（HTTP ${res.status}）`)
  }
  return data as T
}

async function postJson<T>(url: string, body?: Record<string, unknown>): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : '{}'
    })
  } catch {
    throw new Error('无法连接实时监测服务，请确认 network-watch-service 已启动')
  }
  const text = await res.text()
  let data: any = {}
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    data = { raw: text }
  }
  if (!res.ok) {
    throw new Error(data?.error || `请求失败（HTTP ${res.status}）`)
  }
  return data as T
}

export function fetchNetworkWatchHealth() {
  return getJson<NetworkWatchHealth>('/api/network-watch/health')
}

export function fetchNetworkWatchCandidates() {
  return getJson<NetworkWatchCandidate[]>('/api/network-watch/candidates')
}

export function fetchNetworkWatchDrafts() {
  return getJson<NetworkWatchDraft[]>('/api/network-watch/drafts')
}

export function fetchNetworkWatchSubmitted() {
  return getJson<NetworkWatchSubmitted[]>('/api/network-watch/submitted')
}

export function launchNetworkWatchBrowser(startUrl?: string) {
  return postJson<Record<string, unknown>>('/api/network-watch/browser/launch', {
    browser: 'chrome',
    startUrl: startUrl || 'https://example.com'
  })
}

export function confirmNetworkWatchDraft(id: string) {
  return postJson<NetworkWatchDraft>(`/api/network-watch/drafts/${id}/confirm`)
}

export function submitNetworkWatchDraft(id: string) {
  return postJson<Record<string, unknown>>(`/api/network-watch/drafts/${id}/submit-feishu`)
}
