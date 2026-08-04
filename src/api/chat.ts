import type { BranchMatchedApp } from './workspace'
import { jsonRequest, requestJson } from './http'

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
  return requestJson<ChatResponse>('/api/chat', {
    ...jsonRequest(payload),
    action: '追问请求'
  })
}
