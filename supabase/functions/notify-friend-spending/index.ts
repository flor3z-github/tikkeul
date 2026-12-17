// supabase/functions/notify-friend-spending/index.ts
//
// Triggered by a Database Webhook on INSERT into public.transactions. For
// every friend (= friendships.viewer_id where owner_id = sender) who has
// opted in via user_settings.friend_spending_notifications, we send a Web
// Push notification containing only the sender's display_name. The payload
// intentionally excludes amount/category to honor DESIGN.md §19 (friend
// privacy: spending details should not leak through a side channel).
//
// Deploy:
//   supabase functions deploy notify-friend-spending --no-verify-jwt
//
// Required secrets:
//   supabase secrets set \
//     PUSH_WEBHOOK_SECRET=... \
//     VAPID_PUBLIC_KEY=... \
//     VAPID_PRIVATE_KEY=... \
//     VAPID_SUBJECT=mailto:lie9730@gmail.com
//
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically by
// the Edge Runtime — no need to set them.

// @ts-expect-error - Deno-style JSR import resolved at deploy time.
import { createClient } from "jsr:@supabase/supabase-js@2";
// @ts-expect-error - npm specifier resolved by Deno at deploy time.
import webpush from "npm:web-push@^3.6";

declare const Deno: { env: { get(name: string): string | undefined }; serve: (handler: (req: Request) => Response | Promise<Response>) => void };

type TransactionRow = {
  id: string;
  user_id: string;
  amount: number;
  category_id: string | null;
  spent_at: string;
  memo: string | null;
  visibility: "all" | "groups" | "private" | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
};

type WebhookPayload = {
  type: "INSERT" | "UPDATE" | "DELETE";
  table: string;
  schema: string;
  record: TransactionRow;
  old_record: TransactionRow | null;
};

const VAPID_PUBLIC_KEY = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const VAPID_PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "";

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY && VAPID_SUBJECT) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
}

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

// Caller authentication. The Database Webhook must send this value in the
// `x-webhook-secret` header. Without it anyone who knows the function URL
// could POST a forged payload and push notifications to arbitrary users.
const WEBHOOK_SECRET = Deno.env.get("PUSH_WEBHOOK_SECRET") ?? "";
// Only rows inserted within this window can trigger a push, so an old row id
// cannot be replayed to re-send a notification later.
const MAX_EVENT_AGE_MS = 10 * 60 * 1000;

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const len = Math.max(ab.length, bb.length);
  for (let i = 0; i < len; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

function ok(body = "ok"): Response {
  return new Response(body, { status: 200 });
}

Deno.serve(async (req: Request) => {
  if (!WEBHOOK_SECRET) {
    console.error("PUSH_WEBHOOK_SECRET is not configured");
    return new Response("server misconfigured", { status: 500 });
  }
  if (req.method !== "POST") {
    return new Response("method not allowed", { status: 405 });
  }
  if (!timingSafeEqual(req.headers.get("x-webhook-secret") ?? "", WEBHOOK_SECRET)) {
    console.warn(JSON.stringify({ skip: "unauthorized" }));
    return new Response("unauthorized", { status: 401 });
  }

  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !VAPID_SUBJECT) {
    console.error("VAPID env vars are not configured");
    return ok("vapid not configured");
  }
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    console.error("Supabase service env vars are missing");
    return ok("supabase env missing");
  }

  let payload: WebhookPayload;
  try {
    payload = (await req.json()) as WebhookPayload;
  } catch {
    return ok("invalid json");
  }

  if (payload.type !== "INSERT") return ok("skip non-insert");
  if (payload.table !== "transactions") return ok("skip non-transactions");
  const payloadTxId = payload.record?.id;
  if (!payloadTxId) return ok("skip no id");

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });

  // Never trust the payload body: re-read the row from the database and use
  // only the stored values (sender, visibility, deleted_at, spent_at).
  const { data: tx, error: txError } = await supabase
    .from("transactions")
    .select("id, user_id, visibility, deleted_at, spent_at, created_at")
    .eq("id", payloadTxId)
    .maybeSingle<Pick<TransactionRow, "id" | "user_id" | "visibility" | "deleted_at" | "spent_at" | "created_at">>();
  if (txError) {
    console.error("transactions query failed", txError);
    return ok("tx error");
  }
  if (!tx) {
    console.log(JSON.stringify({ tx: payloadTxId, skip: "tx_not_found" }));
    return ok("skip tx not found");
  }
  const createdMs = Date.parse(tx.created_at);
  if (!Number.isFinite(createdMs) || Date.now() - createdMs > MAX_EVENT_AGE_MS) {
    console.log(JSON.stringify({ tx: tx.id, skip: "stale_event" }));
    return ok("skip stale event");
  }

  // Guard: only live rows. A soft-delete must never trigger a notification.
  // Private transactions are hidden from friends end-to-end — also skip.
  if (tx.deleted_at) return ok("skip soft-deleted");
  const visibility = tx.visibility ?? "all";
  const txId = tx.id;
  if (visibility === "private") {
    console.log(JSON.stringify({ tx: txId, sender: tx.user_id ?? null, skip: "private" }));
    return ok("skip private");
  }

  const senderId = tx.user_id;
  if (!senderId) {
    console.log(JSON.stringify({ tx: txId, skip: "no_user_id" }));
    return ok("skip no user_id");
  }

  // Friendships row direction: owner_id = data owner (sender),
  // viewer_id = who can see the data (recipients of the notification).
  const { data: viewers, error: viewersError } = await supabase
    .from("friendships")
    .select("viewer_id")
    .eq("owner_id", senderId);
  if (viewersError) {
    console.error("friendships query failed", viewersError);
    return ok("friendships error");
  }
  let viewerIds = (viewers ?? []).map((row) => row.viewer_id as string);
  if (viewerIds.length === 0) {
    console.log(JSON.stringify({ tx: txId, sender: senderId, skip: "no_viewers" }));
    return ok("no viewers");
  }

  // visibility='groups' narrows the viewer set to friends who belong to a
  // group the tx is linked to. RLS already hides the row from non-members
  // for the in-app dashboard; we mirror that here so the push channel can't
  // leak the existence of a group-only spend to friends outside the group.
  if (visibility === "groups") {
    const { data: tvg, error: tvgError } = await supabase
      .from("transaction_visibility_groups")
      .select("group_id")
      .eq("transaction_id", txId);
    if (tvgError) {
      console.error("tvg query failed", tvgError);
      return ok("tvg error");
    }
    const groupIds = (tvg ?? []).map((row) => row.group_id as string);
    if (groupIds.length === 0) {
      console.log(JSON.stringify({ tx: txId, sender: senderId, visibility, skip: "groups_tx_no_links" }));
      return ok("groups tx with no links");
    }

    const { data: members, error: membersError } = await supabase
      .from("friend_group_members")
      .select("member_user_id")
      .in("group_id", groupIds)
      .in("member_user_id", viewerIds);
    if (membersError) {
      console.error("friend_group_members query failed", membersError);
      return ok("members error");
    }
    const allowed = new Set(
      (members ?? []).map((row) => row.member_user_id as string),
    );
    viewerIds = viewerIds.filter((id) => allowed.has(id));
    if (viewerIds.length === 0) {
      console.log(JSON.stringify({ tx: txId, sender: senderId, visibility, skip: "no_group_members_among_viewers", groupIds }));
      return ok("no group members among viewers");
    }
  }

  const { data: optedIn, error: settingsError } = await supabase
    .from("user_settings")
    .select("user_id")
    .in("user_id", viewerIds)
    .eq("friend_spending_notifications", true);
  if (settingsError) {
    console.error("user_settings query failed", settingsError);
    return ok("settings error");
  }
  const recipientIds = (optedIn ?? []).map((row) => row.user_id as string);
  if (recipientIds.length === 0) {
    console.log(JSON.stringify({ tx: txId, sender: senderId, visibility, skip: "no_opt_in", viewers: viewerIds }));
    return ok("no opt-in");
  }

  const { data: subscriptions, error: subsError } = await supabase
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth, user_id")
    .in("user_id", recipientIds);
  if (subsError) {
    console.error("push_subscriptions query failed", subsError);
    return ok("subs error");
  }
  if (!subscriptions || subscriptions.length === 0) {
    console.log(JSON.stringify({ tx: txId, sender: senderId, visibility, skip: "no_subscriptions", recipients: recipientIds }));
    return ok("no subscriptions");
  }

  const { data: senderProfile } = await supabase
    .from("profiles")
    .select("display_name")
    .eq("id", senderId)
    .maybeSingle();
  const nickname = (senderProfile?.display_name ?? "").trim() || "친구";

  // Slice the YYYY-MM-DD and YYYY-MM out of spent_at so a tap on the
  // notification lands the recipient on the exact day cell + scrolls to the
  // transaction row. Safe against time zones because spent_at is a plain
  // date-ish value the client wrote (no offset gymnastics on this side).
  const spentAt = tx.spent_at ?? "";
  const dayIso = spentAt.slice(0, 10);
  const ymIso = spentAt.slice(0, 7);
  const focusParams = new URLSearchParams({ viewing: senderId });
  if (/^\d{4}-\d{2}$/.test(ymIso)) focusParams.set("ym", ymIso);
  if (/^\d{4}-\d{2}-\d{2}$/.test(dayIso)) focusParams.set("day", dayIso);
  focusParams.set("focus", txId);

  // iOS Safari Web Push always appends a "from <manifest.name>" line, so
  // keeping title="티끌" produced visible duplication. Put the sender's
  // nickname in the title slot to use that prominent first line meaningfully.
  const body = JSON.stringify({
    title: nickname,
    body: "소비를 추가했어요",
    url: `/dashboard?${focusParams.toString()}`,
    tag: `friend-spend-${senderId}`,
  });

  type SendOutcome = { userId: string; subId: string; ok: boolean; statusCode?: number; pruned?: boolean };
  const results = await Promise.allSettled(
    subscriptions.map(async (sub): Promise<SendOutcome> => {
      const subId = sub.id as string;
      const userId = sub.user_id as string;
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint as string,
            keys: { p256dh: sub.p256dh as string, auth: sub.auth as string },
          },
          body,
          { TTL: 60 * 60 * 12 },
        );
        return { userId, subId, ok: true };
      } catch (err) {
        const statusCode = (err as { statusCode?: number }).statusCode;
        // 404 = endpoint never existed, 410 = unsubscribed at the push service.
        // Either way the row is dead — clean it up so the next round is smaller.
        if (statusCode === 404 || statusCode === 410) {
          await supabase
            .from("push_subscriptions")
            .delete()
            .eq("id", subId);
          return { userId, subId, ok: false, statusCode, pruned: true };
        }
        console.error("web-push send failed", { statusCode, err });
        return { userId, subId, ok: false, statusCode };
      }
    }),
  );

  const outcomes: SendOutcome[] = results.map((r) =>
    r.status === "fulfilled"
      ? r.value
      : { userId: "?", subId: "?", ok: false, statusCode: undefined },
  );
  const sent = outcomes.filter((o) => o.ok).length;
  const pruned = outcomes.filter((o) => o.pruned).length;
  console.log(
    JSON.stringify({
      tx: txId,
      sender: senderId,
      visibility,
      sent,
      total: subscriptions.length,
      pruned,
      recipients: recipientIds,
      outcomes,
    }),
  );
  return ok(`sent=${sent} total=${subscriptions.length}`);
});
