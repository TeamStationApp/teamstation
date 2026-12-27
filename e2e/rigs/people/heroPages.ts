import {
  answered,
  FAILED,
  type HeroChanges,
  inSheet,
  named,
  pressed
} from './heroMotion'
import { TAB_BAR } from './slugMotion'

/** What the Team, Player and person pages change once they are on show. */

/** A narrow strip scrolls as its own glass stretches to the pill chosen. */
const STRIP_GLASS = /^glass-tab-pill/

/**
 * A page of pills opened for the first time: `TabPages` slides a spinner in,
 * and puts the page in its place in one frame once it has landed.
 */
const FIRST_VISIT = ['Loading']
/** What the Chats tab draws: its words, and a row for each chat there is. */
const CHATS = [
  /^entity-chat/,
  'CHATS',
  'No chats available.',
  'emblem',
  'chat',
  'chevron_right',
  'Fans',
  'Members',
  'Staff'
]
/** Player Settings' own lines, which stand still under Reduce Motion. */
const OWN_LINES = 'Reveal'
/** The replies' own pill, `EventRsvpPill`, swaps its middle words. */
const REPLY_PILL = ['No reply', 'Maybe']

export const teamPage: HeroChanges = ({
  team,
  opponent,
  people,
  finishedGame
}) => {
  const path = `/teams/${team.id}`
  const reply = `RSVP: vs ${opponent.name}`
  return named('Team page', [
    answered(
      'the schedule comes in place of Loading, and the place with it',
      'standings',
      '1st',
      async on => {
        await on.hold('team-games')
        await on.hold('standings')
        await on.open(`${path}?tab=schedule`, 'manager')
        await on.waits('team-games')
        await on.release('team-games')
      }
    ),
    // Each late part on a page of its own: the app gives a read ten seconds
    // before it takes itself to be offline.
    answered('the gear comes', 'scope-invites', 'settings', async on => {
      await on.hold('scope-invites')
      await on.open(`${path}?tab=schedule`, 'manager')
      await on.sees('Demo Park')
      await on.sees('1st')
    }),
    {
      ...answered(
        'the sponsored rows come',
        'sponsor-rows',
        'Demo Outfitters',
        async on => {
          await on.hold('sponsor-rows')
          await on.open(`${path}?tab=schedule`, 'manager')
          await on.sees('Demo Park')
          await on.sees('1st')
        }
      ),
      ignore: TAB_BAR
    },
    {
      label: 'the Chats tab opens while the games are read',
      cuts: 'TabPages',
      before: async on => {
        await on.hold('team-games')
        await on.open(`${path}?tab=schedule`, 'manager')
        await on.sees('Loading…')
      },
      act: async on => {
        await on.tap('Chats', 'tab')
        await on.gone('Loading…')
      },
      ignore: [...FIRST_VISIT, ...CHATS, STRIP_GLASS]
    },
    {
      label: 'and the schedule again',
      cuts: 'TabPages',
      before: async on => {
        await on.hold('team-games')
        await on.open(`${path}?tab=schedule`, 'manager')
        await on.sees('Loading…')
        await on.tap('Chats', 'tab')
        await on.gone('Loading…')
      },
      act: async on => {
        await on.tap('Schedule', 'tab')
        await on.release('team-games')
        await on.sees('Demo Park')
      },
      // Leaving, it goes down with the card as the record comes, and is out
      // of sight before the page moves to the next game. The tab's own box is
      // still checked, so a page that moves under it is not missed.
      ignore: [...CHATS, STRIP_GLASS]
    },
    answered(
      'a read that fails opens its line above the pills’ content',
      'team-games',
      FAILED,
      async on => {
        await on.hold('team-games', 'fail')
        await on.open(`${path}?tab=schedule`, 'manager')
        await on.sees('Loading…')
      }
    ),
    answered(
      'the page’s own read fails',
      'group-read',
      'Retry team',
      async on => {
        await on.release('team-games')
        await on.hold('group-read', 'fail')
        await on.open(path, 'manager')
        await on.sees('Loading…')
      }
    ),
    pressed('and is read again', 'Retry team', 'Schedule', async on => {
      // The place comes once the card has.
      await on.hold('standings')
      await on.release('group-read')
    }),
    // Somebody outside the team.
    answered(
      'Follow comes to somebody outside the team',
      'follows',
      'Follow',
      async on => {
        // Held for the page before, which may have gone before it asked.
        await on.release('standings')
        await on.hold('follows')
        await on.open(path, 'outsider')
        await on.sees(team.name)
        await on.sees('1st')
      }
    ),
    answered('the place opens above Follow', 'standings', '1st', async on => {
      await on.hold('standings')
      await on.open(path, 'outsider')
      await on.sees('Follow')
    }),
    {
      label: 'they follow the team, with the answer held',
      before: async on => {
        await on.hold('follow')
      },
      act: async on => {
        await on.tap(`Follow ${team.name}`)
        await on.waits('follow')
        await on.release('follow')
        await on.sees('Following')
      }
    },
    {
      label: 'and unfollow it',
      before: async on => {
        await on.hold('unfollow')
      },
      act: async on => {
        await on.tap(`Unfollow ${team.name}`)
        await on.waits('unfollow')
        await on.release('unfollow')
        await on.gone('Following')
      }
    },
    pressed(
      'they ask for membership from Stats',
      'Request membership',
      'Send request',
      async on => {
        await on.open(`${path}?tab=stats`, 'outsider')
        await on.sees('Request membership')
      }
    ),
    pressed('the request is refused', 'Send request', FAILED, async on => {
      await on.refuse('relationship-request')
    }),
    {
      label: 'the refusal goes, with the next request held',
      before: async on => {
        await on.hold('relationship-request')
        await on.near('Send request')
      },
      act: async on => {
        await on.tap('Send request')
        await on.waits('relationship-request')
      }
    },
    answered(
      'and it is sent',
      'relationship-request',
      'Membership request sent'
    ),
    // The same request, in the sheet that a finished game's Replay opens.
    inSheet(
      pressed(
        'they ask for the other team’s from a replay',
        'Request membership',
        opponent.name,
        async on => {
          await on.open(`/games/${finishedGame}`, 'outsider')
          await on.near('Replay')
          await on.tap('Replay')
          await on.sees('Request membership')
        }
      )
    ),
    inSheet(
      pressed(
        'the request is refused in the sheet',
        'Send request',
        FAILED,
        async on => {
          await on.tap(opponent.name, 'radio')
          await on.refuse('relationship-request')
        }
      )
    ),
    inSheet({
      label: 'the refusal goes from it, with the next request held',
      before: async on => {
        await on.hold('relationship-request')
        await on.near('Send request')
      },
      act: async on => {
        await on.tap('Send request')
        await on.waits('relationship-request')
      }
    }),
    inSheet(
      answered(
        'and it is sent from it',
        'relationship-request',
        'Membership request sent'
      )
    ),
    // Nobody signed in.
    answered(
      'the public videos come',
      'team-games',
      opponent.name,
      async on => {
        await on.hold('team-games')
        await on.open(path, null)
        await on.sees(team.name)
      }
    ),
    {
      label: 'and the public schedule',
      cuts: 'TabPages',
      act: async on => {
        await on.tap('Schedule', 'tab')
        await on.sees('Demo Park')
      },
      ignore: [...FIRST_VISIT, 'SCHEDULE AND RESULTS', 'Loading games']
    },
    // The replies of a coming game.
    inSheet(
      pressed(
        'a game’s replies cannot be read',
        reply,
        'Retry RSVPs',
        async on => {
          await on.refuse('event-replies')
          await on.open(`${path}?tab=schedule`, 'manager')
          await on.sees('RSVP')
          await on.near(reply)
        }
      )
    ),
    {
      label: 'and are read again',
      before: async on => {
        await on.hold('event-replies')
      },
      act: async on => {
        await on.tap('Retry RSVPs')
        await on.waits('event-replies')
      }
    },
    // Whoever is on no roster answers for themselves alone.
    answered('and come', 'event-replies', 'No reply'),
    {
      ...pressed(
        'a reply is refused',
        `Yes for ${people.manager.name}`,
        FAILED,
        async on => {
          await on.refuse('event-reply')
        }
      ),
      ignore: REPLY_PILL
    },
    {
      label: 'and saved',
      before: async on => {
        await on.release('event-reply')
      },
      act: async on => {
        await on.tap(`Yes for ${people.manager.name}`)
        await on.gone(FAILED)
      },
      ignore: REPLY_PILL
    },
    {
      label: 'the sheet closes on the replies',
      known: true,
      act: async on => {
        await on.tap('Done')
        await on.gone('Retry RSVPs')
      }
    }
  ])
}

export const playerPage: HeroChanges = ({ team, people, noGames }) => {
  const { player, relative, teammate } = people
  const address = `/players/${player.userId}`
  const inTeam = `${address}?onTeam=${team.id}`
  const settings = `${address}?tab=settings&onTeam=${team.id}`
  return named('Player page', [
    answered('the player comes', 'player', player.name, async on => {
      await on.hold('player')
      await on.open(inTeam, 'coach')
    }),
    {
      label: 'their highlights come',
      before: async on => {
        await on.hold('player-highlights')
        await on.open(inTeam, 'coach')
        await on.sees(player.name)
        await on.waits('player-highlights')
      },
      act: async on => {
        await on.release('player-highlights')
        await on.gone('Loading…')
      }
    },
    answered('their figures come', 'player-stats', 'Total', async on => {
      await on.hold('player-stats')
      await on.open(`${address}?tab=stats&onTeam=${team.id}`, 'coach')
      await on.sees('Loading…')
    }),
    // The filter offers only what has games: an address can name another.
    answered(
      'a filter leaves no game',
      'player-stats',
      'No games under this filter.',
      async on => {
        await on.hold('player-stats')
        await on.open(
          `${address}?tab=stats&division=${noGames}&onTeam=${team.id}`,
          'coach'
        )
        await on.sees('Loading…')
      }
    ),
    pressed('and is cleared', 'Show every game', 'Total'),
    answered('the player cannot be read', 'player', FAILED, async on => {
      await on.hold('player', 'fail')
      await on.open(inTeam, 'coach')
    }),
    // Somebody who may ask to be their guardian.
    inSheet({
      label: 'a request to be a guardian is refused',
      before: async on => {
        await on.release('player')
        await on.refuse('relationship-request')
        await on.open(address, 'teammate')
        await on.tap('Request to be a guardian')
        await on.sees('Send request')
      },
      act: async on => {
        await on.tap('Send request')
        await on.sees(FAILED)
      }
    }),
    inSheet({
      label: 'and sent again, with its answer held',
      before: async on => {
        await on.hold('relationship-request')
        await on.tap('Request to be a guardian')
        await on.sees('Send request')
      },
      act: async on => {
        await on.tap('Send request')
        await on.waits('relationship-request')
        await on.gone(FAILED)
      }
    }),
    answered('and is sent', 'relationship-request', 'Guardian request sent'),
    // Settings, whose late parts come under the form.
    {
      ...answered(
        'the roles come under the form',
        'person-page',
        'Songkeeper',
        async on => {
          await on.hold('person-page')
          await on.open(settings, 'manager')
          await on.sees('Jersey number')
        }
      ),
      filmed: `Remove from ${team.name}`
    },
    answered(
      'the guardian invitation comes with the player',
      'player',
      'Invite a guardian',
      async on => {
        await on.hold('player')
        await on.open(settings, 'relative')
        await on.sees('Jersey number')
      }
    ),
    {
      label: 'the birth month comes',
      before: async on => {
        await on.open(inTeam, 'relative')
        await on.sees(player.name)
        await on.hold('player')
        await on.tap('Player settings')
        await on.sees('Jersey number')
        await on.waits('player')
      },
      act: async on => {
        await on.release('player')
        await on.sees('Save birth month')
      }
    },
    pressed('an earlier year is chosen', 'One year earlier', 'Birth month'),
    {
      ...pressed(
        'the month is saved',
        'Save birth month',
        'Birth month saved.',
        async on => {
          await on.near('Month March')
          await on.tap('Month March')
        }
      ),
      cuts: OWN_LINES
    },
    {
      ...pressed('the settings are refused', 'Save', FAILED, async on => {
        await on.near('Throws Left')
        await on.tap('Throws Left')
        await on.near('Player position C')
        await on.tap('Player position C')
        await on.refuse('player-save')
      }),
      cuts: OWN_LINES
    },
    {
      ...pressed('and saved', 'Save', 'Saved.', async on => {
        await on.release('player-save')
      }),
      cuts: OWN_LINES
    },
    // Their guardians, whom the team's coach manages.
    inSheet({
      label: 'an adult cannot be added',
      before: async on => {
        await on.open(settings, 'coach')
        await on.near('Change guardians and family')
        await on.tap('Change guardians and family')
        await on.sees(relative.name)
        await on.tap('Adult family member')
        await on.fill('E-mail address or name', teammate.name)
        await on.sees('Family')
        await on.refuse('player-guardians')
      },
      act: async on => {
        await on.tap(`Add ${teammate.name}`)
        await on.sees(FAILED)
      }
    }),
    inSheet({
      label: 'and is added',
      cuts: OWN_LINES,
      before: async on => {
        await on.release('player-guardians')
      },
      act: async on => {
        await on.tap(`Add ${teammate.name}`)
        await on.sees('is linked.')
      },
      // The field empties, and its own Clear goes with the text.
      ignore: ['Clear E-mail address or name', 'close']
    }),
    inSheet({
      label: 'one is to be removed, and what the sheet said goes',
      before: async on => {
        await on.hold('player-guardians')
      },
      act: async on => {
        await on.tap(`Remove ${relative.name}`)
        await on.waits('player-guardians')
      }
    }),
    inSheet({
      label: 'and is removed',
      cuts: OWN_LINES,
      act: async on => {
        await on.release('player-guardians')
        await on.gone(relative.name)
      }
    }),
    // Walk-up, the songkeeper's.
    answered('Walk-up joins the pills', 'roles', 'Walk-up', async on => {
      await on.hold('roles')
      await on.open(inTeam, 'coach')
      await on.sees(player.name)
    }),
    {
      label: 'Walk-up opens',
      cuts: 'TabPages',
      act: async on => {
        await on.tap('Walk-up', 'tab')
        await on.sees('No walk-up song yet')
      }
    }
  ])
}

export const personPage: HeroChanges = ({ team, people }) => {
  const { coach, teammate } = people
  const pageOf = (userId: string): string =>
    `/teams/${team.id}/people/${userId}`
  const head = 'Manager/Head Coach'
  return named('Person page', [
    {
      ...answered('the person comes', 'person-page', 'Songkeeper', async on => {
        await on.hold('person-page')
        await on.open(pageOf(teammate.userId), 'coach')
        await on.sees('Loading…')
      }),
      // The app's header takes a screen's title in one frame, on any screen.
      ignore: [teammate.name]
    },
    {
      label: 'a role is refused',
      before: async on => {
        await on.refuse('role-give')
      },
      act: async on => {
        await on.tap('Songkeeper', 'switch')
        await on.sees(FAILED)
      }
    },
    {
      label: 'and given',
      before: async on => {
        await on.release('role-give')
        // The refusal's line has moved it down.
        await on.near('Songkeeper', 'switch')
      },
      act: async on => {
        await on.tap('Songkeeper', 'switch')
        await on.gone(FAILED)
      }
    },
    {
      label: 'they step down from it',
      known: true,
      before: async on => {
        await on.open(pageOf(teammate.userId), 'teammate')
        await on.near('Step down as Songkeeper')
        await on.tap('Step down as Songkeeper')
        await on.sees('has to give this back.')
      },
      act: async on => {
        await on.tap('Step Down')
        await on.gone('has to give this back.')
      }
    },
    {
      label: 'they become head coach in place of another',
      known: true,
      before: async on => {
        // A coach cannot replace one who administers the team.
        await on.open(pageOf(teammate.userId), 'manager')
        await on.near(head, 'switch')
        await on.tap(head, 'switch')
        await on.sees('will replace')
      },
      act: async on => {
        await on.tap('Confirm replacement')
        await on.gone('will replace')
      }
    },
    {
      label: 'a coach gives up their own role, and every switch goes',
      known: true,
      before: async on => {
        await on.open(pageOf(coach.userId), 'coach')
        await on.near('Coach', 'switch')
        await on.tap('Coach', 'switch')
        await on.sees('Remove Coach from')
      },
      act: async on => {
        await on.tap('Confirm removal')
        await on.gone('Remove Coach from')
      },
      // The account button and the sidebar take their dot in one frame.
      ignore: [/otifications( waiting)?$/]
    }
  ])
}

export const HERO_PAGES: Record<string, HeroChanges> = {
  team: teamPage,
  player: playerPage,
  person: personPage
}
