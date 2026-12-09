-- 청구처 사업자 정보 사진 붙여 두기(무료)
-- 글자 복사가 안 되는 사업자등록증 사진을 텔레그램 봇에 보내면, 고른 청구처에 사진을 붙여 두고
-- 계산서 화면에서 사진을 보며 칸을 채운다.
-- 사진 파일은 비공개 저장소 invoice-party-photos에 두고(정책 없음 = 서버 키로만 읽고 쓰기),
-- 화면에는 서버가 만든 1시간짜리 서명 주소로만 보여 준다.

alter table public.invoice_parties
  add column if not exists photo_paths text[] not null default '{}';

comment on column public.invoice_parties.photo_paths is
  '사업자등록증 등 사진의 저장소 경로(버킷 invoice-party-photos, "<청구처 id>/<시각>.jpg"). 붙인 순서대로.';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'invoice-party-photos',
  'invoice-party-photos',
  false,
  20971520,
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']
)
on conflict (id) do nothing;
