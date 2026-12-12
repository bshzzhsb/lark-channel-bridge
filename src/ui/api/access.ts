import type { LarkChannel } from '@larksuite/channel';

import { fetchKnownChats } from '@/bot/lark-info';
import { type MutableProfileState, saveAccessConfig } from '@/config/config-ops';
import { type ProfileAccess } from '@/config/profile/schema';

import { HttpError } from '../http';
import { asRecord } from './input';
import type { ConfigView } from './types';

type AccessKind = 'user' | 'admin' | 'chat';
const ACCESS_LIST: Record<AccessKind, 'allowedUsers' | 'admins' | 'allowedChats'> = {
  user: 'allowedUsers',
  admin: 'admins',
  chat: 'allowedChats',
};

/**
 * Mutate the profile's access. Two operations:
 *  - `add`/`remove` a single id from a list (user/admin/chat) — mirrors
 *    `/invite` `/remove`. Removing a chat also drops its @-mention override.
 *  - `set-mention`: set (or clear) a chat's per-chat @-mention override. Pass
 *    `requireMention: true|false` to override, or `null` to follow the global.
 */
export async function mutateAccess(
  state: MutableProfileState,
  body: unknown,
): Promise<ConfigView['access']> {
  const fv = asRecord(body);
  const action = fv.action;
  const kind = fv.kind;
  const id = typeof fv.id === 'string' ? fv.id.trim() : '';

  if (action === 'set-mention') {
    if (!id) throw new HttpError(400, 'id is required');
    if (
      fv.requireMention !== null &&
      typeof fv.requireMention !== 'boolean' &&
      fv.requireMention !== undefined
    ) {
      throw new HttpError(400, 'requireMention must be boolean or null');
    }
    const requireMention = typeof fv.requireMention === 'boolean' ? fv.requireMention : null;
    const access = await saveAccessConfig(state, (current) => {
      const map = { ...(current.chatRequireMention ?? {}) };
      if (requireMention === null) delete map[id];
      else map[id] = requireMention;
      return { ...current, chatRequireMention: map };
    });
    return accessView(access);
  }

  if (action !== 'add' && action !== 'remove') {
    throw new HttpError(400, 'action must be add|remove|set-mention');
  }
  if (kind !== 'user' && kind !== 'admin' && kind !== 'chat') {
    throw new HttpError(400, 'kind must be user|admin|chat');
  }
  if (!id) throw new HttpError(400, 'id is required');
  const listKey = ACCESS_LIST[kind];

  const access = await saveAccessConfig(state, (current) => {
    const set = new Set(current[listKey]);
    if (action === 'add') set.add(id);
    else set.delete(id);
    const next = { ...current, [listKey]: [...set] };
    // Dropping a chat also drops its @-mention override so it can't linger.
    if (action === 'remove' && kind === 'chat' && next.chatRequireMention?.[id] !== undefined) {
      const map = { ...next.chatRequireMention };
      delete map[id];
      next.chatRequireMention = map;
    }
    return next;
  });
  return accessView(access);
}

function accessView(access: ProfileAccess): ConfigView['access'] {
  return {
    allowedUsers: access.allowedUsers,
    allowedChats: access.allowedChats,
    admins: access.admins,
    chatRequireMention: access.chatRequireMention ?? {},
  };
}

/** Known chats for the group picker (best-effort; [] if no live channel). */
export async function listChats(channel: LarkChannel | undefined) {
  if (!channel) return { chats: [] };
  const chats = await fetchKnownChats(channel).catch(() => []);
  return { chats };
}
