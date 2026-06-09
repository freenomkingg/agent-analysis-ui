#!/usr/bin/env node
/**
 * 释放 AGENT_UI_PORT（默认 8787），避免 EADDRINUSE。
 * npm 的 predev 会在 npm run dev 前自动执行。
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

function parseEnvInt(lines, key, fallback) {
  const re = new RegExp(`^${key}\\s*=\\s*(.+)$`)
  for (const raw of lines) {
    const line = raw.replace(/\r$/, '').trim()
    if (!line || line.startsWith('#')) continue
    const m = re.exec(line)
    if (!m) continue
    let val = m[1].trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1).trim()
    }
    const n = Number(val)
    return Number.isFinite(n) && n > 0 ? n : fallback
  }
  return fallback
}

function resolveApiPort() {
  const fromShell = process.env.AGENT_UI_PORT
  if (fromShell !== undefined && String(fromShell).trim()) {
    const n = Number(String(fromShell).trim())
    if (Number.isFinite(n) && n > 0) return n
  }
  const envPath = path.join(ROOT, '.env')
  if (!existsSync(envPath)) return 8787
  const lines = readFileSync(envPath, 'utf8').split('\n')
  return parseEnvInt(lines, 'AGENT_UI_PORT', 8787)
}

function killListeners(port) {
  if (process.platform === 'win32') {
    console.warn('[free-port] Windows 下跳过自动杀端口，请手动结束占用进程或使用其他端口')
    return
  }

  let stdout = ''
  try {
    stdout = execFileSync('lsof', ['-tiTCP:' + port, '-sTCP:LISTEN'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  } catch (e) {
    const code = e?.status ?? e?.code
    if (code === 1) return
    throw e
  }

  const pids = [...new Set(stdout.split(/\s+/).filter(Boolean))]
  for (const pid of pids) {
    try {
      execFileSync('kill', [pid], { stdio: 'inherit' })
      console.log(`[free-port] 已结束占用端口 ${port} 的进程 PID ${pid}`)
    } catch {
      try {
        execFileSync('kill', ['-9', pid], { stdio: 'inherit' })
        console.log(`[free-port] 已强制结束 PID ${pid}（端口 ${port}）`)
      } catch {
        console.warn(`[free-port] 无法结束 PID ${pid}，请手动检查`)
      }
    }
  }
}

const port = resolveApiPort()
killListeners(port)
