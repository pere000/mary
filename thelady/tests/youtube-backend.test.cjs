const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = join(__dirname, "..");
const player = readFileSync(join(root, "music.html"), "utf8");
const start = player.indexOf("async function fetchYouTubePlaylistItems(");
const end = player.indexOf("function youtubePlaylistLoadArgs(", start);
assert.ok(start >= 0 && end > start);
const lookup = player.slice(start, end);

function runPhp(query, method = "GET") {
    const env = { ...process.env };
    delete env.YOUTUBE_API_KEY;
    const script = `register_shutdown_function(function() { fwrite(STDERR, (string) http_response_code()); }); $_SERVER["REQUEST_METHOD"] = $argv[1]; parse_str($argv[2], $_GET); include $argv[3];`;
    const result = spawnSync("php", ["-r", script, method, query, join(root, "youtube-playlist.php")], {
        encoding: "utf8",
        env
    });
    assert.equal(result.status, 0, result.stderr);
    return { status: Number(result.stderr), body: JSON.parse(result.stdout) };
}

test("backend rejects invalid requests and reports missing server configuration", () => {
    assert.equal(runPhp("playlist=valid", "POST").status, 405);
    assert.equal(runPhp("playlist=%3Cbad%3E").status, 400);
    assert.equal(runPhp("playlist%5B%5D=valid").status, 400);
    assert.equal(runPhp("playlist=valid&page=%2F").status, 400);
    const result = runPhp("playlist=valid");
    assert.equal(result.status, 503);
    assert.match(result.body.error, /not configured/);
});

test("browser retrieves playlist pages from the same-origin backend", async () => {
    const urls = [];
    const context = {
        URL,
        document: { baseURI: "https://example.test/thelady/music.html" },
        location: { protocol: "https:" },
        window: { location: { href: "https://example.test/thelady/music.html" } },
        localStorage: { getItem: () => null, setItem() {} },
        fetch: async url => {
            urls.push(new URL(url));
            const page = urls.length;
            return {
                ok: true,
                json: async () => ({
                    items: [{ snippet: { resourceId: { videoId: `v${page}` }, title: `Title ${page}` } }],
                    nextPageToken: page === 1 ? "next_token" : null
                })
            };
        },
        console,
        message: () => assert.fail("Unexpected fallback")
    };
    vm.createContext(context);
    vm.runInContext(`const YOUTUBE_PLAYLIST_CACHE_MS = 86400000; const YOUTUBE_PLAYLIST_MAX_ITEMS = 200; ${lookup}`, context);
    const items = await context.fetchYouTubePlaylistItems("PL_test");
    assert.equal(items.length, 2);
    assert.deepEqual(urls.map(url => url.pathname), ["/thelady/youtube-playlist.php", "/thelady/youtube-playlist.php"]);
    assert.equal(urls[0].searchParams.get("playlist"), "PL_test");
    assert.equal(urls[1].searchParams.get("page"), "next_token");
    assert.equal(urls[0].searchParams.has("key"), false);
});

test("browser reports backend errors and falls back", async () => {
    const messages = [];
    const context = {
        URL,
        document: { baseURI: "https://example.test/thelady/music.html" },
        location: { protocol: "https:" },
        window: { location: { href: "https://example.test/thelady/music.html" } },
        localStorage: { getItem: () => null },
        fetch: async () => ({ ok: false, status: 503 }),
        console: { error() {} },
        message: text => messages.push(text)
    };
    vm.createContext(context);
    vm.runInContext(`const YOUTUBE_PLAYLIST_CACHE_MS = 86400000; const YOUTUBE_PLAYLIST_MAX_ITEMS = 200; ${lookup}`, context);
    assert.equal(await context.fetchYouTubePlaylistItems("PL_test"), null);
    assert.match(messages[0], /lookup unavailable/);
});

test("standalone file reports that YouTube playlist lookup needs a server", async () => {
    const copy = readFileSync(join(root, "music-github.html"), "utf8");
    const from = copy.indexOf("async function fetchYouTubePlaylistItems(");
    const to = copy.indexOf("function youtubePlaylistLoadArgs(", from);
    assert.ok(from >= 0 && to > from);
    const messages = [];
    const context = {
        location: { protocol: "file:" },
        message: text => messages.push(text)
    };
    vm.createContext(context);
    vm.runInContext(copy.slice(from, to), context);
    assert.equal(await context.fetchYouTubePlaylistItems("PL_test"), null);
    assert.match(messages[0], /needs a server/);
});
