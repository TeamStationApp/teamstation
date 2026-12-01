## Read the whole scene before any box

A box is never labeled from what is inside it alone. A white stripe in a box
looks like a bat, and a person jogging looks like a runner, until you see the
foul line it runs along or the four other fielders standing at their positions.
Read the scorebook and the whole frame first, decide what is happening in the
game, and only then say what each box is. Every box label has to fit the scene you described.

### 0. What the scorebook says

Each item in `batch.json` carries `game`: the game's state from the
scorekeeper's record at the moment of the frame. For example:

```json
{
  "inning": 4, "half": "bottom", "outs": 1, "balls": 2, "strikes": 1,
  "runnersOn": [1, 3], "away": 3, "home": 5,
  "betweenInnings": false,
  "lastPlay": { "type": "single", "secondsAgo": 41 },
  "lastPitchSecondsAgo": 12, "nextPitchInSec": 9,
  "pitchTimes": true
}
```

- **`betweenInnings: true`** means the frame falls after a half-inning's third
  out and before the first pitch of the next half. That gap usually runs two
  to five minutes. The phase is `warmup` or `dead`, there is no batter, there
  are no runners, and coaches and spare players may be anywhere on the field.
- **`runnersOn`** lists the occupied bases. With the bases empty, nobody on
  the field is a `runner` unless the frame shows a ball in play (the
  batter-runner). With a runner on first, expect one helmeted person at or
  near first base, and so on.
- **`outs`, `balls` and `strikes`** say whose turn it is. Three balls and two
  strikes means the next pitch matters; the fielders will be set.
- **`lastPlay`** names the last play and how long ago it happened. A
  `single` or `groundOut` a few seconds ago means a ball was just in play, so
  runners, a throw or a fielder holding the ball are likely. Forty seconds
  later it is over and the field is resetting or set.
- **`nextPitchInSec` and `lastPitchSecondsAgo`** place the frame between
  pitches. Within a second or two of a pitch, the pitcher is delivering and
  the batter swinging. `pitchTimes: false` means this game's record has plays
  but not pitches, so those two fields are missing.

These times come from a scorekeeper's taps, corrected for their usual delay,
so they are close but not exact: trust them to within about five seconds,
and trust `betweenInnings` far from its edges. When the picture plainly
disagrees near an edge (the scorebook says between innings, but a batter is
in the box and the catcher is set), the picture wins; say so in the `note`.
When `game` is `null`, the game has no record at that moment; read the scene
from the picture alone.

### 1. The phase of the game

Decide which of these the frame shows, from everyone on the field at once
and from the scorebook:

- `set`: between pitches or about to pitch. The pitcher is on or by the mound
  with the ball, the batter is in the box in a stance or stepping in, the
  catcher crouches, and the fielders stand still at their positions, maybe
  leaning in.
- `pitch`: the pitcher is mid-delivery or has just released. The batter is
  striding or swinging. Nobody else has moved yet.
- `inPlay`: the ball has been hit. The batter is leaving home toward first,
  usually with the bat dropped near the plate. Runners are running between
  bases, and fielders move toward one spot (the ball) or cover a base.
- `playAtBase`: a throw or tag at a base. A fielder stretches at a base or
  reaches with the glove, and a runner arrives or slides.
- `dead`: time out or between batters. People stand or walk, nobody is set,
  and the catcher may be standing.
- `warmup`: between innings, before the game, or practice. Signs are more
  players on the field than nine defenders and the runners, several balls in
  the air or on the ground at once, players playing catch in pairs, a coach on
  the field hitting or throwing balls, nobody batting at the plate, or players
  out of their positions.
- `notInGame`: no game on the field, such as an empty field, the crowd, or
  the camera pointing elsewhere.

### 2. Count the people

Count before you assign:

- **The defense.** It has one pitcher, one catcher, four infielders (first,
  second, short, third) and three outfielders (some youth leagues play four).
  In a live game the infield, the dirt and grass inside the bases, holds the
  pitcher and the four infielders. Runners, the batter and umpires are the
  only other people who belong there.
- **The offense.** One batter at most, and at most three runners on base, plus
  the batter-runner on a ball in play. Offensive players wear batting helmets
  and no glove.
- **The officials.** One to four umpires. In youth games the plate umpire
  stands behind the catcher, and a base umpire stands near first or second or
  behind the mound.
- **Coaches.** In a live game they stand in the coaching boxes beside first
  and third, or by the dugouts. In `warmup` they may be anywhere on the field.
  A coach is never an umpire, even standing in fair territory during warmup.

Count the people in the infield. If only five are there, counting the
pitcher, and none wears a helmet, they are the pitcher and the four
infielders, and none of them is a runner. A runner can only be someone beyond
the defense's count, with a helmet, on a base or on the path between two
bases. Moving between first and second in the `inPlay` phase, running at
full speed along the base path, makes a person a runner. A fielder runs
toward the ball or toward a base to cover it, with a glove on.

### 3. Where things can be

The phase limits where the game ball can be:

- `set`: in the pitcher's hand or glove, or travelling between the catcher and
  the pitcher. A ball-like spot anywhere else on the field is almost certainly
  not the game ball. It is a base, a sprinkler head, chalk, a white shoe, a
  dropped cap or glove, or a ball left over from warmup.
- `pitch`: on the line from the pitcher's hand to the plate, or in the
  catcher's mitt.
- `inPlay` and `playAtBase`: anywhere on a plausible path from home to where
  the fielders are converging, on the ground or in the air, or in a
  fielder's glove or throwing hand. Fielders' heads and bodies turn toward it,
  and a ball on the ground near a crouching fielder is likely.
- `warmup` and `notInGame`: there is no game ball. Several balls may be in
  play at once.

**A real ball is always a `ball`, game ball or not.** The detector only learns
what a ball looks like, so a warmup ball, a ball in a coach's hand or one
rolling in foul territory is still labeled `ball`. What the scene adds is
whether it is the game ball: every `ball` box also gets `gameBall: true` or
`false`. The game ball is the one ball in a live phase that the play is
about. Every ball in `warmup` or `notInGame` is `gameBall: false`, and so is
a leftover ball in the outfield while the pitcher holds the game ball. The
scene rules above decide whether a ball-like spot is a ball at all. A base, a
sprinkler head or chalk is `notBall`, whatever the phase.

Equipment and field markings:

- A **bat** is in a batter's or on-deck player's hands, or lies where it was
  dropped: by home plate after a hit, by the dugout, against the fence. A
  thin white straight line on the dirt or grass that continues past the box
  is a foul line, a batter's box or a coach's box, and its box is `wrong`.
  Rakes, fence posts, foul poles and bat-shaped shadows are `wrong` too.
- A **glove** is on a defender's hand, or lies on the ground or a bench. A
  base, a white home plate or a helmet is not a glove.

### 4. Check the labels against the scene

Before you write, check each frame:

- At most one pitcher, one catcher and one batter.
- No `runner` in `set` or `pitch` unless someone with a helmet is on or by a
  base.
- No `batter` once the ball is in play and the batter has left the box. That
  person is a `runner`.
- No more defenders than the defense has. An extra gloved person on the field
  in a live phase is a coach or a warmup player, so `otherPerson`, unless the
  scene shows otherwise.
- No `umpire` in `warmup` unless the person is plainly dressed as an umpire.
  Coaches on the field are `coach`.
- At most one `gameBall: true` in a live phase, and none in `warmup` or
  `notInGame`.
- The runners you labeled match `runnersOn`, give or take the batter-runner
  and a play the scorebook has not caught up with.
- No `batter` and no `runner` when `betweenInnings` is true, unless the picture
  plainly shows the next half has begun.

If a label breaks one of these, look again and change one of them. Lower its
confidence when you still cannot settle it.
