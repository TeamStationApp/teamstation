# UI rules

These are the rules every screen follows, so a new screen looks like the
ones already there. Read them before adding or changing a screen. The shared
pieces they name live in [`src/app/components`](../src/app/components).

## Pickers

### Multi-row pickers are rows, never pills

A choice among more options than fit on one line is a list of rows. Time
zones, months, divisions, teams and cities are all lists of rows. Pills are
never used for them: a wall of pills wrapping onto several lines reads as a
heap of buttons rather than one list to choose from.

A row in a picker has:

- an optional leading tile: a logo, initials or an icon (`Emblem`, or the
  tile in `ListRow`);
- the name, on one line. The one exception is a list whose names may differ only
  past the first line, such as two fields of one long-named venue: a
  `ChoicePage` with `wraps` shows them whole;
- a quieter detail line when there is something worth knowing: a division's
  dates and league, a team's divisions, a time zone's offset and time now;
- a mark on the chosen row (`RadioMark`), never a filled background; immediate
  navigation choices such as Choose Team use a right chevron instead;
- at least 48 points of height, and a hairline divider between rows.

Group search results use the individual-card treatment below instead of shared
row dividers; their identity layout is still a row, never a pill.

A grid of plain cells is a row picker too: the calendar's days and the
month grid. Its cells are text, the chosen one shaded, with no pill shell.

**Exception: a scoring decision's options.** The sheet that asks about a
play (why a runner moved, who made the error) and the question dictation asks
draw each answer as its own gray pill, `DecisionOption` in
`ScoringDecisionSheet`: one tap answers, nothing stays selected, and a row's
hairline is too easy to miss with an eye on the game. The pills stand 1 rem
apart, in one column, or in two for players. The sheet fits them, up to 80% of
the screen, past which they scroll. Their gray is not the green of a primary
action, so none reads as the one to choose.

### Pills are for one row of a few choices

Pills (`SegmentedPill`, `PillTabs`) are for two to four mutually exclusive
choices that sit on a single line and never wrap, such as the event type
(Game, Practice, Other) or a screen's tabs.

The one exception is a draft's Pick history: its strip has All and then a pill
for each team, however many there are, because the product owner asked for it
there. It stays on one line and scrolls sideways.

Every `PillTabs` strip is the glass tab strip: bare labels and one pill that
slides to the selected tab and takes its width. On iOS the pill is
interactive Liquid Glass tinted the strip's green, lifting while it travels or
is held; elsewhere it is the filled green pill. The pill keeps its label
between its two rounded ends (`pillPadding`, half its height), and each label
is centred in a box the pill's height, so selecting a tab never moves its
neighbours. A pill that stands alone as an action is a `PillButton`, which
stays the filled pill.

### A long or searchable picker is a scene of its own

When a picker needs a search field, or holds more than a screenful of rows,
it is its own scene that slides up from the bottom (a full-screen `Modal`
with `animationType="slide"`). The scene has its title and a red **Cancel**
text button at the top. Cancelling changes nothing. Choosing a row closes the
scene and returns the choice. `PickerScene`
(`src/app/components/PickerScene.tsx`) is the frame, which fades with Reduce
Motion; `TeamSelectorScene`, `SeasonPicker` and the time zone picker are the
examples. Such a picker is never a list expanding inside a card on the screen
beneath.

A long list that is only read, such as all of a schedule preview's practice
shortfalls, opens in a `PickerScene` too, from a text button under the few
lines the page has room for. Its rows take no press, and **Cancel** closes it.
It is kept drawn and closed by `visible`, and shows its rows 50 at a time, with
a text button, **Show more**, in a `Reveal` under them while some are left.

A list with no limit, read once the picker is up, is always a scene, however
few rows it has today: a league's seasons (`SeasonPicker`). Its loading, empty
and error states, with Retry, are in the scene. A `ChoiceSheet` is for a few
choices known as it opens.

### A search field floats at the bottom

A search field sits at the bottom of its screen, not the top, so it is under
the thumb and right above the keyboard it opens.

- Use `SearchField` (`src/app/components/SearchField.tsx`), in a
  `SearchFieldDock` (`src/app/screens/SearchFieldDock.tsx`), as Search and
  Add Player do. It floats over the content at the bottom of the screen,
  clear of the tab bar or the home indicator plus 12 points, full width less
  the screen's side margins, on the theme's raised surface with a hairline
  border and a soft shadow. The list scrolls beneath it, ending in a
  `SearchFieldClearance` so the last row can be read.
- Tapped, it takes focus with the cursor showing and rides the keyboard up
  on the keyboard controller, frame by frame, to sit directly above it; the
  screen itself does not move. Dragging the list puts the keyboard away, and
  the field rides it back down.
- In a scene that is a `Modal`, hold the keyboard controller with
  `useKeyboardControllerHeld()` and render the `Modal` only once it is held.
  On Android the controller attaches to a modal's window only if it is on as
  the modal shows; otherwise the dock never rides the keyboard there.
  `PersonSearchScene` is the example, and the frame of a scene that finds
  somebody to add.
- It has a leading `search` icon, placeholder text naming what it searches
  ("Search players"), and a clear button while it holds text.
- The scene's title and red Cancel stay at the top.
- Typing asks the server once it pauses for half a second
  (`useDebouncedValue`), never on every keystroke.
- On a screen with text fields of its own the dock fades out while one of
  them is typed in, since it rides any keyboard and would cover that field.
  Where what it finds stands further down a long page, the page scrolls to it
  as the answer comes. Node administration (`NodeAdministrationScreen`) is
  the example of both; its browser field stays in the page, above what it
  finds.
- In a browser the field sits at the top of its screen instead, under the
  title, with its suggestions directly under it and the results below: a
  browser has no keyboard to rise over and a pointer is not a thumb. The
  Search tab is the example.

Search (`SearchScreen`), Add Player (`AddPlayerScene`), Add players and a
season's Players (`PoolSearch`)
and the screen that finds a group to link (`GroupLinkScreen`: Add existing
division, Join a division and every management relationship) are the examples.
`ScoringPlayerSearchField` (scoring colours, in `ExistingPlayerSheet`) is an
older one, still raised by a `KeyboardAvoidingView`, to move to these the next
time it is changed, as is a screen with a search field at the top.

## Header menus

At window widths below the 60rem content maximum plus a 16rem sidebar, the header's actions live in two small menus rather than as loose icons. The
TeamStation mark opens About TeamStation and features such as Ask Tess, and the
person's picture opens Account and Notifications (and, for a node administrator, Node administration). Each is a `HeaderMenu`: a
dropdown lined up with its button's edge, with a blurred background and a drop
shadow. With no picture and no Tess, as when signed out, the mark opens About
directly. A new header action is a row in one of these, not a new icon in the
bar. In the signed-in app the mark is drawn only on tab roots, so an action that
pushed screens need goes on the picture's menu.

Signed-out users have no sidebar at any width. For signed-in users at that width
and above, navigation occupies a 16rem left sidebar beneath the continuous primary
header, ordered Home, Videos, Schedule, Search, Messages, About TeamStation.
Ask Tess appears at the right of the primary header when available. Tess opens
in her own full-height panel on the right, outside that header, with a resize
divider on her left edge. At narrow widths Tess fills the screen until closed.
The top-left mark has no action. Notifications and its pending indicator sit above
a bottom-pinned account row in the sidebar. For a node administrator, Node
administration sits between them, directly above the account row. The account
row shows the avatar and display name; its whole area opens Account directly.
The header account menu remains available when the sidebar is absent, and for a
node administrator ends with Node administration. Account itself does not offer
it.

## Cards and collections

Use the Home team row (`ListRow`) for group identities: a fixed-size logo or
initials tile on the left, with left-aligned name and details vertically centered
beside it. Omit missing details, including location; never show "Location not set"
in a search result. Let content determine row height. Fewer lines make a shorter
row, down to the logo height plus the row's padding. Keep every logo the same size
and every text column at the same left edge, regardless of the number of lines.

- **Search and other unbounded or infinite scrolling results:** give each item
  its own white (theme card background) card with rounded corners, a subtle border
  and shadow, and space between cards. Do not wrap the whole result list in one
  white card. Discover and Add Team/management-relationship searches use
  `GroupSearchCard`, which wraps the Home row in a single `Card`. This applies to
  team, division and league search results, including additional relationship changes.
- **Static collections on Home and settings screens:** group related people,
  teams, divisions or leagues in one `ListCard`, with padded rows and hairline
  dividers. Relationship lists with independent actions use `ActionList bounded`
  and `GroupRelationshipRow`. Each category may have its own shared card.
  A league's or a division's Teams, including kept placeholder teams, is one
  such collection: keep its heading, count and Add/Create actions outside the
  shared card,
  even when the list is large. An empty collection has no empty card shell.
  `ActionList bounded` keeps the colours its rows read from the theme readable
  on a theme whose card surface matches its canvas text. Only colours read
  inside the list are remapped: a style a screen builds from its own theme, or
  a colour it passes into a row, keeps the outer value, so read it inside the
  card instead, for example through a small child component. A shared card
  built directly from `ListCard`, outside `ActionList`, wraps its contents in
  `CardThemeScope` for the same colours.

Navigation and a trailing action such as Follow remain separate touch targets.
Do not nest the action inside the navigation button. Empty, loading and error
states remain outside the result cards. Editable location fields may still explain
that a location has not been set.

## Buttons

### Icons use shared placement

Use `ButtonIcon` for artwork inside a button or tab, including icon-and-label
buttons and custom vector glyphs. It keeps web artwork in place and centers
native icons. The existing control owns its touch target, accessibility label
and action. Pass custom web text as its child with the matching icon name;
pass vector artwork as a child without a name. Paired input-row icons and
editable/read-only variants use the same placement so their artwork stays
aligned. Leading artwork representing the action of a pressable row, including
field/location selection, attachment open/play and disclosure actions, also uses
`ButtonIcon`. Keep unrelated decorative/status icons on `Icon`. Screens do not add baseline nudges.

For a named native icon, the supplied Text child's family and weight determine
its original layout metrics, not the replacement artwork's stroke weight.
Named native artwork uses the bundled Material Symbols weight or the shared
custom geometry. Web keeps the original Text, including its family and weight.
Use a nameless vector child when a specific custom stroke shape must be retained.

The native gallery checks painted glyph bounds against their circular targets
within one point, at default and large sizes. It derives target geometry from
a separate capture with artwork hidden and rejects ink outside those bounds. Build it with
`TS_ICON_FIXTURE_DIR=<output> node scripts/build-button-icons-native.mjs ios gallery`
(or `android gallery`); use `principal` for the navigation, hero and scoring-control fixture.
A third argument, `device`, builds `ios principal` for a phone instead: an unsigned
`.ipa` of the fixture app id, which Mason's request-only `icon-fixture` workflow signs
with its ad hoc profile and publishes beside the simulator app (variant `simulator`).
The broader screen-fixture gallery is web-only. iOS requires
installed pods and builds a simulator app with bundle ID
`app.teamstation.app.icons` and display name `Icon Fixture`; Android requires the SDK and uses
a local debug keystore. Its separate iconFixture variant uses the host ABI
(arm64-v8a or x86_64; override with TS_ICON_ANDROID_ABI), an `.icons` application
ID suffix, and a separate APK output. It does not replace the normal app or
release APK.

The end-to-end specs run them, through the runner as `e2e/README.md` describes,
with the fixture app's id passed for its kind:
`platform/button-icons/glyph-gallery` (app kinds `button-icons-gallery-ios` and
`button-icons-gallery-android`) checks text advances, glyph centres, disabled
states, action targets and the font-glyph page for replay controls, chevrons
and Text-child scaling cases; `platform/button-icons/glyph-gallery-scaled`
(`manual`) measures the font-glyph page at the default system font scale, waits
while a person sets the device's text size to its largest outside the
accessibility sizes (1.3x on Android, 1.35x on an iPhone), and compares the
painted sizes, including the scaling opt-out, and checks centering and
clipping. Restore the device setting afterward. The principal fixture's controls
are `platform/button-icons/actions-app` (`button-icons-fixture-ios` and
`button-icons-fixture-android`), and the web page with its screen gallery is
`platform/button-icons/actions`, which builds its own page onto the stack.

### Game hero actions stay compact

Order hero actions Score, Record, Coach, DJ, filtering each by its capability
and assigned scorekeeper, videographer, coach, or songkeeper role respectively.
Inherited division/league assignments count; admin privileges and roles implied
by another role do not. This presentation rule does not change authorization.
Coach and DJ use Score's existing scoring availability; DJ also needs device
support. Divide the card's full inner width into four equal slots with the
usual gaps and card margins. Reserve unused slots so fewer actions keep the
same width. Keep a 1.5 rem visible pill, 0.875 rem label and 3 rem touch target;
allow labels to scale down on narrow phones without truncation. Score is blue,
Coach green, DJ dark purple, and Record red.

### Membership and access actions belong in list rows

Whenever a collection lets the user enable or disable, join or leave, add or
revoke, or end a relationship, render a proper list with one row per item.
Use a leading image, initials (a team, league or division on the colour its id gives it, through `GroupEmblem`; a person on the colour their account id gives them, through `PersonEmblem` or `ListRow`'s `person`; every tile's colour is a hash of its entity's unique id, and names choose only the initials) or an appropriate icon when available;
put the name above quieter details in the flexible middle and a compact action
at the right. Use short visible labels such as **Add**, **Leave**, **Revoke** or
**End**, with an accessible label that also names the affected item.

In static collections, separate rows with hairline dividers inside one shared
card. Search results use individual cards as described above. Do not put a
full-width action below the item's name. Keep actions aligned, names readable
and touch targets at least 48 points.
Use green for adding/enabling and red for removing/ending. Destructive actions
open a confirmation modal; opening or cancelling it must not change the item.
Use `ActionRow` and `ActionList` for these collections, with
`GroupRelationshipRow` for groups. Rows that leave while the card is on show
stand in a `MotionListCard` inside `CardThemeScope` instead. Navigation and the destructive action are
separate touch targets. The confirmation names the item and the relationship,
keeps failed writes retryable, blocks duplicate submissions, and ignores a
completion after the user leaves its owning group or person. This includes
ending division participation, disabling invite links, withdrawing invitations
and removing held roles. Existing permission checks and inherited-role rules
remain in force.

### A pill's label sits on its straight run

A fully rounded button, badge, count or tab has semicircular ends, each as
wide as half its height. The first and last glyph must clear those arcs:
horizontal padding is at least half the explicit shell height. Derive the
padding from that height, and check the longest label. A label that would
truncate gets smaller type, a shorter label or its own row; its padding and
touch target stay large enough. Dense tab strips reduce gaps and scroll.

- **One filled button per form.** The primary action (Save, Create) is the
  only filled button of its form. More than one filled pill may appear on one
  screen only when they are in different sections and not back to back. A
  filled pill is a `Button` of kind `primary` (the default) or `dark`, a
  `Button` with a fill `color`, or a `BluePillButton`; the buttons beside it
  are `kind="secondary"` or text.
- **Cancel is centered beneath a primary action.** Use `CancelAction`: blue text
  beneath a red destructive primary, red text otherwise. Header and toolbar Cancels
  retain their header alignment; the team picker places its visible text on the
  right content margin. Cancel is never a filled or pale button.
- **Exception: the roster editor's footer.** Its bar reads Back or Cancel, the
  microphone, Save Rosters. With nothing to cancel, the scorekeeper's sheet shows
  a hollow Back: white text and a chevron in a white outline, with no fill, also
  while pressed. The coach's screen has its own back chevron, so that place stays
  empty there. With changes to discard, both show a red filled Cancel, which
  discards them and stays on the screen. Save Rosters is filled green, and dark
  until there is something to save. All have white text and the same height and
  width, either side of the microphone, and Back and Cancel fade into each other
  in one place.
- **A long label gets smaller type, not a smaller target.** Use
  `Button small`, which keeps the 48-point height.

## Explain a choice where it is made

### Use action language when no invitation is needed

When current permissions show the person can supply all required approvals,
use **Save**, **Add** or **Create Game**, as appropriate, and apply those
available approvals on submission. Do not ask for a separate approval toggle.
Use invitation/request wording when somebody else's consent is still needed.
The server's final result decides what happened: an accepted action returns to
the relevant connection or created item and shows a detailed success toast for
five seconds. Do not route it to a sent/approved notification. A pending request
keeps its pending flow. This also applies when submitting an older request
again: use neutral action language, apply currently available approvals and
route by the actual result. Cancel and failed writes show no success confirmation.

When a screen cannot offer a choice, say why in a sentence near the action
it affects, instead of a control that does nothing. A team page's Create
Game says above Save that its games are always scrimmages or exhibitions,
and that games counting for standings are created from the division.

## Access warnings

Use `WarningSheet` for a blocked action with a path to gaining access. It is a
solid yellow bottom sheet in every theme, with dark readable text, rounded top
corners and a slight shadow. Its single primary action is a content-width blue
pill centered at the bottom; dismiss through the close control or backdrop.
Keep available content visible behind the sheet. Game video restrictions keep
the main poster, camera choices and highlight thumbnails visible. Open the
warning only on a playback attempt, and never load restricted video sources.
Signed-out viewers see Log in / Sign up; signed-in nonmembers can request
membership in one participating team, subject to administrator approval.

A scan that cannot be read uses the same sheet: Share Lineup's scan step
raises it over the camera for a QR code that is not a GameChanger lineup or a
camera the app may not use, with Scan Again as its action.

Stats restrictions use the same message and blue login/membership action inline
under the public stats (the inning box score or team division performance). Do not
open a warning modal for stats. Keep team selection, request errors and pending
confirmation inline too; signing in returns to the same stats tab.

## A table wider than the reading column

A table with more columns than the reading column holds may go on past it, to
the right, while everything else on the page keeps the column's width. It
grows only as far as its columns need, and no farther than the pane's edge less
the column's own side margin (`useRoomBesideColumn` and `useColumnSide` in
`Screen.tsx`). What still does not fit scrolls sideways inside the table, never
the page. A column that can be hidden counts while it is hidden, so showing it
moves nothing else. The draft's player table is the example; at phone width
there is no room beside the column and the table is as wide as the rest.

## Text in compact table cells

Use `TickerText` when a single-line identity must fit a fixed table column.
It pans only overflowing text, pauses at both ends, respects reduced motion,
and exposes one complete accessible label. Names and affiliated teams in
umpire assignment cells use this component. Ordinary descriptive table cells
use two-line wrapping instead.
