// Community detection over a weighted undirected graph: Louvain (local moves, then the graph of
// communities, repeated until nothing moves), then every community split into its connected
// parts, so no community joins pages that only an aggregate tied together (the guarantee Leiden
// adds). Deterministic: nodes are visited in sorted order and ties keep the current community.
// Pure; wiki.communities builds the graph from a space's wiki.

export interface WeightedEdge {
  a: string;
  b: string;
  w: number;
}

export interface Communities {
  /** Node ids per community, largest first (ties: by first id); each sorted. */
  communities: string[][];
  /** Modularity of the final partition (at the given resolution), -0.5..1. */
  modularity: number;
}

/** Local-move passes per level at most (a pass that moves nothing ends the level sooner). */
const MAX_PASSES = 50;
const MAX_LEVELS = 20;

/** Symmetric adjacency: adj[i].get(j) = A_ij; a self-loop holds twice its weight, so k_i = Σ_j A_ij. */
type Adjacency = Map<number, number>[];

/** One level of local moves; returns each node's community (renumbered 0..n-1) and whether any moved. */
function localMoves(adj: Adjacency, resolution: number): { comm: number[]; moved: boolean } {
  const n = adj.length;
  const k = adj.map((row) => [...row.values()].reduce((s, w) => s + w, 0));
  const m2 = k.reduce((s, x) => s + x, 0);
  const comm = adj.map((_, i) => i);
  const tot = [...k];
  let moved = false;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      const own = comm[i]!;
      const toComm = new Map<number, number>();
      for (const [j, w] of adj[i]!)
        if (j !== i) toComm.set(comm[j]!, (toComm.get(comm[j]!) ?? 0) + w);
      tot[own]! -= k[i]!;
      const gain = (c: number) => (toComm.get(c) ?? 0) - (resolution * tot[c]! * k[i]!) / m2;
      let best = own;
      let bestGain = gain(own);
      for (const c of [...toComm.keys()].sort((x, y) => x - y)) {
        const g = gain(c);
        if (g > bestGain + 1e-12) {
          best = c;
          bestGain = g;
        }
      }
      tot[best]! += k[i]!;
      if (best !== own) {
        comm[i] = best;
        changed = moved = true;
      }
    }
    if (!changed) break;
  }
  const ids = new Map<number, number>();
  for (const c of comm) if (!ids.has(c)) ids.set(c, ids.size);
  return { comm: comm.map((c) => ids.get(c)!), moved };
}

function modularity(adj: Adjacency, comm: number[], resolution: number): number {
  const inside = new Map<number, number>();
  const tot = new Map<number, number>();
  let m2 = 0;
  adj.forEach((row, i) => {
    for (const [j, w] of row) {
      m2 += w;
      tot.set(comm[i]!, (tot.get(comm[i]!) ?? 0) + w);
      if (comm[i] === comm[j]) inside.set(comm[i]!, (inside.get(comm[i]!) ?? 0) + w);
    }
  });
  if (!m2) return 0;
  let q = 0;
  for (const [c, t] of tot) q += (inside.get(c) ?? 0) / m2 - resolution * (t / m2) ** 2;
  return q;
}

/** The connected parts of `members` over `adj` (edges with weight > 0 between members). */
function components(adj: Adjacency, members: number[]): number[][] {
  const inSet = new Set(members);
  const seen = new Set<number>();
  const out: number[][] = [];
  for (const start of members) {
    if (seen.has(start)) continue;
    const part: number[] = [];
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const i = stack.pop()!;
      part.push(i);
      for (const [j, w] of adj[i]!)
        if (w > 0 && inSet.has(j) && !seen.has(j)) {
          seen.add(j);
          stack.push(j);
        }
    }
    out.push(part);
  }
  return out;
}

/**
 * Communities of the graph. Every node is in exactly one community (a node with no edges is a
 * community of its own). `resolution` > 1 gives more, smaller communities; < 1 fewer, larger.
 */
export function detectCommunities(
  nodes: string[],
  edges: WeightedEdge[],
  resolution = 1,
): Communities {
  const ids = [...new Set(nodes)].sort();
  const index = new Map(ids.map((id, i) => [id, i]));
  const base: Adjacency = ids.map(() => new Map());
  for (const { a, b, w } of edges) {
    const i = index.get(a);
    const j = index.get(b);
    if (i === undefined || j === undefined || !(w > 0)) continue;
    if (i === j) {
      base[i]!.set(i, (base[i]!.get(i) ?? 0) + 2 * w);
      continue;
    }
    base[i]!.set(j, (base[i]!.get(j) ?? 0) + w);
    base[j]!.set(i, (base[j]!.get(i) ?? 0) + w);
  }

  // node → community of the original graph, refined level by level.
  let membership = ids.map((_, i) => i);
  let adj = base;
  for (let level = 0; level < MAX_LEVELS; level++) {
    const { comm, moved } = localMoves(adj, resolution);
    if (!moved) break;
    membership = membership.map((c) => comm[c]!);
    const size = comm.reduce((m, c) => Math.max(m, c), -1) + 1;
    const next: Adjacency = Array.from({ length: size }, () => new Map());
    adj.forEach((row, i) => {
      for (const [j, w] of row) {
        const ci = comm[i]!;
        const cj = comm[j]!;
        next[ci]!.set(cj, (next[ci]!.get(cj) ?? 0) + w);
      }
    });
    adj = next;
  }

  const groups = new Map<number, number[]>();
  membership.forEach((c, i) => {
    const g = groups.get(c);
    if (g) g.push(i);
    else groups.set(c, [i]);
  });
  const parts = [...groups.values()].flatMap((g) => components(base, g));
  const final = new Array<number>(ids.length);
  parts.forEach((p, c) => {
    for (const i of p) final[i] = c;
  });
  const communities = parts
    .map((p) => p.map((i) => ids[i]!).sort())
    .sort((x, y) => y.length - x.length || x[0]!.localeCompare(y[0]!));
  return { communities, modularity: ids.length ? modularity(base, final, resolution) : 0 };
}
