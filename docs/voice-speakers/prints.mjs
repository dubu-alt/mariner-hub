// 헤드리스 Chromium에서 peer-review/index.html의 워커로 시험 음원의 구간마다 목소리를 듣고(지문, 목소리가
// 바뀌는 곳) 그 결과를 JSON으로 남긴다.
//
// 쓰기: node prints.mjs <index.html> <node_modules 폴더> <모델 보관 폴더> <나갈 폴더> <음원.wav>...
//
// 음원 옆의 <이름>.truth.json을 읽는다. make_pairs.py가 만든 것이면 정답 구간을 그대로 구간으로 쓰고,
// spans.mjs가 만든 것이면 그 안의 전사 구간을 쓴다. 전사는 하지 않는다.
// cdn.jsdelivr.net은 node_modules에서, huggingface.co의 모델 파일은 보관 폴더에서 내어 준다.
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)("playwright");
const [pagePath, modules, mirror, outDir, ...audios] = process.argv.slice(2).map(path => resolve(path));
mkdirSync(outDir, { recursive: true });
const html = readFileSync(pagePath, "utf8");
const worker = html.match(/<script id="inferenceWorker" type="text\/plain">([\s\S]*?)<\/script>/u)[1];
const server = createServer((request, response) => {
  const file = audios.find(path => "/" + basename(path) === decodeURIComponent(request.url));
  if (file) response.writeHead(200).end(readFileSync(file));
  else response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>prints</title>");
}).listen(0);
const origin = `http://localhost:${server.address().port}`;

function local(url) {
  const { hostname, pathname } = new URL(url);
  if (hostname === "cdn.jsdelivr.net") {
    const match = pathname.match(/^\/npm\/((?:@[^/]+\/)?[^/@]+)@([^/]+)(\/.*)?$/u);
    const root = join(modules, match[1]);
    return join(root, match[3] ?? JSON.parse(readFileSync(join(root, "package.json"), "utf8")).jsdelivr);
  }
  if (hostname === "huggingface.co") {
    const file = join(mirror, pathname);
    if (!existsSync(file)) {
      mkdirSync(dirname(file), { recursive: true });
      try { execFileSync("curl", ["-sS", "-L", "--fail", "--max-time", "600", "-o", file, url]); } catch { return null; }
    }
    return file;
  }
  return null;
}
const types = { js: "text/javascript", mjs: "text/javascript", wasm: "application/wasm", json: "application/json" };
const browser = await chromium.launch();
const context = await browser.newContext();
await context.route(url => !url.href.startsWith(origin), route => {
  const url = route.request().url();
  if (url.startsWith("blob:") || url.startsWith("data:")) return route.continue();
  const file = local(url);
  if (!file || !existsSync(file)) return route.fulfill({ status: 404, body: "" });
  return route.fulfill({ status: 200, body: readFileSync(file),
    contentType: types[file.split(".").pop()] ?? "application/octet-stream", headers: { "access-control-allow-origin": "*" } });
});
const page = await context.newPage();
page.on("pageerror", error => console.error(String(error)));
await page.goto(origin);
for (const audio of audios) {
  const name = basename(audio).replace(/\.wav$/u, "");
  const given = JSON.parse(readFileSync(audio.replace(/\.wav$/u, ".truth.json"), "utf8"));
  const timeline = given.timeline ?? given;
  const truth = given.segments ?? given;
  const result = await page.evaluate(async ({ source, file, truth }) => {
    const bytes = await (await fetch(file)).arrayBuffer();
    const decoded = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes);
    const audio = decoded.getChannelData(0);
    const spans = truth.map(({ start, end }) => [Math.round(start * 16000), Math.min(audio.length, Math.round(end * 16000))]);
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    const began = performance.now();
    const heard = await new Promise((done, fail) => {
      const worker = new Worker(url);
      worker.onmessage = ({ data }) => {
        if (data.type === "result") { worker.terminate(); done(data.result); }
        if (data.type === "error") { worker.terminate(); fail(new Error(data.message)); }
      };
      worker.onerror = event => fail(new Error(event.message));
      worker.postMessage({ kind: "voices", audio, spans });
    });
    const plain = print => print && Array.from(print, value => Math.round(value * 1e5) / 1e5);
    return { seconds: (performance.now() - began) / 1000, audioSeconds: audio.length / 16000, spans,
      heard: heard.map(one => ({ print: plain(one.print ?? null), parts: one.parts?.map(part => ({ ...part, print: plain(part.print) })) })) };
  }, { source: worker, file: "/" + basename(audio), truth });
  writeFileSync(join(outDir, `${name}.prints.json`), JSON.stringify({ ...result, segments: truth, timeline }));
  console.log(`${name}: ${truth.length}개 구간, 음원 ${result.audioSeconds.toFixed(0)}초를 ${result.seconds.toFixed(1)}초에, 목소리가 여럿 들린 구간 ${result.heard.filter(one => one.parts).length}개`);
}
await browser.close();
server.close();
