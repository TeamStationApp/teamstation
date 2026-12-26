#pragma once

#include <functional>
#include <string>
#include <utility>
#include <vector>

#include "Engine.h"

// One week of a practice build, solved with HiGHS. TypeScript keeps the
// calendars (src/common/practiceScheduler/buildPractices.ts) and sends each
// week as the slots its teams may take (`PracticeWeekRequest`,
// src/common/practiceScheduler/wire.ts); this places them. What matters more
// is settled first, each settled value then held by an equality row:
//
//   1. the most practices;
//   2. the fewest over other leagues' bookings;
//   3. for each priority level, from the highest: the most on fields of that
//      level or higher (`priorityLevels`, at most six);
//   4. the least cost of the teams' preferred times;
//   5. the fewest teams sharing a slot, then the least cost of leaving each
//      team's usual slot, or of repeating times where teams rotate.
//
// Each is at most one solve, and none where the week's placement so far
// already meets a bound no placement can pass: the week is first placed team
// by team, each making room by moving a practice or two of others.
namespace teamstation::scheduler {

struct PracticeSlot {
  int field = 0;
  Instant start = 0;
  Instant end = 0;
  // How many more teams it takes.
  int room = 1;
  // A published practice of the division already holds it, so the field is
  // its own and every team placed here joins.
  bool joined = false;
  // Over another league's booking.
  bool soft = false;
  // Its field's priority level for its division, 0 the highest; -1 for a
  // number that competes with none.
  int level = -1;
};

struct PracticeChoice {
  int slot = 0;
  // The local days it takes, one for each time zone of the team's divisions.
  std::vector<int> days;
  int preference = 0;
  int habit = 0;
};

// What one team of a division still wants in one part of the week.
struct PracticeDemand {
  int team = 0;
  int coach = -1;
  int wanted = 0;
  // In the week's order: by date, time and field.
  std::vector<PracticeChoice> choices;
};

// For each demand, the indexes of the choices it takes.
using PracticePlan = std::vector<std::vector<int>>;

struct PracticeWeek {
  std::vector<PracticeSlot> slots;
  // In the week's turn: of two teams that tie, the earlier is placed.
  std::vector<PracticeDemand> demands;
  int levels = 0;
  // How long its solves may take.
  double limitMs = 0;
  // Where a week stopped at its limit carries on: the first stage not
  // settled, and what it had placed.
  int stage = 0;
  PracticePlan start;
};

struct PracticeAnswer {
  PracticePlan chosen;
  // The first stage not settled; past the last when all are.
  int stage = 0;
  bool limited = false;
  int solves = 0;
};

// The stages of a week with this many priority levels.
int practiceStages(int levels);

// Places a week; `now` in milliseconds, a steady clock by default. Throws
// Failure.
PracticeAnswer placePractices(const PracticeWeek& week, const Solver& solve,
                              std::function<double()> now = {});

// The same as JSON, for a request; never throws.
std::string solvePracticeWeek(const std::string& request);
// The same, stopped with the `canceled` failure once `cancel` is set.
std::string solvePracticeWeek(const std::string& request, const std::atomic<bool>& cancel);

}  // namespace teamstation::scheduler
