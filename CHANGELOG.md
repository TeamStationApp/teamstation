# teamstation

## 1.6.2 (2026-12-18)

- added: A node administrator can set the host RTMP stream URLs name (`live.ingestHost` in `PUT /node/settings`), so encoders publish straight to the server while the API runs behind a load balancer; every worker uses a change within 30 seconds, with no restart, and with no host set stream URLs name the deployment's own host as before

## 1.6.1 (2026-12-17)

- changed: Search with an API key answers as signed out: leagues, seasons and teams, no people

## 1.6.0 (2026-12-11)

- added: Scorekeepers can record a ground double play from More or double off a runner who did not tag after a catch.
- added: Dragging a runner into an occupied base lets the scorekeeper call each runner Safe, Out or Back. The scorebook records steals, errors and missed pitches at the count when they happened, including on ball four and strike three. Only a run forced home on ball four earns a walk RBI.
- changed: Mason builds prefer an on-prem builder, then a cloud pool.
- changed: Director and Cameraman archive with the same Xcode as the phone app.
- changed: Director, Cameraman and Distributor develop builds publish under a dotted app id (`director.develop`, `cameraman.develop`, `distributor.develop`).
- changed: Test infrastructure: the scoring screen's legacy browser tests (controls and layout, home runs and choices, corrections, rosters and defense, field plays, ground outs, runner outs, the offline queue and the others) and the assistant-coaches test run as Mason specs, one per behaviour, that drive the page only through Mason and wait on conditions instead of fixed sleeps; the legacy browser harness they used is gone
- added: Builds: a Mason build run can ask for `holdInputStrip`, which makes a develop test build that draws every touch into a strip on screen for the slow-motion test; it publishes under its own `holdInputStrip` variant, and a stable build refuses it, so it never reaches TestFlight or Google Play
- changed: Test infrastructure: the streaming end-to-end specs (stream publisher, RTMP bench, handoff, slow motion, the two-hour soak and the others) run through teamstation-devops's runner on Mason devices and pool stacks like every other spec, so the streaming freeze is lifted
- changed: Test infrastructure: `npm run -s e2e` no longer runs a spec or a stack: `run`, `stack`, `prepare`, `detect`, `freeze` and `coverage-merge` are gone with the legacy runner and its modules, and any command it no longer has prints the devops runner's command for the spec instead
- changed: API: POST /auth/password and PUT /me/account/password declare the legacy client hashes and the normalized mark in the OpenAPI document, and an account whose password is already stored in its canonical form no longer accepts legacy client hashes
- fixed: The first password sign-in from an updated app no longer cancels a password reset code mailed just before it, or tells a second device signing in at the same moment "Your password changed"
- fixed: Signing in with a password: an address with no account can no longer get stuck answering "Password verification is busy" while real accounts sign in, and it costs the server the same work as a real account
- fixed: Setting or changing a password: the same password typed with an accent composed in one field and as two keystrokes in the other now shows Passwords match
- fixed: A long accented password no longer fails with "Password is too long" at sign-in when only its older spelling is over the limit, and the "17 or more characters" rule counts an accent typed as two keystrokes once
- fixed: Bell and scoreboard server: the deploy that lets a bulk write hold back bell notices no longer waits on, or deadlocks with, someone sending, accepting or declining a request; a timeline viewer whose game is deleted as it connects is told the game is gone instead of being refused; a bell notice to more than a hundred people reaches all of them; and a test stack's log-only push says where its messages go and when its Web Push key cannot be read
- fixed: Dictation: a caught foul nobody placed is credited to the fielder the game's rule picks and drawn on his side of foul ground, with a fielder, base, plate, wall or fence the scorer names kept; a name two players nearly fit is refused naming each with his number; a near match needs a last name of four letters or more; and a dictated change that changes nothing is refused instead of clearing the bases
- fixed: Text fields: an empty field has no hidden Clear button for a keyboard or screen reader to land on, focus stays in the field after Clear (keyboard, mouse and screen reader alike), and the screen that owns the field hears focus arrive only once, with the field already empty
- fixed: Searches on the Search tab are counted in the product analytics again, once per search, with how many results it found and never what was typed
- fixed: Add Existing Player: typing a player's name words in any order finds them ("mar maria" finds Maria), each typed word needs a name word of its own, a player found by a full name you only see shortened ranks with the others instead of last, and a search that finds nobody answers at once; on the web, opening Add People's account results no longer logs a Back-button warning, and on iPhone those results no longer redraw at each typed key
- fixed: Test infrastructure: the chat tests that drag during a held jump run the screen's jump start cap on the test's own clock, and a jump the reader drags over no longer lands by itself, so they no longer fail on a slow test runner
- fixed: Chat on Android: holding a message or a reply's quote opens its actions even while older messages load
- fixed: Chat on the web and Android: scrolling up with a mouse wheel or trackpad stops following new messages
- fixed: Chat on Android: a conversation you left near its end reopens where you were, not behind the composer and tab bar
- fixed: Chat: the chat list keeps its place after you back out of a conversation's info
- fixed: Chat at phone width: the reaction picker sits above the floating tab bar
- fixed: In a chat, Go to latest message shows only when you are away from the newest message, so it no longer covers the newest message’s Reply, React and More actions when nothing is waiting for you
- fixed: Chat on phones: a jump to a quoted or pinned message no longer counts the mentions it scrolls past as read, even when the list waits to start the scroll or you drag while it does; mentions count where you land or scroll to
- fixed: Lists and pages: on wide screens the cards of a grid of videos or games no longer reload as more load below them, a team's Add Game and a season's actions keep a card's gap below an empty schedule, and the box score in Coach Game keeps a card margin under its last line
- fixed: Scoring screen: an open outcome or More menu on a phone browser in landscape is no longer covered by the scoring prompt, the switch-hitter hint's OK stays above the prompt, dragging back from the Batter Out submenu to another outcome closes it at once, a slow audio start plays one sound instead of a late burst, VoiceOver reads a history row's title and description as shown, and the tag editor shows its whole error at every text size and says when signing in or waiting would help
- fixed: Android: in scoring's Add Existing Player, the Search players field stays above the keyboard
- changed: Test infrastructure: the messaging end-to-end tests run as specs on the test stacks and phones, on Galaxy phones with three-button navigation as well as Pixels and iPhones, and name each scenario they can't run yet by the capability it lacks
- changed: A page now ends at its last card. On phones it sits one card margin above the floating tab bar instead of far above it, and on every screen size pages no longer add extra space after their content (a game's Info and Box score tabs, the schedule preview, the field manager, sponsor and umpire lists, and grids of videos and games); the space between cards and the controls that float over a page stay where they were
- changed: Test infrastructure: end-to-end scoring tests type into a tapped field through the typing helper that reads it back, where the field can be found and read, and a check keeps new tests from typing raw into a field
- changed: Test infrastructure: the tab-bar helper end-to-end tests share moves into the test rigs, and validation reports a fault-catalogue excuse for an unknown module or fault, one with no reason, or one for a fault a spec already names, and a spec in an unknown module
- changed: The runner correction window stays open for five seconds after a play.
- changed: Taking a player off a game's roster, or putting one back, waits while a walk or hit by pitch waits for its scorer's close, as it already did during a ball in play: the coach is told to finish the current play first
- fixed: A walk or hit by pitch waiting for its scorer's close stays open when another device opens the game, or the scorer takes its close back with Undo, after a coach changes the team's roster; the coach's player comes in once the scorer closes the play
- fixed: A scorer following another scorer's play no longer finishes and saves that play when an update only names the players differently, or when a coach adds a player during a walk or hit by pitch
- fixed: A walk or other award the scorer just entered closes by itself again when the team rosters or players' names update during it; the update arrives once the play is over
- fixed: Undo after a roster update keeps the player the update added, and scorers keep Undo when a player added during the game reads back under his account's name
- fixed: Screen readers and web pages no longer find a hidden Clear button in an empty text field, and its place stays reserved so the field still keeps its size as typing starts
- fixed: End-to-end sign-ins on phone Safari type a password again when it never reached its field, and slow phones get enough time to type a field key by key
- fixed: End-to-end runs on phone Safari sign out a session an earlier run left, even when it shows the same name, so a run no longer acts as another test world's account
- fixed: Scorers keep Undo when another device's update only reconciles the team rosters or spells names in first and last parts
- fixed: A save confirmed while the scoring screen is catching up no longer leaves it on the old game state, so the next save is not refused
- fixed: At a phone's landscape height the scoring prompt no longer covers the walk-up song and dictation controls
- fixed: The tiebreaker's Cancel is no longer hidden under the scoring controls
- fixed: On the web, an edit the server refused no longer stays queued as "Sending 1 edit…" after the server recovers
- fixed: A dictated caught foul nobody placed no longer gets a made-up direction, and a dictated play that changes nothing is no longer lost silently
- fixed: On the web, the first pitch's release sound plays even while the browser's audio is still starting
- fixed: Viewers of a deleted game's timeline are told the game is gone instead of being refused
- fixed: Android: a jump to a quoted older message stays there, and a jump to a pinned message lands on it
- fixed: iOS 27: Add People's account results stay open while you type
- fixed: Wide web screens: a diagonal drag from Batter Out into its submenu picks the out type instead of closing the menu
- fixed: A password with accented or other non-ASCII letters set on one platform signs in on every platform
- fixed: VoiceOver reads the tag on a scoring history row
- fixed: The tag editor's controls stay still when its error message appears
- fixed: Add Existing Player's search lists only people every typed word matches
- fixed: Android: a fast fling down a long schedule keeps its momentum instead of stopping while older games load
- fixed: A dictated roster change with a slightly misheard name finds the closest player, and one-word names match
- fixed: Returning a runner to the previous base keeps other advances linked to the pitch or error the scorekeeper selected.
- fixed: Older apps prompt for an update when a replay uses scoring actions they cannot read.

## Unreleased

## 1.5.1 (2026-11-30)

- fixed: Sent and History notification tabs stay responsive on accounts with large histories and retain complete pagination
- fixed: Pending notifications and the notification bell stay responsive after a large history of resolved invitations

## 1.5.0 (2026-11-28)

- added: The phone tab bar supports dragging between labelled destinations and compacts as you scroll. On iOS 26 and later it uses native Liquid Glass in TeamStation’s theme. Reduced transparency gives the bar an opaque background
- added: Scoring on an iPad or a wide window: the whole field, with the scoring log and the box score in a column on the right.
- added: Scorers can end a live game during any play, see what will go in the scorebook, and undo the final after reopening the game
- added: TS Director can show the selected game’s scoreboard in any camera window while the primary output stays on a camera
- added: Radar exit velocity wipes across the batter’s stats for five seconds and follows the play during replay. On TS Director’s own stream output the wipe moves in steps; OBS and the web player draw it smoothly
- added: Chat senders can include a removable link preview, fetched on their own device and sent encrypted with the message so recipients never open the link; reporting the message leaves the preview out
- added: Web addresses in chat messages and attachment captions open when tapped. TeamStation links open the matching page in the app.
- added: Chat senders can edit their own messages and attachment captions from the message menu.
- added: Node administrators can set an iOS App Store link to offer the app in Safari on iPhone and iPad
- added: Node admins set where sponsor logos and reels sit in each layout, with Reset to defaults, and can replace the sponsor sample video
- added: Sponsor reel views, sponsored row views and taps are recorded in analytics
- added: Schedules show sponsored rows from the leagues that manage their teams, opening the sponsor's site when tapped
- added: League sponsor reels play before games and between half-innings in every player layout, with game audio fading to 20% while they play
- added: Games show their league's sponsor logo in the upper right of every video, live and recorded, on the web, phones and Apple TV
- added: League admins set up Sponsor features from League Settings on the web, iOS and Android: sponsor video logos and reels with their credit pools, and sponsored Schedule rows, with uploads shrunk on the device
- added: Every league holds sponsor credits (300 game logos, 1,000 reel broadcasts, 10 event stream slots), and league admins manage sponsor logos, reels and sponsored rows through the API
- added: Master production builds of the Apple TV app are uploaded to TestFlight, ready for App Store review
- added: `segmentSpaceVideos` repackages the videos already in the Space as one file into six-second pieces, with `--dry-run` to report first and `--delete-old` for the old copies afterwards
- added: Tapping "N edits not sent" opens a sheet of each refused edit, naming its game or team with the server's message, with Try Again and Use Server's Copy; the Game and Team screens show the same held notice
- added: Anyone accepted into a league can umpire its games once an administrator gives them the umpire role: its administrators, league and season members, anyone with a role on one of its teams, and guardians of those teams' players; followers count for nothing
- added: A Message button on a person's profile and a player's page, at the bottom right of the top card, for anyone you may message; on a phone it is the message icon alone
- added: For a player who cannot use chat (no account, or under 13), Message offers their guardians or adult family, or with none their coaches, to message instead
- added: A game's umpires open their league profile, with its Message button, for anyone in that league
- added: Each league that manages umpires has an umpire chat for its umpires, kept up to date as the role is given and taken away; the umpire schedule opens it with an Umpire chat button beside Leaderboard
- added: A league administrator can give themselves the umpire role in Manage Umpires
- added: League admins can find umpires by availability and read an umpire's commitments through the API, GraphQL and Tess
- added: Umpires can save their schedule filter as their availability for each league with Save filter, and it applies when they open that league's schedule
- added: League admins can set the umpire schedule's default sort and the league's season order through the API, and the schedule comes back in the sort asked for, a page at a time
- added: The umpire schedule shows each game's division and sorts by up to two of date, season and certification, and league admins can save the sort as the league default with Save sort
- added: League admins can put the league's seasons in order on the umpire requirements screen with Sort, and the umpire schedule's Season 1→9 sort follows that order
- added: League admins can be notified, in the app and by push, of games still missing umpires, of umpire sign-ups and of withdrawals, through the API
- added: Account → Notifications has a League management switch, on by default
- added: League admins turn on umpire schedule notifications for themselves with Send me notifications in Umpire Management, and a notice opens the umpire schedule on its game
- added: Chat asks once for your age, in a modal: a birth year and month, or 18 or older. Until you give it you can be added to chats and sent direct messages but can read and send none; a direct message's notification says only that you have a new message, and group messages send none
- added: A league's settings have a SafeSport switch for leagues that are SafeSport Local Affiliated Organizations: a direct message between someone 13 to 17 on one of its teams and an adult who is not their guardian or family must then include a second adult: their guardian, an adult family member, or an adult coach, assistant or admin of their team. An adult no more than 4 years older needs no second adult
- added: Guardians and site administrators can change a person's age from Player Settings; only a site administrator can give a first age, make an adult a minor, or clear an age
- added: The web page describes TeamStation ("where a team keeps its games, scores, and video") to search engines, web filters and browsers without JavaScript
- changed: A game's sponsor logo and reels follow the viewer's team, and neutral viewers keep one stable pick
- changed: Scoring: network, sync and roster-conflict messages show in one yellow bar at the bottom of the screen; nothing moves when one appears.
- changed: Web scoring on a phone: the buttons and the scoring log stay above the browser's toolbar, with no white around it.
- changed: Scoring: the pitch buttons sit right under the catcher, with the remote scoring log beneath them.
- changed: A game ended during a play, or scored with a fielder’s choice called one runner at a time or a dropped third strike, opens and scores only on this release. Deploy the server before releasing the apps: an older server refuses this release’s apps on any game with a deferred lineup change
- changed: Chat has a rounded message field and an attachment panel for photos and files. On phones, the panel takes the keyboard’s place and can open the camera.
- changed: Tess shows how long a rate-limited change must wait before it can be confirmed again
- changed: Operators can observe API limits before enabling retry responses for busy accounts or networks, with tighter limits for guests and costly operations
- changed: The Apple TV app declares that it uses no non-exempt encryption, and its release builds carry no development settings
- changed: Every uploaded video and every recorded game is kept in the Space as six-second pieces, never as one large file
- changed: The web keeps the phone's copy of what its screens read and queues edits as the phone does, in the tab: it scores without waiting on the server, keeps every play across browser Back and while offline, shows the offline banner and the "edits not sent" banner and sheet, and warns before the tab is left while edits wait
- changed: On the web, Coach Game keeps a refused lineup or rostered change and holds it in "edits not sent", as the phone does
- changed: The web build writes brotli and gzip copies of its scripts, styles and WebAssembly for the server to send, about a quarter of the bytes on a first visit
- changed: Screens read again only when the server's socket says something they show changed, once on opening, and once for each time the socket drops; nothing reads on a timer or on coming back to the app, and the bell's slow answer no longer puts the app offline
- changed: A phone keeps the nearest three games its person is a scorekeeper of, in the next four days, ready to open and score with no signal, even one never opened; nobody else's phone downloads games ahead
- changed: With no sort asked for and none saved, the umpire schedule runs by day, then season, where it ran by start time
- changed: Who may message someone 13 to 17 follows their age, not whether anyone plays: their team's admins, coaches, assistants, owners and managers, players on their team or in their season who are 13 to 17 or no more than 4 years older, and their adult guardians and family. Adults message each other as before, so an adult who also plays can message league staff
- changed: Chat is closed to anyone under 13: they leave every chat, and a direct message left with one person closes. Someone who first gives their age in a direct message the rules don't allow it in doesn't see what was said there before
- changed: A guardian must be an adult, and coaches no longer see or set players' birth months
- changed: The 13+ consent sheet is gone, along with the account setting behind it
- changed: In the iPhone and Android apps, the age modal's birth year and month are wheels, starting 10 years back; on an iPhone, Apple's age range (under 13, 13 to 15, 16 to 17, or 18 and older) skips the modal for an adult and offers a teenager only the years their range allows
- changed: Test infrastructure: the end-to-end harness has an entry the devops runner calls, with needs, navigation checks, a fault server that can refuse scoring edits and real dictation on pool stacks, and the flaky declared-age, lineup, live roster, soak, rate-limit and Valkey tests are fixed
- fixed: Live scoring: pitches scored offline reach viewers together when the scorer reconnects, and the live view catches up quickly.
- fixed: Scoring: the field fits between the scoreboard and the pitch buttons on every screen size; home plate is never under the buttons.
- fixed: The scoreboard keeps its width as scores, player names and radar speeds change
- fixed: Letting go of slow motion in a multi-camera game restores each camera’s previous speed and the next tap responds immediately
- fixed: The Apple TV sign-in screen says its code is eight letters, entered under Account, TeamStation TV
- fixed: Tapping a highlight or seeking in a recorded game starts playing at once, instead of hanging on "Camera loading…"
- fixed: A ball scored on the web just before browser Back is no longer lost
- fixed: Scoring opens at once from what the phone or tab holds, with a pitch still on its way to the server, instead of waiting on a slow server
- fixed: A tab or phone left open on a busy schedule no longer reads every game again and again
- fixed: Closing the scoring screen with no connection no longer keeps asking the server for the time
- fixed: Web chat opens within a second of signing in, and chat keys saved as the page is left are no longer lost
- fixed: Web scorers can record the next pitch after a strikeout even when the field redraws slowly
- fixed: Mason builds install Socket CLI 1.16.1: 1.17.0 refused the credential builds without a Socket token use, and every iOS and Android build failed installing dependencies
- fixed: On Android, a landscape full-screen video with one angle draws the scoreboard at the node's Single camera placement, as iOS and the web do, instead of below the hidden status bar
- fixed: The scoreboard's ball-strike count stays on one line, "0-0" with the out dots below it, instead of wrapping after its hyphen
- fixed: The phone build's type check, `npm run typecheck.native`, passes with no errors

## 1.4.0 (2026-11-21)

- added: One search field finds leagues, seasons, teams and people, with the closest matches first
- added: Streaming end-to-end tests replay synthetic cameras from a publisher, and every viewer recovers when a camera drops out or the viewer scrubs
- added: The end-to-end suite runs on develop's framework on its test stacks, including stand-ins, Tess and covered taps
- added: Anyone can ask Tess how TeamStation works and get an answer from the source code of the release they are using, with the files and lines it comes from
- added: Develop, branch and seat builds of the web and phone apps report how each video plays: how long it takes to start, every stall and seek with how far behind live it was, errors and the recoveries that followed, bitrate and dropped frames, so a slow start or a stall can be measured
- added: `?debug=1` on the game page shows what its video player is doing: its state, the page's own reading and its last events
- added: Streaming end-to-end scenarios for iPhone Safari: twenty rapid scrubs, and a camera cut for 64 s again and again
- added: Android builds take Firebase's google-services.json from the Mason project secret file of that name; a build run outside Mason without it builds without push
- added: Build schedule and Recalculate open a build modal with Cancel; at the two-minute time limit it shows the best schedule found and offers Continue processing, Use this schedule and Cancel
- added: The Auto-Scheduler offers "Show previous schedule preview" to reopen the league's latest open or published preview
- added: Node administrators can set, replace or remove a Jev API key under Jev ranking in Node administration; with a key set, Search re-ranks its results with Jev a moment after typing stops, otherwise it ranks by how well names match
- changed: Google Play closed-testing uploads publish the bundle and do not send release notes
- changed: The Auto-Scheduler builds every schedule exactly on the web, iPhone and Android, and publishes a large preview in a bounded number of queries
- changed: On a phone, the game screen releases its own player while the four-camera grid is open, and the live pill pulses only where it can be seen
- changed: Tess keeps more of a long conversation before summarizing it, and can look things up 20 times in one answer instead of 10
- changed: The schedule build's log is a four-line box that scrolls like a terminal: each step shows as it starts, its time counting up each second, and becomes its finished line, with how long it took, in place; the clock stops while the build waits at a time limit
- changed: App builds made with the deploy scripts from any branch but master report their logs to the server they talk to, not to production's
- changed: Builds compile the Auto-Scheduler's C++ engine against a pinned HiGHS (`scripts/schedulerBuild.mjs`), fetching CMake where the host has none, and Emscripten for the web
- changed: A live game opened at its Videos address starts playing silently, with "Tap for sound", as tapping Videos does
- changed: The scoring field no longer takes keyboard control on the web (brackets to focus a player, Space to grab, arrows, S/O, Enter, Escape); Space-to-talk works over the field
- fixed: On a phone, offline documents and unsent edits are kept per account and server, so a build switched to another server never shows or sends the first server's. The copy kept before this release, with any edits still unsent in it, is discarded on first launch
- fixed: A web build can send its logs to the log collector it was built for; the page's content policy refused them before
- fixed: Phone builds from Mason, other than master's production build, report their logs and crashes to the server they talk to; they reported nothing before
- fixed: Scoreboards, caches, live playlists, live screen updates and the notification queue reconnect within about a minute when the server's Valkey connection goes quiet, and answer "unavailable" instead of failing meanwhile
- fixed: Chrome end-to-end observations no longer retain a second copy of downloaded responses, keeping long streaming memory measurements representative of playback
- fixed: In Safari on a Mac, iPhone or iPad, a live game's video plays again after a camera is away longer than the 45 s cushion, instead of staying stopped for good
- fixed: In Safari on a Mac, iPhone or iPad, the video no longer freezes for good after quick scrubs or coming back from full screen
- fixed: On the TV, the other cameras keep playing while one camera's stream is away, and a live camera whose player fails is opened again and rejoins, instead of all four showing unavailable
- fixed: When the game page's player gives up on its address it asks for a new one: a live game rejoins at live, and a recording resumes where it was, instead of a black picture
- fixed: In a phone's four-camera grid, a tile waiting for its camera's footage starts once the footage is back, and a tile inside its camera's gap no longer runs ahead of the other angles
- fixed: Scoring's Done pill moves aside when it would cover the catcher or his nameplate
- fixed: A roster or lineup editor with a change staged or one of its sheets open is no longer redrawn under the scorer when the game is read again; the defensive roster closes when another device ends the game
- fixed: A player another scorer's device added stays on the side when this device saves its roster
- fixed: Dictation takes a question's only option as the answer, leaves a ball call alone when a player is tagged "B", gives a caught foul credited to the center fielder to the first or third baseman, and refuses a sentence mixing a lineup and a defense change even when a name is misheard
- fixed: On a narrow screen the game page's action buttons go two to a row instead of being cut off; the scoreboard page's board is never narrower than a broadcast's box; on the web an umpire note's text is all selected as it takes focus

## 1.3.0 (2026-11-18)

- added: An animated launch splash over the stadium on every cold launch, on iPhone, iPad, Apple TV and Android
- added: The phone keeps what its screens read and the pictures it drew, opens them with no signal, and scores from its own copy without waiting on the server. The offline banner sits at the bottom of the phone, under the tab bar.
- added: User Management in Node administration: node administrators page through recent logins and device sessions, look people up, and change a person's name and photo
- added: The game plan lists each inning's missing and doubled positions, and shares and prints as a one-page Letter PDF
- added: A team's assistants coach its games and read its game plan
- added: Add Admins, Staff, Spectators and Players from each people section. Add People ends with a locked Spectator.
- added: The account screen lists the account's direct affiliations below its email addresses
- added: Seasons choose their fields, availability takes dated windows, and the Auto-Scheduler has one season table with weekly limits and preferred days
- added: A develop build's server can be set from a deep link or from About TeamStation
- added: End-to-end test framework (`npm run e2e`) with streaming end-to-end tests: synthetic cameras, every kind of watcher, soaks and targeted scenarios
- added: Master production Android bundles are released to Google Play closed testing, as a draft while the app has never been published
- added: Notifications on iPhone, Android and the browser for direct messages, mentions, and a reminder two hours before an event you said you'd attend. Each device has its own switches under Account › Notifications.
- added: After you RSVP or open messaging, TeamStation offers once to turn on notifications for that device
- added: A message you're reading doesn't notify you, and reading a conversation on one device clears its notifications on your others
- added: Backspace in Search's empty field takes out the chosen place
- added: Search suggests the places near you first among those that match as well: near your own teams and leagues, or, signed out, near the city DB-IP's free database places your connection in. The server keeps that database in its state directory (`ipPlaces` in the server config moves it, `false` turns it off), refreshes it monthly and holds one copy in memory for all its workers, and About TeamStation credits DB-IP
- changed: A stream ends after ten minutes without video once its game has ended. Its recording is kept and its expired ingest key is revoked.
- changed: Schedules are computed on the device and stored as sent, and the server validates the submitted games
- changed: Imported games carry TeamStation records on every play, so replay, box score, pitch counts, statistics and editing treat them like scored games. An outside scorer's unknown players are seated as guests.
- changed: A team's coaching plan stays with its coaches. The scoring screen downloads only the defensive column of the inning in play.
- changed: A league's and a season's People tabs list no players
- changed: Creating a league or season inside one you already administer from above adds no separate administrator grant, and grants an inherited one covers are removed. The last-administrator check counts administration inherited from above; a team still keeps its own administrators.
- changed: Every pill on Search is the size of a result's kind pill, in the same neutral colours; a chosen place's pill takes it out with a small gray circle and a white X
- changed: Every pill on Search is the size of a result's kind pill and stands off the page on Following's shadow, in the same neutral colours; a chosen place's pill takes it out with a small gray circle and a white X, centred at its end
- changed: In a browser, Search's field sits at the top under its title, with the suggested places right under it and the results below
- changed: On a phone or tablet, Search's field stays at the bottom with the suggested places above it, and both rise and fall with the keyboard as it opens and closes; dragging the results puts the keyboard away
- changed: Add Player searches with Search's own field: at the top in a browser, and on a phone or tablet at the bottom, rising and falling with the keyboard while the screen stays put; dragging the list puts the keyboard away
- changed: The game plan's inning columns grow with the window, up to 1206 points
- changed: Clear and Help on the coaching and scoring sheets are brighter
- changed: Node administration sits beside the account instead of inside Account
- changed: Pictures are stored as public objects under random names and served unsigned
- changed: Master builds upload to TestFlight without being submitted for beta review
- changed: Android releases are signed in the Masonfile with the release key from Mason secrets
- changed: Nomac archives accept Xcode 27.0, 27.1 and 27.2
- changed: `npm run lint` runs ESLint once per TypeScript project, so it no longer runs out of CI's heap
- fixed: Dictation keeps a runner who holds short of the hit at the base he held
- fixed: Dictation scores a swing on a wild pitch as a swinging strike and keeps the wild pitch
- fixed: Dictation places a ball a named fielder took, with no place said, where that fielder plays
- fixed: Dictation reads a loop as a bloop, and a hit's trajectory only from its words
- fixed: A phone's multi-camera grid starts once Android's player is ready
- fixed: A live segment with no timestamp is placed by when it was written
- fixed: A scorer's grab of a fielder holds while the screen redraws
- fixed: The Android release check reads apksigner's per-scheme signer lines

## 1.2.0 (2026-11-14)

- added: A Plan tab on the coaching screen, where a game plan sets the defense for every inning. On the web it edits like a spreadsheet, and innings can be added and deleted.
- added: Playing Time Rules for seasons and teams, with warnings when a player would fall short
- added: The scorekeeper's defense moves to the game plan's at the end of each inning
- added: Several people can score one game. The first server-accepted play wins a conflict, delayed and offline histories are reconciled without replaying a losing timeline, and remote scoring and Undo appear, attributed, in a collapsible panel.
- added: HBP, pitch (#P) and strike (S) columns on box scores on the web, mobile, replay and TV, with one key beneath both teams. Season, team and player statistics tables have full keys.
- added: Tap-to-focus on local and remote camera previews, with a persistent lock and an explicit Auto Focus
- added: The replay plays a stadium crowd and cheers the big plays
- added: Wide, signed-in windows use labelled left navigation, with Notifications and the account at the sidebar's foot. Tess opens in its own full-height panel on the right.
- added: An affiliation line under every person a list names
- added: Live playback can jump to the present, and entering the Videos tab starts playback
- added: The TV sign-in screen shows the app version and build
- changed: Anyone allowed to read a person's full name, player or adult, reads it everywhere the app names that person. Everyone else reads the short name, as before.
- changed: Initials, teams, leagues and seasons are coloured by their id, and a season without a picture draws its league's
- changed: The replay frames its field like the scoring screen, with one black-on-white volume button, an X to close, a three-line scrolling announcer, and the box score and play card in a side column on tablets and wide windows
- changed: The remote scoring log is worded on the client from the accepted history, in a scrolling panel, so it can be translated. The server records only who scored each action.
- changed: Redesigned scoring overrides. Changing halves resets the players.
- changed: The roster editor's Defense tab lays the field out in six rows with larger names, roster cards are picked up by their grip and dropped onto a vacated position, and Box Score has its own pill
- changed: Roster and Lineup names draw at full size, wrapping between first and last name instead of shrinking. Fielders on the defensive field show their short name, unshrunk.
- changed: The coach's plan opens with five innings, with a wider player column
- changed: A game takes at most four active cameras
- changed: Pop-up spinners use the native iOS wheel in the app, and Safari's time wheel on iPhone and iPad
- changed: Public season schedules use the same tappable rows as member schedules
- changed: League Teams and Season Settings' participating teams each show in one shared list card
- changed: TV pairing screens have larger artwork and instructions, Apple TV artwork keeps its rounded corners, and TV game dates use the viewer's time zone
- changed: Upgrade glob to 14.0.4 and minimatch to 11.0.8
- changed: Unit tests run per commit and integration tests run on their own (`npm run test.integration`)
- fixed: Android event maps draw Google tiles instead of a blank map. Builds now carry the Google Maps key and check the APK has it.
- fixed: Ending a half by hand mid at-bat saves the at-bat and leaves that batter due. Older builds are kept from saving plays, and a repair puts back the at-bats they dropped.
- fixed: Delayed scoring updates no longer remove a game's finalization or leave another scorer stuck on an unfinished play
- fixed: Shared cards stay readable on dark themes whose card surface matches the canvas text
- fixed: Native action icons are centered in their buttons
- fixed: Scoring sheet backgrounds extend through the bottom safe area, and the half-inning and home-away confirmations sit clear of their buttons
- fixed: A narrow team card keeps its name whole when a place badge shares the corner with Follow
- fixed: A failed address lookup no longer ends the server

## 1.1.0 (2026-11-11)

- added: First release on the App Store
