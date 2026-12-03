(function () {
  "use strict";

  const parent = window.parent;
  const gameId = document.documentElement.dataset.gamehubGameId || "unknown-game";
  let timer = null;
  let lastSerialized = "";
  let saving = false;

  const excluded = (key) =>
    !key ||
    key.startsWith("gamehub-") ||
    key.startsWith("sb-") ||
    key.startsWith("game-save-");

  function snapshot() {
    const storage = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (excluded(key)) continue;
      const value = localStorage.getItem(key);
      if (value !== null) storage[key] = value;
    }
    return storage;
  }

  function queueSave() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        const storage = snapshot();
        const serialized = JSON.stringify(storage);
        if (serialized === lastSerialized && !forceNext) return;
        if (saving) {
          queueSave();
          return;
        }
        forceNext = false;
        lastSerialized = serialized;
        saving = true;
        parent.postMessage({
          type: "gamehub-storage-save",
          gameId,
          storage
        }, location.origin);
        setTimeout(() => { saving = false; }, 2500);
      } catch (error) {
        console.warn("[GameHub Save] Could not send autosave:", error);
      }
    }, 1500);
  }

  const originalSetItem = Storage.prototype.setItem;
  const originalRemoveItem = Storage.prototype.removeItem;
  const originalClear = Storage.prototype.clear;

  Storage.prototype.setItem = function (key, value) {
    const result = originalSetItem.call(this, key, value);
    if (!excluded(String(key))) queueSave();
    return result;
  };

  Storage.prototype.removeItem = function (key) {
    const result = originalRemoveItem.call(this, key);
    if (!excluded(String(key))) queueSave();
    return result;
  };

  Storage.prototype.clear = function () {
    const result = originalClear.call(this);
    queueSave();
    return result;
  };

  // IndexedDB: tell the hub which records this game writes, then save.
  let forceNext = false;
  if (window.IDBObjectStore && !IDBObjectStore.prototype.__gamehubWrapped) {
    IDBObjectStore.prototype.__gamehubWrapped = true;
    const wrap = (method) => {
      const original = IDBObjectStore.prototype[method];
      if (typeof original !== "function") return;
      IDBObjectStore.prototype[method] = function () {
        const request = original.apply(this, arguments);
        try {
          const store = this;
          const dbName = store.transaction && store.transaction.db && store.transaction.db.name;
          const storeName = store.name;
          request.addEventListener("success", () => {
            try {
              parent.postMessage({
                type: "gamehub-idb-touch",
                gameId,
                db: dbName,
                store: storeName,
                key: request.result
              }, location.origin);
            } catch (_) {}
            forceNext = true;
            queueSave();
          });
        } catch (_) {}
        return request;
      };
    };
    wrap("put");
    wrap("add");
  }

  const saveNow = () => {
    try {
      const storage = snapshot();
      const serialized = JSON.stringify(storage);
      if (serialized === lastSerialized && !forceNext) return;
      forceNext = false;
      lastSerialized = serialized;
      parent.postMessage({
        type: "gamehub-storage-save",
        gameId,
        storage
      }, location.origin);
    } catch (_) {}
  };

  window.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveNow();
  });
  window.addEventListener("pagehide", saveNow);

  console.log("[GameHub Save] Autosave bridge active for", gameId);
})();