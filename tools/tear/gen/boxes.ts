/**
 * The boxes of a tree dump and what they say about a point (D-63, T2 `hit-agrees-with-boxes`, T3 `press-is-the-hit`): the engine's
 * hit order (the last child first), the clip rule (a clipping box cuts what is outside it) and that a Text has nothing below it, read
 * from the dumped rects alone. One function for both rules, so a disagreement with the engine is the engine's.
 */

export type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

export type Dumped = {
  readonly id?: number;
  readonly type: string;
  readonly key?: string | null;
  readonly rect?: Rect;
  readonly props?: { readonly clip?: number | boolean };
  readonly children?: readonly Dumped[];
};

export type Box = { readonly id: number; readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };

export type Point = { readonly x: number; readonly y: number };

function contains(rect: Rect, origin: Point, point: Point): boolean {
  const left = origin.x + rect.x;
  const above = origin.y + rect.y;

  return left <= point.x && point.x < left + rect.width && above <= point.y && point.y < above + rect.height;
}

function clips(node: Dumped): boolean {
  const clip = node.props?.clip;

  return clip !== undefined && clip !== 0 && clip !== false;
}

/** The topmost child hit: the last child first, and none under a Text. */
function below(node: Dumped, here: Point, point: Point): Dumped | undefined {
  for (const child of node.type === "text" ? [] : [...(node.children ?? [])].reverse()) {
    const found = visitHit(child, here, point, false);

    if (found !== undefined) return found;
  }

  return undefined;
}

function visitHit(node: Dumped, origin: Point, point: Point, isRoot: boolean): Dumped | undefined {
  const rect = node.rect;

  if (rect === undefined || node.type === "text_node") return undefined;
  const inside = contains(rect, origin, point);

  if (clips(node) && !inside) return undefined;

  return below(node, { x: origin.x + rect.x, y: origin.y + rect.y }, point) ?? (inside && !isRoot ? node : undefined);
}

/** The node at a point, from the boxes alone. */
export function modelNode(root: Dumped, x: number, y: number): Dumped | undefined {
  return visitHit(root, { x: 0, y: 0 }, { x, y }, true);
}

/** The id at a point, from the boxes alone. */
export function modelHit(root: Dumped, x: number, y: number): number | undefined {
  return modelNode(root, x, y)?.id;
}

export function boxesOf(root: Dumped): readonly Box[] {
  const out: Box[] = [];

  const visit = (node: Dumped, ox: number, oy: number): void => {
    const rect = node.rect;

    if (rect === undefined || node.id === undefined) return;
    const left = ox + rect.x;
    const above = oy + rect.y;

    out.push({ id: node.id, left, top: above, right: left + rect.width, bottom: above + rect.height });

    for (const child of node.children ?? []) visit(child, left, above);
  };

  visit(root, 0, 0);

  return out;
}

/** Each keyed node with its window box and the key of its parent, in document order. */
export type Keyed = { readonly key: string; readonly parent: string | null; readonly left: number; readonly top: number; readonly width: number; readonly height: number };

export function keyedBoxes(root: Dumped): readonly Keyed[] {
  const out: Keyed[] = [];

  const visit = (node: Dumped, ox: number, oy: number, parent: string | null): void => {
    const rect = node.rect;

    if (rect === undefined || node.type === "text_node") return;
    const left = ox + rect.x;
    const above = oy + rect.y;
    const key = node.key ?? null;

    if (key !== null) out.push({ key, parent, left, top: above, width: rect.width, height: rect.height });

    for (const child of node.children ?? []) visit(child, left, above, key ?? parent);
  };

  visit(root, 0, 0, null);

  return out;
}
