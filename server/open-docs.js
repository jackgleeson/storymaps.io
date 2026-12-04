// Maps that are open in a browser are held in memory by y-websocket. It puts a map in its list
// as soon as someone connects, and fills it from disk a moment later, without waiting. Read in
// that moment, the map looks empty. This remembers the load of each map, so a reader can wait.

const loads = new WeakMap();

// Call once with the persistence y-websocket uses, before any map is opened
export const watchLoads = (persistence) => {
  if (!persistence || persistence.watched) return;
  const bindState = persistence.bindState;
  persistence.bindState = (name, doc) => {
    const load = Promise.resolve(bindState(name, doc));
    // A failed load is reported by y-websocket; a reader carries on with what there is
    loads.set(doc, load.catch(() => {}));
    return load;
  };
  persistence.watched = true;
};

// The open map with this ID, once its content has loaded, or undefined when it is not open
export const openDoc = async (docs, mapId) => {
  const doc = docs.get(mapId);
  if (!doc) return undefined;
  await loads.get(doc);
  // Closed while it loaded: read it from disk instead
  return docs.get(mapId) === doc ? doc : undefined;
};
