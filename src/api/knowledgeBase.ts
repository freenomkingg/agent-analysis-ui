export interface SaveKnowledgeBaseResponse {
  ok: boolean
  path?: string
  filename?: string
  archived?: Array<{ from: string; to: string }>
  deduped?: string[]
  error?: string
}

export interface KnowledgeIngestCandidate {
  file: string
  score: number
  matchType: string
  similarity?: number
  matchedTerms?: string[]
  reason?: string
}

export interface KnowledgeIngestResponse {
  ok: boolean
  mode?: 'preview' | 'write'
  action?: 'append' | 'create' | 'noop'
  category?: string
  categoryLabel?: string
  confidence?: number
  autoWritable?: boolean
  targetFile?: string
  targetPath?: string
  title?: string
  aliases?: string[]
  reason?: string
  duplicate?: boolean
  appendMarkdown?: string
  previewMarkdown?: string
  candidates?: KnowledgeIngestCandidate[]
  written?: boolean
  path?: string
  filename?: string
  message?: string
  feishuDocs?: Array<{ url: string; title?: string; ok?: boolean; error?: string }>
  error?: string
}

export async function saveKnowledgeBaseNote(payload: {
  markdown: string
  filename: string
}): Promise<SaveKnowledgeBaseResponse> {
  const res = await fetch('/api/knowledge-base/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })
  let data: SaveKnowledgeBaseResponse = {}
  try {
    data = (await res.json()) as SaveKnowledgeBaseResponse
  } catch {
    /* ignore */
  }
  if (!res.ok || !data.ok) {
    const hint =
      res.status === 404
        ? '（404 常见原因：占着 8787 的 API 还是旧进程，或用了未配置 proxy 的静态站点。请停掉旧终端后重新 npm run dev；若用 vite preview，须先单独起 API：npm run dev:server）'
        : ''
    throw new Error((data.error || `保存失败 (${res.status})`) + hint)
  }
  return data
}

export async function ingestKnowledgeBase(payload: {
  content: string
  mode?: 'preview' | 'write'
  source?: string
  app?: string
}): Promise<KnowledgeIngestResponse> {
  const res = await fetch('/api/knowledge-base/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })
  let data: KnowledgeIngestResponse = { ok: false }
  try {
    data = (await res.json()) as KnowledgeIngestResponse
  } catch {
    /* ignore */
  }
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `知识增量处理失败 (${res.status})`)
  }
  return data
}
