import "server-only";

import { recordAuditLog } from "@/lib/audit/log";
import { invoicePartyKey } from "@/lib/invoice-party";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * 청구처 사진 붙여 두기(무료): 글자 복사가 안 되는 사업자등록증 사진을 청구처에 붙여 두고 화면에서 보며 칸을 채운다.
 * 파일은 비공개 저장소(invoice-party-photos, 정책 없음)라 서버 키(admin)로만 읽고 쓴다.
 * 화면에는 1시간짜리 서명 주소로만 보여 준다.
 */
export const INVOICE_PARTY_PHOTO_BUCKET = "invoice-party-photos";

export type PartyPhoto = { path: string; url: string };

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
};

export function isAllowedPhotoType(contentType: string): boolean {
  return contentType in EXT;
}

/** 사진 경로들 → 화면에 보일 서명 주소(1시간). 못 만든 것은 뺀다. */
export async function signPartyPhotos(
  paths: string[] | null | undefined,
): Promise<PartyPhoto[]> {
  if (!paths || paths.length === 0) return [];
  const supabase = createAdminClient();
  const { data, error } = await supabase.storage
    .from(INVOICE_PARTY_PHOTO_BUCKET)
    .createSignedUrls(paths, 60 * 60);
  if (error || !data) {
    console.error("invoice party photo sign failed", error);
    return [];
  }
  return data.flatMap((d) =>
    d.path && d.signedUrl ? [{ path: d.path, url: d.signedUrl }] : [],
  );
}

/**
 * 이름으로 청구처를 찾아(없으면 이름만으로 새로 만들어) 사진을 붙인다.
 * 같은 이름 규칙(띄어쓰기·(주) 무시)은 앱·봇의 사업자 정보 저장과 같다.
 */
export async function attachPartyPhoto(
  name: string,
  bytes: ArrayBuffer,
  contentType: string,
): Promise<{
  error: string | null;
  partyId?: string;
  partyName?: string;
  created?: boolean;
  count?: number;
}> {
  const trimmed = name.trim();
  if (!invoicePartyKey(trimmed)) return { error: "청구처 이름이 비었어요" };
  if (!isAllowedPhotoType(contentType))
    return { error: "사진(jpg·png·heic)만 붙일 수 있어요" };
  const supabase = createAdminClient();

  const { data: existing, error: findError } = await supabase
    .from("invoice_parties")
    .select("*")
    .eq("name_key", invoicePartyKey(trimmed))
    .is("deleted_at", null)
    .maybeSingle();
  if (findError) return { error: `청구처를 못 찾았어요: ${findError.message}` };

  let party = existing;
  if (!party) {
    const { data: created, error } = await supabase
      .from("invoice_parties")
      .insert({ name: trimmed.slice(0, 100) })
      .select("*")
      .single();
    if (error || !created)
      return { error: `청구처를 만들지 못했어요: ${error?.message}` };
    await recordAuditLog(supabase, {
      tableName: "invoice_parties",
      recordId: created.id,
      action: "CREATE",
      afterData: created,
    });
    party = created;
  }

  const path = `${party.id}/${Date.now()}.${EXT[contentType]}`;
  const { error: uploadError } = await supabase.storage
    .from(INVOICE_PARTY_PHOTO_BUCKET)
    .upload(path, bytes, { contentType, upsert: false });
  if (uploadError)
    return { error: `사진을 올리지 못했어요: ${uploadError.message}` };

  const photoPaths = [...(party.photo_paths ?? []), path];
  const { data: after, error: updateError } = await supabase
    .from("invoice_parties")
    .update({ photo_paths: photoPaths })
    .eq("id", party.id)
    .select("*")
    .single();
  if (updateError) {
    await supabase.storage.from(INVOICE_PARTY_PHOTO_BUCKET).remove([path]);
    return { error: `사진을 붙이지 못했어요: ${updateError.message}` };
  }
  await recordAuditLog(supabase, {
    tableName: "invoice_parties",
    recordId: party.id,
    action: "UPDATE",
    beforeData: party,
    afterData: after,
  });
  return {
    error: null,
    partyId: party.id,
    partyName: party.name,
    created: !existing,
    count: photoPaths.length,
  };
}

/** 붙인 사진 하나 떼기(저장소 파일도 지움) */
export async function removePartyPhoto(
  partyId: string,
  path: string,
): Promise<{ error: string | null }> {
  const supabase = createAdminClient();
  const { data: party, error } = await supabase
    .from("invoice_parties")
    .select("*")
    .eq("id", partyId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) return { error: `청구처를 못 읽었어요: ${error.message}` };
  if (!party || !(party.photo_paths ?? []).includes(path))
    return { error: "사진을 못 찾았어요" };

  const { data: after, error: updateError } = await supabase
    .from("invoice_parties")
    .update({ photo_paths: party.photo_paths.filter((p) => p !== path) })
    .eq("id", partyId)
    .select("*")
    .single();
  if (updateError)
    return { error: `사진을 떼지 못했어요: ${updateError.message}` };
  await supabase.storage.from(INVOICE_PARTY_PHOTO_BUCKET).remove([path]);
  await recordAuditLog(supabase, {
    tableName: "invoice_parties",
    recordId: partyId,
    action: "UPDATE",
    beforeData: party,
    afterData: after,
  });
  return { error: null };
}
