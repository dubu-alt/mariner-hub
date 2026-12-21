// 헤드리스 Chromium에서 peer-review/index.html로 음원 하나를 전사하고 결과와 비용을 JSON으로 남긴다.
//
// 쓰기: node measure.mjs <index.html> <음원.wav> <결과.json> <node_modules 폴더> <모델 보관 폴더>
//
// 페이지가 부르는 cdn.jsdelivr.net은 node_modules에서, huggingface.co의 모델 파일은 보관 폴더에서 내어 준다
// (보관 폴더에 없으면 curl로 한 번 받아 둔다). 그래서 걸린 시간에는 네트워크가 들어가지 않고, 내려받는
// 용량은 페이지가 실제로 요청한 파일들의 크기를 더한 값이다.
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";

// 전역에 설치된 Playwright도 찾도록 require로 부른다(NODE_PATH=$(npm root -g)).
const { chromium } = createRequire(import.meta.url)("playwright");

const [pagePath, audioPath, outPath, modules, mirror] = process.argv.slice(2).map(path => resolve(path));
const html = readFileSync(pagePath);
const server = createServer((request, response) => {
  if (request.url === "/" || request.url.startsWith("/index.html")) {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
    return;
  }
  const file = join(dirname(pagePath), decodeURIComponent(request.url.split("?")[0]));
  if (existsSync(file) && statSync(file).isFile()) response.writeHead(200).end(readFileSync(file));
  else response.writeHead(404).end();
}).listen(0);
const origin = `http://localhost:${server.address().port}`;

const types = { js: "text/javascript", mjs: "text/javascript", wasm: "application/wasm", json: "application/json" };
const downloads = [];
function local(url) {
  const { hostname, pathname } = new URL(url);
  if (hostname === "cdn.jsdelivr.net") {
    const match = pathname.match(/^\/npm\/((?:@[^/]+\/)?[^/@]+)@([^/]+)(\/.*)?$/u);
    if (!match) return null;
    const root = join(modules, match[1]);
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (manifest.version !== match[2]) throw new Error(`${match[1]}: 페이지는 ${match[2]}, 설치된 것은 ${manifest.version}`);
    return join(root, match[3] ?? manifest.jsdelivr);
  }
  if (hostname === "huggingface.co") {
    const file = join(mirror, pathname);
    if (!existsSync(file)) {
      mkdirSync(dirname(file), { recursive: true });
      try {
        execFileSync("curl", ["-sS", "-L", "--fail", "--max-time", "600", "-o", file, url]);
      } catch {
        return null;
      }
    }
    return file;
  }
  return null;
}

// 브라우저 프로세스 전체(탭, 워커 포함)가 차지한 메모리. 공유 쪽을 나눠 센 PSS를 더한다.
function browserMemory() {
  let total = 0;
  for (const pid of readdirSync("/proc").filter(name => /^\d+$/u.test(name))) {
    try {
      if (!readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("chrom")) continue;
      total += Number(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+)/mu)[1]);
    } catch {
      // 그사이 끝난 프로세스.
    }
  }
  return total / 1024;
}

const browser = await chromium.launch();
const context = await browser.newContext();
await context.route(url => !url.href.startsWith(origin), async route => {
  const url = route.request().url();
  const file = url.startsWith("blob:") || url.startsWith("data:") ? undefined : local(url);
  if (file === undefined) return route.continue();
  if (!file || !existsSync(file)) {
    downloads.push({ url, missing: true });
    return route.fulfill({ status: 404, body: "" });
  }
  const body = readFileSync(file);
  if (!downloads.some(item => item.url === url)) downloads.push({ url, bytes: body.length });
  return route.fulfill({
    status: 200, body, contentType: types[file.split(".").pop()] ?? "application/octet-stream",
    headers: { "access-control-allow-origin": "*" }
  });
});
// 워커가 페이지에 보내는 메시지를 받아 적는다: 모델이 준비된 때, 조각별 원래 구간.
await context.addInitScript(() => {
  window.__log = [];
  const Native = Worker;
  window.Worker = class extends Native {
    constructor(...args) {
      super(...args);
      this.addEventListener("message", ({ data }) => {
        if (data.type === "status") return;
        window.__log.push({ at: performance.now(), type: data.type, index: data.index, segments: data.segments, message: data.message });
      });
    }
  };
});
const page = await context.newPage();
const problems = [];
page.on("pageerror", error => problems.push(String(error)));
page.on("console", message => { if (message.type() === "error") problems.push(message.text()); });
await page.goto(origin);
await page.setInputFiles("#file", audioPath);
await page.check("#consent", { force: true });
await page.waitForFunction(() => !document.querySelector("#transcribe").disabled);
const baseline = browserMemory();
let peak = baseline;
const sampler = setInterval(() => { peak = Math.max(peak, browserMemory()); }, 250);
const began = await page.evaluate(() => performance.now());
await page.click("#transcribe");
await page.waitForFunction(() => document.querySelector("#turns").children.length > 0
  || !document.querySelector("#retryJob").hidden, null, { timeout: 3600_000 });
const ended = await page.evaluate(() => performance.now());
clearInterval(sampler);
const result = await page.evaluate(() => ({
  status: document.querySelector("#status").textContent,
  workers: window.__log.filter(item => item.type === "ready").length,
  log: window.__log,
  cores: navigator.hardwareConcurrency,
  turns: [...document.querySelector("#turns").children].map(row => ({
    time: row.querySelector("button").textContent, text: row.querySelector("textarea").value, role: row.querySelector("select").value
  }))
}));
const ready = result.log.find(item => item.type === "ready")?.at;
const raw = [];
for (const item of result.log) if (item.type === "piece") raw[item.index] = item.segments;
writeFileSync(outPath, JSON.stringify({
  page: pagePath, audio: audioPath, cores: result.cores, workers: result.workers,
  seconds: { total: (ended - began) / 1000, untilModelReady: ready ? (ready - began) / 1000 : null,
    transcribing: ready ? (ended - ready) / 1000 : null },
  memoryMiB: { before: Math.round(baseline), peak: Math.round(peak), added: Math.round(peak - baseline) },
  downloadBytes: downloads.reduce((sum, item) => sum + (item.bytes ?? 0), 0), downloads,
  status: result.status, problems, segments: raw.flat(), turns: result.turns
}, null, 1));
console.log(`${outPath}: ${result.turns.length}개 구간, ${((ended - began) / 1000).toFixed(1)}초, ` +
  `메모리 +${Math.round(peak - baseline)}MiB, 내려받기 ${(downloads.reduce((sum, item) => sum + (item.bytes ?? 0), 0) / 2 ** 20).toFixed(1)}MiB`);
if (problems.length) console.log("문제:", problems.slice(0, 5));
console.log(result.status);
await browser.close();
server.close();
