import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  enhanceTestcaseFlowPanelHtml,
  hasStableTestcaseFlowPanelStructure,
  hasStableTestcaseSqlPanelStructure
} from '../server/testcase-artifact-quality.mjs'

const valid = `<!doctype html><html><head><style>body{color:#123}</style></head><body>
<section id="flowPanel" class="panel active"><h2>主业务流程图</h2><div class="flow-visual"><svg viewBox="0 0 900 420">
<rect class="flow-node-strong" x="20" y="160" width="120" height="50"/><path class="flow-arrow" d="M140 185H190"/>
<polygon class="flow-decision" points="250,130 310,185 250,240 190,185"/><text class="flow-branch-label">是</text><text class="flow-branch-label">否</text>
<path class="flow-arrow" d="M310 185H360"/><rect class="flow-node" x="360" y="160" width="120" height="50"/>
<path class="flow-arrow" d="M480 185H530"/><rect class="flow-node" x="530" y="160" width="120" height="50"/>
<path class="flow-arrow" d="M650 185H700"/><rect class="flow-node" x="700" y="160" width="120" height="50"/>
</svg></div></section>
<section id="sqlPanel" class="panel"><div class="trace-map"><span class="trace-step">入口</span><span class="trace-step">回查</span></div>
<div class="query-grid"><article class="query-panel"><details class="sql-details"><summary>SQL</summary><pre class="code-block">SELECT 1</pre></details></article></div></section>
<script>/* agent-sql-panel-enhancer-js */</script><style>/* agent-sql-panel-enhancer-css */</style>
</body></html>`

const enhanced = enhanceTestcaseFlowPanelHtml(valid)
assert.match(enhanced, /data-agent-flow-panel-enhancer="1"/, 'flow enhancer should be injected')
assert.match(enhanced, /agent-flow-panel-enhancer-css/, 'flow enhancer marker should be stable')
assert.match(enhanced, /overflow-wrap: anywhere !important/, 'mobile report cards should wrap long URLs without widening the page')
assert.equal(enhanceTestcaseFlowPanelHtml(enhanced).match(/data-agent-flow-panel-enhancer/g)?.length, 1, 'flow enhancement should be idempotent')
assert.equal(hasStableTestcaseFlowPanelStructure(enhanced), true, 'valid flow contract should pass')
assert.equal(hasStableTestcaseSqlPanelStructure(enhanced), true, 'valid SQL contract should pass')

assert.equal(
  hasStableTestcaseFlowPanelStructure(enhanceTestcaseFlowPanelHtml(valid.replace(/<rect class="flow-node" x="700"[\s\S]*?<\/svg>/, '</svg>'))),
  false,
  'flow contract should reject fewer than five nodes'
)
assert.equal(
  hasStableTestcaseSqlPanelStructure(valid.replace('class="query-grid"', 'class="query-list"')),
  false,
  'SQL contract should reject an unstable query layout'
)

const server = await readFile(new URL('../server/index.mjs', import.meta.url), 'utf8')
assert.match(server, /detail\.open = true;/, 'hidden request summaries must not hide curl content')
assert.match(server, /copyButtons\.slice\(1\).*button\.remove/, 'duplicate SQL copy buttons should be removed')
assert.match(server, /detailButtons\.forEach[\s\S]*candidate !== button[\s\S]*candidate\.remove/, 'duplicate request copy buttons should be removed')
assert.match(server, /detail\.insertBefore\(button, pre\)/, 'legacy request cards without a header should keep one visible copy button')
assert.match(server, /main\.wrap,[\s\S]*max-width: none !important/, 'testcase HTML should use the full desktop viewport instead of a fixed max-width shell')
assert.match(server, /\.case-toolbar > \.restore-btn[\s\S]*display: none !important/, 'legacy standalone restore controls should be hidden')
assert.match(server, /removeLegacyRestoreButtons\(toolbar\)/, 'runtime should remove the duplicate legacy restore control')
assert.match(server, /actionIndex = headers\.findIndex\(function \(header\) \{ return textFromNode\(header\) === '操作'; \}\)/, 'legacy operation columns should be matched exactly so the operation-steps column is not mistaken for the delete column')
assert.match(server, /button\.onclick = null/, 'enhanced delete controls should replace the legacy click handler instead of firing both handlers')
assert.match(server, /localStorage\.removeItem\(legacyDeleteStorageKey\(\)\)/, 'the remaining restore action should clear legacy deletion state')
assert.match(server, /TESTCASE_ARTIFACT_QUALITY_GAP/, 'artifact quality failures should be a hard publication gate')
assert.match(server, /const validationWarnings = await validateGeneratedTestcaseArtifactContent[\s\S]*warnings\.push\(\.\.\.validationWarnings\)/, 'non-structural validation gaps should remain publish warnings')
assert.match(
  server,
  /enhanceGeneratedTestcaseExecutionMemoryHtml\(\s*enhanceTestcaseFlowPanelHtml\(enhanceGeneratedTestcaseSqlPanelHtml\(rawContent\)\)/,
  'existing HTML report previews should receive the same flow and SQL enhancement pipeline'
)

console.log('testcase artifact quality checks passed')
