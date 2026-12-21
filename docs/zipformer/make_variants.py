"""쉼 찾기를 어렵게 만드는 음원 세 가지를 대화 음원에서 만든다.

쓰기: python make_variants.py 대화_폴더 풀어_놓은_FLEURS_dev_폴더 나갈_폴더
- far: 평가자가 마이크에서 멀리 앉은 녹음. 평가자의 발언만 15 dB 줄이고, 큰 목소리보다 25 dB 낮은 소음을 깐다.
- typing: 말 사이사이와 말 도중에 타자 소리가 나는 녹음. 말소리만큼 큰 20 ms짜리 딸깍 소리를 2~5초 동안 초당 6번쯤,
  녹음의 절반가량에 넣는다. 합성한 소리라 실제 키보드와는 다르다.
- babble: 옆자리에서 다른 사람들이 말하는 교육장. FLEURS의 낭독 셋을 겹쳐 대화보다 15 dB 낮게 내내 깐다.
"""
import json, shutil, sys
from pathlib import Path
import numpy as np, soundfile as sf

source, fleurs, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
audio, rate = sf.read(source / "dialogue.wav", dtype="float32")
truth = json.loads((source / "dialogue.truth.json").read_text(encoding="utf-8"))
rng = np.random.default_rng(11)
level = np.sqrt(np.mean(audio[np.abs(audio) > 0.01] ** 2))

def save(name, samples):
    (out / name).mkdir(parents=True, exist_ok=True)
    sf.write(out / name / "dialogue.wav", np.clip(samples, -1, 1), rate)
    shutil.copy(source / "dialogue.truth.json", out / name / "dialogue.truth.json")

far = audio.copy()
for index, item in enumerate(truth):
    if item["role"] != "reviewer": continue
    first = int((truth[index - 1]["end"] + item["start"]) / 2 * rate) if index else 0
    last = int((item["end"] + truth[index + 1]["start"]) / 2 * rate) if index + 1 < len(truth) else len(far)
    far[first:last] *= 10 ** (-15 / 20)
save("far", far + rng.normal(0, level * 10 ** (-25 / 20), len(far)).astype(np.float32))

voices = np.zeros(len(audio), dtype=np.float32)
files = sorted(fleurs.glob("*.wav"))
rng.shuffle(files)
for lane in range(3):
    at = int(rng.uniform(0, 3) * rate)
    while at < len(voices):
        clip, clip_rate = sf.read(files.pop(), dtype="float32")
        if clip_rate != rate or clip.ndim != 1: continue
        clip = clip / (np.sqrt(np.mean(clip[np.abs(clip) > 0.005] ** 2)) + 1e-9)
        room = min(len(clip), len(voices) - at)
        voices[at:at + room] += clip[:room]
        at += room + int(rng.uniform(0.3, 2.0) * rate)
voices *= level * 10 ** (-15 / 20) / np.sqrt(np.mean(voices ** 2))
save("babble", audio + voices)
typing = audio.copy()
at = 1.0
while at < len(audio) / rate - 6:
    for moment in np.arange(at, at + rng.uniform(2, 5), 1 / 6) + rng.uniform(-0.04, 0.04, 1):
        click = rng.normal(0, 1, int(0.02 * rate)) * np.exp(-np.arange(int(0.02 * rate)) / (0.004 * rate))
        first = int(moment * rate)
        typing[first:first + len(click)] += (click * level * 3 * rng.uniform(0.5, 1.0)).astype(np.float32)
    at += rng.uniform(5, 10)
save("typing", typing)
print("far, babble, typing")
