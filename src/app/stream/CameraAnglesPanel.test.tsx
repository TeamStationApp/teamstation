import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform } from 'react-native'

import type {
  CameraSourceOptions,
  DeviceStreamOptions,
  GameLiveStreams,
  LiveStream,
  StreamAccess,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import type { UserTopic, UserTopicListener } from '../../common/gameSocket'
import { userIdOfGumbo } from '../../common/userId'
import { preferMotion } from '../../test/gameFormDom'
import { TextField } from '../components/TextField'
import { UserTopicProvider } from '../hooks/useUserTopic'
import { ThemeProvider } from '../theme/ThemeContext'
import {
  angleNameProblem,
  angleNameToSend,
  angleSuggestions
} from './AngleNamePrompt'
import { CameraAnglesPanel } from './CameraAnglesPanel.native'
import type { CameraLinks } from './cameraDeepLinks'
import {
  type FakePhoneStreamModule,
  fakePhoneStreamModule,
  RECORDING
} from './fakePhoneStreamModule'
import { makePhoneStream } from './phoneStreamClient'
import { StreamFooter } from './StreamFooter'
import { StreamFooter as NativeStreamFooter } from './StreamFooter.native'
import type { StreamingScreenProps } from './StreamingScreen.native'
import type { AppStateLike } from './useResumePendingUploads'

const DEVICE_ID = '00000000-0000-4000-8000-000000000001'

let root: Root | undefined

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

function stream(patch: Partial<LiveStream> = {}): LiveStream {
  return {
    id: 'liv_00000000000000000001',
    gameId: 'gam_1',
    userId: userIdOfGumbo(7),
    ownerName: 'Mookie Betts',
    slot: 1,
    label: 'Home Plate',
    keyPrefix: 'ts_0000',
    state: 'idle',
    opensAt: '2026-05-20T16:00:00.000Z',
    closesAt: null,
    videoId: null,
    lastError: null,
    status: null,
    deviceModel: 'iPhone 13 Pro',
    deviceId: DEVICE_ID,
    localRecording: 'none',
    url: 'rtmp://ingest.example.test:1936/live/ts_00000000000000000000',
    ...patch
  }
}

/** The calls the panel makes, answered as a test says. */
interface FakeClient {
  client: TeamStationClient
  added: Array<{
    gameId: string
    label?: string
    device?: DeviceStreamOptions | CameraSourceOptions
  }>
  revealed: string[]
  /** Every action on a camera, as `<call> <stream id>`. */
  acted: string[]
  /** How many times the game's cameras were read. */
  listed: number
  /** Whether this person films the game: the list answers `404` otherwise. */
  allowed: boolean
  /** What `streamAccess` answers, when not simply `allowed`. */
  access?: () => Promise<StreamAccess>
  /** Requests to film that were sent. */
  requests: unknown[]
  invite: () => Promise<unknown>
  mine: LiveStream[]
  others: LiveStream[]
  canAdd: number
  gameCanAdd: number
  maxGameCameras: number
  /** The ids the list says this person deleted. */
  discarded: string[]
  discard: () => Promise<void>
  /** What the last `updateLiveStream`s sent, as `<id> <localRecording>`. */
  patched: string[]
  patch: () => Promise<void>
  next: () => Promise<LiveStream>
  reveal: () => Promise<LiveStream>
  end: () => Promise<LiveStream>
}

function fakeClient(): FakeClient {
  const fake: FakeClient = {
    added: [],
    revealed: [],
    acted: [],
    listed: 0,
    allowed: true,
    requests: [],
    invite: async () => ({ id: 'req_1', status: 'pending' }),
    mine: [],
    others: [],
    canAdd: 4,
    gameCanAdd: 4,
    maxGameCameras: 4,
    discarded: [],
    discard: async () => {},
    patched: [],
    patch: async () => {},
    next: async () => stream(),
    reveal: async () => stream(),
    end: async () => stream(),
    client: undefined as unknown as TeamStationClient
  }
  const acting =
    (name: string) =>
    async (_gameId: string, id: string): Promise<LiveStream> => {
      fake.acted.push(`${name} ${id}`)
      if (name === 'end') await fake.end()
      return stream({ id })
    }
  fake.client = {
    baseUrl: 'https://teamstation.example.test/api/v1',
    token: 'token-0000',
    streamAccess: async (): Promise<StreamAccess> =>
      fake.access == null
        ? {
            canFilm: fake.allowed,
            canRequest: false,
            requested: false,
            teamId: 'tem_1'
          }
        : await fake.access(),
    inviteRelationship: async (request: unknown) => {
      fake.requests.push(request)
      return await fake.invite()
    },
    liveStreams: async (gameId: string): Promise<GameLiveStreams> => {
      fake.listed += 1
      if (!fake.allowed) throw new HttpError('notFound', 'Not found')
      return {
        gameId,
        mine: fake.mine,
        others: fake.others,
        canAdd: fake.canAdd,
        maxCameras: 4,
        gameCanAdd: fake.gameCanAdd,
        maxGameCameras: fake.maxGameCameras,
        discarded: fake.discarded
      }
    },
    discardLiveStream: async (gameId: string, id: string) => {
      fake.acted.push(`discard ${id}`)
      await fake.discard()
      fake.mine = fake.mine.filter(one => one.id !== id)
      fake.discarded = [...fake.discarded, id]
      return await fake.client.liveStreams(gameId)
    },
    updateLiveStream: async (
      _gameId: string,
      id: string,
      change: { localRecording?: string }
    ) => {
      fake.patched.push(`${id} ${String(change.localRecording)}`)
      await fake.patch()
      return stream({ id })
    },
    rotateLiveStream: acting('rotate'),
    endLiveStream: acting('end'),
    removeLiveStream: acting('remove'),
    revokeLiveStream: async (gameId: string, id: string) => {
      fake.acted.push(`revoke ${id}`)
      await fake.end()
      return { removed: true, streams: await fake.client.liveStreams(gameId) }
    },
    deleteVideo: async (videoId: string) => {
      fake.acted.push(`deleteVideo ${videoId}`)
      return { id: videoId, removedFromSpace: 0 }
    },
    addLiveStream: async (
      gameId: string,
      label?: string,
      device?: DeviceStreamOptions | CameraSourceOptions
    ) => {
      fake.added.push({ gameId, label, device })
      return await fake.next()
    },
    revealLiveStream: async (_gameId: string, streamId: string) => {
      fake.revealed.push(streamId)
      return await fake.reveal()
    }
  } as unknown as TeamStationClient
  return fake
}

/** What the panel opened, in place of the real camera. */
const opened: StreamingScreenProps[] = []
/** What the panel asked the player above it to play. */
const played: string[] = []
function FakeScreen(props: StreamingScreenProps): React.ReactElement {
  opened.push(props)
  return (
    <button type="button" data-testid="fake-screen" onClick={props.onClose}>
      {props.session.angleName}
    </button>
  )
}

/** Stands in for the system's links: no camera app is here, unless a test says. */
interface FakeLinks extends CameraLinks {
  installed: string[]
  /** Answers a link, or throws, as a test says. */
  answer: (url: string) => Promise<void>
  fired: string[]
}

function fakeLinks(installed: string[] = []): FakeLinks {
  const links: FakeLinks = {
    installed,
    fired: [],
    answer: async () => {},
    canOpenURL: async url => links.installed.includes(url),
    openURL: async url => {
      links.fired.push(url)
      await links.answer(url)
    },
    appInstalled: async () => false,
    openInApp: async url => {
      links.fired.push(url)
      await links.answer(url)
      return true
    }
  }
  return links
}

async function mount(
  fake: FakeClient,
  capabilities: unknown = {
    supported: true,
    deviceModel: 'iPhone 13 Pro',
    canRecordLocally: true
  },
  native: FakePhoneStreamModule = fakePhoneStreamModule({ capabilities }),
  copied: string[] = [],
  hasVideo = true,
  links: FakeLinks = fakeLinks(),
  appState?: AppStateLike,
  launchLimitMs?: number
): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <UserTopicProvider socket={bell}>
          <CameraAnglesPanel
            signedIn
            client={fake.client}
            gameId="gam_1"
            phone={makePhoneStream(native)}
            deviceId={async () => DEVICE_ID}
            Screen={FakeScreen as never}
            copy={text => copied.push(text)}
            links={links}
            hasVideo={hasVideo}
            onPlay={id => played.push(id)}
            appState={appState}
            launchLimitMs={launchLimitMs}
          />
        </UserTopicProvider>
      </ThemeProvider>
    )
    await delay(20)
  })
}

const text = (): string => document.body.textContent ?? ''

/**
 * A modal fades out before it goes, and jsdom runs no CSS animation: its end
 * is announced by hand.
 */
async function settle(): Promise<void> {
  await act(async () => {
    for (const node of document.body.querySelectorAll('div'))
      for (const name of ['animationend', 'webkitAnimationEnd'])
        node.dispatchEvent(new window.Event(name, { bubbles: true }))
    await delay(20)
  })
}

/** Lets what is on its way out finish going. */
async function gone(): Promise<void> {
  await act(async () => {
    await delay(350)
  })
}

function button(words: string): HTMLElement {
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role="button"]')
  ].find(node =>
    // A row's chevron is its ligature's name in a browser.
    (node.textContent ?? '').replace(/chevron_right$/, '').endsWith(words)
  )
  expect(found, words).not.equals(undefined)
  return found!
}

async function press(node: HTMLElement): Promise<void> {
  await act(async () => {
    node.click()
    await delay(20)
  })
}

async function type(value: string): Promise<void> {
  await act(async () => {
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="Camera angle"]'
    )!
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    await delay(10)
  })
}

/**
 * The props of the nearest component around a node that was given this one,
 * read off the node's fiber.
 */
function propsWith(
  node: Element | null,
  prop: string
): Record<string, unknown> {
  const key = Object.keys(node ?? {}).find(name =>
    name.startsWith('__reactFiber$')
  )
  interface Fiber {
    memoizedProps?: Record<string, unknown>
    return?: Fiber
  }
  let fiber = (key == null ? undefined : (node as never)[key]) as
    Fiber | undefined
  while (fiber != null && fiber.memoizedProps?.[prop] == null)
    fiber = fiber.return
  return fiber?.memoizedProps ?? {}
}

/**
 * The props a React Native field was given: the web renderer drops
 * Android-only props such as `disableFullscreenUI` from the DOM.
 */
const fieldProps = (input: Element | null): Record<string, unknown> =>
  propsWith(input, 'onChangeText')

describe('Record Video on a phone', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    opened.length = 0
  })

  it('checks a camera angle’s name by the server’s rules', function () {
    expect(angleNameToSend('  Home Plate ')).equals('Home Plate')
    expect(angleNameToSend('   ')).equals(undefined)
    expect(angleNameProblem('')).equals(null)
    expect(angleNameProblem('x'.repeat(81))).equals(
      'A camera name can be at most 80 characters.'
    )
    expect(angleNameToSend('x'.repeat(81))).equals(undefined)
    expect(angleNameProblem('Home — Plate')).equals(
      'A camera name cannot contain " — ".'
    )
    expect(angleNameToSend('dugout')).equals('dugout')
  })

  it('fills the angle from a one-word suggestion and leaves other fields uncapitalized', async function () {
    const fake = fakeClient()
    await mount(fake)
    await press(button('Record Video'))
    await press(button('Home'))
    expect(
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Camera angle"]'
      )?.value
    ).equals('Home')
    await press(button('Record with this phone'))
    expect(fake.added[0]?.label).equals('Home')

    await act(async () => {
      root?.unmount()
    })
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <TextField label="Email" value="" onChangeText={() => undefined} />
        </ThemeProvider>
      )
      await delay(20)
    })
    expect(
      fieldProps(document.querySelector('input[aria-label="Email"]'))
        .autoCapitalize
    ).equals('none')
  })

  it('offers a phone that cannot record only the external camera, and is hidden from anybody who may not film', async function () {
    await mount(fakeClient(), {
      supported: false,
      deviceModel: '',
      canRecordLocally: false
    })
    await press(button('Record Video'))
    expect(text()).contains('Use external camera')
    expect(text()).not.contains('Record with this phone')
    await act(async () => {
      root?.unmount()
    })
    document.body.innerHTML = ''
    const refused = fakeClient()
    refused.allowed = false
    await mount(refused)
    expect(text()).equals('')
    expect(refused.listed).equals(0)
  })

  it('asks for a stream that keeps no recording on a phone under the start floor', async function () {
    const fake = fakeClient()
    await mount(fake, {
      supported: true,
      deviceModel: 'iPhone 13 Pro',
      canRecordLocally: false
    })
    await press(button('Record Video'))
    await type('Home Plate')
    await press(button('Record with this phone'))
    expect(fake.added[0].device).deep.equals({
      deviceId: DEVICE_ID,
      deviceModel: 'iPhone 13 Pro',
      recordsLocally: false
    })
  })

  it('asks for the angle’s name, shows a 409 inline, then opens the camera on its stream', async function () {
    const fake = fakeClient()
    await mount(fake)
    expect(text()).contains('CAMERAS')
    await press(button('Record Video'))
    expect(text()).contains('Name this camera angle')
    expect(
      document
        .querySelector('input[aria-label="Camera angle"]')
        ?.getAttribute('placeholder')
    ).equals('i.e., Home, 1st, 3rd, Backstop')
    expect(angleSuggestions()).deep.equals(['Home', '1st', '3rd', 'Backstop'])
    for (const label of angleSuggestions()) {
      expect(label.includes(' '), label).equals(false)
      expect(text()).contains(label)
    }
    expect(
      fieldProps(document.querySelector('input[aria-label="Camera angle"]'))
        .autoCapitalize
    ).equals('words')
    // Held sideways, an Android phone edits the name in place.
    expect(
      fieldProps(document.querySelector('input[aria-label="Camera angle"]'))
        .disableFullscreenUI
    ).equals(true)
    // Nothing to send yet: the rows wait.
    await press(button('Record with this phone'))
    expect(fake.added).deep.equals([])
    await type('Home — Plate')
    expect(text()).contains('A camera name cannot contain " — ".')
    await press(button('Record with this phone'))
    expect(fake.added).deep.equals([])

    fake.next = async () => {
      throw new HttpError(
        'conflict',
        'You already have a camera called Home Plate on this game'
      )
    }
    await type('Home Plate')
    await press(button('Record with this phone'))
    expect(text()).contains(
      'You already have a camera called Home Plate on this game'
    )
    expect(fake.added).deep.equals([
      {
        gameId: 'gam_1',
        label: 'Home Plate',
        device: {
          deviceId: DEVICE_ID,
          deviceModel: 'iPhone 13 Pro',
          recordsLocally: true
        }
      }
    ])
    // Typing again clears the refusal.
    await type('Home Plate ')
    expect(text()).not.contains('You already have a camera')

    fake.next = async () => stream({ label: 'Home Plate' })
    await press(button('Record with this phone'))
    await settle()
    expect(text()).not.contains('Name this camera angle')
    expect(opened.at(-1)).to.include({
      deviceId: DEVICE_ID,
      deviceModel: 'iPhone 13 Pro'
    })
    expect(opened.at(-1)?.session).deep.equals({
      gameId: 'gam_1',
      streamId: 'liv_00000000000000000001',
      url: 'rtmp://ingest.example.test:1936/live/ts_00000000000000000000',
      angleName: 'Home Plate',
      localRecording: 'none'
    })
    await press(
      document.querySelector<HTMLElement>('[data-testid="fake-screen"]')!
    )
    expect(document.querySelector('[data-testid="fake-screen"]')).equals(null)
  })

  it('asks for the URL again when the answer leaves it out, and says so when it cannot', async function () {
    const fake = fakeClient()
    fake.next = async () => stream({ url: undefined })
    fake.reveal = async () => stream({ url: undefined })
    await mount(fake)
    await press(button('Record Video'))
    await type('First Base')
    await press(button('Record with this phone'))
    expect(fake.revealed).deep.equals(['liv_00000000000000000001'])
    expect(text()).contains('Try again')
    fake.reveal = async () =>
      stream({ url: 'rtmp://ingest.example.test:1936/live/ts_revealed' })
    await press(button('Record with this phone'))
    expect(opened.at(-1)?.session.url).equals(
      'rtmp://ingest.example.test:1936/live/ts_revealed'
    )
  })

  it('opens empty again, and Cancel leaves without asking the server', async function () {
    const fake = fakeClient()
    await mount(fake)
    await press(button('Record Video'))
    await type('Left Field')
    await press(button('Cancel'))
    await settle()
    expect(text()).not.contains('Name this camera angle')
    await press(button('Record Video'))
    expect(
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Camera angle"]'
      )?.value
    ).equals('')
    expect(fake.added).deep.equals([])
  })

  it('offers the camera panel in a browser and on a phone', async function () {
    const fake = fakeClient()
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <StreamFooter signedIn client={fake.client} gameId="gam_1" hasVideo />
        </ThemeProvider>
      )
      await delay(20)
    })
    expect(host.textContent).contains('Record Video')
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <NativeStreamFooter
            signedIn
            client={fake.client}
            gameId="gam_1"
            hasVideo={false}
          />
        </ThemeProvider>
      )
      await delay(20)
    })
    // With no video, the phone says so here.
    expect(host.textContent).contains('No videos')
  })
})

const OTHER_DEVICE = '00000000-0000-4000-8000-00000000000b'

const byTestId = (id: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`)

/** The labels the open "…" sheet offers, in order. */
const sheetActions = (): string[] =>
  [
    ...document.querySelectorAll<HTMLElement>('[data-testid^="stream-action-"]')
  ].map(node =>
    node.getAttribute('data-testid')!.slice('stream-action-'.length)
  )

/** A take on this phone, as the engine lists it. */
function take(patch: Partial<typeof RECORDING> = {}): typeof RECORDING {
  return { ...RECORDING, gameId: 'gam_1', liveStreamId: 'liv_1', ...patch }
}

/**
 * The person's bell, which the panel hears to read again what somebody may do
 * and, for somebody who films, the cameras: a role given or taken, a request
 * answered.
 */
class Bell {
  private readonly listeners = new Set<UserTopicListener>()
  onUserChanged(topic: UserTopic, listener: UserTopicListener): () => void {
    if (topic !== 'badge') return () => undefined
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  ring(): void {
    for (const listener of [...this.listeners]) listener({ type: 'changed' })
  }
}
const bell = new Bell()

/** A notice that the panel reads again on, sent when a test likes. */
function heldPoll(): { poll: () => Promise<void>; restore: () => void } {
  return {
    poll: async () => {
      await act(async () => {
        bell.ring()
        await delay(20)
      })
    },
    restore: () => undefined
  }
}

describe('the cameras on a game, on a phone', function () {
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Put back after each test.
  const askMotion = AccessibilityInfo.isReduceMotionEnabled
  afterEach(async function () {
    AccessibilityInfo.isReduceMotionEnabled = askMotion
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    opened.length = 0
  })

  it('says on an own idle row why the ingest refused its camera', async function () {
    const fake = fakeClient()
    const refused =
      'TeamStation takes H.264 and HEVC. This stream is vp09, which it cannot store.'
    fake.mine = [
      stream({
        id: 'liv_1',
        label: 'Backstop',
        deviceId: null,
        source: 'rtmp',
        lastError: refused
      })
    ]
    await mount(fake)
    expect(byTestId('angle-row-liv_1')?.textContent).contains(refused)
  })

  it('grows a refusal into a row already showing, rather than drawing it there at once', async function () {
    AccessibilityInfo.isReduceMotionEnabled = async () => false
    const { poll } = heldPoll()
    const fake = fakeClient()
    const idle = stream({
      id: 'liv_1',
      label: 'Backstop',
      deviceId: null,
      source: 'rtmp'
    })
    // A note on another row has asked whether to reduce motion by then.
    const other = stream({
      id: 'liv_2',
      label: 'First Base',
      deviceId: null,
      source: 'rtmp',
      lastError:
        'TeamStation takes H.264 and HEVC. This stream is vp09, which it cannot store.'
    })
    fake.mine = [idle, other]
    await mount(fake)
    expect(byTestId('angle-note-liv_1'), 'nothing to say yet').equals(null)
    expect(
      byTestId('angle-note-liv_2')?.style.height,
      'there from the first'
    ).not.equals('0px')
    const lastError =
      'TeamStation takes 720p to 1080p. This stream is 640 × 360 — change the resolution and start it again.'
    fake.mine = [{ ...idle, lastError }, other]
    await poll()
    const note = byTestId('angle-note-liv_1')
    expect(note?.textContent).equals(lastError)
    // jsdom lays out nothing, so it stands where it starts from.
    expect(note?.style.height).equals('0px')
    expect(note?.style.overflow).equals('hidden')

    // Another refusal takes its place, and an accepted publish clears it.
    const switched = lastError.replace('640 × 360', '320 × 180')
    fake.mine = [{ ...idle, lastError: switched }, other]
    await poll()
    expect(byTestId('angle-row-liv_1')?.textContent).contains(switched)
    expect(byTestId('angle-row-liv_1')?.textContent).not.contains(lastError)
    fake.mine = [idle, other]
    await poll()
    expect(byTestId('angle-note-liv_1')).equals(null)
  })

  it('lists every angle with its subtitle, state and duration, and reads them again on each notice', async function () {
    const poll = heldPoll()
    try {
      const fake = fakeClient()
      fake.mine = [
        stream({
          id: 'liv_1',
          label: 'Home Plate',
          state: 'publishing',
          publishedAt: new Date(Date.now() - 3_900_000).toISOString()
        }),
        stream({
          id: 'liv_2',
          label: 'First Base',
          deviceModel: 'Pixel 10',
          deviceId: OTHER_DEVICE,
          localRecording: 'recorded',
          closesAt: '2026-05-20T17:00:00.000Z',
          durationSec: 125
        }),
        stream({
          id: 'liv_3',
          label: 'Bullpen',
          deviceModel: null,
          deviceId: null,
          source: 'mevo',
          state: 'ended'
        })
      ]
      fake.others = [
        stream({
          id: 'liv_4',
          label: 'Center Field',
          ownerName: 'Shohei O',
          deviceModel: 'iPad Pro',
          deviceId: undefined
        })
      ]
      await mount(fake)
      const subtitle = (id: string): string | null | undefined =>
        byTestId(`angle-subtitle-${id}`)?.textContent
      expect(subtitle('liv_1')).equals('Streaming with iPhone 13 Pro')
      expect(byTestId('angle-state-liv_1')?.textContent).equals('Live')
      expect(byTestId('angle-duration-liv_1')?.textContent).equals('1:05')
      expect(subtitle('liv_2')).equals('Streaming with Pixel 10')
      expect(byTestId('angle-row-liv_2')?.textContent).contains(
        'Recording on Pixel 10 not uploaded'
      )
      expect(byTestId('angle-state-liv_2')?.textContent).equals('Ended')
      expect(byTestId('angle-duration-liv_2')?.textContent).equals('0:02')
      expect(subtitle('liv_3')).equals('Using Mevo')
      expect(byTestId('angle-duration-liv_3')).equals(null)
      expect(subtitle('liv_4')).equals('Waiting for stream from Shohei O')
      expect(byTestId('angle-state-liv_4')?.textContent).equals('Idle')
      expect(text()).contains('Record Video')

      const before = fake.listed
      fake.mine = []
      fake.others = []
      await poll.poll()
      expect(fake.listed).equals(before + 1)
      expect(byTestId('angle-row-liv_1')).equals(null)
    } finally {
      poll.restore()
    }
  })

  it('opens the camera again from this phone’s own rows only', async function () {
    const fake = fakeClient()
    fake.mine = [
      stream({ id: 'liv_1', label: 'Home Plate' }),
      stream({ id: 'liv_2', label: 'First Base', deviceId: OTHER_DEVICE })
    ]
    fake.next = async () => stream({ id: 'liv_1', label: 'Home Plate' })
    await mount(fake)
    expect(byTestId('angle-row-liv_2')?.getAttribute('role')).not.equals(
      'button'
    )
    await press(byTestId('angle-row-liv_2')!)
    expect(fake.added).deep.equals([])

    await press(byTestId('angle-row-liv_1')!)
    expect(fake.added).deep.equals([
      {
        gameId: 'gam_1',
        label: 'Home Plate',
        device: {
          deviceId: DEVICE_ID,
          deviceModel: 'iPhone 13 Pro',
          recordsLocally: true,
          heldStreamId: 'liv_1'
        }
      }
    ])
    expect(opened.at(-1)?.session.streamId).equals('liv_1')
    const listed = fake.listed
    await press(byTestId('fake-screen')!)
    expect(byTestId('fake-screen')).equals(null)
    expect(fake.listed).equals(listed + 1)

    // A refusal is said under the list.
    fake.next = async () => {
      throw new HttpError('gone', 'This camera was ended')
    }
    await press(byTestId('angle-row-liv_1')!)
    expect(text()).contains('This camera was ended')
  })

  it('opens the row tapped by its stream, whatever name the list shows', async function () {
    // A camera whose stored name was cleared is listed by its slot's name,
    // which the server does not find it by: asked by that name alone, it made
    // a second stream, video and slot, and the phone filmed a different angle
    // from the row tapped.
    const fake = fakeClient()
    fake.mine = [stream({ id: 'liv_2', slot: 2, label: 'Camera 2' })]
    fake.next = async () => stream({ id: 'liv_2', slot: 2, label: 'Camera 2' })
    await mount(fake)
    await press(byTestId('angle-row-liv_2')!)
    expect(
      (fake.added.at(-1)?.device as DeviceStreamOptions).heldStreamId
    ).equals('liv_2')
    expect(opened.at(-1)?.session.streamId).equals('liv_2')
  })

  it('offers Rotate key and End on an own camera, End on somebody else’s, and nothing once ended', async function () {
    const fake = fakeClient()
    fake.mine = [
      stream({ id: 'liv_1', label: 'Home Plate' }),
      stream({ id: 'liv_2', label: 'Live One', state: 'publishing' }),
      stream({
        id: 'liv_3',
        label: 'Done One',
        state: 'ended',
        videoId: 'vid_3'
      })
    ]
    fake.others = [
      stream({ id: 'liv_4', label: 'Theirs', ownerName: 'Aaron Judge' }),
      stream({
        id: 'liv_5',
        label: 'Theirs Ended',
        ownerName: 'Aaron Judge',
        state: 'ended'
      })
    ]
    await mount(fake)
    const offered = async (id: string): Promise<string[]> => {
      await press(byTestId(`angle-more-${id}`)!)
      const found = sheetActions()
      await press(button('Cancel'))
      await settle()
      return found
    }
    expect(await offered('liv_1')).deep.equals(['rotate', 'end'])
    expect(await offered('liv_2')).deep.equals(['rotate', 'end'])
    expect(await offered('liv_4')).deep.equals(['end'])
    expect(byTestId('angle-more-liv_3')).equals(null)
    expect(byTestId('angle-more-liv_5')).equals(null)
  })

  it('acts at once off the air but asks twice on it, and for a camera filming elsewhere', async function () {
    const fake = fakeClient()
    fake.mine = [
      stream({ id: 'liv_1', label: 'Home Plate' }),
      stream({ id: 'liv_2', label: 'Live One', state: 'publishing' }),
      stream({ id: 'liv_3', label: 'Elsewhere', deviceId: OTHER_DEVICE })
    ]
    await mount(fake)

    await press(byTestId('angle-more-liv_1')!)
    await press(byTestId('stream-action-rotate')!)
    await settle()
    expect(fake.acted).deep.equals(['rotate liv_1'])

    await press(byTestId('angle-more-liv_2')!)
    await press(byTestId('stream-action-end')!)
    expect(fake.acted).deep.equals(['rotate liv_1'])
    expect(byTestId('stream-action-end')?.textContent).equals('Tap again: End')
    await press(byTestId('stream-action-end')!)
    await settle()
    expect(fake.acted).deep.equals(['rotate liv_1', 'end liv_2'])

    await press(byTestId('angle-more-liv_3')!)
    await press(byTestId('stream-action-end')!)
    expect(fake.acted).deep.equals(['rotate liv_1', 'end liv_2'])
    await press(byTestId('stream-action-end')!)
    await settle()
    expect(fake.acted.at(-1)).equals('end liv_3')

    // A failure stays in the sheet.
    fake.end = async () => {
      throw new HttpError('gone', 'This camera was ended')
    }
    await press(byTestId('angle-more-liv_1')!)
    await press(byTestId('stream-action-end')!)
    expect(text()).contains('This camera was ended')
  })

  it('offers Upload Recording, shows its progress, cancels, retries, and goes when it lands', async function () {
    const native = fakePhoneStreamModule({
      capabilities: {
        supported: true,
        deviceModel: 'iPhone 13 Pro',
        canRecordLocally: true
      },
      recordings: [take()],
      uploadRecording: new Promise(() => {}),
      cancelUpload: undefined
    })
    const fake = fakeClient()
    fake.mine = [stream({ id: 'liv_1', label: 'Home Plate' })]
    await mount(fake, undefined, native)
    expect(byTestId('upload-row-liv_1')?.textContent).equals(
      'Home PlateUpload RecordingProvide a higher-quality copy for future viewing.'
    )

    await press(byTestId('upload-recording-liv_1')!)
    expect(
      native.calls.filter(call => call.name === 'uploadRecording')
    ).deep.equals([
      {
        name: 'uploadRecording',
        args: [
          'liv_1',
          'https://teamstation.example.test/api/v1',
          'token-0000',
          'Home Plate'
        ]
      }
    ])
    expect(byTestId('upload-progress-liv_1')?.textContent).equals(
      'Preparing 0%'
    )
    const emit = async (
      state: string,
      fraction: number,
      message?: string
    ): Promise<void> => {
      await act(async () => {
        native.emitUpload({
          liveStreamId: 'liv_1',
          state,
          fraction,
          bytesSent: 0,
          bytesTotal: 0,
          message
        })
        await delay(20)
      })
    }
    await emit('uploading', 0.42)
    expect(byTestId('upload-progress-liv_1')?.textContent).equals(
      'Uploading 42%'
    )

    await press(byTestId('upload-cancel-liv_1')!)
    expect(native.calls.at(-2)?.name).equals('cancelUpload')
    // The cancelled upload's last word changes nothing.
    await emit('failed', 0.42, 'cancelled')
    expect(byTestId('upload-recording-liv_1')).not.equals(null)

    await press(byTestId('upload-recording-liv_1')!)
    await emit('failed', 0.5, 'The network went away')
    expect(text()).contains('The upload stopped: The network went away')
    await press(byTestId('upload-retry-liv_1')!)
    expect(native.calls.filter(call => call.name === 'uploadRecording')).length(
      3
    )
    await emit('processing', 1)
    expect(byTestId('upload-progress-liv_1')?.textContent).equals(
      'Processing 100%'
    )

    native.answers.recordings = [take({ uploadedAt: 1_790_000_100_000 })]
    await emit('uploaded', 1)
    expect(byTestId('upload-row-liv_1')).equals(null)
  })

  it('draws no camera’s row for an upload’s progress, and what a row does goes by the panel as it is now', async function () {
    const native = fakePhoneStreamModule({
      capabilities: {
        supported: true,
        deviceModel: 'iPhone 13 Pro',
        canRecordLocally: true
      },
      recordings: [take()],
      uploadRecording: new Promise(() => {})
    })
    const fake = fakeClient()
    // Each row reads its camera's length as it is drawn, and nothing else does.
    let drawn = 0
    const counted = (patch: Partial<LiveStream>): LiveStream =>
      Object.defineProperty(stream(patch), 'durationSec', {
        enumerable: true,
        get: () => {
          drawn += 1
          return 60
        }
      })
    fake.mine = [
      counted({ id: 'liv_1', label: 'Home Plate', deviceId: DEVICE_ID }),
      counted({ id: 'liv_2', label: 'Dugout', slot: 2, deviceId: DEVICE_ID }),
      counted({ id: 'liv_3', label: 'Bullpen', slot: 3, state: 'ended' })
    ]
    await mount(fake, undefined, native)
    const progress = async (fraction: number): Promise<void> => {
      await act(async () => {
        native.emitUpload({
          liveStreamId: 'liv_1',
          state: 'uploading',
          fraction,
          bytesSent: 0,
          bytesTotal: 0
        })
        await delay(5)
      })
    }
    await progress(0.1)
    expect(drawn).greaterThan(2)
    drawn = 0
    for (let at = 2; at <= 9; at++) await progress(at / 10)
    expect(byTestId('upload-progress-liv_1')?.textContent).equals(
      'Uploading 90%'
    )
    expect(drawn).equals(0)
    // The row was drawn before the upload began, and still says it is on.
    await press(byTestId('angle-row-liv_1')!)
    expect(text()).contains('Home Plate is still uploading')
  })

  it('says why an upload could not start', async function () {
    const native = fakePhoneStreamModule({
      capabilities: {
        supported: true,
        deviceModel: 'iPhone 13 Pro',
        canRecordLocally: true
      },
      recordings: [take()]
    })
    native.failures.uploadRecording = {
      code: 'noRecording',
      message: 'There is no recording of this camera'
    }
    await mount(fakeClient(), undefined, native)
    await press(byTestId('upload-recording-liv_1')!)
    expect(text()).contains(
      'The upload stopped: There is no recording of this camera'
    )
  })

  it('reads a finished upload, and lists takes after the camera closes', async function () {
    const native = fakePhoneStreamModule({
      capabilities: {
        supported: true,
        deviceModel: 'iPhone 13 Pro',
        canRecordLocally: true
      },
      recordings: [take()],
      uploadRecording: 'vid_1'
    })
    await mount(fakeClient(), undefined, native)
    native.answers.recordings = [take({ uploadedAt: 1_790_000_100_000 })]
    await press(byTestId('upload-recording-liv_1')!)
    expect(byTestId('upload-row-liv_1')).equals(null)
  })

  it('names a take by its angle as the server calls it now, after a rename', async function () {
    const native = fakePhoneStreamModule({
      capabilities: {
        supported: true,
        deviceModel: 'iPhone 13 Pro',
        canRecordLocally: true
      },
      recordings: [
        take({ angleName: 'Second Base' }),
        take({ liveStreamId: 'liv_gone', angleName: 'Left Field' })
      ]
    })
    const fake = fakeClient()
    fake.mine = [stream({ id: 'liv_1', label: 'Third Base' })]
    await mount(fake, undefined, native)
    expect(byTestId('upload-row-liv_1')?.textContent).contains('Third Base')
    expect(byTestId('upload-row-liv_1')?.textContent).not.contains(
      'Second Base'
    )
    // A stream the server no longer lists keeps the take's own name.
    expect(byTestId('upload-row-liv_gone')?.textContent).contains('Left Field')
  })

  it('keeps an uploading angle closed, and Record Video under its name says so', async function () {
    const native = fakePhoneStreamModule({
      capabilities: {
        supported: true,
        deviceModel: 'iPhone 13 Pro',
        canRecordLocally: true
      },
      recordings: [
        take({ uploadId: 'upl_1', uploadRunning: true }),
        take({
          liveStreamId: 'liv_9',
          angleName: 'Left Field',
          gameId: 'gam_other',
          uploadId: 'upl_9'
        })
      ]
    })
    const fake = fakeClient()
    fake.mine = [stream({ id: 'liv_1', label: 'Home Plate' })]
    await mount(fake, undefined, native)
    expect(byTestId('upload-progress-liv_1')?.textContent).equals(
      'Uploading 0%'
    )
    // Another game's take has no row here.
    expect(byTestId('upload-row-liv_9')).equals(null)

    await press(byTestId('angle-row-liv_1')!)
    expect(text()).contains('Home Plate is still uploading')
    expect(fake.added).deep.equals([])

    await press(button('Record Video'))
    await type('home plate')
    await press(button('Record with this phone'))
    expect(text()).contains('home plate is still uploading')
    expect(fake.added).deep.equals([])
  })

  it('films a new camera under the name of an ended one that is uploading', async function () {
    const native = fakePhoneStreamModule({
      capabilities: {
        supported: true,
        deviceModel: 'iPhone 13 Pro',
        canRecordLocally: true
      },
      recordings: [take({ uploadId: 'upl_1', uploadRunning: true })]
    })
    const fake = fakeClient()
    fake.mine = [
      stream({
        id: 'liv_1',
        label: 'Home Plate',
        state: 'ended',
        closesAt: '2026-05-20T17:00:00.000Z'
      })
    ]
    await mount(fake, undefined, native)
    expect(byTestId('upload-progress-liv_1')?.textContent).equals(
      'Uploading 0%'
    )

    await press(button('Record Video'))
    await type('home plate')
    await press(button('Record with this phone'))
    expect(text()).not.contains('still uploading')
    expect(fake.added.map(added => added.label)).deep.equals(['home plate'])
  })

  it('starts a running upload’s row where the engine says it stands, then follows its reports', async function () {
    // Resumed at launch, the upload reported before this panel listened: its
    // row read 0% until the next report, which came only as a part landed.
    const native = fakePhoneStreamModule({
      capabilities: {
        supported: true,
        deviceModel: 'iPhone 13 Pro',
        canRecordLocally: true
      },
      recordings: [
        take({
          uploadId: 'upl_1',
          uploadRunning: true,
          uploadProgress: {
            liveStreamId: 'liv_1',
            state: 'uploading',
            fraction: 0.52,
            bytesSent: 52,
            bytesTotal: 100
          }
        })
      ]
    })
    await mount(fakeClient(), undefined, native)
    expect(byTestId('upload-progress-liv_1')?.textContent).equals(
      'Uploading 52%'
    )
    await act(async () => {
      native.emitUpload({
        liveStreamId: 'liv_1',
        state: 'uploading',
        fraction: 0.61,
        bytesSent: 61,
        bytesTotal: 100
      })
      await delay(20)
    })
    expect(byTestId('upload-progress-liv_1')?.textContent).equals(
      'Uploading 61%'
    )
  })

  it('says an upload cut off in another run was interrupted, and Retry carries it on', async function () {
    const native = fakePhoneStreamModule({
      capabilities: {
        supported: true,
        deviceModel: 'iPhone 13 Pro',
        canRecordLocally: true
      },
      recordings: [take({ uploadId: 'upl_1' })],
      uploadRecording: new Promise(() => {})
    })
    await mount(fakeClient(), undefined, native)
    expect(text()).contains('The upload was interrupted.')
    await press(byTestId('upload-retry-liv_1')!)
    expect(byTestId('upload-progress-liv_1')?.textContent).equals(
      'Preparing 0%'
    )
  })

  it('shows the cameras with Record Video on a phone that cannot record', async function () {
    const fake = fakeClient()
    fake.others = [stream({ id: 'liv_4', label: 'Center Field' })]
    await mount(fake, {
      supported: false,
      deviceModel: '',
      canRecordLocally: false
    })
    expect(byTestId('angle-row-liv_4')).not.equals(null)
    expect(text()).contains('Record Video')
  })
})

const CAN_RECORD = {
  supported: true,
  deviceModel: 'iPhone 13 Pro',
  canRecordLocally: true
}

/** The panel on a game with nothing to play, as `GameScreen` mounts it there. */
async function mountEmpty(
  fake: FakeClient,
  capabilities: unknown = CAN_RECORD
): Promise<void> {
  await mount(
    fake,
    capabilities,
    fakePhoneStreamModule({ capabilities }),
    [],
    false
  )
}

function access(patch: Partial<StreamAccess>): () => Promise<StreamAccess> {
  return async () => ({
    canFilm: false,
    canRequest: false,
    requested: false,
    teamId: 'tem_1',
    ...patch
  })
}

/** How many things the empty state offers to press. */
const actions = (): number =>
  document.querySelectorAll(
    '[data-testid="stream-empty-state"] [role="button"]'
  ).length

const pressId = async (id: string): Promise<void> => {
  const node = byTestId(id)
  expect(node, id).not.equals(null)
  await press(node!)
}

/** Record Video → a name → Use external camera, up to the camera's make. */
async function toSources(name = 'Backstop'): Promise<void> {
  await pressId('record-video')
  await pressId(`angle-suggestion-${name}`)
  await press(button('Use external camera'))
}

/** All the way to the URL, with a camera the server made. */
async function toRtmp(fake: FakeClient): Promise<void> {
  fake.next = async () => {
    const made = stream({
      deviceId: undefined,
      deviceModel: undefined,
      label: 'Backstop',
      url: RTMP_URL
    })
    fake.mine = [made]
    return made
  }
  await toSources()
  await pressId('camera-source-rtmp')
}

const RTMP_URL = 'rtmp://ingest.example.test:1936/live/ts_0000'

describe('the empty state of a game’s Videos tab', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.innerHTML = ''
  })

  it('offers somebody who can film Record Video, once, with its sentence', async function () {
    const fake = fakeClient()
    await mountEmpty(fake)
    expect(text()).contains('No videos')
    expect(text()).contains(
      'Help bring this game to other fans by live streaming with this phone or external camera.'
    )
    expect(text()).not.contains('CAMERAS')
    expect(
      document.querySelectorAll('[data-testid="record-video"]').length
    ).equals(1)
    await pressId('record-video')
    expect(text()).contains('Name this camera angle')
  })

  it('offers a member who cannot film Request access, and says when it went', async function () {
    const fake = fakeClient()
    fake.allowed = false
    fake.access = access({ canRequest: true })
    await mountEmpty(fake)
    expect(text()).contains('Want to record video for this game?')
    expect(text()).not.contains('Record Video')
    expect(fake.listed).equals(0)
    await press(button('Request access'))
    expect(fake.requests).to.have.length(1)
    expect(fake.requests[0]).to.include({
      kind: 'videographer',
      teamId: 'tem_1'
    })
    expect(text()).contains('Request sent')
    await press(button('Request sent'))
    expect(fake.requests).to.have.length(1)
  })

  it('shows a refused request, and a retry is the same request', async function () {
    const fake = fakeClient()
    fake.allowed = false
    fake.access = access({ canRequest: true })
    fake.invite = async () => {
      throw new Error('You are not on this team')
    }
    await mountEmpty(fake)
    await press(button('Request access'))
    expect(text()).contains('You are not on this team')
    fake.invite = async () => ({ id: 'req_1', status: 'pending' })
    await press(button('Request access'))
    expect(text()).contains('Request sent')
    expect(fake.requests).to.have.length(2)
    expect(fake.requests[0]).deep.equals(fake.requests[1])
  })

  it('reads Request sent for a request already waiting', async function () {
    const fake = fakeClient()
    fake.allowed = false
    fake.access = access({ canRequest: true, requested: true })
    await mountEmpty(fake)
    expect(text()).contains('Request sent')
    expect(text()).not.contains('Request access')
  })

  it('offers no action on a past game, or when streamAccess fails', async function () {
    const fake = fakeClient()
    fake.allowed = false
    fake.access = access({ requested: true })
    await mountEmpty(fake)
    expect(text()).contains('No videos')
    expect(actions()).equals(0)
    await act(async () => {
      root?.unmount()
    })
    document.body.innerHTML = ''

    const failed = fakeClient()
    failed.access = async () => {
      throw new HttpError('notFound', 'Not found')
    }
    await mountEmpty(failed)
    expect(text()).contains('No videos')
    expect(actions()).equals(0)
    expect(failed.listed).equals(0)
  })

  it('gives way to the cameras, and to a take waiting on this phone', async function () {
    const fake = fakeClient()
    fake.mine = [stream()]
    await mountEmpty(fake)
    expect(text()).not.contains('No videos')
    expect(text()).contains('CAMERAS')
    await act(async () => {
      root?.unmount()
    })
    document.body.innerHTML = ''

    await mount(
      fakeClient(),
      CAN_RECORD,
      fakePhoneStreamModule({
        capabilities: CAN_RECORD,
        recordings: [take()]
      }),
      [],
      false
    )
    expect(text()).not.contains('No videos')
    expect(text()).contains('Upload Recording')
  })
})

/** The app's state, turned as a test says, and how many listen to it. */
function fakeAppState(): AppStateLike & {
  turn: (state: string) => Promise<void>
  listening: () => number
} {
  const listeners = new Set<(state: string) => void>()
  return {
    addEventListener: (_type, listener) => {
      listeners.add(listener)
      return {
        remove: () => {
          listeners.delete(listener)
        }
      }
    },
    turn: async state => {
      await act(async () => {
        for (const listener of listeners) listener(state)
        await delay(20)
      })
    },
    listening: () => listeners.size
  }
}

describe('what somebody may do changing while the panel is up', function () {
  let poll: ReturnType<typeof heldPoll>
  beforeEach(function () {
    poll = heldPoll()
  })
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.innerHTML = ''
    poll.restore()
  })

  /** Answers `streamAccess` as a test says, counting what it is asked. */
  function access(
    fake: FakeClient,
    first: Partial<StreamAccess>
  ): { asked: () => number; now: (next: Partial<StreamAccess>) => void } {
    let asked = 0
    let answer = first
    fake.access = async () => {
      asked += 1
      return {
        canFilm: false,
        canRequest: true,
        requested: false,
        teamId: 'tem_1',
        ...answer
      }
    }
    return {
      asked: () => asked,
      now: next => {
        answer = next
      }
    }
  }

  const recordVideo = (): Element | null =>
    document.querySelector('[data-testid="record-video"]')
  const phoneReads = (native: FakePhoneStreamModule): number =>
    native.calls.filter(call => call.name === 'recordings').length

  async function mountEmptyWith(
    fake: FakeClient,
    native: FakePhoneStreamModule = fakePhoneStreamModule({
      capabilities: CAN_RECORD
    }),
    appState?: AppStateLike
  ): Promise<void> {
    await mount(fake, CAN_RECORD, native, [], false, fakeLinks(), appState)
  }

  it('reads a failed first answer again until one comes, and brings the camera area back', async function () {
    const fake = fakeClient()
    let failing = true
    let asked = 0
    fake.access = async () => {
      asked += 1
      if (failing) throw new Error('No signal')
      return {
        canFilm: true,
        canRequest: false,
        requested: false,
        teamId: 'tem_1'
      }
    }
    await mountEmptyWith(fake)
    expect(asked).equals(1)
    expect(recordVideo()).equals(null)

    await poll.poll()
    expect(asked).equals(2)
    expect(recordVideo()).equals(null)

    failing = false
    await poll.poll()
    expect(asked).equals(3)
    expect(recordVideo()).not.equals(null)
  })

  it('stops asking about a game out of reach, or for somebody signed out', async function () {
    const unseen = fakeClient()
    let asked = 0
    unseen.access = async () => {
      asked += 1
      throw new HttpError('notFound', 'Not found')
    }
    await mountEmptyWith(unseen)
    await poll.poll()
    expect(asked).equals(1)
    await act(async () => {
      root?.unmount()
    })
    document.body.innerHTML = ''

    const signedOut = fakeClient()
    ;(signedOut.client as { token?: string }).token = undefined
    asked = 0
    signedOut.access = async () => {
      asked += 1
      throw new Error('No signal')
    }
    await mountEmptyWith(signedOut)
    await poll.poll()
    expect(asked).equals(1)
  })

  it('brings Record Video up when a request is approved, asking for nothing else meanwhile', async function () {
    const fake = fakeClient()
    fake.allowed = false
    const answers = access(fake, { requested: true })
    const native = fakePhoneStreamModule({ capabilities: CAN_RECORD })
    await mountEmptyWith(fake, native)
    expect(text()).contains('Request sent')
    expect(recordVideo()).equals(null)
    const reads = phoneReads(native)

    await poll.poll()
    await poll.poll()
    expect(answers.asked()).equals(3)
    expect(fake.listed, 'the list answers 404 until then').equals(0)
    expect(phoneReads(native), 'the phone is left alone').equals(reads)
    expect(recordVideo()).equals(null)

    fake.allowed = true
    answers.now({ canFilm: true, requested: false })
    await poll.poll()
    expect(recordVideo()).not.equals(null)
    expect(text()).not.contains('Request sent')
    expect(fake.listed).equals(1)
  })

  it('starts asking once somebody has asked, whatever a read on its way says', async function () {
    const fake = fakeClient()
    fake.allowed = false
    const answers = access(fake, {})
    const appState = fakeAppState()
    await mountEmptyWith(fake, undefined, appState)
    await poll.poll()
    expect(answers.asked(), 'no reason to ask yet').equals(1)

    // A read begun before the request answers after it.
    const asking = fake.access
    let late: (found: StreamAccess) => void = () => undefined
    fake.access = async () =>
      await new Promise<StreamAccess>(resolve => {
        late = resolve
      })
    await appState.turn('active')
    fake.access = asking

    await press(button('Request access'))
    expect(text()).contains('Request sent')
    await act(async () => {
      late({
        canFilm: false,
        canRequest: true,
        requested: false,
        teamId: 'tem_1'
      })
      await delay(10)
    })
    expect(text()).contains('Request sent')

    answers.now({ requested: true })
    await poll.poll()
    expect(answers.asked()).equals(2)
  })

  /** The idempotency key of each request to film, in the order sent. */
  const keys = (fake: FakeClient): unknown[] =>
    fake.requests.map(
      sent => (sent as { idempotencyKey?: unknown }).idempotencyKey
    )

  // The main path: the key ends with the request that went.
  it('asks again with a new request after a decline, on the same screen', async function () {
    const fake = fakeClient()
    fake.allowed = false
    const answers = access(fake, {})
    await mountEmptyWith(fake)
    await press(button('Request access'))
    answers.now({ requested: true })
    await poll.poll()
    expect(text()).contains('Request sent')

    // A coach declines: the next read brings Request access back.
    answers.now({ requested: false })
    await poll.poll()
    await gone()
    expect(text()).not.contains('Request sent')
    await press(button('Request access'))
    expect(fake.requests).to.have.length(2)
    const [first, second] = keys(fake)
    expect(first).to.be.a('string')
    expect(second).to.be.a('string').and.not.equal(first)
    expect(text()).contains('Request sent')

    answers.now({ requested: true })
    await poll.poll()
    await poll.poll()
    expect(text()).contains('Request sent')
  })

  it('keeps one request through failed sends, and asks anew after a decline', async function () {
    const fake = fakeClient()
    fake.allowed = false
    const answers = access(fake, {})
    let failures = 2
    fake.invite = async () => {
      if (failures > 0) {
        failures -= 1
        throw new Error('No signal')
      }
      return { id: 'req_1', status: 'pending' }
    }
    await mountEmptyWith(fake)
    await press(button('Request access'))
    expect(text()).contains('No signal')
    await press(button('Request access'))
    await press(button('Request access'))
    expect(text()).contains('Request sent')
    const sent = keys(fake)
    expect(sent).to.have.length(3)
    expect(new Set(sent).size, 'one key for one ask').equals(1)

    answers.now({ requested: true })
    await poll.poll()
    answers.now({ requested: false })
    await poll.poll()
    await press(button('Request access'))
    expect(keys(fake)).to.have.length(4)
    expect(keys(fake)[3]).to.be.a('string').and.not.equal(sent[0])
  })

  it('asks anew after a decline of a request whose answer was lost', async function () {
    const fake = fakeClient()
    fake.allowed = false
    const answers = access(fake, {})
    const appState = fakeAppState()
    fake.invite = async () => {
      throw new Error('No signal')
    }
    await mountEmptyWith(fake, undefined, appState)
    await press(button('Request access'))
    expect(text()).contains('No signal')

    // It reached the server all the same, and a later read says so.
    answers.now({ requested: true })
    await appState.turn('active')
    expect(text()).contains('Request sent')
    expect(text(), 'nothing failed after all').not.contains('No signal')
    answers.now({ requested: false })
    await poll.poll()
    await gone()
    expect(text()).not.contains('Request sent')

    fake.invite = async () => ({ id: 'req_2', status: 'pending' })
    await press(button('Request access'))
    const [lost, next] = keys(fake)
    expect(next).to.be.a('string').and.not.equal(lost)
    expect(text()).contains('Request sent')
  })

  it('asks anew when a lost answer’s request was declined before any read', async function () {
    const fake = fakeClient()
    fake.allowed = false
    access(fake, {})
    fake.invite = async () => {
      throw new Error('No signal')
    }
    await mountEmptyWith(fake)
    await press(button('Request access'))
    const [lost] = keys(fake)

    // The server has it and a coach declines it; nothing reads in between,
    // and the same key gets that request back, declined.
    fake.invite = async () =>
      keys(fake).at(-1) === lost
        ? { id: 'req_1', status: 'declined' }
        : { id: 'req_2', status: 'pending' }
    await press(button('Request access'))
    const sent = keys(fake)
    expect(sent).to.have.length(3)
    expect(sent[1]).equals(lost)
    expect(sent[2]).to.be.a('string').and.not.equal(lost)
    expect(text()).contains('Request sent')
    expect(text()).not.contains('No signal')
  })

  it('shows no error from a send that fails once a read has its request waiting', async function () {
    const fake = fakeClient()
    fake.allowed = false
    const answers = access(fake, {})
    const appState = fakeAppState()
    let fail: (error: Error) => void = () => undefined
    fake.invite = async () =>
      await new Promise((_resolve, reject) => {
        fail = reject
      })
    await mountEmptyWith(fake, undefined, appState)
    await press(button('Request access'))

    // Back from another app, a read begun after the tap finds it waiting,
    // and only then does the send's answer fail.
    answers.now({ requested: true })
    await appState.turn('active')
    await act(async () => {
      fail(new Error('No signal'))
      await delay(20)
    })
    expect(text()).contains('Request sent')
    expect(text()).not.contains('No signal')

    answers.now({ requested: false })
    await poll.poll()
    expect(text(), 'declined, with no stale error').not.contains('No signal')
  })

  // Locks a request from before this mount, which holds no key here.
  it('asks again once a request from an earlier visit expires', async function () {
    const fake = fakeClient()
    fake.allowed = false
    const answers = access(fake, { requested: true })
    await mountEmptyWith(fake)
    expect(text()).contains('Request sent')
    answers.now({ requested: false })
    await poll.poll()
    await press(button('Request access'))
    expect(keys(fake)).to.have.length(1)
    expect(keys(fake)[0]).to.be.a('string')
    expect(text()).contains('Request sent')
  })

  it('takes Record Video away with the role, and stops reading the cameras', async function () {
    const fake = fakeClient()
    const answers = access(fake, { canFilm: true })
    const native = fakePhoneStreamModule({ capabilities: CAN_RECORD })
    await mountEmptyWith(fake, native)
    expect(recordVideo()).not.equals(null)
    await poll.poll()
    expect(fake.listed).equals(2)

    answers.now({ canFilm: false })
    await poll.poll()
    expect(recordVideo()).equals(null)
    expect(text()).contains('Request access')
    expect(fake.listed).equals(2)

    const reads = phoneReads(native)
    const asked = answers.asked()
    await poll.poll()
    expect(answers.asked(), 'no reason to go on asking').equals(asked)
    expect(fake.listed).equals(2)
    expect(phoneReads(native)).equals(reads)
  })

  it('takes the rows away with the role where the game has a video', async function () {
    const fake = fakeClient()
    fake.mine = [stream({ id: 'liv_1', label: 'Home Plate' })]
    const answers = access(fake, { canFilm: true })
    await mount(fake)
    expect(text()).contains('Home Plate')
    answers.now({ canFilm: false })
    await poll.poll()
    expect(text()).not.contains('Home Plate')
  })

  it('leaves a running camera up when the role goes, until it closes', async function () {
    const fake = fakeClient()
    fake.mine = [stream({ id: 'liv_1', label: 'Home Plate' })]
    const answers = access(fake, { canFilm: true })
    await mount(fake)
    await press(byTestId('angle-row-liv_1')!)
    expect(byTestId('fake-screen')).not.equals(null)

    answers.now({ canFilm: false })
    await poll.poll()
    await poll.poll()
    expect(byTestId('fake-screen'), 'still filming').not.equals(null)

    await pressId('fake-screen')
    expect(byTestId('fake-screen')).equals(null)
    expect(text()).not.contains('Home Plate')
  })

  it('leaves a sheet in use up when the role goes', async function () {
    const fake = fakeClient()
    const answers = access(fake, { canFilm: true })
    await mountEmptyWith(fake)
    await pressId('record-video')
    expect(text()).contains('Name this camera angle')
    answers.now({ canFilm: false })
    await poll.poll()
    expect(text()).contains('Name this camera angle')
  })

  it('keeps what somebody may do through a failed read, unless the game has gone from them', async function () {
    const fake = fakeClient()
    access(fake, { canFilm: true })
    await mountEmptyWith(fake)
    fake.access = async () => {
      throw new HttpError('offline', 'Cannot reach TeamStation.')
    }
    await poll.poll()
    expect(recordVideo()).not.equals(null)

    fake.access = async () => {
      throw new HttpError('notFound', 'Not found')
    }
    await poll.poll()
    expect(recordVideo()).equals(null)
    expect(text()).contains('No videos')
  })

  it('reads it again when the app comes back to the front, for anybody signed in', async function () {
    const fake = fakeClient()
    fake.allowed = false
    const answers = access(fake, {})
    const appState = fakeAppState()
    await mountEmptyWith(fake, undefined, appState)
    expect(answers.asked()).equals(1)
    await appState.turn('background')
    expect(answers.asked()).equals(1)

    fake.allowed = true
    answers.now({ canFilm: true })
    await appState.turn('active')
    expect(answers.asked()).equals(2)
    expect(recordVideo()).not.equals(null)

    answers.now({ canFilm: false })
    await appState.turn('active')
    expect(recordVideo()).equals(null)
  })

  it('tries again from the front after a first read that failed', async function () {
    const fake = fakeClient()
    fake.allowed = false
    fake.access = async () => {
      throw new HttpError('offline', 'Cannot reach TeamStation.')
    }
    const appState = fakeAppState()
    await mountEmptyWith(fake, undefined, appState)
    expect(text()).not.contains('Request access')
    access(fake, {})
    await appState.turn('active')
    expect(text()).contains('Request access')
  })

  it('asks nothing for nobody signed in, and lets go of the app’s state on the way out', async function () {
    const fake = fakeClient()
    fake.allowed = false
    fake.client.token = undefined
    const answers = access(fake, {})
    const appState = fakeAppState()
    await mountEmptyWith(fake, undefined, appState)
    expect(answers.asked()).equals(1)
    await appState.turn('active')
    expect(answers.asked()).equals(1)
    expect(appState.listening()).equals(2)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    expect(appState.listening()).equals(0)
  })

  it('passes over an answer that comes after the panel has gone', async function () {
    const fake = fakeClient()
    let answer: (found: StreamAccess) => void = () => undefined
    let refuse: (error: Error) => void = () => undefined
    fake.access = async () =>
      await new Promise<StreamAccess>((resolve, reject) => {
        answer = resolve
        refuse = reject
      })
    await mountEmptyWith(fake)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    answer({ canFilm: true, canRequest: false, requested: false, teamId: 't' })
    refuse(new Error('gone'))
    await delay(10)
    expect(fake.listed).equals(0)
  })
})

describe('setting up a camera on a phone', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    opened.length = 0
    document.body.innerHTML = ''
    ;(Platform as { OS: string }).OS = 'web'
  })

  it('fills the field from a pill, and the rows wait for a name that can be sent', async function () {
    const fake = fakeClient()
    await mount(fake)
    await pressId('record-video')
    await press(button('Use external camera'))
    expect(text()).not.contains('Stream with your camera')
    await press(button('Record with this phone'))
    expect(fake.added).deep.equals([])
    await type('Home — Plate')
    await press(button('Use external camera'))
    expect(text()).not.contains('Stream with your camera')
    await pressId('angle-suggestion-Backstop')
    expect(
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Camera angle"]'
      )?.value
    ).equals('Backstop')
    await press(button('Use external camera'))
    expect(text()).contains('Stream with your camera')
  })

  it('opens the camera, not recording, from Record with this phone', async function () {
    const fake = fakeClient()
    await mount(fake)
    await pressId('record-video')
    await pressId('angle-suggestion-Home')
    await press(button('Record with this phone'))
    await settle()
    expect(opened.at(-1)?.session.streamId).equals(stream().id)
    expect(opened.at(-1)?.session.angleName).equals('Home Plate')
  })

  for (const [row, source] of [
    ['GoPro, with its app missing', 'gopro'],
    ['Other camera', 'rtmp']
  ] as const) {
    it(`makes the camera with its source as ${row} opens the RTMP sheet, and not before`, async function () {
      const fake = fakeClient()
      fake.next = async () => stream({ url: RTMP_URL })
      await mount(fake)
      await toSources()
      expect(text()).contains('RTMP compatible camera')
      expect(fake.added, 'nothing made yet').deep.equals([])
      await pressId(`camera-source-${source}`)
      expect(fake.added).deep.equals([
        { gameId: 'gam_1', label: 'Backstop', device: { source } }
      ])
      expect(text()).contains('Stream using RTMP')
      expect(byTestId('rtmp-url')?.textContent).equals(RTMP_URL)
      expect(text()).contains(
        'Use the URL below and enter it into your camera.'
      )
      expect(text()).contains(
        'If your app requests a stream key, leave it blank.'
      )
      expect(text()).contains('HEVC recommended, H.264 accepted.')
      expect(text()).contains(
        'You may now return to the app and stream to the RTMP URL at any time.'
      )
    })
  }

  describe('a camera with its own app', function () {
    afterEach(function () {
      ;(Platform as { OS: string }).OS = 'web'
    })

    const listed = (fake: FakeClient): void => {
      fake.next = async () => {
        const made = stream({
          deviceId: undefined,
          deviceModel: undefined,
          label: 'Backstop',
          source: 'mevo',
          url: RTMP_URL
        })
        fake.mine = [made]
        return made
      }
    }

    async function mountWith(
      fake: FakeClient,
      links: FakeLinks
    ): Promise<void> {
      await mount(
        fake,
        CAN_RECORD,
        fakePhoneStreamModule({ capabilities: CAN_RECORD }),
        [],
        true,
        links
      )
    }

    it('makes the camera, fires its link and leaves it on the tab', async function () {
      ;(Platform as { OS: string }).OS = 'android'
      const fake = fakeClient()
      listed(fake)
      const links = fakeLinks(['mevostream://configure'])
      await mountWith(fake, links)
      await toSources()
      expect(fake.added, 'nothing made yet').deep.equals([])
      await pressId('camera-source-mevo')
      await settle()
      expect(fake.added).deep.equals([
        { gameId: 'gam_1', label: 'Backstop', device: { source: 'mevo' } }
      ])
      expect(links.fired).to.have.length(1)
      expect(links.fired[0]).contains('mevostream://configure/?publishHost=')
      expect(links.fired[0]).contains('encoder=hevc')
      expect(byTestId('camera-source-sheet')).equals(null)
      expect(byTestId('rtmp-url-sheet')).equals(null)
      expect(text()).contains('Using Mevo')
    })

    it('opens the RTMP sheet from the row a link made', async function () {
      const fake = fakeClient()
      listed(fake)
      await mountWith(fake, fakeLinks(['mevostream://configure']))
      await toSources()
      await pressId('camera-source-mevo')
      await settle()
      await pressId(`angle-row-${stream().id}`)
      await settle()
      expect(byTestId('rtmp-url')?.textContent).equals(RTMP_URL)
      expect(fake.added).to.have.length(1)
    })

    it('hands Mevo Studio’s link to its app where no package can be asked about', async function () {
      const fake = fakeClient()
      listed(fake)
      const links = fakeLinks()
      await mountWith(fake, links)
      await toSources()
      await pressId('camera-source-mevoStudio')
      expect(links.fired[0]).contains('https://multicam.mevo.com?link=')
      expect(fake.added[0].device).deep.equals({ source: 'mevoStudio' })
    })

    it('stays on the sheet with Android’s store page up, and makes no camera', async function () {
      ;(Platform as { OS: string }).OS = 'android'
      const fake = fakeClient()
      listed(fake)
      const links = fakeLinks()
      await mountWith(fake, links)
      await toSources()
      await pressId('camera-source-gopro')
      await settle()
      expect(links.fired).deep.equals([
        'https://play.google.com/store/apps/details?id=com.gopro.smarty'
      ])
      expect(fake.added).deep.equals([])
      expect(byTestId('camera-source-sheet')).not.equals(null)
      links.installed.push('goprocontrol://com.gopro.smarty/home')
      await pressId('camera-source-gopro')
      expect(fake.added, 'tapped again once installed').to.have.length(1)
    })

    it('says under the rows why a camera was refused, and fires nothing', async function () {
      const fake = fakeClient()
      fake.next = async () => {
        throw new HttpError('conflict', 'This game already has 4 cameras.')
      }
      const links = fakeLinks(['mevostream://configure'])
      await mountWith(fake, links)
      await toSources()
      await pressId('camera-source-mevo')
      expect(byTestId('camera-source-error')?.textContent).equals(
        'This game already has 4 cameras.'
      )
      expect(byTestId('camera-source-sheet')).not.equals(null)
      expect(links.fired).deep.equals([])
      await pressId('camera-source-rtmp')
      await settle()
      await pressId('rtmp-done')
      await settle()
      await toSources()
      expect(
        byTestId('camera-source-error'),
        'a new attempt starts clean'
      ).equals(null)
    })

    it('says something for a refusal that is no error', async function () {
      const fake = fakeClient()
      fake.next = async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- What a stranger's code may throw.
        throw 'refused'
      }
      await mountWith(fake, fakeLinks(['mevostream://configure']))
      await toSources()
      await pressId('camera-source-mevo')
      expect(byTestId('camera-source-error')).not.equals(null)
    })

    it('makes one camera from two quick taps', async function () {
      const fake = fakeClient()
      let finish = (): void => {}
      fake.next = async () => {
        await new Promise<void>(resolve => {
          finish = resolve
        })
        return stream({ url: RTMP_URL })
      }
      await mountWith(fake, fakeLinks(['mevostream://configure']))
      await toSources()
      await pressId('camera-source-mevo')
      await pressId('camera-source-mevo')
      expect(fake.added).to.have.length(1)
      await act(async () => {
        finish()
        await delay(20)
      })
    })

    describe('while its camera is being made', function () {
      /** A camera the server holds until `finish` lets it go. */
      const heldCamera = (fake: FakeClient): (() => void) => {
        let finish = (): void => {}
        fake.next = async () => {
          await new Promise<void>(resolve => {
            finish = resolve
          })
          const made = stream({
            deviceId: undefined,
            deviceModel: undefined,
            label: 'Backstop',
            source: 'mevo',
            url: RTMP_URL
          })
          fake.mine = [made]
          return made
        }
        return () => {
          finish()
        }
      }
      const sourceSheet = (): boolean =>
        byTestId('camera-source-sheet') != null &&
        text().includes('Stream with your camera')
      const release = async (finish: () => void): Promise<void> => {
        await act(async () => {
          finish()
          await delay(20)
        })
        await settle()
      }

      for (const os of ['android', 'ios']) {
        it(`holds the sheet against Cancel, the backdrop and Android’s back, until the app opens, on ${os}`, async function () {
          ;(Platform as { OS: string }).OS = os
          const fake = fakeClient()
          const finish = heldCamera(fake)
          const links = fakeLinks(['mevostream://configure'])
          links.openInApp = async url => {
            links.fired.push(url)
            return true
          }
          await mountWith(fake, links)
          await toSources()
          await settle()
          await pressId('camera-source-mevo')
          expect(fake.added).to.have.length(1)

          await pressId('sheet-cancel')
          await press(
            document.querySelector<HTMLElement>(
              '[role="button"][aria-label="Cancel"]'
            )!
          )
          await settle()
          expect(sourceSheet(), 'still up').equals(true)
          expect(links.fired, 'nothing yet').deep.equals([])
          // Another row does nothing either, Other camera included.
          await pressId('camera-source-rtmp')
          await pressId('camera-source-gopro')
          expect(fake.added).to.have.length(1)
          expect(byTestId('rtmp-url')).equals(null)

          await release(finish)
          expect(links.fired).to.have.length(1)
          expect(fake.added).to.have.length(1)
          expect(sourceSheet(), 'gone with the app').equals(false)
        })

        it(`shows the URL of a camera whose link would not open, on ${os}`, async function () {
          ;(Platform as { OS: string }).OS = os
          const fake = fakeClient()
          const finish = heldCamera(fake)
          const links = fakeLinks(['mevostream://configure'])
          const refuse = async (): Promise<boolean> => {
            throw new Error('No activity')
          }
          links.openURL = async () => {
            await refuse()
          }
          links.openInApp = refuse
          await mountWith(fake, links)
          await toSources()
          await settle()
          await pressId('camera-source-mevo')
          await release(finish)
          expect(byTestId('rtmp-url')?.textContent).equals(RTMP_URL)
        })
      }

      it('lets go when nothing answers in time, opening nothing however late the answer', async function () {
        ;(Platform as { OS: string }).OS = 'android'
        const fake = fakeClient()
        const finish = heldCamera(fake)
        const links = fakeLinks(['mevostream://configure'])
        await mount(
          fake,
          CAN_RECORD,
          fakePhoneStreamModule({ capabilities: CAN_RECORD }),
          [],
          true,
          links,
          undefined,
          40
        )
        await toSources()
        await pressId('camera-source-mevo')
        await act(async () => {
          await delay(60)
        })
        expect(byTestId('camera-source-error')?.textContent).contains(
          'took too long'
        )
        expect(sourceSheet()).equals(true)

        await release(finish)
        expect(
          links.fired,
          'no app over a sheet that said it failed'
        ).deep.equals([])
        expect(byTestId('rtmp-url')).equals(null)

        await pressId('sheet-cancel')
        await settle()
        expect(sourceSheet(), 'Cancel answers again').equals(false)
      })

      it('lets go of a system that never answers about the app', async function () {
        ;(Platform as { OS: string }).OS = 'android'
        const fake = fakeClient()
        const links = fakeLinks()
        let answer = (_found: boolean): void => {}
        links.canOpenURL = async () =>
          await new Promise<boolean>(resolve => {
            answer = resolve
          })
        await mount(
          fake,
          CAN_RECORD,
          fakePhoneStreamModule({ capabilities: CAN_RECORD }),
          [],
          true,
          links,
          undefined,
          40
        )
        await toSources()
        await pressId('camera-source-mevo')
        await act(async () => {
          await delay(60)
        })
        expect(byTestId('camera-source-error')).not.equals(null)

        await act(async () => {
          answer(true)
          await delay(20)
        })
        expect(fake.added, 'nothing made after that').deep.equals([])
        expect(links.fired).deep.equals([])
      })

      it('opens nothing when the panel goes first', async function () {
        ;(Platform as { OS: string }).OS = 'android'
        const fake = fakeClient()
        const finish = heldCamera(fake)
        const links = fakeLinks(['mevostream://configure'])
        await mountWith(fake, links)
        await toSources()
        await pressId('camera-source-mevo')
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        await act(async () => {
          finish()
          await delay(20)
        })
        expect(links.fired).deep.equals([])
      })

      it('says nothing when the panel goes and a refusal arrives after', async function () {
        ;(Platform as { OS: string }).OS = 'android'
        const fake = fakeClient()
        let refuse = (_error: Error): void => {}
        fake.next = async () =>
          await new Promise<LiveStream>((_resolve, reject) => {
            refuse = reject
          })
        const links = fakeLinks(['mevostream://configure'])
        await mountWith(fake, links)
        await toSources()
        await pressId('camera-source-mevo')
        await act(async () => {
          root?.unmount()
        })
        root = undefined
        await act(async () => {
          refuse(new Error('No'))
          await delay(10)
        })
        expect(links.fired).deep.equals([])
      })
    })

    it('shows the URL of a camera whose link would not open', async function () {
      const fake = fakeClient()
      listed(fake)
      const links = fakeLinks(['mevostream://configure'])
      links.answer = async () => {
        throw new Error('No activity')
      }
      await mountWith(fake, links)
      await toSources()
      await pressId('camera-source-mevo')
      await settle()
      expect(byTestId('rtmp-url')?.textContent).equals(RTMP_URL)
      expect(fake.added, 'the camera is not made again').to.have.length(1)
    })

    it('leaves a missing app to the RTMP sheet on iOS', async function () {
      ;(Platform as { OS: string }).OS = 'ios'
      const fake = fakeClient()
      listed(fake)
      await mountWith(fake, fakeLinks())
      await toSources()
      await settle()
      await pressId('camera-source-gopro')
      await settle()
      expect(byTestId('rtmp-url')?.textContent).equals(RTMP_URL)
      expect(fake.added[0].device).deep.equals({ source: 'gopro' })
    })
  })

  it('asks once, and leaves the camera listed after Done', async function () {
    const fake = fakeClient()
    const copied: string[] = []
    await mount(
      fake,
      CAN_RECORD,
      fakePhoneStreamModule({ capabilities: CAN_RECORD }),
      copied,
      false
    )
    await toRtmp(fake)
    expect(fake.added).to.have.length(1)
    await pressId('rtmp-copy')
    expect(copied).deep.equals([RTMP_URL])
    expect(byTestId('rtmp-copied')?.textContent).equals('Copied')
    await pressId('rtmp-done')
    await settle()
    expect(text()).not.contains('Stream using RTMP')
    expect(text()).contains('Backstop')
    await gone()
    expect(text()).not.contains('No videos')
  })

  it('reveals the URL when the answer leaves it out', async function () {
    const fake = fakeClient()
    fake.next = async () => stream({ url: undefined })
    fake.reveal = async () => stream({ url: RTMP_URL })
    await mount(fake)
    await toSources()
    await pressId('camera-source-gopro')
    expect(fake.revealed).deep.equals([stream().id])
    expect(byTestId('rtmp-url')?.textContent).equals(RTMP_URL)
  })

  for (const os of ['android', 'ios']) {
    it(`makes one camera however often Other camera is tapped as its sheet leaves, on ${os}`, async function () {
      const real = Platform.OS
      Object.defineProperty(Platform, 'OS', { value: os, configurable: true })
      try {
        const fake = fakeClient()
        let made = 0
        fake.next = async () => {
          made += 1
          return stream({
            deviceId: undefined,
            deviceModel: undefined,
            label: 'Backstop',
            url: RTMP_URL
          })
        }
        await mountEmpty(fake)
        await pressId('record-video')
        await settle()
        await pressId('angle-suggestion-Backstop')
        await press(button('Use external camera'))
        await settle()
        const row = byTestId('camera-source-rtmp')!
        await press(row)
        await press(row)
        await press(row)
        await settle()
        expect(made).equals(1)
        expect(text()).contains('Stream using RTMP')
      } finally {
        Object.defineProperty(Platform, 'OS', {
          value: real,
          configurable: true
        })
      }
    })
  }

  it('says why a camera was refused, with no Revoke', async function () {
    const fake = fakeClient()
    fake.next = async () => {
      throw new HttpError('conflict', 'This game already has 4 cameras.')
    }
    await mount(fake)
    await toSources()
    await pressId('camera-source-rtmp')
    expect(text()).contains('This game already has 4 cameras.')
    expect(byTestId('rtmp-revoke')).equals(null)
    await pressId('rtmp-done')
    await settle()
    expect(text()).not.contains('Stream using RTMP')
  })

  it('confirms Revoke with the angle in bold, then leaves the camera to the server', async function () {
    const fake = fakeClient()
    await mountEmpty(fake)
    await toRtmp(fake)
    await pressId('rtmp-revoke')
    expect(text()).contains('Revoke this camera?')
    expect(text()).contains(
      'This will revoke the RTMP URL and cancel the stream of Backstop.'
    )
    expect(byTestId('revoke-angle')?.textContent).equals('Backstop')
    expect(fake.acted).deep.equals([])
    fake.mine = []
    await pressId('revoke-confirm')
    await settle()
    const id = stream().id
    expect(fake.acted).deep.equals([`revoke ${id}`])
    expect(text()).contains('No videos')
    expect(text()).not.contains('Revoke')
  })

  it('asks the server the same whatever the list last said of the camera', async function () {
    const fake = fakeClient()
    await mount(fake)
    await toRtmp(fake)
    fake.mine = [
      stream({ label: 'Backstop', publishedAt: '2026-05-20T16:01:00.000Z' })
    ]
    await pressId('rtmp-done')
    await settle()
    await pressId('record-video')
    await settle()
    await press(button('Cancel'))
    await settle()
    fake.next = async () => stream({ label: 'Backstop', url: RTMP_URL })
    await toSources()
    await pressId('camera-source-rtmp')
    await pressId('rtmp-revoke')
    await pressId('revoke-confirm')
    await settle()
    expect(fake.acted).deep.equals([`revoke ${stream().id}`])
  })

  it('goes back to the URL from Cancel without asking the server again, and a failed Revoke can be retried', async function () {
    const fake = fakeClient()
    await mount(fake)
    await toRtmp(fake)
    await settle()
    await pressId('rtmp-revoke')
    await settle()
    const cancel = byTestId('revoke-sheet')?.querySelector<HTMLElement>(
      '[role="button"]:last-of-type'
    )
    await press(cancel!)
    await settle()
    expect(byTestId('revoke-sheet')).equals(null)
    expect(byTestId('rtmp-url')?.textContent).equals(RTMP_URL)
    expect(fake.added).to.have.length(1)
    expect(fake.revealed).deep.equals([])
    await pressId('rtmp-revoke')
    fake.end = async () => {
      throw new Error('The server is away')
    }
    await pressId('revoke-confirm')
    expect(text()).contains('The server is away')
    expect(text()).contains('Revoke this camera?')
    fake.end = async () => stream()
    await pressId('revoke-confirm')
    await settle()
    expect(text()).not.contains('Revoke this camera?')
  })

  it('waits on iOS for each sheet to leave before the next one comes up', async function () {
    ;(Platform as { OS: string }).OS = 'ios'
    const fake = fakeClient()
    await mount(fake)
    await pressId('record-video')
    await pressId('angle-suggestion-Backstop')
    await press(button('Use external camera'))
    expect(byTestId('camera-source-sheet'), 'still leaving').equals(null)
    await settle()
    expect(byTestId('camera-source-sheet')).not.equals(null)
    fake.next = async () => stream({ label: 'Backstop', url: RTMP_URL })
    await pressId('camera-source-rtmp')
    expect(fake.added, 'made once its sheet is up').deep.equals([])
    await settle()
    expect(fake.added).to.have.length(1)
    await pressId('rtmp-revoke')
    expect(byTestId('revoke-sheet')).equals(null)
    await settle()
    expect(byTestId('revoke-sheet')).not.equals(null)
  })

  it('opens the camera on iOS only once the name sheet has left', async function () {
    ;(Platform as { OS: string }).OS = 'ios'
    const fake = fakeClient()
    await mount(fake)
    await pressId('record-video')
    await pressId('angle-suggestion-Home')
    await press(button('Record with this phone'))
    expect(opened, 'still leaving').deep.equals([])
    await settle()
    expect(opened.at(-1)?.session.streamId).equals(stream().id)
  })

  it('disables Record Video at either limit, and says why', async function () {
    const fake = fakeClient()
    fake.mine = [stream()]
    fake.canAdd = 0
    await mount(fake)
    expect(byTestId('record-video-limit')?.textContent).equals(
      'You already have 4 cameras on this game. End one to add another.'
    )
    await pressId('record-video')
    expect(text()).not.contains('Name this camera angle')
    await act(async () => {
      root?.unmount()
    })
    document.body.innerHTML = ''

    const full = fakeClient()
    full.others = [stream()]
    full.gameCanAdd = 0
    full.maxGameCameras = 8
    await mount(full)
    expect(byTestId('record-video-limit')?.textContent).equals(
      'This game already has 8 cameras. End one to add another.'
    )
    await pressId('record-video')
    expect(text()).not.contains('Name this camera angle')
  })

  it('counts the cameras of a game left above its limit', async function () {
    const fake = fakeClient()
    fake.mine = [1, 2].map(slot =>
      stream({
        id: `liv_0000000000000000000${slot}`,
        slot,
        label: `Cam ${slot}`
      })
    )
    fake.others = [3, 4, 5, 6].map(slot =>
      stream({
        id: `liv_0000000000000000000${slot}`,
        userId: userIdOfGumbo(8),
        slot: slot - 2,
        label: `Other ${slot}`
      })
    )
    fake.canAdd = 0
    fake.gameCanAdd = 0
    fake.maxGameCameras = 4
    await mount(fake)
    expect(byTestId('record-video-limit')?.textContent).equals(
      'This game already has 6 cameras. End one to add another.'
    )
  })

  it('gives the game’s sentence when one person holds all of a game’s cameras', async function () {
    const fake = fakeClient()
    fake.mine = [1, 2, 3, 4].map(slot =>
      stream({
        id: `liv_0000000000000000000${slot}`,
        slot,
        label: `Cam ${slot}`
      })
    )
    fake.canAdd = 0
    fake.gameCanAdd = 0
    fake.maxGameCameras = 4
    await mount(fake)
    expect(byTestId('record-video-limit')?.textContent).equals(
      'This game already has 4 cameras. End one to add another.'
    )
    await pressId('record-video')
    expect(text()).not.contains('Name this camera angle')
  })
})

describe('camera rows on a phone', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    opened.length = 0
    played.length = 0
  })

  /** A native module holding `takes`, and the engine calls made on it. */
  const holding = (...takes: Array<typeof RECORDING>): FakePhoneStreamModule =>
    fakePhoneStreamModule({ capabilities: CAN_RECORD, recordings: takes })
  const called = (native: FakePhoneStreamModule): string[] =>
    native.calls
      .filter(call => ['cancelUpload', 'deleteRecording'].includes(call.name))
      .map(call => `${call.name} ${String(call.args[0])}`)
  /** Cancel on the warning, not the Cancel of an upload's row behind it. */
  const cancelSheet = async (id: string): Promise<void> => {
    const found = [
      ...(byTestId(id)?.querySelectorAll<HTMLElement>('[role="button"]') ?? [])
    ].find(node => node.textContent === 'Cancel')
    expect(found, id).not.equals(undefined)
    await press(found!)
    await settle()
  }
  const rowOrder = (): string[] =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid^="angle-row-"], [data-testid="record-video"]'
      )
    ].map(node => node.getAttribute('data-testid')!.replace('angle-row-', ''))

  it('draws mine then others’, oldest first, and ended rows below Record Video', async function () {
    const fake = fakeClient()
    const at = (minute: number): string =>
      `2026-05-20T16:${String(minute).padStart(2, '0')}:00.000Z`
    fake.mine = [
      stream({ id: 'liv_b', createdAt: at(5), deviceId: OTHER_DEVICE }),
      stream({ id: 'liv_a', createdAt: at(9), state: 'ended' }),
      stream({ id: 'liv_c', createdAt: at(1) }),
      stream({ id: 'liv_d', createdAt: at(2), state: 'ended' })
    ]
    fake.others = [
      stream({ id: 'liv_e', createdAt: at(7), deviceId: undefined }),
      stream({
        id: 'liv_f',
        createdAt: at(0),
        deviceId: undefined,
        closesAt: at(3)
      }),
      stream({ id: 'liv_g', createdAt: at(0), deviceId: undefined })
    ]
    await mount(fake)
    expect(rowOrder()).deep.equals([
      'liv_c',
      'liv_b',
      'liv_g',
      'liv_e',
      'record-video',
      'liv_d',
      'liv_a',
      'liv_f'
    ])
  })

  it('opens the RTMP sheet from an own external row, with no source or a chosen one', async function () {
    const fake = fakeClient()
    fake.mine = [
      stream({
        id: 'liv_1',
        deviceId: null,
        deviceModel: null,
        source: null,
        url: undefined
      })
    ]
    fake.reveal = async () => stream({ id: 'liv_1', url: RTMP_URL })
    await mount(fake)
    expect(byTestId('angle-subtitle-liv_1')?.textContent).equals(
      'Using RTMP URL'
    )
    await press(byTestId('angle-row-liv_1')!)
    await settle()
    expect(fake.revealed).deep.equals(['liv_1'])
    expect(byTestId('rtmp-url')?.textContent).equals(RTMP_URL)
    expect(fake.added).deep.equals([])
  })

  it('plays somebody else’s ended row only when it has a video', async function () {
    const fake = fakeClient()
    fake.others = [
      stream({
        id: 'liv_1',
        deviceId: undefined,
        state: 'ended',
        playableVideoId: 'vid_1'
      }),
      stream({ id: 'liv_2', deviceId: undefined, state: 'ended' }),
      stream({ id: 'liv_3', deviceId: undefined })
    ]
    await mount(fake)
    await press(byTestId('angle-row-liv_1')!)
    expect(played).deep.equals(['vid_1'])
    expect(byTestId('angle-row-liv_2')?.getAttribute('role')).not.equals(
      'button'
    )
    await press(byTestId('angle-row-liv_2')!)
    await press(byTestId('angle-row-liv_3')!)
    expect(played).deep.equals(['vid_1'])
    expect(fake.added).deep.equals([])
  })

  it('shows End on an own phone row elsewhere only, and asks before it ends', async function () {
    const fake = fakeClient()
    fake.mine = [
      stream({ id: 'liv_1', label: 'Mine Here' }),
      stream({
        id: 'liv_2',
        label: 'Third Base',
        deviceId: OTHER_DEVICE,
        deviceModel: 'Pixel 10',
        state: 'publishing'
      }),
      stream({
        id: 'liv_3',
        label: 'Over There',
        deviceId: OTHER_DEVICE,
        state: 'ended'
      }),
      stream({ id: 'liv_4', deviceId: null, deviceModel: null })
    ]
    fake.others = [stream({ id: 'liv_5', deviceId: undefined })]
    await mount(fake)
    for (const id of ['liv_1', 'liv_3', 'liv_4', 'liv_5'])
      expect(byTestId(`angle-end-${id}`), id).equals(null)
    await press(byTestId('angle-row-liv_2')!)
    expect(fake.added).deep.equals([])

    await press(byTestId('angle-end-liv_2')!)
    expect(byTestId('end-camera-angle')?.textContent).equals('Third Base')
    await cancelSheet('end-camera-sheet')
    expect(fake.acted).deep.equals([])

    fake.end = async () => {
      throw new HttpError('badRequest', 'Could not end it')
    }
    await press(byTestId('angle-end-liv_2')!)
    await pressId('end-camera-confirm')
    expect(text()).contains('Could not end it')
    fake.end = async () => stream()
    const listed = fake.listed
    await pressId('end-camera-confirm')
    await settle()
    expect(fake.acted).deep.equals(['end liv_2', 'end liv_2'])
    expect(fake.listed).equals(listed + 1)
  })

  it('warns before the delete button, then deletes the video, the upload and the copy', async function () {
    const fake = fakeClient()
    fake.mine = [
      stream({ id: 'liv_1', state: 'ended' }),
      stream({ id: 'liv_2', label: 'Live One', state: 'publishing' }),
      // Ended a moment ago: listed as ended, still publishing until the
      // ingest closes it, which the server's delete refuses.
      stream({
        id: 'liv_3',
        label: 'Closing',
        state: 'publishing',
        closesAt: '2026-05-20T16:30:00.000Z'
      })
    ]
    const native = holding(take({ uploadRunning: true }))
    await mount(fake, CAN_RECORD, native)
    expect(byTestId('angle-delete-liv_2')).equals(null)
    expect(byTestId('angle-delete-liv_3')).equals(null)

    await press(byTestId('angle-delete-liv_1')!)
    expect(text()).contains('deletes the video of')
    expect(text()).contains('cannot be undone')
    expect(byTestId('delete-video-angle')?.textContent).equals('Home Plate')
    await cancelSheet('delete-video-sheet')
    expect(fake.acted).deep.equals([])
    expect(called(native)).deep.equals([])

    // Refused: nothing on this phone goes.
    fake.discard = async () => {
      throw new HttpError('badRequest', 'That camera is still running')
    }
    await press(byTestId('angle-delete-liv_1')!)
    await pressId('delete-video-confirm')
    expect(text()).contains('That camera is still running')
    expect(called(native)).deep.equals([])

    fake.discard = async () => {}
    await pressId('delete-video-confirm')
    await settle()
    expect(fake.acted).deep.equals(['discard liv_1', 'discard liv_1'])
    expect(byTestId('angle-row-liv_1')).equals(null)
    expect(byTestId('upload-row-liv_1')).equals(null)
    expect(called(native)).deep.equals([
      'cancelUpload liv_1',
      'deleteRecording liv_1'
    ])
  })

  it('asks before each of two deletes, and does both', async function () {
    const fake = fakeClient()
    fake.mine = ['liv_1', 'liv_2'].map(id =>
      stream({ id, state: 'ended', videoId: `vid_${id}` })
    )
    await mount(fake)
    for (const id of ['liv_1', 'liv_2']) {
      await pressId(`angle-delete-${id}`)
      await pressId('delete-video-confirm')
      await settle()
      expect(byTestId('delete-video-confirm')).equals(null)
    }
    expect(fake.acted).deep.equals(['discard liv_1', 'discard liv_2'])
  })

  it('offers each detail only when it applies', async function () {
    const offers = async (
      row: Partial<LiveStream>,
      native: FakePhoneStreamModule
    ): Promise<string[]> => {
      const fake = fakeClient()
      fake.mine = [stream({ id: 'liv_1', state: 'ended', ...row })]
      await mount(fake, CAN_RECORD, native)
      await press(byTestId('angle-row-liv_1')!)
      const found = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid^="video-details-"]'
        )
      ].map(node => node.getAttribute('data-testid')!.slice(14))
      await act(async () => {
        root?.unmount()
      })
      document.body.textContent = ''
      return found
    }
    const base = ['sheet', 'angle', 'delete']
    expect(await offers({}, holding())).deep.equals(base)
    expect(await offers({ deviceId: null }, holding())).deep.equals(base)
    expect(await offers({ playableVideoId: 'vid_1' }, holding())).deep.equals([
      'sheet',
      'angle',
      'play',
      'delete'
    ])
    expect(await offers({}, holding(take()))).deep.equals([
      ...base,
      'upload',
      'delete-copy'
    ])
    expect(
      await offers({}, holding(take({ uploadedAt: 1_790_000_900_000 })))
    ).deep.equals([...base, 'delete-copy'])
    expect(
      await offers({}, holding(take({ uploadRunning: true })))
    ).deep.equals([...base, 'delete-copy'])
    expect(
      await offers(
        { state: 'publishing', closesAt: '2026-05-20T16:30:00.000Z' },
        holding()
      )
    ).deep.equals(['sheet', 'angle'])
  })

  it('plays, uploads and deletes from Video details', async function () {
    const fake = fakeClient()
    fake.mine = [
      stream({ id: 'liv_1', state: 'ended', playableVideoId: 'vid_1' })
    ]
    const native = holding(take())
    await mount(fake, CAN_RECORD, native)
    const details = async (): Promise<void> => {
      await press(byTestId('angle-row-liv_1')!)
      expect(byTestId('video-details-angle')?.textContent).equals('Home Plate')
    }

    await details()
    await pressId('video-details-play')
    await settle()
    expect(played).deep.equals(['vid_1'])
    expect(fake.added).deep.equals([])

    await details()
    await pressId('video-details-upload')
    await settle()
    expect(
      native.calls.filter(call => call.name === 'uploadRecording')
    ).lengthOf(1)

    // Cancel on the warning goes back to the details.
    await details()
    await pressId('video-details-delete')
    await settle()
    await cancelSheet('delete-video-sheet')
    expect(byTestId('video-details-sheet')).not.equals(null)
    await pressId('sheet-cancel')
    await settle()
    expect(byTestId('video-details-sheet')).equals(null)
    expect(fake.acted).deep.equals([])
  })

  it('deletes the local copy after asking, and tells the server', async function () {
    const fake = fakeClient()
    fake.mine = [
      stream({ id: 'liv_1', state: 'ended', localRecording: 'recorded' })
    ]
    const native = holding(take())
    await mount(fake, CAN_RECORD, native)
    await press(byTestId('angle-row-liv_1')!)
    await pressId('video-details-delete-copy')
    await settle()
    expect(text()).contains('deletes the copy of')
    await cancelSheet('delete-copy-sheet')
    expect(called(native)).deep.equals([])

    await pressId('video-details-delete-copy')
    await settle()
    native.answers.recordings = []
    fake.patch = async () => {
      throw new HttpError('badRequest', 'Offline')
    }
    await pressId('delete-copy-confirm')
    await settle()
    expect(called(native)).deep.equals([
      'cancelUpload liv_1',
      'deleteRecording liv_1'
    ])
    expect(fake.patched[0]).equals('liv_1 removed')
    expect(fake.acted).deep.equals([])
    // Back on the details, which no longer offer a copy.
    expect(byTestId('video-details-sheet')).not.equals(null)
    expect(byTestId('video-details-delete-copy')).equals(null)
  })

  it('shows a refused local delete in its sheet', async function () {
    const fake = fakeClient()
    fake.mine = [stream({ id: 'liv_1', state: 'ended' })]
    const native = holding(take())
    native.failures.deleteRecording = { code: 'stillRecording' }
    await mount(fake, CAN_RECORD, native)
    await press(byTestId('angle-row-liv_1')!)
    await pressId('video-details-delete-copy')
    await settle()
    await pressId('delete-copy-confirm')
    expect(byTestId('delete-copy-sheet')).not.equals(null)
    expect(fake.patched).deep.equals([])
  })

  it('deletes a take the list says was discarded, and no other, again after a refusal', async function () {
    const poll = heldPoll()
    try {
      const fake = fakeClient()
      fake.discarded = ['liv_1']
      fake.mine = [stream({ id: 'liv_2', state: 'ended' })]
      const native = holding(take(), take({ liveStreamId: 'liv_2' }))
      native.failures.deleteRecording = { code: 'uploadInProgress' }
      await mount(fake, CAN_RECORD, native)
      expect(byTestId('upload-row-liv_1')).equals(null)
      expect(byTestId('upload-row-liv_2')).not.equals(null)
      expect(called(native)).deep.equals([
        'cancelUpload liv_1',
        'deleteRecording liv_1'
      ])
      delete native.failures.deleteRecording
      native.calls.length = 0
      await poll.poll()
      expect(called(native)).deep.equals([
        'cancelUpload liv_1',
        'deleteRecording liv_1'
      ])
      expect(fake.acted).deep.equals([])
    } finally {
      poll.restore()
    }
  })

  it('asks the phone nothing more at each poll once no take is of a discarded camera', async function () {
    const poll = heldPoll()
    try {
      const reads = async (discarded: string[]): Promise<number> => {
        const fake = fakeClient()
        fake.discarded = discarded
        fake.mine = [stream({ id: 'liv_2', state: 'ended' })]
        const native = holding(take({ liveStreamId: 'liv_2' }))
        await mount(fake, CAN_RECORD, native)
        const before = native.calls.filter(
          call => call.name === 'recordings'
        ).length
        await poll.poll()
        await poll.poll()
        const after = native.calls.filter(
          call => call.name === 'recordings'
        ).length
        await act(async () => {
          root?.unmount()
        })
        expect(called(native)).deep.equals([])
        return after - before
      }
      expect(await reads(['liv_1'])).equals(await reads([]))
    } finally {
      poll.restore()
    }
  })

  it('says removed only for this phone’s own recorded row it holds no take of', async function () {
    const fake = fakeClient()
    fake.mine = [
      stream({ id: 'liv_1', localRecording: 'recorded' }),
      stream({ id: 'liv_2', localRecording: 'recorded' }),
      stream({ id: 'liv_3', localRecording: 'none' }),
      stream({ id: 'liv_4', localRecording: 'uploaded' }),
      stream({
        id: 'liv_5',
        localRecording: 'recorded',
        deviceId: OTHER_DEVICE
      })
    ]
    fake.others = [
      stream({ id: 'liv_6', localRecording: 'recorded', deviceId: undefined })
    ]
    const poll = heldPoll()
    try {
      await mount(fake, CAN_RECORD, holding(take({ liveStreamId: 'liv_2' })))
      expect(fake.patched).deep.equals(['liv_1 removed'])
      await poll.poll()
      expect(fake.patched).deep.equals(['liv_1 removed'])
    } finally {
      poll.restore()
    }
  })

  it('says nothing until the takes have been read', async function () {
    const fake = fakeClient()
    fake.mine = [stream({ id: 'liv_1', localRecording: 'recorded' })]
    const native = holding()
    native.failures.recordings = { code: 'notReady' }
    await mount(fake, CAN_RECORD, native)
    expect(fake.patched).deep.equals([])
  })

  it('trusts a read of the takes made after the list’s, and says it again after a failure', async function () {
    const poll = heldPoll()
    try {
      const fake = fakeClient()
      fake.mine = [stream({ id: 'liv_1', localRecording: 'recorded' })]
      // The hook's read predates the take; the read after the list finds it.
      const native = holding()
      const reads = { count: 0 }
      const recordings = native.recordings.bind(native)
      native.recordings = async () => {
        reads.count += 1
        native.answers.recordings = reads.count > 1 ? [take()] : []
        return await recordings()
      }
      await mount(fake, CAN_RECORD, native)
      expect(reads.count).greaterThan(1)
      expect(fake.patched).deep.equals([])

      // The take goes, and the first word fails.
      native.recordings = recordings
      native.answers.recordings = []
      fake.patch = async () => {
        throw new HttpError('badRequest', 'Offline')
      }
      await poll.poll()
      expect(fake.patched).deep.equals(['liv_1 removed'])
      fake.patch = async () => {}
      await poll.poll()
      expect(fake.patched).deep.equals(['liv_1 removed', 'liv_1 removed'])
      await poll.poll()
      expect(fake.patched).lengthOf(2)
    } finally {
      poll.restore()
    }
  })

  it('waits on iOS for Video details to leave before the warning comes up', async function () {
    const real = Platform.OS
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true })
    try {
      const fake = fakeClient()
      fake.mine = [stream({ id: 'liv_1', state: 'ended' })]
      await mount(fake)
      await press(byTestId('angle-row-liv_1')!)
      await pressId('video-details-delete')
      await settle()
      expect(byTestId('delete-video-confirm')).not.equals(null)
    } finally {
      Object.defineProperty(Platform, 'OS', {
        value: real,
        configurable: true
      })
    }
  })
})

describe('web camera management', function () {
  async function renderWeb(fake: FakeClient, hasVideo = false): Promise<void> {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <UserTopicProvider socket={bell}>
            <StreamFooter
              signedIn
              client={fake.client}
              gameId="gam_1"
              hasVideo={hasVideo}
              onPlay={id => played.push(id)}
            />
          </UserTopicProvider>
        </ThemeProvider>
      )
      await delay(10)
    })
  }
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    played.length = 0
    document.body.replaceChildren()
  })
  for (const role of ['viewer', 'pending', 'guest', 'nonmember', 'offline']) {
    it(`shows the appropriate empty state for a ${role}`, async function () {
      const fake = fakeClient()
      fake.access =
        role === 'guest' || role === 'offline'
          ? async () => {
              throw new HttpError(
                role === 'guest' ? 'unauthorized' : 'offline',
                'Cannot read'
              )
            }
          : access({
              canRequest: role === 'viewer' || role === 'pending',
              requested: role === 'pending'
            })
      await renderWeb(fake)
      expect(text()).contains('No videos')
      expect(byTestId('record-video')).equals(null)
      expect(fake.listed).equals(0)
      if (role === 'viewer') {
        await pressId('request-access')
        expect(fake.requests.length).equals(1)
        expect(text()).contains('Request sent')
      } else if (role === 'pending') expect(text()).contains('Request sent')
      else expect(byTestId('request-access')).equals(null)
    })
  }
  it('omits controls when a spectator has a video', async function () {
    const fake = fakeClient()
    fake.allowed = false
    await renderWeb(fake, true)
    expect(text()).equals('')
  })
  it('sets up an external camera and reopens and revokes the URL', async function () {
    const fake = fakeClient()
    await renderWeb(fake)
    expect(text()).contains('with an external camera')
    await pressId('record-video')
    expect(byTestId('record-with-phone')).equals(null)
    await pressId('angle-suggestion-Home')
    await pressId('use-external-camera')
    expect(text()).contains('Mevo Studio')
    await pressId('sheet-cancel')
    await toRtmp(fake)
    expect(text()).contains('HEVC recommended, H.264 accepted.')
    await pressId('rtmp-copy')
    expect(text()).contains('Copied')
    await pressId('rtmp-done')
    await pressId('angle-row-' + fake.mine[0].id)
    await pressId('rtmp-revoke')
    await press(button('Cancel'))
    expect(text()).contains('Stream using RTMP')
    await pressId('rtmp-revoke')
    await pressId('revoke-confirm')
    expect(fake.acted).includes('revoke ' + fake.mine[0].id)
  })
  it('keeps the RTMP sheet drawn as it slides away, and asks afresh the next time', async function () {
    const fake = fakeClient()
    fake.mine = [stream({ id: 'one', deviceId: null, source: 'rtmp' })]
    await renderWeb(fake, true)
    await pressId('angle-row-one')
    const sheet = byTestId('rtmp-url-sheet')
    expect(sheet).not.equals(null)
    expect(byTestId('rtmp-copied')).equals(null)
    await pressId('rtmp-copy')
    expect(byTestId('rtmp-copied')?.textContent).equals('Copied')
    await pressId('rtmp-done')
    // The same sheet, on its way out.
    expect(byTestId('rtmp-url-sheet')).equals(sheet)
    await settle()
    expect(byTestId('rtmp-url-sheet')).equals(null)
    await pressId('angle-row-one')
    expect(byTestId('rtmp-url-sheet')).not.equals(null)
    expect(byTestId('rtmp-copied')).equals(null)
  })
  it('keeps every other sheet drawn as it slides away, whether it closed or gave way to the next', async function () {
    const fake = fakeClient()
    fake.mine = [
      stream({ id: 'rtmp', deviceId: null, source: 'rtmp' }),
      stream({ id: 'phone', deviceId: OTHER_DEVICE }),
      stream({ id: 'over', state: 'ended', videoId: 'v1' })
    ]
    await renderWeb(fake, true)
    /** The sheet with this in it, up, until `leave`; then on its way out. */
    const leaves = async (
      inside: string,
      leave: () => Promise<void>
    ): Promise<void> => {
      const part = byTestId(inside)
      expect(part, inside).not.equals(null)
      const words = part!.textContent
      await leave()
      expect(byTestId(inside), `${inside} sliding away`).equals(part)
      expect(part!.textContent).equals(words)
      await settle()
      expect(byTestId(inside), `${inside} gone`).equals(null)
    }
    const cancel = async (): Promise<void> => {
      await press(button('Cancel'))
    }
    await pressId('record-video')
    await pressId('angle-suggestion-Home')
    await leaves('angle-name-prompt', async () => {
      await pressId('use-external-camera')
      expect(byTestId('camera-source-sheet')).not.equals(null)
    })
    await leaves('camera-source-sheet', cancel)
    await pressId('angle-more-rtmp')
    await leaves('stream-action-rotate', cancel)
    await pressId('angle-row-over')
    await leaves('video-details-sheet', async () => {
      await pressId('video-details-delete')
    })
    await leaves('delete-video-sheet', async () => {
      await cancel()
      expect(byTestId('video-details-sheet')).not.equals(null)
    })
    await leaves('video-details-sheet', cancel)
    await pressId('angle-end-phone')
    await leaves('end-camera-sheet', cancel)
    await pressId('angle-row-rtmp')
    await leaves('rtmp-url-sheet', async () => {
      await pressId('rtmp-revoke')
    })
    // The camera goes from the list as its confirmation slides away.
    fake.mine = fake.mine.slice(1)
    await pressId('revoke-confirm')
    expect(fake.acted).includes('revoke rtmp')
    expect(byTestId('revoke-confirm')?.getAttribute('aria-busy')).equals('true')
    await settle()
    expect(byTestId('revoke-sheet')).equals(null)
  })
  it('turns a row live in place: its word gives way, and its duration grows in', async function () {
    const { poll } = heldPoll()
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Put back after.
    const asked = AccessibilityInfo.isReduceMotionEnabled
    AccessibilityInfo.isReduceMotionEnabled = async () => false
    try {
      const fake = fakeClient()
      const idle = stream({ id: 'one', deviceId: null, source: 'rtmp' })
      fake.mine = [idle]
      await renderWeb(fake, true)
      await act(async () => {
        await delay(20)
      })
      const chip = byTestId('angle-state-one')!
      expect(chip.textContent).equals('Idle')
      const grey = chip.style.backgroundColor
      expect(byTestId('angle-duration-one')).equals(null)
      fake.mine = [
        {
          ...idle,
          state: 'publishing',
          publishedAt: new Date().toISOString()
        }
      ]
      await poll()
      expect(byTestId('angle-state-one')).equals(chip)
      expect(chip.textContent).contains('Live')
      const duration = byTestId('angle-duration-one')!
      // jsdom lays out nothing, so it stands where it starts from.
      expect(duration.parentElement!.parentElement!.style.height).equals('0px')
      await act(async () => {
        await delay(250)
      })
      expect(chip.style.backgroundColor).not.equals(grey)
      fake.mine = [idle]
      await poll()
      await act(async () => {
        await delay(300)
      })
      expect(chip.style.backgroundColor).equals(grey)
      expect(byTestId('angle-duration-one')).equals(null)
    } finally {
      AccessibilityInfo.isReduceMotionEnabled = asked
    }
  })
  it('uses the server’s game and personal limits and reports slots freed elsewhere', async function () {
    const fake = fakeClient()
    fake.gameCanAdd = 0
    fake.maxGameCameras = 7
    fake.canAdd = 0
    await renderWeb(fake, true)
    expect(text()).contains('7 cameras')
    await act(async () => {
      fake.gameCanAdd = 1
      bell.ring()
      await delay(10)
    })
    expect(text()).contains('4 cameras')
    await act(async () => {
      fake.canAdd = 1
      bell.ring()
      await delay(10)
    })
    expect(byTestId('record-video-limit')).equals(null)
  })
  for (const action of ['revoke', 'end', 'delete'] as const) {
    it(`keeps a newer sheet open when a dismissed ${action} finishes`, async function () {
      const fake = fakeClient()
      fake.mine = [
        stream({
          id: 'old',
          deviceId: action === 'end' ? DEVICE_ID : undefined,
          state: action === 'delete' ? 'ended' : 'idle',
          videoId: action === 'delete' ? 'vid_old' : null
        }),
        stream({ id: 'next', deviceId: undefined }),
        stream({ id: 'next-ended', state: 'ended', videoId: 'vid_next' })
      ]
      let finish!: () => void
      const pending = new Promise<void>(resolve => {
        finish = resolve
      })
      fake.end = async () => {
        await pending
        return stream()
      }
      fake.discard = async () => {
        await pending
      }
      await renderWeb(fake, true)
      if (action === 'revoke') {
        await pressId('angle-row-old')
        await pressId('rtmp-revoke')
      } else await pressId(`angle-${action}-old`)
      const confirmation =
        action === 'revoke'
          ? 'revoke'
          : action === 'end'
            ? 'end-camera'
            : 'delete-video'
      await pressId(`${confirmation}-confirm`)
      await press(
        byTestId(
          `${confirmation}-sheet`
        )!.parentElement!.querySelector<HTMLElement>('[aria-label="Cancel"]')!
      )
      if (action === 'revoke') await pressId('rtmp-done')
      if (action === 'revoke') {
        await pressId('record-video')
        await type('New angle')
      } else
        await pressId(`angle-row-${action === 'end' ? 'next' : 'next-ended'}`)
      const newer =
        action === 'revoke'
          ? 'angle-name-prompt'
          : action === 'end'
            ? 'rtmp-url-sheet'
            : 'video-details-sheet'
      expect(byTestId(newer)).not.equals(null)
      const reads = fake.listed
      await act(async () => {
        finish()
        await delay(20)
      })
      expect(byTestId(newer)).not.equals(null)
      expect(fake.listed).greaterThan(reads)
      if (action === 'revoke')
        expect(
          document.querySelector<HTMLInputElement>(
            'input[aria-label="Camera angle"]'
          )?.value
        ).equals('New angle')
    })
  }
  it('shows remote phone controls and diagnostic data and confirms ending the camera', async function () {
    const fake = fakeClient()
    fake.mine = [
      stream({
        id: 'phone',
        localRecording: 'recorded',
        status: {
          liveStreamId: 'phone',
          ingress: {
            receivingPackets: true,
            publishing: true,
            bytesReceived: 1024,
            bytesPerSecond: 750000
          },
          outputs: [
            {
              label: 'broadcast',
              kind: 'hls',
              state: 'connected',
              bytesWritten: 2048,
              bytesPerSecond: 500000,
              recordedSec: 12,
              restartCount: 1,
              lastError: 'Interrupted'
            }
          ]
        }
      })
    ]
    await renderWeb(fake)
    expect(text()).not.contains('Receiving 6.0 Mbit/s')
    const status = button('Stream status')
    expect(status.getAttribute('aria-expanded')).equals('false')
    await press(status)
    expect(status.getAttribute('aria-expanded')).equals('true')
    expect(text()).contains('Receiving 6.0 Mbit/s')
    expect(text()).contains('reconnected 1×')
    expect(text()).contains('Interrupted')
    await press(status)
    await act(async () => {
      await delay(300)
    })
    expect(text()).not.contains('Receiving 6.0 Mbit/s')
    await press(button('Show stream URL'))
    expect(text()).contains('Stream using RTMP')
    await pressId('rtmp-done')
    await pressId('angle-end-phone')
    await pressId('end-camera-confirm')
    expect(fake.acted).includes('end phone')
    await pressId('angle-more-phone')
    await pressId('stream-action-rotate')
    expect(fake.acted).includes('rotate phone')
  })
  it('plays somebody else’s ended video, restricts their live camera and deletes only an own ended row', async function () {
    const fake = fakeClient()
    fake.mine = [
      stream({
        id: 'mine',
        state: 'ended',
        playableVideoId: 'v1',
        videoId: 'v1',
        durationSec: 120
      })
    ]
    fake.others = [
      stream({
        id: 'live',
        state: 'publishing',
        publishedAt: new Date().toISOString()
      }),
      stream({ id: 'ended', state: 'ended', playableVideoId: 'v2' })
    ]
    await renderWeb(fake, true)
    expect(text()).contains('Live')
    expect(text()).contains('0:02')
    await pressId('angle-more-live')
    expect(sheetActions()).deep.equals(['end'])
    await press(button('Cancel'))
    await pressId('angle-row-ended')
    await pressId('angle-row-mine')
    expect(byTestId('video-details-upload')).equals(null)
    await pressId('video-details-play')
    expect(played).deep.equals(['v2', 'v1'])
    await pressId('angle-delete-mine')
    await press(button('Cancel'))
    await pressId('angle-row-mine')
    await pressId('video-details-delete')
    await press(button('Cancel'))
    expect(byTestId('video-details-sheet')).not.equals(null)
    await pressId('video-details-delete')
    await pressId('delete-video-confirm')
    expect(byTestId('angle-row-mine')).equals(null)
    expect(fake.acted).includes('discard mine')
  })
  it('reports linked camera creation failures and allows another choice', async function () {
    const fake = fakeClient()
    fake.next = async () => {
      throw new Error('Game is full')
    }
    await renderWeb(fake)
    await toSources()
    await pressId('camera-source-mevo')
    expect(text()).contains('Game is full')
    expect(fake.added[0].device).deep.equals({ source: 'mevo' })
    await pressId('sheet-cancel')
    await settle()
    expect(byTestId('camera-source-sheet')).equals(null)
  })
  it('shows an operator’s last stream error even without ingest diagnostics', async function () {
    const fake = fakeClient()
    fake.mine = [stream({ status: null, lastError: 'Lost connection' })]
    await renderWeb(fake)
    expect(text()).contains('Lost connection')
  })
  it('moves an operator’s stream error to its row’s own line once it is a refusal', async function () {
    const { poll } = heldPoll()
    const fake = fakeClient()
    const idle = stream({ id: 'liv_1', deviceId: null, source: 'rtmp' })
    fake.mine = [{ ...idle, lastError: 'Lost connection' }]
    await renderWeb(fake)
    expect(byTestId('angle-note-liv_1')).equals(null)
    const refused =
      'TeamStation takes H.264 and HEVC. This stream is vp09, which it cannot store.'
    fake.mine = [{ ...idle, lastError: refused }]
    await poll()
    expect(byTestId('angle-note-liv_1')?.textContent).equals(refused)
    expect(text().split(refused)).length(2)
  })
  it('keeps the created camera and shows the RTMP sheet if its address cannot form a maker link', async function () {
    const fake = fakeClient()
    const camera = stream({
      deviceId: undefined,
      source: 'mevo',
      url: 'invalid-address'
    })
    fake.next = async () => {
      fake.mine = [camera]
      return camera
    }
    await renderWeb(fake)
    await toSources()
    await pressId('camera-source-mevo')
    expect(text()).contains('Stream using RTMP')
    expect(fake.added.length).equals(1)
    await pressId('rtmp-done')
    expect(byTestId('angle-row-' + camera.id)).not.equals(null)
  })
  it('never navigates from an abandoned source setup when its server answer arrives', async function () {
    const fake = fakeClient()
    let finish: (camera: LiveStream) => void = () => {}
    let signal: AbortSignal | undefined
    fake.client.addLiveStream = async (_game, _name, _source, options) => {
      signal = options?.signal
      return await new Promise(resolve => {
        finish = resolve
      })
    }
    await renderWeb(fake)
    await toSources()
    await pressId('camera-source-gopro')
    await act(async () => {
      root!.unmount()
      root = undefined
    })
    expect(signal?.aborted).equals(true)
    await act(async () => {
      finish(stream())
      await delay(10)
    })
    expect(byTestId('camera-source-sheet')).equals(null)
  })
  it('discards a pending camera read when access is revoked', async function () {
    const fake = fakeClient()
    let finishRead: (rows: GameLiveStreams) => void = () => {}
    fake.client.liveStreams = async () =>
      await new Promise(resolve => {
        finishRead = resolve
      })
    await renderWeb(fake, true)
    fake.allowed = false
    await act(async () => {
      // The role taken away rings the person's bell.
      bell.ring()
      await delay(10)
      finishRead({
        gameId: 'gam_1',
        mine: [stream()],
        others: [],
        maxCameras: 4,
        canAdd: 1,
        gameCanAdd: 1,
        maxGameCameras: 4,
        discarded: []
      })
      await delay(10)
    })
    expect(text()).equals('')
  })
})

/** Every view is laid out, 50 px tall, in the commit that draws it. */
function layOutEveryView(): () => void {
  const proto = window.HTMLElement.prototype
  const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
  const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get: () => document.body
  })
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get: () => 50
  })
  return () => {
    Object.defineProperty(proto, 'offsetParent', parent)
    Object.defineProperty(proto, 'offsetHeight', height)
  }
}

describe('a camera’s row coming and going', function () {
  let restore: Array<() => void> = []
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
    for (const back of restore) back()
  })
  const order = (): string[] =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid^="angle-row-"], [data-testid="record-video"]'
      )
    ].map(node => node.getAttribute('data-testid')!.replace('angle-row-', ''))
  /** The box around a row that eases its height. */
  const boxOf = (id: string): HTMLElement | null => {
    let node = byTestId(`angle-row-${id}`)
    while (node != null && node.style.marginTop !== '-14px')
      node = node.parentElement
    return node
  }

  for (const Footer of [StreamFooter, NativeStreamFooter]) {
    it(`grows and shrinks in its place, ${Footer === StreamFooter ? 'in a browser' : 'on a phone'}`, async function () {
      restore = [preferMotion(false), layOutEveryView()]
      const { poll } = heldPoll()
      const fake = fakeClient()
      const camera = (id: string, minute: number): LiveStream =>
        stream({
          id,
          deviceId: null,
          source: 'rtmp',
          createdAt: `2026-05-20T16:0${minute}:00.000Z`
        })
      const [first, second, third] = [
        camera('a', 1),
        camera('b', 2),
        camera('c', 3)
      ]
      fake.mine = [first, third]
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <UserTopicProvider socket={bell}>
              <Footer signedIn client={fake.client} gameId="gam_1" hasVideo />
            </UserTopicProvider>
          </ThemeProvider>
        )
        await delay(30)
      })
      // The first stand there at once.
      expect(order()).deep.equals(['a', 'c', 'record-video'])
      expect(boxOf('a')!.style.height).equals('auto')
      const kept = byTestId('angle-row-c')

      fake.mine = [first, second, third]
      fake.canAdd = 0
      await poll()
      expect(order()).deep.equals(['a', 'b', 'c', 'record-video'])
      const coming = parseFloat(boxOf('b')!.style.height)
      expect(coming).lessThan(50)
      const limit = byTestId('record-video-limit')!
      expect(limit.textContent).contains('4 cameras')
      await act(async () => {
        await delay(350)
      })
      expect(boxOf('b')!.style.height).equals('auto')

      fake.mine = [first, third]
      fake.canAdd = 1
      await poll()
      // Still there, on its way out, and taking no taps.
      expect(order()).deep.equals(['a', 'b', 'c', 'record-video'])
      const leaving = boxOf('b')!
      expect(leaving.getAttribute('aria-hidden')).equals('true')
      expect(leaving.style.pointerEvents).equals('none')
      expect(byTestId('record-video-limit')).equals(limit)
      await act(async () => {
        await delay(350)
      })
      expect(order()).deep.equals(['a', 'c', 'record-video'])
      expect(byTestId('angle-row-c')).equals(kept)
      expect(byTestId('record-video-limit')).equals(null)
    })
  }

  it('moves nothing in a browser with Reduce Motion on in a box that holds what comes or goes', async function () {
    const proto = window.HTMLElement.prototype
    restore = [
      preferMotion(true),
      layOutEveryView(),
      () => {
        Reflect.deleteProperty(proto, 'getBoundingClientRect')
      }
    ]
    // Each view stands 50 px lower for every row before it.
    Object.defineProperty(proto, 'getBoundingClientRect', {
      configurable: true,
      value(this: HTMLElement) {
        const before = [
          ...document.querySelectorAll('[data-testid^="angle-row-"]')
        ].filter(
          row =>
            row.closest('[aria-hidden="true"]') == null &&
            (row.compareDocumentPosition(this) &
              window.Node.DOCUMENT_POSITION_FOLLOWING) !==
              0
        )
        return new window.DOMRect(0, before.length * 50, 100, 50)
      }
    })
    /** The boxes Reanimated has moved since this was last asked. */
    const moved = (): HTMLElement[] => {
      const boxes = [
        ...document.querySelectorAll<HTMLElement>('[style*="REA-LAYOUT"]')
      ]
      for (const box of boxes) box.style.animationName = ''
      return boxes
    }
    const { poll } = heldPoll()
    const fake = fakeClient()
    const camera = (id: string, minute: number): LiveStream =>
      stream({
        id,
        deviceId: null,
        source: 'rtmp',
        createdAt: `2026-05-20T16:0${minute}:00.000Z`
      })
    const [first, second, third] = [
      camera('a', 1),
      camera('b', 2),
      camera('c', 3)
    ]
    const status = {
      liveStreamId: 'c',
      ingress: {
        receivingPackets: false,
        publishing: false,
        bytesReceived: 0,
        bytesPerSecond: 0
      },
      outputs: []
    }
    fake.mine = [first, third]
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <UserTopicProvider socket={bell}>
            <StreamFooter
              signedIn
              client={fake.client}
              gameId="gam_1"
              hasVideo
            />
          </UserTopicProvider>
        </ThemeProvider>
      )
      await delay(30)
    })
    moved()

    // A camera comes, and with it the limit's line and another's status.
    fake.mine = [first, second, { ...third, status }]
    fake.canAdd = 0
    await poll()
    const limit = byTestId('record-video-limit')!
    const details = button('Stream status')
    const down = moved()
    for (const id of ['record-video', 'angle-row-c'])
      expect(
        down.some(box => box.contains(byTestId(id))),
        id
      ).equals(true)
    for (const come of [limit, details])
      expect(down.some(box => box.contains(come))).equals(false)

    // It goes, and they with it, once the fade that took the others down is
    // over: moved again within it, they come back in that one.
    await act(async () => {
      await delay(420)
    })
    fake.mine = [first, third]
    fake.canAdd = 1
    await poll()
    const up = moved()
    for (const id of ['record-video', 'angle-row-c'])
      expect(
        up.some(box => box.contains(byTestId(id))),
        id
      ).equals(true)
    for (const gone of [limit, details])
      expect(up.some(box => box.contains(gone))).equals(false)
  })
})

/** The waits before a read is made again, held until a test runs them. */
function heldRetries(): {
  /** How long each wait set so far is, in ms. */
  waits: number[]
  pending: () => number
  /** Runs what waits, and lets what it reads be answered. */
  run: () => Promise<void>
  restore: () => void
} {
  const real = globalThis.setTimeout
  const realClear = globalThis.clearTimeout
  const held = new Map<number, () => void>()
  const waits: number[] = []
  let next = 0
  globalThis.setTimeout = ((run: () => void, ms?: number) => {
    // Every other timer here is shorter than the first wait.
    if (ms == null || ms < 1000) return real(run, ms)
    waits.push(ms)
    held.set(--next, run)
    return next
  }) as typeof setTimeout
  globalThis.clearTimeout = ((
    id: Parameters<typeof clearTimeout>[0] | number
  ) => {
    if (typeof id === 'number' && held.delete(id)) return
    realClear(id)
  }) as typeof clearTimeout
  return {
    waits,
    pending: () => held.size,
    run: async () => {
      const runs = [...held.values()]
      held.clear()
      await act(async () => {
        for (const run of runs) run()
        await delay(20)
      })
    },
    restore: () => {
      globalThis.setTimeout = real
      globalThis.clearTimeout = realClear
    }
  }
}

const offline = (): HttpError =>
  new HttpError('offline', 'Cannot reach TeamStation.')

/** Has the camera list fail, for as long as a test says. */
function failingCameras(fake: FakeClient): { failing: boolean } {
  const state = { failing: false }
  const read = fake.client.liveStreams.bind(fake.client)
  fake.client.liveStreams = async gameId => {
    if (!state.failing) return await read(gameId)
    fake.listed += 1
    throw offline()
  }
  return state
}

/** Draws the web panel, and again with other props on the same one. */
async function drawWeb(
  fake: FakeClient,
  props: { hasVideo?: boolean } = {}
): Promise<DrawnPanel> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const draw = async ({ hasVideo = false }): Promise<void> => {
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <UserTopicProvider socket={bell}>
            <StreamFooter
              signedIn
              client={fake.client}
              gameId="gam_1"
              hasVideo={hasVideo}
            />
          </UserTopicProvider>
        </ThemeProvider>
      )
      await delay(20)
    })
  }
  await draw(props)
  return { draw, again: heldPoll().poll }
}

/** A panel on show, however it is read again. */
interface DrawnPanel {
  /** Draws it again with other props. */
  draw: (next: { hasVideo?: boolean }) => Promise<void>
  /** Has it read again what the person may do, for anybody. */
  again: () => Promise<void>
}

/** Draws the phone's panel, and again with other props on the same one. */
async function drawPhone(
  fake: FakeClient,
  props: { hasVideo?: boolean; signedIn?: boolean } = {},
  native = fakePhoneStreamModule({ capabilities: CAN_RECORD }),
  appState = fakeAppState()
): Promise<DrawnPanel> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const phone = makePhoneStream(native)
  const deviceId = async (): Promise<string> => DEVICE_ID
  const links = fakeLinks()
  const { signedIn = true } = props
  const draw = async ({ hasVideo = false }): Promise<void> => {
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <UserTopicProvider socket={bell}>
            <CameraAnglesPanel
              signedIn={signedIn}
              client={fake.client}
              gameId="gam_1"
              phone={phone}
              deviceId={deviceId}
              Screen={FakeScreen as never}
              links={links}
              hasVideo={hasVideo}
              appState={appState}
            />
          </UserTopicProvider>
        </ThemeProvider>
      )
      await delay(20)
    })
  }
  await draw(props)
  return {
    draw,
    // The bell is heard only for somebody who films or has asked to.
    again: async () => {
      await appState.turn('active')
    }
  }
}

const LIVE = stream({
  id: 'one',
  deviceId: null,
  source: 'rtmp',
  state: 'publishing',
  publishedAt: '2026-05-20T16:00:00.000Z'
})
const ENDED = { ...LIVE, state: 'ended' as const }

describe('the web camera list after a failed read', function () {
  let retries: ReturnType<typeof heldRetries>
  const { poll } = heldPoll()
  beforeEach(function () {
    retries = heldRetries()
  })
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
    retries.restore()
  })
  const state = (): string | null | undefined =>
    byTestId('angle-state-one')?.textContent

  it('U9 shows the camera ended once the read made again is answered, with no other notice', async function () {
    const fake = fakeClient()
    fake.mine = [LIVE]
    const cameras = failingCameras(fake)
    await drawWeb(fake, { hasVideo: true })
    expect(state()).contains('Live')
    expect(retries.waits).deep.equals([])

    fake.mine = [ENDED]
    cameras.failing = true
    await poll()
    expect(state()).contains('Live')
    expect(retries.pending()).equals(1)

    cameras.failing = false
    await retries.run()
    await gone()
    expect(state()).equals('Ended')
    expect(retries.pending()).equals(0)
    expect(fake.listed).equals(3)
  })

  it('U10 goes on after two failures, each wait longer though access is answered', async function () {
    const fake = fakeClient()
    fake.mine = [LIVE]
    const cameras = failingCameras(fake)
    await drawWeb(fake, { hasVideo: true })
    cameras.failing = true
    await poll()
    await retries.run()
    expect(retries.waits).to.have.length(2)
    expect(retries.waits[0]).within(1000, 1200)
    expect(retries.waits[1]).within(2000, 2400)
    fake.mine = [ENDED]
    cameras.failing = false
    await retries.run()
    await gone()
    expect(state()).equals('Ended')
    expect(retries.pending()).equals(0)
  })

  it('U11 brings the cameras and Record Video up after a first read that failed', async function () {
    const fake = fakeClient()
    fake.mine = [LIVE]
    fake.access = async () => {
      throw offline()
    }
    await drawWeb(fake, { hasVideo: true })
    expect(text()).equals('')
    expect(retries.pending()).equals(1)
    fake.access = undefined
    await retries.run()
    expect(state()).contains('Live')
    expect(byTestId('record-video')).not.equals(null)
    expect(retries.pending()).equals(0)
  })

  for (const code of ['unauthorized', 'forbidden', 'notFound'] as const) {
    it(`U12 clears the panel on ${code}, and asks nothing again`, async function () {
      const fake = fakeClient()
      fake.mine = [LIVE]
      await drawWeb(fake, { hasVideo: true })
      fake.access = async () => {
        throw new HttpError(code, 'No')
      }
      await poll()
      await gone()
      expect(text()).equals('')
      expect(retries.waits).deep.equals([])
    })
  }

  it('U12 clears the panel when the read made again finds the role gone', async function () {
    const fake = fakeClient()
    fake.mine = [LIVE]
    const cameras = failingCameras(fake)
    await drawWeb(fake, { hasVideo: true })
    cameras.failing = true
    await poll()
    fake.allowed = false
    await retries.run()
    await gone()
    expect(text()).equals('')
    expect(retries.pending()).equals(0)
  })

  it('U13 leaves no timer while the page is hidden, or once the panel has gone', async function () {
    const turn = async (visibility: string): Promise<void> => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => visibility
      })
      await act(async () => {
        document.dispatchEvent(new window.Event('visibilitychange'))
      })
    }
    const fake = fakeClient()
    const cameras = failingCameras(fake)
    cameras.failing = true
    try {
      await drawWeb(fake, { hasVideo: true })
      expect(retries.pending()).equals(1)
      await turn('hidden')
      expect(retries.pending()).equals(0)
      await turn('visible')
      expect(retries.pending()).equals(1)
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      expect(retries.pending()).equals(0)
    } finally {
      Reflect.deleteProperty(document, 'visibilityState')
    }
  })
})

/** The box that eases the height of what this is in. */
function easing(node: HTMLElement | null): HTMLElement | null {
  let at = node
  while (at?.style.height === '') at = at.parentElement
  return at
}

/** What a test reads of the page, frame after frame, while something moves. */
async function during<T>(read: () => T): Promise<T[]> {
  const seen: T[] = []
  await act(async () => {
    const end = Date.now() + 400
    while (Date.now() < end) {
      seen.push(read())
      await delay(5)
    }
  })
  return seen
}

/** Whether something is drawn only as it goes, out of reach of any tap. */
const leaving = (node: HTMLElement | null): boolean =>
  node?.closest('[aria-hidden="true"][inert]') != null

/** Expects heights on their way between none and the 50 px of every view. */
function expectMoved(seen: number[], way: 'grows' | 'shrinks'): void {
  const heights = seen.filter(height => !Number.isNaN(height))
  expect(
    heights.some(height => height > 1 && height < 49),
    `${way}: ${heights.join(' ')}`
  ).equals(true)
  const [first] = heights
  const last = heights[heights.length - 1]
  if (way === 'grows') expect(last).greaterThan(first)
  else expect(last).lessThan(first)
}

const height = (node: HTMLElement | null) => (): number =>
  parseFloat(easing(node)?.style.height ?? '')
/** Each copy of a line, and whether it is on its way out. */
const linesOf = (testId: string): string[] =>
  [...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)].map(
    line => `${line.textContent}${leaving(line) ? ', leaving' : ''}`
  )
const viewer = (requested = false): (() => Promise<StreamAccess>) =>
  access({ canRequest: true, requested })
const films = access({ canFilm: true })
/** The heading over a game's cameras. */
const camerasTitle = (): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('div')].find(
    node => node.children.length === 0 && node.textContent === 'CAMERAS'
  )!

/** Motion on, every view laid out and the retries held, for each case. */
function movingPanels(): { retries: () => ReturnType<typeof heldRetries> } {
  let retries: ReturnType<typeof heldRetries>
  let restore: Array<() => void> = []
  beforeEach(function () {
    retries = heldRetries()
    restore = [retries.restore, preferMotion(false), layOutEveryView()]
  })
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
    for (const back of restore) back()
  })
  return { retries: () => retries }
}

/**
 * The cases of what moves as a late answer changes the panel, which are the
 * same on the web and on a phone.
 */
function lateAnswerCases(
  drawPanel: (
    fake: FakeClient,
    props?: { hasVideo?: boolean }
  ) => Promise<DrawnPanel>,
  keeps: string,
  moves: string
): void {
  const { retries } = movingPanels()

  it(`${keeps} keeps "No videos" until the cameras are read, then crosses to them`, async function () {
    const fake = fakeClient()
    const cameras = failingCameras(fake)
    fake.access = async () => {
      throw offline()
    }
    await drawPanel(fake)
    await gone()
    const empty = byTestId('stream-empty-state')
    expect(empty).not.equals(null)

    fake.access = films
    cameras.failing = true
    await retries().run()
    expect(byTestId('stream-empty-state')).equals(empty)
    expect(leaving(empty)).equals(false)
    expect(byTestId('record-video')).equals(null)
    expect(retries().pending()).equals(1)

    cameras.failing = false
    fake.mine = [LIVE]
    await retries().run()
    expect(byTestId('stream-empty-state')).equals(empty)
    expect(leaving(empty)).equals(true)
    expect(byTestId('angle-row-one')).not.equals(null)
    expect(leaving(byTestId('angle-row-one'))).equals(false)
    await gone()
    expect(byTestId('stream-empty-state')).equals(null)
    expect(byTestId('angle-row-one')).not.equals(null)
  })

  it(`${moves} grows "No videos" in, and shrinks it out for the game’s first video`, async function () {
    const fake = fakeClient()
    fake.access = viewer()
    const { draw } = await drawPanel(fake)
    const empty = byTestId('stream-empty-state')
    expectMoved(await during(height(empty)), 'grows')
    expect(easing(empty)!.style.height).equals('auto')

    await draw({ hasVideo: true })
    expect(byTestId('stream-empty-state')).equals(empty)
    expect(leaving(empty)).equals(true)
    expectMoved(await during(height(empty)), 'shrinks')
    expect(byTestId('stream-empty-state')).equals(null)
    expect(text()).equals('')
  })

  it(`${moves} grows one group of lines in as the other shrinks out, each with its gap`, async function () {
    const fake = fakeClient()
    fake.access = viewer()
    const { again } = await drawPanel(fake)
    await gone()
    for (const [from, to, next] of [
      ['request-access', 'record-video', films],
      ['record-video', 'request-access', viewer()]
    ] as const) {
      const goes = easing(byTestId(from))!
      fake.access = next
      await again()
      const comes = easing(byTestId(to))!
      expect(leaving(byTestId(from)), from).equals(true)
      expect(leaving(byTestId(to)), to).equals(false)
      for (const box of [goes, comes]) {
        expect(box.style.marginTop).equals('-14px')
        expect((box.firstElementChild as HTMLElement).style.paddingTop).equals(
          '14px'
        )
      }
      const seen = await during(() => [
        parseFloat(goes.style.height),
        parseFloat(comes.style.height)
      ])
      expectMoved(
        seen.map(([out]) => out),
        'shrinks'
      )
      expectMoved(
        seen.map(([, into]) => into),
        'grows'
      )
      expect(byTestId(from)).equals(null)
    }
  })

  /** Each copy of the request pill, its look and whether it is on its way out. */
  const pills = (): string[] =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="request-access"]'
      )
    ].map(
      pill =>
        (pill.getAttribute('aria-busy') === 'true'
          ? 'sending'
          : pill.textContent) + (leaving(pill) ? ', leaving' : '')
    )

  it(`${moves} crosses the request pill when a read says it was asked or declined`, async function () {
    const fake = fakeClient()
    fake.access = viewer()
    const { again } = await drawPanel(fake)
    fake.access = viewer(true)
    await again()
    expect(pills()).deep.equals(['Request sent', 'Request access, leaving'])
    await gone()
    expect(pills()).deep.equals(['Request sent'])
    fake.access = viewer()
    await again()
    expect(pills()).deep.equals(['Request access', 'Request sent, leaving'])
    await gone()
    expect(pills()).deep.equals(['Request access'])
    await pressId('request-access')
    expect(fake.requests).to.have.length(1)
  })

  it(`${moves} crosses the pill to its spinner and on, with a failure’s line growing in and out`, async function () {
    const fake = fakeClient()
    fake.access = viewer()
    let answer: (sent: unknown) => void = () => undefined
    let fail: (error: Error) => void = () => undefined
    fake.invite = async () =>
      await new Promise((resolve, reject) => {
        answer = resolve
        fail = reject
      })
    await drawPanel(fake)
    await gone()
    await pressId('request-access')
    expect(pills()).deep.equals(['sending', 'Request access, leaving'])
    await gone()
    expect(pills()).deep.equals(['sending'])

    await act(async () => {
      fail(new Error('No signal'))
      await delay(10)
    })
    expect(pills()).deep.equals(['Request access', 'sending, leaving'])
    const line = [...document.querySelectorAll<HTMLElement>('div')].find(
      node => node.children.length === 0 && node.textContent === 'No signal'
    )!
    expect(easing(line)!.style.marginTop).equals('-14px')
    expectMoved(await during(height(line)), 'grows')
    expect(pills()).deep.equals(['Request access'])

    await pressId('request-access')
    expect(fake.requests).to.have.length(2)
    expect(leaving(line)).equals(true)
    expectMoved(await during(height(line)), 'shrinks')
    expect(text()).not.contains('No signal')

    await act(async () => {
      answer({ id: 'req_1', status: 'pending' })
      await delay(10)
    })
    expect(pills()).deep.equals(['Request sent', 'sending, leaving'])
    await gone()
    expect(pills()).deep.equals(['Request sent'])
  })

  it(`${moves} crosses once to Request sent when a read has the request before its answer`, async function () {
    const fake = fakeClient()
    fake.access = viewer()
    let answer: (sent: unknown) => void = () => undefined
    fake.invite = async () =>
      await new Promise(resolve => {
        answer = resolve
      })
    const { again } = await drawPanel(fake)
    await pressId('request-access')
    await gone()
    fake.access = viewer(true)
    await again()
    expect(pills()).deep.equals(['Request sent', 'sending, leaving'])
    await gone()
    await act(async () => {
      answer({ id: 'req_1', status: 'pending' })
      await delay(10)
    })
    expect(pills()).deep.equals(['Request sent'])
  })

  it(`${moves} eases Record Video to full as a retry’s answer frees a place, its limit line shrinking out`, async function () {
    const fake = fakeClient()
    fake.canAdd = 0
    const cameras = failingCameras(fake)
    const { again } = await drawPanel(fake, { hasVideo: true })
    await gone()
    const pill = byTestId('record-video')!
    expect(pill.style.opacity).equals('0.5')
    cameras.failing = true
    await again()
    cameras.failing = false
    fake.canAdd = 1
    await retries().run()
    const limit = byTestId('record-video-limit')
    const seen = await during(() => [
      Number(pill.style.opacity),
      height(limit)()
    ])
    expect(byTestId('record-video')).equals(pill)
    expect(
      seen.some(([opacity]) => opacity > 0.5 && opacity < 1),
      seen.map(([opacity]) => opacity).join(' ')
    ).equals(true)
    expect(pill.style.opacity).equals('1')
    expectMoved(
      seen.map(([, line]) => line),
      'shrinks'
    )
    expect(byTestId('record-video-limit')).equals(null)
  })

  it(`${moves} crosses the limit line’s words when a read has another limit`, async function () {
    const fake = fakeClient()
    fake.gameCanAdd = 0
    fake.maxGameCameras = 7
    fake.canAdd = 0
    const { again } = await drawPanel(fake, { hasVideo: true })
    await gone()
    fake.gameCanAdd = 1
    await again()
    const game = 'This game already has 7 cameras. End one to add another.'
    const own =
      'You already have 4 cameras on this game. End one to add another.'
    expect(linesOf('record-video-limit')).deep.equals([own, `${game}, leaving`])
    await gone()
    expect(linesOf('record-video-limit')).deep.equals([own])
  })
}

describe('what a late answer changes on the web camera panel', function () {
  lateAnswerCases(drawWeb, 'U23', 'U24')

  it('U24 grows the section in, and shrinks it out with the role as an open sheet slides away', async function () {
    const fake = fakeClient()
    fake.access = films
    const { again } = await drawWeb(fake, { hasVideo: true })
    const title = camerasTitle()
    expectMoved(await during(height(title)), 'grows')
    await pressId('record-video')
    const sheet = byTestId('angle-name-prompt')
    expect(sheet).not.equals(null)

    fake.access = viewer()
    await again()
    expect(leaving(title)).equals(true)
    expect(byTestId('angle-name-prompt')).equals(sheet)
    expectMoved(await during(height(title)), 'shrinks')
    expect(byTestId('record-video')).equals(null)
    expect(byTestId('angle-name-prompt'), 'sliding away').equals(sheet)
    await settle()
    expect(byTestId('angle-name-prompt')).equals(null)
  })
})

/** Has each read of the cameras wait until a test answers it. */
function heldCameras(fake: FakeClient): Array<{
  answer: (mine: LiveStream[]) => Promise<void>
  fail: () => Promise<void>
}> {
  const reads: ReturnType<typeof heldCameras> = []
  fake.client.liveStreams = async () =>
    await new Promise<GameLiveStreams>((resolve, reject) => {
      reads.push({
        answer: async mine => {
          await act(async () => {
            resolve(listOf(mine))
            await delay(20)
          })
        },
        fail: async () => {
          await act(async () => {
            reject(offline())
            await delay(20)
          })
        }
      })
    })
  return reads
}

function listOf(mine: LiveStream[]): GameLiveStreams {
  return {
    gameId: 'gam_1',
    mine,
    others: [],
    canAdd: 4,
    maxCameras: 4,
    gameCanAdd: 4,
    maxGameCameras: 4,
    discarded: []
  }
}

describe('the phone camera list after a failed read', function () {
  let retries: ReturnType<typeof heldRetries>
  const { poll } = heldPoll()
  beforeEach(function () {
    retries = heldRetries()
  })
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
    retries.restore()
  })
  const state = (id = 'one'): string | null | undefined =>
    byTestId(`angle-state-${id}`)?.textContent
  const phoneModule = (): FakePhoneStreamModule =>
    fakePhoneStreamModule({ capabilities: CAN_RECORD })
  /** An upload lands, after which the cameras alone are read. */
  const uploaded = async (native: FakePhoneStreamModule): Promise<void> => {
    await act(async () => {
      native.emitUpload({
        liveStreamId: 'landed',
        state: 'uploaded',
        fraction: 1,
        bytesSent: 1,
        bytesTotal: 1
      })
      await delay(20)
    })
  }

  it('U14 shows the camera ended once the read made again is answered, with no other notice', async function () {
    const fake = fakeClient()
    fake.mine = [LIVE]
    const cameras = failingCameras(fake)
    await drawPhone(fake, { hasVideo: true })
    expect(state()).contains('Live')
    expect(retries.waits).deep.equals([])

    fake.mine = [ENDED]
    cameras.failing = true
    await poll()
    expect(state()).contains('Live')
    expect(retries.pending()).equals(1)

    cameras.failing = false
    await retries.run()
    await gone()
    expect(state()).equals('Ended')
    expect(retries.pending()).equals(0)
    expect(fake.listed).equals(3)
  })

  it('U15 waits longer each time the cameras fail, though access is answered', async function () {
    const fake = fakeClient()
    const cameras = failingCameras(fake)
    cameras.failing = true
    await drawPhone(fake, { hasVideo: true })
    await retries.run()
    await retries.run()
    expect(retries.waits).to.have.length(3)
    expect(retries.waits[0]).within(1000, 1200)
    expect(retries.waits[1]).within(2000, 2400)
    expect(retries.waits[2]).within(4000, 4800)
  })

  it('U16 makes the whole read again when the cameras’ own fails, after End and after an upload', async function () {
    const fake = fakeClient()
    fake.mine = [{ ...LIVE, source: undefined, deviceId: OTHER_DEVICE }]
    const cameras = failingCameras(fake)
    let asked = 0
    fake.access = async () => {
      asked += 1
      return await films()
    }
    const native = phoneModule()
    await drawPhone(fake, { hasVideo: true }, native)
    expect(asked).equals(1)

    cameras.failing = true
    await pressId('angle-end-one')
    await pressId('end-camera-confirm')
    await settle()
    expect(fake.acted).deep.equals(['end one'])
    expect(asked, 'the cameras alone').equals(1)
    expect(retries.pending()).equals(1)
    fake.mine = [ENDED]
    cameras.failing = false
    await retries.run()
    await gone()
    expect(asked).equals(2)
    expect(state()).equals('Ended')

    cameras.failing = true
    await uploaded(native)
    expect(asked).equals(2)
    expect(retries.pending()).equals(1)
    cameras.failing = false
    await retries.run()
    expect(asked).equals(3)
    expect(retries.pending()).equals(0)
  })

  it('U16 still makes a whole read owed after the cameras’ own is refused, and finds the role gone', async function () {
    const fake = fakeClient()
    fake.mine = [LIVE]
    const cameras = failingCameras(fake)
    const native = phoneModule()
    await drawPhone(fake, { hasVideo: true }, native)
    cameras.failing = true
    await poll()
    expect(retries.pending()).equals(1)

    cameras.failing = false
    fake.allowed = false
    await uploaded(native)
    expect(retries.pending(), 'still owed').equals(1)
    expect(state()).contains('Live')
    await retries.run()
    await gone()
    expect(text()).equals('')
    expect(retries.pending()).equals(0)
  })

  for (const [who, answer, drawn] of [
    ['films', films, 'record-video'],
    ['has not asked to', viewer(), 'request-access']
  ] as const) {
    it(`U17 brings the camera area back by itself for somebody who ${who}`, async function () {
      const fake = fakeClient()
      fake.access = async () => {
        throw offline()
      }
      await drawPhone(fake)
      expect(text()).contains('No videos')
      expect(byTestId(drawn)).equals(null)
      expect(retries.pending()).equals(1)
      fake.access = answer
      await retries.run()
      expect(byTestId(drawn)).not.equals(null)
      expect(retries.pending()).equals(0)
    })
  }

  it('U18 asks nothing again after a 404, and keeps what somebody may do through a failed read', async function () {
    const fake = fakeClient()
    fake.mine = [LIVE]
    await drawPhone(fake, { hasVideo: true })
    fake.access = async () => {
      throw offline()
    }
    await poll()
    expect(state()).contains('Live')
    expect(byTestId('record-video')).not.equals(null)
    expect(retries.waits).to.have.length(1)

    fake.access = async () => {
      throw new HttpError('notFound', 'Not found')
    }
    await retries.run()
    await gone()
    expect(text()).equals('')
    expect(retries.pending()).equals(0)
    expect(retries.waits).to.have.length(1)
  })

  it('U19 asks nothing in the background, and once on coming to the front', async function () {
    const fake = fakeClient()
    let asked = 0
    fake.access = async () => {
      asked += 1
      throw offline()
    }
    const appState = fakeAppState()
    await drawPhone(fake, { hasVideo: true }, phoneModule(), appState)
    expect(retries.pending()).equals(1)
    await appState.turn('background')
    expect(retries.pending()).equals(0)
    expect(asked).equals(1)

    fake.access = async () => {
      asked += 1
      return await films()
    }
    await appState.turn('active')
    expect(asked).equals(2)
    expect(retries.pending()).equals(0)
    expect(byTestId('record-video')).not.equals(null)
  })

  it('U20 sets no timer for a failure that comes once the panel has gone', async function () {
    const fake = fakeClient()
    const native = phoneModule()
    await drawPhone(fake, { hasVideo: true }, native)
    const reads = heldCameras(fake)
    let fail: (error: Error) => void = () => undefined
    await uploaded(native)
    fake.access = async () =>
      await new Promise((_resolve, reject) => {
        fail = reject
      })
    await poll()
    expect(reads).to.have.length(1)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    await reads[0].fail()
    await act(async () => {
      fail(offline())
      await delay(10)
    })
    expect(retries.waits).deep.equals([])
  })

  for (const [first, second] of [
    ['whole', 'whole'],
    ['whole', 'cameras'],
    ['cameras', 'whole']
  ]) {
    it(`U25 passes over an older answer: a slow ${first} read, then a ${second} one`, async function () {
      const fake = fakeClient()
      fake.mine = [LIVE]
      const native = phoneModule()
      await drawPhone(fake, { hasVideo: true }, native)
      const reads = heldCameras(fake)
      for (const kind of [first, second])
        if (kind === 'whole') await poll()
        else await uploaded(native)
      expect(reads).to.have.length(2)
      await reads[1].answer([ENDED])
      await gone()
      expect(state()).equals('Ended')
      await reads[0].answer([LIVE])
      await gone()
      expect(state()).equals('Ended')
      expect(retries.waits).deep.equals([])
    })
  }

  const OTHER_LIVE = { ...LIVE, id: 'two', label: 'First Base' }
  const OTHER_ENDED = { ...OTHER_LIVE, state: 'ended' as const }

  /** Two cameras, one of them being deleted, until a test answers it. */
  async function deleting(): Promise<{
    reads: ReturnType<typeof heldCameras>
    deleted: (mine: LiveStream[]) => Promise<void>
  }> {
    const fake = fakeClient()
    fake.mine = [ENDED, OTHER_LIVE]
    await drawPhone(fake, { hasVideo: true })
    const reads = heldCameras(fake)
    let answer: (list: GameLiveStreams) => void = () => undefined
    fake.client.discardLiveStream = async () =>
      await new Promise(resolve => {
        answer = resolve
      })
    await poll()
    expect(reads).to.have.length(1)
    await pressId('angle-delete-one')
    await pressId('delete-video-confirm')
    return {
      reads,
      deleted: async mine => {
        await act(async () => {
          answer(listOf(mine))
          await delay(20)
        })
        await settle()
      }
    }
  }

  it('U25 never brings a deleted camera back from a read begun before', async function () {
    const { reads, deleted } = await deleting()
    await deleted([OTHER_LIVE])
    await gone()
    expect(state()).equals(undefined)
    await reads[0].answer([ENDED, OTHER_LIVE])
    await gone()
    expect(state()).equals(undefined)
    expect(state('two')).contains('Live')
  })

  for (const order of ['before', 'after'])
    for (const fails of [false, true])
      it(`U25 reads the cameras after a delete, whose list is older than a read answered just ${order} it${fails ? ', and again when that fails' : ''}`, async function () {
        const { reads, deleted } = await deleting()
        const late = async (): Promise<void> => {
          await reads[0].answer([ENDED, OTHER_ENDED])
        }
        if (order === 'before') await late()
        await deleted([OTHER_LIVE])
        if (order === 'after') await late()
        expect(reads, 'one more').to.have.length(2)
        if (fails) {
          await reads[1].fail()
          expect(retries.pending()).equals(1)
          await retries.run()
          expect(reads).to.have.length(3)
        }
        await reads[reads.length - 1].answer([OTHER_ENDED])
        await gone()
        expect(state('two')).equals('Ended')
        expect(state()).equals(undefined)
        expect(retries.pending()).equals(0)
      })
})

describe('the phone camera list after a failed read, as it moves', function () {
  lateAnswerCases(drawPhone, 'U26', 'U26')

  it('U26 crosses "No videos" to a take waiting on this phone', async function () {
    const fake = fakeClient()
    const cameras = failingCameras(fake)
    fake.access = async () => {
      throw offline()
    }
    const native = fakePhoneStreamModule({
      capabilities: CAN_RECORD,
      recordings: [take()]
    })
    const { again } = await drawPhone(fake, {}, native)
    await gone()
    const empty = byTestId('stream-empty-state')
    expect(empty).not.equals(null)
    fake.access = films
    cameras.failing = true
    await again()
    expect(leaving(empty)).equals(false)
    cameras.failing = false
    await again()
    expect(byTestId('stream-empty-state')).equals(empty)
    expect(leaving(empty)).equals(true)
    expect(leaving(byTestId('upload-row-liv_1'))).equals(false)
    await gone()
    expect(byTestId('stream-empty-state')).equals(null)
    expect(byTestId('upload-row-liv_1')).not.equals(null)
  })

  it('U26 draws "No videos" at once signed out, and shrinks it out, asking for nothing', async function () {
    const fake = fakeClient()
    let asked = 0
    fake.access = async () => {
      asked += 1
      return await films()
    }
    const appState = fakeAppState()
    const { draw } = await drawPhone(
      fake,
      { signedIn: false },
      undefined,
      appState
    )
    const empty = byTestId('stream-empty-state')
    expect(easing(empty)!.style.height, 'from the first').equals('auto')
    expect(appState.listening()).equals(0)
    await draw({ hasVideo: true })
    expect(byTestId('stream-empty-state')).equals(empty)
    expect(leaving(empty)).equals(true)
    expectMoved(await during(height(empty)), 'shrinks')
    expect(text()).equals('')
    await draw({ hasVideo: false })
    expectMoved(
      await during(() => height(byTestId('stream-empty-state'))()),
      'grows'
    )
    expect(asked + fake.listed).equals(0)
    expect(appState.listening()).equals(0)
  })

  it('U26 keeps the section up under the name sheet when the role goes, until it is closed', async function () {
    const fake = fakeClient()
    fake.access = films
    const { again } = await drawPhone(fake, { hasVideo: true })
    const title = camerasTitle()
    expectMoved(await during(height(title)), 'grows')
    await pressId('record-video')
    const sheet = byTestId('angle-name-prompt')
    expect(sheet).not.equals(null)
    fake.access = viewer()
    await again()
    await gone()
    expect(leaving(title)).equals(false)
    expect(byTestId('angle-name-prompt')).equals(sheet)

    await press(button('Cancel'))
    expect(byTestId('angle-name-prompt'), 'sliding away').equals(sheet)
    expect(leaving(title)).equals(true)
    expectMoved(await during(height(title)), 'shrinks')
    expect(byTestId('record-video')).equals(null)
    await settle()
    expect(byTestId('angle-name-prompt')).equals(null)
  })

  it('U26 does the same under a camera’s action sheet, which opens afresh each time', async function () {
    const fake = fakeClient()
    fake.access = films
    fake.mine = [LIVE]
    fake.end = async () => {
      throw new Error('No signal')
    }
    const { again } = await drawPhone(fake, { hasVideo: true })
    await gone()
    const title = camerasTitle()
    const end = (): string | null | undefined =>
      byTestId('stream-action-end')?.textContent
    await pressId('angle-more-one')
    await pressId('stream-action-end')
    await pressId('stream-action-end')
    expect(text()).contains('No signal')
    await pressId('stream-action-end')
    expect(end()).equals('Tap again: End')
    await press(button('Cancel'))
    expect(end(), 'sliding away').equals('Tap again: End')
    await settle()
    expect(end()).equals(undefined)

    await pressId('angle-more-one')
    expect(end()).equals('End')
    expect(text()).not.contains('No signal')
    fake.access = viewer()
    await again()
    await gone()
    expect(leaving(title)).equals(false)
    await press(button('Cancel'))
    expect(end(), 'sliding away').equals('End')
    expect(leaving(title)).equals(true)
    expectMoved(await during(height(title)), 'shrinks')
    expect(byTestId('record-video')).equals(null)
    await settle()
    expect(end()).equals(undefined)
  })

  it('U26 leaves another camera’s action sheet up when an older one’s action finishes', async function () {
    const fake = fakeClient()
    fake.mine = [{ ...LIVE, state: 'idle' }]
    fake.others = [{ ...LIVE, id: 'two', state: 'idle' }]
    let finish: () => void = () => undefined
    fake.end = async () => {
      await new Promise<void>(resolve => {
        finish = resolve
      })
      return stream()
    }
    await drawPhone(fake, { hasVideo: true })
    await pressId('angle-more-one')
    await pressId('stream-action-end')
    if (fake.acted.length === 0) await pressId('stream-action-end')
    expect(fake.acted).deep.equals(['end one'])
    await press(button('Cancel'))
    await settle()
    await pressId('angle-more-two')
    await act(async () => {
      finish()
      await delay(20)
    })
    await settle()
    expect(sheetActions()).deep.equals(['end'])
  })

  for (const [reduced, motion] of [
    [false, 'slide'],
    [true, 'fade']
  ] as const)
    it(`U26 has the action and End sheets ${motion} with Reduce Motion ${reduced ? 'on' : 'off'}`, async function () {
      const restore = preferMotion(reduced)
      try {
        const fake = fakeClient()
        fake.mine = [{ ...LIVE, deviceId: OTHER_DEVICE }]
        await drawPhone(fake, { hasVideo: true })
        await pressId('angle-more-one')
        expect(
          propsWith(byTestId('stream-action-end'), 'animationType')
            .animationType
        ).equals(motion)
        await press(button('Cancel'))
        await settle()
        await pressId('angle-end-one')
        expect(
          propsWith(byTestId('end-camera-sheet'), 'animationType').animationType
        ).equals(motion)
      } finally {
        restore()
      }
    })

  it('U26 grows the panel’s message in and shrinks it out, each with its gap', async function () {
    const fake = fakeClient()
    fake.mine = [stream({ id: 'one' })]
    fake.next = async () => {
      throw new HttpError('gone', 'This camera was ended')
    }
    await drawPhone(fake, { hasVideo: true })
    await gone()
    await pressId('angle-row-one')
    const line = byTestId('camera-panel-message')
    expect(line?.textContent).equals('This camera was ended')
    expect(easing(line)!.style.marginTop).equals('-14px')
    expectMoved(await during(height(line)), 'grows')
    await pressId('record-video')
    expect(leaving(line)).equals(true)
    expect(line?.textContent).equals('This camera was ended')
    expectMoved(await during(height(line)), 'shrinks')
    expect(byTestId('camera-panel-message')).equals(null)
  })

  it('U26 crosses the panel’s message to another camera’s', async function () {
    const fake = fakeClient()
    fake.mine = [
      stream({ id: 'liv_1', label: 'Home Plate' }),
      stream({ id: 'liv_2', label: 'Dugout', slot: 2 })
    ]
    const native = fakePhoneStreamModule({
      capabilities: CAN_RECORD,
      recordings: ['liv_1', 'liv_2'].map(liveStreamId =>
        take({
          liveStreamId,
          uploadId: `upl_${liveStreamId}`,
          uploadRunning: true
        })
      )
    })
    await drawPhone(fake, { hasVideo: true }, native)
    await gone()
    await pressId('angle-row-liv_1')
    await gone()
    const [first] = linesOf('camera-panel-message')
    expect(first).contains('Home Plate is still uploading')
    await pressId('angle-row-liv_2')
    const [second, ...old] = linesOf('camera-panel-message')
    expect(second).contains('Dugout is still uploading')
    expect(old).deep.equals([`${first}, leaving`])
    await gone()
    expect(linesOf('camera-panel-message')).deep.equals([second])
  })
})

describe('camera footer session boundary', () => {
  for (const Footer of [StreamFooter, NativeStreamFooter]) {
    it(`waits for a session before reading ${Footer === StreamFooter ? 'web' : 'native'} camera access`, async () => {
      const fake = fakeClient()
      const asked: string[] = []
      const access = fake.client.streamAccess.bind(fake.client)
      fake.client.streamAccess = async id => {
        asked.push(id)
        return await access(id)
      }
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      const show = async (signedIn: boolean | null): Promise<void> => {
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <Footer
                signedIn={signedIn}
                client={fake.client}
                gameId="gam_1"
                hasVideo={false}
              />
            </ThemeProvider>
          )
          await delay(30)
        })
      }
      await show(null)
      expect(host.textContent).equals('')
      await show(false)
      expect(host.textContent).contains('No videos')
      expect(asked).deep.equals([])
      await show(true)
      expect(asked).deep.equals(['gam_1'])
      await show(false)
      expect(host.textContent).not.contains('Record Video')
      expect(asked).deep.equals(['gam_1'])
    })
  }
})
