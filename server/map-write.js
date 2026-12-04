// Storymaps.io — AGPL-3.0 — see LICENCE for details
// Replaces what a map holds with the JSON given, for a push from the CLI and a change from an AI
// chat. A map that is open in a browser is changed where it is, so everyone sees it at once; a
// closed one is loaded, changed and saved. The change adds one activity-log entry, which counts as
// one edit.
//
// Gives { updated_at, logged }, or null when the stored data can't be reached. src is the source
// shown in the log ('cli' or 'ai'). restored logs the change as a restore, not a list of changes.
// logText is what the log says when the caller knows what it changed; without it the log gets a
// count of what differs.

import { storedToCurrent, currentKeys } from '../src/core/constants.js';
import { openDoc } from './open-docs.js';

export const writeMap = async (ctx, mapId, given, { src = 'cli', restored = false, logText = '' } = {}) => {
  // A push or a backup from before "stories" became "cards" is still taken
  const body = currentKeys(given);
  let logged = false;
  const logPush = (doc, result) => {
    const entry = restored ? { text: 'Restored backup', ids: result?.ids || [] }
      : (result && logText ? { ...result, text: logText } : result);
    if (entry) { ctx.appendLogEntry(doc, entry.text, entry.ids, src); logged = true; }
  };

  const existingDoc = await openDoc(ctx.docs, mapId);
  if (existingDoc) {
    const oldSnapshot = ctx.serializeDoc(existingDoc);
    ctx.writeDocFromJson(existingDoc, body, ctx.Y);
    logPush(existingDoc, ctx.diffPush(oldSnapshot, body, existingDoc));
  } else {
    const persistence = ctx.getPersistence();
    if (!persistence) return null;
    const doc = new ctx.Y.Doc();
    await persistence.bindState(mapId, doc);
    const oldSnapshot = ctx.serializeDoc(doc);
    ctx.writeDocFromJson(doc, body, ctx.Y);
    logPush(doc, ctx.diffPush(oldSnapshot, body, doc));
    await persistence.provider.storeUpdate(mapId, ctx.Y.encodeStateAsUpdate(doc));
    doc.destroy();
  }

  const now = new Date().toISOString();
  if (!ctx.stmtExists.get(mapId)) ctx.stmtInsert.run(mapId, body.name || 'untitled', now, now);
  ctx.stmtUpdate.run(body.name || 'untitled', now, logged ? 1 : 0, mapId);
  return { updated_at: now, logged };
};

// Makes a new map from the JSON given and adds it to the map index. A body with no steps or
// slices only gets its row: the browser fills in the starting map when it is first opened.
// Gives { id, created_at }.
export const createMap = async (ctx, given, { src = 'cli', logText = 'Created map via CLI' } = {}) => {
  const body = currentKeys(given);
  const id = ctx.generateUniqueMapId();
  const now = new Date().toISOString();
  if (body.steps?.length || body.slices?.length) {
    const doc = new ctx.Y.Doc();
    ctx.writeDocFromJson(doc, body, ctx.Y);
    ctx.appendLogEntry(doc, logText, [], src);
    const persistence = ctx.getPersistence();
    if (persistence) await persistence.provider.storeUpdate(id, ctx.Y.encodeStateAsUpdate(doc));
    doc.destroy();
  }
  ctx.stmtInsert.run(id, body.name || 'untitled', now, now);
  return { id, created_at: now };
};

// The activity log of a map, newest first: null when there is no such map, undefined when the
// data can't be reached. Only reads, so asking for the log of a map that isn't there stores nothing.
export const readLog = async (ctx, mapId) => {
  let doc = await openDoc(ctx.docs, mapId);
  let loaded = false;
  if (!doc) {
    const persistence = ctx.getPersistence();
    if (!persistence) return undefined;
    doc = await persistence.provider.getYDoc(mapId);
    loaded = true;
  }
  const entries = doc.getMap('storymap').size === 0 ? null : doc.getArray('log').toArray().reverse();
  if (loaded) doc.destroy();
  return entries;
};

// The IDs inside a map, in the order the JSON of the map lists things: one for each step, each
// slice, and each card in a slice (cards[slice][step][card]). The JSON itself carries no IDs, so
// this is how a tool names one card. Null when there is no such map.
export const readIds = async (ctx, mapId) => {
  let doc = await openDoc(ctx.docs, mapId);
  let loaded = false;
  if (!doc) {
    const persistence = ctx.getPersistence();
    if (!persistence) return null;
    doc = await persistence.provider.getYDoc(mapId);
    loaded = true;
  }
  const ymap = doc.getMap('storymap');
  const columns = ymap.get('columns')?.toJSON();
  const slices = storedToCurrent(ymap.get('slices')?.toJSON() || []);
  if (loaded) doc.destroy();
  if (!columns) return null;
  return {
    steps: columns.map(col => col.id),
    slices: slices.map(slice => slice.id),
    cards: slices.map(slice => columns.map(col => (slice.cards?.[col.id] || []).map(card => card.id))),
  };
};

// Add an entry to a map's activity log, as a push does. An open map gets it straight away and
// counts it as an edit when it next saves; a closed one is loaded, given the entry and saved.
export const logToMap = async (ctx, mapId, text, src = 'cli') => {
  const open = await openDoc(ctx.docs, mapId);
  if (open) { ctx.appendLogEntry(open, text, [], src); return; }
  const persistence = ctx.getPersistence();
  if (!persistence) return;
  const doc = new ctx.Y.Doc();
  await persistence.bindState(mapId, doc);
  ctx.appendLogEntry(doc, text, [], src);
  await persistence.provider.storeUpdate(mapId, ctx.Y.encodeStateAsUpdate(doc));
  const { name } = ctx.serializeDoc(doc);
  doc.destroy();
  ctx.stmtUpdate.run(name || 'untitled', new Date().toISOString(), 1, mapId);
};
