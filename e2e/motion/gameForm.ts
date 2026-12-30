import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { ElementHandle } from 'puppeteer'

import type { JobPage, MotionJob, MotionStep } from '../core/motionCli'

/**
 * A motion job (`npm run -s motion-check -- e2e/motion/gameForm.ts`): what a
 * forfeit and its undo change in Game Settings, the same page for somebody
 * who may only forfeit, and the settings gear coming and going on a game's
 * page. It bundles those screens over a fake client (`gameFormScreens.tsx`)
 * and opens them from the disk, so it needs no stack, and removes the bundle
 * as the process ends. `GAME_FORM_SCREENS=form,only,parts,counts,pill,gear` runs only those.
 */
const out = mkdtempSync(join(tmpdir(), 'game-form-'))
process.once('exit', () => {
  rmSync(out, { recursive: true, force: true })
})
const bundled = spawnSync(
  process.execPath,
  [join(__dirname, 'bundle.mjs'), join(__dirname, 'gameFormScreens.tsx'), out],
  { stdio: 'inherit' }
)
if (bundled.status !== 0) throw new Error('the screens did not bundle')
const url = pathToFileURL(join(out, 'index.html')).href

// The functions a page runs hold no `??` or `?.`: they reach it as built, whose
// helpers for those are not there.

/** The topmost control of this name that is not leaving. */
async function control(
  page: JobPage,
  name: string
): Promise<ElementHandle<HTMLElement>> {
  const found = await page.waitForFunction(
    (wanted: string) =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          '[role="button"], [role="switch"], [role="radio"]'
        )
      )
        .filter(
          node =>
            node.closest('[aria-hidden="true"]') === null &&
            node.getClientRects().length > 0
        )
        .reverse()
        .find(node => {
          const label = node.getAttribute('aria-label')
          if (label !== null) return label === wanted
          return node.textContent === wanted
        }),
    { polling: 50, timeout: 5000 },
    name
  )
  return found.asElement() as ElementHandle<HTMLElement>
}
async function click(page: JobPage, name: string): Promise<void> {
  const node = await control(page, name)
  await node.evaluate(element => {
    element.click()
  })
}
const wait = async (page: JobPage, ms: number): Promise<void> => {
  await page.evaluate(
    async (time: number) =>
      await new Promise(resolve => setTimeout(resolve, time)),
    ms
  )
}
type Server = Window['server']
/** Sets one of the page's switches (`window.server`). */
async function set(
  page: JobPage,
  name: 'refuse' | 'failing' | 'hold',
  on: boolean
): Promise<void> {
  await page.evaluate(
    (key: string, value: boolean) => {
      ;(window.server as unknown as Record<string, boolean>)[key] = value
    },
    name,
    on
  )
}
/** Calls one of them. */
async function call(
  page: JobPage,
  name: Extract<keyof Server, 'release' | 'allow' | 'offline'>,
  on = true
): Promise<void> {
  await page.evaluate(
    (key: string, value: boolean) => {
      ;(window.server as unknown as Record<string, (given: boolean) => void>)[
        key
      ](value)
    },
    name,
    on
  )
}

/** A phone's width, and tall enough for the whole of Game Settings. */
const PHONE = { width: 390, height: 2400 }
const SHEET = ['[dialog]']

/** The first step of a page opens it, its answers held until `act`. */
const loading = (query: string, label: string): MotionStep => ({
  label,
  prepare: async page => {
    await page.setViewport(PHONE)
    await page.goto(`${url}?screen=${query}&hold=1`)
    await page.waitForFunction(() => typeof window.server === 'object')
    await wait(page, 300)
  },
  act: async page => {
    await call(page, 'release')
    await control(page, 'Forfeit by Demo Hawks')
  }
})

/** A forfeit or its undo, from the sheet's button to the page at rest. */
const confirmed = (
  label: string,
  opener: string,
  confirm: string,
  before?: (page: JobPage) => Promise<void>
): MotionStep => ({
  label,
  ignore: SHEET,
  prepare: async page => {
    await before?.(page)
    await click(page, opener)
    await control(page, confirm)
    await wait(page, 600)
  },
  act: async page => {
    await click(page, confirm)
  }
})
const HAWKS = 'Forfeit by Demo Hawks'
const YES = 'Confirm forfeit by Demo Hawks'
const UNDO = 'Undo forfeit'

/** What both pages do, from their loading line on. */
const forfeits = (screen: 'form' | 'only'): MotionStep[] => [
  loading(screen, `${screen}: the loading line to the page`),
  {
    label: `${screen}: the confirmation rises`,
    ignore: SHEET,
    act: async page => {
      await click(page, HAWKS)
    }
  },
  {
    label: `${screen}: a refused forfeit's error line`,
    ignore: SHEET,
    prepare: async page => {
      await set(page, 'refuse', true)
    },
    act: async page => {
      await click(page, YES)
    }
  },
  {
    label: `${screen}: the confirmation leaves`,
    ignore: SHEET,
    act: async page => {
      await click(page, 'Cancel')
    }
  },
  confirmed(`${screen}: one team forfeits`, HAWKS, YES),
  confirmed(`${screen}: its undo`, UNDO, UNDO),
  confirmed(
    `${screen}: both teams forfeit`,
    'Forfeit by both teams',
    'Confirm forfeit by both teams'
  ),
  confirmed(
    `${screen}: its undo, whose refresh fails`,
    UNDO,
    UNDO,
    async page => {
      await set(page, 'failing', true)
    }
  ),
  {
    label: `${screen}: Reload reads again`,
    prepare: async page => {
      await set(page, 'failing', false)
    },
    act: async page => {
      await click(page, 'Reload game settings')
    }
  },
  {
    label: `${screen}: offline`,
    prepare: async page => {
      // A read the page has no answer for may have said so already.
      await call(page, 'offline', false)
      await wait(page, 800)
    },
    act: async page => {
      await call(page, 'offline', true)
    }
  },
  {
    label: `${screen}: back online`,
    act: async page => {
      await call(page, 'offline', false)
    }
  },
  confirmed(`${screen}: the section leaves`, HAWKS, YES, async page => {
    await call(page, 'allow', false)
  })
]

/** The form's own parts that come, go or swap, besides the forfeit. */
const PARTS: MotionStep[] = [
  loading('form&played=1', 'parts: the loading line to a game with plays'),
  {
    label: 'parts: a field chosen',
    ignore: SHEET,
    prepare: async page => {
      await click(page, 'Field: none chosen')
      await control(page, 'Demo Park, 1 Demo Way, Demo City')
      await wait(page, 600)
    },
    act: async page => {
      await click(page, 'Demo Park, 1 Demo Way, Demo City')
    }
  },
  {
    label: 'parts: the field cleared',
    act: async page => {
      await click(page, 'Clear field')
    }
  },
  {
    label: 'parts: the sides swap',
    prepare: async page => {
      // As it loaded: a swap alone is what asks about its plays.
      await page.goto(`${url}?screen=form&played=1`)
      await control(page, 'Swap home and away')
      await wait(page, 800)
    },
    act: async page => {
      await click(page, 'Swap home and away')
    }
  },
  {
    label: 'parts: the reset warning, and Reset and Swap',
    act: async page => {
      await click(page, 'Save')
    }
  },
  {
    label: 'parts: the sides swap back, the warning gone',
    act: async page => {
      await click(page, 'Swap home and away')
    }
  },
  {
    label: 'parts: the Withdraw card opens',
    act: async page => {
      await click(page, 'Withdraw Demo Hawks')
    }
  },
  {
    label: 'parts: the Withdraw card closes',
    act: async page => {
      await click(page, 'Keep game')
    }
  }
]

/** Counts in, whose move spins, is refused, and then goes through. */
const COUNTS: MotionStep[] = [
  loading('form', 'counts: the loading line to the page'),
  {
    label: 'counts: a move on its way',
    prepare: async page => {
      await set(page, 'hold', true)
      await set(page, 'refuse', true)
    },
    act: async page => {
      await click(page, 'Counts in Demo South')
    }
  },
  {
    label: 'counts: the move is refused',
    act: async page => {
      await call(page, 'release')
    }
  },
  {
    label: 'counts: the next try takes the line away',
    act: async page => {
      await click(page, 'Counts in Demo South')
    }
  }
]

/** Past the least time the app leaves between two reads of a screen. */
const READ_AGAIN_MS = 3300

/** A finished game's pill, as a forfeit arrives and is taken back. */
const award = (
  given: 'forfeit' | 'doubleForfeit' | null,
  label: string,
  prepare?: MotionStep['prepare']
): MotionStep => ({
  label: `pill: ${label}`,
  prepare: async page => {
    await prepare?.(page)
    await wait(page, READ_AGAIN_MS)
  },
  act: async page => {
    await page.evaluate(what => {
      window.server.award(what)
    }, given)
  }
})
const PILL: MotionStep[] = [
  award('forfeit', 'one team forfeits', async page => {
    await page.setViewport({ width: 390, height: 844 })
    await page.goto(`${url}?screen=game&game=final`)
    await control(page, 'Event settings')
  }),
  award('doubleForfeit', 'both teams forfeit'),
  award(null, 'the forfeit is undone')
]

/** The gear on one kind of game, coming and going. */
const gear = (kind: string, label: string): MotionStep[] => [
  {
    label: `gear: arrives on ${label}`,
    prepare: async page => {
      await page.setViewport({ width: 390, height: 844 })
      await page.goto(`${url}?screen=game&game=${kind}`)
      await control(page, 'Event settings')
      await call(page, 'allow', false)
      await wait(page, 800)
    },
    act: async page => {
      await call(page, 'allow', true)
    }
  },
  {
    label: `gear: leaves ${label}`,
    act: async page => {
      await call(page, 'allow', false)
    }
  }
]

const STEPS: Record<string, MotionStep[]> = {
  form: forfeits('form'),
  only: forfeits('only'),
  parts: PARTS,
  counts: COUNTS,
  pill: PILL,
  gear: [
    ...gear('final', 'a finished game with an arrival time'),
    ...gear('live', 'a live game'),
    ...gear('unscheduled', 'a game with no start time'),
    ...gear('event', 'an event whose title wraps')
  ]
}
const asked = process.env.GAME_FORM_SCREENS?.split(',')

const job: MotionJob = {
  url: `${url}?screen=form`,
  viewport: PHONE,
  // Past the wait for an answer (`ANSWER_MS`), twice: the forfeit, the refresh.
  quietMs: 700,
  stripAlways: true,
  steps: Object.entries(STEPS).flatMap(([name, steps]) =>
    asked == null || asked.includes(name) ? steps : []
  )
}

export default job
