const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const player = readFileSync(join(__dirname, "../music.html"), "utf8");
const start = player.indexOf("async function playAction() {");
const end = player.indexOf("/* =========================================================\n   PAUSE", start);
assert.ok(start >= 0 && end > start);
const playAction = player.slice(start, end);

function createPlayer(value) {
    const calls = [];
    const records = [
        { author: "A", title: "First", urlFileName: "first.mp3" },
        { author: "B", title: "Second", urlFileName: "second.mp3" }
    ];
    const context = {
        state: {
            series: records, index: 0, currentUrl: "first.mp3",
            playing: true, paused: false, awaitingUserPlay: true
        },
        urlFileName: { value },
        author: { value: "" },
        title: { value: "" },
        urlLyric: { value: "" },
        pauseCheckbox: { checked: true },
        youtubePlaylistSelect: { value: "" },
        activeSecondaryPlaylist: null,
        youtubePlayer: null,
        audio: { src: "resolved:first.mp3", play: async () => calls.push(["resume"]) },
        DEFAULT_PLAYLIST_URL: "./csv/a01songs.csv",
        primaryMediaGeneration: 0,
        playAttemptGeneration: 0,
        resetPrimaryRecovery() {},
        clearHTTPGuard() {},
        hideAutoplayPrompt() {},
        showMessageBox() {},
        updateDebug() {},
        fillRecordFields() {},
        showRecord() {},
        startSecondaryNoAudioTimer() {},
        message: (...args) => calls.push(["message", ...args]),
        isYouTube: url => url.startsWith("https://youtube.example/"),
        isStream: url => url.startsWith("https://radio.example/"),
        isCSV: url => url.endsWith(".csv"),
        isRadioPlaylist: url => /\.(m3u8?|pls|xspf)(?:[?#]|$)/i.test(url),
        serverURL: url => `resolved:${url}`,
        validate: record => {
            if (!record.author || !record.title || !record.urlFileName) throw new Error("Missing field");
        },
        createDirectYouTubeRecord: url => ({ author: "YouTube", title: "Video", urlFileName: url }),
        resolveDirectYouTubeMetadata: async record => record,
        loadCSV: async (...args) => calls.push(["csv", ...args]),
        loadRadioPlaylist: async (...args) => calls.push(["radio-playlist", ...args]),
        playRecord: async (record, userInitiated) => calls.push(["play", record.urlFileName, userInitiated]),
        playSecondaryCSVRecord: async record => calls.push(["secondary", record.urlFileName]),
        console
    };
    vm.createContext(context);
    vm.runInContext(playAction, context);
    return { context, calls, records };
}

test("PLAY uses a changed URL even while playing or awaiting a previous item", async () => {
    for (const url of ["https://youtube.example/watch?v=123", "https://radio.example/live", "new.mp3"]) {
        const { context, calls } = createPlayer(url);
        await context.playAction();
        assert.deepEqual(calls[0], ["play", url, true]);
        assert.equal(context.state.series[0].urlFileName, url);
        assert.equal(context.state.awaitingUserPlay, false);
        assert.ok(context.state.series[0].author);
        assert.ok(context.state.series[0].title);
    }
});

test("PLAY loads the requested playlist and uses the default CSV for an empty field", async () => {
    for (const [value, expected] of [
        ["   ", ["csv", "./csv/a01songs.csv", true, true, true]],
        ["other.csv", ["csv", "resolved:other.csv", true, true, true]],
        ["list.m3u", ["radio-playlist", "resolved:list.m3u", true, true, true]],
        ["https://example.com/live.m3u8", ["radio-playlist", "resolved:https://example.com/live.m3u8", true, true, true]],
        ["https://example.com/station.pls?id=1", ["radio-playlist", "resolved:https://example.com/station.pls?id=1", true, true, true]],
        ["playlist.xspf", ["radio-playlist", "resolved:playlist.xspf", true, true, true]]
    ]) {
        const { context, calls } = createPlayer(value);
        await context.playAction();
        assert.deepEqual(calls[0], expected);
    }
});

test("PLAY reports a default playlist loading failure", async () => {
    const { context, calls } = createPlayer("");
    context.console = { error() {} };
    context.loadCSV = async () => { throw new Error("CSV unavailable"); };
    await context.playAction();
    assert.deepEqual(calls[0], ["message", "PLAY error:\nCSV unavailable", "error"]);
});

test("PLAY replays the requested primary item without advancing or replacing its playlist", async () => {
    for (const [value, index] of [["first.mp3", 0], ["second.mp3", 1]]) {
        const { context, calls, records } = createPlayer(value);
        await context.playAction();
        assert.deepEqual(calls[0], ["play", value, true]);
        assert.equal(context.state.index, index);
        assert.equal(context.state.series, records);
    }
});

test("PLAY retains a matching secondary CSV or YouTube playlist", async () => {
    for (const kind of ["csv", "youtube"]) {
        const { context, calls, records } = createPlayer("secondary.mp3");
        context.activeSecondaryPlaylist = {
            kind, index: 0, records: [
                { author: "C", title: "First", urlFileName: "other.mp3" },
                { author: "D", title: "Second", urlFileName: "secondary.mp3" }
            ]
        };
        context.youtubePlayer = { playVideoAt: index => calls.push(["youtube", index]) };
        await context.playAction();
        assert.deepEqual(calls[0], kind === "csv" ? ["secondary", "secondary.mp3"] : ["youtube", 1]);
        assert.equal(context.activeSecondaryPlaylist.index, 1);
        assert.equal(context.state.series, records);
    }
});

test("PLAY resumes a paused matching source, but not after the URL changes", async () => {
    const paused = createPlayer("first.mp3");
    paused.context.state.paused = true;
    paused.context.state.playing = false;
    await paused.context.playAction();
    assert.deepEqual(paused.calls[0], ["resume"]);

    const changed = createPlayer("new.mp3");
    changed.context.state.paused = true;
    changed.context.state.playing = false;
    await changed.context.playAction();
    assert.deepEqual(changed.calls[0], ["play", "new.mp3", true]);

    const stale = createPlayer("first.mp3");
    stale.context.state.paused = true;
    stale.context.state.playing = false;
    stale.context.audio.src = "resolved:old.mp3";
    await stale.context.playAction();
    assert.deepEqual(stale.calls[0], ["play", "first.mp3", true]);
});

test("the autoplay prompt honors an edited or empty URL field", async () => {
    const from = player.indexOf("async function playFromAutoplayPrompt() {");
    const to = player.indexOf("const autoplayPlayButton =", from);
    assert.ok(from >= 0 && to > from);
    for (const value of ["changed.mp3", ""]) {
        const { context, calls } = createPlayer(value);
        vm.runInContext(player.slice(from, to), context);
        await context.playFromAutoplayPrompt();
        assert.deepEqual(calls[0], value
            ? ["play", value, true]
            : ["csv", "./csv/a01songs.csv", true, true, true]);
    }
});

test("cancelling the playback prompt clears the URL without discarding the playlist", () => {
    for (const file of ["music.html", "music-github.html"]) {
        const source = readFileSync(join(__dirname, "..", file), "utf8");
        const from = source.indexOf("const autoplayCancelButton =");
        const to = source.indexOf("if (autoplayPlayButton)", from);
        assert.ok(from >= 0 && to > from);
        for (const url of ["urlLyric", "https://example.com/stream"]) {
            const { context, records } = createPlayer(url);
            const cancelButton = {};
            Object.assign(context, {
                document: { getElementById: () => cancelButton },
                primaryPlaybackRequested: true,
                stopPrimaryNoAudioTimer() {},
                stopMetadataMonitor() {},
                audio: { pause() {} }
            });
            vm.runInContext(source.slice(from, to), context);
            cancelButton.onclick();
            assert.equal(context.urlFileName.value, "");
            assert.equal(context.state.awaitingUserPlay, false);
            assert.equal(context.state.series, records);
        }
    }
});

test("local audio selection shows its filename and PLAY keeps the selected file", async () => {
    const source = readFileSync(join(__dirname, "../music-githubPlus.html"), "utf8");
    const chooserStart = source.indexOf("function chooseLocalFile(selectedFile");
    const chooserEnd = source.indexOf("/* =========================================================\n   PLAY BUTTON", chooserStart);
    const fieldsStart = source.indexOf("function fillRecordFields(record) {");
    const fieldsEnd = source.indexOf("function updateSourceType(record)", fieldsStart);
    const defaultsStart = source.indexOf("function setAudioMetadataDefaults(");
    const defaultsEnd = source.indexOf("function validate(record)", defaultsStart);
    const playStart = source.indexOf("async function playAction() {");
    const playEnd = source.indexOf("/* =========================================================\n   PAUSE", playStart);
    assert.ok(chooserStart >= 0 && chooserEnd > chooserStart && fieldsStart >= 0 && fieldsEnd > fieldsStart &&
        defaultsStart >= 0 && defaultsEnd > defaultsStart && playStart >= 0 && playEnd > playStart);

    for (const autoplay of [false, true]) {
        const { context, calls } = createPlayer("previous.mp3");
        context.author.value = "Artist";
        context.title.value = "Title";
        const input = {
            files: [{ name: "radio.mp3" }],
            click() { queueMicrotask(() => this.onchange()); }
        };
        Object.assign(context, {
            document: { createElement: () => input },
            URL: { createObjectURL: () => "blob:local-radio" },
            audio: {
                src: "",
                load() {},
                play: async () => calls.push(["resume"])
            },
            autoplayCheckbox: { checked: autoplay },
            isRadioPlaylist: () => false,
            authorManuallyEdited: false,
            titleManuallyEdited: false,
            localFolderObjectURL: "",
            localFolderMediaURL: "",
            stopMetadataMonitor() {},
            metadataText: {},
            updateSourceType() {}
        });
        vm.runInContext(source.slice(defaultsStart, defaultsEnd) + source.slice(fieldsStart, fieldsEnd) +
            source.slice(chooserStart, chooserEnd) + source.slice(playStart, playEnd), context);
        await context.chooseLocalFile();
        assert.equal(context.urlFileName.value, "radio.mp3");
        assert.equal(context.audio.src, "blob:local-radio");
        calls.length = 0;
        await context.playAction();
        assert.deepEqual(calls[0], ["resume"]);
        assert.equal(context.audio.src, "blob:local-radio");

        calls.length = 0;
        context.urlFileName.value = "different.mp3";
        await context.playAction();
        assert.deepEqual(calls[0], ["play", "different.mp3", true]);
    }
});

test("the Plus player treats localhost helper links as audio despite its remote base URL", () => {
    const source = readFileSync(join(__dirname, "../music-githubPlus.html"), "utf8");
    const start = source.indexOf("function isAudio(value) {");
    const end = source.indexOf("/* =========================================================\n   SERVER URL", start);
    assert.ok(start >= 0 && end > start);
    const context = {
        URL,
        window: { location: { href: "http://localhost:8000/music-githubPlus.html" } },
        document: { baseURI: "https://raw.githubusercontent.com/pere000/mary/main/thelady/" },
        AUDIO_EXTENSIONS: [".mp3"],
        isLocalServer: () => true,
        isHTTP: value => /^https?:/.test(value),
        isYouTube: () => false,
        isCSV: () => false,
        isRadioPlaylist: () => false
    };
    vm.createContext(context);
    vm.runInContext(source.slice(start, end), context);
    assert.equal(context.isAudio("http://localhost:8000/local-audio.php?id=abc"), true);
    assert.equal(context.isStream("http://localhost:8000/local-audio.php?id=abc"), false);
    assert.equal(context.isStream("https://example.com/stream"), true);
});

test("the merged player exposes the local picker only on localhost", () => {
    const start = player.indexOf('const localAudioPickerBtn =');
    const end = player.indexOf("/* =========================================================\n   LOAD ACTION", start);
    assert.ok(start >= 0 && end > start);
    for (const local of [false, true]) {
        const button = { addEventListener() {} };
        const recordingStatus = { textContent: "Remote recording" };
        const context = {
            document: { getElementById: () => button },
            recordingStatus,
            isLocalServer: () => local
        };
        vm.createContext(context);
        vm.runInContext(player.slice(start, end), context);
        assert.equal(button.hidden, !local);
        assert.equal(recordingStatus.textContent.includes("AAC"), local);
    }
});
