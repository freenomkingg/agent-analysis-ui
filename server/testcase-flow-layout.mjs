const FLOW_NODE_CLASS_RE = /(?:^|\s)(?:flow-node|flow-node-strong|flow-decision|fc-node|fc-strong|fc-warn|fc-ok|fc-stop|fc-chip)(?:\s|$)/
const FLOW_EDGE_CLASS_RE = /(?:^|\s)(?:flow-arrow(?:-soft)?|fc-arrow)(?:\s|$)/

function attrValue(tag, name) {
  const match = String(tag || '').match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i'))
  return match ? match[1] : ''
}

function numberAttr(tag, name) {
  const value = Number(attrValue(tag, name))
  return Number.isFinite(value) ? value : null
}

function flowNodeLabelAfter(text, startIndex) {
  const after = String(text || '').slice(startIndex, startIndex + 800)
  const labels = [...after.matchAll(/<text\b[^>]*class=["'][^"']*\b(?:flow-text|fc-text)\b[^"']*["'][^>]*>([\s\S]*?)<\/text>/gi)]
    .slice(0, 2)
    .map((match) => match[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  return labels.join(' ') || '未命名节点'
}

function polygonBBox(points) {
  const nums = String(points || '').trim().split(/[\s,]+/).map(Number).filter(Number.isFinite)
  if (nums.length < 4) return null
  const xs = []
  const ys = []
  for (let i = 0; i < nums.length - 1; i += 2) {
    xs.push(nums[i])
    ys.push(nums[i + 1])
  }
  return {
    x: Math.min(...xs),
    y: Math.min(...ys),
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys)
  }
}

function extractFlowNodeBoxes(value) {
  const boxes = []
  const tagRe = /<(rect|polygon)\b[^>]*class=["'][^"']*\b(?:flow-node|flow-node-strong|flow-decision|fc-node|fc-strong|fc-warn|fc-ok|fc-stop|fc-chip)\b[^"']*["'][^>]*>/gi
  for (const match of value.matchAll(tagRe)) {
    const tag = match[0]
    const kind = match[1].toLowerCase()
    let box = null
    if (kind === 'rect') {
      const x = numberAttr(tag, 'x')
      const y = numberAttr(tag, 'y')
      const width = numberAttr(tag, 'width')
      const height = numberAttr(tag, 'height')
      if ([x, y, width, height].every((number) => number != null)) box = { x, y, width, height }
    } else {
      box = polygonBBox(attrValue(tag, 'points'))
    }
    if (!box || box.width <= 0 || box.height <= 0) continue
    boxes.push({ ...box, kind, label: flowNodeLabelAfter(value, match.index + tag.length) })
  }

  const callRe = /\bnode\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]/gi
  for (const match of value.matchAll(callRe)) {
    if (!FLOW_NODE_CLASS_RE.test(match[5])) continue
    const box = { x: Number(match[1]), y: Number(match[2]), width: Number(match[3]), height: Number(match[4]) }
    if (![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.width <= 0 || box.height <= 0) continue
    boxes.push({ ...box, kind: 'rect', label: match[6].replace(/\s+/g, ' ').trim() || '未命名节点' })
  }
  return boxes
}

function point(x, y) {
  return { x: Number(x), y: Number(y) }
}

function pathSegments(pathData, edgeIndex) {
  const tokens = String(pathData || '').match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || []
  const segments = []
  let command = ''
  let cursor = point(0, 0)
  let subpathStart = point(0, 0)
  let index = 0
  const isCommand = (token) => /^[a-zA-Z]$/.test(token)
  const add = (next) => {
    if ([cursor.x, cursor.y, next.x, next.y].every(Number.isFinite) && (cursor.x !== next.x || cursor.y !== next.y)) {
      segments.push({ a: { ...cursor }, b: { ...next }, edgeIndex })
    }
    cursor = next
  }
  while (index < tokens.length) {
    if (isCommand(tokens[index])) command = tokens[index++]
    if (!command) break
    const relative = command === command.toLowerCase()
    const upper = command.toUpperCase()
    const nextNumber = () => Number(tokens[index++])
    const absolute = (x, y) => point(relative ? cursor.x + x : x, relative ? cursor.y + y : y)
    if (upper === 'M' || upper === 'L') {
      if (index + 1 >= tokens.length || isCommand(tokens[index])) continue
      const next = absolute(nextNumber(), nextNumber())
      if (upper === 'M') {
        cursor = next
        subpathStart = { ...next }
        command = relative ? 'l' : 'L'
      } else add(next)
    } else if (upper === 'H') {
      if (index >= tokens.length || isCommand(tokens[index])) continue
      const x = nextNumber()
      add(point(relative ? cursor.x + x : x, cursor.y))
    } else if (upper === 'V') {
      if (index >= tokens.length || isCommand(tokens[index])) continue
      const y = nextNumber()
      add(point(cursor.x, relative ? cursor.y + y : y))
    } else if (upper === 'Z') {
      add({ ...subpathStart })
      command = ''
    } else {
      const arity = { C: 6, S: 4, Q: 4, T: 2, A: 7 }[upper]
      if (!arity || index + arity - 1 >= tokens.length || isCommand(tokens[index])) {
        command = ''
        continue
      }
      const values = Array.from({ length: arity }, nextNumber)
      const next = absolute(values[arity - 2], values[arity - 1])
      cursor = next
    }
  }
  return segments
}

function extractFlowEdgeSegments(value) {
  const segments = []
  const tagRe = /<(path|line|polyline)\b[^>]*class=["']([^"']*)["'][^>]*>/gi
  let edgeIndex = 0
  for (const match of value.matchAll(tagRe)) {
    if (!FLOW_EDGE_CLASS_RE.test(match[2])) continue
    const tag = match[0]
    const kind = match[1].toLowerCase()
    const currentEdge = edgeIndex++
    if (kind === 'path') {
      segments.push(...pathSegments(attrValue(tag, 'd'), currentEdge))
      continue
    }
    if (kind === 'line') {
      const values = ['x1', 'y1', 'x2', 'y2'].map((name) => numberAttr(tag, name))
      if (values.every((number) => number != null)) {
        segments.push({ a: point(values[0], values[1]), b: point(values[2], values[3]), edgeIndex: currentEdge })
      }
      continue
    }
    const nums = attrValue(tag, 'points').trim().split(/[\s,]+/).map(Number).filter(Number.isFinite)
    for (let index = 0; index + 3 < nums.length; index += 2) {
      segments.push({ a: point(nums[index], nums[index + 1]), b: point(nums[index + 2], nums[index + 3]), edgeIndex: currentEdge })
    }
  }
  return segments
}

function overlapArea(a, b) {
  const x = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  const y = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  return x * y
}

function boxDistance(a, b) {
  const dx = Math.max(a.x - (b.x + b.width), b.x - (a.x + a.width), 0)
  const dy = Math.max(a.y - (b.y + b.height), b.y - (a.y + a.height), 0)
  return Math.sqrt(dx * dx + dy * dy)
}

function segmentIntersectsBoxInterior(segment, box, inset = 2) {
  const rect = {
    left: box.x + inset,
    right: box.x + box.width - inset,
    top: box.y + inset,
    bottom: box.y + box.height - inset
  }
  if (rect.left >= rect.right || rect.top >= rect.bottom) return false
  let tMin = 0
  let tMax = 1
  const dx = segment.b.x - segment.a.x
  const dy = segment.b.y - segment.a.y
  const clips = [
    [-dx, segment.a.x - rect.left],
    [dx, rect.right - segment.a.x],
    [-dy, segment.a.y - rect.top],
    [dy, rect.bottom - segment.a.y]
  ]
  for (const [p, q] of clips) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return false
      continue
    }
    const ratio = q / p
    if (p < 0) tMin = Math.max(tMin, ratio)
    else tMax = Math.min(tMax, ratio)
    if (tMin > tMax) return false
  }
  return tMax >= 0 && tMin <= 1
}

function sharedCollinearLength(first, second, tolerance = 0.5) {
  const firstHorizontal = Math.abs(first.a.y - first.b.y) <= tolerance
  const secondHorizontal = Math.abs(second.a.y - second.b.y) <= tolerance
  if (firstHorizontal && secondHorizontal && Math.abs(first.a.y - second.a.y) <= tolerance) {
    return Math.max(0, Math.min(Math.max(first.a.x, first.b.x), Math.max(second.a.x, second.b.x)) - Math.max(Math.min(first.a.x, first.b.x), Math.min(second.a.x, second.b.x)))
  }
  const firstVertical = Math.abs(first.a.x - first.b.x) <= tolerance
  const secondVertical = Math.abs(second.a.x - second.b.x) <= tolerance
  if (firstVertical && secondVertical && Math.abs(first.a.x - second.a.x) <= tolerance) {
    return Math.max(0, Math.min(Math.max(first.a.y, first.b.y), Math.max(second.a.y, second.b.y)) - Math.max(Math.min(first.a.y, first.b.y), Math.min(second.a.y, second.b.y)))
  }
  return 0
}

function analyzeSvgFlowLayout(svg, minimumGap) {
  const boxes = extractFlowNodeBoxes(svg)
  const segments = extractFlowEdgeSegments(svg)
  const nodeOverlaps = []
  const closeNodes = []
  const edgeNodeCrossings = []
  const sharedEdgeSegments = []

  for (let first = 0; first < boxes.length; first += 1) {
    for (let second = first + 1; second < boxes.length; second += 1) {
      const area = overlapArea(boxes[first], boxes[second])
      if (area > 0) {
        nodeOverlaps.push({ first: boxes[first], second: boxes[second], area })
        continue
      }
      const distance = boxDistance(boxes[first], boxes[second])
      if (distance < minimumGap) closeNodes.push({ first: boxes[first], second: boxes[second], distance })
    }
  }

  for (const segment of segments) {
    for (const box of boxes) {
      // A decision diamond only occupies part of its bounding box; rectangle
      // intersection would incorrectly reject arrows that leave a diagonal edge.
      if (box.kind === 'polygon') continue
      if (segmentIntersectsBoxInterior(segment, box)) edgeNodeCrossings.push({ segment, box })
    }
  }

  for (let first = 0; first < segments.length; first += 1) {
    for (let second = first + 1; second < segments.length; second += 1) {
      if (segments[first].edgeIndex === segments[second].edgeIndex) continue
      const length = sharedCollinearLength(segments[first], segments[second])
      if (length >= 12) sharedEdgeSegments.push({ first: segments[first], second: segments[second], length })
    }
  }
  return { boxes, segments, nodeOverlaps, closeNodes, edgeNodeCrossings, sharedEdgeSegments }
}

export function analyzeFlowLayout(text, { minimumGap = 24 } = {}) {
  const value = String(text || '')
  const svgs = [...value.matchAll(/<svg\b[\s\S]*?<\/svg>/gi)].map((match) => match[0])
  return (svgs.length ? svgs : [value]).map((svg, index) => ({ index, ...analyzeSvgFlowLayout(svg, minimumGap) }))
}

export function hasNonOverlappingFlowNodes(text) {
  return analyzeFlowLayout(text).every((group) => group.nodeOverlaps.length === 0)
}

export function hasSafeFlowNodeSpacing(text) {
  return analyzeFlowLayout(text).every((group) => group.closeNodes.length === 0)
}

export function hasNoFlowEdgesThroughNodes(text) {
  return analyzeFlowLayout(text).every((group) => group.edgeNodeCrossings.length === 0)
}

export function hasNoMergedFlowBranches(text) {
  return analyzeFlowLayout(text).every((group) => group.sharedEdgeSegments.length === 0)
}

export function flowLayoutIssueSummary(text) {
  const summaries = []
  for (const group of analyzeFlowLayout(text)) {
    const prefix = `图${group.index + 1}`
    for (const item of group.nodeOverlaps.slice(0, 2)) summaries.push(`${prefix}节点重叠: ${item.first.label} / ${item.second.label}`)
    for (const item of group.closeNodes.slice(0, 2)) summaries.push(`${prefix}节点过近: ${item.first.label} / ${item.second.label} (${Math.round(item.distance)}px)`)
    for (const item of group.edgeNodeCrossings.slice(0, 2)) summaries.push(`${prefix}连线穿过节点: ${item.box.label}`)
    if (group.sharedEdgeSegments.length) summaries.push(`${prefix}分支连线共线 ${Math.round(group.sharedEdgeSegments[0].length)}px`)
  }
  return summaries.slice(0, 6).join('；')
}
