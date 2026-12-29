/** Where a box would like to be, and how much room it needs. */
export interface Wish {
  top: number;
  height: number;
}

/**
 * Places boxes one below the other, as close as possible to where each wants
 * to be, without any two overlapping. Returns the tops in the given order.
 */
export function spread(boxes: readonly Wish[], gap: number, top = 0): number[] {
  interface Cluster { members: number[]; top: number; height: number; wishes: number }
  const clusters: Cluster[] = [];
  const order = boxes.map((_, index) => index).sort((a, b) => boxes[a].top - boxes[b].top || a - b);
  for (const index of order) {
    let cluster: Cluster = { members: [index], top: Math.max(top, boxes[index].top), height: boxes[index].height, wishes: boxes[index].top };
    // Boxes that would overlap move as one, to the middle of what they all want.
    for (let above = clusters[clusters.length - 1]; above && above.top + above.height + gap > cluster.top; above = clusters[clusters.length - 1]) {
      clusters.pop();
      const offset = above.height + gap;
      const members = [...above.members, ...cluster.members];
      const wishes = above.wishes + cluster.wishes - offset * cluster.members.length;
      cluster = { members, wishes, height: offset + cluster.height, top: Math.max(top, wishes / members.length) };
    }
    clusters.push(cluster);
  }
  const tops = new Array<number>(boxes.length).fill(top);
  for (const cluster of clusters) {
    let next = cluster.top;
    for (const index of cluster.members) { tops[index] = next; next += boxes[index].height + gap; }
  }
  return tops;
}
