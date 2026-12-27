/**
 * One in-flight chat per person and thread. A second send does not start
 * another gateway request while the first one still holds the card.
 */
const flights = new Set<string>();

export function chatFlightKey(userId: string, threadId: string): string {
  return `${userId}\n${threadId}`;
}

export function claimChatFlight(key: string): boolean {
  const name = key.trim();
  if (!name || flights.has(name)) return false;
  flights.add(name);
  return true;
}

export function releaseChatFlight(key: string): void {
  flights.delete(key.trim());
}
