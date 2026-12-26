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

/** What Coach Game draws under its header, one at a time but for a fade. */
type CoachPart = 'editor' | 'spinner' | 'message'

function coachPart(node: Element): CoachPart | undefined {
  if (node.querySelector('[aria-label="Save Rosters"]') != null) return 'editor'
  if (node.querySelector('[aria-label="Loading game"]') != null)
    return 'spinner'
  return node.getAttribute('role') === 'alert' ? 'message' : undefined
}

function coachPartNodes(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      '[data-testid="Coach game"] > *, [data-testid="Coach header"] [role="heading"]'
    )
  ].filter(
    node =>
      node.getAttribute('role') === 'heading' || coachPart(node) !== undefined
  )
}

/** What Coach Game draws under its header now, what is fading out included. */
export function coachParts(): CoachPart[] {
  return coachPartNodes().flatMap(node => coachPart(node) ?? [])
}

/** What fades in on Coach Game and what fades out, the team's name included. */
export function coachFades(): { coming: string[]; going: string[] } {
  const named = (animation: string): string[] =>
    coachPartNodes()
      .filter(node => node.style.animationName === animation)
      .map(node => coachPart(node) ?? 'name')
      .sort()
  return { coming: named('FadeIn'), going: named('FadeOut') }
}

/** The browser ends every fade on Coach Game. */
export async function endCoachFades(): Promise<void> {
  await act(async () => {
    for (const node of coachPartNodes()) {
      if (node.style.animationName === '') continue
      node.onanimationend?.(
        new window.Event('animationend') as unknown as AnimationEvent
      )
      node.style.animationName = ''
    }
  })
}

/**
 * Has Reanimated keep what fades out in the page, over what held it, as a
 * browser does: JSDOM gives nothing an `offsetParent`. The function returned
 * puts JSDOM's own back.
 */
export function drawCoachFades(): () => void {
  const proto = window.HTMLElement.prototype
  const own = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get(this: HTMLElement) {
      return this.parentElement
    }
  })
  return () => {
    Object.defineProperty(proto, 'offsetParent', own)
  }
}

/** Holds each read of the lineups, and so of the game, until let go. */
export function holdReads(client: {
  gameLineups: (...args: any[]) => Promise<any>
}): { hold: () => void; release: (error?: Error) => Promise<void> } {
  const read = client.gameLineups.bind(client)
  let gate: Promise<void> | undefined
  let open: (error?: Error) => void = () => undefined
  client.gameLineups = async (...args) => {
    await gate
    return await read(...args)
  }
  return {
    hold: () => {
      gate = new Promise((resolve, reject) => {
        open = error => {
          if (error == null) resolve()
          else reject(error)
        }
      })
      gate.catch(() => undefined)
    },
    release: async error => {
      await act(async () => {
        open(error)
      })
      gate = undefined
    }
  }
}
