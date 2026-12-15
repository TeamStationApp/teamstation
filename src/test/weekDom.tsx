import { expect } from 'chai'
import { act } from 'react'

import {
  WeekScheduleBlocks,
  type WeekScheduleBlocksProps
} from '../app/components/WeekScheduleBlocks'
import { settle } from './gameFormDom'

/**
 * The steps the host suites share to drive the week of schedule blocks, each
 * week found by its label, so a screen with several weeks can tell them
 * apart: the day button `<label>: Monday`, the fields `<label>: Monday
 * starts` and `ends`, and the block `<label>: Monday, 9:00 AM to 5:00 PM`.
 */

function dayButton(label: string, day: string): HTMLElement {
  const button = document.querySelector<HTMLElement>(
    `[role="switch"][aria-label="${label}: ${day}"]`
  )
  expect(button, `${label}: ${day}`).not.equals(null)
  return button!
}

/** A day's start or end field. */
export function weekField(
  label: string,
  day: string,
  role: 'starts' | 'ends'
): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>(
    `input[aria-label="${label}: ${day} ${role}"]`
  )
  expect(input, `${label}: ${day} ${role}`).not.equals(null)
  return input!
}

/** Whether a week with this label is on the page. */
export function hasWeek(label: string): boolean {
  return (
    document.querySelector(`[role="switch"][aria-label="${label}: Monday"]`) !=
    null
  )
}

/** Whether a day is on. */
export function dayOn(label: string, day: string): boolean {
  return dayButton(label, day).getAttribute('aria-checked') === 'true'
}

/** Whether a day's button can be pressed. */
export function dayLocked(label: string, day: string): boolean {
  return dayButton(label, day).getAttribute('aria-disabled') === 'true'
}

/** A day's times as its block reads them: `9:00 AM to 5:00 PM`. */
export function dayHours(label: string, day: string): string {
  const prefix = `${label}: ${day}, `
  const block = [
    ...document.querySelectorAll<HTMLElement>('[role="img"][aria-label]')
  ].find(node => node.getAttribute('aria-label')!.startsWith(prefix))
  expect(block, prefix).not.equals(undefined)
  return block!.getAttribute('aria-label')!.slice(prefix.length)
}

/** The week's root, `week-schedule-blocks`. */
function weekRoot(label: string): HTMLElement {
  const root = dayButton(label, 'Monday').closest<HTMLElement>(
    '[data-testid="week-schedule-blocks"]'
  )
  expect(root, label).not.equals(null)
  return root!
}

/** Whether the week reads busy: a burst pending or its save unanswered. */
export function weekBusy(label: string): boolean {
  return weekRoot(label).getAttribute('aria-busy') === 'true'
}

interface Fiber {
  type: unknown
  /** The memo itself, where `type` is the component it wraps. */
  elementType: unknown
  memoizedProps: Record<string, unknown> | null
  child: Fiber | null
  sibling: Fiber | null
}

/**
 * The props last committed to each component `matches` picks, in tree order,
 * read from the current tree of the root around the week labelled `label`,
 * since a node's own fiber can be a render behind. A memo that held keeps
 * its props object, so a test tells a component drawn again by its props'
 * identity.
 */
export function committedProps(
  label: string,
  matches: (
    fiber: Pick<Fiber, 'elementType'>,
    props: Record<string, unknown>
  ) => boolean
): Array<Record<string, unknown>> {
  return committedPropsAround(weekRoot(label), matches)
}

/** `committedProps`, read from the root around any element it holds. */
export function committedPropsAround(
  element: Element,
  matches: (
    fiber: Pick<Fiber, 'elementType'>,
    props: Record<string, unknown>
  ) => boolean
): Array<Record<string, unknown>> {
  let host: Element | null = element
  let key: string | undefined
  while (host != null) {
    key = Object.keys(host).find(name => name.startsWith('__reactContainer'))
    if (key != null) break
    host = host.parentElement
  }
  expect(host, 'the React root').not.equals(null)
  const top = (
    host as unknown as Record<string, { stateNode: { current: Fiber } }>
  )[key!]
  const found: Array<Record<string, unknown>> = []
  const stack: Fiber[] = [top.stateNode.current]
  while (stack.length > 0) {
    const fiber = stack.pop()!
    // A text node's props are its text.
    if (
      typeof fiber.memoizedProps === 'object' &&
      fiber.memoizedProps != null &&
      matches(fiber, fiber.memoizedProps)
    )
      found.push(fiber.memoizedProps)
    if (fiber.sibling != null) stack.push(fiber.sibling)
    if (fiber.child != null) stack.push(fiber.child)
  }
  return found
}

/** The props the host gave each week labelled `label`, in page order. */
export function weeksProps(label: string): WeekScheduleBlocksProps[] {
  return committedProps(
    label,
    (fiber, props) =>
      fiber.elementType === WeekScheduleBlocks && props.label === label
  ) as unknown as WeekScheduleBlocksProps[]
}

/** The props the host gave the (first) week labelled `label`. */
export function weekProps(label: string): WeekScheduleBlocksProps {
  const [props] = weeksProps(label)
  if (props == null) throw new Error(`No week labelled ${label}`)
  return props
}

type Scroller = HTMLElement & {
  scrollResponderScrollNativeHandleToKeyboard: (...args: unknown[]) => void
}

/** The screen's scroll view: the nearest around the week. */
function pageOf(label: string): Scroller {
  let page = weekRoot(label).parentElement
  while (
    page != null &&
    !('scrollResponderScrollNativeHandleToKeyboard' in page)
  )
    page = page.parentElement
  expect(page, 'the screen’s scroll view').not.equals(null)
  return page as Scroller
}

/**
 * The screen's scroll view scrolls, as a browser scrolls it to bring a field
 * that took the focus into view.
 */
export async function scrollPage(label: string): Promise<void> {
  const page = pageOf(label)
  await act(async () => {
    page.dispatchEvent(new window.Event('scroll'))
  })
  await settle(10)
}

/**
 * Presses Tab in the focused field: true when the week took the key, its
 * default prevented.
 */
export async function pressTab(): Promise<boolean> {
  const field = document.activeElement as HTMLElement
  let prevented = false
  await act(async () => {
    prevented = !field.dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true
      })
    )
  })
  // Past the select-all a tick after focus.
  await settle(10)
  return prevented
}

/**
 * What the week's `scrollToKeyboard` asks of the screen's scroll view, the
 * nearest around the week, for Monday's start field: each
 * `scrollResponderScrollNativeHandleToKeyboard` call's arguments.
 */
export async function keyboardScrolls(label: string): Promise<unknown[][]> {
  const scroller = pageOf(label)
  const calls: unknown[][] = []
  const was = scroller.scrollResponderScrollNativeHandleToKeyboard
  scroller.scrollResponderScrollNativeHandleToKeyboard = (...args) => {
    calls.push(args)
  }
  try {
    const scroll = weekProps(label).scrollToKeyboard
    expect(scroll, `${label} scrollToKeyboard`).not.equals(undefined)
    // The DOM's input stands in for the native one the week hands over.
    const input = weekField(label, 'Monday', 'starts') as unknown as Parameters<
      NonNullable<WeekScheduleBlocksProps['scrollToKeyboard']>
    >[0]
    scroll!(input, 16)
    await settle(10)
  } finally {
    scroller.scrollResponderScrollNativeHandleToKeyboard = was
  }
  return calls
}

/** Turns a day on or off with its day button. */
export async function toggleDay(label: string, day: string): Promise<void> {
  const button = dayButton(label, day)
  await act(async () => {
    button.click()
  })
  await settle(0)
}

/**
 * Focuses a day's field and types `text` into it, leaving it focused, as a
 * phone leaves it when the next tap lands elsewhere.
 */
export async function typeTime(
  label: string,
  day: string,
  role: 'starts' | 'ends',
  text: string
): Promise<void> {
  const input = weekField(label, day, role)
  await act(async () => {
    input.focus()
  })
  // Past the select-all a tick after focus.
  await settle(10)
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, text)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

/** Moves the focus off the week, which asks its burst's save. */
export async function leaveWeek(): Promise<void> {
  await act(async () => {
    ;(document.activeElement as HTMLElement | null)?.blur()
  })
  // Past the tick in which another of the week's fields could take focus.
  await settle(10)
}

/**
 * Sets a day's times by typing them, turning the day on first when it is
 * off, then leaves the week, so its save is asked.
 */
export async function setHours(
  label: string,
  day: string,
  start: string,
  end: string
): Promise<void> {
  if (!dayOn(label, day)) await toggleDay(label, day)
  await typeTime(label, day, 'starts', start)
  await typeTime(label, day, 'ends', end)
  await leaveWeek()
}
