import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import {
  defaultModelSettings,
  MODEL_SETTINGS,
  type ModelSettingsAnswer,
  type StoredModelSettings
} from '../../common/modelSettings'
import {
  defaultNodeSettings,
  defaultSponsorSettings,
  type NodeSettings,
  type NodeSettingsSave
} from '../../common/nodeSettings'
import {
  animationsEnd,
  mount,
  preferMotion,
  settle,
  text as nativeText,
  unmount
} from '../../test/gameFormDom'
import { Button } from '../components'
import { CrossFade } from '../components/CrossFade'
import { Reveal } from '../components/Reveal'
import { SponsorSampleUpload as NativeSampleUpload } from '../sponsors/SponsorSampleUpload.native'
import { ThemeProvider } from '../theme/ThemeContext'
import {
  NodeAdministrationScreen,
  nodeAdministrationTiming
} from './NodeAdministrationScreen'
import { NodeSettingsCard, shownSettings } from './NodeSettingsCard'

let root: Root | undefined
const delay = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 15))
}
const text = (): string => document.body.textContent ?? ''
async function press(label: string): Promise<void> {
  const node = [
    ...document.querySelectorAll<HTMLElement>('[role="button"]')
  ].find(
    node => (node.getAttribute('aria-label') ?? node.textContent) === label
  )
  if (node == null) throw new Error(`no button ${label}`)
  await act(async () => {
    node.click()
    await delay()
  })
}
async function render(
  client: TeamStationClient,
  element: React.ReactElement = <NodeSettingsCard client={client} />
): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
    await delay()
  })
}
afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.innerHTML = ''
})

async function type(label: string, next: string): Promise<void> {
  const field = document.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`
  )
  if (field == null) throw new Error(`no field ${label}`)
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(field, next)
    field.dispatchEvent(new window.Event('input', { bubbles: true }))
    await delay()
  })
}
const buttonLabels = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[role="button"]')].map(
    node => node.getAttribute('aria-label') ?? node.textContent ?? ''
  )
const isDisabled = (label: string): boolean =>
  [...document.querySelectorAll<HTMLElement>('[role="button"]')]
    .find(
      node => (node.getAttribute('aria-label') ?? node.textContent) === label
    )
    ?.getAttribute('aria-disabled') === 'true'

/** The value at the right of a row, by its section and label. */
function shown(name: string): string {
  const node = [
    ...document.querySelectorAll<HTMLElement>('[role="button"]')
  ].find(node =>
    (node.getAttribute('aria-label') ?? '').startsWith(`${name}: `)
  )
  if (node == null) throw new Error(`no row ${name}`)
  // The row says its label and value; its name is the section, label and
  // value, so the value is what follows the name.
  return (node.getAttribute('aria-label') ?? '').slice(name.length + 2)
}

/** Opens a row's wheel, taps `option` (the wheel's row) on it, and uses it. */
async function pick(name: string, option: string): Promise<void> {
  await press(`${name}: ${shown(name)}`)
  await press(option)
  await press('Use')
}

describe('NodeSettingsCard', function () {
  it('edits and saves both radar windows using the existing settings form', async () => {
    const api = fake()
    await render(api.client)
    expect(shown('Radar pitch window')).equals('3 s')
    expect(shown('Radar in-play window')).equals('15 s')
    await pick('Radar pitch window', 'Pitch window (before and after) 4 s')
    await pick('Radar in-play window', 'In-play lookback 20 s')
    await press('Save')
    expect(api.saved.at(-1)?.radar).deep.equals({
      pitchWindowSec: 4,
      inPlayWindowSec: 20
    })
  })
  function fake(fail?: Error): {
    client: TeamStationClient
    saved: NodeSettings[]
    keys: Array<string | null>
    recover: () => void
    store: (settings: NodeSettings) => void
    /** The sample an upload, here or elsewhere, made the node's. */
    sample: (key: string) => void
    /** What each save of the AI models sent. */
    models: Array<Partial<StoredModelSettings>>
  } {
    const models: Array<Partial<StoredModelSettings>> = []
    let modelsStored: StoredModelSettings = {
      tessSlug: null,
      tessContextTokens: null,
      recapSlug: null
    }
    const modelsAnswer = (): ModelSettingsAnswer => ({
      settings: { ...modelsStored },
      defaults: defaultModelSettings,
      unchecked: []
    })
    const saved: NodeSettings[] = []
    const keys: Array<string | null> = []
    let failing = fail
    let stored = structuredClone(defaultNodeSettings)
    const client = {
      nodeSettings: async () => {
        if (failing != null) throw failing
        return structuredClone(stored)
      },
      setNodeSettings: async (settings: NodeSettingsSave) => {
        saved.push(settings as NodeSettings)
        // The key is not a setting a save changes, nor is the sample but
        // to put the default clip back.
        const sent = structuredClone(settings)
        stored = {
          ...sent,
          // A save without the ingest host keeps the stored one.
          live: sent.live ?? stored.live,
          jev: stored.jev,
          sponsors: {
            ...(sent.sponsors ?? stored.sponsors),
            sampleKey:
              sent.sponsors?.sampleKey === null
                ? null
                : stored.sponsors.sampleKey
          }
        }
        return structuredClone(stored)
      },
      modelSettings: async () => modelsAnswer(),
      setModelSettings: async (update: Partial<StoredModelSettings>) => {
        models.push(update)
        modelsStored = { ...modelsStored, ...update }
        return modelsAnswer()
      },
      setJevKey: async (apiKey: string) => {
        keys.push(apiKey)
        stored = { ...stored, jev: { configured: true } }
      },
      clearJevKey: async () => {
        keys.push(null)
        stored = { ...stored, jev: { configured: false } }
      }
    } as unknown as TeamStationClient
    return {
      client,
      saved,
      keys,
      models,
      recover: () => {
        failing = undefined
      },
      store: settings => {
        stored = structuredClone(settings)
      },
      sample: key => {
        stored = { ...stored, sponsors: { ...stored.sponsors, sampleKey: key } }
      }
    }
  }

  it('edits each distribution link separately, rejects bad products and clears the saved link on Reset', async () => {
    const server = fake()
    const settings = structuredClone(defaultNodeSettings)
    Reflect.deleteProperty(settings.distribution, 'iosAppStoreUrl')
    server.store(settings)
    await render(server.client)
    const product =
      'https://apps.apple.com/us/app/teamstation/id00042/?ref=website#store'
    const links = [
      [
        'Android/iOS Beta Builds',
        'betaBuildsUrl',
        'https://builds.example.test/beta'
      ],
      ['iOS TestFlight', 'appStoreUrl', 'https://testflight.example.test/app'],
      ['iOS App Store link', 'iosAppStoreUrl', product]
    ] as const
    for (const [label, key, value] of links) {
      expect(shown(label)).equals('Not set')
      await press(label + ': Not set')
      if (key === 'iosAppStoreUrl') {
        await type(label, 'https://example.test/app/id42')
        await press('Use')
        expect(text()).contains(
          'iOS App Store link must be an App Store product URL'
        )
        expect(shown(label)).equals('Not set')
      }
      await type(label, value)
      await press('Use')
      expect(shown(label)).equals(value)
    }
    await press('iOS App Store link: ' + product)
    await type('iOS App Store link', '')
    await press('Cancel')
    expect(shown('iOS App Store link')).equals(product)
    await press('Save')
    expect(server.saved.at(-1)?.distribution).deep.equals(
      Object.fromEntries(links.map(([, key, value]) => [key, value]))
    )
    await act(async () => {
      root!.unmount()
    })
    await render(server.client)
    expect(shown('iOS App Store link')).equals(product)
    await press('Reset to defaults')
    await press('Save')
    expect(server.saved.at(-1)?.distribution).deep.equals(
      defaultNodeSettings.distribution
    )
  })

  it('shows every value as a row, in percent and seconds, at the nearest stop', async function () {
    const server = fake()
    // Stored off the wheels' stops, as the server allows.
    server.store({
      radar: defaultNodeSettings.radar,
      replay: { pitchSec: 7 },
      scoreboard: {
        ...defaultNodeSettings.scoreboard,
        single: { x: 0.005, y: 0.005, height: 0.15 }
      },
      highlights: {
        ...defaultNodeSettings.highlights,
        leadSecByEventType: { strikeout: 10, walk: 90 }
      },
      distribution: defaultNodeSettings.distribution,
      jev: defaultNodeSettings.jev,
      sponsors: defaultNodeSettings.sponsors,
      live: defaultNodeSettings.live
    })
    await render(server.client)
    expect(text().toLowerCase()).contains('scoreboard settings')
    expect(text().toLowerCase()).contains('highlights')
    expect(text()).not.contains('Node settings')
    expect(shown('Show for games from')).equals('2026-10-01')
    // 0.5% has no stop on a wheel of whole percents: it shows as 1%.
    expect(shown('Single camera: top')).equals('1%')
    expect(shown('Single camera: left')).equals('1%')
    expect(shown('Single camera: height')).equals('15%')
    expect(shown('Four-angle landscape: top')).equals('1%')
    expect(shown('Four-angle landscape: height')).equals('15%')
    expect(shown('Four-angle portrait: height')).equals('15%')
    expect(text()).not.contains('Four-angle portrait: top')
    expect(shown('Pitch speed display')).equals('5')
    expect(text().toLowerCase()).contains('replay')
    expect(shown('Replay pitch delay')).equals('7')
    expect(shown("Scorekeeper's tap lag")).equals('8 s')
    expect(shown('Rewind length: default')).equals('30 s')
    expect(shown('Rewind length: strikeout')).equals('10 s')
    // A play type's rewind beyond the wheel shows at its last stop.
    expect(shown('Rewind length: walk')).equals('60 s')
    expect(shown('Play past the event')).equals('5 s')
    // No free text but the Jev key and the models, and no range repeated on the rows.
    expect(
      [...document.querySelectorAll('input:not([type="file"])')].map(input =>
        input.getAttribute('aria-label')
      )
    ).deep.equals(['Jev API key', ...MODEL_SETTINGS.map(({ label }) => label)])
    expect(text()).not.contains('0–1')
  })

  it('sets each value on a wheel and saves them all, rounded as shown', async function () {
    const server = fake()
    server.store({
      ...defaultNodeSettings,
      highlights: {
        ...defaultNodeSettings.highlights,
        leadSecByEventType: { strikeout: 10, double: 12 },
        mergeWithinSec: 7
      }
    })
    await render(server.client)
    await pick('Single camera: top', 'Top 12%')
    await pick('Four-angle landscape: height', 'Height 25%')
    await pick('Four-angle TV: height', 'Height 10%')
    await pick('Four-angle portrait: height', 'Height 20%')
    await pick('Pitch speed display', 'Pitch speed display (seconds) 9')
    await pick('Replay pitch delay', 'Pitch delay (seconds) 7')
    await pick("Scorekeeper's tap lag", "Scorekeeper's tap lag 0 s")
    await pick('Rewind length: default', 'Default 45 s')
    await pick('Rewind length: walk', 'Walk 6 s')
    await pick('Rewind length: strikeout', 'Strikeout Default')
    await pick('Play past the event', 'Play past the event 8 s')
    expect(shown('Single camera: top')).equals('12%')
    expect(shown('Play past the event')).equals('8 s')
    expect(shown('Rewind length: strikeout')).equals('Default')
    await press('Save')
    const saved = server.saved.at(-1)!
    expect(saved.scoreboard).deep.equals({
      overlayStartDate: '2026-10-01',
      single: { x: 0.01, y: 0.12, height: 0.15 },
      landscape: { x: 0.01, y: 0.01, height: 0.25 },
      tvLandscape: { x: 0.01, y: 0.01, height: 0.1 },
      portraitHeight: 0.2,
      speedHoldSec: 9
    })
    expect(saved.replay).deep.equals({ pitchSec: 7 })
    expect(saved.highlights).deep.equals({
      lagSec: 0,
      leadSec: 45,
      // Strikeout back to the default; a play type the card does not offer
      // is kept as stored.
      leadSecByEventType: { double: 12, walk: 6 },
      mergeWithinSec: 7,
      tailSec: 8
    })
    expect(text()).contains('Saved.')
  })

  it('offers a pitch delay of 1 through 20 seconds, and keeps a stored one past it at its last stop', async function () {
    const server = fake()
    server.store({ ...defaultNodeSettings, replay: { pitchSec: 45 } })
    await render(server.client)
    expect(shown('Replay pitch delay')).equals('20')
    await press('Replay pitch delay: 20')
    const rows = [...document.querySelectorAll<HTMLElement>('[role="button"]')]
      .map(node => node.getAttribute('aria-label') ?? '')
      .filter(label => label.startsWith('Pitch delay (seconds) '))
    expect(rows[0]).equals('Pitch delay (seconds) 1')
    expect(rows.at(-1)).equals('Pitch delay (seconds) 20')
    expect(rows).length(20)
    await press('Cancel')
  })

  it('keeps the value it had when a wheel is cancelled', async function () {
    await render(fake().client)
    await press('Single camera: height: 15%')
    await press('Height 40%')
    await press('Cancel')
    expect(shown('Single camera: height')).equals('15%')
  })

  it('sets the start date on a calendar', async function () {
    const server = fake()
    await render(server.client)
    await press('Show for games from: 2026-10-01')
    await press('Choose 2026-10-15')
    await press('Use date')
    expect(shown('Show for games from')).equals('2026-10-15')
    await press('Save')
    expect(server.saved.at(-1)?.scoreboard.overlayStartDate).equals(
      '2026-10-15'
    )
  })

  it('colours every tappable value, and Reset to defaults, blue', async function () {
    await render(fake().client)
    // The innermost text that reads just so.
    const colour = (reads: string): string =>
      getComputedStyle(
        [...document.querySelectorAll('div')]
          .filter(node => node.textContent === reads)
          .at(-1)!
      ).color
    // tsBallpark's link blue (`linkTextColor`), #1565C0.
    const blue = 'rgb(21, 101, 192)'
    expect(colour('2026-10-01')).equals(blue)
    expect(colour('8 s')).equals(blue)
    expect(colour('Reset to defaults')).equals(blue)
    expect(colour('Pitch speed display (seconds)')).not.equals(blue)
  })

  it('keeps a play type it has no row for exactly as stored when another row is saved', async function () {
    const server = fake()
    server.store({
      ...defaultNodeSettings,
      highlights: {
        ...defaultNodeSettings.highlights,
        leadSecByEventType: { strikeout: 10, home_run: 120 }
      }
    })
    await render(server.client)
    expect(text()).not.contains('home_run')
    await pick('Single camera: height', 'Height 40%')
    await press('Save')
    expect(server.saved.at(-1)!.highlights.leadSecByEventType).deep.equals({
      strikeout: 10,
      home_run: 120
    })
  })

  it('puts the defaults back on Reset to defaults, to be saved', async function () {
    const server = fake()
    await render(server.client)
    await pick('Single camera: height', 'Height 40%')
    await pick('Replay pitch delay', 'Pitch delay (seconds) 12')
    await press('Reset to defaults')
    expect(shown('Single camera: height')).equals('15%')
    expect(shown('Replay pitch delay')).equals('5')
    await press('Save')
    // The defaults sit on the wheels' stops, so they are put back exactly.
    expect(shownSettings(defaultNodeSettings)).deep.equals(defaultNodeSettings)
    const { live: _live, ...sent } = defaultNodeSettings
    expect(server.saved.at(-1)).deep.equals(sent)
  })

  it('never sends the ingest host, so a save keeps the one set through the API', async function () {
    const server = fake()
    server.store({
      ...defaultNodeSettings,
      live: { ingestHost: 'ingest.example.test' }
    })
    await render(server.client)
    await pick('Replay pitch delay', 'Pitch delay (seconds) 12')
    await press('Save')
    expect(server.saved.at(-1)).not.have.property('live')
    expect((await server.client.nodeSettings()).live).deep.equals({
      ingestHost: 'ingest.example.test'
    })
  })

  it('is on the node administration screen, above the accounts', async function () {
    const { client } = fake()
    Object.assign(client, {
      nodeAccounts: async () => [],
      accountMail: async () => ({ accountMessages: false })
    })
    await render(
      client,
      <NodeAdministrationScreen client={client} onChanged={() => undefined} />
    )
    expect(text()).contains('Node administration')
    expect(text().toLowerCase()).contains('scoreboard settings')
    expect(shown('Show for games from')).equals('2026-10-01')
    // Above the accounts: their search and the node's access list.
    const all = text().toLowerCase()
    expect(all.indexOf('find an account')).greaterThan(-1)
    expect(all.indexOf('reset to defaults')).lessThan(
      all.indexOf('find an account')
    )
    expect(all.indexOf('reset to defaults')).lessThan(
      all.indexOf('node access')
    )
  })

  it('holds the accounts back until the settings above them have come', async function () {
    const { client } = fake()
    let arrive: () => void = () => {}
    const read = client.nodeSettings.bind(client)
    Object.assign(client, {
      nodeSettings: async () => {
        await new Promise<void>(resolve => {
          arrive = resolve
        })
        return await read()
      },
      nodeAccounts: async () => [],
      accountMail: async () => ({ accountMessages: false })
    })
    await render(
      client,
      <NodeAdministrationScreen client={client} onChanged={() => undefined} />
    )
    // The card's place is drawn, and nothing below it yet.
    expect(text()).contains("Loading the node's settings")
    expect(text().toLowerCase()).not.contains('find an account')
    await act(async () => {
      arrive()
      await delay()
    })
    expect(text()).not.contains("Loading the node's settings")
    expect(text().toLowerCase()).contains('find an account')
    expect(text().toLowerCase()).contains('node access')
  })

  it('lets the accounts through after a moment though the settings never come, and says an account failure at once', async function () {
    const was = nodeAdministrationTiming.settingsWaitMs
    nodeAdministrationTiming.settingsWaitMs = 60
    try {
      const { client } = fake()
      Object.assign(client, {
        // A read that stalls, and never answers.
        nodeSettings: async () => await new Promise<never>(() => {}),
        nodeAccounts: async () => [],
        accountMail: async () => ({ accountMessages: false }),
        setAccountMail: async () => {
          throw new Error('Account emails could not be changed. Retry.')
        }
      })
      await render(
        client,
        <NodeAdministrationScreen client={client} onChanged={() => undefined} />
      )
      expect(text().toLowerCase()).not.contains('find an account')
      // The emails switch fails while the accounts still wait: it is said.
      const toggle = document.querySelector<HTMLElement>(
        'input[type="checkbox"], [role="switch"]'
      )!
      await act(async () => {
        toggle.click()
        await delay()
      })
      expect(text()).contains('Account emails could not be changed. Retry.')
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 100))
      })
      expect(text().toLowerCase()).contains('find an account')
      expect(text().toLowerCase()).contains('node access')
      expect(text()).contains("Loading the node's settings")
    } finally {
      nodeAdministrationTiming.settingsWaitMs = was
    }
  })

  it('opens no picker while a save is on its way, so the save never undoes a newer choice', async function () {
    const server = fake()
    let answer: () => void = () => {}
    const write = server.client.setNodeSettings.bind(server.client)
    Object.assign(server.client, {
      setNodeSettings: async (settings: NodeSettingsSave) => {
        await new Promise<void>(resolve => {
          answer = resolve
        })
        return await write(settings)
      }
    })
    await render(server.client)
    await pick('Single camera: height', 'Height 40%')
    await animationsEnd()
    await press('Save')
    // The row is shut while the save is out, and a tap opens nothing.
    await press(`Single camera: height: ${shown('Single camera: height')}`)
    expect(text()).not.contains('Use')
    await act(async () => {
      answer()
      await delay()
    })
    expect(text()).contains('Saved.')
    expect(shown('Single camera: height')).equals('40%')
    expect(server.saved.at(-1)!.scoreboard.single.height).equals(0.4)
  })

  it('says so when the settings cannot load, and loads them again on Retry', async function () {
    const server = fake(
      new Error('Only a node administrator can see the node settings')
    )
    await render(server.client)
    expect(text()).contains(
      'Only a node administrator can see the node settings'
    )
    server.recover()
    await press('Retry')
    expect(shown('Show for games from')).equals('2026-10-01')
  })

  it('sets a Jev key, then replaces or removes it, never showing it', async function () {
    const server = fake()
    await render(server.client)
    expect(text().toLowerCase()).contains('jev ranking')
    expect(text()).contains('No key is set.')
    const field = document.querySelector<HTMLInputElement>(
      'input[aria-label="Jev API key"]'
    )
    expect(field?.type).equals('password')
    expect(buttonLabels()).contains('Set')
    expect(buttonLabels()).not.contains('Replace')
    expect(buttonLabels()).not.contains('Remove')
    // Nothing typed, nothing to set.
    expect(isDisabled('Set')).equals(true)
    await press('Set')
    expect(server.keys).deep.equals([])

    await type('Jev API key', '  ts-first-key  ')
    expect(isDisabled('Set')).equals(false)
    await press('Set')
    expect(server.keys).deep.equals(['ts-first-key'])
    expect(field?.value).equals('')
    expect(text()).contains('A key is set.')
    expect(buttonLabels()).not.contains('Set')
    expect(isDisabled('Replace')).equals(true)
    expect(text()).not.contains('ts-first-key')

    await type('Jev API key', 'ts-second-key')
    await press('Replace')
    expect(server.keys).deep.equals(['ts-first-key', 'ts-second-key'])

    // Save and Reset to defaults leave the key as it is.
    await press('Reset to defaults')
    expect(buttonLabels()).contains('Remove')
    await press('Save')
    expect(server.saved.at(-1)!.jev).deep.equals({ configured: true })
    expect(buttonLabels()).contains('Remove')

    await press('Remove')
    expect(server.keys.at(-1)).equals(null)
    expect(text()).contains('No key is set.')
    expect(buttonLabels()).contains('Set')
    expect(buttonLabels()).not.contains('Remove')
  })

  it('shows Replace and Remove for a key already set, and says why a change was refused', async function () {
    const server = fake()
    server.store({ ...defaultNodeSettings, jev: { configured: true } })
    Object.assign(server.client, {
      setJevKey: async () => {
        throw new Error('Only a node administrator can set the Jev key')
      },
      clearJevKey: async () => {
        // Not an Error: the card says its own words.
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw 'refused'
      }
    })
    await render(server.client)
    expect(buttonLabels()).contains('Replace')
    expect(buttonLabels()).contains('Remove')
    await type('Jev API key', 'ts-key')
    await press('Replace')
    expect(text()).contains('Only a node administrator can set the Jev key')
    // Typing again clears the message.
    await type('Jev API key', 'ts-key-2')
    expect(text()).not.contains('Only a node administrator')
    await press('Remove')
    expect(text()).contains('The Jev key could not be changed. Retry.')
    expect(buttonLabels()).contains('Remove')
  })

  it('says so when a save is refused', async function () {
    const server = fake()
    Object.assign(server.client, {
      setNodeSettings: async () => {
        throw new Error(
          'Only a node administrator can change the node settings'
        )
      }
    })
    await render(server.client)
    await press('Save')
    expect(text()).contains(
      'Only a node administrator can change the node settings'
    )
    expect(text()).not.contains('Saved.')
  })

  describe('the AI models', function () {
    const [TESS, CONTEXT, RECAP] = MODEL_SETTINGS.map(({ label }) => label)
    const field = (label: string): HTMLInputElement =>
      document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!

    it('names the three settings, each with its default as the placeholder', async function () {
      await render(fake().client)
      expect([TESS, CONTEXT, RECAP]).deep.equals([
        'AI chatbot Anthropic model slug (Tess)',
        'AI chatbot context size in tokens (Tess)',
        'Game recap Anthropic model slug'
      ])
      expect(text().toLowerCase()).contains('ai models')
      for (const [label, standing] of [
        [TESS, 'claude-sonnet-5-6'],
        [CONTEXT, '200,000'],
        [RECAP, 'claude-sonnet-5-6']
      ]) {
        // As every field's label is drawn.
        expect(text()).contains(label.toUpperCase())
        expect(field(label).value).equals('')
        expect(field(label).placeholder).equals(standing)
      }
      expect(isDisabled('Save AI models')).equals(true)
      // One button is named Save.
      expect(buttonLabels().filter(label => label === 'Save')).lengthOf(1)
    })

    it('sends only what changed, an emptied field as null, and says Saved. until the next edit', async function () {
      const server = fake()
      await render(server.client)
      await type(TESS, ' claude-demo-1 ')
      await type(CONTEXT, '1,000,000')
      await press('Save AI models')
      expect(server.models).deep.equals([
        { tessSlug: 'claude-demo-1', tessContextTokens: 1_000_000 }
      ])
      expect(text()).contains('Saved.')
      expect(field(TESS).value).equals('claude-demo-1')
      expect(field(CONTEXT).value).equals('1,000,000')
      expect(isDisabled('Save AI models')).equals(true)
      await type(TESS, '')
      await settle()
      expect(text()).not.contains('Saved.')
      await press('Save AI models')
      expect(server.models.at(-1)).deep.equals({ tessSlug: null })
      expect(field(TESS).placeholder).equals('claude-sonnet-5-6')
      // The card's own Save sent nothing.
      expect(server.saved).deep.equals([])
    })

    it('says why a save was refused, keeping what was typed, until the next edit', async function () {
      const server = fake()
      const refusal =
        'Anthropic does not know the model slug "claude-sonet". Enter an Anthropic model slug, such as claude-sonnet-5-6.'
      let thrown: unknown = new Error(refusal)
      Object.assign(server.client, {
        setModelSettings: async () => {
          throw thrown
        }
      })
      await render(server.client)
      await type(RECAP, 'claude-sonet')
      await press('Save AI models')
      expect(text()).contains(refusal)
      expect(text()).not.contains('Saved.')
      expect(field(RECAP).value).equals('claude-sonet')
      await type(RECAP, 'claude-sonnet')
      await settle()
      expect(text()).not.contains(refusal)
      // Not an Error: the card says its own words.
      thrown = 'refused'
      await press('Save AI models')
      expect(text()).contains('The AI models could not be saved. Retry.')
    })

    it('refuses a context size out of range without sending it', async function () {
      const server = fake()
      await render(server.client)
      await type(CONTEXT, '5000')
      await press('Save AI models')
      expect(text()).contains(
        'AI chatbot context size in tokens (Tess) takes a whole number from 100,000 to 1,000,000'
      )
      expect(server.models).deep.equals([])
    })

    it('says which slugs could not be checked, until the next edit', async function () {
      const server = fake()
      const save = server.client.setModelSettings.bind(server.client)
      Object.assign(server.client, {
        setModelSettings: async (update: Partial<StoredModelSettings>) => ({
          ...(await save(update)),
          unchecked: ['tessSlug', 'recapSlug']
        })
      })
      await render(server.client)
      await type(TESS, 'claude-demo-1')
      await type(RECAP, 'claude-demo-2')
      await press('Save AI models')
      const note = `Could not be checked with Anthropic, so check the spelling: ${TESS}, ${RECAP}.`
      expect(text()).contains(note)
      expect(text()).contains('Saved.')
      await type(RECAP, 'claude-demo-3')
      await settle()
      expect(text()).not.contains(note)
    })

    it('draws none of the card’s rows as a slug, a size or the Jev key is typed', async function () {
      await render(fake().client)
      const rows = [
        ...document.querySelectorAll('[role="button"][aria-label*=": "]')
      ]
      expect(rows.length).greaterThan(30)
      // A component drawn again is given new props.
      const drawn = (): unknown[] =>
        rows.map(row => {
          const key = Object.keys(row).find(one =>
            one.startsWith('__reactProps')
          )!
          return (row as unknown as Record<string, unknown>)[key]
        })
      const before = drawn()
      for (const label of [TESS, CONTEXT, RECAP, 'Jev API key'])
        for (const typed of ['1', '12']) await type(label, typed)
      expect(drawn().every((props, at) => props === before[at])).equals(true)
    })

    it('is left alone by the card’s Save and Reset to defaults', async function () {
      const server = fake()
      await render(server.client)
      await type(TESS, 'claude-demo-1')
      await press('Reset to defaults')
      await press('Save')
      expect(server.models).deep.equals([])
      expect(server.saved.at(-1)).not.have.property('models')
      expect(field(TESS).value).equals('claude-demo-1')
    })

    it('shows the load failure when either read fails, and Retry reads both', async function () {
      const server = fake()
      const reads: string[] = []
      let failing: string | undefined = 'modelSettings'
      for (const name of ['nodeSettings', 'modelSettings'] as const) {
        const read = server.client[name].bind(server.client)
        Object.assign(server.client, {
          [name]: async () => {
            reads.push(name)
            // eslint-disable-next-line @typescript-eslint/only-throw-error
            if (failing === name) throw 'down'
            return await read()
          }
        })
      }
      await render(server.client)
      for (const name of ['modelSettings', 'nodeSettings', undefined]) {
        expect(text()).contains('The node settings could not load. Retry.')
        expect(text()).not.contains(TESS.toUpperCase())
        failing = name
        reads.length = 0
        await press('Retry')
        expect(reads).deep.equals(['nodeSettings', 'modelSettings'])
      }
      expect(shown('Show for games from')).equals('2026-10-01')
      expect(field(TESS)).not.equals(null)
    })
  })

  describe('its motion', function () {
    interface Fiber {
      type: unknown
      memoizedProps: Record<string, any>
      /** A class component's instance, whose props are those last drawn. */
      stateNode: { props?: Record<string, any> } | null
      return: Fiber | null
    }
    /** What drew `node`, from the nearest outward. */
    function drawers(node: Element): Fiber[] {
      const key = Object.keys(node).find(one => one.startsWith('__reactFiber'))!
      const all: Fiber[] = []
      let at = (node as unknown as Record<string, Fiber | null>)[key]
      for (; at != null; at = at.return) all.push(at)
      return all
    }
    const within = (
      node: Element,
      component: unknown
    ): Record<string, any> | undefined =>
      drawers(node).find(({ type }) => type === component)?.memoizedProps
    /** The innermost element that says just `words`. */
    const saying = (words: string): Element => {
      const node = [...document.querySelectorAll('div')]
        .filter(one => one.textContent === words)
        .at(-1)
      if (node == null) throw new Error(`nothing says ${words}`)
      return node
    }
    const button = (label: string): Element =>
      [...document.querySelectorAll('[role="button"]')].find(
        node => node.getAttribute('aria-label') === label
      )!
    /** The words, standing or fading out, of the row's value. */
    const faded = (words: string): boolean =>
      saying(words).closest('[aria-hidden="true"]') != null

    it('eases every text that comes and goes, and every button', async function () {
      const server = fake()
      const refuse = (method: string, words: string): void => {
        Object.assign(server.client, {
          [method]: async () => {
            throw new Error(words)
          }
        })
      }
      refuse('setJevKey', 'No Jev')
      refuse('setNodeSettings', 'No save')
      refuse('setModelSettings', 'No models')
      await render(server.client)
      await type('Jev API key', 'ts-key')
      await press('Set')
      await press('Save')
      await type(MODEL_SETTINGS[0].label, 'claude-demo-1')
      await press('Save AI models')
      await press('iOS App Store link: Not set')
      await type('iOS App Store link', 'http://example.test')
      await press('Use')
      for (const words of [
        'No Jev',
        'No save',
        'No models',
        [...document.querySelectorAll('[role="alert"]')].at(-1)!.textContent!
      ]) {
        expect(within(saying(words), Reveal), words).deep.include({
          shown: true,
          resizes: true
        })
        expect(within(saying(words), CrossFade), words).not.equals(undefined)
      }
      for (const label of [
        'Upload sample video',
        'Set',
        'Save AI models',
        'Save',
        'Reset to defaults',
        'Use'
      ])
        expect(within(button(label), Button)?.eases, label).equals(true)
    })

    it('eases Jev’s hint and button to their other words, and fades Remove where it stands', async function () {
      await render(fake().client)
      const hint =
        'No key is set. Search ranks its results by how well the names match.'
      expect(within(saying(hint), Reveal)?.resizes).equals(true)
      await type('Jev API key', 'ts-key')
      const set = button('Set')
      await press('Set')
      // The same button, with a new label; the same hint, with new words.
      expect(button('Replace')).equals(set)
      expect(faded(hint)).equals(true)
      expect(within(button('Remove'), Reveal)).deep.include({
        shown: true,
        still: true
      })
      await settle()
      expect(text()).not.contains(hint)
    })

    it('cross-fades a value that changes, and no other', async function () {
      const server = fake()
      Object.assign(server.client, {
        uploadSponsorSample: async () => ({
          ...defaultSponsorSettings,
          sampleKey: 'sponsors/sample/2026-11-25-smd_up.mp4'
        })
      })
      await render(server.client)
      const value = (name: string): number =>
        [
          ...button(`${name}: ${shown(name)}`).querySelectorAll(
            '[aria-hidden="true"]'
          )
        ].length
      await pick('Replay pitch delay', 'Pitch delay (seconds) 12')
      expect(value('Replay pitch delay')).equals(1)
      expect(value('Pitch speed display')).equals(0)
      await settle()
      expect(value('Replay pitch delay')).equals(0)
      await press('Reset to defaults')
      expect(value('Replay pitch delay')).equals(1)
      expect(value('Pitch speed display')).equals(0)

      const input = document.querySelector<HTMLInputElement>(
        'input[data-testid="sponsor-sample-input"]'
      )!
      Object.defineProperty(input, 'files', {
        configurable: true,
        value: [
          {
            type: 'video/mp4',
            size: 1,
            arrayBuffer: async () => new ArrayBuffer(1)
          }
        ]
      })
      await act(async () => {
        input.dispatchEvent(new window.Event('change', { bubbles: true }))
        await delay()
      })
      expect(faded('Default clip')).equals(true)
      expect(faded('Uploaded Nov 25, 2026')).equals(false)
    })

    it('gives a date the width it needs, so it never breaks at its hyphens', async function () {
      await render(fake().client)
      const room = (label: string): string =>
        getComputedStyle(saying(shown(label)).parentElement!.parentElement!)
          .minWidth
      expect(room('Show for games from')).equals('96px')
      expect(room('Single camera: height')).equals('64px')
    })

    it('eases an address’s row to its lines, its label keeping its width on the first', async function () {
      await render(fake().client)
      const label = 'iOS App Store link'
      const address =
        'https://apps.apple.com/us/app/teamstation-baseball-and-softball/id00042'
      await press(`${label}: Not set`)
      await type(label, address)
      await press('Use')
      const row = button(`${label}: ${address}`)
      const words = [...row.querySelectorAll('div')].find(
        node => node.textContent === label && node.children.length === 0
      )!
      const reveal = within(words, Reveal)!
      expect(reveal.resizes).equals(true)
      expect(reveal.style).deep.include({
        flexDirection: 'row',
        alignItems: 'flex-start'
      })
      expect(getComputedStyle(words).flexShrink).equals('0')
      expect(getComputedStyle(words).maxWidth).equals('60%')
      // The padding is the row's own, outside what clips as it eases.
      expect(reveal.style).not.have.property('padding')
      await press('Reset to defaults')
      expect(shown(label)).equals('Not set')
      expect(
        within(button(`${label}: Not set`).querySelector('div')!, Reveal)
      ).not.equals(undefined)
    })

    it('fades what stands below it to its new place as a message comes and goes, with Reduce Motion on', async function () {
      const client = Object.assign(fake().client, {
        setModelSettings: async () => {
          throw new Error('No models')
        }
      })
      await render(
        client,
        <NodeSettingsCard client={client}>
          <span id="below">Accounts</span>
        </NodeSettingsCard>
      )
      const below = document.querySelector('#below')!
      const moves = (): boolean =>
        drawers(below).some(({ stateNode }) => stateNode?.props?.layout != null)
      await settle()
      await type(MODEL_SETTINGS[0].label, 'claude-demo-1')
      // The card drawn again with nothing in it come or gone.
      await press('Single camera: height: 15%')
      expect(moves()).equals(false)
      await press('Cancel')
      await press('Save AI models')
      expect(text()).contains('No models')
      expect(moves()).equals(true)
      // The same element all along: nothing in it starts over.
      expect(document.querySelector('#below')).equals(below)
    })

    it('on the phones, with Reduce Motion on, fades only what stands below a message, never the part it opens in', async function () {
      const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
      try {
        const client = Object.assign(fake().client, {
          setModelSettings: async () => {
            throw new Error('No models')
          }
        })
        await render(
          client,
          <NodeSettingsCard client={client}>
            <span id="below">Accounts</span>
          </NodeSettingsCard>
        )
        const below = document.querySelector('#below')!
        const drawnAt = (node: Element): number => {
          let opacity = 1
          for (
            let at: HTMLElement | null = node.parentElement;
            at != null;
            at = at.parentElement
          )
            if (at.style.opacity !== '') opacity *= Number(at.style.opacity)
          return opacity
        }
        await settle()
        await type(MODEL_SETTINGS[0].label, 'claude-demo-1')
        const field = document.querySelector(
          `[aria-label="${MODEL_SETTINGS[0].label}"]`
        )!
        // A `layout` there would fade the part for its own change of height.
        expect(
          drawers(field).some(
            ({ stateNode }) => stateNode?.props?.layout != null
          )
        ).equals(false)
        const seen: Array<[number, number]> = []
        const watch = setInterval(() => {
          seen.push([drawnAt(field), drawnAt(below)])
        }, 5)
        try {
          await press('Save AI models')
          await settle()
        } finally {
          clearInterval(watch)
        }
        expect(text()).contains('No models')
        expect(seen.every(([part]) => part === 1)).equals(true)
        expect(seen.some(([, under]) => under < 1)).equals(true)
        expect(drawnAt(below)).equals(1)
      } finally {
        Object.defineProperty(Platform, 'OS', os)
      }
    })

    it('fades what stands below it across as the card or a load failure comes, and no longer once it is there', async function () {
      const restore = preferMotion(false)
      try {
        const server = fake(new Error('No settings'))
        await render(
          server.client,
          <NodeSettingsCard client={server.client}>
            <span id="below">Accounts</span>
          </NodeSettingsCard>
        )
        const below = document.querySelector('#below')!
        const moves = (): boolean =>
          drawers(below).some(
            ({ stateNode }) => stateNode?.props?.layout != null
          )
        expect(text()).contains('No settings')
        expect(moves()).equals(true)
        server.recover()
        await press('Retry')
        expect(shown('Show for games from')).equals('2026-10-01')
        expect(moves()).equals(true)
        // From then on it moves with what grows and shrinks above it.
        await press('Single camera: height: 15%')
        expect(moves()).equals(false)
        expect(document.querySelector('#below')).equals(below)
      } finally {
        restore()
      }
    })

    it('keeps the room a refused address took in its dialog, with Reduce Motion on', async function () {
      await render(fake().client)
      const label = 'iOS App Store link'
      await press(`${label}: Not set`)
      await type(label, 'http://example.test')
      await press('Use')
      const picker = drawers(button('Use')).find(
        ({ type, memoizedProps }) =>
          typeof type !== 'string' &&
          memoizedProps?.onLayout != null &&
          memoizedProps.children?.length > 2
      )!
      picker.memoizedProps.onLayout({
        nativeEvent: { layout: { height: 240 } }
      })
      await type(label, 'http://example.test/2')
      const tall = [...document.querySelectorAll<HTMLElement>('div')].filter(
        node => getComputedStyle(node).minHeight === '240px'
      )
      expect(tall).lengthOf(1)
      expect(tall[0].contains(button('Use'))).equals(true)
    })

    it('closes a picker still drawn, and opens it again at the value stored then', async function () {
      await render(fake().client)
      const top = 'Single camera: top'
      await press(`${top}: 1%`)
      await animationsEnd()
      await press('Top 12%')
      await press('Cancel')
      expect(buttonLabels()).contains('Use')
      await animationsEnd()
      expect(buttonLabels()).not.contains('Use')
      // Left at 12% on the wheel, unused: it opens at what is stored.
      await press(`${top}: 1%`)
      await press('Use')
      expect(shown(top)).equals('1%')
      await press('Show for games from: 2026-10-01')
      await press('Choose 2026-10-15')
      await press('Use date')
      expect(text()).contains('Use date')
      await animationsEnd()
      expect(text()).not.contains('Use date')
      expect(shown('Show for games from')).equals('2026-10-15')
    })
  })

  describe('U42 sponsor settings', function () {
    const LOGOS = [
      'Logo — single camera',
      'Logo — four-angle grid',
      'Logo — Apple TV',
      'Logo — portrait'
    ]
    const REELS = [
      'Reel — portrait, 1 or 2 cameras',
      'Reel — portrait, 3 cameras',
      'Reel — portrait, 4 cameras',
      'Reel — landscape, 1 camera',
      'Reel — landscape, 2 cameras',
      'Reel — landscape, 3 cameras',
      'Reel — landscape, 4 cameras'
    ]
    /** Each sponsor value the card shows, by its row's name. */
    const sponsorValues = (): Record<string, string> =>
      Object.fromEntries([
        ...LOGOS.flatMap(logo =>
          ['side margin', 'top margin', 'largest width', 'largest height'].map(
            row => [`${logo}: ${row}`, shown(`${logo}: ${row}`)]
          )
        ),
        ...REELS.flatMap(reel =>
          ['largest width', 'largest height'].map(row => [
            `${reel}: ${row}`,
            shown(`${reel}: ${row}`)
          ])
        )
      ])
    const defaults = (): Record<string, string> =>
      Object.fromEntries([
        ...LOGOS.flatMap(logo => [
          [`${logo}: side margin`, '5%'],
          [`${logo}: top margin`, '5%'],
          [`${logo}: largest width`, '25%'],
          [`${logo}: largest height`, '25%']
        ]),
        ...REELS.flatMap(reel => [
          [`${reel}: largest width`, '33⅓%'],
          [`${reel}: largest height`, '33⅓%']
        ])
      ])

    /** A card whose server stores uploads, and answers what it stored. */
    function uploading(answer?: Error): {
      server: ReturnType<typeof fake>
      uploads: Array<{ contentType: string; bytes: Uint8Array }>
    } {
      const server = fake()
      const uploads: Array<{ contentType: string; bytes: Uint8Array }> = []
      Object.assign(server.client, {
        uploadSponsorSample: async (contentType: string, bytes: Uint8Array) => {
          uploads.push({ contentType, bytes })
          if (answer != null) throw answer
          server.sample('sponsors/sample/2026-11-25-smd_up.mp4')
          return {
            ...defaultSponsorSettings,
            sampleKey: 'sponsors/sample/2026-11-25-smd_up.mp4'
          }
        }
      })
      return { server, uploads }
    }

    /** Chooses `file` in the sample's hidden chooser. */
    async function choose(file: {
      type: string
      size: number
      bytes: Uint8Array
    }): Promise<void> {
      const input = document.querySelector<HTMLInputElement>(
        'input[data-testid="sponsor-sample-input"]'
      )
      if (input == null) throw new Error('no sample chooser')
      expect(input.type).equals('file')
      expect(input.accept).equals('video/mp4,video/quicktime')
      Object.defineProperty(input, 'files', {
        configurable: true,
        value: [
          {
            type: file.type,
            size: file.size,
            arrayBuffer: async () => file.bytes.buffer
          }
        ]
      })
      await act(async () => {
        input.dispatchEvent(new window.Event('change', { bubbles: true }))
        await delay()
      })
    }

    it('shows each logo and reel group at its default, and the default clip', async function () {
      await render(fake().client)
      expect(text().toLowerCase()).contains('sponsor settings')
      for (const group of [...LOGOS, ...REELS, 'Sample video'])
        expect(text()).contains(group)
      expect(sponsorValues()).deep.equals(defaults())
      expect(text()).contains('Default clip')
      expect(buttonLabels()).contains('Upload sample video')
    })

    it('shows stored values at their nearest stops, a stored third as 33⅓%, and an uploaded sample’s day', async function () {
      const server = fake()
      server.store({
        ...defaultNodeSettings,
        sponsors: {
          ...defaultSponsorSettings,
          logo: {
            ...defaultSponsorSettings.logo,
            grid: { side: 0.104, top: 0.02, maxWidth: 0.33, maxHeight: 0.18 }
          },
          reel: {
            ...defaultSponsorSettings.reel,
            landscape2: { maxWidth: 0.34, maxHeight: 0.62 }
          },
          sampleKey: 'sponsors/sample/2026-11-25-smd_up.mp4'
        }
      })
      await render(server.client)
      expect(shown('Logo — four-angle grid: side margin')).equals('10%')
      expect(shown('Logo — four-angle grid: top margin')).equals('2%')
      expect(shown('Logo — four-angle grid: largest width')).equals('35%')
      expect(shown('Logo — four-angle grid: largest height')).equals('20%')
      // 0.34 is nearer the third than 35%.
      expect(shown('Reel — landscape, 2 cameras: largest width')).equals('33⅓%')
      expect(shown('Reel — landscape, 2 cameras: largest height')).equals('60%')
      expect(text()).contains('Uploaded Nov 25, 2026')
      expect(text()).not.contains('Default clip')
    })

    it('marks the form changed on a wheel, and Save sends the new placements', async function () {
      const server = fake()
      await render(server.client)
      await press('Save')
      expect(text()).contains('Saved.')
      await pick('Logo — single camera: side margin', 'Side margin 10%')
      expect(text()).not.contains('Saved.')
      await pick(
        'Reel — landscape, 1 camera: largest width',
        'Largest width 25%'
      )
      await pick('Logo — portrait: largest height', 'Largest height 40%')
      expect(shown('Logo — single camera: side margin')).equals('10%')
      expect(shown('Reel — landscape, 1 camera: largest width')).equals('25%')
      await press('Save')
      const sponsors = server.saved.at(-1)!.sponsors
      expect(sponsors.logo.single).deep.equals({
        ...defaultSponsorSettings.logo.single,
        side: 0.1
      })
      expect(sponsors.logo.portrait.maxHeight).equals(0.4)
      expect(sponsors.reel.landscape1).deep.equals({
        maxWidth: 0.25,
        maxHeight: 1 / 3
      })
      // Every value left alone goes back as it was: a third stays a third.
      expect(sponsors.reel.portrait12).deep.equals({
        maxWidth: 1 / 3,
        maxHeight: 1 / 3
      })
      expect(sponsors.logo.grid).deep.equals(defaultSponsorSettings.logo.grid)
      expect(text()).contains('Saved.')
    })

    it('offers the third on the reel wheel and saves it back exactly', async function () {
      const server = fake()
      server.store({
        ...defaultNodeSettings,
        sponsors: {
          ...defaultSponsorSettings,
          reel: {
            ...defaultSponsorSettings.reel,
            landscape4: { maxWidth: 0.5, maxHeight: 0.5 }
          }
        }
      })
      await render(server.client)
      await pick(
        'Reel — landscape, 4 cameras: largest width',
        'Largest width 33⅓%'
      )
      expect(shown('Reel — landscape, 4 cameras: largest width')).equals('33⅓%')
      await press('Save')
      expect(server.saved.at(-1)!.sponsors.reel.landscape4).deep.equals({
        maxWidth: 1 / 3,
        maxHeight: 0.5
      })
    })

    it('puts every sponsor value and the default clip back on Reset to defaults, and saves exactly the defaults', async function () {
      const server = fake()
      server.store({
        ...defaultNodeSettings,
        sponsors: {
          ...defaultSponsorSettings,
          sampleKey: 'sponsors/sample/2026-11-25-smd_up.mp4'
        }
      })
      await render(server.client)
      await pick('Logo — Apple TV: top margin', 'Top margin 20%')
      await pick(
        'Reel — portrait, 3 cameras: largest height',
        'Largest height 75%'
      )
      expect(text()).contains('Uploaded Nov 25, 2026')
      await press('Reset to defaults')
      expect(sponsorValues()).deep.equals(defaults())
      expect(text()).contains('Default clip')
      await press('Save')
      const saved = server.saved.at(-1)!.sponsors
      expect(saved).deep.equals(defaultSponsorSettings)
      expect(saved.reel.landscape1.maxWidth).equals(1 / 3)
      expect(saved.sampleKey).equals(null)
      expect(shown('Reel — landscape, 1 camera: largest width')).equals('33⅓%')
    })

    it('uploads a chosen sample video on the web and shows its day, apart from Save', async function () {
      const { server, uploads } = uploading()
      await render(server.client)
      await choose({
        type: 'video/mp4',
        size: 4,
        bytes: new Uint8Array([0, 0, 0, 1])
      })
      expect(uploads).has.length(1)
      expect(uploads[0].contentType).equals('video/mp4')
      expect([...uploads[0].bytes]).deep.equals([0, 0, 0, 1])
      expect(text()).contains('Uploaded Nov 25, 2026')
      // Nothing else was saved with it.
      expect(server.saved).has.length(0)
      // A later Save sends no sample, and the new one stays.
      await press('Save')
      expect(server.saved.at(-1)!.sponsors).not.have.property('sampleKey')
      expect(text()).contains('Uploaded Nov 25, 2026')
    })

    it('keeps a sample uploaded elsewhere after the card was read, on a Save of something else', async function () {
      const server = fake()
      await render(server.client)
      expect(text()).contains('Default clip')
      // Another administrator's upload, after this card read the settings.
      server.sample('sponsors/sample/2026-11-25-smd_up.mp4')
      await pick('Logo — Apple TV: top margin', 'Top margin 20%')
      await press('Save')
      expect(server.saved.at(-1)!.sponsors).not.have.property('sampleKey')
      expect(text()).contains('Uploaded Nov 25, 2026')
    })

    it('says why a sample was refused, and refuses one past 120 MB without sending it', async function () {
      const { server, uploads } = uploading(
        new Error('The sample video must be 1,920 × 1,080.')
      )
      await render(server.client)
      await choose({ type: '', size: 4, bytes: new Uint8Array([1, 2, 3, 4]) })
      expect(uploads.map(upload => upload.contentType)).deep.equals([
        'video/mp4'
      ])
      expect(text()).contains('The sample video must be 1,920 × 1,080.')
      expect(text()).contains('Default clip')
      await choose({
        type: 'video/mp4',
        size: 130_000_000,
        bytes: new Uint8Array([1])
      })
      expect(uploads).has.length(1)
      expect(text()).contains('The sample video can be at most 120 MB.')
    })

    it('says on a phone to upload the sample video from the web', async function () {
      await mount(<NativeSampleUpload busy={false} onPick={() => undefined} />)
      expect(nativeText()).contains('Upload the sample video from the web.')
      await unmount()
    })
  })
})
