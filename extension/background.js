// The toolbar button opens popup.html. A recorder window that was closed abruptly can leave its badge behind.
for (const event of [chrome.runtime.onStartup, chrome.runtime.onInstalled]) {
  event.addListener(() => {
    void chrome.action.setBadgeText({ text: "" });
  });
}
