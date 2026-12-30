// The seeded generator, matchups and targets: random.ts, matchups.ts and
// the target arithmetic of counts.ts.
#include <algorithm>
#include <cmath>
#include <unordered_set>

#include "Engine.h"

namespace teamstation::scheduler {

uint32_t toUint32(double value) {
  if (!std::isfinite(value)) return 0;
  const double whole = std::trunc(value);
  double wrapped = std::fmod(whole, 4294967296.0);
  if (wrapped < 0) wrapped += 4294967296.0;
  return static_cast<uint32_t>(wrapped);
}

Random mulberry32(uint32_t seed) {
  auto state = std::make_shared<uint32_t>(seed);
  return [state]() {
    *state += 0x6d2b79f5u;
    uint32_t t = *state;
    t = (t ^ (t >> 15)) * (t | 1u);
    t ^= t + (t ^ (t >> 7)) * (t | 61u);
    return static_cast<double>(t ^ (t >> 14)) / 4294967296.0;
  };
}

int randomIndex(const Random& random, int length) {
  return std::min(length - 1, static_cast<int>(std::floor(random() * length)));
}

std::vector<int> shuffled(const std::vector<int>& items, const Random& random) {
  std::vector<int> out = items;
  for (int i = static_cast<int>(out.size()) - 1; i > 0; --i) {
    const int j = randomIndex(random, i + 1);
    std::swap(out[i], out[j]);
  }
  return out;
}

uint32_t nthSeed(uint32_t seed, uint32_t k) { return seed + k * 0x9e3779b9u; }

namespace {

std::pair<int, int> pairKey(int a, int b) {
  return a < b ? std::make_pair(a, b) : std::make_pair(b, a);
}

// The fixed games inside a division: its crossovers are its group's.
std::vector<const FixedGame*> fixedOf(const RunContext& context,
                                      const std::string& divisionId) {
  std::vector<const FixedGame*> out;
  if (const DivisionContext* division = context.divisionOf(divisionId))
    for (const FixedPoint& fixed : division->fixed)
      out.push_back(&context.input->fixed[fixed.game]);
  return out;
}

}  // namespace

std::unordered_map<int, TeamCounts> fixedCounts(const Division& division,
                                                const RunContext& context) {
  std::unordered_map<int, TeamCounts> counts;
  for (const int team : division.participants) counts[team];
  for (const FixedGame* game : fixedOf(context, division.id)) {
    // A fixed exhibition game holds its time and counts toward no total.
    if (game->exhibition) continue;
    for (const int team : {game->home, game->away}) {
      const auto found = counts.find(team);
      if (found != counts.end()) found->second.regular++;
    }
  }
  if (division.group >= 0)
    for (const auto& [team, held] : fixedHosting(context, division.group)) {
      const auto found = counts.find(team);
      if (found == counts.end()) continue;
      // They are those of one of its divisions, and take no game of another's.
      const int own = context.groupDivision(team, division.group);
      if (context.input->divisions[own].id == division.id)
        found->second.regular += std::max(0, held.games() - division.interleague);
    }
  return counts;
}

std::vector<std::pair<int, TeamCounts>> divisionNeeds(
    const Division& division, const Targets& targets,
    const std::unordered_map<int, TeamCounts>& counts,
    const RunContext& context) {
  std::vector<std::pair<int, TeamCounts>> needs;
  for (const int team : division.participants) {
    const auto found = counts.find(team);
    const TeamCounts count = found == counts.end() ? TeamCounts{} : found->second;
    const bool playing = context.isActive(team);
    needs.push_back({team, {playing ? std::max(0, targets.regular - count.regular) : 0}});
  }
  return needs;
}

std::vector<std::pair<int, int>> regularPairs(
    const std::vector<int>& order, const std::unordered_map<int, int>& needs,
    std::map<std::pair<int, int>, int>& met, int cap) {
  std::unordered_map<int, int> left;
  std::unordered_map<int, int> rank;
  for (size_t i = 0; i < order.size(); ++i) {
    const auto need = needs.find(order[i]);
    left[order[i]] = need == needs.end() ? 0 : need->second;
    rank[order[i]] = static_cast<int>(i);
  }
  auto meetings = [&](int a, int b) {
    const auto found = met.find(pairKey(a, b));
    return found == met.end() ? 0 : found->second;
  };
  auto meet = [&](int a, int b, int by) { met[pairKey(a, b)] += by; };
  auto byNeed = [&](int a, int b) {
    const int difference = left[b] - left[a];
    return difference != 0 ? difference : rank[a] - rank[b];
  };
  std::vector<std::pair<int, int>> pairs;
  for (;;) {
    std::vector<int> needing;
    for (const int team : order)
      if (left[team] > 0) needing.push_back(team);
    if (needing.size() < 2) break;
    std::stable_sort(needing.begin(), needing.end(),
                     [&](int a, int b) { return byNeed(a, b) < 0; });
    const int first = needing.front();
    std::vector<int> others(needing.begin() + 1, needing.end());
    std::stable_sort(others.begin(), others.end(), [&](int a, int b) {
      const int difference = meetings(first, a) - meetings(first, b);
      return (difference != 0 ? difference : byNeed(a, b)) < 0;
    });
    const int second = others.front();
    pairs.emplace_back(first, second);
    left[first]--;
    left[second]--;
    meet(first, second, 1);
  }

  bool changed = true;
  for (int rounds = 0; changed && rounds < 1000; ++rounds) {
    changed = false;
    for (size_t i = 0; i < pairs.size() && !changed; ++i) {
      const auto [a, b] = pairs[i];
      if (meetings(a, b) <= cap) continue;
      for (size_t j = 0; j < pairs.size() && !changed; ++j) {
        if (j == i) continue;
        const auto [c, d] = pairs[j];
        if (c == a || c == b || d == a || d == b) continue;
        for (const auto& [x, y] : {std::make_pair(c, d), std::make_pair(d, c)})
          if (!changed && meetings(a, x) < cap && meetings(b, y) < cap) {
            meet(a, b, -1);
            meet(c, d, -1);
            meet(a, x, 1);
            meet(b, y, 1);
            pairs[i] = {a, x};
            pairs[j] = {b, y};
            changed = true;
          }
      }
    }
  }
  return pairs;
}

std::vector<std::pair<int, int>> orient(
    const std::vector<std::pair<int, int>>& pairs,
    const std::vector<const FixedGame*>& fixed,
    const std::vector<std::pair<int, int>>& leans) {
  // The balance per team, in the order teams were first seen.
  std::vector<int> teams;
  std::unordered_map<int, int> balance;
  auto lean = [&](int team) {
    const auto found = balance.find(team);
    return found == balance.end() ? 0 : found->second;
  };
  auto shift = [&](int team, int by) {
    const auto found = balance.find(team);
    if (found == balance.end()) {
      teams.push_back(team);
      balance[team] = by;
    } else {
      found->second += by;
    }
  };
  for (const FixedGame* game : fixed) {
    shift(game->home, 1);
    shift(game->away, -1);
  }
  for (const auto& [team, by] : leans) shift(team, by);
  std::vector<std::pair<int, int>> out;
  for (const auto& [a, b] : pairs) {
    const int home = lean(b) < lean(a) ? b : a;
    const int away = home == a ? b : a;
    shift(home, 1);
    shift(away, -1);
    out.emplace_back(home, away);
  }

  struct Step {
    int team;
    int game;
    int back;
  };
  auto flipChain = [&](int from, bool hosting, bool (*wanted)(int)) {
    std::vector<Step> steps{{from, -1, -1}};
    std::unordered_set<int> seen{from};
    for (size_t at = 0; at < steps.size(); ++at) {
      const int team = steps[at].team;
      for (size_t game = 0; game < out.size(); ++game) {
        const auto [home, away] = out[game];
        int next = -1;
        if (hosting && home == team) next = away;
        if (!hosting && away == team) next = home;
        if (next < 0 || seen.count(next) > 0) continue;
        seen.insert(next);
        steps.push_back({next, static_cast<int>(game), static_cast<int>(at)});
      }
      int found = -1;
      for (size_t i = 1; i < steps.size(); ++i)
        if (wanted(lean(steps[i].team))) {
          found = static_cast<int>(i);
          break;
        }
      if (found < 0) continue;
      for (int i = found; i > 0; i = steps[i].back) {
        auto& game = out[steps[i].game];
        const int home = game.first;
        const int away = game.second;
        game = {away, home};
        shift(home, -2);
        shift(away, 2);
      }
      return true;
    }
    return false;
  };

  for (size_t guard = 0; guard < 4 * out.size() + 4; ++guard) {
    if (teams.empty()) break;
    int most = teams.front();
    for (const int team : teams)
      if (lean(team) > lean(most)) most = team;
    if (lean(most) >= 2 && flipChain(most, true, [](int value) { return value <= -1; }))
      continue;
    int least = teams.front();
    for (const int team : teams)
      if (lean(team) < lean(least)) least = team;
    if (lean(least) <= -2 &&
        flipChain(least, false, [](int value) { return value >= 1; }))
      continue;
    break;
  }
  return out;
}

std::vector<Matchup> keyMatchups(const Input& input, const std::string& divisionId,
                                 const std::vector<std::pair<int, int>>& oriented) {
  std::unordered_map<std::string, int> seen;
  std::vector<Matchup> out;
  for (size_t i = 0; i < oriented.size(); ++i) {
    const auto [home, away] = oriented[i];
    const std::string base =
        divisionId + ":" + input.teams.name(home) + ":" + input.teams.name(away);
    const int n = ++seen[base];
    out.push_back({base + ":" + std::to_string(n), divisionId, home, away, false});
  }
  return out;
}

std::vector<Matchup> divisionMatchups(const RunContext& context,
                                    const DivisionContext& divisionContext,
                                    const Targets& targets, uint32_t seed) {
  const Division& division = *divisionContext.division;
  const std::vector<const FixedGame*> own = fixedOf(context, division.id);
  const auto needs =
      divisionNeeds(division, targets, fixedCounts(division, context), context);
  std::map<std::pair<int, int>, int> met;
  for (const FixedGame* game : own)
    if (!game->exhibition) met[pairKey(game->home, game->away)]++;
  const Random random = mulberry32(seed ^ 0x5eedu);
  std::unordered_map<int, int> regularNeeds;
  for (const auto& [team, need] : needs) regularNeeds[team] = need.regular;
  const int participants = static_cast<int>(division.participants.size());
  const int cap = std::max(
      1, static_cast<int>(std::ceil(static_cast<double>(targets.regular) /
                                    std::max(1, participants - 1))));
  const std::vector<std::pair<int, int>> pairs =
      regularPairs(shuffled(division.participants, random), regularNeeds, met, cap);
  return keyMatchups(*context.input, division.id, orient(pairs, own));
}

// ------------------------------------------------------------ crossovers

std::vector<GroupTeam> groupTeams(const RunContext& context, int group) {
  std::vector<GroupTeam> out;
  std::unordered_set<int> seen;
  for (const DivisionContext& division : context.divisions) {
    if (division.division->group != group) continue;
    for (const int team : division.teams)
      if (context.isActive(team) &&
          context.groupDivision(team, group) == division.index && seen.insert(team).second)
        out.push_back({team, division.index});
  }
  return out;
}

std::unordered_map<int, Hosting> fixedHosting(const RunContext& context, int group) {
  std::unordered_map<int, Hosting> out;
  for (const auto& [fixed, crossing] : context.crossovers) {
    if (crossing.group != group) continue;
    const FixedGame& game = context.input->fixed[fixed.game];
    out[game.home].home++;
    out[game.away].away++;
  }
  return out;
}

std::vector<int> crossoverNeeds(const RunContext& context, int group) {
  std::vector<std::unordered_map<int, TeamCounts>> counts;
  for (const DivisionContext& division : context.divisions)
    counts.push_back(division.division->group == group
                         ? fixedCounts(*division.division, context)
                         : std::unordered_map<int, TeamCounts>{});
  const auto fixed = fixedHosting(context, group);
  std::vector<int> out;
  for (const GroupTeam& each : groupTeams(context, group)) {
    const Division& division = *context.divisions[each.division].division;
    const auto found = fixed.find(each.team);
    const int held = found == fixed.end() ? 0 : found->second.games();
    const int own = counts[each.division].at(each.team).regular;
    out.push_back(std::max(
        0, std::min(division.interleague, division.settings.regularGames - own) - held));
  }
  return out;
}

bool asksAny(const Input& input, int group) {
  const std::vector<int>& divisions = input.groups[static_cast<size_t>(group)].divisions;
  return std::any_of(divisions.begin(), divisions.end(), [&](int division) {
    return input.divisions[static_cast<size_t>(division)].interleague > 0;
  });
}

bool canVisit(const RunContext& context, const GroupTeam& away, int division) {
  auto asks = [&](int index) { return context.divisions[index].division->interleague > 0; };
  return away.division != division && asks(away.division) && asks(division) &&
         !context.playsIn(away.team, division);
}

// ---------------------------------------------------------------- counts

Targets requestedTargets(const DivisionContext& division) {
  return {std::max(0, division.settings().regularGames - division.division->interleague)};
}

Targets floorTargets(const RunContext& context, const DivisionContext& division) {
  const Targets requested = requestedTargets(division);
  const auto counts = fixedCounts(*division.division, context);
  int regular = 0;
  for (const int team : division.division->participants) {
    const auto found = counts.find(team);
    if (found == counts.end()) continue;
    regular = std::max(regular, found->second.regular);
  }
  return {std::min(regular, requested.regular)};
}

bool oddTotal(const RunContext& context, const DivisionContext& division,
              const Targets& targets) {
  int total = 0;
  for (const auto& [team, need] : divisionNeeds(
           *division.division, targets, fixedCounts(*division.division, context), context))
    total += need.regular;
  return total % 2 == 1;
}

bool lowerTargets(const RunContext& context, const DivisionContext& division,
                  Targets& targets) {
  const Targets floor = floorTargets(context, division);
  if (targets.regular > floor.regular) {
    const bool oddAsked = oddTotal(context, division, requestedTargets(division));
    targets.regular--;
    if (!oddAsked)
      while (targets.regular > floor.regular && oddTotal(context, division, targets))
        targets.regular--;
    return true;
  }
  return false;
}

Targets startingTargets(const RunContext& context, const DivisionContext& division,
                        uint32_t seed, const Targets* from) {
  Targets targets = from != nullptr ? *from : requestedTargets(division);
  const int capacity = fieldCapacity(context, division);
  std::unordered_map<int, int> open;
  for (const int team : division.division->participants)
    open[team] = teamCapacity(context, division, team, true);
  const auto counts = fixedCounts(*division.division, context);
  auto fits = [&]() {
    if (static_cast<int>(divisionMatchups(context, division, targets, seed).size()) > capacity)
      return false;
    for (const auto& [team, need] : divisionNeeds(*division.division, targets, counts, context))
      if (need.regular > open[team]) return false;
    return true;
  };
  while (!fits() && lowerTargets(context, division, targets)) {
  }
  return targets;
}

}  // namespace teamstation::scheduler
