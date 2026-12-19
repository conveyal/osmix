/**
 * Multipolygon relation building utilities.
 *
 * Implements the OSM multipolygon relation specification to construct
 * polygon geometries from way members. Handles outer/inner roles,
 * way connection, and ring closure.
 *
 * @see https://wiki.openstreetmap.org/wiki/Relation:multipolygon
 *
 * @module
 */

import type { LonLat, OsmRelation, OsmRelationMember, OsmWay } from "@osmix/types";

/**
 * Get way members from a relation, grouped by role (outer/inner).
 */
export function getWayMembersByRole(relation: OsmRelation): {
  outer: OsmRelationMember[];
  inner: OsmRelationMember[];
} {
  const outer: OsmRelationMember[] = [];
  const inner: OsmRelationMember[] = [];

  for (const member of relation.members) {
    if (member.type !== "way") continue;
    const role = member.role?.toLowerCase() ?? "";
    if (role === "outer") {
      outer.push(member);
    } else if (role === "inner") {
      inner.push(member);
    }
  }

  return { outer, inner };
}

/**
 * Ways that ring assembly may add to chains, per member way, across all its backtracking. Bounds
 * the search on broken relations with many junctions; a ring not found within it is dropped.
 */
const RING_SEARCH_STEPS_PER_WAY = 64;

/**
 * Connect ways that share endpoints to form closed rings.
 * Returns an array of rings (each ring is an array of ways in order, reversed where needed).
 *
 * This function handles:
 * - Ways that are reversed (end matches end, or start matches start).
 * - Closed ways (single ways that form a ring).
 * - Disconnected chains (multiple independent rings).
 * - Rings that touch at a node: each ring is simple, and closes at its first repeated node.
 * - Broken relations: open ways that dangle off a ring are skipped, and a ring is assembled by
 *   backtracking past junctions instead of following the first way that connects.
 *
 * Ways that are not part of any closed ring are dropped.
 */
export function connectWaysToRings(wayMembers: OsmWay[]): OsmWay[][] {
  for (const way of wayMembers) {
    if (way.refs.length < 2) throw Error("Way has less than 2 refs");
  }

  const first = (way: OsmWay) => way.refs[0]!;
  const last = (way: OsmWay) => way.refs[way.refs.length - 1]!;
  const isClosed = (way: OsmWay) => first(way) === last(way);
  const reverseWay = (way: OsmWay): OsmWay => ({ ...way, refs: [...way.refs].reverse() });

  // Open ways by endpoint node. Ways with an endpoint no other open way shares cannot be on a
  // ring: remove them, and repeat, so dangling chains never send the search down a dead end.
  const byEndpoint = new Map<number, OsmWay[]>();
  const openWays = wayMembers.filter((way) => !isClosed(way));
  for (const way of openWays) {
    for (const node of [first(way), last(way)]) {
      const ways = byEndpoint.get(node);
      if (ways) ways.push(way);
      else byEndpoint.set(node, [way]);
    }
  }
  const removed = new Set<number>();
  const dangling = [...byEndpoint.keys()].filter((node) => byEndpoint.get(node)!.length === 1);
  while (dangling.length > 0) {
    const node = dangling.pop()!;
    const way = byEndpoint.get(node)?.find((candidate) => !removed.has(candidate.id));
    if (!way) continue;
    removed.add(way.id);
    const other = first(way) === node ? last(way) : first(way);
    const remaining = byEndpoint.get(other)!.filter((candidate) => !removed.has(candidate.id));
    if (remaining.length === 1) dangling.push(other);
  }

  const rings: OsmWay[][] = [];
  const used = new Set<number>(removed);
  let steps = RING_SEARCH_STEPS_PER_WAY * wayMembers.length;

  /** Depth-first search for a simple ring that starts with `startWay`. */
  const findRing = (startWay: OsmWay): OsmWay[] | null => {
    const target = first(startWay);
    const chain = [startWay];
    const visited = new Set<number>([target, last(startWay)]);
    const frames = [{ end: last(startWay), next: 0 }];
    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!;
      const candidates = byEndpoint.get(frame.end) ?? [];
      if (frame.next >= candidates.length) {
        frames.pop();
        if (frames.length === 0) break;
        const way = chain.pop()!;
        used.delete(way.id);
        visited.delete(last(way));
        continue;
      }
      const candidate = candidates[frame.next++]!;
      if (used.has(candidate.id)) continue;
      const oriented = first(candidate) === frame.end ? candidate : reverseWay(candidate);
      const end = last(oriented);
      if (end !== target && visited.has(end)) continue;
      if (steps-- <= 0) break;
      chain.push(oriented);
      used.add(candidate.id);
      if (end === target) return chain;
      visited.add(end);
      frames.push({ end, next: 0 });
    }
    for (const way of chain) used.delete(way.id);
    return null;
  };

  for (const startWay of wayMembers) {
    if (used.has(startWay.id)) continue;
    // A closed way is a ring on its own; it is never joined to another chain.
    if (isClosed(startWay)) {
      used.add(startWay.id);
      rings.push([startWay]);
      continue;
    }
    used.add(startWay.id);
    const ring = findRing(startWay);
    if (ring) rings.push(ring);
  }

  return rings;
}

/**
 * Build polygon rings from way members of a relation.
 * Returns an array where each element is an array of coordinate rings (outer + inner).
 *
 * Based on OSM multipolygon relation specification:
 * https://wiki.openstreetmap.org/wiki/Relation:multipolygon
 *
 * This implementation connects way members into closed rings, and then groups them
 * into polygons. Each inner ring goes to the smallest outer ring that contains it. An inner
 * ring that no outer ring contains is invalid data; it is kept on every outer ring, as before.
 */
export function buildRelationRings(
  relation: OsmRelation,
  getWay: (wayId: number) => OsmWay | null,
  getNodeCoordinates: (nodeId: number) => LonLat | undefined,
): LonLat[][][] {
  const { outer, inner } = getWayMembersByRole(relation);

  // Connect outer ways into rings
  const outerRings = connectWaysToRings(outer.map((m) => getWay(m.ref)).filter((w) => w !== null));
  // Connect inner ways into rings
  const innerRings = connectWaysToRings(inner.map((m) => getWay(m.ref)).filter((w) => w !== null));

  const wayRingToCoords = (ring: OsmWay[]): LonLat[] => {
    const coords: LonLat[] = [];
    for (const way of ring) {
      for (const nodeId of way.refs) {
        const coord = getNodeCoordinates(nodeId);
        if (coord) coords.push(coord);
      }
    }

    // Ensure ring is closed
    if (coords.length > 0) {
      const first = coords[0];
      const last = coords[coords.length - 1];
      if (first && last && (first[0] !== last[0] || first[1] !== last[1])) {
        coords.push([first[0], first[1]]);
      }
    }
    return coords;
  };

  // Convert way rings to coordinate rings
  const coordinateRings: LonLat[][][] = outerRings
    .map(wayRingToCoords)
    .filter((coords) => coords.length >= 3)
    .map((coords) => [coords]);
  const outerAreas = coordinateRings.map(([coords]) => Math.abs(ringArea(coords!)));

  for (const innerRing of innerRings) {
    const innerCoords = wayRingToCoords(innerRing);
    if (innerCoords.length < 3) continue;
    let owner = -1;
    for (let i = 0; i < coordinateRings.length; i++) {
      if (owner !== -1 && outerAreas[i]! >= outerAreas[owner]!) continue;
      if (ringInsideRing(innerCoords, coordinateRings[i]![0]!)) owner = i;
    }
    if (owner !== -1) coordinateRings[owner]!.push(innerCoords);
    else for (const polygon of coordinateRings) polygon.push(innerCoords);
  }

  return coordinateRings;
}

/** Twice the signed area of a closed ring (shoelace formula). */
function ringArea(ring: LonLat[]): number {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    area += (ring[j]![0] - ring[i]![0]) * (ring[j]![1] + ring[i]![1]);
  }
  return area;
}

/** Whether `point` is strictly inside the closed `ring` (ray casting; edges are undefined). */
function pointInRing(point: LonLat, ring: LonLat[]): boolean {
  const [x, y] = point;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Whether `inner` lies inside `outer`. Rings may touch at shared vertices, so the test uses the
 * first vertex of `inner` that is not a vertex of `outer`.
 */
function ringInsideRing(inner: LonLat[], outer: LonLat[]): boolean {
  const outerVertices = new Set(outer.map(([x, y]) => `${x},${y}`));
  const probe = inner.find(([x, y]) => !outerVertices.has(`${x},${y}`));
  return probe ? pointInRing(probe, outer) : true;
}
