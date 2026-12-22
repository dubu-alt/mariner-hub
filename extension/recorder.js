// Records in this window, which keeps running while other tabs are in front, then hands the file to the web app tab.
const byId = id => document.getElementById(id);
const root = byId("recorder");
const clock = seconds => [seconds / 60, seconds % 60].map(value => String(Math.floor(value)).padStart(2, "0")).join(":");
const consent = new URLSearchParams(location.search).get("consent") === "1";
const calmMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const recorderTypes = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
// Same ceiling as the web app, which reads at most 60 minutes.
const recordLimit = 3590;
const session = { seconds: null, file: null, silent: false, paused: false };
const liveNote = "다른 탭을 봐도 녹음은 계속돼요. 이 창을 닫으면 녹음이 사라져요.";

function show(state, label, note) {
  root.dataset.state = state;
  byId("label").textContent = label;
  if (note !== undefined) byId("note").textContent = note;
  const kept = state === "undelivered";
  byId("resend").hidden = byId("download").hidden = !kept;
  byId("close").hidden = !kept && state !== "error";
  const live = state === "recording" || state === "silent";
  const paused = state === "paused";
  byId("pause").textContent = paused ? "이어서 녹음" : "일시정지";
  // The toolbar icon tells recording from paused without opening this window.
  void chrome.action.setBadgeText({ text: live ? "REC" : paused ? "II" : "" });
  if (live || paused) void chrome.action.setBadgeBackgroundColor({ color: live ? "#ad4825" : "#7a5a00" });
}

function warnBeforeClosing(event) {
  event.preventDefault();
  event.returnValue = "";
}

// Scrolling level history, newest on the right.
function createWave(analyser) {
  const canvas = byId("wave");
  const ratio = Math.min(window.devicePixelRatio || 1, 3);
  const width = canvas.clientWidth || 360;
  const height = canvas.clientHeight || 46;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const pen = canvas.getContext("2d");
  pen.setTransform(ratio, 0, 0, ratio, 0, 0);
  const samples = new Float32Array(analyser.fftSize);
  const levels = new Array(Math.floor((width + 3) / 6)).fill(0);
  let level = 0;
  return push => {
    analyser.getFloatTimeDomainData(samples);
    const power = samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length;
    const target = Math.min(1, Math.sqrt(Math.sqrt(power)) * 1.8);
    level += (target - level) * (push && calmMotion.matches ? 1 : 0.35);
    if (push) {
      levels.push(level);
      levels.shift();
    }
    pen.clearRect(0, 0, width, height);
    pen.fillStyle = session.silent ? "#7199b1" : "#87e2ef";
    levels.forEach((value, index) => {
      const bar = Math.max(3, value * height);
      pen.globalAlpha = 0.3 + 0.7 * (index / (levels.length - 1));
      pen.beginPath();
      pen.roundRect(index * 6, (height - bar) / 2, 3, bar, 1.5);
      pen.fill();
    });
  };
}

async function start() {
  if (!consent) {
    show("error", "동의를 확인하지 못했어요", "확장 아이콘에서 동의에 체크한 뒤 다시 시작해 주세요.");
    return;
  }
  try {
    session.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, autoGainControl: true } });
  } catch (error) {
    show("error", "마이크를 열지 못했어요", error.name === "NotAllowedError"
      ? "마이크 사용이 허용되지 않았어요. 주소 표시줄의 권한 설정을 확인한 뒤 다시 시작해 주세요."
      : "사용할 수 있는 마이크를 찾지 못했어요.");
    return;
  }
  const mimeType = recorderTypes.find(type => MediaRecorder.isTypeSupported(type));
  const recorder = new MediaRecorder(session.stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 64000 });
  const chunks = [];
  session.recorder = recorder;
  recorder.addEventListener("dataavailable", event => {
    if (event.data.size) chunks.push(event.data);
  });
  recorder.addEventListener("stop", () => void finish(chunks));
  recorder.addEventListener("error", stop);
  for (const track of session.stream.getTracks()) track.addEventListener("ended", stop, { once: true });

  session.context = new AudioContext({ sampleRate: 16000 });
  void session.context.resume();
  const analyser = session.context.createAnalyser();
  analyser.fftSize = 512;
  const source = session.context.createMediaStreamSource(session.stream);
  source.connect(analyser);
  try {
    const tab = await findApp();
    if (tab) {
      await session.context.audioWorklet.addModule("mic-processor.js");
      session.tap = new AudioWorkletNode(session.context, "mariner-mic", { numberOfOutputs: 0 });
      source.connect(session.tap);
      streamToApp(tab);
    }
  } catch {
    // The complete recording can still be delivered when the app opens.
  }
  const samples = new Float32Array(analyser.fftSize);
  show("recording", "녹음 중");
  const wave = createWave(analyser);
  let pushedAt = 0;
  const animate = time => {
    if (recorder.state === "inactive") return;
    requestAnimationFrame(animate);
    if (calmMotion.matches || session.paused) return;
    const push = time - pushedAt >= 70;
    if (push) pushedAt = time;
    wave(push);
  };
  requestAnimationFrame(animate);
  session.resumedAt = session.lastHeard = performance.now();
  session.banked = 0;
  session.seconds = 0;
  session.ticker = setInterval(() => {
    if (session.paused) return;
    if (calmMotion.matches) wave(true);
    analyser.getFloatTimeDomainData(samples);
    const now = performance.now();
    if (samples.some(sample => Math.abs(sample) > 0.02)) session.lastHeard = now;
    session.seconds = recorded();
    byId("time").textContent = clock(session.seconds);
    const silent = now - session.lastHeard > 5000;
    if (silent !== session.silent) {
      session.silent = silent;
      show(silent ? "silent" : "recording", silent ? "소리가 들리지 않아요" : "녹음 중",
        silent ? "입력 장치와 음량을 확인해 주세요." : liveNote);
    }
    if (session.seconds >= recordLimit) stop();
  }, 200);
  window.addEventListener("beforeunload", warnBeforeClosing);
  recorder.start(1000);
  session.tap?.port.postMessage("record");
}

// Only the time actually recorded counts: paused stretches are left out of the file and of the clock.
const recorded = () => (session.banked + (session.paused ? 0 : performance.now() - session.resumedAt)) / 1000;

function stop() {
  const recorder = session.recorder;
  if (!recorder || recorder.state === "inactive") return;
  session.seconds = recorded();
  session.tap?.port.postMessage("pause");
  recorder.stop();
}

function togglePause() {
  const recorder = session.recorder;
  if (!recorder || recorder.state === "inactive") return;
  const now = performance.now();
  if (recorder.state === "recording") {
    recorder.pause();
    session.banked += now - session.resumedAt;
    session.paused = true;
    session.seconds = recorded();
    show("paused", "일시정지됨", "멈춘 동안은 녹음에 담기지 않아요. 이 창을 닫으면 녹음이 사라져요.");
  } else {
    recorder.resume();
    session.resumedAt = session.lastHeard = now;
    session.paused = session.silent = false;
    show("recording", "녹음 중", liveNote);
  }
  // The microphone track is switched off while paused, so nothing is picked up in between.
  session.tap?.port.postMessage(session.paused ? "pause" : "record");
  for (const track of session.stream.getTracks()) track.enabled = !session.paused;
}

async function finish(chunks) {
  clearInterval(session.ticker);
  for (const track of session.stream.getTracks()) track.stop();
  void session.context.close();
  const type = (session.recorder.mimeType || chunks[0]?.type || "audio/webm").split(";")[0];
  const blob = new Blob(chunks, { type });
  if (!blob.size || session.seconds < 1) {
    session.port?.disconnect();
    window.removeEventListener("beforeunload", warnBeforeClosing);
    show("error", "녹음된 소리가 없어요", "확장 아이콘에서 다시 시작해 주세요.");
    return;
  }
  const now = new Date();
  const pad = value => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}-${pad(now.getMinutes())}`;
  session.file = new File([blob], `동료평가 녹음 ${stamp}.${type.includes("mp4") ? "m4a" : "webm"}`, { type });
  byId("download").href = URL.createObjectURL(session.file);
  byId("download").download = session.file.name;
  await deliver();
}

// Tabs that run the web app answer the content script's probe; the one used most recently wins.
async function findApp() {
  const tabs = await chrome.tabs.query({});
  const found = await Promise.all(tabs.map(async tab => {
    try {
      const reply = await chrome.tabs.sendMessage(tab.id, { type: "mariner-find-app" });
      return reply?.app === "peer-review" ? tab : null;
    } catch {
      return null;
    }
  }));
  return found.filter(Boolean).sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0] ?? null;
}

async function base64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

// Use a separate port for optional live PCM. Pin the destination for the whole
// recording. If the tab closes, retain the original file for manual delivery.
function streamToApp(tab) {
  const port = chrome.tabs.connect(tab.id, { name: "mariner-live" });
  session.liveId = crypto.randomUUID();
  session.port = port;
  port.onDisconnect.addListener(() => {
    session.port = null;
    session.tap.port.onmessage = null;
    if (session.recorder.state !== "inactive") byId("live").textContent = "녹음은 계속돼요. 끝나면 원본을 보낼 수 있어요.";
  });
  port.onMessage.addListener(message => {
    if (message.type !== "live-ready") return;
    session.tab = tab;
    byId("live").textContent = "웹 앱에서 전사를 함께 진행해요.";
    session.tap.port.onmessage = ({ data }) => {
      // Chrome messaging serializes JSON, not typed arrays.
      const bytes = new Uint8Array(data.buffer);
      const audio = btoa(String.fromCharCode(...bytes.subarray(0, 32000)) + String.fromCharCode(...bytes.subarray(32000)));
      port.postMessage({ type: "live-block", audio });
    };
  });
  port.postMessage({ type: "live-start", id: session.liveId, consent });
}

function send(tab, file) {
  return new Promise(resolve => {
    const port = chrome.tabs.connect(tab.id, { name: "mariner-recording" });
    port.onMessage.addListener(message => {
      if (message.type === "result") resolve(message);
    });
    port.onDisconnect.addListener(() => resolve({ ok: false, reason: "웹 앱과 연결이 끊겼어요." }));
    void (async () => {
      try {
        port.postMessage({
          type: "meta", name: file.name, mime: file.type, size: file.size, seconds: session.seconds, consent, liveId: session.liveId
        });
        // Extension messages carry text only, so the audio travels as base64 pieces.
        for (let offset = 0; offset < file.size; offset += 768 * 1024) {
          port.postMessage({ type: "chunk", data: await base64(file.slice(offset, offset + 768 * 1024)) });
        }
        port.postMessage({ type: "end" });
      } catch {
        resolve({ ok: false, reason: "웹 앱과 연결이 끊겼어요." });
      }
    })();
  });
}

async function deliver() {
  show("sending", "웹 앱으로 보내고 있어요…", "웹 앱에서 확인 창이 뜨면 선택해 주세요.");
  const tab = session.tab ?? await findApp();
  const result = tab ? await send(tab, session.file) : {
    ok: false, reason: "열려 있는 Mariner Hub 웹 앱을 찾지 못했어요. 웹 앱을 연 뒤 다시 보내 주세요."
  };
  session.port?.disconnect();
  session.tab = null;
  byId("live").textContent = "";
  if (!result.ok) {
    show("undelivered", "웹 앱에 넣지 못했어요", result.reason || "다시 보내거나 파일로 저장해 주세요.");
    return;
  }
  window.removeEventListener("beforeunload", warnBeforeClosing);
  show("sent", "웹 앱에 넣었어요", result.automatic ? "웹 앱에서 전사를 마무리해요." : "웹 앱에서 전사를 시작해 주세요.");
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
  setTimeout(closeWindow, 1200);
}

async function closeWindow() {
  window.removeEventListener("beforeunload", warnBeforeClosing);
  const own = await chrome.tabs.getCurrent();
  if (own) await chrome.tabs.remove(own.id);
  else window.close();
}

byId("stop").addEventListener("click", stop);
byId("pause").addEventListener("click", togglePause);
byId("resend").addEventListener("click", () => void deliver());
byId("close").addEventListener("click", () => {
  if (root.dataset.state !== "undelivered" ||
    window.confirm("창을 닫으면 이 녹음이 사라져요. 파일로 저장하지 않았다면 먼저 저장해 주세요. 닫을까요?")) {
    void closeWindow();
  }
});
window.addEventListener("pagehide", () => {
  void chrome.action.setBadgeText({ text: "" });
});

// The toolbar popup asks this window what is going on and can pause, end or surface the recording.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === "recorder-status") {
    respond({ state: root.dataset.state, label: byId("label").textContent, seconds: session.seconds });
  }
  if (message?.type === "recorder-stop") {
    stop();
    respond(true);
  }
  if (message?.type === "recorder-pause") {
    togglePause();
    respond(true);
  }
  if (message?.type === "recorder-focus") {
    void chrome.windows.getCurrent().then(current => chrome.windows.update(current.id, { focused: true }));
    respond(true);
  }
});

void start();
