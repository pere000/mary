const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(join(__dirname, "../music.html"), "utf8");

function section(start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from);
    return source.slice(from, to);
}

function createPlayer(queue, previous = []) {
    const calls = [];
    const select = {
        options: [],
        disabled: true,
        replaceChildren() { this.options = []; },
        append(option) { this.options.push(option); }
    };
    let current = previous;
    let index = 0;
    const player = {
        getPlaylist: () => current,
        getPlaylistIndex: () => index,
        getVideoData: () => ({ video_id: current[index] }),
        cuePlaylist(args) {
            calls.push(["cuePlaylist", args]);
            current = args.playlist || queue;
            index = args.index;
        },
        loadPlaylist(args) {
            calls.push(["loadPlaylist", args]);
            current = args.playlist || queue;
            index = args.index;
        },
        loadVideoById(id) { calls.push(["loadVideoById", id]); },
        cueVideoById(id) { calls.push(["cueVideoById", id]); }
    };
    const messages = [];
    const context = {
        youtubePlayer: player,
        youtubePlaylistSelect: select,
        youtubePlaylistLoadGeneration: 0,
        youtubePlaylistGeneration: 0,
        activeSecondaryPlaylist: previous.length ? { list: "old", records: [] } : null,
        state: { currentUrl: "" },
        document: { createElement: () => ({ dataset: {} }) },
        stopSecondaryNoAudioTimer() {},
        setTimeout: fn => fn(),
        normalizeYouTubeUrl: url => url,
        csvSafeField: value => value,
        fetch: async () => ({ ok: false }),
        message: (...args) => messages.push(args),
    };
    vm.createContext(context);
    vm.runInContext(section("function updateYouTubePlaylist(", "function syncYouTubePlaylistSelection("), context);
    vm.runInContext(section("function youtubePlaylistLoadArgs(", "async function loadYouTubeSource("), context);
    vm.runInContext(section("async function loadYouTubeSource(", "async function loadYouTubeRecordV4("), context);
    return { context, calls, select, messages };
}

test("Mix cues the queue and starts the requested song without changing the order", async () => {
    const { context, calls, select } = createPlayer(["first", "requested", "last"], ["old"]);
    await context.loadYouTubeSource("requested", { list: "RDmix", isRadio: true }, true);
    assert.equal(calls[0][0], "cuePlaylist");
    assert.equal(calls[1][0], "loadPlaylist");
    assert.deepEqual(Array.from(calls[1][1].playlist), ["first", "requested", "last"]);
    assert.equal(calls[1][1].index, 1);
    assert.deepEqual(Array.from(context.activeSecondaryPlaylist.apiIds), ["first", "requested", "last"]);
    assert.deepEqual(Array.from(context.youtubePlaylistLoadArgs(2).playlist), ["first", "requested", "last"]);
    assert.equal(select.disabled, false);
    assert.deepEqual(select.options.map(option => option.dataset.url), [
        "https://www.youtube.com/watch?v=first",
        "https://www.youtube.com/watch?v=requested",
        "https://www.youtube.com/watch?v=last"
    ]);
});

test("Mix retains the requested song if YouTube omits it and respects cue mode", async () => {
    const { context, calls } = createPlayer(["first", "last"]);
    await context.loadYouTubeSource("requested", { list: "RDmix", isRadio: true }, false);
    assert.equal(calls[1][0], "cuePlaylist");
    assert.deepEqual(Array.from(calls[1][1].playlist), ["requested", "first", "last"]);
    assert.equal(calls[1][1].index, 0);
});

test("an interrupted Mix load does not overwrite the next source", async () => {
    const { context, calls } = createPlayer(["requested", "next"]);
    context.setTimeout = fn => {
        context.youtubePlaylistLoadGeneration++;
        fn();
    };
    await context.loadYouTubeSource("requested", { list: "RDmix", isRadio: true }, true);
    assert.equal(calls.length, 1);
    assert.equal(context.activeSecondaryPlaylist, null);
});

test("Mix failure reports the error and falls back to the requested song", async () => {
    const { context, calls, select, messages } = createPlayer([]);
    await context.loadYouTubeSource("requested", { list: "RDmix", isRadio: true }, true);
    assert.deepEqual(calls.at(-1), ["loadVideoById", "requested"]);
    assert.equal(select.disabled, true);
    assert.equal(select.options[0].textContent, "YouTube Mix could not be loaded");
    assert.equal(messages.at(-1)[1], "error");
});
