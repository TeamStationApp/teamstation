# Designing the API

The REST API under `/api/v1` is described route by route in
[`src/server/openapi.ts`](../src/server/openapi.ts), which serves it as
`/api/v1/openapi.json`. This page holds the rules every route follows, so a
new one looks like the ones already there.

The [API rate-limit report](api-rate-limits.md) lists the account and IP allowances, burst sizes, endpoint tiers and measured database costs.

## Paths name things

A path names a resource or a collection of them:

- `/teams` — every team the caller may see;
- `/teams/:teamId` — one team;
- `/teams/:teamId/games` — that team's games.

## Filters and searches are query parameters

Narrowing, searching or widening a collection is a **query parameter on the
collection that already exists**, never a new path:

- `GET /events?externalId=…` finds games by another system's id
  ([`src/server/routes/eventList.ts`](../src/server/routes/eventList.ts));
- `GET /users?externalId=…` finds people the same way
  ([`src/server/routes/users.ts`](../src/server/routes/users.ts));
- `GET /teams?externalId=…` finds teams the same way
  ([`src/server/routes/teams.ts`](../src/server/routes/teams.ts));

- `GET /divisions?view=public&league=…` lists every division of a league, in a
  season or in none, one bounded read
  ([`src/server/routes/groups.ts`](../src/server/routes/groups.ts)).

- `GET /users?forSeason=…` lists the people a league's administrator may add to a
  season, by name ([`src/server/users/seasonCandidates.ts`](../src/server/users/seasonCandidates.ts)).

So does asking for less of one thing: `GET /divisions/:id?view=brief` answers
`{ group, parents, canSeePeople }`, each as the whole answer has it, in a
number of queries that does not grow with the division's teams or games. A
member's Division page, which reads its teams and games elsewhere, asks it each
time it is shown. A phone keeps one copy of a division for offline, the whole
answer: a brief one is written into it, and the whole one is read behind that
page only while the phone has none. It is the same route, so it has the same
readers and spends from the same allowance. `GET /leagues/:id?view=brief`
answers the same three of a league, with no `parents`: the Auto-Scheduler, its
Field Manager and Rank fields name and picture a league with it, where the whole
answer reads each of the league's divisions and teams, of every year, and every
game of them. A phone keeps no copy of a league's brief answer.
`GET /teams/:id?view=brief` answers the same three of a team, and its
`participatingDivisions`: Practice Scoring's team search names and pictures the
picked team with it, where the whole answer reads its staff and every game it
has played. Offline, a phone answers it from the team's whole answer when it
keeps that one alone.

So the teams a division holds are `GET /teams?division=…`, not
`/divisions/:divisionId/opponents`, and a search is `GET /teams?…`, not
`/teams/search`.

The same holds for people: the players a roster manager may add to a team are
`GET /users?forTeam=…` (with `forGame`, `q` and `limit`), not
`/teams/:teamId/candidates`. They are every live player, and every full
account (switched on, with an email) though it plays for no team. That search
reaches people the asker has no tie to, so it answers only what the result
card draws (a short name, a picture,
hands and the teams they play for this season), lists strangers only once
three letters of a name are typed, and answers once: a bare array of at most
100 rows, with no cursor and no further pages (see **Lists with no pages**
below). A search keeps only somebody every typed word finds, so each row found
by typing lists, as `matched`, every typed word, folded: what the phone keeps to
find them again offline.

- **Repeat a parameter for several values:** `?division=a&division=b`.
- **Leaving a parameter out keeps the collection's existing answer.** Adding
  a parameter never changes what a caller that does not send it gets. A new
  field in each item is allowed; a changed or missing one is not. The umpire
  schedule's default order is the one deliberate exception (see **Umpire
  schedule sort**).
- **Declare every parameter, with its default, in the route's OpenAPI
  entry.** A parameter that needs another, or a value it does not take,
  answers 400 with a message that says which.

## Paging

A long list answers a page at a time when the caller asks with `paged=1`.
Leaving `paged` out keeps the bare array, in the order it always had, so the
Director and scoreboard clients decode what they did (the umpire schedule's
order is the exception **Umpire schedule sort** gives).

`GET /events`, `GET /teams/:teamId/games` and
`GET /leagues/:leagueId/umpire-schedule` take these, and all share one shape,
`Page<T>` in [`src/common/api.ts`](../src/common/api.ts):

```ts
interface Page<T> {
  items: T[]
  nextCursor: string | null // null at the end
  prevCursor: string | null // on any page with rows before it
  anchorId: string | null // the row `around` opened on
  counts: ListCounts | null // first page only
}
```

- **`limit`** is the page size, 50 by default and at most 100, or 500 on the
  umpire schedule, whose every page computes the whole schedule.
- **`cursor`** is a `nextCursor` or `prevCursor`, opaque, sent back with the
  filters of the query that gave it. It carries its list's order, so `order`
  may be left out, and an `order` that disagrees is a 400. A malformed cursor,
  or one without `paged`, is a 400. Requests with a cursor walk rows that tie on
  their start time without losing or repeating one.
- **`around=next`** opens a first page on the list's next game, in `asc` order,
  with `limit / 2` rows before it and `limit` from it, and names that row in
  `anchorId`. It does not take `cursor` or `order=desc`. The rule is
  `nextGameIndex` in [`src/common/nextGame.ts`](../src/common/nextGame.ts), the
  one the app uses, and it runs over the merged list because a team's next item
  can be a practice.
- **`hasVideo=1`** keeps only games with a video that is not hidden.
- **`counts`** are `{ total, upcoming, withVideo, videos, newestDivisionId }`,
  counted for the list's whole filter ignoring `when`, so a hero or a note is
  right with one page loaded. They come on a first page only.
- **`GET /seasons/:seasonId/players`** and **`GET /users?forSeason=…`** are lists of
  people by name ([`src/server/users/namePages.ts`](../src/server/users/namePages.ts)).
  They page always, without `paged`, forward only. The first answers a `Page<T>`
  with `total`, everybody in the season, on the first page when nothing is typed;
  the second answers `{ items, nextCursor }` and takes the cursor as `after`. A
  search may answer an empty page with a `nextCursor`, and goes on from it.
- **`scoreboard=open`** does not take `paged`, since that filter runs per row
  after the query.

A first page costs the server what the whole list costs, because `counts` and
`around` need the merged list. A later page costs only its own rows.

**Public lists.** `GET /teams/:teamId/games?public=1&paged=1` and
`GET /divisions/:divisionId/games?public=1&paged=1` answer `Page<PublicGame>` to
anybody, signed in or not, with `when`, `order`, `hasVideo`, `cursor` and
`limit`. Only `public=1` admits a guest, and it does not take `around`.

**The umpire schedule** adds `positions` to its pages: the position columns of
the whole filtered list, each with its `optionalHeader` text, so a table's
columns do not depend on which rows are loaded.

**Node activity.** `GET /node/logins` and `GET /node/sessions`, for node
administrators, always answer a `Page<ActivityRow>`, newest first, with
`limit` (1 to 100, 50 by default) and `cursor`. They take no `paged` and
nothing else. A cursor holds the last row's time to the microsecond and its
id, so a page never repeats or skips a row that ties within a millisecond,
and rows that arrive meanwhile sort above every cursor. `prevCursor`,
`anchorId` and `counts` are always null. The sessions' first page adds
`recordedSince`.

**Lists with their own cursor.** `GET /players/:userId/highlights` pages with
`before`, passing back a `nextBefore` of `<iso>|<id>`. It reads on until a page
is full or it has scanned 500 plays, so a short page with `nextBefore` set can
happen, and only a null `nextBefore` ends the list. A bare date-time `before`
still reads, and anything else is a 400. `GET /me/notifications` keeps the
cursor it had. `GET /videos/:videoId/highlights` answers whole, because one
game bounds it and marking dropped plays needs every play of the game.

**Lists with no pages.** `GET /users?forTeam=` answers one bare array per
search, of at most 100 rows, and takes neither `paged` nor `cursor`. `limit`
(1 to 100) is read only beside `capped=1`, which the current client sends
because it says when an answer is full. Without the marker the answer is the
whole 100 whatever `limit` says: installed builds send `limit=30`, draw no
such notice, and page on with `after`, so a shorter answer would cut their
list without a word. `capped` other than `1` is a 400. It reads matches until 100 rows the asker is
shown are kept, the matches run out, or it has read a fixed bound of them, so
a search whose matches are nearly all hidden answers what it kept by then;
typing more narrows it. A row's `cursor` is always empty, kept because
installed builds need the field, and a request with `after` (such a build
scrolling on) answers `[]`, so it stops there.

**Phones.** A first page is stored for offline. A request with a `cursor` is
never stored, so it reaches only the network.

## When a new path is right

Only for a new resource, or for an action that is not a read or a write of an
existing one. `POST /teams/:teamId/games` takes a whole schedule and answers
each row, which no write to one game does.

## Personal umpire presence

Schedule rows and public group games include `isUmpire` for the authenticated
viewer's own current assignment, including merged account identities. Guests,
other people's assignments, cancelled/withdrawn games and disabled league
umpire management return false. This metadata never expands game visibility.
Older responses may omit the flag; clients treat omission as false. Game detail
umpire positions include an optional nullable `person.avatarUrl` alongside the
canonical `userId` and abbreviated `name`.
The umpire block also carries `leagueId`, sent only to a reader accepted into
that league, and each `person` carries `openable`: whether the reader may open
that umpire's league profile (absent means they may not).

## Game LIVE state

Game detail, schedule rows and public group games return `isGameLive`, computed
on the server by `gameIsLive`. It requires a surviving pitch or ball-in-play
event, a game that is neither final nor cancelled, and server time within the
inclusive window from one hour before start through one hour after end. A
missing end uses the existing three-hour duration. Non-game events and new
pending proposals return false.

Game status uses the same activity check: roster changes, substitutions,
initialized at-bats, runner placement and game-flow overrides cannot start a
game. A pitch or ball-in-play action (or a corresponding Gumbo play event)
must remain in a stored play or the current play. Undoing the last one returns
an unfinished game to `scheduled`. A score put right (`score_correction`) counts
too, for the status and for `isGameLive`, so a reopened game that carries its
score is under way before anything more is scored. Final and cancelled games
retain their existing finalization rules.

Clients display this flag directly and refresh it through their normal visible
screen refresh. They must not derive it from `status`, scoring fields or the
device clock. Missing flags from older servers are treated as false. The existing
`isLive` field describes a video stream, not game scoring.

## Reopening a finished game

`POST /games/{gameId}/reopen` puts a final game back into scoring, for an
account that may score either team. `GET /games/{gameId}/scheduling` offers it to
that account as `reopen: { effect, atBats, innings }`, and only for a final game
that was not withdrawn and holds no forfeit: the call answers 409 to a forfeited
game, which can be reopened once its forfeit is undone. `atBats` and `innings`
count turns at bat alone, not an import's lineup changes or corrected scores.
`effect` says what the call does:

- `undo`: TeamStation scored the game. End Game is taken off its plays.
- `scoreOnly`: the game holds a score and no play. The score carries into
  scoring as one `score_correction` for each half-inning of its line score.
- `deletePlays`: every play came from an outside scorer. The plays and tags are
  archived and deleted, and the score carries as above.

The body names that `effect` with the `playsDigest` and `generation` of the same
answer's `plays`. A game that no longer matches is refused with 409. The answer
is `{ status, generation, reopened }`; `reopened` is false for a game that was
not final, which the call leaves as it was. Carrying a score raises the
generation, so a post made on the old plays is refused. The game leaves the
standings until it is final again. Send an `Idempotency-Key` to retry safely.

## Scoring a game a play at a time

`GET /games/:gameId/events` answers every stored play, which in a long game is
most of a megabyte. `?play=last` answers what the next live post follows on
from and no more: `scoringMutation` (the post's `scoringBase`), `generation`,
`lineupsDigest` (its `lineupsBase`), `currentPlay`, and in `plays` the last
finished play alone. `?play=12` gives the play with that `atBatIndex` in its
place, and no play when the game has none there. The digests of the whole game,
`scoringAuthorship` and `swap` are left out, and `lineupsDigest` is null for a
game whose plays no live post wrote. Any other value is a 400.

`POST /games/:gameId/events?answer=edits` answers a live post with what it
wrote, in place of every play.

## Game Rules

A game is scored under a rule set (`GameRules`): `baseball`, which has no
settings, or a softball one, `usaSoftball` or `ipride`, with six: `homeRunLimit`,
`overLimit`, `twoStrikeFoul`, `startCount`, `fielders` and `missingBatter`. Three
shapes carry them:

- **Stored** (`StoredGameRules`) is what one level sets for itself, and nothing it
  doesn't: a `set`, any of the six settings and, on a league, `betweenDivisions`.
- **Served** (`ServedGameRules`) is what a level resolves to: the `rules`, the
  `source` each came from (`league`, `division`, `team` or null) and a one-line
  `summary`.
- **For a game** (`GameRulesForGame`) is what the game folds with: the home team's
  `rules`, each team's `homeRunLimit`, what is `pending` and the `answer` given to
  it.

**Levels.** A division follows its league, and a set or a setting of its own wins.
A division in no league sets its own. A team follows its active division that
starts latest, else its league; it sets rules only while it is in neither, and a
write to any other team answers 409. With no set anywhere the rules are Baseball's.

**Between two divisions.** A softball league's `betweenDivisions` says whose
home-run limit applies when two of its divisions meet: each team its `own` (the
default), the `home` team's, the `lower`, the `higher`, or `choose`, which leaves
it to game start. Every other rule comes from the home team's division.

**Reading.**

- `GET /leagues/:id`, `/divisions/:id` and `/teams/:id` answer
  `resolvedGameRules` to everybody who may read the group. Its administrators are
  also sent `gameRules`, what the level stores, and `leagueGameRules`, what a
  division's league stores. A team in a league or a division carries neither.
- `GET /teams/:teamId/rules` answers `{ rules }` for the team's plan grid and its
  players' positions, to its members and its schedule admins.
- `GET /games/:gameId/rules` answers `{ locked, rules, summary }` to anybody who
  can see the game, and `GET /games/:gameId` carries the same `rules`. The two
  home-run limits can differ, so read them from `homeRunLimit`, not from the
  set's own.
- `GET /games/:gameId` also carries `swappedRules` for a caller who may score the
  game: its rules with home and away the other way round, for an app that swaps
  them with no connection. It is left out where neither order is a softball game.

**Writing.** A level's rules are the field `gameRules` on `PUT /groups/:kind/:id`.
It replaces all the level stores: null clears it, and leaving it out changes
nothing. `PUT /games/:gameId/rules/choices` answers what a league leaves to game
start, with `{ homeRuns }`; a scorekeeper of either team may, and an admin of
either team, or of the game's division or its league. The first answer is the
game's: a later one changes nothing and is answered with the rules the game has.
Every rules write is taken exactly: a bad value or any other field answers 400
naming it, and nothing is stored.

**The lock.** The first thing scored in a game locks its rules, and from then on
nothing a level sets reaches it. Taking the first pitch back, or a reset, releases
them. A finished game that is reopened keeps the rules it was scored under. One
whose End Game is undone with nothing scored releases them, and so does one
reopened with its score alone while the league's choice was never made: it is
asked for before the next thing scored. A post of plays folded under other rules
than the locked ones answers 409 with `details: { stale: true, reason:
'rulesChanged', rules }`: the client reads the game again and folds with
`rules`.

**Positions.** A game with ten fielders adds `SF`, the short fielder, to the nine
positions of a lineup's `defense`. Its Gumbo position code is `14`.

**Empty spots.** Where `missingBatter` is `out`, a batting order can hold spots
nobody fills, up to the number of `fielders` in the scoring app. A lineup save
writes one as `-1` in `battingOrder`, and a lineup read answers it in `batters`
with `empty: true` and no player. When it comes up it is a play of its own,
`ts_automatic_out`: an out, with no batter and no plate appearance, counted in the
batting team's `autoOuts`. Under other rules a save or a post that leaves a spot
empty is refused. A team's default lineup never holds one.

## Forfeits and official results

`POST /games/:gameId/forfeit` makes a game final with an official result:
`{ forfeitingTeamId }` for one team, `{ both: true }` for a double forfeit. The
other team wins 7–0 in softball and 9–0 in baseball; a double forfeit is 0–0 and a
loss for both teams. `DELETE` on the same path takes it back. Both answer
`{ status, officialResult }`. The game's plays and played score stay.

`GET` on the same path answers `{ teamIds, both, undo, result, score }`: the teams
the caller may forfeit now, whether they may enter a double forfeit or undo the one
held, the official result held, and what a forfeit would record. Anybody signed in
may read it; it is empty for somebody who may do nothing.

- **Who may call:** an admin of either team's division, or of its league, for either
  team or both. That is the division the game is filed in and the one each team plays
  it in; when a team may have moved to another division since the game, only the filed
  one counts. In a game with no division, a team's schedule admin, for that team
  only. A site admin may always. A game the caller can neither see nor forfeit is
  404 to `POST` and `DELETE`.
- **Which score:** `GET /games/:gameId` keeps the played runs in `homeScore` and
  `awayScore`, with `officialResult` beside them. A list of games serves the
  official score in those two fields, with `officialResult` beside it, and
  standings and records count the official one. GraphQL's games serve the official
  score however they are reached.
- `officialResult` is null for every game with none.

## Stats and Game Rules

Statistics count each game by its locked rules, and a softball game's ERA is over 7
innings. Answers add fields and change none:

- `statFlags` says which counts the rules of the games counted keep (`stealing`,
  `hitBatter`, `bunting`, `balk`, `wildPitch`, `illegalPitch`, `homeRunLimit`,
  `mba`). A client hides a column whose flag is off; its count is 0 there, not
  missing.
- Batting lines carry `hrx`, home runs over the limit, and pitching lines `ilp`,
  illegal pitches. `rates.mba` is there only where some of the games are softball.
- `byOpponentDivision` splits a batting line's softball games by the opponent's
  division, only when they span more than one. A player's stats take
  `opponentDivisionId` as a filter.
- A box score's `teamLines` is a row per side, `{ teamId, r, er, autoOuts }`: the
  runs charged to that team while it fielded and not to a pitcher, and the
  automatic outs its own empty spots took.
- `GET /teams/:teamId/stats` still answers the array installed apps read.
  `withFlags=true` answers `{ lines, statFlags }`.

## Written recaps

`GET /games/:gameId/recap` answers a finished game's written recap to anybody
who may see the game, and 403 `membersOnly` to anybody else. `status` is
`absent` (not final, a forfeit, or no play to tell of), `pending`, `failed` or `ready`;
`document` is null unless it is `ready`. `clips` maps a play's number to
`{ videoId, start, end }`, in seconds, for the plays that are on video.

A read is also what asks for a recap: one that is missing, whose names, teams,
venue or date have changed since, or that failed for a reason outside the game
at least ten minutes ago. Each of these is answered `pending`. A client doesn't
poll for the text: the game socket sends a `recap` change, with no data, when a
recap is asked for, written, fails or is dropped, and the client reads again. An
app from before recaps drops it. A change of the game's names, teams, venue,
date or videos sends none: it is seen at the next read.

Game detail returns `hasRecap`, whether there is one to open. A missing flag
from an older server is treated as false.

## Model settings

`GET /node/model-settings` answers a node administrator which Anthropic models
the node uses, and 403 to anybody else. `settings` holds what is stored, with
null for a default in use; `defaults` holds the defaults:

- `tessSlug`: the Anthropic model slug Tess, the AI chatbot, answers with.
- `tessContextTokens`: how many tokens of context she gets, a whole number from
  100,000 to 1,000,000. A conversation close to it is made shorter.
- `recapSlug`: the Anthropic model slug that writes game recaps.

`PUT` changes the settings it is sent and leaves the rest; null puts one back
to its default. Anthropic is asked about each slug that changes, and when it
does not know one, has retired it, or says it lacks something the feature
needs, the answer is 400, says which, and nothing is stored. When Anthropic
cannot be asked (no key, a refused key, or no answer), the slug is stored and
named in `unchecked`.

A change is in use from the next question to Tess and the next recap attempt,
on every server process, with no restart. A `tess.model` left in the server's
config is ignored, and the server says so once as it starts.

## Public video previews and membership requests

Game metadata and `/videos/:videoId/highlights` expose posters and signed stills
to guests and nonmembers. Hidden videos remain unavailable and playback keeps
its membership check. These previews never grant a media playback token.

Sign-in requests carry a local `next` path, including the selected game, tab
and video. Email-link verification and approved-request claims return it in
the session so opening an email link can restore the same screen after an app
restart. External destinations are discarded. Signing in alone does not grant
video access: a nonmember's next playback attempt offers a membership request.

`POST /relationship-requests` accepts `{kind: "membership", teamId,
idempotencyKey}` from a signed-in user. The server binds the request to that
user, deduplicates pending requests to the same team, and asks the team's
administrators through the approval inbox. Acceptance grants only membership,
never staff roles. Requests for missing, merged or placeholder teams fail.

`{kind: "videographer", teamId, idempotencyKey}` asks in the same way for the
Videographer role on a team. The sender must be a member of the team who cannot
film its games, and its administrators, coaches and assistants approve it.
`GET /games/:gameId/stream-access` answers `{canFilm, canRequest, requested,
teamId}`, where `teamId` is the team to ask, and `404` for a caller who cannot
see the game.

## RSVP eligibility

Event info's `replyUserIds` and attendee `canReply` are authoritative for the
Info card, schedule and RSVP modal. Self replies require an explicit membership
or team admin/coach (including assistant coach) role on a participating team.
Inherited division/league access, site administration and guardianship alone do
not qualify. Guardian-linked children must be current players on either game
team, or the one team for a practice/other event. Canonical merged identities
are deduplicated and disabled people are excluded. Saves recheck the same
policy; an old reply cannot keep a removed player eligible.

## Messaging a person

`GET /chat/dm-reach?userId=<id>` answers `{ reach }`: `direct` when the viewer
may start a DM with that person, `proxies` when that person is a player who
cannot use chat (no account, or under 13) and the viewer may message somebody
for them instead, and null otherwise. `GET /chat/dm-proxies?userId=<id>` names
those people, `{ player, kind, people, why }`: their guardians and adult family
(`guardians`), or, with none the viewer can reach, their teams' staff
(`coaches`), and `why` (`noAccount` or `tooYoung`); 404 when there is nobody.
Both apply the same DM rules as `GET /chat/dm-candidates`, and, like every chat
read, are refused to somebody with no age on file or under 13.

## Chat age confirmation

Chat is for people 13 and older. `GET /me/account/chat-age` answers whether
the signed-in account has unlocked chat: `{ confirmed, source, confirmedAt }`,
with `source` `apple` (the iPhone shared a Declared Age Range of 13 or more)
or `self` (the person agreed to the app's age sheet), and both null until
then. `PUT /me/account/chat-age` with `{ source }` confirms it; the first
confirmation stands, and a later call answers the source and time already
recorded. Like the rest of `/me/account`, both are for signed-in sessions:
API keys and machine actors are refused.

The app enforces it: it opens a chat surface only for a confirmed account,
and asks first otherwise. The chat routes do not read it.

## API keys

A person makes a key under Account. It calls the API as them, and only takes
rights away: every route keeps its own checks, so a key never does what its
owner cannot. Its permissions are `<area>:read` for `GET` and `HEAD`, and
`<area>:write`, which brings read, for the rest. The routes of each area are
`API_KEY_FAMILIES` in `src/server/auth/apiKeyFamilies.ts`:

| Area                         | What it opens                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------ |
| `account`                    | Name, email addresses, photo, home, first-run setup and memberships                  |
| `gameEvents`                 | Scoring, lineups, roster, stats, RSVPs, game plans, guests, walk-up songs, narration |
| `schedule`                   | Games, events, requests, schedule and practice previews, league times on a field     |
| `league`, `division`, `team` | Their details, and what belongs to each                                              |
| `umpire`                     | Umpire management                                                                    |
| `people`                     | People, roles, invites and relationship requests; finding people, and their accounts |
| `venue`                      | Venues, fields, claims and place search                                              |
| `live`                       | A game's stream keys and cameras                                                     |
| `video`                      | Recorded video and highlights, sending a recording in and downloading one            |
| `sponsor`                    | A league's logos, reels and sponsor rows                                             |
| `social`                     | Follows and notifications                                                            |
| `merge`                      | Merging another account into the key's own, and merging two player records           |

No key may call what `KEPT_REFUSED` lists there, whatever it holds: signing in
and out, join codes, passwords, deleting the account, the keys themselves, age
and SafeSport settings, setting or removing a guardian without a request, chat,
push registrations, Tess, and the node's settings, sign-ins and sessions. Chat
is encrypted for the person's own devices, so a key has nothing to read there.

A key is told whether its owner has a password and nothing of how it is kept:
its answers from `/me/account` leave out `passwordParameters` and
`newPasswordSalt`, which only changing a password needs.

Hold a key with `merge:write` like a password. It cannot sign in, but whoever
has it can merge an account of their own into its owner's, and that account's
email address then signs in to the owner's (below). The same goes for
`account:write`: whoever holds such a key can add an email address of their own
to its owner's account, and sign in with that. And to `people:write`: its owner's
relationship requests can make somebody a player's guardian, give a team or
division a parent or take one away, and have a team play in a division or stop. A node administrator's can change other people's names and
photos, suspend them, and say who administers the node; with `people:read` it
reads everybody's email addresses.

Every route is in exactly one place: an area, `ANY_READ`, `KEYLESS` or
`KEPT_REFUSED`. `apiKeyFamilies.test.ts` fails on a new route that is in none.
When two entries match one request, the one with more of its path written out
decides, so `/teams/search` is not `/teams/{id}`.

`GET /me/api-keys` lists the permissions of the first seven areas (`account`,
`gameEvents`, `schedule`, `league`, `division`, `team`, `umpire`) and of those
`?areas=` names. An app built before an area existed cannot read a list that
holds it, so a client names the areas it knows.

## Merging another account into yours

`POST /me/merges` closes another account into the caller's, which stays open.
The caller is signed in, or uses a key with `merge:write`, and shows that the
other account is theirs too, with exactly one of:

- `{ apiKey }`: a live key of the other account holding every permission there
  is. A key made before an area existed does not hold it, so it is refused.
- `{ email, code }`: a code from `POST /me/merges/codes` `{ email }`, which
  mails six digits to that address, good for 15 minutes, once. It answers 204
  whether or not an account has the address.

It answers `{ userId, mergedUserId }`. The closed account's teams, roles,
history and follows become the caller's, and so do its places as an assessor
with the ratings entered in them (where both accounts assessed, the closed one's
ratings stay under its own name); its sessions and keys end, and signing
in with its address opens the caller's account. The audit log gets a row for
each. Nothing undoes it. When a node administrator has turned account mail on,
the verified address of each of the two accounts is told of the merge, once it is
done; a notice that fails to send changes nothing.

A proof that opens nothing is 403, the same for each reason, and ten in 15
minutes are allowed. After the proof: 409 for the caller's own account and one
already merged or closed, 403 for a site administrator's account or that of
somebody known to be under 13. The caller's own age counts too: 403 when they
are known to be under 13, or known to be 13 to 17 and the other account is a
guardian or adult family member of a player. An age that is not known refuses
nothing. These refusals by age answer first. Where none applies, two accounts
are 409 when one of them is the guardian or adult family member of the other,
whichever would stay: a guardian and their player are two people. A 409 also
refuses two people who cannot be one: they play for opposing teams of a game, or
hold different places in one play. Its `details` names the game. A refused merge
leaves the code unused.

## Merging two player records

`POST /member-merges` `{ keepUserId, closeUserId }` makes two records of one
player one, at once. Neither may sign in. The caller speaks for both: a guardian
of both, a coach, assistant or administrator of a team of each while neither has
a guardian who can sign in, or a site administrator. When one has a guardian and
the other has none, only a site administrator can. It answers `{ userId,
mergedUserId }`.

404 for a record the caller cannot see, 403 when they do not speak for both, and
409 for the same record twice, one already merged, one that signs in, or two who
cannot be one person, as above, a guardian and their player among them.

## Sending a recording in, and downloading one

A key with `video:write` sends a recording as the apps do: `POST
/director/uploads` opens it and says how many parts there are, `PUT
/director/uploads/:id/parts/:index` sends each one's raw bytes, `POST
/director/uploads/:id/finish` answers 202, and `GET /director/uploads/:id`
says when it is `ready` and its `videoId`. Whoever may film for either team of
the game may upload.

`GET /videos/:videoId/download` needs `video:read`, and lets in whoever may
play the video: 401 signed out, 404 for a missing or hidden video, 403
`membersOnly` for anybody else. It answers `{ videoId, url, expiresAt,
filename, sizeBytes }`. `url` fetches the whole MP4 with no other credential
until `expiresAt`, ten minutes on, so treat it as a secret. A transfer begun by
then runs on past it. It takes a `Range`, so one that breaks off can go on
from where it was while the link is good; after that, ask for another link and
send the first answer's `ETag` as `If-Range`.

Uploads and finished streams are stored in pieces, a few seconds each. The API
joins them as it sends them, piece after piece, and keeps no joined copy. An
older recording stored as one file comes straight from the Space or the media
host. Each server process sends sixteen joined recordings at once, four of them
to one account; past either, `url` answers 503 with `Retry-After`. A transfer in
which nothing moves for seven minutes is cut, and can go on by `Range` as above.

A video that is live or still being processed answers 409 saying so, as does one
whose files are gone, and one whose camera changed its video format part way,
which cannot be one MP4 without encoding it again. While the store cannot be
read the answer is 503: ask again. Each answer with a URL is written to the
audit log, without the URL.

## Umpire leaderboard pages

`GET /leagues/:leagueId/umpire-leaderboard` accepts `order` (`asc` or `desc`, default `desc`), `limit` (1 to 50, default 50) and `offset` (default 0). With none of them it answers the top ten with at least one game, to any league umpire. With any of them it needs a league administrator, and ranks every current league umpire who is not disabled, including those with no games, along with anyone else with a game still counted, such as a removed umpire. It adds `page: { order, limit, offset, total }`. It names people as the league's roster does, and anyone no longer on the roster by first name and last initial, as the default answer does. Equal counts sort by name in both directions, so the order of a tie can follow the people's name format. The defaults apply only once one of the three is named, so OpenAPI declares none. Only the real top ten have a symbol, and an invalid value returns 400. Pages rank live data, so a signup between two reads can repeat or skip someone at a page boundary.

## Umpire schedule timezones

`GET /leagues/:leagueId/umpire-schedule` accepts an optional `timezone` query
parameter. Clients send their local IANA timezone; row dates and conflict lines
are always written in it. An optional `filterTimezone` names the zone the
`days`, `from` and `to` filter is matched in, such as a saved filter's own, so
"weeknights after 5 in Chicago" stays that on a phone in another zone while the
rows stay in the phone's zone. Without `filterTimezone` the filter is matched in
`timezone`, and without either, each game's stored timezone is used for both.
Invalid zones return 400. Stored ISO instants and conflict intervals are
unchanged.

## Umpire schedule sort

`GET /leagues/:leagueId/umpire-schedule` takes `sort`: up to two keys of
different fields joined by a comma, first first. The keys are `date` (the
calendar day in the zone the schedule is shown in), `division` (the division's
name), `divisionPriority` (the league's division order, with divisions that have none
after those that have one both ways; those with none run by start date, newest
first, or oldest first under `-divisionPriority`, one with no start date last
both ways, then by name) and `certification` (the division's
required umpire level), each with an optional leading `-` for the other
direction. `division` and `divisionPriority` are one field. Names compare naturally
and without case ("U8" before "U10"). The date, start time and game id break
every tie, newest first under `-date` and oldest first otherwise. `sort=none` is
the empty sort, those tie-breakers alone. Anything else is a 400.

Without `sort` the league's default applies, which an administrator saves as
`sort` on `PUT /leagues/:leagueId/umpire-settings` (a JSON array: `[]` for the
empty sort, `null` to go back to none saved); with none saved, `date,division`.
A save that leaves `sort` out keeps the stored default as it is.

Every answer names the sort its rows are in as `sort`, and the league default as
`settings.sort` (null when none is saved). The unpaged answer and `view=league`
are sorted too.

This changes what a caller that sends no `sort` gets, paged or not: the rows
used to run by start time across the league, and with no default saved they
now run by calendar day, then division name, then start time. It is the one
place the rule that leaving a parameter out keeps a collection's answer yields,
on purpose: the schedule is a table read a day at a time, and its default
(issue #348) groups each day's games by division unless the league saves
another, for every reader, the app included. A caller that needs the old
order sends `sort=none`, which is start-time order when the games share a zone.

A page's cursor carries the sort it was read in and the boundary row's keys, so
a walk stays in its sort when the league default changes meanwhile, and still
places the next page if the boundary row is gone. An explicit `sort` that
disagrees with the cursor's is a 400, as `order` is on the other lists.
Cursors given before the schedule was sorted (the start-time cursor the other
schedules still use) are refused with 400 `cursor is not a cursor this list
gave`, so a client reading across that deploy starts again from the first page.
`around=next` still opens on the first game under way or still to start in time
order, and cuts the page around that game's place in the sort. The umpire
schedule's `around` also takes a game id (`around=gam_…`): the page opens on
that game's place in the sort, and names it in `anchorId`, when the game is
listed, and as `around=next` does when it is not (filtered out, or gone). That
is how an umpire notice opens the schedule on its game. Anything else is a 400
`around must be next or a game id`; it still needs `paged` and does not take
`cursor`. The other lists' `around` stays `next` alone. Division priorities
are read live, so a priority saved between two reads can repeat or skip a row at
a page boundary, as on the leaderboard.

The division order itself is `PUT /leagues/:leagueId/umpire-division-priority` with
`{ divisionIds }`, the league's current and upcoming divisions first to last
(a division of the league that has ended since the list was read is left out,
since its position is cleared anyway; another league's division is a 400), and it
answers the divisions as `GET …/umpire-requirements` does, each with its
`priority`. It is a path of its own rather than a parameter, because it is not a
filter or a search of an existing collection: it writes a league setting whole,
one position per division, and clears the position of the league's other divisions.
A division created later has none, so it sorts last.

## Umpire Management Notifications

`GET` and `PUT /leagues/:leagueId/umpire-notifications` read and change the
caller's own settings for a league they administer (`canAdminister`: a league
or site administrator), never anyone else's:

```ts
interface UmpireNotificationSettings {
  missingSlots: boolean // the daily digest, off by default
  daysBefore: number // its window, 1 to 30 calendar days, 7 by default
  signUps: boolean // umpire sign-ups, off by default
  withdrawals: boolean // umpire withdrawals, off by default
}
```

They are a path of their own, not fields of `umpire-settings`, because they are
each admin's for themselves, where `umpire-settings` is the league's one
setting every admin shares. Settings never changed read as the defaults. `PUT`
takes any of the four and keeps the rest; `daysBefore` that is not a whole
number from 1 to 30, or a toggle that is not a boolean, is a 400. Someone who is
no longer an admin is refused with 403, and their settings are kept for when
they are one again. Settings are read and saved whatever the league's umpire
management; notices are recorded only while it is on. Both are in the `umpire`
API-key family.

- **The digest** (`umpireMissingSlots`) is recorded once a day for each admin
  with `missingSlots` on, at 10:00 in the league's zone: its locality's
  `timezone` (the city chosen for the league), or `America/Los_Angeles` when it
  has none or the zone is not one `Intl` knows. It lists every game of the
  league within `daysBefore` calendar days (counted in the game's own zone,
  `games.timezone`, as the umpire schedule dates it, today included) that has
  not started, is not withdrawn, final or cancelled, and still has an empty
  required position; optional positions never count. Each game is dated in
  that zone too. A day with none sends nothing. It is one notice for each
  admin, league and day, however many nodes sweep (every 10 minutes, so a node
  that was down at 10:00 records the day's on its next sweep), and it repeats
  daily until the games are filled or start. It is in the notifications'
  default list (`hasPending`) until dismissed; the next day's dismisses it, and
  so does the first sweep that finds none of its games still missing an
  umpire, that day's included. Turning `missingSlots` off dismisses it; turned
  back on the same day, it takes effect from the next day's digest.
- **Sign-ups** (`umpireSignUp`) and **withdrawals** (`umpireWithdraw`) are
  recorded when an umpire, or their guardian, signs up for a slot or removes
  their own assignment, for the admins with `signUps` or `withdrawals` on, less
  whoever acted. An admin removing someone else's assignment notifies nobody.
  They date the game in its own zone, as the digest does. They are History
  from the start.

Nothing is recorded while the league does not manage umpires, nor for anyone
who is no longer its admin. Each notice carries `leagueId` and `gameId` (the
digest's first game), and opens the league's umpire schedule on that game.

Each notice is also pushed to the admin's devices whose third switch,
`leagueManagement` on `POST /me/push-registrations` and
`PATCH /me/push-registrations/:id`, is on. It is on unless a device turns it
off: a registration that leaves it out (an app from before it) has it on, and
every registration that existed before it has it on. The push is the event
payload an RSVP reminder sends (`t: 'event'`), tagged `event:league:<id>`,
whose `url` is `teamstation://umpires/<leagueId>?view=league&game=<gameId>`.

## Umpire commitments

`GET /leagues/:leagueId/umpires/:userId/commitments?from=…&to=…` is a new path,
not a filter, because no collection holds what it answers: one person's
umpiring assignments and the games they play in (as a rostered player or a
guest, not where they are unrostered), across every league the caller
administers, merged into one list of commitments within a window. Neither
`/events` nor the umpire schedule is that list; both answer games, not one
umpire's holds on their time, and the schedule is a single league's.

## Pending video publication

A member's playback response can include `pending: true` with `url: null`
while a live recording is waiting for its first publication to Spaces, even
when the stream has ended and the video is `ready`. Both the single player
and multi-angle view retry with their existing bounded backoff. An omitted
flag is false for older servers. With Spaces configured, playback never
exposes the ingest machine's temporary live files; no-Space playback keeps
its local path.

## Recovering encrypted chat history

Epoch publication accepts optional `mode: "fresh"`. It is disabled by default
and requires a linked current member who can post but whose current identity
has no box for the latest epoch. The existing null-backlink signature starts a
new independent segment. Existing epoch signatures and encrypted data stay
unchanged. Future key access does not approve older history.

Epoch responses advertise `historyRecoveryVersion: 1` separately from
`freshEpochsEnabled`. An upgraded client must check support before requesting
`GET /chat/grants?scope=history`. This returns a page of fixed historical segment
goals with a `coveredThroughEpoch` watermark. `cursor` defaults to `"0"` and
`limit` to 100 (1–100); both require historical scope. The default grants route
retains its legacy array response.

`POST /chat/grants?scope=history` accepts 1–100 boxes, each carrying `requestId`,
`conversationId`, `targetEpoch`, actual supplied `epoch`, `userId`, `identityId`,
`pukGeneration`, `box` and optional `approveHistory` (default false). HPKE uses
the actual epoch in the existing grant domain and AAD. An earlier key recovers
only its prefix; only reaching the fixed target completes the request. Reset
history requires explicit approval by a different eligible approver holding a
key in that requested range. Approval is durable for that identity/conversation;
later holders can finish other ranges. Repeated grants are idempotent.

`GET /chat/conversations/:id/epochs?after=N&boxesAfter=0&boxLimit=100` keeps
epoch metadata and key-box delivery cursors independent. `nextBoxesCursor` is
the last returned box's position; `hasMoreBoxes` signals another page. Cursors
are decimal strings, exclusive, scoped to conversation/account/identity/server.
Persist validated keys before advancing the cursor; replay is safe. Omitting
`boxesAfter` retains legacy box filtering. `boxLimit` requires that cursor.

Disabling fresh publication leaves recovery reads and grants operational.
After fresh segments exist, retain the upgraded server when rolling back a
feature flag. Older clients retaining keys continue verifying and reading
messages; cross-segment recovery requires upgraded granting and receiving
clients. Recoverability depends on an authorized device retaining old keys.

### Assessments and drafts of a season

Every assessment and every draft belongs to one season of its league. `POST` on
either collection requires `seasonId`, and `?season=` narrows either list to one,
which the answer then names as `season`.
A draft may take the teams of any division of its season. `GET
/leagues/{leagueId}/drafts/{draftId}/divisions` lists that season's divisions in
their order, each with the teams the draft may take, for the league's
administrators.

Who reads an assessment, its people, results and notes: an administrator of the
league reads every one, an assessor those they are assigned to. Anybody else,
coaches included, is answered 404. The head coach of a team in a draft reads the
ratings of that draft's own players on its board and nowhere else. `GET
/seasons/{seasonId}` says for its reader alone whether there is anything to open:
`canOpenAssessments` and `canOpenDrafts`.

`GET /seasons/{seasonId}/players` with `forAssessment` or `forDraft` lists whom
that assessment or draft may still add from the season. A player who is on a team
of the season, or picked in any of its drafts, is not offered to a draft.
`POST /leagues/{leagueId}/assessments/{assessmentId}/season-players` adds them:
`{ version, playerIds }`, or `{ version, all: true, exceptIds }` for
everybody offered at that moment. A draft takes the same choice in setup:
`PATCH /leagues/{leagueId}/drafts/{draftId}` with the action `addFromSeason`.
Whoever is added to an assessment or a draft, by hand or from a file or an
import too, is added to its season.

### Putting players in a season

`POST /seasons/{seasonId}/players` puts one player in a season, for its league's
administrators and their API keys (`league:write`). `{ userId }` names somebody
the league has. `{ name: { firstName, lastName, birthDate? }, operationId }`
makes a new player and keeps the birth date in the league's private registration.
When the league already has players of that name it answers 409 with
`details.matches`, each with whether they are `enrolled` in the season. Send the
request again with `matchUserId` for one of them (and that match's
`registrationVersion` when it has a birth date), or with `createDistinct: true` for
somebody else of the same name. It answers 201 when the player was added and 200
when they were in the season already. The same `operationId` and body again answer
the same player; another body under that id is a 409.

`PATCH /seasons/{seasonId}/players` takes `{ add, remove }`, two lists of user ids,
5,000 together at most, and writes all of them or none: removals first, with the
checks of `POST` and `DELETE`. A refusal begins with the player's name. It answers
`{ added, removed }`, the ids it wrote. Send an `Idempotency-Key` header to be able
to repeat a request whose answer was lost: the same lists under the same key are
answered as they first were and write nothing. Without one, a removal that was made
is refused the second time when the player is also on a team of the season. It costs
one aggregate request, as one add does.

### Picks and a season

A pick claims its player for the season until it is undone, also once its draft
is published. In the season's other drafts that player is among the board's
`unavailablePlayerIds`, and `pickedElsewhere` names the draft; picking them is
answered 409, and so is taking them out of the season. A draft imports only from
assessments of its own season, and from any other it already has players of.

A board carries a `token`. Sent back as `?since=` on the next read, it is
answered `{ "unchanged": true }` while no draft of the season, none of the
pool's assessments and not the league's age cutoff has changed; at least once a
minute the whole board is answered again.

`GET …/assessments/{assessmentId}/results` answers its JSON with a `token` too.
Sent back as `?since=` with the same `player` and `assessor` filters, it is
answered `{ "unchanged": true }` while the assessment, its people, readings,
notes and inclusions stand as they were for the same reader with the same
rights. A reader who may no longer see the assessment is answered 404, never
`unchanged`. The token does not cover a changed name (a person's or the
season's) or a closed account: those arrive with the whole answer, sent again
at least once a minute. A CSV format with `since` is answered 400.

### Assessment rating definitions

An assessment is in `setup`, `open` or `closed`. Its ratings are saved with
`PUT …/rubric` only in setup; once it starts (`PATCH` with `state: "open"`) the
rubric is locked and a save answers HTTP 409. To revise the ratings, duplicate
the setup.

A rating ID belongs to one assessment. Creating a rating assigns a server-owned
origin. Copy a setup with `copyFrom` to retain its ratings’ origins. An edit keeps
the origin of each retained rating ID. A removed rating added again gets a new
origin. Independently created fields, including older fields with no recorded
common origin, stay separate in a draft until an administrator maps them.

Each field on the draft board supplies a `definitionKey`. When saving an
explicit metric mapping, send the keys for both selected fields as `sourceDefinition`
and `targetDefinition`. A changed key requires another review. A saved mapping with
a changed or missing key leaves the readings in their original columns.

### Draft pick order

`POST /leagues/{leagueId}/drafts` accepts an optional `pickOrder`: `snake` (the
default) or `round_robin`. With teams in their saved order, round robin starts
every round with the first team; snake runs every other round from the last team
back to the first, so four teams pick 1, 2, 3, 4, 4, 3, 2, 1, 1, 2, …. During
setup, `PATCH` with `action: "pickOrder"`, the current `version` and a new
`pickOrder` changes it; once the draft starts it is fixed. Draft summaries and the
board return `pickOrder`, and `nextTeamId` follows it.

### Private league player registration

A league administrator can read an eligible player’s registration with
`GET /leagues/{leagueId}/player-registrations/{userId}`. The response contains
`birthDate` (a civil date or null) and `version` (zero before the first write).
Request `?include=player` to also receive the caller-visible `playerName` for confirmation.
Use `PUT` on the same resource with the last read version and a birth date in
`YYYY-MM-DD` form, or null to clear it. A conflicting edit returns 409.
The draft board supplies coaches with the calculated `leagueAge`. An API key may
do here what its owner may: a league administrator's key reads with `league:read`
and saves with `league:write`. A key whose owner does not administer the league
gets a 403, as its owner would.

During draft setup, an administrator can check an entered name using both
`registrationFirstName` and `registrationLastName` on `GET /users`, together
with `poolLeague` and `poolRole=player`. Each match supplies its `userId`,
reader-visible `name` and `registrationVersion`. When a name matches several players,
the draft and assessment registration previews also supply `sources` with team and
division labels from that league. A named `addPlayer` with an
eligible match returns HTTP 409 with the same list in `details.matches`.
Resubmit the name and operation ID with `matchUserId` to select an existing
player, or with `createDistinct: true` to register another player. Include the
reviewed `registrationVersion` when setting or clearing the selected player's
`name.birthDate`. Omitting the date preserves the registration.
