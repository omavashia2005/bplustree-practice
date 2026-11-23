import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { type Cfg, type Kind, type Node, type Op, type Verdict, check, clone, empty, keysOf, manual, minKeys, solutions } from "./tree";

type Sel = { path: number[]; key: number | null } | null;
type Done = { op: Op; status: "correct" | "accepted" };
type Box = { node: Node; path: number[]; x: number; y: number; w: number };

const CW = 40, CH = 32, GAP = 20, LEVEL = 84, PAD = 24;

function layout(root: Node) {
  const boxes: Box[] = [];
  const edges: { x1: number; y1: number; x2: number; y2: number }[] = [];
  const spans = new Map<Node, number>();
  const nodeW = (n: Node) => Math.max(1, n.keys.length) * CW;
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
      const px = box.x + (n.children.length === 1 ? w / 2 : (w * i) / (n.children.length - 1));
      edges.push({ x1: px, y1: box.y + CH, x2: cb.x + cb.w / 2, y2: cb.y });
    });
    return box;
  };
  place(root, [], PAD, 0);
  return { boxes, edges, w: span(root) + 2 * PAD, h: depth * LEVEL + CH + 2 * PAD };
}

function TreeView({ root, kind, sel, onSelect }: { root: Node; kind: Kind; sel?: Sel; onSelect?: (s: Sel) => void }) {
  const { boxes, edges, w, h } = layout(root);
  const leaves = boxes.filter((b) => !b.node.children.length);
  const selId = sel?.path.join(".");
  return (
    <svg className="tree" width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0,0L10,5L0,10z" className="arrowhead" />
        </marker>
      </defs>
      {edges.map((e, i) => <line key={i} {...e} className="edge" />)}
      {kind === "bplus" &&
        leaves.slice(1).map((b, i) => (
          <line key={`l${i}`} x1={leaves[i].x + leaves[i].w} y1={leaves[i].y + CH / 2} x2={b.x} y2={b.y + CH / 2} className="link" markerEnd="url(#arrow)" />
        ))}
      {boxes.map((b) => {
        const id = b.path.join(".");
        const isSel = !!sel && selId === id;
        const cells = b.node.keys.length ? b.node.keys : [null];
        return (
          <g key={id} className={isSel ? "node sel" : "node"}>
            {cells.map((k, i) => (
              <g
                key={i}
                className={isSel && sel!.key === i && k !== null ? "cell on" : onSelect ? "cell click" : "cell"}
                onClick={onSelect && ((e) => { e.stopPropagation(); onSelect({ path: b.path, key: k === null ? null : i }); })}
              >
                <rect x={b.x + i * CW} y={b.y} width={CW} height={CH} rx={3} />
                <text x={b.x + i * CW + CW / 2} y={b.y + CH / 2}>{k ?? "∅"}</text>
              </g>
            ))}
          </g>
        );
      })}
    </svg>
  );
}

function App() {
  const [cfg, setCfg] = useState<Cfg>({ kind: "bplus", m: 4 });
  const [base, setBase] = useState<Node>(empty); // last accepted state
  const [work, setWork] = useState<Node>(empty); // what you're editing
  const [undo, setUndo] = useState<Node[]>([]);
  const [redo, setRedo] = useState<Node[]>([]);
  const [queue, setQueue] = useState<Op[]>([]);
  const [done, setDone] = useState<Done[]>([]);
  const [sel, setSel] = useState<Sel>(null);
  const [taskInput, setTaskInput] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [msg, setMsg] = useState("");
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [reveal, setReveal] = useState(false);

  const op = queue[0];
  const name = cfg.kind === "bplus" ? "B+ tree" : "B-tree";
  const hasKey = sel?.key != null;

  const reset = (c: Cfg) => {
    setCfg(c); setBase(empty()); setWork(empty()); setUndo([]); setRedo([]);
    setQueue([]); setDone([]); setSel(null); setVerdict(null); setReveal(false); setMsg("");
  };

  const edit = (fn: (r: Node) => Node, keepNode = false) => {
    try {
      const next = fn(clone(work));
      setUndo((u) => [...u, work]); setRedo([]); setWork(next);
      setVerdict(null); setMsg("");
      setSel((s) => (keepNode && s ? { ...s, key: null } : null));
      return true;
    } catch (e) {
      setMsg((e as Error).message);
      return false;
    }
  };

  const val = () => {
    const v = Number(keyInput);
    if (!keyInput.trim() || !Number.isFinite(v)) throw new Error("Type a number in the key box first");
    return v;
  };

  const act = {
    add: () => edit((r) => manual.addKey(r, sel!.path, val()), true) && setKeyInput(""),
    replace: () => edit((r) => manual.replaceKey(r, sel!.path, sel!.key!, val()), true) && setKeyInput(""),
    del: () => edit((r) => manual.deleteKey(r, sel!.path, sel!.key!), true),
    split: () => edit((r) => manual.split(r, sel!.path, sel!.key!, cfg.kind)),
    merge: (d: -1 | 1) => edit((r) => manual.merge(r, sel!.path, d, cfg.kind)),
    borrow: (d: -1 | 1) => edit((r) => manual.borrow(r, sel!.path, d, cfg.kind)),
    collapse: () => edit((r) => manual.collapse(r)),
    reset: () => edit(() => clone(base)),
    undo: () => {
      if (!undo.length) return;
      setRedo((r) => [...r, work]); setWork(undo[undo.length - 1]); setUndo((u) => u.slice(0, -1));
      setSel(null); setVerdict(null);
    },
    redo: () => {
      if (!redo.length) return;
      setUndo((u) => [...u, work]); setWork(redo[redo.length - 1]); setRedo((r) => r.slice(0, -1));
      setSel(null); setVerdict(null);
    },
  };

  const queueTasks = (type: Op["type"]) => {
    const vals = taskInput.split(/[\s,]+/).filter(Boolean).map(Number);
    if (!vals.length || vals.some((v) => !Number.isFinite(v))) return setMsg("Enter one or more numbers, e.g. 5 12 3");
    const keys = new Set(keysOf(base, cfg.kind));
    for (const q of queue) q.type === "insert" ? keys.add(q.key) : keys.delete(q.key);
    const add: Op[] = [];
    for (const v of vals) {
      if (type === "insert" && keys.has(v)) return setMsg(`${v} is already in the tree (or queued)`);
      if (type === "delete" && !keys.has(v)) return setMsg(`${v} won't be in the tree at that point`);
      type === "insert" ? keys.add(v) : keys.delete(v);
      add.push({ type, key: v });
    }
    setQueue((q) => [...q, ...add]); setTaskInput(""); setMsg("");
  };

  const advance = (status: Done["status"]) => {
    setDone((d) => [...d, { op, status }]);
    setBase(work); setQueue((q) => q.slice(1)); setUndo([]); setRedo([]);
  };

  const doCheck = () => {
    const v = check(base, work, op, cfg);
    setVerdict(v); setReveal(false); setMsg("");
    if (v.status === "correct") advance("correct");
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (["INPUT", "SELECT"].includes((e.target as HTMLElement).tagName)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? act.redo() : act.undo(); }
      else if ((e.key === "Delete" || e.key === "Backspace") && hasKey) act.del();
      else if (e.key === "Escape") setSel(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const splitTip =
    cfg.kind === "bplus"
      ? "Leaf: the selected key starts the new right node and a copy goes up to the parent. Internal: the selected key moves up."
      : "The selected key moves up into the parent; keys left/right of it become two nodes.";

  return (
    <div className="app">
      <header>
        <strong className="brand">B-Tree Trainer</strong>
        <label>
          Type
          <select value={cfg.kind} onChange={(e) => reset({ ...cfg, kind: e.target.value as Kind })}>
            <option value="btree">B-tree</option>
            <option value="bplus">B+ tree</option>
          </select>
        </label>
        <label>
          Max degree
          <select value={cfg.m} onChange={(e) => reset({ ...cfg, m: +e.target.value })}>
            {[3, 4, 5, 6, 7, 8, 9].map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
        <span className="muted small">max {cfg.m - 1} keys · min {minKeys(cfg.m)} (non-root)</span>
        <form className="row" onSubmit={(e) => { e.preventDefault(); queueTasks("insert"); }}>
          <input placeholder="values, e.g. 5 12 3" value={taskInput} onChange={(e) => setTaskInput(e.target.value)} />
          <button type="submit">Queue insert</button>
          <button type="button" onClick={() => queueTasks("delete")}>Queue delete</button>
        </form>
        <button className="primary" onClick={doCheck}>Check</button>
      </header>

      <nav className="tools">
        <input
          className="key"
          placeholder="key"
          value={keyInput}
          onChange={(e) => setKeyInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && sel && act.add()}
        />
        <button disabled={!sel} onClick={act.add} title="Put the typed key into the selected node (in sorted position within that node)">Add key</button>
        <button disabled={!hasKey} onClick={act.replace} title="Overwrite the selected key with the typed value (e.g. predecessor/successor swap, separator update)">Replace key</button>
        <button disabled={!hasKey} onClick={act.del} title="Remove the selected key from its node (Delete)">Remove key</button>
        <i className="sep" />
        <button disabled={!hasKey} onClick={act.split} title={splitTip}>Split at key</button>
        <button disabled={!sel} onClick={() => act.merge(-1)} title="Merge with left sibling (separator comes down; B+ leaves drop it)">Merge ←</button>
        <button disabled={!sel} onClick={() => act.merge(1)} title="Merge with right sibling (separator comes down; B+ leaves drop it)">Merge →</button>
        <button disabled={!sel} onClick={() => act.borrow(-1)} title="Borrow from left sibling: rotate through parent (B+ leaf: move key, separator becomes this node's first key)">Borrow ←</button>
        <button disabled={!sel} onClick={() => act.borrow(1)} title="Borrow from right sibling: rotate through parent (B+ leaf: move key, separator becomes sibling's new first key)">Borrow →</button>
        <button onClick={act.collapse} title="Replace an empty root by its only child">Collapse root</button>
        <i className="sep" />
        <button disabled={!undo.length} onClick={act.undo} title="Ctrl/⌘+Z">Undo</button>
        <button disabled={!redo.length} onClick={act.redo} title="Ctrl/⌘+Shift+Z">Redo</button>
        <button onClick={act.reset} title="Throw away edits since the last accepted step">Reset step</button>
        {msg && <span className="msg">{msg}</span>}
      </nav>

      <main onClick={() => setSel(null)}>
        <TreeView root={work} kind={cfg.kind} sel={sel} onSelect={setSel} />
      </main>

      <aside>
        <section>
          <h3>Current task</h3>
          {op ? (
            <>
              <div className="task">{op.type === "insert" ? "Insert" : "Delete"} <b>{op.key}</b></div>
              <button onClick={() => setReveal((r) => !r)}>{reveal ? "Hide answer" : "Reveal answer"}</button>
            </>
          ) : (
            <p className="muted">No task. Queue inserts/deletes above, or press Check to just validate the tree.</p>
          )}
        </section>

        {verdict && (
          <section className={`verdict ${verdict.status}`}>
            {verdict.status === "correct" && <><b>✓ Correct</b>{verdict.how && <p className="small">Matched variant: {verdict.how}</p>}</>}
            {verdict.status === "valid" && <b>✓ Valid {name} with exactly the expected keys</b>}
            {verdict.status === "differs" && (
              <>
                <b>≈ Valid {name}, but not what the standard algorithm produces</b>
                <div className="row">
                  <button onClick={() => setReveal(true)}>Reveal answer</button>
                  <button onClick={() => { advance("accepted"); setVerdict(null); }}>Accept anyway</button>
                </div>
              </>
            )}
            {verdict.status === "invalid" && (
              <>
                <b>✗ Not correct</b>
                <ul>{verdict.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
              </>
            )}
          </section>
        )}

        {reveal && op && (
          <section>
            <h3>Expected</h3>
            {solutions(base, op, cfg).map((s, i, all) => (
              <div key={i} className="answer">
                {all.length > 1 && <p className="muted small">{s.how}</p>}
                <TreeView root={s.tree} kind={cfg.kind} />
              </div>
            ))}
          </section>
        )}

        <section>
          <h3>Up next</h3>
          {queue.length > 1 ? (
            <div className="chips">
              {queue.slice(1).map((q, i) => <span key={i} className={`chip ${q.type}`}>{q.type === "insert" ? "+" : "−"}{q.key}</span>)}
            </div>
          ) : <p className="muted small">Nothing queued.</p>}
          {queue.length > 1 && (
            <div className="row">
              <button onClick={() => setQueue((q) => q.slice(0, -1))}>Remove last</button>
              <button onClick={() => setQueue((q) => q.slice(0, 1))}>Clear</button>
            </div>
          )}
        </section>

        <section>
          <h3>History</h3>
          {done.length ? (
            <ol className="small">
              {done.map((d, i) => (
                <li key={i}>{d.status === "correct" ? "✓" : "≈"} {d.op.type} {d.op.key}{d.status === "accepted" && <span className="muted"> (accepted, non-standard)</span>}</li>
              ))}
            </ol>
          ) : <p className="muted small">Nothing yet.</p>}
        </section>

        <section className="muted small">
          <h3>How it works</h3>
          <p>Nothing happens on its own. Do each step yourself with the toolbar: click a key (or an empty ∅ node) to select it.</p>
          <p>Check verifies every {name} invariant and the exact key set, then compares with the textbook algorithm. Common variants are all accepted (uneven split side, borrow/merge sibling preference{cfg.kind === "btree" ? ", predecessor vs successor" : ", updating vs keeping stale separators"}).</p>
          <p>Keys: ⌘/Ctrl+Z undo · +Shift redo · Delete removes the selected key · Esc deselects.</p>
        </section>
      </aside>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
