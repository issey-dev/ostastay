import type { Prisma } from "@prisma/client";

// "Is this connection able to call its channel manager?" asked in one place, so the way
// credentials are stored can change (CHANNEL_PROVIDERS_PLAN.md, Phase 2) without touching
// the push, the poll, the jobs or the screens.

export function hasCredentials(connection: { refreshToken: string | null }): boolean {
  return !!connection.refreshToken;
}

/** The same question as a database filter. */
export const HAS_CREDENTIALS_WHERE = { refreshToken: { not: null } } satisfies Prisma.ChannelConnectionWhereInput;
