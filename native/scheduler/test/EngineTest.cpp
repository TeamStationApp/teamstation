// The build end to end, the seeded generator and matchups, the polish, the
// scores and the options, and the failures that replace the search.
#include <algorithm>
#include <atomic>
#include <cmath>
#include <map>
#include <numeric>
#include <set>

#include "Calendar.h"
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
  // Then a game below its division's highest field priority.
  Score lower{};
  lower[kFieldRank] = 1;
  Score rest = others;
  rest[kFieldRank] = 0;
  CHECK(kTrueOrder.size() == kTerms);
  for (const Order& order : kWeightings) {
    CHECK(compareScores(over, others, order) == 1);
    CHECK(compareScores(over, unplaced, order) == -1);
    CHECK(compareScores(lower, rest, order) == 1);
    CHECK(compareScores(lower, over, order) == -1);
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

TEST_CASE("an option on fields where its divisions have lower numbers says so") {
  const auto context = fixtures::context(openings({kSaturday, kWednesday}));
  std::vector<Placement> candidates(2);
  for (size_t i = 0; i < candidates.size(); ++i)
    candidates[i].slots = {&context->divisions[0].slots[i]};
  candidates[1].score[kFieldRank] = 1;
  const auto chosen = chooseOptions(candidates);
  REQUIRE(chosen.size() == 2);
  const auto reasons = optionReasons(*chosen[1], *chosen[0]);
  REQUIRE(reasons.size() == 1);
  CHECK(reasons[0].term == "fieldRank");
}

TEST_CASE("the polish never gives up a field priority, and levels are compared, not summed") {
  // Two fields open at once on two Saturdays; the number on the first is higher.
  Run run = openings({kSaturday, {"2027-03-13", "08:00", "09:30"}}, 2);
  fixtures::Field second = run.fields[0];
  second.id = "fld_two";
  run.fields.push_back(second);
  run.divisions[0].fieldIds = {"fld_one", "fld_two"};
  run.divisions[0].fieldRanks = {{"fld_one", 50}, {"fld_two", 40}};
  const auto context = fixtures::context(run);
  REQUIRE(context->levels == std::vector<int>{50, 40});
  const int64_t later = fixtures::at("2027-03-13T14:00:00Z");
  for (const auto& placed : polished(*context, {kSaturdayStart, later})) {
    REQUIRE(placed);
    CHECK(placed->score[kFieldRank] == 0);
    for (const Slot* slot : placed->slots) CHECK(slot->rank == 50);
  }
  // One game below the first level outweighs a thousand below the second.
  DivisionContext division = context->divisions[0];
  const auto scoreOf = [&](const std::vector<int>& ranks) {
    DivisionLedger ledger(*context, division, static_cast<int>(ranks.size()), {});
    Slot slot = division.slots[0];
    for (const int rank : ranks) {
      slot.rank = rank;
      ledger.take(slot);
    }
    const Score score = ledger.score();
    for (const int rank : ranks) {
      slot.rank = rank;
      ledger.leave(slot);
    }
    CHECK(ledger.score()[kFieldRank] == 0);
    return score[kFieldRank];
  };
  CHECK(scoreOf({50, 40}) > scoreOf({50, 50}));
  CHECK(scoreOf({50, 10}) > scoreOf({50, 40}));
  CHECK(scoreOf({40, 40}) > scoreOf({50, 10}));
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
  CHECK(options[0].find("score")->array.size() == kTerms);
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
  CHECK(teamCapacity(*context, division, hawks, true) == 4);
  CHECK(teamCapacity(*context, division, 999, true) == 0);
  const Cause cause = capacityCause(*context, division, GameKind::Regular, 4);
  CHECK(cause.rule == Rule::Capacity);
  CHECK(!blockingCause(*context));
  Run weekly = run;
  weekly.divisions[0].maxWeekend = 0;
  const auto capped = fixtures::context(weekly);
  CHECK(weekPartCause(*capped, capped->divisions[0],
                      divisionMatchups(*capped, capped->divisions[0], {4}, 7)));
  CHECK(capacityCause(*capped, capped->divisions[0], GameKind::Regular, 4).rule == Rule::WeekParts);
  // The maximum of another division one of its teams plays in is named too.
  Run shared = run;
  fixtures::Division other = shared.divisions[0];
  other.id = "sea_other";
  other.participants = {"tem_hawks", "tem_wolves"};
  other.maxWeekend = 0;
  shared.divisions.push_back(other);
  const auto held = fixtures::context(shared);
  CHECK(weekPartCause(*held, held->divisions[0],
                      divisionMatchups(*held, held->divisions[0], {4}, 7)));
  CHECK(capacityCause(*held, held->divisions[0], GameKind::Regular, 4).rule == Rule::WeekParts);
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
  CHECK(occupancy.gamesOn(hawks, parseDate("2027-03-06")) == 1);
  CHECK(occupancy.gamesOn(999, 0) == 0);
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

namespace {

// A division group's rules, checked on the result alone, without the engine's
// own context: Chicago's clock and the fixture's hours.
struct Played {
  std::string home;
  std::string away;
  std::string division;
  std::string field;
  bool crossover;
  Instant start;
  Instant end;
  int day;     // in Chicago
  int minute;  // of that day
};

struct Tally {
  int games = 0;
  int home = 0;  // crossovers
  int away = 0;
  std::map<std::string, int> opponents;  // in crossovers
  std::map<std::string, int> divisions;  // the crossovers' other divisions
  int crossovers() const { return home + away; }
};

const fixtures::Division& divisionOf(const Run& run, const std::string& team) {
  for (const fixtures::Division& division : run.divisions)
    if (std::count(division.participants.begin(), division.participants.end(), team) > 0)
      return division;
  FAIL("no division has " << team);
  return run.divisions.front();
}

Instant instant(const std::string& iso) { return fixtures::at(iso); }

std::vector<Played> playedIn(const json::Value& option) {
  std::vector<Played> out;
  for (const json::Value& game : option.find("games")->array) {
    const Instant start = instant(fixtures::text(game.find("startAt")));
    const int64_t local =
        floorDiv(start, kMinute) - (start < fixtures::at("2027-03-14T08:00:00Z") ? 360 : 300);
    out.push_back({fixtures::text(game.find("homeTeamId")), fixtures::text(game.find("awayTeamId")),
                   fixtures::text(game.find("divisionId")), fixtures::text(game.find("fieldId")),
                   game.find("groupId") != nullptr, start,
                   instant(fixtures::text(game.find("endAt"))),
                   static_cast<int>(floorDiv(local, 1440)),
                   static_cast<int>(local - floorDiv(local, 1440) * 1440)});
  }
  return out;
}

// Every hard rule over one option's games, and each team's counts.
std::map<std::string, Tally> checked(const Run& run, const json::Value& option) {
  const std::vector<Played> games = playedIn(option);
  std::map<std::string, Tally> teams;
  std::map<std::string, std::vector<const Played*>> held;  // by team, coach and field
  for (const Played& game : games) {
    const fixtures::Division& home = divisionOf(run, game.home);
    const fixtures::Division& away = divisionOf(run, game.away);
    CHECK(game.crossover == (home.id != away.id));
    CHECK(game.division == home.id);
    CHECK(std::count(home.fieldIds.begin(), home.fieldIds.end(), game.field) == 1);
    bool open = false;
    for (const fixtures::Field& field : run.fields) {
      if (field.id != game.field) continue;
      for (const fixtures::Hours& hours : field.leagues.at(static_cast<size_t>(home.league)))
        for (const int weekday : hours.weekdays)
          if (weekday == weekdayOf(game.day) && game.minute >= wallMinutes(hours.start) &&
              game.minute + home.gameMinutes <= wallMinutes(hours.end))
            open = true;
    }
    CHECK(open);
    for (const fixtures::Division* division : {&home, &away}) {
      CHECK(game.day >= parseDate(division->startsOn));
      CHECK(game.day <= parseDate(division->endsOn));
      for (const std::string& date : division->blackouts) CHECK(game.day != parseDate(date));
      CHECK(std::any_of(division->windows.begin(), division->windows.end(),
                        [&](const fixtures::Period& period) {
                          return game.day >= parseDate(period.from) &&
                                 (period.until.empty() || game.day <= parseDate(period.until));
                        }));
    }
    teams[game.home].games++;
    teams[game.away].games++;
    if (game.crossover) {
      teams[game.home].home++;
      teams[game.away].away++;
      teams[game.home].opponents[game.away]++;
      teams[game.away].opponents[game.home]++;
      teams[game.home].divisions[away.id]++;
      teams[game.away].divisions[home.id]++;
    }
    held[game.home].push_back(&game);
    held[game.away].push_back(&game);
    held[game.field].push_back(&game);
    for (const auto& [team, coach] : run.headCoaches)
      if (team == game.home || team == game.away) held[coach].push_back(&game);
  }
  for (const auto& [name, list] : held) {
    std::map<int, int> days;
    std::map<int64_t, int> parts;
    for (const Played* game : list) {
      days[game->day]++;
      parts[gameWeekPart(game->day).key]++;
      for (const Played* other : list)
        if (game != other) CHECK((game->start >= other->end || other->start >= game->end));
    }
    if (teams.count(name) == 0) continue;
    const fixtures::Division& own = divisionOf(run, name);
    if (own.doubleheaders == "never")
      for (const auto& [day, count] : days) CHECK(count == 1);
    for (const Played* game : list) {
      const WeekPart part = gameWeekPart(game->day);
      CHECK(parts[part.key] <= (part.weekend ? own.maxWeekend : own.maxWeekdays));
    }
  }
  return teams;
}

const json::Value& firstOption(const json::Value& built) {
  REQUIRE(built.find("options") != nullptr);
  REQUIRE(!built.find("options")->array.empty());
  return built.find("options")->array.front();
}

std::vector<const json::Value*> unmetOf(const json::Value& option, const std::string& kind) {
  std::vector<const json::Value*> out;
  for (const json::Value& line : option.find("unmet")->array)
    if (fixtures::text(line.find("kind")) == kind) out.push_back(&line);
  return out;
}

fixtures::Game fixedCrossover(const std::string& key, const std::string& home,
                              const std::string& away, const std::string& start) {
  fixtures::Game game;
  game.key = key;
  game.division = "sea_westmajors";
  game.home = home;
  game.away = away;
  game.field = "fld_westmajors";
  game.start = fixtures::at(start);
  return game;
}

}  // namespace

TEST_CASE("two leagues: 9 games in the division and 3 crossovers each, the Minors in the same run") {
  Run run = fixtures::twoLeagues();
  // Dates only one of the two plays, and a blackout on each side.
  run.divisions[0].startsOn = "2027-03-08";
  run.divisions[2].endsOn = "2027-06-06";
  run.divisions[0].blackouts = {"2027-04-03", "2027-04-10"};
  run.divisions[2].blackouts = {"2027-04-17", "2027-04-24"};
  // One coach has a team in each league.
  run.headCoaches = {{"tem_westmajors_1", "coach:one"}, {"tem_eastmajors_2", "coach:one"}};
  const json::Value built = fixtures::build(run);
  REQUIRE(fixtures::text(built.find("kind")) == "options");
  CHECK(fixtures::regular(built, 0) == 9);
  CHECK(fixtures::regular(built, 1) == 4);
  CHECK(fixtures::regular(built, 2) == 9);
  CHECK(fixtures::regular(built, 3) == 4);
  for (const json::Value& option : built.find("options")->array) {
    CHECK(option.find("unmet")->array.empty());
    for (const auto& [team, tally] : checked(run, option)) {
      const bool majors = team.find("majors") != std::string::npos;
      CHECK(tally.games == (majors ? 12 : 4));
      CHECK(tally.crossovers() == (majors ? 3 : 0));
      CHECK(std::abs(tally.home - tally.away) <= (majors ? 1 : 0));
      // Three of the four opponents once, none twice.
      for (const auto& [opponent, times] : tally.opponents) CHECK(times == 1);
    }
    for (const json::Value& row : option.find("fairness")->array) {
      const bool majors =
          fixtures::text(row.find("divisionId")).find("majors") != std::string::npos;
      CHECK(fixtures::number(row.find("regularGames")) == (majors ? 12 : 4));
      CHECK((row.find("interleague") != nullptr) == majors);
      if (!majors) continue;
      CHECK(fixtures::number(row.find("interleague")) == 3);
      CHECK(fixtures::number(row.find("crossHome")) + fixtures::number(row.find("crossAway")) == 3);
    }
  }
  const json::Value& group = built.find("groups")->array.front();
  CHECK(fixtures::text(group.find("groupId")) == "grp_majors");
  CHECK(fixtures::number(group.find("wanted")) == 12);
  CHECK(fixtures::number(group.find("placed")) == 12);
}

TEST_CASE("a team's day and week limits count its crossovers") {
  // Two Saturdays and one game a day: two games, of the division or not.
  Run run = fixtures::twoLeagues(2, 4, 2);
  for (fixtures::Division& division : run.divisions) {
    division.doubleheaders = "never";
    division.maxWeekend = 200;
    division.windows = {{"2027-03-01", "2027-03-14", {{{6}, "08:00", "18:00"}}}};
  }
  const json::Value days = fixtures::build(run);
  for (const auto& [team, tally] : checked(run, firstOption(days)))
    if (team.find("majors") != std::string::npos) CHECK(tally.games == 2);
  // The same with one game a weekend instead.
  for (fixtures::Division& division : run.divisions) {
    division.doubleheaders = "ifNecessary";
    division.maxWeekend = 1;
  }
  const json::Value weeks = fixtures::build(run);
  for (const auto& [team, tally] : checked(run, firstOption(weeks)))
    if (team.find("majors") != std::string::npos) CHECK(tally.games == 2);
  // A visitor keeps its own division's limits, not its host's.
  run.divisions[0].maxWeekend = 200;
  const json::Value mixed = fixtures::build(run);
  for (const auto& [team, tally] : checked(run, firstOption(mixed)))
    if (team.find("eastmajors") != std::string::npos) CHECK(tally.games <= 2);
}

TEST_CASE("home and away crossovers differ by one at most, and an uneven split names its teams") {
  const Run even = fixtures::twoLeagues(4, 8, 4);
  const json::Value built = fixtures::build(even);
  for (const auto& [team, tally] : checked(even, firstOption(built)))
    CHECK(tally.home == tally.away);
  // Eastside's field never opens: Westside hosts every crossover.
  Run oneSided = fixtures::twoLeagues(2, 2, 2);
  oneSided.divisions[2].windows = {{"2027-03-01", "2027-06-13", {{{0}, "02:00", "03:00"}}}};
  const json::Value uneven = fixtures::build(oneSided);
  const json::Value& option = firstOption(uneven);
  checked(oneSided, option);
  std::set<std::string> named;
  for (const json::Value* line : unmetOf(option, "homeAway")) {
    CHECK(fixtures::text(line->find("groupId")) == "grp_majors");
    CHECK(fixtures::text(line->find("rule")) == "hosting");
    const std::string team = fixtures::text(line->find("teamId"));
    CHECK(fixtures::text(line->find("divisionId")) == divisionOf(oneSided, team).id);
    named.insert(team);
    const bool west = team.find("west") != std::string::npos;
    CHECK(fixtures::number(line->find("home")) == (west ? 2 : 0));
    CHECK(fixtures::number(line->find("away")) == (west ? 0 : 2));
  }
  CHECK(named.size() == 4);
  CHECK(unmetOf(option, "interleague").empty());
}

TEST_CASE("three leagues: every opponent once before any twice, and the divisions in proportion") {
  // Westside's and Northside's teams have 2 + 4 opponents, Eastside's 4 + 4.
  const Run run = fixtures::threeLeagues({4, 2, 4}, 7, 4);
  const json::Value built = fixtures::build(run);
  const json::Value& option = firstOption(built);
  CHECK(unmetOf(option, "interleague").empty());
  for (const auto& [team, tally] : checked(run, option)) {
    CHECK(tally.crossovers() == 4);
    CHECK(tally.home == 2);
    for (const auto& [opponent, times] : tally.opponents) CHECK(times == 1);
    // At most 4 × 4/6 of a large division's games, rounded up, are against
    // the other; the small one's are 4 × 4/8 against each.
    if (team.find("east") != std::string::npos) {
      CHECK(tally.divisions.at("sea_west") == 2);
      CHECK(tally.divisions.at("sea_north") == 2);
    } else {
      CHECK(tally.divisions.at("sea_east") == 1);
    }
  }
  // More games than opponents: each twice at most, and once at least.
  const Run again = fixtures::twoLeagues(2, 4, 3);
  const json::Value repeated = fixtures::build(again);
  for (const auto& [team, tally] : checked(again, firstOption(repeated))) {
    if (team.find("majors") == std::string::npos) continue;
    CHECK(tally.opponents.size() == 2);
    for (const auto& [opponent, times] : tally.opponents) CHECK(times <= 2);
  }
}

TEST_CASE("two divisions of one league in a group play crossovers") {
  Run run = fixtures::twoLeagues(4, 4, 2);
  run.groups = {{"grp_west", {"sea_westmajors", "sea_westminors"}, 2}};
  const json::Value built = fixtures::build(run);
  const json::Value& option = firstOption(built);
  CHECK(option.find("unmet")->array.empty());
  for (const auto& [team, tally] : checked(run, option)) {
    CHECK(tally.games == 4);
    CHECK(tally.crossovers() == (team.find("west") != std::string::npos ? 2 : 0));
  }
}

TEST_CASE("dates that never overlap leave the crossovers unmet, never refused") {
  Run run = fixtures::twoLeagues(4, 6, 2);
  run.divisions[0].endsOn = "2027-04-15";
  run.divisions[2].startsOn = "2027-04-20";
  const json::Value built = fixtures::build(run);
  CHECK(built.find("blocking")->isNull());
  const json::Value& option = firstOption(built);
  for (const auto& [team, tally] : checked(run, option)) CHECK(tally.games == 4);
  const auto lines = unmetOf(option, "interleague");
  CHECK(lines.size() == 8);
  for (const json::Value* line : lines) {
    CHECK(fixtures::number(line->find("wanted")) == 2);
    CHECK(fixtures::number(line->find("placed")) == 0);
    CHECK(fixtures::text(line->find("rule")) == "noSharedTimes");
  }
  CHECK(fixtures::number(built.find("groups")->array.front().find("placed")) == 0);
}

TEST_CASE("a visitor never plays between its own division's date windows") {
  Run run = fixtures::twoLeagues(4, 6, 2);
  const std::vector<fixtures::Hours> open = run.divisions[2].windows.front().hours;
  // The days on Westside's field that an Eastside team is free to visit.
  const auto visits = [&run] {
    const auto context = fixtures::context(run);
    const DivisionContext& west = context->divisions[0];
    const std::vector<uint8_t>* free = west.freeOf(context->input->teams.find("tem_eastmajors_1"));
    REQUIRE(free != nullptr);
    std::set<int> days;
    for (const Slot& slot : west.slots)
      if ((*free)[static_cast<size_t>(slot.index)] == kFree) days.insert(slot.point.day);
    return days;
  };
  const std::set<int> all = visits();
  const int march31 = parseDate("2027-03-31");
  const int may1 = parseDate("2027-05-01");
  REQUIRE(all.count(march31 + 1) == 1);

  // March, then May on: no visit in April, and each other day as before.
  run.divisions[2].windows = {{"2027-05-01", "", open}, {"2027-03-01", "2027-03-31", open}};
  std::set<int> outside;
  for (const int day : all)
    if (day <= march31 || day >= may1) outside.insert(day);
  CHECK(outside.count(march31) == 1);
  CHECK(outside.count(may1) == 1);
  CHECK(visits() == outside);
  run.divisions[2].blackouts = {"2027-03-31"};
  outside.erase(march31);
  CHECK(visits() == outside);
  // With no windows it plays on no day.
  run.divisions[2].windows.clear();
  CHECK(visits().empty());

  // Westside plays in April only: neither can visit the other.
  run.divisions[2].blackouts.clear();
  run.divisions[2].windows = {{"2027-03-01", "2027-03-31", open}, {"2027-05-01", "", open}};
  run.divisions[0].windows = {{"2027-04-01", "2027-04-30", open}};
  const json::Value built = fixtures::build(run);
  const json::Value& option = firstOption(built);
  for (const auto& [team, tally] : checked(run, option)) CHECK(tally.crossovers() == 0);
  const auto lines = unmetOf(option, "interleague");
  CHECK(lines.size() == 8);
  for (const json::Value* line : lines)
    CHECK(fixtures::text(line->find("rule")) == "noSharedTimes");
}

TEST_CASE("a visitors' division with no date windows leaves the crossovers unmet with a cause, never refused") {
  // Eastside plays nothing but crossovers.
  Run run = fixtures::twoLeagues(4, 6, 2);
  run.divisions[2].regularGames = 2;
  run.divisions[2].windows.clear();
  const json::Value built = fixtures::build(run);
  CHECK(fixtures::text(built.find("kind")) == "options");
  CHECK(built.find("blocking")->isNull());
  const json::Value& option = firstOption(built);
  for (const auto& [team, tally] : checked(run, option)) {
    CHECK(tally.crossovers() == 0);
    CHECK(tally.games == 4);
  }
  const auto lines = unmetOf(option, "interleague");
  CHECK(lines.size() == 8);
  for (const json::Value* line : lines)
    CHECK(fixtures::text(line->find("rule")) == "noSharedTimes");

  // Placed again beside a game of Westside's own: that one alone has a place.
  run.required = true;
  run.matchups = {{"crossover", "sea_westmajors", "tem_westmajors_1", "tem_eastmajors_1"},
                  {"own", "sea_westmajors", "tem_westmajors_2", "tem_westmajors_3"}};
  const json::Value again = fixtures::build(run);
  CHECK(again.find("blocking")->isNull());
  const json::Value& rest = firstOption(again);
  checked(run, rest);
  REQUIRE(rest.find("games")->array.size() == 1);
  CHECK(fixtures::text(rest.find("games")->array.front().find("key")) == "own");
  const auto required = unmetOf(rest, "required");
  REQUIRE(required.size() == 1);
  CHECK(fixtures::number(required[0]->find("unplaced")) == 1);
  const json::Value* cause = required[0]->find("cause");
  CHECK(fixtures::text(cause->find("rule")) == "teamOpenDates");
  CHECK(fixtures::text(cause->find("teamId")) == "tem_eastmajors_1");

  // The crossover alone: nothing to place, for the same cause.
  run.matchups.pop_back();
  const json::Value alone = fixtures::build(run);
  CHECK(fixtures::text(alone.find("kind")) == "options");
  CHECK(alone.find("options")->array.empty());
  CHECK(fixtures::text(alone.find("blocking")->find("rule")) == "teamOpenDates");
  CHECK(fixtures::text(alone.find("blocking")->find("teamId")) == "tem_eastmajors_1");
}

namespace {

// The local day a placed game is on: no game here starts past midnight less
// the zone's hour of daylight saving.
std::string dayOf(const json::Value& game) {
  const std::string start = fixtures::text(game.find("startAt"));
  const int64_t local = fixtures::at(start) - 6 * 3'600'000;
  for (int day = 1; day <= 31; ++day) {
    const std::string date = std::string("2027-03-") + (day < 10 ? "0" : "") + std::to_string(day);
    if (parseDate(date) == local / 86'400'000) return date;
  }
  return start;
}

const std::vector<std::string> kSaturdays{"2027-03-06", "2027-03-13", "2027-03-20", "2027-03-27"};

}  // namespace

TEST_CASE("a required game keeps off its closed days through the polish, and its teams' other game does not") {
  // Saturdays score best, and are closed to one of the two games.
  Run run;
  run.divisions[0].windows = {
      {"2027-03-01", "2027-03-31", {{{1, 2, 3, 4, 5}, "17:30", "21:00"}, {{6}, "08:00", "18:00"}}}};
  run.required = true;
  run.closedDays = {{"2027-03-02"}, kSaturdays};
  run.matchups = {{"held", "sea_demo", "tem_hawks", "tem_owls", false, 1},
                  {"free", "sea_demo", "tem_hawks", "tem_owls"},
                  {"other", "sea_demo", "tem_foxes", "tem_bears"}};
  for (const double seed : {1, 2, 7, 11, 23}) {
    run.seed = seed;
    const json::Value built = fixtures::build(run);
    REQUIRE(!built.find("options")->array.empty());
    for (const json::Value& option : built.find("options")->array) {
      CHECK(option.find("unmet")->array.empty());
      REQUIRE(option.find("games")->array.size() == 3);
      for (const json::Value& game : option.find("games")->array) {
        const std::string day = dayOf(game);
        const bool saturday =
            std::find(kSaturdays.begin(), kSaturdays.end(), day) != kSaturdays.end();
        if (fixtures::text(game.find("key")) == "held") CHECK(!saturday);
        if (fixtures::text(game.find("key")) == "free") CHECK(saturday);
      }
    }
  }
}

TEST_CASE("placing from given slots: a closed day is refused to its game alone") {
  Run run;
  run.required = true;
  run.closedDays = {{"2027-03-06"}};
  run.matchups = {{"held", "sea_demo", "tem_hawks", "tem_owls", false, 0},
                  {"free", "sea_demo", "tem_hawks", "tem_owls"}};
  const auto context = fixtures::context(run);
  const Slot* first = &context->divisions[0].slots.front();
  REQUIRE(first->point.day == parseDate("2027-03-06"));
  CHECK(!placeFrom(*context, {context->required[0]}, {first}, 5, kTrueOrder));
  CHECK(placeFrom(*context, {context->required[1]}, {first}, 5, kTrueOrder));
}

TEST_CASE("a required game with no day left names its visiting team, and one a manager holds off the manager") {
  Run run;
  run.required = true;
  run.closedDays = {kSaturdays};
  run.matchups = {{"held", "sea_demo", "tem_hawks", "tem_owls", false, 0}};
  auto blocking = [](const Run& each) {
    const json::Value built = fixtures::build(each);
    CHECK(built.find("options")->array.empty());
    const json::Value* cause = built.find("blocking");
    REQUIRE(cause != nullptr);
    REQUIRE(!cause->isNull());
    const json::Value* named = cause->find("teamId");
    return fixtures::text(cause->find("rule")) + " " +
           (named == nullptr || named->isNull() ? "" : named->string);
  };
  CHECK(blocking(run) == "teamOpenDates tem_owls");

  // Beside a game that has a day, the same cause on its unmet line.
  Run beside = run;
  beside.matchups.push_back({"other", "sea_demo", "tem_foxes", "tem_bears"});
  const json::Value built = fixtures::build(beside);
  const auto unmet = unmetOf(firstOption(built), "required");
  REQUIRE(unmet.size() == 1);
  CHECK(fixtures::text(unmet[0]->find("cause")->find("rule")) == "teamOpenDates");
  CHECK(fixtures::text(unmet[0]->find("cause")->find("teamId")) == "tem_owls");

  // Each free on two Saturdays, not the same two: the closed days are the
  // visitors'.
  Run tie = run;
  tie.closedDays = {{"2027-03-06", "2027-03-13"}};
  tie.bookings = {{"", {"tem_hawks"}, false, fixtures::at("2027-03-15T00:00:00Z"),
                   fixtures::at("2027-04-01T00:00:00Z")}};
  CHECK(blocking(tie) == "teamOpenDates tem_owls");

  // Its one open day is held by the home team's coach's other game; that a
  // closed day is free does not hide it.
  Run managed = run;
  managed.closedDays = {{"2027-03-13", "2027-03-20", "2027-03-27"}};
  managed.headCoaches = {{"tem_hawks", "coach"}, {"tem_outside", "coach"}};
  managed.bookings = {{"", {"tem_outside"}, false, fixtures::at("2027-03-06T13:00:00Z"),
                       fixtures::at("2027-03-07T01:00:00Z")}};
  CHECK(blocking(managed).substr(0, 7) == "manager");
}

TEST_CASE("divisions of nothing but crossovers that never overlap are blocked, with the cause") {
  Run run = fixtures::twoLeagues(4, 2, 2);
  run.divisions = {run.divisions[0], run.divisions[2]};
  run.divisions[0].endsOn = "2027-04-15";
  run.divisions[1].startsOn = "2027-04-20";
  const json::Value built = fixtures::build(run);
  CHECK(built.find("options")->array.empty());
  const json::Value* cause = built.find("blocking");
  REQUIRE(cause != nullptr);
  REQUIRE(!cause->isNull());
  CHECK(fixtures::text(cause->find("divisionId")) == "sea_westmajors");
  CHECK(fixtures::text(cause->find("rule")) == "capacity");
  CHECK(fixtures::number(cause->find("requested")) == 2);
  // Days they share are enough to build again.
  run.divisions[1].startsOn = run.divisions[0].startsOn;
  CHECK(fixtures::build(run).find("blocking")->isNull());
}

TEST_CASE("interleague games above a division's games are refused with the division named") {
  Run run = fixtures::twoLeagues(4, 6, 3);
  run.divisions[2].regularGames = 2;
  const json::Value refused = fixtures::build(run);
  CHECK(fixtures::text(refused.find("kind")) == "failure");
  CHECK(fixtures::text(refused.find("failure")) == "blocked");
  CHECK(fixtures::text(refused.find("message")) ==
        "sea_eastmajors: 3 interleague games are more than the 2 games each team plays");
  // As many is allowed: the division plays nothing but crossovers.
  run.divisions[2].regularGames = 3;
  const json::Value built = fixtures::build(run);
  CHECK(fixtures::regular(built, 2) == 0);
  for (const auto& [team, tally] : checked(run, firstOption(built)))
    if (team.find("eastmajors") != std::string::npos) CHECK(tally.games == 3);
  // A recalculation asks for no counts, and keeps its crossover's teams and host.
  run.divisions[2].regularGames = 2;
  run.required = true;
  run.matchups = {{"again", "sea_eastmajors", "tem_eastmajors_1", "tem_westmajors_1"}};
  const json::Value again = fixtures::build(run);
  const json::Value& option = firstOption(again);
  checked(run, option);
  REQUIRE(option.find("games")->array.size() == 1);
  const json::Value& game = option.find("games")->array.front();
  CHECK(fixtures::text(game.find("key")) == "again");
  CHECK(fixtures::text(game.find("homeTeamId")) == "tem_eastmajors_1");
  CHECK(fixtures::text(game.find("groupId")) == "grp_majors");
  CHECK(option.find("unmet")->array.empty());
}

TEST_CASE("a fixed crossover counts toward the group's target, an exhibition too") {
  Run run = fixtures::twoLeagues(4, 6, 2);
  run.fixed = {fixedCrossover("one", "tem_westmajors_1", "tem_eastmajors_1", "2027-03-06T14:00:00Z"),
               fixedCrossover("two", "tem_westmajors_1", "tem_eastmajors_2", "2027-03-20T13:00:00Z"),
               fixedCrossover("three", "tem_westmajors_2", "tem_eastmajors_1",
                              "2027-03-13T14:00:00Z")};
  run.fixed.back().exhibition = true;
  const json::Value built = fixtures::build(run);
  const json::Value& option = firstOption(built);
  CHECK(unmetOf(option, "interleague").empty());
  CHECK(unmetOf(option, "regular").empty());
  std::map<std::string, int> fresh;
  for (const Played& game : playedIn(option)) {
    if (!game.crossover) continue;
    fresh[game.home]++;
    fresh[game.away]++;
  }
  CHECK(fresh["tem_westmajors_1"] == 0);
  CHECK(fresh["tem_eastmajors_1"] == 0);
  CHECK(fresh["tem_westmajors_2"] == 1);
  CHECK(fresh["tem_westmajors_3"] == 2);
  for (const json::Value& row : option.find("fairness")->array) {
    if (row.find("interleague") == nullptr) continue;
    CHECK(fixtures::number(row.find("interleague")) == 2);
    // The exhibition counts toward no total.
    const std::string team = fixtures::text(row.find("teamId"));
    const bool exhibited = team == "tem_westmajors_2" || team == "tem_eastmajors_1";
    CHECK(fixtures::number(row.find("regularGames")) == (exhibited ? 5 : 6));
  }
  CHECK(fixtures::number(built.find("groups")->array.front().find("placed")) == 8);
}

namespace {

// The option's games as a published schedule: fixed, where they were placed.
std::vector<fixtures::Game> published(const json::Value& option) {
  std::vector<fixtures::Game> out;
  for (const Played& game : playedIn(option))
    out.push_back({"published" + std::to_string(out.size()), game.division, game.home, game.away,
                   false, game.field, "50/70", game.start});
  return out;
}

struct Total {
  int own = 0;
  int crossovers = 0;
  int all() const { return own + crossovers; }
};

// Each team's games, the fixed ones and an option's, but its division's
// exhibitions.
std::map<std::string, Total> totalsOf(const Run& run, const json::Value* option) {
  std::map<std::string, Total> out;
  for (const fixtures::Division& division : run.divisions)
    for (const std::string& team : division.participants) out[team];
  auto add = [&](const std::string& home, const std::string& away, bool exhibition) {
    const bool crosses = divisionOf(run, home).id != divisionOf(run, away).id;
    if (exhibition && !crosses) return;
    for (const std::string& team : {home, away}) ++(crosses ? out[team].crossovers : out[team].own);
  };
  for (const fixtures::Game& game : run.fixed) add(game.home, game.away, game.exhibition);
  if (option != nullptr)
    for (const Played& game : playedIn(*option)) add(game.home, game.away, false);
  return out;
}

// Builds around the fixed games: no option gives a team more than its total,
// or a team already there a game.
json::Value builtWithin(const Run& run) {
  json::Value built = fixtures::build(run);
  REQUIRE(fixtures::text(built.find("kind")) == "options");
  firstOption(built);
  const auto before = totalsOf(run, nullptr);
  for (const json::Value& option : built.find("options")->array)
    for (const auto& [team, total] : totalsOf(run, &option)) {
      INFO(team);
      CHECK(total.all() <= std::max(before.at(team).all(), divisionOf(run, team).regularGames));
    }
  return built;
}

}  // namespace

TEST_CASE("another # Interleague around published games never takes a team past its total") {
  Run run = fixtures::twoLeagues(4, 4, 2);
  run.fixed = published(firstOption(fixtures::build(run)));
  for (const auto& [team, total] : totalsOf(run, nullptr)) CHECK(total.all() == 4);
  // Fewer: the crossovers there are more than asked, in the division's place.
  run.groups[0].interleague = 1;
  const json::Value fewer = builtWithin(run);
  CHECK(firstOption(fewer).find("games")->array.empty());
  CHECK(firstOption(fewer).find("unmet")->array.empty());
  // More: no room for them, and each team of the group says so.
  run.groups[0].interleague = 3;
  const json::Value more = builtWithin(run);
  CHECK(firstOption(more).find("games")->array.empty());
  CHECK(unmetOf(firstOption(more), "regular").empty());
  const auto lines = unmetOf(firstOption(more), "interleague");
  CHECK(lines.size() == 8);
  for (const json::Value* line : lines) {
    CHECK(fixtures::number(line->find("wanted")) == 3);
    CHECK(fixtures::number(line->find("placed")) == 2);
    CHECK(fixtures::text(line->find("rule")) == "totalReached");
  }
  // A larger total leaves room for exactly what it adds.
  for (size_t majors : {0, 2}) run.divisions[majors].regularGames = 5;
  const json::Value larger = builtWithin(run);
  CHECK(firstOption(larger).find("unmet")->array.empty());
  for (const auto& [team, total] : totalsOf(run, &firstOption(larger)))
    if (team.find("majors") != std::string::npos) {
      CHECK(total.crossovers == 3);
      CHECK(total.own == 2);
    }
}

TEST_CASE("another # Interleague: odd teams, three divisions and a partial run keep to the total") {
  for (Run run : {fixtures::twoLeagues(5, 4, 2), fixtures::threeLeagues({3, 3, 3}, 4, 2),
                  fixtures::threeLeagues({4, 3, 2}, 4, 2)}) {
    run.fixed = published(firstOption(fixtures::build(run)));
    for (const int interleague : {1, 3}) {
      run.groups[0].interleague = interleague;
      builtWithin(run);
      // Only two teams of each division, their games with each other gone.
      Run some = run;
      some.partial = true;
      for (const fixtures::Division& division : run.divisions)
        some.teamIds.insert(some.teamIds.end(), division.participants.begin(),
                            division.participants.begin() + 2);
      auto listed = [&](const std::string& team) {
        return std::count(some.teamIds.begin(), some.teamIds.end(), team) > 0;
      };
      some.fixed.erase(std::remove_if(some.fixed.begin(), some.fixed.end(),
                                      [&](const fixtures::Game& game) {
                                        return listed(game.home) && listed(game.away);
                                      }),
                       some.fixed.end());
      REQUIRE(some.fixed.size() < run.fixed.size());
      const json::Value built = builtWithin(some);
      for (const Played& game : playedIn(firstOption(built)))
        CHECK((listed(game.home) && listed(game.away)));
    }
  }
}

TEST_CASE("fixed games of both kinds fill a team's total, the crossovers still wanted first") {
  // Two of each Majors have two games in the division of the one asked: one
  // crossover each fits, of two.
  Run run = fixtures::twoLeagues(4, 3, 2);
  for (const std::string side : {"west", "east"})
    for (const std::string day : {"2027-03-06", "2027-03-20"}) {
      fixtures::Game game = fixedCrossover(side + day, "tem_" + side + "majors_1",
                                           "tem_" + side + "majors_2", day + "T14:30:00Z");
      game.division = "sea_" + side + "majors";
      game.field = "fld_" + side + "majors";
      run.fixed.push_back(game);
    }
  const json::Value built = builtWithin(run);
  const json::Value& option = firstOption(built);
  auto filled = [](const std::string& team) { return team.back() == '1' || team.back() == '2'; };
  for (const auto& [team, total] : totalsOf(run, &option)) {
    if (team.find("majors") == std::string::npos) continue;
    INFO(team);
    CHECK(total.own == (filled(team) ? 2 : 1));
    CHECK(total.crossovers == (filled(team) ? 1 : 2));
  }
  const auto lines = unmetOf(option, "interleague");
  CHECK(lines.size() == 4);
  for (const json::Value* line : lines) {
    CHECK(filled(fixtures::text(line->find("teamId"))));
    CHECK(fixtures::text(line->find("rule")) == "totalReached");
  }
  // A total already exceeded stays, and gets nothing.
  run.fixed.push_back(
      fixedCrossover("one", "tem_westmajors_1", "tem_eastmajors_1", "2027-03-13T14:00:00Z"));
  run.fixed.push_back(
      fixedCrossover("two", "tem_westmajors_1", "tem_eastmajors_2", "2027-03-27T13:00:00Z"));
  const json::Value over = builtWithin(run);
  CHECK(totalsOf(run, &firstOption(over)).at("tem_westmajors_1").all() == 4);
}

TEST_CASE("another # Interleague: a fixed exhibition in the division leaves its teams' totals open") {
  Run run = fixtures::twoLeagues(4, 4, 2);
  run.fixed = published(firstOption(fixtures::build(run)));
  const auto own = std::find_if(run.fixed.begin(), run.fixed.end(), [](const auto& game) {
    return game.division == "sea_westmajors" && game.away.find("west") != std::string::npos;
  });
  REQUIRE(own != run.fixed.end());
  own->exhibition = true;
  for (const int interleague : {1, 2}) {
    run.groups[0].interleague = interleague;
    const json::Value built = builtWithin(run);
    CHECK(firstOption(built).find("games")->array.size() == 1);
    for (const auto& [team, total] : totalsOf(run, &firstOption(built))) CHECK(total.all() == 4);
  }
}

TEST_CASE("shortfalls: one team of an odd total, and a division with too few opponents") {
  // Nine teams of 3 make 27: the last team of the first division has one
  // fewer, as groups.ts `groupShortfall` says before the build.
  Run odd = fixtures::threeLeagues({3, 3, 3}, 5, 3);
  const json::Value built = fixtures::build(odd);
  const auto lines = unmetOf(firstOption(built), "interleague");
  REQUIRE(lines.size() == 1);
  CHECK(fixtures::text(lines[0]->find("teamId")) == "tem_west_3");
  CHECK(fixtures::text(lines[0]->find("rule")) == "oddTotal");
  CHECK(fixtures::number(lines[0]->find("placed")) == 2);
  CHECK(fixtures::number(built.find("groups")->array.front().find("wanted")) == 13);

  Run few = fixtures::twoLeagues(4, 5, 2);
  few.divisions[2].participants.resize(2);
  const json::Value lacking = fixtures::build(few);
  const json::Value& option = firstOption(lacking);
  // Two teams of 2 supply 4 of Westside's 8: one each, not two for some.
  const auto shorts = unmetOf(option, "interleague");
  CHECK(shorts.size() == 4);
  for (const json::Value* line : shorts) {
    CHECK(fixtures::number(line->find("placed")) == 1);
    CHECK(fixtures::text(line->find("rule")) == "tooFewOpponents");
  }
}

namespace {

// How many crossovers each team of a `groupOf` run plays, by division and in
// its teams' order, every hard rule checked, and each team's home and away
// games at most one apart and its own division's games all played.
std::vector<std::vector<int>> crossoversIn(const Run& run, const json::Value& option) {
  auto teams = checked(run, option);
  const fixtures::Group& group = run.groups[0];
  std::vector<std::vector<int>> out;
  for (const fixtures::Division& division : run.divisions) {
    const auto place = std::find(group.divisions.begin(), group.divisions.end(), division.id);
    const int crossovers = group.each[static_cast<size_t>(place - group.divisions.begin())];
    out.emplace_back();
    for (const std::string& team : division.participants) {
      INFO(team);
      const Tally& tally = teams[team];
      CHECK(std::abs(tally.home - tally.away) <= 1);
      CHECK(tally.games - tally.crossovers() == division.regularGames - crossovers);
      out.back().push_back(tally.crossovers());
    }
  }
  return out;
}

std::vector<std::vector<int>> asked(const std::vector<int>& sizes, const std::vector<int>& each) {
  std::vector<std::vector<int>> out;
  for (size_t i = 0; i < sizes.size(); ++i)
    out.emplace_back(static_cast<size_t>(sizes[i]), each[i]);
  return out;
}

}  // namespace

TEST_CASE("each division its own number of crossovers: all placed when the group fits") {
  struct Fits {
    std::vector<int> sizes;
    std::vector<int> each;
    int own = 0;
    std::vector<int> leagues{};
  };
  for (const Fits& fits : std::vector<Fits>{
           {{4, 6}, {6, 4}, 2},
           {{4, 4, 2}, {3, 2, 2}, 2},
           {{4, 2, 3, 3}, {2, 5, 2, 4}},
           // Two divisions of one league, which play each other too.
           {{4, 4, 4}, {4, 3, 1}, 2, {0, 0, 1}},
           // The first two must play 20 games over their 15 pairs.
           {{3, 5, 10}, {10, 4, 1}},
           // Two teams must meet twice, though in proportion once is enough.
           {{2, 2, 2, 2}, {4, 4, 4, 8}},
           {{3, 3, 3, 3}, {4, 4, 4, 10}}}) {
    const Run run = fixtures::groupOf(fits.sizes, fits.each, fits.own, fits.leagues);
    const json::Value built = fixtures::build(run);
    const json::Value& option = firstOption(built);
    CHECK(option.find("unmet")->array.empty());
    CHECK(crossoversIn(run, option) == asked(fits.sizes, fits.each));
    int games = 0;
    for (size_t i = 0; i < fits.sizes.size(); ++i) games += fits.sizes[i] * fits.each[i];
    const json::Value& group = built.find("groups")->array.front();
    CHECK(fixtures::number(group.find("wanted")) == games / 2);
    CHECK(fixtures::number(group.find("placed")) == games / 2);
  }
}

TEST_CASE("a division that asks for more than the others have is short evenly, with no extra game of its own") {
  // 45 against 25: every game of the smaller division is one of the larger's.
  const Run run = fixtures::groupOf({9, 5}, {5, 5}, 4);
  const json::Value built = fixtures::build(run);
  const json::Value& option = firstOption(built);
  const auto teams = crossoversIn(run, option);
  CHECK(teams[1] == std::vector<int>(5, 5));
  CHECK(std::accumulate(teams[0].begin(), teams[0].end(), 0) == 25);
  for (const int games : teams[0]) CHECK((games == 2 || games == 3));
  const auto lines = unmetOf(option, "interleague");
  CHECK(lines.size() == 9);
  CHECK(option.find("unmet")->array.size() == 9);
  for (const json::Value* line : lines) {
    CHECK(fixtures::text(line->find("divisionId")) == "sea_l0");
    CHECK(fixtures::number(line->find("wanted")) == 5);
    CHECK(fixtures::text(line->find("rule")) == "tooFewOpponents");
  }

  // 27 against 25: two teams one short.
  const Run near = fixtures::groupOf({9, 5}, {3, 5}, 4);
  const json::Value nearly = fixtures::build(near);
  auto counts = crossoversIn(near, firstOption(nearly));
  std::sort(counts[0].begin(), counts[0].end());
  CHECK(counts[0] == std::vector<int>{2, 2, 3, 3, 3, 3, 3, 3, 3});
  CHECK(counts[1] == std::vector<int>(5, 5));
  const auto shorts = unmetOf(firstOption(nearly), "interleague");
  CHECK(shorts.size() == 2);
  for (const json::Value* line : shorts) {
    CHECK(fixtures::number(line->find("wanted")) == 3);
    CHECK(fixtures::number(line->find("placed")) == 2);
    CHECK(fixtures::text(line->find("rule")) == "tooFewOpponents");
  }
}

TEST_CASE("an odd total leaves the last team of the largest asking division one short") {
  auto short_ = [](const Run& run) {
    const json::Value built = fixtures::build(run);
    const json::Value& option = firstOption(built);
    crossoversIn(run, option);
    const auto lines = unmetOf(option, "interleague");
    REQUIRE(lines.size() == 1);
    CHECK(fixtures::text(lines[0]->find("rule")) == "oddTotal");
    CHECK(fixtures::number(lines[0]->find("placed")) ==
          fixtures::number(lines[0]->find("wanted")) - 1);
    return fixtures::text(lines[0]->find("teamId"));
  };
  // 9 + 8 + 6.
  CHECK(short_(fixtures::groupOf({3, 4, 3}, {3, 2, 2})) == "tem_l1_4");
  // 77: 35 + 21 + 21.
  CHECK(short_(fixtures::groupOf({5, 3, 3}, {7, 7, 7})) == "tem_l0_5");
  // The largest asks for none, and of the others alike the group's first.
  Run run = fixtures::groupOf({5, 3, 3, 3}, {0, 3, 3, 3}, 4);
  CHECK(short_(run) == "tem_l1_3");
  run.groups[0].divisions = {"sea_l2", "sea_l1", "sea_l3", "sea_l0"};
  run.groups[0].each = {3, 3, 3, 0};
  CHECK(short_(run) == "tem_l2_3");
}

TEST_CASE("a division at 0 plays no crossover, and one that asks alone has too few opponents, whatever its dates") {
  const Run run = fixtures::groupOf({4, 4, 4}, {2, 0, 2}, 4);
  const json::Value built = fixtures::build(run);
  CHECK(firstOption(built).find("unmet")->array.empty());
  CHECK(crossoversIn(run, firstOption(built)) == asked({4, 4, 4}, {2, 0, 2}));

  const Run none = fixtures::groupOf({4, 4}, {0, 0}, 4);
  const json::Value own = fixtures::build(none);
  CHECK(firstOption(own).find("unmet")->array.empty());
  CHECK(crossoversIn(none, firstOption(own)) == asked({4, 4}, {0, 0}));
  CHECK(fixtures::number(own.find("groups")->array.front().find("wanted")) == 0);

  for (const int games : {4, 0}) {
    const Run alone = fixtures::groupOf({4, 4}, {2, 0}, games);
    const json::Value lone = fixtures::build(alone);
    CHECK(lone.find("blocking")->isNull());
    const json::Value& option = firstOption(lone);
    CHECK(crossoversIn(alone, option) == asked({4, 4}, {0, 0}));
    const auto lines = unmetOf(option, "interleague");
    CHECK(lines.size() == 4);
    for (const json::Value* line : lines) {
      CHECK(fixtures::text(line->find("divisionId")) == "sea_l0");
      CHECK(fixtures::text(line->find("rule")) == "tooFewOpponents");
    }
  }
}

TEST_CASE("a team of two of the group's divisions plays its crossovers for the one that asks for more") {
  // l0 asks for none and l1 for two of its four games: the team of both plays
  // l1's two crossovers, whichever of its divisions the run lists first.
  for (const bool last : {false, true}) {
    Run run = fixtures::groupOf({4, 4, 4}, {0, 2, 2}, 2);
    if (last) std::swap(run.divisions[0], run.divisions[1]);
    const std::string both = "tem_l1_1";
    for (fixtures::Division& division : run.divisions)
      if (division.id == "sea_l0") division.participants[0] = both;
    const json::Value built = fixtures::build(run);
    const json::Value& option = firstOption(built);
    CHECK(option.find("unmet")->array.empty());
    int crossovers = 0;
    std::map<std::string, int> own;
    for (const Played& game : playedIn(option)) {
      if (game.home != both && game.away != both) continue;
      if (game.crossover)
        ++crossovers;
      else
        ++own[game.division];
    }
    CHECK(crossovers == 2);
    CHECK(own["sea_l0"] == 2);
    CHECK(own["sea_l1"] == 2);
    const json::Value& group = built.find("groups")->array.front();
    CHECK(fixtures::number(group.find("wanted")) == 8);
    CHECK(fixtures::number(group.find("placed")) == 8);

    // Published, those games count toward the same division's number.
    run.fixed = published(option);
    const json::Value again = fixtures::build(run);
    CHECK(firstOption(again).find("games")->array.empty());
    CHECK(firstOption(again).find("unmet")->array.empty());

    // They take none of the other division's games: one cancelled comes back.
    const auto cancelled =
        std::find_if(run.fixed.begin(), run.fixed.end(), [&](const fixtures::Game& game) {
          return game.division == "sea_l0" && (game.home == both || game.away == both);
        });
    REQUIRE(cancelled != run.fixed.end());
    run.fixed.erase(cancelled);
    const json::Value back = fixtures::build(run);
    const auto placed = playedIn(firstOption(back));
    REQUIRE(placed.size() == 1);
    CHECK(placed[0].division == "sea_l0");
    CHECK((placed[0].home == both || placed[0].away == both));
    CHECK(firstOption(back).find("unmet")->array.empty());
  }
}

TEST_CASE("a fixed crossover counts toward each side's own number and what the two may meet") {
  Run run = fixtures::groupOf({4, 4}, {2, 2}, 4);
  run.groups[0].each = {3, 2};
  run.divisions[0].participants.resize(2);
  run.divisions[1].participants.resize(3);
  fixtures::Game game;
  game.key = "one";
  game.division = "sea_l0";
  game.home = "tem_l0_1";
  game.away = "tem_l1_1";
  game.field = "fld_l0";
  game.start = fixtures::at("2027-03-06T14:00:00Z");
  run.fixed = {game};
  const json::Value built = fixtures::build(run);
  const json::Value& option = firstOption(built);
  CHECK(unmetOf(option, "interleague").empty());
  auto teams = checked(run, option);
  // 2 × 3 and 3 × 2: each two teams once, these two already.
  CHECK(teams["tem_l0_1"].crossovers() == 2);
  CHECK(teams["tem_l0_2"].crossovers() == 3);
  CHECK(teams["tem_l1_1"].crossovers() == 1);
  CHECK(teams["tem_l1_2"].crossovers() == 2);
  CHECK(teams["tem_l0_1"].opponents.count("tem_l1_1") == 0);
}

TEST_CASE("a team's second crossover in a week is the last thing any order weighs") {
  CHECK(kTrueOrder.back() == kCrossSpread);
  for (const Order& order : kWeightings) CHECK(order.back() == kCrossSpread);
  TeamTally tally(4, 0, 100);
  const int monday = parseDate("2027-03-01");
  tally.add({monday, 1, 0}, true);
  tally.add({monday + 6, 0, 0}, true);
  tally.add({monday + 5, 6, 0});
  CHECK(tally.crowdedCrossovers == 1);
  tally.add({monday + 7, 1, 0}, true);  // the week after
  CHECK(tally.crowdedCrossovers == 1);
  tally.remove({monday, 1, 0}, true);
  CHECK(tally.crowdedCrossovers == 0);
  Score crowded{};
  crowded[kCrossSpread] = 1;
  CHECK(compareScores(crowded, Score{}, kTrueOrder) == 1);
}
