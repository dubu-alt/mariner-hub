// 목소리 묶음이 맞게 나왔을 때, 문장 단서가 어느 묶음이 평가자인지 맞히는지 본다.
//
// 쓰기: node naming.mjs <index.html> <대본.json>...
// 대본은 [["reviewer"|"presenter", 발언], ...]. 묶음 번호는 두 가지로 다 붙여 보고, 짧은 발언(12자 미만)은
// 목소리를 알 수 없는 것으로 둔다.
import { readFileSync } from "node:fs";

const [pagePath, ...scripts] = process.argv.slice(2);
const html = readFileSync(pagePath, "utf8");
function grab(name) {
  const at = html.indexOf(`function ${name}(`);
  let depth = 0, i = html.indexOf("{", at);
  for (;; i++) { if (html[i] === "{") depth++; if (html[i] === "}" && --depth === 0) break; }
  return html.slice(at, i + 1);
}
const guessSpeakers = new Function(["isQuestion", "guessSpeakers"].map(grab).join("\n") + "\nreturn guessSpeakers;")();
for (const path of scripts) {
  const lines = JSON.parse(readFileSync(path, "utf8"));
  for (const flip of [0, 1]) {
    const turns = lines.map(([, text]) => ({ text }));
    const known = lines.map(([, text]) => text.length >= 12);
    const how = guessSpeakers(turns, {
      apart: 0.8,
      groups: lines.map(([role], index) => known[index] ? (role === "reviewer" ? flip : 1 - flip) : null),
      margins: lines.map((_, index) => known[index] ? 0.5 : 0)
    });
    const wrong = turns.filter((turn, index) => turn.role !== lines[index][0]);
    console.log(path.split("/").pop(), `묶음 번호 ${flip ? "뒤집음" : "그대로"}:`, how, `${lines.length - wrong.length}/${lines.length}`,
      wrong.map(turn => `[${turn.role}] ${turn.text.slice(0, 30)}`));
  }
}
