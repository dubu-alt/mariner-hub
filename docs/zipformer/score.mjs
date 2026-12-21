// measure.mjs가 남긴 결과를 정답 대본과 견주어 점수를 낸다.
//
// 쓰기: node score.mjs <정답.truth.json> <terms.json> <결과.json> [결과.json ...]
import { readFileSync } from "node:fs";

const [truthPath, termsPath, ...resultPaths] = process.argv.slice(2);
const truth = JSON.parse(readFileSync(truthPath, "utf8"));
const terms = Object.entries(JSON.parse(readFileSync(termsPath, "utf8")));

// 글자만 남긴다. fold가 참이면 영어 용어를 한글 표기로 바꿔, "Docker"와 "도커"를 같은 답으로 본다.
function letters(text, fold) {
  let out = text.normalize("NFC");
  if (fold) for (const [term, hangul] of terms) out = out.replace(new RegExp(term.replace(/\s+/gu, "\\s*"), "giu"), hangul);
  return [...out.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")];
}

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

const errorRate = (reference, heard, fold) => {
  const expected = letters(reference, fold);
  return distance(expected, letters(heard, fold)) / expected.length;
};

// 되풀이: 글자 12개 이상의 같은 말이 가까이(뒤따르는 300자 안)에서 다시 나오는 곳을 센다.
// 낱말 하나를 세 번 넘게 잇는 고리도, 문장 하나를 통째로 다시 적은 것도 여기에 걸린다. 정답 대본에서는 0이다.
function loops(text) {
  const plain = letters(text, false).join("");
  let count = 0;
  for (let at = 0; at + 12 <= plain.length; at++) {
    const again = plain.indexOf(plain.slice(at, at + 12), at + 1);
    if (again < 0 || again - at > 300) continue;
    count++;
    // 같은 되풀이를 한 번만 세도록, 겹치는 데까지 건너뛴다.
    let length = 12;
    while (again + length < plain.length && plain[at + length] === plain[again + length]) length++;
    at += length - 1;
  }
  return count;
}

const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
const percent = value => (100 * value).toFixed(1) + "%";
const middle = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
const reference = truth.map(item => item.text).join(" ");
const questions = truth.filter(item => item.text.trim().endsWith("?"));

for (const path of resultPaths) {
  const result = JSON.parse(readFileSync(path, "utf8"));
  const heard = result.segments.map(segment => segment.text).join(" ");
  const shown = result.turns.map(turn => turn.text).join(" ");
  // 구간 시작 시간: 정답 발언마다 가장 가까운 구간 시작과의 차이.
  const offsets = truth.map(item => Math.min(...result.segments.map(segment => Math.abs(segment.start - item.start))));
  // 화자 추정: 화면의 구간은 워커 구간과 같은 순서이므로 시간으로 정답 화자를 찾는다.
  const timed = result.turns.map(turn => {
    const [minutes, seconds] = turn.time.replace(/[^\d:]/gu, "").split(":").map(Number);
    const at = minutes * 60 + seconds;
    const segment = result.segments.find(item => Math.floor(item.start) === at && item.text.slice(0, 4) === turn.text.slice(0, 4))
      ?? result.segments.reduce((best, item) => Math.abs(item.start - at) < Math.abs(best.start - at) ? item : best);
    const owner = truth.reduce((best, item) => overlap(item, segment) > overlap(best, segment) ? item : best);
    return { ...turn, owner: owner.role };
  });
  const guessed = timed.filter(turn => turn.role === "reviewer" || turn.role === "presenter");
  // 질문 문장: 정답의 질문 발언과 겹치는 구간 가운데 물음표가 찍힌 것이 있는가.
  const marked = questions.filter(item => result.segments.some(segment => overlap(item, segment) > 0.3 && /[?？]/u.test(segment.text)));
  const sentenceEnds = (heard.match(/[.?!]/gu) ?? []).length;
  console.log(`\n== ${path}`);
  console.log(`글자 오류율: 적힌 그대로 ${percent(errorRate(reference, heard, false))}, 영어 용어를 한글 표기로 맞추면 ${percent(errorRate(reference, heard, true))}` +
    ` (화면에 나온 글 기준 ${percent(errorRate(reference, shown, true))}, 적힌 그대로 ${percent(errorRate(reference, shown, false))})`);
  console.log(`화면의 로마자 낱말: ${(shown.match(/[.]?[A-Za-z][A-Za-z./]*(?: [A-Z][A-Za-z]+)*/gu) ?? []).join(", ") || "없음"}`);
  console.log(`되풀이: 워커 출력 ${loops(heard)}곳(정답 대본 ${loops(reference)}곳), 화면에서 '되풀이' 표시 ${result.status.match(/되풀이된 (\d+)개/u)?.[1] ?? 0}개 구간`);
  console.log(`시간: 전체 ${result.seconds.total.toFixed(1)}초 (모델 준비 ${result.seconds.untilModelReady?.toFixed(1)}초 + 전사 ${result.seconds.transcribing?.toFixed(1)}초), 워커 ${result.workers}개, 코어 ${result.cores}개`);
  console.log(`내려받기: ${(result.downloadBytes / 2 ** 20).toFixed(1)} MiB, 메모리: 전사 전 ${result.memoryMiB.before} MiB → 최고 ${result.memoryMiB.peak} MiB (+${result.memoryMiB.added})`);
  console.log(`구간: ${result.segments.length}개(정답 발언 ${truth.length}개), 시작 시간 차이 중앙값 ${middle(offsets).toFixed(2)}초, 0.5초 안 ${offsets.filter(value => value <= 0.5).length}/${truth.length}`);
  console.log(`문장부호: 마침표·물음표 ${sentenceEnds}개(정답 ${(reference.match(/[.?!]/gu) ?? []).length}개), 질문 발언 ${questions.length}개 중 물음표가 찍힌 것 ${marked.length}개`);
  console.log(`화자 추정: ${guessed.length ? `${guessed.filter(turn => turn.role === turn.owner).length}/${guessed.length} 구간 맞음` : "추정하지 못함"}`);
  // 쉼 찾기의 품질: 두 화자의 말이 한 구간에 섞였는가, 발언을 통째로 놓쳤는가, 말이 없는 곳에 글을 적었는가.
  const mixed = result.segments.filter(segment => new Set(truth.filter(item => overlap(item, segment) > 0.3).map(item => item.role)).size > 1);
  const missed = truth.filter(item => !result.segments.some(segment => overlap(item, segment) > 0.2));
  const stray = result.segments.filter(segment => !truth.some(item => overlap(item, segment) > 0.1));
  console.log(`쉼 찾기: 두 화자가 섞인 구간 ${mixed.length}개, 통째로 놓친 발언 ${missed.length}개, 말이 없는 곳에 적은 구간 ${stray.length}개` +
    (stray.length ? ` (${stray.map(segment => segment.text).join(" / ").slice(0, 80)})` : ""));
  for (const [term] of terms) {
    const places = truth.filter(item => item.text.includes(term));
    const written = places.map(item => result.segments.filter(segment => overlap(item, segment) > 0.3).map(segment => segment.text).join(" "));
    if (process.env.TERMS) console.log(`  ${term}: ${written.join(" / ")}`);
  }
}
