"""두 사람 시험 음원: Zeroth-Korean test(CC BY 4.0)의 낭독 문장을 두 화자가 번갈아 말한 것처럼 잇는다.

쓰기: python make_pairs.py test.parquet 나갈_폴더 [화자A 화자B ...]
화자를 주지 않으면 열 사람으로 만들 수 있는 45쌍을 모두 만든다. 같은 화자를 두 번 주면 한 사람짜리 음원이 된다.
한 차례는 문장 1~3개이고, 넷에 하나는 문장 앞머리 0.6~1.5초만 잘라 맞장구처럼 짧게 넣는다.
"""
import io, itertools, json, random, sys
from pathlib import Path
import numpy as np, pyarrow.parquet as pq, soundfile as sf

table, out = pq.read_table(sys.argv[1]).to_pylist(), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
by = {}
for row in table: by.setdefault(row["speaker_id"], []).append(row)
ids = sorted(by)
asked = [int(x) for x in sys.argv[3:]]
pairs = list(zip(asked[::2], asked[1::2])) if asked else list(itertools.combinations(ids, 2))

def clip(row):
    audio, rate = sf.read(io.BytesIO(row["audio"]["bytes"]), dtype="float32")
    assert rate == 16000 and audio.ndim == 1
    return audio

for a, b in pairs:
    rng = random.Random(f"{a}-{b}")
    left = {a: rng.sample(by[a], len(by[a])), b: rng.sample(by[b], len(by[b]))} if a != b else None
    if a == b:
        rows = rng.sample(by[a], len(by[a]))
        left = {"x": rows[::2], "y": rows[1::2]}
    parts, truth, at, turn = [np.zeros(8000, dtype=np.float32)], [], 0.5, 0
    order = list(left)
    while at < 180 and all(left.values()):
        who = order[turn % 2]
        brief = rng.random() < 0.25
        for _ in range(1 if brief else rng.randint(1, 3)):
            if not left[who]: break
            row = left[who].pop()
            audio = clip(row)
            if brief: audio = audio[: int(rng.uniform(0.6, 1.5) * 16000)]
            # 짧게 자른 것은 문장의 앞머리만 들리므로 글을 적지 않는다.
            truth.append({"speaker": turn % 2, "start": round(at, 2), "end": round(at + len(audio) / 16000, 2), "brief": brief,
                          "text": "" if brief else row["text"]})
            gap = int(rng.uniform(0.3, 0.6) * 16000)
            parts += [audio, np.zeros(gap, dtype=np.float32)]
            at += (len(audio) + gap) / 16000
        turn += 1
    name = f"{a}-{b}"
    sf.write(out / f"{name}.wav", np.concatenate(parts), 16000)
    (out / f"{name}.truth.json").write_text(json.dumps(truth, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{name}: {len(truth)}개 구간, {at:.0f}초")
