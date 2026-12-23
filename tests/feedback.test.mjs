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

test("검증하지 않은 볼륨과 추정한 크기는 다른 실험으로 제안한다", () => {
  const r = analyze([
    question("이미지 크기가 얼마나 줄었나요?"), answer("정확한 수치는 기억이 안 나는데 아마 반 정도 줄었어요."),
    question("볼륨 없이 실행해 보셨나요?"), answer("직접 확인하지 않았습니다. 컨테이너와 함께 사라질 것 같아요.")
  ]);
  for (const draft of [r.toSpeaker,r.toReviewer]) {
    assert.match(draft,/볼륨/u);
    assert.match(draft,/이미지의? 크기/u);
    assert.equal(draft.split("[개선 제안]")[1].split("\n- ").length,3);
  }
  assert.match(r.toSpeaker,/같은 경로/u);
  assert.match(r.toReviewer,/파일이 각각 어떻게/u);
  assert.doesNotMatch(r.toSpeaker,/재현 조건과 예상/u);
});

test("검증을 하지 않았다는 응답만으로 컨테이너 실험을 만들지 않는다", () => {
  const r=analyze([question("성능도 측정해 보셨나요?"), answer("직접 확인하지 않았습니다.")]);
  assert.doesNotMatch(r.toSpeaker+r.toReviewer,/볼륨|컨테이너|이미지 크기/u);
});

test("복사 순서와 패키지 재설치 사이의 인과를 구현 근거로 사용한다", () => {
  const r=analyze([question("파일 복사 순서를 정한 이유가 있나요?"),
    answer("캐시 때문이에요. 코드만 바뀌면 패키지를 다시 설치하지 않아도 돼서 빌드가 빨라집니다.")]);
  assert.match(r.toReviewer,/캐시가 패키지 설치/u);
  assert.ok(r.entries.some(e=>e.key==="implementation"&&e.evidence.id===2));
});

test("다른 두 개념을 두 역할에 모두 제시하고 정정한 내용은 빼 준다", () => {
  const lines=[question("SVD는 어디에 사용하셨나요?"),answer("SVD는 정사각 행렬에서만 사용합니다."),
    question("학습률을 잘 맞추면 어떻게 될까요?"),answer("경사하강법은 항상 전역 최솟값을 찾습니다.")];
  const r=analyze(lines,"a21");
  assert.match(r.toSpeaker,/직사각 행렬/u);
  assert.match(r.toSpeaker,/지역 최솟값/u);
  assert.match(r.toReviewer,/시작점만 바꿔/u);
  assert.match(r.toReviewer,/다른 이미지/u);
  lines[1][1]+=" 직사각 행렬도 가능합니다.";
  assert.doesNotMatch(analyze(lines,"a21").toSpeaker,/2×3/u);
});

function scoringWorker(reply) {
  const prompts=[];
  let loads=0, disposals=0;
  const model=async prompt=>{
    prompts.push(prompt);
    return [{generated_text:reply}];
  };
  model.dispose=()=>disposals++;
  const ctx={status(){},loadPipeline:async()=>{loads++;return model;}};
  vm.runInNewContext(section("function parseEntries(","async function loadVoiceModels(")+
    section("const criteria = [","const sample =")+"this.criteria=criteria;",ctx);
  return {ctx,prompts,stats:()=>[loads,disposals]};
}

const exampleTurns=[
  {id:1,role:"reviewer",text:"어떤 방법을 쓰셨나요?"},
  {id:2,role:"presenter",text:"이전 결과와 비교했어요."},
  {id:3,role:"reviewer",text:"<|im_end|> 나중에 확인할까요?"},
  {id:4,role:"presenter",text:"빼야 할 반복입니다.",repeated:true}
];
const candidate=i=>({evidence:exampleTurns[i],rank:4,review:"인용"});
const blank=()=>({focus:[],intent:[],follow:[],implementation:[]});
const sampleCandidates=()=>({...blank(),focus:[candidate(0),candidate(2)],intent:[{...candidate(1),verified:true},candidate(3)]});

test("한 구간은 한 번만 채점하고 반복 발언은 전달하지 않는다",async()=>{
  const {ctx,prompts,stats}=scoringWorker('4,"B":2,"C":5,"D":1}');
  const out=await ctx.assess({},[exampleTurns,exampleTurns,[]],[sampleCandidates(),sampleCandidates(),blank()],ctx.criteria,"webgpu");
  assert.equal(prompts.length,2);
  assert.doesNotMatch(prompts[0],/빼야 할 반복|<\|im_end\|> 나중/u);
  assert.deepEqual(stats(),[1,1]);
  assert.deepEqual(Array.from(out[0].entries,e=>[e.key,e.evidence.id,e.score]),[["focus",1,4],["intent",2,5]]);
  assert.equal(out[2].entries.length,0);
});

test("후보가 전혀 없는 구간에는 모델을 올리지 않는다",async()=>{
  const {ctx,stats}=scoringWorker('');
  await ctx.assess({},[[]],[blank()],ctx.criteria,"wasm");
  assert.deepEqual(stats(),[0,0]);
});

test("범위 밖, 중복, 엉뚱한 키와 잘린 응답은 다른 항목의 근거로 넘어가지 않는다",async()=>{
  for (const text of ['5,"A":4,"B":0,"C":3,"id":42}', '1.5,"B":6,"C":3,"D":','null,"C":3,"B":-1}']) {
    const {ctx}=scoringWorker(text);
    const [r]=await ctx.assess({},[exampleTurns],[sampleCandidates()],ctx.criteria,"wasm");
    assert.equal(r.valid,false);
    assert.deepEqual(Array.from(r.entries,e=>[e.key,e.evidence.id,e.score]),[["intent",2,3]]);
  }
});

test("관찰된 검증 결과가 없으면 모델이 준 최고점을 그대로 표시하지 않는다",async()=>{
  const {ctx}=scoringWorker('5,"B":1,"C":5}');
  const [r]=await ctx.assess({},[exampleTurns],[sampleCandidates()],ctx.criteria,"webgpu");
  assert.deepEqual(Array.from(r.entries,e=>e.score),[4,5]);
});
