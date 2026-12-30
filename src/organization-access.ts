import { randomUUID } from 'node:crypto';
import { clerkClient } from '@clerk/express';
import { z } from 'zod';
import { CovalApiClient } from './client.js';
import type { ManagedApiKeyProvider } from './managed-api-key.js';
import { organizationId, type Organization, type OrganizationDirectory } from './organizations.js';

export type Membership = Organization & { membershipId: string };
type Account = {
  memberships: Membership[];
  metadata: Record<string, unknown>;
};

interface AccountStore {
  load(userId: string): Promise<Account>;
  patch(userId: string, changes: Record<string, unknown>): Promise<void>;
}

// Read the signed-in user's memberships in pages. Never use organization names,
// caller-supplied IDs, or stale directory entries as proof of membership.
export const accounts: AccountStore = {
  async load(userId) {
    const user = await clerkClient.users.getUser(userId);
    if (user.id !== userId || user.banned || user.locked) throw new Error('Account unavailable');
    const memberships: Membership[] = [];
    const seen = new Set<string>();
    for (;;) {
      const page = await clerkClient.users.getOrganizationMembershipList({
        userId, limit: 100, offset: memberships.length,
      });
      for (const { organization, id, publicUserData } of page.data) {
        if (!id || seen.has(organization.id) || (publicUserData && publicUserData.userId !== userId)) {
          throw new Error('Invalid membership');
        }
        seen.add(organization.id);
        memberships.push({
          id: organizationId.parse(organization.id), name: organization.name,
          slug: organization.slug ?? undefined, membershipId: id,
        });
      }
      if (memberships.length >= page.totalCount) break;
      if (!page.data.length) throw new Error('Incomplete memberships');
    }
    return { memberships, metadata: user.privateMetadata };
  },
  async patch(userId, changes) {
    await clerkClient.users.updateUserMetadata(userId, { privateMetadata: changes });
  },
};

export const pendingSchema = z.object({
  code: z.string().uuid(),
  clientId: z.string().min(1).max(512),
  primaryId: organizationId,
  primaryMembership: z.string().min(1),
  origin: z.string().url(),
  expires: z.number().int(),
});

type Binding = Pick<z.infer<typeof pendingSchema>, 'clientId' | 'primaryMembership' | 'origin'>;

// Clerk private metadata is per user. Key each selection by client, host and
// primary membership. Leaving and rejoining creates a new membership ID.
export function grantKey(binding: Binding) {
  // Encode the public identifiers as a single unambiguous metadata property.
  return Buffer.from(JSON.stringify([
    binding.origin, binding.clientId, binding.primaryMembership,
  ])).toString('base64url');
}

export function selection(account: Account, binding: Binding) {
  const grants = z.record(z.string(), z.unknown()).safeParse(account.metadata.covalMcpGrants);
  const saved = grants.success ? grants.data[grantKey(binding)] : undefined;
  const ids = z.array(z.string()).safeParse(saved);
  return new Set(ids.success ? ids.data : []);
}

export async function oauthDirectory(
  userId: string,
  clientId: string,
  primaryId: string,
  origin: string,
  keys: Pick<ManagedApiKeyProvider, 'getApiKey' | 'notebookGrant'>,
): Promise<OrganizationDirectory | undefined> {
  if (!userId || !clientId || !primaryId) return;
  // This snapshot lives only for this HTTP request. Both discovery and use
  // intersect consent with current membership, including the original grant.
  const account = await accounts.load(userId);
  const primary = account.memberships.find(item => item.id === primaryId);
  if (!primary) return;
  const binding = { origin, clientId, primaryMembership: primary.membershipId };
  const approved = selection(account, binding);
  const visible = account.memberships.filter(item => item === primary || approved.has(item.membershipId));
  return {
    async list() {
      return visible.map(({ id, name, slug }) => ({ id, name, slug, primary: id === primaryId }));
    },
    async configure() {
      const request = pendingSchema.parse({
        ...binding, primaryId, code: randomUUID(), expires: Date.now() + 10 * 60_000,
      });
      // This only opens a pending request. OAuth alone can never save a selection.
      await accounts.patch(userId, { covalMcpPending: request });
      return { url: origin + '/organizations/' + request.code, client_id: clientId, primary: primary.name };
    },
    async resolve(id) {
      if (!visible.some(item => item.id === id)) return;
      const key = await keys.getApiKey(id, userId);
      return new CovalApiClient(key, undefined,
        workspace => keys.notebookGrant(id, userId, workspace), id);
    },
  };
}
