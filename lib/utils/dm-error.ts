// Turn a Supabase error from the DM write paths into a user-facing message.
//
// Since 20261217140500_friendship_dm_permissions.sql, sending a DM requires a
// live friendship in both directions. When it is missing:
//   - the dm_messages INSERT fails the RLS check (Postgres code 42501), and
//   - get_or_create_dm_thread raises 'not friends' (code P0001).
// Without this mapping the raw Postgres text ("new row violates row-level
// security policy ...") would be shown in the chat. Any other error keeps its
// original message so unexpected failures stay visible.
//
// 42501 can also come from the quote check (the friend turned off
// show_spending_items), so that message stays general.

export const DM_NOT_FRIENDS_MESSAGE = "친구 사이에서만 메시지를 보낼 수 있어요.";
export const DM_INSERT_DENIED_MESSAGE = "지금은 이 친구에게 메시지를 보낼 수 없어요.";

type SupabaseLikeError = { message: string; code?: string | null };

export function dmErrorMessage(error: SupabaseLikeError): string {
  if (error.message === "not friends") return DM_NOT_FRIENDS_MESSAGE;
  if (error.code === "42501") return DM_INSERT_DENIED_MESSAGE;
  return error.message;
}
