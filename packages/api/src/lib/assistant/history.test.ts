import { describe, expect, it } from 'vitest';
import { dropLeadingAssistant } from './history.js';

const row = (role: string, n: number) => ({ role, content: `${role} ${n}` });

describe('dropLeadingAssistant', () => {
  // A conversation alternates user / assistant and ends on the user's new
  // message, so its length is odd. The route keeps the last 20 rows: from the
  // 11th user message on, that even-sized window starts on an assistant turn,
  // which the Messages API rejects (the first message must be a user turn).
  it('a 20-row window cut from a longer conversation starts with a user turn', () => {
    const conversation = Array.from({ length: 21 }, (_, i) => row(i % 2 === 0 ? 'user' : 'assistant', i));
    const window = conversation.slice(-20);
    expect(window[0].role).toBe('assistant'); // the bug's trigger
    const history = dropLeadingAssistant(window);
    expect(history[0]).toEqual(row('user', 2));
    expect(history).toHaveLength(19);
    expect(history.at(-1)).toEqual(row('user', 20));
  });

  it('leaves a window that already starts with a user turn untouched', () => {
    const rows = [row('user', 0), row('assistant', 1), row('user', 2)];
    expect(dropLeadingAssistant(rows)).toEqual(rows);
  });

  it('drops every leading assistant row, not just one', () => {
    expect(dropLeadingAssistant([row('assistant', 0), row('assistant', 1), row('user', 2)])).toEqual([row('user', 2)]);
  });

  it('only assistant rows leaves nothing, and empty stays empty', () => {
    expect(dropLeadingAssistant([row('assistant', 0)])).toEqual([]);
    expect(dropLeadingAssistant([])).toEqual([]);
  });
});
