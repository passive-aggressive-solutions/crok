/** First 8 bytes of a sealed drop. New files get CROKDRP1; files sealed before the rename (BOSSDRP1) are accepted forever. */
export const DROP_MAGIC = "CROKDRP1";
export const LEGACY_DROP_MAGIC = "BOSSDRP1";

export function isSealedMagic(magic: string): boolean {
  return magic === DROP_MAGIC || magic === LEGACY_DROP_MAGIC;
}
