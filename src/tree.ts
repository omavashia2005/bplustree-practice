// next: B+ leaf pointer (id of the leaf it points to). inner: an internal node that has no child pointers yet (its keys
// were split off, its pointers not), so it is not a leaf
export type Node = { id: number; keys: number[]; children: Node[]; next?: number; inner?: true };
export type Kind = "btree" | "bplus";
export type Cfg = { kind: Kind; m: number }; // m = max degree (max children); max keys = m - 1
export type Op = { type: "insert" | "delete"; key: number };
export type Verdict = { status: "invalid" | "wrong" | "correct"; errors: string[]; how?: string };
// label null = the same hand edits done in another order: accepted, but not shown in the solution
export type Step = { label: string | null; tree: Node };
export type Variant = { how: string; steps: Step[] };

let ids = 0;
export const node = (keys: number[] = [], children: Node[] = []): Node => ({ id: ++ids, keys, children });
export const empty = () => node();
export const clone = (n: Node): Node => structuredClone(n);
// ponytail: one min-occupancy rule for every non-root node (internal and leaf, B and B+)
export const minKeys = (m: number) => Math.ceil(m / 2) - 1;
export const nodeAt = (r: Node, path: number[]) => path.reduce((n, i) => n.children[i], r);
export const isLeaf = (n: Node) => n.children.length === 0 && !n.inner;
export const leaves = (r: Node): Node[] => (isLeaf(r) ? [r] : r.children.flatMap(leaves));
export const fmt = (n: Node) => `[${n.keys.join(" ")}]`;

const plusLeaf = (n: Node, kind: Kind) => kind === "bplus" && isLeaf(n);
const countBelow = (keys: number[], v: number, inclusive: boolean) =>
  keys.filter((k) => (inclusive ? k <= v : k < v)).length;
// B+: equal keys live in the right subtree
const childFor = (n: Node, v: number, kind: Kind) => countBelow(n.keys, v, kind === "bplus");
const pl = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
export const shape = (n: Node) => JSON.stringify(n, ["keys", "children"]);
// leaf pointers as leaf positions, so trees with different node ids compare
const links = (r: Node) => {
  const ls = leaves(r);
  return ls.map((l) => (l.next === undefined ? "-" : ls.findIndex((x) => x.id === l.next))).join();
};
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

// ---- structural primitives (shared by the hand tools and the reference algorithm). They never touch leaf pointers. ----

/** Split node at `path` around key index k. B+ leaf: key k starts the right node and is copied up. Otherwise it moves up.
 *  The original node stays as the left half: it keeps its id and its leaf pointer. */
export function splitAt(root: Node, path: number[], k: number, kind: Kind): Node {
  const n = nodeAt(root, path);
  const up = n.keys[k];
  const left: Node = { ...n, keys: n.keys.slice(0, k), children: n.children.slice(0, k + 1) };
  const right = plusLeaf(n, kind) ? node(n.keys.slice(k)) : node(n.keys.slice(k + 1), n.children.slice(k + 1));
  if (!path.length) return node([up], [left, right]);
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

/** Merge children i and i+1 into child i. Separator is pulled down, except for B+ leaves where it is dropped. */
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

// ---- hand tools: each does exactly one local step, never cascades ----

const sibling = (r: Node, path: number[], dir: -1 | 1) => {
  if (!path.length) throw new Error("The root has no siblings.");
  const p = nodeAt(r, path.slice(0, -1));
  const i = path[path.length - 1];
  const side = dir < 0 ? "left" : "right";
  if (!p.children[i + dir]) throw new Error(`This node has no ${side} sibling.`);
  return { p, i, s: p.children[i + dir], side };
};

export const manual = {
  /** Put v at slot `at` (sorted position if omitted). A wrong slot is allowed: the live check flags it. */
  addKey(r: Node, path: number[], v: number, at?: number) {
    const n = nodeAt(r, path);
    if (n.keys.includes(v)) throw new Error(`${v} is already in this node.`);
    n.keys.splice(at ?? countBelow(n.keys, v, false), 0, v);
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
  /** Split only the keys, as splitAt does. The child pointers all stay in the left node; movePointers hands the right one its share. */
  splitKeys(r: Node, path: number[], k: number, kind: Kind) {
    const leaf = isLeaf(nodeAt(r, path));
    r = splitAt(r, path, k, kind);
    if (leaf) return r;
    const at = path.length ? path : [0]; // a split root is now the left child of a new root
    const p = nodeAt(r, at.slice(0, -1)), i = at[at.length - 1];
    const right = p.children[i + 1];
    p.children[i].children.push(...right.children.splice(0));
    right.inner = true;
    return r;
  },
  /** Child pointers j and after of the node at `path` move to the front of its right sibling. */
  movePointers(r: Node, path: number[], j: number) {
    const { s } = sibling(r, path, 1), n = nodeAt(r, path);
    s.children.unshift(...n.children.splice(j));
    if (!n.children.length) n.inner = true;
    delete s.inner;
    return r;
  },
  /** Merge the two children on each side of separator k of the node at `path`. */
  merge(r: Node, path: number[], k: number, kind: Kind) {
    mergeWithNext(nodeAt(r, path), k, kind);
    return r;
  },
  /** The node at `path` takes a key from its sibling on side `dir`. */
  borrow(r: Node, path: number[], dir: -1 | 1, kind: Kind) {
    const { p, i, s, side } = sibling(r, path, dir);
    if (!s.keys.length) throw new Error(`The ${side} sibling has no keys to lend.`);
    if (dir > 0 && plusLeaf(p.children[i], kind) && s.keys.length < 2)
      throw new Error("That empties the right sibling. No key is left to copy up.");
    (dir < 0 ? borrowLeft : borrowRight)(p, i, kind);
    return r;
  },
  /** Free move: key k of one node goes to slot `at` of another. Anything goes; the live check flags what it breaks. */
  move(r: Node, from: number[], k: number, to: number[], at: number) {
    const [v] = nodeAt(r, from).keys.splice(k, 1);
    nodeAt(r, to).keys.splice(at, 0, v);
    return r;
  },
  link(r: Node, path: number[], to: number | undefined) {
    nodeAt(r, path).next = to;
    return r;
  },
};

// ---- reference algorithms (textbook bottom-up), parameterised by the common variant choices ----

type Snap = (r: Node, label: string | null) => void;

/** B+: point every leaf at the next leaf, as one labeled step (only if a pointer changes). */
function relink(r: Node, snap: Snap) {
  const ls = leaves(r), said: string[] = [];
  ls.forEach((l, i) => {
    const to = ls[i + 1];
    if (l.next === to?.id) return;
    l.next = to?.id;
    said.push(to ? `point ${fmt(l)} to ${fmt(to)}` : `${fmt(l)} is the last leaf, so it points to nothing`);
  });
  if (said.length) snap(r, `Set the leaf pointers: ${said.join(", ")}.`);
}

function refInsert(root: Node, v: number, { kind, m }: Cfg, leftHeavy: boolean, snap: Snap): Node {
  let r = clone(root);
  const path: number[] = [];
  let n = r;
  while (!isLeaf(n)) {
    const i = childFor(n, v, kind);
    path.push(i);
    n = n.children[i];
  }
  const was = fmt(n);
  n.keys.splice(countBelow(n.keys, v, false), 0, v);
  snap(r, !path.length && n.keys.length === 1 ? `Put ${v} into the empty root.` : `Find the leaf for ${v}. Put ${v} into it: ${was} becomes ${fmt(n)}.`);
  for (;;) {
    const cur = nodeAt(r, path);
    const len = cur.keys.length;
    if (len < m) break;
    const leaf = plusLeaf(cur, kind), top = !path.length;
    // left node gets k keys; leftHeavy decides who gets the extra key on uneven splits
    const k = leaf
      ? leftHeavy ? Math.ceil(len / 2) : Math.floor(len / 2)
      : leftHeavy ? Math.ceil((len - 1) / 2) : Math.floor((len - 1) / 2);
    const up = cur.keys[k], whole = fmt(cur);
    r = splitAt(r, path, k, kind);
    snap(
      r,
      `${whole} has ${len} keys. The maximum is ${m - 1}. Split it at ${up}. ` +
        (leaf ? `${up} stays as the first key of the right leaf. A copy of ${up} goes up` : `${up} moves up`) +
        (top ? " into a new root." : " into the parent."),
    );
    if (leaf) relink(r, snap);
    if (!path.length) break;
    path.pop();
  }
  return r;
}

type DelVariant = { succ: boolean; br: boolean; mr: boolean; fs: boolean };

function refDelete(root: Node, v: number, { kind, m }: Cfg, o: DelVariant, snap: Snap): Node {
  let r = clone(root);
  const min = minKeys(m);
  const path: number[] = [];
  let n = r;
  for (;;) {
    const i = n.keys.indexOf(v);
    if (isLeaf(n)) {
      const was = fmt(n);
      if (i >= 0) n.keys.splice(i, 1);
      snap(r, `Find the leaf that holds ${v}. Remove ${v}: ${was} becomes ${fmt(n)}.`);
      break;
    }
    if (kind === "btree" && i >= 0) {
      // internal key: swap in predecessor/successor from a leaf, then fix that leaf
      const at = [...path];
      path.push(o.succ ? i + 1 : i);
      let c = n.children[path[path.length - 1]];
      while (!isLeaf(c)) {
        const j = o.succ ? 0 : c.children.length - 1;
        path.push(j);
        c = c.children[j];
      }
      const j = o.succ ? 0 : c.keys.length - 1, rep = c.keys[j], was = fmt(c);
      // by hand the swap is two or three key edits; accept them in any order
      const take = (t: Node) => nodeAt(t, path).keys.splice(j, 1);
      const drop = (t: Node) => nodeAt(t, at).keys.splice(i, 1);
      for (const fs of [[take], [drop], [drop, take]]) {
        const t = clone(r);
        fs.forEach((f) => f(t));
        snap(t, null);
      }
      n.keys[i] = rep;
      snap(r, `${v} is in an internal node. Replace ${v} with its ${o.succ ? "successor" : "predecessor"} ${rep}. That is the ${o.succ ? "smallest key in the right" : "largest key in the left"} subtree.`);
      c.keys.splice(j, 1);
      snap(r, `Remove ${rep} from its leaf: ${was} becomes ${fmt(c)}.`);
      break;
    }
    const j = childFor(n, v, kind);
    path.push(j);
    n = n.children[j];
  }

  while (path.length) {
    const i = path.pop()!;
    const p = nodeAt(r, path);
    const c = p.children[i];
    if (c.keys.length >= min) break;
    const L = p.children[i - 1], R = p.children[i + 1];
    const canL = !!L && L.keys.length > min, canR = !!R && R.keys.length > min;
    const leaf = plusLeaf(c, kind);
    const short = `${fmt(c)} has ${pl(c.keys.length, "key")}. The minimum is ${min}.`;
    if (canL && (!o.br || !canR)) {
      const lend = L.keys[L.keys.length - 1], sep = p.keys[i - 1], from = fmt(L);
      borrowLeft(p, i, kind);
      snap(r, `${short} Its left sibling ${from} has a key to spare. ` + (leaf
        ? `Move ${lend} into this leaf. Change the separator in the parent to ${lend}.`
        : `Move the separator ${sep} down into this node. Move ${lend} up into the parent.`));
      break;
    }
    if (canR) {
      const lend = R.keys[0], sep = p.keys[i], from = fmt(R);
      borrowRight(p, i, kind);
      snap(r, `${short} Its right sibling ${from} has a key to spare. ` + (leaf
        ? `Move ${lend} into this leaf. Change the separator in the parent to ${p.keys[i]}, the new first key of the sibling.`
        : `Move the separator ${sep} down into this node. Move ${lend} up into the parent.`));
      break;
    }
    const k = (o.mr && R) || !L ? i : i - 1;
    const a = p.children[k], b = p.children[k + 1], sep = p.keys[k], ab = `${fmt(a)} and ${fmt(b)}`;
    mergeWithNext(p, k, kind);
    snap(r, `${short} No sibling has a key to spare. Merge ${ab}. ` + (leaf
      ? `Remove the separator ${sep} from the parent.`
      : `Move the separator ${sep} down into the merged node.`));
    if (leaf) relink(r, snap);
  }
  r = collapseRoot(r);

  if (kind === "bplus" && o.fs) {
    const minOf = (x: Node): number => (isLeaf(x) ? x.keys[0] : minOf(x.children[0]));
    const walk = (x: Node) => {
      x.keys.forEach((k, j) => {
        if (k !== v || !x.children[j + 1]) return;
        x.keys[j] = minOf(x.children[j + 1]);
        snap(r, `Optional: the separator ${v} is still in an internal node. Replace it with ${x.keys[j]}, the smallest key to its right.`);
      });
      x.children.forEach(walk);
    };
    walk(r);
  }
  return r;
}

/** Every common textbook variant of the standard algorithm, as a list of steps from base to the result. */
export function trace(base: Node, op: Op, cfg: Cfg): Variant[] {
  const out: Variant[] = [];
  const run = (how: string, go: (snap: Snap) => void) => {
    const steps: Step[] = [];
    let collapsed = false;
    go((r, label) => {
      const t = clone(r), c = collapseRoot(t);
      if (label && c !== t && !collapsed) {
        label += " The root is now empty. Its only child becomes the new root.";
        collapsed = true;
      }
      steps.push({ label, tree: c });
    });
    out.push({ how, steps });
  };
  const B = [false, true];
  if (op.type === "insert") {
    for (const lh of [true, false])
      run(`uneven split: the extra key stays in the ${lh ? "left" : "right"} node`, (s) => refInsert(base, op.key, cfg, lh, s));
  } else {
    for (const succ of cfg.kind === "btree" ? B : [false])
      for (const br of B)
        for (const mr of B)
          for (const fs of cfg.kind === "bplus" ? B : [false])
            run(
              [
                cfg.kind === "btree" && `replace with ${succ ? "successor" : "predecessor"}`,
                `borrow from ${br ? "right" : "left"} sibling first`,
                `merge with ${mr ? "right" : "left"} sibling first`,
                cfg.kind === "bplus" && (fs ? "update separator copies of the deleted key" : "leave stale separators"),
              ].filter(Boolean).join(" · "),
              (s) => refDelete(base, op.key, cfg, { succ, br, mr, fs }, s),
            );
  }
  return out;
}

/** Every distinct correct result, across the variants. */
export function solutions(base: Node, op: Op, cfg: Cfg): { tree: Node; how: string }[] {
  const out = new Map<string, { tree: Node; how: string }>();
  for (const v of trace(base, op, cfg)) {
    const tree = v.steps[v.steps.length - 1]?.tree ?? clone(base);
    const s = shape(tree);
    if (!out.has(s)) out.set(s, { tree, how: v.how });
  }
  return [...out.values()];
}

export type Progress = { variant: number; done: number; total: number; last: string | null; next: string | null };

/** Where is `user` on the way from base? Returns the variant it follows and how far along it is, or null if no variant passes through it. */
export function follow(vs: Variant[], base: Node, user: Node, op: Op, cfg: Cfg): Progress | null {
  // ponytail: a B+ separator that still holds the deleted key matches anything, so updating it early or late is fine.
  // Ceiling: a nonsense value typed into that separator reads as on track until the final check rejects it.
  const wild = op.type === "delete" && cfg.kind === "bplus" ? op.key : undefined;
  const like = (t: Node, u: Node): boolean =>
    t.keys.length === u.keys.length &&
    t.keys.every((k, i) => k === u.keys[i] || (k === wild && t.children.length > 0)) &&
    t.children.length === u.children.length && t.children.every((c, i) => like(c, u.children[i]));
  const at = (vi: number, j: number): Progress => {
    // j = number of steps of variant vi already done (0 = still at base)
    const done = vs[vi].steps.slice(0, j).filter((s) => s.label);
    return {
      variant: vi,
      done: done.length,
      total: vs[vi].steps.filter((s) => s.label).length,
      last: done[done.length - 1]?.label ?? null,
      next: vs[vi].steps.slice(j).find((s) => s.label)?.label ?? null,
    };
  };
  // keys split but pointers not yet: match it as the finished split (the child count check still flags it)
  const settle = (n: Node): Node => {
    const kids = n.children.map(settle);
    for (let i = 1; i < kids.length; i++) {
      const L = kids[i - 1], c = kids[i], cut = L.keys.length + 1;
      if (!c.inner || c.children.length || L.children.length <= cut) continue;
      kids[i - 1] = { ...L, children: L.children.slice(0, cut) };
      kids[i] = { ...c, children: L.children.slice(cut) };
    }
    return { ...n, children: kids };
  };
  user = settle(user);
  // pointers are not part of the shape match (you may set them in any order); an exact pointer match picks the later step
  let loose: Progress | null = null;
  for (const [vi, v] of vs.entries()) {
    const states: Step[] = [{ label: null, tree: base }, ...v.steps];
    for (let j = states.length - 1; j >= 0; j--) {
      if (!like(states[j].tree, user)) continue;
      const hit = at(vi, j);
      if (links(states[j].tree) === links(user)) return hit;
      loose ??= hit;
    }
  }
  return loose;
}

// ---- verification ----

export function validate(root: Node, { kind, m }: Cfg, expected: number[]): string[] {
  const errs: string[] = [], found: number[] = [], depths = new Set<number>();
  const min = minKeys(m);
  const walk = (n: Node, d: number, lo: number | undefined, hi: number | undefined, isRoot: boolean) => {
    const at = fmt(n);
    const leaf = isLeaf(n);
    if (n.keys.some((k, i) => i > 0 && k <= n.keys[i - 1])) errs.push(`${at}: the keys are not in increasing order.`);
    if (n.keys.length > m - 1) errs.push(`${at} has ${n.keys.length} keys. The maximum is ${m - 1}. Split it.`);
    if (!isRoot && n.keys.length < min) errs.push(`${at} has ${pl(n.keys.length, "key")}. The minimum is ${min}.`);
    if (!leaf && n.children.length !== n.keys.length + 1)
      errs.push(`${at} has ${n.children.length} ${n.children.length === 1 ? "child" : "children"}. It needs ${n.keys.length + 1}, one more than its keys.`);
    const bad = n.keys.filter((k) => (lo !== undefined && (kind === "bplus" ? k < lo : k <= lo)) || (hi !== undefined && k >= hi));
    if (bad.length)
      errs.push(`${at}: ${bad.join(", ")} must be in ${kind === "bplus" ? "[" : "("}${lo ?? "−∞"}, ${hi ?? "∞"}) because of the keys above it.`);
    if (leaf) depths.add(d);
    if (kind === "btree" || leaf) found.push(...n.keys);
    n.children.forEach((c, i) => walk(c, d + 1, i > 0 ? (n.keys[i - 1] ?? lo) : lo, n.keys[i] ?? hi, false));
  };
  walk(root, 0, undefined, undefined, true);
  if (depths.size > 1) errs.push("The leaves are not all on the same level.");
  const missing = diff(expected, found), extra = diff(found, expected);
  const leavesOr = kind === "bplus" ? "the leaves" : "the tree";
  for (const k of missing) errs.push(`${k} is missing from ${leavesOr}.`);
  for (const k of extra)
    errs.push(expected.includes(k) ? `${k} is in ${leavesOr} twice. Remove one copy.` : `${k} is not part of this task. Remove it from ${leavesOr}.`);
  if (kind === "bplus") {
    const ls = leaves(root);
    ls.forEach((l, i) => {
      const to = ls[i + 1];
      if (l.next === to?.id) return;
      errs.push(to ? `Leaf ${fmt(l)} must point to the next leaf ${fmt(to)}.` : `Leaf ${fmt(l)} is the last leaf. It must point to nothing.`);
    });
  }
  return errs;
}

/** Check `user` as the result of applying `op` to `base`: correct only if it is what the algorithm produces. */
export function check(base: Node, user: Node, op: Op, cfg: Cfg): Verdict {
  const expected = keysOf(base, cfg.kind);
  if (op.type === "insert") expected.push(op.key);
  else expected.splice(expected.indexOf(op.key), 1);
  const errors = validate(user, cfg, expected.sort((a, b) => a - b));
  if (errors.length) return { status: "invalid", errors };
  const sols = solutions(base, op, cfg);
  const hit = sols.find((s) => shape(s.tree) === shape(user));
  if (!hit) return { status: "wrong", errors };
  return { status: "correct", errors, how: sols.length > 1 ? hit.how : undefined };
}

/** The tree you get by inserting `keys` in ascending order into an empty tree (left-heavy split). */
// ponytail: ascending order fills nodes about half; bulk-loading would pack them fuller
export const rebuild = (keys: number[], cfg: Cfg): Node =>
  [...keys].sort((a, b) => a - b).reduce((t, key) => solutions(t, { type: "insert", key }, cfg)[0].tree, empty());
