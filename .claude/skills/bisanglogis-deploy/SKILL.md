---
name: bisanglogis-deploy
description: 비상로지스 웹앱을 검사하고 커밋해서 배포하는 순서(origin·deploy 두 곳 푸시 → Vercel READY 확인 → 보고). "배포해줘", "올려줘", "푸시해줘", "커밋하고 배포", "라이브에 반영", "다 됐으면 올려줘"처럼 만든 기능·수정을 실제 서비스(www.bisang.co)에 반영하라는 말이 나오면 반드시 사용한다. 기능 구현이 끝난 뒤 마무리 단계에서도 쓴다. Vercel 일반 배포(vercel:deploy)가 아니라 이 프로젝트 전용 순서다.
---

# 비상로지스 배포

사용자는 "끝나면 묻지 말고 바로 커밋·배포"를 상시 허락했다. 아래 검사를 통과하면 확인을 되묻지 말고 끝까지 진행하고, 마지막에 결과만 보고한다. 검사가 하나라도 실패하면 거기서 멈추고 실패 내용을 그대로 보고한다.

## 1. 배포 전에 DB 변경부터
이번 작업에 마이그레이션(`supabase/migrations/*.sql`)이 있으면 코드를 올리기 **전에** 서울 DB(project_id `uucwnhtbvzeoicmuybkc`)에 먼저 적용한다. 새 칸을 쓰는 코드가 먼저 올라가면 화면이 깨진다. 새 표는 권한(grant)을 직접 줘야 한다.

## 2. 검사 (모두 통과해야 함)
```
npx tsc --noEmit
npx vitest run
npm run build
```
- iCloud 충돌 사본(`.next`·`node_modules`의 ` 2` 붙은 파일) 때문에 tsc가 실패하면 그 사본만 지우고 다시 돈다.
- 화면이 바뀐 작업이면 `bisanglogis-dev`로 로컬 서버를 열어 폰 크기(mobile)로 직접 눈으로 확인한다. 끝나면 창 크기를 desktop으로 되돌리고 서버를 끈다.

## 3. 올리면 안 되는 것
- 실제 거래처 정보(상호·사업자번호·배차 내용)가 든 파일: 마감원장 엑셀 등. 엑셀 양식을 코드에 넣어야 하면 내용을 비운 빈 양식만.
- `.env*`, 열쇠·토큰이 든 파일.
- 이번 작업과 무관한 변경(예: `nas-backup/docker-compose.yml`, `_workspace/`, 루트의 엑셀·백업). `git add -A`를 쓰지 말고 바꾼 파일만 이름으로 지정한다.

## 4. 커밋·푸시
- 커밋 메시지는 한국어로 무엇을 왜 바꿨는지 쓰고, 맨 끝에 시스템이 알려 준 Co-Authored-By 줄을 붙인다.
- 리모트는 두 개이고 **둘 다** 푸시한다: `git push origin main` 그리고 `git push deploy main`. (Vercel은 deploy 쪽을 본다.)

## 5. Vercel 확인
`mcp__plugin_vercel_vercel__list_deployments`에 `teamId=team_99M7WTE6tmxShyEWBGdDeRuI`, `projectId=prj_wumnlWtqXAQPdz1U4O7ss83FFyEB`, `limit=1`을 넘겨 방금 푸시한 커밋의 상태를 본다. 빌드는 보통 2~3분이니 `sleep`을 120초 미만으로 나눠 기다리며 `READY`가 될 때까지 본다. `ERROR`면 빌드 로그를 읽고 원인을 보고한다. (팀 접근이 만료되면 `authorize_team_access` 링크를 사용자에게 준다.)

## 6. 보고 (짧게, 한국어)
- 무엇이 바뀌었는지 한두 줄
- 검사 결과(테스트 개수, 빌드)
- 커밋 번호와 Vercel 상태(READY)
- 확인하지 못한 것이 있으면 숨기지 말고 적는다 (예: 폰 실제 화면, 알림 도착)
