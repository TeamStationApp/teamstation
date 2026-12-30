// The exact settlement (exact.ts), with required matchups in the model,
// solved by HiGHS's C++ API on this thread.
//
// The model's columns are games: a pair of a division's teams in one of the
// division's candidate slots, or a crossover of a division group, a home team
// and a visitor of another of its divisions in one of the home division's
// on-grid slots. Its rows are the hard rules of `Occupancy`: a field holds one
// game at a time with the later game's buffer kept, a team plays one game at
// a time, at most once a day when its division never plays doubleheaders,
// within its weekday and weekend maximums, whatever divisions its games are
// of, a pair meets at most as often as `regularPairs` allows, and teams
// sharing a manager never overlap.
//
// - A group has no target its teams share, as its divisions may differ in
//   size, dates and field time: as many of its crossovers are placed as fit,
//   weighing together what a division's target does, with each team's missing
//   ones, its home and away games and the divisions it meets as even as that
//   allows (`crossoverRows`).
// - A run with groups may have several times a league's columns, and HiGHS
//   spends minutes on the first bound alone. So the crossovers are paired
//   first, slots aside, and those pairs placed in a sample of the slots
//   (`runSampled`): a schedule there that gives every team everything is the
//   full model's best, which is then not solved; any other is its start.
// - A build has one integer target per division, `g`, for its games, with
//   today's parity rule, and `Σ g` is maximised. A fixed exhibition game
//   holds its field, teams and head coaches and counts toward no target.
// - A recalculation gives each required matchup columns with `Σ ≤ 1`, no
//   target, parity or pair cap, and maximises the number placed. Matchups
//   alike (the same home, away and type) share their columns, at most as
//   many as there are of them, so the solve has no symmetric copies to
//   search; each chosen game then goes to the next of them in order.
// - A slot over another league's soft booking has its columns like any other,
//   at the same value. Only a placement with games there is solved once
//   more, its counts held, for the fewest of them (`offSoftTime`), in its
//   share of the build's one time limit and never past the deadline.
// - A field priority is a division's number on a field. A build places as many
//   games as it would with equal numbers, then gives each field to the
//   division with the highest number on it: a solve for each number, highest
//   first, its counts held (`byPriority`). Numbers are compared, never summed.
#include <algorithm>
#include <chrono>
#include <cmath>
#include <limits>
#include <numeric>
#include <set>
#include <tuple>

#include "Engine.h"
#include "Highs.h"

namespace teamstation::scheduler {

namespace {

constexpr double kInfinity = std::numeric_limits<double>::infinity();

enum class Relaxed { None, Managers, WeekParts, Doubleheaders, Fields };
enum class Mode { Targets, MostAtFloor, Required };
enum class ColumnKind { Regular, Required, Crossover };

// What evens a group's crossovers out, in shares of the value of one game, so
// no game is given up for it: a team's second missing crossover and each after
// it (or, of an odd total, one missing from a team other than `oddTeam`), a
// home or away game beyond one more than the other, and a game beyond a
// division's share of a team's opponents.
constexpr double kOddShare = 0.001;
constexpr double kUnevenShare = 0.01;
constexpr double kHostingShare = 0.01;
constexpr double kOpponentShare = 0.0025;

struct Spec {
  const DivisionContext* division = nullptr;
  // The division's participants playing in this run, in division order; for a
  // recalculation, the teams of its required matchups.
  std::vector<int> active;
  std::unordered_map<int, int> fixedRegular;
  std::map<std::pair<int, int>, int> met;
  bool oddAsked = false;
  int floor = 0;
  int starting = 0;
  // Indexes into the context's required matchups.
  std::vector<int> required;
  // The same, matchups alike together, in the order each first appears.
  std::vector<std::vector<int>> classes;
  std::vector<int> candidates;

  int fixedRegularOf(int team) const {
    const auto found = fixedRegular.find(team);
    return found == fixedRegular.end() ? 0 : found->second;
  }
};

// A division group's crossovers, beside the division specs.
struct GroupSpec {
  struct Team {
    int team = 0;
    int division = 0;
    int asked = 0;  // its division's crossovers for each team
    int need = 0;   // new crossovers
    int lean = 0;   // its fixed ones at home, less those away
  };
  int group = 0;
  // The team that plays one fewer when the needs add up to an odd total: the
  // last of the division with the most teams, of those that ask for
  // crossovers, as groups.ts `groupShortfall` names it. -1 for an even total.
  int oddTeam = -1;
  // The group's teams playing in this run, in the run's order.
  std::vector<Team> active;
  // Its fixed crossovers by pair, and by team and opponents' division.
  std::map<std::pair<int, int>, int> met;
  std::map<std::pair<int, int>, int> metDivision;
  // Each home division, with its on-grid slots a field is free for.
  std::vector<std::pair<int, std::vector<int>>> candidates;
  // A sample's: the only home teams and visitors that meet.
  std::optional<std::set<std::pair<int, int>>> pairs;
};

struct Bound {
  int lower = 0;
  int upper = 0;
  int capAt = 0;
};

struct Column {
  int spec;      // a crossover's is its group spec
  int division;  // the division its slot is of
  int slot;
  int home;
  int away;
  ColumnKind kind;
  int item;
};

// The most games an objective bound allows a model: what the time limit
// and the progress report as "at most".
struct GameBound {
  // The objective counts each game once (a recalculation, the floors).
  bool perColumn = false;
  // Otherwise it is Σ g.
  struct Division {
    int needing = 0;     // teams that take new games
    int fixedTotal = 0;  // their fixed games
    int lower = 0;
    int upper = 0;
  };
  std::vector<Division> divisions;
  // A group's crossovers: a target unit of n needing teams is n/2 games.
  struct Group {
    int needing = 0;
    int most = 0;  // games
  };
  std::vector<Group> groups;
  // The most the objective gives up to even the crossovers out.
  double evening = 0;
  // A recalculation's matchups: the most it can place.
  int requiredMost = -1;
  // The games of a schedule whose counts are held: all there are, whatever
  // the objective.
  int held = -1;

  int operator()(double objective) const {
    if (held >= 0) return held;
    // No bound yet (HiGHS has not solved the root): only the model's own.
    const bool unbounded = !(objective < kInfinity);
    const double bound = objective + evening;
    if (perColumn && !unbounded) return std::max(0, static_cast<int>(std::floor(bound + 1e-6)));
    if (requiredMost >= 0) return requiredMost;
    if (!groups.empty()) return withGroups(unbounded ? kInfinity : bound);
    // At most this many target units in all, given out where they place
    // the most games: a division of n needing teams places n/2 games a unit.
    int units = unbounded ? std::numeric_limits<int>::max() / 2
                          : static_cast<int>(std::floor(bound + 1e-6));
    std::vector<int> at;
    for (const Division& division : divisions) {
      at.push_back(division.lower);
      units -= division.lower;
    }
    std::vector<size_t> order(divisions.size());
    for (size_t i = 0; i < order.size(); ++i) order[i] = i;
    std::stable_sort(order.begin(), order.end(), [&](size_t a, size_t b) {
      return divisions[a].needing > divisions[b].needing;
    });
    for (const size_t i : order) {
      const int more = std::max(0, std::min(units, divisions[i].upper - at[i]));
      at[i] += more;
      units -= more;
    }
    int games = 0;
    for (size_t i = 0; i < divisions.size(); ++i)
      games += std::max(0, (divisions[i].needing * at[i] - divisions[i].fixedTotal) / 2);
    return games;
  }

 private:
  // The same with groups, whose units come in parts.
  int withGroups(double units) const {
    double games = 0;
    // The units each division and group may still take, by its games a unit.
    std::vector<std::pair<double, double>> open;
    for (const Division& division : divisions) {
      units -= division.lower;
      games += (division.needing * division.lower - division.fixedTotal) / 2.0;
      open.emplace_back(division.needing / 2.0, division.upper - division.lower);
    }
    for (const Group& group : groups)
      if (group.needing > 0)
        open.emplace_back(group.needing / 2.0, 2.0 * group.most / group.needing);
    std::stable_sort(open.begin(), open.end(),
                     [](const auto& a, const auto& b) { return a.first > b.first; });
    for (const auto& [each, most] : open) {
      const double more = std::max(0.0, std::min(units, most));
      games += each * more;
      units -= more;
    }
    return std::max(0, static_cast<int>(std::floor(games + 1e-6)));
  }
};

struct Built {
  std::vector<Column> games;
  std::vector<int> targetCol;  // per spec; -1 in a recalculation
  // Per group spec: its crossovers in all; -1 when no team needs one.
  std::vector<int> crossoverCol;
  // What evens the crossovers out: less of each is better.
  std::vector<int> eveningCols;
  Model model;
  GameBound bound;
  // Beside its solve's limit event (`Session::pause`).
  bool prioritiesWait = false;
};

std::pair<int, int> pairKey(int a, int b) {
  return a < b ? std::make_pair(a, b) : std::make_pair(b, a);
}

template <typename T>
bool contains(const std::vector<T>& values, const T& value) {
  return std::find(values.begin(), values.end(), value) != values.end();
}

// A map in insertion order, from a small key to the columns under it.
template <typename Key>
class Lists {
 public:
  std::vector<int>& at(const Key& key) {
    const auto found = index_.find(key);
    if (found != index_.end()) return entries_[found->second].second;
    index_.emplace(key, entries_.size());
    entries_.emplace_back(key, std::vector<int>{});
    return entries_.back().second;
  }
  const std::vector<int>* find(const Key& key) const {
    const auto found = index_.find(key);
    return found == index_.end() ? nullptr : &entries_[found->second].second;
  }
  const std::vector<std::pair<Key, std::vector<int>>>& entries() const {
    return entries_;
  }

 private:
  std::vector<std::pair<Key, std::vector<int>>> entries_;
  std::map<Key, size_t> index_;
};

int pairCap(const Spec& spec, int target) {
  int needing = 0;
  for (const int team : spec.active)
    if (spec.fixedRegularOf(team) < target) ++needing;
  return std::max(
      1, static_cast<int>(std::ceil(static_cast<double>(target) / std::max(1, needing - 1))));
}

// Rows as they are built, laid out row by row.
class RowBuilder {
 public:
  void add(std::vector<std::pair<int, double>> entries, double lower, double upper) {
    if (entries.empty()) return;
    std::stable_sort(entries.begin(), entries.end(),
                     [](const auto& a, const auto& b) { return a.first < b.first; });
    // One entry a column, the last given winning, as a Map's set does.
    std::vector<std::pair<int, double>> unique;
    for (const auto& entry : entries) {
      if (!unique.empty() && unique.back().first == entry.first)
        unique.back().second = entry.second;
      else
        unique.push_back(entry);
    }
    for (const auto& [col, value] : unique) {
      index.push_back(col);
      value_.push_back(value);
    }
    start.push_back(static_cast<int>(index.size()));
    lowers.push_back(lower);
    uppers.push_back(upper);
  }
  void ones(const std::vector<int>& cols, double lower, double upper) {
    std::vector<std::pair<int, double>> entries;
    entries.reserve(cols.size());
    for (const int col : cols) entries.emplace_back(col, 1.0);
    add(std::move(entries), lower, upper);
  }
  size_t rows() const { return lowers.size(); }

  std::vector<int> start{0};
  std::vector<int> index;
  std::vector<double> value_;
  std::vector<double> lowers;
  std::vector<double> uppers;
};

struct Item {
  Instant start;
  Instant end;
  const std::vector<int>* cols;
};

// At most one of the items' columns at any instant: one row per start, over
// every column of the items open then.
void oneAtATime(RowBuilder& rows, std::vector<Item> items) {
  std::stable_sort(items.begin(), items.end(),
                   [](const Item& a, const Item& b) { return a.start < b.start; });
  std::vector<Instant> starts;
  for (const Item& item : items)
    if (starts.empty() || starts.back() != item.start) starts.push_back(item.start);
  std::vector<const Item*> open;
  size_t next = 0;
  for (const Instant at : starts) {
    std::vector<const Item*> still;
    for (const Item* item : open)
      if (item->end > at) still.push_back(item);
    open = std::move(still);
    while (next < items.size() && items[next].start <= at) open.push_back(&items[next++]);
    std::vector<int> cols;
    for (const Item* item : open) cols.insert(cols.end(), item->cols->begin(), item->cols->end());
    std::sort(cols.begin(), cols.end());
    cols.erase(std::unique(cols.begin(), cols.end()), cols.end());
    if (cols.size() > 1) rows.ones(cols, -kInfinity, 1);
  }
}

std::vector<int> managersOf(const Input& input, const std::vector<int>& teams) {
  std::vector<int> out;
  for (const int team : teams) {
    const int manager = input.managerOf(team);
    if (manager >= 0 && !contains(out, manager)) out.push_back(manager);
  }
  return out;
}

// Each division's candidate slots: its on-grid slots, the slot starting where
// another division's on-grid slot ends (plus this division's buffer) on a field
// both select, and, for a division sharing a manager with another, the slot
// starting where that division's on-grid slot ends. A recalculation also takes
// the slots that pack against what already holds a field or its teams. Only
// slots the field is free for before any placement.
void addCandidates(const RunContext& context, std::vector<Spec>& specs, Mode mode) {
  const Input& input = *context.input;
  std::vector<std::map<std::pair<int, Instant>, int>> byStart(specs.size());
  std::vector<std::set<int>> fieldsOf(specs.size());
  std::vector<std::vector<const Slot*>> grid(specs.size());
  for (size_t s = 0; s < specs.size(); ++s) {
    const DivisionContext& division = *specs[s].division;
    for (size_t i = 0; i < division.slots.size(); ++i) {
      const Slot& slot = division.slots[i];
      fieldsOf[s].insert(slot.field);
      if (division.fieldFree[i] != 1) continue;
      byStart[s][{slot.field, slot.start}] = static_cast<int>(i);
      if (slot.onGrid) grid[s].push_back(&slot);
    }
  }
  for (size_t s = 0; s < specs.size(); ++s) {
    Spec& spec = specs[s];
    const DivisionContext& division = *spec.division;
    std::set<int> chosen;
    for (const Slot* slot : grid[s]) chosen.insert(slot->index);
    const std::vector<int> mine = managersOf(input, spec.active);
    for (size_t o = 0; o < specs.size(); ++o) {
      if (o == s) continue;
      bool sharesManager = false;
      for (const int manager : managersOf(input, specs[o].active))
        if (contains(mine, manager)) sharesManager = true;
      for (const Slot* slot : grid[o]) {
        if (fieldsOf[s].count(slot->field) > 0) {
          // Games of another size also need the field's switch time.
          const Field* field = context.fieldById(slot->field);
          const Instant switchMs = slot->size == division.settings().fieldSize || field == nullptr
                                       ? 0
                                       : field->switchMinutes * kMinute;
          const auto at = byStart[s].find({slot->field, slot->end + division.bufferMs + switchMs});
          if (at != byStart[s].end()) chosen.insert(at->second);
        }
        if (sharesManager)
          for (const int field : fieldsOf[s]) {
            const auto at = byStart[s].find({field, slot->end});
            if (at != byStart[s].end()) chosen.insert(at->second);
          }
      }
    }
    if (mode == Mode::Required) {
      // Starts packed against the holds: from where one ends, and ending
      // where one starts, a stride at a time while the field is free.
      const Instant gameMs = division.settings().gameMinutes * kMinute;
      const Instant stride = gameMs + division.bufferMs;
      auto chain = [&](int field, Instant from, Instant step) {
        for (int k = 0; k < 64; ++k) {
          const auto at = byStart[s].find({field, from + step * k});
          if (at == byStart[s].end()) return;
          chosen.insert(at->second);
        }
      };
      auto around = [&](int field, Instant start, Instant end, int size, Instant after) {
        const Field* found = context.fieldById(field);
        const Instant switchMs =
            size < 0 || size == division.settings().fieldSize || found == nullptr
                ? 0
                : found->switchMinutes * kMinute;
        chain(field, end + division.bufferMs + switchMs, stride);
        chain(field, start - after - switchMs - gameMs, -stride);
      };
      for (const Booking& booking : input.bookings)
        if (!booking.managerOnly && fieldsOf[s].count(booking.field) > 0)
          around(booking.field, booking.start, booking.end, booking.size, division.bufferMs);
      for (const FixedGame& game : input.fixed) {
        if (fieldsOf[s].count(game.field) == 0) continue;
        const DivisionContext* other = context.divisionOf(game.divisionId);
        around(game.field, game.start, game.end, game.size,
               other != nullptr ? other->bufferMs : division.bufferMs);
      }
      // A team's own holds: the starts at their ends, and ending at their starts.
      auto teamHold = [&](Instant start, Instant end) {
        for (const int field : fieldsOf[s]) {
          chain(field, end, stride);
          chain(field, start - gameMs, -stride);
        }
      };
      for (const Booking& booking : input.bookings)
        for (const int team : booking.teams)
          if (contains(spec.active, team)) {
            teamHold(booking.start, booking.end);
            break;
          }
      for (const FixedGame& game : input.fixed)
        if (contains(spec.active, game.home) || contains(spec.active, game.away))
          teamHold(game.start, game.end);
    }
    spec.candidates.assign(chosen.begin(), chosen.end());
  }
}

struct BuildArgs {
  const std::vector<Bound>* bounds = nullptr;
  Mode mode = Mode::Targets;
  Relaxed relaxed = Relaxed::None;
  // A recalculation's cause solve: at least this many placed per spec.
  const std::vector<int>* atLeast = nullptr;
  // The run's division groups, but in a recalculation, whose crossovers are
  // required matchups.
  const std::vector<GroupSpec>* groups = nullptr;
  // A cause solve: at least this many crossovers per group, and no more
  // sought.
  const std::vector<int>* crossovers = nullptr;
};

// How many games each two divisions of a group play each other, the same both
// ways, for each division to play all it needs, `need` in the group's order.
// A division that needs as many as all the others together, or more, gets
// every game of theirs. Otherwise the games between two are the product of
// their weights, each w with w × (S − w) = need and S the sum of the weights:
// the smaller such w, or for the division that needs most the larger one where
// the smaller ones cannot add up to S.
std::vector<std::vector<double>> gamesBetween(const std::vector<int>& need) {
  const size_t count = need.size();
  std::vector<std::vector<double>> out(count, std::vector<double>(count, 0.0));
  if (count < 2) return out;
  const auto most =
      static_cast<size_t>(std::max_element(need.begin(), need.end()) - need.begin());
  const int others = std::accumulate(need.begin(), need.end(), 0) - need[most];
  if (need[most] >= others) {
    for (size_t b = 0; b < count; ++b)
      if (b != most) out[most][b] = out[b][most] = need[b];
    return out;
  }
  auto weights = [&](double sum, bool larger) {
    std::vector<double> w(count);
    for (size_t i = 0; i < count; ++i) {
      const double root = std::sqrt(std::max(0.0, sum * sum - 4.0 * need[i]));
      w[i] = larger && i == most ? (sum + root) / 2 : 2.0 * need[i] / (sum + root);
    }
    return w;
  };
  // How far the weights for a sum are over it. With the smaller weights that
  // falls as the sum grows, and with the larger one it rises.
  auto over = [&](double sum, bool larger) {
    const std::vector<double> w = weights(sum, larger);
    return std::accumulate(w.begin(), w.end(), 0.0) - sum;
  };
  double low = 2 * std::sqrt(static_cast<double>(need[most]));
  const bool larger = over(low, false) < 0;
  auto past = [&](double sum) { return larger ? over(sum, true) > 0 : over(sum, false) < 0; };
  double high = low;
  constexpr int kHalvings = 200;
  for (int i = 0; i < kHalvings && !past(high); ++i) high *= 2;
  for (int i = 0; i < kHalvings; ++i) {
    const double middle = (low + high) / 2;
    (past(middle) ? high : low) = middle;
  }
  const std::vector<double> w = weights((low + high) / 2, larger);
  for (size_t a = 0; a < count; ++a)
    for (size_t b = 0; b < count; ++b)
      if (a != b) out[a][b] = w[a] * w[b];
  return out;
}

// Appends a column after the games, of a cost: its index.
using AddColumn = std::function<int(double lower, double upper, bool integer, double cost)>;

// A group's rows. The columns they add depend on its teams alone, not on
// their slots, so a sample's solution is one of the full model. The objective
// is `value` for each crossover, less a share of it for each excess below.
//
// - Each team plays what it needs, less its missing ones, a column apiece: the
//   first missing one is free, and each after it costs more, so shortfalls
//   spread. The total played is even, two teams a game, a row the needs imply
//   but HiGHS proves an odd total by.
// - Its home and away games are at most one apart, fixed ones counted; what is
//   more has a column.
// - A pair meets at most as often as each would to meet every opponent in
//   proportion to what the opponent asks for, its fixed games counted, or as
//   the group needs for its games to fit (`gamesBetween`). A pair that has met
//   already pays for each game past the first of these.
// - A team meets each of the other divisions at most in proportion to what
//   their teams ask for, or as the group needs to fit, or pays for the excess.
void crossoverRows(const GroupSpec& spec, const std::vector<int>& cols, double value,
                   int atLeast, const AddColumn& column, Built& built, RowBuilder& rows) {
  const size_t teams = spec.active.size();
  std::unordered_map<int, size_t> at;
  // Of each division with a team that needs crossovers.
  struct Asks {
    int teams = 0;  // that need some
    int asked = 0;  // for each team
    int need = 0;   // of all its teams
    size_t index = 0;
  };
  std::map<int, Asks> needing;
  int total = 0;
  int needingTeams = 0;
  for (size_t t = 0; t < teams; ++t) {
    const GroupSpec::Team& team = spec.active[t];
    at[team.team] = t;
    if (team.need == 0) continue;
    Asks& asks = needing[team.division];
    asks.teams++;
    asks.asked = team.asked;
    asks.need += team.need;
    ++needingTeams;
    total += team.need;
  }
  built.bound.groups.push_back({needingTeams, total / 2});
  // Each team's columns, at home and away, and those of each pair and of each
  // team and opponents' division.
  std::vector<std::vector<int>> hosted(teams);
  std::vector<std::vector<int>> visited(teams);
  Lists<std::pair<int, int>> pairs;
  std::map<std::pair<int, int>, std::vector<int>> against;
  for (const int col : cols) {
    const Column& game = built.games[col];
    const size_t home = at.at(game.home);
    const size_t away = at.at(game.away);
    hosted[home].push_back(col);
    visited[away].push_back(col);
    pairs.at(std::minmax(static_cast<int>(home), static_cast<int>(away))).push_back(col);
    against[{static_cast<int>(home), spec.active[away].division}].push_back(col);
    against[{static_cast<int>(away), spec.active[home].division}].push_back(col);
  }
  auto evening = [&](double most, double share) {
    const int col = column(0, most, false, -share * value);
    built.bound.evening += most * share * value;
    built.eveningCols.push_back(col);
    return col;
  };
  std::vector<std::pair<int, double>> played;
  for (size_t t = 0; t < teams; ++t) {
    const GroupSpec::Team& team = spec.active[t];
    std::vector<std::pair<int, double>> own;
    for (const int col : hosted[t]) own.emplace_back(col, 1.0);
    for (const int col : visited[t]) own.emplace_back(col, 1.0);
    if (team.need == 0) {
      rows.add(std::move(own), 0, 0);
      continue;
    }
    {
      std::vector<std::pair<int, double>> split;
      for (const int col : hosted[t]) split.emplace_back(col, 1.0);
      for (const int col : visited[t]) split.emplace_back(col, -1.0);
      const double most = team.need + std::abs(team.lean);
      split.emplace_back(evening(most, kHostingShare), -1.0);
      split.emplace_back(evening(most, kHostingShare), 1.0);
      rows.add(std::move(split), -1 - team.lean, 1 - team.lean);
    }
    for (int k = 0; k < team.need; ++k) {
      const bool other = spec.oddTeam >= 0 && team.team != spec.oddTeam;
      const int missing = evening(1, k * kUnevenShare + (k == 0 && other ? kOddShare : 0));
      own.emplace_back(missing, 1.0);
      played.emplace_back(missing, 1.0);
    }
    rows.add(std::move(own), team.need, team.need);
  }
  if (total == 0) {
    built.crossoverCol.push_back(-1);
    return;
  }
  const int games = column(atLeast, total / 2, true, value);
  built.crossoverCol.push_back(games);
  played.emplace_back(games, 2.0);
  rows.add(std::move(played), total, total);

  std::vector<int> needs;
  int asked = 0;
  for (auto& [division, asks] : needing) {
    asks.index = needs.size();
    needs.push_back(asks.need);
    asked += asks.teams * asks.asked;
  }
  const std::vector<std::vector<double>> between = gamesBetween(needs);
  // A team's games against `teamsThere` of a division, in proportion to what
  // the divisions it can meet ask for.
  auto shareOf = [&](const Asks& own, const Asks& there, int teamsThere) {
    const int whole = std::max(1, asked - own.teams * own.asked);
    return (own.asked * teamsThere * there.asked + whole - 1) / whole;
  };
  auto roundedUp = [](double games) { return static_cast<int>(std::ceil(games - 1e-6)); };
  auto held = [](const std::map<std::pair<int, int>, int>& met, std::pair<int, int> key) {
    const auto found = met.find(key);
    return found == met.end() ? 0 : found->second;
  };
  struct PairCap {
    int even = 0;  // in proportion, its fixed games taken off
    int most = 0;  // what the group needs to fit, when that is more
  };
  auto capOf = [&](const GroupSpec::Team& a, const GroupSpec::Team& b) -> PairCap {
    if (a.need == 0 || b.need == 0) return {};
    const Asks& own = needing.at(a.division);
    const Asks& there = needing.at(b.division);
    const int even = std::max(0, std::min(shareOf(own, there, 1), shareOf(there, own, 1)) -
                                     held(spec.met, pairKey(a.team, b.team)));
    const double games = between[own.index][there.index];
    return {even, std::max(even, roundedUp(a.need * games / own.need * b.need / there.need))};
  };
  // For each pair that has met, whether it has a slot or not, what it plays
  // past its even share.
  std::map<std::pair<int, int>, int> again;
  for (const auto& [met, times] : spec.met) {
    (void)times;
    const auto a = at.find(met.first);
    const auto b = at.find(met.second);
    if (a == at.end() || b == at.end()) continue;
    const PairCap cap = capOf(spec.active[a->second], spec.active[b->second]);
    if (cap.most > cap.even)
      again[std::minmax(static_cast<int>(a->second), static_cast<int>(b->second))] =
          evening(cap.most - cap.even, kOpponentShare);
  }
  for (const auto& [pair, meetings] : pairs.entries()) {
    const PairCap cap = capOf(spec.active[static_cast<size_t>(pair.first)],
                              spec.active[static_cast<size_t>(pair.second)]);
    const auto past = again.find(pair);
    if (past == again.end()) {
      rows.ones(meetings, -kInfinity, cap.most);
      continue;
    }
    std::vector<std::pair<int, double>> entries;
    for (const int col : meetings) entries.emplace_back(col, 1.0);
    entries.emplace_back(past->second, -1.0);
    rows.add(std::move(entries), -kInfinity, cap.even);
  }
  if (needing.size() < 3) return;  // one other division: all of them are its
  for (size_t t = 0; t < teams; ++t) {
    if (spec.active[t].need == 0) continue;
    const Asks& own = needing.at(spec.active[t].division);
    for (const auto& [division, there] : needing) {
      if (division == spec.active[t].division) continue;
      const int cap = std::max(shareOf(own, there, there.teams) -
                                   held(spec.metDivision, {spec.active[t].team, division}),
                               roundedUp(spec.active[t].need *
                                         between[own.index][there.index] / own.need));
      std::vector<std::pair<int, double>> entries;
      for (const int col : against[{static_cast<int>(t), division}]) entries.emplace_back(col, 1.0);
      entries.emplace_back(evening(spec.active[t].need, kOpponentShare), -1.0);
      rows.add(std::move(entries), -kInfinity, std::max(0, cap));
    }
  }
}

// The model, or nullopt when it has more columns than `maxColumns` (the
// count is then in `columns`).
std::optional<Built> buildModel(const RunContext& context, const std::vector<Spec>& specs,
                                const BuildArgs& args, int64_t maxColumns, int64_t& columns) {
  const Input& input = *context.input;
  Built built;
  static const std::vector<GroupSpec> kNoGroups;
  const std::vector<GroupSpec>& groups = args.groups == nullptr ? kNoGroups : *args.groups;
  // Columns by the slot's division and team, then slot: every column; and by
  // spec and team, the regular ones, for the need rows.
  std::vector<Lists<int>> teamSlots(context.divisions.size() * input.teams.size());
  std::vector<std::vector<int>> regularOf(specs.size() * input.teams.size());
  auto slotKey = [&](size_t s, int team) { return s * input.teams.size() + team; };
  std::vector<Lists<int>> slotCols(context.divisions.size());
  std::vector<std::vector<int>> crossoverCols(groups.size());
  std::vector<Lists<std::pair<int, int>>> pairCols(specs.size());
  std::vector<std::vector<std::vector<int>>> classCols(specs.size());
  auto eligible = [&](const std::vector<uint8_t>* free, int i) {
    if (free == nullptr) return false;
    const uint8_t value = (*free)[i];
    return value == kFree || (args.relaxed == Relaxed::Managers && value == kManagerBusy);
  };
  auto addColumn = [&](const Column& game) {
    const int col = static_cast<int>(built.games.size());
    built.games.push_back(game);
    for (const int team : {game.home, game.away})
      teamSlots[slotKey(static_cast<size_t>(game.division), team)].at(game.slot).push_back(col);
    slotCols[game.division].at(game.slot).push_back(col);
    return col;
  };
  // Every game column, in column order, handed to `each`: once to count
  // them, so that a model over the limit allocates none, then to add them.
  auto forEachColumn = [&](auto&& each) {
    for (size_t s = 0; s < specs.size(); ++s) {
      const Spec& spec = specs[s];
      const DivisionContext& division = *spec.division;
      if (args.mode == Mode::Required) {
        for (const int i : spec.candidates)
          for (size_t c = 0; c < spec.classes.size(); ++c) {
            const Matchup& matchup = context.required[spec.classes[c].front()];
            if (!context.mayTake(division, matchup, i) ||
                !eligible(division.freeOf(matchup.home), i) ||
                !eligible(division.freeOf(matchup.away), i))
              continue;
            each(Column{static_cast<int>(s), division.index, i, matchup.home, matchup.away,
                        ColumnKind::Required, static_cast<int>(c)});
          }
        continue;
      }
      for (const int i : spec.candidates)
        for (size_t a = 0; a < spec.active.size(); ++a)
          for (size_t b = a + 1; b < spec.active.size(); ++b) {
            const int home = spec.active[a];
            const int away = spec.active[b];
            if (!eligible(division.freeOf(home), i) || !eligible(division.freeOf(away), i))
              continue;
            each(Column{static_cast<int>(s), division.index, i, home, away, ColumnKind::Regular,
                        -1});
          }
    }
    for (size_t s = 0; s < groups.size(); ++s) {
      const GroupSpec& spec = groups[s];
      for (const auto& [host, slots] : spec.candidates) {
        const DivisionContext& division = context.divisions[host];
        std::vector<int> visitors;
        for (const GroupSpec::Team& team : spec.active)
          if (canVisit(context, {team.team, team.division}, host)) visitors.push_back(team.team);
        for (const int i : slots)
          for (const GroupSpec::Team& home : spec.active) {
            if (home.division != host || !eligible(division.freeOf(home.team), i)) continue;
            for (const int away : visitors)
              if (eligible(division.freeOf(away), i) &&
                  (!spec.pairs || spec.pairs->count({home.team, away}) > 0))
                each(Column{static_cast<int>(s), host, i, home.team, away, ColumnKind::Crossover,
                            -1});
          }
      }
    }
  };
  columns = 0;
  forEachColumn([&](const Column&) { ++columns; });
  if (columns > maxColumns) return std::nullopt;
  built.games.reserve(static_cast<size_t>(columns));
  if (args.mode == Mode::Required)
    for (size_t s = 0; s < specs.size(); ++s) classCols[s].resize(specs[s].classes.size());
  forEachColumn([&](const Column& game) {
    const int col = addColumn(game);
    const size_t s = static_cast<size_t>(game.spec);
    if (game.kind == ColumnKind::Required) {
      classCols[s][static_cast<size_t>(game.item)].push_back(col);
    } else if (game.kind == ColumnKind::Crossover) {
      crossoverCols[s].push_back(col);
    } else {
      regularOf[slotKey(s, game.home)].push_back(col);
      regularOf[slotKey(s, game.away)].push_back(col);
      pairCols[s].at(pairKey(game.home, game.away)).push_back(col);
    }
  });

  // Targets, parity and short-team columns follow the games.
  struct Extra {
    double lower;
    double upper;
    bool integer;
  };
  std::vector<Extra> extra;
  auto column = [&](double lower, double upper, bool integer) {
    extra.push_back({lower, upper, integer});
    return static_cast<int>(built.games.size() + extra.size() - 1);
  };
  std::vector<std::pair<int, double>> cost;
  RowBuilder rows;
  built.targetCol.assign(specs.size(), -1);
  built.bound.perColumn = args.mode != Mode::Targets;
  if (args.mode == Mode::Required) {
    built.bound.requiredMost = 0;
    for (const Spec& spec : specs)
      built.bound.requiredMost += static_cast<int>(spec.required.size());
  }

  for (size_t s = 0; s < specs.size(); ++s) {
    const Spec& spec = specs[s];
    if (args.mode == Mode::Required) continue;
    const Bound& bound = (*args.bounds)[s];
    const int g = column(bound.lower, bound.upper, true);
    built.targetCol[s] = g;
    if (args.mode == Mode::Targets) cost.emplace_back(g, 1.0);
    if (spec.active.empty()) {
      built.bound.divisions.push_back({0, 0, bound.lower, bound.upper});
      continue;
    }
    // A team whose fixed games already reach the most this division may be
    // given needs nothing.
    std::vector<int> needing;
    for (const int team : spec.active)
      if (spec.fixedRegularOf(team) < bound.upper) needing.push_back(team);
    std::vector<std::pair<int, int>> shortCol;
    const bool parity = args.mode == Mode::Targets;
    if (parity && spec.oddAsked) {
      for (const int team : needing) shortCol.emplace_back(team, column(0, 1, true));
      std::vector<int> cols;
      for (const auto& entry : shortCol) cols.push_back(entry.second);
      rows.ones(cols, -kInfinity, 1);
    }
    // Each team plays its need: g less its fixed games, one fewer for the
    // one team an odd-asked division may leave short; a team with none plays
    // no new game. At the floors, at most its need.
    int fixedTotal = 0;
    for (const int team : spec.active) {
      const int fixed = spec.fixedRegularOf(team);
      const std::vector<int>& own = regularOf[slotKey(s, team)];
      if (!contains(needing, team)) {
        rows.ones(own, 0, 0);
        continue;
      }
      fixedTotal += fixed;
      if (!parity) {
        rows.ones(own, -kInfinity, bound.upper - fixed);
        continue;
      }
      std::vector<std::pair<int, double>> entries;
      for (const int col : own) entries.emplace_back(col, 1.0);
      entries.emplace_back(g, -1.0);
      for (const auto& [shortTeam, col] : shortCol)
        if (shortTeam == team) entries.emplace_back(col, 1.0);
      rows.add(std::move(entries), -fixed, -fixed);
    }
    built.bound.divisions.push_back(
        {static_cast<int>(needing.size()), fixedTotal, bound.lower, bound.upper});
    if (parity) {
      // The division's total need is even: a·g − F − short = 2k. The need rows
      // imply it, but HiGHS settles the packed league in seconds with this
      // row and runs out of time without it.
      const int half = column(-kInfinity, kInfinity, true);
      std::vector<std::pair<int, double>> entries{
          {g, static_cast<double>(needing.size())}, {half, -2.0}};
      for (const auto& entry : shortCol) entries.emplace_back(entry.second, -1.0);
      rows.add(std::move(entries), fixedTotal, fixedTotal);
    }
    // Pairs meet at most as often as `regularPairs` allows.
    const int cap = pairCap(spec, bound.capAt);
    for (const auto& [pair, cols] : pairCols[s].entries()) {
      const auto met = spec.met.find(pair);
      rows.ones(cols, -kInfinity, std::max(0, cap - (met == spec.met.end() ? 0 : met->second)));
    }
  }
  for (size_t s = 0; s < groups.size(); ++s) {
    const bool sought = args.crossovers == nullptr;
    // A crossover for every team weighs what a division's target unit does.
    const double value = args.mode != Mode::Targets
                             ? 1.0
                             : 2.0 / static_cast<double>(
                                         std::max<size_t>(1, groups[s].active.size()));
    crossoverRows(
        groups[s], crossoverCols[s], value, sought ? 0 : (*args.crossovers)[s],
        [&](double lower, double upper, bool integer, double weight) {
          const int col = column(lower, upper, integer);
          if (sought && weight != 0) cost.emplace_back(col, weight);
          return col;
        },
        built, rows);
  }
  if (args.mode != Mode::Targets)
    for (size_t col = 0; col < built.games.size(); ++col)
      if (built.games[col].kind != ColumnKind::Crossover)
        cost.emplace_back(static_cast<int>(col), 1.0);
  if (args.mode == Mode::Required)
    for (size_t s = 0; s < specs.size(); ++s)
      for (size_t c = 0; c < classCols[s].size(); ++c) {
        const size_t count = specs[s].classes[c].size();
        if (classCols[s][c].size() > count)
          rows.ones(classCols[s][c], -kInfinity, static_cast<double>(count));
      }

  // Fields: one game at a time, the later game's buffer kept, and the
  // switch time between games of different sizes.
  struct FieldItem {
    Instant start;
    Instant end;
    const std::vector<int>* cols;
    int size;
    Instant buffer;
  };
  Lists<int> fieldOrder;
  std::vector<std::vector<FieldItem>> byField(input.fieldNames.size());
  for (const DivisionContext& division : context.divisions) {
    for (const auto& [i, cols] : slotCols[division.index].entries()) {
      const Slot& slot = division.slots[i];
      fieldOrder.at(slot.field);
      byField[slot.field].push_back(
          {slot.start - division.bufferMs, slot.end, &cols, slot.size, division.bufferMs});
    }
  }
  if (args.relaxed != Relaxed::Fields)
    for (const auto& [fieldId, unused] : fieldOrder.entries()) {
      (void)unused;
      const std::vector<FieldItem>& items = byField[fieldId];
      std::vector<Item> plain;
      for (const FieldItem& item : items) plain.push_back({item.start, item.end, item.cols});
      oneAtATime(rows, plain);
      const Field* field = context.fieldById(fieldId);
      const Instant switchMs = field == nullptr ? 0 : field->switchMinutes * kMinute;
      if (switchMs == 0) continue;
      // In start order, each game against those starting before its switch
      // window closes: no later one can clash with it.
      struct Timed {
        const FieldItem* item;
        Instant at;
      };
      std::vector<Timed> sorted;
      Instant widest = 0;
      for (const FieldItem& item : items) {
        sorted.push_back({&item, item.start + item.buffer});
        widest = std::max(widest, item.buffer);
      }
      std::stable_sort(sorted.begin(), sorted.end(),
                       [](const Timed& x, const Timed& y) { return x.at < y.at; });
      for (size_t a = 0; a < sorted.size(); ++a) {
        const Timed& x = sorted[a];
        for (size_t b = a + 1; b < sorted.size(); ++b) {
          const Timed& y = sorted[b];
          if (y.at >= x.item->end + widest + switchMs) break;
          if (x.item->size == y.item->size) continue;
          if (x.at < y.item->end + x.item->buffer + switchMs &&
              y.at < x.item->end + y.item->buffer + switchMs) {
            std::vector<int> cols = *x.item->cols;
            cols.insert(cols.end(), y.item->cols->begin(), y.item->cols->end());
            rows.ones(cols, -kInfinity, 1);
          }
        }
      }
    }

  // Teams: one game at a time across every division they play in this run,
  // crossovers included; over all of them, once a day where doubleheaders are
  // never allowed, and within the weekday and weekend maximums.
  Lists<int> managerOrder;
  std::vector<std::vector<Item>> managerItems(input.managers.size());
  Lists<int> teamOrder;
  std::vector<std::vector<Item>> teamItems(input.teams.size());
  std::vector<int> managed(input.managers.size(), 0);
  // Each team's slots with columns, with the division they are of.
  std::vector<std::vector<std::pair<const DivisionContext*, const Lists<int>*>>> playing(
      input.teams.size());
  auto plays = [&](const DivisionContext& division, int team) {
    const Lists<int>& slots = teamSlots[slotKey(static_cast<size_t>(division.index), team)];
    if (slots.entries().empty()) return;
    teamOrder.at(team);
    playing[team].emplace_back(&division, &slots);
    for (const auto& [i, cols] : slots.entries())
      teamItems[team].push_back({division.slots[i].start, division.slots[i].end, &cols});
    const int manager = input.managerOf(team);
    if (manager < 0 || args.relaxed == Relaxed::Managers) return;
    managerOrder.at(manager);
    for (const auto& [i, cols] : slots.entries())
      managerItems[manager].push_back({division.slots[i].start, division.slots[i].end, &cols});
  };
  for (const Spec& spec : specs)
    for (const int team : spec.active) {
      const int manager = input.managerOf(team);
      if (manager >= 0) managed[manager]++;
      plays(*spec.division, team);
    }
  for (const GroupSpec& spec : groups)
    for (const auto& [host, slots] : spec.candidates) {
      (void)slots;
      for (const GroupSpec::Team& team : spec.active)
        if (canVisit(context, {team.team, team.division}, host))
          plays(context.divisions[host], team.team);
    }
  for (const auto& [team, unused] : teamOrder.entries()) {
    (void)unused;
    const TeamLimits limits = context.limitsFor(*playing[team].front().first, team);
    if (limits.oneADay && args.relaxed != Relaxed::Doubleheaders) {
      Lists<int> byDay;
      for (const auto& [division, slots] : playing[team])
        for (const auto& [i, cols] : slots->entries()) {
          std::vector<int>& list = byDay.at(division->slots[i].point.day);
          list.insert(list.end(), cols.begin(), cols.end());
        }
      for (const auto& [day, cols] : byDay.entries())
        if (cols.size() > 1) rows.ones(cols, -kInfinity, 1);
    }
    if (args.relaxed != Relaxed::WeekParts) {
      Lists<int64_t> byPart;
      std::unordered_map<int64_t, int64_t> left;
      for (const auto& [division, slots] : playing[team])
        for (const auto& [i, cols] : slots->entries()) {
          const WeekPart portion = gameWeekPart(division->slots[i].point.day);
          if (left.count(portion.key) == 0) {
            int64_t held = 0;
            for (const WeeklyPoint& game : context.weeklyGames)
              if (contains(game.teams, team) && game.point.day >= portion.first &&
                  game.point.day <= portion.last)
                ++held;
            left[portion.key] = limits.most(portion.weekend) - held;
          }
          std::vector<int>& list = byPart.at(portion.key);
          list.insert(list.end(), cols.begin(), cols.end());
        }
      for (const auto& [key, cols] : byPart.entries()) {
        const int64_t room = left[key];
        if (static_cast<int64_t>(cols.size()) > room)
          rows.ones(cols, -kInfinity, static_cast<double>(std::max<int64_t>(0, room)));
      }
    }
  }
  for (const auto& [team, unused] : teamOrder.entries()) {
    (void)unused;
    oneAtATime(rows, teamItems[team]);
  }
  // Managers: the teams they coach never play at once.
  for (const auto& [manager, unused] : managerOrder.entries()) {
    (void)unused;
    if (managed[manager] > 1) oneAtATime(rows, managerItems[manager]);
  }
  if (args.atLeast != nullptr)
    for (size_t s = 0; s < specs.size(); ++s) {
      std::vector<int> cols;
      for (size_t col = 0; col < built.games.size(); ++col)
        if (built.games[col].spec == static_cast<int>(s)) cols.push_back(static_cast<int>(col));
      if ((*args.atLeast)[s] > 0) {
        if (cols.empty()) cols.push_back(-1);  // an infeasible row, marked below
        rows.ones(cols, (*args.atLeast)[s], kInfinity);
      }
    }

  // Lay out the model.
  const size_t total = built.games.size() + extra.size();
  Model& model = built.model;
  model.colCost.assign(total, 0);
  model.colLower.assign(total, 0);
  model.colUpper.assign(total, 1);
  model.integer.assign(total, 1);
  for (size_t k = 0; k < extra.size(); ++k) {
    model.colLower[built.games.size() + k] = extra[k].lower;
    model.colUpper[built.games.size() + k] = extra[k].upper;
    model.integer[built.games.size() + k] = extra[k].integer ? 1 : 0;
  }
  for (const auto& [col, weight] : cost) model.colCost[col] += weight;
  model.rowLower = std::move(rows.lowers);
  model.rowUpper = std::move(rows.uppers);
  model.rowStart = std::move(rows.start);
  model.rowIndex = std::move(rows.index);
  model.rowValue = std::move(rows.value_);
  return built;
}

// ---------------------------------------------------------------- specs

std::vector<Spec> targetSpecs(const RunContext& context) {
  std::vector<Spec> specs;
  const uint32_t seed = toUint32(context.input->seed);
  for (const DivisionContext& division : context.divisions) {
    Spec spec;
    spec.division = &division;
    for (const int team : division.division->participants)
      if (context.isActive(team)) spec.active.push_back(team);
    const auto counts = fixedCounts(*division.division, context);
    for (const int team : spec.active) {
      const auto found = counts.find(team);
      spec.fixedRegular[team] = found == counts.end() ? 0 : found->second.regular;
    }
    // A fixed exhibition game holds its time and counts toward no total.
    for (const FixedPoint& fixed : division.fixed) {
      const FixedGame& game = context.input->fixed[fixed.game];
      if (!game.exhibition) spec.met[pairKey(game.home, game.away)]++;
    }
    const Targets requested = requestedTargets(division);
    spec.oddAsked = oddTotal(context, division, requested);
    const Targets floor = floorTargets(context, division);
    const Targets starting = startingTargets(context, division, seed, &requested);
    spec.floor = floor.regular;
    spec.starting = starting.regular;
    specs.push_back(std::move(spec));
  }
  addCandidates(context, specs, Mode::Targets);
  return specs;
}

std::vector<GroupSpec> groupSpecs(const RunContext& context) {
  std::vector<GroupSpec> specs;
  for (size_t g = 0; g < context.input->groups.size(); ++g) {
    const Group& group = context.input->groups[g];
    if (!asksAny(*context.input, static_cast<int>(g))) continue;
    GroupSpec spec;
    spec.group = static_cast<int>(g);
    const auto fixed = fixedHosting(context, spec.group);
    const std::vector<int> needs = crossoverNeeds(context, spec.group);
    for (const GroupTeam& each : groupTeams(context, spec.group)) {
      const auto found = fixed.find(each.team);
      const Hosting held = found == fixed.end() ? Hosting{} : found->second;
      spec.active.push_back({each.team, each.division,
                             context.divisions[each.division].division->interleague,
                             needs[spec.active.size()], held.home - held.away});
    }
    int total = 0;
    std::unordered_map<int, int> sizes;
    for (const GroupSpec::Team& team : spec.active) {
      total += team.need;
      if (team.asked > 0) sizes[team.division]++;
    }
    if (total % 2 != 0) {
      const int largest = *std::max_element(
          group.divisions.begin(), group.divisions.end(),
          [&](int a, int b) { return sizes[a] < sizes[b]; });
      for (const GroupSpec::Team& team : spec.active)
        if (team.division == largest) spec.oddTeam = team.team;
    }
    for (const auto& [point, crossing] : context.crossovers) {
      if (crossing.group != spec.group) continue;
      const FixedGame& game = context.input->fixed[point.game];
      spec.met[pairKey(game.home, game.away)]++;
      spec.metDivision[{game.home, crossing.away}]++;
      spec.metDivision[{game.away, crossing.home}]++;
    }
    for (const int host : group.divisions) {
      const DivisionContext& division = context.divisions[host];
      std::vector<int> slots;
      for (const Slot& slot : division.slots)
        if (slot.onGrid && division.fieldFree[slot.index] == 1) slots.push_back(slot.index);
      spec.candidates.emplace_back(host, std::move(slots));
    }
    specs.push_back(std::move(spec));
  }
  return specs;
}

std::vector<Spec> requiredSpecs(const RunContext& context) {
  std::vector<Spec> specs;
  for (const DivisionContext& division : context.divisions) {
    Spec spec;
    spec.division = &division;
    for (size_t r = 0; r < context.required.size(); ++r) {
      const Matchup& matchup = context.required[r];
      if (matchup.divisionId != division.division->id) continue;
      spec.required.push_back(static_cast<int>(r));
      bool joined = false;
      for (auto& members : spec.classes) {
        const Matchup& like = context.required[members.front()];
        if (like.home == matchup.home && like.away == matchup.away &&
            like.exhibition == matchup.exhibition && like.closed == matchup.closed) {
          members.push_back(static_cast<int>(r));
          joined = true;
          break;
        }
      }
      if (!joined) spec.classes.push_back({static_cast<int>(r)});
      for (const int team : {matchup.home, matchup.away})
        if (!contains(spec.active, team)) spec.active.push_back(team);
    }
    if (!spec.required.empty()) specs.push_back(std::move(spec));
  }
  addCandidates(context, specs, Mode::Required);
  return specs;
}

// ---------------------------------------------------------------- solving

class Clock {
 public:
  explicit Clock(const ExactOptions& options) : now_(options.now) {
    if (options.session != nullptr) {
      Session* session = options.session;
      now_ = [session] { return session->now(); };
    } else if (!now_) {
      const auto started = std::chrono::steady_clock::now();
      now_ = [started] {
        return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() -
                                                         started)
            .count();
      };
    }
  }
  double now() const { return now_(); }

 private:
  std::function<double()> now_;
};

// One solve. With a session, every solve but a cause's is given no time
// limit: it pauses at the session's deadline instead. A cause solve, and every
// solve without a session, stops at `until`. Never inlined: the web's pause
// goes through it by name (wasm/asyncify-add.json).
[[gnu::noinline]]
SolveResult run(const Solver& solve, const Built& built, double until, const Clock& clock,
                Stage stage = Stage::Cause, Session* session = nullptr) {
  throwIfCanceled();
  Limits limits;
  limits.stage = stage;
  limits.gameColumns = static_cast<int>(built.games.size());
  const GameBound* bound = &built.bound;
  limits.boundGames = [bound](double objective) { return (*bound)(objective); };
  limits.prioritiesWait = built.prioritiesWait;
  if (session != nullptr && stage != Stage::Cause) {
    limits.seconds = kInfinity;
  } else {
    limits.seconds = (until - clock.now()) / 1000;
    if (limits.seconds <= 0) return {SolveStatus::TimeLimit, 0, {}};
  }
  SolveResult result = solve(built.model, limits);
  // An interrupted solve answers nothing worth reading.
  throwIfCanceled();
  if (session != nullptr && session->canceled())
    throw Failure("canceled", "The build was canceled");
  return result;
}

int value(const SolveResult& result, int col) {
  return col < 0 || col >= static_cast<int>(result.colValue.size())
             ? 0
             : static_cast<int>(std::lround(result.colValue[col]));
}

bool chosen(const SolveResult& result, size_t col) {
  return col < result.colValue.size() && result.colValue[col] > 0.5;
}

[[noreturn]] void broken(const SolveResult& result, const char* stage) {
  const std::string why = result.status == SolveStatus::TimeLimit ? "ran out of time"
                          : result.status == SolveStatus::Infeasible
                              ? "found no schedule"
                              : "failed";
  throw Failure("broken", std::string("The ") + stage + " solve " + why);
}

[[noreturn]] void tooLarge(int64_t columns, int64_t limit) {
  Failure failure("broken", "model too large: " + std::to_string(columns) +
                                " columns, over the limit of " + std::to_string(limit));
  failure.columns = columns;
  failure.limit = limit;
  throw failure;
}

Built mustBuild(const RunContext& context, const std::vector<Spec>& specs,
                const BuildArgs& args, int64_t maxColumns) {
  int64_t columns = 0;
  std::optional<Built> built = buildModel(context, specs, args, maxColumns, columns);
  if (!built) tooLarge(columns, maxColumns);
  return std::move(*built);
}

// The most games a run with groups may have as columns before a sample of its
// slots is tried first, the slots the sample keeps for each game a division
// or a group's host plays, and the share of the time limit it may take.
constexpr size_t kSampleFrom = 10'000;
constexpr double kSampleSlots = 3;
constexpr double kSampleTime = 1.0 / 3;

// `count` of the slots, evenly through them. A group's are taken from between
// a division's.
std::vector<int> evenly(const std::vector<int>& slots, int count, double offset) {
  if (count >= static_cast<int>(slots.size())) return slots;
  std::vector<int> out;
  for (int i = 0; i < count; ++i)
    out.push_back(
        slots[static_cast<size_t>((i + offset) * static_cast<double>(slots.size()) / count)]);
  return out;
}

// The solution of a model of fewer slots as one of `full`: its games are among
// the full model's, in the same order, and the columns after them the same.
std::vector<double> widened(const Built& full, const Built& sample,
                            const std::vector<double>& values) {
  std::vector<double> out(full.model.colCost.size(), 0.0);
  auto key = [](const Column& game) {
    return std::make_tuple(game.kind, game.spec, game.slot, game.home, game.away);
  };
  size_t at = 0;
  for (size_t col = 0; col < sample.games.size(); ++col, ++at) {
    while (key(full.games[at]) != key(sample.games[col])) ++at;
    out[at] = values[col];
  }
  std::copy(values.begin() + static_cast<std::ptrdiff_t>(sample.games.size()), values.end(),
            out.begin() + static_cast<std::ptrdiff_t>(full.games.size()));
  return out;
}

// Who plays whom in a group's crossovers, at home and away: the group's rows
// alone, over the pairs with a slot open to both. Nothing when that is not
// solved in the time.
std::optional<std::set<std::pair<int, int>>> pairings(const RunContext& context,
                                                      const GroupSpec& spec, const Solver& solve,
                                                      double until, const Clock& clock) {
  Built built;
  RowBuilder rows;
  std::vector<int> cols;
  for (const auto& [host, slots] : spec.candidates) {
    const DivisionContext& division = context.divisions[host];
    for (const GroupSpec::Team& home : spec.active) {
      if (home.division != host) continue;
      const std::vector<uint8_t>* homeFree = division.freeOf(home.team);
      for (const GroupSpec::Team& away : spec.active) {
        if (!canVisit(context, {away.team, away.division}, host)) continue;
        const std::vector<uint8_t>* awayFree = division.freeOf(away.team);
        if (homeFree == nullptr || awayFree == nullptr ||
            std::none_of(slots.begin(), slots.end(), [&](int i) {
              return (*homeFree)[i] == kFree && (*awayFree)[i] == kFree;
            }))
          continue;
        cols.push_back(static_cast<int>(built.games.size()));
        built.games.push_back({0, host, -1, home.team, away.team, ColumnKind::Crossover, -1});
      }
    }
  }
  Model& model = built.model;
  auto column = [&model](double lower, double upper, bool integer, double cost) {
    model.colLower.push_back(lower);
    model.colUpper.push_back(upper);
    model.integer.push_back(integer ? 1 : 0);
    model.colCost.push_back(cost);
    return static_cast<int>(model.colCost.size()) - 1;
  };
  int most = 0;
  for (const GroupSpec::Team& team : spec.active) most = std::max(most, team.asked);
  for (size_t col = 0; col < cols.size(); ++col) column(0, most, true, 0);
  crossoverRows(spec, cols, 1, 0, column, built, rows);
  model.rowLower = std::move(rows.lowers);
  model.rowUpper = std::move(rows.uppers);
  model.rowStart = std::move(rows.start);
  model.rowIndex = std::move(rows.index);
  model.rowValue = std::move(rows.value_);
  const SolveResult result = run(solve, built, until, clock);
  if (result.status != SolveStatus::Optimal) return std::nullopt;
  std::set<std::pair<int, int>> out;
  for (size_t col = 0; col < built.games.size(); ++col)
    if (chosen(result, col)) out.insert({built.games[col].home, built.games[col].away});
  return out;
}

// Solves a targets or placement model, `full`, trying a sample of its slots
// and pairs first when groups make it large.
SolveResult runSampled(const RunContext& context, const std::vector<Spec>& specs,
                       const BuildArgs& args, Built& full, const Solver& solve, double until,
                       const Clock& clock, Stage stage, const ExactOptions& options) {
  Session* session = options.session;
  if (args.groups->empty() || full.games.size() <= kSampleFrom)
    return run(solve, full, until, clock, stage, session);
  std::vector<Spec> fewerSpecs = specs;
  for (size_t s = 0; s < specs.size(); ++s) {
    const double games =
        static_cast<double>(specs[s].active.size()) * (*args.bounds)[s].upper / 2;
    fewerSpecs[s].candidates =
        evenly(specs[s].candidates, static_cast<int>(std::ceil(games * kSampleSlots)), 0.5);
  }
  // The sample's time is part of the limit, which starts with it.
  if (session != nullptr) session->startSolve();
  const double left = session != nullptr ? session->remainingMs() : until - clock.now();
  const double enough = clock.now() + left * kSampleTime;
  std::vector<GroupSpec> fewerGroups = *args.groups;
  for (GroupSpec& group : fewerGroups) {
    group.pairs = pairings(context, group, solve, enough, clock);
    std::unordered_map<int, int> needs;
    for (const GroupSpec::Team& team : group.active) needs[team.division] += team.need;
    for (auto& [host, slots] : group.candidates)
      slots = evenly(slots, static_cast<int>(std::ceil(needs[host] / 2.0 * kSampleSlots)), 0);
  }
  BuildArgs fewer = args;
  fewer.groups = &fewerGroups;
  const Built sample = mustBuild(context, fewerSpecs, fewer, options.maxColumns);
  const SolveResult found = run(solve, sample, enough, clock, Stage::Cause, session);
  if (found.status == SolveStatus::Optimal) {
    // No schedule scores more than each column at its best bound.
    double most = 0;
    for (size_t col = 0; col < full.model.colCost.size(); ++col) {
      const double cost = full.model.colCost[col];
      if (cost != 0) most += cost * (cost > 0 ? full.model.colUpper : full.model.colLower)[col];
    }
    std::vector<double> values = widened(full, sample, found.colValue);
    if (found.objective >= most - 1e-6) {
      if (session != nullptr) {
        const int games = full.bound(most);
        session->progress(games, games);
      }
      return {SolveStatus::Optimal, found.objective, std::move(values)};
    }
    full.model.start = std::move(values);
  }
  return run(solve, full, until, clock, stage, session);
}

// The next count above `target` the division's parity allows, at most its request.
std::optional<int> nextUp(const RunContext& context, const Spec& spec, int target) {
  const int requested = requestedTargets(*spec.division).regular;
  int up = target + 1;
  if (!spec.oddAsked)
    while (up <= requested && oddTotal(context, *spec.division, {up})) ++up;
  return up <= requested ? std::optional<int>(up) : std::nullopt;
}

// In a solution that ignores managers, the division's team with the most of
// its games in a time its manager is held or overlapping a new game of a
// team with the same manager; ties go to the team's name.
int busiestManagedTeam(const RunContext& context, const std::vector<Spec>& specs,
                       const Built& built, const SolveResult& result, size_t s) {
  const Input& input = *context.input;
  struct Chosen {
    const Column* game;
    const Slot* slot;
  };
  std::vector<Chosen> picked;
  for (size_t col = 0; col < built.games.size(); ++col)
    if (chosen(result, col)) {
      const Column& game = built.games[col];
      picked.push_back({&game, &context.divisions[game.division].slots[game.slot]});
    }
  std::unordered_map<int, int> counts;
  for (const Chosen& a : picked) {
    if (a.game->spec != static_cast<int>(s) || a.game->kind == ColumnKind::Crossover) continue;
    for (const int team : {a.game->home, a.game->away}) {
      const int manager = input.managerOf(team);
      if (manager < 0) continue;
      const std::vector<uint8_t>* free = specs[s].division->freeOf(team);
      bool overlaps = free != nullptr && (*free)[a.game->slot] == kManagerBusy;
      for (const Chosen& b : picked) {
        if (overlaps) break;
        if (&b == &a) continue;
        const bool shares = (b.game->home != team && input.managerOf(b.game->home) == manager) ||
                            (b.game->away != team && input.managerOf(b.game->away) == manager);
        if (shares && b.slot->start < a.slot->end && a.slot->start < b.slot->end)
          overlaps = true;
      }
      if (overlaps) counts[team]++;
    }
  }
  std::vector<int> ranked;
  for (const int team : specs[s].active)
    if (counts[team] > 0) ranked.push_back(team);
  std::stable_sort(ranked.begin(), ranked.end(), [&](int a, int b) {
    if (counts[a] != counts[b]) return counts[a] > counts[b];
    return localeLess(input.teamName(a), input.teamName(b));
  });
  return ranked.empty() ? -1 : ranked.front();
}

std::vector<Relaxed> rulesFor(const RunContext& context, const Spec& spec) {
  const Input& input = *context.input;
  std::vector<int> teamsOf(input.managers.size(), 0);
  for (const int manager : input.headCoaches)
    if (manager >= 0) teamsOf[manager]++;
  bool managers = false;
  for (const int team : spec.active) {
    const int manager = input.managerOf(team);
    if (manager >= 0 && teamsOf[manager] > 1) managers = true;
    const std::vector<uint8_t>* free = spec.division->freeOf(team);
    if (free != nullptr)
      for (const int i : spec.candidates)
        if ((*free)[i] == kManagerBusy) managers = true;
  }
  std::vector<Relaxed> rules;
  if (managers) rules.push_back(Relaxed::Managers);
  rules.push_back(Relaxed::WeekParts);
  // A team may be held to one game a day by another division it plays in.
  if (std::any_of(spec.active.begin(), spec.active.end(), [&](int team) {
        return context.limitsFor(*spec.division, team).oneADay;
      }))
    rules.push_back(Relaxed::Doubleheaders);
  rules.push_back(Relaxed::Fields);
  return rules;
}

// Why division `s` stops short: the first rule whose relaxation lets it have
// one more, every other division held where it settled. Nullopt when a cause
// solve runs out of time, or no single rule is the limit, so the run keeps
// today's cause.
std::optional<Cause> causeOf(const RunContext& context, const std::vector<Spec>& specs,
                             size_t s, GameKind kind, int requested, const BuildArgs& base,
                             const Solver& solve, double until, const Clock& clock,
                             int64_t maxColumns) {
  const Spec& spec = specs[s];
  for (const Relaxed rule : rulesFor(context, spec)) {
    BuildArgs args = base;
    args.relaxed = rule;
    int64_t columns = 0;
    const std::optional<Built> built = buildModel(context, specs, args, maxColumns, columns);
    if (!built) return std::nullopt;
    const SolveResult result = run(solve, *built, until, clock);
    if (result.status == SolveStatus::TimeLimit || result.status == SolveStatus::Error)
      return std::nullopt;
    if (result.status != SolveStatus::Optimal) continue;
    const int division = spec.division->index;
    switch (rule) {
      case Relaxed::WeekParts:
        return Cause{division, kind, Rule::WeekParts, -1, requested};
      case Relaxed::Doubleheaders:
        return Cause{division, kind, Rule::Doubleheaders, -1, requested};
      case Relaxed::Fields:
        return Cause{division, kind,
                     kind == GameKind::Required ? Rule::RequiredUnplaced : Rule::FieldTime, -1,
                     requested};
      default: {
        // Another division's manager held: no team of this one to name.
        const int team = busiestManagedTeam(context, specs, *built, result, s);
        if (team < 0) return std::nullopt;
        return managerCause(*spec.division, kind, requested, team);
      }
    }
  }
  return std::nullopt;
}

// The matchups and slots a solve chose, oriented and keyed: the divisions'
// games, hosted to even out each team's crossovers too, then the crossovers.
void settlementOf(const RunContext& context, const std::vector<Spec>& specs,
                  const Built& built, const SolveResult& result, Settlement& settlement) {
  // Per home division: its chosen crossovers.
  std::vector<std::vector<const Column*>> hosted(context.divisions.size());
  std::unordered_map<int, int> leans;
  for (size_t col = 0; col < built.games.size(); ++col) {
    const Column& game = built.games[col];
    if (game.kind != ColumnKind::Crossover || !chosen(result, col)) continue;
    hosted[game.division].push_back(&game);
    leans[game.home]++;
    leans[game.away]--;
  }
  for (const FixedCrossover& each : context.crossovers) {
    const FixedGame& game = context.input->fixed[each.fixed.game];
    leans[game.home]++;
    leans[game.away]--;
  }
  for (size_t s = 0; s < specs.size(); ++s) {
    const Spec& spec = specs[s];
    std::vector<std::pair<int, int>> pairs;
    std::vector<const Slot*> slots;
    for (size_t col = 0; col < built.games.size(); ++col) {
      const Column& game = built.games[col];
      if (game.spec != static_cast<int>(s) || game.kind != ColumnKind::Regular ||
          !chosen(result, col))
        continue;
      pairs.emplace_back(game.home, game.away);
      slots.push_back(&spec.division->slots[game.slot]);
    }
    std::vector<const FixedGame*> fixed;
    for (const FixedPoint& point : spec.division->fixed)
      fixed.push_back(&context.input->fixed[point.game]);
    std::vector<std::pair<int, int>> leaning;
    for (const int team : spec.active)
      if (const auto found = leans.find(team); found != leans.end()) leaning.push_back(*found);
    const std::vector<Matchup> keyed =
        keyMatchups(*context.input, spec.division->division->id, orient(pairs, fixed, leaning));
    settlement.matchups.insert(settlement.matchups.end(), keyed.begin(), keyed.end());
    settlement.slots.insert(settlement.slots.end(), slots.begin(), slots.end());
  }
  for (const DivisionContext& division : context.divisions) {
    std::vector<std::pair<int, int>> games;
    for (const Column* game : hosted[division.index]) {
      games.emplace_back(game->home, game->away);
      settlement.slots.push_back(&division.slots[game->slot]);
    }
    for (Matchup& matchup : keyMatchups(*context.input, division.division->id, games)) {
      matchup.crossing = context.crossingOf(matchup.divisionId, matchup.home, matchup.away);
      settlement.matchups.push_back(std::move(matchup));
    }
  }
}

// When the `k`th of `n` solves after the placement must stop. With a session,
// they get what is left before its deadline, shared evenly and at least
// kCauseMinimumMs each; without one, an even share of what is left of
// `budgetEnd`.
double causeUntil(const Clock& clock, const Session* session, double budgetEnd, size_t k,
                  size_t n) {
  const double share = static_cast<double>(n - k);
  if (session != nullptr)
    return clock.now() + std::max(kCauseMinimumMs, session->remainingMs() / share);
  return clock.now() + (budgetEnd - clock.now()) / share;
}

// When a solve without a session that only betters a placement must stop: one
// share of what is left of `budgetEnd` beside the `after` solves still to
// come. With a session it has all that is left of its limit, and pauses there.
double passUntil(const Clock& clock, double budgetEnd, size_t after) {
  return clock.now() + (budgetEnd - clock.now()) / static_cast<double>(after + 1);
}

PhaseDetail unfinished() {
  PhaseDetail detail;
  detail.unfinished = true;
  return detail;
}

// The phases a settlement goes through, one at a time, each reported to the
// session (when there is one) as it starts and as it ends, timed from its
// start.
class Phases {
 public:
  Phases(const Session* session, const char* first, const PhaseDetail& detail = {})
      : session_(session) {
    begin(first, detail);
  }
  void begin(const char* name, const PhaseDetail& detail = {}) {
    running_ = name;
    if (session_ == nullptr) return;
    session_->phaseStart(name, detail);
    timer_.emplace(*session_);
  }
  // Ends the running phase, `name`; with none running, nothing.
  void end(const char* name, const PhaseDetail& detail = {}) {
    if (running_ == nullptr) return;
    running_ = nullptr;
    if (session_ != nullptr) session_->phase(name, timer_->ms(), detail);
  }
  // Ends whichever phase is running.
  void endRunning() { end(running_); }
  // Ends one phase and starts the next.
  void next(const char* ended, const PhaseDetail& detail, const char* started) {
    end(ended, detail);
    begin(started);
  }

 private:
  const Session* session_;
  const char* running_ = nullptr;
  std::optional<PhaseTimer> timer_;
};

// Adds a row that holds the games of these columns at a count.
void hold(Model& model, const std::vector<int>& cols, double games) {
  model.rowIndex.insert(model.rowIndex.end(), cols.begin(), cols.end());
  model.rowValue.insert(model.rowValue.end(), cols.size(), 1);
  model.rowStart.push_back(static_cast<int>(model.rowIndex.size()));
  model.rowLower.push_back(games);
  model.rowUpper.push_back(games);
}

double countOf(const SolveResult& result, const std::vector<int>& cols) {
  return static_cast<double>(std::count_if(cols.begin(), cols.end(), [&result](int col) {
    return chosen(result, static_cast<size_t>(col));
  }));
}

// Starts a model from a schedule, its whole numbers exact.
void startFrom(Model& model, const SolveResult& placed) {
  model.start = placed.colValue;
  for (size_t col = 0; col < model.start.size(); ++col)
    if (model.integer[col] == 1) model.start[col] = std::round(model.start[col]);
}

// A proven placement's model with every division's and group's games held at
// the counts `placed` has, the crossovers as even, and nothing yet to look
// for.
Built heldAt(const RunContext& context, const std::vector<Spec>& specs, const Built& built,
             const SolveResult& placed) {
  Built held = built;
  Model& model = held.model;
  std::fill(model.colCost.begin(), model.colCost.end(), 0);
  for (const int col : built.targetCol)
    if (col >= 0) model.colLower[col] = model.colUpper[col] = value(placed, col);
  for (const int col : built.eveningCols)
    model.colUpper[col] =
        std::min(model.colUpper[col], placed.colValue[static_cast<size_t>(col)] + 1e-6);
  // Each division's games, and a recalculation's exhibitions apart from them;
  // each group's crossovers have their column.
  for (const int col : built.crossoverCol)
    if (col >= 0) model.colLower[col] = model.colUpper[col] = value(placed, col);
  std::map<std::pair<int, bool>, std::vector<int>> games;
  for (size_t col = 0; col < built.games.size(); ++col) {
    const Column& game = built.games[col];
    if (game.kind == ColumnKind::Crossover) continue;
    const bool exhibition =
        game.kind == ColumnKind::Required &&
        context.required[specs[game.spec].classes[game.item].front()].exhibition;
    games[{game.spec, exhibition}].push_back(static_cast<int>(col));
  }
  for (const auto& [key, cols] : games) hold(model, cols, countOf(placed, cols));
  held.bound.held = 0;
  for (size_t col = 0; col < built.games.size(); ++col)
    if (chosen(placed, col)) ++held.bound.held;
  return held;
}

// The model's games on soft time.
std::vector<int> softGames(const RunContext& context, const Built& built) {
  std::vector<int> soft;
  for (size_t col = 0; col < built.games.size(); ++col) {
    const Column& game = built.games[col];
    if (context.divisions[game.division].fieldSoft[game.slot] == 1)
      soft.push_back(static_cast<int>(col));
  }
  return soft;
}

// A proven placement again, with as few of its games on soft time as can be:
// the same model with its counts held (`heldAt`), started from it. Not solved
// when `placed` has no game on soft time. With a session it has all the time
// left, and pauses at the deadline: continue goes on with it, use keeps the
// best it has. Without one it takes one share of the time beside the `after`
// solves still to come, and stops there with the best it has. A phase of its
// own, `bookedOver`, it ends the one it is reached from. False when the admin
// used the schedule at the limit.
bool offSoftTime(const RunContext& context, const std::vector<Spec>& specs, const Built& built,
                 SolveResult& placed, const Solver& solve, double budgetEnd, size_t after,
                 const Clock& clock, Session* session, Phases& phases) {
  const std::vector<int> soft = softGames(context, built);
  const double over = countOf(placed, soft);
  if (over == 0) return true;
  phases.endRunning();
  phases.begin("bookedOver");
  Built fewest = heldAt(context, specs, built, placed);
  fewest.prioritiesWait = !context.levels.empty();
  for (const int col : soft) fewest.model.colCost[col] = -1;
  startFrom(fewest.model, placed);
  SolveResult result = run(solve, fewest, passUntil(clock, budgetEnd, after), clock,
                           Stage::BookedOver, session);
  const bool answered = result.status == SolveStatus::Optimal;
  const bool finished = answered && result.proven;
  phases.end("bookedOver", finished ? PhaseDetail{} : unfinished());
  if (answered && countOf(result, soft) < over) placed = std::move(result);
  return session == nullptr || !answered || finished;
}

// The most games a level's fields may have: all of each division's that has a
// column there, and of a group's crossovers what its teams there may host,
// their home and away games as even as they are now.
double mostAt(const RunContext& context, const Built& built, const SolveResult& placed,
              const std::vector<int>& cols) {
  std::set<int> divisions;
  // Of each group, the teams at home and what each one's division asks for.
  std::map<int, std::map<int, int>> hosts;
  for (const int col : cols) {
    const Column& game = built.games[static_cast<size_t>(col)];
    const Division& division = *context.divisions[game.division].division;
    if (game.kind == ColumnKind::Crossover)
      hosts[division.group][game.home] = division.interleague;
    else
      divisions.insert(game.spec);
  }
  double most = 0;
  std::map<int, int> crossovers;
  std::map<int, std::unordered_map<int, Hosting>> hosting;
  for (const auto& [group, teams] : hosts) hosting[group] = fixedHosting(context, group);
  for (size_t col = 0; col < built.games.size(); ++col) {
    if (!chosen(placed, col)) continue;
    const Column& game = built.games[col];
    if (game.kind != ColumnKind::Crossover) {
      if (divisions.count(game.spec) > 0) ++most;
      continue;
    }
    const int group = context.divisions[game.division].division->group;
    if (hosts.count(group) == 0) continue;
    crossovers[group]++;
    hosting[group][game.home].home++;
    hosting[group][game.away].away++;
  }
  for (const auto& [group, teams] : hosts) {
    const auto fixed = fixedHosting(context, group);
    int home = 0;
    for (const auto& [team, wanted] : teams) {
      const Hosting now = hosting[group][team];
      const int asked = std::max(now.games(), wanted);
      const auto before = fixed.find(team);
      home += std::max(0, (asked + 1 + now.uneven()) / 2 -
                              (before == fixed.end() ? 0 : before->second.home));
    }
    most += std::min(home, crossovers[group]);
  }
  return most;
}

// A large model with every game's column closed but the ones the schedule has
// and, for the same pairs, those in a sample of the level's slots: HiGHS takes
// moments over it, and minutes over the first bound of the whole.
Built sampledAt(const Built& held, const SolveResult& placed, const std::vector<int>& cols) {
  using Pair = std::tuple<ColumnKind, int, int, int, int>;
  auto pairOf = [](const Column& game) {
    return Pair{game.kind, game.spec, game.item, game.home, game.away};
  };
  std::set<Pair> pairs;
  std::unordered_map<int, int> games;
  for (size_t col = 0; col < held.games.size(); ++col)
    if (chosen(placed, col)) {
      pairs.insert(pairOf(held.games[col]));
      games[held.games[col].division]++;
    }
  std::map<int, std::set<int>> slots;
  for (const int col : cols) {
    const Column& game = held.games[static_cast<size_t>(col)];
    slots[game.division].insert(game.slot);
  }
  for (auto& [division, open] : slots) {
    const int count = static_cast<int>(std::ceil(games[division] * kSampleSlots));
    const std::vector<int> kept =
        evenly(std::vector<int>(open.begin(), open.end()), std::max(1, count), 0.5);
    open = std::set<int>(kept.begin(), kept.end());
  }
  Built sample = held;
  std::set<int> level(cols.begin(), cols.end());
  for (size_t col = 0; col < held.games.size(); ++col) {
    const Column& game = held.games[col];
    if (chosen(placed, col)) continue;
    if (level.count(static_cast<int>(col)) == 0 || slots[game.division].count(game.slot) == 0 ||
        pairs.count(pairOf(game)) == 0)
      sample.model.colUpper[col] = 0;
  }
  return sample;
}

// Gives each field to the divisions with the higher numbers on it: a solve
// for each priority level, highest first, for the most games on fields where
// their division has that number or a higher one. The games of each division
// and group and those on soft time are held, then each level's as it is
// found, so no level costs a game or a higher one. A level that already has
// all it could is not solved, and a large model's sample may settle one
// (`sampledAt`). With a session a level has all the time left, and pauses at
// the deadline wherever it is: continue goes on with it, use keeps what the
// levels so far have and solves no more. Without one each takes one share of
// the time beside the levels after it and the `causes`, and stops there with
// the best it has. Each level is a `fieldPriority` phase.
void byPriority(const RunContext& context, const std::vector<Spec>& specs, const Built& built,
                SolveResult& placed, const Solver& solve, double budgetEnd, size_t causes,
                const Clock& clock, Session* session, Phases& phases) {
  if (context.levels.empty()) return;
  phases.endRunning();
  Built held = heldAt(context, specs, built, placed);
  Model& model = held.model;
  const std::vector<int> soft = softGames(context, built);
  if (!soft.empty()) hold(model, soft, countOf(placed, soft));
  for (size_t level = 0; level < context.levels.size(); ++level) {
    std::vector<int> cols;
    for (size_t col = 0; col < built.games.size(); ++col) {
      const Column& game = built.games[col];
      if (context.divisions[game.division].slots[game.slot].rank >= context.levels[level])
        cols.push_back(static_cast<int>(col));
    }
    std::fill(model.colCost.begin(), model.colCost.end(), 0);
    for (const int col : cols) model.colCost[col] = 1;
    phases.begin("fieldPriority");
    const double most = mostAt(context, built, placed, cols);
    const double until =
        passUntil(clock, budgetEnd, context.levels.size() - 1 - level + causes);
    bool used = false;
    // Whether the solve's answer, kept when it is better, is the most.
    auto settledBy = [&](const Built& from) {
      SolveResult result = run(solve, from, until, clock, Stage::FieldPriority, session);
      if (result.status != SolveStatus::Optimal) return false;
      const bool proven = result.proven;
      used = session != nullptr && !proven;
      if (countOf(result, cols) > countOf(placed, cols)) placed = std::move(result);
      return proven;
    };
    bool settled = countOf(placed, cols) >= most;
    if (!settled && built.games.size() > kSampleFrom) {
      startFrom(model, placed);
      settledBy(sampledAt(held, placed, cols));
      settled = countOf(placed, cols) >= most;
    }
    if (!settled && !used) {
      startFrom(model, placed);
      settled = settledBy(held);
    }
    phases.end("fieldPriority", settled && !used ? PhaseDetail{} : unfinished());
    if (used) return;
    hold(model, cols, countOf(placed, cols));
  }
}

// What follows a proven placement, its counts held: as few games on soft time
// as can be, then each field to its highest priorities. Used at the limit, it
// is asked about no more, and the levels not solved are one unfinished phase.
// What these take of the session's time, the causes still have.
void refine(const RunContext& context, const std::vector<Spec>& specs, const Built& built,
            SolveResult& placed, const Solver& solve, double budgetEnd, size_t causes,
            const Clock& clock, Session* session, Phases& phases) {
  const double left = session != nullptr ? session->remainingMs() : 0;
  if (offSoftTime(context, specs, built, placed, solve, budgetEnd,
                  context.levels.size() + causes, clock, session, phases)) {
    byPriority(context, specs, built, placed, solve, budgetEnd, causes, clock, session, phases);
  } else if (!context.levels.empty()) {
    phases.begin("fieldPriority");
    phases.end("fieldPriority", unfinished());
  }
  if (session != nullptr) session->leave(left);
}

// At the floors, as many games as fit: what the search did when even the
// floors could not all be reached. `used`: an earlier solve was taken at the
// time limit, so nothing is solved after this one.
Settlement mostAtFloors(const RunContext& context, const std::vector<Spec>& specs,
                        const std::vector<GroupSpec>& groups, const Solver& solve, double until,
                        const Clock& clock, const ExactOptions& options, bool used,
                        Phases& phases) {
  Session* session = options.session;
  std::vector<Bound> bounds;
  for (const Spec& spec : specs)
    bounds.push_back({spec.floor, spec.floor, spec.floor});
  BuildArgs args;
  args.bounds = &bounds;
  args.mode = Mode::MostAtFloor;
  args.groups = &groups;
  const Built built = mustBuild(context, specs, args, options.maxColumns);
  SolveResult result = run(solve, built, until, clock, Stage::Targets, session);
  if (result.status != SolveStatus::Optimal) broken(result, "floor");
  Settlement settlement;
  for (const Spec& spec : specs) settlement.targets.push_back({spec.floor});
  settlement.lowered = true;
  settlement.provenOptimal = result.proven;
  if (result.proven && !used)
    refine(context, specs, built, result, solve, clock.now() + options.causeBudgetMs, 0, clock,
           session, phases);
  settlementOf(context, specs, built, result, settlement);
  return settlement;
}

PhaseDetail sizeOf(const Built& built) {
  PhaseDetail detail;
  detail.columns = static_cast<int64_t>(built.model.colCost.size());
  detail.rows = static_cast<int64_t>(built.model.rowLower.size());
  return detail;
}

PhaseDetail divisionOf(const Spec& spec) {
  PhaseDetail detail;
  detail.divisionName = spec.division->division->name;
  return detail;
}

Settlement settleRequired(const RunContext& context, const Solver& solve,
                          const ExactOptions& options, const Clock& clock) {
  Session* session = options.session;
  // The model's time includes finding each matchup's candidate slots.
  Phases phases(session, "model");
  const std::vector<Spec> specs = requiredSpecs(context);
  Settlement settlement;
  for (const DivisionContext& division : context.divisions)
    settlement.targets.push_back(requestedTargets(division));
  settlement.matchups = context.required;
  settlement.slots.assign(context.required.size(), nullptr);
  if (specs.empty()) {
    phases.end("model");
    return settlement;
  }
  const double deadline = clock.now() + options.deadlineMs;
  BuildArgs args;
  args.mode = Mode::Required;
  const Built built = mustBuild(context, specs, args, options.maxColumns);
  phases.next("model", sizeOf(built), "placement");
  SolveResult result = run(solve, built, deadline, clock, Stage::Placement, session);
  if (result.status != SolveStatus::Optimal) broken(result, "placement");
  settlement.provenOptimal = result.proven;
  std::vector<int> placed;
  // Each chosen game goes to the next matchup of its class.
  auto take = [&](const SolveResult& answer) {
    placed.assign(specs.size(), 0);
    settlement.slots.assign(context.required.size(), nullptr);
    std::vector<std::vector<size_t>> used(specs.size());
    for (size_t s = 0; s < specs.size(); ++s) used[s].assign(specs[s].classes.size(), 0);
    for (size_t col = 0; col < built.games.size(); ++col) {
      if (!chosen(answer, col)) continue;
      const Column& game = built.games[col];
      const std::vector<int>& members = specs[game.spec].classes[game.item];
      size_t& next = used[game.spec][game.item];
      if (next >= members.size()) continue;
      settlement.slots[members[next++]] = &specs[game.spec].division->slots[game.slot];
      placed[game.spec]++;
    }
  };
  take(result);
  std::vector<size_t> shortSpecs;
  for (size_t s = 0; s < specs.size(); ++s)
    if (placed[s] < static_cast<int>(specs[s].required.size())) shortSpecs.push_back(s);
  const double budgetEnd = clock.now() + options.causeBudgetMs;
  if (settlement.provenOptimal) {
    refine(context, specs, built, result, solve, budgetEnd, shortSpecs.size(), clock, session,
           phases);
    take(result);
  }
  phases.end("placement");
  // The causes: one more placed, with one rule left out at a time; for a
  // placement not proven the best, the time limit.
  for (size_t k = 0; k < shortSpecs.size(); ++k) {
    const size_t s = shortSpecs[k];
    const int count = static_cast<int>(specs[s].required.size());
    const int division = specs[s].division->index;
    if (!settlement.provenOptimal) {
      settlement.causes[{division, GameKind::Required}] =
          Cause{division, GameKind::Required, Rule::TimeLimit, -1, count};
      continue;
    }
    Phases cause(session, "cause", divisionOf(specs[s]));
    const double until = causeUntil(clock, session, budgetEnd, k, shortSpecs.size());
    std::vector<int> atLeast = placed;
    atLeast[s]++;
    BuildArgs more = args;
    more.atLeast = &atLeast;
    if (const auto found = causeOf(context, specs, s, GameKind::Required, count, more, solve,
                                   until, clock, options.maxColumns))
      settlement.causes[{division, GameKind::Required}] = *found;
    cause.end("cause", divisionOf(specs[s]));
  }
  return settlement;
}

}  // namespace

// localeCompare for team names: punctuation and spaces before digits before
// letters, letters without case first, then lower case before upper, as
// ICU's root collation orders plain names.
bool localeLess(const std::string& a, const std::string& b) {
  auto primary = [](unsigned char c) -> int {
    if (c >= '0' && c <= '9') return 1000 + c;
    if (c >= 'a' && c <= 'z') return 2000 + (c - 'a') * 2;
    if (c >= 'A' && c <= 'Z') return 2000 + (c - 'A') * 2;
    if (c >= 0x80) return 3000 + c;
    return c;
  };
  const size_t length = std::min(a.size(), b.size());
  for (size_t i = 0; i < length; ++i) {
    const int x = primary(static_cast<unsigned char>(a[i]));
    const int y = primary(static_cast<unsigned char>(b[i]));
    if (x != y) return x < y;
  }
  if (a.size() != b.size()) return a.size() < b.size();
  for (size_t i = 0; i < length; ++i) {
    const bool lowerA = a[i] >= 'a' && a[i] <= 'z';
    const bool lowerB = b[i] >= 'a' && b[i] <= 'z';
    if (lowerA != lowerB) return lowerA;
  }
  return a < b;
}

namespace {

// What a solve under a session watches through HiGHS's callbacks: the best
// schedule found so far, and the admin's answer at the time limit.
//
// The deadline is read wherever HiGHS calls back: branch and bound's
// interrupt check, and the simplex and interior-point ones, which an LP
// solve reaches. A MIP's presolve and the LPs it solves inside branch and
// bound (the root LP among them, minutes on a large run) never call back, but
// stop at HiGHS's own time limit. So HiGHS has one too, just after the
// session's deadline: an LP stopped there comes straight to the next MIP
// check, which pauses, and a presolve ends the run, and the pause comes after
// it. A step stopped there is lost. When it was most of the run, going on
// starts the solve again from its best schedule, with the lost time given
// back beside the new limit, so each time it gets further. HiGHS always has
// `cutLeastMs` from the start and from an answer, which the steps of all but
// the largest runs end within: under a limit however short the pause comes
// between them and nothing is lost.
constexpr double kCutAfter = 0.05;  // of the limit
struct Watch {
  Session* session = nullptr;
  const Limits* limits = nullptr;
  Highs* highs = nullptr;
  double cutLeastMs = 0;
  // When the run began and HiGHS's limit, in the session's time.
  double started = 0;
  double cutAt = 0;
  // The run's start and its last check, in solving time: pauses left out.
  double solvingFrom = 0;
  double checked = 0;
  // Going on means starting again.
  bool restart = false;
  std::optional<int> best;
  // Use was answered before any schedule was found: stop at the first, or
  // at `fallback`, one more limit after the answer.
  bool useWanted = false;
  double fallback = -1;
  // Stopped with its incumbent.
  bool used = false;
  // Stopped at the fallback with no schedule: the time limit's failure.
  bool timedOut = false;

  int bound(double objective) const {
    return limits->boundGames ? limits->boundGames(objective) : 0;
  }

  // A schedule that places no game (HiGHS's first, trivial one) is not one
  // to offer: until a better one comes there is no best.
  void improved(const HighsCallbackOutput& out) {
    int games = 0;
    const size_t columns =
        std::min(out.mip_solution.size(), static_cast<size_t>(limits->gameColumns));
    for (size_t col = 0; col < columns; ++col)
      if (out.mip_solution[col] > 0.5) ++games;
    if (games == 0) return;
    best = games;
    // A solve that only betters a placement finds the same games again.
    if (limits->stage == Stage::Targets || limits->stage == Stage::Placement)
      session->progress(games, bound(out.mip_dual_bound));
  }

  double solving() const { return session->now() - session->pausedMs(); }

  void begin() {
    started = session->now();
    solvingFrom = checked = solving();
    restart = false;
    allow();
  }

  // Gives HiGHS until just after the deadline, or the fallback after a use.
  void allow() {
    const double now = session->now();
    const double deadline = useWanted ? fallback : now + session->remainingMs();
    cutAt = std::max(now + cutLeastMs, deadline + session->limitMs() * kCutAfter);
    highs->setOptionValue("time_limit", std::max(0.001, (cutAt - started) / 1000));
  }

  // The time a run lost by starting again, given back.
  void giveBack() {
    const double lost = solving() - solvingFrom;
    if (useWanted)
      fallback += lost;
    else
      session->giveBack(lost);
  }

  // Whether the solve goes on as it is, asking at the deadline. `dualBound`
  // is the MIP's bound, or infinite where there is none yet (an LP's
  // callbacks).
  bool goesOn(double dualBound) {
    // HiGHS may check more than once on its way out.
    if (restart || used || timedOut || session->canceled()) return false;
    const double at = solving();
    const bool lost =
        session->now() >= cutAt && at - checked >= (at - solvingFrom) / 2;
    const bool on = answered(dualBound);
    checked = solving();
    restart = on && lost;
    if (on && !restart) allow();
    return on && !restart;
  }

  bool answered(double dualBound) {
    if (useWanted) {
      used = best.has_value();
      timedOut = !used && session->now() >= fallback;
      return !used && !timedOut;
    }
    if (!session->due()) return true;
    // With no schedule yet, Use waits for the first: the pause offers
    // going on or canceling, and Use is the wait for one.
    switch (session->pause(limits->stage, best, bound(dualBound), limits->prioritiesWait)) {
      case Decision::Continue:
        return true;
      case Decision::Use:
        used = best.has_value();
        useWanted = !used;
        fallback = session->now() + session->limitMs();
        return !used;
      default:
        return false;
    }
  }
};

void onCallback(int type, const std::string&, const HighsCallbackOutput* out,
                HighsCallbackInput* in, void* data) {
  auto* watch = static_cast<Watch*>(data);
  if (type == kCallbackMipImprovingSolution) {
    // HiGHS takes no interrupt here; the next interrupt check does.
    if (watch != nullptr && out != nullptr) watch->improved(*out);
    return;
  }
  if (in == nullptr) return;
  if (canceled()) {
    in->user_interrupt = true;
    return;
  }
  if (watch == nullptr) return;
  const bool mip = type == kCallbackMipInterrupt;
  if (mip && out == nullptr) return;
  // Set both ways: HiGHS keeps the last answer, and a restart asks it again.
  in->user_interrupt = !watch->goesOn(mip ? out->mip_dual_bound : kHighsInf);
}

}  // namespace

Solver highsSolver(double seed, Session* session, double cutLeastMs) {
  return [seed, session, cutLeastMs](const Model& model, const Limits& limits) -> SolveResult {
    try {
      const HighsInt cols = static_cast<HighsInt>(model.colCost.size());
      const HighsInt rows = static_cast<HighsInt>(model.rowLower.size());
      HighsLp lp;
      lp.num_col_ = cols;
      lp.num_row_ = rows;
      lp.sense_ = ObjSense::kMaximize;
      lp.col_cost_ = model.colCost;
      lp.col_lower_ = model.colLower;
      lp.col_upper_ = model.colUpper;
      lp.row_lower_ = model.rowLower;
      lp.row_upper_ = model.rowUpper;
      lp.a_matrix_.format_ = MatrixFormat::kRowwise;
      lp.a_matrix_.num_col_ = cols;
      lp.a_matrix_.num_row_ = rows;
      lp.a_matrix_.start_.assign(model.rowStart.begin(), model.rowStart.end());
      lp.a_matrix_.index_.assign(model.rowIndex.begin(), model.rowIndex.end());
      lp.a_matrix_.value_ = model.rowValue;
      lp.integrality_.resize(cols);
      for (HighsInt j = 0; j < cols; ++j)
        lp.integrality_[j] =
            model.integer[j] == 1 ? HighsVarType::kInteger : HighsVarType::kContinuous;
      // A row with no column of the model (a recalculation's cause solve
      // asking for a game no column can give) is plainly infeasible.
      for (const int col : model.rowIndex)
        if (col < 0) return {SolveStatus::Infeasible, 0, {}};
      // A solve under a session pauses at its deadline; a cause's stops at its
      // limit.
      const bool pausable = session != nullptr && limits.stage != Stage::Cause;
      Watch watch;
      watch.session = session;
      watch.limits = &limits;
      Highs highs;
      highs.setOptionValue("output_flag", false);
      highs.setOptionValue("threads", 1);
      highs.setOptionValue("random_seed",
                           static_cast<HighsInt>(std::max(0.0, std::min(seed, 2147483647.0))));
      highs.setOptionValue("mip_rel_gap", 0.0);
      highs.setOptionValue("time_limit", std::max(0.001, limits.seconds));
      if (highs.passModel(lp) == HighsStatus::kError) return {SolveStatus::Error, 0, {}};
      HighsSolution start;
      start.col_value = model.start;
      if (!model.start.empty() && highs.setSolution(start) == HighsStatus::kError)
        return {SolveStatus::Error, 0, {}};
      if (pausable) {
        session->startSolve();
        watch.highs = &highs;
        watch.cutLeastMs = cutLeastMs;
        watch.begin();
        const auto games = std::min(model.start.size(), static_cast<size_t>(limits.gameColumns));
        const auto placed = std::count_if(model.start.begin(),
                                          model.start.begin() + static_cast<std::ptrdiff_t>(games),
                                          [](double chosen) { return chosen > 0.5; });
        if (placed > 0) watch.best = static_cast<int>(placed);
      }
      // Cancel reaches the solve wherever it is: branch and bound, or an LP
      // by either method. Read on this thread, which runs the solve.
      highs.setCallback(onCallback, pausable ? &watch : nullptr);
      for (const HighsCallbackType type :
           {kCallbackMipInterrupt, kCallbackSimplexInterrupt, kCallbackIpmInterrupt})
        highs.startCallback(type);
      if (pausable) highs.startCallback(kCallbackMipImprovingSolution);
      int runs = 1;
      highs.run();
      // Stopped at HiGHS's limit with no check to pause at, in its presolve, it
      // is asked now.
      while (pausable && !canceled() &&
             (watch.restart || (highs.getModelStatus() == HighsModelStatus::kTimeLimit &&
                                !watch.timedOut && (watch.goesOn(kHighsInf) || watch.restart)))) {
        if (watch.best && highs.getSolution().value_valid) start = highs.getSolution();
        watch.giveBack();
        if (!start.col_value.empty() && highs.setSolution(start) == HighsStatus::kError)
          return {SolveStatus::Error, 0, {}};
        watch.begin();
        ++runs;
        highs.run();
      }
      auto placed = [&runs](double objective, std::vector<double> columns, bool proven) {
        return SolveResult{SolveStatus::Optimal, objective, std::move(columns), proven, runs};
      };
      const HighsModelStatus status = highs.getModelStatus();
      if (status == HighsModelStatus::kOptimal)
        return placed(highs.getInfo().objective_function_value, highs.getSolution().col_value,
                      true);
      // Stopped at the time limit with its incumbent: a schedule, not
      // proven the best. A solve with a start has one from its first moment.
      const bool started = !model.start.empty() && status == HighsModelStatus::kTimeLimit;
      // One stopped in its presolve answers with the start itself.
      if (watch.used && !highs.getSolution().value_valid && !start.col_value.empty()) {
        double objective = 0;
        for (HighsInt j = 0; j < cols; ++j) objective += model.colCost[j] * start.col_value[j];
        return placed(objective, start.col_value, false);
      }
      if ((watch.used || started) && highs.getSolution().value_valid)
        return placed(highs.getInfo().objective_function_value, highs.getSolution().col_value,
                      false);
      // The targets bound the objective, so these models are never
      // unbounded: presolve's "unbounded or infeasible" is infeasible.
      if (status == HighsModelStatus::kInfeasible ||
          status == HighsModelStatus::kUnboundedOrInfeasible)
        return {SolveStatus::Infeasible, 0, {}};
      if (status == HighsModelStatus::kTimeLimit || watch.timedOut)
        return {SolveStatus::TimeLimit, 0, {}};
      return {SolveStatus::Error, 0, {}};
    } catch (...) {
      return {SolveStatus::Error, 0, {}};
    }
  };
}

std::optional<TargetModel> targetModel(const RunContext& context, int64_t maxColumns) {
  if (context.hasRequired || context.divisions.empty()) return std::nullopt;
  const std::vector<Spec> specs = targetSpecs(context);
  const std::vector<GroupSpec> groups = groupSpecs(context);
  std::vector<Bound> bounds;
  for (const Spec& spec : specs)
    bounds.push_back({std::min(spec.floor, spec.starting), spec.starting, spec.starting});
  BuildArgs args;
  args.bounds = &bounds;
  args.groups = &groups;
  int64_t columns = 0;
  std::optional<Built> built = buildModel(context, specs, args, maxColumns, columns);
  if (!built) return std::nullopt;
  return TargetModel{std::move(built->model), built->targetCol};
}

Settlement exactSettle(const RunContext& context, const Solver& solve,
                       const ExactOptions& options) {
  const Clock clock(options);
  if (context.hasRequired) return settleRequired(context, solve, options, clock);
  Settlement settlement;
  if (context.divisions.empty()) return settlement;
  Session* session = options.session;
  Phases phases(session, "model");
  const std::vector<Spec> specs = targetSpecs(context);
  const std::vector<GroupSpec> groups = groupSpecs(context);
  const double deadline = clock.now() + options.deadlineMs;
  // Whether every target and placement solve was proven, not stopped at the
  // time limit with its incumbent.
  bool proven = true;
  // The most games at every division's floor settles the targets and places
  // them in one solve, which ends the step it is reached from: the targets,
  // or the placement when no lowering lets it through.
  auto floors = [&] {
    Settlement settled =
        mostAtFloors(context, specs, groups, solve, deadline, clock, options, !proven, phases);
    phases.endRunning();
    return settled;
  };

  // The targets: as many games for every team as fit together.
  std::vector<Bound> bounds;
  for (const Spec& spec : specs)
    bounds.push_back({std::min(spec.floor, spec.starting), spec.starting, spec.starting});
  BuildArgs args;
  args.bounds = &bounds;
  args.groups = &groups;
  Built first = mustBuild(context, specs, args, options.maxColumns);
  phases.next("model", sizeOf(first), "targets");
  const SolveResult settled = runSampled(context, specs, args, first, solve, deadline, clock,
                                         Stage::Targets, options);
  if (settled.status == SolveStatus::Infeasible) return floors();
  if (settled.status != SolveStatus::Optimal) broken(settled, "targets");
  proven = proven && settled.proven;
  std::vector<int> targets;
  for (size_t s = 0; s < specs.size(); ++s) targets.push_back(value(settled, first.targetCol[s]));
  phases.next("targets", {}, "placement");

  // The placement at those targets, with the pair caps they allow.
  auto boundsAt = [&](const std::vector<int>& at) {
    std::vector<Bound> out;
    for (size_t s = 0; s < specs.size(); ++s)
      out.push_back({at[s], at[s], at[s]});
    return out;
  };
  std::optional<Built> placedModel;
  SolveResult placed;
  auto place = [&](const std::vector<int>& at) {
    const std::vector<Bound> fixed = boundsAt(at);
    BuildArgs placing;
    placing.bounds = &fixed;
    placing.groups = &groups;
    Built built = mustBuild(context, specs, placing, options.maxColumns);
    SolveResult result = runSampled(context, specs, placing, built, solve, deadline, clock,
                                    Stage::Placement, options);
    return std::make_pair(std::move(built), std::move(result));
  };
  // With no division's pair cap tightened, the first answer is already the
  // placement, and is not solved again.
  bool done = true;
  for (size_t s = 0; s < specs.size(); ++s)
    if (pairCap(specs[s], targets[s]) != pairCap(specs[s], specs[s].starting)) done = false;
  if (done) {
    placedModel = first;
    placed = settled;
  }
  // Set when `targets` is a lone trial already found infeasible.
  bool knownInfeasible = false;
  while (!placedModel) {
    if (!knownInfeasible) {
      auto [built, result] = place(targets);
      if (result.status == SolveStatus::Optimal) {
        placedModel = std::move(built);
        placed = std::move(result);
        break;
      }
      if (result.status != SolveStatus::Infeasible) broken(result, "placement");
    }
    knownInfeasible = false;
    // Only the pair caps changed, so a division they tightened is to blame.
    // Each is lowered alone, in run order, and the first that lets the
    // placement through is kept; when none does alone, the first stays
    // lowered and the rest are tried again.
    std::vector<size_t> tightened;
    for (size_t s = 0; s < specs.size(); ++s)
      if (targets[s] > specs[s].floor &&
          pairCap(specs[s], targets[s]) < pairCap(specs[s], specs[s].starting))
        tightened.push_back(s);
    if (tightened.empty()) return floors();
    auto lower = [&](const std::vector<int>& at, size_t s) {
      Targets lowered{at[s]};
      lowerTargets(context, *specs[s].division, lowered);
      std::vector<int> out = at;
      out[s] = lowered.regular;
      return out;
    };
    if (tightened.size() > 1)
      for (const size_t s : tightened) {
        const std::vector<int> trial = lower(targets, s);
        auto [built, result] = place(trial);
        if (result.status == SolveStatus::Optimal) {
          targets = trial;
          placedModel = std::move(built);
          placed = std::move(result);
          break;
        }
        if (result.status != SolveStatus::Infeasible) broken(result, "placement");
      }
    if (placedModel) break;
    targets = lower(targets, tightened.front());
    // That was the first lone trial: no need to solve it again.
    knownInfeasible = tightened.size() > 1;
  }
  proven = proven && placed.proven;
  settlement.provenOptimal = proven;

  for (size_t s = 0; s < specs.size(); ++s) settlement.targets.push_back({targets[s]});
  for (size_t s = 0; s < specs.size(); ++s)
    if (targets[s] < specs[s].starting) settlement.lowered = true;

  struct Short {
    size_t s;
    GameKind kind;
    int up;
  };
  std::vector<Short> shortCounts;
  for (size_t s = 0; s < specs.size(); ++s) {
    if (specs[s].active.empty()) continue;
    const Targets requested = requestedTargets(*specs[s].division);
    if (targets[s] < requested.regular)
      if (const auto up = nextUp(context, specs[s], targets[s]))
        shortCounts.push_back({s, GameKind::Regular, *up});
  }
  const double budgetEnd = clock.now() + options.causeBudgetMs;
  if (proven)
    refine(context, specs, *placedModel, placed, solve, budgetEnd, shortCounts.size(), clock,
           session, phases);
  settlementOf(context, specs, *placedModel, placed, settlement);
  phases.end("placement");
  std::vector<int> crossovers;
  for (const int col : placedModel->crossoverCol) crossovers.push_back(value(placed, col));

  // The causes: one count higher, with one rule left out at a time. Each
  // short count gets an even share of the time they have; a count not
  // proven the best is short by the time limit, and is not solved.
  for (size_t k = 0; k < shortCounts.size(); ++k) {
    const Short& entry = shortCounts[k];
    const Targets requested = requestedTargets(*specs[entry.s].division);
    const int asked = requested.regular;
    const int division = specs[entry.s].division->index;
    if (!proven) {
      settlement.causes[{division, entry.kind}] =
          Cause{division, entry.kind, Rule::TimeLimit, -1, asked};
      continue;
    }
    Phases cause(session, "cause", divisionOf(specs[entry.s]));
    const double until = causeUntil(clock, session, budgetEnd, k, shortCounts.size());
    std::vector<Bound> up;
    for (size_t o = 0; o < specs.size(); ++o) {
      const int regular = o == entry.s ? entry.up : targets[o];
      up.push_back({regular, regular, regular});
    }
    BuildArgs more;
    more.bounds = &up;
    more.groups = &groups;
    more.crossovers = &crossovers;
    if (const auto found = causeOf(context, specs, entry.s, entry.kind, asked, more, solve, until,
                                   clock, options.maxColumns))
      settlement.causes[{division, entry.kind}] = *found;
    cause.end("cause", divisionOf(specs[entry.s]));
  }
  return settlement;
}

}  // namespace teamstation::scheduler
