const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const player = readFileSync(join(__dirname, "../music-githubPlus.html"), "utf8");

function section(start, end) {
    const from = player.indexOf(start);
    const to = player.indexOf(end, from);
    assert.ok(from >= 0 && to > from);
    return player.slice(from, to);
}

test("folder picker passes its folder name separately from the audio URL", async () => {
    const file = { name: "song.mp3" };
    const handle = { getFile: async () => file };
    const folder = { name: "Music", resolve: async () => ["blues", "song.mp3"] };
    let selected;
    const context = {
        isLocalServer: () => false,
        isAudio: () => true,
        localAudioFolder: folder,
        window: { showOpenFilePicker: async () => [handle] },
        chooseLocalFile: (...args) => { selected = args; }
    };
    vm.createContext(context);
    vm.runInContext(section("async function chooseFileFromFolder()", "function chooseLocalFile("), context);
    await context.chooseFileFromFolder();
    assert.equal(selected[1], "blues/song.mp3");
    assert.equal(selected[2], "Music/blues/song.mp3");
    folder.resolve = async () => ["song.mp3"];
    await context.chooseFileFromFolder();
    assert.equal(selected[1], "song.mp3");
    assert.equal(selected[2], "Music/song.mp3");
});

test("folder-selected audio defaults the title but preserves a manually entered title", async () => {
    for (const manual of [false, true]) {
        const context = {
            state: { currentUrl: "old.mp3" },
            author: { value: "Old author" },
            title: { value: manual ? "My title" : "Old title" },
            urlLyric: { value: "" },
            authorManuallyEdited: false,
            titleManuallyEdited: manual,
            document: { createElement: () => ({ files: [] }) },
            autoplayCheckbox: { checked: false },
            isYouTube: () => false,
            isCSV: value => value.endsWith(".csv"),
            isRadioPlaylist: () => false,
            validate() {},
            prepareRecord: async record => { context.prepared = record; },
            message() {}
        };
        vm.createContext(context);
        vm.runInContext(section("function setAudioMetadataDefaults(", "function validate(record)") +
            section("function chooseLocalFile(selectedFile", "/* =========================================================\n   PLAY BUTTON"), context);
        await context.chooseLocalFile({ name: "song.mp3" }, "song.mp3", "Music/song.mp3");
        assert.equal(context.prepared.author, "Unknown Author");
        assert.equal(context.prepared.title, manual ? "My title" : "Music/song.mp3");
        assert.equal(context.prepared.urlFileName, "song.mp3");
    }
});
