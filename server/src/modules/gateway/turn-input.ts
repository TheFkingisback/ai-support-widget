import { z } from 'zod';
import { AppError } from '../../shared/errors.js';

export function turnInput(body: unknown, header: string | string[] | undefined, required = false) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const id = 'clientTurnId' in body ? body.clientTurnId : undefined;
  if (header !== undefined) {
    if (!z.string().uuid().safeParse(header).success || (id !== undefined && id !== header))
      throw new AppError(400, 'TURN_ID_CONFLICT', 'Supply one matching UUID for this turn');
    return { ...body, clientTurnId: header };
  }
  if (!id && required)
    throw new AppError(428, 'TURN_ID_REQUIRED', 'Supply clientTurnId or Idempotency-Key and retain it when retrying');
  return body;
}
