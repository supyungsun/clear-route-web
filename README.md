# 안 막히는 길 (Vercel 배포용 PWA)

실제 **카카오맵 JS SDK** 위에서 확대·축소하며 여러 우회 후보 경로의 실시간 소통 상태(원활/서행/지체/정체)를 비교하고,
선택한 우회 경유지를 그대로 **네이버지도 / 티맵 / 카카오맵**으로 바로 열어 길안내를 시작할 수 있는 모바일 웹앱입니다.

## 배포 방법 (무료, 약 3분)

### 1. 카카오 개발자 콘솔 설정 (`https://developers.kakao.com`)
기존 `개인용` 앱 안에서 아래 3가지만 확인합니다.
1. **[앱] → [플랫폼 키] → [JavaScript 키]** 값 복사 (지도 표시용 공개 키)
2. **[앱] → [플랫폼 키] → [JavaScript 키] → JavaScript SDK 도메인**에 Vercel 주소(`https://내주소.vercel.app`) 추가
3. **[제품 설정] → [카카오맵] (또는 로컬)** → **활성화 ON**

### 2. Vercel에 올리기 (`https://vercel.com`)
1. GitHub 저장소나 Vercel CLI(`npx vercel`)로 이 폴더 배포
2. Vercel 프로젝트 **Settings → Environment Variables**에 아래 2개 추가:
   - `KAKAO_REST_API_KEY`: 기존 **REST API 키** (서버에서만 사용, 외부 노출 안 됨)
   - `KAKAO_JS_KEY`: 방금 복사한 **JavaScript 키**
3. **Redeploy** 한 번 누르면 완료!

### 3. 아이폰에서 앱처럼 쓰기
1. Safari로 `https://내주소.vercel.app` 접속
2. 하단 공유 버튼 → **홈 화면에 추가**
3. 위치 권한 한 번 허용하면 Safari가 기억합니다.

## 지원 내비 앱 연동
- **네이버지도** (`nmap://route/car?...`): 출발지·목적지·우회 경유지 자동 전달
- **티맵** (`tmap://route?...`): 목적지·우회 경유지 자동 전달
- **카카오맵** (`https://map.kakao.com/link/to/...`): 목적지 웹 링크
