// The slots and the starting occupancy of a run: slots.ts, context.ts,
// divisionZones.ts and feasibility.ts.
#include <algorithm>
#include <limits>
#include <set>
#include <tuple>
#include <stdexcept>

#include "Engine.h"

namespace teamstation::scheduler {

namespace {

constexpr Instant kStep = 5 * kMinute;

struct Interval {
  Instant start;
  Instant end;
};

Instant alignUp(Instant instant) {
  return -floorDiv(-instant, kStep) * kStep;
}

const WindowPeriod* periodOn(const std::vector<WindowPeriod>& periods, int day) {
  std::vector<const WindowPeriod*> sorted;
  for (const WindowPeriod& period : periods) sorted.push_back(&period);
  std::stable_sort(sorted.begin(), sorted.end(),
                   [](const WindowPeriod* a, const WindowPeriod* b) {
                     return a->from < b->from;
                   });
  const WindowPeriod* found = nullptr;
  for (const WindowPeriod* period : sorted)
    if (period->from <= day) found = period;
  if (found == nullptr || !found->until.has_value() || day <= *found->until)
    return found;
  return nullptr;
}

std::vector<Interval> hoursOn(const std::vector<WeekdayHours>& hours, int day,
                              const ZoneOffsets& zone) {
  const int weekday = weekdayOf(day);
  std::vector<Interval> out;
  const Instant midnight = static_cast<Instant>(day) * kDay;
  for (const WeekdayHours& entry : hours) {
    if (entry.weekday != weekday) continue;
    // Project each span with a constant UTC offset onto the requested wall hours.
    // This preserves both occurrences of a repeated opening and the gap between them.
    for (size_t i = 0; i < std::max<size_t>(1, zone.minutes.size()); ++i) {
      const int offset = zone.minutes.empty() ? 0 : zone.minutes[i];
      const Instant origin = midnight - offset * kMinute;
      const Instant from = i == 0 ? std::numeric_limits<Instant>::min() : zone.from[i];
      const Instant until = i + 1 < zone.from.size() ? zone.from[i + 1]
                                                     : std::numeric_limits<Instant>::max();
      const Instant start = std::max(from, origin + entry.start * kMinute);
      const Instant end = std::min(until, origin + entry.end * kMinute);
      if (start < end) out.push_back({start, end});
    }
  }
  return out;
}

std::vector<Interval> fieldWindows(const Availability& availability,
                                   const ZoneOffsets& zone, int day) {
  if (availability.startsOn.has_value() && availability.endsOn.has_value() &&
      (day < *availability.startsOn || day > *availability.endsOn))
    return {};
  if (std::find(availability.blackouts.begin(), availability.blackouts.end(),
                day) != availability.blackouts.end())
    return {};
  if (!availability.hasWindows) return hoursOn(availability.hours, day, zone);
  const WindowPeriod* period = periodOn(availability.windows, day);
  return period == nullptr ? std::vector<Interval>{}
                           : hoursOn(period->hours, day, zone);
}

std::vector<Interval> divisionWindows(const std::vector<WindowPeriod>& periods,
                                    const ZoneOffsets& zone, int day) {
  const WindowPeriod* period = periodOn(periods, day);
  return period == nullptr ? std::vector<Interval>{}
                           : hoursOn(period->hours, day, zone);
}

std::vector<Interval> mergeIntervals(std::vector<Interval> intervals) {
  std::stable_sort(intervals.begin(), intervals.end(),
                   [](const Interval& a, const Interval& b) {
                     return a.start < b.start;
                   });
  std::vector<Interval> out;
  for (const Interval& interval : intervals) {
    if (!out.empty() && interval.start <= out.back().end)
      out.back().end = std::max(out.back().end, interval.end);
    else
      out.push_back(interval);
  }
  return out;
}

std::vector<Interval> intersect(const std::vector<Interval>& a,
                                const std::vector<Interval>& b) {
  std::vector<Interval> out;
  for (const Interval& x : a)
    for (const Interval& y : b) {
      const Instant start = std::max(x.start, y.start);
      const Instant end = std::min(x.end, y.end);
      if (start < end) out.push_back({start, end});
    }
  std::stable_sort(out.begin(), out.end(),
                   [](const Interval& x, const Interval& y) {
                     return x.start < y.start;
                   });
  return out;
}

bool contains(const std::vector<int>& values, int value) {
  return std::find(values.begin(), values.end(), value) != values.end();
}

// `DivisionContext::playDays`: the days of its date windows but its blackout
// days, and so none with no windows, as the server's rules read them
// (`closed`, src/server/autoScheduler/rules.ts).
std::vector<uint8_t> playDaysOf(const Settings& settings) {
  std::vector<uint8_t> days;
  for (int day = settings.startsOn; day <= settings.endsOn; ++day) {
    const bool within = periodOn(settings.windows, day) != nullptr;
    days.push_back(within && !contains(settings.blackouts, day) ? 1 : 0);
  }
  return days;
}

// divisionZones: the selected fields' zones, or the first field's, or UTC.
std::vector<std::string> divisionZones(const Input& input,
                                     const Settings& settings) {
  std::vector<const Field*> selected = divisionFields(input, settings);
  if (selected.empty() && !input.fields.empty())
    selected.push_back(&input.fields.front());
  std::vector<std::string> zones;
  for (const Field* field : selected)
    if (std::find(zones.begin(), zones.end(), field->availability.timezone) ==
        zones.end())
      zones.push_back(field->availability.timezone);
  if (zones.empty()) zones.push_back("UTC");
  return zones;
}

int firstOpenDate(const Division& division, Instant notBefore,
                  const ZoneOffsets& zone) {
  return std::max(calendarDay(notBefore, zone), division.settings.startsOn);
}

void divisionSlots(const Input& input, const Division& division, int divisionIndex,
                 LocalClock& clock, DivisionContext& out) {
  const Settings& settings = division.settings;
  const Instant gameMs = settings.gameMinutes * kMinute;
  const Instant stride = gameMs + settings.bufferMinutes * kMinute;
  const std::set<int> blackouts(settings.blackouts.begin(),
                                settings.blackouts.end());
  const std::vector<const Field*> fields = divisionFields(input, settings);
  for (const Field* field : fields) {
    const Availability* times = field->availabilityOf(division.league);
    if (times == nullptr) continue;
    int scarcity = 0;
    for (const Division& other : input.divisions)
      if (other.id != division.id && contains(other.settings.fieldIds, field->id) &&
          contains(field->sizes, other.settings.fieldSize))
        ++scarcity;
    const ZoneOffsets& zone = input.zone(field->availability.timezone);
    for (int day = firstOpenDate(division, input.notBefore, zone);
         day <= settings.endsOn; ++day) {
      if (blackouts.count(day) > 0) continue;
      const std::vector<Interval> open = divisionWindows(settings.windows, zone, day);
      if (open.empty()) continue;
      const std::vector<Interval> fieldOpen =
          fieldWindows(*times, zone, day);
      if (fieldOpen.empty()) continue;
      const int weekday = weekdayOf(day);
      for (const Interval& interval : mergeIntervals(intersect(fieldOpen, open))) {
        const Instant start = std::max(interval.start, input.notBefore);
        if (start >= interval.end) continue;
        out.windows.push_back({field->id, day, start, interval.end});
        for (Instant at = alignUp(start); at + gameMs <= interval.end; at += stride) {
          out.supply.games++;
          out.supply.timeOfDay[clock.timeOfDay(day, at, zone)]++;
          out.supply.weekdays[weekday]++;
        }
        const Instant first = alignUp(start);
        for (Instant at = first; at + gameMs <= interval.end; at += kStep) {
          Slot slot;
          slot.point = clock.pointOn(day, at, zone);
          slot.division = divisionIndex;
          slot.field = field->id;
          slot.size = settings.fieldSize;
          slot.start = at;
          slot.end = at + gameMs;
          slot.scarcity = scarcity;
          slot.rank = settings.fieldRank[field->id];
          slot.onGrid = (at - first) % stride == 0;
          out.slots.push_back(slot);
        }
      }
    }
  }
  std::vector<int> fieldOrder(input.fieldNames.size(), 0);
  for (size_t i = 0; i < fields.size(); ++i)
    fieldOrder[fields[i]->id] = static_cast<int>(i);
  std::stable_sort(out.slots.begin(), out.slots.end(),
                   [&](const Slot& a, const Slot& b) {
                     if (a.start != b.start) return a.start < b.start;
                     return fieldOrder[a.field] < fieldOrder[b.field];
                   });
  for (size_t i = 0; i < out.slots.size(); ++i)
    out.slots[i].index = static_cast<int>(i);
}

void groupSlots(DivisionContext& division) {
  std::map<std::tuple<int, int, int>, int> groups;
  for (const Slot& slot : division.slots) {
    const auto key = std::make_tuple(slot.field, slot.point.day, slot.point.timeOfDay);
    auto found = groups.find(key);
    if (found == groups.end()) {
      found = groups.emplace(key, static_cast<int>(division.groups.size())).first;
      division.groups.push_back({found->second, {}});
    }
    division.groups[found->second].slots.push_back(slot.index);
  }
}

}  // namespace

std::vector<const Field*> divisionFields(const Input& input,
                                       const Settings& settings) {
  std::vector<const Field*> out;
  for (const Field& field : input.fields)
    if (contains(settings.fieldIds, field.id) &&
        contains(field.sizes, settings.fieldSize))
      out.push_back(&field);
  return out;
}

std::vector<int> priorityLevels(const Input& input) {
  // Only numbers that compete count: those that differ from another of the
  // same division, or from another division's on the same field.
  std::vector<std::set<int>> rows;
  std::map<int, std::set<int>> columns;
  for (const Division& division : input.divisions) {
    std::set<int>& row = rows.emplace_back();
    for (const Field* field : divisionFields(input, division.settings)) {
      const int rank = division.settings.fieldRank[field->id];
      row.insert(rank);
      columns[field->id].insert(rank);
    }
  }
  std::set<int, std::greater<>> competing;
  auto compete = [&competing](const std::set<int>& numbers) {
    if (numbers.size() > 1) competing.insert(numbers.begin(), numbers.end());
  };
  for (const std::set<int>& row : rows) compete(row);
  for (const auto& [field, column] : columns) compete(column);
  std::vector<int> levels(competing.begin(), competing.end());
  // The lower ones share the last level.
  if (levels.size() > kMaxLevels) {
    levels[kMaxLevels - 1] = levels.back();
    levels.resize(kMaxLevels);
  }
  return levels;
}

int LocalClock::timeOfDay(int day, Instant instant, const ZoneOffsets& zone) {
  const auto key = std::make_pair(&zone, day);
  auto found = cutoffs_.find(key);
  if (found == cutoffs_.end())
    found = cutoffs_
                .emplace(key, std::make_pair(wallInstant(day, 12 * 60, zone),
                                             wallInstant(day, 17 * 60, zone)))
                .first;
  return instant < found->second.first    ? kMorning
         : instant < found->second.second ? kAfternoon
                                          : kEvening;
}

GamePoint LocalClock::pointOf(Instant instant, const ZoneOffsets& zone) {
  return pointOn(calendarDay(instant, zone), instant, zone);
}

GamePoint LocalClock::pointOn(int day, Instant instant, const ZoneOffsets& zone) {
  return {day, weekdayOf(day), timeOfDay(day, instant, zone)};
}

const DivisionContext* RunContext::divisionOf(const std::string& id) const {
  const auto found = divisionById.find(id);
  return found == divisionById.end() ? nullptr : &divisions[found->second];
}

const Field* RunContext::fieldById(int field) const {
  return field >= 0 && field < static_cast<int>(input->fields.size())
             ? &input->fields[field]
             : nullptr;
}

bool RunContext::playsIn(int team, int division) const {
  return team >= 0 && team < static_cast<int>(divisionsOf.size()) &&
         contains(divisionsOf[team], division);
}

int RunContext::groupDivision(int team, int group) const {
  if (group < 0 || team < 0 || team >= static_cast<int>(divisionsOf.size())) return -1;
  int most = -1;
  for (const int own : divisionsOf[team])
    if (input->divisions[own].group == group &&
        (most < 0 || input->divisions[own].interleague > input->divisions[most].interleague))
      most = own;
  return most;
}

int RunContext::visitsFrom(int team, int division) const {
  return playsIn(team, division) ? -1
                                 : groupDivision(team, input->divisions[division].group);
}

Crossing RunContext::crossingOf(const std::string& divisionId, int home, int away) const {
  const DivisionContext* filed = divisionOf(divisionId);
  if (filed == nullptr || filed->division->group < 0) return {};
  auto own = [&](int team) {
    return playsIn(team, filed->index) ? filed->index : visitsFrom(team, filed->index);
  };
  const int host = own(home);
  const int visitor = own(away);
  if (host < 0 || visitor < 0 || host == visitor) return {};
  return {filed->division->group, host, visitor};
}

TeamLimits RunContext::limitsFor(const DivisionContext& division, int team) const {
  return team >= 0 && team < static_cast<int>(limits.size()) && limits[team]
             ? *limits[team]
             : limitsOf(division.settings());
}

const std::string& RunContext::zoneOf(const DivisionContext& division,
                                      int field) const {
  const Field* found = fieldById(field);
  return found != nullptr ? found->availability.timezone : division.zones.front();
}

TeamLimits limitsOf(const Settings& settings) {
  return {settings.doubleheaders == Doubleheaders::Never, weekPartMaximum(settings, false),
          weekPartMaximum(settings, true)};
}

namespace {

// Each team's divisions and limits. A required matchup's team that plays in
// none of the run's divisions keeps the limits of those it is placed in.
void readTeams(RunContext& context) {
  const Input& input = *context.input;
  context.divisionsOf.resize(input.teams.size());
  context.limits.resize(input.teams.size());
  auto keep = [&context](int team, const Division& division) {
    const TeamLimits limits = limitsOf(division.settings);
    std::optional<TeamLimits>& kept = context.limits[team];
    kept = kept ? TeamLimits{kept->oneADay || limits.oneADay,
                             std::min(kept->weekdays, limits.weekdays),
                             std::min(kept->weekend, limits.weekend)}
                : limits;
  };
  for (const DivisionContext& division : context.divisions)
    for (const int team : division.teams) {
      if (context.playsIn(team, division.index)) continue;
      context.divisionsOf[team].push_back(division.index);
      keep(team, *division.division);
    }
  for (const Matchup& matchup : input.required)
    if (const DivisionContext* division = context.divisionOf(matchup.divisionId))
      for (const int team : {matchup.home, matchup.away})
        if (context.divisionsOf[team].empty()) keep(team, *division->division);
}

// `DivisionContext::closedSlots`, each set the division's matchups name once.
void readClosed(const RunContext& context, DivisionContext& division) {
  const std::vector<std::vector<int>>& sets = context.input->closedDays;
  division.closedSlots.resize(sets.size());
  for (const Matchup& matchup : context.required) {
    if (matchup.closed < 0 || matchup.divisionId != division.division->id) continue;
    std::vector<uint8_t>& mask = division.closedSlots[static_cast<size_t>(matchup.closed)];
    if (!mask.empty() || division.slots.empty()) continue;
    const std::vector<int>& listed = sets[static_cast<size_t>(matchup.closed)];
    const std::set<int> days(listed.begin(), listed.end());
    for (const Slot& slot : division.slots) mask.push_back(days.count(slot.point.day) > 0 ? 1 : 0);
  }
}

}  // namespace

std::shared_ptr<RunContext> buildContext(std::shared_ptr<Input> input) {
  auto context = std::make_shared<RunContext>();
  context->input = input;
  context->clock = std::make_shared<LocalClock>();
  LocalClock& clock = *context->clock;
  context->divisions.resize(input->divisions.size());
  for (size_t index = 0; index < input->divisions.size(); ++index) {
    const Division& division = input->divisions[index];
    DivisionContext& out = context->divisions[index];
    out.index = static_cast<int>(index);
    out.division = &division;
    out.teams = division.participants;
    out.zones = divisionZones(*input, division.settings);
    out.bufferMs = division.settings.bufferMinutes * kMinute;
    out.playDays = playDaysOf(division.settings);
    divisionSlots(*input, division, static_cast<int>(index), clock, out);
    groupSlots(out);
    out.firstDay = INT32_MAX;
    for (const std::string& zone : out.zones)
      out.firstDay = std::min(
          out.firstDay, firstOpenDate(division, input->notBefore, input->zone(zone)));
    out.lastDay = division.settings.endsOn;
    context->divisionById.emplace(division.id, static_cast<int>(index));
  }
  readTeams(*context);
  for (DivisionContext& division : context->divisions) {
    for (size_t i = 0; i < input->fixed.size(); ++i) {
      const FixedGame& game = input->fixed[i];
      if (game.divisionId != division.division->id) continue;
      const FixedPoint fixed{
          static_cast<int>(i),
          clock.pointOf(game.start, input->zone(context->zoneOf(division, game.field)))};
      if (const Crossing crossing = context->crossingOf(game.divisionId, game.home, game.away))
        context->crossovers.push_back({fixed, crossing});
      else
        division.fixed.push_back(fixed);
      if (!input->hasWeeklyGames)
        context->weeklyGames.push_back({{game.home, game.away}, fixed.point});
    }
    for (const WeeklyGame& game : input->weeklyGames)
      if (game.divisionId == division.division->id)
        context->weeklyGames.push_back(
            {game.teams,
             clock.pointOf(game.start, input->zone(context->zoneOf(division, game.field)))});
  }
  if (input->partial) {
    context->active.assign(input->teams.size(), false);
    for (const int team : input->teamIds) context->active[team] = true;
  }
  context->levels = priorityLevels(*input);
  context->hasRequired = input->hasRequired;
  for (const Matchup& matchup : input->required)
    if (context->divisionById.count(matchup.divisionId) > 0) {
      context->required.push_back(matchup);
      context->required.back().crossing =
          context->crossingOf(matchup.divisionId, matchup.home, matchup.away);
    }

  const Occupancy occupancy(*context);
  for (DivisionContext& division : context->divisions) {
    division.fieldFree.resize(division.slots.size());
    for (size_t i = 0; i < division.slots.size(); ++i)
      division.fieldFree[i] = occupancy.fieldFits(division, division.slots[i]) ? 1 : 0;
    division.fieldSoft.resize(division.slots.size());
    for (size_t i = 0; i < division.slots.size(); ++i) {
      division.fieldSoft[i] = occupancy.fieldSoft(division, division.slots[i]) ? 1 : 0;
      if (division.fieldSoft[i] == 1) division.hasSoft = true;
    }
    // A required matchup may name a team outside the division's lists.
    std::vector<int> teams = division.teams;
    if (division.division->group >= 0)
      for (const int other : input->groups[division.division->group].divisions)
        for (const int team : context->divisions[other].teams)
          if (!contains(teams, team)) teams.push_back(team);
    for (const Matchup& matchup : context->required)
      if (matchup.divisionId == division.division->id)
        for (const int team : {matchup.home, matchup.away})
          if (!contains(teams, team)) teams.push_back(team);
    division.teamFree.assign(input->teams.size(), {});
    for (const int team : teams) {
      std::vector<uint8_t> free(division.slots.size());
      for (size_t i = 0; i < division.slots.size(); ++i)
        free[i] = occupancy.teamAvailability(division, team, division.slots[i]);
      division.teamFree[team] = std::move(free);
    }
    readClosed(*context, division);
  }
  return context;
}

int openSlots(const RunContext& context, const DivisionContext& division,
              const Matchup& matchup) {
  const std::vector<uint8_t>* a = division.freeOf(matchup.home);
  const std::vector<uint8_t>* b = division.freeOf(matchup.away);
  if (a == nullptr || b == nullptr) return 0;
  int count = 0;
  for (size_t i = 0; i < division.slots.size(); ++i)
    if (context.mayTake(division, matchup, static_cast<int>(i)))
      count += division.fieldFree[i] & (*a)[i] & (*b)[i];
  return count;
}

// ------------------------------------------------------------ occupancy

WeekPart gameWeekPart(int day) {
  const int weekday = static_cast<int>(((static_cast<int64_t>(day) + 3) % 7 + 7) % 7);
  const int monday = day - weekday;
  const bool weekend = weekday >= 5;
  return {static_cast<int64_t>(monday) * 2 + (weekend ? 1 : 0), weekend,
          monday + (weekend ? 5 : 0), monday + (weekend ? 6 : 4)};
}

int64_t weekPartMaximum(const Settings& settings, bool weekend) {
  const std::optional<int64_t>& max =
      weekend ? settings.maxGamesOnWeekend : settings.maxGamesOnWeekdays;
  return max.value_or(1);
}

namespace {

int64_t firstDayOf(const Hold& hold) { return floorDiv(hold.start - kDay, kDay); }
int64_t lastDayOf(const Hold& hold) { return floorDiv(hold.end + kDay, kDay); }

const std::vector<Hold> kNone;

}  // namespace

void DayBuckets::add(const Hold& hold) {
  for (int64_t day = firstDayOf(hold); day <= lastDayOf(hold); ++day)
    days_[day].push_back(hold);
}

void DayBuckets::remove(const Hold& hold) {
  for (int64_t day = firstDayOf(hold); day <= lastDayOf(hold); ++day) {
    const auto found = days_.find(day);
    if (found == days_.end()) continue;
    auto& list = found->second;
    const auto at = std::find_if(list.begin(), list.end(), [&](const Hold& entry) {
      return entry.id == hold.id;
    });
    if (at != list.end()) list.erase(at);
  }
}

const std::vector<Hold>& DayBuckets::near(Instant instant) const {
  const auto found = days_.find(floorDiv(instant, kDay));
  return found == days_.end() ? kNone : found->second;
}

Occupancy::Occupancy(const RunContext& context) : context_(context) {
  const Input& input = *context.input;
  int64_t id = 0;
  for (const Booking& booking : input.bookings) {
    const Hold hold{id++, booking.start, booking.end, booking.size, -1,
                    booking.fieldTimezone};
    if (booking.holdsManager) managerHolds(booking.teams, hold, true);
    if (booking.managerOnly) continue;
    if (booking.field >= 0)
      bucketsOf(booking.soft ? softFields_ : fields_, booking.field).add(hold);
    for (const int team : booking.teams) bucketsOf(teams_, team).add(hold);
  }
  for (const FixedGame& game : input.fixed) {
    const DivisionContext* division = context.divisionOf(game.divisionId);
    const Hold hold{id++, game.start, game.end, game.size,
                    division != nullptr ? division->bufferMs : -1};
    if (game.field >= 0) bucketsOf(fields_, game.field).add(hold);
    managerHolds({game.home, game.away}, hold, true);
    for (const int team : {game.home, game.away}) bucketsOf(teams_, team).add(hold);
    if (division != nullptr) {
      const int day =
          context.clock
              ->pointOf(game.start, input.zone(context.zoneOf(*division, game.field)))
              .day;
      dayCounts_[game.home][day]++;
      dayCounts_[game.away][day]++;
    }
  }
  for (const WeeklyPoint& game : context.weeklyGames)
    for (const int team : game.teams) weeklyCounts_[team][game.point.day]++;
}

void Occupancy::managerHolds(const std::vector<int>& teams, const Hold& hold,
                             bool add) {
  std::vector<int> seen;
  for (const int team : teams) {
    const int manager = context_.input->managerOf(team);
    if (manager < 0 || contains(seen, manager)) continue;
    seen.push_back(manager);
    DayBuckets& buckets = bucketsOf(managers_, manager);
    if (add)
      buckets.add(hold);
    else
      buckets.remove(hold);
  }
}

DayBuckets& Occupancy::bucketsOf(std::unordered_map<int, DayBuckets>& map,
                                 int key) {
  return map[key];
}

int Occupancy::gamesOn(int team, int day) const {
  const auto days = dayCounts_.find(team);
  if (days == dayCounts_.end()) return 0;
  const auto found = days->second.find(day);
  return found == days->second.end() ? 0 : found->second;
}

bool Occupancy::fieldFits(const DivisionContext& division, const Slot& slot) const {
  return !runsInto(fields_, division, slot);
}

bool Occupancy::fieldSoft(const DivisionContext& division, const Slot& slot) const {
  return runsInto(softFields_, division, slot);
}

bool Occupancy::runsInto(const std::unordered_map<int, DayBuckets>& holds,
                         const DivisionContext& division, const Slot& slot) const {
  const auto buckets = holds.find(slot.field);
  if (buckets == holds.end()) return false;
  const Field* field = context_.fieldById(slot.field);
  const Instant switchMs = field == nullptr ? 0 : field->switchMinutes * kMinute;
  for (const Hold& hold : buckets->second.near(slot.start)) {
    const Instant switching = hold.size >= 0 && hold.size != slot.size ? switchMs : 0;
    const Instant before = division.bufferMs + switching;
    const Instant after = (hold.bufferMs >= 0 ? hold.bufferMs : division.bufferMs) + switching;
    if (hold.start < slot.end + after && slot.start < hold.end + before) return true;
  }
  return false;
}

uint8_t Occupancy::teamAvailability(const DivisionContext& division, int team,
                                    const Slot& slot) const {
  // A visitor plays only on its own division's days too.
  if (const int own = context_.visitsFrom(team, division.index);
      own >= 0 && !context_.divisions[own].playsOn(slot.point.day))
    return kBusy;
  const TeamLimits limits = context_.limitsFor(division, team);
  const auto buckets = teams_.find(team);
  if (buckets != teams_.end())
    for (const Hold& hold : buckets->second.near(slot.start))
      if ((hold.fieldTimezone.empty() || hold.fieldTimezone == context_.zoneOf(division, slot.field)) &&
          hold.start < slot.end && slot.start < hold.end) return kBusy;
  if (limits.oneADay && gamesOn(team, slot.point.day) > 0) return kBusy;
  const int manager = context_.input->managerOf(team);
  if (manager >= 0) {
    const auto held = managers_.find(manager);
    if (held != managers_.end())
      for (const Hold& hold : held->second.near(slot.start))
        if (hold.start < slot.end && slot.start < hold.end) return kManagerBusy;
  }
  const WeekPart portion = gameWeekPart(slot.point.day);
  int64_t games = 0;
  const auto weekly = weeklyCounts_.find(team);
  if (weekly != weeklyCounts_.end())
    for (int day = portion.first; day <= portion.last; ++day) {
      const auto found = weekly->second.find(day);
      if (found != weekly->second.end()) games += found->second;
    }
  if (games >= limits.most(portion.weekend)) return kBusy;
  return kFree;
}

bool Occupancy::fits(const DivisionContext& division, int home, int away,
                     const Slot& slot) const {
  return fieldFits(division, slot) && teamAvailability(division, home, slot) == kFree &&
         teamAvailability(division, away, slot) == kFree;
}

void Occupancy::place(int64_t id, const DivisionContext& division, int home,
                      int away, const Slot& slot) {
  const Hold hold{kPlacedId + id, slot.start, slot.end, slot.size, division.bufferMs};
  managerHolds({home, away}, hold, true);
  bucketsOf(fields_, slot.field).add(hold);
  bucketsOf(teams_, home).add(hold);
  bucketsOf(teams_, away).add(hold);
  for (auto* counts : {&dayCounts_, &weeklyCounts_}) {
    (*counts)[home][slot.point.day]++;
    (*counts)[away][slot.point.day]++;
  }
}

void Occupancy::unplace(int64_t id, const DivisionContext& division, int home,
                        int away, const Slot& slot) {
  const Hold hold{kPlacedId + id, slot.start, slot.end, slot.size, division.bufferMs};
  managerHolds({home, away}, hold, false);
  bucketsOf(fields_, slot.field).remove(hold);
  bucketsOf(teams_, home).remove(hold);
  bucketsOf(teams_, away).remove(hold);
  for (auto* counts : {&dayCounts_, &weeklyCounts_}) {
    (*counts)[home][slot.point.day]--;
    (*counts)[away][slot.point.day]--;
  }
}

}  // namespace teamstation::scheduler
