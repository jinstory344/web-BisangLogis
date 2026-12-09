import "server-only";

import { revalidatePath } from "next/cache";

import { getTodayInSeoul } from "@/lib/date";
import { invoicePartyKey } from "@/lib/invoice-party";
import {
  attachPartyPhoto,
  isAllowedPhotoType,
} from "@/lib/invoice-party-photos";
import { createAdminClient } from "@/lib/supabase/admin";
import { callTelegram } from "@/lib/telegram/bot";
import {
  NONE,
  shiftDay,
  type CallbackResult,
} from "@/lib/telegram/dispatch-draft";

/**
 * 사업자등록증 사진 붙여 두기(무료): 글자 복사가 안 되는 사진을 봇에 보내면
 * → 어느 청구처 사진인지 버튼(사진 설명에 적은 이름 + 사업자 정보가 빈 최근 청구처)
 * → 고르면 그 청구처(없으면 이름만으로 새로)에 사진을 붙여 둔다. 계산서 화면에서 사진을 보며 칸을 채운다.
 * 고르는 중인 내용은 telegram_dispatch_drafts(kind: "bizphoto"), 버튼은 "bp:초안:번호" / "bp:초안:x".
 */

type PhotoDraft = {
  kind: "bizphoto";
  fileId: string;
  contentType: string;
  names: string[];
};

const APP_URL = "https://www.bisang.co";
const MAX_NAMES = 6;

export type IncomingPhoto = {
  fileId: string;
  contentType: string;
  caption: string | null;
};

/** 사진(또는 사진 파일)을 받으면: 어느 청구처 사진인지 고르는 버튼 */
export async function startBizPhoto(chatId: number, photo: IncomingPhoto) {
  if (!isAllowedPhotoType(photo.contentType)) {
    await callTelegram("sendMessage", {
      chat_id: chatId,
      text: "📷 사진(jpg·png·heic)만 붙여 둘 수 있어요.",
    });
    return;
  }
  const supabase = createAdminClient();
  const names: string[] = [];
  const seen = new Set<string>();
  const push = (name: string | null | undefined) => {
    const trimmed = name?.trim();
    if (!trimmed) return;
    const key = invoicePartyKey(trimmed);
    if (!key || seen.has(key) || names.length >= MAX_NAMES) return;
    seen.add(key);
    names.push(trimmed.slice(0, 100));
  };

  // 1) 사진 설명(캡션)의 첫 줄 = 청구처 이름
  push(photo.caption?.split("\n")[0]);

  // 2) 최근 60일, 거래처 아닌 세금계산서 매출의 청구처 중 사업자번호가 아직 없는 곳
  const since = shiftDay(getTodayInSeoul(), -60);
  const [{ data: sales }, { data: parties }] = await Promise.all([
    supabase
      .from("sales")
      .select("billing_entity_name")
      .is("deleted_at", null)
      .is("client_id", null)
      .eq("payment_method", "TAX_INVOICE")
      .gte("sale_date", since)
      .not("billing_entity_name", "is", null)
      .order("sale_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(60),
    supabase
      .from("invoice_parties")
      .select("name_key, biz_no")
      .is("deleted_at", null),
  ]);
  const complete = new Set(
    (parties ?? []).filter((p) => p.biz_no).map((p) => p.name_key),
  );
  for (const s of sales ?? []) {
    const name = s.billing_entity_name ?? "";
    if (!complete.has(invoicePartyKey(name))) push(name);
  }

  if (names.length === 0) {
    await callTelegram("sendMessage", {
      chat_id: chatId,
      text: "📷 어느 청구처 사진인지 모르겠어요.\n사진 설명(캡션)에 청구처 이름을 적어 다시 보내 주세요.",
    });
    return;
  }

  const draft: PhotoDraft = {
    kind: "bizphoto",
    fileId: photo.fileId,
    contentType: photo.contentType,
    names,
  };
  const { data: row, error } = await supabase
    .from("telegram_dispatch_drafts")
    .insert({
      chat_id: chatId,
      data: draft as unknown as Record<string, unknown>,
    })
    .select("id")
    .single();
  if (error || !row)
    throw new Error(`사진을 잠깐 두지 못했습니다: ${error?.message}`);

  await callTelegram("sendMessage", {
    chat_id: chatId,
    text: [
      "📷 어느 청구처의 사업자 정보 사진인가요?",
      "고르면 그 청구처에 사진을 붙여 둬요. 계산서 화면에서 사진을 보며 칸을 채우세요.",
      "· 목록에 없으면 사진 설명(캡션)에 이름을 적어 다시 보내 주세요.",
    ].join("\n"),
    reply_markup: {
      inline_keyboard: [
        ...names.map((name, i) => [
          { text: name, callback_data: `bp:${row.id}:${i}` },
        ]),
        [{ text: "취소", callback_data: `bp:${row.id}:x` }],
      ],
    },
  });
}

type Query = {
  id: string;
  data?: string;
  message?: { chat: { id: number }; message_id: number };
};

export async function handleBizPhotoCallback(
  chatId: number,
  query: Query,
): Promise<CallbackResult> {
  const match = (query.data ?? "").match(/^bp:(\d+):(\d+|x)$/);
  if (!match || !query.message) return NONE;
  const id = Number(match[1]);
  const arg = match[2];
  const messageId = query.message.message_id;
  const supabase = createAdminClient();

  // 두 번 눌러도 한 번만: 초안을 지우면서 가져온다
  const { data: claimed } = await supabase
    .from("telegram_dispatch_drafts")
    .delete()
    .eq("id", id)
    .eq("chat_id", chatId)
    .select("data");
  const d = claimed?.[0]?.data as unknown as PhotoDraft | undefined;
  const edit = (text: string) => ({
    method: "editMessageText",
    chat_id: chatId,
    message_id: messageId,
    text,
  });
  if (!d || d.kind !== "bizphoto") {
    return {
      reply: {
        method: "editMessageReplyMarkup",
        chat_id: chatId,
        message_id: messageId,
        reply_markup: { inline_keyboard: [] },
      },
    };
  }
  if (arg === "x")
    return { reply: edit("📷 취소했어요. 사진을 붙이지 않았어요.") };
  const name = d.names[Number(arg)];
  if (!name)
    return {
      reply: edit("📷 고른 청구처를 못 찾았어요. 사진을 다시 보내 주세요."),
    };

  return {
    reply: edit(`📷 '${name}'에 사진 붙이는 중…`),
    later: async () => {
      const result = await downloadAndAttach(d, name);
      await callTelegram(
        "editMessageText",
        edit(
          result.error
            ? `⚠️ ${result.error}`
            : [
                `📷 '${result.partyName}'에 사진을 붙여 뒀어요${result.created ? " (새 청구처)" : ""} · 사진 ${result.count}장`,
                "계산서 화면의 [사업자 정보 고치기]에서 사진을 보며 칸을 채우세요.",
                `${APP_URL}/settings/invoice-parties/${result.partyId}`,
              ].join("\n"),
        ),
      );
    },
  };
}

async function downloadAndAttach(d: PhotoDraft, name: string) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return { error: "TELEGRAM_BOT_TOKEN이 없어요" };
  const res = await callTelegram("getFile", { file_id: d.fileId });
  const body = (await res.json().catch(() => null)) as {
    ok?: boolean;
    result?: { file_path?: string };
  } | null;
  const filePath = body?.result?.file_path;
  if (!res.ok || !filePath)
    return { error: "텔레그램에서 사진을 못 받았어요. 다시 보내 주세요." };
  const file = await fetch(
    `https://api.telegram.org/file/bot${token}/${filePath}`,
  );
  if (!file.ok)
    return { error: "텔레그램에서 사진을 못 받았어요. 다시 보내 주세요." };
  const result = await attachPartyPhoto(
    name,
    await file.arrayBuffer(),
    d.contentType,
  );
  if (!result.error) {
    revalidatePath("/tax-invoices", "layout");
    revalidatePath("/settings/invoice-parties", "layout");
  }
  return result;
}
