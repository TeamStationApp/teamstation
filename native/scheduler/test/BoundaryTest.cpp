// The JSON boundary, the calendar and the request reader.
#include "Calendar.h"
#include "Engine.h"
#include "Fixtures.h"
#include "Json.h"
#include "doctest.h"

using namespace teamstation::scheduler;

TEST_CASE("JSON reads every value, escapes included, and refuses what is not JSON") {
  const json::Value value = json::parse(
      R"( {"a": [1, -2.5e1, true, false, null], "b": "x\n\"\\\/\b\f\r\t\u00e9\ud83d\ude00", "c": {}, "d": []} )");
  REQUIRE(value.type == json::Value::Type::Object);
  const json::Value* a = value.find("a");
  REQUIRE(a != nullptr);
  CHECK(a->array.size() == 5);
  CHECK(a->array[1].number == -25);
  CHECK(a->array[2].boolean);
  CHECK(!a->array[3].boolean);
  CHECK(a->array[4].isNull());
  CHECK(value.find("b")->string == "x\n\"\\/\b\f\r\t\xc3\xa9\xf0\x9f\x98\x80");
  CHECK(value.find("missing") == nullptr);
  CHECK(a->find("a") == nullptr);
  CHECK(json::parse("\"\\u0041\\u07ff\\uffff\"").string == "A\xdf\xbf\xef\xbf\xbf");
  // A surrogate pair counts only as one: a high surrogate before any other
  // escape, or a lone low one, is the replacement character, and the escape
  // after it is read as itself.
  const std::string replacement = "\xef\xbf\xbd";
  CHECK(json::parse("\"\\ud83d\\u0041\"").string == replacement + "A");
  CHECK(json::parse("\"\\ud83d\\ud83d\\ude00\"").string == replacement + "\xf0\x9f\x98\x80");
  CHECK(json::parse("\"\\ud83dx\"").string == replacement + "x");
  CHECK(json::parse("\"\\ud83d\"").string == replacement);
  CHECK(json::parse("\"\\ude00\"").string == replacement);
  CHECK(json::parse("\"\\udbff\\udfff\"").string == "\xf4\x8f\xbf\xbf");
  for (const char* bad : {"", "{", "[1,", "[1 2]", "{\"a\" 1}", "{1: 2}", "{\"a\": 1 \"b\"}",
                          "\"open", "\"bad \\q\"", "\"\\u12\"", "\"\\uzzzz\"", "tru", "-",
                          "1.2.3", "[] []", "\"\\"})
    CHECK_THROWS_AS(json::parse(bad), json::Error);
  std::string deep;
  for (int i = 0; i < 70; ++i) deep += "[";
  CHECK_THROWS_AS(json::parse(deep), json::Error);
}

TEST_CASE("the JSON writer separates values and escapes strings") {
  json::Writer out;
  out.beginObject();
  out.key("n").number(1.5);
  out.key("i").number(5);
  out.key("big").integer(-1792558800000);
  out.key("inf").number(1.0 / 0.0);
  out.key("s").string("a\"b\\c\nd\re\tf\x01");
  out.key("list").beginArray().boolean(true).boolean(false).null().endArray();
  out.endObject();
  CHECK(out.text() ==
        R"({"n":1.5,"i":5,"big":-1792558800000,"inf":null,"s":"a\"b\\c\nd\re\tf\u0001","list":[true,false,null]})");
}

TEST_CASE("calendar dates and wall times") {
  CHECK(parseDate("1970-01-01") == 0);
  CHECK(parseDate("1969-12-31") == -1);
  CHECK(dateString(parseDate("0001-01-01")) == "0001-01-01");
  CHECK(dateString(parseDate("2027-03-14")) == "2027-03-14");
  CHECK(dateString(parseDate("2400-02-29")) == "2400-02-29");
  CHECK(weekdayOf(parseDate("2027-03-06")) == 6);
  CHECK(weekdayOf(parseDate("1969-12-28")) == 0);
  for (const char* bad : {"2027-3-06", "2027-13-01", "2027-00-10", "2027-01-32", "20x7-01-01"})
    CHECK_THROWS_AS(parseDate(bad), std::invalid_argument);
  CHECK(wallMinutes("24:00") == 1440);
  CHECK(wallMinutes("08:05") == 485);
  for (const char* bad : {"8:00", "08-00", "0a:00"})
    CHECK_THROWS_AS(wallMinutes(bad), std::invalid_argument);
  CHECK(isoString(0) == "1970-01-01T00:00:00.000Z");
  CHECK(isoString(-1) == "1969-12-31T23:59:59.999Z");
  CHECK(isoString(fixtures::at("2027-03-06T14:05:00Z") + 7) == "2027-03-06T14:05:00.007Z");
  CHECK(floorDiv(-7, 2) == -4);
  CHECK(floorDiv(7, -2) == -4);
  CHECK(floorDiv(6, 3) == 2);
}

TEST_CASE("field and division hours close again during the repeated hour") {
  for (const bool narrowField : {true, false}) {
    fixtures::Run run;
    auto& division = run.divisions.front();
    division.startsOn = division.endsOn = "2026-11-01";
    division.gameMinutes = 30;
    const fixtures::Hours narrow{{0}, "01:30", "02:30"};
    const fixtures::Hours broad{{0}, "00:00", "04:00"};
    division.windows = {{division.startsOn, division.endsOn, {narrowField ? broad : narrow}}};
    run.fields.front().hours = {narrowField ? narrow : broad};
    const auto context = fixtures::context(run);
    const auto& slots = context->divisions.front().slots;
    REQUIRE_FALSE(slots.empty());
    CHECK(slots.front().start == fixtures::at("2026-11-01T06:30:00Z"));
    CHECK(slots.back().end == fixtures::at("2026-11-01T08:30:00Z"));
    for (const Slot& slot : slots)
      CHECK((slot.end <= fixtures::at("2026-11-01T07:00:00Z") ||
             slot.start >= fixtures::at("2026-11-01T07:30:00Z")));
  }
}

TEST_CASE("wall times read through a zone's offsets, across a daylight-saving change") {
  ZoneOffsets chicago;
  chicago.from = {1788220800000, 1793516400000, 1805011200000, 1825570800000};
  chicago.minutes = {-300, -360, -300, -360};
  CHECK(ZoneOffsets{}.offsetAt(0) == 0);
  CHECK(chicago.offsetAt(0) == -300);
  const int march14 = parseDate("2027-03-14");
  // 02:30 does not exist on March 14: it becomes the first step after the gap.
  CHECK_THROWS_AS(gameTime(march14, 150, chicago), SkippedTime);
  CHECK(wallInstant(march14, 150, chicago) == fixtures::at("2027-03-14T08:00:00Z"));
  CHECK(wallInstant(march14, 60, chicago) == fixtures::at("2027-03-14T07:00:00Z"));
  CHECK(wallInstant(march14, 1440, chicago) == fixtures::at("2027-03-15T05:00:00Z"));
  CHECK(calendarDay(fixtures::at("2027-03-07T01:00:00Z"), chicago) == parseDate("2027-03-06"));
  CHECK_THROWS_AS(gameTime(march14, 1440, chicago), SkippedTime);
  // A zone that skips longer than two hours has no such wall time at all.
  ZoneOffsets jump;
  jump.from = {0, fixtures::at("2027-03-14T02:00:00Z")};
  jump.minutes = {0, 240};
  CHECK_THROWS_AS(wallInstant(march14, 150, jump), SkippedTime);
}

TEST_CASE("a request that is not an EngineRequest is a broken failure") {
  for (const char* bad :
       {"[]", "{\"input\": {}}", "{\"input\": {\"fields\": 1}}",
        R"({"input": {"fields": [], "divisions": [], "bookings": [], "fixed": [], "teamNames": [], "notBefore": 0, "seed": 1}, "offsets": {}})",
        R"({"input": {"fields": [], "divisions": [], "bookings": [], "fixed": [], "teamNames": {}, "notBefore": "x", "seed": 1}, "offsets": {}})",
        R"({"input": {"fields": [], "divisions": [], "bookings": [], "fixed": [], "teamNames": {}, "notBefore": 0, "seed": 1, "headCoaches": []}, "offsets": {}})",
        R"({"input": {"fields": [], "divisions": [], "bookings": [], "fixed": [], "teamNames": {}, "notBefore": 0, "seed": 1}, "offsets": []})",
        R"({"input": {"fields": [], "divisions": [], "bookings": [], "fixed": [], "teamNames": {}, "notBefore": 0, "seed": 1}, "offsets": {"Z": []}})",
        R"({"input": {"fields": [], "divisions": [], "bookings": [{"teamIds": [1]}], "fixed": [], "teamNames": {}, "notBefore": 0, "seed": 1}, "offsets": {}})",
        R"({"input": {"fields": [], "divisions": [], "bookings": [{"managerOnly": 1, "teamIds": []}], "fixed": [], "teamNames": {}, "notBefore": 0, "seed": 1}, "offsets": {}})",
        R"({"input": {"fields": [], "divisions": [], "bookings": [{"soft": 1, "teamIds": [], "start": 0, "end": 1}], "fixed": [], "teamNames": {}, "notBefore": 0, "seed": 1}, "offsets": {}})"}) {
    const json::Value answer = fixtures::result(buildSchedule(bad));
    CHECK(fixtures::text(answer.find("kind")) == "failure");
    CHECK(fixtures::text(answer.find("failure")) == "broken");
  }
  // A field's zone the request sends no offsets for.
  fixtures::Run run;
  std::string request = fixtures::request(run);
  const std::string zone = "\"America/Chicago\"";
  request.replace(request.find(zone), zone.size(), "\"Europe/Nowhere\"");
  const json::Value nowhere = fixtures::result(buildSchedule(request));
  CHECK(fixtures::text(nowhere.find("message")).find("Europe/Nowhere") != std::string::npos);
  // A field listed twice.
  fixtures::Run twice;
  twice.fields.push_back(fixtures::Field{});
  CHECK(fixtures::text(fixtures::build(twice).find("message")).find("twice") != std::string::npos);
  // A division with games of no length.
  fixtures::Run empty;
  empty.divisions[0].gameMinutes = 0;
  CHECK(fixtures::text(fixtures::build(empty).find("kind")) == "failure");
  // A negative buffer between games, which could leave no time between
  // starts, is refused rather than run.
  for (const int buffer : {-1, -90, -200}) {
    fixtures::Run negative;
    negative.divisions[0].bufferMinutes = buffer;
    const json::Value answer = fixtures::build(negative);
    CHECK(fixtures::text(answer.find("failure")) == "broken");
    CHECK(fixtures::text(answer.find("message")).find("bufferMinutes") != std::string::npos);
  }
}

TEST_CASE("a booking is soft only where the request says so") {
  fixtures::Run run;
  run.bookings = {fixtures::softly(0, 1), {"fld_one", {}, false, 0, 1}};
  std::string request = fixtures::request(run);
  const auto read = [&request] { return readRequest(json::parse(request)).input->bookings; };
  REQUIRE(read().size() == 2);
  CHECK(read()[0].soft);
  CHECK(!read()[1].soft);
  const std::string flag = "\"soft\":true";
  request.replace(request.find(flag), flag.size(), "\"soft\":false");
  CHECK(!read()[0].soft);
}

TEST_CASE("the request's optional parts: weekly games, no head coaches, the UTC fallback") {
  fixtures::Run run;
  run.fields.clear();
  const auto context = fixtures::context(run);
  REQUIRE(context->divisions.size() == 1);
  CHECK(context->divisions[0].zones == std::vector<std::string>{"UTC"});
  CHECK(context->divisions[0].slots.empty());
  CHECK(context->input->teamName(context->input->teams.intern("tem_new")) == "tem_new");
  CHECK(context->input->teamName(context->input->teams.find("tem_hawks")) == "Demo Hawks");
  CHECK(context->input->managerOf(-1) == -1);
  CHECK(context->input->managerOf(1000) == -1);
  CHECK(context->fieldById(-1) == nullptr);
  CHECK(context->divisionOf("sea_none") == nullptr);
  CHECK(Names{}.find("x") == -1);
}

TEST_CASE("the request's leagues and groups: each league's times on a field, and what is refused") {
  fixtures::Run run = fixtures::twoLeagues();
  // Both Majors on one field: Westside's evenings, Eastside's Saturdays.
  run.divisions[2].fieldIds = {"fld_westmajors"};
  run.fields[0].leagues[1] = {{{6}, "09:00", "11:00"}};
  const auto context = fixtures::context(run);
  const Input& input = *context->input;
  CHECK(input.divisions[0].league == 0);
  CHECK(input.divisions[3].league == 1);
  REQUIRE(input.groups.size() == 1);
  CHECK(input.groups[0].id == "grp_majors");
  CHECK(input.groups[0].divisions == std::vector<int>{0, 2});
  CHECK(input.divisions[0].interleague == 3);
  CHECK(input.divisions[1].group == -1);
  CHECK(input.divisions[1].interleague == 0);
  CHECK(input.divisions[2].interleague == 3);
  CHECK(input.fields[1].availabilityOf(1) == nullptr);
  CHECK(input.fields[1].availabilityOf(2) == nullptr);
  CHECK(input.fields[1].availabilityOf(-1) == nullptr);
  REQUIRE(!context->divisions[2].slots.empty());
  for (const Slot& slot : context->divisions[2].slots) CHECK(slot.point.weekday == 6);
  bool evenings = false;
  for (const Slot& slot : context->divisions[0].slots) evenings |= slot.point.weekday == 3;
  CHECK(evenings);
  // A field its league has no times on gives no slots.
  run.fields[0].leagues[1] = {};
  CHECK(fixtures::context(run)->divisions[2].slots.empty());

  // Without any of it, the run is one league's.
  const auto plain = fixtures::context(fixtures::Run{});
  CHECK(plain->input->groups.empty());
  CHECK(plain->input->divisions[0].league == 0);
  CHECK(plain->input->fields[0].availabilityOf(0) == &plain->input->fields[0].availability);

  auto message = [](const fixtures::Run& bad) {
    const json::Value answer = fixtures::build(bad);
    CHECK(fixtures::text(answer.find("failure")) == "broken");
    return fixtures::text(answer.find("message"));
  };
  fixtures::Run bad = fixtures::twoLeagues();
  bad.divisions[1].league = 2;
  CHECK(message(bad).find("league is not in the run") != std::string::npos);
  bad = fixtures::twoLeagues();
  bad.groups[0].divisions.push_back("sea_none");
  CHECK(message(bad).find("division is not in the run") != std::string::npos);
  bad = fixtures::twoLeagues();
  bad.groups.push_back({"grp_again", {"sea_eastmajors"}, 1});
  CHECK(message(bad).find("is in two groups") != std::string::npos);
  bad = fixtures::twoLeagues();
  bad.groups[0].interleague = -1;
  CHECK(message(bad).find("interleagueGames") != std::string::npos);

  // A number for each division.
  fixtures::Run each = fixtures::twoLeagues();
  each.groups[0].each = {4, 0};
  const auto apart = fixtures::context(each);
  CHECK(apart->input->divisions[0].interleague == 4);
  CHECK(apart->input->divisions[2].interleague == 0);
  CHECK(asksAny(*apart->input, 0));
  each.groups[0].each = {0, 0};
  CHECK(!asksAny(*fixtures::context(each)->input, 0));
  each.groups[0].each = {4, -1};
  CHECK(message(each).find("interleagueGames is negative") != std::string::npos);
  each.groups[0].each = {4};  // none for the second
  CHECK(message(each).find("sea_eastmajors") != std::string::npos);

  // A game's closed days are one of the sets sent.
  fixtures::Run closed;
  closed.required = true;
  closed.closedDays = {{"2027-03-06"}};
  closed.matchups = {{"r", "sea_demo", "tem_hawks", "tem_owls", false, 0}};
  CHECK(fixtures::context(closed)->required.front().closed == 0);
  closed.matchups[0].closed = 1;
  CHECK(message(closed).find("closed days are not in the list") != std::string::npos);
}
