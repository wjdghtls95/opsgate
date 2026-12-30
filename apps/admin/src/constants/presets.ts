export interface ThreadPreset {
  label: string;
  title: string;
  thread: string;
}

export const THREAD_PRESETS: ThreadPreset[] = [
  {
    label: "CS 문의 급증 분석 + 차트",
    title: "주간 도서 대여 CS 문의 분석 및 자동화 검토",
    thread: `cs-lead: 이번 주 문의가 몰렸습니다. 반납연기 45건, 배송문의 28건, 파손문의 12건, 취소요청 19건입니다.
cs-staff: 고객 홍길동(010-1234-5678, test@example.com) 같은 단순 반납 연기 문의가 반복돼요.
ops-lead: 카톡·카페24 Q&A 답변 초안과 ERP 조회 자동화를 붙이면 월 비용과 공수가 얼마나 들까요?`,
  },
  {
    label: "보안·토큰 유출 긴급 이슈",
    title: "웹훅 서버 시크릿 키 노출 의심 보안 점검",
    thread: `dev-a: 로그에 sk-live-1234567890abcdef 토큰이 찍힌 것 같아요. 보안 취약점 점검이 필요합니다.
dev-b: 즉시 키 회전하고 프로덕션 배포 전 Gitleaks + 재현 테스트(TDD)로 막아야 합니다.`,
  },
  {
    label: "신규 ERP 연동 타당성 요청",
    title: "카페24-ERP 1:1 맞교환 알림톡 연동 자동화 가능 여부",
    thread: `pm: 반납 예정일 D-3에 ERP 데이터 기준으로 알림톡을 자동 발송하는 기능 추가 가능할까요?
eng: 공식 API와 요금, 공수, 리스크를 정리해서 Notion과 Jira에 올려 주세요.`,
  },
];
