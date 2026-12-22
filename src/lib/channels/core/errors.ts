// Errors any channel manager's client may throw. Vendor-neutral on purpose: the API routes
// and the engine catch these without knowing which vendor raised them.

/** The vendor refused the credentials. */
export class ChannelAuthError extends Error {
  status = 401;
}

/** The vendor could not be reached (httpStatus 0) or answered with a failure. */
export class ChannelApiError extends Error {
  constructor(
    message: string,
    public httpStatus: number
  ) {
    super(message);
  }
}
