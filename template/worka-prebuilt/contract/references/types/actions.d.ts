import { z } from '@realiz3r/worka-runtime';
export { note } from './model';
export declare const inbox: import("@realiz3r/worka-runtime").NoteOperation<undefined, z.ZodObject<{
    items: z.ZodArray<z.ZodObject<{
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
    }, z.core.$strip>>;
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
}, z.core.$strip>, "query">;
export declare const evidence: import("@realiz3r/worka-runtime").NoteOperation<z.ZodObject<{
    id: z.ZodString;
}, z.core.$strip>, z.ZodNullable<z.ZodObject<{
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
}, z.core.$strip>>, "query">;
export declare const ingest: import("@realiz3r/worka-runtime").NoteOperation<z.ZodObject<{
    items: z.ZodArray<z.ZodObject<{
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
    }, z.core.$strip>>;
}, z.core.$strip>, undefined, "mutation">;
export declare const updateStatus: import("@realiz3r/worka-runtime").NoteOperation<z.ZodObject<{
    running: z.ZodOptional<z.ZodBoolean>;
    groups: z.ZodOptional<z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        name: z.ZodString;
        kind: z.ZodEnum<{
            app: "app";
            customer: "customer";
        }>;
    }, z.core.$strip>>>;
    auto: z.ZodOptional<z.ZodObject<{
        available: z.ZodBoolean;
        enabled: z.ZodBoolean;
    }, z.core.$strip>>;
    diagnostic: z.ZodOptional<z.ZodNullable<z.ZodObject<{
        code: z.ZodNullable<z.ZodNumber>;
        message: z.ZodString;
        ready: z.ZodBoolean;
    }, z.core.$strip>>>;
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
}, z.core.$strip>, undefined, "mutation">;
export declare const saveConfig: import("@realiz3r/worka-runtime").NoteOperation<z.ZodObject<{
    mode: z.ZodEnum<{
        callback: "callback";
        relay: "relay";
    }>;
    corpId: z.ZodString;
    corpSecret: z.ZodOptional<z.ZodString>;
    token: z.ZodOptional<z.ZodString>;
    encodingAESKey: z.ZodOptional<z.ZodString>;
    port: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    relayUrl: z.ZodOptional<z.ZodString>;
    relayBearer: z.ZodOptional<z.ZodString>;
    relayNotify: z.ZodOptional<z.ZodString>;
    appChatIds: z.ZodOptional<z.ZodArray<z.ZodString>>;
    customerGroups: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strip>, z.ZodObject<{
    ok: z.ZodBoolean;
    message: z.ZodString;
}, z.core.$strip>, "action">;
export declare const syncControl: import("@realiz3r/worka-runtime").NoteOperation<z.ZodObject<{
    method: z.ZodEnum<{
        diagnose: "diagnose";
        pause: "pause";
        snapshot: "snapshot";
        start: "start";
    }>;
}, z.core.$strip>, undefined, "action">;
export declare const refreshInbox: import("@realiz3r/worka-runtime").NoteOperation<undefined, undefined, "action">;
export declare const triggers: import("@realiz3r/worka-runtime").NoteTriggers;
export declare const setAuto: import("@realiz3r/worka-runtime").NoteOperation<z.ZodObject<{
    enabled: z.ZodBoolean;
}, z.core.$strip>, undefined, "action">;
export declare const markPending: import("@realiz3r/worka-runtime").NoteOperation<z.ZodObject<{
    id: z.ZodString;
}, z.core.$strip>, z.ZodBoolean, "mutation">;
export declare const append: import("@realiz3r/worka-runtime").NoteOperation<z.ZodObject<{
    id: z.ZodString;
}, z.core.$strip>, z.ZodUnion<readonly [z.ZodObject<{
    itemId: z.ZodString;
    noteId: z.ZodString;
}, z.core.$strip>, z.ZodObject<{
    skipped: z.ZodLiteral<true>;
}, z.core.$strip>]>, "action">;
export declare const clearPending: import("@realiz3r/worka-runtime").NoteOperation<z.ZodObject<{
    id: z.ZodString;
    error: z.ZodOptional<z.ZodString>;
}, z.core.$strip>, undefined, "mutation">;
export declare const linked: import("@realiz3r/worka-runtime").NoteOperation<z.ZodObject<{
    id: z.ZodString;
    itemId: z.ZodString;
    todoNoteId: z.ZodString;
}, z.core.$strip>, undefined, "mutation">;
export declare const related: import("@realiz3r/worka-runtime").NoteOperation<z.ZodObject<{
    kind: z.ZodEnum<{
        feature: "feature";
        knowledge: "knowledge";
    }>;
}, z.core.$strip>, z.ZodObject<{
    noteId: z.ZodString;
    titles: z.ZodOptional<z.ZodArray<z.ZodString>>;
    title: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    next: z.ZodOptional<z.ZodNullable<z.ZodString>>;
}, z.core.$strip>, "action">;
export declare const ignore: import("@realiz3r/worka-runtime").NoteOperation<z.ZodObject<{
    id: z.ZodString;
}, z.core.$strip>, z.ZodBoolean, "mutation">;
export declare const saveDraft: import("@realiz3r/worka-runtime").NoteOperation<z.ZodObject<{
    recipient: z.ZodString;
    text: z.ZodString;
}, z.core.$strip>, z.ZodString, "mutation">;
export declare const todoRequested: Readonly<import("@realiz3r/worka-runtime").NoteEvent<z.ZodObject<{
    id: z.ZodString;
    caseKey: z.ZodString;
}, z.core.$strip>>>;
