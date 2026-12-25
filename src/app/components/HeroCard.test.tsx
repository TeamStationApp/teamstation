import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { userIdOfGumbo } from '../../common/userId'
import { heroSlugLines } from '../../test/heroSlugTesting'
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

  it('has no such line for a league or a division', async () => {
    for (const kind of ['league', 'division'] as const) {
      await draw(<HeroCard group={{ kind, id: `${kind}_a` }} name="Demo" />)
      expect(heroSlugLines(), kind).deep.equals([])
      await act(async () => {
        root!.unmount()
      })
    }
  })
})
