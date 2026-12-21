// The build end to end, the seeded generator and matchups, the polish, the
// scores and the options, and the failures that replace the search.
#include <algorithm>
#include <atomic>
#include <cmath>
#include <set>

#include "Engine.h"
#include "Fixtures.h"
#include "doctest.h"

using namespace teamstation::scheduler;
using fixtures::Run;

TEST_CASE("mulberry32, shuffles and seeds give random.ts's numbers") {
  const Random random = mulberry32(7);
  CHECK(random() == doctest::Approx(0.011704753153026104).epsilon(1e-15));
  CHECK(random() == doctest::Approx(0.06195825757458806).epsilon(1e-15));
  CHECK(random() == doctest::Approx(0.97690763277933).epsilon(1e-15));
  CHECK(nthSeed(7, 1) == 2654435776u);
  CHECK(nthSeed(4294967295u, 3) == 3668340010u);
  CHECK(shuffled({0, 1, 2, 3, 4}, mulberry32(3)) == std::vector<int>{2, 4, 1, 0, 3});
  CHECK(toUint32(-1) == 4294967295u);
  CHECK(toUint32(4294967297.0) == 1u);
  CHECK(toUint32(NAN) == 0u);
  CHECK(randomIndex([] { return 0.9999999999; }, 3) == 2);
}

TEST_CASE("regularPairs and orient give matchups.ts's answers") {
  std::map<std::pair<int, int>, int> met;
  const std::unordered_map<int, int> needs{{0, 3}, {1, 3}, {2, 3}, {3, 3}};
  CHECK(regularPairs({0, 1, 2, 3}, needs, met, 1) ==
        std::vector<std::pair<int, int>>{{0, 1}, {2, 3}, {0, 2}, {1, 3}, {0, 3}, {1, 2}});
  CHECK(orient({{0, 1}, {0, 2}, {0, 3}, {1, 2}}, {}) ==
        std::vector<std::pair<int, int>>{{0, 1}, {2, 0}, {0, 3}, {1, 2}});
  CHECK(orient({}, {}).empty());
  // A pair over its cap swaps with another.
  std::map<std::pair<int, int>, int> seen{{{0, 1}, 2}};
  const auto swapped = regularPairs({0, 1, 2, 3}, {{0, 1}, {1, 1}, {2, 1}, {3, 1}}, seen, 1);
  CHECK(swapped.size() == 2);
  // A team leaning two ways hosts a chain of games.
  FixedGame home;
  home.home = 0;
  home.away = 5;
  const auto leaned = orient({{0, 1}, {1, 2}, {2, 3}}, {&home, &home});
  int hosted = 0;
  for (const auto& [h, a] : leaned)
    if (h == 0) ++hosted;
  CHECK(hosted == 0);
}

TEST_CASE("names compare as localeCompare orders plain names") {
  CHECK(localeLess("apple", "Banana"));
  CHECK(localeLess("Demo 9", "Demo A"));
  CHECK(localeLess("a b", "a1"));
  CHECK(localeLess("abc", "abcd"));
  CHECK(localeLess("abc", "Abc"));
  CHECK(!localeLess("Abc", "abc"));
  CHECK(localeLess("Zoë", "Zoë!"));
  CHECK(localeLess("a\xc3", "a\xc4"));
  CHECK(!localeLess("same", "same"));
}

TEST_CASE("scores: mixes, tallies, spacing and the comparison") {
  CHECK(compareScores({0, 0, 0, 0, 0, 0, 2}, {1, 0, 0, 0, 0, 0, 0}, kTrueOrder) == -1);
  CHECK(compareScores({0, 0, 0, 0, 0, 0, 0}, {0, 0, 0, 0, 0, 0, 1e-12}, kTrueOrder) == 0);
  // A game on soft time is worse than any other fault but an unplaced game,
  // in every order.
  Score unplaced{};
  unplaced[kUnplaced] = 1;
  Score over{};
  over[kBookedOver] = 1;
  Score others;
  others.fill(100);
  others[kUnplaced] = others[kBookedOver] = 0;
  CHECK(kTrueOrder.size() == kTerms);
  for (const Order& order : kWeightings) {
    CHECK(compareScores(over, others, order) == 1);
    CHECK(compareScores(over, unplaced, order) == -1);
    CHECK(std::set<int>(order.begin(), order.end()).size() == kTerms);
  }
  const int counts[] = {1, 1};
  const int supply[] = {1, 3};
  CHECK(mixDeviation(counts, 2, 2, supply, 4) == doctest::Approx(0.5));
  CHECK(mixDeviation(counts, 2, 0, supply, 4) == 0);
  TeamTally tally(3, 100, 130);
  for (const int day : {101, 102, 102, 120}) tally.add({day, 0, 0});
  CHECK(tally.doubleheaders == 1);
  CHECK(tally.backToBack() == 3);
  CHECK(tally.gaps() == std::vector<int>{1, 1, 18, 10});
  CHECK(tally.unevenness(tally.spanDays()) == 3);
  tally.remove({102, 0, 0});
  CHECK(tally.doubleheaders == 0);
  tally.add({90, 0, 0});  // before the division can still get games
  CHECK(tally.spanDays().size() == 3);
  TeamTally none(0, 0, 10);
  CHECK(none.gaps().empty());
  none.add({5, 0, 0});
  CHECK(none.unevenness(none.spanDays()) == 1);
  CHECK(searchBudget(21) == 8400);
  CHECK(searchBudget(112) == 20'000);
}

TEST_CASE("placing from given slots: the polish keeps every game, and a slot that breaks a rule is refused") {
  Run run;
  const auto context = fixtures::context(run);
  const DivisionContext& division = context->divisions[0];
  const Input& input = *context->input;
  Matchup a{"a", "sea_demo", input.teams.find("tem_hawks"), input.teams.find("tem_owls"), false};
  Matchup b{"b", "sea_demo", input.teams.find("tem_foxes"), input.teams.find("tem_bears"), false};
  const Slot* first = &division.slots[0];
  const Slot* later = &division.slots[division.slots.size() / 2];
  const auto placed = placeFrom(*context, {a, b}, {first, later}, 5, kTrueOrder);
  REQUIRE(placed);
  CHECK(placed->score[kUnplaced] == 0);
  CHECK(placed->slots[0] != nullptr);
  CHECK(placed->slots[1] != nullptr);
  const auto clash = placeFrom(*context, {a, a}, {first, first}, 5, kTrueOrder);
  CHECK(!clash);
  // A game with no slot may be placed by the polish.
  const auto open = placeFrom(*context, {a, b}, {first, nullptr}, 5, kTrueOrder);
  REQUIRE(open);
  CHECK(open->score[kUnplaced] <= 1);
  Matchup stray{"c", "sea_none", a.home, a.away, false};
  CHECK_THROWS_AS(placeFrom(*context, {stray}, {nullptr}, 5, kTrueOrder), Failure);
}

namespace {

const std::vector<int> kEveryDay{0, 1, 2, 3, 4, 5, 6};

struct Open {
  std::string date;
  std::string start;
  std::string end;
};

// Hawks against Owls, `games` times, in these openings of the field only:
// 90 minutes fit one game, 190 two.
Run openings(const std::vector<Open>& open, int games = 1) {
  Run run;
  run.divisions[0].participants = {"tem_hawks", "tem_owls"};
  run.divisions[0].regularGames = games;
  run.divisions[0].windows.clear();
  for (const Open& each : open)
    run.divisions[0].windows.push_back(
        {each.date, each.date, {{kEveryDay, each.start, each.end}}});
  run.fields[0].hours = {{kEveryDay, "08:00", "21:00"}};
  return run;
}

// The Saturday, 08:00 to 09:30 in Chicago, and a weekday evening after it.
const Open kSaturday{"2027-03-06", "08:00", "09:30"};
const Open kWednesday{"2027-03-10", "17:30", "19:00"};
const Open kFriday{"2027-03-12", "17:30", "19:00"};
const int64_t kSaturdayStart = fixtures::at("2027-03-06T14:00:00Z");
const int64_t kSaturdayEnd = fixtures::at("2027-03-06T15:30:00Z");

const Slot* slotAt(const DivisionContext& division, int64_t start) {
  for (const Slot& slot : division.slots)
    if (slot.start == start) return &slot;
  FAIL("no slot then");
  return nullptr;
}

// Hawks against Owls in each of the slots given (0: in none), polished by
// every weighting from several seeds: each answer, or none where a slot
// breaks a hard rule.
std::vector<std::optional<Placement>> polished(const RunContext& context,
                                               const std::vector<int64_t>& starts) {
  const Input& input = *context.input;
  std::vector<Matchup> games;
  std::vector<const Slot*> slots;
  for (const int64_t start : starts) {
    games.push_back({"g" + std::to_string(games.size()), "sea_demo", input.teams.find("tem_hawks"),
                     input.teams.find("tem_owls"), false});
    slots.push_back(start == 0 ? nullptr : slotAt(context.divisions[0], start));
  }
  std::vector<std::optional<Placement>> out;
  for (uint32_t seed = 1; seed <= 4; ++seed)
    for (const Order& order : kWeightings)
      out.push_back(placeFrom(context, games, slots, seed, order));
  return out;
}

// When each game of the build's first option starts.
std::vector<std::string> startsOf(const json::Value& built) {
  std::vector<std::string> out;
  for (const json::Value& game : fixtures::games(built))
    out.push_back(fixtures::text(game.find("startAt")));
  std::sort(out.begin(), out.end());
  return out;
}

// The games the build's first option places over soft bookings.
int bookedOver(const json::Value& built) {
  const auto& options = built.find("options")->array;
  REQUIRE(!options.empty());
  return static_cast<int>(options[0].find("score")->array[kBookedOver].number);
}

}  // namespace

TEST_CASE("a soft booking marks its field time and leaves it open; its teams and head coach stay held") {
  Run run;
  run.headCoaches = {{"tem_owls", "coach"}, {"tem_outside", "coach"}};
  run.bookings = {{"fld_one", {"tem_hawks", "tem_outside"}, false,
                   fixtures::at("2027-03-13T17:00:00Z"), fixtures::at("2027-03-13T18:00:00Z")}};
  // Another size, so the switch time counts too.
  run.bookings[0].size = "46/60";
  const auto hardly = fixtures::context(run);
  run.bookings[0].soft = true;
  const auto softly = fixtures::context(run);
  run.bookings[0].managerOnly = true;
  const auto managers = fixtures::context(run);
  run.bookings.clear();
  const auto unbooked = fixtures::context(run);
  const DivisionContext& hard = hardly->divisions[0];
  const DivisionContext& soft = softly->divisions[0];
  const DivisionContext& none = unbooked->divisions[0];
  CHECK(soft.hasSoft);
  CHECK(!hard.hasSoft);
  CHECK(!none.hasSoft);
  CHECK(!managers->divisions[0].hasSoft);
  REQUIRE(soft.slots.size() == hard.slots.size());
  int over = 0;
  for (size_t i = 0; i < soft.slots.size(); ++i) {
    CAPTURE(i);
    CHECK(soft.fieldFree[i] == 1);
    CHECK(hard.fieldSoft[i] == 0);
    // Soft exactly where the same booking, hard, keeps every game out.
    CHECK(soft.fieldSoft[i] == 1 - hard.fieldFree[i]);
    over += soft.fieldSoft[i];
  }
  CHECK(over > 0);
  const Slot* held = slotAt(soft, fixtures::at("2027-03-13T17:00:00Z"));
  for (const auto& [team, busy] : std::vector<std::pair<const char*, uint8_t>>{
           {"tem_hawks", kBusy}, {"tem_owls", kManagerBusy}, {"tem_foxes", kFree}}) {
    const int id = softly->input->teams.find(team);
    CHECK(*soft.freeOf(id) == *hard.freeOf(id));
    CHECK((*soft.freeOf(id))[held->index] == busy);
  }
  // The capacity counts soft time as open.
  CHECK(fieldCapacity(*softly, soft) == fieldCapacity(*unbooked, none));
  CHECK(fieldCapacity(*hardly, hard) < fieldCapacity(*unbooked, none));
}

TEST_CASE("the polish takes a game off soft time where there is free time, and never puts one there") {
  Run run = openings({kSaturday, kWednesday});
  run.bookings = {fixtures::softly(kSaturdayStart, kSaturdayEnd)};
  const auto context = fixtures::context(run);
  REQUIRE(context->divisions[0].slots.size() == 2);
  const int64_t evening = context->divisions[0].slots[1].start;
  // The division prefers weekends: the free weekday still comes first.
  for (const int64_t given : {kSaturdayStart, evening})
    for (const auto& placed : polished(*context, {given})) {
      REQUIRE(placed);
      REQUIRE(placed->slots[0] != nullptr);
      CHECK(placed->slots[0]->start == evening);
      CHECK(placed->score[kBookedOver] == 0);
      CHECK(placed->score[kPreference] == 2);
    }

  // A game with no slot yet goes to free time too.
  run.divisions[0].windows = openings({kSaturday, kWednesday, kFriday}).divisions[0].windows;
  for (const auto& placed : polished(*fixtures::context(run), {evening, 0})) {
    REQUIRE(placed);
    CHECK(placed->score[kUnplaced] == 0);
    CHECK(placed->score[kBookedOver] == 0);
  }

  // A second game the same day, only if necessary, comes before soft time.
  Run twice = openings({{"2027-03-06", "08:00", "11:10"}, {"2027-03-13", "08:00", "09:30"}}, 2);
  const int64_t later = fixtures::at("2027-03-13T14:00:00Z");
  twice.bookings = {fixtures::softly(later, later + 90 * 60'000)};
  for (const auto& placed : polished(*fixtures::context(twice), {kSaturdayStart, later})) {
    REQUIRE(placed);
    CHECK(placed->score[kUnplaced] == 0);
    CHECK(placed->score[kBookedOver] == 0);
    CHECK(placed->score[kDoubleheaders] == 2);
  }

  // Soft and free time in one morning: the free part of it.
  Run morning = openings({{"2027-03-06", "08:00", "12:00"}});
  morning.bookings = {fixtures::softly(kSaturdayStart, kSaturdayEnd)};
  for (const auto& placed : polished(*fixtures::context(morning), {kSaturdayStart})) {
    REQUIRE(placed);
    CHECK(placed->score[kBookedOver] == 0);
    CHECK(placed->slots[0]->start >= kSaturdayEnd + 10 * 60'000);
  }
}

TEST_CASE("the polish books over a soft booking only when no free time is left, a hard one never") {
  // Two games, and free time for one: the other placed on soft time, or
  // given no slot yet.
  Run run = openings({kSaturday, kWednesday});
  run.bookings = {fixtures::softly(kSaturdayStart, kSaturdayEnd)};
  const auto soft = fixtures::context(run);
  const int64_t evening = soft->divisions[0].slots[1].start;
  for (const int64_t given : {kSaturdayStart, int64_t{0}})
    for (const auto& placed : polished(*soft, {evening, given})) {
      REQUIRE(placed);
      CHECK(placed->score[kUnplaced] == 0);
      CHECK(placed->score[kBookedOver] == 1);
    }
  run.bookings[0].soft = false;
  const auto hard = fixtures::context(run);
  for (const auto& placed : polished(*hard, {evening, kSaturdayStart})) CHECK(!placed);
  for (const auto& placed : polished(*hard, {evening, 0})) {
    REQUIRE(placed);
    CHECK(placed->score[kUnplaced] == 1);
    CHECK(placed->score[kBookedOver] == 0);
    for (const Slot* slot : placed->slots)
      if (slot != nullptr) CHECK(slot->start == evening);
  }
  // A soft booking's teams and head coach keep the game off its time.
  run.bookings[0].soft = true;
  run.headCoaches = {{"tem_owls", "coach"}, {"tem_outside", "coach"}};
  for (const char* team : {"tem_hawks", "tem_outside"}) {
    CAPTURE(team);
    run.bookings[0].teams = {team};
    const auto held = fixtures::context(run);
    for (const auto& placed : polished(*held, {evening, kSaturdayStart})) CHECK(!placed);
    for (const auto& placed : polished(*held, {evening, 0})) {
      REQUIRE(placed);
      CHECK(placed->score[kUnplaced] == 1);
    }
  }
}

TEST_CASE("no option books over more games than the first, or places fewer") {
  const auto context = fixtures::context(openings({kSaturday, kWednesday, kFriday}));
  const std::vector<Slot>& slots = context->divisions[0].slots;
  REQUIRE(slots.size() == 3);
  // One game each, all in different slots, so only the scores decide.
  std::vector<Placement> candidates(3);
  for (size_t i = 0; i < candidates.size(); ++i) candidates[i].slots = {&slots[i]};
  candidates[2].score[kPreference] = 2;
  const auto chosen = [&candidates] {
    std::vector<size_t> out;
    for (const Placement* option : chooseOptions(candidates))
      out.push_back(static_cast<size_t>(option - candidates.data()));
    return out;
  };
  CHECK(chosen() == std::vector<size_t>{0, 1, 2});
  for (const int term : {kBookedOver, kUnplaced}) {
    CAPTURE(term);
    candidates[1].score = {};
    candidates[1].score[term] = 1;
    CHECK(chosen() == std::vector<size_t>{0, 2});
  }
  // As many as the first are no reason to leave one out.
  for (Placement& candidate : candidates) candidate.score[kBookedOver] = 4;
  candidates[1].score[kUnplaced] = 0;
  CHECK(chosen() == std::vector<size_t>{0, 1, 2});
}

TEST_CASE("the build books over a soft booking only when no free time is left, a hard one never") {
  // Free time on a day the division does not prefer, then a doubleheader.
  Run run = openings({kSaturday, kWednesday});
  run.bookings = {fixtures::softly(kSaturdayStart, kSaturdayEnd)};
  const auto preferred = fixtures::build(run);
  CHECK(startsOf(preferred) == std::vector<std::string>{"2027-03-10T23:30:00.000Z"});
  CHECK(bookedOver(preferred) == 0);
  Run twice = openings({{"2027-03-06", "08:00", "11:10"}, {"2027-03-13", "08:00", "09:30"}}, 2);
  const int64_t later = fixtures::at("2027-03-13T14:00:00Z");
  twice.bookings = {fixtures::softly(later, later + 90 * 60'000)};
  const auto doubled = fixtures::build(twice);
  CHECK(startsOf(doubled) ==
        std::vector<std::string>{"2027-03-06T14:00:00.000Z", "2027-03-06T15:40:00.000Z"});
  CHECK(bookedOver(doubled) == 0);

  // None free: over it, at the full count. Hard, the run is blocked.
  Run only = openings({kSaturday});
  only.bookings = {fixtures::softly(kSaturdayStart, kSaturdayEnd)};
  const auto over = fixtures::build(only);
  REQUIRE(over.find("blocking")->isNull());
  CHECK(startsOf(over) == std::vector<std::string>{"2027-03-06T14:00:00.000Z"});
  CHECK(bookedOver(over) == 1);
  CHECK(fixtures::regular(over) == 1);
  CHECK(over.find("options")->array[0].find("unmet")->array.empty());
  only.bookings[0].soft = false;
  const auto blocked = fixtures::build(only);
  CHECK(blocked.find("options")->array.empty());
  CHECK(fixtures::text(blocked.find("blocking")->find("rule")) == "capacity");

  // Its teams and their head coach are held all the same.
  only.bookings[0].soft = true;
  only.bookings[0].teams = {"tem_hawks"};
  CHECK(fixtures::build(only).find("options")->array.empty());
  only.bookings[0].teams = {"tem_outside"};
  CHECK(bookedOver(fixtures::build(only)) == 1);
  only.headCoaches = {{"tem_owls", "coach"}, {"tem_outside", "coach"}};
  CHECK(fixtures::build(only).find("options")->array.empty());
}

TEST_CASE("the build: options, fairness, reasons and unmet lines in the result") {
  Run run;
  run.divisions[0].participants = {"tem_hawks", "tem_owls",  "tem_foxes", "tem_bears",
                                 "tem_wolves", "tem_lynx", "tem_otters"};
  run.divisions[0].regularGames = 4;
  run.divisions[0].endsOn = "2027-05-31";
  run.divisions[0].windows = {{"2027-03-01", "2027-05-31",
                             {{{1, 2, 3, 4, 5}, "17:30", "21:00"}, {{6}, "08:00", "18:00"}}}};
  fixtures::Game played;
  played.key = "old";
  played.home = "tem_hawks";
  played.away = "tem_owls";
  played.start = fixtures::at("2026-10-10T15:00:00Z");
  run.fixed = {played};
  const auto built = fixtures::build(run);
  CHECK(fixtures::text(built.find("kind")) == "options");
  const auto& options = built.find("options")->array;
  REQUIRE(options.size() == 3);
  CHECK(options[0].find("reasons")->array.empty());
  CHECK(!options[1].find("reasons")->array.empty());
  CHECK(options[0].find("score")->array.size() == 8);
  const auto& fairness = options[0].find("fairness")->array;
  CHECK(fairness.size() == 7);
  // No exhibition line: every team is a participant.
  for (const auto& row : fairness) {
    CHECK(row.find("exhibitionTeam") == nullptr);
    CHECK(row.find("exhibitionGames") == nullptr);
  }
  for (const auto& target : built.find("targets")->array)
    CHECK(target.find("exhibition") == nullptr);
  for (const auto& game : fixtures::games(built))
    CHECK(fixtures::text(game.find("startAt")).size() == 24);
  CHECK(built.find("blocking")->isNull());

  // The same through a stand-in that is HiGHS.
  const Solver highs = highsSolver(7);
  CHECK(fixtures::build(run, &highs).find("options")->array.size() == 3);
}

TEST_CASE("weekday and weekend preferences, and blackouts") {
  for (const char* prefer : {"weekend", "weekdays"}) {
    Run run;
    run.divisions[0].preferGameOn = prefer;
    run.divisions[0].regularGames = 1;
    run.divisions[0].blackouts = {"2027-03-13"};
    run.divisions[0].windows = {{"2027-03-01", "2027-03-31",
                               {{{1, 2, 3, 4, 5}, "17:30", "21:00"}, {{6}, "08:00", "18:00"}}}};
    run.fields[0].blackouts = {"2027-03-20"};
    const auto built = fixtures::build(run);
    for (const auto& game : fixtures::games(built)) {
      const std::string date = fixtures::text(game.find("startAt")).substr(0, 10);
      CHECK(date != "2027-03-13");
      CHECK(date != "2027-03-20");
    }
  }
}

TEST_CASE("stand-in solvers: a thrown model and an answer that breaks a hard rule are broken failures") {
  const Solver thrown = [](const Model&, double) -> SolveResult {
    throw std::runtime_error("out of memory");
  };
  const auto failed = fixtures::build(Run{}, &thrown);
  CHECK(fixtures::text(failed.find("failure")) == "broken");
  CHECK(fixtures::text(failed.find("message")) == "out of memory");
  const Solver strange = [](const Model&, double) -> SolveResult { throw 42; };
  CHECK(fixtures::text(fixtures::build(Run{}, &strange).find("message")) == "The engine failed");
  const Solver everything = [](const Model& model, double) {
    std::vector<double> values = model.colUpper;
    for (double& value : values)
      if (!std::isfinite(value)) value = 0;
    return SolveResult{SolveStatus::Optimal, 0, values};
  };
  CHECK(fixtures::text(fixtures::build(Run{}, &everything).find("message")) ==
        "An exact slot breaks a hard rule");
  // Every target at its floor and no game: a build with nothing placed.
  const Solver floors = [](const Model& model, double) {
    std::vector<double> values = model.colLower;
    for (double& value : values)
      if (!std::isfinite(value)) value = 0;
    return SolveResult{SolveStatus::Optimal, 0, values};
  };
  const auto none = fixtures::build(Run{}, &floors);
  CHECK(fixtures::games(none).empty());
  CHECK(fixtures::regular(none) == 0);
}

TEST_CASE("a blocked run answers its cause before any solve") {
  int calls = 0;
  const Solver counting = [&calls](const Model& model, double seconds) {
    ++calls;
    return highsSolver(7)(model, seconds);
  };
  Run run;
  run.divisions[0].windows.clear();
  const auto blocked = fixtures::build(run, &counting);
  CHECK(blocked.find("options")->array.empty());
  CHECK(fixtures::text(blocked.find("blocking")->find("rule")) == "capacity");
  CHECK(calls == 0);
  CHECK(fixtures::text(blocked.find("blocking")->find("kind")) == "regular");
  // A required matchup with no open slot, and the manager who blocks it.
  Run managed;
  managed.divisions[0].endsOn = "2027-03-06";
  managed.fields[0].hours = {{{6}, "08:00", "18:00"}};
  managed.headCoaches = {{"tem_hawks", "coach"}, {"tem_outside", "coach"}};
  managed.bookings = {{"", {"tem_outside"}, false, fixtures::at("2027-03-06T13:00:00Z"),
                       fixtures::at("2027-03-07T01:00:00Z")}};
  managed.required = true;
  managed.matchups = {{"r", "sea_demo", "tem_hawks", "tem_owls"}};
  const auto held = fixtures::build(managed);
  CHECK(fixtures::text(held.find("blocking")->find("rule")) == "manager");
  CHECK(fixtures::text(held.find("blocking")->find("managerId")) == "coach");
  CHECK(calls == 0);
}

TEST_CASE("a recalculation's unmet lines: placed elsewhere a manager is held, or field time") {
  Run run;
  run.divisions[0].endsOn = "2027-03-06";
  run.divisions[0].regularGames = 1;
  run.fields = {fixtures::Field{}, fixtures::Field{}};
  run.fields[1].id = "fld_two";
  run.fields[0].hours = run.fields[1].hours = {{{6}, "08:00", "09:30"}};
  run.divisions[0].fieldIds = {"fld_one", "fld_two"};
  run.headCoaches = {{"tem_hawks", "coach"}, {"tem_foxes", "coach"}};
  run.required = true;
  run.matchups = {{"r1", "sea_demo", "tem_hawks", "tem_owls"},
                  {"r2", "sea_demo", "tem_foxes", "tem_bears"}};
  const auto built = fixtures::build(run);
  const auto& unmet = built.find("options")->array.front().find("unmet")->array;
  REQUIRE(unmet.size() == 1);
  CHECK(fixtures::text(unmet[0].find("kind")) == "required");
  CHECK(fixtures::number(unmet[0].find("unplaced")) == 1);
  CHECK(fixtures::text(unmet[0].find("cause")->find("rule")) == "manager");
}

TEST_CASE("a lowered build's unmet lines and their causes, memoised across options") {
  Run run;
  run.divisions[0].participants = {"tem_hawks", "tem_owls", "tem_foxes", "tem_bears",
                                 "tem_wolves", "tem_lynx", "tem_otters"};
  run.divisions[0].regularGames = 8;
  const auto built = fixtures::build(run);
  for (const auto& option : built.find("options")->array) {
    const auto& unmet = option.find("unmet")->array;
    REQUIRE(unmet.size() == 1);
    CHECK(fixtures::text(unmet[0].find("cause")->find("rule")) == "fieldTime");
    CHECK(unmet[0].find("totals")->array.size() == 7);
  }
  // A short division whose heuristic cause names a team's own games.
  Run booked;
  booked.divisions[0].regularGames = 4;
  booked.bookings = {{"", {"tem_hawks"}, false, fixtures::at("2027-03-06T13:00:00Z"),
                      fixtures::at("2027-03-07T01:00:00Z")},
                     {"", {"tem_hawks"}, false, fixtures::at("2027-03-13T13:00:00Z"),
                      fixtures::at("2027-03-14T01:00:00Z")},
                     {"", {"tem_hawks"}, false, fixtures::at("2027-03-20T13:00:00Z"),
                      fixtures::at("2027-03-21T01:00:00Z")},
                     {"", {"tem_hawks"}, false, fixtures::at("2027-03-27T13:00:00Z"),
                      fixtures::at("2027-03-28T01:00:00Z")}};
  const auto own = fixtures::build(booked);
  REQUIRE(!own.find("options")->array.empty());
  const auto& lines = own.find("options")->array.front().find("unmet")->array;
  REQUIRE(!lines.empty());
  const auto& line = lines.front();
  CHECK(fixtures::text(line.find("cause")->find("rule")) == "teamOpenDates");
}

TEST_CASE("capacity heuristics: field time, team time and the weekly maximums") {
  Run run;
  run.divisions[0].regularGames = 4;
  run.divisions[0].doubleheaders = "never";
  run.bookings = {{"fld_one", {}, false, fixtures::at("2027-03-06T17:00:00Z"),
                   fixtures::at("2027-03-06T18:00:00Z")}};
  const auto context = fixtures::context(run);
  const DivisionContext& division = context->divisions[0];
  CHECK(fieldCapacity(*context, division) == 22);
  const int hawks = context->input->teams.find("tem_hawks");
  CHECK(teamCapacity(division, hawks, true) == 4);
  CHECK(teamCapacity(division, 999, true) == 0);
  const Cause cause = capacityCause(*context, division, GameKind::Regular, 4);
  CHECK(cause.rule == Rule::Capacity);
  CHECK(!blockingCause(*context));
  Run weekly = run;
  weekly.divisions[0].maxWeekend = 0;
  const auto capped = fixtures::context(weekly);
  CHECK(weekPartCause(*capped, capped->divisions[0],
                      divisionMatchups(*capped, capped->divisions[0], {4}, 7)));
  CHECK(capacityCause(*capped, capped->divisions[0], GameKind::Regular, 4).rule == Rule::WeekParts);
  CHECK(weekPartMaximum(Settings{}, true) == 1);
  CHECK(gameWeekPart(parseDate("2027-03-13")).key == gameWeekPart(parseDate("2027-03-14")).key);
  CHECK(gameWeekPart(parseDate("2027-03-14")).key != gameWeekPart(parseDate("2027-03-15")).key);
  CHECK(gameWeekPart(parseDate("1969-12-27")).key == gameWeekPart(parseDate("1969-12-28")).key);
}

TEST_CASE("occupancy: fixed games on no run field, size switches and manager-only holds") {
  Run run;
  run.headCoaches = {{"tem_hawks", "coach"}, {"tem_outside", "coach"}};
  fixtures::Game away;
  away.key = "g";
  away.home = "tem_hawks";
  away.away = "tem_owls";
  away.field = "";
  away.size = "";
  away.start = fixtures::at("2027-03-06T14:00:00Z");
  fixtures::Game other = away;
  other.key = "h";
  other.division = "sea_none";
  other.field = "fld_elsewhere";
  run.fixed = {away, other};
  run.bookings = {{"fld_one", {"tem_outside"}, true, fixtures::at("2027-03-13T14:00:00Z"),
                   fixtures::at("2027-03-13T16:00:00Z")}};
  const auto context = fixtures::context(run);
  const DivisionContext& division = context->divisions[0];
  Occupancy occupancy(*context);
  const int hawks = context->input->teams.find("tem_hawks");
  const int owls = context->input->teams.find("tem_owls");
  CHECK(occupancy.gamesOn(division, hawks, parseDate("2027-03-06")) == 1);
  CHECK(occupancy.gamesOn(division, 999, 0) == 0);
  const Slot* thirteenth = nullptr;
  for (const Slot& slot : division.slots)
    if (slot.start == fixtures::at("2027-03-13T14:00:00Z")) thirteenth = &slot;
  REQUIRE(thirteenth != nullptr);
  CHECK(occupancy.fieldFits(division, *thirteenth));
  CHECK(occupancy.teamAvailability(division, hawks, *thirteenth) == kManagerBusy);
  occupancy.place(0, division, hawks, owls, *thirteenth);
  CHECK(!occupancy.fieldFits(division, *thirteenth));
  occupancy.unplace(0, division, hawks, owls, *thirteenth);
  CHECK(occupancy.fieldFits(division, *thirteenth));
  DayBuckets buckets;
  buckets.remove({1, 0, 10, -1, -1});
  CHECK(buckets.near(0).empty());
}

TEST_CASE("division closures reserve participants without occupying their coach or field") {
  Run run;
  run.headCoaches = {{"tem_hawks", "coach"}, {"tem_owls", "coach"}};
  const auto start = fixtures::at("2027-03-13T14:00:00Z");
  run.bookings = {{"", {"tem_hawks"}, false, start, start + 3600000, false}};
  const auto context = fixtures::context(run);
  const auto& division = context->divisions[0];
  Occupancy occupancy(*context);
  const auto slot = std::find_if(division.slots.begin(), division.slots.end(),
                                 [&](const Slot& value) { return value.start == start; });
  REQUIRE(slot != division.slots.end());
  CHECK(occupancy.fieldFits(division, *slot));
  CHECK(occupancy.teamAvailability(division, context->input->teams.find("tem_hawks"), *slot) == kBusy);
  CHECK(occupancy.teamAvailability(division, context->input->teams.find("tem_owls"), *slot) == kFree);
}

TEST_CASE("a division closure holds its participant only on fields in the booking's zone") {
  Run run;
  auto utc = run.fields.front();
  utc.id = "fld_east";
  utc.timezone = "UTC";
  run.fields.push_back(utc);
  run.divisions.front().fieldIds.push_back(utc.id);
  const auto start = fixtures::at("2027-03-06T15:00:00Z");
  run.bookings = {{"", {"tem_hawks"}, false, start, start + 3600000, false, "America/Chicago"}};
  const auto context = fixtures::context(run);
  const auto& division = context->divisions[0];
  Occupancy occupancy(*context);
  const int hawks = context->input->teams.find("tem_hawks");
  int checked = 0;
  for (const Slot& slot : division.slots) {
    if (slot.start != start) continue;
    CHECK(occupancy.teamAvailability(division, hawks, slot) ==
          (slot.field == context->input->fieldNames.find(utc.id) ? kFree : kBusy));
    ++checked;
  }
  CHECK(checked == 2);
}

TEST_CASE("cancel: a build asked to stop answers the canceled failure") {
  // Asked before it starts: no solve.
  std::atomic<bool> stop{true};
  const auto before = fixtures::result(buildSchedule(fixtures::request(Run{}), stop));
  CHECK(fixtures::text(before.find("failure")) == "canceled");
  CHECK(fixtures::text(before.find("message")) == "The build was canceled");
  CHECK(!canceled());

  // Asked during a solve: HiGHS's interrupt callback stops it, and nothing
  // it answers is read.
  std::atomic<bool> during{false};
  int solves = 0;
  const Solver interrupted = [&](const Model& model, double seconds) {
    ++solves;
    during.store(true);
    return highsSolver(7)(model, seconds);
  };
  {
    const CancelScope scope(&during);
    const auto stopped = fixtures::build(Run{}, &interrupted);
    CHECK(fixtures::text(stopped.find("failure")) == "canceled");
    CHECK(canceled());
  }
  CHECK(solves == 1);
  CHECK(!canceled());

  // Scopes nest, and the outer flag comes back when the inner one ends.
  std::atomic<bool> outer{true};
  std::atomic<bool> inner{false};
  const CancelScope first(&outer);
  {
    const CancelScope second(&inner);
    CHECK(!canceled());
    CHECK_NOTHROW(throwIfCanceled());
  }
  CHECK(canceled());
  CHECK_THROWS_AS(throwIfCanceled(), Failure);
}

TEST_CASE("every team plays its regular games; a fixed exhibition game holds its time and counts toward no total") {
  Run run;
  run.divisions[0].regularGames = 8;
  // An older server's exhibition keys are read past.
  run.divisions[0].olderKeys = true;
  // Hawks host Owls in an exhibition already on the field, 8:00 the first
  // Saturday.
  fixtures::Game exhibition;
  exhibition.key = "exhibition";
  exhibition.home = "tem_hawks";
  exhibition.away = "tem_owls";
  exhibition.exhibition = true;
  exhibition.start = fixtures::at("2027-03-06T14:00:00Z");
  run.fixed = {exhibition};
  const auto built = fixtures::build(run);
  REQUIRE(fixtures::text(built.find("kind")) == "options");
  CHECK(fixtures::regular(built) == 8);
  const auto& option = built.find("options")->array.front();
  CHECK(option.find("unmet")->array.empty());
  // Eight regular games a team, the exhibition counting toward none.
  for (const auto& row : option.find("fairness")->array)
    CHECK(fixtures::number(row.find("regularGames")) == 8);
  const auto& games = fixtures::games(built);
  CHECK(games.size() == 16);
  const int64_t start = fixtures::at("2027-03-06T14:00:00Z");
  const int64_t end = start + 90 * 60'000;
  for (const auto& game : games) {
    CHECK(!game.find("exhibition")->boolean);
    const int64_t from = fixtures::at(fixtures::text(game.find("startAt")));
    const int64_t to = fixtures::at(fixtures::text(game.find("endAt")));
    if (from >= end + 10 * 60'000 || to + 10 * 60'000 <= start) continue;
    // Over the exhibition: never on its field, never with its teams.
    CHECK(fixtures::text(game.find("fieldId")) != "fld_one");
    for (const char* key : {"homeTeamId", "awayTeamId"}) {
      const std::string team = fixtures::text(game.find(key));
      CHECK(team != "tem_hawks");
      CHECK(team != "tem_owls");
    }
  }
}
