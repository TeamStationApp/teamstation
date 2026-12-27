// The exact model: its rows, the settle, placement and cause solves,
// lowering, required matchups and fixed exhibition games, with HiGHS and
// with stand-in solvers.
#include <algorithm>
#include <atomic>
#include <cmath>
#include <future>
#include <map>
#include <set>
#include <thread>

#include <sys/resource.h>

#include "Engine.h"
#include "Fixtures.h"
#include "doctest.h"

using namespace teamstation::scheduler;
using fixtures::Run;

namespace {

const std::vector<std::string> kFour{"tem_hawks", "tem_owls", "tem_foxes", "tem_bears"};
const std::vector<std::string> kThree{"tem_hawks", "tem_owls", "tem_foxes"};

// Replays a settlement through the engine's own rules: every game fits as it
// is placed; each team's new games.
std::map<std::string, int> replay(const RunContext& context, const Settlement& settlement) {
  Occupancy occupancy(context);
  std::map<std::string, int> teams;
  for (size_t i = 0; i < settlement.matchups.size(); ++i) {
    const Matchup& matchup = settlement.matchups[i];
    const Slot* slot = settlement.slots[i];
    if (slot == nullptr) continue;
    const DivisionContext* division = context.divisionOf(matchup.divisionId);
    REQUIRE(division != nullptr);
    CHECK(occupancy.fits(*division, matchup.home, matchup.away, *slot));
    occupancy.place(static_cast<int64_t>(i), *division, matchup.home, matchup.away, *slot);
    teams[context.input->teams.name(matchup.home)]++;
    teams[context.input->teams.name(matchup.away)]++;
  }
  return teams;
}

Settlement settle(const Run& run, const Solver* solve = nullptr,
                  const ExactOptions& options = ExactOptions{}) {
  const auto context = fixtures::context(run);
  return exactSettle(*context, solve != nullptr ? *solve : highsSolver(run.seed), options);
}

struct Settled {
  std::shared_ptr<RunContext> context;
  Settlement settlement;
  std::map<std::string, int> teams;
};

Settled settled(const Run& run, const Solver* solve = nullptr) {
  Settled out;
  out.context = fixtures::context(run);
  out.settlement =
      exactSettle(*out.context, solve != nullptr ? *solve : highsSolver(run.seed), ExactOptions{});
  out.teams = replay(*out.context, out.settlement);
  return out;
}

Run small(const std::vector<std::string>& teams, int games = 2) {
  Run run;
  run.divisions[0].participants = teams;
  run.divisions[0].regularGames = games;
  return run;
}

// Two Saturdays, Hawks against Owls, never two a day.
Run twoSaturdays() {
  Run run = small({"tem_hawks", "tem_owls"}, 2);
  run.divisions[0].doubleheaders = "never";
  run.divisions[0].startsOn = "2027-03-06";
  run.divisions[0].endsOn = "2027-03-13";
  run.divisions[0].windows = {{"2027-03-06", "2027-03-13", {{{6}, "08:00", "18:00"}}}};
  return run;
}

fixtures::Booking firstSaturday(const std::vector<std::string>& teams, bool managerOnly = false) {
  return {"", teams, managerOnly, fixtures::at("2027-03-06T13:00:00Z"),
          fixtures::at("2027-03-07T01:00:00Z")};
}

std::string cause(const Settlement& settlement, int division = 0,
                  GameKind kind = GameKind::Regular) {
  const auto found = settlement.causes.find({division, kind});
  if (found == settlement.causes.end()) return "none";
  switch (found->second.rule) {
    case Rule::FieldTime:
      return "fieldTime";
    case Rule::WeekParts:
      return "weekParts";
    case Rule::Doubleheaders:
      return "doubleheaders";
    case Rule::Manager:
      return "manager";
    case Rule::RequiredUnplaced:
      return "requiredUnplaced";
    case Rule::TeamOpenDates:
      return "teamOpenDates";
    default:
      return "capacity";
  }
}

// Answers like HiGHS, counting the calls.
Solver counted(int& calls, std::function<std::optional<SolveResult>(int, const Model&)> stand) {
  return [&calls, stand](const Model& model, double seconds) {
    ++calls;
    if (const auto answer = stand(calls, model)) return *answer;
    return highsSolver(7)(model, seconds);
  };
}

SolveResult answer(SolveStatus status) { return {status, 0, {}}; }

// Two two-team divisions on two fields, each asked for three, and a stand-in
// that settles both at two, which tightens their pair caps, then answers the
// given calls infeasible.
Run tightened() {
  Run run;
  run.fields.push_back(fixtures::Field{});
  run.fields[1].id = "fld_two";
  fixtures::Division a = run.divisions[0];
  a.participants = {"tem_hawks", "tem_owls"};
  a.regularGames = 3;
  a.startsOn = "2027-03-06";
  a.endsOn = "2027-03-13";
  a.windows = {{"2027-03-06", "2027-03-13", {{{6}, "08:00", "18:00"}}}};
  fixtures::Division b = a;
  b.id = "sea_other";
  b.participants = {"tem_foxes", "tem_bears"};
  b.fieldIds = {"fld_two"};
  run.divisions = {a, b};
  return run;
}

Solver tightening(int& calls, std::vector<int> infeasible, std::vector<std::string>* asked) {
  return counted(calls, [infeasible, asked](int call, const Model& model) -> std::optional<SolveResult> {
    if (asked != nullptr) {
      std::string bounds;
      for (size_t j = 0; j < model.colLower.size(); ++j)
        bounds += std::to_string(model.colLower[j]) + ":" + std::to_string(model.colUpper[j]) + ",";
      asked->push_back(bounds);
    }
    if (call == 1) {
      Model lower = model;
      for (size_t j = 0; j < lower.colCost.size(); ++j)
        if (lower.colCost[j] == 1) lower.colUpper[j] -= 1;
      return highsSolver(7)(lower, 30);
    }
    for (const int each : infeasible)
      if (each == call) return answer(SolveStatus::Infeasible);
    return std::nullopt;
  });
}

// A settle under a session on a clock of the test's own, which each solve
// moves on 100 ms: each phase's start (`+`) and end (`-`), the time the ends
// report together, and the time the settle took.
struct Stepped {
  std::vector<std::string> steps;
  double reportedMs = 0;
  double spanMs = 0;
};

Stepped stepped(const Run& run, const Solver& inner) {
  Stepped out;
  double clock = 0;
  const auto now = [&clock] { return clock; };
  Reporter reporter;
  reporter.emit = [&out](const std::string& text) {
    const json::Value event = json::parse(text);
    const std::string kind = fixtures::text(event.find("kind"));
    if (kind != "phase-start" && kind != "phase") return;
    out.steps.push_back((kind == "phase" ? "-" : "+") + fixtures::text(event.find("phase")));
    if (kind == "phase") out.reportedMs += fixtures::number(event.find("ms"));
  };
  Session session(&reporter, 600'000, now);
  ExactOptions options;
  options.session = &session;
  options.now = now;
  const Solver solve = [&clock, &inner](const Model& model, const Limits& limits) {
    clock += 100;
    return inner(model, limits.seconds);
  };
  const auto context = fixtures::context(run);
  exactSettle(*context, solve, options);
  out.spanMs = clock;
  return out;
}

}  // namespace

namespace {

// HiGHS under a session of 40 s on a clock that stands still, settling on
// the earliest slots: games on an early soft booking stay there unless the
// solve for the fewest takes them off.
struct Booked {
  double clock = 0;
  Session session{nullptr, 40'000, [this] { return clock; }};
  // Each solve in turn: `s` a settling one, `f` the fewest, `c` a cause's,
  // and its time limit in seconds, none for one that pauses.
  std::string solves;
  std::vector<double> seconds;
  // Answers the solve for the fewest in HiGHS's place.
  std::function<std::optional<SolveResult>(const Model&)> fewest;
  // Runs after each settling solve.
  std::function<void(SolveResult&)> settled;

  Solver solver() {
    return [this](const Model& model, const Limits& limits) {
      const bool second = limits.stage == Stage::BookedOver;
      solves += second ? 'f' : limits.stage == Stage::Cause ? 'c' : 's';
      seconds.push_back(limits.seconds);
      if (second && fewest)
        if (const auto answer = fewest(model)) return *answer;
      if (second || limits.stage == Stage::Cause)
        return highsSolver(7, &session)(model, limits);
      Model early = model;
      for (int col = 0; col < limits.gameColumns; ++col)
        early.colCost[col] += 1e-2 * (limits.gameColumns - col) / limits.gameColumns;
      SolveResult result = highsSolver(7, &session)(early, limits);
      if (settled) settled(result);
      return result;
    };
  }

  Settled settle(const Run& run) {
    ExactOptions options;
    options.session = &session;
    Settled out;
    out.context = fixtures::context(run);
    out.settlement = exactSettle(*out.context, solver(), options);
    out.teams = replay(*out.context, out.settlement);
    return out;
  }
};

int64_t saturday(int hour, int minute) {
  return fixtures::at("2027-03-06T00:00:00Z") + (hour * 60 + minute) * 60'000;
}

// Two games on one Saturday from 08:00 (14:00Z) in slots 100 minutes apart,
// the first `soft` of them another league's.
Run oneSaturday(const std::string& until, int soft, int games = 1) {
  Run run = small(kFour, games);
  run.divisions[0].startsOn = run.divisions[0].endsOn = "2027-03-06";
  run.divisions[0].windows = {{"2027-03-06", "2027-03-06", {{{6}, "08:00", until}}}};
  const int64_t start = saturday(14, 0);
  if (soft > 0) run.bookings = {fixtures::softly(start, start + (soft * 100 - 10) * 60'000)};
  return run;
}

int overOf(const Settled& settled) {
  int over = 0;
  for (size_t i = 0; i < settled.settlement.slots.size(); ++i) {
    const Slot* slot = settled.settlement.slots[i];
    if (slot == nullptr) continue;
    over += settled.context->divisionOf(settled.settlement.matchups[i].divisionId)
                ->fieldSoft[slot->index];
  }
  return over;
}

int placedOf(const Settled& settled) {
  int placed = 0;
  for (const Slot* slot : settled.settlement.slots)
    if (slot != nullptr) ++placed;
  return placed;
}

}  // namespace

TEST_CASE("soft time: one more solve, only for a placement with games there, for the fewest of them") {
  // Three slots, the first soft: both games fit in the free ones.
  Booked free;
  const Settled off = free.settle(oneSaturday("13:00", 1));
  CHECK(placedOf(off) == 2);
  CHECK(overOf(off) == 0);
  CHECK(free.solves == "sf");
  CHECK(off.settlement.provenOptimal);

  // Two of the three soft: one game has to book over.
  Booked choice;
  const Settled fewest = choice.settle(oneSaturday("13:00", 2));
  CHECK(placedOf(fewest) == 2);
  CHECK(overOf(fewest) == 1);
  CHECK(choice.solves == "sf");

  // Both slots soft: the full count is placed all the same.
  Booked full;
  const Settled over = full.settle(oneSaturday("11:10", 2));
  CHECK(over.settlement.targets[0].regular == 1);
  CHECK(placedOf(over) == 2);
  CHECK(overOf(over) == 2);
  CHECK(full.solves == "sf");

  // No game on soft time, or none booked: no second solve.
  Booked late;
  Run last = oneSaturday("13:00", 1);
  last.bookings = {fixtures::softly(saturday(17, 20), saturday(18, 50))};
  CHECK(overOf(late.settle(last)) == 0);
  CHECK(late.solves == "s");
  Booked none;
  none.settle(oneSaturday("13:00", 0));
  CHECK(none.solves == "s");
}

TEST_CASE("soft time: the second solve stopped by its limit keeps its best answer and the proof") {
  // Nothing found in time: the placement's answer stands.
  Booked out;
  out.fewest = [](const Model&) { return answer(SolveStatus::TimeLimit); };
  const Settled kept = out.settle(oneSaturday("13:00", 1));
  CHECK(out.solves == "sf");
  CHECK(placedOf(kept) == 2);
  CHECK(overOf(kept) == 1);
  CHECK(kept.settlement.provenOptimal);

  // Stopped at its start, no better than the placement: the same.
  Booked stuck;
  stuck.fewest = [](const Model& model) {
    SolveResult result{SolveStatus::Optimal, 0, model.start};
    result.proven = false;
    return result;
  };
  CHECK(overOf(stuck.settle(oneSaturday("13:00", 1))) == 1);

  // Stopped with a better answer, not proven the fewest: that one, and the
  // build is as proven as its placement.
  Booked better;
  better.fewest = [](const Model& model) {
    SolveResult result = highsSolver(7)(model, 30);
    result.proven = false;
    return result;
  };
  const Settled improved = better.settle(oneSaturday("13:00", 1));
  CHECK(overOf(improved) == 0);
  CHECK(improved.settlement.provenOptimal);
}

TEST_CASE("soft time: the second solve has no limit of its own, and the causes what was left before it") {
  // Three slots for four teams asked two games each: one game each, short by
  // field time, with the first slot soft. The second solve takes 38 of the 40 s
  // left, and the cause still has them all.
  Booked run;
  run.fewest = [&run](const Model&) -> std::optional<SolveResult> {
    run.clock += 38'000;
    return std::nullopt;
  };
  const Settled shared = run.settle(oneSaturday("13:00", 1, 2));
  CHECK(shared.settlement.targets[0].regular == 1);
  CHECK(overOf(shared) == 0);
  CHECK(cause(shared.settlement) == "fieldTime");
  REQUIRE(run.solves.rfind("sfc", 0) == 0);
  CHECK(std::isinf(run.seconds[1]));
  CHECK(run.seconds[2] == 40);

  // 6 s left before it: the cause has those.
  Booked near;
  near.settled = [&near](SolveResult&) { near.clock += 34'000; };
  near.settle(oneSaturday("13:00", 1, 2));
  REQUIRE(near.solves.rfind("sfc", 0) == 0);
  CHECK(std::isinf(near.seconds[1]));
  CHECK(near.seconds[2] == 6);

  // No time left: the cause still has its least.
  Booked late;
  late.settled = [&late](SolveResult&) { late.clock += 50'000; };
  const Settled spent = late.settle(oneSaturday("13:00", 1, 2));
  CHECK(placedOf(spent) == 2);
  CHECK(cause(spent.settlement) == "fieldTime");
  REQUIRE(late.solves.rfind("sfc", 0) == 0);
  CHECK(late.seconds.back() == kCauseMinimumMs / 1000);

  // A placement taken at the time limit stands as it is.
  Booked used;
  used.settled = [](SolveResult& result) { result.proven = false; };
  const Settled taken = used.settle(oneSaturday("13:00", 1, 2));
  CHECK(used.solves.find_first_not_of('s') == std::string::npos);
  CHECK(overOf(taken) == 1);
  CHECK(!taken.settlement.provenOptimal);
}

TEST_CASE("soft time: the second solve is a phase of its own, told only when it runs") {
  const auto phases = [](const Run& run) {
    std::vector<std::string> out;
    Reporter reporter;
    reporter.emit = [&out](const std::string& text) {
      const json::Value event = json::parse(text);
      const std::string kind = fixtures::text(event.find("kind"));
      if (kind == "phase-start") out.push_back("+" + fixtures::text(event.find("phase")));
      if (kind == "phase") out.push_back("-" + fixtures::text(event.find("phase")));
    };
    Booked booked;
    booked.session = Session(&reporter, 40'000, [&booked] { return booked.clock; });
    booked.settle(run);
    return out;
  };
  using Steps = std::vector<std::string>;
  // It ends the placement's phase, and the causes come after it.
  CHECK(phases(oneSaturday("13:00", 1)) == Steps{"+model", "-model", "+targets", "-targets",
                                                 "+placement", "-placement", "+bookedOver",
                                                 "-bookedOver"});
  const Steps shorter = phases(oneSaturday("13:00", 1, 2));
  const auto over = std::find(shorter.begin(), shorter.end(), "-bookedOver");
  REQUIRE(over != shorter.end());
  REQUIRE(over + 1 != shorter.end());
  CHECK(*(over + 1) == "+cause");
  // No game on soft time: the placement's phase alone.
  const Steps placed{"+model", "-model", "+targets", "-targets", "+placement", "-placement"};
  CHECK(phases(oneSaturday("13:00", 0)) == placed);
  // A recalculation's too.
  Run again = oneSaturday("13:00", 1);
  again.required = true;
  again.matchups = {{"row_1", "sea_demo", "tem_hawks", "tem_owls"}};
  CHECK(phases(again) ==
        Steps{"+model", "-model", "+placement", "-placement", "+bookedOver", "-bookedOver"});
}

TEST_CASE("soft time: a cancel reaches the second solve") {
  std::atomic<bool> stop{false};
  const CancelScope scope(&stop);
  Booked run;
  run.fewest = [&stop](const Model&) -> std::optional<SolveResult> {
    stop.store(true);
    return std::nullopt;
  };
  CHECK_THROWS_WITH_AS(run.settle(oneSaturday("13:00", 1)), "The build was canceled", Failure);
  CHECK(run.solves == "sf");
}

TEST_CASE("soft time without a session: the second solve has its share of the causes' budget") {
  const auto secondSolve = [](double budgetMs) {
    Booked asked;
    ExactOptions options;
    options.causeBudgetMs = budgetMs;
    double clock = 0;
    options.now = [&clock] { return clock; };
    const auto context = fixtures::context(oneSaturday("13:00", 1));
    const Settlement settlement = exactSettle(*context, asked.solver(), options);
    CHECK(settlement.matchups.size() == 2);
    REQUIRE(asked.solves == "sf");
    return asked.seconds[1];
  };
  CHECK(secondSolve(12'000) == 12);
  CHECK(secondSolve(3'000) == 3);
}

TEST_CASE("soft time: every division's counts stay where they settled") {
  // Two divisions on one field: six slots on each of two Saturdays, the
  // whole first one soft.
  Run run = small({"tem_hawks", "tem_owls"}, 1);
  fixtures::Division& a = run.divisions[0];
  a.startsOn = "2027-03-06";
  a.endsOn = "2027-03-13";
  a.windows = {{"2027-03-06", "2027-03-13", {{{6}, "08:00", "18:00"}}}};
  fixtures::Division b = a;
  b.id = "sea_other";
  b.participants = {"tem_foxes", "tem_bears", "tem_wolves", "tem_lynx"};
  run.divisions.push_back(b);
  const Settled before = Booked{}.settle(run);
  run.bookings = {fixtures::softly(saturday(14, 0), saturday(24, 0))};
  Booked booked;
  const Settled after = booked.settle(run);
  CHECK(booked.solves.back() == 'f');
  REQUIRE(after.settlement.targets.size() == 2);
  for (size_t s = 0; s < 2; ++s)
    CHECK(after.settlement.targets[s].regular == before.settlement.targets[s].regular);
  const auto counts = [](const Settled& settled) {
    std::map<std::string, int> out;
    for (const Matchup& matchup : settled.settlement.matchups) {
      CHECK(!matchup.exhibition);
      out[matchup.divisionId]++;
    }
    return out;
  };
  CHECK(counts(after) == counts(before));
  // The second Saturday holds six of the games.
  CHECK(overOf(after) == std::max(0, placedOf(after) - 6));
}

TEST_CASE("soft time: a recalculation and the floors take the fewest too") {
  Run run = oneSaturday("13:00", 1);
  run.required = true;
  run.matchups = {{"row_1", "sea_demo", "tem_hawks", "tem_owls"},
                  {"row_2", "sea_demo", "tem_bears", "tem_foxes"}};
  Booked placing;
  const Settled placed = placing.settle(run);
  CHECK(placing.solves == "sf");
  CHECK(placedOf(placed) == 2);
  CHECK(overOf(placed) == 0);

  // Two slots for three matchups, the first soft: two placed, one over it,
  // and the one left out has its cause, with the time the solve left it.
  Run tight = oneSaturday("11:10", 1);
  tight.required = true;
  tight.matchups = run.matchups;
  tight.matchups.push_back({"row_3", "sea_demo", "tem_hawks", "tem_bears"});
  Booked shorter;
  const Settled two = shorter.settle(tight);
  CHECK(placedOf(two) == 2);
  CHECK(overOf(two) == 1);
  CHECK(cause(two.settlement, 0, GameKind::Required) == "requiredUnplaced");
  REQUIRE(shorter.solves.rfind("sfc", 0) == 0);
  CHECK(std::isinf(shorter.seconds[1]));
  CHECK(shorter.seconds[2] == 40);

  // The most games at the floors: the fixed games set them past the field's
  // time, which has the first of its three slots soft.
  Run floors = oneSaturday("13:00", 1, 9);
  for (int day = 1; day <= 5; ++day) {
    fixtures::Game played;
    played.key = "g" + std::to_string(day);
    played.home = "tem_hawks";
    played.away = "tem_owls";
    played.field = "";
    played.start = fixtures::at("2027-02-0" + std::to_string(day) + "T15:00:00Z");
    floors.fixed.push_back(played);
  }
  Booked most;
  const Settled atFloors = most.settle(floors);
  CHECK(atFloors.settlement.lowered);
  CHECK(atFloors.settlement.targets[0].regular == 5);
  CHECK(placedOf(atFloors) == 3);
  CHECK(overOf(atFloors) == 1);
  CHECK(most.solves.back() == 'f');
}

TEST_CASE("soft time: the floors come off it where there is free time") {
  // One played game sets every floor at one, so one new game is due, with
  // the first of three slots soft. The targets do not fit, as the stand-in
  // has it, so the floors are what is settled.
  Run run = oneSaturday("13:00", 1);
  fixtures::Game played;
  played.key = "g1";
  played.home = "tem_hawks";
  played.away = "tem_owls";
  played.field = "";
  played.start = fixtures::at("2027-02-01T15:00:00Z");
  run.fixed = {played};
  Booked booked;
  int settling = 0;
  booked.settled = [&settling](SolveResult& result) {
    if (++settling == 1) result = answer(SolveStatus::Infeasible);
  };
  const Settled floors = booked.settle(run);
  CHECK(floors.settlement.lowered);
  CHECK(placedOf(floors) == 1);
  CHECK(booked.solves == "ssf");
  CHECK(overOf(floors) == 0);
}

TEST_CASE("soft time: a recalculation keeps its count of each type of game") {
  // Hawks play once that day: their regular game, which fits only the soft
  // first slot, or their exhibition, which would fit a free one.
  Run run = oneSaturday("13:00", 1);
  run.divisions[0].doubleheaders = "never";
  run.divisions[0].participants.push_back("tem_otters");
  run.required = true;
  run.matchups = {{"row_1", "sea_demo", "tem_hawks", "tem_owls"},
                  {"row_2", "sea_demo", "tem_hawks", "tem_otters", true}};
  run.bookings.push_back({"", {"tem_owls"}, false, saturday(15, 40), saturday(23, 0)});
  Booked booked;
  const Settled kept = booked.settle(run);
  REQUIRE(booked.solves.rfind("sf", 0) == 0);
  REQUIRE(kept.settlement.slots.size() == 2);
  CHECK(kept.settlement.slots[0] != nullptr);
  CHECK(kept.settlement.slots[1] == nullptr);
  CHECK(overOf(kept) == 1);
}

TEST_CASE("the first model: a target per division, the parity column, short columns for an odd ask") {
  const auto context = fixtures::context(small(kFour));
  const auto model = targetModel(*context, 400'000);
  REQUIRE(model);
  REQUIRE(model->targetCols.size() == 1);
  const int g = model->targetCols[0];
  CHECK(model->model.colUpper[g] == 2);
  CHECK(model->model.colCost[g] == 1);
  int free = 0;
  for (size_t j = 0; j < model->model.colLower.size(); ++j)
    if (std::isinf(model->model.colLower[j]) && std::isinf(model->model.colUpper[j])) ++free;
  CHECK(free == 1);  // the parity row's `half`
  CHECK(model->model.rowStart.size() == model->model.rowLower.size() + 1);
  CHECK(!targetModel(*context, 1));
  Run required = small(kFour);
  required.required = true;
  CHECK(!targetModel(*fixtures::context(required), 400'000));
  Run none = small(kFour);
  none.divisions.clear();
  CHECK(!targetModel(*fixtures::context(none), 400'000));
  // Three teams asked for one game: one team may stay short.
  const auto odd = targetModel(*fixtures::context(small(kThree, 1)), 400'000);
  REQUIRE(odd);
  int shortCols = 0;
  for (size_t j = 0; j < odd->model.colLower.size(); ++j)
    if (j != static_cast<size_t>(odd->targetCols[0]) && odd->model.colUpper[j] == 1 &&
        odd->model.colCost[j] == 0 && j + 1 < odd->model.colLower.size() &&
        std::isinf(odd->model.colUpper.back()))
      ++shortCols;
  CHECK(shortCols > 0);
}

TEST_CASE("need, parity and pair-cap rows: every team its need, pairs within the cap") {
  const Settled four = settled(small(kFour));
  CHECK(four.settlement.targets[0].regular == 2);
  for (const auto& team : kFour) CHECK(four.teams.at(team) == 2);
  const Settled three = settled(small(kThree, 4));
  std::map<std::pair<int, int>, int> pairs;
  for (const Matchup& matchup : three.settlement.matchups)
    pairs[{std::min(matchup.home, matchup.away), std::max(matchup.home, matchup.away)}]++;
  for (const auto& [pair, count] : pairs) CHECK(count <= 2);
  const Settled odd = settled(small(kThree, 1));
  CHECK(odd.settlement.matchups.size() == 1);
  Run partial = small(kThree, 1);
  partial.partial = true;
  partial.teamIds = {"tem_hawks", "tem_owls"};
  CHECK(settled(partial).settlement.matchups.size() == 1);
  // Keys as buildMatchups gives them.
  for (const Matchup& matchup : settled(small(kFour, 3)).settlement.matchups)
    CHECK(matchup.key.rfind("sea_demo:", 0) == 0);
}

TEST_CASE("fixed games count toward needs, and a team past its request gets none") {
  Run run = small(kFour);
  for (int day = 1; day <= 3; ++day) {
    fixtures::Game game;
    game.key = "fixed" + std::to_string(day);
    game.home = "tem_hawks";
    game.away = "tem_owls";
    game.start = fixtures::at("2027-02-0" + std::to_string(day) + "T15:00:00Z");
    run.fixed.push_back(game);
  }
  const Settled result = settled(run);
  CHECK(result.teams.count("tem_hawks") == 0);
  CHECK(result.teams.at("tem_foxes") == 2);
}

TEST_CASE("field rows: one game at a time with buffers and the switch time between sizes") {
  Run run;
  fixtures::Division a = run.divisions[0];
  a.participants = {"tem_hawks", "tem_owls"};
  a.regularGames = 1;
  a.startsOn = a.endsOn = "2027-03-06";
  a.windows = {{"2027-03-06", "2027-03-06", {{{6}, "08:00", "12:00"}}}};
  fixtures::Division b = a;
  b.id = "sea_other";
  b.participants = {"tem_foxes", "tem_bears"};
  b.fieldSize = "46/60";
  run.divisions = {a, b};
  const Settled result = settled(run);
  CHECK(result.settlement.matchups.size() == 2);
  // Without the switch time, the same.
  run.fields[0].switchMinutes = 0;
  CHECK(settled(run).settlement.matchups.size() == 2);
}

TEST_CASE("team rows: one game at a time across divisions, doubleheaders and week parts") {
  Run run;
  run.fields.push_back(fixtures::Field{});
  run.fields[1].id = "fld_two";
  fixtures::Division a = run.divisions[0];
  a.participants = {"tem_hawks", "tem_owls"};
  a.startsOn = "2027-03-06";
  a.endsOn = "2027-03-13";
  a.windows = {{"2027-03-06", "2027-03-13", {{{6}, "08:00", "09:30"}}}};
  fixtures::Division b = a;
  b.id = "sea_other";
  b.participants = {"tem_hawks", "tem_foxes"};
  b.fieldIds = {"fld_two"};
  run.divisions = {a, b};
  CHECK(settled(run).teams.at("tem_hawks") == 2);

  Run doubles = small(kFour, 4);
  doubles.divisions[0].doubleheaders = "never";
  doubles.divisions[0].startsOn = "2027-03-06";
  doubles.divisions[0].endsOn = "2027-03-13";
  doubles.divisions[0].windows = {{"2027-03-06", "2027-03-13", {{{6}, "08:00", "18:00"}}}};
  const Settled held = settled(doubles);
  CHECK(held.settlement.targets[0].regular == 2);
  CHECK(cause(held.settlement) == "doubleheaders");

  // Hawks also play in a division that never has two a day, which holds them
  // to one in this division too.
  Run shared = small({"tem_hawks", "tem_owls"}, 2);
  fixtures::Division& open = shared.divisions[0];
  open.startsOn = open.endsOn = "2027-03-06";
  open.windows = {{"2027-03-06", "2027-03-06", {{{6}, "08:00", "18:00"}}}};
  fixtures::Division strict = open;
  strict.id = "sea_other";
  strict.participants = {"tem_hawks", "tem_foxes"};
  strict.doubleheaders = "never";
  strict.regularGames = 1;
  strict.startsOn = strict.endsOn = "2027-03-13";
  strict.windows = {{"2027-03-13", "2027-03-13", {{{6}, "08:00", "18:00"}}}};
  shared.divisions = {open, strict};
  const Settled both = settled(shared);
  CHECK(both.settlement.targets[0].regular == 1);
  CHECK(both.settlement.targets[1].regular == 1);
  CHECK(cause(both.settlement) == "doubleheaders");

  Run weekly = small(kFour, 4);
  weekly.divisions[0].maxWeekdays = 0;
  weekly.divisions[0].maxWeekend = 1;
  weekly.divisions[0].startsOn = "2027-03-06";
  weekly.divisions[0].endsOn = "2027-03-21";
  weekly.divisions[0].windows = {{"2027-03-06", "2027-03-21", {{{0, 1, 2, 3, 4, 5, 6}, "08:00", "18:00"}}}};
  weekly.fields[0].hours = {{{0, 1, 2, 3, 4, 5, 6}, "08:00", "18:00"}};
  weekly.fields[0].windows = true;
  const Settled parts = settled(weekly);
  CHECK(parts.settlement.targets[0].regular == 3);
  CHECK(cause(parts.settlement) == "weekParts");
}

TEST_CASE("manager rows and causes: a manager busy elsewhere, or their own booking") {
  Run busy = twoSaturdays();
  busy.headCoaches = {{"tem_hawks", "coach:one"}, {"tem_outside", "coach:one"}};
  busy.bookings = {firstSaturday({"tem_outside"})};
  const Settled one = settled(busy);
  CHECK(one.settlement.targets[0].regular == 1);
  CHECK(cause(one.settlement) == "manager");
  CHECK(one.context->input->teams.name(one.settlement.causes.begin()->second.team) == "tem_hawks");

  Run own = twoSaturdays();
  own.headCoaches = {{"tem_owls", "coach:one"}};
  own.bookings = {firstSaturday({"tem_owls"}, true)};
  CHECK(cause(settled(own).settlement) == "manager");

  // Both managed, and Owls' manager coaches the booked team too: ties of
  // games held go to the name, and only the held team counts.
  Run held = twoSaturdays();
  held.headCoaches = {{"tem_hawks", "coach:hawks"}, {"tem_owls", "coach:owls"}, {"tem_outside", "coach:owls"}};
  held.bookings = {firstSaturday({"tem_outside"})};
  const Settled named = settled(held);
  CHECK(named.context->input->teams.name(named.settlement.causes.begin()->second.team) == "tem_owls");

  // The teams' own bookings, not a rule, hold them: no exact cause.
  Run booked = twoSaturdays();
  booked.divisions[0].windows = {{"2027-03-06", "2027-03-13", {{{6}, "08:00", "09:30"}}}};
  booked.bookings = {firstSaturday({"tem_hawks"})};
  CHECK(cause(settled(booked).settlement) == "none");

  // Two divisions on one field sharing a head coach.
  Run sharedCoach;
  fixtures::Division a = sharedCoach.divisions[0];
  a.participants = {"tem_hawks", "tem_owls", "tem_foxes"};
  a.bufferMinutes = 0;
  a.windows = {{"2027-03-01", "2027-03-31", {{{6}, "08:00", "11:00"}}}};
  fixtures::Division b = a;
  b.id = "sea_b";
  b.participants = {"tem_bears", "tem_wolves", "tem_lynx"};
  b.regularGames = 4;
  sharedCoach.divisions = {a, b};
  sharedCoach.headCoaches = {{"tem_hawks", "coach:shared"}, {"tem_bears", "coach:shared"}};
  // Which division stays short is a tie; its cause is field time.
  const Settled full = settled(sharedCoach);
  const int shortDivision = full.settlement.targets[0].regular < 2 ? 0 : 1;
  CHECK(cause(full.settlement, shortDivision) == "fieldTime");
}

TEST_CASE("a stand-in cause solve whose answer holds no game names no team") {
  Run run = twoSaturdays();
  run.headCoaches = {{"tem_hawks", "coach:one"}, {"tem_outside", "coach:one"}};
  run.bookings = {firstSaturday({"tem_outside"})};
  int calls = 0;
  const Solver solve = counted(calls, [](int call, const Model& model) -> std::optional<SolveResult> {
    if (call == 2) return SolveResult{SolveStatus::Optimal, 0, std::vector<double>(model.colCost.size(), 0)};
    return std::nullopt;
  });
  const Settlement settlement = settle(run, &solve);
  CHECK(settlement.targets[0].regular == 1);
  CHECK(cause(settlement) == "none");
}

TEST_CASE("the first answer is the placement when no pair cap tightened") {
  int calls = 0;
  const Solver solve = counted(calls, [](int call, const Model&) -> std::optional<SolveResult> {
    if (call > 1) return answer(SolveStatus::TimeLimit);
    return std::nullopt;
  });
  const Settled result = settled(small(kFour), &solve);
  CHECK(result.settlement.targets[0].regular == 2);
  CHECK(calls == 1);
}

TEST_CASE("a cause solve out of time keeps the settlement, with no exact cause") {
  Run run = small(kFour, 4);
  run.divisions[0].doubleheaders = "never";
  run.divisions[0].startsOn = "2027-03-06";
  run.divisions[0].endsOn = "2027-03-13";
  run.divisions[0].windows = {{"2027-03-06", "2027-03-13", {{{6}, "08:00", "18:00"}}}};
  int calls = 0;
  const Solver solve = counted(calls, [](int call, const Model&) -> std::optional<SolveResult> {
    if (call > 2) return answer(SolveStatus::TimeLimit);
    return std::nullopt;
  });
  const Settlement settlement = settle(run, &solve);
  CHECK(settlement.targets[0].regular == 2);
  CHECK(settlement.causes.empty());
}

TEST_CASE("lowering: the first tightened division that lets the placement through") {
  int calls = 0;
  const Solver first = tightening(calls, {2}, nullptr);
  const Settlement one = settle(tightened(), &first);
  CHECK(one.targets[0].regular == 1);
  CHECK(one.targets[1].regular == 2);

  calls = 0;
  const Solver second = tightening(calls, {2, 3}, nullptr);
  const Settlement two = settle(tightened(), &second);
  CHECK(two.targets[0].regular == 2);
  CHECK(two.targets[1].regular == 1);

  // No lone trial helps: the first stays lowered, its trial is not solved
  // again, and the next trial lowers it once more.
  calls = 0;
  std::vector<std::string> asked;
  const Solver third = tightening(calls, {2, 3, 4}, &asked);
  const Settlement three = settle(tightened(), &third);
  CHECK(three.targets[0].regular == 0);
  CHECK(three.targets[1].regular == 2);
  REQUIRE(asked.size() >= 5);
  const std::set<std::string> distinct(asked.begin(), asked.begin() + 5);
  CHECK(distinct.size() == 5);

  // Nothing left to lower: the most games that fit at the floors.
  calls = 0;
  std::vector<int> every;
  for (int call = 2; call < 40; ++call) every.push_back(call);
  const Solver none = tightening(calls, every, nullptr);
  CHECK_THROWS_AS(settle(tightened(), &none), Failure);
  calls = 0;
  std::vector<int> placements;
  for (int call = 2; call < 9; ++call) placements.push_back(call);
  const Solver floors = tightening(calls, placements, nullptr);
  const Settlement atFloors = settle(tightened(), &floors);
  CHECK(atFloors.lowered);
  CHECK(atFloors.targets[0].regular == 0);

  // A placement solve that fails another way is broken.
  calls = 0;
  const Solver error = counted(calls, [](int call, const Model& model) -> std::optional<SolveResult> {
    if (call == 1) {
      Model lower = model;
      for (size_t j = 0; j < lower.colCost.size(); ++j)
        if (lower.colCost[j] == 1) lower.colUpper[j] -= 1;
      return highsSolver(7)(lower, 30);
    }
    return answer(SolveStatus::Error);
  });
  CHECK_THROWS_AS(settle(tightened(), &error), Failure);
  calls = 0;
  const Solver trialError = counted(calls, [](int call, const Model& model) -> std::optional<SolveResult> {
    if (call == 1) {
      Model lower = model;
      for (size_t j = 0; j < lower.colCost.size(); ++j)
        if (lower.colCost[j] == 1) lower.colUpper[j] -= 1;
      return highsSolver(7)(lower, 30);
    }
    if (call == 2) return answer(SolveStatus::Infeasible);
    return answer(SolveStatus::Error);
  });
  CHECK_THROWS_AS(settle(tightened(), &trialError), Failure);
}

TEST_CASE("falling back to the floors ends the step it falls back from, once") {
  // From the placement, when no lowering lets it through.
  int calls = 0;
  std::vector<int> placements;
  for (int call = 2; call < 9; ++call) placements.push_back(call);
  const Stepped placing = stepped(tightened(), tightening(calls, placements, nullptr));
  CHECK(placing.steps == std::vector<std::string>{"+model", "-model", "+targets", "-targets",
                                                  "+placement", "-placement"});
  CHECK(placing.reportedMs == placing.spanMs);

  // From the targets, when their first solve is infeasible.
  calls = 0;
  const Solver infeasible = counted(calls, [](int call, const Model&) -> std::optional<SolveResult> {
    if (call == 1) return answer(SolveStatus::Infeasible);
    return std::nullopt;
  });
  const Stepped settling = stepped(small(kFour), infeasible);
  CHECK(settling.steps == std::vector<std::string>{"+model", "-model", "+targets", "-targets"});
  CHECK(settling.reportedMs == settling.spanMs);
}

TEST_CASE("the first solve: out of time or failed is broken; infeasible places the most at the floors") {
  for (const SolveStatus status : {SolveStatus::TimeLimit, SolveStatus::Error}) {
    int calls = 0;
    const Solver solve = counted(calls, [status](int, const Model&) -> std::optional<SolveResult> {
      return answer(status);
    });
    CHECK_THROWS_AS(settle(small(kFour), &solve), Failure);
  }
  int calls = 0;
  const Solver infeasible = counted(calls, [](int call, const Model&) -> std::optional<SolveResult> {
    if (call == 1) return answer(SolveStatus::Infeasible);
    return std::nullopt;
  });
  const Settled floors = settled(small(kFour), &infeasible);
  CHECK(floors.settlement.lowered);
  CHECK(floors.settlement.targets[0].regular == 0);
  calls = 0;
  const Solver never = counted(calls, [](int, const Model&) -> std::optional<SolveResult> {
    return answer(SolveStatus::Infeasible);
  });
  CHECK_THROWS_WITH_AS(settle(small(kFour), &never), "The floor solve found no schedule", Failure);
  // The deadline already gone.
  ExactOptions late;
  double clock = 0;
  late.now = [&clock] { return clock += 60'000; };
  CHECK_THROWS_WITH_AS(settle(small(kFour), nullptr, late), "The targets solve ran out of time",
                       Failure);
  // Too many columns.
  ExactOptions narrow;
  narrow.maxColumns = 1;
  try {
    settle(small(kFour), nullptr, narrow);
    FAIL("expected a failure");
  } catch (const Failure& failure) {
    CHECK(failure.failure == "broken");
    CHECK(failure.columns == 144);
    CHECK(failure.limit == 1);
  }
}

namespace {
// The process's peak resident memory so far, in bytes.
int64_t peakBytes() {
  rusage usage{};
  getrusage(RUSAGE_SELF, &usage);
#ifdef __APPLE__
  return static_cast<int64_t>(usage.ru_maxrss);
#else
  return static_cast<int64_t>(usage.ru_maxrss) * 1024;
#endif
}
}  // namespace

TEST_CASE("a model far over the column limit is counted, not allocated, and is broken") {
  // Sixty teams on every evening and weekend of half a year: millions of
  // game columns, which would take gigabytes to allocate.
  std::vector<std::string> teams;
  for (int i = 0; i < 60; ++i) teams.push_back("tem_" + std::to_string(i));
  Run run = small(teams, 20);
  run.divisions[0].startsOn = "2027-03-01";
  run.divisions[0].endsOn = "2027-08-31";
  run.divisions[0].gameMinutes = 30;
  run.divisions[0].bufferMinutes = 0;
  run.divisions[0].windows = {
      {"2027-03-01", "2027-08-31", {{{0, 1, 2, 3, 4, 5, 6}, "00:00", "24:00"}}}};
  run.fields[0].hours = {{{0, 1, 2, 3, 4, 5, 6}, "06:00", "23:00"}};
  const int64_t before = peakBytes();
  try {
    settle(run);
    FAIL("expected a failure");
  } catch (const Failure& failure) {
    CHECK(failure.failure == "broken");
    CHECK(failure.limit == 400'000);
    CHECK(failure.columns > 10 * failure.limit);
  }
  // Well under what the columns would take, about 50 bytes each.
  CHECK(peakBytes() - before < 256 * 1024 * 1024);
}

TEST_CASE("at the floors, the most games that fit: uneven totals when floors cannot all be reached") {
  Run run = small(std::vector<std::string>{"tem_hawks", "tem_owls", "tem_foxes", "tem_bears",
                                           "tem_wolves", "tem_lynx", "tem_elks"},
                  30);
  run.divisions[0].endsOn = "2027-03-06";
  run.divisions[0].windows = {{"2027-03-01", "2027-03-31", {{{6}, "08:00", "18:00"}}}};
  run.fields[0].hours = {{{6}, "08:00", "09:30"}};
  fixtures::Game played;
  played.key = "g1";
  played.home = "tem_hawks";
  played.away = "tem_owls";
  played.field = "";
  played.start = fixtures::at("2027-03-07T15:00:00Z");
  run.fixed = {played};
  const Settled result = settled(run);
  CHECK(result.settlement.lowered);
  CHECK(result.settlement.targets[0].regular == 1);
  CHECK(result.settlement.matchups.size() == 1);  // the one slot
}

TEST_CASE("required matchups: the most placed, each once, and the cause of the rest") {
  Run run;
  run.divisions[0].endsOn = "2027-04-30";
  run.divisions[0].windows = {{"2027-03-01", "2027-04-30", {{{6}, "08:00", "18:00"}}}};
  run.required = true;
  run.matchups = {{"row_1", "sea_demo", "tem_hawks", "tem_owls"},
                  {"row_2", "sea_demo", "tem_bears", "tem_foxes"},
                  {"row_x", "sea_other", "tem_hawks", "tem_owls"}};
  const Settled all = settled(run);
  REQUIRE(all.settlement.matchups.size() == 2);
  CHECK(all.settlement.slots[0] != nullptr);
  CHECK(all.settlement.slots[1] != nullptr);
  CHECK(all.settlement.matchups[0].key == "row_1");

  // One Saturday with room for one game: field time.
  Run one = run;
  one.divisions[0].endsOn = "2027-03-06";
  one.fields[0].hours = {{{6}, "08:00", "09:30"}};
  const Settled tight = settled(one);
  CHECK((tight.settlement.slots[0] == nullptr) != (tight.settlement.slots[1] == nullptr));
  CHECK(cause(tight.settlement, 0, GameKind::Required) == "requiredUnplaced");

  // A manager booked all of the one Saturday.
  Run managed = one;
  managed.fields[0].hours = {{{6}, "08:00", "18:00"}};
  managed.matchups.resize(1);
  managed.headCoaches = {{"tem_hawks", "coach:one"}, {"tem_outside", "coach:one"}};
  managed.bookings = {firstSaturday({"tem_outside"})};
  managed.matchups.push_back({"row_2", "sea_demo", "tem_bears", "tem_foxes"});
  const Settled held = settled(managed);
  CHECK(held.settlement.slots[0] == nullptr);
  CHECK(cause(held.settlement, 0, GameKind::Required) == "manager");

  // A team busy all season: no column at all, no single rule to blame.
  Run busy = run;
  busy.bookings = {{"", {"tem_hawks"}, false, fixtures::at("2027-02-01T00:00:00Z"),
                    fixtures::at("2027-08-01T00:00:00Z")}};
  const Settled away = settled(busy);
  CHECK(away.settlement.slots[0] == nullptr);
  CHECK(away.settlement.slots[1] != nullptr);
  CHECK(cause(away.settlement, 0, GameKind::Required) == "none");

  // A stand-in placement solve that fails is broken; nothing to place is fine.
  const Solver failing = [](const Model&, double) { return answer(SolveStatus::TimeLimit); };
  CHECK_THROWS_AS(settle(run, &failing), Failure);
  Run nothing = run;
  nothing.matchups.clear();
  CHECK(settled(nothing).settlement.matchups.empty());
}

TEST_CASE("required matchups alike but for their closed days are placed each off its own") {
  Run run;
  run.required = true;
  run.closedDays = {{"2027-03-06", "2027-03-13", "2027-03-20"},
                    {"2027-03-06", "2027-03-20", "2027-03-27"}};
  run.matchups = {{"late", "sea_demo", "tem_hawks", "tem_owls", false, 0},
                  {"early", "sea_demo", "tem_hawks", "tem_owls", false, 1}};
  for (const double seed : {1, 7, 19}) {
    run.seed = seed;
    const Settled result = settled(run);
    REQUIRE(result.settlement.slots[0] != nullptr);
    REQUIRE(result.settlement.slots[1] != nullptr);
    CHECK(result.settlement.slots[0]->point.day == parseDate("2027-03-27"));
    CHECK(result.settlement.slots[1]->point.day == parseDate("2027-03-13"));
  }
}

TEST_CASE("required matchups: the model's time starts with the settle, so the steps add up") {
  Run run;
  run.divisions[0].endsOn = "2027-04-30";
  run.divisions[0].windows = {{"2027-03-01", "2027-04-30", {{{6}, "08:00", "18:00"}}}};
  run.required = true;
  run.matchups = {{"row_1", "sea_demo", "tem_hawks", "tem_owls"},
                  {"row_2", "sea_demo", "tem_bears", "tem_foxes"}};
  const Stepped placed = stepped(run, highsSolver(7));
  CHECK(placed.steps == std::vector<std::string>{"+model", "-model", "+placement", "-placement"});
  CHECK(placed.spanMs == 100);
  CHECK(placed.reportedMs == placed.spanMs);

  // Nothing to place: the model's step, started before its candidates were
  // found, still ends.
  Run nothing = run;
  nothing.matchups.clear();
  const Stepped none = stepped(nothing, highsSolver(7));
  CHECK(none.steps == std::vector<std::string>{"+model", "-model"});
  CHECK(none.reportedMs == 0);
}

TEST_CASE("required matchups packed against what already holds the field and the teams") {
  Run run;
  run.divisions[0].regularGames = 1;
  run.divisions[0].endsOn = "2027-03-06";
  run.divisions[0].windows = {{"2027-03-01", "2027-03-06", {{{6}, "08:00", "14:20"}}}};
  run.fields[0].hours = {{{6}, "08:00", "14:20"}};
  fixtures::Game fixed;
  fixed.key = "f1";
  fixed.home = "tem_wolves";
  fixed.away = "tem_lynx";
  fixed.start = fixtures::at("2027-03-06T15:25:00Z");
  run.fixed = {fixed};
  run.bookings = {{"fld_one", {}, false, fixtures::at("2027-03-06T13:00:00Z"),
                   fixtures::at("2027-03-06T13:50:00Z")},
                  {"", {"tem_hawks"}, false, fixtures::at("2027-03-06T14:00:00Z"),
                   fixtures::at("2027-03-06T14:10:00Z")}};
  run.required = true;
  run.matchups = {{"row_1", "sea_demo", "tem_hawks", "tem_owls"},
                  {"row_2", "sea_demo", "tem_bears", "tem_foxes"}};
  const Settled result = settled(run);
  CHECK(result.settlement.slots[0] != nullptr);
  CHECK(result.settlement.slots[1] != nullptr);
}

TEST_CASE("regular games only: 8 a team, no exhibition column; a fixed exhibition game holds its time and counts toward no total") {
  Run run;
  run.divisions[0].participants = {"tem_hawks", "tem_owls", "tem_foxes", "tem_bears", "tem_otters"};
  run.divisions[0].regularGames = 8;
  // An older server's exhibition keys are read past.
  run.divisions[0].olderKeys = true;
  run.divisions[0].endsOn = "2027-04-30";
  run.divisions[0].windows = {{"2027-03-01", "2027-04-30", {{{6}, "08:00", "18:00"}}}};
  const Settled result = settled(run);
  CHECK(result.settlement.targets[0].regular == 8);
  CHECK(!result.settlement.lowered);
  for (const auto& team : run.divisions[0].participants) CHECK(result.teams.at(team) == 8);
  for (const Matchup& matchup : result.settlement.matchups) CHECK(!matchup.exhibition);

  // The first model's columns: the games, the target and the parity row's
  // `half`, and nothing else.
  const auto context = fixtures::context(run);
  const auto model = targetModel(*context, 400'000);
  REQUIRE(model);
  REQUIRE(model->targetCols.size() == 1);
  const size_t games = static_cast<size_t>(model->targetCols[0]);
  CHECK(model->model.colLower.size() == games + 2);
  for (size_t j = 0; j < games; ++j) CHECK(model->model.colCost[j] == 0);

  // Hawks host Otters in two exhibitions already on the field: each holds
  // its field and both teams, and neither counts toward their 8.
  Run played = run;
  fixtures::Game game;
  game.key = "x1";
  game.home = "tem_hawks";
  game.away = "tem_otters";
  game.exhibition = true;
  game.start = fixtures::at("2027-03-06T14:00:00Z");
  played.fixed = {game, game};
  played.fixed[1].key = "x2";
  played.fixed[1].start = fixtures::at("2027-03-13T14:00:00Z");
  const Settled held = settled(played);
  CHECK(held.settlement.targets[0].regular == 8);
  for (const auto& team : run.divisions[0].participants) CHECK(held.teams.at(team) == 8);
  const auto& fixed = held.context->divisions[0].fixed;
  REQUIRE(fixed.size() == 2);
  for (size_t i = 0; i < held.settlement.slots.size(); ++i) {
    const Slot* slot = held.settlement.slots[i];
    REQUIRE(slot != nullptr);
    for (const FixedPoint& point : fixed) {
      const Instant start = fixtures::at(point.game == 0 ? "2027-03-06T14:00:00Z"
                                                         : "2027-03-13T14:00:00Z");
      const Instant end = start + 90 * kMinute;
      if (slot->start >= end || slot->end <= start) continue;
      CHECK(slot->field != 0);
      const Matchup& matchup = held.settlement.matchups[i];
      for (const int team : {matchup.home, matchup.away}) {
        const std::string name = held.context->input->teams.name(team);
        CHECK(name != "tem_hawks");
        CHECK(name != "tem_otters");
      }
    }
  }
}

TEST_CASE("a model's rows hold through the build: switch time, buffers, managers across divisions") {
  // Managers who coach in two divisions on two fields.
  Run run;
  run.fields.push_back(fixtures::Field{});
  run.fields[1].id = "fld_two";
  fixtures::Division a = run.divisions[0];
  a.participants = {"tem_hawks", "tem_owls"};
  a.regularGames = 3;
  a.windows = {{"2027-03-01", "2027-03-31", {{{6}, "08:00", "12:00"}}}};
  fixtures::Division b = a;
  b.id = "sea_other";
  b.participants = {"tem_foxes", "tem_bears"};
  b.fieldIds = {"fld_two"};
  run.divisions = {a, b};
  run.headCoaches = {{"tem_hawks", "coach:x"}, {"tem_foxes", "coach:x"}};
  const Settled result = settled(run);
  CHECK(result.teams.at("tem_hawks") == 3);
  CHECK(result.teams.at("tem_foxes") == 3);
}

TEST_CASE("the largest run one build supports is under the column limit, and a league more is over it") {
  const auto largest = fixtures::context(fixtures::largestRun(3));
  // Three leagues of C(10,2) and C(8,2) pairs in 300 slots, and the group's
  // 10 home teams of each and 20 visitors.
  const int64_t columns = 3 * (45 + 28) * 300 + 3 * 10 * 20 * 300;
  CHECK(columns == 245'700);
  const auto model = targetModel(*largest, 400'000);
  REQUIRE(model);
  int64_t games = 0;
  for (size_t j = 0; j < model->model.colUpper.size(); ++j)
    if (model->model.colCost[j] == 0 && model->model.colUpper[j] == 1) ++games;
  CHECK(games >= columns);
  CHECK(targetModel(*largest, columns));
  CHECK(!targetModel(*largest, columns - 1));
  const auto more = fixtures::context(fixtures::largestRun(4));
  CHECK(!targetModel(*more, 400'000));
  CHECK(!targetModel(*more, 447'599));
}

TEST_CASE("a large run with groups is settled from a sample of its slots, its solution one of the full model") {
  // Three leagues of 6 teams: 13,500 pairs' columns and 64,800 crossovers.
  Run run = fixtures::largestRun(3);
  run.divisions = {run.divisions[0], run.divisions[2], run.divisions[4]};
  for (fixtures::Division& division : run.divisions) division.participants.resize(6);
  const auto context = fixtures::context(run);
  const auto full = targetModel(*context, 400'000);
  REQUIRE(full);
  const size_t columns = full->model.colCost.size();
  const Solver highs = highsSolver(7);

  std::vector<size_t> sizes;
  const Solver counting = [&](const Model& model, const Limits& limits) {
    sizes.push_back(model.colCost.size());
    return highs(model, limits);
  };
  const Settled sampled = settled(run, &counting);
  // The pairings, then the sample; never the full model.
  REQUIRE(sizes.size() == 2);
  CHECK(sizes[0] < 1000);
  CHECK(sizes[1] < columns / 2);
  CHECK(sampled.settlement.provenOptimal);
  for (const auto& [team, games] : sampled.teams) CHECK(games == 12);
  CHECK(sampled.teams.size() == 18);

  // A sample that falls short is only the full model's start: a schedule that
  // keeps every rule there.
  int calls = 0;
  const Solver short_ = [&](const Model& model, const Limits& limits) -> SolveResult {
    if (++calls <= 2) {
      SolveResult result = highs(model, limits);
      result.objective -= 1;
      return result;
    }
    CHECK(model.colCost.size() == columns);
    REQUIRE(model.start.size() == columns);
    for (size_t row = 0; row < model.rowLower.size(); ++row) {
      double sum = 0;
      for (int k = model.rowStart[row]; k < model.rowStart[row + 1]; ++k)
        sum += model.rowValue[static_cast<size_t>(k)] *
               model.start[static_cast<size_t>(model.rowIndex[static_cast<size_t>(k)])];
      if (sum < model.rowLower[row] - 1e-6 || sum > model.rowUpper[row] + 1e-6)
        FAIL("the start breaks row " << row);
    }
    return {SolveStatus::Optimal, 0, model.start};
  };
  const Settled started = settled(run, &short_);
  CHECK(calls == 3);
  for (const auto& [team, games] : started.teams) CHECK(games == 12);

  // No pairings, and a sample with no schedule, leave the full model to a
  // solve of its own.
  calls = 0;
  const Solver none = [&](const Model& model, const Limits&) -> SolveResult {
    if (++calls <= 2) return {SolveStatus::Infeasible, 0, {}};
    CHECK(model.start.empty());
    CHECK(model.colCost.size() == columns);
    return {SolveStatus::Error, 0, {}};
  };
  CHECK_THROWS_AS(settle(run, &none), Failure);
  CHECK(calls == 3);
}

TEST_CASE("a sample settles a group whose teams must meet a division more often than in proportion") {
  // 54 of 126 are the first division's, half of them against each other one's:
  // 4.5 a team of theirs, where in proportion a team of 6 plays it 4 times.
  Run run = fixtures::largestRun(3);
  run.divisions = {run.divisions[0], run.divisions[2], run.divisions[4]};
  for (fixtures::Division& division : run.divisions) division.participants.resize(6);
  run.groups[0].each = {9, 6, 6};
  const auto context = fixtures::context(run);
  const auto full = targetModel(*context, 400'000);
  REQUIRE(full);
  const Solver highs = highsSolver(7);
  std::vector<size_t> sizes;
  const Solver counting = [&](const Model& model, const Limits& limits) {
    sizes.push_back(model.colCost.size());
    return highs(model, limits);
  };
  const Settled sampled = settled(run, &counting);
  REQUIRE(sizes.size() == 2);
  CHECK(sizes[0] < 1000);
  CHECK(sizes[1] < full->model.colCost.size() / 2);
  CHECK(sampled.settlement.provenOptimal);
  std::map<std::string, int> crossovers;
  for (const Matchup& matchup : sampled.settlement.matchups)
    if (matchup.crossing)
      for (const int team : {matchup.home, matchup.away})
        crossovers[sampled.context->input->teams.name(team)]++;
  for (size_t i = 0; i < run.divisions.size(); ++i)
    for (const std::string& team : run.divisions[i].participants) {
      CHECK(crossovers[team] == run.groups[0].each[i]);
      CHECK(sampled.teams.at(team) == 12);
    }
}

TEST_CASE("a division that asks for no crossover has no column of one") {
  auto games = [](const std::vector<int>& each) {
    const auto context = fixtures::context(fixtures::groupOf({2, 2, 2}, each));
    const auto model = targetModel(*context, 400'000);
    REQUIRE(model);
    size_t columns = 0;
    for (size_t j = 0; j < model->model.colUpper.size(); ++j)
      if (model->model.integer[j] != 0 && model->model.colUpper[j] == 1 &&
          model->model.colCost[j] == 0)
        ++columns;
    return columns;
  };
  const size_t all = games({2, 2, 2});
  const size_t pair = games({2, 0, 2});
  // Each division's teams visit two others', or the one that asks too.
  CHECK(pair < all / 2);
  CHECK(pair > 0);
  CHECK(games({0, 0, 0}) == games({2, 0, 0}));
}

namespace {

// A division as a sweep has it: its teams, and each one's crossovers.
struct Asking {
  int teams;
  int each;
};

// Every group of `count` of these divisions, in their order and a division more
// than once, whose games fit.
void fitting(const std::vector<Asking>& kinds, size_t count, std::vector<Asking> chosen,
             size_t from, std::vector<std::vector<Asking>>& out) {
  if (chosen.size() < count) {
    for (size_t i = from; i < kinds.size(); ++i) {
      std::vector<Asking> next = chosen;
      next.push_back(kinds[i]);
      fitting(kinds, count, std::move(next), i, out);
    }
    return;
  }
  int total = 0;
  int most = 0;
  for (const Asking& division : chosen) {
    total += division.teams * division.each;
    most = std::max(most, division.teams * division.each);
  }
  if (total > 0 && 2 * most <= total) out.push_back(std::move(chosen));
}

// How many games short of its total, less one team's when that is odd, a group
// settles at.
int shortBy(const std::vector<Asking>& group) {
  std::vector<int> sizes;
  std::vector<int> each;
  int total = 0;
  for (const Asking& division : group) {
    sizes.push_back(division.teams);
    each.push_back(division.each);
    total += division.teams * division.each;
  }
  // Four Saturdays of five starts: room for them all in a small model.
  Run run = fixtures::groupOf(sizes, each);
  for (fixtures::Division& division : run.divisions) {
    division.maxWeekend = 5;
    division.windows = {{"2027-04-03", "2027-04-24", {{{6}, "08:00", "18:00"}}}};
  }
  const Settlement settlement = settle(run);
  return total / 2 -
         static_cast<int>(std::count_if(settlement.slots.begin(), settlement.slots.end(),
                                        [](const Slot* slot) { return slot != nullptr; }));
}

}  // namespace

TEST_CASE("every group of divisions that fits is placed whole") {
  std::vector<Asking> three;
  for (int teams = 2; teams <= 4; ++teams)
    for (int each = 0; each <= 4; ++each) three.push_back({teams, each});
  std::vector<Asking> four;
  for (const int teams : {2, 3})
    for (const int each : {1, 2, 4, 6}) four.push_back({teams, each});
  std::vector<std::vector<Asking>> groups;
  fitting(three, 3, {}, 0, groups);
  fitting(four, 4, {}, 0, groups);
  CHECK(groups.size() > 500);
  // Hundreds of solves, each one thread's: as many at once as there are cores.
  // Coverage counts no two threads' lines at once, so its build takes a few of
  // the groups, one at a time.
  unsigned threads = std::max(2U, std::thread::hardware_concurrency());
#ifdef SCHEDULER_COVERAGE
  threads = 1;
  constexpr size_t kEach = 25;
  for (size_t i = 0; i * kEach < groups.size(); ++i) groups[i] = groups[i * kEach];
  groups.resize((groups.size() + kEach - 1) / kEach);
#endif
  std::vector<int> missing(groups.size(), -1);
  std::atomic<size_t> next{0};
  std::vector<std::future<void>> workers;
  for (unsigned i = 0; i < threads; ++i)
    workers.push_back(std::async(std::launch::async, [&] {
      for (size_t at = next++; at < groups.size(); at = next++) missing[at] = shortBy(groups[at]);
    }));
  for (std::future<void>& worker : workers) worker.get();
  for (size_t i = 0; i < groups.size(); ++i) {
    std::string name;
    for (const Asking& division : groups[i])
      name += " " + std::to_string(division.teams) + "x" + std::to_string(division.each);
    INFO(name);
    CHECK(missing[i] == 0);
  }
}

// ------------------------------------------------------ field priorities

namespace {

// The games each division has on each field: "10u@north".
std::map<std::string, int> fieldsOf(const Settled& settled) {
  std::map<std::string, int> out;
  const Input& input = *settled.context->input;
  for (size_t i = 0; i < settled.settlement.slots.size(); ++i)
    if (const Slot* slot = settled.settlement.slots[i])
      out[settled.settlement.matchups[i].divisionId + "@" + input.fieldNames.name(slot->field)]++;
  return out;
}

// A 10U and a 12U of `teams` teams each, on Oak North and Oak South, each
// field open for `slots` games on each of `weeks` Saturdays; `games` a team.
Run oakFields(int teams, int slots, int weeks = 1, int games = 1) {
  Run run;
  run.divisions.clear();
  run.fields.clear();
  const int minutes = 8 * 60 + slots * 100;
  std::string until = std::to_string(100 + minutes / 60) + ":" + std::to_string(100 + minutes % 60);
  until = until.substr(1, 3) + until.substr(5);
  for (const char* id : {"10u", "12u"}) {
    fixtures::Division division;
    division.id = id;
    division.participants.clear();
    for (int team = 0; team < teams; ++team)
      division.participants.push_back(std::string("tem_") + id + "_" + std::to_string(team));
    division.fieldIds = {"north", "south"};
    division.regularGames = games;
    division.startsOn = "2027-03-06";
    division.endsOn = isoString(fixtures::at("2027-03-06T12:00:00Z") +
                                (weeks - 1) * 7 * int64_t{86'400'000})
                          .substr(0, 10);
    division.windows = {{"2027-03-06", division.endsOn, {{{6}, "08:00", until}}}};
    run.divisions.push_back(division);
  }
  for (const char* id : {"north", "south"}) {
    fixtures::Field field;
    field.id = id;
    field.hours = {{{6}, "08:00", until}};
    run.fields.push_back(field);
  }
  return run;
}

void rank(Run& run, size_t division, int north, int south) {
  run.divisions[division].fieldRanks = {{"north", north}, {"south", south}};
}

// The name a phase of a stage's solves has.
std::string phaseOf(Stage stage) {
  switch (stage) {
    case Stage::Targets:
      return "targets";
    case Stage::Placement:
      return "placement";
    case Stage::BookedOver:
      return "bookedOver";
    case Stage::FieldPriority:
      return "fieldPriority";
    default:
      return "cause";
  }
}

// Settles a run, counting the solves of each phase.
struct Ranked {
  double limitMs = 40'000;
  double clock = 0;
  // How far the clock moves each time it is read.
  double tick = 0;
  // Each phase as it starts, `limit` for each question, and `!` before a phase
  // that ended unfinished.
  std::vector<std::string> steps;
  // The answers in turn, the last for every question after it.
  std::vector<Decision> answers;
  size_t asked = 0;
  std::vector<json::Value> limits;
  std::map<std::string, int> solves;
  // The time limit each solve was given, in seconds, by phase.
  std::map<std::string, std::vector<double>> seconds;
  // The most times HiGHS ran for one solve.
  int runs = 1;
  // Stands in for the priority solves, by their turn.
  std::function<std::optional<SolveResult>(int, const Model&)> pass;
  // How many seconds of work a solve of each phase is, and those done: a
  // stand-in for a slow machine, which pauses as HiGHS does, or stops at the
  // limit it is given with the schedule it started from.
  std::map<std::string, int> work;
  std::map<std::string, int> worked;

  Settled settle(const Run& run) {
    Reporter reporter;
    reporter.emit = [this](const std::string& text) {
      const json::Value event = json::parse(text);
      const std::string kind = fixtures::text(event.find("kind"));
      if (kind == "phase-start") steps.push_back(fixtures::text(event.find("phase")));
      if (kind == "limit") {
        steps.push_back("limit");
        limits.push_back(event);
      }
      const json::Value* detail = event.find("detail");
      if (kind == "phase" && detail != nullptr && detail->find("unfinished") != nullptr)
        steps.push_back("!" + fixtures::text(event.find("phase")));
    };
    reporter.decide = [this] {
      const Decision answer = answers.at(std::min(asked, answers.size() - 1));
      ++asked;
      return answer;
    };
    Session session(&reporter, limitMs, [this] { return clock += tick; });
    ExactOptions options;
    options.session = &session;
    const Solver solver = [&](const Model& model, const Limits& given) -> SolveResult {
      const std::string phase = phaseOf(given.stage);
      const int turn = solves[phase]++;
      seconds[phase].push_back(given.seconds);
      if (given.stage == Stage::FieldPriority && pass)
        if (const auto answer = pass(turn, model)) return *answer;
      const auto needs = work.find(phase);
      if (needs != work.end() && needs->second > 0) {
        session.startSolve();
        const double until = clock + given.seconds * 1000;
        const auto placed = std::count_if(model.start.begin(), model.start.end(),
                                          [](double value) { return value > 0.5; });
        for (int step = 0; step < needs->second; ++step) {
          SolveResult stopped{SolveStatus::Optimal, 0, model.start};
          stopped.proven = false;
          if (clock >= until) return stopped;
          if (given.stage != Stage::Cause && session.due()) {
            const int games = placed > 0 ? given.boundGames(0) : 0;
            const Decision decision =
                session.pause(given.stage, games, games, given.prioritiesWait);
            if (decision == Decision::Use) return stopped;
            if (decision == Decision::Cancel) return {SolveStatus::Error, 0, {}};
          }
          clock += 1000;
          worked[phase]++;
        }
        // The answer, on a clock that stands still.
        return highsSolver(7)(model, 60);
      }
      const SolveResult result = highsSolver(7, &session)(model, given);
      runs = std::max(runs, result.runs);
      return result;
    };
    Settled out;
    out.context = fixtures::context(run);
    out.settlement = exactSettle(*out.context, solver, options);
    out.teams = replay(*out.context, out.settlement);
    return out;
  }
};

using Fields = std::map<std::string, int>;

}  // namespace

TEST_CASE("field priorities: the numbers a division is sent, in tenths, and the levels that compete") {
  Run run = oakFields(2, 1);
  CHECK(fixtures::context(run)->levels.empty());
  rank(run, 0, 20, 20);
  rank(run, 1, 20, 20);
  CHECK(fixtures::context(run)->levels.empty());
  // A field left out has 1; one not in the run is passed over.
  run.divisions[0].fieldRanks = {{"north", 49}, {"elsewhere", 70}};
  const auto context = fixtures::context(run);
  CHECK(context->levels == std::vector<int>{49, 20, 10});
  const int north = context->input->fieldNames.find("north");
  for (const Slot& slot : context->divisions[0].slots)
    CHECK(slot.rank == (slot.field == north ? 49 : 10));
  // One division's row alone competes; a field it does not use has none.
  rank(run, 0, 30, 40);
  run.divisions[1].fieldIds = {"south"};
  run.divisions[1].fieldRanks = {{"north", 90}, {"south", 40}};
  const auto alone = fixtures::context(run);
  CHECK(alone->levels == std::vector<int>{40, 30});
  CHECK(alone->divisions[1].settings().fieldRank[static_cast<size_t>(north)] == 0);
  // Every number past the fifth shares the sixth level.
  std::vector<std::string> fields;
  run.fields.clear();
  std::map<std::string, int> ranks;
  for (int i = 0; i < 20; ++i) {
    fixtures::Field field;
    field.id = "f" + std::to_string(i);
    run.fields.push_back(field);
    fields.push_back(field.id);
    ranks[field.id] = 10 * (i + 1);
  }
  run.divisions.resize(1);
  run.divisions[0].fieldIds = fields;
  run.divisions[0].fieldRanks = ranks;
  CHECK(fixtures::context(run)->levels == std::vector<int>{200, 190, 180, 170, 160, 10});
  run.divisions[0].fieldRanks["f0"] = 9;
  CHECK_THROWS(fixtures::context(run));
}

TEST_CASE("field priorities: equal numbers run the solves and phases of none") {
  Run run = oakFields(8, 4);
  Ranked none;
  none.settle(run);
  CHECK(none.solves.count("fieldPriority") == 0);
  rank(run, 0, 50, 50);
  rank(run, 1, 50, 50);
  Ranked equal;
  equal.settle(run);
  CHECK(equal.steps == none.steps);
  CHECK(equal.solves == none.solves);
  // Numbers that differ add a phase for each level.
  rank(run, 1, 50, 40);
  Ranked differing;
  differing.settle(run);
  CHECK(std::count(differing.steps.begin(), differing.steps.end(), "fieldPriority") == 2);
}

TEST_CASE("field priorities: a field with one slot goes to the division with the higher number on it") {
  // 10U has Oak North 5 and Oak South 4, 12U 2 and 1, and each one game.
  Run run = oakFields(2, 1);
  rank(run, 0, 50, 40);
  rank(run, 1, 20, 10);
  Ranked ranked;
  const Settled tens = ranked.settle(run);
  CHECK(fieldsOf(tens) == Fields{{"10u@north", 1}, {"12u@south", 1}});
  CHECK(std::count(ranked.steps.begin(), ranked.steps.end(), "fieldPriority") == 4);
  // The other way about, the 12U has it.
  rank(run, 0, 20, 10);
  rank(run, 1, 50, 40);
  CHECK(fieldsOf(settled(run)) == Fields{{"10u@south", 1}, {"12u@north", 1}});
}

TEST_CASE("field priorities: every game on the higher number, and what it cannot hold on the next") {
  Run run = oakFields(8, 4);
  run.divisions.resize(1);
  for (const bool north : {true, false}) {
    CAPTURE(north);
    rank(run, 0, north ? 50 : 10, north ? 10 : 50);
    CHECK(fieldsOf(settled(run)) == Fields{{north ? "10u@north" : "10u@south", 4}});
  }
  // Three slots each: the count is that of equal numbers, one on the next.
  Run less = oakFields(8, 3);
  less.divisions.resize(1);
  Ranked equal;
  CHECK(placedOf(equal.settle(less)) == 4);
  CHECK(equal.solves.count("fieldPriority") == 0);
  CHECK(std::count(equal.steps.begin(), equal.steps.end(), "fieldPriority") == 0);
  rank(less, 0, 50, 10);
  CHECK(fieldsOf(settled(less)) == Fields{{"10u@north", 3}, {"10u@south", 1}});
  // Two divisions that just fill both fields, each the first on its own.
  Run full = oakFields(6, 3);
  const Settled before = settled(full);
  rank(full, 0, 50, 10);
  rank(full, 1, 10, 50);
  const Settled after = settled(full);
  CHECK(placedOf(after) == placedOf(before));
  CHECK(fieldsOf(after) == Fields{{"10u@north", 3}, {"12u@south", 3}});
}

TEST_CASE("field priorities: they never book over more time, nor cost a game") {
  // Oak North, the higher, is another league's all day: four games fit on Oak
  // South without it.
  Run run = oakFields(8, 4);
  run.divisions.resize(1);
  rank(run, 0, 50, 10);
  fixtures::Booking taken = fixtures::softly(saturday(14, 0), saturday(22, 0));
  taken.field = "north";
  run.bookings = {taken};
  Ranked free;
  const Settled kept = free.settle(run);
  CHECK(overOf(kept) == 0);
  CHECK(fieldsOf(kept) == Fields{{"10u@south", 4}});
  // The higher number is solved for; every game has the lower one or more.
  CHECK(free.solves["fieldPriority"] == 1);
}

TEST_CASE("field priorities: a crossover has its home division's number") {
  // Two divisions of one group, a field each and one crossover a team. The
  // hosts are the west's, whose field has the higher number.
  for (const bool west : {true, false}) {
    CAPTURE(west);
    Run run = oakFields(1, 2);
    run.divisions[0].fieldIds = {"north"};
    run.divisions[1].fieldIds = {"south"};
    run.divisions[0].fieldRanks = {{"north", west ? 50 : 10}};
    run.divisions[1].fieldRanks = {{"south", west ? 10 : 50}};
    // A second field each, so that the numbers compete.
    fixtures::Field spare = run.fields[0];
    spare.id = "spare";
    run.fields.push_back(spare);
    for (fixtures::Division& division : run.divisions) {
      division.fieldIds.push_back("spare");
      division.fieldRanks["spare"] = 10;
    }
    run.groups = {{"grp", {"10u", "12u"}, 1}};
    CHECK(fieldsOf(settled(run)) == Fields{{west ? "10u@north" : "12u@south", 1}});
  }
}

TEST_CASE("field priorities: twenty numbers are six levels after the count and the booked-over solve") {
  Run run = oakFields(8, 4);
  run.fields.clear();
  int number = 20;
  for (fixtures::Division& division : run.divisions) {
    division.fieldIds.clear();
  }
  for (int i = 0; i < 10; ++i) {
    fixtures::Field field;
    field.id = "f" + std::to_string(i);
    field.hours = {{{6}, "08:00", "09:40"}};
    run.fields.push_back(field);
    for (fixtures::Division& division : run.divisions) {
      division.fieldIds.push_back(field.id);
      division.fieldRanks[field.id] = 10 * number--;
    }
  }
  fixtures::Booking taken = fixtures::softly(saturday(14, 0), saturday(15, 40));
  taken.field = "f0";
  fixtures::Booking other = taken;
  other.field = "f1";
  fixtures::Booking third = taken;
  third.field = "f2";
  run.bookings = {taken, other, third};
  Ranked ranked;
  const Settled settled = ranked.settle(run);
  CHECK(ranked.solves == std::map<std::string, int>{
                             {"targets", 1}, {"bookedOver", 1}, {"fieldPriority", 5}});
  CHECK(std::count(ranked.steps.begin(), ranked.steps.end(), "fieldPriority") == 6);
  CHECK(settled.settlement.provenOptimal);
  // None has a limit of its own but the build's; every game is on the last
  // level already, which so is not solved.
  REQUIRE(ranked.seconds["fieldPriority"].size() == 5);
  for (const double seconds : ranked.seconds["fieldPriority"]) CHECK(std::isinf(seconds));
  CHECK(std::isinf(ranked.seconds["bookedOver"].front()));
}

namespace {

// Two divisions of eight on Oak North and Oak South, three Saturdays, three
// games a team: 24 games, 12 on each field. The 10U wants the north, then the
// 12U: four numbers, and so three levels to solve, the 10U's games on the
// north, the 12U's in what is left there, and the lower ones.
Run slowLeague() {
  Run run = oakFields(8, 6, 3, 3);
  rank(run, 0, 50, 10);
  rank(run, 1, 40, 30);
  return run;
}

// The count's solve takes 20 s and each level's 17, more than its share of a
// 75 s limit would be.
Ranked slowly(double limitMs) {
  Ranked ranked;
  ranked.limitMs = limitMs;
  ranked.work = {{"targets", 20}, {"fieldPriority", 17}};
  return ranked;
}

}  // namespace

TEST_CASE("field priorities: a slow level has all the time left, not a share of it") {
  const Settled equal = Ranked{}.settle(oakFields(8, 6, 3, 3));
  Ranked fast;
  const Settled wanted = fast.settle(slowLeague());
  REQUIRE(fieldsOf(wanted)["10u@north"] == 12);
  CHECK(placedOf(wanted) == placedOf(equal));
  const int levels = fast.solves["fieldPriority"];
  REQUIRE(levels >= 2);

  Ranked slow = slowly(20'000 + 17'000 * levels);
  const Settled settled = slow.settle(slowLeague());
  CHECK(fieldsOf(settled) == fieldsOf(wanted));
  // Each level's work done once, up to the last second of the limit, with no
  // question and nothing unfinished.
  CHECK(slow.asked == 0);
  CHECK(slow.solves["fieldPriority"] == levels);
  CHECK(slow.worked["fieldPriority"] == 17 * levels);
  CHECK(std::count(slow.steps.begin(), slow.steps.end(), "!fieldPriority") == 0);
}

TEST_CASE("field priorities: under a limit shorter than a level, going on loses none of its work") {
  Ranked fast;
  const Settled wanted = fast.settle(slowLeague());
  const int levels = fast.solves["fieldPriority"];
  for (const double limitMs : {10'000.0, 1'000.0}) {
    CAPTURE(limitMs);
    Ranked slow = slowly(limitMs);
    slow.answers = {Decision::Continue};
    const Settled settled = slow.settle(slowLeague());
    CHECK(fieldsOf(settled) == fieldsOf(wanted));
    CHECK(placedOf(settled) == placedOf(wanted));
    CHECK(settled.settlement.provenOptimal);
    // The steps of a build with no limit, a question after each limit of them.
    CHECK(slow.solves == fast.solves);
    CHECK(slow.worked["targets"] == 20);
    CHECK(slow.worked["fieldPriority"] == 17 * levels);
    CHECK(slow.asked == static_cast<size_t>((20 + 17 * levels - 1) / (limitMs / 1000)));
    CHECK(fixtures::text(slow.limits.back().find("stage")) == "fieldPriority");
    CHECK(fixtures::number(slow.limits.back().find("bestGames")) == placedOf(wanted));
    CHECK(fixtures::number(slow.limits.back().find("boundGames")) == placedOf(wanted));
    CHECK(slow.limits.back().find("prioritiesWait") == nullptr);
  }
}

TEST_CASE("field priorities: HiGHS paused at every check of a level goes on to the same answer, in one run") {
  Ranked free;
  const Settled wanted = free.settle(slowLeague());
  // The clock moves past the limit between any two checks.
  Ranked checked;
  checked.limitMs = 0.5;
  checked.tick = 1;
  checked.answers = {Decision::Continue};
  const Settled settled = checked.settle(slowLeague());
  CHECK(fieldsOf(settled) == fieldsOf(wanted));
  CHECK(placedOf(settled) == placedOf(wanted));
  CHECK(checked.solves == free.solves);
  CHECK(checked.runs == 1);
  int asked = 0;
  for (const json::Value& limit : checked.limits)
    if (fixtures::text(limit.find("stage")) == "fieldPriority") {
      ++asked;
      CHECK(fixtures::number(limit.find("bestGames")) == placedOf(wanted));
      CHECK(fixtures::number(limit.find("boundGames")) == placedOf(wanted));
    }
  CHECK(asked > 0);
}

TEST_CASE("field priorities: using the schedule is asked once, and says what was not finished") {
  Ranked fast;
  const Settled wanted = fast.settle(slowLeague());
  // The first level takes 17 s of the 25 left, and the second meets the limit.
  Ranked slow = slowly(45'000);
  slow.answers = {Decision::Use, Decision::Cancel};
  const Settled used = slow.settle(slowLeague());
  CHECK(slow.asked == 1);
  CHECK(slow.solves["fieldPriority"] == 2);
  CHECK(placedOf(used) == placedOf(wanted));
  // The level before it stands.
  CHECK(fieldsOf(used)["10u@north"] == fieldsOf(wanted)["10u@north"]);
  // The counts were proven before.
  CHECK(used.settlement.provenOptimal);
  const std::vector<std::string> last(slow.steps.end() - 4, slow.steps.end());
  CHECK(last == std::vector<std::string>{"fieldPriority", "fieldPriority", "limit",
                                         "!fieldPriority"});

  // HiGHS's own answer, stopped at its first check of a level: every question
  // before it is answered to go on.
  Ranked going;
  going.limitMs = 0.5;
  going.tick = 1;
  Ranked stopped = going;
  going.answers = {Decision::Continue};
  going.settle(slowLeague());
  const auto before = std::count_if(
      going.limits.begin(), going.limits.end(), [](const json::Value& limit) {
        return fixtures::text(limit.find("stage")) != "fieldPriority";
      });
  stopped.answers.assign(static_cast<size_t>(before), Decision::Continue);
  stopped.answers.push_back(Decision::Use);
  stopped.answers.push_back(Decision::Cancel);
  const Settled kept = stopped.settle(slowLeague());
  CHECK(stopped.asked == static_cast<size_t>(before) + 1);
  CHECK(placedOf(kept) == placedOf(wanted));
  CHECK(stopped.steps.back() == "!fieldPriority");

  Ranked canceled = slowly(45'000);
  canceled.answers = {Decision::Cancel};
  CHECK_THROWS_WITH_AS(canceled.settle(slowLeague()), "The build was canceled", Failure);

  // A level whose solve fails leaves the schedule as it was, says so, and the
  // next goes on.
  Ranked failing;
  failing.pass = [](int turn, const Model&) -> std::optional<SolveResult> {
    if (turn > 0) return std::nullopt;
    return SolveResult{};
  };
  CHECK(placedOf(failing.settle(slowLeague())) == placedOf(wanted));
  CHECK(failing.asked == 0);
  CHECK(failing.solves["fieldPriority"] >= 2);
  CHECK(std::count(failing.steps.begin(), failing.steps.end(), "!fieldPriority") == 1);
}

TEST_CASE("field priorities: using the schedule in the booked-over solve skips them, and says so") {
  Run run = slowLeague();
  // Another league has the north's first Saturday, so 6 of its 12 games there.
  fixtures::Booking taken = fixtures::softly(saturday(14, 0), saturday(24, 0));
  taken.field = "north";
  run.bookings = {taken};
  Ranked slow = slowly(30'000);
  slow.work["bookedOver"] = 17;
  slow.answers = {Decision::Use, Decision::Cancel};
  const Settled used = slow.settle(run);
  CHECK(placedOf(used) == 24);
  CHECK(slow.asked == 1);
  CHECK(slow.solves.count("fieldPriority") == 0);
  REQUIRE(slow.limits.size() == 1);
  CHECK(fixtures::text(slow.limits[0].find("stage")) == "bookedOver");
  CHECK(slow.limits[0].find("prioritiesWait")->boolean);
  CHECK(fixtures::number(slow.limits[0].find("bestGames")) == 24);
  const std::vector<std::string> last(slow.steps.end() - 5, slow.steps.end());
  CHECK(last == std::vector<std::string>{"bookedOver", "limit", "!bookedOver", "fieldPriority",
                                         "!fieldPriority"});
  // Going on, it is finished, then each level.
  Ranked going = slowly(30'000);
  going.work["bookedOver"] = 17;
  going.answers = {Decision::Continue};
  CHECK(placedOf(going.settle(run)) == 24);
  CHECK(going.worked["bookedOver"] == 17);
  CHECK(std::count(going.steps.begin(), going.steps.end(), "!bookedOver") == 0);
  CHECK(std::count(going.steps.begin(), going.steps.end(), "!fieldPriority") == 0);
  // With no numbers there are none to skip.
  run.divisions[0].fieldRanks.clear();
  run.divisions[1].fieldRanks.clear();
  Ranked alone = slowly(30'000);
  alone.work["bookedOver"] = 17;
  alone.answers = {Decision::Use};
  alone.settle(run);
  REQUIRE(alone.limits.size() == 1);
  CHECK(alone.limits[0].find("prioritiesWait") == nullptr);
  CHECK(alone.steps.back() == "!bookedOver");
}

TEST_CASE("field priorities: a shortfall is explained in the time it had before them") {
  // Ten games a team is 40 games each, and the fields hold 36: both are short.
  Run run = oakFields(8, 6, 3, 10);
  rank(run, 0, 50, 10);
  rank(run, 1, 40, 30);
  Ranked fast;
  const Settled wanted = fast.settle(run);
  REQUIRE(cause(wanted.settlement, 0) != "none");
  REQUIRE(cause(wanted.settlement, 1) != "none");
  const int levels = fast.solves["fieldPriority"];
  REQUIRE(levels >= 1);
  const auto check = [&](Ranked& slow, double left) {
    // The causes need 9 s each, more than their least.
    slow.work["cause"] = 9;
    const Settled settled = slow.settle(run);
    CHECK(placedOf(settled) == placedOf(wanted));
    for (const int division : {0, 1})
      CHECK(cause(settled.settlement, division) == cause(wanted.settlement, division));
    CHECK(slow.seconds["cause"].front() == doctest::Approx(left / 2));
  };
  // The levels take all but a second of the 60 s the count left.
  Ranked all = slowly(0);
  all.work["fieldPriority"] = 59 / levels;
  all.limitMs = 80'000;
  check(all, 60);
  CHECK(all.asked == 0);
  // The schedule used at the limit, with nothing left.
  Ranked used = slowly(80'000);
  used.work["fieldPriority"] = 100;
  used.answers = {Decision::Use, Decision::Cancel};
  check(used, 60);
  CHECK(used.asked == 1);
}

TEST_CASE("field priorities: a recalculation and the floors have them too") {
  Run again = oakFields(8, 4);
  again.divisions.resize(1);
  rank(again, 0, 10, 50);
  again.required = true;
  again.matchups = {{"m1", "10u", "tem_10u_0", "tem_10u_1"}, {"m2", "10u", "tem_10u_2", "tem_10u_3"}};
  CHECK(fieldsOf(settled(again)) == Fields{{"10u@south", 2}});
}

TEST_CASE("field priorities: a large run's levels are settled from a sample of their slots") {
  // Three leagues, each division on a morning and a midday field of its own.
  Run run = fixtures::largestRun(3);
  run.divisions = {run.divisions[0], run.divisions[2], run.divisions[4]};
  const std::vector<int> everyDay{0, 1, 2, 3, 4, 5, 6};
  const std::vector<fixtures::Hours> morning{{everyDay, "08:00", "11:10"}};
  const std::vector<fixtures::Hours> midday{{everyDay, "11:20", "14:30"}};
  run.fields.clear();
  int number = 60;
  for (int league = 0; league < 3; ++league) {
    fixtures::Division& division = run.divisions[static_cast<size_t>(league)];
    division.participants.resize(6);
    const std::string name = std::to_string(league);
    run.fields.push_back(fixtures::leagueField("am" + name, league, 3, morning));
    run.fields.push_back(fixtures::leagueField("noon" + name, league, 3, midday));
    division.fieldIds = {"fld_am" + name, "fld_noon" + name};
    division.fieldRanks["fld_am" + name] = number;
    division.fieldRanks["fld_noon" + name] = number - 10;
    number -= 20;
  }
  const auto context = fixtures::context(run);
  REQUIRE(context->levels.size() == 6);
  const auto full = targetModel(*context, 400'000);
  REQUIRE(full);
  Ranked ranked;
  int whole = 0;
  ranked.pass = [&](int, const Model& model) -> std::optional<SolveResult> {
    const auto open = std::count_if(
        model.colUpper.begin(), model.colUpper.end(), [](double upper) { return upper > 0; });
    if (static_cast<size_t>(open) * 4 > full->model.colCost.size()) ++whole;
    return std::nullopt;
  };
  const Settled settled = ranked.settle(run);
  for (const auto& [team, games] : settled.teams) CHECK(games == 12);
  CHECK(whole == 0);
  // Every game on its host's higher number.
  for (const Slot* slot : settled.settlement.slots) {
    REQUIRE(slot != nullptr);
    const auto& ranks =
        settled.context->divisions[static_cast<size_t>(slot->division)].settings().fieldRank;
    CHECK(slot->rank == *std::max_element(ranks.begin(), ranks.end()));
  }
}
