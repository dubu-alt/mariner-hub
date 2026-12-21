// prints.mjs가 남긴 결과를 페이지의 sortVoices에 넣어, 나온 구간의 목소리 묶음이 실제 화자와 맞는지 센다.
//
// 쓰기: node score.mjs <index.html> <prints.mjs가 남긴 폴더> [show]
//
// 구간마다 정답과 겹친 시간으로 누가 얼마나 말했는지 세고, 더 길게 말한 쪽을 그 구간의 화자로 본다.
// 한쪽 몫이 90%에 못 미치면 두 사람 말이 섞인 구간이다. show를 주면 자른 구간의 글을 보여 준다.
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
const sortVoices = new Function(html.match(/^const lettersIn = .*$/mu)[0] + "\n"
  + ["splitVoices", "cutWords", "sortVoices"].map(grab).join("\n") + "\nreturn sortVoices;")();
const tally = {};
const count = (key, right) => { tally[key] ??= [0, 0]; tally[key][0] += right; tally[key][1]++; };
const apart = { one: [], two: [] };
for (const file of readdirSync(folder).filter(name => name.endsWith(".prints.json")).sort()) {
  const { heard, spans, segments, timeline } = JSON.parse(readFileSync(join(folder, file), "utf8"));
  const name = file.replace(".prints.json", "");
  const two = new Set(timeline.map(item => item.speaker)).size === 2 && new Set(name.split("-")).size !== 1;
  // 정답 구간에는 글이 없어서, 자를 수 있게 길이에 맞춘 낱말을 넣는다.
  const given = segments.map(segment => ({ ...segment, text: segment.text ?? "가 ".repeat(Math.max(1, Math.round((segment.end - segment.start) * 3))).trim() }));
  const whose = ({ start, end }) => {
    const spoke = [0, 0];
    for (const item of timeline) spoke[item.speaker] += Math.max(0, Math.min(end, item.end) - Math.max(start, item.start));
    const speaker = spoke[1] > spoke[0] ? 1 : 0;
    return { speaker, share: spoke[speaker] / (spoke[0] + spoke[1] || 1) };
  };
  const before = given.map(whose);
  const { segments: sorted, voices } = sortVoices(given, spans, heard);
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
  const cut = sorted.length - given.length;
  console.log(name.padEnd(9), `떨어진 정도 ${voices.apart.toFixed(2)}  구간 ${given.length}→${sorted.length}개  섞인 구간 ${mixedBefore}→${after.filter(item => item.share < 0.9).length}개`
    + `  목소리로 정한 ${clear.length}개 중 ${clear.filter(right).length}개 맞음`);
  if (show && cut) for (const [index, segment] of given.entries()) {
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
