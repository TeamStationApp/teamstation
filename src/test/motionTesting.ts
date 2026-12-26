import { act } from 'react'

/**
 * Lets what a change set moving finish: the old look fades out and the new one
 * in, or a line opens or closes. The test page has Reduce Motion on, so each is
 * short, but a leaving view stays drawn until it has faded.
 */
export async function motionSettled(milliseconds = 450): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, milliseconds))
  })
}

/** Whether a node is on its way out: drawn, but out of reach. */
export function isLeaving(node: Element | null | undefined): boolean {
  return node?.closest('[aria-hidden="true"]') != null
}
