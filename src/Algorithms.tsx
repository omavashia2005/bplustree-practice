import { type ComponentType, useState } from "react";
import { IconArrowLeft, IconArrowRight } from "@pierre/icons/beta";
// Written in ASD-STE100 style: one instruction per sentence, active voice, simple tenses, one word for one thing.
// A step: optional condition, the action, then where to go next (omitted = the next step).
type Step = { if?: string; text?: string; go?: number | "stop" };
type Algo = { slug: string; kind: string; op: string; summary: string; terms: string[]; phases: { title: string; steps: Step[] }[]; note?: string };

const TERMS: Record<string, string> = {
  "Max keys": "The most keys a node can hold. You set it at the top of the trainer. A node with more keys must split.",
  "Min keys": "Half of max keys, rounded down. This rule applies to all nodes except the root.",
  Children: "An internal node always has one more child than it has keys.",
  Separator: "A key in an internal node. It divides the keys of the child on its left from the keys of the child on its right.",
  Sibling: "A node next to this node, below the same parent.",
  "Leaf pointer": "Each leaf points to the next leaf on its right. The last leaf points to nothing.",
};

const ALGOS: Algo[] = [
  {
    slug: "btree-insert", kind: "B-tree", op: "Insert",
    summary: "Put the key into a leaf. If the leaf has too many keys, split it and move the middle key up.",
    terms: ["Max keys", "Children"],
    phases: [
      { title: "Find the leaf", steps: [
        { text: "Start at the root." },
        { if: "The node is not a leaf", text: "Find the two keys around the new key. Go down into the child between those two keys. Do this again until you are at a leaf." },
      ] },
      { title: "Put the key in", steps: [
        { text: "Put the new key into the leaf. Keep the keys in increasing order." },
      ] },
      { title: "Split a full node", steps: [
        { if: "The node has max keys or fewer", go: "stop" },
        { text: "Select the middle key. If the node has an even number of keys, either middle key is correct." },
        { text: "Split the node in two. The left node gets the keys before the middle key. The right node gets the keys after it." },
        { text: "Give the children to the two new nodes. Each child stays next to the same keys." },
        { text: "Move the middle key up into the parent, between the left node and the right node." },
        { if: "The node was the root", text: "Make a new root. The new root holds only the middle key.", go: "stop" },
        { text: "Continue with the parent.", go: 4 },
      ] },
    ],
  },
  {
    slug: "btree-delete", kind: "B-tree", op: "Delete",
    summary: "Remove the key from a leaf. If a node then has too few keys, borrow a key from a sibling or merge with it.",
    terms: ["Min keys", "Separator", "Sibling"],
    phases: [
      { title: "Find the key", steps: [
        { text: "Find the node that holds the key." },
        { if: "The node is a leaf", text: "Remove the key.", go: 6 },
      ] },
      { title: "Replace a key in an internal node", steps: [
        { text: "Find the predecessor. The predecessor is the largest key in the left subtree of the key." },
        { text: "Replace the key with the predecessor. The successor (the smallest key in the right subtree) is also correct." },
        { text: "Remove the predecessor from its leaf. Continue with that leaf." },
      ] },
      { title: "Check the node", steps: [
        { if: "The node is the root, or it has min keys or more", go: "stop" },
        { if: "No sibling has more than min keys", go: 12 },
      ] },
      { title: "Borrow from a sibling", steps: [
        { text: "Move the separator between the node and the sibling down into the node." },
        { text: "Move the nearest key of the sibling up into the parent. This key is the new separator." },
        { if: "The sibling is not a leaf", text: "Move the nearest child of the sibling to the node." },
        { go: "stop" },
      ] },
      { title: "Merge with a sibling", steps: [
        { text: "Merge the node with a sibling. Move the separator between them down from the parent into the merged node." },
        { if: "The root has no keys and one child", text: "That child becomes the new root.", go: "stop" },
        { text: "Continue with the parent.", go: 6 },
      ] },
    ],
  },
  {
    slug: "bplus-insert", kind: "B+ tree", op: "Insert",
    summary: "Put the key into a leaf. If the leaf has too many keys, split it, copy a key up, and set the leaf pointers.",
    terms: ["Max keys", "Children", "Separator", "Leaf pointer"],
    phases: [
      { title: "Find the leaf", steps: [
        { text: "Start at the root." },
        { if: "The node is not a leaf", text: "Find the two keys around the new key. If a key is equal to the new key, go to the right of it. Go down into the child between those two keys. Do this again until you are at a leaf." },
      ] },
      { title: "Put the key in", steps: [
        { text: "Put the new key into the leaf. Keep the keys in increasing order." },
      ] },
      { title: "Split a full leaf", steps: [
        { if: "The leaf has max keys or fewer", go: "stop" },
        { text: "Split the leaf in two. The left leaf gets the first half of the keys. The right leaf gets the remaining keys." },
        { text: "Copy the first key of the right leaf up into the parent. This key also stays in the right leaf." },
        { text: "Set the pointer of the right leaf to the leaf that the old leaf pointed to." },
        { text: "Set the pointer of the left leaf to the right leaf." },
        { if: "The leaf was the root", text: "Make a new root. The new root holds only the copied key.", go: "stop" },
      ] },
      { title: "Split a full internal node", steps: [
        { if: "The parent has max keys or fewer", go: "stop" },
        { text: "Split the parent as in a B-tree. The middle key moves up. It does not stay in the node." },
        { if: "The node was the root", text: "Make a new root. The new root holds only the key that moved up.", go: "stop" },
        { text: "Continue with the next parent.", go: 10 },
      ] },
    ],
  },
  {
    slug: "bplus-delete", kind: "B+ tree", op: "Delete",
    summary: "Remove the key from its leaf. If the leaf then has too few keys, borrow a key from a sibling leaf or merge with it.",
    terms: ["Min keys", "Separator", "Sibling", "Leaf pointer"],
    phases: [
      { title: "Remove the key", steps: [
        { text: "Find the leaf that holds the key. All keys are in the leaves." },
        { text: "Remove the key from the leaf." },
      ] },
      { title: "Check the leaf", steps: [
        { if: "The leaf is the root, or it has min keys or more", go: "stop" },
        { if: "No sibling leaf has more than min keys", go: 7 },
      ] },
      { title: "Borrow from a sibling leaf", steps: [
        { text: "Move the nearest key of the sibling into the leaf." },
        { text: "Change the separator between the two leaves. It must be equal to the first key of the right leaf.", go: "stop" },
      ] },
      { title: "Merge with a sibling leaf", steps: [
        { text: "Merge the leaf with a sibling leaf. Put all keys into the left leaf." },
        { text: "Remove the separator between the two leaves from the parent. Do not move it down." },
        { text: "Set the pointer of the left leaf to the leaf that the right leaf pointed to." },
      ] },
      { title: "Check the internal nodes", steps: [
        { if: "The parent is the root, or it has min keys or more", go: 12 },
        { text: "Borrow or merge as in a B-tree. In internal nodes, the separator moves down. Continue with the next parent.", go: 10 },
        { if: "The root has no keys and one child", text: "That child becomes the new root." },
      ] },
    ],
    note: "A separator can keep the value of a removed key. Searches still find the correct leaf. You can replace that separator with the smallest key on its right. Both results are correct.",
  },
];

const termId = (t: string) => `term-${t.toLowerCase().replace(/\s+/g, "-")}`;

const jump = (id: string) => {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("flash");
  void el.getBoundingClientRect(); // restart the animation
  el.classList.add("flash");
};

/** Step text with each term (or its plural) as a link to its definition at the top. */
function Linked({ text, terms }: { text: string; terms: string[] }) {
  const re = new RegExp(`\\b(${terms.map((t) => `${t}s?`).join("|")})\\b`, "i");
  return (
    <>
      {text.split(new RegExp(re.source, "gi")).map((part, i) => {
        const t = terms.find((t) => new RegExp(`^${t}s?$`, "i").test(part));
        return t ? <a key={i} href={location.hash} className="term-link" onClick={(e) => { e.preventDefault(); jump(termId(t)); }}>{part}</a> : part;
      })}
    </>
  );
}

// Figure: the animation for one section (passed in by the app, which owns the tree drawing). It reports the step its frame shows.
export function Algorithms({ slug, Figure }: { slug: string; Figure: ComponentType<{ slug: string; phase: number; onMark: (step?: number) => void }> }) {
  const [marks, setMarks] = useState<Record<string, number | undefined>>({}); // section -> the step its animation shows now
  const i = Math.max(0, ALGOS.findIndex((a) => a.slug === slug));
  const a = ALGOS[i], prev = ALGOS[i - 1], next = ALGOS[i + 1];
  const name = (x: Algo) => `${x.kind} ${x.op.toLowerCase()}`;
  let n = 0;
  return (
    <div className="algos">
      <nav className="algo-nav">
        <a href={`#${a.slug.split("-")[0]}`} className="link-btn"><IconArrowLeft size={12} /> Trainer</a>
        <div className="tabs" role="tablist">
          {ALGOS.map((x) => (
            <a key={x.slug} role="tab" aria-selected={x === a} className={x === a ? "tab on" : "tab"} href={`#algorithms/${x.slug}`}>{name(x)}</a>
          ))}
        </div>
      </nav>

      <div className="algo-page">
        <article>
          <h1><span className="muted">#</span> {name(a)}</h1>
          <p className="summary">{a.summary}</p>
          {a.phases.map((p, pi) => (
            <section key={p.title} className="phase">
              <div>
              <h2><span className="muted">##</span> {p.title}</h2>
              <ol className="steps">
                {p.steps.map((s) => {
                  const k = ++n;
                  return (
                    <li key={k} id={`step-${k}`} className={marks[`${a.slug}-${pi}`] === k ? "step on" : "step"}>
                      <span className="num">{k}.</span>
                      <div className="body">
                        {s.if && <p className="cond"><span className="if">If</span><span><Linked text={s.if} terms={a.terms} /></span></p>}
                        {s.text && <p><Linked text={s.text} terms={a.terms} /></p>}
                        {s.go === "stop" && <span className="go stop">Stop</span>}
                        {typeof s.go === "number" && <button className="go" onClick={() => jump(`step-${s.go}`)}>Go to step {s.go}</button>}
                      </div>
                    </li>
                  );
                })}
              </ol>
              </div>
              <Figure key={`${a.slug}-${pi}`} slug={a.slug} phase={pi} onMark={(m) => setMarks((x) => ({ ...x, [`${a.slug}-${pi}`]: m }))} />
            </section>
          ))}
          {a.note && <p className="note">{a.note}</p>}
          <section className="terms">
            <h2><span className="muted">##</span> Terms</h2>
            <dl>{a.terms.map((t) => <div key={t} id={termId(t)} className="term"><dt>{t}</dt><dd>{TERMS[t]}</dd></div>)}</dl>
          </section>
          <div className="pager">
            {prev ? <a className="link-btn" href={`#algorithms/${prev.slug}`}><IconArrowLeft size={12} /> {name(prev)}</a> : <span />}
            {next && <a className="link-btn" href={`#algorithms/${next.slug}`}>{name(next)} <IconArrowRight size={12} /></a>}
          </div>
        </article>
      </div>
    </div>
  );
}
