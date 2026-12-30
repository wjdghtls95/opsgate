# 오픈소스 공개 전 체크리스트

커밋·푸시 전 반드시 아래를 확인합니다.

1. `pnpm check:oss` 실행 — 시크릿, API 토큰, 개인정보, 로컬 절대경로(`/Users/...`), `.env`·`.sqlite`·`.pem` 파일 차단 여부 확인
2. 새로 추가한 예시 데이터·테스트에 실제 회사명, 실제 고객 연락처, 실제 사내 도메인이 들어 있지 않은지 확인
3. `pricing_rules` 등 기준표에 비공개 내부 계약 단가가 아니라 공개 가능한 일반 범위만 적혀 있는지 확인
4. `pnpm lint && pnpm typecheck && pnpm test && pnpm build` 통과 확인
5. `pnpm metrics:check`로 수정 전후 테스트 속도·번들 크기 악화 여부 확인
