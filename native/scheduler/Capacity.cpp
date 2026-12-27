// Every cause computation of capacity.ts, answering structured causes that
// TypeScript words (capacity.ts `causeLine`).
#include <algorithm>
#include <limits>

#include "Engine.h"

namespace teamstation::scheduler {

namespace {

constexpr Instant kStep = 5 * kMinute;

Instant alignUp(Instant instant) { return -floorDiv(-instant, kStep) * kStep; }

struct Span {
  Instant start;
  Instant end;
};

// The time on a field held by bookings and other games. A soft booking's is
// open: the run may place a game over it.
std::vector<Span> fieldHolds(const RunContext& context, int field) {
  std::vector<Span> out;
  for (const Booking& booking : context.input->bookings)
    if (!booking.managerOnly && !booking.soft && booking.field == field)
      out.push_back({booking.start, booking.end});
  for (const FixedGame& game : context.input->fixed)
    if (game.field == field) out.push_back({game.start, game.end});
  return out;
}

std::vector<Matchup> requiredOf(const RunContext& context,
                                const DivisionContext& division) {
  std::vector<Matchup> out;
  for (const Matchup& matchup : context.required)
    if (matchup.divisionId == division.division->id) out.push_back(matchup);
  return out;
}

}  // namespace

Cause fieldTimeCause(const DivisionContext& division, GameKind kind, int requested) {
  return {division.index, kind, Rule::FieldTime, -1, requested};
}

Cause managerCause(const DivisionContext& division, GameKind kind, int requested,
                   int team) {
  return {division.index, kind, Rule::Manager, team, requested};
}

int fieldCapacity(const RunContext& context, const DivisionContext& division) {
  const Instant gameMs = division.settings().gameMinutes * kMinute;
  const Instant stride = gameMs + division.bufferMs;
  std::unordered_map<int, std::vector<Span>> holds;
  int games = 0;
  for (const DivisionWindow& window : division.windows) {
    auto held = holds.find(window.field);
    if (held == holds.end())
      held = holds.emplace(window.field, fieldHolds(context, window.field)).first;
    std::vector<Span> free{{window.start, window.end}};
    for (const Span& hold : held->second) {
      const Instant blockedStart = hold.start - division.bufferMs;
      const Instant blockedEnd = hold.end + division.bufferMs;
      std::vector<Span> next;
      for (const Span& part : free) {
        if (blockedEnd <= part.start || part.end <= blockedStart) {
          next.push_back(part);
          continue;
        }
        if (blockedStart > part.start) next.push_back({part.start, blockedStart});
        if (blockedEnd < part.end) next.push_back({blockedEnd, part.end});
      }
      free = std::move(next);
    }
    for (const Span& part : free) {
      const Instant start = alignUp(part.start);
      if (start + gameMs <= part.end)
        games += static_cast<int>((part.end - start - gameMs) / stride) + 1;
    }
  }
  return games;
}

int teamCapacity(const RunContext& context, const DivisionContext& division, int team,
                 bool ownTime) {
  const std::vector<uint8_t>* free = division.freeOf(team);
  const TeamLimits limits = context.limitsFor(division, team);
  const int perDay = limits.oneADay ? 1 : std::numeric_limits<int>::max();
  std::unordered_map<int64_t, int64_t> portions;
  if (ownTime)
    for (const WeeklyPoint& game : context.weeklyGames)
      if (std::find(game.teams.begin(), game.teams.end(), team) != game.teams.end())
        portions[gameWeekPart(game.point.day).key]++;
  std::vector<const Slot*> slots;
  for (size_t i = 0; i < division.slots.size(); ++i)
    if (division.fieldFree[i] == 1 && (!ownTime || (free != nullptr && (*free)[i] == 1)))
      slots.push_back(&division.slots[i]);
  std::stable_sort(slots.begin(), slots.end(), [](const Slot* a, const Slot* b) {
    if (a->point.day != b->point.day) return a->point.day < b->point.day;
    return a->end < b->end;
  });
  int games = 0;
  int date = std::numeric_limits<int>::min();
  int today = 0;
  Instant busyUntil = std::numeric_limits<Instant>::min();
  for (const Slot* slot : slots) {
    if (slot->point.day != date) {
      date = slot->point.day;
      today = 0;
      busyUntil = std::numeric_limits<Instant>::min();
    }
    const WeekPart part = gameWeekPart(slot->point.day);
    const int64_t used = portions[part.key];
    if (today < perDay && slot->start >= busyUntil &&
        used < limits.most(part.weekend)) {
      portions[part.key] = used + 1;
      ++today;
      ++games;
      busyUntil = slot->end;
    }
  }
  return games;
}

std::optional<int> blockedByManager(const RunContext& context,
                                    const DivisionContext& division,
                                    const std::vector<Matchup>& matchups,
                                    const Occupancy* occupied) {
  const Input& input = *context.input;
  for (const Matchup& matchup : matchups) {
    if (input.managerOf(matchup.home) < 0 && input.managerOf(matchup.away) < 0)
      continue;
    const std::vector<uint8_t>* home = division.freeOf(matchup.home);
    const std::vector<uint8_t>* away = division.freeOf(matchup.away);
    if (home == nullptr || away == nullptr) continue;
    int blockedTeam = -1;
    for (size_t i = 0; i < division.slots.size(); ++i) {
      const Slot& slot = division.slots[i];
      if (division.fieldFree[i] == 0 ||
          !context.mayTake(division, matchup, static_cast<int>(i)) ||
          (occupied != nullptr && !occupied->fieldFits(division, slot)))
        continue;
      const uint8_t h = occupied != nullptr
                            ? occupied->teamAvailability(division, matchup.home, slot)
                            : (*home)[i];
      const uint8_t a = occupied != nullptr
                            ? occupied->teamAvailability(division, matchup.away, slot)
                            : (*away)[i];
      if (h == kBusy || a == kBusy) continue;
      if (h == kFree && a == kFree) {
        blockedTeam = -1;
        break;
      }
      if (blockedTeam < 0) blockedTeam = h == kManagerBusy ? matchup.home : matchup.away;
    }
    if (blockedTeam >= 0) return blockedTeam;
  }
  return std::nullopt;
}

bool weekPartCause(const RunContext& context, const DivisionContext& division,
                   const std::vector<Matchup>& matchups) {
  std::vector<std::pair<int, int>> needed;
  auto bump = [&](int team) {
    for (auto& entry : needed)
      if (entry.first == team) {
        entry.second++;
        return;
      }
    needed.emplace_back(team, 1);
  };
  for (const Matchup& game : matchups) {
    bump(game.home);
    bump(game.away);
  }
  std::shared_ptr<RunContext> withoutLimits;
  for (const auto& [team, count] : needed) {
    const int capped = teamCapacity(context, division, team, true);
    if (capped >= count) continue;
    // Rebuilt, availability too: zero or full caps make teamFree busy.
    if (withoutLimits == nullptr) {
      auto input = std::make_shared<Input>(*context.input);
      // In every division: a team in several keeps the least of theirs.
      for (Division& each : input->divisions) {
        each.settings.maxGamesOnWeekdays = 9007199254740991LL;
        each.settings.maxGamesOnWeekend = 9007199254740991LL;
      }
      withoutLimits = buildContext(input);
    }
    if (capped <
        teamCapacity(*withoutLimits, withoutLimits->divisions[division.index], team, true))
      return true;
  }
  return false;
}

Cause capacityCause(const RunContext& context, const DivisionContext& division,
                    GameKind kind, int requested) {
  const Cause fieldTime{division.index, kind, Rule::Capacity, -1, requested};
  const Targets targets = requestedTargets(division);
  const std::vector<Matchup> matchups =
      divisionMatchups(context, division, targets, toUint32(context.input->seed));
  if (const auto team = blockedByManager(context, division, matchups, nullptr))
    return managerCause(division, kind, requested, *team);
  if (static_cast<int>(matchups.size()) > fieldCapacity(context, division))
    return fieldTime;
  if (weekPartCause(context, division, matchups))
    return {division.index, kind, Rule::WeekParts, -1, requested};
  const auto needs = divisionNeeds(*division.division, targets,
                                 fixedCounts(*division.division, context), context);
  int shortTeam = -1;
  int shortBy = 0;
  for (const auto& [team, need] : needs) {
    const int total = need.regular;
    if (total == 0) continue;
    const int open = teamCapacity(context, division, team, true);
    if (open >= total || open >= teamCapacity(context, division, team, false)) continue;
    if (shortTeam < 0 || total - open > shortBy) {
      shortTeam = team;
      shortBy = total - open;
    }
  }
  if (shortTeam < 0) return fieldTime;
  const std::vector<uint8_t>* free = division.freeOf(shortTeam);
  if (free != nullptr)
    for (size_t i = 0; i < free->size(); ++i)
      if ((*free)[i] == kManagerBusy && division.fieldFree[i] == 1)
        return managerCause(division, kind, requested, shortTeam);
  return {division.index, kind, Rule::TeamOpenDates, shortTeam, requested};
}

Cause requiredCause(const RunContext& context, const DivisionContext& division,
                    const std::vector<Matchup>& unplaced) {
  const std::vector<Matchup> required = requiredOf(context, division);
  const int count = static_cast<int>(required.size());
  const Cause fieldTime{division.index, GameKind::Required, Rule::RequiredUnplaced,
                        -1, count};
  if (const auto team = blockedByManager(context, division, unplaced, nullptr))
    return managerCause(division, GameKind::Required, count, *team);
  if (count > fieldCapacity(context, division)) return fieldTime;
  if (weekPartCause(context, division, required))
    return {division.index, GameKind::Required, Rule::WeekParts, -1, count};
  int fieldOpen = 0;
  for (const uint8_t free : division.fieldFree) fieldOpen += free;
  // The slots a team is free on, less those on the game's closed days: they
  // are the visitors'.
  auto freeFor = [&](const Matchup& matchup, int team) {
    const std::vector<uint8_t>* free = division.freeOf(team);
    int open = 0;
    for (size_t i = 0; i < division.fieldFree.size(); ++i)
      if (team != matchup.away || context.mayTake(division, matchup, static_cast<int>(i)))
        open += division.fieldFree[i] & (free == nullptr ? 0 : (*free)[i]);
    return open;
  };
  for (const Matchup& matchup : unplaced) {
    if (fieldOpen == 0 || openSlots(context, division, matchup) > 0) continue;
    const int home = freeFor(matchup, matchup.home);
    const int away = freeFor(matchup, matchup.away);
    const bool visitor = away < home || (away == home && matchup.closed >= 0);
    const int team = visitor ? matchup.away : matchup.home;
    return {division.index, GameKind::Required, Rule::TeamOpenDates, team, count};
  }
  return fieldTime;
}

bool crossoverOpen(const RunContext& context, int group, int team) {
  const std::vector<GroupTeam> teams = groupTeams(context, group);
  for (const int host : context.input->groups[group].divisions) {
    const DivisionContext& division = context.divisions[host];
    for (const Slot& slot : division.slots) {
      if (!slot.onGrid || division.fieldFree[slot.index] != 1) continue;
      auto free = [&](const GroupTeam& each) {
        const std::vector<uint8_t>* open = division.freeOf(each.team);
        return open != nullptr && (*open)[slot.index] == kFree;
      };
      // Among those free then, a home team and a visitor, one of them `team`.
      bool home = false;
      bool away = false;
      bool asked = team < 0;
      bool askedHosts = false;
      for (const GroupTeam& each : teams) {
        const bool hosts = each.division == host;
        if ((!hosts && !canVisit(context, each, host)) || !free(each)) continue;
        (hosts ? home : away) = true;
        if (each.team == team) {
          asked = true;
          askedHosts = hosts;
        }
      }
      if (asked && (team < 0 ? home && away : askedHosts ? away : home)) return true;
    }
  }
  return false;
}

std::optional<Cause> blockingCause(const RunContext& context) {
  if (context.hasRequired) {
    if (context.required.empty()) return std::nullopt;
    for (const Matchup& matchup : context.required) {
      const DivisionContext* division = context.divisionOf(matchup.divisionId);
      if (division != nullptr && openSlots(context, *division, matchup) > 0)
        return std::nullopt;
    }
    for (const DivisionContext& division : context.divisions) {
      const std::vector<Matchup> own = requiredOf(context, division);
      if (!own.empty()) return requiredCause(context, division, own);
    }
    return std::nullopt;
  }
  const DivisionContext* blocked = nullptr;
  for (const DivisionContext& division : context.divisions) {
    const std::vector<Matchup> matchups = divisionMatchups(
        context, division, requestedTargets(division), toUint32(context.input->seed));
    if (matchups.empty()) continue;
    for (const Matchup& game : matchups)
      if (openSlots(context, division, game) > 0) return std::nullopt;
    if (blocked == nullptr) blocked = &division;
  }
  int requested = blocked == nullptr ? 0 : requestedTargets(*blocked).regular;
  for (size_t group = 0; group < context.input->groups.size(); ++group) {
    const int index = static_cast<int>(group);
    // With no other division that asks for crossovers there is none to place,
    // whatever the dates: its teams' unmet lines say so.
    const std::vector<int>& members = context.input->groups[group].divisions;
    if (std::count_if(members.begin(), members.end(), [&](int division) {
          return context.input->divisions[division].interleague > 0;
        }) < 2)
      continue;
    if (crossoverOpen(context, index)) return std::nullopt;
    if (blocked != nullptr) continue;
    // Divisions that play nothing but crossovers have no games of their own:
    // the first with a team short of them says why.
    const std::vector<GroupTeam> teams = groupTeams(context, index);
    const std::vector<int> needs = crossoverNeeds(context, index);
    for (size_t t = 0; t < teams.size() && blocked == nullptr; ++t)
      if (needs[t] > 0) blocked = &context.divisions[teams[t].division];
    if (blocked != nullptr) requested = blocked->settings().regularGames;
  }
  if (blocked == nullptr) return std::nullopt;
  return capacityCause(context, *blocked, GameKind::Regular, requested);
}

}  // namespace teamstation::scheduler
