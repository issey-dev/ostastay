import type { Prisma } from "@prisma/client";
import { decryptSecret, encryptSecret } from "@/lib/secret-crypto";

// How a connection's credentials are stored, in one place. The push, the poll, the jobs and
// the screens never look at the columns themselves.
//
// A connection's credentials live in `ChannelConnection.credentials` (encrypted JSON), or on the
// platform account it points at. The older refreshToken / accessToken columns are still written,
// so a rollback keeps working, and still read while a connection has nothing in `credentials`:
// they are encrypted with a key SQL does not have, so the app moves each connection over the
// next time it saves that connection's credentials. To be dropped in a later migration.

/** Whatever one vendor needs to authenticate. Only that vendor's provider knows the keys. */
export type StoredCredentials = Record<string, string>;

type CredentialColumns = {
  accountId: string | null;
  credentials: string | null;
  refreshToken: string | null;
};

export function hasCredentials(c: CredentialColumns): boolean {
  // An account cannot exist without credentials (the column is required).
  return !!c.accountId || !!c.credentials || !!c.refreshToken;
}

/** The same question as a database filter. */
export const HAS_CREDENTIALS_WHERE = {
  OR: [{ accountId: { not: null } }, { credentials: { not: null } }, { refreshToken: { not: null } }],
} satisfies Prisma.ChannelConnectionWhereInput;

export function encryptCredentials(creds: StoredCredentials): string {
  return encryptSecret(JSON.stringify(creds))!;
}

export function readCredentials(
  c: CredentialColumns & {
    accessToken: string | null;
    accessTokenExpiresAt: Date | null;
    account: { credentials: string } | null;
  }
): StoredCredentials | null {
  const stored = c.account?.credentials ?? c.credentials;
  if (stored) return JSON.parse(decryptSecret(stored)!) as StoredCredentials;

  const refreshToken = decryptSecret(c.refreshToken);
  if (!refreshToken) return null;
  const accessToken = decryptSecret(c.accessToken);
  return {
    refreshToken,
    ...(accessToken && c.accessTokenExpiresAt
      ? { accessToken, accessTokenExpiresAt: c.accessTokenExpiresAt.toISOString() }
      : {}),
  };
}

/** The ChannelConnection columns to write for these credentials, the older ones included. */
export function credentialColumns(creds: StoredCredentials) {
  return {
    credentials: encryptCredentials(creds),
    refreshToken: encryptSecret(creds.refreshToken),
    accessToken: encryptSecret(creds.accessToken),
    accessTokenExpiresAt: creds.accessTokenExpiresAt ? new Date(creds.accessTokenExpiresAt) : null,
  };
}
