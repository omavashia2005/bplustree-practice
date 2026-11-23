import { expect, test } from "bun:test";
import { type Page, type Row, PAGE, align, del, empty, fields, free, insert, last, lower, tupleOf, vacuum } from "./heap";

/** Tuples sit between upper and the end without overlap, and each normal line pointer points at one. */
function valid(p: Page) {
  expect(lower(p)).toBeLessThanOrEqual(p.upper);
  const ts = p.tuples.toSorted((a, b) => a.off - b.off);
  ts.forEach((t, i) => {
    expect(t.off).toBeGreaterThanOrEqual(p.upper);
    expect(t.off + align(t.len)).toBeLessThanOrEqual(ts[i + 1]?.off ?? PAGE);
  });
  for (const l of p.lps) if (l.flag === "normal") expect(tupleOf(p, l)).toBeDefined();
}

test("columns become bytes at their alignment", () => {
  const bytes = (row: Row) => fields({ row, xmin: 740, xmax: 0 }, 1).flatMap((f) => f.bytes);
  const b = bytes({ id: 1, name: "ann", balance: 250 });
  expect(b.length).toBe(40);
  expect(b.slice(0, 4)).toEqual([0xe4, 0x02, 0, 0]); // xmin 740
  expect(b.slice(24, 28)).toEqual([1, 0, 0, 0]); // id
  expect(b.slice(28, 32)).toEqual([9, 0x61, 0x6e, 0x6e]); // (3 + 1) × 2 + 1, "ann"
  expect(b.slice(32)).toEqual([250, 0, 0, 0, 0, 0, 0, 0]); // already at 32: no padding
  const c = bytes({ id: 2, name: "cara", balance: -1 });
  expect(c.length).toBe(48); // name ends at 33: 7 bytes of padding before the int8
  expect(c.slice(33, 40)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  expect(c.slice(40)).toEqual(Array(8).fill(0xff));
});

test("insert until full, delete, vacuum, reuse", () => {
  let p = empty(), xid = 740, n = 0;
  for (const name of ["ann", "bob", "eli", "fay", "gus", "jo", "kai"]) {
    const s = insert(p, { id: ++n, name, balance: n * 100 }, xid++);
    if (last(s).mark !== 8) { expect(last(s).page).toBe(p); break; } // full: unchanged
    p = last(s).page;
    valid(p);
  }
  expect(p.lps.length).toBe(5); // 5 × (40-byte tuple + 4-byte pointer) = 220 of the 232 bytes after the header
  const before = free(p);

  p = last(del(p, 1, xid++)).page;
  p = last(del(p, 4, xid++)).page; // the last line pointer: vacuum cuts it off
  expect(free(p)).toBe(before); // deleting frees nothing
  expect(tupleOf(p, p.lps[1])!.xmax).toBe(xid - 2);
  const s = vacuum(p);
  for (const x of s) valid(x.page);
  p = last(s).page;
  expect(p.lps.map((l) => l.flag)).toEqual(["normal", "unused", "normal", "normal"]);
  expect(free(p)).toBe(before + 40 + 40 + 4);

  const r = insert(p, { id: 9, name: "zed", balance: 0 }, xid++);
  expect(r.map((x) => x.mark)).toEqual([1, 2, 3, 5, 6, 8]); // reuses line pointer 2
  p = last(r).page;
  valid(p);
  expect(tupleOf(p, p.lps[1])?.row.name).toBe("zed");
});
