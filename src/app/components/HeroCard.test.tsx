import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { userIdOfGumbo } from '../../common/userId'
import { heroSlugLines } from '../../test/heroSlugTesting'
import { isLeaving, motionSettled } from '../../test/motionTesting'
import { ThemeProvider } from '../theme/ThemeContext'
import { HeroCard } from './HeroCard'

let root: Root | undefined
async function draw(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
    await new Promise(resolve => setTimeout(resolve, 15))
  })
}

describe('a hero card', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
  })

  it('has a team’s slug on its last line, before the button', async () => {
    await draw(
      <HeroCard
        group={{ kind: 'team', id: 'tem_hawks' }}
        name="Demo Hawks"
        secondary="Team"
        slug="demohawks-0a1b2c3d4"
      />
    )
    expect(heroSlugLines()).deep.equals([
      {
        slug: 'demohawks-0a1b2c3d4',
        copy: 'Copy the slug of Demo Hawks',
        first: 'slug'
      }
    ])
    const card = document.body.textContent ?? ''
    expect(card.indexOf('demohawks-')).greaterThan(card.indexOf('Team'))
  })

  it('has a person’s after the button, and its room before their read', async () => {
    const person = { userId: userIdOfGumbo(101) }
    await draw(<HeroCard person={person} name="Mookie Betts" slugRoom />)
    expect(heroSlugLines()).deep.equals([
      { slug: null, copy: null, first: 'copy' }
    ])
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <HeroCard person={person} name="Mookie Betts" slug="moob-0a1b2c3d" />
        </ThemeProvider>
      )
      await new Promise(resolve => setTimeout(resolve, 15))
    })
    expect(heroSlugLines()).deep.equals([
      {
        slug: 'moob-0a1b2c3d',
        copy: 'Copy the slug of Mookie Betts',
        first: 'copy'
      }
    ])
  })

  for (const [kind, before, after] of [
    [
      'group',
      <HeroCard
        key="card"
        group={{ kind: 'team', id: 'tem_hawks' }}
        name="Demo Hawks"
        secondary="Team"
      />,
      <HeroCard
        key="card"
        group={{ kind: 'team', id: 'tem_hawks' }}
        name="Demo Owls"
        secondary="Team, 12U"
      />
    ],
    [
      'person',
      <HeroCard
        key="card"
        person={{ userId: userIdOfGumbo(101) }}
        name="Demo Hawks"
        secondary="Team"
      />,
      <HeroCard
        key="card"
        person={{ userId: userIdOfGumbo(101) }}
        name="Demo Owls"
        secondary="Team, 12U"
      />
    ]
  ] as const)
    it(`cross-fades a ${kind}’s saved name, second line and initials in place`, async () => {
      await draw(before)
      await act(async () => {
        root!.render(<ThemeProvider>{after}</ThemeProvider>)
      })
      const leaving = (words: string): boolean[] =>
        [...document.querySelectorAll('*')]
          .filter(
            node => node.children.length === 0 && node.textContent === words
          )
          .map(isLeaving)
      expect(leaving('Demo Hawks'), 'the old name').deep.equals([true])
      expect(leaving('Demo Owls'), 'the new name').deep.equals([false])
      expect(leaving('Team')).deep.equals([true])
      expect(leaving('Team, 12U')).deep.equals([false])
      expect(leaving('DH'), 'the old initials').deep.equals([true])
      expect(leaving('DO'), 'the new initials').deep.equals([false])
      await motionSettled()
      expect(document.body.textContent).not.contains('Demo Hawks')
      expect(leaving('DO')).deep.equals([false])
    })

  it('opens and closes its second line', async () => {
    const card = (secondary?: string): React.ReactElement => (
      <HeroCard
        person={{ userId: userIdOfGumbo(101) }}
        name="Mookie Betts"
        secondary={secondary}
      />
    )
    await draw(card('demo@ghosts.example.test'))
    await act(async () => {
      root!.render(<ThemeProvider>{card()}</ThemeProvider>)
    })
    // Still drawn while it closes.
    expect(document.body.textContent).contains('demo@ghosts.example.test')
    await motionSettled()
    expect(document.body.textContent).not.contains('demo@ghosts.example.test')
  })

  it('has the same line for a league or a division', async () => {
    for (const kind of ['league', 'division'] as const) {
      await draw(
        <HeroCard
          group={{ kind, id: `${kind}_a` }}
          name="Demo"
          slug="demo-7k2q9xwd"
        />
      )
      expect(heroSlugLines(), kind).deep.equals([
        { slug: 'demo-7k2q9xwd', copy: 'Copy the slug of Demo', first: 'slug' }
      ])
      await act(async () => {
        root!.unmount()
      })
    }
  })
})
