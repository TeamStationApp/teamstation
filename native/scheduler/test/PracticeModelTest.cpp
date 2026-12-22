// One week of practices: the stages in their order, the rules of fields,
// teams and head coaches, the week's turn, the time limit and the JSON the
// bindings pass, with HiGHS and with stand-in solvers.
#include <algorithm>
#include <atomic>
#include <set>
#include <string>
#include <vector>

#include "Highs.h"
#include "PracticeModel.h"
#include "doctest.h"

using namespace teamstation::scheduler;

namespace {

constexpr Instant kHour = 3600000;

// A slot of `field` from one hour of the week to another.
PracticeSlot slot(int field, int from, int until, int level = -1) {
  PracticeSlot out;
  out.field = field;
  out.start = from * kHour;
  out.end = until * kHour;
  out.level = level;
  return out;
}

// A choice of a slot on the day it falls on, 24 hours to a day.
PracticeChoice choice(const PracticeWeek& week, int slot, int preference = 0, int habit = 0) {
  return {slot, {static_cast<int>(week.slots[slot].start / (24 * kHour))}, preference, habit};
}

PracticeDemand demand(int team, int wanted, std::vector<PracticeChoice> choices, int coach = -1) {
  return {team, coach, wanted, std::move(choices)};
}

PracticeWeek weekOf(std::vector<PracticeSlot> slots, int levels = 0) {
  PracticeWeek week;
  week.slots = std::move(slots);
  week.levels = levels;
  week.limitMs = 60000;
  return week;
}

PracticeAnswer place(const PracticeWeek& week) {
  const PracticeAnswer answer = placePractices(week, highsSolver(0));
  Highs::resetGlobalScheduler(true);
  CHECK_FALSE(answer.limited);
  CHECK(answer.stage == practiceStages(week.levels));
  CHECK(answer.solves <= practiceStages(week.levels));
  return answer;
}

// The slots each demand was given, in the week's order.
std::vector<std::vector<int>> slotsOf(const PracticeWeek& week, const PracticeAnswer& answer) {
  std::vector<std::vector<int>> out;
  for (size_t d = 0; d < week.demands.size(); ++d) {
    std::vector<int>& taken = out.emplace_back();
    for (const int index : answer.chosen[d]) taken.push_back(week.demands[d].choices[index].slot);
    std::sort(taken.begin(), taken.end());
  }
  return out;
}

using Slots = std::vector<std::vector<int>>;

// Four teams for four slots, each taking its best in turn until the last has
// none: it takes two moves, one after the other, to make room for it, which
// only a solve finds.
PracticeWeek contested() {
  PracticeWeek week =
      weekOf({slot(0, 17, 18), slot(1, 17, 18), slot(2, 17, 18), slot(3, 17, 18)});
  week.demands = {demand(0, 1, {choice(week, 0), choice(week, 1)}),
                  demand(1, 1, {choice(week, 1), choice(week, 2)}),
                  demand(2, 1, {choice(week, 3), choice(week, 1)}),
                  demand(3, 1, {choice(week, 0), choice(week, 3)})};
  return week;
}

int placed(const PracticeAnswer& answer) {
  size_t total = 0;
  for (const auto& chosen : answer.chosen) total += chosen.size();
  return static_cast<int>(total);
}

}  // namespace

TEST_CASE("a team leaves its highest-priority field when only that places another's practice") {
  PracticeWeek week = weekOf({slot(0, 17, 18, 0), slot(1, 17, 18, 1), slot(2, 17, 18, 1)}, 2);
  week.demands = {demand(0, 1, {choice(week, 0), choice(week, 1)}),
                  demand(1, 1, {choice(week, 0), choice(week, 2)}),
                  demand(2, 1, {choice(week, 0), choice(week, 2)})};
  const PracticeAnswer answer = place(week);
  CHECK(placed(answer) == 3);
  CHECK(slotsOf(week, answer)[0] == std::vector<int>{1});
}

TEST_CASE("a solve places what no single move makes room for") {
  const PracticeAnswer answer = place(contested());
  CHECK(placed(answer) == 4);
  CHECK(answer.solves == 1);
}

TEST_CASE("a team's practice moves another of its own aside") {
  // Weeks of teams with two or three practices each, every field short of
  // time: making room for one often moves the same team's next one.
  for (unsigned seed = 1; seed <= 60; ++seed) {
    unsigned state = seed;
    const auto below = [&state](int most) {
      state = state * 1103515245u + 12345u;
      return static_cast<int>((state >> 16) % static_cast<unsigned>(most));
    };
    std::vector<PracticeSlot> slots;
    for (int day = 0; day < 4; ++day)
      for (int field = 0; field < 3; ++field)
        slots.push_back(slot(field, day * 24 + 17, day * 24 + 18, below(3)));
    PracticeWeek week = weekOf(slots, 3);
    for (int team = 0; team < 5; ++team) {
      std::vector<PracticeChoice> choices;
      for (int s = 0; s < static_cast<int>(slots.size()); ++s)
        if (below(3) > 0) choices.push_back(choice(week, s, below(2)));
      week.demands.push_back(demand(team, 2 + below(2), choices));
    }
    CAPTURE(seed);
    const PracticeAnswer answer = place(week);
    std::set<int> used;
    for (size_t d = 0; d < week.demands.size(); ++d) {
      std::set<int> days;
      for (const int index : answer.chosen[d]) {
        const PracticeChoice& taken = week.demands[d].choices[index];
        CHECK(used.insert(taken.slot).second);
        CHECK(days.insert(taken.days.front()).second);
      }
      CHECK(static_cast<int>(days.size()) <= week.demands[d].wanted);
    }
  }
}

TEST_CASE("a practice goes over another league's booking only when no free time is left") {
  PracticeWeek week = weekOf({slot(0, 17, 18), slot(0, 18, 19)});
  week.slots[0].soft = true;
  week.demands = {demand(0, 1, {choice(week, 0), choice(week, 1)})};
  CHECK(slotsOf(week, place(week)) == Slots{{1}});
  week.demands.push_back(demand(1, 1, {choice(week, 0), choice(week, 1)}));
  CHECK(slotsOf(week, place(week)) == Slots{{1}, {0}});
  // A team that could stay clear of the booking makes room for one that
  // could not, though its habit is the other slot.
  PracticeWeek moved = weekOf({slot(0, 17, 18), slot(1, 17, 18), slot(2, 17, 18)});
  moved.slots[0].soft = true;
  moved.demands = {demand(0, 1, {choice(moved, 1), choice(moved, 2, 0, 5)}),
                   demand(1, 1, {choice(moved, 0), choice(moved, 1)})};
  CHECK(slotsOf(moved, place(moved)) == Slots{{2}, {1}});
}

TEST_CASE("the higher-numbered division has the field, and priority beats preferred times") {
  // The first team in turn has the lower number on the first field; both
  // prefer it.
  PracticeWeek week = weekOf({slot(0, 17, 18, 1), slot(1, 17, 18), slot(0, 17, 18, 0)}, 2);
  week.demands = {demand(0, 1, {choice(week, 0), choice(week, 1, 2)}),
                  demand(1, 1, {choice(week, 1), choice(week, 2, 2)})};
  CHECK(slotsOf(week, place(week)) == Slots{{1}, {2}});
  // At one priority the preferred day wins.
  PracticeWeek equal = weekOf({slot(0, 17, 18, 0), slot(0, 41, 42, 0)}, 1);
  equal.demands = {demand(0, 1, {choice(equal, 0, 2), choice(equal, 1, 0)})};
  CHECK(slotsOf(equal, place(equal)) == Slots{{1}});
  // The day in its hours before the day out of them, before another day.
  equal.demands = {demand(0, 1, {choice(equal, 0, 2), choice(equal, 1, 1)})};
  CHECK(slotsOf(equal, place(equal)) == Slots{{1}});
}

TEST_CASE("a team with no preferred day is indifferent, and gives way to one that has") {
  PracticeWeek week = weekOf({slot(0, 17, 18), slot(0, 41, 42), slot(1, 17, 18)});
  week.demands = {demand(0, 1, {choice(week, 0), choice(week, 1)}),
                  demand(1, 1, {choice(week, 0, 0), choice(week, 1, 2)})};
  const PracticeAnswer answer = place(week);
  CHECK(slotsOf(week, answer) == Slots{{1}, {0}});
  // Alone, it takes the week's first slot with nothing to solve.
  week.demands = {demand(0, 1, {choice(week, 0), choice(week, 1)})};
  const PracticeAnswer alone = place(week);
  CHECK(slotsOf(week, alone) == Slots{{0}});
  CHECK(alone.solves == 0);
}

TEST_CASE("a preferred time never costs a team its practice") {
  // One slot for two teams: the first in turn keeps it, though only the
  // other likes it.
  PracticeWeek week = weekOf({slot(0, 17, 18)});
  week.demands = {demand(0, 1, {choice(week, 0, 2)}), demand(1, 1, {choice(week, 0, 0)})};
  CHECK(slotsOf(week, place(week)) == Slots{{0}, {}});
}

TEST_CASE("a slot takes as many teams as its division shares, and is shared last") {
  PracticeWeek week = weekOf({slot(0, 17, 18), slot(0, 18, 19)});
  for (PracticeSlot& each : week.slots) each.room = 2;
  for (int team = 0; team < 5; ++team)
    week.demands.push_back(demand(team, 1, {choice(week, 0), choice(week, 1)}));
  const PracticeAnswer full = place(week);
  CHECK(placed(full) == 4);
  CHECK(slotsOf(week, full)[4].empty());
  week.demands.resize(2);
  CHECK(slotsOf(week, place(week)) == Slots{{0}, {1}});
  // A slot a published practice holds is the division's already: a team that
  // may take a free one does, and of two shared ones the earlier goes first.
  week.slots[0].joined = true;
  week.slots[0].room = 1;
  CHECK(slotsOf(week, place(week)) == Slots{{1}, {0}});
}

TEST_CASE("slots that overlap on a field are one division's at a time") {
  PracticeWeek week = weekOf({slot(0, 17, 19), slot(0, 18, 20), slot(0, 19, 21)});
  week.demands = {demand(0, 1, {choice(week, 1)}), demand(1, 1, {choice(week, 0)}),
                  demand(2, 1, {choice(week, 2)})};
  // The middle slot shuts out both others, which go without it.
  const PracticeAnswer answer = place(week);
  CHECK(slotsOf(week, answer) == Slots{{}, {0}, {2}});
}

TEST_CASE("a head coach is at one slot at a time, and may share it between two teams") {
  PracticeWeek week = weekOf({slot(0, 17, 19), slot(1, 18, 20), slot(1, 20, 22)});
  week.demands = {demand(0, 1, {choice(week, 0)}, 7), demand(1, 1, {choice(week, 1)}, 7)};
  CHECK(placed(place(week)) == 1);
  week.demands[1] = demand(1, 1, {choice(week, 1), choice(week, 2)}, 7);
  CHECK(slotsOf(week, place(week)) == Slots{{0}, {2}});
  week.slots[0].room = 2;
  week.demands = {demand(0, 1, {choice(week, 0)}, 7), demand(1, 1, {choice(week, 0)}, 7),
                  demand(2, 1, {choice(week, 1)}, 7)};
  CHECK(slotsOf(week, place(week)) == Slots{{0}, {0}, {}});
}

TEST_CASE("a team practices once a day, by the day of each of its divisions") {
  PracticeWeek week = weekOf({slot(0, 17, 18), slot(0, 18, 19), slot(0, 41, 42)});
  week.demands = {demand(0, 2, {choice(week, 0), choice(week, 1), choice(week, 2)})};
  CHECK(slotsOf(week, place(week)) == Slots{{0, 2}});
  // The two divisions of one team, whose days differ only in the second's.
  week.demands = {demand(0, 1, {{0, {0, 10}, 0, 0}}), demand(0, 1, {{2, {1, 10}, 0, 0}})};
  CHECK(placed(place(week)) == 1);
}

TEST_CASE("a team keeps its usual slot, another field before another time") {
  PracticeWeek week = weekOf({slot(0, 17, 18), slot(1, 41, 42), slot(0, 41, 42)});
  week.demands = {demand(0, 1, {choice(week, 0, 0, 16), choice(week, 1, 0, 8), choice(week, 2)})};
  CHECK(slotsOf(week, place(week)) == Slots{{2}});
  week.demands.push_back(demand(1, 1, {choice(week, 2)}));
  CHECK(slotsOf(week, place(week)) == Slots{{1}, {2}});
}

TEST_CASE("the week's turn says who is short after a solve") {
  // Five practices wanted and four slots, on one field over four days: the
  // solver may leave any team short, the turn leaves the last.
  PracticeWeek week = weekOf({slot(0, 17, 18), slot(0, 41, 42), slot(0, 65, 66), slot(0, 89, 90)});
  for (int team = 0; team < 5; ++team) {
    std::vector<PracticeChoice> all;
    for (int each = 0; each < 4; ++each) all.push_back(choice(week, each));
    week.demands.push_back(demand(team, 1, std::move(all)));
  }
  // A solver that gives the last teams the slots, once from an empty start.
  const Solver last = [](const Model& model, const Limits&) {
    SolveResult out;
    out.status = SolveStatus::Optimal;
    out.proven = true;
    out.colValue.assign(model.colCost.size(), 0);
    for (int team = 1; team < 5; ++team) out.colValue[team * 4 + team - 1] = 1;
    return out;
  };
  week.start.assign(5, {});
  const PracticeAnswer answer = placePractices(week, last);
  CHECK(answer.solves == 1);
  CHECK(slotsOf(week, answer)[4].empty());
  for (int team = 0; team < 4; ++team) CHECK(slotsOf(week, answer)[team].size() == 1);
  // A team with two gives one to a team with none, whatever their turns.
  week.demands.resize(2);
  week.demands[0].wanted = week.demands[1].wanted = 2;
  week.slots.resize(2);
  for (PracticeDemand& each : week.demands) each.choices.resize(2);
  week.start = {{}, {}};
  const Solver greedy = [](const Model& model, const Limits&) {
    SolveResult out;
    out.status = SolveStatus::Optimal;
    out.proven = true;
    out.colValue.assign(model.colCost.size(), 0);
    out.colValue[0] = out.colValue[1] = 1;
    return out;
  };
  CHECK(slotsOf(week, placePractices(week, greedy)) == Slots{{1}, {0}});
}

TEST_CASE("a week stopped at its limit answers its best, and goes on from it") {
  const PracticeWeek week = contested();
  const Solver none = [](const Model& model, const Limits&) {
    SolveResult out;
    out.status = SolveStatus::Optimal;
    out.proven = false;
    out.colValue = model.start;
    return out;
  };
  const PracticeAnswer stopped = placePractices(week, none);
  CHECK(stopped.limited);
  CHECK(stopped.stage == 0);
  CHECK(stopped.solves == 1);
  CHECK(placed(stopped) == 3);
  PracticeWeek on = week;
  on.stage = stopped.stage;
  on.start = stopped.chosen;
  CHECK(placed(place(on)) == 4);
  // With no time left nothing is solved.
  double clock = 0;
  const PracticeAnswer late = placePractices(week, highsSolver(0), [&clock] { return clock += 60001; });
  CHECK(late.limited);
  CHECK(late.solves == 0);
  CHECK(placed(late) == 3);
}

TEST_CASE("making room draws on the week's limit, and stops where it is canceled") {
  PracticeWeek week = weekOf({slot(0, 17, 18, 0), slot(1, 17, 18, 1), slot(2, 17, 18, 1)}, 2);
  week.demands = {demand(0, 1, {choice(week, 0), choice(week, 1)}),
                  demand(1, 1, {choice(week, 0), choice(week, 2)}),
                  demand(2, 1, {choice(week, 0), choice(week, 2)})};
  int solves = 0;
  const Solver none = [&solves](const Model& model, const Limits&) {
    ++solves;
    SolveResult out;
    out.status = SolveStatus::Optimal;
    out.proven = false;
    out.colValue = model.start;
    return out;
  };
  // With time, the first team makes way for the third.
  double clock = 0;
  CHECK(placed(placePractices(week, none, [&clock] { return clock; })) == 3);
  const PracticeAnswer late = placePractices(week, none, [&clock] { return clock += 60001; });
  CHECK(late.limited);
  CHECK(placed(late) == 2);
  // Canceled while it looks at the first team, it asks before the second.
  std::atomic<bool> cancel{false};
  const CancelScope scope(&cancel);
  int asked = 0;
  solves = 0;
  CHECK_THROWS_AS(placePractices(week, none,
                                 [&] {
                                   cancel = ++asked > 1;
                                   return 0.0;
                                 }),
                  Failure);
  CHECK(solves == 0);
}

TEST_CASE("a solver's failure, and an answer that breaks a rule, are the build's") {
  const PracticeWeek week = contested();
  const Solver failing = [](const Model&, const Limits&) {
    SolveResult out;
    out.status = SolveStatus::Error;
    return out;
  };
  CHECK_THROWS_AS(placePractices(week, failing), Failure);
  const Solver wrong = [](const Model& model, const Limits&) {
    SolveResult out;
    out.status = SolveStatus::Optimal;
    out.proven = true;
    out.colValue.assign(model.colCost.size(), 1);
    return out;
  };
  CHECK_THROWS_AS(placePractices(week, wrong), Failure);
}

TEST_CASE("a week goes in and out as JSON") {
  const std::string slots = R"("slots":[[0,0,3600000,1,0,0,0],[0,86400000,90000000,2,0,1,-1]])";
  const std::string rest =
      R"("levels":1,"limitMs":60000,"demands":[{"team":0,"coach":-1,"wanted":2,"slots":[0,1],)"
      R"("days":[[0,1]],"preference":[0,0],"habit":[0,0]}])";
  const auto solved = [](const std::string& text) {
    return json::parse(solvePracticeWeek(text));
  };
  const json::Value answer = solved("{" + slots + "," + rest + "}");
  CHECK(answer.find("kind")->string == "practices");
  CHECK(answer.find("chosen")->array[0].array.size() == 2);
  // The one over a booking is worth asking whether it must be.
  CHECK(answer.find("solves")->number == 1);
  CHECK(solved("{" + slots + "," + rest + R"(,"stage":1,"start":[[0,1]]})").find("stage")->number ==
        practiceStages(1));
  const std::vector<std::string> broken{
      "",
      "{" + rest + "}",
      R"({"slots":[[0]],)" + rest + "}",
      R"({"slots":[],)" + rest + "}",
      "{" + slots + "," + rest + R"(,"stage":0,"start":[]})",
      "{" + slots + "," + rest + R"(,"stage":0,"start":[[9]]})",
      "{" + slots +
          R"(,"levels":0,"limitMs":1,"demands":[{"team":0,"coach":-1,"wanted":1,"slots":[0],)"
          R"("days":[[]],"preference":[0],"habit":[0]}]})"};
  for (const std::string& each : broken) {
    CHECK(solved(each).find("kind")->string == "failure");
    CHECK(solved(each).find("failure")->string == "broken");
  }
  const std::atomic<bool> cancel{true};
  CHECK(json::parse(solvePracticeWeek("{" + slots + "," + rest + "}", cancel))
            .find("failure")
            ->string == "canceled");
}
