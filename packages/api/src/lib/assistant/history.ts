// Conversation history sent to the model is the last N stored rows. That
// window can open on an assistant turn (any time the cut falls mid-exchange),
// and the Messages API requires the first message to be a user turn. Drop
// assistant rows from the front until a user turn leads.
export function dropLeadingAssistant<T extends { role: string }>(rows: T[]): T[] {
  const firstUser = rows.findIndex((r) => r.role !== 'assistant');
  return firstUser === -1 ? [] : rows.slice(firstUser);
}
