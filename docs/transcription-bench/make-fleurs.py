"""FLEURS 한국어 개발 세트(사람이 읽은 음성, CC BY 4.0)에서 문장을 골라 WAV 하나와 정답 대본을 만든다.

사용: python3 make-fleurs.py <dev.tar.gz> <dev.tsv> <출력.wav> <출력 대본.txt>
  두 입력은 https://huggingface.co/datasets/google/fleurs 의 data/ko_kr 아래에 있다.
dev.tsv 순서대로 문장 번호마다 첫 녹음 하나씩, 합쳐서 4분이 넘을 때까지 고른다. 문장 사이에 0.7초 쉰다.
"""
import pathlib
import subprocess
import sys
import tarfile
import tempfile

archive, table, out, script = sys.argv[1:5]
chosen, seen, total = [], set(), 0
for row in pathlib.Path(table).read_text("utf-8").splitlines():
    number, name, text, _, _, samples, _ = row.split("\t")
    if number in seen or total >= 240 * 16000:
        continue
    seen.add(number)
    chosen.append((name, text))
    total += int(samples)

with tempfile.TemporaryDirectory() as tmp, tarfile.open(archive) as tar:
    tmp = pathlib.Path(tmp)
    members = {pathlib.PurePosixPath(member.name).name: member for member in tar if member.isfile()}
    gap = tmp / "gap.wav"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono",
                    "-t", "0.7", str(gap)], check=True)
    parts = []
    for index, (name, _) in enumerate(chosen):
        raw, clip = tmp / f"raw{index}.wav", tmp / f"clip{index}.wav"
        raw.write_bytes(tar.extractfile(members[name]).read())
        subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(raw), "-ar", "16000", "-ac", "1", str(clip)],
                       check=True)
        parts += [clip, gap]
    (tmp / "list.txt").write_text("".join(f"file '{part}'\n" for part in parts))
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(tmp / "list.txt"),
                    "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", out], check=True)
pathlib.Path(script).write_text("".join(f"F|{text}\n" for _, text in chosen), "utf-8")
