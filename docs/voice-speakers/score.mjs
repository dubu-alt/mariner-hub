// prints.mjs가 남긴 결과를 페이지의 sortVoices에 넣어, 나온 구간의 목소리 묶음이 실제 화자와 맞는지 센다.
//
// 쓰기: node score.mjs <index.html> <prints.mjs가 남긴 폴더> [show]
//
// 구간마다 정답과 겹친 시간으로 누가 얼마나 말했는지 세고, 더 길게 말한 쪽을 그 구간의 화자로 본다.
// 한쪽 몫이 90%에 못 미치면 두 사람 말이 섞인 구간이다. show를 주면 자른 구간의 글을 보여 준다.
//
// 자른 구간의 글이 맞는 자리에서 나뉘었는지도 센다. 정답의 글이 있는 구간에서, 정답에 가장 잘 맞게 나눈
// 자리와 몇 낱말 떨어졌는지를 말한 시간의 비율로 짐작한 자리와 토막을 다시 받아써 맞춘 자리로 각각 본다.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [pagePath, folder, show] = process.argv.slice(2);
const html = readFileSync(pagePath, "utf8");
function grab(name) {
  const at = html.indexOf(`function ${name}(`);
  let depth = 0, i = html.indexOf("{", at);
  for (;; i++) { if (html[i] === "{") depth++; if (html[i] === "}" && --depth === 0) break; }
  return html.slice(at, i + 1);
}
const [sortVoices, settleWords, settleCuts, dropEmptied] = new Function(html.match(/^const lettersIn = .*$/mu)[0] + "\n"
  + ["splitVoices", "cutWords", "sortVoices", "sharedLetters", "piecesAgain", "settleWords", "settleCuts", "dropEmptied"].map(grab).join("\n")
  + "\nreturn [sortVoices, settleWords, settleCuts, dropEmptied];")();
const off = { guessed: [], settled: [] };
let undone = 0;
// 두 가지로 나눈 글이 낱말 몇 개만큼 다른가.
const apartBy = (a, b) => {
  const ends = texts => texts.slice(0, -1).map((_, at) => texts.slice(0, at + 1).join(" ").split(/\s+/u).length);
  const [x, y] = [ends(a), ends(b)];
  return x.reduce((sum, end, at) => sum + Math.abs(end - y[at]), 0);
};
const tally = {};
const count = (key, right) => { tally[key] ??= [0, 0]; tally[key][0] += right; tally[key][1]++; };
const apart = { one: [], two: [] };
for (const file of readdirSync(folder).filter(name => name.endsWith(".prints.json")).sort()) {
  const { heard, spans, segments: given, timeline, again = [] } = JSON.parse(readFileSync(join(folder, file), "utf8"));
  const name = file.replace(".prints.json", "");
  const two = new Set(timeline.map(item => item.speaker)).size === 2 && new Set(name.split("-")).size !== 1;
  const whose = ({ start, end }) => {
    const spoke = [0, 0];
    for (const item of timeline) spoke[item.speaker] += Math.max(0, Math.min(end, item.end) - Math.max(start, item.start));
    const speaker = spoke[1] > spoke[0] ? 1 : 0;
    return { speaker, share: spoke[speaker] / (spoke[0] + spoke[1] || 1) };
  };
  const before = given.map(whose);
  const sortedAll = sortVoices(given, spans, heard);
  const { cut } = sortedAll;
  let { segments: sorted, voices } = sortedAll;
  const guessed = sorted.map(segment => segment.text);
  settleCuts(sortedAll, again);
  for (const [first, count] of cut) {
    const texts = sorted.slice(first, first + count).map(piece => piece.text);
    if (!texts.every(Boolean)) {
      undone++;
      continue;
    }
    // 정답: 이 구간에 절반 넘게 든 낭독 문장들을 화자가 바뀔 때마다 끊어 모은 글.
    const [from, to] = [sorted[first].start, sorted[first + count - 1].end];
    const said = timeline.filter(item => Math.min(to, item.end) - Math.max(from, item.start) > (item.end - item.start) / 2);
    const turns = [];
    for (const item of said) {
      if (turns.at(-1)?.speaker === item.speaker) turns.at(-1).texts.push(item.text);
      else turns.push({ speaker: item.speaker, texts: [item.text] });
    }
    if (turns.length !== count || turns.some(turn => !turn.texts.every(Boolean))) continue;
    const ideal = settleWords(guessed.slice(first, first + count), turns.map(turn => turn.texts.join(" ")));
    off.guessed.push(apartBy(guessed.slice(first, first + count), ideal));
    off.settled.push(apartBy(texts, ideal));
    if (show) console.log(`   ${name} 자른 자리: 짐작 ${off.guessed.at(-1)}낱말, 맞춘 뒤 ${off.settled.at(-1)}낱말 어긋남`);
  }
  // 글을 받지 못한 토막은 페이지에서처럼 옆 토막에 합친다.
  ({ segments: sorted, voices } = dropEmptied(sortedAll));
  const mixedBefore = before.filter(item => item.share < 0.9).length;
  if (!voices) {
    console.log(name.padEnd(9), `한 목소리로 봄 (구간 ${given.length}개, 섞인 구간 ${mixedBefore}개)`);
    if (two) apart.two.push(0);
    continue;
  }
  (two ? apart.two : apart.one).push(voices.apart);
  const after = sorted.map((segment, index) => ({ ...segment, ...whose(segment), group: voices.groups[index], margin: voices.margins[index] }));
  const clear = after.filter(item => item.group !== null && item.margin >= 0.15);
  const same = clear.filter(item => item.group === item.speaker).length;
  const right = item => (item.group === item.speaker) === (same * 2 >= clear.length);
  if (two) for (const item of after) {
    const kind = item.share < 0.9 ? "두 사람 말이 섞인 구간" : "한 사람 말만 든 구간";
    if (item.group === null || item.margin < 0.15) count(`${kind}, 목소리가 뚜렷하지 않아 문장 단서로 넘김`, 0);
    else count(`${kind}, 목소리로 정함`, right(item));
  }
  const added = sorted.length - given.length;
  console.log(name.padEnd(9), `떨어진 정도 ${voices.apart.toFixed(2)}  구간 ${given.length}→${sorted.length}개  섞인 구간 ${mixedBefore}→${after.filter(item => item.share < 0.9).length}개`
    + `  목소리로 정한 ${clear.length}개 중 ${clear.filter(right).length}개 맞음`);
  if (show && added) for (const [index, segment] of given.entries()) {
    const pieces = sorted.filter(piece => piece.start >= segment.start - 1e-6 && piece.end <= segment.end + 1e-6);
    if (pieces.length < 2) continue;
    const said = timeline.filter(item => item.end > segment.start && item.start < segment.end)
      .map(item => `${item.speaker}:${Math.max(segment.start, item.start).toFixed(1)}~${Math.min(segment.end, item.end).toFixed(1)}`).join(" ");
    console.log(`   [${index}] 정답 ${said}`);
    for (const piece of pieces) console.log(`       ${piece.start.toFixed(1)}~${piece.end.toFixed(1)} 묶음 ${voices.groups[sorted.indexOf(piece)]}  ${piece.text.slice(0, 70)}`);
  }
}
const range = list => list.length ? `${Math.min(...list).toFixed(2)}~${Math.max(...list).toFixed(2)}` : "없음";
console.log(`떨어진 정도: 두 사람 음원 ${range(apart.two)} (${apart.two.length}개), 한 사람 음원 중 두 목소리로 본 것 ${apart.one.length}개`);
for (const key of Object.keys(tally).sort()) console.log(`  ${key}: ${tally[key][0]}/${tally[key][1]}`);
const told = list => `${list.filter(words => words === 0).length}/${list.length}개가 정답 자리, 어긋난 낱말 합계 ${list.reduce((sum, words) => sum + words, 0)}`;
if (undone) console.log(`다시 받아쓴 글이 전사문에 없어서 되돌린 자르기: ${undone}곳`);
if (off.guessed.length) console.log(`자른 글의 자리: 말한 시간으로 짐작 ${told(off.guessed)} · 다시 받아써 맞춤 ${told(off.settled)}`);
