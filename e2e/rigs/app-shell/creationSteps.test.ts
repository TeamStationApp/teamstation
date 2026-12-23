import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { AssertionError, expect } from 'chai'
import { describe, it } from 'mocha'

import { isWaitTimeout } from '../../core/masonPage'
import type { HarnessContext } from '../../core/spec'
import {
  fakeWeb,
  here,
  type MeshSession,
  meshSession
} from '../umpires/web.test'
import { NAVIGATION, STAND_IN_CITY } from './creationLogic'
import {
  choosePhoto,
  chooseStandInCity,
  fill,
  has,
  navigationBoxes,
  open,
  pageJson,
  PHOTO_INPUT,
  pickPhotoFile,
  present,
  press,
  reload,
  waitText
} from './creationSteps'

const ADDRESS = 'https://stack.example.test/groups/league/lea_1?tab=teams#top'

/**
 * A mesh browser's session on `html`, whose `page` getter is Blocked: a step
 * that read it would throw.
 */
function session(html: string): MeshSession {
  return meshSession(fakeWeb(html, ADDRESS))
}

/** The same, with the page functions run in Node so coverage counts them. */
function inNode(html: string): MeshSession {
  return meshSession(here(fakeWeb(html, ADDRESS)))
}

const BOTH: Array<[string, (html: string) => MeshSession]> = [
  ['through Mason', session],
  ['in Node', inNode]
]

/** What `run` rejects with. */
async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error
  }
  throw new Error('it did not reject')
}

/** The Mason steps `web` took, without its page reads. */
function steps(web: MeshSession): Array<[string, unknown]> {
  return web.calls.filter(([name]) => name !== 'evalBrowserScript')
}

/** The one problem `navigationBoxes` fails with. */
async function outOfWindow(web: MeshSession): Promise<string> {
  const error = await rejection(async () => await navigationBoxes(web))
  expect(error).instanceOf(AssertionError)
  const problems = (error as { actual?: unknown }).actual as string[]
  expect(problems).length(1)
  return problems[0]
}

const button = (label: string, inner = '', more = ''): string =>
  `<div role="button" aria-label="${label}" ${more}>${inner}</div>`

describe('the creation steps', function () {
  for (const [how, opened] of BOTH) {
    it(`waitText finds text in any case, ${how}`, async function () {
      await waitText(opened('<p>Create LEAGUE now</p>'), 'create League')
    })

    it(`present and has answer the DOM, ${how}`, async function () {
      const web = opened('<input aria-label="City">')
      await present(web, 'input[aria-label="City"]')
      expect(await has(web, 'input[aria-label="City"]')).equals(true)
      expect(await has(web, 'input[aria-label="Name"]')).equals(false)
    })

    it(`press taps a labelled button on the top scene, ${how}`, async function () {
      const web = opened(
        `<div data-scene-role="covered">${button('Save')}</div>
         <div data-scene-role="top"><div data-scene-role="incoming">${button('Save')}</div></div>`
      )
      await press(web, 'Save')
      expect(steps(web)).deep.equals([
        [
          'tapOn',
          {
            css: '[data-scene-role="top"] [role="button"][aria-label="Save"]:not([aria-disabled="true"])',
            timeout: 15000
          }
        ]
      ])
    })

    it(`press keeps off covered scenes where the top one has no match, ${how}`, async function () {
      const web = opened(button('Save'))
      await press(web, 'Save')
      const [[name, step]] = steps(web) as Array<[string, { css: string }]>
      expect(name).equals('tapOn')
      expect(step.css)
        .contains('[role="button"][aria-label="Save"]')
        .and.contains(':not([data-scene-role]')
        .and.not.match(/^\[data-scene-role="top"\]/)
    })

    it(`press taps an unlabelled button by its words, past a covered and a disabled one, ${how}`, async function () {
      const web = opened(
        `<div data-scene-role="covered">${button('Create League')}</div>
         ${button('Create League', '', 'aria-disabled="true"')}
         <div data-scene-role="top"><div role="button"> Create League </div></div>`
      )
      await press(web, 'Create League')
      expect(steps(web)).deep.equals([
        ['tapOn', { text: 'Create League', role: 'button', timeout: 15000 }]
      ])
    })

    it(`fill empties the field with its Clear control and types, ${how}`, async function () {
      const web = opened(
        `<div data-scene-role="top"><input aria-label="Name" value="Old">${button('Clear Name')}</div>`
      )
      const input = web.dom.window.document.querySelector('input')!
      const tapOn = web.m.tapOn
      web.m.tapOn = async (step: { css: string }) => {
        await tapOn(step)
        if (step.css === '[aria-label="Clear Name"]') input.value = ''
      }
      await fill(web, 'Name', 'Mike Trout')
      expect(input.value).equals('Mike Trout')
      const css =
        '[data-scene-role="top"] :is(input, textarea)[aria-label="Name"]'
      expect(steps(web)).deep.equals([
        ['tapOn', { css, timeout: 15000 }],
        ['tapOn', { css: '[aria-label="Clear Name"]' }],
        ['tapOn', { css, timeout: 15000 }],
        ['inputText', { text: 'Mike Trout', css }]
      ])
    })

    it(`navigationBoxes answers the boxes, and fails for a control out of the window, ${how}`, async function () {
      const html = `<div role="tab" aria-label="Home"></div>
        <div role="tab" aria-label="Videos"></div>
        <div role="tab" aria-label="Schedule"></div>
        <div aria-label="Account, Mike Trout"></div>`
      const web = opened(html)
      const doc = web.dom.window.document
      const place = (css: string, left: number): void => {
        const box: Partial<DOMRect> = {
          left,
          right: left + 50,
          top: 10,
          bottom: 40
        }
        doc.querySelector(css)!.getBoundingClientRect = () => box as DOMRect
      }
      NAVIGATION.forEach((css, index) => {
        place(css, index * 60)
      })
      expect((await navigationBoxes(web)).map(box => box.left)).deep.equals([
        0, 60, 120, 180
      ])
      place(NAVIGATION[2], web.dom.window.innerWidth)
      expect(await outOfWindow(web)).contains('aria-label="Schedule"')
      place(NAVIGATION[2], 120)
      doc.querySelector(NAVIGATION[0])!.remove()
      expect(await outOfWindow(web)).equals(`${NAVIGATION[0]} is missing`)
    })

    it(`pageJson reads with the page's session, and fails on a refusal or no JSON, ${how}`, async function () {
      const web = opened('')
      const asked: unknown[] = []
      const answers: Record<string, [number, string]> = {
        '/api/v1/me/groups': [200, '[{"id":"lea_1"}]'],
        '/api/v1/auth/me': [401, '{}'],
        '/page': [200, '<!doctype html>']
      }
      const fetched = async (path: string, init: unknown): Promise<unknown> => {
        asked.push([path, init])
        const [status, body] = answers[path]
        return { status, text: async () => body }
      }
      // The page's own `fetch`, for whichever side runs the page function.
      const before = globalThis.fetch
      ;(web.dom.window as any).fetch = fetched
      globalThis.fetch = fetched as typeof fetch
      try {
        expect(await pageJson(web, '/api/v1/me/groups')).deep.equals([
          { id: 'lea_1' }
        ])
        expect(asked).deep.equals([
          ['/api/v1/me/groups', { credentials: 'include' }]
        ])
        expect(
          await rejection(async () => await pageJson(web, '/api/v1/auth/me'))
        )
          .instanceOf(AssertionError)
          .with.property('message', '/api/v1/auth/me answered 401')
        expect(await rejection(async () => await pageJson(web, '/page')))
          .instanceOf(AssertionError)
          .with.property('message')
          .contains('/page answered no JSON')
      } finally {
        globalThis.fetch = before
      }
    })

    it(`pickPhotoFile taps, then gives the file to the input the tap adds, ${how}`, async function () {
      const web = opened('')
      const doc = web.dom.window.document
      const adds = (multiple: boolean) => async (): Promise<void> => {
        web.calls.push(['tap', undefined])
        doc.body.innerHTML = `<input type="file" aria-label="Choose profile picture"${multiple ? ' multiple' : ''}>`
      }
      await pickPhotoFile(web, adds(false), '/var/app/photo.png')
      expect(steps(web)).deep.equals([
        ['tap', undefined],
        [
          'uploadFile',
          { css: PHOTO_INPUT, path: '/var/app/photo.png', timeout: 15000 }
        ]
      ])

      web.calls.length = 0
      expect(
        await rejection(async () => {
          await pickPhotoFile(web, adds(true), '/var/app/photo.png')
        })
      ).instanceOf(AssertionError)
      expect(steps(web)).deep.equals([['tap', undefined]])
    })
  }

  it('waitText fails the check when the text never shows', async function () {
    const web = session('<p>Your Home</p>')
    const error = await rejection(async () => {
      await waitText(web, 'Create League', 1000)
    })
    expect(error).instanceOf(AssertionError)
    expect((error as Error).message).contains(
      'The page never showed "Create League"'
    )
    expect(web.clock.now).equals(1000)
  })

  it('waitText rethrows a wait whose last read broke', async function () {
    const web = session('<p>Your Home</p>')
    web.m.evalBrowserScript = async () => {
      throw new Error('the page has closed')
    }
    const error = await rejection(async () => {
      await waitText(web, 'Your Home', 1000)
    })
    expect(isWaitTimeout(error)).equals(true)
    expect(String((error as { lastError?: unknown }).lastError)).contains(
      'the page has closed'
    )
  })

  it('present and press run out as waits', async function () {
    const web = session(button('Save', '', 'aria-disabled="true"'))
    for (const wait of [
      async () => {
        await present(web, '#gone', 1000)
      },
      async () => {
        await press(web, 'Save')
      }
    ])
      expect(isWaitTimeout(await rejection(wait))).equals(true)
    expect(steps(web)).deep.equals([])
  })

  it('fill erases a field that has no Clear control', async function () {
    const web = session('<textarea aria-label="Notes">Old</textarea>')
    const field = web.dom.window.document.querySelector('textarea')!
    const erased: unknown[] = []
    web.m.eraseText = async (step: unknown) => {
      erased.push(step)
      field.value = ''
    }
    await fill(web, 'Notes', 'New')
    expect(field.value).equals('New')
    expect(erased).deep.equals([{ characters: 'Old'.length + 8 }])
  })

  it("open goes to a path on the stack, and reload to the page's own address", async function () {
    const web = session('')
    const ctx = {
      stack: { origin: 'https://stack.example.test/' }
    } as unknown as HarnessContext
    await open(ctx, web, '/sign-in')
    await reload(web)
    expect(steps(web)).deep.equals([
      ['openLink', { link: 'https://stack.example.test/sign-in' }],
      ['openLink', { link: ADDRESS }]
    ])
  })

  it('chooseStandInCity searches for the city, chooses it and saves', async function () {
    const web = session(
      `${button('Location not set, Add a city')}<input aria-label="City">
       ${button(`Choose ${STAND_IN_CITY}, USA`)}${button('Save')}`
    )
    await chooseStandInCity(web)
    const typed = steps(web).filter(([name]) => name === 'inputText')
    expect(
      typed.map(([, step]) => (step as { text: string }).text)
    ).deep.equals([STAND_IN_CITY.slice(0, 3).toLowerCase()])
    const taps = steps(web)
      .filter(([name]) => name === 'tapOn')
      .map(([, step]) => (step as { css: string }).css)
    expect(taps.at(-2)).equals(`[aria-label^="Choose ${STAND_IN_CITY}"]`)
    expect(taps.at(-1)).contains('[aria-label="Save"]')
  })

  it("choosePhoto gives the photo input the repository's picture", async function () {
    const runDir = mkdtempSync(join(tmpdir(), 'creation-steps-'))
    const photo = join(runDir, 'group-photo.png')
    try {
      const web = session(
        `${button('Add Photo')}<input type="file" aria-label="Choose profile picture">`
      )
      await choosePhoto({ runDir } as unknown as HarnessContext, web)
      expect(existsSync(photo)).equals(true)
      expect(steps(web).at(-1)).deep.equals([
        'uploadFile',
        { css: PHOTO_INPUT, path: photo, timeout: 15000 }
      ])
    } finally {
      rmSync(photo, { force: true })
      rmSync(runDir, { recursive: true, force: true })
    }
  })
})
