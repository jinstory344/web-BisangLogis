-- 텔레그램 봇 "버튼 배차"의 진행 중 상태.
--
-- 기사 문자를 봇에 붙여넣으면 거래처 → 경로(또는 병원 골라 담기) → 날짜를 버튼으로 고르는데,
-- 텔레그램 버튼에는 64바이트밖에 못 담아서 고르는 중인 내용을 여기 둔다.
-- 서버(service_role)만 쓴다. 업무 기록이 아니라 임시 상태라 소프트 삭제·감사 로그 대상이 아니며
-- 봇이 새 초안을 만들 때 이틀 지난 것을 지운다.

begin;

create table public.telegram_dispatch_drafts (
  id bigint generated always as identity primary key,
  chat_id bigint not null,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index telegram_dispatch_drafts_chat_idx
  on public.telegram_dispatch_drafts (chat_id, updated_at desc);

alter table public.telegram_dispatch_drafts enable row level security;
-- 정책 없음: 앱 사용자(authenticated)는 못 보고, 봇 서버(service_role)만 쓴다.

grant select, insert, update, delete on public.telegram_dispatch_drafts to service_role;
-- 이 프로젝트는 기본 권한으로 anon·authenticated에도 표 권한이 붙는다. 봇 전용이라 걷어 낸다.
revoke all on public.telegram_dispatch_drafts from anon, authenticated;

commit;
