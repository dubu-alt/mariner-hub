// Runs in pages that may be the Mariner Hub web app and hands them recordings made in the extension.
(() => {
  if (document.querySelector('meta[name="mariner-hub-app"]')?.content !== "peer-review") return;

  const post = message => window.postMessage({ source: "mariner-hub-extension", ...message }, "*");
  const hello = () => {
    try {
      post({ type: "hello", version: chrome.runtime.getManifest().version });
    } catch {
      // The extension was reloaded; this page needs a refresh to reconnect.
    }
  };
  let answer = null;

  window.addEventListener("message", event => {
    if (event.source !== window || event.data?.source !== "mariner-hub-app") return;
    if (event.data.type === "ready") hello();
    if (event.data.type === "recording-accepted" || event.data.type === "recording-declined") {
      answer?.(event.data);
      answer = null;
    }
  });
  hello();

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type === "mariner-find-app") respond({ app: "peer-review" });
  });

  chrome.runtime.onConnect.addListener(port => {
    if (port.name === "mariner-live") {
      // Only the dedicated app page may receive audio before the file is complete.
      if (!location.pathname.endsWith("/peer-review/") && !location.pathname.endsWith("/peer-review/index.html")) {
        port.disconnect();
        return;
      }
      let id;
      const relay = event => {
        if (event.source !== window || event.data?.source !== "mariner-hub-app" || !id || event.data.id !== id) return;
        if (event.data.type === "live-ready") port.postMessage({ type: "live-ready" });
      };
      window.addEventListener("message", relay);
      port.onMessage.addListener(message => {
        if (message.type === "live-start" && message.consent && !id) {
          id = message.id;
          post({ type: "live-start", id });
        }
        if (message.type === "live-block" && id) {
          const bytes = Uint8Array.from(atob(message.audio), char => char.charCodeAt(0));
          post({ type: "live-block", id, audio: new Float32Array(bytes.buffer) });
        }
      });
      port.onDisconnect.addListener(() => {
        window.removeEventListener("message", relay);
        if (id) post({ type: "live-disconnect", id });
      });
      return;
    }
    if (port.name !== "mariner-recording") return;
    const parts = [];
    let meta = null;
    port.onMessage.addListener(message => {
      if (message.type === "meta") meta = message;
      if (message.type === "chunk") parts.push(Uint8Array.from(atob(message.data), character => character.charCodeAt(0)));
      if (message.type !== "end" || !meta) return;
      const file = new File(parts, meta.name, { type: meta.mime });
      if (file.size !== meta.size) {
        port.postMessage({ type: "result", ok: false, reason: "보내는 중에 녹음이 손상됐어요. 다시 보내 주세요." });
        return;
      }
      answer = data => port.postMessage({
        type: "result", ok: data.type === "recording-accepted", automatic: data.automatic, reason: data.reason ?? ""
      });
      post({ type: "recording", file, seconds: meta.seconds, consent: meta.consent, liveId: meta.liveId });
    });
    port.onDisconnect.addListener(() => {
      answer = null;
    });
  });
})();
