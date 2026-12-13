/**
 * 实体图画布的几何与视图数学。
 *
 * 移植自 Octop 1.0.3b12 的 `knowledgeGraphLayout.ts` + `knowledgeGraphView.ts`
 * （MIT）。原实现是 TS + d3 无关的纯函数，这里去掉类型后原样保留算法：
 *
 * - 布局：固定黄金角螺旋起点 + Fruchterman–Reingold 斥力/弹簧 + 向心引力 +
 *   冷却，最后把外接框等比拉伸到画布内，再做一轮「最小间距」分离。
 *   起点不含随机数，所以同一份图每次画出来一样，截图验收与回归才有意义。
 * - 视图：`screen = point * scale + (x, y)`，缩放始终围绕鼠标所在点。
 * - 标签：按「聚焦 → 邻居 → 提及数」排序后做矩形碰撞剔除，放不下的不画，
 *   放大后自然露出来。这比 ZCode 旧版「≤16 个节点才全量画标签」更有层次。
 *
 * 与 Octop 的差异只有两处，都写在各函数注释里：节点半径同时看 degree，
 * 以及没有边时保留 ZCode 原有的网格/列表降级（那边没有这个分支）。
 */

export const GRAPH_TYPES = [
  "person",
  "organization",
  "location",
  "product",
  "technology",
  "event",
  "document",
  "concept",
  "time",
  "other",
];

export const GRAPH_TYPE_LABELS = {
  person: "人物",
  organization: "组织",
  location: "地点",
  product: "产品",
  technology: "技术",
  event: "事件",
  document: "文档",
  concept: "概念",
  time: "时间",
  other: "其他",
};

export function graphEntityType(type) {
  return GRAPH_TYPES.includes(type) ? type : "other";
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const GRAVITY = 0.6;
const MAX_STRETCH = 1.5;
const MIN_GAP = 34;
const MAX_IDEAL = 120;
const SEPARATION_PASSES = 60;

function idOf(node) {
  return String(node?.id ?? node?.slug ?? node?.path ?? node?.label ?? "");
}

function labelOf(node) {
  return String(node?.label ?? node?.title ?? node?.name ?? node?.path ?? node?.id ?? "");
}

function endpointId(value) {
  if (value && typeof value === "object") return idOf(value);
  return String(value ?? "");
}

/**
 * 把后端三种图（wiki / 文档 / 实体）统一成画布输入。
 *
 * 实体图多了 `type`（10 类）与 `mentions`（提及次数）；wiki/文档图没有，
 * 分别退化成 `other` 与 1，所以同一个组件能吃三种数据。
 */
export function normalizeGraph(rawNodes, rawEdges, limit = 260) {
  const nodes = [];
  const seen = new Set();
  for (const raw of rawNodes || []) {
    if (!raw || typeof raw !== "object") continue;
    const id = idOf(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const mentions = Number(raw.mentions ?? raw.weight ?? raw.count ?? 1);
    nodes.push({
      id,
      label: labelOf(raw) || id,
      type: graphEntityType(String(raw.type ?? raw.category ?? "other")),
      description: String(raw.description ?? raw.summary ?? ""),
      mentions: Number.isFinite(mentions) && mentions > 0 ? mentions : 1,
      degree: 0,
      raw,
    });
    if (nodes.length >= limit) break;
  }

  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edges = [];
  const edgeSeen = new Set();
  for (const raw of rawEdges || []) {
    if (!raw || typeof raw !== "object") continue;
    const source = endpointId(raw.source ?? raw.from);
    const target = endpointId(raw.target ?? raw.to);
    if (!source || !target || source === target) continue;
    const from = byId.get(source);
    const to = byId.get(target);
    if (!from || !to) continue;
    const label = String(raw.label ?? raw.type ?? "");
    const key = `${source}>${target}:${label}`;
    if (edgeSeen.has(key)) continue;
    edgeSeen.add(key);
    edges.push({
      id: key,
      source,
      target,
      label,
      weight: Number.isFinite(Number(raw.weight)) ? Number(raw.weight) : 1,
    });
    from.degree += 1;
    to.degree += 1;
  }
  return { nodes, edges };
}

/** Ids of the nodes one edge away from *id* (not including it). */
export function neighborIds(id, edges) {
  const out = new Set();
  for (const edge of edges) {
    if (edge.source === id) out.add(edge.target);
    else if (edge.target === id) out.add(edge.source);
  }
  return out;
}

/**
 * Push apart nodes closer than *gap*, keeping them inside the box.
 *
 * The force pass balances whole clusters, so a busy hub can still end up with
 * neighbours drawn on top of each other and their labels unreadable.
 */
function separate(xs, ys, gap, bounds) {
  const count = xs.length;
  for (let pass = 0; pass < SEPARATION_PASSES; pass += 1) {
    let moved = false;
    for (let a = 0; a < count; a += 1) {
      for (let b = a + 1; b < count; b += 1) {
        let offsetX = xs[b] - xs[a];
        let offsetY = ys[b] - ys[a];
        let distance = Math.hypot(offsetX, offsetY);
        if (distance >= gap) continue;
        if (distance < 0.01) {
          // Same spot: split along a fixed direction so the result stays stable.
          offsetX = Math.cos(a + b);
          offsetY = Math.sin(a + b);
          distance = 1;
        }
        const push = (gap - distance) / 2;
        const unitX = offsetX / distance;
        const unitY = offsetY / distance;
        xs[a] -= unitX * push;
        ys[a] -= unitY * push;
        xs[b] += unitX * push;
        ys[b] += unitY * push;
        moved = true;
      }
    }
    for (let index = 0; index < count; index += 1) {
      xs[index] = Math.min(Math.max(xs[index], bounds.left), bounds.right);
      ys[index] = Math.min(Math.max(ys[index], bounds.top), bounds.bottom);
    }
    if (!moved) break;
  }
}

/**
 * 力导向布局，返回 id → {x, y}。
 *
 * 无边的图不走力模拟：斥力会把孤立节点均匀推到四角，实测就是「一圈贴在边
 * 上的点」。改用网格铺开，既均匀又不重叠（ZCode 旧版同样结论，保留）。
 */
export function layoutGraph(nodes, edges, options) {
  const { width, height } = options;
  const margin = options.margin ?? 40;
  const maxStretch = options.maxStretch ?? MAX_STRETCH;
  const iterations = options.iterations ?? 300;
  const positions = new Map();
  if (!nodes.length) return positions;

  const centerX = width / 2;
  const centerY = height / 2;
  if (nodes.length === 1) {
    positions.set(nodes[0].id, { x: centerX, y: centerY });
    return positions;
  }

  const innerWidth = Math.max(width - margin * 2, 1);
  const innerHeight = Math.max(height - margin * 2, 1);
  const spread = Math.min(innerWidth, innerHeight) / 2;
  const xs = new Float64Array(nodes.length);
  const ys = new Float64Array(nodes.length);
  const indexOf = new Map();
  nodes.forEach((node, index) => {
    indexOf.set(node.id, index);
    const radius = spread * Math.sqrt((index + 0.5) / nodes.length);
    xs[index] = centerX + radius * Math.cos(index * GOLDEN_ANGLE);
    ys[index] = centerY + radius * Math.sin(index * GOLDEN_ANGLE);
  });
  const links = edges
    .map((edge) => [indexOf.get(edge.source), indexOf.get(edge.target)])
    .filter(
      (pair) =>
        pair[0] !== undefined && pair[1] !== undefined && pair[0] !== pair[1],
    );

  if (!links.length) {
    const cols = Math.max(1, Math.ceil(Math.sqrt(nodes.length * (width / Math.max(1, height)))));
    const rows = Math.ceil(nodes.length / cols);
    const cellW = innerWidth / cols;
    const cellH = innerHeight / rows;
    nodes.forEach((node, index) => {
      const col = index % cols;
      const row = Math.floor(index / cols);
      positions.set(node.id, {
        x: margin + cellW * (col + 0.5),
        y: margin + cellH * (row + 0.5),
      });
    });
    return positions;
  }

  const ideal = Math.min(
    Math.sqrt((innerWidth * innerHeight) / nodes.length),
    MAX_IDEAL,
  );
  const dx = new Float64Array(nodes.length);
  const dy = new Float64Array(nodes.length);
  for (let step = 0; step < iterations; step += 1) {
    dx.fill(0);
    dy.fill(0);
    for (let a = 0; a < nodes.length; a += 1) {
      for (let b = a + 1; b < nodes.length; b += 1) {
        const offsetX = xs[a] - xs[b];
        const offsetY = ys[a] - ys[b];
        const distance = Math.max(Math.hypot(offsetX, offsetY), 0.01);
        const push = (ideal * ideal) / distance;
        dx[a] += (offsetX / distance) * push;
        dy[a] += (offsetY / distance) * push;
        dx[b] -= (offsetX / distance) * push;
        dy[b] -= (offsetY / distance) * push;
      }
    }
    for (const [a, b] of links) {
      const offsetX = xs[a] - xs[b];
      const offsetY = ys[a] - ys[b];
      const distance = Math.max(Math.hypot(offsetX, offsetY), 0.01);
      const pull = (distance * distance) / ideal;
      dx[a] -= (offsetX / distance) * pull;
      dy[a] -= (offsetY / distance) * pull;
      dx[b] += (offsetX / distance) * pull;
      dy[b] += (offsetY / distance) * pull;
    }
    const limit = (spread / 4) * (1 - step / iterations) + 0.5;
    for (let index = 0; index < nodes.length; index += 1) {
      dx[index] += (centerX - xs[index]) * GRAVITY;
      dy[index] += (centerY - ys[index]) * GRAVITY;
      const move = Math.max(Math.hypot(dx[index], dy[index]), 0.01);
      const capped = Math.min(move, limit);
      xs[index] += (dx[index] / move) * capped;
      ys[index] += (dy[index] / move) * capped;
    }
  }

  // 模拟本身无界：先把外接框装进画布，再让分离逻辑处理重叠。小图不做拉伸，
  // 否则三五个点会被甩到四角（maxStretch 封顶 1.5）。
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const spanX = Math.max(Math.max(...xs) - minX, 1);
  const spanY = Math.max(Math.max(...ys) - minY, 1);
  const scaleX = Math.min(innerWidth / spanX, maxStretch);
  const scaleY = Math.min(innerHeight / spanY, maxStretch);
  for (let index = 0; index < nodes.length; index += 1) {
    xs[index] = centerX + (xs[index] - minX - spanX / 2) * scaleX;
    ys[index] = centerY + (ys[index] - minY - spanY / 2) * scaleY;
  }
  separate(xs, ys, options.minGap ?? MIN_GAP, {
    left: margin,
    top: margin,
    right: width - margin,
    bottom: height - margin,
  });
  nodes.forEach((node, index) => {
    positions.set(node.id, { x: xs[index], y: ys[index] });
  });
  return positions;
}

// ── 视图（平移 / 缩放）──────────────────────────────────────────────────

export const IDENTITY_VIEW = { x: 0, y: 0, scale: 1 };
export const MIN_SCALE = 0.3;
export const MAX_SCALE = 5;

export function clampScale(scale) {
  return Math.min(Math.max(scale, MIN_SCALE), MAX_SCALE);
}

/** Zoom by *factor* while the canvas point *at* stays under the cursor. */
export function zoomAt(view, factor, at) {
  const scale = clampScale(view.scale * factor);
  const ratio = scale / view.scale;
  return {
    scale,
    x: at.x - (at.x - view.x) * ratio,
    y: at.y - (at.y - view.y) * ratio,
  };
}

/** The view that puts *point* in the middle of the canvas at *scale*. */
export function centerOn(point, scale, width, height) {
  const next = clampScale(scale);
  return {
    scale: next,
    x: width / 2 - point.x * next,
    y: height / 2 - point.y * next,
  };
}

/** The view that fits every point inside the canvas with *margin* to spare. */
export function fitView(points, width, height, margin = 56) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  if (!Number.isFinite(minX)) return IDENTITY_VIEW;
  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);
  const scale = clampScale(
    Math.min((width - margin * 2) / spanX, (height - margin * 2) / spanY, 1),
  );
  return centerOn(
    { x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
    scale,
    width,
    height,
  );
}

export function easeOutCubic(t) {
  const clamped = Math.min(Math.max(t, 0), 1);
  return 1 - (1 - clamped) ** 3;
}

export function mix(from, to, t) {
  return from + (to - from) * t;
}

export function mixView(from, to, t) {
  return {
    x: mix(from.x, to.x, t),
    y: mix(from.y, to.y, t),
    scale: mix(from.scale, to.scale, t),
  };
}

export function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Rough rendered width: CJK glyphs are about one em, Latin about 0.6 em. */
export function textWidth(text, fontSize) {
  let width = 0;
  for (const char of text) {
    width += /[\u2e80-\uffff]/.test(char) ? fontSize : fontSize * 0.6;
  }
  return width;
}

/**
 * Ids of the labels that fit without overlapping, taken in the given order.
 *
 * Callers pass the most important labels first, so on a crowded canvas the
 * well-known entities keep their names and zooming in reveals the rest.
 * *placed* collects the boxes taken, so a later call can fit around them.
 */
export function placeLabels(candidates, fontSize, placed = []) {
  const pad = fontSize * 0.3;
  const shown = new Set();
  for (const candidate of candidates) {
    const half = textWidth(candidate.text, fontSize) / 2 + pad;
    const box = {
      left: candidate.x - half,
      right: candidate.x + half,
      top: candidate.y - fontSize - pad,
      bottom: candidate.y + fontSize * 0.3 + pad,
    };
    const collides = placed.some(
      (other) =>
        other.left < box.right &&
        box.left < other.right &&
        other.top < box.bottom &&
        box.top < other.bottom,
    );
    if (collides && !candidate.force) continue;
    placed.push(box);
    shown.add(candidate.id);
  }
  return shown;
}
