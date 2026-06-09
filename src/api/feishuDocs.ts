import type { ChatMessage } from './chat'
import type { AnalyzeAttachmentPayload } from './analyze'

function backendUnavailableMessage(action: string): string {
  return `无法连接后端 API（127.0.0.1:8787），${action}未发出。请在 /Users/wangchengjun/Desktop/freenomwork/agent-analysis-ui 目录运行 npm run dev，并确认 8787 服务已启动。`
}

async function safeFetch(input: RequestInfo | URL, init: RequestInit | undefined, action: string): Promise<Response> {
  try {
    return await fetch(input, init)
  } catch {
    throw new Error(backendUnavailableMessage(action))
  }
}

export type FeishuDocMediaResult = {
  filename: string
  type: 'image' | 'file'
  ok: boolean
  pending?: boolean
  error?: string
}

export type FeishuDocGenerateResponse = {
  ok: boolean
  title: string
  url: string
  documentId?: string
  mode: 'create' | 'append'
  insertedMedia?: FeishuDocMediaResult[]
  message?: string
}

export async function generateFeishuDoc(payload: {
  question: string
  targetDoc?: string
  analysis?: string
  messages?: ChatMessage[]
  app?: string
  backendBranch?: string
  frontendBranch?: string
  branchMatchedApps?: Array<{
    app?: string
    backendBranch?: string
    frontendBranch?: string
  }>
  attachments?: AnalyzeAttachmentPayload[]
}): Promise<FeishuDocGenerateResponse> {
  const res = await safeFetch('/api/feishu-docs/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }, '飞书文档生成请求')
  const text = await res.text()
  let data: Partial<FeishuDocGenerateResponse> & { error?: string } = {}
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    /* 非 JSON 时用原文 */
  }
  if (!res.ok || !data.ok) {
    throw new Error(data.error || text.trim() || `飞书文档生成失败 (${res.status})`)
  }
  return data as FeishuDocGenerateResponse
}

export async function insertFeishuDocMedia(payload: {
  doc: string
  attachments: AnalyzeAttachmentPayload[]
}): Promise<{
  ok: boolean
  insertedMedia: FeishuDocMediaResult[]
  message?: string
}> {
  const res = await safeFetch('/api/feishu-docs/media/insert', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }, '飞书文档图片插入请求')
  const text = await res.text()
  let data: { ok?: boolean; insertedMedia?: FeishuDocMediaResult[]; message?: string; error?: string } = {}
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    /* 非 JSON 时用原文 */
  }
  if (!res.ok || !data.ok) {
    throw new Error(data.error || text.trim() || `飞书文档图片插入失败 (${res.status})`)
  }
  return {
    ok: true,
    insertedMedia: data.insertedMedia ?? [],
    message: data.message
  }
}
