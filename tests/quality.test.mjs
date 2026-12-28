// Exercise the same inlined module used by the portable HTML, without model downloads.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../peer-review/index.html", import.meta.url), "utf8");
const between = (from, to) => html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from)));
const core = between("const qualityKey =", "function renderQuality(")
  + between("function speechMeter(", "// Workers that each hold");
function app() {
  const controls = {}, events = {}, storage = new Map();
  const $ = id => controls[id] ??= {
    value: "", dataset: { latest: "2026-12-28-1" }, classList: { toggle() {} }, setAttribute() {},
    addEventListener(type, listener) { this[type] = listener; }
  };
  const state = { turns: [], feedback: null };
  const env = {
    $, state, missions: { a31: { code: "A3-1" } }, crypto, performance,
    localStorage: {
      getItem(key) { return storage.get(key) ?? null; },
      setItem(key, value) { storage.set(key, value); }
    },
    window: { confirm: () => true, addEventListener(name, callback) { events[name] = callback; } }
  };
  vm.runInNewContext(core, env);
  const log = env.setupQuality();
  const data = () => JSON.parse(storage.get("marinote-quality-v1") || '{"rows":[]}');
  const toggle = enabled => { $("qualityToggle").checked = enabled; $("qualityToggle").change(); };
  return { env, state, data, log, storage, toggle, $, events };
}

test("동시 전사는 한 번만 측정하고 녹음 대기와 모델 준비를 제외한다", () => {
  let time = 0;
  const meter = app().env.speechMeter(() => time);
  meter.load("nano", true);
  time = 10; meter.download(true);
  time = 60; meter.download(false);
  time = 100; meter.ready();
  time = 900; meter.begin("a");
  time = 945; meter.begin("b");
  time = 985; meter.end("a");
  time = 1000; meter.end("b");
  time = 3000; meter.begin("c");
  time = 3015; meter.stop();
  assert.equal(meter.metrics.inferenceMs, 115);
  assert.equal(meter.metrics.readyMs, 100);
  assert.equal(meter.metrics.downloadMs, 50);
});

test("기본 꺼짐, 중지와 삭제 이후 진행 중이던 작업이 다시 기록되지 않는다", () => {
  const { log, storage, data, toggle, $ } = app();
  assert.equal(log.begin(), undefined);
  assert.equal(storage.size, 0);
  toggle(true);
  const job = log.begin();
  toggle(false);
  toggle(true);
  log.finish(job, "success");
  assert.equal(data().rows.length, 0);
  log.finish(log.begin(), "success");
  assert.equal(data().rows.length, 1);
  const live = { meter: log.meter() };
  $("qualityClear").click();
  log.finish(log.begin(live), "success");
  log.draft("reviewer");
  assert.equal(data().rows.length, 0);
});

test("파일명·발언·자유 입력·오류 원문을 기록하지 않고 실패와 취소를 분리한다", () => {
  const { state, data, toggle, log, $, env } = app();
  toggle(true);
  $("missionSelect").value = "SECRET";
  $("speechModel").value = "SECRET";
  state.file = { name: "SECRET.m4a" };
  state.turns = [{ text: "SECRET", originalText: "SECRET" }];
  const job = log.begin();
  job.timing.metrics.extra = "SECRET";
  log.finish(job, "failure", new Error("network error SECRET"));
  log.finish(log.begin(), "cancel");
  log.finish(log.begin(), "success");
  const rows = data().rows;
  assert.ok(!JSON.stringify(rows).includes("SECRET"));
  assert.equal(rows[0].error, "network");
  assert.equal(rows[0].turns, 0);
  const stats = env.qualitySummary(rows);
  assert.equal(stats.failed.length, 1);
  assert.equal(stats.cancel, 1);
  assert.equal(stats.success.length, 1);
  assert.equal(stats.speed, null);
});

test("분할과 반복 수정, 초안 재편집, 만족도 변경을 중복 집계하지 않는다", () => {
  const { state, data, toggle, log, $ } = app();
  toggle(true);
  const original = { guessed: true }, next = {};
  state.turns = [original, {}];
  state.feedback = {};
  log.finish(log.begin(), "success");
  log.edit(original, "edited");
  log.edit(original, "splits", next);
  log.edit(next, "edited");
  log.edit(next, "roleEdited");
  log.edit(original, "roleEdited");
  log.edit(state.turns[1], "roleEdited");
  log.draft("reviewer");
  log.draft("reviewer");
  for (const value of ["yes","no"]) {
    $("qualityVote").value = value;
    $("qualityVote").change();
  }
  log.detach();
  log.draft("presenter");
  const [row] = data().rows;
  assert.deepEqual([row.turns,row.edited,row.splits,row.guessed,row.roleEdited,row.draftEdited,row.rating], [2,1,1,1,1,1,"no"]);
});

test("브라우저별 100건 제한, 30일 만료, 저장 차단 시에도 전사 진행", () => {
  const { env, data, storage, toggle, log } = app();
  toggle(true);
  for (let i = 0; i < 101; i++) log.finish(log.begin(), "cancel");
  assert.equal(data().rows.length, 100);
  const record = data();
  record.rows[0].day -= 30;
  record.rows[1].day -= 29;
  storage.set("marinote-quality-v1", JSON.stringify(record));
  env.setupQuality();
  assert.equal(data().rows.length, 99);
  env.localStorage.setItem = () => { throw new Error("blocked"); };
  assert.doesNotThrow(() => log.finish(log.begin(), "success"));
  assert.equal(log.begin(), undefined);
  env.localStorage.getItem = () => { throw new Error("blocked"); };
  assert.doesNotThrow(() => env.setupQuality());
});

test("속도는 성공 건 전체 길이와 실제 전사 시간으로 계산하고 GPU 시도만 전환율에 포함", () => {
  const { env } = app();
  const stats = env.qualitySummary([
    { status:"success", audioMs:3000, inferenceMs:1000, gpuAttempt:true, fallback:true },
    { status:"success", audioMs:9000, inferenceMs:5000 },
    { status:"failure", audioMs:50000, inferenceMs:500, gpuAttempt:true }
  ].map(env.qualityRow));
  assert.equal(stats.speed, 2);
  assert.equal(stats.gpu.length, 2);
  assert.equal(stats.fallback, 1);
});
