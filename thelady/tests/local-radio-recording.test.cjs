const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { copyFileSync, mkdtempSync, readFileSync, rmSync, rmdirSync, existsSync } = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");

const available = command => spawnSync(command, ["-version"], { stdio: "ignore" }).status === 0;

test("local PHP recording restricts requests and saves a converted MP3", {
    skip: !available("php") || !available("ffmpeg") || !available("ffprobe"),
    timeout: 60000
}, async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "lady-record-test-"));
    const fixture = path.join(dir, "station.aac");
    const helper = path.join(dir, "radio-record.php");
    copyFileSync(path.join(__dirname, "../radio-record.php"), helper);
    const generated = spawnSync("ffmpeg", [
        "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
        "-c:a", "aac", "-f", "adts", fixture
    ]);
    assert.equal(generated.status, 0, String(generated.stderr));
    const audio = readFileSync(fixture);
    const station = http.createServer((request, response) => {
        response.writeHead(200, { "Content-Type": "audio/aacp" });
        const timer = setInterval(() => response.write(audio), 200);
        response.on("close", () => clearInterval(timer));
    });
    await new Promise(resolve => station.listen(0, "127.0.0.1", resolve));
    const portServer = http.createServer();
    await new Promise(resolve => portServer.listen(0, "127.0.0.1", resolve));
    const port = portServer.address().port;
    await new Promise(resolve => portServer.close(resolve));
    const origin = `http://127.0.0.1:${port}`;
    const php = spawn("php", ["-S", `127.0.0.1:${port}`, "-t", dir], { stdio: "ignore" });
    let id;
    let filename;
    const request = async (body, headers = {}) => {
        const response = await fetch(`${origin}/radio-record.php`, {
            method: "POST",
            headers: { Origin: origin, "Content-Type": "application/json", "X-Lady-Recording": "1", ...headers },
            body: JSON.stringify(body)
        });
        return { status: response.status, body: await response.json() };
    };
    try {
        let ready = false;
        for (let i = 0; i < 50; i++) {
            try { await fetch(`${origin}/radio-record.php`); ready = true; break; }
            catch { await delay(100); }
        }
        assert.ok(ready, "PHP server did not start");
        assert.equal((await request({ action: "start" }, { Origin: "https://example.com" })).status, 403);
        assert.equal((await request({ action: "start" }, { "X-Lady-Recording": "" })).status, 403);
        assert.equal((await request({ action: "start", url: "file:///etc/passwd" })).status, 400);
        const started = await request({
            action: "start",
            url: `http://127.0.0.1:${station.address().port}/stream`
        });
        assert.equal(started.status, 202);
        assert.match(started.body.id, /^[a-f0-9]{64}$/);
        assert.match(started.body.filename, /^radio-[0-9-]+-[a-f0-9]{8}\.mp3$/);
        ({ id, filename } = started.body);
        let state;
        for (let i = 0; i < 100; i++) {
            await delay(100);
            state = (await request({ action: "status", id })).body;
            if (state.status !== "starting") break;
        }
        assert.equal(state.status, "recording", JSON.stringify(state));
        await delay(3000);
        assert.equal((await request({ action: "stop", id })).status, 200);
        for (let i = 0; i < 200; i++) {
            await delay(100);
            state = (await request({ action: "status", id })).body;
            if (state.status === "saved" || state.status === "error") break;
        }
        assert.equal(state.status, "saved", JSON.stringify(state));
        const probe = spawnSync("ffprobe", [
            "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name",
            "-of", "default=noprint_wrappers=1:nokey=1", path.join(dir, filename)
        ], { encoding: "utf8" });
        assert.equal(probe.status, 0, probe.stderr);
        assert.equal(probe.stdout.trim(), "mp3");
    } finally {
        if (id) {
            try { await request({ action: "stop", id }); } catch (error) { console.error(error); }
        }
        php.kill();
        await new Promise(resolve => station.close(resolve));
        for (const file of [helper, fixture, filename && path.join(dir, filename),
            id && path.join(os.tmpdir(), `lady-radio-${id}.json`),
            id && path.join(os.tmpdir(), `lady-radio-${id}.json.stop`),
            id && path.join(os.tmpdir(), `lady-radio-${id}.json.log`)]) {
            if (file && existsSync(file)) rmSync(file);
        }
        rmdirSync(dir);
    }
});
