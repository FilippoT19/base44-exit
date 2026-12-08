/**
 * A problem the person can do something about. It is shown as one message and an optional hint,
 * never as a stack trace. The command exits with code 1.
 */
export class Failure extends Error {
  /**
   * @param {string} message what went wrong, in plain words
   * @param {{hint?: string, cause?: unknown}} [options] `hint` says what to check or do next
   */
  constructor(message, { hint, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'Failure';
    this.hint = hint ?? null;
    this.exitCode = 1;
  }
}

/**
 * The command was called in a way it cannot act on: a missing argument, an unknown flag, a setting
 * that was never given. The command exits with code 2.
 */
export class UsageError extends Error {
  /**
   * @param {string} message
   * @param {{hint?: string}} [options]
   */
  constructor(message, { hint } = {}) {
    super(message);
    this.name = 'UsageError';
    this.hint = hint ?? null;
    this.exitCode = 2;
  }
}
