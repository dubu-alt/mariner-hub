const PREFIX = "conversationNote:";
const USED_PREFIX = "conversationUsed:";
const NEXT_KEY = "nextConversationNote";

export async function saveNote(storage, turn, sentence, sample) {
  const key = PREFIX + crypto.randomUUID();
  const record = { sentence, createdAt: Date.now(), sample };
  if (turn) {
    record.speaker = turn.speaker;
    record.quote = turn.text;
  }
  await storage.set(sample ? { [key]: record } : { [key]: record, [NEXT_KEY]: key });
}

export async function chooseNextNote(storage, key) {
  await storage.set({ [NEXT_KEY]: key });
}

export async function markNoteUsed(storage, key) {
  await storage.set({ [USED_PREFIX + key]: Date.now(), [NEXT_KEY]: key });
}

export async function readNotes(storage) {
  const entries = await storage.get(null);
  const notes = Object.entries(entries)
    .filter(([key]) => key.startsWith(PREFIX))
    .map(([key, entry]) => ({ key, ...entry, usedAt: entries[USED_PREFIX + key] }))
    .sort((a, b) => b.createdAt - a.createdAt);
  if (entries.nextReview?.sentence) {
    notes.push({
      key: "nextReview",
      sentence: entries.nextReview.sentence,
      usedAt: entries[USED_PREFIX + "nextReview"]
    });
  }

  const next = notes.find(note => !note.sample && note.key === entries[NEXT_KEY]) ??
    notes.find(note => !note.sample && !note.usedAt);
  return { notes, next };
}
