const FLOW_ENHANCER_MARKER = 'agent-flow-panel-enhancer-css'

export const TESTCASE_FLOW_PANEL_ENHANCER_CSS = `
/* ${FLOW_ENHANCER_MARKER} */
#flowPanel .flow-visual {
  overflow-x: auto !important;
  overflow-y: hidden !important;
  padding: 18px !important;
  border: 1px solid #d9e2ec !important;
  border-radius: 8px !important;
  background: #ffffff !important;
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.04) !important;
}
#flowPanel .flow-visual svg {
  display: block !important;
  width: 100% !important;
  min-width: 960px !important;
  height: auto !important;
  margin: 0 auto !important;
  overflow: visible !important;
}
#flowPanel .flow-node,
#flowPanel .fc-node {
  fill: #ffffff !important;
  stroke: #8ea3b8 !important;
  stroke-width: 1.5 !important;
}
#flowPanel .flow-node-strong,
#flowPanel .fc-strong,
#flowPanel .fc-ok {
  fill: #edf5ff !important;
  stroke: #3974b8 !important;
  stroke-width: 1.7 !important;
}
#flowPanel .flow-decision,
#flowPanel .fc-warn {
  fill: #fff7e8 !important;
  stroke: #ad7728 !important;
  stroke-width: 1.7 !important;
}
#flowPanel .fc-stop {
  fill: #fff1f2 !important;
  stroke: #b75b68 !important;
  stroke-width: 1.7 !important;
}
#flowPanel .flow-text,
#flowPanel .fc-text {
  fill: #24364b !important;
  font-size: 13px !important;
  font-weight: 500 !important;
  letter-spacing: 0 !important;
  text-anchor: middle;
}
#flowPanel .flow-arrow,
#flowPanel .flow-arrow-soft,
#flowPanel .fc-arrow {
  fill: none !important;
  stroke: #71869c !important;
  stroke-width: 1.6 !important;
}
#flowPanel .flow-label-bg {
  fill: #ffffff !important;
  stroke: #d5dfe9 !important;
}
#flowPanel .flow-branch-label {
  fill: #415a73 !important;
  font-size: 11px !important;
  font-weight: 600 !important;
  letter-spacing: 0 !important;
  text-anchor: middle;
}
#flowPanel .flow-note-row {
  display: grid !important;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)) !important;
  gap: 10px !important;
  margin-top: 12px !important;
}
#flowPanel .flow-note {
  min-width: 0 !important;
  padding: 10px 12px !important;
  border: 1px solid #dce5ee !important;
  border-left: 3px solid #4f7fa8 !important;
  border-radius: 6px !important;
  background: #f8fafc !important;
  color: #42566d !important;
  overflow-wrap: break-word !important;
}
@media (max-width: 760px) {
  #flowPanel .flow-visual { padding: 12px !important; }
  #flowPanel .flow-note-row { grid-template-columns: 1fr !important; }
  .summary,
  .info,
  .grid-2 { min-width: 0 !important; }
  .summary > *,
  .info > *,
  .grid-2 > *,
  .card {
    min-width: 0 !important;
    max-width: 100% !important;
  }
  .card,
  .card * { overflow-wrap: anywhere !important; }
  .main-tabs {
    max-width: 100% !important;
    overflow-x: auto !important;
  }
}
`

function htmlSectionRange(html, panelId) {
  const value = String(html || '')
  const safePanelId = String(panelId || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (!safePanelId) return null
  const open = new RegExp(`<section\\b(?=[^>]*\\bid=["']${safePanelId}["'])[^>]*>`, 'i').exec(value)
  if (!open) return null
  const tags = /<\/?section\b[^>]*>/gi
  tags.lastIndex = open.index
  let depth = 0
  let match
  while ((match = tags.exec(value))) {
    if (/^<\//.test(match[0])) {
      depth -= 1
      if (depth === 0) return { start: open.index, end: match.index + match[0].length }
    } else {
      depth += 1
    }
  }
  return null
}

function htmlSection(html, panelId) {
  const range = htmlSectionRange(html, panelId)
  return range ? String(html || '').slice(range.start, range.end) : ''
}

function countMatches(text, pattern) {
  return [...String(text || '').matchAll(pattern)].length
}

function removeFlowEnhancer(html) {
  return String(html || '').replace(
    /<style\b[^>]*data-agent-flow-panel-enhancer=["']1["'][^>]*>[\s\S]*?<\/style>\s*/gi,
    ''
  )
}

export function enhanceTestcaseFlowPanelHtml(html) {
  let out = removeFlowEnhancer(html)
  if (!/id=["']flowPanel["']/i.test(out)) return out
  const style = `<style data-agent-flow-panel-enhancer="1">${TESTCASE_FLOW_PANEL_ENHANCER_CSS}</style>`
  return /<\/head>/i.test(out) ? out.replace(/<\/head>/i, `${style}\n</head>`) : `${style}\n${out}`
}

export function hasStableTestcaseFlowPanelStructure(html) {
  const panel = htmlSection(html, 'flowPanel')
  if (!panel || !/class=["'][^"']*\bflow-visual\b/i.test(panel) || !/<svg\b/i.test(panel)) return false
  const nodeCount = countMatches(
    panel,
    /<(?:rect|polygon|g)\b[^>]*class=["'][^"']*\b(?:flow-node|flow-node-strong|flow-decision|fc-node|fc-strong|fc-warn|fc-ok|fc-stop|fc-chip)\b[^"']*["'][^>]*>/gi
  )
  const edgeCount = countMatches(
    panel,
    /<(?:path|line|polyline)\b[^>]*class=["'][^"']*\b(?:flow-arrow|flow-arrow-soft|fc-arrow)\b[^"']*["'][^>]*>/gi
  )
  const decisionCount = countMatches(
    panel,
    /<(?:polygon|g)\b[^>]*class=["'][^"']*\b(?:flow-decision|fc-warn)\b[^"']*["'][^>]*>/gi
  )
  const branchLabelCount = countMatches(panel, /class=["'][^"']*\bflow-branch-label\b[^"']*["']/gi)
  return (
    nodeCount >= 5 &&
    edgeCount >= 4 &&
    decisionCount >= 1 &&
    branchLabelCount >= 2 &&
    new RegExp(FLOW_ENHANCER_MARKER, 'i').test(String(html || ''))
  )
}

export function hasStableTestcaseSqlPanelStructure(html) {
  const value = String(html || '')
  const panel = htmlSection(value, 'sqlPanel')
  if (!panel) return false
  const queryPanelCount = countMatches(panel, /<(?:article|section|div)\b[^>]*class=["'][^"']*\bquery-panel\b[^"']*["'][^>]*>/gi)
  const detailCount = countMatches(panel, /<details\b[^>]*class=["'][^"']*\bsql-details\b[^"']*["'][^>]*>/gi)
  const codeBlockCount = countMatches(panel, /<pre\b[^>]*class=["'][^"']*\bcode-block\b[^"']*["'][^>]*>/gi)
  const traceStepCount = countMatches(panel, /class=["'][^"']*\btrace-step\b[^"']*["']/gi)
  return (
    /class=["'][^"']*\btrace-map\b/i.test(panel) &&
    traceStepCount >= 2 &&
    /class=["'][^"']*\bquery-grid\b/i.test(panel) &&
    queryPanelCount >= 1 &&
    detailCount >= queryPanelCount &&
    codeBlockCount >= queryPanelCount &&
    /agent-sql-panel-enhancer-css/i.test(value) &&
    /agent-sql-panel-enhancer-js/i.test(value)
  )
}
