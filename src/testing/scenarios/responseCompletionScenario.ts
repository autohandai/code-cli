import type { Session } from 'tuistory';

export async function greetAgent(session: Session, greeting = 'Hello'): Promise<void> {
  await session.waitForText('❯');
  await session.type(greeting);
  await session.press('enter');
}
