/**
 * Intended atomic check-out for a later change. Run one UPDATE.
 * Do not read the row and then write the lock.
 *
 * UPDATE drawings
 *    SET checked_out_by = $2,
 *        checked_out_at = now(),
 *        checkout_expires_at = $3
 *  WHERE id = $1
 *    AND (checked_out_by IS NULL OR checkout_expires_at < now())
 * RETURNING id
 */
export const DRAWING_CHECKOUT_WHERE =
  "id = $1 AND (checked_out_by IS NULL OR checkout_expires_at < now())";
