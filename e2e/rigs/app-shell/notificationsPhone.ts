import { expect } from 'chai'

import {
  belowHeader,
  highest,
  idsWith,
  percentOf,
  replaced,
  scaleOf,
  screenOf
} from './longListsLogic'
import { all, pause, settled, tapAt } from './longListsPhone'
import { titleDrawn } from './titleDrawn'

/** What a finger moves, in points, before a page starts to follow it. */
const TOUCH_SLOP = 10
/** How far, in points, a pill may stand from just below the header and be clear of it. */
const PILL_ROOM = 10
/** What the id of every notice's card starts with. */
export const NOTICE_ROW = 'notification-row-'

export interface NotificationsOn {
  /** Where the screen's title is drawn. */
  title: () => Promise<'page' | 'header' | 'both' | 'none'>
  /** How far, in points, the pills stand from just below the header. */
  pills: () => Promise<number>
  /** Presses `mode`'s pill where it is drawn. */
  press: (mode: string) => Promise<void>
  /** Presses `mode`'s pill, and waits for its rows in place of those shown. */
  change: (mode: string) => Promise<void>
  /**
   * Scrolls from the top far enough for the title to go under the header, and
   * no farther than leaves the pills clear of it: a press on one under the
   * header opens nothing. Answers where the pills then stand.
   */
  scrollTitleAway: () => Promise<number>
}

/** Notifications, open on the phone `m`. */
export function notificationsOn(m: any): NotificationsOn {
  const title: NotificationsOn['title'] = async () => {
    const nodes = await settled(m)
    return titleDrawn(await m.screenshot(), nodes, 'Notifications')
  }
  const pills = async (): Promise<number> => {
    const nodes = await settled(m)
    return belowHeader(nodes, 'History') / scaleOf(nodes)
  }
  const press = async (mode: string): Promise<void> => {
    await tapAt(m, highest(await settled(m), mode)!.bounds!)
  }
  return {
    title,
    pills,
    press,
    change: async mode => {
      const before = idsWith(await settled(m), NOTICE_ROW)
      await press(mode)
      for (
        let read = 0;
        !replaced(before, idsWith(await all(m), NOTICE_ROW));
        read++
      ) {
        expect(read, `reads before ${mode} opened`).lessThan(20)
        await pause(500)
      }
    },
    scrollTitleAway: async () => {
      const top = await settled(m)
      const screen = screenOf(top)
      const from = screen.y + screen.height * 0.62
      const by = belowHeader(top, 'History') + TOUCH_SLOP * scaleOf(top)
      await m.swipe({
        start: percentOf(screen.width / 2, from, screen),
        end: percentOf(screen.width / 2, from - by, screen),
        duration: 900
      })
      expect(await title(), 'scrolled').equals('header')
      const place = await pills()
      expect(place, 'the pills, from their place below the header').within(
        -PILL_ROOM,
        PILL_ROOM
      )
      return place
    }
  }
}
