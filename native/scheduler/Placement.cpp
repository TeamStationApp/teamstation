// Scoring and the polish of an exact placement: score.ts and placement.ts
// (`placeFromSteps`, `polishSteps`).
#include <algorithm>
#include <cmath>
#include <initializer_list>

#include "Engine.h"

namespace teamstation::scheduler {

const Order kTrueOrder{kUnplaced,   kBookedOver, kFieldRank, kDoubleheaders, kPreference,
                       kTimeOfDay,  kSpacing,    kWeekday,   kScarcity,      kCrossSpread};
const std::vector<Order> kWeightings{
    kTrueOrder,
    {kUnplaced, kBookedOver, kFieldRank, kDoubleheaders, kPreference, kTimeOfDay, kSpacing,
     kScarcity, kWeekday, kCrossSpread},
    {kUnplaced, kBookedOver, kFieldRank, kDoubleheaders, kPreference, kSpacing, kWeekday,
     kScarcity, kTimeOfDay, kCrossSpread}};

namespace {
constexpr double kEpsilon = 1e-9;
}

int compareScores(const Score& a, const Score& b, const Order& order) {
  for (const int term : order) {
    const double difference = a[term] - b[term];
    if (difference < -kEpsilon) return -1;
    if (difference > kEpsilon) return 1;
  }
  return 0;
}

double mixDeviation(const int* counts, int length, int games, const int* supply,
                    int supplyGames) {
  if (games == 0 || supplyGames == 0) return 0;
  double deviation = 0;
  for (int i = 0; i < length; ++i)
    deviation += std::abs(static_cast<double>(counts[i]) / games -
                          static_cast<double>(supply[i]) / supplyGames);
  return deviation;
}

// ------------------------------------------------------------- the tally

namespace {
// The Monday of a day's week.
int mondayOf(int day) { return static_cast<int>(floorDiv(gameWeekPart(day).key, 2)); }
}  // namespace

void TeamTally::add(const GamePoint& point, bool crossover) {
  if (crossover && ++crossWeeks[mondayOf(point.day)] > 1) ++crowdedCrossovers;
  const auto at = std::lower_bound(days.begin(), days.end(), point.day);
  if (at != days.end() && *at == point.day) ++doubleheaders;
  days.insert(at, point.day);
  ++games;
  timeOfDay[point.timeOfDay]++;
  weekdays[point.weekday]++;
  cached_ = false;
}

void TeamTally::remove(const GamePoint& point, bool crossover) {
  if (crossover && --crossWeeks[mondayOf(point.day)] > 0) --crowdedCrossovers;
  const auto at = std::lower_bound(days.begin(), days.end(), point.day);
  const auto next = days.erase(at);
  if (next != days.end() && *next == point.day) --doubleheaders;
  --games;
  timeOfDay[point.timeOfDay]--;
  weekdays[point.weekday]--;
  cached_ = false;
}

std::vector<int> TeamTally::spanDays() const {
  std::vector<int> out;
  for (const int day : days)
    if (day >= firstDay && day <= lastDay) out.push_back(day);
  return out;
}

int TeamTally::backToBack(const std::vector<int>& span) const {
  int count = 0;
  const int length = static_cast<int>(span.size());
  for (int i = 0; i < length; ++i) {
    const int day = span[i];
    int j = i;
    while (j > 0 && span[j - 1] == day) --j;
    int k = i;
    while (k < length - 1 && span[k + 1] == day) ++k;
    if ((j > 0 && span[j - 1] == day - 1) || (k < length - 1 && span[k + 1] == day + 1))
      ++count;
  }
  return count;
}

std::vector<int> TeamTally::gaps() const {
  const std::vector<int> span = spanDays();
  if (span.empty()) return {};
  std::vector<int> out;
  if (span.front() > firstDay) out.push_back(span.front() - firstDay);
  for (size_t i = 1; i < span.size(); ++i)
    if (span[i] != span[i - 1]) out.push_back(span[i] - span[i - 1]);
  if (lastDay > span.back()) out.push_back(lastDay - span.back());
  return out;
}

int TeamTally::unevenness(const std::vector<int>& span) const {
  if (planned == 0) return static_cast<int>(span.size());
  const int64_t length = static_cast<int64_t>(lastDay) - firstDay + 1;
  std::vector<int> counts(static_cast<size_t>(planned), 0);
  for (const int day : span) {
    const int64_t slice = floorDiv((static_cast<int64_t>(day) - firstDay) * planned, length);
    counts[static_cast<size_t>(std::min<int64_t>(planned - 1, slice))]++;
  }
  int penalty = 0;
  for (const int count : counts) penalty += std::abs(count - 1);
  return penalty;
}

int TeamTally::spacing() const {
  const std::vector<int> span = spanDays();
  return backToBack(span) + unevenness(span);
}

const std::array<double, 4>& TeamTally::terms(const Supply& supply) {
  if (!cached_) {
    terms_ = {static_cast<double>(doubleheaders),
              mixDeviation(timeOfDay.data(), 3, games, supply.timeOfDay.data(),
                           supply.games),
              static_cast<double>(spacing()),
              mixDeviation(weekdays.data(), 7, games, supply.weekdays.data(),
                           supply.games)};
    cached_ = true;
  }
  return terms_;
}

// ------------------------------------------------------------ the ledger

DivisionLedger::DivisionLedger(const RunContext& context, const DivisionContext& division,
                           int games, const std::unordered_map<int, int>& planned)
    : division(&division), games(games), levels_(&context.levels) {
  for (const int team : division.teams) {
    const auto found = planned.find(team);
    TeamTally tally(found == planned.end() ? 0 : found->second, division.firstDay,
                    division.lastDay);
    const auto at = at_.find(team);
    if (at != at_.end()) {
      tallies[at->second].second = tally;
      continue;
    }
    at_[team] = tallies.size();
    tallies.emplace_back(team, tally);
  }
  for (const FixedPoint& fixed : division.fixed) {
    const FixedGame& game = context.input->fixed[fixed.game];
    play(game.home, fixed.point, false);
    play(game.away, fixed.point, false);
  }
  for (const auto& [fixed, crossing] : context.crossovers) {
    const FixedGame& game = context.input->fixed[fixed.game];
    if (crossing.home == division.index) play(game.home, fixed.point, true);
    if (crossing.away == division.index) play(game.away, fixed.point, true);
  }
}

TeamTally* DivisionLedger::tally(int team) {
  const auto found = at_.find(team);
  return found == at_.end() ? nullptr : &tallies[found->second].second;
}

void DivisionLedger::play(int team, const GamePoint& point, bool crossover) {
  if (TeamTally* tally = this->tally(team)) tally->add(point, crossover);
}

void DivisionLedger::unplay(int team, const GamePoint& point, bool crossover) {
  if (TeamTally* tally = this->tally(team)) tally->remove(point, crossover);
}

void DivisionLedger::take(const Slot& slot) {
  ++placed;
  scarcity += slot.scarcity;
  bookedOver += division->fieldSoft[slot.index];
  rank(slot, 1);
}

void DivisionLedger::leave(const Slot& slot) {
  --placed;
  scarcity -= slot.scarcity;
  bookedOver -= division->fieldSoft[slot.index];
  rank(slot, -1);
}

void DivisionLedger::rank(const Slot& slot, int by) {
  for (size_t level = 0; level < levels_->size() && slot.rank < (*levels_)[level]; ++level)
    belowLevel[level] += by;
}

Score DivisionLedger::score() {
  const Settings& settings = division->settings();
  const bool counted = settings.doubleheaders == Doubleheaders::IfNecessary;
  double doubleheaders = 0;
  double timeOfDay = 0;
  double spacing = 0;
  double weekday = 0;
  double nonpreferred = 0;
  double crowded = 0;
  for (auto& [team, tally] : tallies) {
    const int weekend = tally.weekdays[0] + tally.weekdays[6];
    nonpreferred += settings.preferWeekdays ? weekend : tally.games - weekend;
    const auto& terms = tally.terms(division->supply);
    if (counted) doubleheaders += terms[0];
    timeOfDay += terms[1];
    spacing += terms[2];
    weekday += terms[3];
    crowded += tally.crowdedCrossovers;
  }
  double fieldRank = 0;
  for (const int below : belowLevel) fieldRank = fieldRank * kLevelBase + below;
  return {static_cast<double>(games - placed), doubleheaders, timeOfDay, spacing,
          weekday, static_cast<double>(scarcity), nonpreferred,
          static_cast<double>(bookedOver), crowded, fieldRank};
}

int searchBudget(int games) { return std::min(20'000, 400 * games); }

namespace {

// A list that adds, removes and picks at random in constant time.
class Pool {
 public:
  void add(int item) {
    at_[item] = items.size();
    items.push_back(item);
  }
  void remove(int item) {
    const auto found = at_.find(item);
    if (found == at_.end()) return;
    const size_t at = found->second;
    const int last = items.back();
    items.pop_back();
    if (last != item) {
      items[at] = last;
      at_[last] = at;
    }
    at_.erase(item);
  }
  int pick(const Random& random) const {
    return items[static_cast<size_t>(randomIndex(random, static_cast<int>(items.size())))];
  }
  std::vector<int> items;

 private:
  std::unordered_map<int, size_t> at_;
};

class Search {
 public:
  struct Game {
    const Matchup* matchup;
    // Whose slots it takes: its ledger and its pool are this division's.
    const DivisionContext* division;
    // Its teams' own divisions, whose ledgers tally them.
    int home;
    int away;
    const Slot* slot = nullptr;
  };

  Search(const RunContext& context, const std::vector<Matchup>& matchups,
         const Order& order)
      : context(context), order(order), occupancy(context) {
    // Each division's games and its teams' planned games, by its index.
    std::vector<int> counts(context.divisions.size(), 0);
    std::vector<std::unordered_map<int, int>> planned(context.divisions.size());
    auto plan = [&](int index, int team, const GamePoint& point) {
      const DivisionContext& division = context.divisions[index];
      if (point.day >= division.firstDay && point.day <= division.lastDay)
        planned[index][team]++;
    };
    for (const DivisionContext& division : context.divisions)
      for (const FixedPoint& fixed : division.fixed) {
        const FixedGame& game = context.input->fixed[fixed.game];
        plan(division.index, game.home, fixed.point);
        plan(division.index, game.away, fixed.point);
      }
    for (const auto& [fixed, crossing] : context.crossovers) {
      const FixedGame& game = context.input->fixed[fixed.game];
      plan(crossing.home, game.home, fixed.point);
      plan(crossing.away, game.away, fixed.point);
    }
    for (size_t i = 0; i < matchups.size(); ++i) {
      const Matchup& matchup = matchups[i];
      const DivisionContext* division = context.divisionOf(matchup.divisionId);
      if (division == nullptr)
        throw Failure("broken", "No division " + matchup.divisionId + " in the run");
      const bool crossover = static_cast<bool>(matchup.crossing);
      games.push_back({&matchup, division, crossover ? matchup.crossing.home : division->index,
                       crossover ? matchup.crossing.away : division->index});
      counts[division->index]++;
      planned[games.back().home][matchup.home]++;
      planned[games.back().away][matchup.away]++;
      unplaced.add(static_cast<int>(i));
    }
    for (const DivisionContext& division : context.divisions)
      ledgers.emplace_back(context, division, counts[division.index], planned[division.index]);
    pools.resize(context.divisions.size());
  }

  // The score of the divisions a change to these games touches.
  Score scoreOf(std::initializer_list<int> changed) {
    std::vector<int> touched;
    for (const int i : changed)
      for (const int index : {games[i].division->index, games[i].home, games[i].away})
        if (std::find(touched.begin(), touched.end(), index) == touched.end())
          touched.push_back(index);
    Score out{};
    for (const int index : touched) {
      const Score score = ledgers[index].score();
      for (int t = 0; t < kTerms; ++t) out[t] += score[t];
    }
    return out;
  }

  void put(int i, const Slot* slot) {
    Game& game = games[i];
    occupancy.place(i, *game.division, game.matchup->home, game.matchup->away, *slot);
    const bool crossover = static_cast<bool>(game.matchup->crossing);
    ledgers[game.division->index].take(*slot);
    ledgers[game.home].play(game.matchup->home, slot->point, crossover);
    ledgers[game.away].play(game.matchup->away, slot->point, crossover);
    game.slot = slot;
    unplaced.remove(i);
    pools[game.division->index].add(i);
    anyPlaced.add(i);
  }

  const Slot* take(int i) {
    Game& game = games[i];
    const Slot* slot = game.slot;
    occupancy.unplace(i, *game.division, game.matchup->home, game.matchup->away, *slot);
    const bool crossover = static_cast<bool>(game.matchup->crossing);
    ledgers[game.division->index].leave(*slot);
    ledgers[game.home].unplay(game.matchup->home, slot->point, crossover);
    ledgers[game.away].unplay(game.matchup->away, slot->point, crossover);
    game.slot = nullptr;
    pools[game.division->index].remove(i);
    anyPlaced.remove(i);
    unplaced.add(i);
    return slot;
  }

  bool fits(int i, const Slot& slot) const {
    const Game& game = games[i];
    return context.mayTake(*game.division, *game.matchup, slot.index) &&
           occupancy.fits(*game.division, game.matchup->home, game.matchup->away, slot);
  }

  // The earliest slot of the group the game fits, on the grid when it can be,
  // and on soft time only when the group has no free time for it.
  const Slot* earliestIn(int i, const SlotGroup& group) const {
    const DivisionContext& division = *games[i].division;
    for (const uint8_t soft : {0, 1}) {
      if (soft == 1 && !division.hasSoft) break;
      for (const bool onGrid : {true, false})
        for (const int index : group.slots) {
          const Slot& slot = division.slots[index];
          if (slot.onGrid == onGrid && division.fieldSoft[index] == soft && fits(i, slot))
            return &slot;
        }
    }
    return nullptr;
  }

  void tryPlacing(const Random& random) {
    const int i = unplaced.pick(random);
    const auto& groups = games[i].division->groups;
    if (groups.empty()) return;
    const Slot* slot =
        earliestIn(i, groups[randomIndex(random, static_cast<int>(groups.size()))]);
    if (slot != nullptr) put(i, slot);
  }

  void tryMoving(const Random& random, int i) {
    const Score before = scoreOf({i});
    const Slot* from = take(i);
    const auto& groups = games[i].division->groups;
    const Slot* slot =
        earliestIn(i, groups[randomIndex(random, static_cast<int>(groups.size()))]);
    if (slot != nullptr && slot != from) {
      put(i, slot);
      if (compareScores(scoreOf({i}), before, order) <= 0) return;
      take(i);
    }
    put(i, from);
  }

  void trySwapping(const Random& random, int i) {
    const int j = pools[games[i].division->index].pick(random);
    if (j == i) return;
    const Score before = scoreOf({i, j});
    const Slot* mine = take(i);
    const Slot* theirs = take(j);
    if (fits(i, *theirs)) {
      put(i, theirs);
      if (fits(j, *mine)) {
        put(j, mine);
        if (compareScores(scoreOf({i, j}), before, order) <= 0) return;
        take(j);
      }
      take(i);
    }
    put(i, mine);
    put(j, theirs);
  }

  Score total() {
    Score total{};
    for (DivisionLedger& ledger : ledgers) {
      const Score score = ledger.score();
      for (int t = 0; t < kTerms; ++t) total[t] += score[t];
    }
    return total;
  }

  const RunContext& context;
  const Order& order;
  Occupancy occupancy;
  std::vector<Game> games;
  std::vector<DivisionLedger> ledgers;
  std::vector<Pool> pools;
  Pool unplaced;
  Pool anyPlaced;
};

Placement polish(Search& search, const std::vector<Matchup>& matchups,
                 const Random& random, int budget) {
  for (int step = 0; step < budget; ++step) {
    const double roll = random();
    if (!search.unplaced.items.empty() && roll < 0.2) {
      search.tryPlacing(random);
      continue;
    }
    if (search.anyPlaced.items.empty()) break;
    const int i = search.anyPlaced.pick(random);
    if (roll < 0.7)
      search.tryMoving(random, i);
    else
      search.trySwapping(random, i);
  }
  Placement placement;
  placement.matchups = matchups;
  for (const Search::Game& game : search.games) placement.slots.push_back(game.slot);
  placement.score = search.total();
  for (DivisionLedger& ledger : search.ledgers) placement.ledgers.push_back(ledger);
  return placement;
}

}  // namespace

std::optional<Placement> placeFrom(const RunContext& context,
                                   const std::vector<Matchup>& matchups,
                                   const std::vector<const Slot*>& slots,
                                   uint32_t seed, const Order& order) {
  Search search(context, matchups, order);
  for (size_t i = 0; i < slots.size(); ++i) {
    if (slots[i] == nullptr) continue;
    if (!search.fits(static_cast<int>(i), *slots[i])) return std::nullopt;
    search.put(static_cast<int>(i), slots[i]);
  }
  return polish(search, matchups, mulberry32(seed),
                searchBudget(static_cast<int>(matchups.size())));
}

}  // namespace teamstation::scheduler
