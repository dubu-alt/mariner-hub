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

function app({ failGpu = false, gpu = true, cores = 6, memory, model = "auto" } = {}) {
  const calls = [];
  const controls = { speechModel: { value: model } };
  class Worker {
    postMessage(message, transfer) {
      const data = structuredClone(message, { transfer });
      calls.push(data);
      const reply = value => queueMicrotask(() => this.onmessage({ data: value }));
      if (data.kind === "transcribe") {
        this.gpu = data.gpu;
        if (data.gpu && failGpu === "load") return reply({ type: "error", message: "GPU unavailable" });
        reply({ type: "ready", gpu: this.gpu });
      } else if (this.gpu && data.kind === "piece" && (failGpu === true || (failGpu === "second" && data.index === 1))) {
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
    Worker, Blob, URL, DOMException, setTimeout, clearTimeout, state: {}, speechGPU: undefined,
    navigator: { hardwareConcurrency: cores, deviceMemory: memory, gpu: gpu ? {} : undefined },
    $: id => controls[id] ??= {}, timestamp: String, correctTranscribedTerms: item => item, showJobProgress() {}
  };
  vm.runInNewContext(functions, env);
  return Object.assign(env, { calls, controls });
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
  assert.equal(calls.find(job => job.kind === "transcribe").model, "nano");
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
  assert.match(result.workers.engine(), /^CPU .*Whisper Small/);
  assert.deepEqual(calls.filter(c => c.kind === "transcribe").map(c => c.model), ["nano", "whisper"]);
  live.close();
});

test("마이크 시계가 원본과 크게 다르면 임시 결과를 버린다", async () => {
  const live = app({ gpu: false }).liveTranscription();
  for (let i = 0; i < 30; i++) live.push(new Float32Array(rate));
  await tick();
  assert.equal(await live.finish(new Float32Array(35 * rate)), null);
});

test("GPU 모델은 한 번만 올리고 화자 분석 후 재전사 워커를 구분한다", async () => {
  const { speechWorkers, calls } = app({ cores: 10, memory: 16, model: "whisper" });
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
  assert.equal(workers.engine(), "CPU · Whisper Small");
  assert.equal(calls.find(c => c.kind === "transcribe").model, "whisper");
  session.close();
});

function dialogue() {
  const env = {};
  const section = (start, end) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));
  vm.runInNewContext([
    section("function quietCut(", "function speechWorkers("),
    section("const lettersIn =", "function joinBrokenSentences("),
    section("function splitDialogue(", '$("transcribe").addEventListener'),
    section("function guessSpeakers(", "function adjacentTurns(")
  ].join("\n"), env);
  return env;
}

test("한 목소리로 이어 읽은 질문·답변과 마무리 인사를 나누되 원래 발언과 재생 범위는 보존한다", () => {
  const { splitDialogue, guessSpeakers } = dialogue();
  const pcm = new Float32Array(16 * rate).fill(0.2);
  pcm.fill(0, 5 * rate, 6 * rate);
  const segments = [
    {start: 0, end: 2, text: "오늘 평가를 시작하겠습니다."},
    {start: 2, end: 9, text: "어떻게 비교하셨나요? 저는 두 조건을 똑같이 두었습니다."},
    {start: 9, end: 16, text: "측정한 결과도 함께 제출했습니다. 네 설명 잘 들었습니다. 감사합니다."}
  ];
  const turns = splitDialogue(segments, pcm);
  assert.equal(guessSpeakers(turns), "words");
  assert.equal(turns.map(turn => turn.role[0]).join(""), "rrpprp");
  assert.equal(turns.map(t => t.text).join(" "), segments.map(t => t.text).join(" "));
  assert.ok(turns[1].end >= 5 && turns[1].end <= 6);
  assert.equal(turns[0].start, 0);
  assert.equal(turns.at(-1).end, 16);
  for (const [i, turn] of turns.entries()) {
    assert.ok(turn.end > turn.start && turn.guessed);
    if (i) assert.equal(turns[i - 1].end, turn.start);
  }
});

test("이어 묻는 질문·인용·반복 구간을 억지로 분리하지 않고 뚜렷한 두 목소리를 우선한다", () => {
  const { splitDialogue, guessSpeakers } = dialogue();
  for (const [text, repeated] of [["확인하셨나요? 제가 다시 보여 드릴까요?"], ["“어떻게 했나요? 저는 이렇게 했습니다.”"], ["왜 그랬나요? 저는 몰랐어요.", true]]) {
    const original = {text, start: 0, end: 6, repeated};
    assert.equal(splitDialogue([original], new Float32Array(rate * 6))[0], original);
  }
  const turns = ["결과는 어땠나요?", "성공했습니다.", "처음부터 보여 드릴까요?", "다시 설명해 주세요."].map(text => ({text}));
  assert.equal(guessSpeakers(turns, { apart: 0.7, groups: [1,0,0,1], margins: [1,1,1,1] }), "voices");
  assert.equal(turns.map(t => t.role[0]).join(""), "rppr");
});

test("파일 전사는 원본 표본과 순서를 보존하며 30초 이내의 작업으로 나눈다", async () => {
  for (const seconds of [29.99, 30, 30.01, 54.1, 118.08, 301]) {
    const { speechWorkers, transcribeInPieces, calls } = app({ gpu: false });
    const workers = speechWorkers();
    const pcm = new Float32Array(Math.round(seconds * rate));
    for (let i = 0; i < pcm.length; i++) pcm[i] = i % 251;
    const tail = await transcribeInPieces(workers, pcm, rate * 2);
    let at = 0;
    const pieces = calls.filter(call => call.kind === "piece").sort((a,b) => a.offset - b.offset);
    assert.equal(tail.length, pieces.length);
    for (const [i, piece] of pieces.entries()) {
      assert.ok(piece.audio.length > 0 && piece.audio.length <= 30 * rate);
      assert.equal(tail[i].start, (2 * rate + at) / rate);
      assert.deepEqual(piece.audio, pcm.subarray(at, at + piece.audio.length));
      at += piece.audio.length;
    }
    assert.equal(at, pcm.length);
    workers.close();
  }
});

test("문장 부호가 빠진 질문 뒤의 답변을 앞 발언과 합치지 않는다", () => {
  const code = html.slice(html.indexOf("const lettersIn ="), html.indexOf("const spokenTerms ="));
  const env = {};
  vm.runInNewContext(code, env);
  const turns = env.joinBrokenSentences([
    {start: 0, end: 3, text: "어떤 처리를 하셨는지"},
    {start: 3, end: 6, text: "노이즈를 줄이고"},
    {start: 6, end: 8, text: "윤곽선을 찾았습니다."}
  ]);
  assert.equal(turns.length, 2);
  assert.equal(turns[1].text, "노이즈를 줄이고 윤곽선을 찾았습니다.");
  assert.equal(dialogue().isQuestion(turns[0].text), true);
  assert.equal(dialogue().isQuestion("어떤 처리를 하셨는지 알려 드릴게요."), false);
});

test("스캐너 용어 보정은 미션과 문맥을 확인하며 보정 전 전사문도 남긴다", () => {
  const env = {};
  vm.runInNewContext(html.slice(html.indexOf("const spokenTerms ="), html.indexOf("function splitDialogue(")), env);
  const raw = {text: "원금 변화를 사용했습니다."};
  assert.equal(env.correctTranscribedTerms(raw, "a31").text, raw.text);
  assert.equal(env.correctTranscribedTerms(raw, "a21", "문서").text, raw.text);
  const corrected = env.correctTranscribedTerms(raw, "a31", "문서를 어떻게 보정하나요?");
  assert.equal(corrected.text, "원근 변환을 사용했습니다.");
  assert.equal(corrected.originalText, raw.text);
  const noisy = { text: "가우시앰블러와 캔히를 적용하고 픽셀의 인기 값을 구해 적응형 이지나를 했습니다." };
  assert.equal(env.correctTranscribedTerms(noisy, "a31").text, "가우시안 블러와 Canny를 적용하고 픽셀의 임계값을 구해 적응형 이진화를 했습니다.");
  assert.equal(env.correctTranscribedTerms(noisy, "b11").text, noisy.text);
});

test("추가 CPU 워커는 병렬 처리 횟수가 줄고 코어와 메모리가 충분할 때만 사용한다", async () => {
  for (const [cores, memory, size, expected] of [
    [10, 16, 5, 5], [8, 8, 10, 5], [8, 8, 8, 4], [8, 8, 3, 3],
    [6, 16, 5, 4], [4, 8, 5, 2], [10, 4, 5, 4], [10, undefined, 5, 4]
  ]) {
    const { speechWorkers, calls } = app({ gpu: false, cores, memory, model: "whisper" });
    const pool = speechWorkers();
    const pieces = Array.from({ length: size }, (_, offset) => ({
      weight: 1, send: () => [{ kind: "piece", offset, audio: new Float32Array(rate) }, []]
    }));
    const answers = await pool.share(pieces, () => {});
    assert.equal(calls.filter(job => job.kind === "transcribe").length, expected);
    assert.deepEqual(Array.from(answers, answer => answer.segments[0].start), pieces.map((_, i) => i));
    pool.close();
  }
});

test("A3-1 보정은 실제 단서가 있는 표현만 바꾸고 원문과 시각을 보존한다", () => {
  const env = {};
  vm.runInNewContext(html.slice(html.indexOf("const spokenTerms ="), html.indexOf("function splitDialogue(")), env);
  for (const [text, expected, next] of [
    ["이 3다실 미션을 시작하겠습니다.", "A3-1 미션을 시작하겠습니다."],
    ["사진은 배경 복잡도를 받고 가면서 찍었어요.", "사진은 배경 복잡도를 바꿔 가면서 찍었어요."],
    ["비스드만 문선은 어떻게 똑바로 변하여", "비스듬한 문서는 어떻게 똑바로 폈나요?", "원금 변화를 사용했습니다."],
    ["픽셀 주변에 밝기를 봅니다.", "픽셀 주변의 밝기를 봅니다."],
    ["중간 결과를 담 분석 보고서입니다.", "중간 결과를 담은 분석 보고서입니다."]
  ]) {
    const raw = {text, start: 2, end: 6};
    const corrected = env.correctTranscribedTerms(raw, "a31", "", next);
    assert.equal(corrected.text, expected);
    assert.equal(corrected.originalText, text);
    assert.equal(corrected.start, raw.start);
    assert.equal(corrected.end, raw.end);
    assert.equal(env.correctTranscribedTerms(raw, "a32", "", next), raw);
  }
  for (const text of ["A3-2 평가를 시작합니다.", "평가를 시작하겠습니다.", "조명을 받고 가면서 사진을 찍었어요.",
    "사진을 받고 가면서 확인했어요.", "픽셀 주변에 밝기가 다른 점을 찍었습니다.", "문서는 어떻게 똑바로 변하여"]) {
    const raw = {text, start: 0};
    assert.equal(env.correctTranscribedTerms(raw, "a31"), raw);
  }
});

test("선택한 미션과 일치하는 도입부의 발음만 코드로 표기한다", () => {
  const env = {};
  vm.runInNewContext(html.slice(html.indexOf("const spokenTerms ="), html.indexOf("function splitDialogue(")), env);
  const apply = (key, text, start = 1) => env.correctTranscribedTerms({text, start}, key).text;
  for (const [key, heard, code] of [
    ["a32", "에이 삼 다시 이", "A3-2"], ["a41", "에이 사 다시 일", "A4-1"],
    ["b51", "비 오 다시 일", "B5-1"], ["b63", "B6 다시 삼", "B6-3"]
  ]) {
    const line = heard + " 평가를 시작합니다.";
    assert.equal(apply(key, line), code + " 평가를 시작합니다.");
    for (const other of ["", "custom", "a21"]) assert.equal(apply(other, line), line);
    assert.equal(apply(key, line, 20), line);
    assert.equal(apply(key, heard), heard);
  }
  assert.equal(apply("a31", "안녕하세요. 3다실 그런 평가 한번 해보겠습니다."), "안녕하세요. A3-1 그럼 평가 한번 해보겠습니다.");
  for (const line of ["B 3다실 평가 한번 해보겠습니다.", "3다실에서 평가를 시작합니다.", "에이 삼 다시 이 평가입니다."]) {
    assert.equal(apply("a31", line), line);
  }
});

test("A3-1 모델별 오인식은 영상 처리 단서가 있는 경우에만 보정한다", () => {
  const env = {};
  vm.runInNewContext(html.slice(html.indexOf("const spokenTerms ="), html.indexOf("function splitDialogue(")), env);
  const correct = env.correctTranscribedTerms;
  for (const [text, expected, previous, next] of [
    ["히스토그램에서 밝기 분표를 봅니다.", "히스토그램에서 밝기 분포를 봅니다."],
    ["블러를 한 다음 캔위를 적용했습니다.", "블러를 한 다음 Canny를 적용했습니다."],
    ["픽셀 밝기로 인계 값을 계산해요.", "픽셀 밝기로 임계값을 계산해요."],
    ["이진화 인계값을 정해요.", "이진화 임계값을 정해요."],
    ["원금 변환을 사용했어요.", "원근 변환을 사용했어요.", "비스듬한 문서는 어떻게 독발로 변하나요?"],
    ["비스듬한 문서는 어떻게 독발로 변하나요?", "비스듬한 문서는 어떻게 똑바로 폈나요?", "", "원금 변환을 사용했어요."],
    ["비스듬한 문서는 어떻게 똑바로 변나요?", "비스듬한 문서는 어떻게 똑바로 폈나요?", "", "원근 변환을 적용했어요."]
  ]) {
    const raw = {text, start: 50, end: 54};
    const result = correct(raw, "a31", previous, next);
    assert.equal(result.text, expected);
    assert.equal(result.originalText, text);
    assert.equal(result.start, raw.start);
    assert.equal(result.end, raw.end);
    assert.equal(correct(result, "a31", previous, next), result);
    assert.equal(correct(raw, "a32", previous, next), raw);
  }
  for (const [text, previous] of [
    ["인계 값을 계산합니다."], ["픽셀의 인계값은 없습니다."], ["밝기 분표를 읽어요."],
    ["캔위를 적용했어요."], ["비스듬한 문서는 어떻게 똑바로 변나요?"],
    ["원금 변환을 사용합니다.", "대출 문서를 똑바로 보셨나요?"],
    ["원금 변화를 사용합니다.", "어떤 문서인가요?"]
  ]) {
    const raw = {text};
    assert.equal(correct(raw, "a31", previous), raw);
  }
});

test("A2-1 수학 용어를 보정해도 수치, 부정, 오개념 판단에 쓰이는 한정 표현은 보존한다", () => {
  const env = {};
  vm.runInNewContext(html.slice(html.indexOf("const spokenTerms ="), html.indexOf("function splitDialogue(")), env);
  for (const [text, expected] of [
    ["선영대수, 미분, 경사광법", "선형대수, 미분, 경사하강법"],
    ["고유팩터는 어떤 백터인가요?", "고유벡터는 어떤 벡터인가요?"],
    ["행열로 변환한 백터입니다.", "행렬로 변환한 벡터입니다."],
    ["수치 비분과 편미분으로 그레디언트를 구했습니다.", "수치 미분과 편미분으로 그래디언트를 구했습니다."],
    ["역전파에서 연세박칙을 썼어요.", "역전파에서 연쇄 법칙을 썼어요."],
    ["출력을 가정치로 미분해서 모두 곱게 했어요.", "출력을 가중치로 미분해서 모두 곱했어요."],
    ["학습률이 0.01이면 경사광법은 항상 전역 최소값을 찾나요?", "학습률이 0.01이면 경사하강법은 항상 전역 최소값을 찾나요?"],
    ["경사광법은 항상 전역 최솟값을 찾지는 않아요.", "경사하강법은 항상 전역 최솟값을 찾지는 않아요."],
    ["해기에는 MSI를 쓰고 분류에는 크로스 엔트로피를 씁니다.", "회귀에는 MSE를 쓰고 분류에는 크로스 엔트로피를 씁니다."],
    ["오차가 전기분포라고 가정하고 가능도를 구했어요.", "오차가 정규 분포라고 가정하고 가능도를 구했어요."]
  ]) {
    const raw = {text, start: 100, end: 104};
    const corrected = env.correctTranscribedTerms(raw, "a21");
    assert.equal(corrected.text, expected);
    assert.equal(corrected.originalText, text);
    assert.equal(env.correctTranscribedTerms(raw, "a31"), raw);
  }
  for (const text of ["MSI 노트북의 분류 작업", "가정치를 확인합니다.", "고유 팩터는 세 개입니다.",
    "SVD는 정사각 행렬에 맞을 수 있어요.", "간격을 0.66001로 두고 중앙 처분을 했습니다.", "A이다시 평가를 시작합니다."]) {
    const raw = {text, start: 0};
    assert.equal(env.correctTranscribedTerms(raw, "a21"), raw);
  }
});

function speechAdapter() {
  const env = {};
  vm.runInNewContext(html.slice(html.indexOf("function cohereSegments("), html.indexOf("function parseEntries(")), env);
  return env;
}

test("Cohere는 한국어 원문과 단어 시각을 요청하고 파일 기준 문장 시각을 복원한다", async () => {
  assert.match(html, /<option value="auto" selected>자동 선택/);
  assert.doesNotMatch(html, /id="(?:gpuMode|soloMode)"/);
  const { transcribePiece } = speechAdapter();
  const audio = new Float32Array(6 * rate);
  const model = async (pcm, options) => {
    assert.equal(pcm, audio);
    assert.deepEqual({ ...options }, { language: "ko", transcript_mode: "verbatim", return_timestamps: "word" });
    return { text: "어떤 값인가요? 0.5예요. 다음 질문", chunks: [
      { text: "어떤", timestamp: [0.5, 1] }, { text: "값인가요?", timestamp: [1, 2] },
      { text: "0.5예요.", timestamp: [2.2, 3] }, { text: "다음", timestamp: [3, 3.5] },
      { text: "질문", timestamp: [4.5, 6.02] }
    ] };
  };
  assert.deepEqual(structuredClone(await transcribePiece(model, { audio, offset: 30 }, true)), [
    { text: "어떤 값인가요?", start: 30.5, end: 32 },
    { text: "0.5예요.", start: 32.2, end: 33 },
    { text: "다음", start: 33, end: 33.5 },
    { text: "질문", start: 34.5, end: 36 }
  ]);
});

test("Cohere 단어 목록에서 빠진 문장은 원문을 유지하고 잘못된 시각은 구간 안에 둔다", () => {
  const { cohereSegments } = speechAdapter();
  const text = "이 답은 빠지면 안 됩니다.";
  for (const chunks of [[], [{ text: "이", timestamp: [0, 1] }], [{ text, timestamp: [2, 1] }],
    [{ text, timestamp: [null, 3] }], [{ text: "답은", timestamp: [1, 2] }]]) {
    assert.deepEqual(structuredClone(cohereSegments({text, chunks}, 12, 5)), [{ text, start: 12, end: 17 }]);
  }
  assert.equal(cohereSegments({ text: "  " }, 2, 3).length, 0);
});

test("Nano와 2B는 CPU 모델 복사 수를 제한하고 GPU 재시도에서도 같은 모델을 유지한다", async () => {
  for (const [model, memory, count] of [["full", 16, 1], ["nano", 4, 1], ["nano", 16, 2]]) {
    const { speechWorkers, calls, controls } = app({ model, memory, cores: 10, failGpu: true });
    const pool = speechWorkers();
    controls.speechModel.value = "whisper";
    const result = await pool.share(Array.from({length: 5}, (_, offset) => ({
      weight: 1, send: () => [{kind: "piece", offset, audio: new Float32Array(rate)}, []]
    })), () => {});
    assert.equal(result.length, 5);
    assert.equal(pool.count(), count);
    assert.ok(calls.filter(job => job.kind === "transcribe").every(job => job.model === model));
    assert.match(pool.engine(), /^CPU .*Cohere/);
    pool.close();
  }
});

test("단어 시각으로 분리된 첫 인사와 평가 시작은 같은 역할로 배정한다", () => {
  const turns = ["안녕하세요.", "평가 시작하려고 하는데요.", "어떤 작업을 했나요?", "사진을 찍었어요."].map(text => ({text}));
  dialogue().guessSpeakers(turns);
  assert.deepEqual(turns.map(t => t.role), ["reviewer", "reviewer", "reviewer", "presenter"]);
});

test("자동 선택은 GPU 준비에 실패하면 Whisper CPU로 모든 구간을 처리한다", async () => {
  const { speechWorkers, controls, calls } = app({failGpu: "load", cores: 10, memory: 16});
  const pool = speechWorkers();
  const result = await pool.share(Array.from({length: 5}, (_, offset) => ({
    weight: 1, send: () => [{kind: "piece", offset, audio: new Float32Array(rate)}, []]
  })), () => {});
  const setup = calls.filter(c => c.kind === "transcribe");
  assert.equal(setup[0].model, "nano");
  assert.equal(setup.length, 6);
  assert.ok(setup.slice(1).every(c => c.model === "whisper" && !c.gpu));
  assert.equal(calls.filter(c => c.kind === "piece").length, 5);
  assert.deepEqual(Array.from(result, r => r.segments[0].start), [0, 1, 2, 3, 4]);
  assert.match(controls.speechHint.textContent, /Whisper Small · CPU .*250 MB/);
  assert.equal(controls.speechModel.value, "auto");
  pool.close();
});

test("GPU API가 있어도 사용 가능한 어댑터가 없으면 Nano를 요청하지 않는다", async () => {
  const env = app();
  env.speechGPU = false;
  const pool = env.speechWorkers();
  await pool.share([{weight: 0, send: () => [{kind: "prepare"}, []]}], () => {});
  assert.equal(env.calls[0].model, "whisper");
  assert.equal(env.calls[0].gpu, false);
  assert.match(pool.engine(), /CPU · Whisper Small/);
  pool.close();
});

test("자동 선택은 GPU가 중간에 멈춰도 완료한 구간을 보존하고 실패한 구간부터 다시 듣는다", async () => {
  const { speechWorkers, calls } = app({failGpu: "second"});
  const pool = speechWorkers();
  const results = await pool.share([0, 20, 40].map(offset => ({
    weight: 1, send: () => [{kind: "piece", offset, audio: new Float32Array(rate).fill(offset)}, []]
  })), () => {});
  assert.deepEqual(calls.filter(c => c.kind === "piece").map(c => c.offset), [0, 20, 20, 40]);
  assert.deepEqual(Array.from(results, r => r.segments[0].start), [0, 20, 40]);
  assert.match(pool.engine(), /CPU .*Whisper Small/);
  pool.close();
});

test("녹음 중 전사와 마지막 구간은 같은 타이머를 쓰고 GPU 복구 횟수는 중복되지 않는다", async () => {
  const env = app({ failGpu: true });
  let time = 0;
  const meter = env.speechMeter(() => time += 10);
  const live = env.liveTranscription(meter);
  for (let i = 0; i < 30; i++) live.push(new Float32Array(rate).fill(i));
  await tick();
  const pcm = new Float32Array(30 * rate);
  const { workers, end } = await live.finish(pcm);
  const before = meter.metrics.inferenceMs;
  assert.equal(before, 20); // One failed GPU piece + one successful CPU retry.
  time += 30000;
  await env.transcribeInPieces(workers, pcm.subarray(end), end);
  assert.equal(meter.metrics.inferenceMs, before + 10);
  assert.equal(meter.metrics.readyMs, 20);
  assert.equal(meter.metrics.gpuAttempt, true);
  assert.equal(meter.metrics.fallback, true);
  assert.equal(meter.metrics.fallbackPhase, "inference");
  assert.equal(meter.metrics.model, "whisper");
  assert.equal(meter.metrics.device, "CPU");
  live.close();
});

test("전사 모델 준비 실패로 CPU로 전환하면 GPU에서 전사한 시간은 없다", async () => {
  const env = app({ failGpu: "load" });
  let time = 0;
  const meter = env.speechMeter(() => time += 10);
  const pool = env.speechWorkers(undefined, meter);
  await env.transcribeInPieces(pool, new Float32Array(rate * 10));
  pool.close();
  assert.equal(meter.metrics.readyMs, 20);
  assert.equal(meter.metrics.inferenceMs, 10);
  assert.equal(meter.metrics.fallback, true);
  assert.equal(meter.metrics.fallbackPhase, "prepare");
});
