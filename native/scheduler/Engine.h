#pragma once

#include <algorithm>
#include <array>
#include <atomic>
#include <cstdint>
#include <cstdlib>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include "Calendar.h"
#include "Json.h"

// The Auto-Scheduler engine, exact only: the TypeScript engine that
// src/common/autoScheduler held (slots, context, feasibility, matchups,
// counts, capacity, exact, placement, score, options) in C++17, solving its
// models with HiGHS's C++ API on the calling thread. One JSON request in
// (`EngineRequest`, src/common/scheduler/wire.ts), one JSON result out. It
// runs as the Node addon (node/), the web's WebAssembly (wasm/) and the
// phones' NativeScheduler module (phone/).
namespace teamstation::scheduler {

// ---------------------------------------------------------------- input

// Strings the run names (teams, managers, fields, sizes) as small numbers.
class Names {
 public:
  int intern(const std::string& name);
  // -1 when the name was never interned.
  int find(const std::string& name) const;
  const std::string& name(int id) const { return names_[id]; }
  int size() const { return static_cast<int>(names_.size()); }

 private:
  std::vector<std::string> names_;
  std::unordered_map<std::string, int> ids_;
};

struct WeekdayHours {
  int weekday = 0;
  int start = 0;  // minutes after midnight
  int end = 0;
};

struct WindowPeriod {
  int from = 0;
  std::optional<int> until;
  std::vector<WeekdayHours> hours;
};

struct Availability {
  std::optional<int> startsOn;
  std::optional<int> endsOn;
  std::vector<WeekdayHours> hours;
  // Whether `windows` was given; without it the weekly hours apply.
  bool hasWindows = false;
  std::vector<WindowPeriod> windows;
  std::vector<int> blackouts;
  std::string timezone;
};

struct Field {
  int id = 0;
  std::string name;
  std::vector<int> sizes;
  // The driving league's times, and the zone the field keeps for every league.
  Availability availability;
  // Each run league's times, by league; none for a league that does not use
  // the field. Empty in a one-league run, which reads `availability`.
  std::vector<std::optional<Availability>> availabilities;
  int switchMinutes = 0;

  // The times a league has on the field; nullptr when it has none.
  const Availability* availabilityOf(int league) const {
    if (availabilities.empty()) return &availability;
    if (league < 0 || league >= static_cast<int>(availabilities.size()) ||
        !availabilities[league])
      return nullptr;
    return &*availabilities[league];
  }
};

enum class Doubleheaders { Never, IfNecessary, Allowed };

// A division's priority on a field it was given none for, in tenths, and the
// most priority levels a build solves (`FIELD_RANK.min` and
// `MAX_PRIORITY_LEVELS` in src/common/autoScheduler/fieldRanks.ts).
constexpr int kLeastRank = 10;
constexpr size_t kMaxLevels = 6;

struct Settings {
  std::vector<int> fieldIds;
  // Its priority on each field, by the field's number, in tenths; 0 on a
  // field it does not use.
  std::vector<int> fieldRank;
  int fieldSize = 0;
  int gameMinutes = 0;
  int bufferMinutes = 0;
  int regularGames = 0;
  Doubleheaders doubleheaders = Doubleheaders::IfNecessary;
  std::optional<int64_t> maxGamesOnWeekdays;
  std::optional<int64_t> maxGamesOnWeekend;
  bool preferWeekdays = false;
  int startsOn = 0;
  int endsOn = 0;
  std::vector<int> blackouts;
  std::vector<WindowPeriod> windows;
};

struct Division {
  std::string id;
  std::string name;
  Settings settings;
  // Every active team of the division.
  std::vector<int> participants;
  // Its league, an index into the run's.
  int league = 0;
  // Its division group, an index into `Input::groups`; -1 for none.
  int group = -1;
  // Each of its teams' crossovers, out of `regularGames`: 0 for a division
  // that plays none, whether it is in a group or not.
  int interleague = 0;
};

// Divisions, of one league or several, whose teams also play each other:
// crossovers, each on the home team's division's fields at its times.
struct Group {
  std::string id;
  std::vector<int> divisions;  // indexes into the run's divisions
};

struct Booking {
  std::string fieldTimezone;  // nonempty: team hold on fields in this zone only
  bool holdsManager = true;
  bool managerOnly = false;
  int field = -1;  // -1: on no field of the run
  int size = -1;   // -1: not known
  std::vector<int> teams;
  Instant start = 0;
  Instant end = 0;
  // The run may place a game over its field hold where no free time is left.
  // Its teams and head coaches stay held.
  bool soft = false;
};

struct FixedGame {
  std::string key;
  std::string divisionId;
  int home = 0;
  int away = 0;
  bool exhibition = false;
  int field = -1;
  int size = -1;
  Instant start = 0;
  Instant end = 0;
};

struct WeeklyGame {
  std::string divisionId;
  int field = -1;
  std::vector<int> teams;
  Instant start = 0;
};

// A crossover's group and its teams' own divisions; `group` -1 for a game of
// one division.
struct Crossing {
  int group = -1;
  int home = -1;
  int away = -1;
  explicit operator bool() const { return group >= 0; }
};

struct Matchup {
  std::string key;
  // The division whose slots it takes: a crossover's home team's.
  std::string divisionId;
  int home = 0;
  int away = 0;
  bool exhibition = false;
  Crossing crossing{};
  // The days this one game can't be on, an index into `Input::closedDays`; -1
  // for none.
  int closed = -1;
};

struct Input {
  Names teams;
  Names managers;
  Names fieldNames;  // the run's fields first, in order
  Names sizes;
  std::vector<int> headCoaches;  // manager per team, -1 for none
  std::vector<Division> divisions;
  std::vector<Group> groups;
  std::vector<Field> fields;
  std::vector<Booking> bookings;
  std::vector<FixedGame> fixed;
  bool hasWeeklyGames = false;
  std::vector<WeeklyGame> weeklyGames;
  std::unordered_map<int, std::string> teamNames;
  bool partial = false;
  std::vector<int> teamIds;
  Instant notBefore = 0;
  double seed = 0;
  bool hasRequired = false;
  std::vector<Matchup> required;
  // Sets of days, each on the calendar of the field a game is on, that a
  // required matchup may name.
  std::vector<std::vector<int>> closedDays;
  std::unordered_map<std::string, ZoneOffsets> zones;

  int managerOf(int team) const {
    return team >= 0 && team < static_cast<int>(headCoaches.size())
               ? headCoaches[team]
               : -1;
  }
  const ZoneOffsets& zone(const std::string& name) const;
  // The name a cause gives a team: its name, or its id.
  std::string teamName(int team) const;
};

struct Request {
  std::shared_ptr<Input> input;
  double limitMs = 45'000;
  int64_t maxColumns = 400'000;
};

// Reads an EngineRequest; throws json::Error or std::invalid_argument.
Request readRequest(const json::Value& document);

// ------------------------------------------------------------- the slots

constexpr int kMorning = 0;
constexpr int kAfternoon = 1;
constexpr int kEvening = 2;

struct GamePoint {
  int day = 0;
  int weekday = 0;
  int timeOfDay = 0;
};

struct Slot {
  GamePoint point;
  int index = 0;
  int division = 0;
  int field = 0;
  int size = 0;
  Instant start = 0;
  Instant end = 0;
  int scarcity = 0;
  // The division's priority on the field, in tenths. A crossover takes its
  // home team's division's slot, and so its priority.
  int rank = 0;
  bool onGrid = false;
};

struct SlotGroup {
  int index = 0;
  std::vector<int> slots;  // indexes into the division's slots
};

struct DivisionWindow {
  int field = 0;
  int day = 0;
  Instant start = 0;
  Instant end = 0;
};

struct Supply {
  int games = 0;
  std::array<int, 3> timeOfDay{};
  std::array<int, 7> weekdays{};
};

// Reads instants as calendar points in a zone, caching each date's cutoffs.
class LocalClock {
 public:
  int timeOfDay(int day, Instant instant, const ZoneOffsets& zone);
  GamePoint pointOf(Instant instant, const ZoneOffsets& zone);
  GamePoint pointOn(int day, Instant instant, const ZoneOffsets& zone);

 private:
  std::map<std::pair<const ZoneOffsets*, int>, std::pair<Instant, Instant>>
      cutoffs_;
};

// TeamAvailability in feasibility.ts.
constexpr uint8_t kBusy = 0;
constexpr uint8_t kFree = 1;
constexpr uint8_t kManagerBusy = 2;

struct FixedPoint {
  int game = 0;  // index into Input::fixed
  GamePoint point;
};

// A fixed game between two divisions of a group.
struct FixedCrossover {
  FixedPoint fixed;
  Crossing crossing;
};

struct WeeklyPoint {
  std::vector<int> teams;
  GamePoint point;
};

struct DivisionContext {
  int index = 0;
  const Division* division = nullptr;
  std::vector<int> teams;  // its participants
  std::vector<std::string> zones;
  std::vector<int> fieldZone;  // per field of the run: index into zoneNames
  Instant bufferMs = 0;
  std::vector<Slot> slots;
  std::vector<SlotGroup> groups;
  std::vector<DivisionWindow> windows;
  Supply supply;
  int firstDay = 0;
  int lastDay = 0;
  // Per day from the first of its settings: 1 where its teams play, at home or
  // on a visit.
  std::vector<uint8_t> playDays;
  // Its own fixed games; crossovers are the run's (`RunContext::crossovers`).
  std::vector<FixedPoint> fixed;
  // Per slot: 1 where its field is free of hard holds.
  std::vector<uint8_t> fieldFree;
  // Per slot: 1 where it runs into a soft booking's field hold.
  std::vector<uint8_t> fieldSoft;
  // Whether any slot does.
  bool hasSoft = false;
  // Per team id; empty for a team the division does not know. The teams of
  // its group's other divisions are known: they visit in crossovers.
  std::vector<std::vector<uint8_t>> teamFree;
  // Per set of `Input::closedDays` and slot: 1 on one of its days. Empty for
  // a set that none of the division's required matchups names.
  std::vector<std::vector<uint8_t>> closedSlots;

  const Settings& settings() const { return division->settings; }
  bool playsOn(int day) const {
    const int64_t at = static_cast<int64_t>(day) - settings().startsOn;
    return at >= 0 && at < static_cast<int64_t>(playDays.size()) &&
           playDays[static_cast<size_t>(at)] == 1;
  }
  const std::vector<uint8_t>* freeOf(int team) const {
    return team >= 0 && team < static_cast<int>(teamFree.size()) &&
                   !teamFree[team].empty()
               ? &teamFree[team]
               : nullptr;
  }
};

// A team's day and week limits. They count every game it plays in the run,
// crossovers and other divisions' included; a team in several divisions keeps
// the tightest of theirs.
struct TeamLimits {
  bool oneADay = false;
  int64_t weekdays = 1;
  int64_t weekend = 1;

  int64_t most(bool onWeekend) const { return onWeekend ? weekend : weekdays; }
};
TeamLimits limitsOf(const Settings& settings);

struct RunContext {
  std::shared_ptr<Input> input;
  std::shared_ptr<LocalClock> clock;
  std::vector<DivisionContext> divisions;
  std::unordered_map<std::string, int> divisionById;
  // Per team: the run's divisions it plays in, and its limits (none for a
  // team of no division, which keeps those of the division it is asked in).
  std::vector<std::vector<int>> divisionsOf;
  std::vector<std::optional<TeamLimits>> limits;
  std::vector<FixedCrossover> crossovers;
  // Every game the weekly maximums count, whichever division it is filed in.
  std::vector<WeeklyPoint> weeklyGames;
  std::vector<bool> active;  // per team, in a partial run
  bool hasRequired = false;
  std::vector<Matchup> required;  // those of the run's divisions
  // The field priority levels, highest first: the least priority of each, in
  // tenths. Empty when every division has the same number on every field.
  std::vector<int> levels;

  bool isActive(int team) const {
    return !input->partial ||
           (team >= 0 && team < static_cast<int>(active.size()) && active[team]);
  }
  const DivisionContext* divisionOf(const std::string& id) const;
  bool playsIn(int team, int division) const;
  // The division of a group a team plays its crossovers for: of several, the
  // one that asks for the most, the first on a tie. -1 when it has none there.
  int groupDivision(int team, int group) const;
  // The division of the same group a team visits `division` from; -1 when it
  // plays in `division` itself, or in none of the group's.
  int visitsFrom(int team, int division) const;
  // Whether a game filed in a division is a crossover, and of what.
  Crossing crossingOf(const std::string& divisionId, int home, int away) const;
  TeamLimits limitsFor(const DivisionContext& division, int team) const;
  // Whether a matchup may be on the division's slot: not on a day closed to
  // that one game. Its teams' other games are not held.
  bool mayTake(const DivisionContext& division, const Matchup& matchup, int slot) const {
    return matchup.closed < 0 ||
           division.closedSlots[static_cast<size_t>(matchup.closed)][static_cast<size_t>(slot)] == 0;
  }
  const std::string& zoneOf(const DivisionContext& division, int field) const;
  const Field* fieldById(int field) const;
};

std::shared_ptr<RunContext> buildContext(std::shared_ptr<Input> input);
int openSlots(const RunContext& context, const DivisionContext& division,
              const Matchup& matchup);
// The levels of `RunContext::levels` (`priorityLevels` in fieldRanks.ts).
std::vector<int> priorityLevels(const Input& input);
// String.prototype.localeCompare's order for plain names.
bool localeLess(const std::string& a, const std::string& b);
// The selected fields that take the division's size, in the run's order.
std::vector<const Field*> divisionFields(const Input& input,
                                       const Settings& settings);

// ---------------------------------------------------------- occupancy

struct Hold {
  int64_t id = 0;
  Instant start = 0;
  Instant end = 0;
  int size = -1;
  Instant bufferMs = -1;  // -1: outside the run
  std::string_view fieldTimezone{};  // backed by the run's immutable booking
};

class DayBuckets {
 public:
  void add(const Hold& hold);
  void remove(const Hold& hold);
  const std::vector<Hold>& near(Instant instant) const;

 private:
  std::unordered_map<int64_t, std::vector<Hold>> days_;
};

constexpr int64_t kPlacedId = 1'000'000'000;

// The hard rules, as an index of what holds each field and team.
class Occupancy {
 public:
  explicit Occupancy(const RunContext& context);
  // Whether the field is free of hard holds; soft ones never keep a game out.
  bool fieldFits(const DivisionContext& division, const Slot& slot) const;
  // Whether the slot runs into a soft hold, with the buffer and switch time a
  // hard one keeps.
  bool fieldSoft(const DivisionContext& division, const Slot& slot) const;
  uint8_t teamAvailability(const DivisionContext& division, int team,
                           const Slot& slot) const;
  bool fits(const DivisionContext& division, int home, int away,
            const Slot& slot) const;
  void place(int64_t id, const DivisionContext& division, int home, int away,
             const Slot& slot);
  void unplace(int64_t id, const DivisionContext& division, int home, int away,
               const Slot& slot);
  // The team's games that day, in any division of the run.
  int gamesOn(int team, int day) const;

 private:
  void managerHolds(const std::vector<int>& teams, const Hold& hold, bool add);
  DayBuckets& bucketsOf(std::unordered_map<int, DayBuckets>& map, int key);
  bool runsInto(const std::unordered_map<int, DayBuckets>& holds,
                const DivisionContext& division, const Slot& slot) const;

  const RunContext& context_;
  std::unordered_map<int, DayBuckets> fields_;
  std::unordered_map<int, DayBuckets> softFields_;
  std::unordered_map<int, DayBuckets> managers_;
  std::unordered_map<int, DayBuckets> teams_;
  // Per team and day.
  std::unordered_map<int, std::unordered_map<int, int>> dayCounts_;
  std::unordered_map<int, std::unordered_map<int, int>> weeklyCounts_;
};

// gameWeekPart in src/common/gameWeekPart.ts.
struct WeekPart {
  int64_t key = 0;
  bool weekend = false;
  int first = 0;
  int last = 0;
};
WeekPart gameWeekPart(int day);
int64_t weekPartMaximum(const Settings& settings, bool weekend);

// ------------------------------------------------------------ matchups

using Random = std::function<double()>;
Random mulberry32(uint32_t seed);
int randomIndex(const Random& random, int length);
std::vector<int> shuffled(const std::vector<int>& items, const Random& random);
uint32_t nthSeed(uint32_t seed, uint32_t k);
uint32_t toUint32(double value);

struct Targets {
  int regular = 0;
};

// A team's fixed games that count toward its division's target: those inside
// the division but exhibitions, which hold their time and count toward none,
// and in its `groupDivision` its fixed crossovers beyond the `interleague`,
// each in the place of a game inside the division, so that no team plays more
// than its total.
struct TeamCounts {
  int regular = 0;
};

std::unordered_map<int, TeamCounts> fixedCounts(const Division& division,
                                                const RunContext& context);
std::vector<std::pair<int, TeamCounts>> divisionNeeds(
    const Division& division, const Targets& targets,
    const std::unordered_map<int, TeamCounts>& counts,
    const RunContext& context);
std::vector<std::pair<int, int>> regularPairs(
    const std::vector<int>& order, const std::unordered_map<int, int>& needs,
    std::map<std::pair<int, int>, int>& met, int cap);
std::vector<std::pair<int, int>> orient(
    const std::vector<std::pair<int, int>>& pairs,
    const std::vector<const FixedGame*>& fixed,
    // What a team has hosted beyond what it visited outside `fixed`.
    const std::vector<std::pair<int, int>>& leans = {});
std::vector<Matchup> keyMatchups(const Input& input, const std::string& divisionId,
                                 const std::vector<std::pair<int, int>>& oriented);
std::vector<Matchup> divisionMatchups(const RunContext& context,
                                    const DivisionContext& division,
                                    const Targets& targets, uint32_t seed);

// A team of a division group, under its `groupDivision`.
struct GroupTeam {
  int team = 0;
  int division = 0;
};
// The group's teams playing in this run, each once, in the run's order.
std::vector<GroupTeam> groupTeams(const RunContext& context, int group);

// A team's crossovers, at home and away.
struct Hosting {
  int home = 0;
  int away = 0;
  int games() const { return home + away; }
  // How far its home and away games are more than one apart.
  int uneven() const { return std::max(0, std::abs(home - away) - 1); }
};
// Each team's fixed crossovers; exhibitions count, as every crossover does.
std::unordered_map<int, Hosting> fixedHosting(const RunContext& context, int group);
// The new crossovers each of `groupTeams` needs, in its order: what its fixed
// ones leave of `interleague`, and never more than all its fixed games leave of
// its total.
std::vector<int> crossoverNeeds(const RunContext& context, int group);
// Whether any of the group's divisions asks for crossovers.
bool asksAny(const Input& input, int group);
// Whether a team of the group may play a crossover hosted by the division.
// Both divisions ask for some.
bool canVisit(const RunContext& context, const GroupTeam& away, int division);

// -------------------------------------------------------------- counts

// The games each team plays inside its division: all it is asked for, less its
// group's crossovers.
Targets requestedTargets(const DivisionContext& division);
Targets floorTargets(const RunContext& context, const DivisionContext& division);
bool oddTotal(const RunContext& context, const DivisionContext& division,
              const Targets& targets);
bool lowerTargets(const RunContext& context, const DivisionContext& division,
                  Targets& targets);
// From the request, or from `from` when given.
Targets startingTargets(const RunContext& context, const DivisionContext& division,
                        uint32_t seed, const Targets* from = nullptr);

// -------------------------------------------------------------- causes

enum class GameKind { Regular, Required };

enum class Rule {
  FieldTime,
  WeekParts,
  Doubleheaders,
  Manager,
  RequiredUnplaced,
  TeamOpenDates,
  Capacity,
  // Not proven: the admin took the best schedule found at the time limit.
  TimeLimit
};

// A structured cause, which TypeScript words (capacity.ts `causeLine`).
struct Cause {
  int division = 0;
  GameKind kind = GameKind::Regular;
  Rule rule = Rule::FieldTime;
  int team = -1;
  int requested = 0;
};

Cause fieldTimeCause(const DivisionContext& division, GameKind kind, int requested);
Cause managerCause(const DivisionContext& division, GameKind kind, int requested,
                   int team);
int fieldCapacity(const RunContext& context, const DivisionContext& division);
int teamCapacity(const RunContext& context, const DivisionContext& division, int team,
                 bool ownTime);
std::optional<int> blockedByManager(const RunContext& context,
                                    const DivisionContext& division,
                                    const std::vector<Matchup>& matchups,
                                    const Occupancy* occupied);
bool weekPartCause(const RunContext& context, const DivisionContext& division,
                   const std::vector<Matchup>& matchups);
Cause capacityCause(const RunContext& context, const DivisionContext& division,
                    GameKind kind, int requested);
// Whether a crossover of the group (of `team`, when given) has an open slot.
bool crossoverOpen(const RunContext& context, int group, int team = -1);
std::optional<Cause> blockingCause(const RunContext& context);
Cause requiredCause(const RunContext& context, const DivisionContext& division,
                    const std::vector<Matchup>& unplaced);

// ----------------------------------------------------------- placement

constexpr int kUnplaced = 0;
constexpr int kDoubleheaders = 1;
constexpr int kTimeOfDay = 2;
constexpr int kSpacing = 3;
constexpr int kWeekday = 4;
constexpr int kScarcity = 5;
constexpr int kPreference = 6;
// Games on another league's soft bookings: only an unplaced game is worse.
constexpr int kBookedOver = 7;
// Crossovers beyond a team's first in a week.
constexpr int kCrossSpread = 8;
// Games below each field priority level, the highest level's first.
constexpr int kFieldRank = 9;
constexpr int kTerms = 10;
// A game below one level weighs more than this many less one below the next,
// so levels are compared, never summed; its fifth power is still exact.
constexpr double kLevelBase = 1500;
using Score = std::array<double, kTerms>;
using Order = std::vector<int>;
extern const Order kTrueOrder;
extern const std::vector<Order> kWeightings;
constexpr int kSeeds = 6;
constexpr size_t kMaxOptions = 3;
constexpr double kMinDifferent = 0.25;

int compareScores(const Score& a, const Score& b, const Order& order);
double mixDeviation(const int* counts, int length, int games,
                    const int* supply, int supplyGames);

class TeamTally {
 public:
  TeamTally(int planned, int firstDay, int lastDay)
      : planned(planned), firstDay(firstDay), lastDay(lastDay) {}
  void add(const GamePoint& point, bool crossover = false);
  void remove(const GamePoint& point, bool crossover = false);
  std::vector<int> spanDays() const;
  int backToBack(const std::vector<int>& days) const;
  int backToBack() const { return backToBack(spanDays()); }
  std::vector<int> gaps() const;
  int unevenness(const std::vector<int>& days) const;
  int spacing() const;
  const std::array<double, 4>& terms(const Supply& supply);

  int games = 0;
  std::array<int, 3> timeOfDay{};
  std::array<int, 7> weekdays{};
  std::vector<int> days;
  int doubleheaders = 0;
  // Crossovers per week, by its Monday, and those beyond the first of one.
  std::map<int, int> crossWeeks;
  int crowdedCrossovers = 0;
  int planned;
  int firstDay;
  int lastDay;

 private:
  bool cached_ = false;
  std::array<double, 4> terms_{};
};

class DivisionLedger {
 public:
  DivisionLedger(const RunContext& context, const DivisionContext& division,
               int games, const std::unordered_map<int, int>& planned);
  // A game takes, or leaves, one of the division's slots.
  void take(const Slot& slot);
  void leave(const Slot& slot);
  // One of the division's teams plays, or no longer plays, a game.
  void play(int team, const GamePoint& point, bool crossover);
  void unplay(int team, const GamePoint& point, bool crossover);
  Score score();
  TeamTally* tally(int team);

  const DivisionContext* division;
  int games;
  int placed = 0;
  int scarcity = 0;
  int bookedOver = 0;
  // Its placed games below each of the run's field priority levels.
  std::array<int, kMaxLevels> belowLevel{};
  // In the division's team order.
  std::vector<std::pair<int, TeamTally>> tallies;

 private:
  void rank(const Slot& slot, int by);

  std::unordered_map<int, size_t> at_;
  const std::vector<int>* levels_;
};

// One schedule: where each matchup went (-1 for no slot), and its score.
struct Placement {
  std::vector<Matchup> matchups;
  std::vector<const Slot*> slots;
  Score score{};
  std::vector<DivisionLedger> ledgers;  // in run order
};

int searchBudget(int games);
// Places the matchups in the given slots (nullptr: none), then polishes from
// `seed`; nullopt when a slot breaks a hard rule.
std::optional<Placement> placeFrom(const RunContext& context,
                                   const std::vector<Matchup>& matchups,
                                   const std::vector<const Slot*>& slots,
                                   uint32_t seed, const Order& order);
// The best of the candidates, then the next best that places as many games,
// books over no more, and differs enough from each already chosen.
std::vector<const Placement*> chooseOptions(const std::vector<Placement>& candidates);

// Why a later option trails the first, as the request's caller hears it.
struct Reason {
  std::string term;
  int team = -1;
  int count = 0;
  int games = 0;
  int index = 0;
  double more = 0;
  std::optional<int> days;
};
// The first two of the terms, in the true order, that the option is worse in.
std::vector<Reason> optionReasons(const Placement& option, const Placement& best);

// ------------------------------------------------------------- the model

// The exact settlement: the counts and the slots that reach them.
struct Settlement {
  std::vector<Targets> targets;  // per division, without its crossovers
  std::vector<Matchup> matchups;
  std::vector<const Slot*> slots;
  // The exact cause of each short count, by division and kind.
  std::map<std::pair<int, GameKind>, Cause> causes;
  bool lowered = false;
  // False when a solve stopped at the time limit with its incumbent.
  bool provenOptimal = true;
};

enum class SolveStatus { Optimal, Infeasible, TimeLimit, Error };

// A model as HiGHS takes it, rows by row.
struct Model {
  std::vector<double> colCost, colLower, colUpper;
  std::vector<uint8_t> integer;
  std::vector<double> rowLower, rowUpper;
  std::vector<int> rowStart, rowIndex;
  std::vector<double> rowValue;
  // A solution to start from, a value per column; empty for none. A solve
  // stopped at its time limit answers the best it found, never worse than
  // this.
  std::vector<double> start;
};

struct SolveResult {
  SolveStatus status = SolveStatus::Error;
  double objective = 0;
  std::vector<double> colValue;
  // False when the solve stopped at a time limit with its incumbent (the
  // admin took it, or the model had a start): the answer is a schedule, not
  // proven the best.
  bool proven = true;
  // How often HiGHS ran: more than once when it started again.
  int runs = 1;
};

// ------------------------------------------------------------- the session

// What a build's solves are for. Every solve pauses at the session's time
// limit but a cause's, which never does. The last two before it only better
// a placement whose games are all placed.
enum class Stage { Targets, Placement, BookedOver, FieldPriority, Cause };

// The answer to a pause at the time limit.
enum class Decision { Continue, Use, Cancel };

// How the caller hears a build and answers its pauses: `emit` takes each
// event's JSON; `decide` waits for the answer to the limit event just
// emitted. Without `decide`, a build at its limit takes the best it has.
struct Reporter {
  std::function<void(const std::string& event)> emit;
  std::function<Decision()> decide;
};

// What a phase event tells beside its time: the model's size, the division a
// cause is for, or that the phase ended before its solve did.
struct PhaseDetail {
  int64_t columns = -1;
  int64_t rows = -1;
  std::string divisionName;
  bool unfinished = false;
};

// One build's clock, events and time limit. The limit is one deadline,
// `limitMs` after the first pausable solve starts. A solve that passes it
// pauses (`pause`): continue sets a new deadline `limitMs` after the answer,
// so the time spent waiting is not counted, and the solve carries on (one
// that has to start again gets its lost time back beside that); use
// stops it with its incumbent, and the solve that follows gets a deadline
// of its own; cancel ends the build.
class Session {
 public:
  Session(const Reporter* reporter, double limitMs, std::function<double()> now = {});

  double now() const { return now_(); }
  double limitMs() const { return limitMs_; }
  void emit(const std::string& event) const;
  // A phase starts: the modal shows it running until its `phase` event.
  void phaseStart(const char* name, const PhaseDetail& detail = {}) const;
  // A phase that took `ms` of solving and building, not counting pauses.
  void phase(const char* name, double ms, const PhaseDetail& detail = {}) const;
  void progress(int incumbentGames, int boundGames) const;

  // A pausable solve starts: the first sets the deadline, as does the
  // first after a use.
  void startSolve();
  bool due() const { return deadline_ >= 0 && now() >= deadline_; }
  // Emits the limit event and waits for the answer. `prioritiesWait`: the
  // field priorities are still to come, and using the schedule skips them.
  Decision pause(Stage stage, std::optional<int> bestGames, int boundGames,
                 bool prioritiesWait = false);
  // Moves the deadline `ms` later: the time a solve started again lost.
  void giveBack(double ms) { deadline_ += ms; }
  // Moves the deadline, where it is sooner, to `ms` from now.
  void leave(double ms);
  // The solves' time so far, less the time spent paused.
  double solvedMs() const;
  // Milliseconds left before the deadline; 0 when it is gone or not set.
  double remainingMs() const;
  // Milliseconds paused since the session began.
  double pausedMs() const { return paused_; }
  bool canceled() const { return canceled_; }

 private:
  const Reporter* reporter_;
  double limitMs_;
  std::function<double()> now_;
  double firstStart_ = -1;
  double deadline_ = -1;
  double paused_ = 0;
  bool fresh_ = false;
  bool canceled_ = false;
};

// Times a phase in a session's clock, leaving out the time it spent paused.
class PhaseTimer {
 public:
  explicit PhaseTimer(const Session& session)
      : session_(session), start_(session.now()), paused_(session.pausedMs()) {}
  double ms() const { return session_.now() - start_ - (session_.pausedMs() - paused_); }

 private:
  const Session& session_;
  double start_;
  double paused_;
};

// What a solve is for, beside its model. A plain number of seconds is a
// solve with HiGHS's own time limit and no pause, as a cause solve is.
struct Limits {
  // NOLINTNEXTLINE(google-explicit-constructor): a stand-in takes seconds
  Limits(double seconds = 0) : seconds(seconds) {}
  // NOLINTNEXTLINE(google-explicit-constructor)
  operator double() const { return seconds; }

  double seconds;
  Stage stage = Stage::Cause;
  // The model's first `gameColumns` columns are games.
  int gameColumns = 0;
  // The most games an objective bound allows.
  std::function<int(double)> boundGames;
  // As `Session::pause`'s.
  bool prioritiesWait = false;
};

// Solves a model; a stand-in lets tests answer as a solver would.
using Solver = std::function<SolveResult(const Model&, const Limits&)>;
// HiGHS on this thread. With a session, every solve but a cause's pauses at
// its deadline instead of HiGHS's time limit, and the targets and placement
// ones report their progress. HiGHS calls nothing back during some steps, so it stops itself just
// after that deadline, what the step had done lost, but never sooner than
// `cutLeastMs` after it starts or goes on.
constexpr double kCutLeastMs = 6000;
Solver highsSolver(double seed, Session* session = nullptr, double cutLeastMs = kCutLeastMs);

// A typed failure: the engine answers it instead of options.
class Failure : public std::runtime_error {
 public:
  Failure(std::string failure, const std::string& message)
      : std::runtime_error(message), failure(std::move(failure)) {}
  std::string failure;
  int64_t columns = -1;
  int64_t limit = -1;
};

struct ExactOptions {
  // Without a session: the target and placement solves' deadline, and the
  // cause solves' own budget after them.
  double deadlineMs = 45'000;
  double causeBudgetMs = 30'000;
  int64_t maxColumns = 400'000;
  std::function<double()> now;  // milliseconds; defaults to a steady clock
  // With one, its deadline governs every solve, and the phases are reported
  // to it. The causes get what was left once the games were placed, whatever
  // the solves that better the placement took, at least kCauseMinimumMs each.
  Session* session = nullptr;
};

// The least time a cause solve gets, however little the session has left.
constexpr double kCauseMinimumMs = 5'000;

// Settles and places a run exactly: targets and placement for a full or
// partial build, or the most of the required matchups for a recalculation.
// Throws Failure.
Settlement exactSettle(const RunContext& context, const Solver& solve,
                       const ExactOptions& options);

// The first solve's model, for tests: its columns and each division's target
// column.
struct TargetModel {
  Model model;
  std::vector<int> targetCols;
};
std::optional<TargetModel> targetModel(const RunContext& context,
                                       int64_t maxColumns);

// ------------------------------------------------------------- cancel

// A build's cancel flag on the thread that runs it, for as long as the
// scope lives. Whoever asked for the build sets the flag from any thread;
// HiGHS's interrupt callbacks (MIP, simplex and IPM) read it, as do the
// engine's own steps, and the build answers the `canceled` failure.
class CancelScope {
 public:
  explicit CancelScope(const std::atomic<bool>* flag);
  ~CancelScope();
  CancelScope(const CancelScope&) = delete;
  CancelScope& operator=(const CancelScope&) = delete;

 private:
  const std::atomic<bool>* previous_;
};

// Whether this thread's build has been asked to stop.
bool canceled();
// Throws the `canceled` failure when it has.
void throwIfCanceled();

// ------------------------------------------------------------- options

// The whole build as JSON, for a request; never throws. At the time limit
// it takes the best schedule found.
std::string buildSchedule(const std::string& request);
// The same, stopped with the `canceled` failure once `cancel` is set.
std::string buildSchedule(const std::string& request, const std::atomic<bool>& cancel);
// The same, telling `reporter` each event and asking it at the time limit.
std::string buildSchedule(const std::string& request, const std::atomic<bool>& cancel,
                          const Reporter& reporter);
// The same with a stand-in solver, for tests.
std::string buildSchedule(const std::string& request, const Solver& solve,
                          const ExactOptions* options);

}  // namespace teamstation::scheduler
