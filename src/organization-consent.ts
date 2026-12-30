import { clerkClient, clerkMiddleware, getAuth } from '@clerk/express';
import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import { accounts, grantKey, pendingSchema, selection } from './organization-access.js';
import { consentPage, messagePage } from './organization-page.js';

const environmentSuffix = () => process.env.DD_ENV === 'staging' ? '-staging' : '';
export const connectorOrigin = () => `https://mcp${environmentSuffix()}.coval.dev`;

async function sessionUser(req: Request) {
  const auth = getAuth(req, { acceptsToken: 'session_token' });
  if (!auth.isAuthenticated || auth.actor || !auth.sessionId) return;
  const session = await clerkClient.sessions.getSession(auth.sessionId);
  if (session.status === 'active' && session.userId === auth.userId && !session.actor) {
    return auth.userId;
  }
  return undefined;
}

const form = z.object({
  confirm: z.literal('yes'),
  membership: z.union([z.string(), z.array(z.string())]).optional(),
}).strict();

export function consentRouter(origin: string) {
  const router = express.Router();
  const appOrigin = `https://app${environmentSuffix()}.coval.dev`;
  router.use((req, res, next) => {
    res.set({
      'Cache-Control': 'private, no-store',
      // no-referrer would suppress Origin on browser form submissions.
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; style-src 'self'; script-src 'self'",
    });
    if (req.get('host') !== new URL(origin).host || !req.secure ||
        (req.get('x-forwarded-host') && req.get('x-forwarded-host') !== req.get('host')) ||
        req.headers.authorization || req.headers['x-api-key'] ||
        (req.method !== 'GET' && (req.method !== 'POST' || req.get('origin') !== origin ||
          !req.is('application/x-www-form-urlencoded')))) {
      res.sendStatus(403);
      return;
    }
    next();
  });
  router.use(clerkMiddleware({ authorizedParties: [origin, appOrigin] }));
  router.use(express.urlencoded({ extended: false, limit: '16kb', parameterLimit: 200 }));

  const handle = async (req: Request, res: Response) => {
    const userId = await sessionUser(req);
    if (!userId) {
      res.status(401).send(messagePage('Sign in first', 'Sign in to Coval in this browser, then reopen your link.', appOrigin));
      return;
    }
    try {
      if (req.params.code === 'revoke') {
        if (req.method === 'GET') {
          res.send(messagePage('Remove all additional organizations?',
            'All MCP clients will lose access to additional organizations. Each original OAuth connection stays active.', undefined, true));
        } else if (req.body.confirm === 'yes') {
          await accounts.patch(userId, { covalMcpGrants: null, covalMcpPending: null });
          res.send(messagePage('Access removed', 'All additional selections and pending links have been cleared.'));
        } else {
          res.sendStatus(400);
        }
        return;
      }
      const account = await accounts.load(userId);
      const parsed = pendingSchema.safeParse(account.metadata.covalMcpPending);
      const request = parsed.data;
      const primary = account.memberships.find(item => item.membershipId === request?.primaryMembership);
      if (!request || request.origin !== origin || request.code !== req.params.code ||
          request.expires <= Date.now() || !primary || primary.id !== request.primaryId) {
        res.status(403).send(messagePage('Link unavailable',
          'Check your signed-in account or request a new link with configure_organizations.'));
        return;
      }
      const choices = account.memberships.filter(item => item !== primary)
        .sort((a, b) => a.name.localeCompare(b.name));
      if (req.method === 'GET') {
        res.send(consentPage(request.clientId, primary, choices, selection(account, request)));
        return;
      }
      const submitted = form.safeParse(req.body);
      if (!submitted.success) {
        res.sendStatus(400);
        return;
      }
      const ids = [submitted.data.membership ?? []].flat();
      const allowed = new Set(choices.map(item => item.membershipId));
      if (ids.length > 100 || new Set(ids).size !== ids.length || ids.some(id => !allowed.has(id))) {
        res.status(400).send(messagePage('Check your selection', 'Reload and select up to 100 current memberships.'));
        return;
      }
      await accounts.patch(userId, {
        covalMcpGrants: { [grantKey(request)]: ids.length ? ids : null },
        covalMcpPending: null,
      });
      res.send(messagePage('Selection saved',
        `This client can now use ${ids.length + 1} organization${ids.length ? 's' : ''}. Return to your conversation and run list_organizations.`));
    } catch {
      res.status(503).send(messagePage('Could not confirm access', 'Check list_organizations and try again.'));
    }
  };
  router.get('/:code', handle);
  router.post('/:code', handle);
  return router;
}
