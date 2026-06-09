import type { SqlSnippet } from '@/api/analyze'

export type MatchKnowledgeBaseResponse = {
  found: boolean
  sourceFile?: string
  sourceFiles?: string[]
  analysis?: string
  sql?: SqlSnippet[]
  meta?: {
    mode: string
    message?: string
    sourceFile?: string
    sourceFiles?: string[]
    similarity?: number
    matchType?: string
    candidateCount?: number
    elapsedMs?: number
    primarySources?: KnowledgeBaseMatchedSource[]
    relatedSources?: KnowledgeBaseMatchedSource[]
    addressMatches?: KnowledgeBaseAddressMatch[]
    source?: string
    confidence?: string
    appliesTo?: string[]
    notFor?: string[]
  }
  error?: string
}

export type KnowledgeBaseMatchedSource = {
  file: string
  score: number
  matchType: string
  similarity?: number
  matchedTerms?: string[]
  reason?: string
}

export type KnowledgeBaseAddressMatch = {
  label: string
  address: string
  sourceFile: string
  score: number
  reason: string
  type: 'url' | 'api' | 'redis' | 'db' | 'text'
}

export async function matchKnowledgeBase(payload: {
  app?: string
  question: string
}): Promise<MatchKnowledgeBaseResponse> {
  const res = await fetch('/api/knowledge-base/match', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })
  const data = (await res.json()) as MatchKnowledgeBaseResponse
  if (!res.ok) {
    return { found: false, error: data.error || `match ${res.status}` }
  }
  return data
}
