const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");

test("local audio picker serves explicitly selected files and authorized folders", {
    skip: process.platform !== "linux" || spawnSync("php", ["-v"], { stdio: "ignore" }).status !== 0,
    timeout: 30000
}, async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "lady-local-audio-"));
    const home = path.join(root, "home");
    const web = path.join(root, "web");
    const bin = path.join(root, "bin");
    for (const dir of [home, web, bin, path.join(home, "Radio"), path.join(root, "external")]) mkdirSync(dir);
    const content = Buffer.from("0123456789");
    const selected = path.join(home, "Radio/song & one.mp3");
    const selection = path.join(home, "selection");
    writeFileSync(selected, content);
    writeFileSync(selection, selected + "\n");
    writeFileSync(path.join(root, "outside.mp3"), "outside");
    symlinkSync(path.join(root, "outside.mp3"), path.join(home, "outside.mp3"));
    symlinkSync(path.join(root, "outside.mp3"), path.join(root, "external", "escape.mp3"));
    const external = path.join(root, "external", "song.mp3");
    writeFileSync(external, content);
    writeFileSync(path.join(root, "external", "secret.txt"), "not audio");
    const playlist = path.join(root, "external", "list.csv");
    writeFileSync(playlist, "Author|Title|urlFileName|urlLyric\n||song.mp3|");
    writeFileSync(path.join(bin, "zenity"),
        "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$HOME/zenity-args\"\nIFS= read -r selection < \"$HOME/selection\"\n[ \"$selection\" = CANCEL ] && exit 1\nprintf '%s\\n' \"$selection\"\n",
        { mode: 0o755 });
    copyFileSync(path.join(__dirname, "../local-audio.php"), path.join(web, "local-audio.php"));
    const portServer = http.createServer();
    await new Promise(resolve => portServer.listen(0, "127.0.0.1", resolve));
    const port = portServer.address().port;
    await new Promise(resolve => portServer.close(resolve));
    const origin = `http://127.0.0.1:${port}`;
    const startPhp = () => spawn("php", ["-S", `127.0.0.1:${port}`, "-t", web], {
        stdio: "ignore",
        env: { ...process.env, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}` }
    });
    let php = startPhp();
    let cookie = "";
    const pick = async (headers = {}, body = {}) => {
        const response = await fetch(`${origin}/local-audio.php`, {
            method: "POST",
            headers: {
                Origin: origin, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json",
                "X-Lady-Local-Audio": "1", Cookie: cookie, ...headers
            },
            body: JSON.stringify(body)
        });
        const setCookie = response.headers.get("set-cookie");
        if (setCookie) cookie = setCookie.split(";")[0];
        return response;
    };
    const audio = (id, headers = {}) => fetch(
        `${origin}/local-audio.php?${new URLSearchParams({ id })}`,
        { headers: { "Sec-Fetch-Site": "same-origin", Cookie: cookie, ...headers } }
    );
    const folderFile = (folder, filename, headers = {}) => fetch(
        `${origin}/local-audio.php?${new URLSearchParams({ folder, path: filename })}`,
        { headers: { "Sec-Fetch-Site": "same-origin", Cookie: cookie, ...headers } }
    );
    try {
        let ready = false;
        for (let i = 0; i < 50; i++) {
            try { await fetch(`${origin}/local-audio.php`); ready = true; break; }
            catch { await delay(100); }
        }
        assert.ok(ready, "PHP server did not start");
        assert.equal((await pick({ Origin: "https://example.com" })).status, 403);
        assert.equal((await pick({ "Sec-Fetch-Site": "cross-site" })).status, 403);
        assert.equal((await pick({ "X-Lady-Local-Audio": "" })).status, 403);
        assert.equal((await pick({ "X-Forwarded-For": "127.0.0.1" })).status, 403);
        assert.equal((await fetch(`${origin}/local-audio.php?id=anything`)).status, 403);
        writeFileSync(selection, "CANCEL\n");
        assert.equal((await (await pick()).json()).cancelled, true);
        writeFileSync(selection, selected + "\n");
        const chosen = await (await pick()).json();
        assert.ok(readFileSync(path.join(home, "zenity-args"), "utf8").includes(`--filename=${web}/`));
        assert.match(chosen.id, /^[a-f0-9]{32}$/);
        assert.equal(chosen.name, "song & one.mp3");
        assert.equal(chosen.folder, "Radio");
        assert.equal((await (await pick()).json()).id, chosen.id);
        assert.equal(statSync(path.join(home, ".local/share/thelady/local-audio-links.json")).mode & 0o777, 0o600);
        assert.equal((await audio("../outside.mp3")).status, 400);
        assert.equal((await audio("0".repeat(32))).status, 404);
        const full = await audio(chosen.id);
        assert.equal(full.status, 200);
        assert.equal(full.headers.get("content-type"), "audio/mpeg");
        assert.deepEqual(Buffer.from(await full.arrayBuffer()), content);
        const range = await audio(chosen.id, { Range: "bytes=2-5" });
        assert.equal(range.status, 206);
        assert.equal(range.headers.get("content-range"), "bytes 2-5/10");
        assert.equal(await range.text(), "2345");
        const suffix = await audio(chosen.id, { Range: "bytes=-3" });
        assert.equal(await suffix.text(), "789");
        assert.equal((await audio(chosen.id, { Range: "bytes=10-" })).status, 416);
        writeFileSync(selection, path.dirname(external) + "\n");
        const folder = await (await pick({}, { action: "folder" })).json();
        assert.match(folder.folderId, /^[a-f0-9]{32}$/);
        assert.equal(folder.folder, "external");
        assert.equal(await (await folderFile(folder.folderId, "song.mp3")).text(), "0123456789");
        assert.equal(await (await folderFile(folder.folderId, "song.mp3", { Range: "bytes=2-5" })).text(), "2345");
        assert.equal((await folderFile(folder.folderId, "../outside.mp3")).status, 400);
        assert.equal((await folderFile(folder.folderId, "escape.mp3")).status, 404);
        assert.equal((await folderFile(folder.folderId, "secret.txt")).status, 404);
        assert.equal((await folderFile("0".repeat(32), "song.mp3")).status, 404);
        assert.equal((await folderFile(folder.folderId, "song.mp3", { Cookie: "" })).status, 404);
        writeFileSync(selection, external + "\n");
        const externalLink = await (await pick({}, { action: "file", folderId: folder.folderId })).json();
        assert.match(externalLink.id, /^[a-f0-9]{32}$/);
        assert.equal(externalLink.folder, "external");
        assert.match(readFileSync(path.join(home, "zenity-args"), "utf8"), new RegExp(`--filename=${path.dirname(external)}/`));
        assert.equal(await (await audio(externalLink.id)).text(), "0123456789");
        writeFileSync(selection, playlist + "\n");
        const selectedPlaylist = await (await pick({}, { action: "file", folderId: folder.folderId })).json();
        assert.equal(selectedPlaylist.kind, "playlist");
        assert.match(selectedPlaylist.content, /song\.mp3/);
        php.kill();
        await new Promise(resolve => php.once("exit", resolve));
        php = startPhp();
        let restarted = false;
        for (let i = 0; i < 50; i++) {
            try { await fetch(`${origin}/local-audio.php`); restarted = true; break; }
            catch { await delay(100); }
        }
        assert.ok(restarted, "PHP server did not restart");
        assert.equal(await (await audio(chosen.id)).text(), "0123456789");
        assert.equal(await (await audio(externalLink.id)).text(), "0123456789");
        rmSync(selected);
        assert.equal((await audio(chosen.id)).status, 404);
    } finally {
        php.kill();
        await new Promise(resolve => php.once("exit", resolve));
        rmSync(root, { recursive: true, force: true });
    }
});
