/**
 * 知识图谱的轻量力导向渲染。
 *
 * [为什么自己写] EvoFlow 的 `KnowledgeForceGraph` 依赖它自己的
 * `lib/knowledge-graph-layout.js` 与 `react-force-graph-2d`，两个都没有随页面
 * 搬迁；为了打开图谱功能再把整套重型依赖搬进来不划算。这里用确定性的
 * 斥力 + 弹簧 + 向心布局画 SVG，覆盖 Wiki 链接图 / 文档链接图 / 实体图三种
 * `{ nodes, edges }` 数据，节点点击交给宿主处理。
 *
 * 不引入随机数：同一份图每次布局一致，便于截图验收与回归。
 */
import { useEffect, useMemo, useRef, useState } from "react";

const DEFAULT_WIDTH = 760;
const DEFAULT_HEIGHT = 420;
const PADDING = 60;
const MAX_RENDER_NODES = 180;

function nodeIdOf(node) {
  return String(node?.id ?? node?.slug ?? node?.path ?? node?.label ?? "");
}

function nodeLabelOf(node) {
  return String(node?.label ?? node?.title ?? node?.name ?? node?.path ?? node?.id ?? "");
}

function endpointId(value) {
  if (value && typeof value === "object") return nodeIdOf(value);
  return String(value ?? "");
}

function normalizeGraph(rawNodes, rawEdges) {
  const nodes = [];
  const seen = new Set();
  for (const raw of rawNodes || []) {
    if (!raw || typeof raw !== "object") continue;
    const id = nodeIdOf(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    nodes.push({
      id,
      label: nodeLabelOf(raw) || id,
      category: String(raw.category ?? raw.pageType ?? raw.type ?? "node"),
      raw,
    });
    if (nodes.length >= MAX_RENDER_NODES) break;
  }
  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges = [];
  const edgeSeen = new Set();
  for (const raw of rawEdges || []) {
    if (!raw || typeof raw !== "object") continue;
    const source = endpointId(raw.source ?? raw.from);
    const target = endpointId(raw.target ?? raw.to);
    if (!source || !target || source === target) continue;
    if (!nodeIds.has(source) || !nodeIds.has(target)) continue;
    const key = `${source}->${target}:${String(raw.type ?? raw.label ?? "")}`;
    if (edgeSeen.has(key)) continue;
    edgeSeen.add(key);
    edges.push({ id: key, source, target, label: String(raw.label ?? raw.type ?? "") });
  }
  return { nodes, edges };
}

/**
 * 确定性力导向布局：斥力让节点散开，边把关联节点拉近，向心引力防止漂移。
 * O(n² × ticks) 对知识库规模（≤180 节点）足够，且不依赖 d3-force。
 */
/**
 * 无边的图用网格布局。
 *
 * 修复原因（2026-12-03）：斥力对孤立节点会把它们均匀推散，最后被边界夹在画布四边，
 * 视觉上变成「一圈贴在边上的点」——实测 45 个文档节点就是这种效果。
 * 没有关系数据时网格更符合企业软件的扫读习惯，也天然不重叠。
 */
function computeGridLayout(nodes, width, height) {
  const count = nodes.length;
  const result = new Map();
  if (!count) return result;
  const cols = Math.max(1, Math.ceil(Math.sqrt(count * (width / Math.max(1, height)))));
  const rows = Math.ceil(count / cols);
  const cellW = (width - PADDING * 2) / cols;
  const cellH = (height - PADDING * 2) / rows;
  nodes.forEach((node, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    result.set(node.id, {
      x: PADDING + cellW * (col + 0.5),
      y: PADDING + cellH * (row + 0.5),
      degree: 0,
    });
  });
  return result;
}

function computeLayout(nodes, edges, width, height) {
  const count = nodes.length;
  if (!count) return new Map();
  if (!edges.length) return computeGridLayout(nodes, width, height);
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) * 0.32;
  const points = nodes.map((node, index) => {
    const angle = (Math.PI * 2 * index) / count - Math.PI / 2;
    return {
      id: node.id,
      x: cx + Math.cos(angle) * radius,
      y: cy + Math.sin(angle) * radius,
      vx: 0,
      vy: 0,
      degree: 0,
    };
  });
  const byId = new Map(points.map((point) => [point.id, point]));
  const links = [];
  for (const edge of edges) {
    const a = byId.get(edge.source);
    const b = byId.get(edge.target);
    if (!a || !b) continue;
    a.degree += 1;
    b.degree += 1;
    links.push([a, b]);
  }

  const ticks = count > 80 ? 120 : 220;
  for (let tick = 0; tick < ticks; tick += 1) {
    // 节点间斥力
    for (let i = 0; i < points.length; i += 1) {
      const a = points[i];
      for (let j = i + 1; j < points.length; j += 1) {
        const b = points[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let dist2 = dx * dx + dy * dy;
        if (dist2 < 1) {
          // 完全重合时给一个确定性偏移，避免除零。
          dx = (i - j) * 0.01 || 0.01;
          dy = 0.01;
          dist2 = dx * dx + dy * dy;
        }
        const force = 2600 / dist2;
        const dist = Math.sqrt(dist2);
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }
    }
    // 边的弹簧力
    for (const [a, b] of links) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const force = (dist - 96) * 0.015;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      a.vx += fx;
      a.vy += fy;
      b.vx -= fx;
      b.vy -= fy;
    }
    // 向心引力 + 阻尼 + 边界
    const pad = PADDING;
    for (const point of points) {
      point.vx += (cx - point.x) * 0.0018;
      point.vy += (cy - point.y) * 0.0018;
      point.vx *= 0.86;
      point.vy *= 0.86;
      point.x = Math.max(pad, Math.min(width - pad, point.x + point.vx));
      point.y = Math.max(pad, Math.min(height - pad, point.y + point.vy));
    }
  }

  // 归一化到画布安全区，避免不同图的尺度差异。
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  const usableW = Math.max(1, width - PADDING * 2);
  const usableH = Math.max(1, height - PADDING * 2);
  const scale = Math.min(
    usableW / Math.max(1, maxX - minX),
    usableH / Math.max(1, maxY - minY),
    1.5,
  );
  const offsetX = PADDING + (usableW - (maxX - minX) * scale) / 2;
  const offsetY = PADDING + (usableH - (maxY - minY) * scale) / 2;
  const result = new Map();
  for (const point of points) {
    result.set(point.id, {
      x: offsetX + (point.x - minX) * scale,
      y: offsetY + (point.y - minY) * scale,
      degree: point.degree,
    });
  }
  return result;
}

function truncateLabel(value, max = 14) {
  const text = String(value || "");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export default function KnowledgeForceGraph({
  rawNodes = [],
  rawEdges = [],
  width = DEFAULT_WIDTH,
  height = DEFAULT_HEIGHT,
  onNodeClick,
  className = "",
}) {
  const graph = useMemo(() => normalizeGraph(rawNodes, rawEdges), [rawNodes, rawEdges]);
  const positions = useMemo(
    () => computeLayout(graph.nodes, graph.edges, width, height),
    [graph, width, height],
  );
  const [hoverId, setHoverId] = useState("");
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 });
  const dragRef = useRef(null);
  const svgRef = useRef(null);

  // React 的 onWheel 在部分版本是 passive 的，preventDefault 无效；图内缩放要
  // 阻止页面滚动，所以挂原生非 passive 监听。
  useEffect(() => {
    const element = svgRef.current;
    if (!element) return undefined;
    const onWheel = (event) => {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.12 : 0.89;
      const rect = element.getBoundingClientRect();
      const px = ((event.clientX - rect.left) / rect.width) * width;
      const py = ((event.clientY - rect.top) / rect.height) * height;
      setView((current) => {
        const nextScale = Math.min(3, Math.max(0.35, current.scale * factor));
        const ratio = nextScale / current.scale;
        return {
          scale: nextScale,
          x: px - (px - current.x) * ratio,
          y: py - (py - current.y) * ratio,
        };
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [width, height]);

  // 换图时重置缩放，避免沿用上一张图的视口。
  useEffect(() => {
    setView({ scale: 1, x: 0, y: 0 });
    setHoverId("");
  }, [rawNodes, rawEdges]);

  const connected = useMemo(() => {
    if (!hoverId) return null;
    const ids = new Set([hoverId]);
    for (const edge of graph.edges) {
      if (edge.source === hoverId) ids.add(edge.target);
      if (edge.target === hoverId) ids.add(edge.source);
    }
    return ids;
  }, [graph.edges, hoverId]);

  if (!graph.nodes.length) {
    return <div className="ko-empty">暂无图谱数据</div>;
  }

  /*
   * 没有关系边时不画图，直接给可点的节点清单。
   *
   * 修复原因（2026-12-03）：无边数据画出来只是一堆无名圆点（实测 45 个文档节点），
   * 既看不出内容也点不明白。企业软件里这种情形应该是「列表」，让人直接读名字、
   * 点进去看正文；只有真正存在关系时才值得画成图。
   */
  if (!graph.edges.length) {
    return (
      <div className="ko-graph-list" data-testid="ko-graph-node-list">
        <p className="ko-graph-list__hint">
          当前没有关系数据，先按文档列表展示。
        </p>
        <div className="ko-graph-list__grid">
          {graph.nodes.map((node) => (
            <button
              className="ko-graph-list__item"
              key={node.id}
              onClick={() => onNodeClick?.(node.raw)}
              title={node.label}
              type="button"
            >
              <span className="ko-graph-list__dot" aria-hidden="true" />
              <span className="ko-graph-list__label">{node.label}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  // 修复原因（2026-12-03）：原先 <=50 个节点就全量画标签，实测 45 个文档名重叠成糊。
  // 现在只在稀疏图（<=16）常显；其余图靠悬停显示当前节点与邻接标签。
  const showLabels = graph.nodes.length <= 16;

  const handlePointerDown = (event) => {
    if (event.button !== 0) return;
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: view.x,
      originY: view.y,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove = (event) => {
    const drag = dragRef.current;
    if (!drag) return;
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const dx = ((event.clientX - drag.startX) / rect.width) * width;
    const dy = ((event.clientY - drag.startY) / rect.height) * height;
    setView((current) => ({ ...current, x: drag.originX + dx, y: drag.originY + dy }));
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  return (
    <svg
      aria-label="知识图谱"
      className={`ko-force-graph ${className}`.trim()}
      onPointerDown={handlePointerDown}
      onPointerLeave={handlePointerUp}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      ref={svgRef}
      role="img"
      style={{ width: "100%", height: "100%", display: "block", touchAction: "none" }}
      viewBox={`0 0 ${width} ${height}`}
    >
      <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
        {graph.edges.map((edge) => {
          const from = positions.get(edge.source);
          const to = positions.get(edge.target);
          if (!from || !to) return null;
          const active = !connected || (connected.has(edge.source) && connected.has(edge.target));
          return (
            <line
              key={edge.id}
              opacity={active ? 0.32 : 0.08}
              stroke="var(--kb-border, #8a8f98)"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
              x1={from.x}
              x2={to.x}
              y1={from.y}
              y2={to.y}
            >
              <title>{edge.label}</title>
            </line>
          );
        })}
        {graph.nodes.map((node) => {
          const point = positions.get(node.id);
          if (!point) return null;
          const radius = 4.5 + Math.min(6, point.degree * 0.8);
          const active = !connected || connected.has(node.id);
          const label = truncateLabel(node.label);
          // 靠边的节点把标签向画布内侧对齐，避免文字被容器裁掉。
          const anchor = point.x < 110 ? "start" : point.x > width - 110 ? "end" : "middle";
          const labelX = anchor === "start" ? -radius : anchor === "end" ? radius : 0;
          return (
            <g
              key={node.id}
              opacity={active ? 1 : 0.3}
              onClick={() => onNodeClick?.(node.raw)}
              onMouseEnter={() => setHoverId(node.id)}
              onMouseLeave={() => setHoverId("")}
              style={{ cursor: onNodeClick ? "pointer" : "default" }}
              transform={`translate(${point.x} ${point.y})`}
            >
              <title>{node.label}</title>
              <circle
                fill="var(--kb-blue, #4f7cff)"
                r={radius}
                stroke="var(--kb-bg, #fff)"
                strokeWidth={1.5}
              />
              {showLabels || point.degree >= 2 || hoverId === node.id ? (
                <text
                  fill="var(--kb-text-secondary, #666)"
                  fontFamily="var(--font-sans, sans-serif)"
                  fontSize={10.5}
                  paintOrder="stroke"
                  pointerEvents="none"
                  stroke="var(--kb-bg, #fff)"
                  strokeWidth={3}
                  textAnchor={anchor}
                  x={labelX}
                  y={-radius - 6}
                >
                  {label}
                </text>
              ) : null}
            </g>
          );
        })}
      </g>
    </svg>
  );
}
