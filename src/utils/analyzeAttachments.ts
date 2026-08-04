/** 与 server 白名单一致 */
export const ANALYZE_ATTACH_MAX_FILES = 6
export const ANALYZE_ATTACH_MAX_TOTAL_BYTES = 40 * 1024 * 1024

const ALLOWED = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'application/pdf',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/x-xmind',
  // 扩展名推断，浏览器常为 octet-stream
  'application/x-har',
  'application/x-charles-chls',
  'application/x-fiddler-saz',
  'application/x-pcap',
  'application/x-pcapng'
])

export type AnalyzeAttachmentPayload = {
  filename: string
  mimeType: string
  dataBase64: string
}

function guessMimeFromName(name: string): string | null {
  const lower = name.toLowerCase()
  if (lower.endsWith('.har')) return 'application/x-har'
  if (lower.endsWith('.chls')) return 'application/x-charles-chls'
  if (lower.endsWith('.saz')) return 'application/x-fiddler-saz'
  if (lower.endsWith('.pcapng')) return 'application/x-pcapng'
  if (lower.endsWith('.pcap') || lower.endsWith('.cap')) return 'application/x-pcap'
  if (lower.endsWith('.pdf')) return 'application/pdf'
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'text/markdown'
  if (lower.endsWith('.csv')) return 'text/csv'
  if (lower.endsWith('.json')) return 'application/json'
  if (lower.endsWith('.xlsx')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  if (lower.endsWith('.xmind')) return 'application/x-xmind'
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  return null
}

/** 抓包类扩展名在浏览器里 MIME 不可靠，优先按后缀归一 */
function effectiveMimeForAnalyze(f: File): string {
  const byName = guessMimeFromName(f.name)
  const declared = (f.type || '').split(';')[0]!.trim().toLowerCase()
  if (byName && /\.(?:md|markdown|csv|json|xlsx|xmind)$/i.test(f.name)) return byName
  if (byName === 'application/x-har') {
    if (
      !declared ||
      declared === 'application/octet-stream' ||
      declared === 'application/json' ||
      declared === 'text/plain'
    ) {
      return 'application/x-har'
    }
  }
  if (
    byName &&
    (byName === 'application/x-charles-chls' ||
      byName === 'application/x-fiddler-saz' ||
      byName === 'application/x-pcap' ||
      byName === 'application/x-pcapng')
  ) {
    if (!declared || declared === 'application/octet-stream') return byName
  }
  return declared || byName || 'application/octet-stream'
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]!)
  return btoa(binary)
}

function validateFile(f: File): string | null {
  const mime = effectiveMimeForAnalyze(f)
  if (!ALLOWED.has(mime)) {
    return `「${f.name}」类型不支持（用例 md/json/csv/xlsx/xmind、PDF、图片、HAR、Charles .chls、Fiddler .SAZ、pcap 等）`
  }
  return null
}

export function filterAnalyzeFiles(files: File[]): { ok: File[]; error: string | null } {
  const list = [...files]
  if (list.length > ANALYZE_ATTACH_MAX_FILES) {
    return { ok: [], error: `最多 ${ANALYZE_ATTACH_MAX_FILES} 个附件` }
  }
  const totalSize = list.reduce((sum, f) => sum + f.size, 0)
  if (totalSize > ANALYZE_ATTACH_MAX_TOTAL_BYTES) {
    return {
      ok: [],
      error: `附件总大小超过 ${Math.round(ANALYZE_ATTACH_MAX_TOTAL_BYTES / 1024 / 1024)}MB 上限`
    }
  }
  const ok: File[] = []
  for (const f of list) {
    const err = validateFile(f)
    if (err) return { ok: [], error: err }
    ok.push(f)
  }
  return { ok, error: null }
}

export async function filesToAnalyzePayload(files: File[]): Promise<AnalyzeAttachmentPayload[]> {
  const out: AnalyzeAttachmentPayload[] = []
  for (const f of files) {
    const mime = effectiveMimeForAnalyze(f)
    const buf = await f.arrayBuffer()
    out.push({
      filename: f.name,
      mimeType: mime,
      dataBase64: arrayBufferToBase64(buf)
    })
  }
  return out
}
