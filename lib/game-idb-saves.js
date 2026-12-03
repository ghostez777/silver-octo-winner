/**
 * GameHub IndexedDB saves
 * -----------------------
 * Many games (Unity, Balatro/LÖVE, emulators, Godot ...) keep their progress
 * in IndexedDB instead of localStorage. The in-game bridge reports every
 * IndexedDB write to the hub; this module remembers which records belong to
 * which game, copies them into the game's autosave and writes them back
 * before the game starts on another device.
 *
 * All games share one website origin, so only records a game actually wrote
 * are saved for it. For Emscripten file systems (keys that are file paths) the
 * whole game folder is saved so older progress files are included too.
 */
(function () {
  "use strict";

  const TRACK_PREFIX = "gamehub-idb-";
  const MAX_TOTAL_BYTES = 1.5 * 1024 * 1024;
  const MAX_RECORD_BYTES = 1024 * 1024;
  const MAX_TRACKED = 400;
  const SKIP_DB = /cache|firebase|supabase|workbox|keyval-store/i;

  /* ----------------------------- encoding ------------------------------- */

  function toBase64(bytes) {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function fromBase64(text) {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  const TYPED = ["Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array",
    "Int32Array", "Uint32Array", "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array"];

  // Returns a JSON-safe copy. size.bytes is increased by the binary size.
  function encode(value, size, depth = 0) {
    if (depth > 40) throw new Error("Value nested too deeply");
    if (value === null || typeof value === "boolean" || typeof value === "string") {
      if (typeof value === "string") size.bytes += value.length;
      return value;
    }
    if (typeof value === "number") {
      if (Number.isFinite(value)) return value;
      return { __gh: "num", v: String(value) };
    }
    if (typeof value === "undefined") return { __gh: "undef" };
    if (typeof value === "bigint") return { __gh: "bigint", v: value.toString() };
    if (value instanceof Date) return { __gh: "date", v: value.getTime() };
    if (value instanceof ArrayBuffer) {
      size.bytes += value.byteLength;
      return { __gh: "ab", b: toBase64(new Uint8Array(value)) };
    }
    if (ArrayBuffer.isView(value)) {
      const name = value.constructor && value.constructor.name;
      size.bytes += value.byteLength;
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      if (name === "DataView") return { __gh: "dv", b: toBase64(bytes) };
      return { __gh: "ta", t: TYPED.includes(name) ? name : "Uint8Array", b: toBase64(bytes) };
    }
    if (typeof Blob !== "undefined" && value instanceof Blob) {
      throw new Error("Blob values are not supported");
    }
    if (Array.isArray(value)) return value.map((item) => encode(item, size, depth + 1));
    if (value instanceof Map) {
      return { __gh: "map", v: [...value.entries()].map(([k, v]) => [encode(k, size, depth + 1), encode(v, size, depth + 1)]) };
    }
    if (value instanceof Set) return { __gh: "set", v: [...value].map((v) => encode(v, size, depth + 1)) };
    if (typeof value === "object") {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        if (typeof v === "function") continue;
        out[k] = encode(v, size, depth + 1);
      }
      if (out.__gh !== undefined) return { __gh: "obj", v: out };
      return out;
    }
    return null;
  }

  function decode(value) {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(decode);
    switch (value.__gh) {
      case "num": return Number(value.v);
      case "undef": return undefined;
      case "bigint": return typeof BigInt === "function" ? BigInt(value.v) : Number(value.v);
      case "date": return new Date(value.v);
      case "ab": return fromBase64(value.b).buffer;
      case "dv": return new DataView(fromBase64(value.b).buffer);
      case "ta": {
        const bytes = fromBase64(value.b);
        const Ctor = (TYPED.includes(value.t) && window[value.t]) || Uint8Array;
        if (Ctor === Uint8Array) return bytes;
        return new Ctor(bytes.buffer, 0, bytes.byteLength / Ctor.BYTES_PER_ELEMENT);
      }
      case "map": return new Map(value.v.map(([k, v]) => [decode(k), decode(v)]));
      case "set": return new Set(value.v.map(decode));
      case "obj": {
        const out = {};
        for (const [k, v] of Object.entries(value.v)) out[k] = decode(v);
        return out;
      }
      default: {
        const out = {};
        for (const [k, v] of Object.entries(value)) out[k] = decode(v);
        return out;
      }
    }
  }

  /* ------------------------------ tracking ------------------------------ */

  function readTracked(gameId) {
    try {
      const list = JSON.parse(localStorage.getItem(TRACK_PREFIX + gameId) || "[]");
      return Array.isArray(list) ? list : [];
    } catch (_) {
      return [];
    }
  }

  function writeTracked(gameId, list) {
    try {
      localStorage.setItem(TRACK_PREFIX + gameId, JSON.stringify(list.slice(-MAX_TRACKED)));
    } catch (error) {
      console.warn("[GameHub Save] Could not remember IndexedDB records:", error);
    }
  }

  // Path keys from Emscripten file systems are tracked by game folder.
  function trackingEntry(db, store, key) {
    if (typeof key === "string" && key.startsWith("/")) {
      const base = key.startsWith(db + "/") ? db : "";
      const rest = key.slice(base.length).split("/").filter(Boolean);
      if (rest.length > 1) {
        return { db, store, prefix: base + "/" + rest[0] };
      }
    }
    return { db, store, key: encode(key, { bytes: 0 }) };
  }

  function sameEntry(a, b) {
    return a.db === b.db && a.store === b.store &&
      JSON.stringify(a.prefix === undefined ? a.key : null) === JSON.stringify(b.prefix === undefined ? b.key : null) &&
      a.prefix === b.prefix;
  }

  function track(gameId, db, store, key) {
    if (!gameId || !db || !store || SKIP_DB.test(db)) return;
    let entry;
    try {
      entry = trackingEntry(String(db), String(store), key);
    } catch (_) {
      return;
    }
    const list = readTracked(gameId);
    if (list.some((item) => sameEntry(item, entry))) return;
    list.push(entry);
    writeTracked(gameId, list);
  }

  /* ---------------------------- IDB helpers ----------------------------- */

  const req = (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  function openExisting(name) {
    return new Promise((resolve) => {
      let created = false;
      const request = indexedDB.open(name);
      request.onupgradeneeded = () => { created = true; };
      request.onsuccess = () => {
        const db = request.result;
        if (created) {
          // It did not exist before; remove the empty database again.
          db.close();
          try { indexedDB.deleteDatabase(name); } catch (_) {}
          resolve(null);
        } else resolve(db);
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    });
  }

  function storeMeta(store) {
    return {
      keyPath: store.keyPath,
      autoIncrement: store.autoIncrement,
      indexes: [...store.indexNames].map((name) => {
        const index = store.index(name);
        return { name, keyPath: index.keyPath, unique: index.unique, multiEntry: index.multiEntry };
      })
    };
  }

  /* ------------------------------ snapshot ------------------------------ */

  async function snapshot(gameId) {
    if (!window.indexedDB) return null;
    const tracked = readTracked(gameId);
    if (!tracked.length) return null;

    const byDb = new Map();
    for (const entry of tracked) {
      if (!byDb.has(entry.db)) byDb.set(entry.db, []);
      byDb.get(entry.db).push(entry);
    }

    const size = { bytes: 0 };
    const result = { version: 1, tracked, dbs: {} };
    let skipped = 0;

    for (const [dbName, entries] of byDb) {
      const db = await openExisting(dbName);
      if (!db) continue;
      try {
        const info = { version: db.version, stores: {} };
        const storeNames = [...db.objectStoreNames];
        if (!storeNames.length) continue;
        const tx = db.transaction(storeNames, "readonly");
        for (const name of storeNames) info.stores[name] = { ...storeMeta(tx.objectStore(name)), records: [] };

        for (const entry of entries) {
          if (!info.stores[entry.store]) continue;
          const store = tx.objectStore(entry.store);
          const out = info.stores[entry.store].records;
          const seen = new Set(out.map((r) => JSON.stringify(r.k)));
          const add = (key, value) => {
            const local = { bytes: 0 };
            let record;
            try {
              record = { k: encode(key, local), v: encode(value, local) };
            } catch (_) {
              skipped++;
              return;
            }
            const id = JSON.stringify(record.k);
            if (seen.has(id)) return;
            if (local.bytes > MAX_RECORD_BYTES || size.bytes + local.bytes > MAX_TOTAL_BYTES) {
              skipped++;
              return;
            }
            seen.add(id);
            size.bytes += local.bytes;
            out.push(record);
          };

          if (entry.prefix !== undefined) {
            // Parent folders first, so file systems can rebuild their tree.
            const parts = entry.prefix.split("/").filter(Boolean);
            for (let i = 1; i <= parts.length; i++) {
              const dir = "/" + parts.slice(0, i).join("/");
              const value = await req(store.get(dir));
              if (value !== undefined) add(dir, value);
            }
            const range = IDBKeyRange.bound(entry.prefix + "/", entry.prefix + "/\uffff");
            const keys = await req(store.getAllKeys(range));
            const values = await req(store.getAll(range));
            keys.forEach((key, i) => add(key, values[i]));
          } else {
            const key = decode(entry.key);
            const value = await req(store.get(key));
            if (value !== undefined) add(key, value);
          }
        }

        result.dbs[dbName] = info;
      } catch (error) {
        console.warn("[GameHub Save] Could not read IndexedDB", dbName, error);
      } finally {
        db.close();
      }
    }

    if (skipped) console.warn("[GameHub Save] Skipped", skipped, "IndexedDB records that were too large.");
    const hasRecords = Object.values(result.dbs).some((db) =>
      Object.values(db.stores).some((store) => store.records.length));
    return hasRecords ? result : null;
  }

  /* ------------------------------ restore ------------------------------- */

  function openForRestore(name, info) {
    return new Promise((resolve, reject) => {
      const first = indexedDB.open(name);
      let createdNow = false;
      first.onupgradeneeded = () => {
        // New database: create it with the saved structure and version.
        createdNow = true;
        first.transaction.abort();
      };
      first.onerror = () => {
        if (createdNow) return openWith(info.version || 1);
        reject(first.error);
      };
      first.onsuccess = () => {
        const db = first.result;
        const missing = Object.keys(info.stores).filter((s) => !db.objectStoreNames.contains(s));
        if (!missing.length) return resolve(db);
        const next = db.version + 1;
        db.close();
        openWith(next);
      };

      function openWith(version) {
        const request = indexedDB.open(name, Math.max(1, version));
        request.onupgradeneeded = () => {
          const db = request.result;
          for (const [storeName, meta] of Object.entries(info.stores)) {
            if (db.objectStoreNames.contains(storeName)) continue;
            const options = {};
            if (meta.keyPath !== null && meta.keyPath !== undefined) options.keyPath = meta.keyPath;
            if (meta.autoIncrement) options.autoIncrement = true;
            const store = db.createObjectStore(storeName, options);
            for (const index of meta.indexes || []) {
              try {
                store.createIndex(index.name, index.keyPath, { unique: index.unique, multiEntry: index.multiEntry });
              } catch (_) {}
            }
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error("Database is in use"));
      }
    });
  }

  async function restore(gameId, data) {
    if (!window.indexedDB || !data || !data.dbs) return false;
    let restored = 0;
    for (const [dbName, info] of Object.entries(data.dbs)) {
      if (!info || !info.stores) continue;
      try {
        const db = await openForRestore(dbName, info);
        try {
          const names = Object.keys(info.stores).filter((s) => db.objectStoreNames.contains(s) && info.stores[s].records.length);
          if (!names.length) continue;
          await new Promise((resolve, reject) => {
            const tx = db.transaction(names, "readwrite");
            for (const name of names) {
              const store = tx.objectStore(name);
              const inline = store.keyPath !== null;
              for (const record of info.stores[name].records) {
                try {
                  const value = decode(record.v);
                  if (inline) store.put(value);
                  else store.put(value, decode(record.k));
                  restored++;
                } catch (error) {
                  console.warn("[GameHub Save] Could not restore IndexedDB record", error);
                }
              }
            }
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
          });
        } finally {
          db.close();
        }
      } catch (error) {
        console.warn("[GameHub Save] Could not restore IndexedDB", dbName, error);
      }
    }

    // Remember the restored records so this device keeps saving them.
    if (Array.isArray(data.tracked)) {
      const list = readTracked(gameId);
      for (const entry of data.tracked) {
        if (entry && entry.db && entry.store && !list.some((item) => sameEntry(item, entry))) list.push(entry);
      }
      writeTracked(gameId, list);
    }
    if (restored) console.log("[GameHub Save] Restored", restored, "IndexedDB records for", gameId);
    return restored > 0;
  }

  window.GameHubIDBSaves = { track, snapshot, restore, encode, decode };
})();
