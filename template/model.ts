import { defineNote, z } from '@realiz3r/worka-runtime';

export const message = z.object({
  key: z.string(), sourceId: z.string(), room: z.string(), sender: z.string(), time: z.number(),
  text: z.string(), source: z.enum(['callback', 'archive', 'demo']),
  category: z.enum(['mention', 'request', 'context']), issue: z.string().optional(),
  handling: z.enum(['ignored', 'pending', 'linked']).optional(),
  itemId: z.string().optional(), todoNoteId: z.string().optional(),
  lastError: z.string().optional(),
  demo: z.literal(true).optional(),
});
export const group = z.object({ id: z.string(), name: z.string(), kind: z.enum(['app', 'customer']) });
export const auto = z.object({ available: z.boolean(), enabled: z.boolean() });
export const diagnostic = z.object({ code: z.number().nullable(), message: z.string(), ready: z.boolean() });
export const setup = z.object({
  configured: z.boolean(),
  permissionIssue: z.string().optional(),
  mode: z.enum(['callback', 'relay']),
  corpId: z.string(),
  port: z.number().nullable(),
  relayUrl: z.string(),
  relayNotify: z.string(),
  appChatIds: z.array(z.string()),
  customerGroups: z.boolean(),
  corpSecretMask: z.string().nullable(),
  tokenMask: z.string().nullable(),
  encodingAESKeyMask: z.string().nullable(),
  relayBearerMask: z.string().nullable(),
});
export const note = defineNote({
  state: {
    schema: z.object({
      running: z.boolean(),
      groups: z.array(group),
      auto: auto.optional(),
      diagnostic: diagnostic.optional(),
      setup: setup.optional(),
    }),
    initial: { running: false, groups: [] },
  },
  collections: {
    messages: { schema: message, indexes: [['time']] },
    drafts: { schema: z.object({ recipient: z.string(), text: z.string(), createdAt: z.string() }) },
  },
});
