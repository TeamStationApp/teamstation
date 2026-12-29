import { expect } from 'chai'
import { act } from 'react'

type LaidOut = HTMLElement & { __reactLayoutHandler: (event: object) => void }

/** The band Coach Game's header row stands in, where its notices are drawn. */
export function coachHeaderBand(): HTMLElement {
  return document.querySelector('[data-testid="Coach header"]')!.parentElement!
}

/** His team's name in Coach Game's header, once a game has been read. */
export function coachTeamName(): HTMLElement | null {
  return coachHeaderBand().querySelector('[role="heading"]')
}

/**
 * Lays Coach Game's header out as a 402 point phone does, which JSDOM never
 * does: its notices are drawn once the team name's place is measured.
 */
export async function layOutCoachHeader(): Promise<void> {
  const band = coachHeaderBand()
  const name = coachTeamName()!.parentElement!
  await act(async () => {
    for (const [node, layout] of [
      [name, { x: 44, y: 8, width: 326, height: 24 }],
      [band, { x: 16, y: 1, width: 370, height: 48 }]
    ] as const)
      (node as LaidOut).__reactLayoutHandler({ nativeEvent: { layout } })
  })
}

/** The clipped place over the team's name, once it is laid out. */
export function coachNoticePlace(): HTMLElement {
  return coachHeaderBand().children[1] as HTMLElement
}

/** What Coach Game's header says over the team's name, less what is leaving. */
export function coachLine(): string {
  const place = coachNoticePlace()?.cloneNode(true) as HTMLElement | undefined
  for (const gone of place?.querySelectorAll('[aria-hidden="true"]') ?? [])
    gone.remove()
  return place?.textContent ?? ''
}

/** What the line is as a button; none for a line that is not pressed. */
export function coachLineButton(): string | null | undefined {
  return [...coachNoticePlace().querySelectorAll('[role="button"]')]
    .find(node => node.closest('[aria-hidden="true"]') == null)
    ?.getAttribute('aria-label')
}

/**
 * Everything of Coach Game's column that gives its views their places: the
 * header's band, and what stands under it. A line that is said over the
 * header changes none of it.
 */
export function coachColumn(): Array<{ view: Element; look: string }> {
  const band = coachHeaderBand()
  const screen = document.querySelector('[data-testid="Coach game"]')!
  expect(band.parentElement).equals(screen)
  const place = band.children[1] as HTMLElement | undefined
  if (place != null) {
    const { position, overflowY } = getComputedStyle(place)
    expect([position, overflowY]).deep.equals(['absolute', 'hidden'])
  }
  expect(band.children[0].getAttribute('data-testid')).equals('Coach header')
  return [
    screen,
    band,
    band.children[0],
    ...band.children[0].children,
    // The toast and the sheets are drawn over the column, not in it.
    band.nextElementSibling!,
    document.querySelector('[data-testid="Box Score pill"]')!,
    document.querySelector('[data-testid="Roster editor top"]')!
  ].map(view => ({
    view,
    look: `${view.getAttribute('class') ?? ''} ${view.getAttribute('style') ?? ''}`
  }))
}

/** Expects the column as `before` read it: the same views, each as it was. */
export function expectColumnStands(
  before: ReturnType<typeof coachColumn>
): void {
  const now = coachColumn()
  expect(now.map(each => each.look)).deep.equals(before.map(each => each.look))
  now.forEach(({ view }, at) => {
    expect(view === before[at].view, `view ${at} of the column`).equals(true)
  })
}

/** The toast on show, not one sinking away, and whether it is a failure. */
export function shownToast(): { text: string; error: boolean } | undefined {
  const words = document.querySelector<HTMLElement>(
    '[data-testid="notice-toast"]:not([aria-hidden="true"]) [role="alert"]'
  )
  if (words == null) return undefined
  return {
    text: words.textContent ?? '',
    error:
      getComputedStyle(words.parentElement!).backgroundColor !==
      'rgba(23, 105, 210, 0.82)'
  }
}

/** A failure is said in the toast, in the error tone, and nowhere else. */
export function expectFailed(message: string): void {
  expect(shownToast()).deep.equals({ text: message, error: true })
  expect(document.body.textContent!.split(message)).has.length(2)
}
