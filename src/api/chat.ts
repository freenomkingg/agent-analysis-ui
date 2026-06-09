import type { BranchMatchedApp } from './workspace'

export type ChatRole = 'user' | 'assistant'

export interface ChatMessage {
  role: ChatRole
  content: string
}

export interface ChatResponse {
  reply: string
  meta?: {
    mode: 'cursor' | 'codex' | 'mock' | 'error'
    provider?: 'cursor' | 'codex'
    message?: string
    gitCheckout?: {
      skipped?: boolean
      reason?: string
      rev?: string
      branch?: string
      fetched?: boolean
    }
    gitCheckouts?: Array<{
      app?: string
      skipped?: boolean
      reason?: string
      rev?: string
      branch?: string
      fetched?: boolean
    }>
  }
}

export async function sendChatMessage(payload: {
  app: string
  branch: string
  provider?: 'cursor' | 'codex'
  modelId?: string
  analysisContext: string
  messages: ChatMessage[]
  /** 默认 true；为 false 时以 freenomwork 根目录为上下文 */
  useAppContext?: boolean
  branchAppContexts?: BranchMatchedApp[]
}): Promise<ChatResponse> {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })
  if (!res.ok) {
    const text = await res.text()
    let msg = text.trim() || `请求失败 (${res.status})`
    try {
      const j = JSON.parse(text) as { error?: string }
      if (j && typeof j.error === 'string' && j.error.trim()) msg = j.error.trim()
    } catch {
      /* 非 JSON 时用原文 */
    }
    throw new Error(msg)
  }
  return res.json() as Promise<ChatResponse>
}
