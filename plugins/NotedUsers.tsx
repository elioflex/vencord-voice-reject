/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 kal
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * NotedUsers — every user you have written a Discord note on, in one list,
 * with the note you wrote, and a click that opens their profile.
 *
 * Discord only shows a note inside that one user's profile, so there is no way
 * to see them all at once. The list lives on this plugin's settings page:
 * Settings → Vencord Plugins → NotedUsers → the gear icon.
 *
 * Notes are read from your own account (GET /users/@me/notes) and never leave
 * the client. Editing a note in a profile updates the list live.
 */

import { definePluginSettings } from "@api/Settings";
import { openUserProfile } from "@utils/discord";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, PluginSettingComponentProps } from "@utils/types";
import type { User } from "@vencord/discord-types";
import { IconUtils, RestAPI, showToast, useEffect, UserStore, UserUtils, useState } from "@webpack/common";

const logger = new Logger("NotedUsers");

/** Discord answers this with a map of user id → note. */
const NOTES_ENDPOINT = "/users/@me/notes";

/** How many users are fetched at once. Each one is a single GET /users/{id}. */
const USER_FETCH_CONCURRENCY = 4;

/** user id → the note written on that user */
const notes = new Map<string, string>();
/** user id → the user object, `null` when it could not be fetched */
const users = new Map<string, User | null>();
/** user ids being fetched right now */
const pendingUsers = new Set<string>();

const listeners = new Set<() => void>();

let loadedOnce = false;
let loadError: string | null = null;
let loadPromise: Promise<void> | null = null;

function emit() {
    for (const listener of listeners) listener();
}

/**
 * Users resolve one at a time; coalesce those updates so a list of a few
 * hundred notes does not rerender a few hundred times in a row.
 */
let emitScheduled = false;
function scheduleEmit() {
    if (emitScheduled) return;
    emitScheduled = true;
    setTimeout(() => {
        emitScheduled = false;
        emit();
    }, 200);
}

function useRerenderOnChange() {
    const [, setVersion] = useState(0);
    useEffect(() => {
        const listener = () => setVersion(version => version + 1);
        listeners.add(listener);
        return () => void listeners.delete(listener);
    }, []);
}

/* ------------------------------------------------------------------ notes */

async function loadNotes(force = false) {
    if (loadPromise) return loadPromise;
    if (loadedOnce && !force) return;

    loadPromise = (async () => {
        loadError = null;
        emit();

        try {
            const response = await RestAPI.get({ url: NOTES_ENDPOINT });
            if (response?.ok === false)
                throw new Error(`Discord refused the request (HTTP ${response.status})`);

            // Discord resolves this with the response body, not the response.
            const body = response?.body ?? response;
            if (!body || typeof body !== "object")
                throw new Error("Discord returned an unexpected response");

            notes.clear();
            for (const [userId, note] of Object.entries(body as Record<string, unknown>)) {
                if (typeof note === "string" && note.length > 0) notes.set(userId, note);
            }

            loadedOnce = true;
            logger.info(`loaded ${notes.size} note(s)`);
        } catch (err) {
            loadError = err instanceof Error ? err.message : String(err);
            logger.error("could not load the notes", err);
        } finally {
            loadPromise = null;
            emit();
        }
    })();

    return loadPromise;
}

/* ------------------------------------------------------------------ users */

/**
 * Fills in the user behind every note, so the list can show a name and an
 * avatar instead of a bare id. Cached users are used as-is; the rest are
 * fetched at most a few at a time and remembered for the session.
 */
function ensureUsersLoaded(ids: string[]) {
    const queue = ids.filter(id => !users.has(id) && !pendingUsers.has(id));
    if (queue.length === 0) return;

    for (const id of queue) pendingUsers.add(id);
    scheduleEmit();

    const worker = async () => {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
            try {
                const cached = UserStore.getUser(id);
                users.set(id, cached ?? (await UserUtils.getUser(id).catch(() => null)) ?? null);
            } catch (err) {
                logger.warn(`could not load user ${id}`, err);
                users.set(id, null);
            } finally {
                pendingUsers.delete(id);
                scheduleEmit();
            }
        }
    };

    void Promise.all(
        Array.from({ length: Math.min(USER_FETCH_CONCURRENCY, queue.length) }, worker)
    );
}

function getDisplayName(user: User) {
    return user.globalName || user.username || user.id;
}

function getUsername(user: User) {
    return user.discriminator && user.discriminator !== "0"
        ? `${user.username}#${user.discriminator}`
        : `@${user.username}`;
}

async function openProfile(userId: string) {
    try {
        await openUserProfile(userId);
    } catch (err) {
        logger.error(`could not open the profile of ${userId}`, err);
        showToast({
            text: `Could not open that profile — ${err instanceof Error ? err.message : String(err)}`
        });
    }
}

/* -------------------------------------------------------------------- UI */

const rowStyle = {
    alignItems: "flex-start",
    background: "var(--background-secondary, #2b2d31)",
    border: "1px solid var(--background-modifier-accent, #3f4147)",
    borderRadius: "4px",
    cursor: "pointer",
    display: "flex",
    gap: "10px",
    padding: "8px 10px"
} as const;

const avatarStyle = {
    borderRadius: "50%",
    flex: "0 0 auto",
    height: "32px",
    objectFit: "cover",
    width: "32px"
} as const;

const avatarPlaceholderStyle = {
    ...avatarStyle,
    alignItems: "center",
    background: "var(--background-modifier-accent, #3f4147)",
    color: "var(--text-muted, #949ba4)",
    display: "flex",
    fontSize: "13px",
    justifyContent: "center"
} as const;

const nameStyle = {
    color: "var(--header-primary, #f2f3f5)",
    fontSize: "14px",
    fontWeight: 600
} as const;

const mutedStyle = {
    color: "var(--text-muted, #949ba4)",
    fontSize: "11px"
} as const;

const idStyle = {
    ...mutedStyle,
    fontFamily: "var(--font-code, monospace)",
    opacity: 0.7
} as const;

const noteStyle = {
    color: "var(--text-normal, #dbdee1)",
    fontSize: "13px",
    lineHeight: 1.35,
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap"
} as const;

const inputStyle = {
    background: "var(--input-background, #1e1f22)",
    border: "1px solid var(--input-border, #2b2d31)",
    borderRadius: "3px",
    color: "var(--text-normal, #dbdee1)",
    fontSize: "12px",
    padding: "4px 6px"
} as const;

const buttonStyle = {
    ...inputStyle,
    cursor: "pointer",
    padding: "4px 8px"
} as const;

function NoteRow({ userId, note }: { userId: string; note: string; }) {
    const user = users.get(userId) ?? null;
    const loading = pendingUsers.has(userId);

    const name = user ? getDisplayName(user) : loading ? "Loading…" : "Unknown user";
    const username = user ? getUsername(user) : null;
    const avatarUrl = user ? IconUtils.getUserAvatarURL(user, false, 64) : null;

    const activate = () => void openProfile(userId);

    return (
        <div
            style={rowStyle}
            role="button"
            tabIndex={0}
            title="Open this user's profile"
            onClick={activate}
            onKeyDown={event => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    activate();
                }
            }}
        >
            {avatarUrl
                ? <img src={avatarUrl} alt="" style={avatarStyle} />
                : <div style={avatarPlaceholderStyle}>{loading ? "…" : "?"}</div>}

            <div style={{ display: "flex", flex: 1, flexDirection: "column", gap: "2px", minWidth: 0 }}>
                <div style={{ alignItems: "baseline", display: "flex", flexWrap: "wrap", gap: "6px" }}>
                    <span style={nameStyle}>{name}</span>
                    {username && <span style={mutedStyle}>{username}</span>}
                    <span style={idStyle}>{userId}</span>
                </div>
                <div style={noteStyle}>{note}</div>
            </div>
        </div>
    );
}

function NotedUsersPage() {
    useRerenderOnChange();
    const [query, setQuery] = useState("");

    // Fetch the notes the first time the page is opened, in case start() failed.
    useEffect(() => { void loadNotes(); }, []);

    const ids = [...notes.keys()];

    // Fill in the users behind the ids; this no-ops once every id has an answer.
    useEffect(() => { ensureUsersLoaded(ids); });

    const filter = query.trim().toLowerCase();
    const visible = filter
        ? ids.filter(userId => {
            const user = users.get(userId);
            const name = user ? `${getDisplayName(user)} ${user.username}` : "";
            return `${name} ${notes.get(userId)} ${userId}`.toLowerCase().includes(filter);
        })
        : ids;

    const loadingCount = ids.filter(id => pendingUsers.has(id)).length;

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px", minHeight: "160px" }}>
            <div style={{ alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" }}>
                <input
                    style={{ ...inputStyle, flex: "1 1 200px", minWidth: 0 }}
                    placeholder="Filter by name, username or note…"
                    value={query}
                    onChange={event => setQuery(event.currentTarget.value)}
                />
                <button
                    style={buttonStyle}
                    disabled={loadPromise !== null}
                    onClick={() => void loadNotes(true)}
                >
                    Refresh
                </button>
            </div>

            <div style={mutedStyle}>
                {loadedOnce
                    ? `${notes.size} ${notes.size === 1 ? "note" : "notes"}`
                    + (loadingCount > 0 ? ` · loading ${loadingCount} profile${loadingCount === 1 ? "" : "s"}…` : "")
                    : loadPromise ? "Loading your notes…" : "Not loaded yet"}
                {filter && ` · ${visible.length} matching`}
            </div>

            {loadError && <div style={{ ...mutedStyle, color: "var(--text-danger, #da373c)" }}>{loadError}</div>}

            {loadedOnce && notes.size === 0 && (
                <div style={mutedStyle}>
                    You have not written a note on anyone yet. Open a user's profile and use
                    {" “Add Note”"} — it shows up here.
                </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                {visible.map(userId => (
                    <NoteRow key={userId} userId={userId} note={notes.get(userId)!} />
                ))}
            </div>

            <div style={mutedStyle}>
                Click a row to open that user's profile. Notes are read from your own account
                and never leave the client.
            </div>
        </div>
    );
}

/* --------------------------------------------------------------- settings */

const settings = definePluginSettings({
    list: {
        type: OptionType.COMPONENT,
        component: (_props: PluginSettingComponentProps) => <NotedUsersPage />
    }
});

export default definePlugin({
    name: "NotedUsers",
    description: "Every user you have written a note on, with the note, in one list — click one to open their profile",
    authors: [{ name: "kal", id: 1510574590013866020n }],
    tags: ["Utility", "Friends"],
    // Same dev convenience as VoiceReject: the plugin is usable as soon as it
    // is built, without ticking it on in Settings > Plugins first.
    enabledByDefault: true,
    settings,

    start() {
        void loadNotes();
    },

    flux: {
        // A note was added, changed or cleared (here or on another device).
        USER_NOTE_UPDATE(data: { id?: string; userId?: string; note?: string | null; }) {
            const userId = data?.id ?? data?.userId;
            if (!userId) return;

            if (typeof data.note === "string") {
                if (data.note.length > 0) notes.set(userId, data.note);
                else notes.delete(userId);
            } else if (data.note === null) {
                notes.delete(userId);
            } else {
                return;
            }

            scheduleEmit();
        },

        // A fresh connection may bring notes written elsewhere; reload once.
        CONNECTION_OPEN() {
            if (loadedOnce) void loadNotes(true);
        }
    }
});
