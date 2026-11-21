# work-auto

무신사 체험단 신청 도우미. 내 PC의 Chrome에서, 내 계정 하나로, 조건에 맞는 체험단만 골라 신청한다.

> **현재 상태**: 실제 무신사 화면에서는 아직 한 번도 돌려 보지 못했다. 개발 환경에서 musinsa.com 접속이 차단돼, 화면을 흉내 낸 모의 페이지(`test/mock`)로만 검증했다. 첫 실행 때 버튼을 못 찾으면 [안 될 때](#안-될-때)를 따른다.

## 준비물

1. [Node.js LTS](https://nodejs.org) (18 이상)
2. [git](https://git-scm.com/downloads)
3. Chrome 브라우저

## 설치

```bash
git clone https://github.com/byunggju-ctrl/work-auto.git
cd work-auto
git checkout claude/musinsa-automation-2e1iby
npm install
```

## 사용법

### 1. 최초 1회: 로그인하고 체험단 화면 알려주기

```bash
npm run setup
```

Chrome 창이 뜨면 직접 무신사에 로그인하고, 체험단 목록으로 가서 원하는 필터(남성 등)를 고른 뒤 터미널에서 Enter를 누른다. 로그인 세션은 이 폴더의 `.profile/`에만 저장되고, 비밀번호는 스크립트가 다루지 않는다.

### 2. 신청 대상 확인

```bash
npm run list
```

아무것도 신청하지 않고 목록과 판정만 보여 준다. `●`가 신청 대상이다.

### 3. 신청

```bash
npm run apply:dry    # 누를 버튼만 확인하고 실제로는 누르지 않음
npm run apply        # 신청. 자동으로 못 끝낸 건은 멈추고 물어봄
npm run apply:auto   # 묻지 않고 진행. 못 끝낸 건은 실패로 남기고 다음 실행 때 재시도
```

처음에는 `apply:dry` → `apply` 순서로 지켜보면서 쓰기를 권한다. 신청한 체험단은 `data/applied.json`에 기록돼 다시 신청하지 않는다.

## 설정 (`config.json`)

| 항목 | 뜻 | 예 |
|---|---|---|
| `include` | 브랜드·제목에 이 중 하나라도 있어야 신청. 비우면 전부 대상 | `["팬츠", "니트", "집업"]` |
| `exclude` | 이 중 하나라도 있으면 제외 | `["목걸이", "링", "크림"]` |
| `maxApplyPerRun` | 한 번 실행에 신청할 최대 개수 | `10` |
| `preferredOptions` | 사이즈·옵션 우선순위 | `["L", "100", "FREE"]` |
| `pickFirstOption` | 선호 옵션이 없을 때 첫 옵션을 고를지. `false`면 멈추고 물어봄 | `false` |
| `autoAgree` | "동의"가 들어간 필수 체크박스 자동 체크. 선택·마케팅·전체 동의는 건드리지 않음 | `true` |
| `browserChannel` | `"chrome"`은 설치된 Chrome, `""`은 Playwright 내장 Chromium | `"chrome"` |

## 동작 방식

- 목록에서 "N명 신청" 문구가 있는 카드를 체험단으로 인식한다. 끝까지 스크롤해 전부 읽는다.
- 상세 화면에서 "신청"이 들어간 버튼을 누르고, 팝업이 뜨면 옵션 선택 → 필수 동의 → 제출 순으로 진행한다.
- "신청이 완료" 같은 문구나 알림이 뜨면 성공으로 기록한다.
- 구매·결제·장바구니·취소·삭제가 들어간 버튼은 누르지 않는다.
- 동작 사이에 1.5~4초씩 쉰다.

## 안 될 때

- **`npm run setup`에서 체험단 카드를 못 찾는다**: 체험단 목록이 보이는 탭에서 Enter를 눌렀는지 확인한다.
- **신청을 자동으로 못 끝낸다**: `npm run apply`는 멈추고 기다린다. 브라우저에서 직접 신청을 마치고 Enter를 누르면, 그동안 누른 버튼의 종류와 글자(최대 30자)가 `debug/flow.jsonl`에 남는다. 입력한 값은 기록하지 않는다. 이 파일 내용을 개인정보가 없는지 확인한 뒤 Claude에게 보여 주면 스크립트를 실제 화면에 맞게 고칠 수 있다.
- **필터가 풀린 목록이 열린다**: 필터가 주소에 담기지 않는 경우다. `include`/`exclude` 키워드로 거른다.
- **로그인이 풀렸다**: `npm run setup`을 다시 실행한다.

## 매일 자동 실행 (선택)

충분히 지켜본 뒤에만 설정한다. PC가 켜져 있어야 한다.

- Windows: 작업 스케줄러에서 프로그램 `cmd`, 인수 `/c cd /d C:\경로\work-auto && npm run apply:auto`
- Mac: `crontab -e`에 `0 21 * * * cd ~/work-auto && npm run apply:auto`

## 주의

- 자동화 프로그램 사용은 무신사 이용약관 위반으로 계정 제한이나 당첨 취소 사유가 될 수 있다. 약관을 직접 확인하고 본인 책임으로 쓴다.
- 체험단에 당첨되면 기한 안에 후기를 써야 한다. 쓸 수 있는 만큼만 신청하도록 `include`와 `maxApplyPerRun`을 좁게 잡는다.
- 계정 하나에서 체험단당 한 번만 신청한다. 다계정 신청이나 봇 차단 우회 기능은 없고 추가하지 않는다. 사이트가 보안 확인(캡차 등)을 띄우면 직접 풀어야 한다.
- `.profile/`에는 로그인 세션이 들어 있다. 다른 사람에게 주거나 커밋하지 않는다(`.gitignore`에 등록돼 있음).

## 테스트

```bash
npm test
```

모의 페이지를 상대로 목록 인식, 키워드 제외, 옵션 선택, 동의 체크, 중복 신청 방지, 구매 버튼 미클릭을 검증한다. 내장 Chromium이 필요하다(`npx playwright install chromium`).
