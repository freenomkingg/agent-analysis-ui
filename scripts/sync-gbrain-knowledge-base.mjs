import path from 'node:path'
import { createKnowledgeBaseService } from '../server/knowledge-base.mjs'

const projectRoot = path.resolve(new URL('..', import.meta.url).pathname)
const kbDir = path.resolve(process.env.OBSIDIAN_KB_DIR || '/Users/wangchengjun/Desktop/obsidian/知识库')
const archiveDir = path.resolve(process.env.OBSIDIAN_KB_ARCHIVE_DIR || path.join(kbDir, '_归档重复'))
const ragIndexPath = path.resolve(process.env.KNOWLEDGE_RAG_INDEX_PATH || path.join(projectRoot, 'tmp', 'knowledge-rag-index.json'))

const kb = createKnowledgeBaseService({
  kbDir,
  archiveDir,
  ragIndexPath,
  gbrain: {
    enabled: process.env.GBRAIN_KB_ENABLED ?? '1',
    priority: process.env.GBRAIN_KB_PRIORITY,
    mode: process.env.GBRAIN_KB_QUERY_MODE,
    command: process.env.GBRAIN_BIN,
    timeoutMs: process.env.GBRAIN_KB_TIMEOUT_MS,
    importTimeoutMs: process.env.GBRAIN_KB_IMPORT_TIMEOUT_MS,
    embedAfterImport: process.env.GBRAIN_KB_EMBED_AFTER_IMPORT,
    syncOnWrite: process.env.GBRAIN_KB_SYNC_ON_WRITE,
    noEmbed: process.env.GBRAIN_KB_IMPORT_NO_EMBED,
    extraArgs: process.env.GBRAIN_KB_QUERY_ARGS,
    importArgs: process.env.GBRAIN_KB_IMPORT_ARGS
  }
})

try {
  const out = await kb.syncGbrain()
  console.log(JSON.stringify({ kbDir, ...out }, null, 2))
  if (!out.ok && !out.skipped) process.exitCode = 1
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e))
  process.exitCode = 1
}
