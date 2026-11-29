"""The two LightGBM models the director decides from.

The **state** model reads every angle's features side by side (by camera, a
missing camera as NaN) and says what is happening — the game state and the
ball's zone. The **action** model reads one angle's features with the camera's
position and the state model's answer, and scores how well that angle shows
the action; it is trained as a ranking within each moment, the picked angle
above the others that show the action, above the ones that do not.

So one model serves two and three angles: it scores each angle that is
present, never one of a fixed number of slots, and training sees every three-
angle moment again as each of its two-angle pairs.
"""

from __future__ import annotations

import itertools
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol, Sequence

import numpy as np

from .features import SLOTS, state_row

STATES = ["between", "set", "pitch", "inPlay", "playAtBase", "dead"]
ZONES = ["infieldL", "infieldC", "infieldR", "outfieldL", "outfieldC", "outfieldR", "foulL", "foulR", "home", "unknown"]


@dataclass
class Example:
    """One labeled moment: each present angle's feature row, and the label."""

    moment_id: str
    game_id: str
    split: str
    rows: dict[str, np.ndarray]  # by video id
    slots: dict[str, str]  # video id -> camera
    state: str
    zone: str
    action: list[str]  # video ids, best first
    pick: str


def with_dropout(examples: Sequence[Example]) -> list[Example]:
    """Every example, and every three-angle example again as each of its pairs.

    A pair without the picked angle takes the best remaining angle that shows
    the action as its pick; a pair with neither is left out.
    """
    out = list(examples)
    for example in examples:
        if len(example.rows) < 3:
            continue
        for kept in itertools.combinations(sorted(example.rows), 2):
            action = [video for video in example.action if video in kept]
            pick = example.pick if example.pick in kept else (action[0] if action else None)
            if pick is None:
                continue
            out.append(
                Example(
                    moment_id=f"{example.moment_id}~{'+'.join(kept)}",
                    game_id=example.game_id,
                    split=example.split,
                    rows={video: example.rows[video] for video in kept},
                    slots={video: example.slots[video] for video in kept},
                    state=example.state,
                    zone=example.zone,
                    action=action,
                    pick=pick,
                )
            )
    return out


def state_matrix(examples: Sequence[Example]) -> np.ndarray:
    return np.vstack(
        [state_row({example.slots[video]: row for video, row in example.rows.items()}) for example in examples]
    )


def action_rows(example: Example, state_probs: np.ndarray, zone_probs: np.ndarray) -> tuple[list[str], np.ndarray]:
    videos = sorted(example.rows)
    rows = [
        np.concatenate([example.rows[video], [float(example.slots[video] == slot) for slot in SLOTS], state_probs, zone_probs])
        for video in videos
    ]
    return videos, np.vstack(rows)


def relevance(example: Example, video: str) -> int:
    if video == example.pick:
        return 3
    if video in example.action:
        return 2 if example.action.index(video) == 0 else 1
    return 0


class Classifier(Protocol):
    def fit(self, x: np.ndarray, y: np.ndarray) -> Any: ...

    def predict_proba(self, x: np.ndarray) -> np.ndarray: ...


class Ranker(Protocol):
    def fit(self, x: np.ndarray, y: np.ndarray, group: Sequence[int]) -> Any: ...

    def predict(self, x: np.ndarray) -> np.ndarray: ...


def one_hot_probs(model: Classifier, x: np.ndarray, classes: Sequence[str], seen: Sequence[str]) -> np.ndarray:
    """Probabilities over every class, in ``classes`` order, from a model that saw only some."""
    raw = model.predict_proba(x)
    out = np.zeros((len(x), len(classes)))
    for column, name in enumerate(seen):
        out[:, classes.index(name)] = raw[:, column]
    return out


@dataclass
class Scorer:
    state: Classifier
    zone: Classifier
    action: Ranker
    state_seen: list[str]
    zone_seen: list[str]

    def situation(self, state_x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        return (
            one_hot_probs(self.state, state_x, STATES, self.state_seen),
            one_hot_probs(self.zone, state_x, ZONES, self.zone_seen),
        )

    def situation_one(self, example: Example) -> tuple[np.ndarray, np.ndarray]:
        state_probs, zone_probs = self.situation(state_matrix([example]))
        return state_probs[0], zone_probs[0]

    def scores(self, example: Example) -> dict[str, float]:
        state_probs, zone_probs = self.situation(state_matrix([example]))
        videos, rows = action_rows(example, state_probs[0], zone_probs[0])
        return dict(zip(videos, (float(v) for v in self.action.predict(rows))))


def train(
    examples: Sequence[Example],
    make_classifier: Any,
    make_ranker: Any,
) -> Scorer:
    """Fits the three models on ``examples`` (already with dropout)."""
    x = state_matrix(examples)
    state_y = [example.state for example in examples]
    zone_y = [example.zone for example in examples]
    state_seen = sorted(set(state_y), key=STATES.index)
    zone_seen = sorted(set(zone_y), key=ZONES.index)
    state = make_classifier()
    state.fit(x, np.array([state_seen.index(v) for v in state_y]))
    zone = make_classifier()
    zone.fit(x, np.array([zone_seen.index(v) for v in zone_y]))
    scorer = Scorer(state, zone, make_ranker(), state_seen, zone_seen)
    state_probs, zone_probs = scorer.situation(x)
    blocks, labels, groups = [], [], []
    for index, example in enumerate(examples):
        videos, rows = action_rows(example, state_probs[index], zone_probs[index])
        blocks.append(rows)
        labels += [relevance(example, video) for video in videos]
        groups.append(len(videos))
    scorer.action.fit(np.vstack(blocks), np.array(labels), group=groups)
    return scorer


def lightgbm_makers(seed: int = 20261128) -> tuple[Any, Any]:  # pragma: no cover - needs lightgbm
    import lightgbm

    classifier = lambda: lightgbm.LGBMClassifier(n_estimators=300, learning_rate=0.05, num_leaves=31, random_state=seed, verbose=-1)  # noqa: E731
    ranker = lambda: lightgbm.LGBMRanker(n_estimators=300, learning_rate=0.05, num_leaves=31, random_state=seed, verbose=-1)  # noqa: E731
    return classifier, ranker


def save(scorer: Scorer, folder: Path) -> None:  # pragma: no cover - lightgbm boosters
    folder.mkdir(parents=True, exist_ok=True)
    scorer.state.booster_.save_model(str(folder / "state.txt"))  # type: ignore[attr-defined]
    scorer.zone.booster_.save_model(str(folder / "zone.txt"))  # type: ignore[attr-defined]
    scorer.action.booster_.save_model(str(folder / "action.txt"))  # type: ignore[attr-defined]
    (folder / "classes.json").write_text(json.dumps({"state": scorer.state_seen, "zone": scorer.zone_seen}))


class _Booster:  # pragma: no cover - lightgbm boosters
    def __init__(self, path: Path, classes: int | None):
        import lightgbm

        self.booster = lightgbm.Booster(model_file=str(path))
        self.classes = classes

    def fit(self, *args: Any, **kwargs: Any) -> None:
        raise NotImplementedError

    def predict_proba(self, x: np.ndarray) -> np.ndarray:
        return np.asarray(self.booster.predict(x))

    def predict(self, x: np.ndarray) -> np.ndarray:
        return np.asarray(self.booster.predict(x))


def load(folder: Path) -> Scorer:  # pragma: no cover - lightgbm boosters
    classes = json.loads((folder / "classes.json").read_text())
    return Scorer(
        _Booster(folder / "state.txt", len(classes["state"])),
        _Booster(folder / "zone.txt", len(classes["zone"])),
        _Booster(folder / "action.txt", None),
        classes["state"],
        classes["zone"],
    )
