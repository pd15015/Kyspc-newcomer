# KYSPC 새가족 (Kyspc-newcomer)

코이노스영생장로교회(KYSPC)의 **새가족 앨범** 웹앱입니다.
매주 새가족 환영카드 사진을 올리면 **AI 자동 읽기(OCR)** 로 신상정보를 읽어 정리해 주고,
환영 기념사진과 함께 **주별(週別) 환영 카드**로 예쁘게 보여 줍니다.

- 성도용 페이지: <https://pd15015.github.io/Kyspc-newcomer/>
- 백엔드(Apps Script 웹앱): `https://script.google.com/macros/s/AKfycbwQt8Aj4wbS18EqlupP1m0YfCIfbDrhstJzpUDd689Yy5MBUSuBQkn27aKy0L13mCzqGA/exec`
- 구글 시트(`pd@kychurch.com`): `KYSPC 새가족` — <https://docs.google.com/spreadsheets/d/10iEyOKzzwcs3kmN-kZxXIZCGrZR7KKW8AEM7WhM-wdQ/edit>
- 사진 폴더(`pd@kychurch.com` 드라이브): `KYSPC_새가족사진` — <https://drive.google.com/drive/folders/1vI2UPTnTnEcOtT9GluHvOCZuPaqmZWaa>
- 관리자 PIN: 시트 `Config` 탭의 `admin_pin` (배포본 시트에 설정되어 있음)

## 화면 구성

- **상단 히어로**: KYSPC 흰색 로고, `NEW FAMILY · 새가족` 배지, `Config.title`, `Config.subtitle`.
- **주 선택 바** (스크롤해도 상단 고정): `‹ 이전 주` · 현재 주(`2026년 11월 8일 주일`) · `다음 주 ›`,
  `전체 보기` 칩, 이름 검색 상자. 처음 열면 새가족이 있는 **가장 최근 주**가 자동 선택됩니다.
- **환영 카드**: 큰 3:2 사진(탭하면 확대 모달) + `등록`(골드)/`방문`(슬레이트 블루) 배지 + 방문일(`2026.11.08`)
  + 한글/영문 이름 + 2열 상세(전 소속교회 · 인도자 · 세례여부 · 성별 · 가족 이름).
- **관리자 모드**에서는 카드 아래에 관리자 전용 칸(생년월일 · 핸드폰(`tel:`) · 이메일 · 주소 · 가족사항 · 메모 ·
  참고사항 · `원본 환영카드 보기`)이 추가됩니다.
- 아래 작은 `관리자` 버튼 → PIN 입력 → 관리자 시트(3탭).

## 관리자 시트 (PIN)

1. **새가족 등록 / OCR**
   - `1. 환영카드 사진` 업로드 → **`✨ AI 자동 읽기 (OCR)`** → 방문일자·등록/방문·이름·생년월일·성별·세례여부·
     전 소속교회·이메일·주소·전화·가족·인도자·메모·참고사항이 자동으로 채워집니다. (직접 입력도 가능)
   - `2. 환영 기념사진` 업로드(미리보기).
   - `저장하기` → 사진은 드라이브 `KYSPC_새가족사진` 으로, 정보는 시트 `Newcomers` 행으로 저장되고 화면이 바로 갱신됩니다.
   - 사진은 올리기 전에 브라우저에서 가로/세로 최대 1600px · JPEG 0.85 품질로 줄입니다.
2. **명단 관리** — 기존 새가족 `수정` / `숨기기`(공개 화면에서 감춤) / `다시 공개` / `삭제`(소프트 삭제: `visible=FALSE`).
3. **설정** — 앱 제목·부제, `공개 화면에서 연락처·생년월일·카드 원본 숨기기`(기본 ON), OpenAI API 키 입력.

## 개인정보 보호

- `hide_private_public=TRUE`(기본)일 때 `api=list`(비관리자) 응답에는 `dob` · `email` · `address` ·
  `phone_home` · `phone_mobile` · `memo` · `note` · `card_url` 이 **아예 포함되지 않습니다**.
  공개 응답은 `id, visit_date, week_label, status, name_ko, name_en, gender, baptized, prev_church, referrer,
  photo_url, family_names_only` 뿐입니다.
- 관리자 설정에서 이 보호를 끄면(`hide_private_public=FALSE`) 공개 `list` 응답에 연락처·생년월일·카드 원본이
  포함되고, 성도 화면 카드에도 「연락처 정보」 칸이 함께 보입니다. 기본값은 켜짐(보호)입니다.
- 관리자 PIN을 함께 보낸 `list`/`admin_list` 만 전체 필드를 돌려줍니다.
- OpenAI API 키는 Apps Script `PropertiesService.getScriptProperties()` 의 `OPENAI_API_KEY` 에만 저장하며
  시트·프론트엔드·응답 어디에도 남지 않습니다. (공개 저장소 `Code.gs` 의 기본 PIN 은 자리표시자입니다)
- 구글 시트와 드라이브 폴더는 공개되지 않습니다. 사진 파일은 링크가 있는 사람만 볼 수 있고, 카드 원본(`card_url`)은
  비관리자 응답에 내려가지 않습니다.

## API (`Code.gs`, GET · POST 모두 지원, GET 에 `callback=함수명` 이면 JSONP)

| 요청 | 설명 |
| --- | --- |
| `?api=list[&pin=<PIN>]` | 공개 목록 `{ ok, config, newcomers, weeks, serverTime }` (관리자 PIN 이면 전체 필드) |
| `?api=admin_list&pin=<PIN>` | 전체 필드 + 숨김 포함 + `meta`(openaiConfigured, folderUrl, sheetUrl) |
| `?api=save` (POST JSON, pin) | 새가족 추가/수정 + 사진 업로드(`photo_b64`, `card_b64` data URL) |
| `?api=delete` (POST JSON, pin) | `visible=FALSE` (소프트 삭제) |
| `?api=set_visible` (POST JSON, pin) | `visible` TRUE/FALSE |
| `?api=ocr` (POST JSON, pin, `card_b64`) | OpenAI Vision `gpt-4o-mini` 로 환영카드 읽기 → `{ ok, fields }` · 키 미설정 시 `{ ok:false, code:"no_openai_key" }` |
| `?api=set_openai_key` (POST JSON, pin, `key`) | OpenAI 키를 Script Properties 에 저장(다시 돌려주지 않음) |
| `?api=set_config` (POST JSON, pin) | `title`, `subtitle`, `hide_private_public` |

POST 는 `Content-Type: text/plain` 으로 JSON 본문을 보내는 방식을 씁니다(CORS 프리플라이트 회피).

## 시트 탭

| 시트 탭 | 내용 |
| --- | --- |
| `Newcomers` | `id`, `visit_date`, `week_label`, `status`, `name_ko`, `name_en`, `dob`, `gender`, `baptized`, `prev_church`, `email`, `address`, `phone_home`, `phone_mobile`, `family_info`(JSON), `referrer`, `memo`, `note`, `photo_url`, `card_url`, `created_at`, `updated_at`, `visible` |
| `Config` | `key`, `value` — `title`, `subtitle`, `admin_pin`, `hide_private_public`, `openai_configured` |
| — | Apps Script `PropertiesService`: `OPENAI_API_KEY`, `PHOTO_FOLDER_ID` |

## 파일

- `index.html` — 성도용·관리자 페이지 (단일 파일, 빌드 없음)
- `Code.gs` — Apps Script 백엔드 (시트·드라이브·OpenAI OCR)
- `manifest.webmanifest`, `assets/icons/*` — 앱 아이콘·매니페스트, `assets/kyspc-logo.png` — 흰색 교회 로고, `make_icons.py` — 아이콘 생성 스크립트
- `test_local.py` — 로컬 서버로 모바일(390×844)·데스크톱(1280) 화면과 실제 `/exec` 연동을 검증하는 Playwright 스크립트

## 운영 메모

- 모바일 로딩은 `fetch` GET(20초 타임아웃) → JSONP 폴백 → 1회 자동 재시도 순서입니다.
- 사진은 `https://lh3.googleusercontent.com/d/<FILE_ID>=w1600` 주소로 보여 주고, 실패하면
  `https://drive.google.com/thumbnail?id=<FILE_ID>&sz=1600` 으로 자동 대체합니다.
- Apps Script 를 고친 뒤에는 기존 배포를 **배포 관리 → 수정 → 새 버전**으로 올리면 `/exec` 주소가 그대로 유지됩니다.
- GitHub Pages 는 `cache-control: max-age=600` 이라 바로 반영이 안 되면 `?v=N` 을 붙여 확인합니다.
