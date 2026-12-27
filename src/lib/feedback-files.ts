/**
 * Scan feedback files, then the core stores them. The scan runs before any
 * insert. File bytes are not written to the log.
 */
import { requireCleanUpload } from "./file-scan.ts";
import {
  FEEDBACK_FILE_ADD,
  planFeedbackFiles,
  storeFeedbackFiles,
  type FeedbackRoom,
  type FeedbackUpload,
  type PreparedFeedbackFile,
} from "./feedback-files-core.ts";
import { FeedbackError, getItem, type FeedbackItem, type FeedbackViewer, type Query } from "./feedback-core.ts";

/** Check the room, scan each file, and return the files ready to store. */
export async function acceptFeedbackFiles(room: FeedbackRoom, incoming: FeedbackUpload[]): Promise<PreparedFeedbackFile[]> {
  const prepared = planFeedbackFiles(room, incoming);
  for (const file of prepared) {
    await requireCleanUpload(file.bytes, file.filename);
  }
  return prepared;
}

/** Scan, then store on this shop's note. A failed scan stores nothing. */
export async function saveFeedbackFiles(
  q: Query,
  viewer: FeedbackViewer,
  itemId: string,
  incoming: FeedbackUpload[],
): Promise<FeedbackItem> {
  if (!incoming.length) return getItem(q, viewer, itemId);
  const item = await getItem(q, viewer, itemId);
  if (!item.canEdit) throw new FeedbackError(FEEDBACK_FILE_ADD);
  const room = {
    count: item.files.length,
    bytes: item.files.reduce((sum, file) => sum + file.sizeBytes, 0),
  };
  const prepared = await acceptFeedbackFiles(room, incoming);
  return storeFeedbackFiles(q, viewer, itemId, prepared);
}
