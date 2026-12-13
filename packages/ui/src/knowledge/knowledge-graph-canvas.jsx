/**
 * 实体图画布 —— Octop 1.0.3b12 `KnowledgeGraphCanvas.tsx` 的移植版。
 *
 * 移植的是**交互与视觉效果**，不是换个皮肤重写一遍：
 * - 布局不做「跳变」，节点从旧位置滑到新位置；新节点按顺序错峰浮现。
 * - 缩放/平移是动画的：滚轮始终围绕光标缩放，双击节点镜头飞过去。
 * - 悬停或选中一个节点 → 它的邻居高亮、其余压暗、关系名浮现在连线中点。
 * - 标签做矩形碰撞剔除，聚焦节点与邻居优先，放大后其余自然露出来。
 * - 左下角图例可按实体类型过滤；右下角是缩放比例。
 *
 * 与 Octop 的三处差异：
 * 1. 去掉了 antd Tooltip / lucide 图标 / i18n，改用仓库现有样式与内联 SVG 图标。
 * 2. 半径除 mentions 外还看 degree（ZCode 的 kg 数据没有 mentions，只有度数）。
 * 3. 保留 ZCode 原有降级：没有边时不画图，直接给可点列表——一堆无名圆点
 *    比列表更难用（2026-12-03 的既有结论）。
 */
import { useEffect, useMemo, useRef, useState } from "react";

import {
  centerOn,
  fitView,
  GRAPH_TYPE_LABELS,
  GRAPH_TYPES,
  IDENTITY_VIEW,
  layoutGraph,
  neighborIds,
  normalizeGraph,
  placeLabels,
  prefersReducedMotion,
  zoomAt,
} from "./knowledge-graph-view.js";

const LABEL_CHARS = 18;
const LABEL_SIZE = 12;
const EDGE_LABEL_SIZE = 11;
/** A press that moves less than this (screen px) is a click, not a drag. */
const DRAG_SLOP = 4;
const BUTTON_ZOOM = 1.4;
const FOCUS_SCALE = 1.6;
const PAN_STEP = 60;
const LAYOUT_MS = 650;
const STAGGER_MS = 260;
const VIEW_MS = 380;

function canAnimate() {
  return (
    typeof window !== "undefined" &&
    typeof window.requestAnimationFrame === "function" &&
    !prefersReducedMotion()
  );
}

/** Move nodes to a new layout instead of jumping there. */
function useAnimatedLayout(target, origin) {
  const shown = useRef(new Map());
  const [frame, setFrame] = useState(() =>
    canAnimate()
      ? { positions: new Map(), appear: new Map() }
      : { positions: target, appear: new Map() },
  );
  const originRef = useRef(origin);
  originRef.current = origin;

  useEffect(() => {
    if (!canAnimate() || target.size === 0) {
      shown.current = target;
      setFrame({ positions: target, appear: new Map() });
      return undefined;
    }
    const from = shown.current;
    const first = from.size === 0;
    const starts = new Map();
    const delays = new Map();
    const fresh = [];
    for (const [id, point] of target) {
      const previous = from.get(id);
      if (previous) {
        starts.set(id, previous);
      } else {
        starts.set(id, first ? originRef.current : point);
        fresh.push(id);
      }
    }
    fresh.forEach((id, index) => {
      delays.set(
        id,
        fresh.length > 1 ? (index / (fresh.length - 1)) * STAGGER_MS : 0,
      );
    });
    const total = LAYOUT_MS + (fresh.length > 1 ? STAGGER_MS : 0);
    const begin = performance.now();
    let handle = 0;
    const tick = (now) => {
      const elapsed = now - begin;
      const positions = new Map();
      const appear = new Map();
      for (const [id, point] of target) {
        const start = starts.get(id) ?? point;
        const delay = delays.get(id) ?? 0;
        const t =
          1 - (1 - Math.min(Math.max((elapsed - delay) / LAYOUT_MS, 0), 1)) ** 3;
        positions.set(id, {
          x: start.x + (point.x - start.x) * t,
          y: start.y + (point.y - start.y) * t,
        });
        if (delays.has(id) && t < 1) appear.set(id, t);
      }
      shown.current = positions;
      setFrame({ positions, appear });
      if (elapsed < total) handle = window.requestAnimationFrame(tick);
    };
    handle = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(handle);
  }, [target]);

  return frame;
}

/** Pan/zoom state that can also glide to a new view. */
function useAnimatedView() {
  const [view, setViewState] = useState(IDENTITY_VIEW);
  const current = useRef(IDENTITY_VIEW);
  const handle = useRef(0);

  const stop = () => {
    if (handle.current) window.cancelAnimationFrame(handle.current);
    handle.current = 0;
  };

  const setView = (next) => {
    stop();
    const value = typeof next === "function" ? next(current.current) : next;
    current.current = value;
    setViewState(value);
  };

  const animateTo = (to) => {
    stop();
    if (!canAnimate()) {
      current.current = to;
      setViewState(to);
      return;
    }
    const from = current.current;
    const begin = performance.now();
    const tick = (now) => {
      const t = Math.min(Math.max((now - begin) / VIEW_MS, 0), 1);
      const eased = 1 - (1 - t) ** 3;
      const value = {
        x: from.x + (to.x - from.x) * eased,
        y: from.y + (to.y - from.y) * eased,
        scale: from.scale + (to.scale - from.scale) * eased,
      };
      current.current = value;
      setViewState(value);
      handle.current = t < 1 ? window.requestAnimationFrame(tick) : 0;
    };
    handle.current = window.requestAnimationFrame(tick);
  };

  useEffect(() => stop, []);

  return { view, viewRef: current, setView, animateTo };
}

export default function KnowledgeGraphCanvas({
  rawNodes = [],
  rawEdges = [],
  width: widthProp = 760,
  height: heightProp = 420,
  selectedId = null,
  onNodeClick,
  className = "",
  emptyHint = "暂无图谱数据",
  totalEntities = null,
}) {
  // 容器实测尺寸（ResizeObserver）；量不到时退回 props，保证首帧也能画。
  const boxRef = useRef(null);
  const [box, setBox] = useState({ width: widthProp, height: heightProp });
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setBox({ width: Math.round(rect.width), height: Math.round(rect.height) });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const width = box.width || widthProp;
  const height = box.height || heightProp;

  // 2026-12-13 性能：269 个节点全量 SVG + 逐帧布局会明显卡顿。Octop 也只画
  // 「提及最多的 N 个」。这里收到 140，配合标签上限，开页基本秒出。
  const graph = useMemo(() => normalizeGraph(rawNodes, rawEdges, 140), [rawNodes, rawEdges]);
  const { view, viewRef, setView, animateTo } = useAnimatedView();
  const svgRef = useRef(null);
  const [grabbing, setGrabbing] = useState(false);
  const [hoveredId, setHoveredId] = useState(null);
  const [dragged, setDragged] = useState(new Map());
  const [hiddenTypes, setHiddenTypes] = useState(() => new Set());
  const gesture = useRef(null);
  const suppressClick = useRef(false);

  const layout = useMemo(
    () => layoutGraph(graph.nodes, graph.edges, { width, height }),
    [graph, width, height],
  );
  const frame = useAnimatedLayout(layout, { x: width / 2, y: height / 2 });

  // 换了一份图，手拖过的位置就不再适用。
  useEffect(() => setDragged(new Map()), [graph]);

  const positions = useMemo(() => {
    if (!dragged.size) return frame.positions;
    const merged = new Map(frame.positions);
    dragged.forEach((point, id) => {
      if (merged.has(id)) merged.set(id, point);
    });
    return merged;
  }, [frame.positions, dragged]);
  const positionsRef = useRef(positions);
  positionsRef.current = positions;

  const visibleNodes = useMemo(
    () => graph.nodes.filter((node) => !hiddenTypes.has(node.type)),
    [graph.nodes, hiddenTypes],
  );
  const visibleIds = useMemo(
    () => new Set(visibleNodes.map((node) => node.id)),
    [visibleNodes],
  );
  const visibleEdges = useMemo(
    () =>
      graph.edges.filter(
        (edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target),
      ),
    [graph.edges, visibleIds],
  );
  const maxMentions = useMemo(
    () => Math.max(1, ...graph.nodes.map((node) => node.mentions)),
    [graph.nodes],
  );
  const typeCounts = useMemo(() => {
    const counts = new Map();
    for (const node of graph.nodes) {
      counts.set(node.type, (counts.get(node.type) || 0) + 1);
    }
    return counts;
  }, [graph]);

  const typesInUse = useMemo(() => {
    const present = new Set(graph.nodes.map((node) => node.type));
    return GRAPH_TYPES.filter((type) => present.has(type));
  }, [graph.nodes]);

  const visible = (id) =>
    id && visibleIds.has(id) && positions.has(id) ? id : null;
  const focusId = visible(hoveredId) ?? visible(selectedId);
  const focusNeighbors = useMemo(
    () => (focusId ? neighborIds(focusId, visibleEdges) : new Set()),
    [focusId, visibleEdges],
  );

  // 2026-12-13 重设计：原来 5 + 7*sqrt(mentions/max) 在「全库每块只提到一次」时
  // 所有点半径完全一样，整张图画成一坨等大的紫球。改成按**连接度**排大小：
  // 有关系的点明显更大，孤立词变成小点，眼睛才有层次。
  const radiusOf = (node) =>
    (7 + Math.min(13, node.degree * 2.2) + Math.min(5, Math.sqrt(node.mentions) * 2)) /
    view.scale;
  // 点的等级决定配色（见 CSS）：枢纽 / 中间 / 叶子
  const tierOf = (node) =>
    node.degree >= 5 ? "is-hub" : node.degree >= 2 ? "is-mid" : "is-leaf";
  const labelOf = (node) =>
    node.label.length > LABEL_CHARS
      ? `${node.label.slice(0, LABEL_CHARS - 1)}…`
      : node.label;

  const labelled = useMemo(() => {
    const rank = (node) =>
      node.id === focusId || node.id === selectedId
        ? 0
        : focusNeighbors.has(node.id)
          ? 1
          : 2;
    const candidates = visibleNodes
      // 只在「有点连接」的点上贴标签：269 个孤立词全贴上去等于没标签。
      // 悬停/选中的点由下面的强制标签兜底，不受这条限制。
      .filter(
        (node) =>
          node.id === focusId ||
          node.id === selectedId ||
          focusNeighbors.has(node.id) ||
          node.degree >= 2,
      )
      .sort(
        (a, b) =>
          rank(a) - rank(b) || b.degree - a.degree || b.mentions - a.mentions,
      )
      // 最多 40 个标签：placeLabels 会避让，但候选太多时避让后剩下的反而更乱。
      .slice(0, 40)
      .flatMap((node) => {
        const point = positions.get(node.id);
        if (!point) return [];
        return [
          {
            id: node.id,
            x: point.x,
            y: point.y + radiusOf(node) + 13 / view.scale,
            text: labelOf(node),
            force: rank(node) === 0,
          },
        ];
      });
    const placed = [];
    const nodeLabels = placeLabels(candidates, LABEL_SIZE / view.scale, placed);
    for (const node of visibleNodes) {
      const point = positions.get(node.id);
      if (!point || (node.id !== focusId && !focusNeighbors.has(node.id))) continue;
      const radius = radiusOf(node);
      placed.push({
        left: point.x - radius,
        right: point.x + radius,
        top: point.y - radius,
        bottom: point.y + radius,
      });
    }
    const edgeLabels = focusId
      ? placeLabels(
          visibleEdges.flatMap((edge) => {
            const from = positions.get(edge.source);
            const to = positions.get(edge.target);
            if (
              !from ||
              !to ||
              (edge.source !== focusId && edge.target !== focusId) ||
              !edge.label
            ) {
              return [];
            }
            return [
              {
                id: edge.id,
                x: (from.x + to.x) / 2,
                y: (from.y + to.y) / 2 - 4 / view.scale,
                text: edge.label,
              },
            ];
          }),
          EDGE_LABEL_SIZE / view.scale,
          placed,
        )
      : new Set();
    return { nodes: nodeLabels, edges: edgeLabels };
    // radiusOf / labelOf 只读 maxMentions 与 view.scale。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleNodes, visibleEdges, positions, view.scale, focusId, focusNeighbors, selectedId, maxMentions]);

  // 外部选中（例如详情面板里点了关系）时，镜头飞过去。
  const locatedRef = useRef(null);
  useEffect(() => {
    if (!selectedId || locatedRef.current === selectedId) return;
    const point = positionsRef.current.get(selectedId);
    if (!point) return;
    locatedRef.current = selectedId;
    animateTo(centerOn(point, Math.max(viewRef.current.scale, FOCUS_SCALE), width, height));
    // 只在选中变化时移动镜头，不跟随布局变化。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  /** Client (screen) coordinates → canvas coordinates of the viewBox. */
  const toCanvas = (clientX, clientY) => {
    const svg = svgRef.current;
    const matrix = svg?.getScreenCTM?.();
    if (svg && matrix && typeof DOMPoint === "function") {
      const point = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
      return { x: point.x, y: point.y };
    }
    const box = svg?.getBoundingClientRect();
    if (!box || !box.width || !box.height) return { x: width / 2, y: height / 2 };
    return {
      x: ((clientX - box.left) / box.width) * width,
      y: ((clientY - box.top) / box.height) * height,
    };
  };
  const toCanvasRef = useRef(toCanvas);
  toCanvasRef.current = toCanvas;

  // React 的 onWheel 是 passive 的，拦不住页面滚动；缩放必须挂原生监听。
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return undefined;
    const onWheel = (event) => {
      event.preventDefault();
      // 触控板捏合是 ctrl+wheel 且 delta 很小，需要放大系数。
      const speed = event.ctrlKey ? 0.01 : 0.0015;
      const delta = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaY;
      const factor = Math.exp(-delta * speed);
      const at = toCanvasRef.current(event.clientX, event.clientY);
      setView((current) => zoomAt(current, factor, at));
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [setView]);

  const onPointerDown = (event) => {
    if (event.button !== 0) return;
    const node = event.target.closest?.("[data-node-id]");
    gesture.current = {
      kind: node ? "node" : "pan",
      id: node?.getAttribute("data-node-id") ?? null,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      moved: false,
      pointerId: event.pointerId,
    };
  };

  const onPointerMove = (event) => {
    const current = gesture.current;
    if (!current) return;
    if (
      !current.moved &&
      Math.hypot(event.clientX - current.startX, event.clientY - current.startY) <
        DRAG_SLOP
    ) {
      return;
    }
    if (!current.moved) {
      current.moved = true;
      setGrabbing(true);
      // 只有真的拖起来了才 capture：capture 之后 click 会落在画布而不是节点上。
      event.currentTarget.setPointerCapture?.(current.pointerId);
    }
    const from = toCanvas(current.lastX, current.lastY);
    const to = toCanvas(event.clientX, event.clientY);
    current.lastX = event.clientX;
    current.lastY = event.clientY;
    const moveX = to.x - from.x;
    const moveY = to.y - from.y;
    if (current.kind === "pan") {
      setView((value) => ({ ...value, x: value.x + moveX, y: value.y + moveY }));
      return;
    }
    const id = current.id;
    const point = id ? positionsRef.current.get(id) : undefined;
    if (!id || !point) return;
    const scale = viewRef.current.scale;
    setDragged((value) =>
      new Map(value).set(id, { x: point.x + moveX / scale, y: point.y + moveY / scale }),
    );
  };

  const onPointerUp = () => {
    const current = gesture.current;
    gesture.current = null;
    setGrabbing(false);
    suppressClick.current = Boolean(current?.moved);
  };

  const onClick = (event) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    const node = event.target.closest?.("[data-node-id]");
    const id = node?.getAttribute("data-node-id") ?? null;
    if (id) onNodeClick?.(graph.nodes.find((item) => item.id === id)?.raw ?? null);
  };

  const onDoubleClick = (event) => {
    const node = event.target.closest?.("[data-node-id]");
    const id = node?.getAttribute("data-node-id");
    const point = id ? positions.get(id) : undefined;
    if (point) {
      animateTo(centerOn(point, Math.max(viewRef.current.scale, FOCUS_SCALE), width, height));
      return;
    }
    animateTo(zoomAt(viewRef.current, BUTTON_ZOOM, toCanvas(event.clientX, event.clientY)));
  };

  const center = { x: width / 2, y: height / 2 };
  const zoomBy = (factor) => animateTo(zoomAt(viewRef.current, factor, center));
  const fit = () => {
    const shown = visibleNodes
      .map((node) => positions.get(node.id))
      .filter(Boolean);
    animateTo(
      !dragged.size && !hiddenTypes.size ? IDENTITY_VIEW : fitView(shown, width, height),
    );
  };
  const resetLayout = () => {
    setDragged(new Map());
    animateTo(IDENTITY_VIEW);
  };
  const toggleType = (type) => {
    setHiddenTypes((current) => {
      const next = new Set(current);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  };

  const onKeyDown = (event) => {
    const pan = (x, y) =>
      animateTo({ ...viewRef.current, x: viewRef.current.x + x, y: viewRef.current.y + y });
    const actions = {
      "+": () => zoomBy(BUTTON_ZOOM),
      "=": () => zoomBy(BUTTON_ZOOM),
      "-": () => zoomBy(1 / BUTTON_ZOOM),
      0: fit,
      ArrowLeft: () => pan(PAN_STEP, 0),
      ArrowRight: () => pan(-PAN_STEP, 0),
      ArrowUp: () => pan(0, PAN_STEP),
      ArrowDown: () => pan(0, -PAN_STEP),
    };
    const action = actions[event.key];
    if (!action || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    action();
  };

  if (!graph.nodes.length) {
    return <div className="ko-empty">{emptyHint}</div>;
  }

  // 无边数据不画图：一堆无名圆点既看不出内容也点不明白，列表更好用。
  if (!graph.edges.length) {
    return (
      <div className="ko-graph-list" data-testid="ko-graph-node-list">
        <p className="ko-graph-list__hint">当前没有关系数据，先按文档列表展示。</p>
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

  const hovered = hoveredId
    ? visibleNodes.find((node) => node.id === hoveredId)
    : undefined;
  const hoverPoint = hovered ? positions.get(hovered.id) : undefined;

  return (
    <div
      className={`ko-gc${grabbing ? " is-grabbing" : ""}${className ? ` ${className}` : ""}`}
      onKeyDown={onKeyDown}
      ref={boxRef}
    >
      <svg
        aria-label="知识图谱"
        className="ko-gc__canvas"
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onPointerCancel={onPointerUp}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        ref={svgRef}
        role="group"
        style={{ height, width: "100%" }}
        tabIndex={0}
        viewBox={`0 0 ${width} ${height}`}
      >
        <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
          {visibleEdges.map((edge) => {
            const from = positions.get(edge.source);
            const to = positions.get(edge.target);
            if (!from || !to) return null;
            const active =
              focusId !== null && (edge.source === focusId || edge.target === focusId);
            const arriving = Math.min(
              frame.appear.get(edge.source) ?? 1,
              frame.appear.get(edge.target) ?? 1,
            );
            return (
              <line
                className={`ko-gc__edge${active ? " is-active" : ""}${
                  focusId && !active ? " is-dimmed" : ""
                }`}
                key={edge.id}
                opacity={arriving < 1 ? arriving : undefined}
                strokeDasharray={active ? `${6 / view.scale} ${4 / view.scale}` : undefined}
                strokeWidth={Math.min(1 + edge.weight / 12, 4) / view.scale}
                x1={from.x}
                x2={to.x}
                y1={from.y}
                y2={to.y}
              />
            );
          })}
          {visibleNodes.map((node) => {
            const point = positions.get(node.id);
            if (!point) return null;
            const radius = radiusOf(node);
            const focused = node.id === focusId;
            const related = focusNeighbors.has(node.id);
            const selected = node.id === selectedId;
            const arriving = frame.appear.get(node.id);
            return (
              <g
                aria-label={node.label}
                aria-pressed={selected}
                className={`ko-gc__node ${tierOf(node)}${focusId && !focused && !related ? " is-dimmed" : ""}${
                  focused ? " is-focused" : ""
                }`}
                data-node-id={node.id}
                key={node.id}
                onBlur={() => setHoveredId((current) => (current === node.id ? null : current))}
                onFocus={() => setHoveredId(node.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    event.stopPropagation();
                    onNodeClick?.(node.raw);
                  }
                }}
                onPointerEnter={() => setHoveredId(node.id)}
                onPointerLeave={() =>
                  setHoveredId((current) => (current === node.id ? null : current))
                }
                opacity={arriving !== undefined ? arriving : undefined}
                role="button"
                tabIndex={0}
                transform={`translate(${point.x} ${point.y})${
                  arriving !== undefined ? ` scale(${arriving})` : ""
                }`}
              >
                {selected ? (
                  <circle className="ko-gc__halo" r={radius + 7 / view.scale} strokeWidth={2 / view.scale} />
                ) : null}
                <circle
                  className={`ko-gc__dot ko-gc__dot--${node.type}${selected ? " is-selected" : ""}`}
                  r={radius}
                  strokeWidth={(selected ? 3 : 1.5) / view.scale}
                />
                {labelled.nodes.has(node.id) ? (
                  <text
                    className={`ko-gc__label${focused || selected ? " is-strong" : ""}`}
                    fontSize={LABEL_SIZE / view.scale}
                    textAnchor="middle"
                    y={radius + 13 / view.scale}
                  >
                    {labelOf(node)}
                  </text>
                ) : null}
              </g>
            );
          })}
          {/* 关系名最后画，压在节点标签之上才不会互相盖住。 */}
          {focusId
            ? visibleEdges.map((edge) => {
                const from = positions.get(edge.source);
                const to = positions.get(edge.target);
                if (!from || !to || !labelled.edges.has(edge.id)) return null;
                return (
                  <text
                    className="ko-gc__edge-label"
                    fontSize={EDGE_LABEL_SIZE / view.scale}
                    key={edge.id}
                    textAnchor="middle"
                    x={(from.x + to.x) / 2}
                    y={(from.y + to.y) / 2 - 4 / view.scale}
                  >
                    {edge.label}
                  </text>
                );
              })
            : null}
        </g>
      </svg>

      {hovered && hoverPoint && !grabbing ? (
        <div
          className="ko-gc__hover"
          role="tooltip"
          style={{
            left: `${Math.min(Math.max(((hoverPoint.x * view.scale + view.x) / width) * 100, 8), 92)}%`,
            top: `${Math.min(
              Math.max(
                (((hoverPoint.y - radiusOf(hovered)) * view.scale + view.y) / height) * 100 -
                  6,
                4,
              ),
              88,
            )}%`,
          }}
        >
          <div className="ko-gc__hover-name">{hovered.label}</div>
          <div className="ko-gc__hover-meta">
            <span className={`ko-gc__dot-sample ko-gc__dot-sample--${hovered.type}`} />
            {GRAPH_TYPE_LABELS[hovered.type] || "其他"} · 提及 {hovered.mentions} · 关联{" "}
            {hovered.degree}
          </div>
        </div>
      ) : null}

      {typesInUse.length ? (
        <div aria-label="实体类型" className="ko-gc__legend" role="group" style={{ background: "transparent", border: "0", padding: 0 }}>
          {typesInUse.map((type) => (
            <button
              aria-pressed={!hiddenTypes.has(type)}
              className={`ko-gc__legend-item${hiddenTypes.has(type) ? " is-off" : ""}`}
              key={type}
              onClick={() => toggleType(type)}
              type="button"
            >
              <span className={`ko-gc__dot-sample ko-gc__dot-sample--${type}`} />
              {GRAPH_TYPE_LABELS[type] || "其他"}
              <em>{typeCounts.get(type) || 0}</em>
            </button>
          ))}
        </div>
      ) : null}

      <div className="ko-gc__count">
        显示提及最多的 {graph.nodes.length} 个，共 {totalEntities ?? graph.nodes.length} 个实体
      </div>

      <div aria-label="图谱操作" className="ko-gc__controls" role="toolbar">
        <button aria-label="放大" onClick={() => zoomBy(BUTTON_ZOOM)} type="button">
          +
        </button>
        <button aria-label="缩小" onClick={() => zoomBy(1 / BUTTON_ZOOM)} type="button">
          −
        </button>
        <button aria-label="适应画布" onClick={fit} title="适应画布" type="button">
          ⤢
        </button>
        {dragged.size ? (
          <button aria-label="复位布局" onClick={resetLayout} title="复位布局" type="button">
            ↺
          </button>
        ) : null}
        <span aria-live="polite" className="ko-gc__zoom">
          {Math.round(view.scale * 100)}%
        </span>
      </div>
    </div>
  );
}
