import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../e2e/core/result'
import { withReadings } from '../../e2e/rigs/app/appearanceFake'
import { APP_STARTED_BY_LINK, Chat2UI, type NativeVariant } from './chat2Ui'

/** A Chat2UI on `surface` whose device and `open` record what they are asked, in order. */
function coldUi(surface: 'ios' | 'android' | 'web-wide'): {
  ui: Chat2UI
  calls: string[]
} {
  const calls: string[] = []
  const ui = Object.assign(Object.create(Chat2UI.prototype), {
    surface,
    native: surface !== 'web-wide',
    fixture: { appId: 'app.example.test', webUrl: 'https://stack.test/' },
    steps: [],
    device: {
      stopApp: async ({ appId }: { appId: string }) => {
        calls.push('stop ' + appId)
      },
      launchApp: async (args: { appId: string; environment?: object }) => {
        calls.push(
          'launch ' + args.appId + (args.environment == null ? '' : ' env')
        )
      },
      openLink: async ({ link }: { link: string }) => {
        await new Promise(resolve => setTimeout(resolve, 1))
        calls.push('link ' + link)
      }
    },
    open: async (path: string) => {
      calls.push('open ' + path)
    }
  }) as Chat2UI
  return { ui, calls }
}

/** An async callback that records itself only after a real wait. */
const slowly = (calls: string[]) => async () => {
  await new Promise(resolve => setTimeout(resolve, 5))
  calls.push('before')
}

describe('chat2 UI cold open', function () {
  it('awaits an async beforeLaunch between stopping and launching a phone app', async function () {
    const { ui, calls } = coldUi('ios')
    await ui.coldOpen('/chat/cnv_1', slowly(calls))
    expect(calls).deep.equals([
      'stop app.example.test',
      'before',
      'launch app.example.test env',
      'open /chat/cnv_1'
    ])
    expect(ui.steps).to.have.length(1)
    expect(ui.steps[0]).deep.include({
      name: 'Real cold workspace lifecycle',
      platform: 'ios',
      path: '/chat/cnv_1'
    })
  })

  it('awaits about:blank, then the callback, then the app URL in the browser', async function () {
    const { ui, calls } = coldUi('web-wide')
    await ui.coldOpen('/chat/cnv_2', slowly(calls))
    expect(calls).deep.equals([
      'link about:blank',
      'before',
      'link https://stack.test/chat/cnv_2'
    ])
  })

  it('still takes a synchronous beforeLaunch, or none', async function () {
    const { ui, calls } = coldUi('android')
    await ui.coldOpen('/chat', () => {
      calls.push('before')
    })
    await ui.coldOpen('/chat')
    expect(calls).deep.equals([
      'stop app.example.test',
      'before',
      'launch app.example.test',
      'open /chat',
      'stop app.example.test',
      'launch app.example.test',
      'open /chat'
    ])
  })

  it('stops the launch with a rejected beforeLaunch’s error', async function () {
    const { ui, calls } = coldUi('web-wide')
    let failure: unknown
    try {
      await ui.coldOpen('/chat', async () => {
        throw new Error('control refused')
      })
    } catch (error) {
      failure = error
    }
    expect(String(failure)).contains('control refused')
    expect(calls).deep.equals(['link about:blank'])
    expect(ui.steps).deep.equals([])
  })
})

/** A phone's Chat2UI whose composer grows once `nativeVariant` ran. */
function sweptPhone(variant: Partial<NativeVariant>): {
  ui: Chat2UI
  calls: string[]
} {
  const calls: string[] = []
  let height = 40
  const ui = Object.assign(Object.create(Chat2UI.prototype), {
    surface: 'ios',
    native: true,
    fixture: { appId: 'app.example.test', actors: {} },
    steps: [],
    publicBounds: async () => ({ x: 0, y: 0, width: 300, height }),
    visibleMessageBody: async () => undefined,
    visible: async () => true,
    nodes: async () => [],
    returnFromSettings: async () => {
      calls.push('return')
    },
    nativeVariant: async (name: string): Promise<NativeVariant> => {
      calls.push('set ' + name)
      height = 60
      return {
        environment: { before: 'light' },
        leftApp: false,
        restore: async () => {
          calls.push('restore')
          return { after: 'light' }
        },
        ...variant
      }
    }
  }) as Chat2UI
  return { ui, calls }
}

const caught = async (run: Promise<unknown>): Promise<any> =>
  await run.then(
    () => undefined,
    (error: unknown) => error
  )

describe('chat2 UI variant on a phone Mason sets', function () {
  it('sets, sweeps and restores, and keeps what was read', async function () {
    const { ui, calls } = sweptPhone({})
    await ui.variant('dark', async () => {
      calls.push('sweep')
    })
    expect(calls).deep.equals(['set dark', 'sweep', 'restore'])
    expect(ui.steps.at(-1)).deep.include({
      name: 'Accessibility variant',
      variant: 'dark',
      outcome: 'passed',
      environment: { before: 'light' },
      restored: { after: 'light' }
    })
  })

  it('goes back to the app only when the setting left it', async function () {
    const { ui, calls } = sweptPhone({ leftApp: true })
    await ui.variant('large-text', async () => {
      calls.push('sweep')
    })
    expect(calls).deep.equals([
      'set large-text',
      'return',
      'sweep',
      'restore',
      'return'
    ])
  })

  it('restores after a failed sweep, and records the row', async function () {
    const { ui, calls } = sweptPhone({})
    const failure = new Error('the pin is hidden')
    const error = await caught(
      ui.variant('light', async () => {
        throw failure
      })
    )
    expect(error).equals(failure)
    expect(calls.at(-1)).equals('restore')
    expect(ui.steps.at(-1)).deep.include({ restored: { after: 'light' } })
    expect(ui.steps.at(-1)).not.to.have.property('outcome')
  })

  it('records a failed restore, alone or as the cause of a failed sweep', async function () {
    const stuck = new Error('still dark')
    for (const fails of [false, true]) {
      const { ui } = sweptPhone({
        restore: async () => await Promise.reject(stuck)
      })
      const failure = new Error('the pin is hidden')
      const error = await caught(
        ui.variant('dark', async () => {
          if (fails) throw failure
        })
      )
      expect(error).equals(fails ? failure : stuck)
      if (fails) expect(failure.cause).equals(stuck)
      expect(ui.steps.at(-1)).deep.include({
        outcome: 'failed',
        restoreError: 'Error: still dark'
      })
    }
  })

  it('says the app, not the phone, was not brought back', async function () {
    const { ui } = sweptPhone({ leftApp: true })
    const failure = new BlockedError('no such member')
    let returns = 0
    Object.assign(ui, {
      returnFromSettings: async () => {
        if (++returns > 1) throw new Error('it crashed')
      }
    })
    const lines = await withReadings(async () => {
      const error = await caught(
        ui.variant('large-text', async () => {
          throw failure
        })
      )
      expect(error).equals(failure)
    })
    expect(lines).deep.equals([
      'the app was not brought back: Error: it crashed'
    ])
    expect(ui.steps.at(-1)).deep.include({ restored: { after: 'light' } })
    expect(ui.steps.at(-1)).not.to.have.property('restoreError')
  })

  it('records a step Mason could not run as blocked', async function () {
    const { ui } = sweptPhone({})
    const refused = new BlockedError('mason-gap:device-appearance')
    const error = await caught(
      ui.step('Dark sweep', async () => {
        throw refused
      })
    )
    expect(error).equals(refused)
    expect(ui.steps.at(-1)).deep.include({
      name: 'Dark sweep',
      outcome: 'blocked'
    })
  })

  it('fails large text only when a link’s start dropped the size', async function () {
    for (const keeps of [false, true]) {
      const { ui } = sweptPhone({ relaunchKeepsSetting: keeps })
      const error = await caught(
        ui.variant('large-text', async () => {
          ui.steps.push({ name: APP_STARTED_BY_LINK })
        })
      )
      if (keeps) expect(error).equals(undefined)
      else expect(error.message).includes('started again by a link')
    }
  })
})

describe('chat2 UI variant in a browser', function () {
  /** A page that reports the media features CDP last set, unless it is `deaf`. */
  function page(deaf = false): { ui: Chat2UI; sent: unknown[] } {
    const sent: unknown[] = []
    let features: Array<{ name: string; value: string }> = []
    const has = (name: string, value: string): boolean =>
      !deaf && features.some(f => f.name === name && f.value === value)
    const ui = Object.assign(Object.create(Chat2UI.prototype), {
      surface: 'web-wide',
      native: false,
      fixture: {},
      steps: [],
      cdp: {
        send: async (method: string, args: { features?: typeof features }) => {
          if (method !== 'Emulation.setEmulatedMedia') return
          features = args.features ?? []
          sent.push(features.map(f => `${f.name}=${f.value}`))
        }
      },
      dom: async () => ({
        dark: has('prefers-color-scheme', 'dark'),
        motion: has('prefers-reduced-motion', 'reduce'),
        transparency: has('prefers-reduced-transparency', 'reduce')
      })
    }) as Chat2UI
    return { ui, sent }
  }

  it('says a page, not a phone, was not put back', async function () {
    const { ui } = page()
    Object.assign(ui, {
      fixture: { actors: {} },
      cdp: {
        send: async () => {
          throw new Error('the page has gone')
        }
      }
    })
    const lines = await withReadings(async () => {
      const error = await caught(ui.variant('dark', async () => {}))
      expect(error.message).equals('the page has gone')
    })
    expect(lines).deep.equals([
      'the page was not put back: Error: the page has gone'
    ])
  })

  it('sets the page’s media features, reads them back and clears them', async function () {
    for (const name of ['dark', 'light']) {
      const { ui, sent } = page()
      await ui.variant(name, async () => {})
      expect(sent).deep.equals([
        [
          `prefers-color-scheme=${name}`,
          'prefers-reduced-motion=no-preference',
          'prefers-reduced-transparency=no-preference'
        ],
        []
      ])
      expect(ui.steps.at(-1)).deep.include({ outcome: 'passed' })
    }
  })

  it('fails a page that reads otherwise, and clears after a failed sweep', async function () {
    const deaf = page(true)
    const unread = await caught(deaf.ui.variant('dark', async () => {}))
    expect(unread.message).includes('media preferences differ')
    expect(deaf.sent.at(-1)).deep.equals([])
    const { ui, sent } = page()
    const failure = new Error('the pin is hidden')
    expect(
      await caught(
        ui.variant('dark', async () => {
          throw failure
        })
      )
    ).equals(failure)
    expect(sent.at(-1)).deep.equals([])
  })
})
