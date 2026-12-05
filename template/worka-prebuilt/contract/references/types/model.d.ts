import { z } from '@realiz3r/worka-runtime';
export declare const message: z.ZodObject<{
    key: z.ZodString;
    sourceId: z.ZodString;
    room: z.ZodString;
    sender: z.ZodString;
    time: z.ZodNumber;
    text: z.ZodString;
    source: z.ZodEnum<{
        archive: "archive";
        callback: "callback";
        demo: "demo";
    }>;
    category: z.ZodEnum<{
        context: "context";
        mention: "mention";
        request: "request";
    }>;
    issue: z.ZodOptional<z.ZodString>;
    handling: z.ZodOptional<z.ZodEnum<{
        ignored: "ignored";
        linked: "linked";
        pending: "pending";
    }>>;
    itemId: z.ZodOptional<z.ZodString>;
    todoNoteId: z.ZodOptional<z.ZodString>;
    lastError: z.ZodOptional<z.ZodString>;
    demo: z.ZodOptional<z.ZodLiteral<true>>;
}, z.core.$strip>;
export declare const group: z.ZodObject<{
    id: z.ZodString;
    name: z.ZodString;
    kind: z.ZodEnum<{
        app: "app";
        customer: "customer";
    }>;
}, z.core.$strip>;
export declare const auto: z.ZodObject<{
    available: z.ZodBoolean;
    enabled: z.ZodBoolean;
}, z.core.$strip>;
export declare const diagnostic: z.ZodObject<{
    code: z.ZodNullable<z.ZodNumber>;
    message: z.ZodString;
    ready: z.ZodBoolean;
}, z.core.$strip>;
export declare const setup: z.ZodObject<{
    configured: z.ZodBoolean;
    permissionIssue: z.ZodOptional<z.ZodString>;
    mode: z.ZodEnum<{
        callback: "callback";
        relay: "relay";
    }>;
    corpId: z.ZodString;
    port: z.ZodNullable<z.ZodNumber>;
    relayUrl: z.ZodString;
    relayNotify: z.ZodString;
    appChatIds: z.ZodArray<z.ZodString>;
    customerGroups: z.ZodBoolean;
    corpSecretMask: z.ZodNullable<z.ZodString>;
    tokenMask: z.ZodNullable<z.ZodString>;
    encodingAESKeyMask: z.ZodNullable<z.ZodString>;
    relayBearerMask: z.ZodNullable<z.ZodString>;
}, z.core.$strip>;
export declare const note: import("@realiz3r/worka-runtime").NoteModel<{
    readonly messages: {
        readonly schema: z.ZodObject<{
            key: z.ZodString;
            sourceId: z.ZodString;
            room: z.ZodString;
            sender: z.ZodString;
            time: z.ZodNumber;
            text: z.ZodString;
            source: z.ZodEnum<{
                archive: "archive";
                callback: "callback";
                demo: "demo";
            }>;
            category: z.ZodEnum<{
                context: "context";
                mention: "mention";
                request: "request";
            }>;
            issue: z.ZodOptional<z.ZodString>;
            handling: z.ZodOptional<z.ZodEnum<{
                ignored: "ignored";
                linked: "linked";
                pending: "pending";
            }>>;
            itemId: z.ZodOptional<z.ZodString>;
            todoNoteId: z.ZodOptional<z.ZodString>;
            lastError: z.ZodOptional<z.ZodString>;
            demo: z.ZodOptional<z.ZodLiteral<true>>;
        }, z.core.$strip>;
        readonly indexes: readonly [readonly ["time"]];
    };
    readonly drafts: {
        schema: z.ZodObject<{
            recipient: z.ZodString;
            text: z.ZodString;
            createdAt: z.ZodString;
        }, z.core.$strip>;
    };
}, undefined, {}, z.ZodObject<{
    running: z.ZodBoolean;
    groups: z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        name: z.ZodString;
        kind: z.ZodEnum<{
            app: "app";
            customer: "customer";
        }>;
    }, z.core.$strip>>;
    auto: z.ZodOptional<z.ZodObject<{
        available: z.ZodBoolean;
        enabled: z.ZodBoolean;
    }, z.core.$strip>>;
    diagnostic: z.ZodOptional<z.ZodObject<{
        code: z.ZodNullable<z.ZodNumber>;
        message: z.ZodString;
        ready: z.ZodBoolean;
    }, z.core.$strip>>;
    setup: z.ZodOptional<z.ZodObject<{
        configured: z.ZodBoolean;
        permissionIssue: z.ZodOptional<z.ZodString>;
        mode: z.ZodEnum<{
            callback: "callback";
            relay: "relay";
        }>;
        corpId: z.ZodString;
        port: z.ZodNullable<z.ZodNumber>;
        relayUrl: z.ZodString;
        relayNotify: z.ZodString;
        appChatIds: z.ZodArray<z.ZodString>;
        customerGroups: z.ZodBoolean;
        corpSecretMask: z.ZodNullable<z.ZodString>;
        tokenMask: z.ZodNullable<z.ZodString>;
        encodingAESKeyMask: z.ZodNullable<z.ZodString>;
        relayBearerMask: z.ZodNullable<z.ZodString>;
    }, z.core.$strip>>;
}, z.core.$strip>, {}>;
