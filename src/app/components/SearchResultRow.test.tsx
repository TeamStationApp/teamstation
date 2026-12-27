import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Switch } from 'react-native'

import type {
  SearchGroupResult,
  SearchPersonResult,
  SearchSeasonResult
} from '../../common/search/types'
import { userIdOfGumbo } from '../../common/userId'
import { propsOf } from '../../test/fiberProps'
import { motionSettled } from '../../test/motionTesting'
import { steadily } from '../../test/steadyClock'
import { getTheme, ThemeProvider } from '../theme/ThemeContext'
import { clearOf } from './easedToggle'
import { GroupEmblem } from './GroupEmblem'
import {
  FOLLOW_HEIGHT_REM,
  FOLLOW_SLOP,
  kindLabel,
  nameLines,
  nameWords,
  pillsUnderName,
  resultLines,
  SearchResultRow
} from './SearchResultRow'
import { REDUCED_MS } from './stateMotion'
import { SteadyButton } from './SteadyButton'
import { resetMotionPreference } from './useMotionPreference'

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})

async function mount(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}

const control = (label: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
    node => node.getAttribute('aria-label') === label
  )

const team: SearchGroupResult = {
  kind: 'team',
  id: 'tem_hawks',
  name: 'Demo Hawks',
  imageUrl: null,
  cityLine: 'Demo City, Demo Region',
  associations: 'Demo Spring · Demo League',
  follow: 'follow'
}
const league: SearchGroupResult = {
  kind: 'league',
  id: 'lea_demo',
  name: 'Demo League',
  imageUrl: null,
  cityLine: null,
  associations: 'Demo City, Demo Region',
  follow: null
}
const person: SearchPersonResult = {
  kind: 'person',
  userId: userIdOfGumbo(27),
  name: 'Mike Trout',
  avatarUrl: null,
  associations: 'Demo Hawks'
}

const season: SearchSeasonResult = {
  kind: 'season',
  id: 'szn_spring',
  name: 'Spring 2027',
  league: { id: 'lea_demo', name: 'Demo League' },
  imageUrl: null,
  associations: 'Demo League'
}

describe('a search result row', function () {
  it('draws a season as one: its league’s tile and name, no Follow, and its press opens it', async function () {
    let opened = 0
    await mount(
      <SearchResultRow
        result={season}
        accessibilityLabel="Open Spring 2027"
        onPress={() => opened++}
      />
    )
    expect(kindLabel(season)).equals('Season')
    expect(resultLines(season)).deep.equals(['Demo League'])
    expect(
      document.querySelector('[data-testid="search-result-top"]')!.textContent
    ).equals('Spring 2027Season')
    expect(
      document.querySelector('[data-testid="search-result-lines"]')!.textContent
    ).equals('Demo League')
    expect(propsOf<object>(GroupEmblem)[0]).deep.include({
      kind: 'league',
      id: 'lea_demo',
      name: 'Demo League'
    })
    expect(propsOf(SteadyButton)).deep.equals([])
    await act(async () => {
      control('Open Spring 2027')!.click()
    })
    expect(opened).equals(1)
  })

  it('keeps Follow one mounted button of one width as it is pressed, waits and is answered', async function () {
    const row = (
      follow: 'follow' | 'following',
      busy: boolean
    ): React.ReactElement => (
      <ThemeProvider>
        <SearchResultRow
          result={team}
          accessibilityLabel="Open Demo Hawks"
          onPress={() => {}}
          follow={follow}
          followBusy={busy}
          onToggleFollow={() => {}}
        />
      </ThemeProvider>
    )
    await mount(<SearchResultRow result={league} accessibilityLabel="L" />)
    await act(async () => {
      root!.render(row('follow', false))
    })
    const button = control('Follow Demo Hawks')
    expect(button).not.equals(undefined)
    for (const [follow, busy, label] of [
      ['following', true, 'Unfollow Demo Hawks'],
      ['following', false, 'Unfollow Demo Hawks'],
      ['follow', false, 'Follow Demo Hawks']
    ] as const) {
      await act(async () => {
        root!.render(row(follow, busy))
      })
      await motionSettled()
      expect(control(label), `${follow} ${String(busy)}`).equals(button)
      expect(propsOf<{ labels: string[] }>(SteadyButton)[0].labels).deep.equals(
        ['Follow', 'Following']
      )
    }
  })

  it('names each kind and writes its city and associations beneath the name', function () {
    expect([team, league, person].map(kindLabel)).deep.equals([
      'Team',
      'League',
      'Person'
    ])
    expect(kindLabel({ ...league, kind: 'division' })).equals('Division')
    expect(resultLines(team)).deep.equals([
      'Demo City, Demo Region',
      'Demo Spring · Demo League'
    ])
    expect(resultLines(league)).deep.equals(['Demo City, Demo Region'])
    expect(
      resultLines({ ...team, cityLine: null, associations: '' })
    ).deep.equals([])
    expect(resultLines(person)).deep.equals(['Demo Hawks'])
  })

  it('opens the group and follows it through separate targets, with the kind pill before Follow', async function () {
    const pressed: string[] = []
    await mount(
      <SearchResultRow
        result={team}
        accessibilityLabel="Open Demo Hawks"
        onPress={() => pressed.push('open')}
        follow="follow"
        onToggleFollow={() => pressed.push('follow')}
      />
    )
    const row = document.querySelector('[data-testid="search-result-row"]')!
    const text = row.textContent ?? ''
    expect(text).includes('Demo Hawks')
    expect(text).includes('Demo City, Demo Region')
    expect(text).includes('Demo Spring · Demo League')
    expect(text.indexOf('Team')).lessThan(text.indexOf('Follow'))
    const open = control('Open Demo Hawks')!
    const follow = control('Follow Demo Hawks')!
    expect(open.contains(follow)).equals(false)
    await act(async () => {
      open.click()
    })
    await act(async () => {
      follow.click()
    })
    expect(pressed).deep.equals(['open', 'follow'])
  })

  it('draws Follow at the kind pill’s 20 points, with a 12-point label and a target 44 points tall', async function () {
    await mount(
      <SearchResultRow
        result={team}
        accessibilityLabel="Open Demo Hawks"
        onPress={() => undefined}
        follow="follow"
        onToggleFollow={() => undefined}
      />
    )
    const follow = control('Follow Demo Hawks')!
    // The kind pill: the box around its label, as tall as Follow.
    const kindHeights = [...document.querySelectorAll<HTMLElement>('div')]
      .filter(node => node.textContent === 'Team')
      .map(node => window.getComputedStyle(node).height)
    expect(window.getComputedStyle(follow).height).equals('20px')
    expect(kindHeights).includes('20px')
    expect(FOLLOW_HEIGHT_REM).equals(1.25)
    const label = [...follow.querySelectorAll<HTMLElement>('div')].find(
      node => node.textContent === 'Follow' && node.children.length === 0
    )!
    expect(window.getComputedStyle(label).fontSize).equals('12px')
    expect(20 + 2 * FOLLOW_SLOP).greaterThanOrEqual(44)
    // The kind pill and Follow both stand off the row on the same shadow.
    const kind = [...document.querySelectorAll<HTMLElement>('div')].find(
      node =>
        node.textContent === 'Team' &&
        window.getComputedStyle(node).height === '20px'
    )!
    const shadow = window.getComputedStyle(follow).boxShadow
    expect(shadow).not.equals('')
    expect(window.getComputedStyle(kind).boxShadow).equals(shadow)
  })

  it('reads Following when followed, and draws no Follow pill for none or for a person', async function () {
    await mount(
      <SearchResultRow
        result={team}
        accessibilityLabel="Open Demo Hawks"
        onPress={() => {}}
        follow="following"
        followBusy
      />
    )
    const unfollow = control('Unfollow Demo Hawks')!
    expect(unfollow.textContent).not.includes('Follow ')
    await act(async () => {
      unfollow.click()
    })
    await act(async () => root?.unmount())
    document.body.replaceChildren()

    await mount(
      <SearchResultRow
        result={league}
        accessibilityLabel="Open Demo League"
        onPress={() => {}}
        follow={null}
      />
    )
    expect(control('Follow Demo League')).equals(undefined)
    expect(document.body.textContent).includes('League')
    await act(async () => root?.unmount())
    document.body.replaceChildren()

    let opened = 0
    await mount(
      <SearchResultRow
        result={person}
        accessibilityLabel="Open Mike Trout"
        onPress={() => opened++}
        follow="follow"
      />
    )
    expect(control('Follow Mike Trout')).equals(undefined)
    expect(document.body.textContent).includes('Person')
    await act(async () => {
      control('Open Mike Trout')!.click()
    })
    expect(opened).equals(1)
  })

  it('shares only the name line with the pills, and runs the lines beneath the full text width', async function () {
    const longName =
      'Demo Hawks of the Very Long Name That Has To Truncate Somewhere'
    const longAssociations = Array.from(
      { length: 6 },
      (_, index) => `Demo Spring 20${20 + index}`
    ).join(' · ')
    const cases = [
      {
        result: { ...team, name: longName, associations: longAssociations },
        follow: 'follow' as const,
        top: [longName, 'Team', 'Follow']
      },
      {
        result: team,
        follow: 'following' as const,
        top: ['Demo Hawks', 'Team', 'Following']
      },
      { result: league, follow: null, top: ['Demo League', 'League'] },
      { result: person, follow: undefined, top: ['Mike Trout', 'Person'] },
      {
        result: { ...league, associations: '' },
        follow: 'follow' as const,
        top: ['Demo League', 'League', 'Follow']
      }
    ]
    for (const { result, follow, top: expected } of cases) {
      await mount(
        <SearchResultRow
          result={result}
          accessibilityLabel={`Open ${result.name}`}
          onPress={() => {}}
          follow={follow}
        />
      )
      const row = document.querySelector('[data-testid="search-result-row"]')!
      const top = row.querySelector<HTMLElement>(
        '[data-testid="search-result-top"]'
      )!
      const pills = top.querySelector<HTMLElement>(
        '[data-testid="search-result-pills"]'
      )!
      expect(top.textContent).equals(expected.join(''))
      expect(pills.textContent).equals(expected.slice(1).join(''))
      // Before its words are measured, the name is two lines that
      // ellipsize, in the width the pills leave; the pills keep theirs.
      const name = [...top.querySelectorAll<HTMLElement>('div')].find(
        node => node.textContent === result.name && node.children.length === 0
      )!
      expect(name.getAttribute('style')).includes('-webkit-line-clamp: 2')
      expect(getComputedStyle(name).textOverflow).equals('ellipsis')
      expect(getComputedStyle(name.parentElement!).flexGrow).equals('1')
      // Never less than a short word's: the pills go beneath it instead.
      expect(getComputedStyle(name.parentElement!).minWidth).equals('56px')
      expect(getComputedStyle(top).flexWrap).equals('wrap')
      expect(getComputedStyle(pills).flexShrink).equals('0')
      // The city and association lines are beneath the name's line, outside
      // the pills' container, one line each: the city cut off, the
      // associations a ticker.
      const lines = [
        ...row.querySelectorAll<HTMLElement>(
          '[data-testid="search-result-lines"] > *'
        )
      ]
      expect(lines.map(line => line.textContent)).deep.equals(
        resultLines(result)
      )
      if (lines.length > 0)
        expect(getComputedStyle(lines[0].parentElement!).pointerEvents).equals(
          'none'
        )
      for (const line of lines) {
        expect(top.contains(line)).equals(false)
        expect(line.parentElement!.parentElement).equals(top.parentElement)
        const text =
          line.querySelector<HTMLElement>(
            '[data-testid="search-result-associations"]'
          ) ?? line
        expect(getComputedStyle(text).whiteSpace).equals('nowrap')
      }
      // The open target covers the card beneath the content, and neither
      // holds the other's controls; what it draws is read through its label.
      const open = control(`Open ${result.name}`)!
      expect(getComputedStyle(open).position).equals('absolute')
      expect(open.contains(top)).equals(false)
      expect(name.closest('[aria-hidden="true"]')).not.equals(null)
      await act(async () => root?.unmount())
      root = undefined
      document.body.replaceChildren()
    }
  })

  it('SR1: draws no kind pill when told not to, and gives the name the pills’ width', async function () {
    await mount(
      <SearchResultRow
        result={person}
        accessibilityLabel="Mike Trout, Demo Hawks"
        kindPill={false}
        onAdd={() => undefined}
      />
    )
    const top = document.querySelector('[data-testid="search-result-top"]')!
    expect(top.textContent).equals('Mike Trout')
    expect(
      document.querySelector('[data-testid="search-result-pills"]')
    ).equals(null)
    // The name is the line's only box, so it takes the line's whole width.
    expect(top.children).length(1)
    expect(
      getComputedStyle(
        document.querySelector<HTMLElement>(
          '[data-testid="search-result-name"]'
        )!
      ).flexGrow
    ).equals('1')
    expect(document.body.textContent).not.includes('Person')
    await act(async () => root?.unmount())
    document.body.replaceChildren()
    // A group the reader may follow keeps Follow without its kind pill.
    await mount(
      <SearchResultRow
        result={team}
        accessibilityLabel="Open Demo Hawks"
        onPress={() => undefined}
        follow="follow"
        kindPill={false}
      />
    )
    expect(
      document.querySelector('[data-testid="search-result-pills"]')!.textContent
    ).equals('Follow')
    await act(async () => root?.unmount())
    document.body.replaceChildren()
    // By default it is drawn.
    await mount(<SearchResultRow result={person} accessibilityLabel="Open" />)
    expect(
      document.querySelector('[data-testid="search-result-pills"]')!.textContent
    ).equals('Person')
  })

  it('keeps endSpace clear at the row’s right, beyond its inset, and none by default', async function () {
    const inset = getTheme().rem(getTheme().cardContentInsetRem)
    /** The row of emblem and text, by its left inset, and its right one. */
    const insets = (): Array<[number, number]> =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="search-result-row"] *'
        )
      ]
        .filter(
          node =>
            node.contains(
              document.querySelector('[data-testid="search-result-name"]')
            ) && parseFloat(getComputedStyle(node).paddingLeft) === inset
        )
        .map(node => [
          parseFloat(getComputedStyle(node).paddingLeft),
          parseFloat(getComputedStyle(node).paddingRight)
        ])
    await mount(
      <SearchResultRow
        result={person}
        accessibilityLabel="Mike Trout, Demo Hawks"
        kindPill={false}
        onAdd={() => undefined}
      />
    )
    expect(insets()).deep.equals([[inset, inset]])
    await act(async () => root?.unmount())
    document.body.replaceChildren()
    await mount(
      <SearchResultRow
        result={person}
        accessibilityLabel="Mike Trout, Demo Hawks"
        kindPill={false}
        endSpace={40}
        onAdd={() => undefined}
      />
    )
    expect(insets()).deep.equals([[inset, inset + 40]])
  })

  it('draws its corner control last inside the card, whose press is the control’s alone', async function () {
    const heard: string[] = []
    await mount(
      <SearchResultRow
        result={person}
        accessibilityLabel="Mike Trout, Demo Hawks"
        onAdd={() => {
          heard.push('row')
        }}
        corner={
          <Switch
            testID="corner"
            value={false}
            onValueChange={on => {
              heard.push('switch ' + on)
            }}
          />
        }
      />
    )
    const corner = document.querySelector('[data-testid="corner"]')!
    const card = document.querySelector('[data-testid="search-result-row"]')!
    expect(card.lastElementChild!.contains(corner)).equals(true)
    await act(async () => {
      corner.querySelector('input')!.click()
    })
    expect(heard).deep.equals(['switch true'])
    await act(async () => {
      control('Mike Trout, Demo Hawks')!.click()
    })
    expect(heard).deep.equals(['switch true', 'row'])
  })

  it('SR2: draws long associations as one panning line, and a group’s city on one line', async function () {
    const long = Array.from(
      { length: 12 },
      (_, index) => `Guardian of Player ${index} · Demo Team ${index}`
    ).join(' · ')
    const lineShapes: string[][] = []
    for (const result of [
      { ...team, associations: long },
      team,
      { ...person, associations: long }
    ]) {
      await mount(
        <SearchResultRow
          result={result}
          accessibilityLabel="Open"
          onPress={() => undefined}
        />
      )
      const lines = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="search-result-lines"] > *'
        )
      ]
      const ticker = document.querySelector<HTMLElement>(
        '[data-testid="search-result-associations"]'
      )!
      // The ticker: its clip, its moving view and one line of text.
      expect(
        document.querySelector(
          '[data-testid="search-result-associations-viewport"]'
        )
      ).equals(lines[lines.length - 1])
      expect(
        document.querySelector(
          '[data-testid="search-result-associations-motion"]'
        )
      ).not.equals(null)
      expect(ticker.textContent).equals(result.associations)
      expect(getComputedStyle(ticker).whiteSpace).equals('nowrap')
      if (result.kind !== 'person') {
        expect(lines[0].textContent).equals('Demo City, Demo Region')
        expect(getComputedStyle(lines[0]).whiteSpace).equals('nowrap')
        expect(getComputedStyle(lines[0]).textOverflow).equals('ellipsis')
      }
      // However long the line, the row holds the same one-line boxes.
      lineShapes.push(lines.map(line => line.tagName))
      await act(async () => root?.unmount())
      root = undefined
      document.body.replaceChildren()
    }
    expect(lineShapes[0]).deep.equals(lineShapes[1])
    expect(lineShapes[0]).length(2)
    expect(lineShapes[2]).length(1)
  })

  it('is a plain row for a person whose page is closed to the reader, read by its own words', async function () {
    const closed: SearchPersonResult = { ...person, opens: false }
    const pressed: string[] = []
    const chevron = (): Element | null =>
      document.querySelector('[data-testid="search-result-row"] svg')
    await mount(
      <SearchResultRow
        result={closed}
        accessibilityLabel="Open Mike Trout"
        onPress={() => pressed.push('open')}
      />
    )
    const row = document.querySelector<HTMLElement>(
      '[data-testid="search-result-row"]'
    )!
    expect(row.querySelector('[role="button"]')).equals(null)
    expect(row.querySelector('[aria-label^="Open"]')).equals(null)
    expect(chevron()).equals(null)
    for (const id of ['search-result-name', 'search-result-lines'])
      expect(
        row
          .querySelector(`[data-testid="${id}"]`)!
          .closest('[aria-hidden="true"]'),
        id
      ).equals(null)
    await act(async () => {
      row.click()
    })
    expect(pressed).deep.equals([])
    await act(async () => root?.unmount())
    document.body.replaceChildren()

    // A row that chooses or removes ignores it.
    await mount(
      <>
        <SearchResultRow
          result={closed}
          accessibilityLabel="Choose Mike Trout"
          onAdd={() => pressed.push('add')}
        />
        <SearchResultRow
          result={closed}
          accessibilityLabel="Mike Trout"
          remove={{
            accessibilityLabel: 'Remove Mike Trout',
            onPress: () => pressed.push('remove')
          }}
        />
      </>
    )
    await act(async () => {
      control('Choose Mike Trout')!.click()
    })
    await act(async () => {
      control('Remove Mike Trout')!.click()
    })
    expect(pressed).deep.equals(['add', 'remove'])
  })

  it('SR3: adds on a press and removes only through its red X, in the chevron’s place', async function () {
    const calls: string[] = []
    const draw = async (
      removable: boolean,
      disabled = false
    ): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <SearchResultRow
              result={person}
              accessibilityLabel="Mike Trout, Demo Hawks"
              kindPill={false}
              onAdd={() => calls.push('add')}
              remove={
                removable
                  ? {
                      accessibilityLabel: 'Remove Mike Trout',
                      disabled,
                      onPress: () => calls.push('remove')
                    }
                  : undefined
              }
            />
          </ThemeProvider>
        )
      })
    }
    await mount(
      <SearchResultRow
        result={person}
        accessibilityLabel="Open"
        kindPill={false}
      />
    )
    // An opening row's text, its chevron's glyph included.
    const withChevron = document.querySelector(
      '[data-testid="search-result-row"]'
    )!.textContent!
    await draw(false)
    const row = document.querySelector('[data-testid="search-result-row"]')!
    // A result not chosen: no X, no chevron, no switch.
    expect(control('Remove Mike Trout')).equals(undefined)
    expect(row.querySelector('input[type="checkbox"]')).equals(null)
    expect(withChevron.startsWith(row.textContent!)).equals(true)
    expect(row.textContent!.length).lessThan(withChevron.length)
    await act(async () => {
      control('Mike Trout, Demo Hawks')!.click()
    })
    expect(calls).deep.equals(['add'])
    await draw(true)
    const badge = control('Remove Mike Trout')!
    const target = control('Mike Trout, Demo Hawks')!
    expect(target.contains(badge)).equals(false)
    expect(row.querySelector('input[type="checkbox"]')).equals(null)
    // The body still adds (one already chosen stays chosen); the X removes.
    await act(async () => {
      target.click()
    })
    await act(async () => {
      badge.click()
    })
    expect(calls).deep.equals(['add', 'add', 'remove'])
    expect(target.getAttribute('role')).equals('button')
    // The X's 44-point target reaches past the padding: the row is as tall.
    const wrapper = badge.parentElement!
    const style = getComputedStyle(wrapper)
    expect(style.marginTop).equals('-10px')
    expect(style.marginBottom).equals('-10px')
    expect(style.marginRight).equals('-10px')
    expect(getComputedStyle(badge).height).equals('44px')
    expect(44 - 10 - 10).lessThanOrEqual(24)
    // Disabled, the X does nothing.
    await draw(true, true)
    await act(async () => {
      control('Remove Mike Trout')!.click()
    })
    expect(calls).deep.equals(['add', 'add', 'remove'])
  })

  it(
    'SR4: draws a keyboard pick in the pressed fill, fading in and out, marked selected',
    steadily(async function () {
      const draw = async (selected: boolean): Promise<void> => {
        await act(async () => {
          root!.render(
            <ThemeProvider>
              <SearchResultRow
                result={person}
                accessibilityLabel="Mike Trout, Demo Hawks"
                onAdd={() => undefined}
                selected={selected}
              />
            </ThemeProvider>
          )
        })
      }
      await mount(<SearchResultRow result={person} accessibilityLabel="Open" />)
      await draw(false)
      const target = (): HTMLElement => control('Mike Trout, Demo Hawks')!
      expect(target().getAttribute('aria-selected')).equals(null)
      const fill = (): string => getComputedStyle(target()).backgroundColor
      const lit = getTheme().highlightRowActiveBackground
      const wait = async (ms: number): Promise<void> => {
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, ms))
        })
      }
      // At rest the fill is the pick's colour with no alpha, so it fades in
      // as its own hue.
      expect(fill()).equals('rgba(237, 242, 231, 0)')
      expect(lit).equals('#EDF2E7')
      await draw(true)
      expect(target().getAttribute('aria-selected')).equals('true')
      // A few frames in it is part way, not swapped at once.
      await wait(40)
      expect(fill()).matches(/^rgba\(237, 242, 231, 0\.\d+\)$/)
      await wait(REDUCED_MS + 80)
      expect(fill()).equals('rgb(237, 242, 231)')
      // And it fades out again when the pick moves on.
      await draw(false)
      await wait(40)
      expect(fill()).matches(/^rgba\(237, 242, 231, 0\.\d+\)$/)
      await wait(REDUCED_MS + 80)
      expect(fill()).equals('rgba(237, 242, 231, 0)')
    })
  )

  it('reads a colour with no alpha for the fill to fade from', function () {
    expect(clearOf('#EDF2E7')).equals('rgba(237, 242, 231, 0)')
    expect(clearOf('#abc')).equals('rgba(170, 187, 204, 0)')
    expect(clearOf('#11223344')).equals('rgba(17, 34, 51, 0)')
    expect(clearOf('rgb(1, 2, 3)')).equals('rgba(1, 2, 3, 0)')
    expect(clearOf('rgba(1,2,3,0.5)')).equals('rgba(1, 2, 3, 0)')
    expect(clearOf('cream')).equals('transparent')
  })

  it('opens the result through its chevron row, with no X, when not choosing', async function () {
    let opened = 0
    await mount(
      <SearchResultRow
        result={person}
        accessibilityLabel="Open Mike Trout"
        onPress={() => {
          opened++
        }}
      />
    )
    const open = control('Open Mike Trout')!
    expect(document.querySelector('input[type="checkbox"]')).equals(null)
    await act(async () => {
      open.click()
    })
    expect(opened).equals(1)
  })

  it('breaks a name between words: what fits beside the pills, and the rest on the full-width line', function () {
    const name = 'Hawks Spring 2024 0ecc1009'
    // Each run of the first words, measured on one line.
    const runs = [50, 110, 150, 230]
    expect(nameWords('  Hawks  Spring ')).deep.equals(['Hawks', 'Spring'])
    expect(nameLines(name, runs, 120)).deep.equals([
      'Hawks Spring',
      '2024 0ecc1009'
    ])
    expect(nameLines(name, runs, 50)).deep.equals([
      'Hawks',
      'Spring 2024 0ecc1009'
    ])
    // It fits on the first line, not even a word fits, it is one word, or
    // it is not measured yet: one block in the first line's width.
    expect(nameLines(name, runs, 300)).equals(null)
    expect(nameLines(name, runs, 40)).equals(null)
    expect(nameLines('Hawks', [50], 40)).equals(null)
    expect(nameLines(name, runs, null)).equals(null)
    expect(nameLines(name, [50, undefined, 150, 230], 200)).equals(null)
  })

  it('puts the pills beneath a name they leave less than its least room, once all is measured', function () {
    expect(pillsUnderName(null, 140, 70, 8)).equals(null)
    expect(pillsUnderName(240, null, 70, 8)).equals(null)
    // Exactly enough room is enough.
    expect(pillsUnderName(218, 140, 70, 8)).equals(false)
    expect(pillsUnderName(217, 140, 70, 8)).equals(true)
  })

  it('draws the rest of a measured name on its own full-width line, and keeps what fits beside the pills', async function () {
    const division: SearchGroupResult = {
      ...team,
      kind: 'division',
      name: 'Hawks Spring 2024 0ecc1009',
      cityLine: 'Demo City, Demo Region'
    }
    await mount(
      <SearchResultRow
        result={division}
        accessibilityLabel="Open it"
        onPress={() => {}}
        follow="follow"
      />
    )
    type Laid = HTMLElement & {
      __reactLayoutHandler: (event: object) => void
    }
    const lay = async (node: Element, width: number): Promise<void> => {
      await act(async () => {
        ;(node as Laid).__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width, height: 20 } }
        })
      })
    }
    const top = document.querySelector('[data-testid="search-result-top"]')!
    const name = document.querySelector('[data-testid="search-result-name"]')!
    const runs = [
      ...document.querySelector('[data-testid="search-result-name-runs"]')!
        .children
    ]
    expect(runs.map(run => run.textContent)).deep.equals([
      'Hawks',
      'Hawks Spring',
      'Hawks Spring 2024',
      'Hawks Spring 2024 0ecc1009'
    ])
    await lay(name, 120)
    for (const [at, width] of [50, 110, 150, 230].entries())
      await lay(runs[at], width)
    // Measured again the same, nothing changes.
    await lay(name, 120)
    await lay(runs[0], 50)
    expect(top.textContent).equals('Hawks SpringDivisionFollow')
    expect(
      document.querySelector('[data-testid="search-result-name-rest"]')!
        .textContent
    ).equals('2024 0ecc1009')
    // The line wraps by itself until the row and its pills are measured.
    expect(getComputedStyle(top).flexWrap).equals('wrap')
    const pills = document.querySelector('[data-testid="search-result-pills"]')!
    await lay(pills, 140)
    await lay(top, 240)
    expect(getComputedStyle(top).flexWrap).equals('nowrap')
    expect(top.textContent).equals('Hawks SpringDivisionFollow')
    // Its first word is short: it keeps the least room a name is left.
    expect(getComputedStyle(name).minWidth).equals('56px')
    // One the pills leave just enough room for stays beside them.
    await lay(runs[0], 91)
    expect(getComputedStyle(name).minWidth).equals('92px')
    expect(getComputedStyle(top).flexWrap).equals('nowrap')
    // One a point wider sends them beneath the name, which has the line alone
    // and breaks where it likes. The pills only move, so nothing reports them.
    await lay(runs[0], 92)
    expect(getComputedStyle(top).flexWrap).equals('wrap')
    expect(getComputedStyle(name).flexBasis).equals('100%')
    expect(top.textContent).equals(`${division.name}DivisionFollow`)
    expect(
      document.querySelector('[data-testid="search-result-name-rest"]')
    ).equals(null)
    // A wider row takes them back, and a narrower one drops them again.
    await lay(top, 300)
    expect(getComputedStyle(top).flexWrap).equals('nowrap')
    expect(top.textContent).equals('Hawks SpringDivisionFollow')
    await lay(top, 240)
    expect(getComputedStyle(name).flexBasis).equals('100%')
    expect(top.textContent).equals(`${division.name}DivisionFollow`)
    // One wider than the row has the row, and breaks there.
    await lay(runs[0], 400)
    expect(getComputedStyle(name).minWidth).equals('240px')
    await lay(runs[0], 50)
    // Wide enough for the whole name: one block again.
    await lay(name, 300)
    expect(top.textContent).equals(`${division.name}DivisionFollow`)
    expect(
      document.querySelector('[data-testid="search-result-name-rest"]')
    ).equals(null)
  })

  it('leaves room for a name of one long word too', async function () {
    await mount(
      <SearchResultRow
        result={{ ...team, name: 'Northsiders' }}
        accessibilityLabel="Open it"
        onPress={() => {}}
        follow="follow"
      />
    )
    const at = (id: string): Element =>
      document.querySelector(`[data-testid="${id}"]`)!
    const lay = async (node: Element, width: number): Promise<void> => {
      await act(async () => {
        ;(
          node as Element & { __reactLayoutHandler: (event: object) => void }
        ).__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width, height: 20 } }
        })
      })
    }
    await lay(at('search-result-top'), 240)
    await lay(at('search-result-name-runs').children[0], 88)
    expect(getComputedStyle(at('search-result-name')).minWidth).equals('89px')
    expect(at('search-result-top').textContent).equals('NorthsidersTeamFollow')
  })

  it('presses a row that only opens without animating it, and asks nothing of the motion preference', async function () {
    /* eslint-disable @typescript-eslint/unbound-method -- restored below */
    const query = AccessibilityInfo.isReduceMotionEnabled
    const subscribe = AccessibilityInfo.addEventListener
    /* eslint-enable @typescript-eslint/unbound-method */
    let asked = 0
    AccessibilityInfo.isReduceMotionEnabled = async () => {
      asked++
      return false
    }
    AccessibilityInfo.addEventListener = () => {
      asked++
      return { remove: () => undefined }
    }
    resetMotionPreference()
    try {
      const opened: string[] = []
      await mount(
        <SearchResultRow
          result={{ ...team, associations: '' }}
          accessibilityLabel="Open Demo Hawks"
          onPress={result => opened.push(result.name)}
        />
      )
      const open = control('Open Demo Hawks')!
      expect(asked).equals(0)
      expect(open.getAttribute('aria-selected')).equals(null)
      // At rest it draws no fill at all, not a clear one waiting to fade.
      expect(getComputedStyle(open).backgroundColor).not.equals(
        'rgba(237, 242, 231, 0)'
      )
      await act(async () => {
        open.click()
      })
      // The handler is given the row's result, so a list passes one for all.
      expect(opened).deep.equals(['Demo Hawks'])
    } finally {
      AccessibilityInfo.isReduceMotionEnabled = query
      AccessibilityInfo.addEventListener = subscribe
      resetMotionPreference()
    }
  })

  it('draws again only when what it shows changes', async function () {
    let reads = 0
    const watched = new Proxy(team, {
      get(target, key, receiver) {
        if (key === 'name') reads++
        return Reflect.get(target, key, receiver) as unknown
      }
    })
    const open = (): void => undefined
    const toggle = (): void => undefined
    const draw = async (follow: 'follow' | 'following'): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <SearchResultRow
              result={watched}
              accessibilityLabel="Open Demo Hawks"
              onPress={open}
              follow={follow}
              onToggleFollow={toggle}
            />
          </ThemeProvider>
        )
      })
    }
    await mount(<></>)
    await draw('follow')
    expect(reads).greaterThan(0)
    // The same props, as a keystroke elsewhere on the screen gives it.
    reads = 0
    await draw('follow')
    expect(reads).equals(0)
    await draw('following')
    expect(reads).greaterThan(0)
  })
})
