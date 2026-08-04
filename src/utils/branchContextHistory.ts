import type { BranchMatchedRequirement } from '@/api/workspace'

export const BRANCH_CONTEXT_HISTORY_STORAGE_KEY = 'agent-analysis-ui.branch-context-history.v1'
export const BRANCH_CONTEXT_HISTORY_LIMIT = 60

export type BranchContextHistoryEntry = {
  backendBranch: string
  frontendBranch: string
  requirement: BranchMatchedRequirement | null
  lifecycleId?: string
  lastUsedAt: string
}

export type BranchMemoryOption = {
  value: string
  detail: string
  storyId?: string
  recent?: boolean
  pairedValue?: string
}

function text(value: unknown, maxLength = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
}

function sanitizeRequirement(value: unknown): BranchMatchedRequirement | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Record<string, unknown>
  const requirement: BranchMatchedRequirement = {
    mappingId: text(item.mappingId, 160),
    requirementTitle: text(item.requirementTitle, 500),
    documentTitle: text(item.documentTitle, 500),
    documentUrl: text(item.documentUrl, 2_000),
    mappingOnly: item.mappingOnly === true,
    storyId: text(item.storyId, 160),
    storyTitle: text(item.storyTitle, 500),
    storyUrl: text(item.storyUrl, 2_000),
    matchedBy: text(item.matchedBy, 160),
    keyword: text(item.keyword, 300),
    tester: text(item.tester, 160),
    owner: text(item.owner, 160),
    ownerName: text(item.ownerName, 160),
    ownerLayer: text(item.ownerLayer, 80),
    ownerRoleMatched: text(item.ownerRoleMatched, 160)
  }
  if (!requirement.mappingId && !requirement.requirementTitle && !requirement.storyId) return null
  return requirement
}

function sanitizeEntry(value: unknown): BranchContextHistoryEntry | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Record<string, unknown>
  const backendBranch = text(item.backendBranch, 300)
  const frontendBranch = text(item.frontendBranch, 300)
  if (!backendBranch && !frontendBranch) return null
  const parsedTime = Date.parse(text(item.lastUsedAt, 80))
  return {
    backendBranch,
    frontendBranch,
    requirement: sanitizeRequirement(item.requirement),
    lifecycleId: text(item.lifecycleId, 96),
    lastUsedAt: Number.isFinite(parsedTime) ? new Date(parsedTime).toISOString() : new Date(0).toISOString()
  }
}

function historyKey(entry: Pick<BranchContextHistoryEntry, 'backendBranch' | 'frontendBranch'>): string {
  return `${entry.backendBranch}\n${entry.frontendBranch}`
}

export function normalizeBranchContextHistory(value: unknown): BranchContextHistoryEntry[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value
    .map(sanitizeEntry)
    .filter((entry): entry is BranchContextHistoryEntry => Boolean(entry))
    .sort((a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt))
    .filter((entry) => {
      const key = historyKey(entry)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, BRANCH_CONTEXT_HISTORY_LIMIT)
}

export function loadBranchContextHistory(): BranchContextHistoryEntry[] {
  try {
    const raw = localStorage.getItem(BRANCH_CONTEXT_HISTORY_STORAGE_KEY)
    return raw ? normalizeBranchContextHistory(JSON.parse(raw)) : []
  } catch {
    return []
  }
}

export function saveBranchContextHistory(entries: BranchContextHistoryEntry[]): void {
  try {
    localStorage.setItem(
      BRANCH_CONTEXT_HISTORY_STORAGE_KEY,
      JSON.stringify(normalizeBranchContextHistory(entries))
    )
  } catch {
    /* Storage can be unavailable in private browsing or after quota exhaustion. */
  }
}

export function rememberBranchContext(
  entries: BranchContextHistoryEntry[],
  input: {
    backendBranch?: string
    frontendBranch?: string
    requirement?: BranchMatchedRequirement | null
    lifecycleId?: string
    lastUsedAt?: string
  }
): BranchContextHistoryEntry[] {
  const backendBranch = text(input.backendBranch, 300)
  const frontendBranch = text(input.frontendBranch, 300)
  if (!backendBranch && !frontendBranch) return normalizeBranchContextHistory(entries)

  const key = historyKey({ backendBranch, frontendBranch })
  const previous = entries.find((entry) => historyKey(entry) === key)
  const next: BranchContextHistoryEntry = {
    backendBranch,
    frontendBranch,
    requirement: sanitizeRequirement(input.requirement) ?? previous?.requirement ?? null,
    lifecycleId: text(input.lifecycleId, 96) || previous?.lifecycleId,
    lastUsedAt: input.lastUsedAt || new Date().toISOString()
  }
  return normalizeBranchContextHistory([next, ...entries.filter((entry) => historyKey(entry) !== key)])
}

export function findRememberedLifecycleId(
  entries: BranchContextHistoryEntry[],
  backendBranch?: string,
  frontendBranch?: string
): string {
  const backend = text(backendBranch, 300)
  const frontend = text(frontendBranch, 300)
  if (!backend && !frontend) return ''
  const match = entries.find((entry) => {
    if (backend && entry.backendBranch !== backend) return false
    if (frontend && entry.frontendBranch !== frontend) return false
    return Boolean(entry.lifecycleId)
  })
  return match?.lifecycleId || ''
}

export function findRememberedRequirement(
  entries: BranchContextHistoryEntry[],
  backendBranch?: string,
  frontendBranch?: string
): BranchMatchedRequirement | null {
  const backend = text(backendBranch, 300)
  const frontend = text(frontendBranch, 300)
  if (!backend && !frontend) return null
  const match = entries.find((entry) => {
    if (backend && entry.backendBranch !== backend) return false
    if (frontend && entry.frontendBranch !== frontend) return false
    return Boolean(entry.requirement)
  })
  return match?.requirement ?? null
}
