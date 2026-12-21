"""실제 사람 목소리 시험 음원: FLEURS 한국어 dev(CC BY 4.0, google/fleurs)의 낭독 문장을 한 녹음으로 잇는다.

쓰기: python make_fleurs.py dev.tsv 풀어_놓은_dev_폴더 나갈_폴더
숫자나 로마자가 든 문장은 적는 방식이 여럿이라 빼고, 문장마다 한 사람의 낭독만 써서 4분 남짓을 채운다.
"""
import csv, json, re, sys
from pathlib import Path
import numpy as np, soundfile as sf

rows, folder, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
out.mkdir(parents=True, exist_ok=True)
seen, parts, truth, at = set(), [], [], 0.5
parts.append(np.zeros(8000, dtype=np.float32))
for row in csv.reader(rows.open(encoding="utf-8"), delimiter="\t", quoting=csv.QUOTE_NONE):
    sentence, name, text = row[0], row[1], row[2]
    if sentence in seen or re.search(r"[0-9A-Za-z]", text) or not (folder / name).exists(): continue
    audio, rate = sf.read(folder / name, dtype="float32")
    if rate != 16000 or audio.ndim != 1: continue
    seen.add(sentence)
    truth.append({"role": "presenter", "text": text, "start": round(at, 2), "end": round(at + len(audio) / rate, 2)})
    parts += [audio, np.zeros(11200, dtype=np.float32)]
    at += len(audio) / rate + 0.7
    if at > 250: break
sf.write(out / "fleurs.wav", np.concatenate(parts), 16000)
(out / "fleurs.truth.json").write_text(json.dumps(truth, ensure_ascii=False, indent=1), encoding="utf-8")
print(f"{len(truth)}개 문장, {at:.1f}초")
