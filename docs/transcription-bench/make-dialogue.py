"""script.txt(화자|문장)를 Supertonic 3 한국어 음성으로 읽어 16 kHz 모노 WAV 하나로 잇는다.

사용: python3 make-dialogue.py <출력.wav>      (pip install supertonic, ffmpeg 필요)
평가자(A)는 여성 음성 F1, 평가받는 사람(B)은 남성 음성 M1이고 발언 사이에 0.7초 쉰다.
"""
import pathlib
import subprocess
import sys
import tempfile

here = pathlib.Path(__file__).resolve().parent
out = sys.argv[1]
voices = {"A": "F1", "B": "M1"}
with tempfile.TemporaryDirectory() as tmp:
    tmp = pathlib.Path(tmp)
    gap = tmp / "gap.wav"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono",
                    "-t", "0.7", str(gap)], check=True)
    parts = []
    for number, row in enumerate(filter(None, (here / "script.txt").read_text("utf-8").splitlines())):
        who, line = row.split("|", 1)
        raw, clip = tmp / f"raw{number}.wav", tmp / f"line{number}.wav"
        subprocess.run(["supertonic", "tts", line, "-o", str(raw), "--model", "supertonic-3", "--lang", "ko",
                        "--voice", voices[who]], check=True, stdout=subprocess.DEVNULL)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(raw), "-ar", "16000", "-ac", "1", str(clip)],
                       check=True)
        parts += [clip, gap]
    (tmp / "list.txt").write_text("".join(f"file '{part}'\n" for part in parts))
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(tmp / "list.txt"),
                    "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", out], check=True)
