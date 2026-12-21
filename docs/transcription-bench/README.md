# 전사 모델 측정

`peer-review/index.html`의 전사 경로(작업자 스크립트, `cutRecording`, `transcribeInPieces`, `cleanRepeats`)를 파일에서 그대로 꺼내 헤드리스 Chromium에서 돌리고, 정답 대본과 비교합니다. 2026-12-21에 Whisper base와 small을 비교하려고 만들었습니다.

## 돌리는 법

```bash
# 음원 만들기 (ffmpeg 필요)
pip install supertonic
python3 make-dialogue.py dialogue.wav                       # script.txt를 읽은 합성 대화
python3 make-fleurs.py dev.tar.gz dev.tsv fleurs.wav fleurs.txt   # 사람이 읽은 문장 19개

# 측정 (Playwright와 Chromium 필요)
node bench.mjs --page ../../peer-review/index.html --audio dialogue.wav --ref script.txt --label small
```

- `--cores 6`을 주면 `navigator.hardwareConcurrency`를 6으로 바꿔 작업자 4개 조건을 만듭니다. 주지 않으면 기기의 코어 수를 따릅니다.
- `--runtime <@huggingface/transformers 폴더>`를 주면 jsDelivr 요청을 로컬 파일로 대신 응답합니다. jsDelivr가 막힌 곳에서 씁니다.
- 다른 모델과 비교하려면 `git show main:peer-review/index.html > base.html`처럼 꺼낸 파일을 `--page`에 줍니다.
- FLEURS 입력은 <https://huggingface.co/datasets/google/fleurs>의 `data/ko_kr/audio/dev.tar.gz`와 `data/ko_kr/dev.tsv`입니다(CC BY 4.0). 음원은 저장소에 넣지 않았습니다.

## 음원

| 이름 | 내용 | 길이 | 정답 글자 수 |
|---|---|---|---|
| 합성 대화 | `script.txt`. 동료평가 대화 26개 발언, Python·JSON·Git·Docker·API·pytest 같은 영어 용어 포함. Supertonic 3 한국어 음성 두 개(F1, M1) | 3분 35초 | 1,021 |
| 사람 음성 | FLEURS 한국어 개발 세트에서 `dev.tsv` 순서대로 고른 낭독 문장 19개. 화자가 여럿이고 녹음 상태가 고르지 않음 | 4분 19초 | 892 |

글자 오류율은 공백과 문장부호를 빼고 영문을 소문자로 바꾼 뒤 글자 단위 편집 거리로 구했습니다. 정답 대본은 `Python`처럼 영어로 적혀 있어서 모델이 `파이썬`으로 적으면 오류로 셉니다.

## 결과 (2026-12-21)

4코어·메모리 15 GB 클라우드 컨테이너, 헤드리스 Chromium, transformers.js 3.8.1, q8, WASM 스레드 1개. 조건마다 한 번씩 쟀습니다. 오류율은 반복 제거 전 / 후입니다.

창 30초·겹침 5초 (지금 설정)

| 음원 | 작업자 | base 오류율 | small 오류율 | base 전사 시간 | small 전사 시간 | base 메모리 | small 메모리 |
|---|---|---|---|---|---|---|---|
| 합성 대화 | 2 | 9.5% / 9.5% | 13.9% / 13.9% | 47초 | 121초 | 1.7 GB | 2.9 GB |
| 합성 대화 | 4 | 9.3% / 9.3% | 7.4% / 7.4% | 34초 | 85초 | 3.4 GB | 5.8 GB |
| 사람 음성 | 2 | 29.0% / 29.0% | 21.2% / 21.2% | 44초 | 120초 | 1.6 GB | 2.9 GB |
| 사람 음성 | 4 | 18.8% / 18.8% | 12.9% / 12.9% | 30초 | 66초 | 3.5 GB | 5.6 GB |

창 25초·겹침 4초 (이전 설정)

| 음원 | 작업자 | base 오류율 | small 오류율 | base 전사 시간 | small 전사 시간 |
|---|---|---|---|---|---|
| 합성 대화 | 2 | 11.1% / 11.1% | 16.4% / 16.4% | 52초 | 137초 |
| 합성 대화 | 4 | 5.9% / 5.9% | 10.3% / 10.3% | 37초 | 98초 |
| 사람 음성 | 2 | 79.0% / 32.8% | 24.7% / 24.7% | 61초 | 151초 |
| 사람 음성 | 4 | 22.4% / 22.4% | 31.1% / 31.1% | 36초 | 76초 |

- 내려받는 모델 파일: base 79.7 MB, small 251.8 MB (브라우저 캐시에 저장된 크기).
- 모델을 받아 첫 작업자가 준비될 때까지: base 4~11초, small 9초 안팎. 이 컨테이너의 회선 기준이라 다른 곳에서는 다릅니다.
- 메모리는 Chromium 프로세스 전체의 PSS 합계를 0.5초마다 잰 최댓값입니다. 시작 전에는 약 170 MB였습니다.
- `cleanRepeats`가 표시한 반복 구간은 16번 중 한 번(base, 사람 음성, 작업자 2개, 이전 설정)에 1개였습니다. `그는`이 200번쯤 이어진 구간입니다. small에서는 한 번도 없었습니다.
- 잘못 받아쓴 글자(치환)만 세면 small이 적습니다. 지금 설정에서 합성 대화는 base 39~57자, small 26~43자, 사람 음성은 base 105~109자, small 65~67자입니다.
- 전체 오류율이 조건마다 크게 흔들리는 것은 창을 이어 붙이는 자리에서 문장이 두 번 적히거나 빠지기 때문입니다. 두 모델 모두 그렇고, 두 번 적힌 문장은 `cleanRepeats`가 지우지 않습니다(세 번 이상만 지움). small의 합성 대화·작업자 2개 결과에서는 10자 넘게 통째로 덧붙은 곳이 5곳이었습니다.

## 재지 않은 것

- 실제 마이크로 녹음한 두 사람의 대화. 두 음원 모두 낭독이나 합성이라 말 겹침, 잡음, 머뭇거림이 없습니다.
- 다른 기기(교육장 아이맥, 메모리 8 GB 노트북 등)에서의 시간과 메모리, 메모리가 모자랄 때의 동작.
- 60분 길이 녹음.
- 조건마다 한 번씩만 쟀으므로 반복 측정의 편차는 모릅니다.
