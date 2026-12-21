// 페이지가 전사한 구간을 prints.mjs에 넣을 수 있게 make_pairs.py의 정답과 한 파일로 묶는다.
//
// 쓰기: node spans.mjs <index.html> <measure 결과.json> <음원의 truth.json> <나갈 truth.json>
//
// 구간은 페이지와 같이 되풀이 정리와 끊긴 문장 잇기를 거친 것이다. 누가 말했는지는 score.mjs가 정답과
// 겹친 시간으로 센다.
import { readFileSync, writeFileSync } from "node:fs";

const [pagePath, measured, truthPath, outPath] = process.argv.slice(2);
const html = readFileSync(pagePath, "utf8");
function grab(name) {
  const at = html.indexOf(`function ${name}(`);
  let depth = 0, i = html.indexOf("{", at);
  for (;; i++) { if (html[i] === "{") depth++; if (html[i] === "}" && --depth === 0) break; }
  return html.slice(at, i + 1);
}
const tidy = new Function(html.match(/^const lettersIn = .*$/mu)[0] + "\n" + ["collapseRepeats", "cleanRepeats", "joinBrokenSentences"].map(grab).join("\n")
  + "\nreturn segments => joinBrokenSentences(cleanRepeats(segments));")();
const timeline = JSON.parse(readFileSync(truthPath, "utf8"));
const segments = tidy(JSON.parse(readFileSync(measured, "utf8")).segments).map(({ start, end, text, marks }) => ({ start, end, text, marks }));
writeFileSync(outPath, JSON.stringify({ segments, timeline }, null, 1));
console.log(`${outPath}: ${segments.length}개 구간`);
