/**
 * The opacity a drawn node shows at: its own inline opacity and its views'
 * around it, short of `within`, multiplied (Reanimated draws a fade's opacity
 * inline on the web).
 */
export function drawnOpacity(
  node: Element | null | undefined,
  within?: Element | null
): number {
  let opacity = 1
  for (
    let at = node ?? null;
    at != null && at !== within;
    at = at.parentElement
  ) {
    const own = (at as HTMLElement).style?.opacity
    if (own != null && own !== '') opacity *= Number(own)
  }
  return opacity
}

/** Whether a node lies in a layer that is going: hidden from assistive tech. */
export function leaving(node: Element | null | undefined): boolean {
  return node?.closest('[aria-hidden="true"]') != null
}

/** Waits out a fade: the frame it starts on and its 160 ms, with room. */
export async function fadeDone(
  act: (step: () => Promise<void>) => Promise<void>
): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 350))
  })
}

/** Whether a node is coming in a fade: shown, and not yet wholly seen. */
export function fadingIn(
  node: Element | null | undefined,
  within?: Element | null
): boolean {
  return node != null && !leaving(node) && drawnOpacity(node, within) < 1
}
