// Longest chat message the assistant accepts. The API rejects anything longer
// (routes/assistant.ts) and the chat box stops typing at the same length, so a
// message can't be written and then refused.
export const ASSISTANT_MAX_MESSAGE_CHARS = 4000;
