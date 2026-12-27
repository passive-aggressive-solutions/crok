/** Instances opened during this test process. Closed once, after the file. */
export const open = new Set();

export async function closeAll() {
  const dbs = [...open];
  open.clear();
  for (const db of dbs) {
    try {
      await db.close();
    } catch {
      // Already closed by the test, or the instance failed to boot.
    }
  }
}
