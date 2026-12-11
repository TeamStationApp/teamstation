/**
 * The screen a phone's hierarchy is drawn on, for the lane's people and
 * app-shell rigs.
 */

interface Box {
  x: number
  y: number
  width: number
  height: number
}

interface BoxedNode {
  type?: string
  bounds?: Box
}

/**
 * An iOS tree's Application (or Window): its scroll content can run far past
 * the screen, so the largest box is not the screen there. Without one, the
 * largest box: a tree can start at an unbounded root (a cloud iPhone's
 * `AppiumAUT`, a hub's `Root`) whose first bounded child is a system bar, and
 * an Android tree holds only what is on screen.
 */
export function screenBox(nodes: BoxedNode[]): Box | undefined {
  const boxed = nodes.filter(node => node.bounds != null)
  const app =
    boxed.find(node => node.type === 'Application') ??
    boxed.find(node => node.type === 'Window')
  if (app != null) return app.bounds
  return [...boxed].sort(
    (a, b) =>
      b.bounds!.width * b.bounds!.height - a.bounds!.width * a.bounds!.height
  )[0]?.bounds
}
