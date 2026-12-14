import type { Session } from 'tuistory';

export async function submitCompletionPrompt(session: Session, prompt: string): Promise<void> {
  await session.waitForText('❯');
  await session.type(prompt);
  await session.press('enter');
}
