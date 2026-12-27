import { expect } from 'chai'

import { readHierarchy } from '../app/glassGrowth'
import {
  pillBehind,
  type PillPhone,
  STRIP_WAIT,
  stripShows,
  stripTabs
} from '../app/tabPillPhone'
import { centre, flatten, type HierarchyNode } from '../people/pinnedHeadLogic'

/** What reading the preview's strips asks of the attached phone. */
export interface PreviewPhone extends PillPhone {
  tapOnPoint: (at: { point: string }) => Promise<unknown>
}

// Each with a tab first whose name nothing else on the screen has: the bottom
// bar has a Schedule too.
const PAGES = ['Fairness', 'Schedule']
const OPTIONS = ['Option 2', 'Option 1 · Recommended']

/**
 * Every strip of a schedule preview draws its pill behind the tab chosen: as
 * the preview opens, on Fairness, and back on Schedule, whose filters come
 * anew. It is read from the screen, kept as `file` names it: a chosen tab's
 * words are nearly the page's own colour, so with no pill behind them nobody
 * can read them, though the phone still says that the tab is selected.
 */
export async function previewPillsShow(
  phone: PreviewPhone,
  divisions: string[],
  file: (strip: string) => string,
  wait = STRIP_WAIT
): Promise<void> {
  const nodes = async (): Promise<HierarchyNode[]> =>
    flatten(await readHierarchy<HierarchyNode>(phone))
  const shows = async (
    strip: string,
    names: string[],
    chosen: string[]
  ): Promise<void> => {
    await stripShows(phone, names, wait)
    const pill = await pillBehind(phone, names, file(strip))
    expect(chosen, `${strip}: the tab with the pill`).includes(pill)
  }
  const turnTo = async (page: string): Promise<void> => {
    const tab = stripTabs(await nodes(), PAGES).find(at => at.name === page)
    if (tab == null) throw new Error(`the preview has no ${page} tab`)
    await phone.tapOnPoint({ point: centre(tab.box) })
  }
  const schedule = async (when: string): Promise<void> => {
    await shows(`${when}-pages`, PAGES, ['Schedule'])
    const filters = ['All divisions', ...divisions]
    await shows(`${when}-divisions`, filters, ['All divisions'])
    // A run with one way to place its games offers no other.
    if (stripTabs(await nodes(), OPTIONS).length === OPTIONS.length)
      await shows(`${when}-options`, OPTIONS, [OPTIONS[1]])
  }
  await schedule('opened')
  await turnTo('Fairness')
  await shows('fairness-pages', PAGES, ['Fairness'])
  // It has the first division chosen, whichever that is.
  await shows('fairness-divisions', divisions, divisions)
  await turnTo('Schedule')
  await schedule('back')
}
