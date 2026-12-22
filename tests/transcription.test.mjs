// node --test tests/transcription.test.mjs
// Exercise the shipped, single-page app without downloading models or saving any recordings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { setImmediate as tick } from "node:timers/promises";

const source = path => readFileSync(new URL(path, import.meta.url), "utf8");
const html = source("../peer-review/index.html");
const functions = html.slice(html.indexOf("function quietCut("), html.indexOf("function cutWords("));
const rate = 16000;

function app({ failGpu = false, gpu = true } = {}) {
  const calls = [];
  const controls = { gpuMode: { checked: gpu } };
  class Worker {
    postMessage(message, transfer) {
      const data = structuredClone(message, { transfer });
      calls.push(data);
      const reply = value => queueMicrotask(() => this.onmessage({ data: value }));
      if (data.kind === "transcribe") {
        this.gpu = data.gpu;
        reply({ type: "ready", gpu: this.gpu });
      } else if (this.gpu && failGpu && data.kind === "piece") {
        reply({ type: "error", message: "device lost" });
      } else if (data.kind === "voices") {
        reply({ type: "warm" });
        reply({ type: "voices" });
      } else {
        reply({ type: data.kind, segments: [{ start: data.offset, text: "테스트" }] });
      }
    }
    terminate() {}
  }
  const env = {
    Worker, Blob, URL, DOMException, setTimeout, clearTimeout, state: {}, navigator: { hardwareConcurrency: 6, gpu: {} },
    $: id => controls[id] ??= {}, timestamp: String, correctTranscribedTerms: item => item, showJobProgress() {}
  };
  vm.runInNewContext(functions, env);
  return { ...env, calls, controls };
}

test("마이크 일시정지 동안은 표본을 담지 않고 재개할 때 한 블록을 이어 만든다", () => {
  let Processor;
  vm.runInNewContext(source("../extension/mic-processor.js"), {
    sampleRate: rate, AudioWorkletProcessor: class { port = {}; },
    registerProcessor: (_, constructor) => { Processor = constructor; }
  });
  const mic = new Processor();
  const blocks = [];
  mic.port.postMessage = samples => blocks.push(samples);
  for (const [action, value] of [["record", 1], ["pause", 2], ["record", 3]]) {
    mic.port.onmessage({ data: action });
    mic.process([[new Float32Array(rate / 2).fill(value)]]);
  }
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0][rate / 2 - 1], 1);
  assert.equal(blocks[0][rate / 2], 3);
});

test("녹음 중 결과와 원본의 끝부분은 중복이나 빈틈 없이 연결된다", async () => {
  const { liveTranscription, transcribeInPieces, calls, controls } = app();
  const session = liveTranscription();
  const pcm = new Float32Array(rate * 104 + 123);
  for (let i = 0; i < 104; i++) {
    const block = pcm.subarray(i * rate, (i + 1) * rate);
    block.fill(i + 1);
    session.push(block);
    await tick();
  }
  assert.match(controls.liveStatus.textContent, /WebGPU/);
  assert.match(controls.liveText.textContent, /테스트/);
  const { workers, end, segments } = await session.finish(pcm);
  assert.ok(end > 80 * rate && segments.length >= 3);
  await transcribeInPieces(workers, pcm.subarray(end), end);
  let offset = 0;
  for (const job of calls.filter(job => job.kind === "piece")) {
    assert.equal(job.offset * rate, offset);
    assert.deepEqual(job.audio, pcm.subarray(offset, offset + job.audio.length));
    offset += job.audio.length;
  }
  assert.equal(offset, pcm.length);
  assert.equal(calls.filter(job => job.kind === "transcribe").length, 1);
  session.close();
});

test("WebGPU 오류 때 전송한 버퍼를 원본에서 다시 만들어 CPU로 처리한다", async () => {
  const { liveTranscription, calls } = app({ failGpu: true });
  const live = liveTranscription();
  for (let i = 0; i < 30; i++) live.push(new Float32Array(rate).fill(i));
  await tick();
  const result = await live.finish(new Float32Array(30 * rate));
  const pieces = calls.filter(item => item.kind === "piece");
  assert.equal(pieces.length, 2);
  assert.deepEqual(pieces[0].audio, pieces[1].audio);
  assert.equal(result.segments.length, 1);
  assert.match(result.workers.engine(), /^CPU/);
  live.close();
});

test("마이크 시계가 원본과 크게 다르면 임시 결과를 버린다", async () => {
  const live = app({ gpu: false }).liveTranscription();
  for (let i = 0; i < 30; i++) live.push(new Float32Array(rate));
  await tick();
  assert.equal(await live.finish(new Float32Array(35 * rate)), null);
});

test("GPU 모델은 한 번만 올리고 화자 분석 후 재전사 워커를 구분한다", async () => {
  const { speechWorkers, calls } = app();
  const pool = speechWorkers();
  const share = (kind, voices = false) => pool.share(Array.from({ length: 5 }, () => ({
    weight: 1, send: () => [{ kind, audio: new Float32Array(16) }, []]
  })), () => {}, voices);
  await share("piece");
  await share("voices", true);
  assert.equal(pool.count(), 1);
  assert.equal(calls.filter(item => item.voicesOnly).length, 3);
  assert.equal((await share("again")).length, 5);
  pool.close();
});

test("모델 준비 중 취소하면 작업을 중단하고 같은 워커로 재시작하지 않는다", async () => {
  const { speechWorkers } = app();
  const pool = speechWorkers();
  const start = () => pool.share([{ weight: 0, send: () => [{ kind: "prepare" }, []] }], () => {});
  const result = start();
  pool.cancel();
  await assert.rejects(result, { name: "AbortError" });
  await assert.rejects(start(), { name: "AbortError" });
});

test("짧은 녹음에서는 모델만 준비하고 남은 원본 전체를 한 번 전사한다", async () => {
  const { liveTranscription, transcribeInPieces, calls } = app({ gpu: false });
  const session = liveTranscription();
  const pcm = new Float32Array(10 * rate);
  for (let i = 0; i < 10; i++) session.push(new Float32Array(rate));
  const { workers, end } = await session.finish(pcm);
  assert.equal(end, 0);
  await transcribeInPieces(workers, pcm, end);
  assert.equal(calls.filter(item => item.kind === "piece").length, 1);
  assert.equal(workers.engine(), "CPU");
  session.close();
});
