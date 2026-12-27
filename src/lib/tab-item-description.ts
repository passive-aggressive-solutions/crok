/**
 * Name and Description on a Lists row (`tab_items`).
 * Description is what an estimate line copies. It stays with Name while it is
 * still blank or still a copy of the previous Name. Text the shop wrote on
 * purpose, different from that Name, stays put.
 */

export function descriptionAfterNameEdit(previousName: string, description: string, nextName: string): string {
  if (description.trim() === "" || description === previousName) return nextName;
  return description;
}

export function withListItemName<T extends { name: string; description: string }>(item: T, nextName: string): T {
  return {
    ...item,
    name: nextName,
    description: descriptionAfterNameEdit(item.name, item.description, nextName),
  };
}

/**
 * The line under Name on the Lists row. Blank when Description is empty or
 * the same words as Name, so a match stays on one line and a difference shows.
 */
export function listItemDescriptionNote(name: string, description: string): string {
  const note = description.trim();
  if (!note || note === name.trim()) return "";
  return note;
}
