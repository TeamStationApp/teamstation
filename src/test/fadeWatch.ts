/** How strongly a node is drawn: every view it is in counted. */
export function strengthOf(node: Element): number {
  let strength = 1
  for (
    let at: Element | null = node;
    at != null && at !== document.body;
    at = at.parentElement
  ) {
    const { opacity } = (at as HTMLElement).style
    if (opacity !== '') strength *= Number(opacity)
  }
  return strength
}
