#include "PracticeModel.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <limits>
#include <map>
#include <numeric>
#include <optional>
#include <set>
#include <tuple>

#include "Highs.h"

namespace teamstation::scheduler {

namespace {

// The stages, in order: the count, the bookings, a stage for each level, the
// preferred times and the habits.
constexpr int kCount = 0;
constexpr int kBooked = 1;
constexpr int kFirstLevel = 2;

int preferenceStage(int levels) { return kFirstLevel + levels; }
int habitStage(int levels) { return kFirstLevel + levels + 1; }

// At most this many practices move to make room for one.
constexpr size_t kMoved = 2;

bool overlap(const PracticeSlot& a, const PracticeSlot& b) {
  return a.start < b.end && b.start < a.end;
}

// A week's placement as it is made: who is in each slot, which slots each
// field has open, each team's days and each head coach's slots.
class Board {
 public:
  explicit Board(const PracticeWeek& week)
      : week_(&week), plan_(week.demands.size()), teams_(week.slots.size(), 0) {}

  const PracticePlan& plan() const { return plan_; }
  int placed(size_t demand) const { return static_cast<int>(plan_[demand].size()); }
  const PracticeChoice& choice(size_t demand, int index) const {
    return week_->demands[demand].choices[index];
  }
  const PracticeSlot& slotOf(size_t demand, int index) const {
    return week_->slots[choice(demand, index).slot];
  }

  // Whether a team placed here shares the slot.
  bool shares(size_t demand, int index) const {
    const int slot = choice(demand, index).slot;
    return week_->slots[slot].joined || teams_[slot] > 0;
  }

  bool can(size_t demand, int index) const {
    const PracticeDemand& wants = week_->demands[demand];
    const PracticeChoice& taken = wants.choices[index];
    const PracticeSlot& slot = week_->slots[taken.slot];
    if (placed(demand) >= wants.wanted || teams_[taken.slot] >= slot.room) return false;
    for (const int day : taken.days)
      if (days_.count({wants.team, day}) > 0) return false;
    if (!slot.joined && teams_[taken.slot] == 0) {
      const auto open = open_.find(slot.field);
      if (open != open_.end())
        for (const int other : open->second)
          if (overlap(week_->slots[other], slot)) return false;
    }
    if (wants.coach >= 0) {
      const auto held = coaches_.find(wants.coach);
      if (held != coaches_.end())
        for (const int other : held->second)
          if (other != taken.slot && overlap(week_->slots[other], slot)) return false;
    }
    return true;
  }

  void take(size_t demand, int index) {
    const PracticeDemand& wants = week_->demands[demand];
    const PracticeChoice& taken = wants.choices[index];
    const PracticeSlot& slot = week_->slots[taken.slot];
    plan_[demand].push_back(index);
    for (const int day : taken.days) days_.insert({wants.team, day});
    if (teams_[taken.slot]++ == 0 && !slot.joined) open_[slot.field].insert(taken.slot);
    if (wants.coach >= 0) coaches_[wants.coach].insert(taken.slot);
  }

  void drop(size_t demand, int index) {
    const PracticeDemand& wants = week_->demands[demand];
    const PracticeChoice& taken = wants.choices[index];
    std::vector<int>& chosen = plan_[demand];
    const auto at = std::find(chosen.begin(), chosen.end(), index);
    if (at == chosen.end()) throw Failure("broken", "A practice left a slot it did not have");
    chosen.erase(at);
    for (const int day : taken.days) days_.erase({wants.team, day});
    if (--teams_[taken.slot] == 0) open_[week_->slots[taken.slot].field].erase(taken.slot);
    if (wants.coach >= 0) {
      std::multiset<int>& held = coaches_[wants.coach];
      held.erase(held.find(taken.slot));
    }
  }

 private:
  const PracticeWeek* week_;
  PracticePlan plan_;
  std::vector<int> teams_;
  std::set<std::pair<int, int>> days_;
  std::map<int, std::set<int>> open_;
  std::map<int, std::multiset<int>> coaches_;
};

// A row of the model, as its columns and their values.
using Terms = std::vector<std::pair<int, double>>;

void addRow(Model& model, double lower, double upper, const Terms& terms) {
  for (const auto& [col, value] : terms) {
    model.rowIndex.push_back(col);
    model.rowValue.push_back(value);
  }
  model.rowStart.push_back(static_cast<int>(model.rowIndex.size()));
  model.rowLower.push_back(lower);
  model.rowUpper.push_back(upper);
}

int addColumn(Model& model, bool integer) {
  model.colCost.push_back(0);
  model.colLower.push_back(0);
  model.colUpper.push_back(1);
  model.integer.push_back(integer ? 1 : 0);
  return static_cast<int>(model.colCost.size()) - 1;
}

constexpr double kNoLimit = std::numeric_limits<double>::infinity();

// At most one of these slots at any time, each with the column that takes
// it. The slots running at a slot's start all overlap there, and every set
// that overlaps does so at one of their starts, so those rows are enough; one
// whose slots all run on to the next start is part of that start's row.
void addOneAtATime(Model& model, const std::vector<PracticeSlot>& slots,
                   std::vector<std::pair<int, int>> taken) {
  std::sort(taken.begin(), taken.end(), [&slots](const auto& a, const auto& b) {
    return std::tie(slots[a.first].start, a) < std::tie(slots[b.first].start, b);
  });
  std::vector<std::pair<int, int>> running;
  for (size_t i = 0; i < taken.size();) {
    const Instant start = slots[taken[i].first].start;
    running.erase(std::remove_if(running.begin(), running.end(),
                                 [&](const auto& each) { return slots[each.first].end <= start; }),
                  running.end());
    for (; i < taken.size() && slots[taken[i].first].start == start; ++i)
      running.push_back(taken[i]);
    if (running.size() < 2) continue;
    if (i < taken.size()) {
      const Instant next = slots[taken[i].first].start;
      if (std::all_of(running.begin(), running.end(),
                      [&](const auto& each) { return slots[each.first].end > next; }))
        continue;
    }
    Terms terms;
    for (const auto& each : running) terms.emplace_back(each.second, 1);
    addRow(model, -kNoLimit, 1, terms);
  }
}

// The week's model without an objective: `x` for each choice of each demand,
// `open` for each slot that takes a field's time, and `held` for a head
// coach's slot that two of the coach's teams may share.
struct WeekModel {
  Model model;
  std::vector<std::vector<int>> x;
  std::vector<int> open;
  struct Held {
    int coach;
    int slot;
    int col;
  };
  std::vector<Held> held;
};

WeekModel weekModel(const PracticeWeek& week) {
  WeekModel built;
  Model& model = built.model;
  model.rowStart.push_back(0);
  std::vector<std::vector<int>> inSlot(week.slots.size());
  std::map<std::pair<int, int>, std::vector<int>> onDay;
  // Each coach's columns in each slot, and the coach's teams.
  std::map<int, std::map<int, std::vector<int>>> ofCoach;
  std::map<int, std::set<int>> teamsOf;
  for (const PracticeDemand& demand : week.demands) {
    std::vector<int>& cols = built.x.emplace_back();
    Terms wanted;
    for (const PracticeChoice& choice : demand.choices) {
      const int col = addColumn(model, true);
      cols.push_back(col);
      wanted.emplace_back(col, 1);
      inSlot[choice.slot].push_back(col);
      for (const int day : choice.days) onDay[{demand.team, day}].push_back(col);
      if (demand.coach >= 0) ofCoach[demand.coach][choice.slot].push_back(col);
    }
    if (demand.coach >= 0) teamsOf[demand.coach].insert(demand.team);
    if (static_cast<int>(wanted.size()) > demand.wanted)
      addRow(model, -kNoLimit, demand.wanted, wanted);
  }
  for (const auto& [day, cols] : onDay) {
    if (cols.size() < 2) continue;
    Terms terms;
    for (const int col : cols) terms.emplace_back(col, 1);
    addRow(model, -kNoLimit, 1, terms);
  }
  std::map<int, std::vector<std::pair<int, int>>> onField;
  built.open.assign(week.slots.size(), -1);
  for (size_t s = 0; s < week.slots.size(); ++s) {
    const PracticeSlot& slot = week.slots[s];
    if (inSlot[s].empty()) continue;
    Terms teams;
    for (const int col : inSlot[s]) teams.emplace_back(col, 1);
    if (slot.joined) {
      if (static_cast<int>(teams.size()) > slot.room) addRow(model, -kNoLimit, slot.room, teams);
      continue;
    }
    const int open = built.open[s] = addColumn(model, true);
    onField[slot.field].emplace_back(static_cast<int>(s), open);
    teams.emplace_back(open, -1);
    if (slot.room == 1) {
      addRow(model, 0, 0, teams);
      continue;
    }
    // Open only with a team in it, and with no more than its room; each
    // team's own row makes the relaxation tight.
    addRow(model, 0, kNoLimit, teams);
    teams.back().second = -slot.room;
    addRow(model, -kNoLimit, 0, teams);
    for (const int col : inSlot[s]) addRow(model, -kNoLimit, 0, {{col, 1}, {open, -1}});
  }
  for (const auto& [field, taken] : onField) addOneAtATime(model, week.slots, taken);
  for (const auto& [coach, slots] : ofCoach) {
    if (teamsOf[coach].size() < 2) continue;
    std::vector<std::pair<int, int>> taken;
    for (const auto& [slot, cols] : slots) {
      if (cols.size() == 1) {
        taken.emplace_back(slot, cols.front());
        continue;
      }
      const int held = addColumn(model, false);
      built.held.push_back({coach, slot, held});
      for (const int col : cols) addRow(model, -kNoLimit, 0, {{col, 1}, {held, -1}});
      taken.emplace_back(slot, held);
    }
    addOneAtATime(model, week.slots, std::move(taken));
  }
  return built;
}

class Placer {
 public:
  Placer(const PracticeWeek& week, const Solver& solve, std::function<double()> now)
      : week_(week), solve_(solve), now_(std::move(now)), board_(week) {}

  PracticeAnswer run() {
    const double started = now_();
    // A week carried on was improved by its earlier solves.
    bool improved = !week_.start.empty();
    if (improved) {
      fill(week_.start);
    } else {
      placeInTurn();
      improved = makeRoom(started);
    }
    PracticeAnswer answer;
    const int stages = practiceStages(week_.levels);
    for (int stage = week_.stage; stage < stages; ++stage) {
      throwIfCanceled();
      if (stage == preferenceStage(week_.levels) && improved) giveTurns();
      if (value(stage) >= bound(stage)) continue;
      const double left = week_.limitMs - (now_() - started);
      bool settled = false;
      if (left > 0) {
        ++answer.solves;
        const SolveResult result = solve_(modelFor(stage), Limits(left / 1000));
        throwIfCanceled();
        if (result.status != SolveStatus::Optimal)
          throw Failure("broken", "The practice solver stopped without an answer");
        // Only a better answer replaces the week as placed, so equal ones
        // keep the week's turn.
        const Board before = board_;
        take(result);
        if (value(stage) > valueOf(before, stage))
          improved = true;
        else
          board_ = before;
        settled = result.proven;
      }
      if (!settled) {
        answer.stage = stage;
        answer.limited = true;
        answer.chosen = board_.plan();
        return answer;
      }
    }
    if (improved) moveEarlier();
    answer.stage = stages;
    answer.chosen = board_.plan();
    return answer;
  }

 private:
  int64_t value(int stage) const { return valueOf(board_, stage); }

  // What a stage counts, higher for better.
  int64_t valueOf(const Board& board, int stage) const {
    int64_t total = 0;
    std::vector<int> teams(week_.slots.size(), 0);
    for (size_t d = 0; d < week_.demands.size(); ++d)
      for (const int index : board.plan()[d]) {
        total += gain(stage, d, index);
        ++teams[board.choice(d, index).slot];
      }
    if (stage == habitStage(week_.levels))
      for (size_t s = 0; s < teams.size(); ++s)
        total -= shareCost() * (week_.slots[s].joined ? teams[s] : std::max(0, teams[s] - 1));
    return total;
  }

  // What one placement adds to a stage, sharing apart.
  int64_t gain(int stage, size_t demand, int index) const {
    const PracticeChoice& choice = week_.demands[demand].choices[index];
    const PracticeSlot& slot = week_.slots[choice.slot];
    if (stage == kCount) return 1;
    if (stage == kBooked) return slot.soft ? -1 : 0;
    if (stage == preferenceStage(week_.levels)) return -choice.preference;
    if (stage == habitStage(week_.levels)) return -choice.habit;
    return slot.level >= 0 && slot.level <= stage - kFirstLevel ? 1 : 0;
  }

  // One more team sharing a slot costs more than every habit together.
  int64_t shareCost() const {
    int64_t cost = 1;
    for (size_t d = 0; d < week_.demands.size(); ++d) {
      int most = 0;
      for (const PracticeChoice& choice : week_.demands[d].choices)
        most = std::max(most, choice.habit);
      cost += static_cast<int64_t>(most) * board_.placed(d);
    }
    return cost;
  }

  // No placement does better: each demand's best days alone, as if no other
  // team wanted them. After the levels each demand's count is held.
  int64_t bound(int stage) const {
    if (stage == kBooked) return 0;
    const bool counted = stage >= preferenceStage(week_.levels);
    int64_t total = 0;
    for (size_t d = 0; d < week_.demands.size(); ++d) {
      const PracticeDemand& demand = week_.demands[d];
      std::map<int, int64_t> best;
      for (size_t c = 0; c < demand.choices.size(); ++c) {
        const int64_t gained = gain(stage, d, static_cast<int>(c));
        const auto [day, fresh] = best.try_emplace(demand.choices[c].days.front(), gained);
        if (!fresh) day->second = std::max(day->second, gained);
      }
      std::vector<int64_t> gains;
      for (const auto& [day, gained] : best) gains.push_back(gained);
      std::sort(gains.rbegin(), gains.rend());
      const size_t most = counted ? board_.placed(d) : demand.wanted;
      total = std::accumulate(gains.begin(), gains.begin() + std::min(most, gains.size()), total);
    }
    return stage == kCount || counted ? total : std::min(total, value(kCount));
  }

  // The stage's model: its objective, what the stages before it settled as
  // equality rows, and the week as placed to start from.
  Model modelFor(int stage) {
    if (!built_) built_ = weekModel(week_);
    Model model = built_->model;
    const auto each = [this](const std::function<void(size_t, int, int)>& visit) {
      for (size_t d = 0; d < week_.demands.size(); ++d)
        for (size_t c = 0; c < week_.demands[d].choices.size(); ++c)
          visit(d, static_cast<int>(c), built_->x[d][c]);
    };
    for (int settled = 0; settled < stage; ++settled) {
      Terms terms;
      each([&](size_t d, int c, int col) {
        if (const int64_t gained = gain(settled, d, c); gained != 0)
          terms.emplace_back(col, static_cast<double>(gained));
      });
      const double held = static_cast<double>(value(settled));
      if (!terms.empty()) addRow(model, held, held, terms);
    }
    // Which teams are short is settled with the levels: a time nobody
    // prefers must not cost a team its practice.
    if (stage >= preferenceStage(week_.levels))
      for (size_t d = 0; d < week_.demands.size(); ++d) {
        Terms terms;
        for (const int col : built_->x[d]) terms.emplace_back(col, 1);
        if (!terms.empty()) addRow(model, board_.placed(d), board_.placed(d), terms);
      }
    const double share = stage == habitStage(week_.levels) ? static_cast<double>(shareCost()) : 0;
    each([&](size_t d, int c, int col) {
      model.colCost[col] = static_cast<double>(gain(stage, d, c)) - share;
    });
    for (const int col : built_->open)
      if (col >= 0) model.colCost[col] = share;
    model.start.assign(model.colCost.size(), 0);
    std::set<std::pair<int, int>> coached;
    for (size_t d = 0; d < week_.demands.size(); ++d)
      for (const int index : board_.plan()[d]) {
        const int slot = board_.choice(d, index).slot;
        model.start[built_->x[d][index]] = 1;
        if (built_->open[slot] >= 0) model.start[built_->open[slot]] = 1;
        coached.insert({week_.demands[d].coach, slot});
      }
    for (const WeekModel::Held& held : built_->held)
      if (coached.count({held.coach, held.slot}) > 0) model.start[held.col] = 1;
    return model;
  }

  void take(const SolveResult& result) {
    PracticePlan plan(week_.demands.size());
    for (size_t d = 0; d < plan.size(); ++d)
      for (size_t c = 0; c < built_->x[d].size(); ++c)
        if (result.colValue[built_->x[d][c]] > 0.5) plan[d].push_back(static_cast<int>(c));
    fill(plan);
  }

  void fill(const PracticePlan& plan) {
    board_ = Board(week_);
    for (size_t d = 0; d < plan.size(); ++d)
      for (const int index : plan[d]) {
        if (!board_.can(d, index))
          throw Failure("broken", "The practice solver broke a rule of the week");
        board_.take(d, index);
      }
  }

  int levelOf(size_t demand, int index) const {
    const int level = board_.slotOf(demand, index).level;
    return level < 0 ? week_.levels : level;
  }

  // The week to start from: each team in turn, those with fewer times to
  // choose from first, takes the best left by the stages' own order.
  void placeInTurn() {
    std::vector<size_t> order(week_.demands.size());
    std::iota(order.begin(), order.end(), size_t{0});
    std::stable_sort(order.begin(), order.end(), [this](size_t a, size_t b) {
      return week_.demands[a].choices.size() < week_.demands[b].choices.size();
    });
    for (const size_t d : order)
      while (board_.placed(d) < week_.demands[d].wanted) {
        const int best = bestOf(d);
        if (best < 0) break;
        board_.take(d, best);
      }
  }

  // What placing a demand there adds to each stage before the habits.
  using Gains = std::vector<int64_t>;
  void add(Gains& gains, size_t demand, int index, int64_t sign) const {
    for (size_t stage = 0; stage < gains.size(); ++stage)
      gains[stage] += sign * gain(static_cast<int>(stage), demand, index);
  }

  // A week placed in turn misses its best by a few practices that another's
  // move makes room for, which a solve takes seconds to find: each practice
  // takes a better slot, and those in its way their next best, where the
  // stages gain by it. Whether anything moved. Out of time, the week is left
  // as it is.
  bool makeRoom(double started) {
    bool moved = false;
    for (bool again = true; again;) {
      again = false;
      for (size_t d = 0; d < week_.demands.size(); ++d) {
        throwIfCanceled();
        if (now_() - started >= week_.limitMs) return moved || again;
        const std::vector<int> held = board_.plan()[d];
        for (const int from : held) {
          // Moving one can have moved the team's next: its new slot has its
          // turn on the next pass.
          const std::vector<int>& now = board_.plan()[d];
          if (std::find(now.begin(), now.end(), from) != now.end())
            again = bettered(d, from) || again;
        }
        while (board_.placed(d) < week_.demands[d].wanted && bettered(d, -1)) again = true;
      }
      moved = moved || again;
    }
    return moved;
  }

  // Moves a demand's practice, or places one more of it when `from` is -1.
  bool bettered(size_t d, int from) {
    const size_t stages = static_cast<size_t>(habitStage(week_.levels));
    Gains without(stages, 0);
    if (from >= 0) {
      add(without, d, from, -1);
      board_.drop(d, from);
    }
    const Gains none(stages, 0);
    for (int to = 0; to < static_cast<int>(week_.demands[d].choices.size()); ++to) {
      Gains gains = without;
      add(gains, d, to, 1);
      if (gains <= none) continue;
      const std::vector<std::pair<size_t, int>> others = inTheWay(d, to);
      if (others.size() > kMoved) continue;
      for (const auto& [other, index] : others) {
        board_.drop(other, index);
        add(gains, other, index, -1);
      }
      std::vector<std::pair<size_t, int>> placed;
      if (board_.can(d, to)) {
        board_.take(d, to);
        placed.emplace_back(d, to);
        for (const auto& [other, index] : others) {
          const int next = bestOf(other);
          if (next < 0) continue;
          board_.take(other, next);
          placed.emplace_back(other, next);
          add(gains, other, next, 1);
        }
        if (gains > none) return true;
      }
      for (const auto& [other, index] : placed) board_.drop(other, index);
      for (const auto& [other, index] : others) board_.take(other, index);
    }
    if (from >= 0) board_.take(d, from);
    return false;
  }

  // The practices that keep a demand out of a choice: those of its field, its
  // team's day or its head coach's time.
  std::vector<std::pair<size_t, int>> inTheWay(size_t d, int to) const {
    const PracticeDemand& wants = week_.demands[d];
    const PracticeChoice& taken = wants.choices[to];
    const PracticeSlot& slot = week_.slots[taken.slot];
    std::vector<std::pair<size_t, int>> found;
    for (size_t other = 0; other < week_.demands.size(); ++other)
      for (const int index : board_.plan()[other]) {
        const PracticeChoice& held = board_.choice(other, index);
        const PracticeSlot& its = week_.slots[held.slot];
        const bool same = held.slot == taken.slot;
        const bool full = same && slot.room == 1;
        const bool field = !same && !slot.joined && !its.joined && its.field == slot.field &&
                           overlap(its, slot);
        const bool coach = !same && wants.coach >= 0 &&
                           week_.demands[other].coach == wants.coach && overlap(its, slot);
        bool day = false;
        if (week_.demands[other].team == wants.team)
          for (size_t zone = 0; zone < taken.days.size(); ++zone)
            day = day || held.days[zone] == taken.days[zone];
        if (full || field || coach || day) found.emplace_back(other, index);
        if (found.size() > kMoved) return found;
      }
    return found;
  }

  // The best choice left to a demand by the stages' own order, or -1.
  int bestOf(size_t d) const {
    int best = -1;
    std::tuple<bool, int, int, bool, int> bestCost;
    for (int index = 0; index < static_cast<int>(week_.demands[d].choices.size()); ++index) {
      if (!board_.can(d, index)) continue;
      const PracticeChoice& choice = board_.choice(d, index);
      const std::tuple<bool, int, int, bool, int> cost{
          board_.slotOf(d, index).soft, levelOf(d, index), choice.preference,
          board_.shares(d, index), choice.habit};
      if (best >= 0 && cost >= bestCost) continue;
      best = index;
      bestCost = cost;
    }
    return best;
  }

  // A solve that placed more says nothing of who is left short, and would
  // leave the same team short each week. A short team takes a practice of
  // one that has two more, or of one that has one more and a later turn,
  // where it costs neither a booking nor a level.
  void giveTurns() {
    for (bool moved = true; moved;) {
      moved = false;
      for (size_t d = 0; d < week_.demands.size(); ++d)
        while (board_.placed(d) < week_.demands[d].wanted && takeTurn(d)) moved = true;
    }
  }

  bool takeTurn(size_t d) {
    for (size_t other = week_.demands.size(); other-- > 0;) {
      const int ahead = board_.placed(other) - board_.placed(d);
      if (other == d || ahead < 1 || (ahead == 1 && other < d)) continue;
      const std::vector<int> held = board_.plan()[other];
      for (const int given : held) {
        const bool soft = board_.slotOf(other, given).soft;
        const int level = levelOf(other, given);
        board_.drop(other, given);
        for (size_t c = 0; c < week_.demands[d].choices.size(); ++c) {
          const int index = static_cast<int>(c);
          if (board_.slotOf(d, index).soft != soft || levelOf(d, index) != level ||
              !board_.can(d, index))
            continue;
          board_.take(d, index);
          return true;
        }
        board_.take(other, given);
      }
    }
    return false;
  }

  // Of placements that tie, the solver's is any: each practice moves to the
  // earliest slot of the week that is as good by every stage.
  void moveEarlier() {
    for (size_t d = 0; d < week_.demands.size(); ++d) {
      const std::vector<int> held = board_.plan()[d];
      for (const int from : held) {
        const int level = levelOf(d, from);
        const bool soft = board_.slotOf(d, from).soft;
        const PracticeChoice& old = board_.choice(d, from);
        board_.drop(d, from);
        const bool shared = board_.shares(d, from);
        int to = from;
        for (int index = 0; index < from; ++index) {
          const PracticeChoice& choice = board_.choice(d, index);
          if (board_.slotOf(d, index).soft == soft && levelOf(d, index) == level &&
              choice.preference == old.preference && choice.habit == old.habit &&
              board_.shares(d, index) == shared && board_.can(d, index)) {
            to = index;
            break;
          }
        }
        board_.take(d, to);
      }
    }
  }

  const PracticeWeek& week_;
  const Solver& solve_;
  std::function<double()> now_;
  Board board_;
  std::optional<WeekModel> built_;
};

// ---------------------------------------------------------------- JSON

const json::Value& member(const json::Value& value, const char* name) {
  const json::Value* found = value.find(name);
  if (found == nullptr) throw json::Error(std::string("The week has no ") + name);
  return *found;
}

int whole(const json::Value& value) { return static_cast<int>(value.number); }

std::vector<int> wholes(const json::Value& list) {
  std::vector<int> out;
  for (const json::Value& each : list.array) out.push_back(whole(each));
  return out;
}

PracticeWeek readWeek(const std::string& request) {
  const json::Value root = json::parse(request);
  PracticeWeek week;
  week.levels = whole(member(root, "levels"));
  week.limitMs = member(root, "limitMs").number;
  for (const json::Value& each : member(root, "slots").array) {
    if (each.array.size() != 7) throw json::Error("A slot is not one the week reads");
    PracticeSlot slot;
    slot.field = whole(each.array[0]);
    slot.start = static_cast<Instant>(each.array[1].number);
    slot.end = static_cast<Instant>(each.array[2].number);
    slot.room = whole(each.array[3]);
    slot.joined = each.array[4].number != 0;
    slot.soft = each.array[5].number != 0;
    slot.level = whole(each.array[6]);
    week.slots.push_back(slot);
  }
  const int slots = static_cast<int>(week.slots.size());
  for (const json::Value& each : member(root, "demands").array) {
    PracticeDemand demand;
    demand.team = whole(member(each, "team"));
    demand.coach = whole(member(each, "coach"));
    demand.wanted = whole(member(each, "wanted"));
    const std::vector<int> taken = wholes(member(each, "slots"));
    const std::vector<int> preference = wholes(member(each, "preference"));
    const std::vector<int> habit = wholes(member(each, "habit"));
    std::vector<std::vector<int>> days;
    for (const json::Value& zone : member(each, "days").array) days.push_back(wholes(zone));
    const auto fits = [&taken](const std::vector<int>& list) {
      return list.size() == taken.size();
    };
    if (days.empty() || !fits(preference) || !fits(habit) ||
        !std::all_of(days.begin(), days.end(), fits))
      throw json::Error("A team's times are not ones the week reads");
    for (size_t c = 0; c < taken.size(); ++c) {
      if (taken[c] < 0 || taken[c] >= slots)
        throw json::Error("A team's slot is not one of the week's");
      PracticeChoice choice{taken[c], {}, preference[c], habit[c]};
      for (const std::vector<int>& zone : days) choice.days.push_back(zone[c]);
      demand.choices.push_back(std::move(choice));
    }
    week.demands.push_back(std::move(demand));
  }
  if (const json::Value* start = root.find("start")) {
    week.stage = whole(member(root, "stage"));
    for (const json::Value& each : start->array) week.start.push_back(wholes(each));
    if (week.start.size() != week.demands.size())
      throw json::Error("The week carried on is not this one");
    for (size_t d = 0; d < week.start.size(); ++d)
      for (const int index : week.start[d])
        if (index < 0 || index >= static_cast<int>(week.demands[d].choices.size()))
          throw json::Error("The week carried on is not this one");
  }
  return week;
}

std::string answerJson(const PracticeAnswer& answer) {
  json::Writer out;
  out.beginObject();
  out.key("kind").string("practices");
  out.key("chosen").beginArray();
  for (const std::vector<int>& chosen : answer.chosen) {
    out.beginArray();
    for (const int index : chosen) out.integer(index);
    out.endArray();
  }
  out.endArray();
  out.key("stage").integer(answer.stage);
  out.key("limited").boolean(answer.limited);
  out.key("solves").integer(answer.solves);
  out.endObject();
  return out.text();
}

std::string failed(const std::string& failure, const std::string& message) {
  json::Writer out;
  out.beginObject();
  out.key("kind").string("failure");
  out.key("failure").string(failure);
  out.key("message").string(message);
  out.endObject();
  return out.text();
}

}  // namespace

int practiceStages(int levels) { return habitStage(levels) + 1; }

PracticeAnswer placePractices(const PracticeWeek& week, const Solver& solve,
                              std::function<double()> now) {
  if (!now)
    now = [] {
      return std::chrono::duration<double, std::milli>(
                 std::chrono::steady_clock::now().time_since_epoch())
          .count();
    };
  return Placer(week, solve, std::move(now)).run();
}

std::string solvePracticeWeek(const std::string& request) {
  std::string out;
  try {
    out = answerJson(placePractices(readWeek(request), highsSolver(0)));
  } catch (const Failure& failure) {
    out = failed(failure.failure, failure.what());
  } catch (const std::exception& error) {
    out = failed("broken", error.what());
  }
  // HiGHS keeps a scheduler per thread; the next week may come on another.
  Highs::resetGlobalScheduler(true);
  return out;
}

std::string solvePracticeWeek(const std::string& request, const std::atomic<bool>& cancel) {
  const CancelScope scope(&cancel);
  return solvePracticeWeek(request);
}

}  // namespace teamstation::scheduler
