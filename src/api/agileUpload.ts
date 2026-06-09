export interface AgileUploadResponse {
  ok: boolean
  caseId: string
  caseUrl: string
  filename: string
  size: number
  uploadedAt: string
  testTasks?: Array<{
    title: string
    recordId: string
    caseId: string
  }>
  caseInfo?: {
    title?: string
    requirementId?: string
    productLineId?: number | string
  }
  message?: string
}

export interface AgileCaseUploadFile {
  name: string
  path: string
  type?: string
  size: number
  mtimeMs: number
  mtime: string
}

export interface AgileCaseUploadFilesResponse {
  dir: string
  files: AgileCaseUploadFile[]
}

export async function fetchAgileCaseUploadFiles(): Promise<AgileCaseUploadFilesResponse> {
  const res = await fetch('/api/agile/case-upload-files')
  const text = await res.text()
  let payload: AgileCaseUploadFilesResponse | { error?: string }
  try {
    payload = text ? JSON.parse(text) : { files: [], dir: '' }
  } catch {
    payload = { error: text.trim() || `请求失败 (${res.status})` }
  }
  if (!res.ok) {
    throw new Error((payload as { error?: string }).error || `请求失败 (${res.status})`)
  }
  return payload as AgileCaseUploadFilesResponse
}

export async function uploadAgileCaseUploadFile(name: string): Promise<AgileUploadResponse> {
  const fileName = name.trim()
  if (!fileName) throw new Error('请选择要上传的测试用例文件')
  const res = await fetch('/api/agile/upload-case-file-from-dir', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: fileName })
  })
  const text = await res.text()
  let payload: AgileUploadResponse | { error?: string }
  try {
    payload = text ? JSON.parse(text) : {}
  } catch {
    payload = { error: text.trim() || `请求失败 (${res.status})` }
  }
  if (!res.ok || !(payload as AgileUploadResponse).ok) {
    throw new Error((payload as { error?: string }).error || `请求失败 (${res.status})`)
  }
  return payload as AgileUploadResponse
}
