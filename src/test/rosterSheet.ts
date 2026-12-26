import { expect } from 'chai'
import { act } from 'react'

/** Longer than what comes and goes on the roster screen takes. */
const EASED_MS = 300

/** What a control of the roster footer draws now, not on its way out. */
const footer = (testID: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>(`[data-testid="${testID}"]`)].find(
    node => node.closest('[aria-hidden="true"]') == null
  )

async function tap(node: HTMLElement): Promise<void> {
  await act(async () => {
    node.click()
    await new Promise(resolve => setTimeout(resolve, EASED_MS))
  })
}

/** Cancel in the roster footer: the changes are dropped, the screen stays. */
export async function cancelRosters(): Promise<void> {
  const cancel = footer('Roster cancel')
  expect(cancel, 'Cancel in the roster footer').not.equals(undefined)
  await tap(cancel!)
}

/**
 * Closes the scorekeeper's roster sheet by its footer, dropping first
 * whatever was changed.
 */
export async function leaveRosters(): Promise<void> {
  if (footer('Roster cancel') != null) await cancelRosters()
  const back = footer('Roster back')
  expect(back, 'Back in the roster footer').not.equals(undefined)
  await tap(back!)
  expect(footer('Roster back'), 'the sheet gone').equals(undefined)
}
