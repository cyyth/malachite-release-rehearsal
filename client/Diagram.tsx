// The drawing surface, on React Flow as the kit's node canvas is: boxes, decisions and labels,
// arrows from a shape's port dots that snap to the nearest shape, double click to type, moves that snap to an 8 px
// grid and to the other shapes' edges and centres (with a guide), frame select, Shift click, align and distribute,
// Del, and the kit's undo. Its arrows are drawn by diagram.ts's `route`, as the saved picture draws them.
// `DiagramEmbed` is a note's figure in Blocks (Edit opens the surface in place), `DiagramFile` a .diagram.svg opened
// on its own; both save the file through `save`.
import "@xyflow/react/dist/base.css";
import {
  BaseEdge,
  ConnectionMode,
  applyEdgeChanges,
  applyNodeChanges,
  EdgeLabelRenderer,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  ViewportPortal,
  getNodesBounds,
  getViewportForBounds,
  useInternalNode,
  useReactFlow,
  useStoreApi,
  useUpdateNodeInternals,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeChange,
  type NodeProps,
  type OnConnect,
} from "@xyflow/react";
import { describe, Key } from "@paperboatlab/ui";
import { useUndo } from "@paperboatlab/ui/canvas";
import type { DocStates } from "@paperboatlab/ui/editor";
import { createContext, useContext, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  GRID,
  MAX_SHAPES,
  SIZE,
  align,
  distribute,
  fromSvg,
  heightFor,
  route,
  textWidth,
  wrap,
  type Diagram,
  type Kind,
  type Shape,
} from "../shared/diagram.ts";

type SN = Node<{ kind: Kind; text: string }, "shape">;
type AE = Edge<{ text: string }, "arrow">;
type Tool = "select" | Kind | "arrow";
const TOOLS: [Tool, string, string][] = [
  ["select", "Select", "V"],
  ["box", "Box", "R"],
  ["dec", "Decision", "D"],
  ["arrow", "Arrow", "A"],
  ["label", "Label", "T"],
];

const toFlow = (d: Diagram): [SN[], AE[]] => [
  d.shapes.map((s) => ({
    id: s.id,
    type: "shape",
    position: { x: s.x, y: s.y },
    width: s.w,
    height: s.h,
    data: { kind: s.kind, text: s.text },
  })),
  d.arrows.map((a) => ({
    id: `${a.from}>${a.to}`,
    type: "arrow",
    source: a.from,
    target: a.to,
    data: { text: a.text },
  })),
];
const shapeOf = (n: SN): Shape => ({
  id: n.id,
  kind: n.data.kind,
  x: Math.round(n.position.x),
  y: Math.round(n.position.y),
  w: Math.round(n.width ?? SIZE[n.data.kind][0]),
  h: Math.round(n.height ?? SIZE[n.data.kind][1]),
  text: n.data.text,
});
const fromFlow = (nodes: SN[], edges: AE[]): Diagram => ({
  shapes: nodes.map(shapeOf),
  arrows: edges.map((e) => ({ from: e.source, to: e.target, text: e.data?.text ?? "" })),
});

/** What a shape or an arrow needs from the surface: which one is being typed in, how its text is set as it is
 *  typed, and how it is set for good. */
const Edit = createContext<{
  editing: string | null;
  set: (id: string, text: string | null) => void;
  live: (id: string, text: string) => void;
  ro: boolean;
  arrow: boolean;
}>({ editing: null, set: () => {}, live: () => {}, ro: true, arrow: false });

/** The text of a shape or an arrow, in a box that grows with it. A shape's text is written over several lines:
 *  Enter is a new line, and Ctrl Enter (or Escape, or the click away) ends the edit; an arrow's label is one line,
 *  as before, and Enter ends it. */
function TextInput({
  value,
  onDone,
  onLive,
  width,
}: {
  value: string;
  onDone: (t: string | null) => void;
  onLive?: (t: string) => void;
  width?: number;
}) {
  const [text, setText] = useState(value),
    ended = useRef(false),
    box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  const end = (t: string | null) => {
    if (ended.current) return;
    ended.current = true;
    onDone(t);
  };
  return (
    <textarea
      ref={box}
      className="dg-in nodrag"
      rows={1}
      autoFocus
      value={text}
      aria-label="Text"
      style={{
        width,
        lineHeight: "15px",
        resize: "none",
        overflow: "hidden",
        wordBreak: "break-word",
      }}
      onChange={(e) => {
        setText(e.currentTarget.value);
        onLive?.(e.currentTarget.value);
      }}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          end(e.currentTarget.value);
        } else if (e.key === "Escape") {
          e.preventDefault();
          end(e.currentTarget.value);
        } else if (e.key === "Enter" && !onLive) {
          e.preventDefault();
          end(e.currentTarget.value);
        }
        // a plain Enter in a shape's text: a new line
      }}
      onBlur={(e) => end(e.currentTarget.value)}
    />
  );
}

function ShapeNode({ id, data, width = 120, height = 44, selected }: NodeProps<SN>) {
  const { editing, set, live, ro, arrow } = useContext(Edit),
    w = width,
    h = height,
    measure = useUpdateNodeInternals();
  useEffect(() => {
    measure(id);
  }, [arrow, h, id, measure, w]); // the Arrow tool's handle came or went, or the shape grew: React Flow measures it
  const lines = wrap(data.text, textWidth(data.kind, w));
  return (
    <div className={`dg-n ${data.kind}${selected ? " sel" : ""}`} style={{ width: w, height: h }}>
      <svg width={w} height={h} aria-hidden="true">
        {data.kind === "dec" ? (
          <path className="dg-s" d={`M${w / 2} 1L${w - 1} ${h / 2}L${w / 2} ${h - 1}L1 ${h / 2}Z`} />
        ) : (
          <rect
            className="dg-s"
            x={0.75}
            y={0.75}
            width={w - 1.5}
            height={h - 1.5}
            rx={data.kind === "label" ? 3 : 6}
          />
        )}
      </svg>
      {editing === id ? (
        <TextInput
          value={data.text}
          width={Math.max(40, textWidth(data.kind, w) - 2)}
          onLive={(t) => live(id, t)}
          onDone={(t) => set(id, t)}
        />
      ) : (
        <div className="dg-t">
          {lines.map((l, k) => (
            <div key={k}>{l || " "}</div>
          ))}
        </div>
      )}
      {/* React Flow draws an arrow only between handles: every shape has them, a label's and a read-only one's hidden */}
      {(["top", "right", "bottom", "left"] as const).map((p) => (
        <Handle
          key={p}
          id={p}
          type="source"
          position={p as Position}
          className={`dg-port${ro || data.kind === "label" ? " off" : ""}`}
          isConnectable={!ro && data.kind !== "label"}
        />
      ))}
      {/* the Arrow tool: the whole shape is where an arrow starts and where one dropped snaps */}
      {arrow && !ro && data.kind !== "label" && (
        <Handle
          id="body"
          type="source"
          position={Position.Top}
          className="dg-body"
          style={{ left: 0, top: 0, width: "100%", height: "100%", transform: "none" }}
        />
      )}
    </div>
  );
}

function ArrowEdge({ id, source, target, data, selected }: EdgeProps<AE>) {
  const { editing, set } = useContext(Edit),
    a = useInternalNode<SN>(source),
    b = useInternalNode<SN>(target);
  if (!a || !b) return null;
  const box = (n: typeof a): Shape => ({
    ...shapeOf(n),
    x: n.internals.positionAbsolute.x,
    y: n.internals.positionAbsolute.y,
  });
  const r = route(box(a), box(b)),
    t = data?.text ?? "";
  return (
    <>
      <BaseEdge
        id={id}
        path={r.d}
        markerEnd="url(#dg-ah)"
        className={selected ? "sel" : undefined}
        interactionWidth={14}
      />
      {(t || editing === id) && (
        <EdgeLabelRenderer>
          <div
            className="dg-el nodrag nopan"
            style={{
              transform: `translate(${r.across ? "-50%" : "6px"}, ${r.across ? "-100%" : "-50%"}) translate(${r.mid[0]}px, ${r.mid[1] - (r.across ? 4 : 0)}px)`,
            }}
          >
            {editing === id ? <TextInput value={t} onDone={(v) => set(id, v)} /> : t}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
const nodeTypes = { shape: ShapeNode },
  edgeTypes = { arrow: ArrowEdge };

/** `states`: the window's kept histories: a diagram file keeps its undo while other files show. */
type SurfaceProps = {
  diagram: Diagram;
  path: string;
  readOnly?: boolean;
  done: string;
  onDone: (d: Diagram) => void;
  onCancel?: () => void;
  states?: DocStates;
};

function Surface({ diagram, path, readOnly: ro = false, done, onDone, onCancel, states }: SurfaceProps) {
  const readOnly = ro || diagram.over !== undefined; // more shapes than it reads: a save would drop the rest
  const [init] = useState(() => toFlow(diagram));
  const [nodes, setNodes] = useState<SN[]>(init[0]);
  const [edges, setEdges] = useState<AE[]>(init[1]);
  const [tool, setTool] = useState<Tool>("select");
  const [editing, setEditing] = useState<string | null>(null);
  const [guides, setGuides] = useState<{ v?: number; h?: number }[]>([]);
  const flow = useReactFlow<SN, AE>();
  const store = useStoreApi<SN, AE>();
  const { undo, redo, canUndo, canRedo } = useUndo(nodes, edges, setNodes, setEdges, path, !readOnly, states);
  const sel = nodes.filter((n) => n.selected).map((n) => n.id);
  const box = useRef<HTMLDivElement>(null);
  const fresh = useRef(new Set<string>()); // the shapes made since the drawing opened, and still empty
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: "nearest" });
  }, []); // opened under a line or on a figure: in sight

  /** A shape with new text: its height follows the text, so the shape grows (and shrinks back) as it is written. */
  const written = (n: SN, text: string): SN => ({
    ...n,
    data: { ...n.data, text },
    height: heightFor(n.data.kind, text, n.width ?? SIZE[n.data.kind][0]),
  });
  /** The text as it is typed: the shape grows while it is written, before the text is set for good. */
  const live = (id: string, text: string) => {
    setNodes((ns) => ns.map((n) => (n.id === id ? written(n, text) : n)));
  };
  const set = (id: string, text: string | null) => {
    setEditing(null);
    if (text === null) {
      setNodes((ns) => ns.filter((n) => n.id !== id || n.data.text));
      return;
    } // Esc on a new, empty shape: gone
    if (text === "" && fresh.current.has(id)) {
      fresh.current.delete(id); // a new shape left empty: gone
      setNodes((ns) => ns.filter((n) => n.id !== id));
      return;
    }
    fresh.current.delete(id);
    setNodes((ns) => ns.map((n) => (n.id === id ? written(n, text) : n)));
    setEdges((es) => es.map((e) => (e.id === id ? { ...e, data: { text } } : e)));
  };
  /** The diagram changed as a whole (align, distribute): its positions back on the nodes, the selection kept. */
  const apply = (f: (d: Diagram) => Diagram) => {
    const d = f(fromFlow(nodes, edges)),
      at = new Map(d.shapes.map((s) => [s.id, s]));
    setNodes((ns) =>
      ns.map((n) => {
        const s = at.get(n.id)!;
        return { ...n, position: { x: s.x, y: s.y } };
      }),
    );
  };
  const add = (kind: Kind, at: { x: number; y: number }, text = "") => {
    const [w, h] = SIZE[kind],
      id = `n${Math.max(0, ...nodes.map((n) => +n.id.replace(/\D/g, "") || 0)) + 1}`;
    const snap = (v: number) => Math.round(v / GRID) * GRID;
    setNodes((ns) => [
      ...ns.map((n) => ({ ...n, selected: false })),
      {
        id,
        type: "shape",
        position: { x: snap(at.x - w / 2), y: snap(at.y - h / 2) },
        width: w,
        height: heightFor(kind, text, w),
        selected: true,
        data: { kind, text },
      },
    ]);
    if (!text) {
      fresh.current.add(id);
      setEditing(id);
    }
    setTool("select");
    return id;
  };
  const three = () => {
    const ids = ["Plan", "Do", "Check"].map((t, k) => ({ id: `n${k + 1}`, t }));
    const made: SN[] = ids.map(({ id, t }, k) => ({
      id,
      type: "shape",
      position: { x: k * 176, y: 0 },
      width: 120,
      height: 44,
      data: { kind: "box", text: t },
    }));
    // fitted from their known sizes before they are drawn, and only here: the canvas fits by itself only a drawing
    // it opened with (`fitView`), else that fit, run when the shapes came, centred Plan and left Check off a narrow
    // canvas (malachite#460)
    const { width, height } = store.getState();
    void flow.setViewport(getViewportForBounds(getNodesBounds(made), width, height, 0.3, 1, 0.3));
    setNodes(made);
    setEdges([
      { id: "n1>n2", type: "arrow", source: "n1", target: "n2", data: { text: "" } },
      { id: "n2>n3", type: "arrow", source: "n2", target: "n3", data: { text: "" } },
    ]);
  };

  // a move snaps to the grid, then to the other shapes' edges and centres, with a guide where it snapped
  const onNodesChange = (changes: NodeChange<SN>[]) => {
    const moving = changes.filter((c) => c.type === "position" && c.position && c.dragging);
    let lines: typeof guides = [];
    if (moving.length === 1 && moving[0].type === "position") {
      const c = moving[0],
        me = nodes.find((n) => n.id === c.id)!,
        w = me.width ?? 0,
        h = me.height ?? 0,
        p = { ...c.position! };
      for (const o of nodes) {
        if (o.selected || o.id === c.id) continue;
        const ow = o.width ?? 0,
          oh = o.height ?? 0;
        for (const [mine, theirs] of [
          [p.x + w / 2, o.position.x + ow / 2],
          [p.x, o.position.x],
          [p.x + w, o.position.x + ow],
        ])
          if (Math.abs(mine - theirs) < 6) {
            p.x += theirs - mine;
            lines.push({ v: theirs });
            break;
          }
        for (const [mine, theirs] of [
          [p.y + h / 2, o.position.y + oh / 2],
          [p.y, o.position.y],
          [p.y + h, o.position.y + oh],
        ])
          if (Math.abs(mine - theirs) < 6) {
            p.y += theirs - mine;
            lines.push({ h: theirs });
            break;
          }
      }
      c.position = p;
    } else if (!changes.some((c) => c.type === "position" && c.dragging)) lines = [];
    setGuides(lines);
    setNodes((ns) => applyNodeChanges(changes, ns));
  };
  const onConnect: OnConnect = (c) => {
    if (!c.source || !c.target || c.source === c.target) return;
    setEdges((es) =>
      es.some((e) => e.source === c.source && e.target === c.target)
        ? es
        : [
            ...es,
            { id: `${c.source}>${c.target}`, type: "arrow", source: c.source!, target: c.target!, data: { text: "" } },
          ],
    );
  };
  useEffect(() => {
    setEdges((es) => es.filter((e) => nodes.some((n) => n.id === e.source) && nodes.some((n) => n.id === e.target)));
  }, [nodes]);

  const finish = () => onDone(fromFlow(nodes, edges));
  const keys = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return; // the text being written: the canvas's keys are not its own
    if (readOnly) {
      if (e.key === "Escape" && onCancel) {
        e.preventDefault();
        onCancel();
      }
      return;
    }
    // Ctrl Z is the drawing's here, not the note's (whose editor the surface sits in): once, not again at the window
    const k0 = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && (k0 === "z" || k0 === "y")) {
      e.preventDefault();
      e.stopPropagation();
      if (k0 === "y" || e.shiftKey) redo();
      else undo();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = TOOLS.find(([, , key]) => key === e.key.toUpperCase());
    if (k) {
      setTool(k[0]);
      e.preventDefault();
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (!nodes.length && onCancel) onCancel();
      else finish();
    } else if (e.key === "Enter" && sel.length === 1) {
      e.preventDefault();
      setEditing(sel[0]);
    }
  };

  const n = nodes.length,
    AL: [Parameters<typeof align>[2], string][] = [
      ["left", "Left"],
      ["hcenter", "Centres"],
      ["right", "Right"],
      ["top", "Tops"],
      ["vcenter", "Middles"],
      ["bottom", "Bottoms"],
    ];
  return (
    <div
      ref={box}
      className={`dg-surf${readOnly ? " ro" : ""}`}
      data-keep
      tabIndex={0}
      onKeyDown={keys}
      role="group"
      aria-label={`Diagram ${path}`}
      onPointerDown={(e) => {
        if (!(e.target as HTMLElement).closest("input, textarea, button"))
          e.currentTarget.focus({ preventScroll: true });
      }}
    >
      <div className="dg-head">
        <span className="dg-path">{path}</span>
        <span className="dg-count">
          {n} shape{n === 1 ? "" : "s"} · {edges.length} arrow{edges.length === 1 ? "" : "s"}
        </span>
        {readOnly ? (
          <span className="dg-ro">
            {diagram.over !== undefined
              ? `too many shapes (${diagram.over}; ${MAX_SHAPES} shown): opened view-only`
              : "read-only"}
          </span>
        ) : null}
        {readOnly ? (
          onCancel && (
            <Key size="sm" kind="quiet" shortcut="Esc" onClick={onCancel}>
              Close
            </Key>
          )
        ) : (
          <>
            {/* nothing drawn yet: Cancel is the only way out, and writes nothing */}
            {onCancel && !n ? (
              <Key size="sm" kind="quiet" shortcut="Esc" onClick={onCancel}>
                Cancel
              </Key>
            ) : (
              <>
                {onCancel && (
                  <Key size="sm" kind="quiet" onClick={onCancel}>
                    Cancel
                  </Key>
                )}
                <Key size="sm" kind="primary" shortcut="Esc" onClick={finish}>
                  {done}
                </Key>
              </>
            )}
          </>
        )}
      </div>
      {!readOnly && (
        <div className="dg-tools" role="toolbar" aria-label="Drawing">
          {TOOLS.map(([t, label, key]) => (
            <Key
              key={t}
              size="sm"
              kind="quiet"
              aria-pressed={tool === t}
              title={`${label} (${key})`}
              onClick={() => setTool(t)}
            >
              {label}
            </Key>
          ))}
          <span className="sep" />
          {AL.map(([k, label]) => (
            <Key
              key={k}
              size="sm"
              kind="quiet"
              disabled={sel.length < 2}
              title={`Align ${label.toLowerCase()} (2 or more selected)`}
              onClick={() => apply((d) => align(d, sel, k))}
            >
              {label}
            </Key>
          ))}
          <span className="sep" />
          <Key
            size="sm"
            kind="quiet"
            disabled={sel.length < 3}
            title="Spread evenly across (3 or more selected)"
            onClick={() => apply((d) => distribute(d, sel, "x"))}
          >
            Across
          </Key>
          <Key
            size="sm"
            kind="quiet"
            disabled={sel.length < 3}
            title="Spread evenly down (3 or more selected)"
            onClick={() => apply((d) => distribute(d, sel, "y"))}
          >
            Down
          </Key>
          <span className="sep" />
          <Key
            size="sm"
            kind="quiet"
            icon="trash"
            round
            label="Delete (Del)"
            disabled={!sel.length && !edges.some((e) => e.selected)}
            onClick={() => {
              setNodes((ns) => ns.filter((x) => !x.selected));
              setEdges((es) => es.filter((x) => !x.selected));
            }}
          />
          <Key size="sm" kind="quiet" disabled={!canUndo} title={`Undo (${describe("Ctrl Z")})`} onClick={undo}>
            Undo
          </Key>
          <Key size="sm" kind="quiet" disabled={!canRedo} title={`Redo (${describe("Ctrl Shift Z")})`} onClick={redo}>
            Redo
          </Key>
        </div>
      )}
      <div className={`dg-canvas tool-${tool}`}>
        <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
          <defs>
            <marker
              id="dg-ah"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M0 1 9 5 0 9z" />
            </marker>
          </defs>
        </svg>
        <Edit.Provider value={{ editing, set, live, ro: readOnly, arrow: tool === "arrow" }}>
          <ReactFlow<SN, AE>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={(cs) => setEdges((es) => applyEdgeChanges(cs, es))}
            onConnect={onConnect}
            connectionMode={ConnectionMode.Loose}
            connectionRadius={40}
            onPaneClick={(e) => {
              if (tool !== "select" && tool !== "arrow" && !readOnly)
                add(tool, flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
            }}
            onNodeDoubleClick={(_, nd) => {
              if (!readOnly) setEditing(nd.id);
            }}
            onEdgeDoubleClick={(_, ed) => {
              if (!readOnly) setEditing(ed.id);
            }}
            snapToGrid
            snapGrid={[GRID, GRID]}
            selectionOnDrag={!readOnly}
            panOnDrag={readOnly ? true : [1, 2]}
            multiSelectionKeyCode="Shift"
            deleteKeyCode={readOnly ? null : ["Delete", "Backspace"]}
            nodesDraggable={!readOnly && tool !== "arrow"}
            nodesConnectable={!readOnly}
            elementsSelectable={!readOnly}
            zoomOnScroll={false}
            preventScrolling={false}
            zoomOnDoubleClick={false}
            minZoom={0.3}
            maxZoom={2}
            fitView={init[0].length > 0}
            fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
            defaultViewport={{ x: 40, y: 40, zoom: 1 }}
            proOptions={{ hideAttribution: true }}
          >
            <ViewportPortal>
              {guides.map((g, k) => (
                <div
                  key={k}
                  className={`dg-guide ${g.v !== undefined ? "v" : "h"}`}
                  style={g.v !== undefined ? { left: g.v } : { top: g.h }}
                />
              ))}
            </ViewportPortal>
          </ReactFlow>
        </Edit.Provider>
        {!n && !readOnly && (
          <div className="dg-empty">
            <b>Start a diagram</b>
            <span>
              Click with Box (R), Decision (D) or Label (T); drag from a box's dots, or across with Arrow (A), to join
              two; Esc to finish.
            </span>
            <span className="dg-acts">
              <Key
                size="sm"
                onClick={() =>
                  add("box", flow.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 }))
                }
              >
                Box
              </Key>
              <Key size="sm" onClick={three}>
                Three steps
              </Key>
            </span>
            <small>
              {done} writes {path}; with nothing drawn, nothing is written.
            </small>
          </div>
        )}
      </div>
    </div>
  );
}

/** The surface, its own React Flow store. */
export function DiagramSurface(p: SurfaceProps) {
  return (
    <ReactFlowProvider>
      <Surface {...p} />
    </ReactFlowProvider>
  );
}

/** A diagram Malachite can't read (its metadata broken by a hand edit or a merge, or another tool's file): shown, never
 *  edited over; Start over keeps it beside itself as a backup first. */
function Unreadable({ path, start }: { path: string; start?: () => void }) {
  return (
    <div className="dg-err" role="alert">
      <span>Malachite can't read a drawing in {path}, so it won't edit it: the file stays as it is.</span>
      {start && (
        <Key
          size="sm"
          kind="quiet"
          icon="add"
          title="A new, empty drawing in this file; the old one is kept beside it as a .backup-….svg"
          onClick={start}
        >
          Start over (keeps a backup)
        </Key>
      )}
    </div>
  );
}
const EMPTY: Diagram = { shapes: [], arrows: [] };

/** A note's diagram, as the note draws it: the picture, its alt text and file, and Edit, which opens the surface in its place. */
export function DiagramEmbed({
  path,
  alt,
  src,
  readOnly,
  load,
  save,
  backup,
  why,
}: {
  path: string;
  alt: string;
  src: string;
  readOnly: boolean;
  load: () => Promise<string>;
  save: (d: Diagram) => Promise<unknown>;
  backup: (text: string) => Promise<unknown>;
  why?: string;
}): ReactNode {
  const [d, setD] = useState<Diagram | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  const [v, setV] = useState(0);
  // a failed save keeps the drawing open
  if (d)
    return (
      <DiagramSurface
        diagram={d}
        path={path}
        done="Done"
        onDone={(n) => {
          void save(n).then(
            () => {
              setD(null);
              setV(Date.now());
            },
            () => {},
          );
        }}
        onCancel={() => setD(null)}
      />
    );
  const edit = () => {
    if (!readOnly)
      void load().then((s) => {
        const r = fromSvg(s);
        if (r) setD(r);
        else setBroken(s);
      });
  };
  return (
    <figure className="dg-fig" data-keep onDoubleClick={edit}>
      <img src={v ? `${src}${src.includes("?") ? "&" : "?"}t=${v}` : src} alt={alt} />
      <figcaption>
        {alt && <b>{alt}</b>}
        <span>{path}</span>
        {readOnly ? (
          <span className="dg-ro" title={why}>
            read-only
          </span>
        ) : (
          !broken && (
            <Key size="sm" kind="quiet" icon="edit" title="Edit the diagram here (or double click it)" onClick={edit}>
              Edit
            </Key>
          )
        )}
      </figcaption>
      {broken !== null && (
        <Unreadable
          path={path}
          start={() => {
            void backup(broken).then(
              () => {
                setBroken(null);
                setD(EMPTY);
              },
              () => {},
            );
          }}
        />
      )}
    </figure>
  );
}

/** A .diagram.svg opened on its own: the surface, Save writing the file back (view-only in an example); a picture
 *  without Malachite's metadata is `plain` (an image, as any SVG), and one whose metadata won't read says so. */
export function DiagramFile({
  path,
  text,
  readOnly,
  save,
  backup,
  plain,
  states,
}: {
  states?: DocStates;
  path: string;
  text: string | null;
  readOnly: boolean;
  save: (d: Diagram) => Promise<unknown>;
  backup: (text: string) => Promise<unknown>;
  plain: ReactNode;
}): ReactNode {
  const [fresh, setFresh] = useState<string | null>(null); // started over: the path whose drawing is new
  if (text === null) return null;
  const d = fresh === path ? EMPTY : fromSvg(text);
  if (!d && !text.includes('<metadata id="malachite-diagram">')) return plain;
  if (!d)
    return (
      <>
        {plain}
        <div className="dg-file">
          <Unreadable
            path={path}
            start={
              readOnly
                ? undefined
                : () => {
                    void backup(text).then(
                      () => setFresh(path),
                      () => {},
                    );
                  }
            }
          />
        </div>
      </>
    );
  return (
    <div className="dg-file">
      <DiagramSurface
        key={`${path}${fresh === path ? ":new" : ""}`}
        diagram={d}
        path={path}
        states={states}
        readOnly={readOnly}
        done="Save"
        onDone={(n) => {
          void save(n).then(() => setFresh(null));
        }}
      />
    </div>
  );
}
