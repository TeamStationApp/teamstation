// The build: context, blocking cause, exact settlement, the polish from every
// seed and weighting, and the options (index.ts `exactSteps`, `optionsOf`,
// and options.ts), written as the result JSON. Every user-facing sentence is
// left to TypeScript: causes, unmet counts and reasons travel structured.
#include <algorithm>
#include <chrono>
#include <cmath>
#include <set>

#include "Engine.h"
#include "Highs.h"

namespace teamstation::scheduler {

namespace {

using json::Writer;

const char* kindName(GameKind kind) {
  return kind == GameKind::Regular ? "regular" : "required";
}

const char* ruleName(Rule rule) {
  switch (rule) {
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
    case Rule::TimeLimit:
      return "timeLimit";
    default:
      return "capacity";
  }
}

void writeCause(Writer& out, const RunContext& context, const Cause& cause) {
  const Input& input = *context.input;
  const DivisionContext& division = context.divisions[cause.division];
  out.beginObject();
  out.key("divisionId").string(division.division->id);
  out.key("kind").string(kindName(cause.kind));
  out.key("rule").string(ruleName(cause.rule));
  if (cause.team >= 0) {
    out.key("teamId").string(input.teams.name(cause.team));
    const int manager = input.managerOf(cause.team);
    if (cause.rule == Rule::Manager && manager >= 0)
      out.key("managerId").string(input.managers.name(manager));
  }
  out.key("requested").integer(cause.requested);
  out.key("size").string(input.sizes.name(division.settings().fieldSize));
  out.endObject();
}

double storedScore(double value) { return std::floor(value * 1e6 + 0.5) / 1e6; }

// ---------------------------------------------------------- the options

double differentShare(const Placement& candidate, const Placement& other) {
  std::set<std::pair<int, Instant>> theirs;
  for (const Slot* slot : other.slots)
    if (slot != nullptr) theirs.insert({slot->field, slot->start});
  int games = 0;
  int different = 0;
  for (const Slot* slot : candidate.slots) {
    if (slot == nullptr) continue;
    ++games;
    if (theirs.count({slot->field, slot->start}) == 0) ++different;
  }
  return games == 0 ? 0 : static_cast<double>(different) / games;
}

}  // namespace

std::vector<const Placement*> chooseOptions(const std::vector<Placement>& candidates) {
  std::vector<const Placement*> ranked;
  for (const Placement& placement : candidates) ranked.push_back(&placement);
  std::stable_sort(ranked.begin(), ranked.end(), [](const Placement* a, const Placement* b) {
    return compareScores(a->score, b->score, kTrueOrder) < 0;
  });
  std::vector<const Placement*> chosen;
  if (ranked.empty()) return chosen;
  const Placement* best = ranked.front();
  chosen.push_back(best);
  for (size_t i = 1; i < ranked.size(); ++i) {
    if (chosen.size() >= kMaxOptions) break;
    const Placement* candidate = ranked[i];
    if (candidate->score[kUnplaced] > best->score[kUnplaced]) continue;
    // No option books over another league where the best does not.
    if (candidate->score[kBookedOver] > best->score[kBookedOver]) continue;
    bool differs = true;
    for (const Placement* option : chosen)
      if (differentShare(*candidate, *option) < kMinDifferent) differs = false;
    if (differs) chosen.push_back(candidate);
  }
  return chosen;
}

namespace {

struct TeamView {
  int team;
  const TeamTally* tally;
  const Supply* supply;
};

std::vector<TeamView> teamViews(const Placement& placement) {
  std::vector<TeamView> views;
  for (const DivisionLedger& ledger : placement.ledgers)
    for (const auto& [team, tally] : ledger.tallies)
      views.push_back({team, &tally, &ledger.division->supply});
  return views;
}

Reason named(const char* term) {
  Reason reason;
  reason.term = term;
  return reason;
}

std::optional<Reason> mixReason(const std::vector<TeamView>& views,
                                const std::vector<TeamView>& bestViews, bool weekdays) {
  auto counts = [&](const TeamView& view) {
    return weekdays ? view.tally->weekdays.data() : view.tally->timeOfDay.data();
  };
  auto supply = [&](const TeamView& view) {
    return weekdays ? view.supply->weekdays.data() : view.supply->timeOfDay.data();
  };
  const int length = weekdays ? 7 : 3;
  const TeamView* found = nullptr;
  double foundBy = 0;
  for (size_t i = 0; i < views.size() && i < bestViews.size(); ++i) {
    const TeamView& view = views[i];
    const TeamView& best = bestViews[i];
    const double by =
        mixDeviation(counts(view), length, view.tally->games, supply(view), view.supply->games) -
        mixDeviation(counts(best), length, best.tally->games, supply(best), view.supply->games);
    if (by > 1e-9 && (found == nullptr || by > foundBy)) {
      found = &view;
      foundBy = by;
    }
  }
  if (found == nullptr) return std::nullopt;
  int worst = 0;
  double excess = -INFINITY;
  for (int i = 0; i < length; ++i) {
    const double over = static_cast<double>(counts(*found)[i]) / found->tally->games -
                        static_cast<double>(supply(*found)[i]) /
                            std::max(1, found->supply->games);
    if (over > excess) {
      excess = over;
      worst = i;
    }
  }
  Reason reason;
  reason.term = weekdays ? "weekday" : "timeOfDay";
  reason.team = found->team;
  reason.count = counts(*found)[worst];
  reason.games = found->tally->games;
  reason.index = worst;
  return reason;
}

std::optional<Reason> spacingReason(const std::vector<TeamView>& views,
                                    const std::vector<TeamView>& bestViews) {
  size_t found = views.size();
  double foundBy = 0;
  for (size_t i = 0; i < views.size() && i < bestViews.size(); ++i) {
    const double by = views[i].tally->spacing() - bestViews[i].tally->spacing();
    if (by > 1e-9 && (found == views.size() || by > foundBy)) {
      found = i;
      foundBy = by;
    }
  }
  if (found == views.size()) return std::nullopt;
  const TeamView& view = views[found];
  Reason reason;
  reason.team = view.team;
  const int backToBack = view.tally->backToBack();
  if (backToBack > bestViews[found].tally->backToBack()) {
    reason.term = "backToBack";
    reason.count = backToBack;
    return reason;
  }
  reason.term = "gap";
  const std::vector<int> gaps = view.tally->gaps();
  if (!gaps.empty()) reason.days = *std::max_element(gaps.begin(), gaps.end());
  return reason;
}

int scarceGames(const Placement& placement) {
  int games = 0;
  for (const Slot* slot : placement.slots)
    if (slot != nullptr && slot->scarcity > 0) ++games;
  return games;
}

}  // namespace

std::vector<Reason> optionReasons(const Placement& option, const Placement& best) {
  const std::vector<TeamView> views = teamViews(option);
  const std::vector<TeamView> bestViews = teamViews(best);
  std::vector<Reason> reasons;
  for (const int term : kTrueOrder) {
    if (option.score[term] - best.score[term] <= 1e-9) continue;
    std::optional<Reason> reason;
    if (term == kUnplaced) {
      reason = named("unplaced");
      reason->more = option.score[term] - best.score[term];
    } else if (term == kDoubleheaders) {
      reason = named("doubleheaders");
      reason->more = std::floor(option.score[term] - best.score[term] + 0.5);
    } else if (term == kPreference) {
      reason = named("preference");
    } else if (term == kTimeOfDay) {
      reason = mixReason(views, bestViews, false);
    } else if (term == kSpacing) {
      reason = spacingReason(views, bestViews);
    } else if (term == kWeekday) {
      reason = mixReason(views, bestViews, true);
    } else if (term == kCrossSpread) {
      reason = named("crossSpread");
      reason->more = option.score[term] - best.score[term];
    } else if (term == kFieldRank) {
      reason = named("fieldRank");
    } else {
      reason = named("scarcity");
      reason->more = scarceGames(option) - scarceGames(best);
    }
    if (reason) reasons.push_back(*reason);
    if (reasons.size() == 2) break;
  }
  if (reasons.empty()) reasons.push_back(named("balanced"));
  return reasons;
}

namespace {

void writeReason(Writer& out, const Input& input, const Reason& reason) {
  out.beginObject();
  out.key("term").string(reason.term);
  if (reason.team >= 0) out.key("teamId").string(input.teams.name(reason.team));
  if (reason.term == "timeOfDay" || reason.term == "weekday") {
    out.key("count").integer(reason.count);
    out.key("games").integer(reason.games);
    out.key("index").integer(reason.index);
  }
  if (reason.term == "backToBack") out.key("count").integer(reason.count);
  if (reason.term == "gap") {
    out.key("days");
    if (reason.days)
      out.integer(*reason.days);
    else
      out.null();
  }
  if (reason.term == "unplaced" || reason.term == "doubleheaders" || reason.term == "scarcity" ||
      reason.term == "crossSpread")
    out.key("more").number(reason.more);
  out.endObject();
}

// Each team's crossovers of a group in an option, fixed ones included.
std::unordered_map<int, Hosting> hostingOf(const RunContext& context, const Placement& placement,
                                           int group) {
  std::unordered_map<int, Hosting> out = fixedHosting(context, group);
  for (size_t i = 0; i < placement.matchups.size(); ++i) {
    const Matchup& matchup = placement.matchups[i];
    if (matchup.crossing.group != group || placement.slots[i] == nullptr) continue;
    out[matchup.home].home++;
    out[matchup.away].away++;
  }
  return out;
}

void writeFairness(Writer& out, const RunContext& context, const Placement& placement) {
  const Input& input = *context.input;
  std::vector<std::unordered_map<int, Hosting>> hosting;
  for (size_t g = 0; g < input.groups.size(); ++g)
    hosting.push_back(hostingOf(context, placement, static_cast<int>(g)));
  out.beginArray();
  for (const DivisionContext& division : context.divisions) {
    struct Entry {
      GamePoint point;
      bool exhibition;
    };
    std::unordered_map<int, std::vector<Entry>> games;
    for (const int team : division.teams) games[team];
    auto add = [&](int home, int away, const GamePoint& point, bool exhibition) {
      for (const int team : {home, away}) {
        const auto found = games.find(team);
        if (found != games.end()) found->second.push_back({point, exhibition});
      }
    };
    for (const FixedPoint& fixed : division.fixed) {
      const FixedGame& game = input.fixed[fixed.game];
      add(game.home, game.away, fixed.point, game.exhibition);
    }
    // A crossover is a game of each team in its own division.
    auto cross = [&](const Crossing& crossing, int home, int away, const GamePoint& point,
                     bool exhibition) {
      if (crossing.home == division.index) add(home, -1, point, exhibition);
      if (crossing.away == division.index) add(-1, away, point, exhibition);
    };
    for (const auto& [fixed, crossing] : context.crossovers) {
      const FixedGame& game = input.fixed[fixed.game];
      cross(crossing, game.home, game.away, fixed.point, game.exhibition);
    }
    for (size_t i = 0; i < placement.matchups.size(); ++i) {
      const Matchup& matchup = placement.matchups[i];
      if (placement.slots[i] == nullptr) continue;
      const GamePoint& point = placement.slots[i]->point;
      if (matchup.crossing)
        cross(matchup.crossing, matchup.home, matchup.away, point, matchup.exhibition);
      else if (matchup.divisionId == division.division->id)
        add(matchup.home, matchup.away, point, matchup.exhibition);
    }
    const Settings& settings = division.settings();
    for (const int team : division.teams) {
      const std::vector<Entry>& list = games[team];
      std::vector<int> days;
      for (const Entry& entry : list)
        if (entry.point.day >= settings.startsOn && entry.point.day <= settings.endsOn)
          days.push_back(entry.point.day);
      std::sort(days.begin(), days.end());
      std::vector<int> gaps;
      for (size_t i = 1; i < days.size(); ++i) gaps.push_back(days[i] - days[i - 1]);
      std::map<int, int> perDay;
      std::array<int, 7> weekdays{};
      std::array<int, 3> parts{};
      // A fixed exhibition game is played, but counts toward no total.
      int regular = 0;
      for (const Entry& entry : list) {
        perDay[entry.point.day]++;
        weekdays[entry.point.weekday]++;
        parts[entry.point.timeOfDay]++;
        if (!entry.exhibition) ++regular;
      }
      int doubleheaders = 0;
      for (const auto& [day, count] : perDay) doubleheaders += count - 1;
      out.beginObject();
      out.key("teamId").string(input.teams.name(team));
      out.key("divisionId").string(division.division->id);
      out.key("regularGames").integer(regular);
      out.key("mornings").integer(parts[kMorning]);
      out.key("afternoons").integer(parts[kAfternoon]);
      out.key("evenings").integer(parts[kEvening]);
      out.key("weekdays").beginArray();
      for (const int count : weekdays) out.integer(count);
      out.endArray();
      out.key("shortestGapDays");
      if (gaps.empty())
        out.null();
      else
        out.integer(*std::min_element(gaps.begin(), gaps.end()));
      out.key("longestGapDays");
      if (gaps.empty())
        out.null();
      else
        out.integer(*std::max_element(gaps.begin(), gaps.end()));
      out.key("doubleheaders").integer(doubleheaders);
      if (division.division->group >= 0) {
        const Hosting& crossovers = hosting[division.division->group][team];
        out.key("interleague").integer(crossovers.games());
        out.key("crossHome").integer(crossovers.home);
        out.key("crossAway").integer(crossovers.away);
      }
      out.endObject();
    }
  }
  out.endArray();
}

void writeGames(Writer& out, const RunContext& context, const Placement& placement) {
  const Input& input = *context.input;
  std::vector<size_t> order;
  for (size_t i = 0; i < placement.matchups.size(); ++i)
    if (placement.slots[i] != nullptr) order.push_back(i);
  // Earliest first; TypeScript orders games at one start by their keys.
  std::stable_sort(order.begin(), order.end(), [&](size_t a, size_t b) {
    if (placement.slots[a]->start != placement.slots[b]->start)
      return placement.slots[a]->start < placement.slots[b]->start;
    return placement.matchups[a].key < placement.matchups[b].key;
  });
  out.beginArray();
  for (const size_t i : order) {
    const Matchup& matchup = placement.matchups[i];
    const Slot& slot = *placement.slots[i];
    out.beginObject();
    out.key("key").string(matchup.key);
    out.key("divisionId").string(matchup.divisionId);
    if (matchup.crossing) out.key("groupId").string(input.groups[matchup.crossing.group].id);
    out.key("homeTeamId").string(input.teams.name(matchup.home));
    out.key("awayTeamId").string(input.teams.name(matchup.away));
    out.key("exhibition").boolean(matchup.exhibition);
    out.key("fieldId").string(input.fieldNames.name(slot.field));
    out.key("size").string(input.sizes.name(slot.size));
    out.key("startAt").string(isoString(slot.start));
    out.key("endAt").string(isoString(slot.end));
    out.endObject();
  }
  out.endArray();
}

// managerCauseOfOption: replays the option through the occupancy rules to
// name a manager who blocks an unplaced game.
class PlacedCause {
 public:
  PlacedCause(const RunContext& context, const Placement& placement)
      : context_(context), placement_(placement) {}

  std::optional<int> operator()(const DivisionContext& division,
                                const std::vector<Matchup>& unplaced) {
    if (unplaced.empty()) return std::nullopt;
    if (!occupied_) {
      occupied_ = std::make_unique<Occupancy>(context_);
      for (size_t i = 0; i < placement_.slots.size(); ++i) {
        if (placement_.slots[i] == nullptr) continue;
        const Matchup& game = placement_.matchups[i];
        occupied_->place(static_cast<int64_t>(i), *context_.divisionOf(game.divisionId), game.home,
                         game.away, *placement_.slots[i]);
      }
    }
    return blockedByManager(context_, division, unplaced, occupied_.get());
  }

 private:
  const RunContext& context_;
  const Placement& placement_;
  std::unique_ptr<Occupancy> occupied_;
};

// Why a team of a group has fewer crossovers than asked. No solve proves it,
// as one does a division's: what the counts and the open slots show. Its
// division asks for `own` in all, the group's others for `others`.
const char* crossoverRule(const RunContext& context, int group, int team, bool odd,
                          int64_t others, int64_t own) {
  if (others == 0) return "tooFewOpponents";
  if (!crossoverOpen(context, group, team)) return "noSharedTimes";
  if (own > others) return "tooFewOpponents";
  return odd ? "oddTotal" : "crossoverTime";
}

// The teams of the run's groups short of crossovers, and those whose home and
// away crossovers are more than one apart.
void writeGroupUnmet(Writer& out, const RunContext& context, bool provenOptimal,
                     const Placement& placement) {
  const Input& input = *context.input;
  for (size_t g = 0; g < input.groups.size(); ++g) {
    const Group& group = input.groups[g];
    const int index = static_cast<int>(g);
    auto hosting = hostingOf(context, placement, index);
    const std::vector<GroupTeam> teams = groupTeams(context, index);
    // The crossovers each team has room for, fixed ones included.
    std::vector<int> room = crossoverNeeds(context, index);
    auto fixed = fixedHosting(context, index);
    int missing = 0;
    // The crossovers each division's teams ask for, and all of them.
    std::unordered_map<int, int64_t> asks;
    int64_t asked = 0;
    for (size_t t = 0; t < teams.size(); ++t) {
      room[t] += fixed[teams[t].team].games();
      missing += std::max(0, room[t] - hosting[teams[t].team].games());
      asks[teams[t].division] += input.divisions[teams[t].division].interleague;
      asked += input.divisions[teams[t].division].interleague;
    }
    auto line = [&](const GroupTeam& each, const char* kind) {
      out.beginObject();
      out.key("kind").string(kind);
      out.key("groupId").string(group.id);
      out.key("divisionId").string(input.divisions[each.division].id);
      out.key("teamId").string(input.teams.name(each.team));
    };
    auto because = [&](const char* rule, bool proven) {
      out.key("rule").string(proven ? rule : ruleName(Rule::TimeLimit));
      out.endObject();
    };
    for (size_t t = 0; t < teams.size(); ++t) {
      const GroupTeam& each = teams[t];
      const Hosting& held = hosting[each.team];
      const int wanted = input.divisions[each.division].interleague;
      if (held.games() < wanted) {
        line(each, "interleague");
        out.key("wanted").integer(wanted);
        out.key("placed").integer(held.games());
        const int64_t own = asks[each.division];
        if (held.games() >= room[t])
          because("totalReached", true);
        else
          because(crossoverRule(context, index, each.team, missing == 1, asked - own,
                                own),
                  provenOptimal);
      }
      if (held.uneven() > 0) {
        line(each, "homeAway");
        out.key("home").integer(held.home);
        out.key("away").integer(held.away);
        because("hosting", provenOptimal);
      }
    }
  }
}

void writeUnmet(Writer& out, const RunContext& context, const Settlement& settlement,
                const Placement& placement,
                std::map<std::pair<int, GameKind>, Cause>& causeMemo) {
  const Input& input = *context.input;
  PlacedCause placedCause(context, placement);
  out.beginArray();
  for (const DivisionContext& division : context.divisions) {
    const std::string& id = division.division->id;
    if (context.hasRequired) {
      int required = 0;
      std::vector<Matchup> unplaced;
      for (size_t i = 0; i < placement.matchups.size(); ++i) {
        if (placement.matchups[i].divisionId != id) continue;
        ++required;
        if (placement.slots[i] == nullptr) unplaced.push_back(placement.matchups[i]);
      }
      if (unplaced.empty()) continue;
      Cause cause;
      const auto team =
          settlement.provenOptimal ? placedCause(division, unplaced) : std::nullopt;
      if (!settlement.provenOptimal) {
        cause = Cause{division.index, GameKind::Required, Rule::TimeLimit, -1, required};
      } else if (team) {
        cause = managerCause(division, GameKind::Required, required, *team);
      } else {
        const auto exact = settlement.causes.find({division.index, GameKind::Required});
        cause = exact != settlement.causes.end() ? exact->second
                                                 : requiredCause(context, division, unplaced);
      }
      out.beginObject();
      out.key("divisionId").string(id);
      out.key("kind").string("required");
      out.key("required").integer(required);
      out.key("unplaced").integer(static_cast<int64_t>(unplaced.size()));
      out.key("cause");
      writeCause(out, context, cause);
      out.endObject();
      continue;
    }
    const Targets requested = requestedTargets(division);
    const Targets target = settlement.targets.size() > static_cast<size_t>(division.index)
                               ? settlement.targets[division.index]
                               : requested;
    std::vector<int> teams;
    for (const int team : division.division->participants)
      if (context.isActive(team)) teams.push_back(team);
    const GameKind kind = GameKind::Regular;
    const int asked = requested.regular;
    const int reached = target.regular;
    if (asked == 0) continue;
    const auto fixed = fixedCounts(*division.division, context);
    std::unordered_map<int, int> totals;
    for (const int team : teams) totals[team] = fixed.at(team).regular;
    auto count = [&](int team) {
      const auto found = totals.find(team);
      if (found != totals.end()) found->second++;
    };
    std::vector<Matchup> unplaced;
    for (size_t i = 0; i < placement.matchups.size(); ++i) {
      const Matchup& matchup = placement.matchups[i];
      if (matchup.divisionId != id || matchup.exhibition || matchup.crossing) continue;
      if (placement.slots[i] == nullptr) {
        unplaced.push_back(matchup);
      } else {
        count(matchup.home);
        count(matchup.away);
      }
    }
    if (teams.empty()) continue;
    if (unplaced.empty() && reached >= asked) continue;
    Cause cause;
    // A schedule not proven the best says so, and names no other cause.
    const auto team =
        settlement.provenOptimal ? placedCause(division, unplaced) : std::nullopt;
    if (!settlement.provenOptimal) {
      cause = Cause{division.index, kind, Rule::TimeLimit, -1, asked};
    } else if (team) {
      cause = managerCause(division, kind, asked, *team);
    } else {
      const auto key = std::make_pair(division.index, kind);
      auto memo = causeMemo.find(key);
      if (memo == causeMemo.end()) {
        const auto exact = settlement.causes.find(key);
        memo = causeMemo
                   .emplace(key, exact != settlement.causes.end()
                                     ? exact->second
                                     : capacityCause(context, division, kind, asked))
                   .first;
      }
      cause = memo->second;
    }
    out.beginObject();
    out.key("divisionId").string(id);
    out.key("kind").string(kindName(kind));
    out.key("requested").integer(asked);
    out.key("totals").beginArray();
    for (const int team : teams) {
      out.beginObject();
      out.key("teamId").string(input.teams.name(team));
      out.key("total").integer(totals[team]);
      out.endObject();
    }
    out.endArray();
    out.key("cause");
    writeCause(out, context, cause);
    out.endObject();
  }
  if (!context.hasRequired) writeGroupUnmet(out, context, settlement.provenOptimal, placement);
  out.endArray();
}

// Each group's crossovers in the best option, fixed ones included, of those
// its teams ask for.
void writeGroups(Writer& out, const RunContext& context, const Placement& placement) {
  const Input& input = *context.input;
  out.beginArray();
  for (size_t g = 0; g < input.groups.size(); ++g) {
    const auto hosting = hostingOf(context, placement, static_cast<int>(g));
    int64_t placed = 0;
    for (const auto& [team, held] : hosting) placed += held.home;
    int64_t wanted = 0;
    for (const GroupTeam& each : groupTeams(context, static_cast<int>(g)))
      wanted += input.divisions[each.division].interleague;
    out.beginObject();
    out.key("groupId").string(input.groups[g].id);
    out.key("wanted").integer(wanted / 2);
    out.key("placed").integer(placed);
    out.endObject();
  }
  out.endArray();
}

// A group may not ask a team for more crossovers than its division gives it
// games. A recalculation asks for no counts.
void checkGroups(const Input& input) {
  if (input.hasRequired) return;
  for (const Division& division : input.divisions)
    if (division.interleague > division.settings.regularGames)
      throw Failure("blocked", division.name + ": " + std::to_string(division.interleague) +
                                   " interleague games are more than the " +
                                   std::to_string(division.settings.regularGames) +
                                   " games each team plays");
}

std::string failureJson(const Failure& failure) {
  Writer out;
  out.beginObject();
  out.key("kind").string("failure");
  out.key("failure").string(failure.failure);
  out.key("message").string(failure.what());
  if (failure.columns >= 0) out.key("columns").integer(failure.columns);
  if (failure.limit >= 0) out.key("limit").integer(failure.limit);
  out.endObject();
  return out.text();
}

std::string build(const std::string& text, const Solver* given, const ExactOptions* given_options,
                  const Reporter* reporter) {
  const Request request = readRequest(json::parse(text));
  checkGroups(*request.input);
  Session session(reporter, request.limitMs);
  session.phaseStart("context");
  PhaseTimer phase(session);
  const std::shared_ptr<RunContext> context = buildContext(request.input);
  const Input& input = *context->input;
  Writer out;
  out.beginObject();
  out.key("kind").string("options");
  // A blocked run answers before any solve.
  const auto blocking = blockingCause(*context);
  session.phase("context", phase.ms());
  if (blocking) {
    out.key("options").beginArray().endArray();
    out.key("blocking");
    writeCause(out, *context, *blocking);
    out.key("provenOptimal").boolean(true);
    out.endObject();
    return out.text();
  }
  throwIfCanceled();
  ExactOptions options;
  if (given_options != nullptr) {
    options = *given_options;
  } else {
    options.deadlineMs = request.limitMs;
    options.maxColumns = request.maxColumns;
    options.session = &session;
  }
  const Solver solve =
      given != nullptr ? *given : highsSolver(input.seed, options.session);
  const Settlement settlement = exactSettle(*context, solve, options);

  // The exact placement, polished from every seed and weighting.
  session.phaseStart("polish");
  const PhaseTimer polish(session);
  std::vector<Placement> candidates;
  const uint32_t seed = toUint32(input.seed);
  for (uint32_t k = 0; k < static_cast<uint32_t>(kSeeds); ++k)
    for (size_t w = 0; w < kWeightings.size(); ++w) {
      throwIfCanceled();
      std::optional<Placement> placement =
          placeFrom(*context, settlement.matchups, settlement.slots,
                    nthSeed(nthSeed(seed, k), static_cast<uint32_t>(w)), kWeightings[w]);
      if (!placement) throw Failure("broken", "An exact slot breaks a hard rule");
      candidates.push_back(std::move(*placement));
    }
  const std::vector<const Placement*> chosen = chooseOptions(candidates);
  session.phase("polish", polish.ms());
  session.phaseStart("options");
  const PhaseTimer written(session);
  std::map<std::pair<int, GameKind>, Cause> causeMemo;
  out.key("options").beginArray();
  for (const Placement* placement : chosen) {
    throwIfCanceled();
    out.beginObject();
    out.key("games");
    writeGames(out, *context, *placement);
    out.key("fairness");
    writeFairness(out, *context, *placement);
    out.key("reasons").beginArray();
    if (placement != chosen.front())
      for (const Reason& reason : optionReasons(*placement, *chosen.front()))
        writeReason(out, input, reason);
    out.endArray();
    out.key("unmet");
    writeUnmet(out, *context, settlement, *placement, causeMemo);
    out.key("score").beginArray();
    for (const double value : placement->score) out.number(storedScore(value));
    out.endArray();
    out.endObject();
  }
  out.endArray();
  out.key("blocking").null();
  out.key("provenOptimal").boolean(settlement.provenOptimal);
  // What the settlement reached, each division: for tests and the log.
  out.key("targets").beginArray();
  for (size_t s = 0; s < context->divisions.size() && s < settlement.targets.size(); ++s) {
    out.beginObject();
    out.key("divisionId").string(context->divisions[s].division->id);
    out.key("regular").integer(settlement.targets[s].regular);
    out.endObject();
  }
  out.endArray();
  if (!input.groups.empty()) {
    out.key("groups");
    writeGroups(out, *context, *chosen.front());
  }
  out.endObject();
  session.phase("options", written.ms());
  return out.text();
}

}  // namespace

// ------------------------------------------------------------- the session

Session::Session(const Reporter* reporter, double limitMs, std::function<double()> now)
    : reporter_(reporter), limitMs_(limitMs), now_(std::move(now)) {
  if (!now_) {
    const auto started = std::chrono::steady_clock::now();
    now_ = [started] {
      return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - started)
          .count();
    };
  }
}

void Session::emit(const std::string& event) const {
  if (reporter_ != nullptr && reporter_->emit) reporter_->emit(event);
}

namespace {

void writeDetail(Writer& out, const PhaseDetail& detail) {
  if (detail.columns < 0 && detail.rows < 0 && detail.divisionName.empty() && !detail.unfinished)
    return;
  out.key("detail").beginObject();
  if (detail.columns >= 0) out.key("columns").integer(detail.columns);
  if (detail.rows >= 0) out.key("rows").integer(detail.rows);
  if (!detail.divisionName.empty()) out.key("divisionName").string(detail.divisionName);
  if (detail.unfinished) out.key("unfinished").boolean(true);
  out.endObject();
}

const char* stageName(Stage stage) {
  switch (stage) {
    case Stage::Targets:
      return "targets";
    case Stage::BookedOver:
      return "bookedOver";
    case Stage::FieldPriority:
      return "fieldPriority";
    default:
      return "placement";
  }
}

}  // namespace

void Session::phaseStart(const char* name, const PhaseDetail& detail) const {
  if (reporter_ == nullptr || !reporter_->emit) return;
  Writer out;
  out.beginObject();
  out.key("kind").string("phase-start");
  out.key("phase").string(name);
  writeDetail(out, detail);
  out.endObject();
  emit(out.text());
}

void Session::phase(const char* name, double ms, const PhaseDetail& detail) const {
  if (reporter_ == nullptr || !reporter_->emit) return;
  Writer out;
  out.beginObject();
  out.key("kind").string("phase");
  out.key("phase").string(name);
  out.key("ms").integer(static_cast<int64_t>(std::llround(std::max(0.0, ms))));
  writeDetail(out, detail);
  out.endObject();
  emit(out.text());
}

void Session::progress(int incumbentGames, int boundGames) const {
  if (reporter_ == nullptr || !reporter_->emit) return;
  const int bound = std::max(incumbentGames, boundGames);
  Writer out;
  out.beginObject();
  out.key("kind").string("progress");
  out.key("incumbentGames").integer(incumbentGames);
  out.key("boundGames").integer(bound);
  out.key("gap").number(bound > 0 ? static_cast<double>(bound - incumbentGames) / bound : 0);
  out.endObject();
  emit(out.text());
}

void Session::startSolve() {
  const double at = now();
  if (firstStart_ < 0) firstStart_ = at;
  if (deadline_ < 0 || fresh_) deadline_ = at + limitMs_;
  fresh_ = false;
}

void Session::leave(double ms) {
  if (deadline_ >= 0) deadline_ = std::max(deadline_, now() + ms);
}

Decision Session::pause(Stage stage, std::optional<int> bestGames, int boundGames,
                        bool prioritiesWait) {
  Writer out;
  out.beginObject();
  out.key("kind").string("limit");
  out.key("stage").string(stageName(stage));
  out.key("bestGames");
  if (bestGames)
    out.integer(*bestGames);
  else
    out.null();
  out.key("boundGames").integer(bestGames ? std::max(*bestGames, boundGames) : boundGames);
  out.key("solvedMs").integer(static_cast<int64_t>(std::llround(solvedMs())));
  if (prioritiesWait) out.key("prioritiesWait").boolean(true);
  out.endObject();
  emit(out.text());
  Decision decision = Decision::Use;
  const double asked = now();
  if (reporter_ != nullptr && reporter_->decide) decision = reporter_->decide();
  const double answered = now();
  paused_ += answered - asked;
  switch (decision) {
    case Decision::Continue:
      deadline_ = answered + limitMs_;
      break;
    case Decision::Use:
      fresh_ = true;
      break;
    default:
      canceled_ = true;
  }
  return decision;
}

double Session::solvedMs() const {
  return firstStart_ < 0 ? 0 : std::max(0.0, now() - firstStart_ - paused_);
}

double Session::remainingMs() const {
  return deadline_ < 0 ? 0 : std::max(0.0, deadline_ - now());
}

std::string buildSchedule(const std::string& request, const Solver& solve,
                          const ExactOptions* options) {
  try {
    return build(request, &solve, options, nullptr);
  } catch (const Failure& failure) {
    return failureJson(failure);
  } catch (const std::exception& error) {
    return failureJson(Failure("broken", error.what()));
  } catch (...) {
    return failureJson(Failure("broken", "The engine failed"));
  }
}

namespace {

thread_local const std::atomic<bool>* cancelFlag = nullptr;

}  // namespace

CancelScope::CancelScope(const std::atomic<bool>* flag) : previous_(cancelFlag) {
  cancelFlag = flag;
}

CancelScope::~CancelScope() { cancelFlag = previous_; }

bool canceled() {
  return cancelFlag != nullptr && cancelFlag->load(std::memory_order_relaxed);
}

void throwIfCanceled() {
  if (canceled()) throw Failure("canceled", "The build was canceled");
}

namespace {

std::string reported(const std::string& request, const Reporter* reporter) {
  std::string out;
  try {
    out = build(request, nullptr, nullptr, reporter);
  } catch (const Failure& failure) {
    out = failureJson(failure);
  } catch (const std::exception& error) {
    out = failureJson(Failure("broken", error.what()));
  } catch (...) {
    out = failureJson(Failure("broken", "The engine failed"));
  }
  // HiGHS keeps a scheduler per thread; the next build may come on another.
  Highs::resetGlobalScheduler(true);
  return out;
}

}  // namespace

std::string buildSchedule(const std::string& request, const std::atomic<bool>& cancel) {
  const CancelScope scope(&cancel);
  return buildSchedule(request);
}

std::string buildSchedule(const std::string& request, const std::atomic<bool>& cancel,
                          const Reporter& reporter) {
  const CancelScope scope(&cancel);
  return reported(request, &reporter);
}

std::string buildSchedule(const std::string& request) { return reported(request, nullptr); }

}  // namespace teamstation::scheduler
