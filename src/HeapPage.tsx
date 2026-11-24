import { Fragment, useEffect, useRef, useState } from "react";
import { type Field, type Page, type Row, type Step, type Tuple, HEADER, PAGE, align, del, empty, fields, free, insert, last, lower, tupleOf, vacuum } from "./heap";

// top row: the header and line pointers, drawn large; bottom row: the whole page to scale (S px per byte)
const S = 2, X = 12, W = PAGE * S + 2 * X, HW = 64, LW = 36, LG = 4, R1 = 12, RH1 = 32, R2 = 100, RH2 = 44, H = R2 + RH2 + 44;
const bx = (b: number) => X + b * S;
const lpx = (i: number) => X + HW + LG + i * (LW + LG);
// labels near the edges grow inward
const anchor = (x: number) => (x < 50 ? "start" : x > W - 50 ? "end" : "middle");

export function HeapView({ page, at = [], onPick }: { page: Page; at?: number[]; onPick?: (i: number) => void }) {
  const lo = lower(page);
  // bytes between upper and the end that no tuple uses (after pruning, before defragmenting)
  const gaps: [number, number][] = [];
  let b = page.upper;
  for (const t of page.tuples.toSorted((x, y) => x.off - y.off)) {
    if (t.off > b) gaps.push([b, t.off]);
    b = Math.max(b, t.off + align(t.len));
  }
  if (b < PAGE) gaps.push([b, PAGE]);
  const lpOf = (off: number) => page.lps.findIndex((l) => l.flag === "normal" && l.off === off);
  const rowEnd = page.lps.length ? lpx(page.lps.length) - LG : X + HW;
  return (
    <svg className="tree heap" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Heap page: ${page.lps.length} line pointers, ${page.tuples.length} tuples, ${free(page)} bytes free`}>
      <defs>
        <marker id="lp-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0L10,5L0,10z" className="arrowhead" /></marker>
      </defs>
      {/* the top row is a close-up of the first bytes of the page */}
      <path className="zoom" d={`M${X},${R1 + RH1}L${bx(0)},${R2}M${rowEnd},${R1 + RH1}L${bx(lo)},${R2}`} />
      <g className="node"><rect className="box" x={X} y={R1} width={HW} height={RH1} rx={4} /><text x={X + HW / 2} y={R1 + RH1 / 2}>header</text></g>
      {page.lps.map((l, i) => (
        <g key={i} className={`node lp ${l.flag}${at.includes(i) ? " focus" : ""}`}>
          <title>{`Line pointer ${i + 1}: ${l.flag}${l.flag === "normal" ? `, offset ${l.off}, length ${l.len}` : ""}`}</title>
          <rect className="box" x={lpx(i)} y={R1} width={LW} height={RH1} rx={4} />
          <text x={lpx(i) + LW / 2} y={R1 + RH1 / 2}>{i + 1}</text>
        </g>
      ))}

      <rect className="page-bg" x={bx(0)} y={R2} width={PAGE * S} height={RH2} rx={4} />
      <rect className="meta" x={bx(0)} y={R2} width={lo * S} height={RH2} rx={4} />
      {free(page) * S >= 70 && <text className="v" x={bx((lo + page.upper) / 2)} y={R2 + RH2 / 2}>free {free(page)} B</text>}
      {gaps.map(([a, z]) => <rect key={a} className="gap-bytes" x={bx(a)} y={R2} width={(z - a) * S} height={RH2}><title>{`${z - a} bytes no tuple uses`}</title></rect>)}
      {page.tuples.map((t) => {
        const i = lpOf(t.off), w = align(t.len) * S, live = i >= 0 && onPick, name = t.row.name;
        const chars = Math.floor((w - 8) / 8.4);
        return (
          <g
            key={t.off} className={`node leaf tuple${t.xmax ? " deleted" : ""}${at.includes(i) ? " focus" : ""}`}
            {...(live && { role: "button", tabIndex: 0, "aria-label": `Show the bytes of '${name}'`, onClick: () => onPick(i), onKeyDown: (e: React.KeyboardEvent) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onPick(i)) })}
          >
            <title>{`'${name}': offset ${t.off}, ${align(t.len)} bytes${t.xmax ? ", deleted (xmax set)" : ""}${live ? ". Click to see its bytes." : ""}`}</title>
            <rect className="box" x={bx(t.off) + 1} y={R2} width={w - 2} height={RH2} rx={4} />
            <text x={bx(t.off) + w / 2} y={R2 + RH2 / 2}>{name.length > chars ? name.slice(0, Math.max(1, chars - 1)) + "…" : name}</text>
          </g>
        );
      })}
      {page.lps.map((l, i) => {
        const t = tupleOf(page, l);
        if (!t) return null;
        const x1 = lpx(i) + LW / 2, y1 = R1 + RH1, x2 = bx(t.off) + align(t.len) * S / 2;
        return <path key={i} className="link" d={`M${x1},${y1}L${x2},${R2 - 2}`} markerEnd="url(#lp-arrow)" />;
      })}

      {/* lower and upper on separate lines, so they never collide when the page is nearly full */}
      {([["lower", lo, 16], ["upper", page.upper, 32]] as const).map(([name, v, dy]) => (
        <g key={name} className="tick">
          <line x1={bx(v)} y1={R2 + RH2} x2={bx(v)} y2={R2 + RH2 + dy - 6} />
          <text className="v" x={bx(v)} y={R2 + RH2 + dy} textAnchor={anchor(bx(v))}>{name} {v}</text>
        </g>
      ))}
    </svg>
  );
}

const NAMES = ["ann", "bob", "cara", "dev", "eli", "fay", "gus", "hana", "ivo", "jo", "kai", "lena", "max", "nia", "omar", "pia"];
const BALANCES = [250, 1200, -40, 99000, 5, 640, 70000, 13];
const XID = 740; // the first transaction ID the examples use
// rows (i+1, NAMES[i], BALANCES[i]), inserted by transactions 740, 741, ...
const ex = (i: number): Row => ({ id: i + 1, name: NAMES[i], balance: BALANCES[i % BALANCES.length] });
const fill = (n: number) => Array.from({ length: n }, (_, i) => i).reduce((p, i) => last(insert(p, ex(i), XID + i)).page, empty());
const delAll = (p: Page, ...is: number[]) => is.reduce((q, i, k) => last(del(q, i, XID + 100 + k)).page, p);
const ALGO: Record<string, string> = { Insert: "heap-insert", Delete: "heap-delete", Vacuum: "heap-vacuum" };
const hex = (b: number) => b.toString(16).padStart(2, "0");
// each field's color class: the header fields share one
const tone_ = (f: Field) => (f.pad ? "pad" : f.type ? `c-${f.name}` : "hdr");

// a run of bytes in the tuple, [from, to): what is hovered, in the cards or the packed grid
type Span = [number, number];
type Hover = { onMouseEnter: () => void; onMouseLeave: () => void };

function Conv({ f, hot, hover }: { f: Field & { at: number }; hot: boolean; hover: Hover }) {
  return <div className={`conv${f.pad ? " pad-card" : ""}${hot ? " hot" : ""}`} {...hover}><ConvBody f={f} /></div>;
}

function ConvBody({ f }: { f: Field & { at: number } }) {
  const n = f.bytes.length, tone = tone_(f);
  const head = <div className="conv-head"><span className={`swatch ${tone}`} /><b>{f.name}</b>{f.type && <span className="type">{f.type}</span>}<span className="at">byte {f.at}{n > 1 ? `–${f.at + n - 1}` : ""}</span></div>;
  if (f.pad) return <>{head}<p><b>{n} zero byte{n > 1 ? "s" : ""}.</b> {f.note}</p></>;
  // the value and its bytes, in the column's color (the same as its bytes in the packed grid)
  const eq = (v: string, bytes: string) => <p className="conv-eq"><b>{v}</b> = <span className={`eq-val ${tone}`}>{bytes}</span></p>;
  if (f.type === "text") return <>{head}{eq(`'${f.value}'`, f.bytes.map(hex).join(" "))}<p>{f.note}</p></>;
  return <>{head}{eq(String(f.value), `0x${f.bytes.toReversed().map(hex).join("")}`)}</>;
}

/** One tuple's bytes: how each column converts, then all of them packed, 8 to a row (so 8-byte alignment shows as a row start). */
function TupleBytes({ t, item }: { t: Tuple; item: number }) {
  const fs = fields(t, item);
  const len = fs.reduce((s, f) => s + f.bytes.length, 0);
  // the page puts the next tuple at a multiple of 8: those bytes belong to no tuple
  if (align(len) > len) fs.push({ name: "padding", pad: true, bytes: Array(align(len) - len).fill(0), note: "Not part of the tuple: the next tuple must start at a multiple of 8." });
  let at = 0;
  const rows = fs.map((f) => ({ ...f, at: (at += f.bytes.length) - f.bytes.length }));
  const cells = rows.flatMap((f) => f.bytes.map((b) => ({ b, f })));
  const [hot, setHot] = useState<Span | null>(null);
  const span = (f: { at: number; bytes: number[] }): Span => [f.at, f.at + f.bytes.length];
  const HDR: Span = [0, HEADER];
  const hover = (s: Span, out: Span | null = null): Hover => ({ onMouseEnter: () => setHot(s), onMouseLeave: () => setHot(out) });
  // a card lights up when the hovered bytes overlap it; a packed byte when it is inside them
  const over = ([a, z]: Span) => !!hot && hot[0] < z && a < hot[1];
  const inside = (k: number) => !!hot && hot[0] <= k && k < hot[1];
  return (
    <>
    <div className="bytes">
      <div className="convs">
        <div className={`conv${over(HDR) ? " hot" : ""}`} {...hover(HDR)}>
          <div className="conv-head"><span className="swatch hdr" /><b>header</b><span className="at">byte 0–23</span></div>
          <p>xmin <b>{t.xmin}</b>, xmax <b>{t.xmax}</b>, ctid <b>(0, {item})</b>, 3 columns. 23 bytes, and 1 byte of padding so the columns start at 24.</p>
          <a className="link-btn" href="#tuple-header" onClick={(e) => { e.preventDefault(); document.getElementById("tuple-header")?.scrollIntoView({ behavior: "smooth" }); }}>Each field, and why it is there ↓</a>
        </div>
        {rows.filter((f) => f.at >= HEADER).map((f) => <Conv key={f.at} f={f} hot={over(span(f))} hover={hover(span(f))} />)}
      </div>
      <div className="packed">
        <div className="packed-in">
        <h3>Packed: {len} bytes, {align(len)} on the page</h3>
        <div className={`byte-grid${hot ? " has-hot" : ""}`} role="img" aria-label={`${len} bytes of the tuple, 8 per row`} onMouseLeave={() => setHot(null)}>
          {cells.map(({ b, f }, k) => (
            <Fragment key={k}>
              {k % 8 === 0 && <span className="off">{k}</span>}
              <span className={`byte ${tone_(f)}${inside(k) ? " on" : ""}`} title={`${f.name}${f.type ? ` (${f.type})` : ""}, byte ${k}`} onMouseEnter={() => setHot(span(f))}>{hex(b)}</span>
            </Fragment>
          ))}
        </div>
        <p className="small">The tuple starts at byte {t.off} of the page.</p>
        </div>
      </div>
    </div>
    <section id="tuple-header" className="heap-log">
      <h2><span className="muted">##</span> Tuple header</h2>
      <p className="summary">The first 23 bytes of every tuple, before the columns. Postgres reads them to decide which queries can see the row, and where its columns start.</p>
      <ol className="hfields">
              {rows.filter((f) => f.at < HEADER).map((f) => {
          const n = f.bytes.length;
          return (
            <li key={f.at} className={`conv hfield${hot?.[0] === f.at && hot[1] === f.at + n ? " on" : ""}`} {...hover(span(f))}>
              <div className="conv-head"><span className={`swatch ${tone_(f)}`} /><b>{f.name}</b><span className="type">{n} byte{n > 1 ? "s" : ""}</span><span className="at">byte {f.at}{n > 1 ? `–${f.at + n - 1}` : ""}</span></div>
              <p className="hf-eq"><b>{f.value}</b> = <span className={`eq-val ${tone_(f)}`}>{f.hex ?? `0x${f.bytes.toReversed().map(hex).join("")}`}</span></p>
              <p><span className="tag">What</span>{f.note}</p>
              <p><span className="tag">Why</span>{f.why}</p>
            </li>
          );
        })}
      </ol>
    </section>
    </>
  );
}

/** The heap page playground: insert rows, click a tuple to see its bytes (and delete it), vacuum. Shows the steps of the last operation. */
export function HeapPage() {
  const [page, setPage] = useState(() => fill(3));
  const [op, setOp] = useState<{ name: string; title: string; steps: Step[] } | null>(null);
  const [sel, setSel] = useState<number | null>(2); // the line pointer whose tuple's bytes show
  const next = useRef({ id: 4, xid: XID + 3 }); // like a sequence and the transaction counter: never reused
  const name = useRef<HTMLInputElement>(null), bal = useRef<HTMLInputElement>(null);
  const run = (kind: string, title: string, steps: Step[], pick: number | null = sel) => {
    const p = last(steps).page;
    setOp({ name: kind, title, steps }); setPage(p);
    setSel(pick !== null && p.lps[pick]?.flag === "normal" ? pick : null);
  };
  const reset = () => { setPage(fill(3)); setOp(null); setSel(2); next.current = { id: 4, xid: XID + 3 }; };
  const t = sel !== null ? tupleOf(page, page.lps[sel]) : undefined;
  return (
    <div className="algo-page heap-page">
      <h1><span className="muted">#</span> Heap page</h1>
      <p className="summary">
        Postgres keeps the rows of a table in 8 KB heap pages. Line pointers grow from the start, tuples grow back from the end, and the free space is between them.
        This page has {PAGE} bytes, so you can see each byte. The table is <code>accounts (id int4, name text, balance int8)</code>.
      </p>
      <form
        className="heap-controls"
        onSubmit={(e) => {
          e.preventDefault();
          const n = name.current!.value.trim() || NAMES[Math.floor(Math.random() * NAMES.length)];
          const b = bal.current!.value.trim() === "" ? Math.floor(Math.random() * 100000) - 1000 : Math.trunc(Number(bal.current!.value));
          if (!Number.isSafeInteger(b)) return bal.current!.focus();
          name.current!.value = bal.current!.value = "";
          const { id, xid } = next.current, row = { id, name: n, balance: b };
          const steps = insert(page, row, xid);
          const p = last(steps).page;
          if (p !== page) next.current = { id: id + 1, xid: xid + 1 };
          run("Insert", `Insert (${id}, '${n}', ${b})`, steps, p !== page ? p.lps.findIndex((l) => tupleOf(p, l)?.row === row) : sel);
        }}
      >
        <input ref={name} maxLength={12} placeholder="name (blank = random)" aria-label="name" />
        <input ref={bal} inputMode="numeric" placeholder="balance (blank = random)" aria-label="balance" />
        <button className="start">Insert</button>
        <button type="button" onClick={() => run("Vacuum", "Vacuum", vacuum(page))}>Vacuum</button>
        <button type="button" onClick={reset}>Reset</button>
      </form>
      <div className="figure">
        <HeapView page={page} at={sel !== null ? [sel] : []} onPick={setSel} />
      </div>
      <p className="muted small">Click a tuple to see its bytes. Lower {lower(page)}, upper {page.upper}, {free(page)} bytes free.</p>
      {t && sel !== null && (
        <section className="heap-log">
          <div className="bytes-head">
            <h2><span className="muted">##</span> Tuple (0, {sel + 1}): ({t.row.id}, '{t.row.name}', {t.row.balance})</h2>
            {!t.xmax && <button onClick={() => { const xid = next.current.xid++; run("Delete", `Delete (${t.row.id}, '${t.row.name}', ${t.row.balance})`, del(page, sel, xid)); }}>Delete</button>}
          </div>
          <TupleBytes t={t} item={sel + 1} />
        </section>
      )}
      {op && (
        <section className="heap-log">
          <h2><span className="muted">##</span> {op.title}</h2>
          <ol className="steps">
            {op.steps.map((s, i) => <li key={i} className="step"><span className="num">{i + 1}.</span><div className="body"><p>{s.label}</p></div></li>)}
          </ol>
          <a className="link-btn" href={`#algorithms/${ALGO[op.name]}`}>Read the {op.name.toLowerCase()} algorithm</a>
        </section>
      )}
    </div>
  );
}

/** Steps through frames by hand (like the tree figures), with each frame's label as the caption. */
export function HeapPlayer({ frames, onMark }: { frames: Step[]; onMark: (step?: number) => void }) {
  const [i, setI] = useState(0);
  const go = (d: number) => setI((x) => (x + d + frames.length) % frames.length);
  useEffect(() => onMark(frames[i].mark), [i]);
  return (
    <div className="player">
      <div className="stage"><HeapView page={frames[i].page} at={frames[i].at} /></div>
      <p className="caption">{frames[i].label}</p>
      <div className="player-bar">
        <button className="small-btn" onClick={() => go(-1)}>Prev</button>
        <button className="small-btn" onClick={() => go(1)}>Next</button>
        <span className="muted small">{i + 1} / {frames.length}</span>
      </div>
    </div>
  );
}

// per algorithm: the step range of each section, and the scenarios. A section shows each scenario's frames in its range
// (after the page as it was before), and skips scenarios that never reach it.
const abc = () => fill(3);
const SCENES: Record<string, { ranges: [number, number][]; cases: [string, () => Step[]][] }> = {
  "heap-insert": {
    ranges: [[1, 5], [6, 8]],
    cases: [
      ["New line pointer", () => insert(abc(), ex(3), XID + 3)],
      ["Reuse a line pointer", () => insert(last(vacuum(delAll(abc(), 1))).page, ex(3), XID + 200)],
      ["Page full", () => insert(fill(5), ex(5), XID + 5)],
    ],
  },
  "heap-delete": { ranges: [[1, 2], [3, 4]], cases: [["", () => del(abc(), 1, XID + 100)]] },
  "heap-vacuum": { ranges: [[1, 2], [3, 5], [6, 8]], cases: [["", () => vacuum(delAll(fill(4), 1, 3))]] },
};
export const HEAP_CASES = Object.fromEntries(Object.entries(SCENES).map(([slug, { ranges, cases }]) => [
  slug,
  ranges.map(([a, z]) => cases.flatMap(([name, run]) => {
    const steps = run(), k = steps.findIndex((s) => s.mark! >= a);
    if (k < 0 || steps[k].mark! > z) return [];
    const frames = steps.filter((s) => s.mark! >= a && s.mark! <= z);
    return [{ name, frames: k ? [{ page: steps[k - 1].page, label: "The page before this part." }, ...frames] : frames }];
  })),
]));
