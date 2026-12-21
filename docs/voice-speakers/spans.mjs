// 페이지가 전사한 구간에 실제 화자를 붙인다: measure.mjs의 결과와 make_pairs.py의 truth를 겹친 시간으로 맞춘다.
//
// 쓰기: node spans.mjs <index.html> <measure 결과.json> <음원의 truth.json> <나갈 truth.json>
//
// 구간은 페이지와 같이 되풀이 정리와 끊긴 문장 잇기를 거친 뒤, 긴 구간은 가운데 8초만 남긴다.
// 한 구간에 두 사람의 말이 섞이면 더 길게 말한 쪽을 화자로 적고, 그 사람 몫(share)을 함께 남긴다.
import { readFileSync, writeFileSync } from "node:fs";

const [pagePath, measured, truthPath, outPath] = process.argv.slice(2);
const html = readFileSync(pagePath, "utf8");
function grab(name) {
  const at = html.indexOf(`function ${name}(`);
  let depth = 0, i = html.indexOf("{", at);
  for (;; i++) { if (html[i] === "{") depth++; if (html[i] === "}" && --depth === 0) break; }
  return html.slice(at, i + 1);
}
const tidy = new Function(["collapseRepeats", "cleanRepeats", "joinBrokenSentences"].map(grab).join("\n")
  + "\nreturn segments => joinBrokenSentences(cleanRepeats(segments));")();
const truth = JSON.parse(readFileSync(truthPath, "utf8"));
const spans = tidy(JSON.parse(readFileSync(measured, "utf8")).segments).map(({ start, end, text }) => {
  const spare = Math.max(0, end - start - 8) / 2;
  [start, end] = [start + spare, end - spare];
  const spoke = [0, 0];
  for (const item of truth) spoke[item.speaker] += Math.max(0, Math.min(end, item.end) - Math.max(start, item.start));
  const speaker = spoke[1] > spoke[0] ? 1 : 0;
  return { speaker, start, end, share: spoke[speaker] / (spoke[0] + spoke[1] || 1), text };
}).filter(span => span.end - span.start >= 0.4);
writeFileSync(outPath, JSON.stringify(spans, null, 1));
console.log(`${outPath}: ${spans.length}개 구간, 두 사람이 섞인 구간(한쪽 몫 90% 미만) ${spans.filter(span => span.share < 0.9).length}개`);
