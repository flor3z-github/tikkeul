-- Friend/DM permission fixes (feature review 2026-12-17, items 1 and 2).
--
-- 1. friendships UPDATE could rewrite the row itself.
--    The UPDATE policy from 0032 only checks `auth.uid() = owner_id`, and the
--    authenticated role had table-wide UPDATE. So an owner could PATCH
--    `viewer_id` (or id / created_at) to any user id. A rewritten row makes a
--    stranger count as a "friend" in every friendship check (DM thread
--    creation, visibility policies, push fan-out).
--    Fix: UPDATE is now granted only on the six visibility flags, which are
--    the only columns the app edits (updateFriendVisibilityAction). Any other
--    column in an UPDATE is rejected with "permission denied". When a new
--    show_* flag is added, add it to the GRANT below in the same migration.
--
-- 2. DMs kept working after unfriending.
--    dm_messages INSERT only checked thread membership, and threads are kept
--    after a friendship ends (0037 design 5a). So after unfriending, either
--    side could keep sending messages, and each insert fires the
--    notify-dm-message webhook (push). The receiver had no way to stop it.
--    Fix: sending now requires a live friendship in BOTH directions. The
--    redeem RPC always creates both rows, and unfriending deletes both, so
--    any missing row (either side removed it) means "not friends". Threads
--    and past messages stay readable, as before.
--    dm_threads INSERT and get_or_create_dm_thread get the same both-ways
--    rule so the three checks agree.

-- ---------------------------------------------------------------------------
-- 1. friendships: column-level UPDATE
-- ---------------------------------------------------------------------------
revoke update on table public.friendships from authenticated, anon;
grant update (
  show_spending_total,
  show_spending_items,
  show_fixed_total,
  show_fixed_items,
  show_savings_total,
  show_savings_items
) on table public.friendships to authenticated;

-- ---------------------------------------------------------------------------
-- 2a. dm_messages INSERT: thread member AND mutual friendship.
--     Everything except the friendship block is copied from 0054.
--     The inline friendships reads run under the caller's RLS; the caller is
--     one side of the pair, so friendships_select_either lets them see both
--     rows.
-- ---------------------------------------------------------------------------
drop policy if exists "dm_messages_insert" on public.dm_messages;
create policy "dm_messages_insert"
  on public.dm_messages for insert
  with check (
    sender_id = auth.uid()
    and exists (
      select 1 from public.dm_threads t
      where t.id = thread_id
        and (auth.uid() = t.user_a_id or auth.uid() = t.user_b_id)
        and exists (
          select 1 from public.friendships f
          where f.owner_id = t.user_a_id and f.viewer_id = t.user_b_id
        )
        and exists (
          select 1 from public.friendships f
          where f.owner_id = t.user_b_id and f.viewer_id = t.user_a_id
        )
    )
    and (
      quoted_transaction_id is null
      or exists (
        select 1 from public.transactions tx
        where tx.id = quoted_transaction_id
          and tx.deleted_at is null
          and (
            tx.user_id = auth.uid()
            or exists (
              select 1 from public.friendships f
              where f.owner_id = tx.user_id
                and f.viewer_id = auth.uid()
                and f.show_spending_items = true
            )
          )
      )
    )
    and (
      reply_to_id is null
      or public.dm_reply_target_in_thread(reply_to_id, thread_id)
    )
  );

-- ---------------------------------------------------------------------------
-- 2b. dm_threads INSERT: same both-ways rule (was a -> b only).
-- ---------------------------------------------------------------------------
drop policy if exists "dm_threads_insert" on public.dm_threads;
create policy "dm_threads_insert"
  on public.dm_threads for insert
  with check (
    (auth.uid() = user_a_id or auth.uid() = user_b_id)
    and exists (
      select 1 from public.friendships f
      where f.owner_id = user_a_id and f.viewer_id = user_b_id
    )
    and exists (
      select 1 from public.friendships f
      where f.owner_id = user_b_id and f.viewer_id = user_a_id
    )
  );

-- ---------------------------------------------------------------------------
-- 2c. get_or_create_dm_thread: both-ways rule (was either direction).
--     Body otherwise identical to 0037. CREATE OR REPLACE keeps the grants.
-- ---------------------------------------------------------------------------
create or replace function public.get_or_create_dm_thread(target uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller uuid := auth.uid();
  v_a uuid;
  v_b uuid;
  v_id uuid;
begin
  if v_caller is null then
    raise exception 'unauthenticated';
  end if;
  if target is null or target = v_caller then
    raise exception 'invalid target';
  end if;

  if not (
    exists (
      select 1 from public.friendships
      where owner_id = v_caller and viewer_id = target
    )
    and exists (
      select 1 from public.friendships
      where owner_id = target and viewer_id = v_caller
    )
  ) then
    raise exception 'not friends';
  end if;

  if v_caller < target then
    v_a := v_caller;
    v_b := target;
  else
    v_a := target;
    v_b := v_caller;
  end if;

  insert into public.dm_threads (user_a_id, user_b_id)
    values (v_a, v_b)
    on conflict (user_a_id, user_b_id) do nothing
    returning id into v_id;

  if v_id is null then
    select id into v_id
      from public.dm_threads
      where user_a_id = v_a and user_b_id = v_b;
  end if;

  return v_id;
end;
$$;
