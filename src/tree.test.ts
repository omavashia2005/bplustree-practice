import { expect, test } from "bun:test";
import { type Cfg, type Node, type Op, check, empty, keysOf, manual, solutions, validate } from "./tree";

const ins = Array.from({ length: 30 }, (_, i) => ((i * 17) % 31) + 1);
const del = [...ins].sort((a, b) => ((a * 13) % 37) - ((b * 13) % 37));

for (const kind of ["btree", "bplus"] as const)
  for (const m of [3, 4, 5, 6, 7])
    test(`${kind} m=${m}: every reference result is valid and checks as correct`, () => {
      const cfg: Cfg = { kind, m };
      let t: Node = empty();
      const ops: Op[] = [...ins.map((key) => ({ type: "insert" as const, key })), ...del.map((key) => ({ type: "delete" as const, key }))];
      for (const op of ops) {
        const sols = solutions(t, op, cfg);
        const keys = keysOf(t, kind);
        if (op.type === "insert") keys.push(op.key); else keys.splice(keys.indexOf(op.key), 1);
        keys.sort((a, b) => a - b);
        for (const s of sols) {
          expect(validate(s.tree, cfg, keys)).toEqual([]);
          expect(check(t, s.tree, op, cfg).status).toBe("correct");
        }
        t = sols[sols.length - 1].tree; // walk the non-default variants too
      }
      expect(t).toEqual(empty());
    });

test("manual split reproduces B+ leaf split, overflow is rejected", () => {
  const cfg: Cfg = { kind: "bplus", m: 3 };
  const base: Node = { keys: [1, 2], children: [] };
  const over = manual.addKey(structuredClone(base), [], 3);
  expect(check(base, over, { type: "insert", key: 3 }, cfg).status).toBe("invalid");
  const split = manual.split(structuredClone(over), [], 1, "bplus");
  expect(split).toEqual({ keys: [2], children: [{ keys: [1], children: [] }, { keys: [2, 3], children: [] }] });
  expect(check(base, split, { type: "insert", key: 3 }, cfg).status).toBe("correct");
});
