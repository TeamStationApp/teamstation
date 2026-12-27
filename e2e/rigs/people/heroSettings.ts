import {
  answered,
  FAILED,
  type HeroChange,
  type HeroChanges,
  type HeroStage,
  inSheet,
  named,
  pressed
} from './heroMotion'
import { TAB_BAR } from './slugMotion'

/** What the settings, Account and User management change once on show. */

/** Longer than a hero card's line, on a phone and on a desktop. */
const LONG =
  'Demo Thunderbird Hawks of the Valley and the Meadows beyond the Old River Mill'
/** As long, with the manager's own initials, which the app's header draws. */
const LONG_PERSON =
  'Babe Thunderbird Hawk of the Valley and the Meadows beyond the Old River'
/** What the team is called before its settings rename it, and after. */
const TEAM = 'Hawks'
/** The reader's own picture in the app's header, which says who they are. */
const HEADER = [/^Account, /]
const settingsOf = (kind: string, id: string): string =>
  `/groups/${kind}/${id}/settings`

/**
 * The box around a picker's dialog, which draws nothing: the dialog in it
 * scales open and shut by itself.
 */
const DIALOG = ['[dialog]']

/** A name saved: refused, then one that takes another line, then `short`. */
const names = (
  field: string,
  kind: string,
  short: string,
  saved: string,
  long = LONG,
  // The sidebar takes the reader's own name in one frame.
  sidebar: string[] = []
): HeroChange[] => [
  pressed('a name is refused', 'Save name', FAILED, async on => {
    await on.near(field)
    await on.fill(field, long)
    await on.refuse(kind)
  }),
  {
    label: 'the refusal goes, with the next save held',
    before: async on => {
      await on.hold(kind)
    },
    act: async on => {
      await on.tap('Save name')
      await on.waits(kind)
    }
  },
  {
    ...answered('and a long name is saved', kind, saved),
    ignore: HEADER,
    ignoreWide: sidebar
  },
  {
    label: 'and a short one',
    before: async on => {
      await on.gone(saved)
      await on.near(field)
      await on.fill(field, short)
    },
    act: async on => {
      await on.tap('Save name')
      await on.sees(saved)
    },
    ignore: HEADER,
    ignoreWide: sidebar
  }
]

/** The picture changed for the initials: refused, then saved. */
const picture = (kind: string, change: string): HeroChange[] => [
  inSheet({
    label: 'a picture is refused',
    before: async on => {
      await on.near(change)
      await on.tap(change)
      await on.tap('Use initials')
      await on.sees('Initials selected.')
      await on.refuse(kind)
    },
    act: async on => {
      await on.tap('Save photo')
      await on.sees(FAILED)
    }
  }),
  inSheet({
    label: 'and saved',
    before: async on => {
      await on.release(kind)
    },
    act: async on => {
      await on.tap('Save photo')
      await on.gone('Save photo')
    },
    // The button's spoken name; the picture in it cross-fades.
    ignore: ['Change picture', 'Add picture']
  })
]

/**
 * Something given up in a sheet: refused in it, then done. `leaves` is what
 * goes with its row: the last card of a page scrolled to its end, which fades
 * while the page, now shorter, scrolls back under it.
 */
const givenUp = (
  what: string,
  row: string,
  confirm: string,
  kind: string,
  leaves: Array<string | RegExp> = []
): HeroChange[] => [
  inSheet({
    label: `${what} is refused`,
    before: async on => {
      await on.near(row)
      await on.tap(row)
      await on.sees('Cancel')
      await on.refuse(kind)
    },
    act: async on => {
      await on.tap(confirm)
      await on.sees(FAILED)
    }
  }),
  inSheet({
    label: 'and done',
    before: async on => {
      await on.release(kind)
    },
    act: async on => {
      await on.tap(confirm)
      await on.gone(FAILED)
    },
    ignore: [...TAB_BAR, ...leaves]
  })
]

/**
 * The place, chosen on a screen of its own: back from it the settings read
 * themselves again, and that answer is watched.
 */
const place = (was: string): HeroChange => ({
  ...answered(
    'the location is saved',
    'group-read',
    'Willow Woods',
    async on => {
      await on.near(was)
      await on.tap(was)
      await on.fill('City', 'Willow Woods')
      await on.tap('Choose Willow Woods, Demo Region, US')
      await on.sees('Save to use')
      await on.hold('group-read')
      await on.tap('Save')
      await on.gone('Save to use')
    }
  ),
  repeats: true
})

/** How the players' names show, chosen on a wheel in a dialog. */
const privacy = (was: string): HeroChange => ({
  label: 'the name privacy is saved',
  before: async on => {
    await on.near(was)
    await on.tap(was)
    await on.tap('Show players as First name, last initial')
  },
  act: async on => {
    await on.tap('Use')
    await on.gone('Default')
  },
  ignore: DIALOG
})

export const teamSettings: HeroChanges = ({
  team,
  division,
  league,
  people,
  invited,
  privacyRow
}) => {
  const { teammate } = people
  const address = settingsOf('team', team.id)
  return named('Team settings', [
    answered('the cards come', 'group-read', 'Team Details', async on => {
      await on.hold('group-read')
      await on.open(address, 'manager')
      await on.sees('Loading…')
    }),
    {
      ...answered(
        'the game proposals come',
        'game-requests',
        'Game proposals',
        async on => {
          await on.hold('game-requests')
          await on.open(address, 'manager')
          await on.sees(invited)
        }
      ),
      filmed: 'Create Player'
    },
    {
      ...answered(
        'the people come above them',
        'group-people',
        invited,
        async on => {
          await on.hold('group-people')
          await on.open(address, 'manager')
          await on.sees('Game proposals')
        }
      ),
      filmed: 'Create Player'
    },
    answered(
      'the people cannot be read',
      'group-people',
      'Retry people',
      async on => {
        await on.hold('group-people', 'fail')
        await on.open(address, 'manager')
        await on.sees('Team Details')
      }
    ),
    pressed('and are read again', 'Retry people', invited, async on => {
      await on.release('group-people')
    }),
    pressed(
      'the invitation is sent again',
      `Resend invitation to ${invited}`,
      'Sent again'
    ),
    inSheet({
      label: 'and withdrawn',
      before: async on => {
        await on.tap(`Withdraw invitation to ${invited}`)
        await on.sees('Cancel')
      },
      act: async on => {
        await on.tap('Confirm withdrawal')
        await on.gone('Invitations waiting')
      }
    }),
    ...givenUp(
      'a player’s removal',
      `Remove ${teammate.name}`,
      `Remove ${teammate.name}`,
      'person-remove'
    ),
    ...givenUp(
      'a division’s leaving',
      `Leave division ${division.name}`,
      `Leave ${division.name}`,
      'participation-end',
      [
        /^division-participations/,
        'DIVISION PARTICIPATIONS',
        /^Ending participation leaves/,
        'relationship-action-row',
        'emblem',
        'SW',
        division.name,
        /^Spring 2027/,
        /^Leave/
      ]
    ),
    ...givenUp(
      'the parent league’s leaving',
      `Leave ${league.name}`,
      `Leave ${league.name}`,
      'parent-leave'
    ),
    place(team.place),
    privacy(privacyRow),
    ...names('Name', 'group-save', 'Demo Hawks', 'Name saved'),
    ...picture('group-save', 'Change picture'),
    answered(
      'the page is read again',
      'group-read',
      'Team Details',
      async on => {
        await on.hold('group-read')
        await on.open(address, 'manager')
        await on.sees('Loading…')
      }
    )
  ])
}

export const leagueSettings: HeroChanges = ({ league }) => {
  const switchName = 'SafeSport Local Affiliated Organization'
  const refused = 'That didn’t save.'
  const umpires = 'Enable umpire management'
  const cutoff = 'League age cutoff'
  return named('League settings', [
    {
      ...answered(
        'SafeSport and the people come',
        'group-people',
        switchName,
        async on => {
          await on.hold('group-people')
          await on.open(settingsOf('league', league.id), 'manager')
          await on.sees('League Details')
        }
      ),
      filmed: 'Create Invite Link'
    },
    {
      label: 'SafeSport is refused',
      before: async on => {
        await on.refuse('safesport-save')
        await on.near(switchName)
        await on.tap(switchName)
        await on.sees('Turn On SafeSport?')
      },
      act: async on => {
        await on.tap('Turn On')
        await on.sees(refused)
      },
      known: true
    },
    {
      label: 'and turned on',
      before: async on => {
        await on.release('safesport-save')
        await on.near(switchName)
        await on.tap(switchName)
        await on.sees('Turn On SafeSport?')
      },
      act: async on => {
        await on.tap('Turn On')
        await on.gone(refused)
      },
      known: true
    },
    pressed('umpire management is refused', umpires, FAILED, async on => {
      await on.refuse('umpire-save')
    }),
    pressed('and turned on', umpires, 'Manage Umpire Types', async on => {
      await on.release('umpire-save')
    }),
    {
      label: 'the cutoff’s calendar opens',
      before: async on => {
        await on.near(cutoff)
        await on.tap(cutoff)
        await on.sees('Choose date')
      },
      act: async on => {
        await on.tap('Choose date')
        await on.sees('Use date')
      }
    },
    pressed('and shows the next month', 'Next month', 'September'),
    {
      label: 'a day of it is chosen',
      act: async on => {
        await on.tap(`Choose ${new Date().getUTCFullYear()}-09-15`)
        await on.tap('Use date')
        await on.gone('Use date')
      }
    },
    inSheet({
      label: 'and saved',
      act: async on => {
        await on.tap('Save')
        await on.gone('This date sets league age')
      }
    }),
    place(league.place)
  ])
}

export const divisionSettings: HeroChanges = ({
  division,
  opponent,
  privacyRow
}) => {
  const frame = async (on: HeroStage): Promise<void> => {
    await on.near(division.place)
    await on.tap(division.place)
    await on.sees('Use this range')
  }
  const chosen = async (on: HeroStage): Promise<void> => {
    await on.tap('Use this range')
    await on.gone('Use this range')
  }
  return named('Division settings', [
    // Its opening is filmed and not judged: Reanimated puts the dialog at the
    // start of its scale later in the frame that draws it, once the checker
    // has read it whole.
    {
      label: 'the time frame is left',
      before: async on => {
        await on.open(settingsOf('division', division.id), 'manager')
        await on.sees('Division Details')
        await frame(on)
        // Below the fold of the dialog, which scrolls.
        await on.near('Cancel')
      },
      act: async on => {
        await on.tap('Cancel')
        await on.gone('Use this range')
      },
      ignore: DIALOG
    },
    // March and April take five rows of days, May six and June five.
    pressed('April shows', 'Next month', 'April 2027', frame),
    pressed('May shows, a row taller', 'Next month', 'May 2027'),
    pressed('June shows, a row shorter', 'Next month', 'June 2027'),
    pressed('and May again', 'Previous month', 'May 2027'),
    pressed('a season is chosen', 'Summer 2027', 'June 2027'),
    pressed('then another', 'Fall 2027', 'September 2027'),
    pressed('the year’s wheel comes', 'Year 2027', 'Done'),
    {
      label: 'and goes',
      act: async on => {
        await on.tap('Cancel')
        await on.gone('Done')
      }
    },
    {
      label: 'another year is used',
      before: async on => {
        await on.tap('Year 2027')
        await on.tap('Year 2028')
      },
      act: async on => {
        await on.tap('Done')
        await on.sees('2028')
      }
    },
    {
      label: 'a first and a last day are chosen',
      act: async on => {
        await on.tap('2028-09-04')
        await on.tap('2028-09-20')
        await on.sees('Sep 20')
      }
    },
    {
      label: 'the range is refused',
      before: async on => {
        await on.refuse('group-save')
      },
      act: async on => {
        await on.tap('Use this range')
        await on.sees(FAILED)
      },
      ignore: DIALOG
    },
    {
      label: 'and one is saved',
      before: async on => {
        await on.release('group-save')
        await frame(on)
        await on.tap('Fall 2027')
      },
      act: async on => {
        await chosen(on)
        await on.gone(FAILED)
      },
      // The row's spoken name too; the dates in it cross-fade.
      ignore: [...DIALOG, /^Time frame: /]
    },
    // Unseen as its words change, the row is a line shorter at once, and so
    // its chevron higher; the page, scrolled to its end, then moves down.
    { ...privacy(privacyRow), ignore: [...DIALOG, 'chevron_right'] },
    ...givenUp(
      'a competing team’s leaving',
      `End participation for ${opponent.name}`,
      'Confirm end participation',
      'participation-end'
    )
  ])
}

export const account: HeroChanges = ({
  people,
  opponent,
  blocked,
  apiKey,
  newAddress: second
}) => {
  const { manager } = people
  const key = 'Demo scoreboard'
  /** What the manager's account is called from the held save on. */
  const renamed = `${manager.name} Junior`
  return named('Account', [
    answered('the settings cannot be read', 'account', 'Retry', async on => {
      await on.hold('account', 'fail')
      await on.open('/account', 'manager')
      await on.sees('Loading account settings…')
    }),
    pressed(
      'and are read again',
      'Retry',
      'Loading account settings…',
      async on => {
        await on.hold('account')
      }
    ),
    answered('and come', 'account', 'Save name'),
    ...names('Name', 'account-save', manager.name, 'Name saved', LONG_PERSON, [
      manager.name,
      LONG_PERSON
    ]),
    {
      label: 'a save is held, and its button busy',
      before: async on => {
        await on.fill('Name', renamed)
        await on.hold('account-save')
        await on.near('Save name')
      },
      act: async on => {
        await on.tap('Save name')
        await on.waits('account-save')
      }
    },
    {
      ...answered('and answered', 'account-save', 'Name saved'),
      ignore: HEADER,
      ignoreWide: [manager.name, renamed]
    },
    inSheet({
      label: 'the picture gives way to the initials',
      before: async on => {
        await on.near('Change photo')
        await on.tap('Change photo')
        await on.tap('Use initials')
        await on.sees('Initials selected.')
      },
      act: async on => {
        await on.tap('Save photo')
        await on.gone('Save photo')
      },
      // The button's spoken name, and the chooser's own preview, which goes as
      // the page's emblem is seen again.
      ignore: ['Change photo', 'Add photo', 'emblem', /^[A-Z]{2}$/]
    }),
    // The password.
    pressed(
      'the password form opens',
      'Set password',
      'Save password',
      async on => {
        // The page's last sections.
        await on.sees(apiKey)
        await on.sees(opponent.name)
      }
    ),
    {
      label: 'a password is too long',
      before: async on => {
        await on.fill('New password', 'A')
      },
      act: async on => {
        await on.fill('New password', 'Aa1!'.repeat(300))
        await on.sees('Use at most 1024')
      }
    },
    {
      label: 'and then a good one',
      act: async on => {
        await on.fill('New password', 'Demo-Pass-2027!')
        await on.gone('Use at most 1024')
      }
    },
    {
      label: 'its confirmation does not match',
      known: true,
      act: async on => {
        await on.fill('Confirm new password', 'Demo-Pass')
        await on.sees('do not match')
      }
    },
    {
      label: 'and then does',
      act: async on => {
        await on.fill('Confirm new password', 'Demo-Pass-2027!')
        await on.gone('do not match')
      }
    },
    pressed('the password is refused', 'Save password', FAILED, async on => {
      await on.refuse('account-save')
    }),
    {
      label: 'and left',
      before: async on => {
        await on.near('Cancel password change')
      },
      act: async on => {
        await on.tap('Cancel password change')
        await on.gone('Save password')
      }
    },
    {
      label: 'a password is on its way',
      before: async on => {
        await on.hold('account-save')
        await on.near('Set password')
        await on.tap('Set password')
        await on.fill('New password', 'Demo-Pass-2027!')
        await on.fill('Confirm new password', 'Demo-Pass-2027!')
        await on.near('Save password')
      },
      act: async on => {
        await on.tap('Save password')
        await on.waits('account-save')
      }
    },
    answered('and is saved', 'account-save', 'Password saved'),
    {
      label: 'the reset code takes the current password’s place',
      before: async on => {
        await on.near('Change password')
        await on.tap('Change password')
        await on.sees('Reset with an email code')
      },
      act: async on => {
        await on.tap('Reset with an email code')
        await on.sees('Enter the code sent to')
      }
    },
    {
      label: 'and the form is left',
      before: async on => {
        await on.near('Cancel password change')
      },
      act: async on => {
        await on.tap('Cancel password change')
        await on.gone('Save password')
      }
    },
    // An address.
    pressed('an address is added', 'Add email address', 'New email address'),
    pressed(
      'its code is sent',
      'Send confirmation code',
      'Confirm email',
      async on => {
        await on.fill('New email address', second)
      }
    ),
    pressed(
      'and is confirmed',
      'Confirm email',
      'Email address confirmed',
      async on => {
        await on.fill('Confirmation code', await on.codeFor(second))
      }
    ),
    pressed(
      'and is made primary',
      `Make ${second} primary`,
      `${second} · Primary`
    ),
    // The late parts of the page.
    {
      label: 'the affiliations come',
      before: async on => {
        await on.hold('affiliations')
        await on.open('/account', 'manager')
        await on.sees('Save name')
      },
      act: async on => {
        await on.release('affiliations')
        await on.sees(opponent.name)
      }
    },
    {
      ...answered('the API keys come', 'api-keys', apiKey, async on => {
        await on.hold('api-keys')
        await on.open('/account', 'manager')
        await on.sees(opponent.name)
      }),
      filmed: 'Notify for league management'
    },
    inSheet({
      label: 'one is unfollowed',
      before: async on => {
        // To its page and back, to the row that was pressed.
        await on.near(`Open ${opponent.name}`)
        await on.tap(`Open ${opponent.name}`)
        await on.gone('Save name')
        await on.tap('Back')
        await on.sees('Save name')
        await on.near(`Following ${opponent.name}`)
        await on.tap(`Following ${opponent.name}`)
        await on.sees('leaves your Home')
      },
      act: async on => {
        await on.tap('Stop Following')
        await on.gone(opponent.name)
      }
    }),
    // On a screen of its own: back from it, Account reads the keys again.
    answered('a key is made', 'api-keys', key, async on => {
      await on.near('Create API key', 'button')
      await on.tap('Create API key', 'button')
      await on.sees('Account settings')
      await on.fill('Name', key)
      await on.tap('Account settings read')
      await on.near('Create API key', 'button')
      await on.hold('api-keys')
      await on.tap('Create API key', 'button')
      await on.sees('Save name')
    }),
    pressed('its secret is copied', `Copy ${key}`, 'Copied the secret'),
    ...givenUp('its deletion', `Delete ${key}`, 'Delete', 'api-key-delete'),
    // Notifications, which the browser has yet to be asked about.
    {
      label: 'notifications are allowed',
      ignore: TAB_BAR,
      before: async on => {
        // A switch turned on, and the app opened anew in such a browser.
        const messages = 'Notify for direct messages and mentions'
        await on.open('/account', 'manager')
        await on.asksForNotifications()
        // What is above it has come, so it stays where it is brought.
        await on.sees(apiKey)
        await on.sees(TEAM)
        await on.near(messages, 'switch')
        await on.tap(messages, 'switch')
        await on.open('/', 'manager')
        await on.asksForNotifications()
        await on.tap(`Account, ${renamed}`)
        await on.tap('Account')
        await on.sees(apiKey)
        await on.sees(TEAM)
        await on.near('Allow notifications on this device')
      },
      act: async on => {
        await on.tap('Allow notifications on this device')
        await on.gone('Allow notifications on this device')
      }
    },
    inSheet({
      label: 'the deletion of the account is refused',
      before: async on => {
        await on.refuse('account-delete')
        await on.near('Delete account')
        await on.tap('Delete account')
        await on.sees('Slide to delete')
      },
      act: async on => {
        await on.slide('Slide to delete')
        await on.sees(FAILED)
      }
    }),
    inSheet({
      label: 'and left',
      act: async on => {
        await on.tap('Cancel')
        await on.gone('Slide to delete')
      }
    }),
    // Blocked people.
    inSheet({
      label: 'the blocked people cannot be read',
      before: async on => {
        await on.near(
          'Blocked people, Manage the people you have blocked in chat.'
        )
        await on.hold('chat-blocks', 'fail')
        await on.tap(
          'Blocked people, Manage the people you have blocked in chat.'
        )
        await on.waits('chat-blocks')
      },
      act: async on => {
        await on.release('chat-blocks')
        await on.sees('Try again')
      }
    }),
    inSheet(
      pressed('and are read again', 'Try again', blocked, async on => {
        await on.release('chat-blocks')
      })
    ),
    inSheet({
      label: 'an unblocking is refused',
      before: async on => {
        await on.tap(`Unblock ${blocked}`)
        await on.sees(`Unblock ${blocked}?`)
        await on.refuse('chat-unblock')
      },
      act: async on => {
        await on.tap('Unblock')
        await on.sees('That did not save.')
      }
    }),
    inSheet({
      label: 'and done',
      before: async on => {
        await on.release('chat-unblock')
      },
      act: async on => {
        await on.tap('Unblock')
        await on.sees('You have not blocked anyone.')
      }
    })
  ])
}

const BAND = [
  'pill-band-backdrop',
  'pill-band-edge',
  'app-header-line',
  'app-header-sidebar-glass'
]

export const userManagement: HeroChanges = ({ people }) => {
  const { teammate } = people
  const tab = (name: string): string => `/node/users?tab=${name}`
  const activity = (name: string, kind: string): HeroChange[] => [
    {
      ...answered(`the ${name} cannot be read`, kind, 'Retry', async on => {
        await on.hold(kind, 'fail')
        await on.open(tab(name), 'manager')
      }),
      // The band behind the pinned pills goes as the page is first measured.
      ignore: BAND
    },
    // The list goes on saying what failed until Retry's own read answers.
    answered('and come', kind, 'Last active', async on => {
      await on.hold(kind)
      await on.tap('Retry')
    })
  ]
  return named('User management', [
    {
      label: 'the search fails',
      before: async on => {
        await on.open(tab('users'), 'manager')
        await on.sees('Type a name')
        await on.fill('Find a person', 'Nobody of this name')
        await on.sees('No people match')
        await on.refuse('user-directory')
      },
      act: async on => {
        await on.fill('Find a person', teammate.name.split(' ')[1])
        await on.sees(FAILED)
      }
    },
    // The one found has a long line of teams.
    {
      ...pressed('and is made again', 'Retry', teammate.name, async on => {
        await on.release('user-directory')
      }),
      drifts: true
    },
    {
      label: 'a person is chosen, with their read held',
      drifts: true,
      before: async on => {
        await on.hold('user-administration', 'fail')
      },
      act: async on => {
        await on.tap(teammate.name)
        await on.sees('Loading…')
      }
    },
    answered('their read fails', 'user-administration', 'Retry'),
    pressed('and is made again', 'Retry', 'Email addresses', async on => {
      await on.release('user-administration')
    }),
    {
      label: 'the search comes back after their account’s page',
      before: async on => {
        await on.tap(`Edit ${teammate.name}’s account`)
        await on.sees('Name')
        await on.hold('user-administration')
        await on.tap('Back')
        await on.waits('user-administration')
      },
      act: async on => {
        await on.release('user-administration')
        await on.sees('Email addresses')
      }
    },
    ...activity('logins', 'node-logins'),
    ...activity('sessions', 'node-sessions')
  ])
}

export const HERO_SETTINGS: Record<string, HeroChanges> = {
  'team-settings': teamSettings,
  'league-settings': leagueSettings,
  'division-settings': divisionSettings,
  account,
  users: userManagement
}
