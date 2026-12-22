/**
 * Calls `start` in the frame after the one that first draws this commit, and
 * answers how to call it off. A fade in timed from the commit itself would
 * spend itself while that frame lays out what it brings, a whole page or its
 * tables, and show only its end.
 */
export function afterDrawn(start: () => void): () => void {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(start)
  })
  return () => {
    cancelAnimationFrame(frame)
  }
}
