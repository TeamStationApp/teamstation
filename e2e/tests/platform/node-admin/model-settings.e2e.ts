import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { TeamStationClient } from '../../../../src/common/api'
import {
  DEFAULT_MODEL_SLUG,
  modelSettingLabel
} from '../../../../src/common/modelSettings'
import {
  defaultNodeSettings,
  defaultSponsorSettings
} from '../../../../src/common/nodeSettings'
import type { FakeCall } from '../../../../src/test/fakeAnthropic'
import type { FixtureManifest } from '../../../core/fixtures'
import { snapsOf } from '../../../core/lateFrames'
import { checkMotion } from '../../../core/motion'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { sql, tokenOf } from '../../../rigs/eventWeb'
import { stackApi, stackControl } from '../../../rigs/media/stackSpace'
import { clip } from '../../../rigs/platform/sponsorMedia'
import { openPlaysApp, type PlaysApp } from '../../../rigs/plays/playsApp'
import {
  LAST_OUT,
  recapGames,
  recapModel,
  score,
  waitFor
} from '../../../rigs/recap/recapApp'

/**
 * A node administrator chooses the Anthropic models on Node administration:
 * Tess's, how much context she gets, and the game recap's. What is stored is
 * used by the next request, whichever of the server's workers sends it, with
 * no restart. The model is the stack's stand-in, which also answers whether
 * it knows a slug.
 *
 * The scenarios change node-wide settings, so they run alone on their stack
 * and put the defaults back.
 */

const PHONE = { width: 402, height: 874 }
const WINDOW = { width: 1280, height: 900 }

const TESS = modelSettingLabel('tessSlug')
const CONTEXT = modelSettingLabel('tessContextTokens')
const RECAP = modelSettingLabel('recapSlug')
const SAVE = 'Save AI models'
const NONE = { tessSlug: null, tessContextTokens: null, recapSlug: null }

const quoted = (label: string): string => `"${label.replace(/[\\"]/g, '\\$&')}"`
const field = (label: string): string => `input[aria-label=${quoted(label)}]`
const button = (label: string): string =>
  `[role="button"][aria-label=${quoted(label)}]`
const row = (label: string): string =>
  `[role="button"][aria-label^=${quoted(`${label}: `)}]`

const unknownSlug = (slug: string): string =>
  `Anthropic does not know the model slug "${slug}". Enter an Anthropic model slug, such as ${DEFAULT_MODEL_SLUG}.`

interface Node {
  world: FixtureManifest
  /** The member, a node administrator for the scenario. */
  admin: TeamStationClient
  /** Sets what the stand-in model answers (`model/<route>`). */
  model: (route: string, body: unknown) => Promise<void>
  /** The stand-in's calls since the last time this was asked. */
  calls: () => Promise<FakeCall[]>
  /** Asks Tess, as `role`, and waits for the whole answer. */
  ask: (text: string, role?: string) => Promise<void>
}

/** Runs `scenario` with a node administrator, and puts the node back. */
async function onNode(
  ctx: HarnessContext,
  scenario: (node: Node) => Promise<void>
): Promise<void> {
  const world = await ctx.fixture('recap-game')
  const { member } = world.accounts
  const setAdmin = async (isAdmin: boolean): Promise<void> => {
    await sql(ctx, 'update users set is_admin = $1 where id = $2', [
      isAdmin,
      member.userId
    ])
  }
  await setAdmin(true)
  const admin = new TeamStationClient({
    baseUrl: stackApi(ctx),
    token: await tokenOf(ctx, member)
  })
  const { call } = stackControl(ctx)
  let read = 0
  const node: Node = {
    world,
    admin,
    model: async (route, body) => {
      await call('PUT', `model/${route}`, body)
    },
    calls: async () => {
      const { calls } = (await call('GET', 'model/calls')) as {
        calls: FakeCall[]
      }
      const since = calls.slice(read)
      read = calls.length
      return since
    },
    ask: async (text, role = 'member') => {
      const token = await tokenOf(ctx, world.accounts[role])
      const answer = await fetch(`${stackApi(ctx)}/me/tess/messages`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({ text })
      })
      expect(answer.status, await answer.text()).equals(200)
    }
  }
  const reset = async (): Promise<void> => {
    await node.model('unknown', [])
    await node.model('slugCheck', { status: null })
    await node.model('tokens', null)
    await admin.setModelSettings(NONE)
    await admin.clearJevKey()
    await admin.setNodeSettings({
      ...defaultNodeSettings,
      sponsors: defaultSponsorSettings
    })
  }
  try {
    await reset()
    await scenario(node)
  } finally {
    await reset()
    await setAdmin(false)
  }
}

/** Opens Node administration as the administrator, its settings loaded. */
async function openNode(
  ctx: HarnessContext,
  size: { width: number; height: number },
  emulation?: { reducedMotion?: boolean }
): Promise<PlaysApp> {
  const app = await openPlaysApp(ctx, 'member', size, emulation)
  await app.go('/node')
  await app.until('the AI models', async () =>
    (await app.web.page.$(field(TESS))) == null ? undefined : true
  )
  return app
}

/** Brings the element at `css` to the middle of the window. */
async function centre(app: PlaysApp, css: string): Promise<void> {
  await app.web.page.evaluate((selector: string) => {
    const node = document.querySelector(selector)
    if (node != null) node.scrollIntoView({ block: 'center' })
  }, css)
}

const tap = async (app: PlaysApp, css: string): Promise<void> => {
  await app.m.tapOn({ css, timeout: 15_000 })
}

/** Empties a field with its ×, where it holds anything. */
async function empty(app: PlaysApp, label: string): Promise<void> {
  const clear = `[role="button"][aria-label=${quoted(`Clear ${label}`)}]`
  if ((await app.web.page.$(clear)) != null) await tap(app, clear)
}

async function fill(
  app: PlaysApp,
  label: string,
  value: string
): Promise<void> {
  await centre(app, field(label))
  await empty(app, label)
  await tap(app, field(label))
  await app.m.inputText({ text: value })
}

const says = async (
  app: PlaysApp,
  words: string,
  there = true
): Promise<void> => {
  await app.until(`${there ? '' : 'no '}"${words}"`, async () =>
    (await app.text()).includes(words) === there ? true : undefined
  )
}

/** Saves the AI models, and waits for the page to say so. */
async function save(app: PlaysApp): Promise<void> {
  await centre(app, button(SAVE))
  await tap(app, button(SAVE))
  await app.until('the models saved', async () =>
    (await app.web.page.$eval(
      button(SAVE),
      node => node.getAttribute('aria-disabled') === 'true'
    )) && (await app.text()).includes('Saved.')
      ? true
      : undefined
  )
}

/** Which model answered each question of `calls`. */
const answeredBy = (calls: FakeCall[]): Array<string | undefined> =>
  calls
    .filter(({ path, request }) => path === '/v1/messages' && request != null)
    .map(({ model }) => model)
/** Whether the conversation was summarized: asked with no tools. */
const summarized = (calls: FakeCall[]): boolean =>
  calls.some(({ request }) => request?.tools.length === 0)

/**
 * Each setting in turn, saved on the page: the next question to Tess, from
 * three people at once so that both workers answer, and the next finished
 * game's recap name the new model; and a conversation of 80,000 tokens is
 * shortened once the context size is 100,000.
 */
async function nextRequestUsesIt(ctx: HarnessContext): Promise<void> {
  await onNode(ctx, async node => {
    const recaps = await recapModel(ctx, node.world)
    const app = await openNode(ctx, WINDOW)
    const log: string[] = [
      '$ npm run e2e -- run platform/node-admin/model-settings#next-request-uses-it'
    ]
    const people = ['member', 'scorer', 'outsider']
    const askAll = async (): Promise<Array<string | undefined>> => {
      await node.calls()
      for (let round = 0; round < 2; round++)
        await Promise.all(
          people.map(async role => {
            await node.ask('Hello', role)
          })
        )
      return answeredBy(await node.calls())
    }
    const before = await askAll()
    expect(before).deep.equals(new Array(6).fill(DEFAULT_MODEL_SLUG))
    log.push(`Tess before the change: ${before.join(', ')}`)

    await fill(app, TESS, 'claude-demo-tess')
    await save(app)
    await ctx.checkpoint(
      'tess-model',
      {
        expect: [{ text: 'Saved.' }],
        readBack: async () => {
          expect((await node.admin.modelSettings()).settings).deep.equals({
            ...NONE,
            tessSlug: 'claude-demo-tess'
          })
          const after = await askAll()
          expect(after).deep.equals(new Array(6).fill('claude-demo-tess'))
          log.push(
            `Tess after "${TESS}" was saved, two questions from each of three people: ${after.join(', ')}`
          )
        }
      },
      app.m
    )

    await fill(app, RECAP, 'claude-demo-recap')
    await save(app)
    await node.calls()
    const { live } = recapGames(node.world)
    const last = await score(ctx, node.world, live, 0, LAST_OUT)
    await last.post()
    await waitFor('the recap', async () =>
      (await recaps.asked()).length > 0 ? true : undefined
    )
    const written = (await node.calls())
      .filter(({ recap }) => recap != null)
      .map(({ model }) => model)
    expect(written).deep.equals(['claude-demo-recap'])
    log.push(
      `The recap of a game finished after "${RECAP}" was saved: ${written.join(', ')}`
    )

    // A conversation its words fill, not Tess's instructions.
    for (let turn = 0; turn < 8; turn++)
      await node.ask(`${turn} ${'word '.repeat(3_900)}`)
    const { characters } = (await node.calls()).at(-1)!
    await node.model('tokens', 80_000 / characters!)
    await node.ask('Is this long?')
    await node.ask('And now?')
    const at200 = await node.calls()
    const size = at200.at(-1)!.usage!.input_tokens
    expect(size).greaterThan(79_000).lessThan(82_000)
    expect(summarized(at200)).equals(false)
    log.push(`A conversation of ${size} tokens at 200,000: not shortened`)

    await fill(app, CONTEXT, '100,000')
    await save(app)
    await ctx.checkpoint(
      'context-size',
      {
        expect: [{ text: 'Saved.' }],
        readBack: async () => {
          await node.calls()
          await node.ask('And after the change?')
          const at100 = await node.calls()
          expect(summarized(at100)).equals(true)
          const left = at100.at(-1)!.usage!.input_tokens
          expect(left).lessThan(75_000)
          log.push(
            `The next question after "${CONTEXT}" was saved as 100,000: shortened first, and asked at ${left} tokens`
          )
        }
      },
      app.m
    )
    writeFileSync(ctx.artifact('next-request.log'), `${log.join('\n')}\n`)
  })
}

/** A typo is refused for either feature, and nothing changes. */
async function unknownSlugRefused(ctx: HarnessContext): Promise<void> {
  await onNode(ctx, async node => {
    const typo = 'claude-sonet-5-6'
    await node.model('unknown', [typo])
    const app = await openNode(ctx, WINDOW)
    for (const label of [TESS, RECAP]) {
      await fill(app, label, typo)
      await centre(app, button(SAVE))
      await tap(app, button(SAVE))
      await says(app, unknownSlug(typo))
      await app.m.waitForAnimationToEnd()
      if (label === TESS) await app.screenshot('unknown-slug.png')
      await ctx.checkpoint(
        label === TESS ? 'tess-refused' : 'recap-refused',
        {
          expect: [{ text: 'Saved.', absent: true }],
          readBack: async () => {
            expect((await node.admin.modelSettings()).settings).deep.equals(
              NONE
            )
            await node.calls()
            await node.ask('Hello')
            expect(answeredBy(await node.calls())).deep.equals([
              DEFAULT_MODEL_SLUG
            ])
          }
        },
        app.m
      )
      await empty(app, label)
      await says(app, unknownSlug(typo), false)
    }
  })
}

/** An emptied field shows the default, and the next request uses it. */
async function blankIsDefault(ctx: HarnessContext): Promise<void> {
  await onNode(ctx, async node => {
    await node.admin.setModelSettings({ tessSlug: 'claude-demo-tess' })
    const app = await openNode(ctx, WINDOW)
    const held = async (): Promise<string[]> =>
      await app.web.page.$eval(field(TESS), node => [
        (node as HTMLInputElement).value,
        (node as HTMLInputElement).placeholder
      ])
    expect(await held()).deep.equals(['claude-demo-tess', DEFAULT_MODEL_SLUG])
    await centre(app, field(CONTEXT))
    await empty(app, TESS)
    await save(app)
    await centre(app, field(CONTEXT))
    await app.m.waitForAnimationToEnd()
    await app.screenshot('blank-slug.png')
    await ctx.checkpoint(
      'back-to-default',
      {
        expect: [{ text: 'Saved.' }],
        readBack: async () => {
          expect(await held()).deep.equals(['', DEFAULT_MODEL_SLUG])
          expect((await node.admin.modelSettings()).settings).deep.equals(NONE)
          await node.calls()
          await node.ask('Hello')
          expect(answeredBy(await node.calls())).deep.equals([
            DEFAULT_MODEL_SLUG
          ])
        }
      },
      app.m
    )
    await app.go('/node')
    await app.until('the AI models', async () =>
      (await app.web.page.$(field(TESS))) == null ? undefined : true
    )
    await centre(app, field(CONTEXT))
    await app.m.waitForAnimationToEnd()
    await app.screenshot('node-settings-after.png')
  })
}

/** An App Store address of several lines at a phone's width. */
const LONG_ADDRESS =
  'https://apps.apple.com/us/app/teamstation-youth-baseball-and-softball-scores/id00042'
const APP_STORE = 'iOS App Store link'
const PITCH_DELAY = 'Replay pitch delay'

/**
 * Every message, value and button on the card changes without a jump, with
 * Reduce Motion and without.
 */
async function messagesEase(ctx: HarnessContext): Promise<void> {
  const sample = await clip(ctx, {
    width: 1920,
    height: 1080,
    fps: 30,
    seconds: 4,
    name: 'sample.mp4'
  })
  const wrong: string[] = []
  await onNode(ctx, async node => {
    const app = await openNode(ctx, PHONE)
    await recordScreen(app.m, ctx.runDir, 'node-messages', async () => {
      await changesEase(ctx, node, app, false, sample, wrong)
    })
    await app.web.close()
    await node.admin.setNodeSettings({
      ...defaultNodeSettings,
      sponsors: defaultSponsorSettings
    })
    await node.admin.setModelSettings(NONE)
    const still = await openNode(ctx, PHONE, { reducedMotion: true })
    await changesEase(ctx, node, still, true, sample, wrong)
    // Told together, once every change was watched.
    expect(wrong).deep.equals([])
  })
}

async function changesEase(
  ctx: HarnessContext,
  node: Node,
  app: PlaysApp,
  reduced: boolean,
  sample: string,
  /** What was seen to snap or jump, or not to change at all. */
  wrong: string[]
): Promise<void> {
  const watched = async (
    what: string,
    /** What is brought to the middle of the window first. */
    at: string,
    act: () => Promise<unknown>,
    done: () => Promise<unknown>
  ): Promise<void> => {
    await centre(app, at)
    const report = await checkMotion(
      app.web.page,
      reduced ? `${what} reduced` : what,
      async () => {
        await act()
        await done()
      },
      {
        dir: ctx.artifact('motion'),
        reducedMotion: reduced,
        ignore: [
          // A spinner turns for as long as it shows, and a field's own text
          // is the platform's. The × of the app's text field comes and goes
          // at once on every form, this card's among them.
          /progressbar/i,
          /^svg$|^circle$/i,
          /^Clear /,
          /^close$/,
          TESS,
          APP_STORE,
          'Jev API key',
          // The dialog's box is named once it has come.
          '[dialog]',
          // A row's name holds its value, which cross-fades inside it.
          new RegExp(`^${PITCH_DELAY}: `),
          new RegExp(`^${APP_STORE}: `)
        ]
      }
    )
    if (!report.changed) wrong.push(`${report.label}: nothing changed`)
    wrong.push(
      ...snapsOf(report).map(({ detail }) => `${report.label}: ${detail}`)
    )
  }
  /** Presses a button where it is, though it is out of the window. */
  const press = async (css: string): Promise<void> => {
    await app.web.page.$eval(css, button => {
      ;(button as HTMLElement).click()
    })
  }
  const shows = async (label: string, value: string): Promise<void> => {
    await app.until(`${label}: ${value}`, async () =>
      (await app.web.page.$(button(`${label}: ${value}`))) == null
        ? undefined
        : true
    )
  }
  const heightOf = async (label: string): Promise<number> =>
    await app.web.page.$eval(row(label), one => one.clientHeight)
  const typed = async (value: string): Promise<void> => {
    await empty(app, TESS)
    await tap(app, field(TESS))
    await app.m.inputText({ text: value })
  }
  const saveModels = async (): Promise<void> => {
    await tap(app, button(SAVE))
  }

  // The AI models: refused, saved, and saved unchecked.
  const typo = 'claude-sonet-5-6'
  await node.model('unknown', [typo])
  await fill(app, TESS, typo)
  await watched('a slug refused', button(SAVE), saveModels, async () => {
    await says(app, unknownSlug(typo))
  })
  await watched(
    'the refusal goes',
    button(SAVE),
    async () => {
      await empty(app, TESS)
    },
    async () => {
      await says(app, unknownSlug(typo), false)
    }
  )
  await typed('claude-demo-1')
  await watched('a slug saved', button(SAVE), saveModels, async () => {
    await says(app, 'Saved.')
  })
  await watched(
    'Saved. goes',
    button(SAVE),
    async () => {
      await empty(app, TESS)
    },
    async () => {
      await says(app, 'Saved.', false)
    }
  )
  await node.model('slugCheck', { status: 503 })
  await typed('claude-demo-2')
  const note = 'Could not be checked with Anthropic'
  await watched(
    'a slug saved unchecked',
    button(SAVE),
    saveModels,
    async () => {
      await says(app, note)
    }
  )
  expect((await node.admin.modelSettings()).settings.tessSlug).equals(
    'claude-demo-2'
  )
  await node.model('slugCheck', { status: null })
  await watched(
    'the note goes',
    button(SAVE),
    async () => {
      await empty(app, TESS)
    },
    async () => {
      await says(app, note, false)
    }
  )
  await typed('claude-demo-3')
  await watched('the next save', button(SAVE), saveModels, async () => {
    await says(app, 'Saved.')
  })
  expect(await app.text()).not.includes(note)

  // The Jev key, set and removed.
  await fill(app, 'Jev API key', 'e2e-jev-placeholder')
  await watched(
    'a Jev key set',
    button('Set'),
    async () => {
      await tap(app, button('Set'))
    },
    async () => {
      await says(app, 'A key is set.')
    }
  )
  await watched(
    'the Jev key removed',
    button('Remove'),
    async () => {
      await tap(app, button('Remove'))
    },
    async () => {
      await says(app, 'No key is set.')
    }
  )

  // The App links dialog: refused, edited and closed.
  await centre(app, row(APP_STORE))
  await tap(app, row(APP_STORE))
  await tap(app, field(APP_STORE))
  await app.m.inputText({ text: 'http://example.test' })
  await app.m.waitForAnimationToEnd()
  const refusal = 'iOS App Store link must be'
  await watched(
    'an address refused',
    button('Use'),
    async () => {
      await tap(app, button('Use'))
    },
    async () => {
      await says(app, refusal)
    }
  )
  await watched(
    'the address edited',
    button('Use'),
    async () => {
      await tap(app, field(APP_STORE))
      await app.m.inputText({ text: 'x' })
    },
    async () => {
      await says(app, refusal, false)
    }
  )
  const dialogGone = async (): Promise<void> => {
    await says(app, 'Cancel', false)
  }
  await watched(
    'the dialog closes',
    button('Use'),
    async () => {
      await app.m.tapOn({ text: 'Cancel', timeout: 15_000 })
    },
    dialogGone
  )

  // A value from its wheel, and back.
  await centre(app, row(PITCH_DELAY))
  await tap(app, row(PITCH_DELAY))
  const seven = `[aria-label=${quoted('Pitch delay (seconds) 7')}]`
  await centre(app, seven)
  await tap(app, seven)
  await app.m.waitForAnimationToEnd()
  await watched(
    'a value used',
    button('Use'),
    async () => {
      await tap(app, button('Use'))
    },
    async () => {
      await shows(PITCH_DELAY, '7')
      await dialogGone()
    }
  )
  await watched(
    'a value reset',
    row(PITCH_DELAY),
    async () => {
      await press(button('Reset to defaults'))
    },
    async () => {
      await shows(PITCH_DELAY, String(defaultNodeSettings.replay.pitchSec))
    }
  )

  // An address of several lines, and back to one.
  await centre(app, row(APP_STORE))
  const short = await heightOf(APP_STORE)
  await tap(app, row(APP_STORE))
  await tap(app, field(APP_STORE))
  await app.m.inputText({ text: LONG_ADDRESS })
  await app.m.waitForAnimationToEnd()
  await watched(
    'a long address used',
    button('Use'),
    async () => {
      await tap(app, button('Use'))
    },
    async () => {
      await shows(APP_STORE, LONG_ADDRESS)
      await dialogGone()
    }
  )
  expect(await heightOf(APP_STORE)).greaterThan(short + 30)
  await watched(
    'the address reset',
    row(APP_STORE),
    async () => {
      await press(button('Reset to defaults'))
    },
    async () => {
      await shows(APP_STORE, 'Not set')
    }
  )
  expect(await heightOf(APP_STORE)).equals(short)

  // The sample video.
  await watched(
    'a sample uploaded',
    button('Upload sample video'),
    async () => {
      await app.m.uploadFile({
        css: '[data-testid="sponsor-sample-input"]',
        path: sample,
        timeout: 15_000
      })
    },
    async () => {
      await says(app, 'Default clip', false)
    }
  )
  await ctx.checkpoint(
    reduced ? 'eased-reduced' : 'eased',
    { expect: [{ text: 'Upload sample video' }] },
    app.m
  )
}

export default defineHarness({
  id: 'platform/node-admin/model-settings',
  title:
    'A node administrator chooses the Anthropic models, which the next question to Tess and the next recap use',
  kind: 'e2e',
  covers: [
    'src/common/modelSettings.ts',
    'src/server/modelSettings.ts',
    'src/server/routes/nodeAdministration.ts',
    'src/server/routes/tess.ts',
    'src/server/recap/worker.ts',
    'src/server/tess/compaction.ts',
    'src/app/screens/NodeSettingsCard.tsx',
    'src/app/sponsors/SponsorSampleUpload.tsx',
    'src/app/components/PickerDialog.tsx'
  ],
  stack: 'isolated',
  fixtures: ['recap-game'],
  // It changes node-wide settings, and holds the stack's one model stand-in.
  exclusive: true,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: ['api-500', 'wrong-data', 'hidden-element', 'blank-screen'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'next-request-uses-it': nextRequestUsesIt,
    'unknown-slug': unknownSlugRefused,
    'blank-is-default': blankIsDefault,
    'messages-ease': messagesEase
  }
})
