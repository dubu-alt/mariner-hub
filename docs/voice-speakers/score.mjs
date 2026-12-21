// prints.mjs가 남긴 지문을 페이지의 splitVoices로 둘로 나눠, 실제 화자와 얼마나 맞는지 센다.
//
// 쓰기: node score.mjs <index.html> <지문 폴더> [묶음을 정하는 데 쓸 구간의 최소 길이(초)]
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [pagePath, folder, least = "1.5"] = process.argv.slice(2);
const html = readFileSync(pagePath, "utf8");
function grab(name) {
  const at = html.indexOf(`function ${name}(`);
  let depth = 0, i = html.indexOf("{", at);
  for (;; i++) { if (html[i] === "{") depth++; if (html[i] === "}" && --depth === 0) break; }
  return html.slice(at, i + 1);
}
const splitVoices = new Function(grab("splitVoices") + "\nreturn splitVoices;")();
const rows = [];
const tally = {};
const count = (key, right) => { tally[key] ??= [0, 0]; tally[key][0] += right; tally[key][1]++; };
for (const file of readdirSync(folder).filter(name => name.endsWith(".prints.json")).sort()) {
  const { prints, truth } = JSON.parse(readFileSync(join(folder, file), "utf8"));
  const split = splitVoices(prints, truth.map(item => item.end - item.start >= Number(least)));
  const name = file.replace(".prints.json", "");
  if (!split) { rows.push({ name, apart: null }); continue; }
  const used = truth.map((item, index) => ({ ...item, group: split.groups[index], margin: split.margins[index] })).filter(item => item.group !== null);
  const same = used.filter(item => item.group === item.speaker).length;
  const right = item => (item.group === item.speaker) === (same * 2 >= used.length);
  const wrong = used.filter(item => !right(item));
  if (new Set(name.split("-")).size === 2) for (const item of used) {
    const length = item.end - item.start;
    count(`${length >= 1.5 ? "1.5초 이상" : length >= 1 ? "1~1.5초" : "1초 미만"}, 여유 ${item.margin >= 0.15 ? "0.15 이상" : "0.15 미만"}`, right(item));
  }
  rows.push({ name, apart: split.apart, used: used.length, right: used.length - wrong.length,
    sizes: [0, 1].map(group => used.filter(item => item.group === group).length).join(":"),
    wrong: wrong.map(item => `${(item.end - item.start).toFixed(1)}s/${item.margin.toFixed(2)}`).join(" "),
    lowest: Math.min(...used.filter(right).map(item => item.margin)).toFixed(2) });
}
for (const row of rows) console.log(row.name.padEnd(9), row.apart === null ? "나누지 못함" : `떨어진 정도 ${row.apart.toFixed(2)}  ${row.right}/${row.used}  묶음 ${row.sizes}  맞은 것 중 최소 여유 ${row.lowest}  틀린 것(길이/여유) ${row.wrong}`);
const two = rows.filter(row => row.apart !== null && new Set(row.name.split("-")).size === 2);
console.log(`두 사람 음원 ${two.length}개: 구간 ${two.reduce((sum, row) => sum + row.right, 0)}/${two.reduce((sum, row) => sum + row.used, 0)}, 떨어진 정도 최소 ${Math.min(...two.map(row => row.apart)).toFixed(2)}`);
for (const key of Object.keys(tally).sort()) console.log(`  ${key}: ${tally[key][0]}/${tally[key][1]}`);
