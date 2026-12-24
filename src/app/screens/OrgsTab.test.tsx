import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { propsOf } from '../../test/fiberProps'
import { Reveal, type RevealProps } from '../components/Reveal'
import { ThemeProvider } from '../theme/ThemeContext'
import {
  DivisionOrgs,
  orderOrgsDivisions,
  type OrgsDivision,
  orgsDivisionLine,
  type OrgsLeague,
  TeamOrgs
} from './OrgsTab'

let root: Root | undefined
let host: HTMLDivElement

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.innerHTML = ''
})

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

async function render(view: React.ReactElement): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(<ThemeProvider>{view}</ThemeProvider>)
  })
}

const button = (label: string): HTMLElement | null =>
  host.querySelector<HTMLElement>(`[aria-label="${label}"]`)

async function press(label: string): Promise<void> {
  const target = button(label)
  expect(target, label).not.equals(null)
  await act(async () => {
    target!.click()
  })
}

const riverside: OrgsLeague = {
  id: 'lea_river',
  name: 'Riverside LL',
  imageUrl: null
}
const spring = { id: 'szn_spring', name: 'Spring 2027' }

const division = (over: Partial<OrgsDivision>): OrgsDivision => ({
  id: 'div',
  name: 'Division',
  imageUrl: null,
  leagueId: 'lea_river',
  leagueName: 'Riverside LL',
  leaguePictureUrl: null,
  season: null,
  startsOn: null,
  ...over
})

describe('a division’s Orgs tab', () => {
  it('lists its parent league, then its parent season, and opens each', async () => {
    const opened: string[] = []
    await render(
      <DivisionOrgs
        league={riverside}
        season={spring}
        onOpenLeague={id => opened.push(id)}
        onOpenSeason={id => opened.push(id)}
      />
    )
    const words = host.textContent ?? ''
    expect(words.indexOf('PARENT LEAGUE')).lessThan(
      words.indexOf('PARENT SEASON')
    )
    expect(words).not.includes('No organizations you can see')
    await press('Riverside LL')
    await press('Spring 2027, Season')
    expect(opened).deep.equals(['lea_river', 'szn_spring'])
  })

  it('spaces its sections, whichever of them are drawn', async () => {
    /** The page's gap, and what each section's Reveal takes of it back. */
    const spacing = (): { gap: string; sections: number[][] } => ({
      gap: getComputedStyle(host.firstElementChild!).gap,
      sections: propsOf<RevealProps>(Reveal)
        .filter(props => props.shown === true)
        .map(props => [props.gapBefore ?? 0, props.gapAfter ?? 0])
    })
    await render(<DivisionOrgs league={riverside} season={spring} />)
    const { gap, sections } = spacing()
    const lg = parseFloat(gap)
    expect(lg).greaterThan(0)
    // The league, the first, takes the gap after it along; the season the
    // one before it. Neither changes as the other comes or goes.
    expect(sections).deep.equals([
      [0, lg],
      [lg, 0]
    ])
    await render(<DivisionOrgs league={null} season={spring} />)
    expect(spacing().sections).deep.equals([[lg, 0]])
  })

  it('lists its league alone when it is in no season', async () => {
    await render(<DivisionOrgs league={riverside} season={null} />)
    expect(host.textContent).includes('PARENT LEAGUE')
    expect(host.textContent).not.includes('PARENT SEASON')
  })

  it('draws no league row while the league read is out or failed, and says so with no season', async () => {
    await render(<DivisionOrgs league={null} season={null} />)
    expect(host.textContent).includes('No organizations you can see')
    expect(host.textContent).not.includes('PARENT LEAGUE')
    expect(button('')).equals(null)
  })

  it('draws the season alone while the league is unknown', async () => {
    await render(<DivisionOrgs league={null} season={spring} />)
    expect(host.textContent).not.includes('PARENT LEAGUE')
    expect(host.textContent).includes('PARENT SEASON')
    expect(host.textContent).not.includes('No organizations you can see')
  })

  it('grows the league row in as the read answers, the empty text going, and lets a season go', async () => {
    await render(<DivisionOrgs league={null} season={null} />)
    expect(host.textContent).includes('No organizations you can see')
    // The read answers: a fresh league object each render, as the host
    // builds it, settles rather than drawing again without end.
    await render(<DivisionOrgs league={{ ...riverside }} season={spring} />)
    await render(<DivisionOrgs league={{ ...riverside }} season={spring} />)
    expect(host.textContent).includes('PARENT LEAGUE')
    expect(host.textContent).includes('PARENT SEASON')
    await wait(400)
    expect(host.textContent).not.includes('No organizations you can see')
    // Taken out of its season, the row leaves (at once here: jsdom lays
    // nothing out, so there is no height to shrink from).
    await render(<DivisionOrgs league={riverside} season={null} />)
    await wait(400)
    expect(host.textContent).not.includes('PARENT SEASON')
    expect(host.textContent).includes('PARENT LEAGUE')
  })
})

describe('a team’s Orgs tab', () => {
  const divisions = [
    division({ id: 'div_old', name: 'Minors', startsOn: '2026-09-01' }),
    division({
      id: 'div_new',
      name: '12U',
      startsOn: '2027-03-08',
      season: spring
    }),
    division({
      id: 'div_free',
      name: 'Labor Day Classic',
      leagueId: null,
      leagueName: null,
      startsOn: null
    })
  ]

  it('lists its league, then its divisions newest first with their season and league, and opens each', async () => {
    const opened: string[] = []
    await render(
      <TeamOrgs
        league={riverside}
        divisions={divisions}
        onOpenLeague={id => opened.push(`league ${id}`)}
        onOpenDivision={id => opened.push(`division ${id}`)}
      />
    )
    const labels = [...host.querySelectorAll('[aria-label]')].map(node =>
      node.getAttribute('aria-label')
    )
    expect(labels).deep.equals([
      'Riverside LL',
      '12U, Spring 2027 • Season · Riverside LL',
      'Minors, Riverside LL',
      'Labor Day Classic'
    ])
    expect(host.textContent).includes('DIVISIONS3')
    await press('Riverside LL')
    await press('Minors, Riverside LL')
    expect(opened).deep.equals(['league lea_river', 'division div_old'])
  })

  it('lists divisions alone without a league, and lets a division go on a re-read', async () => {
    await render(<TeamOrgs league={null} divisions={divisions} />)
    expect(host.textContent).not.includes('PARENT LEAGUE')
    await render(<TeamOrgs league={null} divisions={divisions.slice(0, 2)} />)
    await wait(400)
    expect(host.textContent).not.includes('Labor Day Classic')
    expect(host.textContent).includes('Minors')
  })

  it('lists its league alone with no division', async () => {
    await render(<TeamOrgs league={riverside} divisions={[]} />)
    expect(host.textContent).includes('PARENT LEAGUE')
    expect(host.textContent).not.includes('DIVISIONS')
  })
})

describe('Orgs division lines and order', () => {
  it('names the season and league, the league alone, or nothing', () => {
    expect(orgsDivisionLine(division({ season: spring }))).equals(
      'Spring 2027 • Season · Riverside LL'
    )
    expect(orgsDivisionLine(division({}))).equals('Riverside LL')
    expect(
      orgsDivisionLine(division({ leagueName: null, season: null }))
    ).equals(undefined)
  })

  it('orders by start date, newest first, undated last, and ties by name', () => {
    const ordered = orderOrgsDivisions([
      division({ id: 'b', name: 'B', startsOn: '2027-03-01' }),
      division({ id: 'none', name: 'A', startsOn: null }),
      division({ id: 'a', name: 'A', startsOn: '2027-03-01' }),
      division({ id: 'new', name: 'Z', startsOn: '2028-01-01' })
    ])
    expect(ordered.map(item => item.id)).deep.equals(['new', 'a', 'b', 'none'])
    expect(
      orderOrgsDivisions(
        ['Majors', '10U', '8U', '12U'].map(name =>
          division({ id: name, name, startsOn: '2027-03-01' })
        )
      ).map(item => item.name)
    ).deep.equals(['8U', '10U', '12U', 'Majors'])
  })
})
