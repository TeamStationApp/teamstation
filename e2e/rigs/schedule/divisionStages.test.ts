import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { describe, it } from 'mocha'

import { BlockedError } from '../../core/result'
import {
  api,
  apiCall,
  cellSelected,
  cellTyped,
  centerOnPhone,
  cssString,
  EXAMPLE_PARK_POINT,
  FIELD_ONE_PIN,
  fieldValue,
  fillLabel,
  flatten,
  labelCss,
  labelled,
  labelText,
  literal,
  markLast,
  must,
  nodesOf,
  openedPreview,
  openStageApp,
  openStageWeb,
  pageHolds,
  pageText,
  refuseLocation,
  sqlRows,
  stageNames,
  stagePaths,
  stageWorld,
  storedPin,
  storedSettings,
  TAP_MARK,
  tapLabel,
  tapLast,
  tapText
} from './divisionStages'

const noSleep = async (): Promise<void> => {}

/** The world's manifest for one seed, with the `park` stage's ids. */
function manifest(): any {
  return {
    world: 'auto-scheduler-division',
    nonce: 'n1',
    accounts: { parkAdmin: { email: 'a', password: 'p' } },
    ids: {
      parkLeague: 'lea_1',
      parkSeason: 'szn_1',
      parkDivision: 'sea_1',
      parkPlayoffs: 'sea_2',
      parkG1: 'gam_1',
      parkVenue: 'ven_1',
      parkTeamHawks: 'tem_1',
      harborVenue: 'ven_h',
      harborDiamond: 'fld_h'
    }
  }
}

/**
 * A page on a JSDOM document: `evaluate` and `waitForFunction` run their
 * callbacks with the document, window and location as globals, as a page
 * would, and `waitForFunction` tries a few times before it gives up.
 */
function pageOn(html: string, url = 'https://e2e.example.test/'): any {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { url })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {
    get(this: HTMLElement) {
      return this.textContent
    }
  })
  const run = async (fn: any, args: unknown[]): Promise<any> => {
    // The unit runner's DOM setup defines these globals read-only (but
    // configurable), so each is redefined and its descriptor put back.
    const keys = ['document', 'window', 'location', 'HTMLInputElement']
    const saved = keys.map(key =>
      Object.getOwnPropertyDescriptor(globalThis, key)
    )
    const values: Record<string, unknown> = {
      document: dom.window.document,
      window: dom.window,
      location: dom.window.location,
      HTMLInputElement: dom.window.HTMLInputElement
    }
    for (const key of keys)
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value: values[key]
      })
    try {
      return await fn(...args)
    } finally {
      keys.forEach((key, i) => {
        const descriptor = saved[i]
        if (descriptor == null) Reflect.deleteProperty(globalThis, key)
        else Object.defineProperty(globalThis, key, descriptor)
      })
    }
  }
  return {
    dom,
    evaluate: async (fn: any, ...args: unknown[]) => await run(fn, args),
    waitForFunction: async (fn: any, _options: unknown, ...args: unknown[]) => {
      for (let attempt = 0; attempt < 3; attempt++)
        if ((await run(fn, args)) === true) return true
      throw new Error('waitForFunction timed out')
    }
  }
}

/** A web session on a page, whose maestro-d calls are recorded. */
function webOn(page: any): { web: any; calls: Array<[string, unknown]> } {
  const calls: Array<[string, unknown]> = []
  const record =
    (name: string) =>
    async (value: unknown): Promise<void> => {
      calls.push([name, value])
    }
  return {
    web: {
      page,
      m: {
        openLink: record('openLink'),
        tapOn: record('tapOn'),
        inputText: async (value: { text: string; css: string }) => {
          calls.push(['inputText', value])
          const input = page.dom.window.document.querySelector('input')
          if (input != null) input.value = value.text
        }
      }
    },
    calls
  }
}

describe('divisionStages', () => {
  it('names a stage as the world does', () => {
    const names = stageNames('n1', 'fields')
    expect(names).deep.include({
      league: 'Fields League n1',
      regular: 'Regular n1',
      playoffs: 'Playoffs n1',
      park: 'Example Park n1',
      harbor: 'Harbor Field n1'
    })
    expect(names.team('Hawks')).equals('Hawks n1')
    expect(FIELD_ONE_PIN).deep.equals({
      latitude: 40.0212,
      longitude: -75.2191
    })
    expect(EXAMPLE_PARK_POINT.latitude).equals(40.02)
  })

  it('reads a stage off the manifest, and names an id it lacks', () => {
    const world = stageWorld(manifest(), 'park')
    expect(world.admin).equals('parkAdmin')
    expect(world.ids).deep.include({
      league: 'lea_1',
      division: 'sea_1',
      playoffs: 'sea_2',
      g1: 'gam_1',
      venue: 'ven_1',
      field: undefined,
      harborDiamond: 'fld_h'
    })
    expect(world.ids.team('Hawks')).equals('tem_1')
    expect(() => world.ids.team('Owls')).throws('no parkTeamOwls id')
    expect(() => stageWorld(manifest(), 'setup')).throws('no setupLeague id')
  })

  it('insists on an id a scenario needs', () => {
    expect(must('x', 'venue')).equals('x')
    expect(() => must(undefined, 'venue')).throws('no venue')
    expect(() => must('', 'venue')).throws('no venue')
  })

  it('writes selectors that match text and labels whole', () => {
    expect(literal('Why? (1+1) · $5 [a]')).equals(
      'Why\\? \\(1\\+1\\) · \\$5 \\[a\\]'
    )
    expect(cssString('say "hi" \\')).equals('"say \\"hi\\" \\\\"')
    expect(labelCss('Add field')).equals(
      '[aria-label="Add field"]:not([aria-hidden="true"] *)'
    )
  })

  it('knows the pages a stage visits', () => {
    const paths = stagePaths(stageWorld(manifest(), 'park').ids)
    expect(paths.season).equals('/seasons/szn_1')
    expect(paths.scheduler).equals('/groups/league/lea_1/scheduler')
    expect(paths.division('sea 2')).equals(
      '/groups/league/lea_1/scheduler/divisions/sea%202'
    )
    expect(paths.fieldManager).equals('/groups/league/lea_1/scheduler/fields')
    expect(paths.venue).equals('/venues/ven_1')
    expect(paths.field).equals('/venues/ven_1/fields/')
    expect(paths.gameInfo).equals('/games/gam_1?tab=info')
  })

  it('opens a stage on the web, signed in as its admin', async () => {
    const calls: unknown[] = []
    const web = {
      m: {
        openLink: async (value: unknown) => {
          calls.push(value)
        }
      }
    }
    const ctx: any = {
      stack: { origin: 'https://stack.example.test' },
      fixture: async (name: string) => {
        calls.push(name)
        return manifest()
      },
      browser: async (size: unknown, emulation: unknown) => {
        calls.push([size, emulation])
        return web
      },
      signIn: async (role: string) => {
        calls.push(role)
      }
    }
    const opened = await openStageWeb(ctx, 'park', {
      emulation: { timeZone: 'UTC' }
    })
    await opened.visit('/x')
    expect(calls).deep.equals([
      'auto-scheduler-division',
      [{ width: 402, height: 874 }, { timeZone: 'UTC' }],
      { link: 'https://stack.example.test/' },
      'parkAdmin',
      { link: 'https://stack.example.test/x' }
    ])
    expect(opened.names.park).equals('Example Park n1')
  })

  it('calls the API from the signed-in page', async () => {
    const page = pageOn('')
    const sent: unknown[] = []
    const g = globalThis as any
    const fetchBefore = g.fetch
    g.fetch = async (url: string, init: any) => {
      sent.push([url, init])
      const fail = url.endsWith('/fail')
      return {
        status: fail ? 500 : 200,
        text: async () => (url.endsWith('/empty') ? '' : '{"ok":true}')
      }
    }
    try {
      const { web } = webOn(page)
      expect(await apiCall(web, 'GET', '/empty')).deep.equals({
        status: 200,
        body: null
      })
      expect(await api(web, 'PUT', '/x', { a: 1 })).deep.equals({ ok: true })
      let error: Error | undefined
      await api(web, 'GET', '/fail').catch((thrown: unknown) => {
        error = thrown as Error
      })
      expect(error?.message).equals('GET /fail: 500 {"ok":true}')
    } finally {
      g.fetch = fetchBefore
    }
    expect(sent[0]).deep.equals([
      '/api/v1/empty',
      { method: 'GET', credentials: 'include' }
    ])
    expect(sent[1]).deep.equals([
      '/api/v1/x',
      {
        method: 'PUT',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: '{"a":1}'
      }
    ])
  })

  it('reads the stack database, or blocks without its route', async () => {
    const asked: unknown[] = []
    const ctx: any = {
      stack: {
        control: {
          sql: async (text: string, values: unknown[]) => {
            asked.push([text, values])
            return { rows: [{ a: 1 }], rowCount: 1 }
          }
        }
      }
    }
    expect(await sqlRows(ctx, 'select 1')).deep.equals([{ a: 1 }])
    expect(asked).deep.equals([['select 1', []]])
    let error: unknown
    await sqlRows({ stack: {} } as any, 'select 1').catch((thrown: unknown) => {
      error = thrown
    })
    expect(error).instanceOf(BlockedError)
  })

  it('reads text, labels and open cells off the page', async () => {
    const page = pageOn(
      '<div aria-label="Row A">Row A text</div>' +
        '<div aria-hidden="true"><div aria-label="Hidden">x</div></div>' +
        '<input aria-label="Edit Division Game" value="90">' +
        '<input aria-label="Name" value="">'
    )
    const { web } = webOn(page)
    expect(await pageText(web)).includes('Row A text')
    await pageHolds(web, 'Row A')
    await labelled(web, 'Row A')
    await labelled(web, 'Hidden', false)
    expect(await labelText(web, 'Row A')).equals('Row A text')
    expect(await labelText(web, 'Hidden')).equals(null)
    expect(await fieldValue(web, 'Edit Division Game')).equals('90')
    expect(await fieldValue(web, 'Nothing')).equals(null)
    const input = page.dom.window.document.querySelector('input')
    input.focus()
    input.setSelectionRange(0, 2)
    await cellSelected(web, 'Division Game', '90')
    await cellTyped(web, 'Division Game', '90')
    let error: Error | undefined
    await cellSelected(web, 'Division Game', '100').catch((thrown: unknown) => {
      error = thrown as Error
    })
    expect(error?.message).equals('waitForFunction timed out')
  })

  it('taps the last match outside a hidden scene', async () => {
    const page = pageOn(
      '<div role="button" aria-label="Add field">addAdd field</div>' +
        '<div aria-hidden="true"><div role="button">Add field</div></div>' +
        '<div role="button" aria-disabled="true">Add field</div>' +
        '<div role="button" id="last">Add field</div>' +
        '<div role="tab" id="tab">Venue hours</div>'
    )
    const { web, calls } = webOn(page)
    const document = page.dom.window.document
    await tapText(web, 'Add field')
    expect(document.querySelector(`[${TAP_MARK}]`).id).equals('last')
    await tapLabel(web, 'Add field')
    expect(document.querySelectorAll(`[${TAP_MARK}]`)).length(1)
    expect(
      document.querySelector(`[${TAP_MARK}]`).getAttribute('aria-label')
    ).equals('Add field')
    expect(await markLast(web, '[role="tab"]')).equals(true)
    expect(document.querySelector(`[${TAP_MARK}]`).id).equals('tab')
    expect(calls).deep.equals([
      ['tapOn', { css: `[${TAP_MARK}="tap"]`, timeout: 15000 }],
      ['tapOn', { css: `[${TAP_MARK}="tap"]`, timeout: 15000 }]
    ])
    let error: Error | undefined
    await tapLast(web, '[role="link"]', 'Nope', 0, noSleep).catch(
      (thrown: unknown) => {
        error = thrown as Error
      }
    )
    expect(error?.message).equals('Nothing to tap: [role="link"] named Nope')
    error = undefined
    let waits = 0
    await tapLast(web, '[role="link"]', undefined, 50, async () => {
      waits++
      await new Promise(resolve => setTimeout(resolve, 30))
    }).catch((thrown: unknown) => {
      error = thrown as Error
    })
    expect(waits).greaterThan(0)
    expect((error as Error | undefined)?.message).equals(
      'Nothing to tap: [role="link"] named (any)'
    )
  })

  it('fills a field, clearing it first when it holds something', async () => {
    const empty = pageOn('<input aria-label="Year" value="">')
    const first = webOn(empty)
    await fillLabel(first.web, 'Year', '2027')
    expect(first.calls.map(([name]) => name)).deep.equals([
      'tapOn',
      'inputText'
    ])
    const held = pageOn('<input aria-label="Year" value="2026">')
    const second = webOn(held)
    second.web.m.tapOn = async (value: any) => {
      second.calls.push(['tapOn', value])
      if (value.text != null)
        held.dom.window.document.querySelector('input').value = ''
    }
    await fillLabel(second.web, 'Year', '2027')
    expect(second.calls.map(([name]) => name)).deep.equals([
      'tapOn',
      'tapOn',
      'tapOn',
      'inputText'
    ])
    expect(second.calls[1][1]).deep.equals({
      text: 'Clear Year',
      role: 'button',
      timeout: 15000
    })
  })

  it('answers the preview a build opened', async () => {
    const page = pageOn(
      '',
      'https://e2e.example.test/groups/league/l/scheduler/previews/pre%201'
    )
    expect(await openedPreview(webOn(page).web)).equals('pre 1')
  })

  it('reads stored settings and pins off the database', async () => {
    const rows: Array<Array<Record<string, unknown>>> = [
      [
        {
          game_minutes: 90,
          buffer_minutes: 10,
          regular_games: 4,
          exhibition_games: 1,
          field_size: '50/70',
          max_games_on_weekdays: 200,
          max_games_on_weekend: 200,
          field_ids: ['f'],
          windows: '[{"from":"2027-03-01","hours":[]}]'
        }
      ],
      [
        {
          game_minutes: '90',
          buffer_minutes: '10',
          regular_games: '4',
          exhibition_games: '1',
          field_size: '50/70',
          max_games_on_weekdays: '2',
          max_games_on_weekend: '3',
          field_ids: null,
          windows: null
        }
      ],
      [],
      [{ pin_latitude: '40.1', pin_longitude: '-75.2' }],
      [{ pin_latitude: null, pin_longitude: null }],
      []
    ]
    const ctx: any = {
      stack: {
        control: {
          sql: async () => ({ rows: rows.shift(), rowCount: 0 })
        }
      }
    }
    expect(await storedSettings(ctx, 's')).deep.equals({
      gameMinutes: 90,
      bufferMinutes: 10,
      regularGames: 4,
      exhibitionGames: 1,
      fieldSize: '50/70',
      maxGamesOnWeekdays: 200,
      maxGamesOnWeekend: 200,
      fieldIds: ['f'],
      windows: [{ from: '2027-03-01', until: undefined }]
    })
    const second = await storedSettings(ctx, 's')
    expect(second?.maxGamesOnWeekend).equals(3)
    expect(second?.fieldIds).deep.equals([])
    expect(second?.windows).deep.equals([])
    expect(await storedSettings(ctx, 's')).equals(null)
    expect(await storedPin(ctx, 'f')).deep.equals({
      latitude: 40.1,
      longitude: -75.2
    })
    expect(await storedPin(ctx, 'f')).equals(null)
    expect(await storedPin(ctx, 'f')).equals(null)
  })

  it('flattens a hierarchy in order', async () => {
    const tree = {
      text: 'a',
      children: [{ text: 'b', children: [{ text: 'c' }] }, { text: 'd' }]
    }
    expect(flatten(tree).map(node => node.text)).deep.equals([
      'a',
      'b',
      'c',
      'd'
    ])
    expect(
      (await nodesOf({ hierarchy: async () => tree })).map(node => node.text)
    ).deep.equals(['a', 'b', 'c', 'd'])
  })

  it('gives a root with no box the screen’s, as Android’s has none', async () => {
    const box = (height: number): any => ({ x: 0, y: 0, width: 1080, height })
    const [root] = await nodesOf({
      hierarchy: async () => ({
        type: 'Root',
        children: [{ bounds: box(173) }, { bounds: box(2424) }]
      })
    })
    expect(root.bounds).deep.equals(box(2424))
  })

  it('refuses location alerts, and fails when Settings opened', async () => {
    let dismissed = 0
    const m = (texts: string[], refuse = false): any => ({
      dismissAlert: async () => {
        dismissed++
        if (refuse) throw new Error('no alert')
      },
      hierarchy: async () => ({ children: texts.map(text => ({ text })) })
    })
    await refuseLocation(m(['Home'], true))
    let sleeps = 0
    await refuseLocation(m(['Home']), 20, async () => {
      sleeps++
      await new Promise(resolve => setTimeout(resolve, 15))
    })
    expect(sleeps).greaterThan(0)
    expect(dismissed).greaterThan(2)
    let error: Error | undefined
    await refuseLocation(m(['Location Services'])).catch((thrown: unknown) => {
      error = thrown as Error
    })
    expect(error?.message).equals('The location alert opened Settings')
    error = undefined
    await refuseLocation(m(['LOCATION_SERVICES_MASTER'])).catch(
      (thrown: unknown) => {
        error = thrown as Error
      }
    )
    expect((error as Error | undefined)?.message).equals(
      'The location alert opened Settings'
    )
    // Its own wait, with no sleep handed in.
    await refuseLocation(m(['Home']), 1)
  })

  it('centres a node on a phone by swipes along its left margin', async () => {
    // A page 3000 points tall on an 844-point screen, scrolled by each swipe
    // as far as it travels, and no further than the page's top or end.
    const phone = (target: number, scroll = 0): any => {
      const swipes: string[] = []
      return {
        swipes,
        scroll: () => scroll,
        hierarchy: async () => ({
          bounds: { x: 0, y: 0, width: 390, height: 844 },
          children: [
            {
              text: 'Target',
              bounds: { x: 16, y: target - scroll, width: 358, height: 49 }
            }
          ]
        }),
        swipe: async ({ start, end }: { start: string; end: string }) => {
          swipes.push(start)
          const at = (point: string): number =>
            Number(point.split(',')[1].replace('%', '')) / 100
          scroll = Math.max(
            0,
            Math.min(3000 - 844, scroll + (at(start) - at(end)) * 844)
          )
        },
        waitForAnimationToEnd: async () => undefined
      }
    }
    const target = (node: { text?: string }): boolean => node.text === 'Target'
    const below = phone(1900)
    await centerOnPhone(below, target, 'the target')
    const middle = 1900 + 49 / 2 - below.scroll()
    expect(Math.abs(middle - 422)).at.most(84.4)
    expect(below.swipes.length).greaterThan(1)
    expect(
      below.swipes.every((start: string) => start.startsWith('3%,'))
    ).equals(true)
    // Above: swiped down, to the top of the page, where it stays.
    const above = phone(120, 1200)
    await centerOnPhone(above, target, 'the target')
    expect(above.scroll()).equals(0)
    let error: Error | undefined
    await centerOnPhone(phone(1900), () => false, 'nothing').catch(
      (thrown: unknown) => {
        error = thrown as Error
      }
    )
    expect(error?.message).equals(
      'Could not bring nothing to the middle of the screen'
    )
  })

  it('opens a stage in the app, signed in, and visits its pages', async () => {
    const calls: unknown[] = []
    const device = {
      launchApp: async (value: unknown) => {
        calls.push(['launchApp', value])
      },
      stopApp: async (value: unknown) => {
        calls.push(['stopApp', value])
      },
      openLink: async (value: unknown) => {
        calls.push(['openLink', value])
      },
      assertVisible: async () => {
        throw new Error('no prompt')
      },
      tapOn: async () => undefined,
      waitForAnimationToEnd: async () => undefined,
      dismissAlert: async () => undefined,
      hierarchy: async () => ({ text: 'Home' })
    }
    const ctx: any = {
      surface: 'ios-app',
      fixture: async () => manifest(),
      app: (kind: string) => `${kind}-id`,
      attach: async (role: string, options: unknown) => {
        calls.push(['attach', role, options])
        return device
      },
      signIn: async (role: string, on: unknown) => {
        calls.push(['signIn', role, on === device])
      }
    }
    const opened = await openStageApp(ctx, 'park', 'tablet', 0)
    await opened.visit('/venues/v')
    expect(opened.appId).equals('teamstation-ios-id')
    expect(calls).deep.equals([
      ['attach', 'tablet', { platform: 'ios', appId: 'teamstation-ios-id' }],
      [
        'launchApp',
        {
          appId: 'teamstation-ios-id',
          stopApp: true,
          permissions: { all: 'unset' }
        }
      ],
      ['signIn', 'parkAdmin', true],
      ['stopApp', { appId: 'teamstation-ios-id' }],
      ['openLink', { link: 'teamstation-develop://venues/v' }]
    ])
    calls.length = 0
    const onAndroid = await openStageApp(
      { ...ctx, surface: 'android-app' },
      'park',
      'phone'
    )
    await onAndroid.visit('/venues/v')
    expect(onAndroid.appId).equals('teamstation-android-id')
    expect(calls[0]).deep.equals([
      'attach',
      'phone',
      { platform: 'android', appId: 'teamstation-android-id' }
    ])
    let error: unknown
    await openStageApp({ surface: 'web-chromium' } as any, 'park').catch(
      (thrown: unknown) => {
        error = thrown
      }
    )
    expect(error).instanceOf(BlockedError)
  })
})
