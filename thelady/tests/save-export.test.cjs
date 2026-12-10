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

function createPlayer() {
    const records = [];
    const messages = [];
    let exported;
    const secondary = [
        { author: "A", title: "First", urlFileName: "https://www.youtube.com/watch?v=first", urlLyric: "" },
        { author: "B", title: "Second", urlFileName: "https://www.youtube.com/watch?v=second", urlLyric: "" }
    ];
    const context = {
        URL,
        Blob,
        author: { value: "A" },
        title: { value: "First" },
        urlFileName: { value: "https://www.youtube.com/watch?v=first&list=RDmix" },
        urlLyric: { value: "" },
        saveSongCheckbox: { checked: true },
        state: { sourceType: "youtube", series: [] },
        activeSecondaryPlaylist: { kind: "youtube" },
        youtubePlayer: { getVideoData: () => ({ video_id: "second" }) },
        getSecondaryPlaylistRecords: () => secondary,
        ensureDB: async () => {},
        getRecords: async () => records,
        recordExists: async record => records.some(r =>
            r.author === record.author && r.title === record.title &&
            r.urlFileName === record.urlFileName && r.urlLyric === record.urlLyric
        ),
        saveRecord: async record => records.push({ ...record }),
        message: (...args) => messages.push(args),
        window: {
            showSaveFilePicker: async () => ({
                name: "songs.csv",
                createWritable: async () => ({
                    write: async blob => { exported = await blob.text(); },
                    close: async () => {}
                })
            })
        }
    };
    vm.createContext(context);
    vm.runInContext(section("function csvSafeField(", "/* =========================================================\n   TYPE DETECTION"), context);
    vm.runInContext(section("function youtubeVideoId(", "function youtubePlaybackUrl("), context);
    vm.runInContext(section("function normalizeYouTubeUrl(", "/* =========================================================\n   YOUTUBE API"), context);
    vm.runInContext(section("function validate(", "function csvSafeField("), context);
    vm.runInContext(section("async function saveAction(", "/* =========================================================\n   EXPORT CSV"), context);
    vm.runInContext(section("async function exportCSVAction(", "/* =========================================================\n   DELETE DB"), context);
    return { context, records, messages, getExport: () => exported };
}

test("checked SONG saves the displayed URL, not the player or secondary playlist", async () => {
    const { context, records, getExport } = createPlayer();
    await context.saveAction();
    assert.equal(records.length, 1);
    assert.equal(records[0].urlFileName, "https://www.youtube.com/watch?v=first");
    assert.equal(context.urlFileName.value, "https://www.youtube.com/watch?v=first&list=RDmix");
    await context.exportCSVAction();
    assert.equal(getExport().split("\n").length, 2);
    assert.ok(getExport().includes("https://www.youtube.com/watch?v=first"));
    assert.ok(!getExport().includes("second"));
});

test("unchecked SONG saves all secondary records without removing existing records", async () => {
    const { context, records, getExport } = createPlayer();
    records.push({ author: "Old", title: "Existing", urlFileName: "old.mp3", urlLyric: "" });
    context.saveSongCheckbox.checked = false;
    await context.saveAction();
    await context.saveAction();
    assert.equal(records.length, 3);
    await context.exportCSVAction();
    assert.equal(getExport().split("\n").length, 4);
    assert.ok(getExport().includes("old.mp3"));
});

test("export reports an empty database even when a secondary playlist is loaded", async () => {
    const { context, messages, getExport } = createPlayer();
    await context.exportCSVAction();
    assert.equal(getExport(), undefined);
    assert.equal(messages.at(-1)[0], "DB is empty.");
});
