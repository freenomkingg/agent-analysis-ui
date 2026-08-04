import assert from 'node:assert/strict'
import {
  analyzeFlowLayout,
  hasNoFlowEdgesThroughNodes,
  hasNoMergedFlowBranches,
  hasNonOverlappingFlowNodes,
  hasSafeFlowNodeSpacing
} from '../server/testcase-flow-layout.mjs'

const broken = `
<svg viewBox="0 0 500 320">
  <rect class="flow-node" x="20" y="20" width="100" height="50"/>
  <text class="flow-text">入口</text>
  <rect class="flow-node" x="100" y="40" width="110" height="50"/>
  <text class="flow-text">重叠节点</text>
  <rect class="flow-node" x="230" y="40" width="100" height="50"/>
  <text class="flow-text">目标节点</text>
  <path class="flow-arrow" d="M120 55H280"/>
  <path class="flow-arrow" d="M120 55H180V160"/>
  <path class="flow-arrow" d="M120 55H180V240"/>
</svg>`

const valid = `
<svg viewBox="0 0 600 360">
  <rect class="flow-node" x="20" y="135" width="100" height="50"/>
  <text class="flow-text">入口</text>
  <polygon class="flow-decision" points="210,110 270,160 210,210 150,160"/>
  <text class="flow-text">是否命中</text>
  <rect class="flow-node" x="330" y="55" width="120" height="50"/>
  <text class="flow-text">命中处理</text>
  <rect class="flow-node" x="330" y="235" width="120" height="50"/>
  <text class="flow-text">未命中处理</text>
  <path class="flow-arrow" d="M120 160H150"/>
  <path class="flow-arrow" d="M240 135V80H330"/>
  <path class="flow-arrow" d="M240 185V260H330"/>
</svg>`

assert.equal(hasNonOverlappingFlowNodes(broken), false, 'must reject overlapping cards')
assert.equal(hasNoFlowEdgesThroughNodes(broken), false, 'must reject connectors crossing a card')
assert.equal(hasNoMergedFlowBranches(broken), false, 'must reject branches sharing the same segment')

const brokenAnalysis = analyzeFlowLayout(broken)[0]
assert.ok(brokenAnalysis.nodeOverlaps.length > 0)
assert.ok(brokenAnalysis.edgeNodeCrossings.length > 0)
assert.ok(brokenAnalysis.sharedEdgeSegments.length > 0)

assert.equal(hasNonOverlappingFlowNodes(valid), true)
assert.equal(hasSafeFlowNodeSpacing(valid), true)
assert.equal(hasNoFlowEdgesThroughNodes(valid), true)
assert.equal(hasNoMergedFlowBranches(valid), true)

console.log('testcase flow layout checks passed')
