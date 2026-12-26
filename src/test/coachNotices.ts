import { act } from 'react'

type LaidOut = HTMLElement & { __reactLayoutHandler: (event: object) => void }

/** The band Coach Game's header row stands in, where its notices are drawn. */
export function coachHeaderBand(): HTMLElement {
  return document.querySelector('[data-testid="Coach header"]')!.parentElement!
}

/**
 * Lays Coach Game's header out as a 402 point phone does, which JSDOM never
 * does: its notices are drawn once the team name's place is measured.
 */
export async function layOutCoachHeader(): Promise<void> {
  const band = coachHeaderBand()
  const name = band.querySelector('[role="heading"]')!.parentElement!
  await act(async () => {
    for (const [node, layout] of [
      [name, { x: 44, y: 8, width: 326, height: 24 }],
      [band, { x: 16, y: 1, width: 370, height: 48 }]
    ] as const)
      (node as LaidOut).__reactLayoutHandler({ nativeEvent: { layout } })
  })
}

/** What Coach Game's header says over the team's name; empty for nothing. */
export function coachLine(): string {
  return coachHeaderBand().children[1]?.textContent ?? ''
}

/** The toast on show, not one sinking away, and whether it is a failure. */
export function shownToast(): { text: string; error: boolean } | undefined {
  const pill = document.querySelector(
    '[data-testid="notice-toast"]:not([aria-hidden="true"])'
  )
  const words = pill?.querySelector<HTMLElement>('[role="alert"]')
  if (words == null) return undefined
  return {
    text: words.textContent ?? '',
    error:
      getComputedStyle(words.parentElement!).backgroundColor !==
      'rgba(23, 105, 210, 0.82)'
  }
}
