import { expect } from 'chai'

import type { BaseballScreen } from '../app/field/BaseballScreen'
import {
  PLACEHOLDER_AWAY,
  PLACEHOLDER_HOME
} from '../app/practice/placeholderTeams'
import { endModalAnimations } from './heldSheets'
import { act } from './settledAct'

/** The steps the practice game's suites share, on whatever page mounts it. */

type FieldProps = Parameters<typeof BaseballScreen>[0]
interface Fiber {
  type?: { name?: string } | null
  memoizedProps?: unknown
  child?: Fiber | null
  sibling?: Fiber | null
}

/** The first component so named that `accept` takes, by its props. */
export function mounted<Props>(
  name: string,
  accept: (props: Props) => boolean = () => true
): Props | undefined {
  const within = (fiber: Fiber | null | undefined): Props | undefined => {
    for (let at = fiber; at != null; at = at.sibling) {
      if (at.type?.name === name && accept(at.memoizedProps as Props))
        return at.memoizedProps as Props
      const inside = within(at.child)
      if (inside != null) return inside
    }
    return undefined
  }
  for (const host of document.body.children) {
    const key = Object.keys(host).find(each =>
      each.startsWith('__reactContainer$')
    )
    if (key == null) continue
    const { stateNode } = (
      host as unknown as Record<string, { stateNode: { current: Fiber } }>
    )[key]
    const found = within(stateNode.current)
    if (found != null) return found
  }
  return undefined
}
/** The 3D field draws nothing here: its props are read from React's tree. */
export function screen(): FieldProps {
  return mounted<FieldProps>('BaseballScreen')!
}
export const node = (label: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
export const wait = async (ms = 10): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
export async function press(
  found: HTMLElement | null,
  label: string
): Promise<void> {
  expect(found, label).not.equals(null)
  await act(async () => {
    found!.click()
  })
  // The next sheet opens once the one before has slid away.
  await act(async () => {
    endModalAnimations()
  })
  await wait()
}
/** Presses the control so named; the topmost sheet's, of several. */
export const click = async (label: string): Promise<void> => {
  await press(
    [...document.querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)].at(
      -1
    ) ?? null,
    label
  )
}
export const step = async (run: () => void): Promise<void> => {
  await act(async () => {
    run()
  })
  await wait()
}

export const menu = async (label: string): Promise<void> => {
  await click('Open scoring menu')
  await click(label)
}
/** The first nine visitors bat, in roster order. */
export async function setLineup(): Promise<void> {
  await menu('Set Team Rosters')
  await click('Away Team')
  await click('Lineup')
  for (const entry of PLACEHOLDER_AWAY.roster.slice(0, 9))
    await click(`Add ${entry.shortName} to Lineup`)
  await click('Save Rosters')
}
export const pitcher = PLACEHOLDER_HOME.roster.find(entry =>
  entry.positions.includes('P')
)!
export async function assignPitcher(): Promise<void> {
  await step(() => screen().field.onPlayerTap?.('empty-P'))
  await press(
    document.querySelector<HTMLElement>(
      `[data-testid="Defensive player ${pitcher.gumboId}"]`
    ),
    pitcher.shortName
  )
}
/** Sets what a practice game asks for before its first pitch. */
export async function ready(): Promise<void> {
  await assignPitcher()
  await setLineup()
}
export const pitch = async (
  kind: Parameters<FieldProps['onPitch']>[0]
): Promise<void> => {
  await step(() => {
    screen().onPitch(kind)
  })
}
