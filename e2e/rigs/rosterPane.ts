import type { Page } from '../core/web'
import { scriptLiteral } from './pageScript'

/**
 * The page script that is true once the roster editor's tab or team `label`
 * is chosen and its pane is drawn. The old pane fades out first, marked
 * `aria-hidden` from the commit that chooses the tab.
 */
export const paneScript = (label: string): string =>
  `document.querySelector(${scriptLiteral(`[aria-label="${label}"][role="tab"][aria-selected="true"]`)}) != null && document.querySelector('[data-testid="Roster pane"]:not([aria-hidden="true"])') != null`

/**
 * Waits for the pane of the roster editor's tab or team `label`. What reads,
 * measures or presses something in the editor once, after a tab or a team
 * changed, waits here first: until then it would find the old pane.
 */
export async function rosterPane(
  page: Pick<Page, 'waitForFunction'>,
  label: string,
  timeout = 15000
): Promise<void> {
  await page.waitForFunction(paneScript(label), { timeout })
}
