/**
 * WebRTC signals for 1:1 calls.
 *
 * The ring banner and the chat page both poll. Deleting a row on first read
 * let one of them eat the offer or ICE, and the call died with no error.
 * The desk that answers claims the row (`taken_at`, once, in the same
 * statement as the read). The row stays readable for the hold window so the
 * other poller still sees it, then it is deleted.
 */
export const SIGNAL_HOLD_SECONDS = 60;

export type SignalQuery = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export type HeldSignal = {
  id: number;
  conversationId: number;
  fromUser: string;
  payload: string;
};

const hold = SIGNAL_HOLD_SECONDS;

export async function pullHeldSignals(q: SignalQuery, userId: string, after = 0): Promise<HeldSignal[]> {
  // Drop only what is already past the hold. A fresh offer is not in this set,
  // so this delete cannot race the other poller out of the call.
  await q(
    `delete from chat_signals
     where created_at < now() - ($1::int * interval '1 second')`,
    [hold],
  );
  const rows = await q<{
    id: number;
    conversation_id: number;
    from_user: string;
    payload: string;
  }>(
    `with visible as (
       select id, conversation_id, from_user, payload
       from chat_signals
       where to_user = $1
         and id > $2
         and created_at >= now() - ($3::int * interval '1 second')
       order by id
       limit 80
     ),
     claim as (
       update chat_signals s
       set taken_at = now()
       from visible v
       where s.id = v.id
         and s.to_user = $1
         and s.taken_at is null
       returning s.id
     )
     select v.id, v.conversation_id, v.from_user, v.payload
     from visible v
     left join claim c on c.id = v.id
     order by v.id`,
    [userId, after, hold],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    conversationId: Number(r.conversation_id),
    fromUser: r.from_user,
    payload: r.payload,
  }));
}
