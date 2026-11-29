import { expect, test } from "bun:test";
import { type Cfg, type Node, type Op, check, empty, follow, isLeaf, keysOf, leaves, manual, node, rebuild, shape, solutions, splitAt, trace, validate } from "./tree";

const ins = Array.from({ length: 30 }, (_, i) => ((i * 17) % 31) + 1);
const del = [...ins].sort((a, b) => ((a * 13) % 37) - ((b * 13) % 37));

for (const kind of ["btree", "bplus"] as const)
  for (const m of [3, 4, 5, 6, 7])
    test(`${kind} m=${m}: every reference result is valid, checks as correct, and every step is on track`, () => {
      const cfg: Cfg = { kind, m };
      let t: Node = empty();
      const ops: Op[] = [...ins.map((key) => ({ type: "insert" as const, key })), ...del.map((key) => ({ type: "delete" as const, key }))];
      for (const op of ops) {
        const vs = trace(t, op, cfg);
        const keys = keysOf(t, kind);
        if (op.type === "insert") keys.push(op.key); else keys.splice(keys.indexOf(op.key), 1);
        keys.sort((a, b) => a - b);
        for (const v of vs) for (const s of v.steps) expect(follow(vs, t, s.tree, op, cfg)).not.toBeNull();
        const sols = solutions(t, op, cfg);
        for (const s of sols) {
          expect(validate(s.tree, cfg, keys)).toEqual([]);
          expect(check(t, s.tree, op, cfg).status).toBe("correct");
        }
        t = sols[sols.length - 1].tree; // walk the non-default variants too
      }
      expect(shape(t)).toBe(shape(empty()));
    });

test("B+ leaf split by hand: wrong slot is off track, pointers must be set by hand", () => {
  const cfg: Cfg = { kind: "bplus", m: 3 };
  const base = node([1, 2]);
  const op: Op = { type: "insert", key: 3 };
  const vs = trace(base, op, cfg);
  expect(follow(vs, base, manual.addKey(structuredClone(base), [], 3, 0), op, cfg)).toBeNull();

  const over = manual.addKey(structuredClone(base), [], 3);
  expect(follow(vs, base, over, op, cfg)?.next).toContain("Split");
  expect(check(base, over, op, cfg).status).toBe("invalid");

  const split = manual.split(structuredClone(over), [], 1, "bplus");
  expect(follow(vs, base, split, op, cfg)?.next).toContain("leaf pointers");
  expect(check(base, split, op, cfg).errors).toEqual(["Leaf [1] must point to the next leaf [2 3]."]);

  const [a, b] = leaves(split);
  manual.link(split, [0], b.id);
  expect(a.next).toBe(b.id);
  expect(check(base, split, op, cfg).status).toBe("correct");
});

test("a valid tree that the algorithm does not make is wrong", () => {
  const cfg: Cfg = { kind: "btree", m: 3 };
  const base = node([2], [node([1]), node([3])]);
  const op: Op = { type: "insert", key: 4 };
  expect(check(base, node([2], [node([1]), node([3, 4])]), op, cfg).status).toBe("correct");
  expect(check(base, node([3], [node([1, 2]), node([4])]), op, cfg).status).toBe("wrong");
});

test("rebuild keeps the keys and makes a valid tree for the new settings", () => {
  for (const kind of ["btree", "bplus"] as const)
    for (const m of [3, 5, 9]) {
      const t = rebuild(ins, { kind, m });
      expect([...keysOf(t, kind)].sort((a, b) => a - b)).toEqual([...ins].sort((a, b) => a - b));
      expect(validate(t, { kind, m }, ins)).toEqual([]);
    }
});

test("free move puts a key in any node and the check flags what breaks", () => {
  const cfg: Cfg = { kind: "btree", m: 3 };
  const t = manual.move(node([20], [node([10]), node([30])]), [0], 0, [1], 1);
  expect(shape(t)).toBe(shape(node([20], [node([]), node([30, 10])])));
  expect(validate(t, cfg, keysOf(t, "btree")).length).toBeGreaterThan(0);
});

test("splitting keys, then pointers, ends where splitAt does", () => {
  const kids = () => [5, 15, 25, 35, 45].map((k) => node([k]));
  const whole = splitAt(node([10, 20, 30, 40], kids()), [], 2, "bplus");
  let r = manual.splitKeys(node([10, 20, 30, 40], kids()), [], 2, "bplus");
  expect(r.children[0].children.length).toBe(5);
  expect(isLeaf(r.children[1])).toBe(false);
  r = manual.movePointers(r, [0], 3);
  expect(shape(r)).toBe(shape(whole));
  expect(r.children[1].inner).toBeUndefined();
});
