import { act } from 'react'

/**
 * Waits until every ease on the page has ended: nothing on it has changed
 * for longer than a card about to collapse waits for its layout, which never
 * comes in jsdom. A slow machine draws an ease's frames late, so a fixed
 * wait can end inside one.
 */
export async function pageStill(): Promise<void> {
  let was = ''
  for (let quiet = 0, waited = 0; quiet < 200 && waited < 4000; waited += 20) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const now = document.body.innerHTML
    quiet = now === was ? quiet + 20 : 0
    was = now
  }
}
