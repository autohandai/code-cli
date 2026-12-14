import { describe, expect, it } from 'vitest';
import { cleanSimpleChatReply } from '../../../src/core/agent/simpleChat.js';

describe('standalone reply formatting', () => {
  it.each(['**Recap**\n- Request: greeting.', '**Recap:** No action.', 'Recap: No action.', '## Recap\nNo action.'])(
    'removes a trailing report headed %s', footer => {
      expect(cleanSimpleChatReply('Hey!\n\n' + footer)).toBe('Hey!');
    },
  );

  it.each(['Recap: a story', 'Can you recap that?', 'Hi!\nRecap the story for me.', 'Hello!\n\nEnjoy.'])(
    'preserves reply content in %s', reply => {
      expect(cleanSimpleChatReply(reply)).toBe(reply);
    },
  );
});
