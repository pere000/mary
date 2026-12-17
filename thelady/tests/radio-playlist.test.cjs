const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const player = readFileSync(join(__dirname, "../music.html"), "utf8");
function section(start, end) {
    const from = player.indexOf(start);
    const to = player.indexOf(end, from);
    assert.ok(from >= 0 && to > from, `Missing player section: ${start}`);
    return player.slice(from, to);
}

function createParser() {
    const context = {
        URL,
        csvSafeField: value => value.replace(/\|/g, " - ").replace(/\s+/g, " ").trim(),
        validate(record) {
            if (!record.author || !record.title || !record.urlFileName) throw new Error("Missing field");
        }
    };
    vm.createContext(context);
    vm.runInContext(section("function radioPlaylistFormat(", "function youtubeVideoId("), context);
    vm.runInContext(section("function parseM3U(", "/* =========================================================\n   LOAD RADIO PLAYLIST"), context);
    return context;
}

test("standalone copy fetches GitHub playlists directly and uses the local proxy for others", async () => {
    const copy = readFileSync(join(__dirname, "../music-github.html"), "utf8");
    const start = copy.lastIndexOf("function isLocalServer()", copy.indexOf("async function fetchPlaylist("));
    const end = copy.indexOf("async function loadCSV(", start);
    assert.ok(start >= 0 && end > start);
    const requests = [];
    const base = "https://raw.githubusercontent.com/pere000/mary/main/thelady/";
    const context = {
        URL,
        document: { baseURI: base },
        location: { hostname: "localhost" },
        window: { location: { origin: "http://localhost:8080", href: "http://localhost:8080/music-github.html" } },
        serverURL: url => new URL(url, base).href,
        cacheBustedURL: url => url,
        fetch: async url => requests.push(url)
    };
    vm.createContext(context);
    vm.runInContext(copy.slice(start, end), context);
    await context.fetchPlaylist("csv/a01songs.csv");
    await context.fetchPlaylist("https://example.com/stations.pls");
    assert.equal(requests[0], `${base}csv/a01songs.csv`);
    const proxy = new URL(requests[1]);
    assert.equal(proxy.origin + proxy.pathname, "http://localhost:8080/tace-fetch.php");
    assert.equal(proxy.searchParams.get("url"), "https://example.com/stations.pls");
});

test("PLS entries preserve numerical order, titles and URLs containing equals signs", () => {
    const parser = createParser();
    const records = parser.parseRadioPlaylist(
        "\uFEFF[playlist]\r\nTitle2=Second | Music\r\nFile2=../second.mp3?a=b\r\nfile1=https://example.com/first\r\ntitle1=First\r\nNumberOfEntries=2\r\n",
        "https://example.com/stations.PLS?id=123"
    );
    assert.deepEqual(Array.from(records, record => [record.title, record.urlFileName]), [
        ["First", "https://example.com/first"],
        ["Second - Music", "../second.mp3?a=b"]
    ]);
});

test("invalid or empty PLS playlists produce explicit errors", () => {
    const parser = createParser();
    for (const text of [
        "File1=https://example.com/stream",
        "[playlist]\nFile1=",
        "[playlist]\nFile1=https://example.com/a\nfile1=https://example.com/b",
        "[playlist]\nNumberOfEntries=0"
    ]) {
        assert.throws(() => parser.parseRadioPlaylist(text, "station.pls"), /PLS/);
    }
});

test("XSPF tracks preserve metadata and resolve XML base URLs", () => {
    const parser = createParser();
    const namespace = "http://xspf.org/ns/0/";
    const node = (localName, textContent = "", children = [], base = "") => ({
        localName, textContent, children, namespaceURI: namespace,
        getAttributeNS: () => base
    });
    const track = node("track", "", [
        node("creator", "Artist | Band"),
        node("title", "Song"),
        node("location", "live.mp3")
    ]);
    const root = node("playlist", "", [node("trackList", "", [track])], "../radio/");
    parser.DOMParser = class {
        parseFromString() {
            return { documentElement: root, doctype: null, getElementsByTagName: () => [] };
        }
    };
    const records = parser.parseRadioPlaylist("xml", "stations.xspf", "https://example.com/lists/stations.xspf");
    assert.equal(records[0].urlFileName, "https://example.com/radio/live.mp3");
    assert.equal(records[0].author, "Artist - Band");
    assert.equal(records[0].title, "Song");
    track.children = [node("title", "Missing location")];
    assert.throws(() => parser.parseRadioPlaylist("xml", "stations.xspf"), /no playable location/);
});

test("a PLS URL loads a primary playlist and resolves relative entries", async () => {
    const context = createParser();
    Object.assign(context, {
        fetchPlaylist: async () => ({
            ok: true,
            text: async () => "[playlist]\nFile1=../live.mp3\nTitle1=Live\nFile2=https://example.com/other\n"
        }),
        isHTTP: value => /^https?:\/\//i.test(value),
        state: {},
        getHashRowIndex: () => null,
        fillRecordFields() {},
        showRecord() {},
        updateSourceType() {},
        updateStationList() {},
        stationSelect: {},
        isCSV: () => false,
        isBlockedRemoteHTTP: () => false,
        playRecord: async (record, explicit) => {
            context.played = [record.urlFileName, explicit];
            context.state.playing = true;
        },
        message() {},
        updateDebug() {}
    });
    vm.runInContext(section("async function loadRadioPlaylist(", "/* =========================================================\n   NOW PLAYING"), context);
    await context.loadRadioPlaylist("https://example.com/stations/list.pls?id=1", true, true, true);
    assert.deepEqual(context.played, ["https://example.com/live.mp3", true]);
    assert.equal(context.state.series.length, 2);
    assert.equal(context.state.series[0].title, "Live");
});
