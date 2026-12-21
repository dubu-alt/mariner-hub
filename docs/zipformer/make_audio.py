"""시험 음원을 만든다: dialogue.json의 발언을 두 목소리로 합성해 한 녹음으로 잇는다.

쓰기: python make_audio.py dialogue.json 나갈_폴더 [terms.json]
나갈 폴더에 dialogue.wav(16 kHz 모노)와 dialogue.truth.json(발언별 시작·끝 시간)이 생긴다.
terms.json을 주면 영어 용어를 한글 표기로 바꿔 읽혀서, 한국어 화자의 외래어 발음에 가까운 음원이 된다.
환경 변수 GAPS="0.1,0.4"로 발언 사이 쉼의 범위(초)를 바꾼다. 기본은 0.5~1.2초다.
`pip install supertonic soundfile numpy`가 필요하고, 처음 실행할 때 합성 모델을 내려받는다.
"""
import json, os, subprocess, sys
from pathlib import Path
import numpy as np, soundfile as sf
from supertonic import TTS

script, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
tts = TTS(model="supertonic-2")
voices = {"reviewer": tts.get_voice_style("M1"), "presenter": tts.get_voice_style("F1")}
terms = json.loads(Path(sys.argv[3]).read_text(encoding="utf-8")) if len(sys.argv) > 3 else {}
gaps = [float(value) for value in os.environ.get("GAPS", "0.5,1.2").split(",")]
rng = np.random.default_rng(7)
rate = None
parts, truth, at = [], [], 0.0

def quiet(seconds):
    global at
    parts.append(np.zeros(int(seconds * rate), dtype=np.float32))
    at += len(parts[-1]) / rate

for index, (role, text) in enumerate(json.loads(script.read_text(encoding="utf-8"))):
    said = text
    for term, hangul in terms.items(): said = said.replace(term, hangul)
    wav, _ = tts.synthesize(said, voices[role], lang="ko")
    wav = np.asarray(wav, dtype=np.float32).reshape(-1)
    rate = rate or tts.sample_rate
    if not parts: quiet(0.8)
    truth.append({"role": role, "text": text, "start": round(at, 2), "end": round(at + len(wav) / rate, 2)})
    parts.append(wav)
    at += len(wav) / rate
    # 터미널을 보는 동안의 긴 침묵 한 번, 나머지는 말 사이의 짧은 쉼.
    quiet(12.0 if "잠시만요" in text else float(rng.uniform(*gaps)))

audio = np.concatenate(parts)
# 교육장 녹음처럼 낮은 바닥 소음을 깐다(말소리보다 약 30 dB 아래).
level = np.sqrt(np.mean(audio[np.abs(audio) > 0.01] ** 2))
audio = audio + rng.normal(0, level * 10 ** (-30 / 20), len(audio)).astype(np.float32)
sf.write(out / "full.wav", audio, rate)
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(out / "full.wav"), "-ac", "1", "-ar", "16000",
                str(out / "dialogue.wav")], check=True)
(out / "full.wav").unlink()
(out / "dialogue.truth.json").write_text(json.dumps(truth, ensure_ascii=False, indent=1), encoding="utf-8")
print(f"{len(truth)}개 발언, {at:.1f}초")
