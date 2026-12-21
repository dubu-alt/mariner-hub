// peer-review/index.html의 전사 경로(작업자 스크립트, cutRecording, transcribeInPieces, cleanRepeats)를
// 그대로 꺼내 헤드리스 Chromium에서 돌리고, 정답 대본과 비교한다.
//
// 사용: node bench.mjs --page <index.html> --audio <16kHz 모노 wav> --ref <script.txt>
//                      [--runtime <@huggingface/transformers 폴더>] [--cores 4] [--label base]
//
// --runtime을 주면 jsDelivr 요청을 그 폴더의 dist 파일로 대신 응답한다(jsDelivr가 막힌 환경용).
// 모델 파일은 페이지가 쓰는 그대로 huggingface.co에서 받는다.
import { createServer } from "node:http";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import { createRequire } from "node:module";

// require는 전역 설치된 Playwright도 NODE_PATH로 찾는다.
const { chromium } = createRequire(import.meta.url)("playwright");

const args = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean)
  .map(part => part.trim().split(/\s+/)).map(([key, ...rest]) => [key, rest.join(" ")]));
const source = readFileSync(args.page, "utf8");
const cores = Number(args.cores || 0);

const workerText = source.match(/<script id="inferenceWorker" type="text\/plain">([\s\S]*?)<\/script>/)[1];
const take = name => {
  const match = source.match(new RegExp(`\\n(?:async )?function ${name}\\([\\s\\S]*?\\n}\\n`));
  if (!match) throw new Error(`${name} 함수를 찾지 못했어요.`);
  return match[0];
};
const model = workerText.match(/onnx-community\/whisper-[\w.-]+/)[0];
const harness = `<!doctype html><meta charset="utf-8">
<script id="inferenceWorker" type="text/plain">${workerText}</script>
<script>
const $ = id => document.getElementById(id);
const state = { active: {} };
const progress = [];
function showJobProgress(data) { progress.push({ at: performance.now(), ...data }); }
${["cutRecording", "transcribeInPieces", "collapseRepeats", "cleanRepeats"].map(take).join("\n")}
async function run() {
  const bytes = await (await fetch("/audio.wav")).arrayBuffer();
  const view = new DataView(bytes);
  // PCM 16비트 모노 16 kHz WAV의 data 청크를 찾는다.
  let at = 12;
  while (view.getUint32(at, false) !== 0x64617461) at += 8 + view.getUint32(at + 4, true);
  const count = view.getUint32(at + 4, true) / 2;
  const pcm = new Float32Array(count);
  for (let index = 0; index < count; index++) pcm[index] = view.getInt16(at + 8 + index * 2, true) / 32768;
  const began = performance.now();
  const { segments, workers } = await transcribeInPieces(pcm);
  const ended = performance.now();
  const firstPiece = progress.find(item => item.phase === 2)?.at ?? began;
  const cleaned = cleanRepeats(segments.map(segment => ({ ...segment })));
  let downloaded = 0;
  const files = [];
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    for (const request of await cache.keys()) {
      const size = (await (await cache.match(request)).blob()).size;
      downloaded += size;
      files.push([request.url.replace(/^.*\\/resolve\\/[^/]+\\//, ""), size]);
    }
  }
  return {
    seconds: pcm.length / 16000, workers, cores: navigator.hardwareConcurrency,
    loadSeconds: (firstPiece - began) / 1000, transcribeSeconds: (ended - firstPiece) / 1000,
    totalSeconds: (ended - began) / 1000, segments, cleaned, downloaded, files
  };
}
</script>`;

const server = createServer((request, response) => {
  if (request.url === "/audio.wav") response.end(readFileSync(args.audio));
  else response.setHeader("content-type", "text/html; charset=utf-8").end(harness);
}).listen(0);
const port = server.address().port;

// Chromium 프로세스 전체의 PSS 합계를 0.5초마다 재서 최댓값을 남긴다.
function chromiumMemory() {
  let total = 0;
  for (const pid of readdirSync("/proc").filter(name => /^\d+$/.test(name))) {
    try {
      if (!/chrom|headless_shell/i.test(readFileSync(`/proc/${pid}/cmdline`, "utf8"))) continue;
      total += Number(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+)/m)[1]);
    } catch { /* 그사이 끝난 프로세스 */ }
  }
  return total / 1024;
}

const normalize = text => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

const browser = await chromium.launch();
const context = await browser.newContext();
if (cores) await context.addInitScript(`Object.defineProperty(navigator, "hardwareConcurrency", { get: () => ${cores} })`);
if (args.runtime) {
  await context.route("https://cdn.jsdelivr.net/**", route => {
    const name = basename(new URL(route.request().url()).pathname);
    const file = join(args.runtime, "dist", existsSync(join(args.runtime, "dist", name)) ? name : "transformers.min.js");
    route.fulfill({
      body: readFileSync(file), headers: { "access-control-allow-origin": "*" },
      contentType: file.endsWith(".wasm") ? "application/wasm" : "text/javascript"
    });
  });
}
const blocked = new Set();
context.on("requestfailed", request => blocked.add(`${new URL(request.url()).host} (${request.failure()?.errorText})`));
const page = await context.newPage();
page.on("console", message => { if (message.type() === "error") console.error("[page]", message.text()); });
await page.goto(`http://localhost:${port}/`);
const idle = chromiumMemory();
let peak = idle;
const timer = setInterval(() => { peak = Math.max(peak, chromiumMemory()); }, 500);

let result;
try {
  result = await page.evaluate(() => run());
} catch (error) {
  console.error(JSON.stringify({ label: args.label, model, error: error.message, failedHosts: [...blocked] }, null, 2));
  process.exitCode = 1;
}
clearInterval(timer);
await browser.close();
server.close();

if (result) {
  const lines = readFileSync(args.ref, "utf8").split("\n").filter(Boolean).map(line => line.slice(line.indexOf("|") + 1));
  const reference = normalize(lines.join(""));
  const raw = result.segments.map(segment => segment.text).join(" ");
  const cleaned = result.cleaned.map(segment => segment.text).join(" ");
  const rate = text => 100 * distance(reference, normalize(text)) / reference.length;
  console.log(JSON.stringify({
    label: args.label, model, audioSeconds: result.seconds, cores: result.cores, workers: result.workers,
    cerRawPercent: +rate(raw).toFixed(1), cerCleanedPercent: +rate(cleaned).toFixed(1),
    referenceChars: reference.length, rawChars: normalize(raw).length, cleanedChars: normalize(cleaned).length,
    segments: result.segments.length, segmentsAfterClean: result.cleaned.length,
    repeatedSegments: result.cleaned.filter(segment => segment.repeated).length,
    loadSeconds: +result.loadSeconds.toFixed(1), transcribeSeconds: +result.transcribeSeconds.toFixed(1),
    totalSeconds: +result.totalSeconds.toFixed(1),
    realtimeFactor: +(result.transcribeSeconds / result.seconds).toFixed(2),
    downloadedMB: +(result.downloaded / 1e6).toFixed(1), files: result.files,
    idleMemoryMB: Math.round(idle), peakMemoryMB: Math.round(peak), rawText: raw, cleanedText: cleaned
  }, null, 2));
}
