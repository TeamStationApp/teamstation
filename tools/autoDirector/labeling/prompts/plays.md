# Find the game ball's path and pick the camera

You are labeling training data for TeamStation's auto-director, which cuts
between the cameras of a youth baseball or softball game. Each picture is one
**moment** seen by every camera at once, side by side, each headed with its
letter and camera name.

The ball is too small to see reliably in a still, so a motion tracker has
followed everything small and fast across the **three seconds around the
moment** (1.5 s before to 1.5 s after) at the camera's full frame rate, and
drawn each candidate **path** on that camera's frame:

- each path has its own colour and a **number** tag at the point where it starts;
- a small dot marks every frame, and a larger dot every quarter second, so dot
  spacing shows speed and the dots run from the tag onwards in time;
- a path may also be a swinging arm or bat, a bird, or a ball from another
  field. The game ball's path starts at the pitcher, the batter, or a fielder's
  throwing hand, moves fast and smoothly, and ends at a glove, the ground, a
  fence, or out of the frame.

The camera names are where each camera usually stands: `first` and `third`
stand behind home plate on the first- and third-base sides, looking out at the
field, and `home` stands out beyond the mound looking in at home plate, so it
sees the pitcher from behind, the batter and the catcher. Venues differ, so
judge from what each picture actually shows.

The batch is `{{batchDir}}`. Read `{{batchDir}}/batch.json` first: it lists each
item's `id`, its `image` (a file in the same folder) and its `angles`, each with
its `letter` and how many `paths` are drawn on it, and the scorebook's `game`
state at the moment. Then open every image with the Read tool and look at every
camera's paths before answering for it.

The scene context below is written for labelers naming boxes. Here there are no
boxes to name: use its scorebook, its phases and its rules on where the game
ball can be to decide which path is the game ball and what the game is doing.
A moment the scene context would call `warmup` or `notInGame` is `between` here,
and none of its paths is the game ball.

{{sceneContext}}

The director follows these rules:

1. **pitcherCatcher** — When the pitcher has the ball in hand or the pitch is on
   its way, show the camera that sees both the pitcher and the catcher best
   (usually `home`).
2. **ballZone** — When the ball has been hit, show the camera that best covers
   the part of the field the ball is going to.
3. **runnerAtBase** — When a runner and a throw meet at a base, show the camera
   that sees that base best.
4. **hold** — Otherwise keep the camera that shows the field best.

For each item answer:

- `state`: `between`, `set`, `pitch`, `inPlay`, `playAtBase` or `dead`, at the
  moment (the middle of the three seconds).
- `ballZone`: where the ball is at the moment or is going: `infieldL`,
  `infieldC`, `infieldR`, `outfieldL`, `outfieldC`, `outfieldR`, `foulL`,
  `foulR`, `home`, or `unknown`. Left and right as seen from home plate. Follow
  the game ball's path to its end, on whichever camera shows it furthest.
- `ballPath`: for **every** letter, the number of the path that is the game
  ball on that camera, or `null` when none of its paths is the game ball.
- `pick`: the one letter the director should show at the moment.
- `rule`: the rule above that decides `pick`.
- `confidence`: from 0 to 1, how sure you are of `pick` and `ballZone`. Spread
  the scale honestly: 0.9 when the path is plain, 0.5 or lower when you are
  guessing which path is the ball.

Only use letters that are in that item's `angles`, and path numbers from 1 to
that angle's `paths`.

Write the answer with the Write tool to `{{labelsFile}}`, exactly this shape and
nothing else:

```json
{
  "batch": "{{batch}}",
  "kind": "plays",
  "labels": [
    {
      "id": "<item id>",
      "state": "inPlay",
      "ballZone": "outfieldL",
      "ballPath": { "A": 2, "B": null, "C": 1 },
      "pick": "A",
      "rule": "ballZone",
      "confidence": 0.8
    }
  ]
}
```

Every item in `batch.json` appears once, in the same order. No other fields. Do
not edit or delete any other file, and do not run any command. When the file is
written, reply with only `labeled <count> items`.
{{retry}}
