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

function createPlayer() {
    const listeners = {};
    const played = [];
    const select = {
        options: [],
        value: "",
        disabled: true,
        replaceChildren() { this.options = []; },
        append(option) { this.options.push(option); }
    };
    const context = {
        state: {
            sourceType: "csv",
            series: [
                { author: "A", title: "Nested", urlFileName: "nested.csv" },
                { author: "A", title: "Primary next", urlFileName: "primary.mp3" }
            ],
            index: 0,
            currentUrl: "nested.csv",
            playing: false,
            paused: false
        },
        activeSecondaryPlaylist: null,
        secondaryPlaybackInProgress: false,
        youtubePlaylistGeneration: 0,
        primaryMediaGeneration: 0,
        primaryPlaybackRequested: false,
        handlingAudioEnd: false,
        autoplayCheckbox: { checked: true },
        repeatCheckbox: { checked: false },
        stationSelect: {
            value: "0",
            addEventListener: (name, callback) => { listeners[`station-${name}`] = callback; }
        },
        youtubePlaylistSelect: select,
        youtubePlayer: null,
        document: { createElement: () => ({}) },
        audio: {
            pause() {},
            play: async () => { played.push(context.state.currentUrl); },
            addEventListener: (name, callback) => { listeners[name] = callback; }
        },
        fetchPlaylist: async () => ({
            ok: true,
            text: async () => "Author|Title|urlFileName|urlLyric\nA|One|one.mp3|\nA|Two|two.mp3|"
        }),
        cacheBustedURL: value => value,
        serverURL: value => value,
        isCSV: value => value.endsWith(".csv"),
        isRadioPlaylist: () => false,
        isStream: () => false,
        isYouTube: value => value.startsWith("https://youtube.example/"),
        normalizeYouTubeUrl: () => "https://youtube.example/video",
        validate() {},
        registerPublicPlaylistEntries() {},
        clearHTTPGuard() {},
        hideAutoplayPrompt() {},
        stopPrimaryNoAudioTimer() {},
        stopPrimaryStallMonitor() {},
        stopMetadataMonitor() {},
        fillRecordFields() {},
        showRecord() {},
        updateSourceType() {},
        updateStationList() {},
        updateDebug() {},
        rememberLastPlayback() {},
        guardRemoteRequest: () => true,
        resetPrimaryRecovery() {},
        playAttemptGeneration: 0,
        message() {},
        prepareRecord(record) {
            context.activeSecondaryPlaylist = null;
            context.state.currentUrl = record.urlFileName;
            context.primaryMediaGeneration++;
        },
        console
    };
    vm.createContext(context);
    vm.runInContext(
        section("async function loadCSVIntoSecondary(", "/* =========================================================\n   LOAD CSV"),
        context
    );
    vm.runInContext(
        section('audio.addEventListener(\n    "ended"', "/* =========================================================\n   AUDIO ERROR"),
        context
    );
    vm.runInContext(
        section('stationSelect.addEventListener(', "/* =========================================================\n   YOUTUBE PLAYLIST SELECT"),
        context
    );
    return { context, listeners, played, select };
}

test("only the playing playlist is highlighted", () => {
    function select() {
        return {
            disabled: false,
            highlighted: false,
            classList: {
                toggle(name, enabled) {
                    assert.equal(name, "is-playing");
                    this.owner.highlighted = enabled;
                }
            }
        };
    }

    const primary = select();
    const secondary = select();
    primary.classList.owner = primary;
    secondary.classList.owner = secondary;
    const context = {
        state: { playing: true },
        activeSecondaryPlaylist: null,
        stationSelect: primary,
        youtubePlaylistSelect: secondary
    };
    vm.createContext(context);
    vm.runInContext(section("function updatePlaylistHighlight()", "function updateDebug()"), context);

    function check(primaryExpected, secondaryExpected) {
        context.updatePlaylistHighlight();
        assert.equal(primary.highlighted, primaryExpected);
        assert.equal(secondary.highlighted, secondaryExpected);
    }

    check(true, false);
    context.activeSecondaryPlaylist = { kind: "csv", started: false };
    check(true, false);
    context.activeSecondaryPlaylist.started = true;
    check(false, true);
    context.activeSecondaryPlaylist = { kind: "youtube" };
    check(false, true);
    context.state.playing = false;
    check(false, false);
    context.state.playing = true;
    secondary.disabled = true;
    check(true, false);
    primary.disabled = true;
    check(false, false);
});

test("nested CSV plays all native rows before advancing the primary playlist", async () => {
    const { context, listeners, played, select } = createPlayer();
    await context.playRecord(context.state.series[0]);
    assert.equal(context.state.series.length, 2);
    assert.equal(select.options.length, 2);
    assert.equal(context.activeSecondaryPlaylist.started, true);
    assert.deepEqual(played, ["one.mp3"]);

    await listeners.ended();
    assert.deepEqual(played, ["one.mp3", "two.mp3"]);
    assert.equal(context.state.index, 0);
    assert.equal(select.value, "1");

    await listeners.ended();
    assert.deepEqual(played, ["one.mp3", "two.mp3", "primary.mp3"]);
    assert.equal(context.state.index, 1);
});

test("chained tribute CSVs retain the newly loaded playlist", async () => {
    const { context, played, select } = createPlayer();
    const gold = readFileSync(join(__dirname, "../csv/t2Gold.csv"), "utf8");
    const juno = readFileSync(join(__dirname, "../csv/t3Juno.csv"), "utf8");
    const primaryConnector = {
        author: "Cycling", title: "Gold Beach Heroes", urlFileName: "csv/t2Gold.csv"
    };
    context.state.series = [primaryConnector, { author: "A", title: "Next", urlFileName: "next.mp3" }];
    context.state.index = 0;
    context.fetchPlaylist = async url => ({
        ok: true,
        text: async () => {
            const contents = { "csv/t2Gold.csv": gold, "csv/t3Juno.csv": juno };
            assert.ok(contents[url], `Unexpected playlist: ${url}`);
            return contents[url];
        }
    });
    context.isYouTube = value => value.startsWith("https://www.youtube.com/");
    context.normalizeYouTubeUrl = value => value;
    context.showYouTubeAudioControls = () => {};
    context.playYouTubeRecord = async record => {
        context.state.currentUrl = record.urlFileName;
        played.push(record.urlFileName);
    };
    context.handlingYouTubeEnd = true;
    const start = player.indexOf('if (\n                                                activeSecondaryPlaylist?.kind === "csv"');
    const end = player.indexOf("else if (", start);
    assert.ok(start >= 0 && end > start);
    const branch = player.slice(start, end).replace(
        "advanceSecondaryCSVPlaylist()",
        "return advanceSecondaryCSVPlaylist()"
    );
    const onEnded = vm.runInContext(`(function () { ${branch} })`, context);

    await context.playRecord(primaryConnector);
    for (let i = 0; i < 4; i++) await onEnded();

    assert.equal(context.activeSecondaryPlaylist.list, "csv/t3Juno.csv");
    assert.equal(context.activeSecondaryPlaylist.index, 0);
    assert.match(select.options[0].textContent, /Juno Beach Heroes/);
    assert.equal(played.length, 5);
    await onEnded();
    assert.equal(context.activeSecondaryPlaylist.index, 1);
    assert.equal(played.length, 6);
});

test("selecting a primary CSV starts its first secondary row", async () => {
    const { context, listeners, played, select } = createPlayer();
    await listeners["station-change"]();
    assert.equal(select.options.length, 2);
    assert.equal(context.activeSecondaryPlaylist.started, true);
    assert.deepEqual(played, ["one.mp3"]);
    await listeners.ended();
    assert.deepEqual(played, ["one.mp3", "two.mp3"]);
});

test("an HTTP playlist selection remains in the URL field for the online PLAY prompt", async () => {
    const { context, listeners } = createPlayer();
    const record = { author: "Radio", title: "Blues", urlFileName: "http://example.com/stream" };
    context.state.series = [record];
    context.stationSelect.value = "0";
    context.urlFileName = { value: "" };
    context.location = { protocol: "https:" };
    context.document.baseURI = "https://lady.example/music.html";
    context.URL = URL;
    context.isLocalServer = () => false;
    context.hideMessageBox = () => {};
    context.showMessageBox = () => {};
    context.showAutoplayPrompt = () => {};
    context.fillRecordFields = item => { context.urlFileName.value = item.urlFileName; };
    await listeners["station-change"]();

    assert.equal(context.urlFileName.value, record.urlFileName);
    assert.equal(context.state.awaitingUserPlay, true);
    let played;
    context.playRecord = async item => { played = item; return true; };
    vm.runInContext(
        section("async function playFromAutoplayPrompt()", "const autoplayPlayButton ="),
        context
    );
    await context.playFromAutoplayPrompt();
    assert.equal(played, record);
    assert.equal(context.state.series[0], record);
});

test("the online PLAY prompt reports an HTTP stream failure without restarting the playlist", async () => {
    const { context } = createPlayer();
    const record = { author: "Radio", title: "Blues", urlFileName: "http://example.com/stream" };
    context.state.series = [record];
    context.state.index = 0;
    context.urlFileName = { value: record.urlFileName };
    context.isBlockedRemoteHTTP = () => true;
    context.HTTP_STREAM_ERROR_MESSAGE = "Use an HTTPS stream or run The Lady on localhost.";
    context.showMessageBox = () => {};
    context.playRecord = async () => { throw new Error("Unsupported source"); };
    context.console = { error() {} };
    const messages = [];
    context.message = (text, type) => messages.push([text, type]);
    vm.runInContext(
        section("async function playFromAutoplayPrompt()", "const autoplayPlayButton ="),
        context
    );
    await context.playFromAutoplayPrompt();
    assert.deepEqual(messages, [["Use an HTTPS stream or run The Lady on localhost.", "error"]]);
    assert.equal(context.state.series[0], record);
    assert.equal(context.state.awaitingUserPlay, false);
});

test("loading a primary CSV prepares its nested CSV even with autoplay disabled", async () => {
    const { context, played, select } = createPlayer();
    context.autoplayCheckbox.checked = false;
    context.fetchPlaylist = async url => ({
        ok: true,
        text: async () => url === "primary.csv"
            ? "Author|Title|urlFileName|urlLyric\nA|Nested|nested.csv|"
            : "Author|Title|urlFileName|urlLyric\nA|One|one.mp3|"
    });
    context.getHashRowIndex = () => null;
    context.primaryRecovery = null;
    context.showAutoplayPrompt = () => {};
    context.isBlockedRemoteHTTP = () => false;
    vm.runInContext(
        section("async function loadCSV(\n", "/* =========================================================\n   DIRECT YOUTUBE RECORD"),
        context
    );
    await context.loadCSV("primary.csv", false);
    assert.equal(context.state.series[0].urlFileName, "nested.csv");
    assert.equal(select.options.length, 1);
    assert.equal(context.activeSecondaryPlaylist.started, false);
    assert.deepEqual(played, []);
    await context.playRecord(context.state.series[0], true);
    assert.equal(context.activeSecondaryPlaylist.started, true);
    assert.deepEqual(played, ["one.mp3"]);
});

test("explicit PLAY attempts HTTP playlist entries while automatic loading still prompts", async () => {
    for (const kind of ["CSV", "M3U"]) {
        for (const userInitiated of [false, true]) {
            const { context } = createPlayer();
            const calls = [];
            context.fetchPlaylist = async () => ({
                ok: true,
                text: async () => "Author|Title|urlFileName|urlLyric\nA|Radio|http://radio.example/live|"
            });
            context.parseRadioPlaylist = () => [{ author: "A", title: "Radio", urlFileName: "http://radio.example/live" }];
            context.radioPlaylistFormat = () => "M3U";
            context.isHTTP = value => /^https?:/.test(value);
            context.isBlockedRemoteHTTP = () => true;
            context.getHashRowIndex = () => null;
            context.primaryRecovery = null;
            context.showAutoplayPrompt = () => calls.push("prompt");
            context.playRecord = async (record, explicit) => {
                calls.push([record.urlFileName, explicit]);
                context.state.playing = true;
            };
            const start = kind === "CSV" ? "async function loadCSV(\n" : "async function loadRadioPlaylist(\n";
            const end = kind === "CSV"
                ? "/* =========================================================\n   DIRECT YOUTUBE RECORD"
                : "/* =========================================================\n   NOW PLAYING";
            vm.runInContext(section(start, end), context);
            await context[kind === "CSV" ? "loadCSV" : "loadRadioPlaylist"]("playlist", true, true, userInitiated);
            if (userInitiated) {
                assert.deepEqual(calls, [["http://radio.example/live", true]]);
            }
            else {
                assert.ok(calls.length > 0 && calls.every(call => call === "prompt"));
            }
        }
    }
});

test("LOAD opens relative and remote CSVs as primary playlists", async () => {
    const { context } = createPlayer();
    const loads = [];
    context.urlFileName = { value: "" };
    context.isHTTP = value => /^https?:\/\//.test(value);
    context.isStream = () => false;
    context.loadCSV = async (...args) => loads.push(args);
    context.autoplayCheckbox.checked = true;
    vm.runInContext(
        section("async function loadAction()", "/* =========================================================\n   CHOOSE LOCAL FILE"),
        context
    );

    context.urlFileName.value = "csv/40s50s.csv";
    await context.loadAction();
    context.urlFileName.value = "https://example.com/playlist.csv";
    await context.loadAction();

    assert.deepEqual(loads, [
        ["csv/40s50s.csv", true],
        ["https://example.com/playlist.csv", true]
    ]);
});

test("LOAD opens relative and remote PLS and XSPF playlists", async () => {
    const { context } = createPlayer();
    const loads = [];
    context.urlFileName = { value: "" };
    context.isHTTP = value => /^https?:\/\//.test(value);
    context.isRadioPlaylist = value => /\.(?:pls|xspf)(?:[?#]|$)/i.test(value);
    context.loadRadioPlaylist = async (...args) => loads.push(args);
    vm.runInContext(
        section("async function loadAction()", "/* =========================================================\n   CHOOSE LOCAL FILE"),
        context
    );
    context.urlFileName.value = "radio/station.pls";
    await context.loadAction();
    context.urlFileName.value = "https://example.com/station.xspf?id=1";
    await context.loadAction();
    assert.deepEqual(loads, [
        ["radio/station.pls", true],
        ["https://example.com/station.xspf?id=1", true]
    ]);
});

test("a nested PLS keeps the explicit playback request", async () => {
    const { context } = createPlayer();
    const loads = [];
    context.isRadioPlaylist = value => value.endsWith(".pls");
    context.loadRadioPlaylist = async (...args) => loads.push(args);
    await context.playRecord({ author: "A", title: "Radio", urlFileName: "station.pls" }, true);
    assert.deepEqual(loads, [["station.pls", true, true, true]]);
});

test("secondary YouTube records cannot replace their owning CSV playlist", async () => {
    const { context } = createPlayer();
    context.activeSecondaryPlaylist = {
        kind: "csv", list: "nested.csv", index: 0, started: true, records: []
    };
    let playedUrl;
    context.playRecord = async record => {
        playedUrl = record.urlFileName;
        context.activeSecondaryPlaylist = null;
    };
    await context.playSecondaryCSVRecord({
        urlFileName: "https://youtube.example/watch?v=one&list=another"
    });
    assert.equal(playedUrl, "https://youtube.example/video");
    assert.equal(context.activeSecondaryPlaylist.list, "nested.csv");
});

test("YouTube end advances the primary list only after the secondary CSV ends", async () => {
    const start = player.indexOf('if (\n                                                activeSecondaryPlaylist?.kind === "csv"');
    const end = player.indexOf("else if (", start);
    assert.ok(start >= 0 && end > start);
    const branch = player.slice(start, end).replace(
        "advanceSecondaryCSVPlaylist()",
        "return advanceSecondaryCSVPlaylist()"
    );
    let advanced = true;
    let primaryAdvances = 0;
    const context = {
        activeSecondaryPlaylist: { kind: "csv" },
        handlingYouTubeEnd: true,
        advanceSecondaryCSVPlaylist: async () => advanced,
        playNextLoadedRecord: async usePrimaryIndex => {
            assert.equal(usePrimaryIndex, true);
            primaryAdvances++;
        },
        message: text => { throw new Error(text); },
        updateDebug() {}
    };
    vm.createContext(context);
    const onEnded = vm.runInContext(`(function () { ${branch} })`, context);
    await onEnded();
    assert.equal(primaryAdvances, 0);
    advanced = false;
    await onEnded();
    assert.equal(primaryAdvances, 1);
});

test("after a secondary CSV, primary advancement uses the connector index", async () => {
    const { context } = createPlayer();
    context.state.series = [
        { author: "A", title: "Duplicate", urlFileName: "one.mp3" },
        { author: "A", title: "Nested", urlFileName: "nested.csv" },
        { author: "A", title: "Next", urlFileName: "next.mp3" }
    ];
    context.state.index = 1;
    context.state.currentUrl = "one.mp3";
    vm.runInContext(
        section("async function playNextLoadedRecord(", "/* =========================================================\n   SAVE"),
        context
    );
    await context.playNextLoadedRecord(true);
    assert.equal(context.state.index, 2);
    assert.equal(context.state.currentUrl, "next.mp3");
});

test("YouTube player playlist positions do not overwrite a CSV position", () => {
    const { context, select } = createPlayer();
    context.activeSecondaryPlaylist = { kind: "csv", index: 1 };
    context.youtubePlayer = { getPlaylistIndex: () => 0 };
    select.disabled = false;
    select.value = "1";
    vm.runInContext(section("function syncYouTubePlaylistSelection()", "/*\n * getPlaylist()"), context);
    context.syncYouTubePlaylistSelection();
    assert.equal(context.activeSecondaryPlaylist.index, 1);
    assert.equal(select.value, "1");
});
