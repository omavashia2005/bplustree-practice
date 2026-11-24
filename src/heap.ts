// A Postgres heap page. Real pages are 8192 bytes; this one is 256 so each byte is visible. The layout and rules are the same:
// header, then line pointers growing forward, free space, then tuples growing back from the end.
export const PAGE = 256, HEADER = 24, LP = 4;

// the example table: CREATE TABLE accounts (id int4, name text, balance int8)
export type Row = { id: number; name: string; balance: number };
export type Lp = { flag: "normal" | "dead" | "unused"; off: number; len: number };
// len: as stored in the line pointer (not rounded up); the tuple takes align(len) bytes. xmin/xmax: transaction IDs (xmax 0 = not deleted)
export type Tuple = { off: number; len: number; row: Row; xmin: number; xmax: number };
export type Page = { lps: Lp[]; tuples: Tuple[]; upper: number };
// mark: the step it shows, as numbered on the algorithm's page. at: the line pointers (indexes) it is about
export type Step = { page: Page; label: string; mark?: number; at?: number[] };

export const align = (n: number) => Math.ceil(n / 8) * 8;
export const lower = (p: Page) => HEADER + LP * p.lps.length;
export const free = (p: Page) => p.upper - lower(p);
export const empty = (): Page => ({ lps: [], tuples: [], upper: PAGE });
export const tupleOf = (p: Page, l: Lp) => (l.flag === "normal" ? p.tuples.find((t) => t.off === l.off) : undefined);
export const last = <T,>(xs: T[]) => xs[xs.length - 1];
/** n as `size` bytes, least significant first (x86 and ARM are little-endian). Negative numbers wrap (two's complement). */
const le = (n: number, size: number) => Array.from({ length: size }, (_, i) => Number((BigInt.asUintN(size * 8, BigInt(n)) >> BigInt(8 * i)) & 0xffn));

// a run of bytes in a tuple: a header field, a column, or padding
// value: what the bytes mean, as you would write it; hex: how to show the bytes (default: 0x and the bytes, most significant first).
// note: what the field is; why: why the tuple has it
export type Field = { name: string; type?: string; value?: number | string; hex?: string; bytes: number[]; note: string; why?: string; pad?: boolean };

/**
 * The tuple's bytes as heap_form_tuple lays them out: the 23-byte header (padded to 24, no null bitmap: no column is null),
 * then each column at the next multiple of its alignment. item: its line pointer's number, for t_ctid.
 * ponytail: no hint bits in t_infomask, and t_cid is always 0
 */
export function fields(t: Pick<Tuple, "row" | "xmin" | "xmax">, item: number): Field[] {
  const { id, name, balance } = t.row, text = [...new TextEncoder().encode(name)];
  const out: Field[] = [
    {
      name: "t_xmin", bytes: le(t.xmin, 4), value: t.xmin,
      note: `The ID of the transaction that inserted this row version: ${t.xmin}.`,
      why: "MVCC. A query sees this row only if transaction " + t.xmin + " committed before the query took its snapshot.",
    },
    {
      name: "t_xmax", bytes: le(t.xmax, 4), value: t.xmax,
      note: t.xmax ? `The ID of the transaction that deleted this row version: ${t.xmax}.` : "The ID of the transaction that deletes or updates this row version. 0: no transaction did.",
      why: "A DELETE only writes this field. Queries that started before it still see the row. VACUUM removes the row when no query can see it.",
    },
    {
      name: "t_cid", bytes: le(0, 4), value: 0,
      note: "The number of the command (statement) inside the transaction that inserted or deleted the row.",
      why: "A statement must not see rows that its own transaction writes after it starts, for example INSERT INTO t SELECT … FROM t.",
    },
    {
      name: "t_ctid", bytes: [0, 0, 0, 0, ...le(item, 2)], value: `(0, ${item})`, hex: `block 0x00000000, item 0x${le(item, 2).toReversed().map((b) => b.toString(16).padStart(2, "0")).join("")}`,
      note: `The address of this row version: block (page) 0, line pointer ${item}. 4 bytes of block number, then 2 of item number.`,
      why: "An UPDATE writes a new version and points this field at it. Postgres follows the chain to find the newest version.",
    },
    {
      name: "t_infomask2", bytes: le(3, 2), value: "3 columns",
      note: "The number of columns in this tuple (the low 11 bits). The high bits are flags for HOT updates.",
      why: "ALTER TABLE ADD COLUMN does not rewrite old rows. An old tuple has fewer columns, and Postgres reads the missing ones as NULL or the default.",
    },
    {
      name: "t_infomask", bytes: le(0x0002 | (t.xmax ? 0 : 0x0800), 2), value: t.xmax ? "HASVARWIDTH" : "HASVARWIDTH | XMAX_INVALID",
      note: `Flags. 0x0002: a column has a variable width (name).${t.xmax ? "" : " 0x0800: xmax is not valid, so no transaction deleted the row."}`,
      why: "Readers check flags instead of doing the work: no null bitmap to read, no commit log lookup for xmax. Readers also add hint bits here later.",
    },
    {
      name: "t_hoff", bytes: [24], value: 24,
      note: "The offset of the column data from the start of the tuple.",
      why: "The header size can change: a row with a NULL gets a null bitmap (1 bit per column) after the 23 bytes.",
    },
    {
      name: "padding", pad: true, bytes: [0], value: "unused",
      note: "A zero byte.",
      why: "The column data must start at a multiple of 8, and 23 is not. In a row with a NULL, the null bitmap uses this byte.",
    },
  ];
  let at = HEADER;
  const col = (name: string, type: string, value: number | string, align: number, bytes: number[], note: string) => {
    const pad = (align - (at % align)) % align;
    if (pad) out.push({ name: "padding", pad: true, bytes: Array(pad).fill(0), note: `${name} (${type}) must start at a multiple of ${align}. Byte ${at} is not.` });
    out.push({ name, type, value, bytes, note });
    at += pad + bytes.length;
  };
  col("id", "int4", id, 4, le(id, 4), `${id} in 4 bytes, least significant byte first.`);
  // a text under 127 bytes gets the 1-byte varlena header: (length with the header) × 2 + 1. It needs no alignment.
  col("name", "text", name, 1, [((text.length + 1) << 1) | 1, ...text], `1 length byte: (${text.length} + 1) × 2 + 1 = ${((text.length + 1) << 1) | 1}. Then '${name}' in UTF-8.`);
  col("balance", "int8", balance, 8, le(balance, 8), `${balance} in 8 bytes, least significant byte first.`);
  return out;
}
const sizeOf = (row: Row) => fields({ row, xmin: 0, xmax: 0 }, 1).reduce((s, f) => s + f.bytes.length, 0);
const show = (r: Row) => `(${r.id}, '${r.name}', ${r.balance})`;

const nums = (is: number[]) => `line pointer${is.length > 1 ? "s" : ""} ${is.map((i) => i + 1).join(", ")}`;

/** PageAddItem: reuse the first unused line pointer (or add one), write the tuple just below upper. */
export function insert(p: Page, row: Row, xid: number): Step[] {
  const len = sizeOf(row), size = align(len);
  const reuse = p.lps.findIndex((l) => l.flag === "unused");
  const i = reuse < 0 ? p.lps.length : reuse, need = size + (reuse < 0 ? LP : 0);
  const steps: Step[] = [
    { page: p, mark: 1, label: `The tuple ${show(row)} is ${len} bytes: 24 of header, ${len - HEADER} of columns and padding.` },
    { page: p, mark: 2, label: `Round ${len} up to a multiple of 8: ${size}.` },
    reuse < 0
      ? { page: p, mark: 4, label: `No line pointer is unused. With 4 bytes for a new one, you need ${need} bytes.` }
      : { page: p, mark: 3, at: [i], label: `Line pointer ${i + 1} is unused. Use it. You need ${need} bytes.` },
  ];
  if (free(p) < need) return [...steps, { page: p, mark: 5, label: `The free space is ${free(p)} bytes. The page is full.` }];
  steps.push({ page: p, mark: 5, label: `The free space is ${free(p)} bytes. The tuple fits.` });
  const upper = p.upper - size;
  let q: Page = { ...p, upper, tuples: [...p.tuples, { off: upper, len, row, xmin: xid, xmax: 0 }] };
  steps.push({ page: q, mark: 6, label: `Move upper from ${p.upper} to ${upper}. Write ${show(row)} there.` });
  if (reuse < 0) {
    q = { ...q, lps: [...q.lps, { flag: "unused", off: 0, len: 0 }] };
    steps.push({ page: q, mark: 7, at: [i], label: `Add line pointer ${i + 1}. Move lower from ${lower(p)} to ${lower(q)}.` });
  }
  q = { ...q, lps: q.lps.map((l, j) => (j === i ? { flag: "normal", off: upper, len } : l)) };
  steps.push({ page: q, mark: 8, at: [i], label: `Set line pointer ${i + 1}: offset ${upper}, length ${len}, normal.` });
  return steps;
}

/** heap_delete: set xmax. The tuple and its line pointer stay until VACUUM. i: the line pointer's index. */
export function del(p: Page, i: number, xid: number): Step[] {
  const t = p.lps[i] && tupleOf(p, p.lps[i]);
  if (!t || t.xmax) return [{ page: p, mark: 2, at: [i], label: `Line pointer ${i + 1} has no live tuple.` }];
  const q = { ...p, tuples: p.tuples.map((x) => (x === t ? { ...x, xmax: xid } : x)) };
  return [
    { page: p, mark: 1, at: [i], label: `The tuple ID is (0, ${i + 1}): page 0, line pointer ${i + 1}.` },
    { page: p, mark: 2, at: [i], label: `Line pointer ${i + 1} has offset ${t.off}. The tuple ${show(t.row)} starts there.` },
    { page: q, mark: 3, at: [i], label: `Write ${xid}, the ID of this transaction, into xmax of ${show(t.row)}.` },
    { page: q, mark: 4, at: [i], label: `The tuple stays on the page. It still uses ${align(t.len)} bytes.` },
  ];
}

/**
 * VACUUM on one page: prune (dead tuples go, their line pointers become dead), defragment (PageRepairFragmentation),
 * then, after the index entries are gone, dead line pointers become unused and the unused ones at the end are cut off.
 * ponytail: every deleted tuple counts as dead (no transaction is still running); real VACUUM checks xmax against the oldest running one.
 */
export function vacuum(p: Page): Step[] {
  const dead = p.lps.flatMap((l, i) => (tupleOf(p, l)?.xmax ? [i] : []));
  if (!dead.length) return [{ page: p, mark: 1, label: "No tuple is deleted. There is nothing to do." }];
  const gone = new Set(dead.map((i) => p.lps[i].off));
  const bytes = p.tuples.filter((t) => gone.has(t.off)).reduce((s, t) => s + align(t.len), 0);
  let q: Page = { ...p, tuples: p.tuples.filter((t) => !gone.has(t.off)), lps: p.lps.map((l, i) => (dead.includes(i) ? { flag: "dead", off: 0, len: 0 } : l)) };
  const steps: Step[] = [
    { page: p, mark: 1, at: dead, label: `The deleted tuples of ${nums(dead)}: no transaction can see them.` },
    { page: q, mark: 2, at: dead, label: `Remove them. Mark ${nums(dead)} dead. ${bytes} bytes are now gaps.` },
  ];
  // pack from the end, highest offset first, so the tuples keep their order
  let end = PAGE;
  const to = new Map(q.tuples.toSorted((a, b) => b.off - a.off).map((t) => [t.off, (end -= align(t.len))]));
  q = { ...q, tuples: q.tuples.map((t) => ({ ...t, off: to.get(t.off)! })), lps: q.lps.map((l) => (l.flag === "normal" ? { ...l, off: to.get(l.off)! } : l)) };
  steps.push({ page: q, mark: 3, label: "Move the remaining tuples to the end of the page, with no gaps between them." });
  steps.push({ page: q, mark: 4, label: "The line pointers get the new offsets. Their item numbers stay the same." });
  q = { ...q, upper: end };
  steps.push({ page: q, mark: 5, label: `Move upper from ${p.upper} to ${end}. The free space is now ${free(q)} bytes.` });
  steps.push({ page: q, mark: 6, at: dead, label: `Remove the index entries that point to ${nums(dead)}.` });
  q = { ...q, lps: q.lps.map((l) => (l.flag === "dead" ? { ...l, flag: "unused" } : l)) };
  steps.push({ page: q, mark: 7, at: dead, label: `Mark ${nums(dead)} unused.` });
  let n = q.lps.length;
  while (n && q.lps[n - 1].flag === "unused") n--;
  const cut = { ...q, lps: q.lps.slice(0, n) };
  steps.push(n < q.lps.length
    ? { page: cut, mark: 8, label: `Remove the unused line pointers at the end. Move lower from ${lower(q)} to ${lower(cut)}.` }
    : { page: q, mark: 8, label: `The last line pointer is in use. Lower stays at ${lower(q)}.` });
  return steps;
}
