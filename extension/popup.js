const byId = id => document.getElementById(id);
const clock = seconds => [seconds / 60, seconds % 60].map(value => String(Math.floor(value)).padStart(2, "0")).join(":");

// The recorder window answers while it is open; no answer means nothing is being recorded.
async function recorderStatus() {
  try {
    return await chrome.runtime.sendMessage({ type: "recorder-status" });
  } catch {
    return null;
  }
}

async function render() {
  const status = await recorderStatus();
  byId("idle").hidden = Boolean(status);
  byId("live").hidden = !status;
  if (!status) return;
  byId("liveBox").dataset.state = status.state;
  byId("liveLabel").textContent = status.label;
  byId("liveTime").textContent = status.seconds === null ? "" : clock(status.seconds);
  const paused = status.state === "paused";
  byId("stop").hidden = byId("pause").hidden = !paused && status.state !== "recording" && status.state !== "silent";
  byId("pause").textContent = paused ? "이어서 녹음" : "일시정지";
}

byId("consent").addEventListener("change", () => {
  byId("start").disabled = !byId("consent").checked;
});
byId("start").addEventListener("click", async () => {
  // A second click while the window is opening would start a second recording.
  byId("start").disabled = true;
  try {
    await chrome.windows.create({
      url: chrome.runtime.getURL("recorder.html?consent=1"), type: "popup", width: 420, height: 250, focused: true
    });
    window.close();
  } catch {
    byId("start").disabled = !byId("consent").checked;
  }
});
byId("stop").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "recorder-stop" }).catch(() => null);
  void render();
});
byId("pause").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "recorder-pause" }).catch(() => null);
  void render();
});
byId("show").addEventListener("click", () => {
  void chrome.runtime.sendMessage({ type: "recorder-focus" }).catch(() => null);
  window.close();
});
byId("workspace").addEventListener("click", async () => {
  const url = chrome.runtime.getURL("workspace.html");
  const [existing] = await chrome.tabs.query({ url });
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
  window.close();
});

void render();
setInterval(render, 500);
