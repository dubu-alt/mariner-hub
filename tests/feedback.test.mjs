import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../peer-review/index.html", import.meta.url), "utf8");
function section(start, end) {
  const i = html.indexOf(start);
  const j = html.indexOf(end, i);
  assert.ok(i >= 0 && j > i);
  return html.slice(i, j);
}
const source = [
  section("const missions = {", "const missionGroups ="),
  section("function selectedMission()", "const state = {"),
  section("function clipQuote(", "function refreshReviewDraft()"),
  section("function mergeTurns(", "function windowsFor("),
  section("function isQuestion(", '$("quickReview").addEventListener')
].join("\n");

function analyze(lines, mission = "") {
  const turns = lines.map(([role, text, repeated], index) => ({
    role, text, repeated, id: index + 1, start: 3 * index, end: 3 * index + 2
  }));
  const app = { $: () => ({ value: mission }), missionPractice: { checked: {} }, state: { turns } };
  vm.runInNewContext(source, app);
  const merged = app.mergeTurns(turns.filter(t => t.role !== "skip"));
  const entries = app.quickAssessment(merged);
  const { ideas, inferred } = app.coaching(merged);
  const summary = ["focus", "follow", "intent", "implementation"].flatMap(key => {
    const high = entries.filter(e => e.key === key).sort((a, b) => b.score - a.score || b.rank - a.rank)[0];
    return high ? [{ criterion: { role: high.evidence.role, key }, high }] : [];
  });
  app.state.feedback = { summary, ideas, inferred, held: [], labels: [] };
  return { entries, ideas, inferred, toSpeaker: app.composeReview("reviewer").text, toReviewer: app.composeReview("presenter").text };
}

const question = text => ["reviewer", text];
const answer = text => ["presenter", text];

test("소개와 끝맺지 않은 답변으로 칭찬이나 비판을 만들지 않는다", () => {
  const result = analyze([
    question("안녕하세요. 어떤 내용을 정리하셨는지 간단히 소개해 주시겠어요?"),
    answer("네, 미분을 계산하고 결과를 비교했어요."),
    question("학습률을 바꿔 가며 실험하셨나요?"), answer("네, 세 가지로 비교했는데요.")
  ]);
  assert.equal(result.ideas.length, 0);
  assert.doesNotMatch(result.toSpeaker + result.toReviewer, /소개|세 가지|잘한 점|개선 제안/u);
});

test("한 사람이 이어서 말한 실험 결과를 인용하고 주제가 바뀌면 후속 질문으로 세지 않는다", () => {
  const result = analyze([
    question("학습률을 바꿔 가며 실험하셨나요?"), answer("네, 세 가지로 비교했는데요."),
    answer("학습률이 작으면 천천히 내려가고 크면 발산했어요."),
    question("그러면 로그인은 어떻게 구현하셨나요?")
  ]);
  assert.match(result.toSpeaker, /발산했어요/u);
  assert.doesNotMatch(result.toSpeaker + result.toReviewer, /세 가지/u);
  assert.equal(result.entries.some(e => e.key === "follow"), false);
});

test("평가자에게는 후속 질문, 설명한 사람에게는 검증할 실험을 제안한다", () => {
  const result = analyze([
    question("A2-1 평가입니다. SVD를 적용해 보셨나요?"),
    answer("SVD는 정사각 행렬에서만 사용할 수 있어요."),
    question("학습률을 바꿔서 실험하셨나요?"),
    answer("학습률이 작으면 천천히 내려가고 크면 발산했어요."),
    question("그러면 학습률만 맞추면 어디에 도착하나요?"),
    answer("경사하강법은 항상 전역 최솟값을 찾습니다.")
  ]);
  assert.equal(result.inferred, "A2-1");
  assert.match(result.toReviewer, /시작점만 바꿔도/u);
  assert.match(result.toSpeaker, /2×3 행렬/u);
  assert.doesNotMatch(result.toSpeaker.split("[개선 제안]")[0], /항상 전역|정사각 행렬에서만/u);
  assert.doesNotMatch(result.toReviewer, /2×3/u);
});

test("반복 제거 또는 제외한 구간을 건너뛰어 질문과 답변을 연결하지 않는다", () => {
  for (const gap of [["skip", "제외"], ["presenter", "같은 말", true]]) {
    const result = analyze([question("미분값은 어떻게 확인했나요?"), gap, answer("수치 미분 결과와 비교했더니 거의 같았습니다.")]);
    assert.doesNotMatch(result.toSpeaker, /검산|잘한 점/u);
  }
});

test("개념을 부정하거나 정정한 답변에는 같은 오류를 지적하지 않는다", () => {
  for (const text of ["SVD는 정사각 행렬에서만 사용하는 게 아닙니다.", "SVD는 정사각 행렬에서만 가능해요. 정정할게요. 직사각 행렬도 됩니다."]) {
    assert.equal(analyze([question("SVD는 어떻게 사용하나요?"), answer(text)], "a21").ideas.length, 0);
  }
});

test("미션 선택을 우선하고 다른 과제의 오개념을 인용하지 않는다", () => {
  const result = analyze([question("A2-1입니다. 어떻게 처리하셨나요?"), answer("Canny는 임계값 하나만 사용합니다.")], "a31");
  assert.match(result.toReviewer, /낮은 임계값/u);
  assert.match(result.toSpeaker, /같은 사진/u);
  assert.doesNotMatch(result.toReviewer, /SVD/u);
});
