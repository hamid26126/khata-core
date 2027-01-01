import { RepositoryError, type RepositoryErrorCode } from '@khata/db';
import { LedgerError, type LedgerErrorCode } from '@khata/ledger';
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
} from 'fastify-type-provider-zod';
import { z } from 'zod';

/** The body of every error response. Clients branch on `code`; `message` is for people. */
export const errorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z
      .array(z.object({ location: z.string(), path: z.string(), message: z.string() }))
      .optional(),
  }),
});

export type ErrorResponse = z.infer<typeof errorResponseSchema>;

/** An error raised by the API itself, carrying the response it should produce. */
export class AppError extends Error {
  override readonly name = 'AppError';

  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

// `Record` over the code unions: adding a domain code without a status fails the type check.
const LEDGER_STATUS: Record<LedgerErrorCode, number> = {
  INVALID_AMOUNT: 422,
  AMOUNT_OUT_OF_RANGE: 422,
  INVALID_CURRENCY: 422,
  CURRENCY_MISMATCH: 422,
  UNSUPPORTED_CURRENCY: 422,
  INVALID_ID: 422,
  INVALID_TRANSACTION_KIND: 422,
  INVALID_DATE: 422,
  INVALID_MEMO: 422,
  INVALID_REVERSAL: 422,
  TOO_FEW_POSTINGS: 422,
  ZERO_POSTING: 422,
  UNBALANCED: 422,
};

const REPOSITORY_STATUS: Record<RepositoryErrorCode, number> = {
  TRANSACTION_EXISTS: 409,
  ALREADY_REVERSED: 409,
  TRANSACTION_NOT_FOUND: 404,
  REFERENCE_NOT_FOUND: 422,
  INVALID_REVERSAL: 422,
  INVALID_CORRECTION: 422,
  INVALID_CURSOR: 400,
  INVALID_LIMIT: 400,
};

/** Codes for the client errors Fastify raises itself, by status. */
const FRAMEWORK_CODES: Partial<Record<number, string>> = {
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
};

export interface MappedError {
  readonly status: number;
  readonly body: ErrorResponse;
}

const mapped = (status: number, code: string, message: string): MappedError => ({
  status,
  body: { error: { code, message } },
});

/** A Fastify error that blames the request, such as malformed JSON or an oversized body. */
function isFrameworkClientError(error: unknown): error is Error & { statusCode: number } {
  if (!(error instanceof Error) || !('code' in error) || !('statusCode' in error)) return false;
  const { code, statusCode } = error;
  return (
    typeof code === 'string' &&
    code.startsWith('FST_') &&
    typeof statusCode === 'number' &&
    statusCode >= 400 &&
    statusCode < 500
  );
}

/**
 * Turns anything thrown while handling a request into a status and body. Only errors known to be
 * safe pass their message on; everything else becomes a 500 that says nothing about the cause.
 */
export function mapError(error: unknown): MappedError {
  if (error instanceof AppError) return mapped(error.status, error.code, error.message);
  if (error instanceof LedgerError) {
    return mapped(LEDGER_STATUS[error.code], error.code, error.message);
  }
  if (error instanceof RepositoryError) {
    return mapped(REPOSITORY_STATUS[error.code], error.code, error.message);
  }
  if (hasZodFastifySchemaValidationErrors(error)) {
    const location = error.validationContext ?? 'request';
    return {
      status: 400,
      body: {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'The request is not valid',
          details: error.validation.map((issue) => ({
            location,
            path: issue.instancePath,
            message: issue.message ?? 'Invalid value',
          })),
        },
      },
    };
  }
  // A response that breaks its own schema is our bug, whatever status Fastify suggests.
  if (!isResponseSerializationError(error) && isFrameworkClientError(error)) {
    const code = FRAMEWORK_CODES[error.statusCode] ?? 'BAD_REQUEST';
    return mapped(error.statusCode, code, error.message);
  }
  return mapped(500, 'INTERNAL_ERROR', 'Something went wrong');
}
