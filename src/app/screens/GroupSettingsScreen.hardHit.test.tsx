import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import {
  asManagePage,
  type ManagePage,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import type { GroupRef } from '../../common/groupCreation'
import {
  asGroupDetail,
  type GroupDetail,
  type PublicGroup
} from '../../common/publicGroups'
import { firstStanding } from '../../test/fadingCopy'
import { propsAbove, propsOf } from '../../test/fiberProps'
import { framesUntil, installFrameClock } from '../../test/frameClock'
import {
  fill,
  find,
  layOutAll,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { rememberMotion, restoreMotion } from '../../test/motionPreference'
import { statesSeen } from '../../test/statesSeen'
import { CardDivider } from '../components/Card'
import { Reveal } from '../components/Reveal'
import { SceneShownProvider } from '../components/sceneShown'
import { SettingStepperRow } from '../components/settings/SettingStepperRow'
import { GroupSettingsScreen } from './GroupSettingsScreen'
import { ManagePlayers } from './ManagePlayers'

type Fields = Parameters<TeamStationClient['updateGroup']>[1]

const SPEED = 'Hard hit speed (mph)'
const PLUS = `Increase ${SPEED}`
const MINUS = `Decrease ${SPEED}`

/** A save or read left out until the case answers it. */
interface Out<T> {
  resolve: (value: T) => void
  reject: (error: Error) => void
}

/** A group's settings, whose reads and saves the case may hold back. */
class Settings {
  readonly client = new TeamStationClient({ baseUrl: '/api/v1' })
  detail: GroupDetail
  /** Every save's fields, as it went out, and which choice it said it was. */
  readonly saves: Fields[] = []
  readonly choices: Array<Fields['hardHitChoice']> = []
  /** The choice the server took last. */
  taken: Fields['hardHitChoice']
  /** Whether each was to outlive its page. */
  readonly kept: boolean[] = []
  readonly notices: Array<[string, string | undefined]> = []
  reads = 0
  /** How often the app was told that roles or groups may have changed. */
  changes = 0
  peopleReads = 0
  pending: string[] = []
  /** Set to hold the next saves, reads and reads of people. */
  heldSaves: Array<Out<void>> | undefined
  heldReads: Array<Out<void>> | undefined
  heldPeople: Array<Out<void>> | undefined

  constructor(kind: GroupRef['kind'], change: Record<string, unknown> = {}) {
    this.detail = asGroupDetail({
      group: {
        kind,
        id: 'canonical',
        name: 'Bluebirds',
        imageUrl: null,
        locality: null,
        startsOn: kind === 'division' ? '2027-03-01' : null,
        endsOn: kind === 'division' ? '2027-05-31' : null
      },
      parents: [],
      children: [],
      competingTeams: [],
      participatingDivisions: [],
      games: [],
      staff: [],
      canManage: true,
      nonMemberView: false,
      canViewPrivate: true,
      ...change
    })
    const held = async (list: Array<Out<void>> | undefined): Promise<void> => {
      if (list != null)
        await new Promise<void>((resolve, reject) => {
          list.push({ resolve, reject })
        })
    }
    this.client.group = async () => {
      this.reads++
      // As the server read it before it was held.
      const answer = this.detail
      await held(this.heldReads)
      return answer
    }
    this.client.updateGroup = async (
      _ref,
      fields,
      options
    ): Promise<PublicGroup> => {
      const { hardHitChoice: choice, ...sent } = fields
      this.saves.push(sent)
      this.choices.push(choice)
      this.kept.push(options?.keepalive === true)
      await held(this.heldSaves)
      const { name } = fields
      // A choice older than the one taken is answered, and changes nothing.
      const late =
        choice != null &&
        this.taken?.page === choice.page &&
        this.taken.nth > choice.nth
      if (choice != null && !late) this.taken = choice
      const hardHitMph = late ? undefined : fields.hardHitMph
      this.detail = {
        ...this.detail,
        ...(hardHitMph !== undefined && { hardHitMph }),
        group: {
          ...this.detail.group,
          ...(name != null && { name })
        }
      }
      return this.detail.group
    }
    this.client.managePage = async (asked, id): Promise<ManagePage> => {
      this.peopleReads++
      await held(this.heldPeople)
      return asManagePage({
        scope: { kind: asked, id, name: 'Bluebirds' },
        tree: { leagues: [], divisions: [], teams: [] },
        people: [],
        pending: this.pending.map(email => ({
          inviteId: `invite_${email}`,
          email,
          code: 'demo',
          invitedAt: '2027-01-01T00:00:00.000Z'
        })),
        invites: []
      })
    }
    this.client.revokeInvite = async id => {
      this.pending = this.pending.filter(email => `invite_${email}` !== id)
    }
    this.client.roster = async () => []
    this.client.gameProposals = async () => []
  }

  /** Covers the page with another, or uncovers it. */
  show: (shown: boolean) => void = () => undefined

  async open(): Promise<void> {
    await mount(
      <Scene
        bind={show => {
          this.show = show
        }}
      >
        <GroupSettingsScreen
          onChanged={() => {
            this.changes++
          }}
          client={this.client}
          groupRef={{ kind: this.detail.group.kind, id: 'canonical' }}
          onNotice={(message, tone) => {
            this.notices.push([message, tone])
          }}
        />
      </Scene>
    )
  }
}

/** The page as the stack holds it, on show or under another. */
function Scene(props: {
  bind: (show: (shown: boolean) => void) => void
  children: React.ReactNode
}): React.ReactElement {
  const [shown, setShown] = useState(true)
  props.bind(setShown)
  return <SceneShownProvider value={shown}>{props.children}</SceneShownProvider>
}

const figure = (): string | undefined =>
  firstStanding(`[aria-label^="${SPEED}: "]`)
    ?.getAttribute('aria-label')
    ?.slice(SPEED.length + 2)
const disabled = (label: string): boolean =>
  find(label)!.getAttribute('aria-disabled') === 'true'
const answer = async (given: () => void, ms = 0): Promise<void> => {
  await act(async () => {
    given()
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
const leaf = (words: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('*')].find(
    node => node.children.length === 0 && node.textContent === words
  )
const until = async (met: () => boolean): Promise<void> => {
  for (let tries = 0; tries < 150 && !met(); tries++) await settle(20)
}
/** The browser reloads the page, or closes its tab. */
const leave = async (): Promise<void> => {
  await act(async () => {
    window.dispatchEvent(new window.Event('pagehide'))
  })
}
/** The nearest `Reveal` above a node. */
const revealOf = (node: Element): { shown?: boolean; gapBefore?: number } =>
  propsAbove<{ shown?: boolean; gapBefore?: number }>(node, Reveal)[0]
/** How opaque a button's sign is drawn, by its own style. */
const signOpacity = (label: string): string =>
  (find(label)!.firstElementChild as HTMLElement).style.opacity

describe('U17 a division’s hard-hit speed', function () {
  this.timeout(20000)
  afterEach(unmount)

  it('stands on a division alone, at 50 until it is set', async () => {
    const f = new Settings('division')
    await f.open()
    expect(figure()).equals('50')
    expect(text()).includes('Line drives and ground balls to the outfield')
    await unmount()
    for (const kind of ['league', 'team'] as const) {
      await new Settings(kind).open()
      expect(text(), kind)
        .includes(`${kind.toUpperCase()} DETAILS`)
        .and.not.includes(SPEED)
      await unmount()
    }
  })

  it('shows a stored speed, and steps on from one between two steps', async () => {
    const f = new Settings('division', { hardHitMph: 47 })
    await f.open()
    expect(figure()).equals('47')
    await press(PLUS)
    expect(figure()).equals('50')
    await press(MINUS)
    expect(figure()).equals('47')
    await press(MINUS)
    expect(figure()).equals('45')
  })

  it('sends one save for several taps, and none when they end where they began', async () => {
    const f = new Settings('division')
    await f.open()
    await press(PLUS)
    await press(PLUS)
    await press(PLUS)
    expect(f.saves).deep.equals([])
    await settle(650)
    expect(f.saves).deep.equals([{ hardHitMph: 65 }])
    expect(figure()).equals('65')
    // Read once: what was saved is known without another read.
    expect(f.reads).equals(1)
    await press(PLUS)
    await press(MINUS)
    await settle(650)
    expect(f.saves).length(1)
  })

  it('sends what is chosen as the page closes', async () => {
    const f = new Settings('division')
    await f.open()
    await press(MINUS)
    await unmount()
    expect(f.saves).deep.equals([{ hardHitMph: 45 }])
    await settle(0)
    // No role follows from a speed, so the app reads none again.
    expect(f.changes).equals(0)
  })

  it('sends what is chosen once as the browser leaves the page, to be finished after it', async () => {
    const f = new Settings('division')
    await f.open()
    await press(PLUS)
    await leave()
    expect(f.saves).deep.equals([{ hardHitMph: 55 }])
    expect(f.kept).deep.equals([true])
    // Not again: by its own wait, a second leaving or the page's closing.
    await settle(650)
    await leave()
    await unmount()
    expect(f.saves).length(1)
    await leave()
    expect(f.saves).length(1)
  })

  it('sends what is chosen as the browser leaves with a save out, beside it', async () => {
    const f = new Settings('division')
    f.heldSaves = []
    await f.open()
    await press(PLUS)
    await settle(650)
    await press(PLUS)
    await leave()
    expect(f.saves).deep.equals([{ hardHitMph: 55 }, { hardHitMph: 60 }])
    expect(f.kept).deep.equals([true, true])
    // A page the browser brings back shows it through both answers.
    for (const save of f.heldSaves) {
      await answer(() => {
        save.resolve()
      })
      expect(figure()).equals('60')
    }
    expect(f.saves).length(2)
    // The figure of before, chosen back while another is out, is sent too.
    await press(PLUS)
    await settle(650)
    await press(MINUS)
    await leave()
    expect(f.saves.slice(2)).deep.equals([
      { hardHitMph: 65 },
      { hardHitMph: 60 }
    ])
  })

  it('sends what is chosen as the page closes with a save out, beside it', async () => {
    const f = new Settings('division')
    f.heldSaves = []
    await f.open()
    await press(PLUS)
    await settle(650)
    await press(PLUS)
    await unmount()
    expect(f.saves).deep.equals([{ hardHitMph: 55 }, { hardHitMph: 60 }])
    for (const save of f.heldSaves)
      await answer(() => {
        save.resolve()
      })
    expect(f.saves).length(2)
  })

  it('says nothing of a refused save when the newer one sent as the page closes is kept', async () => {
    for (const order of [
      [0, 1],
      [1, 0]
    ]) {
      const f = new Settings('division')
      f.heldSaves = []
      await f.open()
      await press(PLUS)
      await settle(650)
      await press(PLUS)
      await unmount()
      expect(f.saves).deep.equals([{ hardHitMph: 55 }, { hardHitMph: 60 }])
      for (const at of order)
        await answer(() => {
          if (at === 0) f.heldSaves![0].reject(new Error('Offline'))
          else f.heldSaves![1].resolve()
        })
      expect(f.detail.hardHitMph).equals(60)
      expect(f.notices).deep.equals([])
    }
  })

  it('keeps the last chosen when the save sent as the browser leaves is done first', async () => {
    const f = new Settings('division')
    f.heldSaves = []
    await f.open()
    await press(PLUS)
    await settle(650)
    await press(PLUS)
    await leave()
    const [first, second] = f.choices
    expect(first?.page).equals(second?.page)
    expect(second!.nth).equals(first!.nth + 1)
    for (const save of [f.heldSaves[1], f.heldSaves[0]])
      await answer(() => {
        save.resolve()
      })
    expect(f.detail.hardHitMph).equals(60)
    // On the page too, brought back, and as the speed its next tap starts at.
    expect(figure()).equals('60')
    await press(PLUS)
    expect(figure()).equals('65')
  })

  it('sends nothing as the browser leaves with nothing chosen, a save out or not', async () => {
    const f = new Settings('division')
    f.heldSaves = []
    await f.open()
    await leave()
    expect(f.saves).deep.equals([])
    await press(PLUS)
    await settle(650)
    await leave()
    // Chosen away and back to the figure that is out.
    await press(PLUS)
    await press(MINUS)
    await leave()
    expect(f.saves).deep.equals([{ hardHitMph: 55 }])
  })

  it('stays live while its save is out, and sends what is chosen then after it', async () => {
    const f = new Settings('division')
    f.heldSaves = []
    await f.open()
    await press(PLUS)
    await settle(650)
    expect(f.saves).deep.equals([{ hardHitMph: 55 }])
    expect(disabled(PLUS)).equals(false)
    await press(PLUS)
    await settle(650)
    // One at a time.
    expect(f.saves).length(1)
    expect(figure()).equals('60')
    await answer(() => {
      f.heldSaves![0].resolve()
    })
    expect(f.saves).deep.equals([{ hardHitMph: 55 }, { hardHitMph: 60 }])
    expect(figure()).equals('60')
    await answer(() => {
      f.heldSaves![1].resolve()
    })
    expect(figure()).equals('60')
  })

  it('is neither held by a name’s save nor holds it', async () => {
    const f = new Settings('division')
    f.heldSaves = []
    await f.open()
    await fill('Name', 'Robins')
    await press('Save name')
    expect(disabled(PLUS)).equals(false)
    await press(PLUS)
    await settle(650)
    expect(f.saves).deep.equals([{ name: 'Robins' }, { hardHitMph: 55 }])
    await answer(() => {
      f.heldSaves![1].resolve()
    })
    await answer(() => {
      f.heldSaves![0].resolve()
    })
    expect(f.notices).deep.equals([['Name saved', undefined]])
    expect(figure()).equals('55')
  })

  it('keeps an unsaved figure, and a saved one, through a read of before', async () => {
    const f = new Settings('division')
    await f.open()
    f.heldSaves = []
    f.heldReads = []
    await fill('Name', 'Robins')
    await press('Save name')
    await press(PLUS)
    await settle(650)
    // The name's save has the group read again, before the speed is saved.
    await answer(() => {
      f.heldSaves![0].resolve()
    })
    expect(f.heldReads).length(1)
    expect(figure()).equals('55')
    await answer(() => {
      f.heldSaves![1].resolve()
    })
    expect(f.detail.hardHitMph).equals(55)
    await answer(() => {
      f.heldReads![0].resolve()
    })
    expect(figure()).equals('55')
  })

  it('puts the saved figure back when a save is refused, and says so in the shell’s notice', async () => {
    const f = new Settings('division', { hardHitMph: 70 })
    f.heldSaves = []
    await f.open()
    await press(PLUS)
    await settle(650)
    await answer(() => {
      f.heldSaves![0].reject(new Error('Try later'))
    })
    expect(figure()).equals('70')
    expect(f.notices).deep.equals([
      [
        'The hard hit speed was not saved. Choose the speed again in a minute.',
        'error'
      ]
    ])
    // Nothing at the page's foot.
    expect(find('Retry settings')).equals(undefined)

    // A newer figure waiting stands, and is sent: the one refused before it
    // says nothing.
    await press(PLUS)
    await settle(650)
    await press(PLUS)
    await answer(() => {
      f.heldSaves![1].reject(new Error('Try later'))
    })
    expect(figure()).equals('80')
    await settle(650)
    expect(f.saves.at(-1)).deep.equals({ hardHitMph: 80 })
    expect(f.notices).length(1)
    // The page has closed before this one is refused.
    await unmount()
    await answer(() => {
      f.heldSaves![2].reject(new HttpError('offline', 'Check it.'))
    })
    expect(f.notices.at(-1)).deep.equals([
      'The hard hit speed was not saved. Check it.',
      'error'
    ])
  })

  it('says what to do about each refusal', async () => {
    const later = 'Choose the speed again in a minute.'
    const cases: Array<[Error, string]> = [
      // What the server answers when it fails, and a member who may not.
      [new HttpError('internal', 'Something went wrong'), later],
      [new HttpError('notFound', 'Not found'), later],
      [
        new HttpError('forbidden', 'Not found'),
        'Only an administrator of this division can change it. Ask one of them to.'
      ],
      [
        new HttpError('unauthorized', 'Sign in to continue'),
        'Sign in to continue'
      ],
      [
        new HttpError('badRequest', 'Choose a whole number.'),
        'Choose a whole number.'
      ]
    ]
    const f = new Settings('division', { hardHitMph: 70 })
    f.heldSaves = []
    await f.open()
    for (const [at, [error, advice]] of cases.entries()) {
      await press(PLUS)
      await settle(650)
      await answer(() => {
        f.heldSaves![at].reject(error)
      })
      expect(figure(), error.message).equals('70')
      expect(f.notices.at(-1)).deep.equals([
        `The hard hit speed was not saved. ${advice}`,
        'error'
      ])
    }
  })

  it('sends the old figure chosen again after a save that failed, which may have been stored', async () => {
    for (const meanwhile of [true, false]) {
      const f = new Settings('division')
      f.heldSaves = []
      await f.open()
      await press(PLUS)
      await settle(650)
      // 50 again, while the save of 55 is out or once it has failed.
      if (meanwhile) await press(MINUS)
      await answer(() => {
        f.heldSaves![0].reject(new Error('Offline'))
      })
      expect(f.notices).length(meanwhile ? 0 : 1)
      if (!meanwhile) {
        await press(PLUS)
        await press(MINUS)
      }
      await settle(650)
      expect(f.saves).deep.equals([{ hardHitMph: 55 }, { hardHitMph: 50 }])
      await answer(() => {
        f.heldSaves![1].resolve()
      })
      expect(figure()).equals('50')
      // That one is known to be kept: the same figure is not sent again.
      await press(PLUS)
      await press(MINUS)
      await settle(650)
      expect(f.saves).length(2)
      await unmount()
    }
  })

  it('stops at 30 and at 120, each sign faint only at its end', async () => {
    for (const [end, label, back] of [
      [30, MINUS, PLUS],
      [120, PLUS, MINUS]
    ] as const) {
      const f = new Settings('division', {
        hardHitMph: end === 30 ? 35 : 115
      })
      await f.open()
      expect(disabled(label)).equals(false)
      expect(signOpacity(label)).equals('1')
      const seen = statesSeen(document.body, () =>
        find(label) == null ? '' : signOpacity(label)
      )
      const clock = installFrameClock()
      try {
        await press(label)
        expect(figure()).equals(String(end))
        expect(disabled(label)).equals(true)
        await framesUntil(clock, () => signOpacity(label) === '0.35')
        expect(signOpacity(label)).equals('0.35')
        // It faded there, through what is between.
        expect(seen.length).greaterThan(1)
        expect(signOpacity(back)).equals('1')
        await press(back)
        expect(disabled(label)).equals(false)
        await framesUntil(clock, () => signOpacity(label) === '1')
        expect(signOpacity(label)).equals('1')
      } finally {
        clock.restore()
      }
      await unmount()
    }
  })

  it('has one divider above the row and its hint', async () => {
    const f = new Settings('division')
    await f.open()
    const row = propsOf(SettingStepperRow)
    expect(row).length(1)
    const hint = leaf(
      'With a radar, a ball hit this fast or faster counts as hard hit. Line drives and ground balls to the outfield always do.'
    )!
    const stepper = find(PLUS)!
    // Under the name, in the column every settings row gives its text.
    expect(hint.previousElementSibling?.textContent).equals(SPEED)
    // The nearest view that holds both holds no divider.
    let both: Element = hint
    while (!both.contains(stepper)) both = both.parentElement!
    expect(propsAbove(both, CardDivider)).length(0)
    // Name, time frame, privacy, playing time, speed.
    expect(propsOf(CardDivider).length).greaterThan(3)
  })
})

describe('U17 what comes and goes on a group’s settings', function () {
  this.timeout(20000)
  beforeEach(async () => {
    await rememberMotion(false)
  })
  afterEach(async () => {
    await unmount()
    await restoreMotion()
  })

  for (const [who, kind, change] of [
    ['a division’s administrator', 'division', {}],
    ['a league’s administrator', 'league', {}],
    ['a team’s administrator', 'team', {}],
    ['a roster manager', 'team', { canManage: false, canManageRoster: true }]
  ] as const)
    it(`fades “Loading…” out as the page fades in, for ${who}`, async () => {
      const f = new Settings(kind, change)
      f.heldReads = []
      await f.open()
      const loading = leaf('Loading…')!
      expect(propsAbove<{ still?: boolean }>(loading, Reveal)[0].still).equals(
        true
      )
      await answer(() => {
        f.heldReads![0].resolve()
      })
      expect(
        propsAbove<{ shown?: boolean }>(loading, Reveal)[0]?.shown ?? false
      ).equals(false)
      const title =
        who === 'a roster manager' ? leaf('Create Player')! : find('Save name')!
      const around = propsAbove<{ still?: boolean; appear?: boolean }>(
        title,
        Reveal
      )
      expect(around.at(-1)).includes({ still: true, appear: true })
      await settle(400)
      expect(leaf('Loading…')).equals(undefined)
      f.heldReads = undefined
    })

  it('keeps the page the same mounted view through a re-read', async () => {
    const f = new Settings('division')
    await f.open()
    const row = find(PLUS)
    await fill('Name', 'Robins')
    await press('Save name')
    await settle(50)
    expect(f.reads).equals(2)
    expect(find(PLUS)).equals(row)
    expect(f.notices).deep.equals([['Name saved', undefined]])
  })

  for (const kind of ['division', 'league', 'team'] as const)
    it(`keeps a ${kind}’s old name typed back while the page reads what was saved`, async () => {
      const f = new Settings(kind)
      await f.open()
      const field = (): string =>
        document.querySelector<HTMLInputElement>('[aria-label="Name"]')!.value
      f.heldReads = []
      await fill('Name', 'Robins')
      await press('Save name')
      expect(f.saves).deep.equals([{ name: 'Robins' }])
      expect(f.heldReads).length(1)
      await fill('Name', 'Bluebirds')
      await answer(() => {
        f.heldReads![0].resolve()
      })
      expect(field()).equals('Bluebirds')
      expect(disabled('Save name')).equals(false)
      await press('Save name')
      expect(f.saves.at(-1)).deep.equals({ name: 'Bluebirds' })
      await answer(() => {
        f.heldReads![1].resolve()
      })
      expect(field()).equals('Bluebirds')
    })

  it('keeps a saved name through a read begun before it was saved', async () => {
    const f = new Settings('division')
    await f.open()
    f.heldSaves = []
    f.heldReads = []
    await fill('Name', 'Robins')
    await press('Save name')
    // Another page is opened over this one and closed: it reads again.
    for (const shown of [false, true])
      await answer(() => {
        f.show(shown)
      })
    expect(f.heldReads).length(1)
    await answer(() => {
      f.heldSaves![0].resolve()
    })
    await answer(() => {
      f.heldReads![0].resolve()
    })
    expect(
      document.querySelector<HTMLInputElement>('[aria-label="Name"]')!.value
    ).equals('Robins')
  })

  it('brings the page’s error and its button in and out in one Reveal', async () => {
    const f = new Settings('division')
    await f.open()
    // Another page is opened over this one and closed: it reads again.
    f.heldReads = []
    for (const shown of [false, true])
      await answer(() => {
        f.show(shown)
      })
    await answer(() => {
      f.heldReads![0].reject(new Error('Settings unavailable'))
    })
    const words = leaf('Settings unavailable')!
    const button = find('Retry settings')!
    expect(revealOf(words)).equals(revealOf(button))
    expect(revealOf(words).shown).equals(true)
    expect(revealOf(words).gapBefore).greaterThan(0)
    await layOutAll()
    await settle(300)
    // The next read lets it go, still drawn as it goes.
    await press('Retry settings')
    await answer(() => {
      f.heldReads!.at(-1)!.resolve()
    })
    expect(revealOf(words).shown).equals(false)
    expect(words.isConnected).equals(true)
    expect(words.textContent).equals('Settings unavailable')
    await settle(400)
    expect(words.isConnected).equals(false)
    expect(find('Retry settings')).equals(undefined)
  })

  for (const kind of ['division', 'league', 'team'] as const)
    it(`brings a ${kind}’s invitations in and out in their Reveal`, async () => {
      const f = new Settings(kind)
      f.pending = ['one@example.test', 'two@example.test']
      f.heldPeople = []
      await f.open()
      expect(leaf('one@example.test')).equals(undefined)
      await answer(() => {
        f.heldPeople![0].resolve()
      })
      f.heldPeople = undefined
      // A league's SafeSport row reads them for itself.
      const own = kind === 'league' ? 1 : 0
      expect(f.peopleReads).equals(1 + own)
      const [one, two] = ['one@example.test', 'two@example.test'].map(email =>
        leaf(email)!
      )
      const players = propsOf(ManagePlayers)
      expect(players).length(kind === 'team' ? 1 : 0)
      const [ownRow, section] = propsAbove<{
        shown?: boolean
        appear?: boolean
      }>(one, Reveal)
      // The first ones come with the section.
      expect([ownRow.appear, section.shown]).deep.equals([false, true])
      await layOutAll()
      await settle(300)

      // One of two leaves alone, and the other stays mounted.
      await press('Withdraw invitation to one@example.test')
      await press('Confirm withdrawal')
      await until(() => f.peopleReads === 2 + own)
      await settle(10)
      const shownAbove = (node: Element): Array<boolean | undefined> =>
        propsAbove<{ shown?: boolean }>(node, Reveal).map(props => props.shown)
      expect(shownAbove(one).slice(0, 2)).deep.equals([false, true])
      expect(shownAbove(two).slice(0, 2)).deep.equals([true, true])
      await settle(400)
      expect(one.isConnected).equals(false)
      expect(two.isConnected).equals(true)

      // The last takes the section with it.
      await layOutAll()
      await press('Withdraw invitation to two@example.test')
      await press('Confirm withdrawal')
      await until(() => f.peopleReads === 3 + own)
      await settle(10)
      expect(two.isConnected).equals(true)
      expect(shownAbove(two)[1]).equals(false)
      await settle(400)
      expect(two.isConnected).equals(false)
      expect(text()).not.includes('INVITATIONS WAITING')
    })

  it('says why a team’s people did not load below its players', async () => {
    const f = new Settings('team')
    f.heldPeople = []
    f.pending = ['one@example.test']
    await f.open()
    await answer(() => {
      f.heldPeople![0].reject(new Error('Offline'))
    })
    const words = leaf('People could not load. Try again.')!
    expect(revealOf(words)).equals(revealOf(find('Retry people')!))
    expect(revealOf(words).shown).equals(true)
    await layOutAll()
    await settle(300)
    await press('Retry people')
    await answer(() => {
      f.heldPeople![1].resolve()
    })
    expect(revealOf(words).shown).equals(false)
    // The invitations came above the players, and the error went below them.
    const invited = leaf('one@example.test')!
    expect(
      invited.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
  })
})
