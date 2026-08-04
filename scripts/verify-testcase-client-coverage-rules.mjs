import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const server = await readFile(new URL('server/index.mjs', root), 'utf8')
const mindmapRules = await readFile(new URL('config/mindmap-output-rules.md', root), 'utf8')
const xmindProfile = await readFile(new URL('config/xmind-style-profile.json', root), 'utf8')
const testcaseRiskRules = await readFile(new URL('config/testcase-risk-rules.md', root), 'utf8')
const autocaseSkill = await readFile('/Users/wangchengjun/.codex/skills/autocase/SKILL.md', 'utf8')

for (const [name, text] of [
  ['server prompt', server],
  ['mindmap rules', mindmapRules],
  ['xmind profile', xmindProfile],
  ['testcase risk rules', testcaseRiskRules],
  ['autocase skill', autocaseSkill]
]) {
  assert.match(text, /用户端/, `${name} should use a dedicated user-side bucket`)
  assert.match(text, /三端一致性/, `${name} should require cross-user-side consistency coverage`)
  assert.match(text, /返回\/关闭|返回.*关闭|关闭.*返回/, `${name} should cover return and close recovery paths`)
  assert.match(text, /切换门店|重新选择/, `${name} should cover store switching or reselection`)
  assert.match(text, /风险推导|隐性风险/, `${name} should preserve inferred-risk coverage`)
  assert.match(text, /权益|兑换码|兑换中心/, `${name} should trigger user-side risks for exchange scenarios`)
}

assert.match(server, /data-case-filter="client"/, 'HTML testcase filters should include client when user-side cases exist')
assert.match(server, /TESTCASE_RISK_RULES_TEXT/, 'testcase generation should include project risk rules')
assert.doesNotMatch(mindmapRules, /一级功能类固定优先为 `后台`、`前端`、`后端`、`供应链`/, 'old mindmap bucket order should not remain')

console.log('testcase user-side coverage rule checks passed')
