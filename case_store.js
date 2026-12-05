/**
 * TRN_CASESTORE: the officer's cases, accused, files and CDR records, kept in this browser (IndexedDB).
 * Nothing in here is sent to the server.
 *
 * One database per officer (named after the client code), so two officers sharing a station PC never see each other's
 * cases. Model (decided by the owner 2026-12-04, combining the Android CDR Analyzer, i9 and CDR 2.0):
 *   case 1-N accused (name, category, photo, own phone numbers / IMEIs / aliases)
 *   case 1-N file (CDR); a file belongs to one accused, or to the case ("case level") when accusedId is null
 *   file 1-1 records (the parsed rows). Records never carry a case or accused: re-assigning a file is one field.
 */
var TRN_CASESTORE = (function () {
  'use strict';
  var VERSION = 1, db = null, dbName = '';

  function open(officerKey) {
    var name = 'trinetra_cases_' + String(officerKey || 'local').replace(/[^A-Za-z0-9_-]/g, '_');
    if (db && dbName === name) return Promise.resolve(db);
    if (db) { db.close(); db = null; }
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === 'undefined') { reject(new Error('This browser has no IndexedDB: cases cannot be stored.')); return; }
      var req = indexedDB.open(name, VERSION);
      req.onupgradeneeded = function () {
        var d = req.result;
        if (!d.objectStoreNames.contains('cases')) d.createObjectStore('cases', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('accused')) d.createObjectStore('accused', { keyPath: 'id' }).createIndex('caseId', 'caseId');
        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'id' }).createIndex('caseId', 'caseId');
        if (!d.objectStoreNames.contains('records')) d.createObjectStore('records', { keyPath: 'fileId' });
      };
      req.onsuccess = function () { db = req.result; dbName = name; resolve(db); };
      req.onerror = function () { reject(req.error || new Error('Could not open the case store.')); };
      req.onblocked = function () { reject(new Error('The case store is open in another tab with an older version: close the other Trinetra tabs.')); };
    });
  }
  function tx(stores, mode, fn) {
    return new Promise(function (resolve, reject) {
      var t = db.transaction(stores, mode), out;
      t.oncomplete = function () { resolve(out); };
      t.onerror = function () { reject(t.error); };
      t.onabort = function () { reject(t.error || new Error('Storage aborted (is the disk full?)')); };
      out = fn(t);
    });
  }
  function reqP(r) { return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }
  function uid(prefix) {
    var a = new Uint8Array(8); (self.crypto || window.crypto).getRandomValues(a);
    return prefix + '_' + Date.now().toString(36) + Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  function all(store, index, key) {
    return tx([store], 'readonly', function (t) {
      var s = t.objectStore(store), r = index ? s.index(index).getAll(key) : s.getAll();
      var box = { v: [] }; r.onsuccess = function () { box.v = r.result; }; return box;
    }).then(function (b) { return b.v; });
  }
  function getOne(store, key) {
    return tx([store], 'readonly', function (t) { var r = t.objectStore(store).get(key), box = {}; r.onsuccess = function () { box.v = r.result; }; return box; })
      .then(function (b) { return b.v; });
  }
  function put(store, obj) { return tx([store], 'readwrite', function (t) { t.objectStore(store).put(obj); return obj; }); }

  // ---- cases
  function listCases() { return all('cases').then(function (l) { return l.sort(function (a, b) { return (b.updated || 0) - (a.updated || 0); }); }); }
  function saveCase(c) {
    c.id = c.id || uid('case'); c.created = c.created || Date.now(); c.updated = Date.now();
    return put('cases', c);
  }
  function touchCase(id) { return getOne('cases', id).then(function (c) { if (c) { c.updated = Date.now(); return put('cases', c); } }); }
  function deleteCase(id) {
    return Promise.all([all('accused', 'caseId', id), all('files', 'caseId', id)]).then(function (r) {
      return tx(['cases', 'accused', 'files', 'records'], 'readwrite', function (t) {
        t.objectStore('cases').delete(id);
        r[0].forEach(function (a) { t.objectStore('accused').delete(a.id); });
        r[1].forEach(function (f) { t.objectStore('files').delete(f.id); t.objectStore('records').delete(f.id); });
      });
    });
  }

  // ---- accused
  function listAccused(caseId) { return all('accused', 'caseId', caseId).then(function (l) { return l.sort(function (a, b) { return a.created - b.created; }); }); }
  function saveAccused(a) { a.id = a.id || uid('acc'); a.created = a.created || Date.now(); return put('accused', a).then(function (x) { touchCase(a.caseId); return x; }); }
  /** Deletes an accused; their files move to the case level (documents are never deleted with a person). */
  function deleteAccused(id) {
    return getOne('accused', id).then(function (a) {
      if (!a) return;
      return all('files', 'caseId', a.caseId).then(function (files) {
        return tx(['accused', 'files'], 'readwrite', function (t) {
          files.filter(function (f) { return f.accusedId === id; }).forEach(function (f) { f.accusedId = null; t.objectStore('files').put(f); });
          t.objectStore('accused').delete(id);
        });
      });
    });
  }

  // ---- files and records
  function listFiles(caseId) { return all('files', 'caseId', caseId).then(function (l) { return l.sort(function (a, b) { return a.imported - b.imported; }); }); }
  function addFile(meta, records) {
    meta.id = meta.id || uid('file'); meta.imported = meta.imported || Date.now();
    return tx(['files', 'records'], 'readwrite', function (t) {
      t.objectStore('files').put(meta);
      t.objectStore('records').put({ fileId: meta.id, recs: records });
      return meta;
    }).then(function (m) { touchCase(meta.caseId); return m; });
  }
  function saveFile(meta) { return put('files', meta); }
  /** Moves a file to another accused (or to case level with accusedId null), optionally in another case. */
  function assignFile(fileId, caseId, accusedId) {
    return getOne('files', fileId).then(function (f) {
      if (!f) throw new Error('File not found.');
      f.caseId = caseId; f.accusedId = accusedId || null;
      return put('files', f);
    });
  }
  function deleteFile(fileId) {
    return tx(['files', 'records'], 'readwrite', function (t) { t.objectStore('files').delete(fileId); t.objectStore('records').delete(fileId); });
  }
  var recCache = {};
  function getRecords(fileId) {
    if (recCache[fileId]) return Promise.resolve(recCache[fileId]);
    return getOne('records', fileId).then(function (r) {
      var recs = r ? r.recs : [];
      recCache = {}; recCache[fileId] = recs; // keep one file hot; larger sets are re-read
      return recs;
    });
  }
  function getRecordsMany(fileIds) {
    return tx(['records'], 'readonly', function (t) {
      var s = t.objectStore('records'), box = {};
      fileIds.forEach(function (id) { var r = s.get(id); r.onsuccess = function () { box[id] = r.result ? r.result.recs : []; }; });
      return box;
    });
  }

  // ---- backup: one case as a single gzip file the officer keeps or moves to another PC
  function gzip(text) {
    var bytes = new TextEncoder().encode(text);
    if (typeof CompressionStream === 'undefined') return Promise.resolve(new Blob([bytes], { type: 'application/json' }));
    return new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
  }
  function gunzip(blob) {
    return blob.slice(0, 2).arrayBuffer().then(function (head) {
      var h = new Uint8Array(head);
      if (h[0] === 0x1f && h[1] === 0x8b) return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text();
      return blob.text();
    });
  }
  function exportCase(caseId) {
    return Promise.all([getOne('cases', caseId), listAccused(caseId), listFiles(caseId)]).then(function (r) {
      return getRecordsMany(r[2].map(function (f) { return f.id; })).then(function (recs) {
        var doc = { format: 'trinetra-case', version: 1, exported: new Date().toISOString(), case: r[0], accused: r[1], files: r[2], records: recs };
        return gzip(JSON.stringify(doc));
      });
    });
  }
  /** Imports a case backup. Ids are re-issued so importing twice gives two independent copies. */
  function importCase(blob) {
    return gunzip(blob).then(function (text) {
      var doc = JSON.parse(text);
      if (!doc || doc.format !== 'trinetra-case' || !doc.case) throw new Error('This is not a Trinetra case backup.');
      var caseId = uid('case'), accMap = {};
      var c = doc.case; c.id = caseId; c.name = c.name + ' (imported)'; c.updated = Date.now();
      return tx(['cases', 'accused', 'files', 'records'], 'readwrite', function (t) {
        t.objectStore('cases').put(c);
        (doc.accused || []).forEach(function (a) { var nid = uid('acc'); accMap[a.id] = nid; a.id = nid; a.caseId = caseId; t.objectStore('accused').put(a); });
        (doc.files || []).forEach(function (f) {
          var old = f.id, nid = uid('file');
          f.id = nid; f.caseId = caseId; f.accusedId = f.accusedId ? (accMap[f.accusedId] || null) : null;
          t.objectStore('files').put(f);
          t.objectStore('records').put({ fileId: nid, recs: (doc.records || {})[old] || [] });
        });
        return c;
      });
    });
  }

  function sha256(buf) {
    var c = self.crypto || window.crypto;
    if (!c || !c.subtle) return Promise.resolve('');
    return c.subtle.digest('SHA-256', buf).then(function (h) { return Array.prototype.map.call(new Uint8Array(h), function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); });
  }
  function estimate() {
    return navigator.storage && navigator.storage.estimate ? navigator.storage.estimate() : Promise.resolve(null);
  }
  function persist() {
    return navigator.storage && navigator.storage.persist ? navigator.storage.persist() : Promise.resolve(false);
  }

  return {
    open: open, listCases: listCases, saveCase: saveCase, deleteCase: deleteCase, getCase: function (id) { return getOne('cases', id); },
    listAccused: listAccused, saveAccused: saveAccused, deleteAccused: deleteAccused,
    listFiles: listFiles, addFile: addFile, saveFile: saveFile, assignFile: assignFile, deleteFile: deleteFile,
    getRecords: getRecords, getRecordsMany: getRecordsMany,
    exportCase: exportCase, importCase: importCase, sha256: sha256, estimate: estimate, persist: persist
  };
})();
