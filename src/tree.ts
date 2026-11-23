export type Node = { keys: number[]; children: Node[] };
export type Kind = "btree" | "bplus";
export type Cfg = { kind: Kind; m: number }; // m = max degree (max children); max keys = m - 1
export type Op = { type: "insert" | "delete"; key: number };
export type Verdict = { status: "invalid" | "differs" | "correct" | "valid"; errors: string[]; how?: string };

export const empty = (): Node => ({ keys: [], children: [] });
export const clone = (n: Node): Node => structuredClone(n);
// ponytail: one min-occupancy rule for every non-root node (internal and leaf, B and B+)
export const minKeys = (m: number) => Math.ceil(m / 2) - 1;
export const nodeAt = (r: Node, path: number[]) => path.reduce((n, i) => n.children[i], r);

const isLeaf = (n: Node) => n.children.length === 0;
const plusLeaf = (n: Node, kind: Kind) => kind === "bplus" && isLeaf(n);
const countBelow = (keys: number[], v: number, inclusive: boolean) =>
  keys.filter((k) => (inclusive ? k <= v : k < v)).length;
// B+: equal keys live in the right subtree
const childFor = (n: Node, v: number, kind: Kind) => countBelow(n.keys, v, kind === "bplus");
const pl = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
// multiset a \ b
const diff = (a: number[], b: number[]) => {
  const rest = [...b];
  return a.filter((x) => {
    const j = rest.indexOf(x);
    if (j < 0) return true;
    rest.splice(j, 1);
    return false;
  });
};

export function keysOf(n: Node, kind: Kind): number[] {
  const out: number[] = [];
  const walk = (x: Node) => {
    if (kind === "btree" || isLeaf(x)) out.push(...x.keys);
    x.children.forEach(walk);
  };
  walk(n);
  return out.sort((a, b) => a - b);
}

// ---- structural primitives (shared by the manual tools and the reference algorithm) ----

/** Split node at `path` around key index k. B+ leaf: key k starts the right node and is copied up; otherwise it moves up. */
export function splitAt(root: Node, path: number[], k: number, kind: Kind): Node {
  const n = nodeAt(root, path);
  const up = n.keys[k];
  const left: Node = { keys: n.keys.slice(0, k), children: n.children.slice(0, k + 1) };
  const right: Node = plusLeaf(n, kind)
    ? { keys: n.keys.slice(k), children: [] }
    : { keys: n.keys.slice(k + 1), children: n.children.slice(k + 1) };
  if (!path.length) return { keys: [up], children: [left, right] };
  const p = nodeAt(root, path.slice(0, -1));
  const i = path[path.length - 1];
  p.keys.splice(i, 0, up);
  p.children.splice(i, 1, left, right);
  return root;
}

/** Child i takes a key from its left sibling (rotation through parent; B+ leaf: separator becomes new first key). */
export function borrowLeft(p: Node, i: number, kind: Kind) {
  const n = p.children[i], L = p.children[i - 1];
  if (plusLeaf(n, kind)) {
    n.keys.unshift(L.keys.pop()!);
    p.keys[i - 1] = n.keys[0];
  } else {
    n.keys.unshift(p.keys[i - 1]);
    p.keys[i - 1] = L.keys.pop()!;
    if (!isLeaf(L)) n.children.unshift(L.children.pop()!);
  }
}

/** Child i takes a key from its right sibling. */
export function borrowRight(p: Node, i: number, kind: Kind) {
  const n = p.children[i], R = p.children[i + 1];
  if (plusLeaf(n, kind)) {
    n.keys.push(R.keys.shift()!);
    p.keys[i] = R.keys[0];
  } else {
    n.keys.push(p.keys[i]);
    p.keys[i] = R.keys.shift()!;
    if (!isLeaf(R)) n.children.push(R.children.shift()!);
  }
}

/** Merge children i and i+1. Separator is pulled down, except for B+ leaves where it is dropped. */
export function mergeWithNext(p: Node, i: number, kind: Kind) {
  const a = p.children[i], b = p.children[i + 1];
  const [sep] = p.keys.splice(i, 1);
  a.keys.push(...(plusLeaf(a, kind) ? [] : [sep]), ...b.keys);
  a.children.push(...b.children);
  p.children.splice(i + 1, 1);
}

export const collapseRoot = (r: Node) => {
  while (!r.keys.length && r.children.length === 1) r = r.children[0];
  return r;
};

// ---- manual tools: each does exactly one local step, never cascades ----

const sibling = (r: Node, path: number[], dir: -1 | 1) => {
  if (!path.length) throw new Error("The root has no siblings");
  const p = nodeAt(r, path.slice(0, -1));
  const i = path[path.length - 1];
  const side = dir < 0 ? "left" : "right";
  if (!p.children[i + dir]) throw new Error(`This node has no ${side} sibling`);
  if (p.keys[dir < 0 ? i - 1 : i] === undefined) throw new Error(`The parent has no separator key on the ${side}`);
  return { p, i, s: p.children[i + dir], side };
};

export const manual = {
  addKey(r: Node, path: number[], v: number) {
    const n = nodeAt(r, path);
    if (n.keys.includes(v)) throw new Error(`${v} is already in this node`);
    n.keys.splice(countBelow(n.keys, v, false), 0, v);
    return r;
  },
  deleteKey(r: Node, path: number[], k: number) {
    nodeAt(r, path).keys.splice(k, 1);
    return r;
  },
  replaceKey(r: Node, path: number[], k: number, v: number) {
    nodeAt(r, path).keys[k] = v;
    return r;
  },
  split: splitAt,
  merge(r: Node, path: number[], dir: -1 | 1, kind: Kind) {
    const { p, i } = sibling(r, path, dir);
    mergeWithNext(p, dir < 0 ? i - 1 : i, kind);
    return r;
  },
  borrow(r: Node, path: number[], dir: -1 | 1, kind: Kind) {
    const { p, i, s, side } = sibling(r, path, dir);
    if (!s.keys.length) throw new Error(`The ${side} sibling has no keys to lend`);
    if (dir > 0 && plusLeaf(p.children[i], kind) && s.keys.length < 2)
      throw new Error("That would empty the right sibling (no key left to copy up)");
    (dir < 0 ? borrowLeft : borrowRight)(p, i, kind);
    return r;
  },
  collapse(r: Node) {
    if (r.keys.length || r.children.length !== 1) throw new Error("Only an empty root with exactly one child can be collapsed");
    return r.children[0];
  },
};

// ---- reference algorithms (textbook bottom-up), parameterised by the common variant choices ----

function refInsert(root: Node, v: number, { kind, m }: Cfg, leftHeavy: boolean): Node {
  let r = clone(root);
  const path: number[] = [];
  let n = r;
  while (!isLeaf(n)) {
    const i = childFor(n, v, kind);
    path.push(i);
    n = n.children[i];
  }
  n.keys.splice(countBelow(n.keys, v, false), 0, v);
  for (;;) {
    const cur = nodeAt(r, path);
    if (cur.keys.length < m) break;
    const len = cur.keys.length;
    // left node gets k keys; leftHeavy decides who gets the extra key on uneven splits
    const k = plusLeaf(cur, kind)
      ? leftHeavy ? Math.ceil(len / 2) : Math.floor(len / 2)
      : leftHeavy ? Math.ceil((len - 1) / 2) : Math.floor((len - 1) / 2);
    r = splitAt(r, path, k, kind);
    if (!path.length) break;
    path.pop();
  }
  return r;
}

type DelVariant = { succ: boolean; br: boolean; mr: boolean; fs: boolean };

function refDelete(root: Node, v: number, { kind, m }: Cfg, o: DelVariant): Node {
  let r = clone(root);
  const min = minKeys(m);
  const path: number[] = [];
  let n = r;
  for (;;) {
    const i = n.keys.indexOf(v);
    if (isLeaf(n)) {
      if (i >= 0) n.keys.splice(i, 1);
      break;
    }
    if (kind === "btree" && i >= 0) {
      // internal key: swap in predecessor/successor from a leaf, then fix that leaf
      path.push(o.succ ? i + 1 : i);
      let c = n.children[path[path.length - 1]];
      while (!isLeaf(c)) {
        const j = o.succ ? 0 : c.children.length - 1;
        path.push(j);
        c = c.children[j];
      }
      n.keys[i] = o.succ ? c.keys.shift()! : c.keys.pop()!;
      break;
    }
    const j = childFor(n, v, kind);
    path.push(j);
    n = n.children[j];
  }

  while (path.length) {
    const i = path.pop()!;
    const p = nodeAt(r, path);
    if (p.children[i].keys.length >= min) break;
    const L = p.children[i - 1], R = p.children[i + 1];
    const canL = !!L && L.keys.length > min, canR = !!R && R.keys.length > min;
    if (canL && (!o.br || !canR)) { borrowLeft(p, i, kind); break; }
    if (canR) { borrowRight(p, i, kind); break; }
    mergeWithNext(p, (o.mr && R) || !L ? i : i - 1, kind);
  }
  r = collapseRoot(r);

  if (kind === "bplus" && o.fs) {
    const minOf = (x: Node): number => (isLeaf(x) ? x.keys[0] : minOf(x.children[0]));
    const walk = (x: Node) => {
      x.keys.forEach((k, j) => { if (k === v && x.children[j + 1]) x.keys[j] = minOf(x.children[j + 1]); });
      x.children.forEach(walk);
    };
    walk(r);
  }
  return r;
}

/** Every distinct result the standard algorithm can produce for this op, across common textbook variants. */
export function solutions(base: Node, op: Op, cfg: Cfg): { tree: Node; how: string }[] {
  const out = new Map<string, { tree: Node; how: string }>();
  const add = (tree: Node, how: string) => {
    const s = JSON.stringify(tree);
    if (!out.has(s)) out.set(s, { tree, how });
  };
  const B = [false, true];
  if (op.type === "insert") {
    for (const lh of B) add(refInsert(base, op.key, cfg, lh), `uneven split: extra key stays in the ${lh ? "left" : "right"} node`);
  } else {
    for (const succ of cfg.kind === "btree" ? B : [false])
      for (const br of B)
        for (const mr of B)
          for (const fs of cfg.kind === "bplus" ? B : [false])
            add(
              refDelete(base, op.key, cfg, { succ, br, mr, fs }),
              [
                cfg.kind === "btree" && `replace with ${succ ? "successor" : "predecessor"}`,
                `borrow from ${br ? "right" : "left"} sibling first`,
                `merge with ${mr ? "right" : "left"} sibling first`,
                cfg.kind === "bplus" && (fs ? "update separator copies of the deleted key" : "leave stale separators"),
              ].filter(Boolean).join(" · "),
            );
  }
  return [...out.values()];
}

// ---- verification ----

export function validate(root: Node, { kind, m }: Cfg, expected: number[]): string[] {
  const errs: string[] = [], found: number[] = [], depths = new Set<number>();
  const min = minKeys(m);
  const walk = (n: Node, d: number, lo: number | undefined, hi: number | undefined, isRoot: boolean) => {
    const at = n.keys.length ? `Node [${n.keys.join(", ")}]` : "An empty node";
    const leaf = isLeaf(n);
    if (n.keys.some((k, i) => i > 0 && k <= n.keys[i - 1])) errs.push(`${at}: keys are not in strictly increasing order`);
    if (n.keys.length > m - 1) errs.push(`${at}: overflow, ${pl(n.keys.length, "key")} but max is ${m - 1}`);
    if (!isRoot && n.keys.length < min) errs.push(`${at}: underflow, ${pl(n.keys.length, "key")} but min is ${min}`);
    if (isRoot && !leaf && !n.keys.length) errs.push("Root has no keys but still has children (collapse it)");
    if (!leaf && n.children.length !== n.keys.length + 1)
      errs.push(`${at}: has ${n.children.length} child pointers, needs ${n.keys.length + 1}`);
    const bad = n.keys.filter((k) => (lo !== undefined && (kind === "bplus" ? k < lo : k <= lo)) || (hi !== undefined && k >= hi));
    if (bad.length)
      errs.push(`${at}: ${bad.join(", ")} must lie in ${kind === "bplus" ? "[" : "("}${lo ?? "−∞"}, ${hi ?? "∞"}) given its ancestors`);
    if (leaf) depths.add(d);
    if (kind === "btree" || leaf) found.push(...n.keys);
    n.children.forEach((c, i) => walk(c, d + 1, i > 0 ? (n.keys[i - 1] ?? lo) : lo, n.keys[i] ?? hi, false));
  };
  walk(root, 0, undefined, undefined, true);
  if (depths.size > 1) errs.push("Leaves are not all on the same level");
  const missing = diff(expected, found), extra = diff(found, expected);
  if (missing.length) errs.push(`Missing ${kind === "bplus" ? "leaf " : ""}keys: ${missing.join(", ")}`);
  if (extra.length) errs.push(`Unexpected or duplicate ${kind === "bplus" ? "leaf " : ""}keys: ${extra.join(", ")}`);
  return errs;
}

const same = (a: Node, b: Node): boolean =>
  a.keys.length === b.keys.length && a.keys.every((k, i) => k === b.keys[i]) &&
  a.children.length === b.children.length && a.children.every((c, i) => same(c, b.children[i]));

/** Verify `user` as the result of applying `op` to `base`. Without an op, only validates the tree. */
export function check(base: Node, user: Node, op: Op | undefined, cfg: Cfg): Verdict {
  const expected = keysOf(base, cfg.kind);
  if (op?.type === "insert") expected.push(op.key);
  if (op?.type === "delete") expected.splice(expected.indexOf(op.key), 1);
  const errors = validate(user, cfg, expected.sort((a, b) => a - b));
  if (errors.length) return { status: "invalid", errors };
  if (!op) return { status: "valid", errors };
  const sols = solutions(base, op, cfg);
  const hit = sols.find((s) => same(s.tree, user));
  if (!hit) return { status: "differs", errors };
  return { status: "correct", errors, how: sols.length > 1 ? hit.how : undefined };
}
