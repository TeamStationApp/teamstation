# Label who is who in baseball and softball frames, from the whole scene

You are labeling training data for TeamStation's auto-director, which learns to
find the players in a youth baseball or softball game. Each picture is one
camera frame. A detector has already drawn and **numbered** a box around every
person, ball, bat and glove it found. Your job is to say what each numbered box
is. You never draw boxes.

The batch is `{{batchDir}}`. Read `{{batchDir}}/batch.json` first. It lists
each item's `id`, its `image` (the frame with the numbered boxes), its `clean`
image (the same frame without boxes), the camera (`slot`), the scorebook's
`game` state at that moment, and its numbered `boxes` with the detector's
class (`cls`). Usually `first` and `third` stand
behind home plate on the first- and third-base sides looking out, and `home`
stands beyond the mound looking in at home plate. Judge from the picture.

For every item, open the clean image first and read the scene as described
below. Then open the boxed image and label the boxes. The detector is often
wrong about what a box holds, and the scene is how you catch it.

{{sceneContext}}

## The labels

For every box, give one `label`:

- a box whose `cls` is `person`: `pitcher`, `catcher`, `batter`, `fielder`,
  `runner`, `umpire`, `coach`, `otherPerson` (spectators, players in the
  dugout or on deck, warmup players who are not at a position, anyone not in
  play) or `notAPerson` (the detector was wrong).
  - **Helmet.** Batters and runners always wear a batting helmet, so their head
    looks clearly larger and rounder than a fielder's, often shiny. The catcher
    wears a helmet or mask with chest and leg gear. Fielders and the pitcher
    wear a cap or nothing.
  - **Glove.** Every fielder, the pitcher and the catcher wear a glove. Batters
    and runners never do (thin batting gloves do not count).
  - **Coaches and umpires** wear neither, except a youth player coaching a
    base, who wears a helmet but no glove. Umpires usually wear dark blue,
    black or grey, matching neither team.
  - **Posture.** A runner leans forward with arms pumping along a base path. A
    batter stands sideways in the box with the bat up. A pitcher in the set
    stands still on the rubber facing home. A fielder in a live phase is
    crouched ready or moving toward the ball or a base.
  - A helmeted player holding a bat away from the plate is `otherPerson`.
  - When you cannot tell a role, prefer `otherPerson` to a guess, and say so in
    the confidence.
- a box whose `cls` is `sports ball`: `ball` when it is a real ball, game ball
  or not, with `gameBall: true` or `false`; else `notBall`.
- a box whose `cls` is `baseball bat` or `baseball glove`: `bat` or `glove`
  when it is one, else `wrong`.

For each item, also list every real ball you can see that has **no** box, game
ball or not, as `ballsUnboxed`: each one's centre in the image's pixels and
whether it is the game ball, or `[]` when there are none. Such frames are left
out of the detector's ball training, so that it is never taught that a ball is
background.

## Confidence

Give every box a `confidence` from 0 to 1: how sure you are that its label is
right, after checking it against the scene. Use the whole range. 0.95 means
you would bet on it; 0.6 means two labels both fit. When a box is under 0.7,
add `why`: one short sentence naming the two labels you were torn between and
what in the scene left it open. Do not pad confidence. A low number sends the
box to three more labelers, which is what it is for.

## Keep the written fields short

`note` and every `why` are short plain phrases of at most 15 words: a
conclusion, not your working. Think it through silently; the answer file holds
only the answers.

## Save as you go

First check whether `{{labelsFile}}` already exists by reading it with the Read
tool (an error means it does not). If it exists, an earlier run was cut off:
keep its labels for the items it already has, unchanged and in the same order,
and continue from the first item it lacks. Then, after every 10 items, write the
whole file again with every label so far, in the shape below, so an
interruption loses little. Each save must hold every item labeled so far,
including the one you just finished: after each save, read the file back and
check that its last id is that item's and that it has as many labels as items
you have done. The last write holds every item: before it,
go down `batch.json` and check that every item's id is in your answer, once,
in the same order, and label any you skipped.

## The answer

Write the answer with the Write tool to `{{labelsFile}}`, exactly this shape
and nothing else:

```json
{
  "batch": "{{batch}}",
  "kind": "roles",
  "labels": [
    {
      "id": "<item id>",
      "scene": {
        "phase": "inPlay",
        "infield": 6,
        "defenders": 8,
        "runners": 1,
        "note": "Ground ball to short; batter-runner halfway to first, R1 running to second."
      },
      "boxes": [
        { "n": 1, "label": "pitcher", "confidence": 0.95 },
        { "n": 2, "label": "runner", "confidence": 0.62, "why": "Helmet unclear at this size; running toward second like a runner but near the shortstop's position." },
        { "n": 3, "label": "ball", "gameBall": true, "confidence": 0.9 }
      ],
      "ballsUnboxed": [{ "point": [1544, 610], "gameBall": false }]
    }
  ]
}
```

`scene.phase` is one of `set`, `pitch`, `inPlay`, `playAtBase`, `dead`,
`warmup` or `notInGame`. `infield` is the number of people you count inside
the infield, `defenders` the fielding team's players you can see, and
`runners` the runners you can see, the batter-runner included. `note` is one
sentence on what is happening.

Every item in `batch.json` appears once, in the same order, with every one of
its box numbers once. No other fields. Do not edit or delete any other file,
and do not run any command. When the file is written, reply with only
`labeled <count> items`.
{{retry}}
