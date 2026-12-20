export function speechEngine() {
  const Engine = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
  if (Engine?.available && Engine.install && "processLocally" in Engine.prototype) return Engine;
  return null;
}

export async function prepareLanguage(Engine, lang) {
  const options = { langs: [lang], processLocally: true };
  const status = await Engine.available(options);
  if (status === "available") return;
  if (status === "unavailable" || !await Engine.install(options) ||
      await Engine.available(options) !== "available") {
    throw new Error("이 Chrome에서 선택한 언어의 기기 내 전사를 준비할 수 없어요.");
  }
}

const speechErrors = {
  "audio-capture": "오디오 입력을 읽을 수 없어요.",
  "not-allowed": "Chrome이 음성인식을 허용하지 않았어요.",
  "service-not-allowed": "기기 내 음성인식 서비스를 사용할 수 없어요.",
  "language-not-supported": "이 기기에서 전사 언어를 사용할 수 없어요."
};

export function recognizeTrack({ Engine, track, lang, speaker, onTurn, onError }) {
  const recognition = new Engine();
  recognition.processLocally = true;
  recognition.lang = lang;
  recognition.continuous = true;
  let wanted = false;
  let running = false;
  let restart;
  let resolveEnd;
  let speechStartedAt;
  let consecutiveQuickEnds = 0;
  let startedAt;

  function start() {
    if (!wanted || track.readyState !== "live") return;
    startedAt = performance.now();
    speechStartedAt = undefined;
    try {
      recognition.start(track);
      running = true;
    } catch {
      wanted = false;
      onError(speaker, "지정한 오디오 입력의 기기 내 전사를 시작할 수 없어요.");
    }
  }

  recognition.onspeechstart = () => {
    speechStartedAt = performance.now();
  };
  recognition.onresult = (event) => {
    for (let index = event.resultIndex; index < event.results.length; index++) {
      const result = event.results[index];
      const text = result[0]?.transcript.trim();
      if (result.isFinal && text) {
        onTurn({ speaker, text, time: speechStartedAt ?? performance.now() });
        speechStartedAt = undefined;
      }
    }
  };
  recognition.onerror = ({ error }) => {
    if (!wanted || error === "no-speech") return;
    wanted = false;
    onError(speaker, speechErrors[error] ?? "기기 내 전사가 중단됐어요.");
  };
  recognition.onend = () => {
    running = false;
    resolveEnd?.();
    if (!wanted) return;
    consecutiveQuickEnds = performance.now() - startedAt < 1000 ? consecutiveQuickEnds + 1 : 0;
    if (consecutiveQuickEnds >= 3) {
      wanted = false;
      onError(speaker, "입력의 음성인식이 반복해서 종료됐어요.");
      return;
    }
    restart = setTimeout(start, 350);
  };

  return {
    start() {
      wanted = true;
      start();
    },
    async stop() {
      wanted = false;
      clearTimeout(restart);
      if (!running) return;
      let timeout;
      try {
        await new Promise(resolve => {
          resolveEnd = resolve;
          timeout = setTimeout(resolve, 1300);
          recognition.stop();
        });
      } finally {
        clearTimeout(timeout);
        resolveEnd = undefined;
        if (running) recognition.abort();
      }
    }
  };
}

export function captureCallTab() {
  return navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: "browser" },
    audio: { suppressLocalAudioPlayback: false },
    selfBrowserSurface: "exclude",
    monitorTypeSurfaces: "exclude",
    systemAudio: "exclude",
    windowAudio: "exclude"
  });
}

export function callAudioTrack(stream) {
  const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface;
  const audio = stream.getAudioTracks()[0];
  if (surface !== "browser" || audio?.readyState !== "live") {
    throw new Error("Chrome 탭을 선택하고 탭 오디오 공유를 켜 주세요.");
  }
  return audio;
}
