import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import type { PublicGroup } from '../../common/publicGroups'
import {
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { steadily } from '../../test/steadyClock'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import { getGroupSearchCardStyles, GroupSearchCard } from './GroupSearchCard'

/** The WCAG contrast of two `#rrggbb` colours. */
function contrast(a: string, b: string): number {
  const [low, high] = [a, b]
    .map(hex => {
      const [red, green, blue] = [1, 3, 5].map(start => {
        const channel = Number.parseInt(hex.slice(start, start + 2), 16) / 255
        return channel <= 0.04045
          ? channel / 12.92
          : ((channel + 0.055) / 1.055) ** 2.4
      })
      return red * 0.2126 + green * 0.7152 + blue * 0.0722
    })
    .sort((x, y) => x - y)
  return (high + 0.05) / (low + 0.05)
}

const LEAGUE: PublicGroup = {
  id: 'lea_east',
  kind: 'league',
  name: 'Eastside',
  imageUrl: null,
  locality: null,
  startsOn: null,
  endsOn: null,
  timezone: 'UTC',
  external: false,
  parentNames: ['Metro'],
  leagueId: null,
  leaguePictureUrl: null
}
const ring = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-testid="group-search-highlight"]')

async function show(
  props: Partial<React.ComponentProps<typeof GroupSearchCard>> = {}
): Promise<string[]> {
  const pressed: string[] = []
  await mount(
    <GroupSearchCard
      group={LEAGUE}
      accessibilityLabel="Add Eastside"
      onPress={() => {
        pressed.push('Eastside')
      }}
      {...props}
    />
  )
  return pressed
}

describe('a group search card', () => {
  afterEach(unmount)

  it('has no highlight unless it is given one, and tells the group’s own details', async () => {
    const pressed = await show()
    expect(ring()).equals(null)
    expect(text()).includes('Parents: Metro')
    await press('Add Eastside')
    expect(pressed).deep.equals(['Eastside'])
  })

  it('says the detail it is given in place of the group’s', async () => {
    await show({ detail: 'Demo City, OH' })
    expect(text()).includes('Demo City, OH')
    expect(text()).not.includes('Parents')
  })

  it(
    'fades a ring in round the highlighted one, and out',
    steadily(async () => {
      let highlight: (on: boolean) => void = () => undefined
      const Host = (): React.ReactElement => {
        const [on, setOn] = useState(false)
        highlight = setOn
        return (
          <GroupSearchCard
            group={LEAGUE}
            accessibilityLabel="Add Eastside"
            highlighted={on}
            onPress={() => undefined}
          />
        )
      }
      await mount(<Host />)
      expect(ring()!.style.opacity).equals('0')
      await act(async () => {
        highlight(true)
      })
      // Under way, neither in nor out: it fades rather than snapping.
      await settle(40)
      expect(Number(ring()!.style.opacity)).within(0.01, 0.999)
      await settle(300)
      expect(ring()!.style.opacity).equals('1')
      expect(find('Add Eastside')!.getAttribute('aria-selected')).equals('true')
      await act(async () => {
        highlight(false)
      })
      await settle(40)
      expect(Number(ring()!.style.opacity)).within(0.01, 0.999)
      await settle(300)
      expect(ring()!.style.opacity).equals('0')
    })
  )

  for (const theme of [tsBallpark, tsDark])
    it(`stands its ring 3:1 or more off the card in the ${theme.isDark ? 'dark' : 'light'} theme`, () => {
      const { highlight } = getGroupSearchCardStyles(theme)
      expect(highlight.borderWidth).equals(2)
      expect(
        contrast(highlight.borderColor, theme.cardBackgroundColor)
      ).at.least(3)
    })
})
