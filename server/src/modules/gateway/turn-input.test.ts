import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { turnInput } from './turn-input.js';

it('accepts the same UUID in the body or the header and preserves legacy requests in the original deployment', () => {
  const id = randomUUID();
  const body = { message: 'Hello', locale: 'en-US' };
  expect(turnInput(body, undefined)).toEqual(body);
  expect(turnInput(body, id, true)).toEqual(turnInput({ ...body, clientTurnId: id }, undefined, true));
  expect(() => turnInput(body, undefined, true)).toThrow(expect.objectContaining({ statusCode: 428 }));
  expect(() => turnInput({ ...body, clientTurnId: id }, randomUUID(), true)).toThrow(expect.objectContaining({ statusCode: 400 }));
});
