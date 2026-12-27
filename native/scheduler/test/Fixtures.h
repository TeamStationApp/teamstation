#pragma once

// Requests the engine's C++ tests build: invented teams on an invented
// field in Chicago's zone, the shapes of src/common/autoScheduler/
// fixtures.test.ts and the exact suites, written as EngineRequest JSON.
#include <algorithm>
#include <map>
#include <string>
#include <utility>
#include <vector>

#include "Engine.h"
#include "Json.h"
#include "doctest.h"

namespace fixtures {

using teamstation::scheduler::json::Writer;

// Chicago's offsets from September 2026 to the end of 2027, as
// src/common/scheduler/engine.ts `zoneOffsets` reads them.
inline void chicago(Writer& out) {
  out.key("America/Chicago").beginArray();
  const std::pair<int64_t, int> offsets[] = {{1788220800000, -300},
                                             {1793516400000, -360},
                                             {1805011200000, -300},
                                             {1825570800000, -360}};
  for (const auto& [from, minutes] : offsets) {
    out.beginObject();
    out.key("fromUtc").integer(from);
    out.key("offsetMinutes").integer(minutes);
    out.endObject();
  }
  out.endArray();
}

struct Hours {
  std::vector<int> weekdays;
  std::string start;
  std::string end;
};

struct Period {
  std::string from;
  std::string until;  // empty: none
  std::vector<Hours> hours;
};

struct Division {
  int league = -1;  // -1: not sent
  std::string id = "sea_demo";
  std::vector<std::string> participants{"tem_hawks", "tem_owls", "tem_foxes", "tem_bears"};
  std::vector<std::string> fieldIds{"fld_one"};
  std::string fieldSize = "50/70";
  int gameMinutes = 90;
  int bufferMinutes = 10;
  int regularGames = 2;
  // An older server's keys, which the engine ignores: `exhibitionTeams` beside
  // the participants and `exhibitionGames` in the settings.
  bool olderKeys = false;
  std::string doubleheaders = "ifNecessary";
  int maxWeekdays = 200;
  int maxWeekend = 200;
  std::string preferGameOn = "weekend";
  std::string startsOn = "2027-03-01";
  std::string endsOn = "2027-03-31";
  std::vector<std::string> blackouts;
  std::vector<Period> windows{{"2027-03-01", "2027-03-31", {{{6}, "08:00", "18:00"}}}};
  // Its field priorities, in tenths; empty: not sent.
  std::map<std::string, int> fieldRanks;
};

struct Field {
  std::string id = "fld_one";
  std::vector<std::string> sizes{"46/60", "50/70"};
  std::vector<Hours> hours{{{1, 2, 3, 4, 5}, "17:30", "21:00"}, {{6}, "08:00", "18:00"}};
  bool windows = false;  // give `windows` as one period of the hours
  std::vector<std::string> blackouts;
  int switchMinutes = 30;
  std::string timezone = "America/Chicago";
  // Each league's hours on it, by league; an empty list for a league that does
  // not use it. Not sent when there are none.
  std::vector<std::vector<Hours>> leagues;
};

struct Group {
  std::string id = "grp_majors";
  std::vector<std::string> divisions;
  int interleague = 0;
  // A number for each of `divisions`; empty: `interleague`, sent as one.
  std::vector<int> each{};
};

struct Game {
  std::string key;
  std::string division = "sea_demo";
  std::string home;
  std::string away;
  bool exhibition = false;
  std::string field = "fld_one";  // empty: null
  std::string size = "50/70";     // empty: null
  int64_t start = 0;
  int minutes = 90;
};

struct Booking {
  std::string field;  // empty: null
  std::vector<std::string> teams;
  bool managerOnly = false;
  int64_t start = 0;
  int64_t end = 0;
  bool holdsManager = true;
  std::string fieldTimezone{};
  bool soft = false;
  std::string size{};  // empty: null
};

// Another league's booking of the field, holding no team: the run may book
// over it.
inline Booking softly(int64_t start, int64_t end, const std::string& field = "fld_one") {
  Booking booking{field, {}, false, start, end};
  booking.soft = true;
  return booking;
}

struct Required {
  std::string key;
  std::string division = "sea_demo";
  std::string home;
  std::string away;
  bool exhibition = false;
  int closed = -1;  // an index into `closedDays`; -1: not sent
};

struct Run {
  std::vector<std::string> leagues;  // not sent when empty
  std::vector<Group> groups;         // not sent when empty
  std::vector<Division> divisions{Division{}};
  std::vector<Field> fields{Field{}};
  std::vector<Game> fixed;
  std::vector<Booking> bookings;
  std::vector<std::pair<std::string, std::string>> headCoaches;
  bool required = false;
  std::vector<Required> matchups;
  std::vector<std::vector<std::string>> closedDays;  // not sent when empty
  bool partial = false;
  std::vector<std::string> teamIds;
  int64_t notBefore = 1792558800000;  // 2026-10-22T05:00:00Z
  double seed = 7;
  double limitMs = 45000;
  int64_t maxColumns = -1;
};

// An instant: "2027-03-06T14:00:00Z".
inline int64_t at(const std::string& iso) {
  const int day = teamstation::scheduler::parseDate(iso.substr(0, 10));
  const int hour = std::stoi(iso.substr(11, 2));
  const int minute = std::stoi(iso.substr(14, 2));
  return static_cast<int64_t>(day) * 86'400'000 + (hour * 60 + minute) * 60'000;
}

inline void hours(Writer& out, const std::vector<Hours>& list) {
  out.beginArray();
  for (const Hours& entry : list)
    for (const int weekday : entry.weekdays) {
      out.beginObject();
      out.key("weekday").integer(weekday);
      out.key("start").string(entry.start);
      out.key("end").string(entry.end);
      out.endObject();
    }
  out.endArray();
}

inline void strings(Writer& out, const std::vector<std::string>& list) {
  out.beginArray();
  for (const std::string& value : list) out.string(value);
  out.endArray();
}

inline void nullable(Writer& out, const std::string& value) {
  if (value.empty())
    out.null();
  else
    out.string(value);
}

inline void availability(Writer& out, const Field& field, const std::vector<Hours>& open) {
  out.beginObject();
  out.key("startsOn").string("2026-10-01");
  out.key("endsOn").string("2027-09-30");
  out.key("hours");
  hours(out, open);
  if (field.windows) {
    out.key("windows").beginArray().beginObject();
    out.key("from").string("0001-01-01");
    out.key("hours");
    hours(out, open);
    out.endObject().endArray();
  }
  out.key("blackouts");
  strings(out, field.blackouts);
  out.key("timezone").string(field.timezone);
  out.endObject();
}

inline std::string request(const Run& run) {
  Writer out;
  out.beginObject();
  out.key("input").beginObject();
  if (!run.leagues.empty()) {
    out.key("leagues");
    strings(out, run.leagues);
  }
  if (!run.groups.empty()) {
    out.key("groups").beginArray();
    for (const Group& group : run.groups) {
      out.beginObject();
      out.key("id").string(group.id);
      out.key("divisionIds");
      strings(out, group.divisions);
      out.key("interleagueGames");
      if (group.each.empty()) {
        out.integer(group.interleague);
      } else {
        out.beginObject();
        for (size_t i = 0; i < group.each.size(); ++i)
          out.key(group.divisions[i]).integer(group.each[i]);
        out.endObject();
      }
      out.endObject();
    }
    out.endArray();
  }
  out.key("divisions").beginArray();
  for (const Division& division : run.divisions) {
    out.beginObject();
    out.key("id").string(division.id);
    out.key("name").string(division.id);
    if (division.league >= 0) out.key("league").integer(division.league);
    out.key("participants");
    strings(out, division.participants);
    if (division.olderKeys) {
      out.key("exhibitionTeams");
      strings(out, {division.participants.front()});
    }
    out.key("settings").beginObject();
    out.key("fieldIds");
    strings(out, division.fieldIds);
    if (!division.fieldRanks.empty()) {
      out.key("fieldRanks").beginObject();
      for (const auto& [field, rank] : division.fieldRanks) out.key(field.c_str()).integer(rank);
      out.endObject();
    }
    out.key("fieldSize").string(division.fieldSize);
    out.key("gameMinutes").integer(division.gameMinutes);
    out.key("bufferMinutes").integer(division.bufferMinutes);
    out.key("regularGames").integer(division.regularGames);
    if (division.olderKeys) out.key("exhibitionGames").integer(2);
    out.key("doubleheaders").string(division.doubleheaders);
    out.key("maxGamesOnWeekdays").integer(division.maxWeekdays);
    out.key("maxGamesOnWeekend").integer(division.maxWeekend);
    out.key("preferGameOn").string(division.preferGameOn);
    out.key("startsOn").string(division.startsOn);
    out.key("endsOn").string(division.endsOn);
    out.key("blackouts");
    strings(out, division.blackouts);
    out.key("windows").beginArray();
    for (const Period& period : division.windows) {
      out.beginObject();
      out.key("from").string(period.from);
      if (!period.until.empty()) out.key("until").string(period.until);
      out.key("hours");
      hours(out, period.hours);
      out.endObject();
    }
    out.endArray();
    out.endObject();
    out.endObject();
  }
  out.endArray();
  out.key("fields").beginArray();
  for (const Field& field : run.fields) {
    out.beginObject();
    out.key("id").string(field.id);
    out.key("name").string(field.id);
    out.key("venueName").string("Demo Park");
    out.key("sizes");
    strings(out, field.sizes);
    out.key("availability");
    availability(out, field, field.hours);
    if (!field.leagues.empty()) {
      out.key("availabilityByLeague").beginArray();
      for (const std::vector<Hours>& open : field.leagues) {
        if (open.empty())
          out.null();
        else
          availability(out, field, open);
      }
      out.endArray();
    }
    out.key("switchMinutes").integer(field.switchMinutes);
    out.endObject();
  }
  out.endArray();
  out.key("bookings").beginArray();
  for (const Booking& booking : run.bookings) {
    out.beginObject();
    if (booking.managerOnly) out.key("managerOnly").boolean(true);
    if (!booking.fieldTimezone.empty()) out.key("fieldTimezone").string(booking.fieldTimezone);
    if (!booking.holdsManager) out.key("holdsManager").boolean(false);
    if (booking.soft) out.key("soft").boolean(true);
    out.key("key").string("bkg");
    out.key("fieldId");
    nullable(out, booking.field);
    out.key("size");
    nullable(out, booking.size);
    out.key("teamIds");
    strings(out, booking.teams);
    out.key("start").integer(booking.start);
    out.key("end").integer(booking.end);
    out.endObject();
  }
  out.endArray();
  out.key("fixed").beginArray();
  for (const Game& game : run.fixed) {
    out.beginObject();
    out.key("key").string(game.key);
    out.key("divisionId").string(game.division);
    out.key("homeTeamId").string(game.home);
    out.key("awayTeamId").string(game.away);
    out.key("exhibition").boolean(game.exhibition);
    out.key("fieldId");
    nullable(out, game.field);
    out.key("size");
    nullable(out, game.size);
    out.key("start").integer(game.start);
    out.key("end").integer(game.start + game.minutes * 60'000);
    out.endObject();
  }
  out.endArray();
  if (!run.headCoaches.empty()) {
    out.key("headCoaches").beginObject();
    for (const auto& [team, manager] : run.headCoaches) out.key(team).string(manager);
    out.endObject();
  }
  out.key("teamNames").beginObject();
  for (const char* team : {"tem_hawks", "tem_owls", "tem_foxes", "tem_bears", "tem_wolves",
                           "tem_lynx", "tem_otters"}) {
    std::string name = std::string(team).substr(4);
    name[0] = static_cast<char>(name[0] - 'a' + 'A');
    out.key(team).string("Demo " + name);
  }
  out.endObject();
  if (run.partial) {
    out.key("teamIds");
    strings(out, run.teamIds);
  }
  out.key("notBefore").integer(run.notBefore);
  out.key("seed").number(run.seed);
  if (!run.closedDays.empty()) {
    out.key("closedDays").beginArray();
    for (const std::vector<std::string>& days : run.closedDays) strings(out, days);
    out.endArray();
  }
  if (run.required) {
    out.key("required").beginArray();
    for (const Required& matchup : run.matchups) {
      out.beginObject();
      out.key("key").string(matchup.key);
      out.key("divisionId").string(matchup.division);
      out.key("homeTeamId").string(matchup.home);
      out.key("awayTeamId").string(matchup.away);
      out.key("exhibition").boolean(matchup.exhibition);
      if (matchup.closed >= 0) out.key("closed").integer(matchup.closed);
      out.endObject();
    }
    out.endArray();
  }
  out.endObject();
  out.key("offsets").beginObject();
  chicago(out);
  out.endObject();
  out.key("limitMs").number(run.limitMs);
  if (run.maxColumns >= 0) out.key("maxColumns").integer(run.maxColumns);
  out.endObject();
  return out.text();
}

// The request read and its context built.
inline std::shared_ptr<teamstation::scheduler::RunContext> context(const Run& run) {
  using namespace teamstation::scheduler;
  return buildContext(readRequest(json::parse(request(run))).input);
}

inline teamstation::scheduler::json::Value result(const std::string& text) {
  return teamstation::scheduler::json::parse(text);
}

// A build's result, with the HiGHS solver or a stand-in.
inline teamstation::scheduler::json::Value build(
    const Run& run, const teamstation::scheduler::Solver* solve = nullptr,
    const teamstation::scheduler::ExactOptions* options = nullptr) {
  using namespace teamstation::scheduler;
  if (solve == nullptr && options == nullptr) return result(buildSchedule(request(run)));
  const Solver highs = highsSolver(run.seed);
  return result(buildSchedule(request(run), solve != nullptr ? *solve : highs, options));
}

inline std::string text(const teamstation::scheduler::json::Value* value) {
  REQUIRE(value != nullptr);
  return value->string;
}

inline double number(const teamstation::scheduler::json::Value* value) {
  REQUIRE(value != nullptr);
  return value->number;
}

// The first option's games.
inline const std::vector<teamstation::scheduler::json::Value>& games(
    const teamstation::scheduler::json::Value& built) {
  const auto* options = built.find("options");
  REQUIRE(options != nullptr);
  REQUIRE(!options->array.empty());
  return options->array.front().find("games")->array;
}

// The settled regular count of the first division.
inline int regular(const teamstation::scheduler::json::Value& built, size_t division = 0) {
  const auto* targets = built.find("targets");
  REQUIRE(targets != nullptr);
  REQUIRE(targets->array.size() > division);
  return static_cast<int>(targets->array[division].find("regular")->number);
}

// A league's division of `count` teams, `tem_<prefix>_1` on, on its own field
// `fld_<prefix>` of the league.
inline Division leagueDivision(const std::string& prefix, int league, int count, int games) {
  Division division;
  division.id = "sea_" + prefix;
  division.league = league;
  division.participants.clear();
  for (int i = 1; i <= count; ++i)
    division.participants.push_back("tem_" + prefix + "_" + std::to_string(i));
  division.fieldIds = {"fld_" + prefix};
  division.regularGames = games;
  division.maxWeekdays = 1;
  division.maxWeekend = 1;
  division.startsOn = "2027-03-01";
  division.endsOn = "2027-06-13";
  division.windows = {
      {"2027-03-01", "2027-06-13", {{{1, 2, 3, 4, 5}, "17:00", "21:00"}, {{6}, "08:00", "18:00"}}}};
  return division;
}

inline Field leagueField(const std::string& prefix, int league, int leagues,
                         const std::vector<Hours>& open) {
  Field field;
  field.id = "fld_" + prefix;
  field.hours = open;
  field.leagues.resize(static_cast<size_t>(leagues));
  field.leagues[static_cast<size_t>(league)] = open;
  return field;
}

// Westside and Eastside, each with Majors and Minors on fields of their own;
// the two Majors in one group. Westside plays weekday evenings and Saturdays,
// Eastside a little later on weekdays and Saturday mornings only.
inline Run twoLeagues(int teams = 4, int games = 12, int interleague = 3) {
  Run run;
  run.leagues = {"lea_west", "lea_east"};
  const std::vector<Hours> west{{{1, 2, 3, 4, 5}, "17:30", "19:10"}, {{6}, "08:00", "18:00"}};
  const std::vector<Hours> east{{{1, 2, 3, 4, 5}, "18:00", "19:45"}, {{6}, "08:30", "13:00"}};
  run.divisions = {leagueDivision("westmajors", 0, teams, games),
                   leagueDivision("westminors", 0, 4, 4),
                   leagueDivision("eastmajors", 1, teams, games),
                   leagueDivision("eastminors", 1, 4, 4)};
  run.fields = {leagueField("westmajors", 0, 2, west), leagueField("westminors", 0, 2, west),
                leagueField("eastmajors", 1, 2, east), leagueField("eastminors", 1, 2, east)};
  run.groups = {{"grp_majors", {"sea_westmajors", "sea_eastmajors"}, interleague}};
  return run;
}

// Three leagues' 10U divisions, of these sizes, in one group.
inline Run threeLeagues(const std::vector<int>& sizes, int games, int interleague) {
  Run run;
  run.leagues = {"lea_west", "lea_east", "lea_north"};
  run.divisions.clear();
  run.fields.clear();
  Group group{"grp_10u", {}, interleague};
  const char* names[] = {"west", "east", "north"};
  for (int league = 0; league < 3; ++league) {
    const std::string name = names[league];
    run.divisions.push_back(
        leagueDivision(name, league, sizes[static_cast<size_t>(league)], games));
    run.fields.push_back(leagueField(
        name, league, 3, {{{1, 2, 3, 4, 5}, "17:30", "19:10"}, {{6}, "08:00", "18:00"}}));
    group.divisions.push_back(run.divisions.back().id);
  }
  run.groups = {group};
  return run;
}

// A division each of these sizes, `l0` on, all in one group at these numbers of
// crossovers, each with `own` games of its own as well. Each is of a league of
// its own, or of the one `leagues` gives.
inline Run groupOf(const std::vector<int>& sizes, const std::vector<int>& each, int own = 0,
                   std::vector<int> leagues = {}) {
  Run run;
  run.divisions.clear();
  run.fields.clear();
  if (leagues.empty())
    for (size_t i = 0; i < sizes.size(); ++i) leagues.push_back(static_cast<int>(i));
  const int count = *std::max_element(leagues.begin(), leagues.end()) + 1;
  for (int league = 0; league < count; ++league)
    run.leagues.push_back("lea_" + std::to_string(league));
  Group group{"grp", {}, 0, each};
  for (size_t i = 0; i < sizes.size(); ++i) {
    const std::string name = "l" + std::to_string(i);
    run.divisions.push_back(leagueDivision(name, leagues[i], sizes[i], each[i] + own));
    run.fields.push_back(leagueField(
        name, leagues[i], count,
        {{{1, 2, 3, 4, 5}, "17:30", "19:10"}, {{6}, "08:00", "18:00"}}));
    group.divisions.push_back(run.divisions.back().id);
  }
  run.groups = {group};
  return run;
}

// The largest run one build supports, or a league more: each league a 10-team
// 10U, all in one group of 4 interleague games, and an 8-team Minors, on 300
// slots each (75 days of four).
inline Run largestRun(int leagues) {
  Run run;
  run.divisions.clear();
  run.fields.clear();
  Group group{"grp_10u", {}, 4};
  const std::vector<int> everyDay{0, 1, 2, 3, 4, 5, 6};
  for (int league = 0; league < leagues; ++league) {
    run.leagues.push_back("lea_" + std::to_string(league));
    for (const auto& [prefix, teams] : {std::pair<std::string, int>{"tens", 10}, {"minors", 8}}) {
      const std::string name = prefix + std::to_string(league);
      Division division = leagueDivision(name, league, teams, 12);
      division.endsOn = "2027-05-14";
      division.windows = {{"2027-03-01", "2027-05-14", {{everyDay, "08:00", "14:30"}}}};
      run.divisions.push_back(division);
      run.fields.push_back(leagueField(name, league, leagues, {{everyDay, "08:00", "14:30"}}));
      if (teams == 10) group.divisions.push_back(division.id);
    }
  }
  run.groups = {group};
  return run;
}

}  // namespace fixtures
