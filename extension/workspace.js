import { speechEngine, prepareLanguage, captureCallTab, callAudioTrack, recognizeTrack } from "./transcription.js";
import { chooseNextNote, markNoteUsed, readNotes, saveNote } from "./history.js";

const byId = id => document.getElementById(id);
const language = byId("language");
const consent = byId("consent");
const prepare = byId("prepare");
const start = byId("start");
const stop = byId("stop");
const sample = byId("sample");
const captureStatus = byId("capture-status");
const languageStatus = byId("language-status");
const transcript = byId("transcript");
const form = byId("save-form");
const sentence = byId("sentence");
const save = byId("save");
const saveStatus = byId("save-status");
const Engine = speechEngine();
const storage = chrome.storage.local;
const turns = [];
const speakers = { self: "나", other: "상대" };
let readyLanguage;
let preparing = false;
let session;
let selected;
let isSample = false;
let saving = false;
let activeNote;
let updatingNote = false;

function updateControls() {
  prepare.disabled = !Engine || preparing || Boolean(session);
  language.disabled = preparing || Boolean(session);
  consent.disabled = Boolean(session);
  start.disabled = saving || Boolean(session) || !consent.checked || readyLanguage !== language.value;
  stop.disabled = session?.phase !== "active";
  sample.disabled = Boolean(session) || saving;
  save.disabled = saving || Boolean(session);
  byId("clear-source").disabled = saving;
  byId("used").disabled = updatingNote;
  byId("selected-source").hidden = !selected;
  byId("source-text").textContent = selected ? speakers[selected.speaker] + " · " + selected.text : "";
  save.textContent = selected && isSample ? "예시로 저장" : "다음 통화에 쓰기";
}

function confirmNewConversation() {
  return !turns.length ||
    window.confirm("새 전사를 열면 지금 화면의 발언 목록이 닫혀요. 계속할까요?");
}

function clearTranscript() {
  turns.length = 0;
  selected = undefined;
  transcript.replaceChildren();
  saveStatus.textContent = "";
}

function appendTurn(turn) {
  const li = document.createElement("li");
  const label = document.createElement("label");
  label.className = "turn";
  const radio = document.createElement("input");
  radio.type = "radio";
  radio.name = "selected-turn";
  radio.addEventListener("change", () => {
    selected = turn;
    saveStatus.textContent = "";
    updateControls();
  });

  const content = document.createElement("span");
  const meta = document.createElement("small");
  const elapsed = Math.max(0, Math.floor(turn.elapsed / 1000));
  const time = [Math.floor(elapsed / 60), elapsed % 60].map(value => String(value).padStart(2, "0")).join(":");
  meta.textContent = speakers[turn.speaker] + " · " + time;
  const text = document.createElement("span");
  text.textContent = turn.text;
  content.append(meta, text);
  label.append(radio, content);
  li.append(label);

  const next = turns.findIndex(item => item.elapsed > turn.elapsed);
  if (next === -1) {
    turns.push(turn);
    transcript.append(li);
  } else {
    turns.splice(next, 0, turn);
    transcript.insertBefore(li, transcript.children[next]);
  }
}

function releaseStreams(current) {
  for (const stream of current.streams) {
    for (const track of stream.getTracks()) track.stop();
  }
}

async function finish(current, message) {
  if (session !== current || current.phase === "stopping") return;
  current.phase = "stopping";
  captureStatus.textContent = "마지막 발언을 정리하고 있어요.";
  updateControls();
  await Promise.allSettled(current.recognizers.map(recognizer => recognizer.stop()));
  releaseStreams(current);
  session = undefined;
  captureStatus.textContent = message ?? (turns.length
    ? "전사가 끝났어요. 문장에 첨부할 발언을 고를 수 있어요."
    : "전사가 끝났지만 받아쓴 발언이 없어요. 마이크와 통화 탭 소리를 확인해 주세요.");
  updateControls();
}

async function begin() {
  if (session || saving || !consent.checked || readyLanguage !== language.value || !confirmNewConversation()) return;
  const current = { phase: "opening", streams: [], recognizers: [] };
  session = current;
  captureStatus.textContent = "통화 중인 Chrome 탭을 선택하고 탭 오디오 공유를 켜 주세요.";
  updateControls();

  try {
    const tabStream = await captureCallTab();
    current.streams.push(tabStream);
    const other = callAudioTrack(tabStream);
    captureStatus.textContent = "내 목소리를 받아쓸 마이크를 허용해 주세요.";
    const micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
    current.streams.push(micStream);
    const self = micStream.getAudioTracks()[0];
    if (self?.readyState !== "live" || other.readyState !== "live") {
      throw new Error("마이크나 통화 탭 연결이 끝났어요. 다시 선택해 주세요.");
    }

    clearTranscript();
    isSample = false;
    current.phase = "active";
    current.startedAt = performance.now();
    captureStatus.textContent = "전사 중 · 나와 상대의 발언을 받아쓰고 있어요. 이 탭을 열어 두세요.";
    for (const track of current.streams.flatMap(stream => stream.getTracks())) {
      track.addEventListener("ended", () => {
        void finish(current, "마이크나 탭 공유가 끝났어요. 받아쓴 발언은 계속 볼 수 있어요.");
      }, { once: true });
    }

    current.recognizers = Object.entries({ self, other }).map(([speaker, track]) => recognizeTrack({
      Engine, track, speaker, lang: readyLanguage,
      onTurn: ({ time, ...turn }) => {
        if (session === current) appendTurn({ ...turn, elapsed: time - current.startedAt });
      },
      onError: (source, message) => { void finish(current, speakers[source] + " · " + message); }
    }));
    for (const recognizer of current.recognizers) {
      if (current.phase === "active") recognizer.start();
    }
    updateControls();
  } catch (error) {
    releaseStreams(current);
    session = undefined;
    captureStatus.textContent = error.name === "NotAllowedError"
      ? "탭 공유 또는 마이크 사용이 허용되지 않았어요."
      : error.name === "NotFoundError" ? "사용할 수 있는 마이크를 찾지 못했어요." : error.message;
    updateControls();
  }
}

async function refreshHistory() {
  const container = byId("history");
  const status = byId("history-status");
  try {
    const { notes, next } = await readNotes(storage);
    activeNote = next;
    byId("next-sentence").textContent = next?.sentence ?? "다음 통화에서 꺼내 쓸 문장을 아래에 남겨 보세요.";
    byId("next-context").hidden = !next?.quote;
    byId("next-context").open = false;
    byId("next-quote").textContent = next?.quote ? speakers[next.speaker] + " · " + next.quote : "";
    byId("used").hidden = !next || Boolean(next.usedAt);
    byId("next-status").textContent = next?.usedAt ? "써본 문장으로 표시했어요." : "";

    const items = notes.map(note => {
      const item = document.createElement("li");
      item.className = "record";
      const meta = document.createElement("small");
      meta.className = "meta";
      meta.textContent = note.createdAt
        ? new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" }).format(note.createdAt) +
          (note.sample ? " · 예시" : "")
        : "이전에 저장한 문장";
      const title = document.createElement("h3");
      title.textContent = note.sentence;
      if (note.usedAt) meta.textContent += " · 써봤어요";
      item.append(meta, title);
      if (note.quote) {
        const quote = document.createElement("blockquote");
        quote.textContent = (speakers[note.speaker] ?? "") + " · " + note.quote;
        item.append(quote);
      }
      if (!note.sample && !note.usedAt && note.key !== next?.key) {
        const reuse = document.createElement("button");
        reuse.type = "button";
        reuse.className = "text-button";
        reuse.textContent = "다음 통화에 고르기";
        reuse.addEventListener("click", async () => {
          if (updatingNote) return;
          await updateNextNote(() => chooseNextNote(storage, note.key));
        });
        item.append(reuse);
      }
      return item;
    });
    container.replaceChildren(...items);
    status.textContent = notes.length ? "" : "저장한 문장을 여기에서 다시 볼 수 있어요.";
  } catch {
    status.textContent = "저장한 내역을 읽을 수 없어요. 이 탭을 다시 열어 주세요.";
    byId("next-sentence").textContent = "저장한 문장을 읽을 수 없어요.";
  }
}

async function updateNextNote(write) {
  updatingNote = true;
  updateControls();
  try {
    await write();
    await refreshHistory();
  } catch {
    byId("next-status").textContent = "변경을 저장하지 못했어요. 다시 시도해 주세요.";
  } finally {
    updatingNote = false;
    updateControls();
  }
}

byId("used").addEventListener("click", () => {
  if (activeNote && !activeNote.usedAt && !updatingNote) {
    void updateNextNote(() => markNoteUsed(storage, activeNote.key));
  }
});
function clearSource() {
  const radio = transcript.querySelector("input:checked");
  if (radio) radio.checked = false;
  selected = undefined;
  updateControls();
}

byId("clear-source").addEventListener("click", clearSource);

sentence.addEventListener("input", () => {
  saveStatus.textContent = "";
});

sentence.addEventListener("paste", event => {
  const pastedText = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
  if (!pastedText.trim()) return;

  const selectedLength = sentence.selectionEnd - sentence.selectionStart;
  const remainingLength = sentence.value.length - selectedLength;
  if (remainingLength + pastedText.length > sentence.maxLength) {
    event.preventDefault();
    saveStatus.textContent = `붙여넣을 문장을 포함해 ${sentence.maxLength}자 이내로 줄여 주세요.`;
    return;
  }

  // A replacement starts a new draft. An edit within a draft keeps its source.
  if (remainingLength === 0 && selected) clearSource();
});

prepare.addEventListener("click", async () => {
  preparing = true;
  readyLanguage = undefined;
  languageStatus.textContent = "기기 내 음성인식 언어를 확인하고 있어요. 처음에는 다운로드할 수 있어요.";
  updateControls();
  try {
    await prepareLanguage(Engine, language.value);
    readyLanguage = language.value;
    languageStatus.textContent = "언어가 준비됐어요.";
  } catch {
    languageStatus.textContent = "이 Chrome에서 선택한 언어의 기기 내 전사를 준비하지 못했어요.";
  } finally {
    preparing = false;
    updateControls();
  }
});

language.addEventListener("change", () => {
  languageStatus.textContent = readyLanguage === language.value ? "언어가 준비됐어요." : "";
  updateControls();
});
consent.addEventListener("change", updateControls);
start.addEventListener("click", begin);
stop.addEventListener("click", () => { if (session) void finish(session); });
sample.addEventListener("click", () => {
  if (!confirmNewConversation()) return;
  clearTranscript();
  isSample = true;
  appendTurn({ speaker: "self", text: "왜 이 방식으로 구현했어요?", elapsed: 1000 });
  appendTurn({ speaker: "other", text: "읽기가 쉬워서 골랐어요. 데이터가 커지면 다른 방식도 생각해 볼 수 있어요.", elapsed: 5000 });
  captureStatus.textContent = "예시 발언을 골라 위에 적은 문장에 첨부할 수 있어요.";
  updateControls();
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  const text = sentence.value.trim();
  if (saving || session || !text) {
    if (!text) saveStatus.textContent = "다음에 써볼 문장을 입력해 주세요.";
    return;
  }
  saving = true;
  updateControls();
  try {
    const sampleNote = Boolean(selected && isSample);
    await saveNote(storage, selected, text, sampleNote);
    sentence.value = "";
    clearSource();
    saveStatus.textContent = sampleNote ? "지난 문장에 예시로 저장했어요." : "다음에 확장을 열면 이 문장이 먼저 보여요.";
    await refreshHistory();
  } catch {
    saveStatus.textContent = "저장하지 못했어요. 내용을 확인하고 다시 시도해 주세요.";
  } finally {
    saving = false;
    updateControls();
  }
});

window.addEventListener("pagehide", () => {
  if (session) releaseStreams(session);
});

if (!Engine) languageStatus.textContent = "이 브라우저에서 기기 내 음성인식을 사용할 수 없어요. 최신 데스크톱 Chrome에서 열어 주세요.";
updateControls();
void refreshHistory();
