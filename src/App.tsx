import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { IconArrowDown, IconArrowUp, IconArrows, IconCheck, IconCircleFill, IconPlus, IconX } from "@pierre/icons/beta";
import { Algorithms } from "./Algorithms";
import {
  type Cfg, type Node, type Op, type Variant, check, clone, collapseRoot, empty, fmt, follow, isLeaf, keysOf, manual, minKeys, nodeAt, rebuild, shape, trace,
} from "./tree";

type Box = { node: Node; path: number[]; x: number; y: number; w: number };
// intent: the task this edit starts when none is active (adding a new key = insert, removing a key = delete)
type Edit = (fn: (r: Node) => Node, intent?: Op) => void;
type Drag = { type: "key" | "link"; path: number[]; k: number; x0: number; y0: number; x: number; y: number; on: boolean };
type Typing = { path: number[]; at: number; replace: boolean };

// CW: one key column, NP: padding inside a node box, CH: node height (key row + value row)
const CW = 52, NP = 12, CH = 60, GAP = 36, LEVEL = 108, PAD = 28;

function layout(root: Node) {
  const boxes: Box[] = [];
  const edges: { x1: number; y1: number; x2: number; y2: number }[] = [];
  const spans = new Map<Node, number>();
  const nodeW = (n: Node) => Math.max(1, n.keys.length) * CW + 2 * NP;
  const kidsW = (n: Node): number => n.children.reduce((s, c) => s + span(c), 0) + GAP * Math.max(0, n.children.length - 1);
  const span = (n: Node): number => {
    let s = spans.get(n);
    if (s === undefined) spans.set(n, (s = Math.max(nodeW(n), kidsW(n))));
    return s;
  };
  let depth = 0;
  const place = (n: Node, path: number[], left: number, d: number): Box => {
    depth = Math.max(depth, d);
    const w = nodeW(n), s = span(n);
    const box = { node: n, path, x: left + (s - w) / 2, y: PAD + d * LEVEL, w };
    boxes.push(box);
    let cx = left + (s - kidsW(n)) / 2;
    n.children.forEach((c, i) => {
      const cb = place(c, [...path, i], cx, d + 1);
      cx += span(c) + GAP;
      // pointers sit on key boundaries (spread evenly if the counts don't match mid-edit)
      const inner = w - 2 * NP;
      const px = box.x + NP + (n.children.length === 1 ? inner / 2 : (inner * i) / (n.children.length - 1));
      edges.push({ x1: px, y1: box.y + CH, x2: cb.x + cb.w / 2, y2: cb.y });
    });
    return box;
  };
  place(root, [], PAD, 0);
  return { boxes, edges, w: span(root) + 2 * PAD + 20, h: depth * LEVEL + CH + 2 * PAD };
}

/** What dropping a dragged key does: up = split there, down = merge the two children next to it, sideways = lend it to the sibling. */
function keyMove(d: Drag, root: Node, cfg: Cfg): { label: string; run?: (r: Node) => Node } | null {
  const dx = d.x - d.x0, dy = d.y - d.y0;
  if (Math.hypot(dx, dy) < 24) return null;
  const n = nodeAt(root, d.path), key = n.keys[d.k];
  if (Math.abs(dy) >= Math.abs(dx)) {
    if (dy < 0) return { label: `split here: ${key} goes up`, run: (r) => manual.split(r, d.path, d.k, cfg.kind) };
    if (isLeaf(n)) return { label: "to merge, drag a key of the parent down" };
    return { label: `merge the two children of ${key}`, run: (r) => manual.merge(r, d.path, d.k, cfg.kind) };
  }
  const dir = dx < 0 ? -1 : 1;
  if (!d.path.length) return { label: "the root has no siblings" };
  if (d.k !== (dir < 0 ? 0 : n.keys.length - 1)) return { label: `to lend, drag the ${dir < 0 ? "first" : "last"} key` };
  const to = [...d.path.slice(0, -1), d.path[d.path.length - 1] + dir];
  return { label: `lend ${key} to the ${dir < 0 ? "left" : "right"} sibling`, run: (r) => manual.borrow(r, to, dir < 0 ? 1 : -1, cfg.kind) };
}

// node references in messages, e.g. [3 7] or [] for an empty node
const REF = /(\[(?:-?\d+(?:\.\d+)?(?: -?\d+(?:\.\d+)?)*)?\])/;

/** Text with node references drawn as small nodes. With `focus`, hovering one highlights that node in the tree and clicking scrolls to it. */
function Refs({ text, focus }: { text: string; focus?: (keys: string | null) => void }) {
  return (
    <>
      {text.split(REF).map((part, i) => {
        if (i % 2 === 0) return part;
        const keys = part.slice(1, -1).split(" ").filter(Boolean);
        const cells = (keys.length ? keys : ["∅"]).map((k, j) => <span key={j}>{k}</span>);
        if (!focus) return <span key={i} className="ref">{cells}</span>;
        return (
          <button
            key={i} type="button" className="ref" title="Show this node in the tree"
            onMouseEnter={() => focus(part)} onMouseLeave={() => focus(null)} onFocus={() => focus(part)} onBlur={() => focus(null)}
            onClick={() => document.querySelector(`.tree.live [data-keys="${part}"]`)?.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" })}
          >
            {cells}
          </button>
        );
      })}
    </>
  );
}

function TreeView({ root, cfg, edit, say, focus }: { root: Node; cfg: Cfg; edit?: Edit; say?: (m: string) => void; focus?: string | null }) {
  const svg = useRef<SVGSVGElement>(null);
  const cancel = useRef(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [typing, setTyping] = useState<Typing | null>(null);
  // while adding a key, draw the node with an empty slot (NaN) where the new key goes
  let shown = root;
  if (typing && !typing.replace) {
    shown = clone(root);
    nodeAt(shown, typing.path).keys.splice(typing.at, 0, NaN);
  }
  const { boxes, edges, w, h } = layout(shown);
  const plus = cfg.kind === "bplus";
  const min = minKeys(cfg.m);
  const byId = new Map(boxes.map((b) => [b.node.id, b]));
  const leaves = boxes.filter((b) => isLeaf(b.node)); // left to right: layout places nodes in preorder
  let loops = 0;
  // a leaf's pointer starts at the middle of its right edge, where the drag dot sits
  const dot = (b: Box) => ({ x: b.x + b.w, y: b.y + CH / 2 });
  /** The pointer from leaf b to leaf t: straight to the neighbor in the same row, else a loop (in `lane`) under the nodes in between. m: its middle. */
  const route = (b: Box, t: Box, lane: number) => {
    const { x: x1, y: y1 } = dot(b), x2 = t.x - 1, y2 = t.y + CH / 2;
    if (x2 > x1 && t.y === b.y && !boxes.some((o) => o.y === b.y && o.x > b.x && o.x < t.x))
      return { d: `M${x1},${y1}L${x2},${y2}`, mx: (x1 + x2) / 2, my: y1, loop: false };
    const r = 10, ax = x1 + 14, bx = x2 - 14, s = bx >= ax ? 1 : -1;
    const yb = Math.max(b.y, t.y) + CH + 18 + 8 * lane; // lanes stack so two loops never share a line
    const d = `M${x1},${y1}H${ax - r}Q${ax},${y1} ${ax},${y1 + r}V${yb - r}Q${ax},${yb} ${ax + s * r},${yb}H${bx - s * r}Q${bx},${yb} ${bx},${yb - r}V${y2 + r}Q${bx},${y2} ${bx + r},${y2}H${x2}`;
    return { d, mx: (ax + bx) / 2, my: yb, loop: true };
  };
  // the leaf a dragged pointer would land on (with some slack around it), never its own leaf
  const leafAt = (d: Drag) => leaves.find((b) => b.path.join() !== d.path.join() && d.x >= b.x - 10 && d.x <= b.x + b.w + 10 && d.y >= b.y - 10 && d.y <= b.y + CH + 10);

  const pt = (e: React.PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const grab = (e: React.PointerEvent, type: Drag["type"], path: number[], k: number) => {
    if (!edit) return;
    e.stopPropagation();
    e.preventDefault(); // no text selection while dragging
    const p = pt(e);
    setDrag({ type, path, k, x0: p.x, y0: p.y, ...p, on: false });
  };
  const move = (e: React.PointerEvent) => {
    if (!drag) return;
    const p = pt(e);
    const on = drag.on || Math.hypot(p.x - drag.x0, p.y - drag.y0) > 5;
    if (on && !drag.on) svg.current!.setPointerCapture(e.pointerId);
    setDrag({ ...drag, ...p, on });
  };
  const drop = () => {
    const d = drag;
    setDrag(null);
    if (!d || !edit) return;
    if (d.type === "link") {
      const t = d.on ? leafAt(d) : undefined;
      // click on the dot, or drop on nothing = clear the pointer
      edit((r) => manual.link(r, d.path, t?.node.id));
      return;
    }
    if (!d.on) return;
    const mv = keyMove(d, root, cfg);
    if (mv?.run) edit(mv.run);
    else if (mv) say?.(mv.label[0].toUpperCase() + mv.label.slice(1) + ".");
  };
  const commit = (t: Typing, raw: string) => {
    const s = raw.trim(), v = Number(s);
    const old = nodeAt(root, t.path).keys[t.at];
    if (!s) return t.replace && edit!((r) => manual.deleteKey(r, t.path, t.at), { type: "delete", key: old });
    if (!Number.isFinite(v)) return say?.("Type a number.");
    // replacing a key as the first step (B-tree predecessor swap) starts deleting it
    if (t.replace) edit!((r) => manual.replaceKey(r, t.path, t.at, v), { type: "delete", key: old });
    else edit!((r) => manual.addKey(r, t.path, v, t.at), { type: "insert", key: v });
  };

  const mv = drag?.type === "key" && drag.on ? keyMove(drag, root, cfg) : null;
  // the label sits still next to the node: on the side away from the drag (so the moving key never covers it),
  // flipped when that side is off screen
  const sb = mv ? boxes.find((b) => b.path.join() === drag!.path.join()) : undefined;
  let above = false;
  if (sb && drag && svg.current) {
    const top = svg.current.getBoundingClientRect().top + sb.y;
    const view = (svg.current.closest("main") ?? document.body).getBoundingClientRect();
    above = drag.y - drag.y0 > 0;
    if (above && top - 40 < view.top) above = false;
    else if (!above && top + CH + 40 > view.bottom) above = true;
  }
  const tb = typing && boxes.find((b) => b.path.join() === typing.path.join());
  // dragging a pointer: it snaps to the leaf under the cursor and shows the arrow it will make
  const linkFrom = drag?.type === "link" && drag.on ? boxes.find((b) => b.path.join() === drag.path.join()) : undefined;
  const linkTo = linkFrom && leafAt(drag!);

  return (
    <div className="canvas" style={{ width: w, height: h, "--w": w } as React.CSSProperties}>
      <svg ref={svg} className={edit ? "tree live" : "tree"} width={w} height={h} viewBox={`0 0 ${w} ${h}`} onPointerMove={move} onPointerUp={drop} onPointerCancel={() => setDrag(null)}>
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,0L10,5L0,10z" className="arrowhead" />
          </marker>
          {["ok", "bad"].map((c) => (
            <marker key={c} id={`arrow-${c}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M0,0L10,5L0,10z" className={`arrowhead ${c}`} />
            </marker>
          ))}
        </defs>
        {edges.map((e, i) => <line key={i} {...e} className="edge" />)}
        {plus &&
          leaves.filter((b) => b.node.next !== undefined).map((b) => {
            const { x: x1, y: y1 } = dot(b), t = byId.get(b.node.next!);
            if (!t) return <g key={`p${b.node.id}`} className="dangling"><line x1={x1} y1={y1} x2={x1 + 16} y2={y1} /><text x={x1 + 22} y={y1}>?</text></g>;
            const { d, mx, my, loop } = route(b, t, loops); // m: middle of the arrow, where × sits
            if (loop) loops++;
            const ok = leaves[leaves.indexOf(b) + 1] === t;
            return (
              <g key={`p${b.node.id}`} className="ptr">
                <path d={d} className={ok ? "link ok" : "link bad"} markerEnd={ok ? "url(#arrow-ok)" : "url(#arrow-bad)"} />
                {edit && (
                  <>
                    <path d={d} className="ptr-hit" />
                    <g className="x unlink" onClick={() => edit((r) => manual.link(r, b.path, undefined))}>
                      <title>Remove this pointer</title>
                      <circle cx={mx} cy={my} r={8} />
                      <IconX size={12} x={mx - 6} y={my - 6} />
                    </g>
                  </>
                )}
              </g>
            );
          })}
        {boxes.map((b) => {
          const n = b.node, id = b.path.join(".");
          const real = n.keys.filter((k) => !Number.isNaN(k)); // the empty typing slot does not count yet
          const bad = real.length > cfg.m - 1 || real.some((k, i) => i > 0 && k <= real[i - 1]);
          const low = b.path.length > 0 && real.length < min;
          // B-tree nodes all hold records; a B+ tree keeps records only in its leaves (internal keys are copies)
          const vals = !plus || isLeaf(n);
          const ky = vals ? b.y + 22 : b.y + CH / 2;
          const col = (i: number) => b.x + NP + i * CW;
          const editing = (i: number) => !!typing?.replace && typing.path.join() === b.path.join() && typing.at === i;
          return (
            <g key={id} data-keys={fmt(n)} className={`node${isLeaf(n) ? " leaf" : ""}${bad ? " over" : low ? " under" : ""}${focus === fmt(n) || linkTo === b ? " focus" : ""}`}>
              <rect className="box" x={b.x} y={b.y} width={b.w} height={CH} rx={8} />
              {n.keys.length === 0 && (
                <g className={edit ? "cell click" : "cell"} onClick={() => edit && setTyping({ path: b.path, at: 0, replace: false })}>
                  <rect className="hit" x={b.x + 2} y={b.y + 4} width={b.w - 4} height={CH - 8} rx={5} />
                  <text className="k" x={b.x + b.w / 2} y={b.y + CH / 2}>∅</text>
                </g>
              )}
              {n.keys.map((k, i) => Number.isNaN(k) ? (
                <g key={i} className="cell typing"><rect className="hit" x={col(i) + 2} y={b.y + 4} width={CW - 4} height={CH - 8} rx={5} /></g>
              ) : (
                <g key={i} className={edit ? (editing(i) ? "cell typing" : "cell grab") : "cell"} onPointerDown={(e) => grab(e, "key", b.path, i)} onDoubleClick={() => edit && setTyping({ path: b.path, at: i, replace: true })}>
                  <rect className="hit" x={col(i) + 2} y={b.y + 4} width={CW - 4} height={CH - 8} rx={5} />
                  <text className="k" x={col(i) + CW / 2} y={ky}>{k}</text>
                  {vals && <text className="v" x={col(i) + CW / 2} y={b.y + 42}>v{k}</text>}
                  {edit && (
                    <g className="x" onPointerDown={(e) => e.stopPropagation()} onClick={() => edit((r) => manual.deleteKey(r, b.path, i), { type: "delete", key: k })}>
                      <title>Remove {k}</title>
                      <circle cx={col(i + 1) - 10} cy={b.y + 11} r={7} />
                      <IconX size={12} x={col(i + 1) - 16} y={b.y + 5} />
                    </g>
                  )}
                </g>
              ))}
              {edit && !typing && n.keys.length > 0 &&
                n.keys.concat(NaN).map((_, j) => (
                  <g key={`g${j}`} className="gap" onClick={() => setTyping({ path: b.path, at: j, replace: false })}>
                    <title>Add a key here</title>
                    <rect x={col(j) - 8} y={b.y + 6} width={16} height={CH - 12} />
                    <circle cx={col(j)} cy={b.y + CH / 2} r={8} />
                    <IconPlus size={12} x={col(j) - 6} y={b.y + CH / 2 - 6} />
                  </g>
                ))}
              {edit && plus && isLeaf(n) && (
                <circle className={n.next === undefined ? "handle" : "handle set"} cx={dot(b).x} cy={dot(b).y} r={5} onPointerDown={(e) => grab(e, "link", b.path, 0)}>
                  <title>Drag onto the next leaf to set the pointer. Click to clear it.</title>
                </circle>
              )}
            </g>
          );
        })}
        {linkFrom && (linkTo
          ? <path className="link pending" d={route(linkFrom, linkTo, loops).d} markerEnd="url(#arrow)" />
          : <line className="link pending" x1={dot(linkFrom).x} y1={dot(linkFrom).y} x2={drag!.x} y2={drag!.y} markerEnd="url(#arrow)" />)}
        {drag?.on && drag.type === "key" && (
          <g className="ghost">
            <rect x={drag.x - CW / 2} y={drag.y - CH / 2} width={CW} height={CH} rx={8} />
            <text className="k" x={drag.x} y={drag.y - 7}>{nodeAt(root, drag.path).keys[drag.k]}</text>
            <text className="v" x={drag.x} y={drag.y + 11}>v{nodeAt(root, drag.path).keys[drag.k]}</text>
          </g>
        )}
      </svg>
      {mv && sb && (
        <div className={`drag-label${above ? " above" : ""}${mv.run ? "" : " no"}`} style={{ left: sb.x + sb.w / 2, top: above ? sb.y - 8 : sb.y + CH + 8 }}>
          {mv.label}
        </div>
      )}
      {tb && typing && (
        <input
          autoFocus
          className="inline"
          aria-label={typing.replace ? "Change key" : "New key"}
          inputMode="decimal"
          // sits in the key row of its column: one node box, the column only gets an underline
          style={{ left: tb.x + NP + typing.at * CW + 8, top: (!plus || isLeaf(tb.node) ? tb.y + 22 : tb.y + CH / 2) - 13, width: CW - 16, height: 26 }}
          defaultValue={typing.replace ? String(tb.node.keys[typing.at]) : ""}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") { cancel.current = true; e.currentTarget.blur(); }
          }}
          onBlur={(e) => {
            setTyping(null);
            if (cancel.current) cancel.current = false;
            else commit(typing, e.currentTarget.value);
          }}
        />
      )}
    </div>
  );
}

function Solution({ base, vs, pick, cfg, task }: { base: Node; vs: Variant[]; pick: number; cfg: Cfg; task: string }) {
  // one entry per distinct result; start on the one you are following
  const uniq = useMemo(() => {
    const seen = new Map<string, Variant>();
    for (const v of vs) seen.has(shape(v.steps[v.steps.length - 1].tree)) || seen.set(shape(v.steps[v.steps.length - 1].tree), v);
    return [...seen.values()];
  }, [vs]);
  const start = Math.max(0, uniq.findIndex((v) => shape(v.steps[v.steps.length - 1].tree) === shape(vs[pick].steps[vs[pick].steps.length - 1].tree)));
  const [sel, setSel] = useState<number | null>(null);
  // big: shown in a modal over the whole page instead of the side panel
  const [big, setBig] = useState(false);
  const v = uniq[sel ?? start];
  const steps = v.steps.filter((s) => s.label);
  const content = (
    <>
      <div className="sol-head">
        <h3>Solution</h3>
        <b className="sol-task">{task}</b>
        <button className="icon-btn" onClick={() => setBig(!big)} aria-label={big ? "Close" : "Expand"} title={big ? "Close (Esc)" : "Expand"}>
          {big ? <IconX aria-hidden /> : <IconArrows aria-hidden />}
        </button>
      </div>
      {uniq.length > 1 && (
        <div className="variants small muted">
          <p>{uniq.length} results are correct. They come from textbook variants:</p>
          <Seg col label="Variant" value={sel ?? start} onChange={setSel} options={uniq.map((u, i) => [i, u.how])} />
        </div>
      )}
      <ol>
        <li><p><span className="num">0</span>The tree before the task.</p><TreeView root={base} cfg={cfg} /></li>
        {steps.map((s, i) => (
          <li key={i}><p><span className="num">{i + 1}</span><span><Refs text={s.label!} /></span></p><TreeView root={s.tree} cfg={cfg} /></li>
        ))}
      </ol>
    </>
  );
  if (!big) return <aside className="solution">{content}</aside>;
  return (
    <dialog
      className="solution big"
      ref={(d) => { if (d && !d.open) d.showModal(); }}
      onClose={() => setBig(false)}
      // a click outside the box lands on the backdrop, which belongs to the dialog
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) setBig(false);
      }}
    >
      {content}
    </dialog>
  );
}

/** Toggle buttons in place of a native <select>, so the choices match the rest of the app. */
function Seg<T extends string | number>({ label, value, options, onChange, col }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void; col?: boolean }) {
  return (
    <div className={col ? "seg col" : "seg"} role="radiogroup" aria-label={label}>
      {options.map(([o, text]) => (
        <button key={o} type="button" role="radio" aria-checked={o === value} className={o === value ? "on" : ""} onClick={() => onChange(o)}>{text}</button>
      ))}
    </div>
  );
}

function Trainer() {
  const [cfg, setCfg] = useState<Cfg>({ kind: "bplus", m: 4 });
  const [base, setBase] = useState<Node>(empty); // tree before the current task
  const [work, setWork] = useState<Node>(empty); // what you're editing
  const [op, setOp] = useState<Op | null>(null);
  const [undo, setUndo] = useState<Node[]>([]);
  const [redo, setRedo] = useState<Node[]>([]);
  const [msg, setMsg] = useState("");
  const [done, setDone] = useState("");
  const [hint, setHint] = useState(false);
  const [showSol, setShowSol] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);

  const vs = useMemo(() => (op ? trace(base, op, cfg) : []), [base, op, cfg]);
  const pos = op ? follow(vs, base, work, op, cfg) : null;
  const verdict = op ? check(base, work, op, cfg) : null;
  const name = cfg.kind === "bplus" ? "B+ tree" : "B-tree";
  const verb = (o: Op) => (o.type === "insert" ? "Insert" : "Delete");
  // off track: the hint is the step the algorithm takes from the state before your last step
  const prev = undo[undo.length - 1];
  const next = pos ? pos.next : op && prev ? (follow(vs, base, prev, op, cfg)?.next ?? null) : null;
  const errors = !op || !verdict ? [] : [
    ...(verdict.status === "wrong" ? [`This is a valid ${name}, but the algorithm does not make this tree. Undo, or see the solution.`] : []),
    ...(verdict.status !== "wrong" && !pos ? ["Your last step does not follow the algorithm. Undo it (⌘Z)."] : []),
    ...(verdict.status === "invalid" && work !== base ? verdict.errors : []),
  ];

  // new settings: the same keys, rebuilt into a tree that follows them (a task in progress is dropped)
  const reset = (c: Cfg) => {
    const t = rebuild(keysOf(base, cfg.kind), c);
    setCfg(c); setBase(t); setWork(t); setOp(null); setUndo([]); setRedo([]);
    setMsg(""); setDone(""); setHint(false); setShowSol(false);
  };

  const set = (next: Node, o: Op | null = op) => {
    setUndo((u) => [...u, work]); setRedo([]); setWork(next); setMsg(""); setHint(false); setFocus(null); setDone("");
    if (o && check(base, next, o, cfg).status === "correct") {
      setBase(next); setOp(null); setUndo([]); setRedo([]); setShowSol(false);
      setDone(`${verb(o)} ${o.key} is correct.`);
    }
  };
  const edit: Edit = (fn, intent) => {
    let o = op;
    if (!o) {
      if (!intent) return setMsg("Start with a key: click + to insert one, or × on a key to delete it.");
      const has = keysOf(base, cfg.kind).includes(intent.key);
      if (intent.type === "insert" && has) return setMsg(`${intent.key} is already in the tree.`);
      if (intent.type === "delete" && !has) return setMsg(`${intent.key} is not in the ${cfg.kind === "bplus" ? "leaves" : "tree"}.`);
      o = intent;
      setOp(o); setShowSol(false);
    }
    try {
      set(collapseRoot(fn(clone(work))), o);
    } catch (e) {
      if (!op) setOp(null);
      setMsg((e as Error).message);
    }
  };

  /** Pick a key not in the tree (preferring one whose leaf is full, so there is something to fix) and do step 1 for you: put it into its leaf. */
  const insertRandom = () => {
    const have = new Set(keysOf(base, cfg.kind));
    const max = Math.max(99, have.size * 3);
    let pick: { op: Op; tree: Node } | null = null;
    for (let i = 0; i < 300; i++) {
      const key = 1 + Math.floor(Math.random() * max);
      if (have.has(key)) continue;
      const o: Op = { type: "insert", key };
      const steps = trace(base, o, cfg)[0].steps;
      pick = { op: o, tree: steps[0].tree };
      if (steps.length > 1) break;
    }
    if (!pick) return setMsg("No free key found.");
    // start from the last correct tree, even if a task was in progress
    setOp(pick.op); setShowSol(false); setUndo([base]); setRedo([]); setWork(pick.tree);
    setMsg(""); setHint(false); setFocus(null); setDone("");
    if (check(base, pick.tree, pick.op, cfg).status === "correct") {
      setBase(pick.tree); setOp(null); setUndo([]);
      setDone(`Inserted ${pick.op.key}. Its leaf had room, so nothing else to do.`);
    }
  };

  const doUndo = () => {
    if (!undo.length) return;
    setRedo((r) => [...r, work]); setWork(undo[undo.length - 1]); setUndo((u) => u.slice(0, -1)); setMsg("");
    // back at the start: the task is cancelled, the next + or × starts a new one
    if (undo.length === 1) { setOp(null); setRedo([]); setShowSol(false); }
  };
  const doRedo = () => {
    if (!redo.length) return;
    setUndo((u) => [...u, work]); setWork(redo[redo.length - 1]); setRedo((r) => r.slice(0, -1)); setMsg("");
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (["INPUT", "SELECT"].includes((e.target as HTMLElement).tagName)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? doRedo() : doUndo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="app">
      <header>
        <strong className="brand">B-Tree Trainer</strong>
        <span className="field">
          Type
          <Seg label="Type" value={cfg.kind} onChange={(kind) => reset({ ...cfg, kind })} options={[["btree", "B-tree"], ["bplus", "B+ tree"]]} />
        </span>
        <span className="field">
          Max keys per node
          {/* the engine works in degree m (max children) = max keys + 1 */}
          <Seg label="Max keys per node" value={cfg.m - 1} onChange={(k) => reset({ ...cfg, m: k + 1 })} options={[2, 3, 4, 5, 6, 7, 8].map((k) => [k, String(k)])} />
        </span>
        <span className="grow" />
        <button onClick={insertRandom} title="Puts a new key into its leaf. You do the rest.">Insert random</button>
        <i className="sep" />
        <button disabled={!undo.length} onClick={doUndo} title="⌘Z">Undo</button>
        <button disabled={!redo.length} onClick={doRedo} title="⇧⌘Z">Redo</button>
        <button disabled={!op} onClick={() => { setWork(base); setOp(null); setUndo([]); setRedo([]); setShowSol(false); setMsg(""); }}>Start over</button>
        <i className="sep" />
        <button disabled={!op} className={showSol ? "on" : ""} onClick={() => setShowSol((s) => !s)}>{showSol ? "Hide solution" : "See solution"}</button>
        <a href={`#algorithms/${cfg.kind}-${op?.type ?? "insert"}`} className="link-btn">Algorithms</a>
      </header>

      <div className="status">
        {(op || done) && (
          <div className="status-row">
            {op ? (
              <>
                <b className="task">{verb(op)} {op.key}</b>
                {pos && <span className="progress">Step {pos.done} of {pos.total} done</span>}
                {done && <span className="ok small"><IconCheck size={12} /> {done}</span>}
              </>
            ) : (
              <span className="ok"><IconCheck /> {done}</span>
            )}
          </div>
        )}
        {op && (
          <div className="status-row">
            {pos && (pos.last
              ? <span className="ok"><IconCheck /> Correct so far. Your last step: <Refs text={pos.last} focus={setFocus} /></span>
              : <span>Do the first step of the algorithm on the tree below.</span>)}
            {next && (hint
              ? <span className="hint">Next step: <Refs text={next} focus={setFocus} /></span>
              : <button className="small-btn" onClick={() => setHint(true)}>{pos ? "Hint: what is next?" : "Hint: what was the correct step?"}</button>)}
          </div>
        )}
        {msg && <p className="bad msg"><Refs text={msg} focus={setFocus} /></p>}
        {errors.length > 0 && (
          <div className="errors">
            <p className="errors-title">Errors</p>
            <ul>{errors.map((e, i) => <li key={i}><IconX color="var(--bad)" /><span><Refs text={e} focus={setFocus} /></span></li>)}</ul>
          </div>
        )}
      </div>

      <div className="body">
        <main>
          <TreeView root={work} cfg={cfg} edit={edit} say={setMsg} focus={focus} />
        </main>
        {showSol && op && <Solution key={`${op.type}${op.key}`} base={base} vs={vs} pick={pos?.variant ?? 0} cfg={cfg} task={`${verb(op)} ${op.key}`} />}
      </div>
      <ul className="gestures">
        <li className="gestures-title">How to edit</li>
        <li title="Drag a key up to split its node at that key"><kbd>drag key <IconArrowUp size={12} /></kbd> split</li>
        <li title="Drag a parent key down to merge the two children next to it"><kbd>drag key <IconArrowDown size={12} /></kbd> merge</li>
        <li title="Drag the first key left, or the last key right. It moves into the neighbor node through the parent."><kbd>drag end key sideways</kbd> borrow into the neighbor</li>
        {cfg.kind === "bplus" && <li title="Each leaf has a dot on its right. Drag it onto the next leaf. Click the dot to clear the pointer."><kbd>drag <IconCircleFill size={12} color="var(--accent)" /> onto next leaf</kbd> set leaf pointer</li>}
      </ul>
    </div>
  );
}

function App() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const f = () => setHash(location.hash);
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  const algos = hash.startsWith("#algorithms");
  // keep the trainer mounted so a task in progress survives a visit to the algorithms page
  return (
    <>
      <div hidden={algos}><Trainer /></div>
      {algos && <Algorithms slug={hash.split("/")[1] ?? ""} />}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
