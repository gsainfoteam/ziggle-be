# 교내망 임시 공지 열람 — ZGB-80

## 정책과 API

GIST AS18297 교내망에서 인증하면 정확히 14일 동안 공지 목록·상세만 조회할
수 있다. 학교 밖에서도 만료까지 유지한다. 재요청은 기존 만료 시각을 연장하지
않는다. 쿠키 삭제·다른 브라우저 이용 시 인증 가능 기간 안에서는 다시 인증할
수 있다. IP 인증은 출구 네트워크를 확인하며 재학생·개인을 식별하지 않는다.

임시 이용자는 개인 읽음 기록을 생성하지 않으며 북마크·알림·반응·공지 작성과
개인 공지 필터를 사용할 수 없다. 기존 로그인 사용자의 읽음·북마크 및 동의
검사는 보존한다. Authorization 헤더가 있으면 임시 쿠키로 우회하지 않고 기존
JWT 검사를 수행한다.

| API | 용도 |
| --- | --- |
| GET `/auth/campus/status` | 신규 인증 가능 여부·기간·현재 세션 만료 조회 |
| POST `/auth/campus/session` | 교내망 인증·기존 세션 확인 |
| DELETE `/auth/campus/session` | 임시 세션 폐기 |
| PATCH `/auth/campus/policy` | 동의한 관리자만 인증 기간 수정 |

관리자 요청 예시의 날짜는 예시이며 실제 발급일은 미확정이다.

```json
{
  "enabled": true,
  "startsAt": "2027-02-14T00:00:00+09:00",
  "emailIssuedAt": "2027-02-25T00:00:00+09:00"
}
```

신규 인증 기간은 `[startsAt, emailIssuedAt + 7일)`이다. 시간대가 포함된 날짜를
사용한다. 설정은 PostgreSQL 단일 행에 보존하고 최종 수정자·시각을 기록한다.
설정이 없으면 닫힌다. 기간 종료·비활성화 후에도 기존 세션은 만료까지 유지한다.

토큰은 응답 본문에 노출하지 않고 Secure·HttpOnly·SameSite=Strict·Path=/인
호스트 전용 `__Host-campus_session` 쿠키로 전달한다. 클라이언트는 credentials를
포함해야 한다. Redis에는 토큰 SHA-256 해시와 만료 시각만 14일 TTL로 보관한다.
Redis 데이터 손실 시 임시 세션도 종료된다. 가짜 User나 개인 정보를 만들지 않는다.

## 코드 구조

기존 auth 모듈의 Controller → Service → Repository 흐름을 따른다. Repository는
PostgreSQL·Redis와 토큰 해시 저장을, Service는 인증 기간·네트워크·세션 만료
정책을 담당한다. 요청·응답 DTO는 `auth/dto/req`, `auth/dto/res`, 데코레이터는
`auth/decorator`, 상수는 `auth/constants`, 세션 타입은 `auth/types`에 둔다.
프록시와 교내망이 함께 사용하는 IP 유틸은 `shared/utils`에 둔다.

공지 조회는 사용자 UUID를 선택적으로 받는다. 비로그인 조회에서는 읽음 기록을
쓰지 않고 개인 기록 관계를 빈 집합으로 제한하며, 임의의 UUID를 사용하지 않는다.
개인 필터의 로그인 요구는 Service에서 검사하고 Repository도 사용자 없는 개인
필터 조회는 빈 결과로 제한한다. Controller는 요청 전달·응답 처리를 담당한다.

## 배포 설정

1. Prisma 클라이언트 생성 및 마이그레이션을 적용한다.
2. `CAMPUS_NETWORK_CIDRS` 미설정 시 2026-12-30에 검토한 AS18297의 27개 IPv4
   대역을 사용한다. 쉼표로 구분한 IPv4/IPv6 CIDR로 교체할 수 있고 명시적 빈
   문자열은 신규 인증 네트워크를 모두 닫는다. 잘못된 CIDR은 시작 시 오류다.
   KISTI 전체 상위 할당이나 중간에 비어 있는 대역으로 확대하지 않는다.
3. `TRUSTED_PROXY_CIDRS`에는 API가 실제로 관측하는 프록시·노드 IP의 좁은 CIDR만
   설정한다. 기본값은 비어 있어 전달 헤더를 신뢰하지 않는다. hop 개수나 전체
   네트워크 신뢰를 사용하지 않는다. Express는 socket peer부터 X-Forwarded-For를
   오른쪽에서 확인해 첫 비신뢰 주소에서 멈춘다. X-Real-IP 등은 직접 읽지 않는다.
4. 운영 환경의 교외·교내 요청으로 실제 IP를 검증한다. 교외에서 교내 IP를
   X-Forwarded-For에 위조한 요청은 반드시 거절되어야 한다. API에 프록시를
   거치지 않는 별도 접근 경로가 있는지도 확인한다.
5. 실제 시작일·이메일 발급 시각을 관리자 API로 설정한다. 이 변경은 운영 날짜를
   자동 활성화하거나 운영 DB를 변경하지 않는다.
6. 신규 세션 발급은 정규화된 IP당 분당 30회로 제한하며(`429`, `Retry-After`
   헤더), 필요 시 `CAMPUS_SESSION_RATE_LIMIT_PER_IP_PER_MINUTE`로 조정할 수
   있다. 기존 유효 세션 재요청은 횟수를 차감하지 않는다.

## 프록시·기숙사 조사

2026-12-30 조사: 기존 앱에는 trust proxy 설정이 없었다. 배포 workflow가
참조하는 icarus-gitops는 Traefik ingress, HTTPS redirect, control-plane 노드의
hostNetwork 및 비활성화된 Traefik Service를 사용한다. 해당 HelmChartConfig에는
forwardedHeaders trustedIPs/insecure 재정의가 없다. API의 peer가 노드/CNI IP일
수 있으므로 ingress pod CIDR만 가정하면 안 된다. GitOps 선언만으로 실제 실행
상태·상위 NAT·헤더 정제를 입증하지 못하며 실측이 필요하다.

- [Traefik 설정](https://github.com/gsainfoteam/icarus-gitops/blob/main/infoteam/icarus/traefik/helmchartconfig.yaml)
- [Ingress 템플릿](https://github.com/gsainfoteam/icarus-gitops/blob/main/charts/service/templates/ingress.yaml)
- [운영 values](https://github.com/gsainfoteam/icarus-gitops/blob/main/infoteam/service-v2/ziggle/prod/values.yaml)
- [AS18297](https://bgp.he.net/AS18297), [대역 목록](https://www.pdflibr.com/AS18297), [교차 확인](https://www.ipregistry.co/AS18297)
- [GIST 공식 과거 기숙사 유선 IP 안내](https://www.gist.ac.kr/kr/html/sub06/060101.html?GotoPage=114&mode=V&no=195557)
- [2022년 자치회의 기숙사 연구망 설명](https://gistgsa.co.kr/index/2344)

과거 자료는 호실별 유선 IP와 기숙사 연구망 사용을 뒷받침하지만 현재 출구 IP가
AS18297인지 보장하지 않는다. 기숙사 유선·학교 Wi-Fi·개인 공유기별 공인 출구를
확인해야 한다. 교내 대역으로 나가면 인증 가능하며 휴대전화 데이터·상용 회선·
외부 VPN 출구는 거절된다. 교내 VPN 출구는 인증될 수 있다. 이 기능은 기숙사
거주·등록 여부를 확인하거나 기숙사 등록 시스템을 수정하지 않는다.
