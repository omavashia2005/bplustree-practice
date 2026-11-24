import { Fragment, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { IconArrowDown, IconArrowRight, IconArrowUp, IconArrows, IconArrowsContract, IconCheck, IconCircleFill, IconHome, IconPlus, IconSidebarLeft, IconX } from "@pierre/icons/beta";
import { Algorithms } from "./Algorithms";
import { HEAP_CASES, HeapPage, HeapPlayer } from "./HeapPage";
import mysqlLogo from "./logos/mysql.svg";
import pgLogo from "./logos/postgresql.svg";
import {
  type Cfg, type Kind, type Node, type Op, type Variant, check, clone, collapseRoot, empty, fmt, follow, isLeaf, keysOf, leaves, manual, minKeys, node, nodeAt, rebuild, shape, trace, validate,
} from "./tree";

type Box = { node: Node; path: number[]; x: number; y: number; w: number };
// intent: the task this edit starts when none is active (adding a new key = insert, removing a key = delete)
type Edit = (fn: (r: Node) => Node, intent?: Op) => void;
// over: the node a dragged key hovers and the slot it would drop into
type Drag = { type: "key" | "link"; path: number[]; k: number; x0: number; y0: number; x: number; y: number; on: boolean; over?: { path: number[]; at: number } };
type Typing = { path: number[]; at: number; replace: boolean };

// CW: one key column, NP: padding inside a node box, CH: node height (key row + value row)
const CW = 52, NP = 12, CH = 60, GAP = 36, LEVEL = 108, PAD = 28;

function layout(root: Node) {
  const boxes: Box[] = [];
  const edges: { to: number; x1: number; y1: number; x2: number; y2: number }[] = []; // to: the child's node id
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
      edges.push({ to: c.id, x1: px, y1: box.y + CH, x2: cb.x + cb.w / 2, y2: cb.y });
    });
    return box;
  };
  place(root, [], PAD, 0);
  return { boxes, edges, w: span(root) + 2 * PAD + 20, h: depth * LEVEL + CH + 2 * PAD };
}

type Layout = ReturnType<typeof layout>;
// a node absorbed by a merge, drawn while it slides into the node that took its keys (o: opacity, for one that just vanishes)
type Ghost = { id: number; x: number; y: number; w: number; leaf: boolean; o: number };
type Fly = { dx: number; dy: number; away: boolean }; // a key's offset from its slot while it travels; away: it changed nodes
// cells: nodes splitting or merging; seam: how strongly their borders light up (fades from 1 to 0 over the tween)
type Tween = Layout & { fly: Map<number, Fly[]>; ghosts: Ghost[]; cells: Set<number>; born: Set<number>; seam: number };
const TWEEN_MS = 260, MORPH_MS = 380; // morph: nodes were born or absorbed (split, merge)
const ease = (t: number) => 1 - (1 - t) ** 3;
// where key i of a box is drawn (center of its column, top of the box)
const keyX = (b: { x: number }, i: number) => b.x + NP + i * CW + CW / 2;
type Spot = { x: number; y: number; id: number };
const spots = (l: Layout) => {
  const m = new Map<number, Spot[]>();
  for (const b of l.boxes) b.node.keys.forEach((v, i) => m.set(v, [...(m.get(v) ?? []), { x: keyX(b, i), y: b.y, id: b.node.id }]));
  return m;
};
// the spot of the first of `keys` found in `m`, closest to height y (a B+ key can sit in a leaf and in internal nodes)
const findKey = (keys: number[], m: Map<number, Spot[]>, y: number) => {
  for (const [j, v] of keys.entries()) {
    const c = m.get(v);
    if (c) return { j, p: c.reduce((a, s) => (Math.abs(s.y - y) < Math.abs(a.y - y) ? s : a)) };
  }
};

/**
 * Draws a new layout by sliding nodes and edges from where they were drawn last, so edits glide instead of jumping.
 * Keys fly from their old slot to their new one. Like cell division: a node born in a split starts on top of the keys it
 * took and pulls away from its old node; a node absorbed by a merge slides into the node that took its keys.
 * `cells` are the nodes doing either; their borders light up and fade, so the split or merge line is easy to see.
 */
function useTween(target: Layout): Tween {
  const drawn = useRef<Layout>(target), seen = useRef(target);
  const born = useRef(new Set<number>()).current; // ponytail: only grows; ids are a few hundred numbers per session
  const tween = useRef<{ from: Layout; start: number; ms: number } | null>(null);
  const [, frame] = useState(0);
  // a new target starts a tween from whatever is on screen (in render, so the new layout is never painted unanimated)
  if (seen.current !== target) {
    seen.current = target;
    const was = new Set(drawn.current.boxes.map((b) => b.node.id)), is = new Set(target.boxes.map((b) => b.node.id));
    const morph = was.size !== is.size || [...is].some((id) => !was.has(id));
    tween.current = matchMedia("(prefers-reduced-motion: reduce)").matches ? null : { from: drawn.current, start: performance.now(), ms: morph ? MORPH_MS : TWEEN_MS };
  }
  // while tweening, draw again next frame
  useEffect(() => {
    if (!tween.current) return;
    const id = requestAnimationFrame(() => frame((n) => n + 1));
    return () => cancelAnimationFrame(id);
  });
  const anim = tween.current;
  const t = anim ? Math.min(1, (performance.now() - anim.start) / anim.ms) : 1;
  if (!anim || t >= 1) {
    tween.current = null;
    return { ...(drawn.current = target), fly: new Map(), ghosts: [], cells: new Set(), born, seam: 0 };
  }
  const k = ease(t);
  const mix = (a: number, b: number) => a + (b - a) * k;
  const from = anim.from, was = spots(from), is = spots(target);
  const boxAt = new Map(from.boxes.map((b) => [b.node.id, b]));
  const edgeAt = new Map(from.edges.map((e) => [e.to, e]));
  const ids = new Set(target.boxes.map((b) => b.node.id));
  const cells = new Set<number>(), origin = new Map<number, number>(); // origin: the old node a box's keys prefer to fly from
  const boxes = target.boxes.map((b) => {
    let f = boxAt.get(b.node.id);
    origin.set(b.node.id, b.node.id);
    if (!f) {
      const hit = findKey(b.node.keys, was, b.y);
      if (!hit) return b; // made from nothing: it fades in (CSS pop)
      born.add(b.node.id); cells.add(b.node.id); cells.add(hit.p.id); origin.set(b.node.id, hit.p.id);
      f = { ...b, x: hit.p.x - CW / 2 - NP - hit.j * CW, y: hit.p.y };
    }
    return { ...b, x: mix(f.x, b.x), y: mix(f.y, b.y), w: mix(f.w, b.w) };
  });
  const ghosts = from.boxes.filter((f) => !ids.has(f.node.id)).map((f): Ghost => {
    const hit = findKey(f.node.keys, is, f.y);
    if (hit) { cells.add(f.node.id); cells.add(hit.p.id); }
    const end = hit ? { x: hit.p.x - CW / 2 - NP - hit.j * CW, y: hit.p.y } : f;
    return { id: f.node.id, x: mix(f.x, end.x), y: mix(f.y, end.y), w: f.w, leaf: isLeaf(f.node), o: hit ? 1 : 1 - k };
  });
  const fly = new Map<number, Fly[]>();
  boxes.forEach((b, n) => {
    const tb = target.boxes[n], o = origin.get(b.node.id);
    fly.set(b.node.id, b.node.keys.map((v, i) => {
      const end = { x: keyX(tb, i), y: tb.y }, c = was.get(v) ?? [];
      // from its own (or its origin) node if it was there, else the nearest old copy
      const s = c.find((s) => s.id === o) ?? c.reduce<Spot | undefined>((a, s) => (!a || Math.hypot(s.x - end.x, s.y - end.y) < Math.hypot(a.x - end.x, a.y - end.y) ? s : a), undefined);
      if (!s) return { dx: 0, dy: 0, away: false };
      return { dx: mix(s.x, end.x) - keyX(b, i), dy: mix(s.y, end.y) - b.y, away: s.id !== o };
    }));
  });
  const at = new Map(boxes.map((b) => [b.node.id, b]));
  const out = {
    ...target, boxes,
    // the canvas grows with the nodes, so a centered tree doesn't jump when a level or a node is added
    w: mix(from.w, target.w), h: mix(from.h, target.h),
    // edges follow their child; a new one starts at its child's start
    edges: target.edges.map((e) => {
      const f = edgeAt.get(e.to), c = at.get(e.to)!;
      return f ? { ...e, x1: mix(f.x1, e.x1), y1: mix(f.y1, e.y1), x2: mix(f.x2, e.x2), y2: mix(f.y2, e.y2) } : { ...e, x2: c.x + c.w / 2, y2: c.y };
    }),
  };
  drawn.current = out;
  return { ...out, fly, ghosts, cells, born, seam: 0.7 * (1 - t) };
}

/** A number that eases to each new value over the same time as the layout tween (so a rescale moves with the nodes). */
function useEased(v: number) {
  const a = useRef({ from: v, to: v, start: -Infinity });
  const [, frame] = useState(0);
  const now = performance.now();
  const at = (x: typeof a.current) => x.from + (x.to - x.from) * ease(Math.min(1, (now - x.start) / TWEEN_MS));
  if (a.current.to !== v) a.current = { from: at(a.current), to: v, start: matchMedia("(prefers-reduced-motion: reduce)").matches ? -Infinity : now };
  const cur = at(a.current);
  useEffect(() => {
    if (cur === a.current.to) return;
    const id = requestAnimationFrame(() => frame((n) => n + 1));
    return () => cancelAnimationFrame(id);
  });
  return cur;
}

/**
 * What dropping a dragged key does: onto another node = move it there (any node, any slot: the live check shows what breaks),
 * else up = split there, down = merge the two children next to it, sideways = lend it to the sibling.
 */
function keyMove(d: Drag, root: Node, cfg: Cfg): { label: string; run?: (r: Node) => Node } | null {
  const dx = d.x - d.x0, dy = d.y - d.y0;
  if (Math.hypot(dx, dy) < 24) return null;
  const n = nodeAt(root, d.path), key = n.keys[d.k];
  const over = d.over;
  if (over) {
    return { label: `move ${key} into ${fmt(nodeAt(root, over.path))}`, run: (r) => manual.move(r, d.path, d.k, over.path, over.at) };
  }
  if (Math.abs(dy) >= Math.abs(dx)) {
    if (dy < 0) return { label: `split here: ${key} goes up`, run: (r) => manual.split(r, d.path, d.k, cfg.kind) };
    if (isLeaf(n)) return { label: "to merge, drag a key of the parent down" };
    return { label: `merge the two children of ${key}`, run: (r) => manual.merge(r, d.path, d.k, cfg.kind) };
  }
  const dir = dx < 0 ? -1 : 1;
  if (!d.path.length) return { label: "the root has no siblings" };
  const parent = d.path.slice(0, -1), i = d.path[d.path.length - 1];
  const sib = nodeAt(root, parent).children[i + dir];
  // a middle key can't rotate through the parent: it goes straight into the sibling's near end
  if (sib && d.k !== (dir < 0 ? 0 : n.keys.length - 1))
    return { label: `move ${key} into ${fmt(sib)}`, run: (r) => manual.move(r, d.path, d.k, [...parent, i + dir], dir < 0 ? sib.keys.length : 0) };
  // moving a node's only key out empties it: that is a merge with the neighbor, not a loan
  if (n.keys.length === 1 && nodeAt(root, parent).children[i + dir])
    return { label: `merge with the ${dir < 0 ? "left" : "right"} sibling`, run: (r) => manual.merge(r, parent, dir < 0 ? i - 1 : i, cfg.kind) };
  const to = [...parent, i + dir];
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

// noAdd: hide the + slots (a task is open; a new key would start another one)
function TreeView({ root, cfg, edit, say, focus, noAdd }: { root: Node; cfg: Cfg; edit?: Edit; say?: (m: string) => void; focus?: string | null; noAdd?: boolean }) {
  const svg = useRef<SVGSVGElement>(null);
  const cancel = useRef(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [typing, setTyping] = useState<Typing | null>(null);
  // while adding a key, draw the node with an empty slot (NaN) where the new key goes
  // a dragged key lifts out of its node (the node closes up), and the node it hovers opens an empty slot (NaN) for it
  const lift = drag?.type === "key" && drag.on ? drag : null;
  const liftKey = lift && `${lift.path}/${lift.k}/${lift.over ? `${lift.over.path}/${lift.over.at}` : ""}`;
  const shown = useMemo(() => {
    if ((!typing || typing.replace) && !lift) return root;
    const t = clone(root);
    if (typing && !typing.replace) nodeAt(t, typing.path).keys.splice(typing.at, 0, NaN);
    if (lift) {
      nodeAt(t, lift.path).keys.splice(lift.k, 1);
      if (lift.over) nodeAt(t, lift.over.path).keys.splice(lift.over.at, 0, NaN);
    }
    return t;
  }, [root, typing, liftKey]);
  const { boxes, edges, w, h, fly, ghosts, cells, born, seam } = useTween(useMemo(() => layout(shown), [shown]));
  // the editable tree scales to the page width: up to 1.1x when small, down when wide. By width only, so the feedback
  // panel growing never resizes it. Overlays scale with it; pointer math divides by the scale.
  const fit = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(Infinity);
  useEffect(() => {
    const el = fit.current?.parentElement;
    if (!edit || !el) return;
    const ro = new ResizeObserver(() => setRoom(el.clientWidth - 32));
    ro.observe(el);
    return () => ro.disconnect();
  }, [edit]);
  const scale = useEased(edit ? Math.min(1.1, room / w) : 1);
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
  // the node a dragged key would drop into, never its own
  const nodeUnder = (d: Drag) => boxes.find((b) => b.path.join() !== d.path.join() && d.x >= b.x - 6 && d.x <= b.x + b.w + 6 && d.y >= b.y - 6 && d.y <= b.y + CH + 6);

  const pt = (e: React.PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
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
    const next = { ...drag, ...p, on };
    if (on && drag.type === "key") {
      // the slot under the cursor: columns of the drawn node, which already shows the slot, so it doesn't jitter
      const b = nodeUnder(next), len = b ? b.node.keys.filter((k) => !Number.isNaN(k)).length : 0;
      next.over = b && { path: b.path, at: Math.max(0, Math.min(len, Math.floor((p.x - b.x - NP) / CW))) };
    }
    setDrag(next);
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

  const dropTo = lift?.over && boxes.find((b) => b.path.join() === lift.over!.path.join());
  const mv = lift ? keyMove(lift, root, cfg) : null;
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

  const fitted = (canvas: ReactNode) => (edit ? <div ref={fit} className="fit" style={{ width: w * scale, height: h * scale }}>{canvas}</div> : canvas);
  return fitted(
    <div className="canvas" style={{ width: w, height: h, "--w": w, ...(scale !== 1 && { transform: `scale(${scale})`, transformOrigin: "0 0" }) } as React.CSSProperties}>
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
        {edges.map(({ to, ...e }) => <line key={to} {...e} className="edge" />)}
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
        {ghosts.map((g) => (
          <g key={`g${g.id}`} className={`node dying${g.leaf ? " leaf" : ""}`} opacity={g.o}>
            <rect className="box" x={g.x} y={g.y} width={g.w} height={CH} rx={8} />
            <rect className="seam" x={g.x} y={g.y} width={g.w} height={CH} rx={8} opacity={seam} />
          </g>
        ))}
        {/* nodes whose keys are in flight draw last, so a key lifting out of a node stays on top of it */}
        {[...boxes].sort((a, b) => +!!fly.get(a.node.id)?.some((f) => f.away) - +!!fly.get(b.node.id)?.some((f) => f.away)).map((b) => {
          const n = b.node;
          const real = n.keys.filter((k) => !Number.isNaN(k)); // the empty typing slot does not count yet
          const bad = real.length > cfg.m - 1 || real.some((k, i) => i > 0 && k <= real[i - 1]);
          const low = b.path.length > 0 && real.length < min;
          // B-tree nodes all hold records; a B+ tree keeps records only in its leaves (internal keys are copies)
          const vals = !plus || isLeaf(n);
          const ky = vals ? b.y + 22 : b.y + CH / 2;
          const col = (i: number) => b.x + NP + i * CW;
          const editing = (i: number) => !!typing?.replace && typing.path.join() === b.path.join() && typing.at === i;
          return (
            <g key={n.id} data-keys={fmt(n)} className={`node${isLeaf(n) ? " leaf" : ""}${born.has(n.id) ? " born" : ""}${bad ? " over" : low ? " under" : ""}${focus === fmt(n) || linkTo === b || dropTo === b ? " focus" : ""}`}>
              <rect className="box" x={b.x} y={b.y} width={b.w} height={CH} rx={8} />
              {cells.has(n.id) && <rect className="seam" x={b.x} y={b.y} width={b.w} height={CH} rx={8} opacity={seam} />}
              {n.keys.length === 0 && (
                <g className={edit ? "cell click" : "cell"} onClick={() => edit && setTyping({ path: b.path, at: 0, replace: false })}>
                  <rect className="hit" x={b.x + 2} y={b.y + 4} width={b.w - 4} height={CH - 8} rx={5} />
                  <text className="k" x={b.x + b.w / 2} y={b.y + CH / 2}>∅</text>
                </g>
              )}
              {n.keys.map((k, i) => Number.isNaN(k) ? (
                <g key={i} className={lift && dropTo === b ? "cell slot" : "cell typing"}><rect className="hit" x={col(i) + 2} y={b.y + 4} width={CW - 4} height={CH - 8} rx={5} /></g>
              ) : (
                <g
                  key={i} className={`${edit ? (editing(i) ? "cell typing" : "cell grab") : "cell"}${fly.get(n.id)?.[i]?.away ? " fly" : ""}`}
                  transform={fly.get(n.id)?.[i] && `translate(${fly.get(n.id)![i].dx} ${fly.get(n.id)![i].dy})`}
                  onPointerDown={(e) => grab(e, "key", b.path, i)} onDoubleClick={() => edit && setTyping({ path: b.path, at: i, replace: true })}>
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
              {edit && !noAdd && !typing && n.keys.length > 0 &&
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

/** An icon button with a text tooltip, shown on hover and keyboard focus. Escape hides it until the pointer or focus leaves. */
function IconButton({ label, onClick, expanded, children }: { label: string; onClick: () => void; expanded?: boolean; children: ReactNode }) {
  const id = useId();
  const [hush, setHush] = useState(false);
  return (
    <span className="tipped">
      <button className="icon-btn" onClick={onClick} onKeyDown={(e) => e.key === "Escape" && setHush(true)} onMouseLeave={() => setHush(false)} onBlur={() => setHush(false)} aria-label={label} aria-expanded={expanded} aria-describedby={id}>{children}</button>
      <span role="tooltip" id={id} className="tip" hidden={hush}>{label}</span>
    </span>
  );
}

function Solution({ base, vs, pick, cfg, task, onClose }: { base: Node; vs: Variant[]; pick: number; cfg: Cfg; task: string; onClose: () => void }) {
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
        <b className="sol-task"><Refs text={task} /></b>
        <IconButton label={big ? "Shrink" : "Expand"} onClick={() => setBig(!big)}>{big ? <IconArrowsContract aria-hidden /> : <IconArrows aria-hidden />}</IconButton>
        <IconButton label="Close solution" onClick={onClose}><IconX aria-hidden /></IconButton>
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

function Trainer({ kind }: { kind: Cfg["kind"] }) {
  const [cfg, setCfg] = useState<Cfg>({ kind, m: 4 });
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
  const shell = useRef<HTMLDivElement>(null);

  const vs = useMemo(() => (op ? trace(base, op, cfg) : []), [base, op, cfg]);
  const pos = op ? follow(vs, base, work, op, cfg) : null;
  const verdict = op ? check(base, work, op, cfg) : null;
  const name = cfg.kind === "bplus" ? "B+ tree" : "B-tree";
  const verb = (o: Op) => (o.type === "insert" ? "Insert" : "Delete");
  // off track: the hint is the step the algorithm takes from the state before your last step
  const prev = undo[undo.length - 1];
  const next = pos ? pos.next : op && prev ? (follow(vs, base, prev, op, cfg)?.next ?? null) : null;
  // what is wrong with the tree itself: the task's checks during a task, the structure rules while playing freely
  const broken = (t: Node) => validate(t, cfg, keysOf(t, cfg.kind));
  const errors = !op || !verdict ? (op ? [] : broken(work)) : [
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
    // one task at a time: a new key waits until this one is done (deleting or replacing keys can be steps of it)
    if (o && intent?.type === "insert") return setMsg(`Finish ${verb(o)} ${o.key} first, or press Start over.`);
    if (!o) {
      // no task: free play. Any move goes, the tree shows what it breaks. A task starts only from a valid tree
      if (!intent || broken(base).length) {
        try {
          const t = collapseRoot(fn(clone(work)));
          set(t, null); setBase(t);
        } catch (e) {
          setMsg((e as Error).message);
        }
        return;
      }
      const has = keysOf(base, cfg.kind).includes(intent.key);
      if (intent.type === "insert" && has) return setMsg(`${intent.key} is already in the tree.`);
      if (intent.type === "delete" && !has) return setMsg(`${intent.key} is not in the ${cfg.kind === "bplus" ? "leaves" : "tree"}.`);
      o = intent;
      setOp(o); setShowSol(false); setUndo([]); // undoing back past the task's first step cancels it
    }
    try {
      set(collapseRoot(fn(clone(work))), o);
    } catch (e) {
      if (!op) setOp(null);
      setMsg((e as Error).message);
    }
  };

  /**
   * Insert: pick a key not in the tree. Delete: pick a key in it. Prefer one that leaves something to fix (a full leaf, a short node),
   * and do step 1 for you: put the key into its leaf, or take it out.
   */
  const randomTask = (type: Op["type"]) => {
    if (op) return; // one task at a time
    if (broken(base).length) return setMsg("Fix the tree first: a task starts from a valid tree.");
    const keys = keysOf(base, cfg.kind), have = new Set(keys);
    if (type === "delete" && !keys.length) return setMsg("The tree is empty. Insert a key first.");
    const max = Math.max(99, have.size * 3);
    let pick: { op: Op; tree: Node } | null = null;
    for (let i = 0; i < 300; i++) {
      const key = type === "insert" ? 1 + Math.floor(Math.random() * max) : keys[Math.floor(Math.random() * keys.length)];
      if (type === "insert" && have.has(key)) continue;
      const o: Op = { type, key };
      const steps = trace(base, o, cfg)[0].steps;
      pick = { op: o, tree: steps[0].tree };
      if (steps.length > 1) break;
    }
    if (!pick) return setMsg("No free key found.");
    setOp(pick.op); setShowSol(false); setUndo([base]); setRedo([]); setWork(pick.tree);
    setMsg(""); setHint(false); setFocus(null); setDone("");
    if (check(base, pick.tree, pick.op, cfg).status === "correct") {
      setBase(pick.tree); setOp(null); setUndo([]);
      setDone(type === "insert" ? `Inserted ${pick.op.key}. Its leaf had room, so nothing else to do.` : `Deleted ${pick.op.key}. Nothing else to do.`);
    }
  };

  const doUndo = () => {
    if (!undo.length) return;
    setRedo((r) => [...r, work]); setWork(undo[undo.length - 1]); setUndo((u) => u.slice(0, -1)); setMsg("");
    if (!op) setBase(undo[undo.length - 1]); // free play moves the base along
    // back at the start: the task is cancelled, the next + or × starts a new one
    if (undo.length === 1) { setOp(null); setRedo([]); setShowSol(false); }
  };
  const doRedo = () => {
    if (!redo.length) return;
    setUndo((u) => [...u, work]); setWork(redo[redo.length - 1]); setRedo((r) => r.slice(0, -1)); setMsg("");
    if (!op) setBase(redo[redo.length - 1]);
  };

  // picked another tree in the sidebar: same keys, rebuilt as that kind
  useEffect(() => { if (kind !== cfg.kind) reset({ ...cfg, kind }); }, [kind]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // the trainer stays mounted (hidden) on other pages: its shortcuts only work while it is shown
      if (shell.current?.closest("[hidden]") || ["INPUT", "SELECT"].includes((e.target as HTMLElement).tagName)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? doRedo() : doUndo(); }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "r") randomTask("insert");
      if (e.key === "d") randomTask("delete");
      if (e.key === "s" && op) setShowSol((x) => !x);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="app" ref={shell}>
      {/* left to right in the order you use it: pick a size, start a task, fix mistakes, get help */}
      <header>
        <span className="field">
          Max keys per node
          {/* the engine works in degree m (max children) = max keys + 1 */}
          <Seg label="Max keys per node" value={cfg.m - 1} onChange={(k) => reset({ ...cfg, m: k + 1 })} options={[2, 3, 4, 5, 6, 7, 8].map((k) => [k, String(k)])} />
        </span>
        <span className="group">
          <button className="start" disabled={!!op} onClick={() => randomTask("insert")} title={op ? "Finish this task first, or press Start over." : "Puts a new key into its leaf. You do the rest."}>Insert random <kbd>R</kbd></button>
          <button className="start" disabled={!!op} onClick={() => randomTask("delete")} title={op ? "Finish this task first, or press Start over." : "Takes a key out. You do the rest."}>Delete random <kbd>D</kbd></button>
        </span>
        <span className="group">
          <button disabled={!undo.length} onClick={doUndo}>Undo <kbd>⌘Z</kbd></button>
          <button disabled={!redo.length} onClick={doRedo}>Redo <kbd>⇧⌘Z</kbd></button>
          <button disabled={!op} onClick={() => { setWork(base); setOp(null); setUndo([]); setRedo([]); setShowSol(false); setMsg(""); }}>Start over</button>
        </span>
        <button disabled={!op} className={showSol ? "on" : ""} onClick={() => setShowSol((s) => !s)}>{showSol ? "Hide solution" : "See solution"} <kbd>S</kbd></button>
      </header>

      <div className={showSol && op ? "body with-sol" : "body"}>
        <main>
          <TreeView root={work} cfg={cfg} edit={edit} say={setMsg} focus={focus} noAdd={!!op} />
        </main>
        {/* left: the tree, feedback below it. right half: the solution, when open */}
        {showSol && op && <Solution key={`${op.type}${op.key}`} base={base} vs={vs} pick={pos?.variant ?? 0} cfg={cfg} task={`${verb(op)} [${op.key}]`} onClose={() => setShowSol(false)} />}
          <aside className="status">
            {!op && !done && !msg && <p className="muted idle">Start a task: press <kbd>R</kbd> or <kbd>D</kbd>, or click + in the tree to insert a key, or × on a key to delete it.</p>}
            {op ? (
              <div className="task-head">
                <b className="task">{verb(op)} <Refs text={`[${op.key}]`} /></b>
                {pos && <span className="muted">Step {pos.done} of {pos.total}</span>}
              </div>
            ) : done && <p className="log-line"><IconCheck color="var(--ok)" /><span>{done}</span></p>}
            {op && (
              // one line per thing to know, in order: what you did, what is wrong, what to do next
              <ul className="log">
                {pos && (pos.last
                  ? <li className="log-line"><IconCheck color="var(--ok)" /><span><Refs text={pos.last} focus={setFocus} /></span></li>
                  : <li className="log-line"><IconArrowRight color="var(--muted)" /><span>Do the first step of the algorithm on the tree.</span></li>)}
                {msg && <li className="log-line"><IconX color="var(--bad)" /><span><Refs text={msg} focus={setFocus} /></span></li>}
                {errors.map((e, i) => <li key={i} className="log-line"><IconX color="var(--bad)" /><span><Refs text={e} focus={setFocus} /></span></li>)}
                {next && (
                  <li className="log-line next">
                    <IconArrowRight color="var(--accent)" />
                    {hint ? <span><Refs text={next} focus={setFocus} /></span> : <span><button className="small-btn" onClick={() => setHint(true)}>{pos ? "Show the next step" : "Show the correct step"}</button></span>}
                  </li>
                )}
              </ul>
            )}
            {!op && msg && <p className="log-line"><IconX color="var(--bad)" /><span><Refs text={msg} focus={setFocus} /></span></p>}
          </aside>
      </div>
      <ul className="gestures">
        <li className="gestures-title">How to edit</li>
        <li title="Drag a key up to split its node at that key"><kbd>drag key <IconArrowUp size={12} /></kbd> split</li>
        <li title="Drag a parent key down to merge the two children next to it"><kbd>drag key <IconArrowDown size={12} /></kbd> merge</li>
        <li title="Drag the first key left, or the last key right. It moves into the neighbor node through the parent. A node's only key merges the node into the neighbor."><kbd>drag end key sideways</kbd> borrow into the neighbor, or merge</li>
        {cfg.kind === "bplus" && <li title="Each leaf has a dot on its right. Drag it onto the next leaf. Click the dot to clear the pointer."><kbd>drag <IconCircleFill size={12} color="var(--accent)" /> onto next leaf</kbd> set leaf pointer</li>}
      </ul>
    </div>
  );
}

const PAGES: Record<string, string> = { btree: "B-Tree", bplus: "B+ Tree", heap: "Heap Page", row: "Row", lsm: "LSM Tree", postgres: "Postgres", mysql: "MySQL" };
const POSTGRES = ["bplus", "heap", "row"];
// a structure's page inside a collection is its own route (so the sidebar highlights one link), showing the same content
const route = (path: string) => path.replace(/^postgres\//, "");
const pgOnly = (id: string) => (id === "heap" || id === "row" ? `postgres/${id}` : id);


/** A thin rail with the toggle; the full sidebar opens as a panel over the content (the page never resizes). */
function Sidebar({ at }: { at: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [open]);
  const btn = <IconButton label={open ? "Close sidebar" : "Open sidebar"} onClick={() => setOpen(!open)} expanded={open}><IconSidebarLeft /></IconButton>;
  const rail = <nav className="rail" aria-label="Sidebar">{btn}</nav>;
  if (!open) return rail;
  const link = (path: string, label = PAGES[route(path)], logo?: string) => (
    <a key={path} href={`#${path}`} onClick={() => setOpen(false)} className={path === at ? "on" : ""} aria-current={path === at ? "page" : undefined}>
      {logo && <i className="logo" style={{ maskImage: `url(${logo})` }} />}{label}
    </a>
  );
  return (
    <>
    {rail}
    <div className="scrim" onClick={() => setOpen(false)} />
    <nav className="sidebar">
      <div className="side-head">
        <span className="tipped">
          <a href="#" className="icon-btn home" onClick={() => setOpen(false)} aria-label="Home" aria-describedby="home-tip"><IconHome /></a>
          <span role="tooltip" id="home-tip" className="tip">Home</span>
        </span>
        {btn}
      </div>
      <h3>Collections</h3>
      {link("postgres", undefined, pgLogo)}
      <div className="sub pg">{POSTGRES.map((id) => link(`postgres/${id}`))}</div>
      {link("mysql", undefined, mysqlLogo)}
      <h3>Data structures</h3>
      {["btree", "bplus", "lsm"].map((id) => link(id))}
      <h3>Algorithms</h3>
      {Object.entries({ btree: ["Insert", "Delete"], bplus: ["Insert", "Delete"], heap: ["Insert", "Delete", "Vacuum"] }).map(([k, ops]) => (
        <Fragment key={k}>
          <span className="group">{PAGES[k]}</span>
          <div className="sub">{ops.map((o) => link(`algorithms/${k}-${o.toLowerCase()}`, o))}</div>
        </Fragment>
      ))}
    </nav>
    </>
  );
}

function Landing() {
  return (
    <div className="landing home">
      <p>
        <b>Intuitively</b> learn all the <a href="#btree">data structures</a> and <a href="#algorithms/btree-insert">algorithms</a> powering your favorite databases like <a href="#postgres">Postgres</a>, <a href="#mysql">MySQL</a>, and more.
      </p>
      <h2><span className="muted">##</span> Popular data structures</h2>
      <ul>{["btree", "bplus", "heap", "lsm"].map((id) => <li key={id}>- <a href={`#${pgOnly(id)}`}>{PAGES[id]}</a></li>)}</ul>
    </div>
  );
}

/** Cycles 0..n-1 every `ms`, for the looping diagrams. With reduced motion it holds the last frame. */
function useLoop(n: number, ms = 1400) {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [i, setI] = useState(still ? n - 1 : 0);
  useEffect(() => {
    if (still) return;
    const t = setInterval(() => setI((x) => (x + 1) % n), ms);
    return () => clearInterval(t);
  }, [n, ms, still]);
  return i;
}

/** A Postgres heap page: header and line pointers grow forward, tuples grow back from the end, free space between. */
function HeapDiagram() {
  const lps = [136, 180, 224], tuples = [420, 316, 212]; // x centers; line pointer i points at tuple i
  const k = Math.min(3, useLoop(5)); // tuples on the page: 0, 1, 2, 3, then hold the full page one more beat
  return (
    <svg className="tree" width={480} height={170} viewBox="0 0 480 170" role="img" aria-label="Heap page: header, line pointers, free space, tuples">
      <defs>
        <marker id="heap-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0L10,5L0,10z" className="arrowhead" /></marker>
      </defs>
      <g className="node"><rect className="box" x={1} y={1} width={478} height={168} rx={6} /></g>
      <g className="node"><rect className="box" x={12} y={12} width={96} height={32} rx={4} /><text x={60} y={28}>header</text></g>
      {lps.slice(0, k).map((x, i) => <g key={x} className="node pop"><rect className="box" x={x - 20} y={12} width={40} height={32} rx={4} /><text x={x} y={28}>{i + 1}</text></g>)}
      <text className="v" x={86} y={134}>free space</text>
      {tuples.slice(0, k).map((x, i) => <g key={x} className="node leaf pop"><rect className="box" x={x - 48} y={112} width={96} height={44} rx={4} /><text x={x} y={134}>tuple {i + 1}</text></g>)}
      {lps.slice(0, k).map((x, i) => <path key={x} className="link pop" d={`M${x},44 C${x},84 ${tuples[i]},72 ${tuples[i]},110`} markerEnd="url(#heap-arrow)" />)}
    </svg>
  );
}

/** A Postgres row (heap tuple): a fixed header, the null bitmap, then the column values in order. */
function RowDiagram() {
  const cols: [string, string][] = [["42", "id"], ["'ann'", "name"], ["31", "age"]];
  const k = Math.min(5, useLoop(6) + 1); // fields shown: header, nulls, then each column
  return (
    <svg className="tree" width={484} height={72} viewBox="0 0 484 72" role="img" aria-label="Row: header, null bitmap, column values">
      <g className="node"><rect className="box" x={12} y={12} width={140} height={48} rx={4} /><text x={82} y={28}>header</text><text className="v" x={82} y={46}>xmin xmax ctid</text></g>
      {k > 1 && <g className="node pop"><rect className="box" x={160} y={12} width={60} height={48} rx={4} /><text x={190} y={28}>nulls</text><text className="v" x={190} y={46}>000</text></g>}
      {cols.slice(0, k - 2).map(([v, name], i) => <g key={name} className="node leaf pop"><rect className="box" x={228 + i * 84} y={12} width={76} height={48} rx={4} /><text x={266 + i * 84} y={28}>{v}</text><text className="v" x={266 + i * 84} y={46}>{name}</text></g>)}
    </svg>
  );
}

type Frame = { tree: Node; focus?: string; mark?: number };
// marks: for each frame, the algorithm step it shows (as numbered on its page, in the scene's own section).
// A list repeats the frame once per step, for engine steps that do several algorithm steps at once; null drops the frame.
type Scene = { kind: Kind; tree: Node; op: Op; find?: boolean; steps?: [number, number?]; marks?: (number | number[] | null)[] };

const N = (keys: number[], ...kids: Node[]) => node(keys, kids);
const linked = (r: Node) => { const ls = leaves(r); ls.forEach((l, i) => { if (ls[i + 1]) l.next = ls[i + 1].id; }); return r; };

/** The nodes a search visits, root first. A B-tree delete stops at the node that holds the key. */
function searchPath(t: Node, op: Op, kind: Kind) {
  const out = [t];
  for (let n = t; !isLeaf(n) && !(kind === "btree" && op.type === "delete" && n.keys.includes(op.key)); out.push(n))
    n = n.children[n.keys.filter((k) => (kind === "bplus" ? k <= op.key : k < op.key)).length];
  return out;
}

/** A scene's frames: the search path (each node highlighted in turn), then the trainer's own solution steps from..to. */
function framesOf({ kind, tree, op, find, steps, marks }: Scene): Frame[] {
  const out: Frame[] = find ? searchPath(tree, op, kind).map((n) => ({ tree, focus: fmt(n) })) : [];
  if (steps) {
    const all = trace(tree, op, { kind, m: 4 })[0].steps.filter((s) => s.label); // unlabeled = the same edits in another order
    const [from, to = all.length - 1] = steps;
    if (!find || from > 0) out.push({ tree: from ? all[from - 1].tree : tree });
    for (let i = from; i <= to; i++) out.push({ tree: all[i].tree });
  }
  if (!marks) return out;
  if (marks.length !== out.length) throw new Error(`scene has ${out.length} frames but ${marks.length} marks`);
  return out.flatMap((f, i) => (marks[i] === null ? [] : [marks[i]].flat().map((mark) => ({ ...f, mark: mark! }))));
}

/**
 * Shows frames: on a loop, or with `controls` only stepped by hand (a loop next to text you are reading is distracting).
 * Every frame is drawn at one scale (the largest frame fits the column), so nothing jumps; nodes keep their ids between frames, so only new nodes fade in.
 */
function Player({ frames, kind, controls, onFrame }: { frames: Frame[]; kind: Kind; controls?: boolean; onFrame?: (f: Frame) => void }) {
  const cfg: Cfg = { kind, m: 4 };
  const sizes = useMemo(() => frames.map((f) => layout(f.tree)), [frames]);
  const W = Math.max(...sizes.map((s) => s.w)), H = Math.max(...sizes.map((s) => s.h));
  const [i, setI] = useState(0);
  const playing = !controls && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => setI((x) => (x + 1) % frames.length), 1400);
    return () => clearInterval(t);
  }, [playing, frames.length]);
  const go = (d: number) => setI((x) => (x + d + frames.length) % frames.length);
  useEffect(() => onFrame?.(frames[i]), [i]);
  return (
    <div className="player">
      <div className="stage" style={{ maxWidth: W, aspectRatio: `${W} / ${H}` }}>
        <div className="frame" style={{ width: `${(sizes[i].w / W) * 100}%` }}>
          <TreeView root={frames[i].tree} cfg={cfg} focus={frames[i].focus} />
        </div>
      </div>
      {controls && (
        <div className="player-bar">
          <button className="small-btn" onClick={() => go(-1)}>Prev</button>
          <button className="small-btn" onClick={() => go(1)}>Next</button>
          <span className="muted small">{i + 1} / {frames.length}</span>
        </div>
      )}
    </div>
  );
}

const bplusFrames = framesOf({ kind: "bplus", tree: rebuild([5, 12, 18, 23, 30, 41, 47], { kind: "bplus", m: 4 }), op: { type: "insert", key: 35 }, steps: [0] });

// per algorithm section, the cases you can pick. Together a section's cases visit each of its steps.
// Trees are built by hand so each one shows its case (with max 3 keys, a node is short only at 0 keys).
type Case = Scene & { name: string };
const bt = () => N([30, 60], N([10, 20]), N([40, 50]), N([70]));
const bt3 = () => N([60], N([20, 40], N([10]), N([30]), N([50])), N([80], N([70, 75]), N([85])));
const bp = () => linked(N([18, 30], N([5, 12]), N([18, 23]), N([30, 41, 47])));
const bp3 = () => linked(N([60], N([20, 40], N([10]), N([20]), N([40])), N([80], N([60, 70]), N([80, 90]))));
const bpDel = () => linked(N([30, 50], N([10, 20]), N([30, 40]), N([50])));
const bpMerge = () => linked(N([30, 50], N([10, 20]), N([30]), N([50])));
const ins = (key: number): Op => ({ type: "insert", key });
const del = (key: number): Op => ({ type: "delete", key });
const CASES: Record<string, Case[][]> = {
  "btree-insert": [
    [
      { name: "Two levels", kind: "btree", tree: bt(), op: ins(35), find: true, marks: [1, 2] },
      { name: "Three levels", kind: "btree", tree: bt3(), op: ins(33), find: true, marks: [1, 2, 2] },
    ],
    [{ name: "", kind: "btree", tree: bt(), op: ins(35), steps: [0, 0], marks: [3, 3] }],
    [
      { name: "Leaf has room", kind: "btree", tree: bt(), op: ins(35), steps: [0, 0], marks: [null, 4] },
      { name: "Leaf splits", kind: "btree", tree: N([30, 60], N([10, 20]), N([40, 45, 50]), N([70])), op: ins(47), steps: [1], marks: [[4, 5], [6, 7, 8, 10, 4]] },
      { name: "Root splits", kind: "btree", tree: N([20, 40, 60], N([10]), N([30]), N([50]), N([70, 75, 80])), op: ins(85), steps: [1], marks: [[4, 5], [6, 8, 10, 4, 5], [6, 7, 9]] },
    ],
  ],
  "btree-delete": [
    [
      { name: "Key in a leaf", kind: "btree", tree: bt(), op: del(50), find: true, steps: [0, 0], marks: [1, 1, 2] },
      { name: "Key in an internal node", kind: "btree", tree: bt(), op: del(30), find: true, marks: [1] },
    ],
    [{ name: "", kind: "btree", tree: bt(), op: del(30), steps: [0], marks: [3, 4, 5] }],
    [
      { name: "Enough keys", kind: "btree", tree: bt(), op: del(50), steps: [0, 0], marks: [null, 6] },
      { name: "Too few keys", kind: "btree", tree: bt(), op: del(70), steps: [0, 0], marks: [null, [6, 7]] },
    ],
    [
      { name: "Leaf", kind: "btree", tree: bt(), op: del(70), steps: [1], marks: [8, [9, 11]] },
      { name: "Internal node", kind: "btree", tree: N([40], N([20, 30], N([10]), N([25]), N([35])), N([60], N([50]), N([70]))), op: del(70), steps: [2], marks: [8, [9, 10, 11]] },
    ],
    [
      { name: "Parent has enough keys", kind: "btree", tree: N([30, 60], N([10, 20]), N([40]), N([70])), op: del(70), steps: [1], marks: [12, 14] },
      { name: "Root shrinks", kind: "btree", tree: N([30], N([10]), N([50])), op: del(50), steps: [1], marks: [12, 13] },
    ],
  ],
  "bplus-insert": [
    [
      { name: "Two levels", kind: "bplus", tree: bp(), op: ins(35), find: true, marks: [1, 2] },
      { name: "Three levels", kind: "bplus", tree: bp3(), op: ins(45), find: true, marks: [1, 2, 2] },
    ],
    [{ name: "", kind: "bplus", tree: bp(), op: ins(35), steps: [0, 0], marks: [3, 3] }],
    [
      { name: "Leaf has room", kind: "bplus", tree: bp(), op: ins(25), steps: [0, 0], marks: [null, 4] },
      { name: "Leaf splits", kind: "bplus", tree: bp(), op: ins(35), steps: [1], marks: [4, [5, 6], [7, 8]] },
      { name: "Root leaf splits", kind: "bplus", tree: N([10, 20, 30]), op: ins(40), steps: [1], marks: [4, [5, 6], [7, 8, 9]] },
    ],
    [
      { name: "Parent has room", kind: "bplus", tree: bp(), op: ins(35), steps: [2, 2], marks: [null, 10] },
      { name: "Parent splits", kind: "bplus", tree: linked(N([40], N([10, 20, 30], N([5]), N([10]), N([20]), N([30, 32, 35])), N([50], N([40]), N([50])))), op: ins(37), steps: [3], marks: [10, [11, 13, 10]] },
      { name: "Root splits", kind: "bplus", tree: linked(N([20, 40, 60], N([10]), N([20]), N([40]), N([60, 70, 80]))), op: ins(90), steps: [3], marks: [10, [11, 12]] },
    ],
  ],
  "bplus-delete": [
    [{ name: "", kind: "bplus", tree: bpDel(), op: del(40), find: true, steps: [0, 0], marks: [1, 1, 2] }],
    [
      { name: "Enough keys", kind: "bplus", tree: bpDel(), op: del(40), steps: [0, 0], marks: [null, 3] },
      { name: "Too few keys", kind: "bplus", tree: bpDel(), op: del(50), steps: [0, 0], marks: [null, [3, 4]] },
    ],
    [{ name: "", kind: "bplus", tree: bpDel(), op: del(50), steps: [1], marks: [5, 6] }],
    [{ name: "", kind: "bplus", tree: bpMerge(), op: del(50), steps: [1], marks: [7, 8, 9] }],
    [
      { name: "Parent has enough keys", kind: "bplus", tree: bpMerge(), op: del(50), steps: [2, 2], marks: [null, 10] },
      { name: "Root shrinks", kind: "bplus", tree: linked(N([40], N([20], N([10]), N([20])), N([60], N([40]), N([60])))), op: del(60), steps: [3], marks: [10, [11, 12]] },
    ],
  ],
};
const caseFrames = Object.fromEntries(Object.entries(CASES).map(([k, phases]) => [k, phases.map((cs) => cs.map(framesOf))]));

function PhaseFigure({ slug, phase, onMark }: { slug: string; phase: number; onMark: (step?: number) => void }) {
  const [v, setV] = useState(0);
  const heap = HEAP_CASES[slug]?.[phase];
  const cases = heap ?? CASES[slug]?.[phase];
  if (!cases) return null;
  return (
    <div className="player">
      {cases.length > 1 && <Seg label="Case" value={v} onChange={setV} options={cases.map((c, i) => [i, c.name])} />}
      {heap
        ? <HeapPlayer key={v} frames={heap[v].frames} onMark={onMark} />
        : <Player key={v} frames={caseFrames[slug][phase][v]} kind={CASES[slug][phase][v].kind} controls onFrame={(f) => onMark(f.mark)} />}
    </div>
  );
}

const DIAGRAMS: Record<string, () => React.ReactNode> = {
  bplus: () => <Player frames={bplusFrames} kind="bplus" />,
  heap: () => <HeapDiagram />,
  row: () => <RowDiagram />,
};

// ponytail: placeholder pages (lsm, mysql) until there is content for them
function Shell({ id }: { id: string }) {
  if (id === "heap") return <HeapPage />;
  return (
    <div className="landing">
      <h2>{PAGES[id]}</h2>
      {id === "postgres"
        ? <ul>{POSTGRES.map((p) => <li key={p}>- <a href={`#postgres/${p}`}>{PAGES[p]}</a><div className="figure">{DIAGRAMS[p]()}</div></li>)}</ul>
        : <p className="muted">Coming soon.</p>}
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
  const path = hash.slice(1), id = route(path);
  const algos = path.startsWith("algorithms");
  // one trainer for #bplus and #postgres/bplus: it keeps the last tree kind picked, and stays mounted so a task in progress survives other pages
  const [kind, setKind] = useState<Cfg["kind"]>("bplus");
  if ((id === "btree" || id === "bplus") && id !== kind) setKind(id);
  const tree = id === "btree" || id === "bplus";
  const at = algos && !path.includes("/") ? "algorithms/btree-insert" : path; // bare #algorithms shows the first one
  const home = !tree && !algos && !(id in PAGES);
  return (
    <div className="shell">
      {!home && <Sidebar at={at} />}
      <div className="page">
        <div hidden={!tree}><Trainer kind={kind} /></div>
        {algos && <Algorithms slug={path.split("/")[1] ?? ""} Figure={PhaseFigure} />}
        {home ? <Landing /> : !tree && !algos && <Shell id={id} />}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
