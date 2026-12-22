import { act } from 'react'

/**
 * Ends the fade of every sheet that is going, which jsdom never plays: a
 * `Modal` on the web draws its contents until its `animationend`.
 */
export async function modalFadeEnds(): Promise<void> {
  await act(async () => {
    for (const node of document.querySelectorAll('div'))
      for (const name of ['animationend', 'webkitAnimationEnd'])
        node.dispatchEvent(new window.Event(name, { bubbles: true }))
  })
}
