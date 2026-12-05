/* Trinetra Investigation Tools — MAC, Geo/Lat-Long, Sugam Route, Toll Plaza, Google Export & Tipline Pure Logic */
var TRN_GEONET = (function () {
  'use strict';

  function cleanStr(v) {
    return String(v == null ? '' : v).trim();
  }

  function parseMac(raw) {
    var hex = String(raw || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    if (hex.length !== 12) return null;
    var first = parseInt(hex.slice(0, 2), 16);
    var colon = hex.match(/.{2}/g).join(':');
    return {
      raw: cleanStr(raw),
      colon: colon,
      hex: hex,
      oui: hex.slice(0, 6),
      isMulticast: (first & 0x01) !== 0,
      isLocallyAdministered: (first & 0x02) !== 0,
      isBroadcast: hex === 'FFFFFFFFFFFF'
    };
  }

  function haversineKm(lat1, lon1, lat2, lon2) {
    var R = 6371.0088;
    var toRad = Math.PI / 180;
    var dLat = (lat2 - lat1) * toRad;
    var dLon = (lon2 - lon1) * toRad;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function dmsToDecimal(deg, min, sec, dir) {
    var val = Math.abs(Number(deg)) + (Number(min || 0) / 60) + (Number(sec || 0) / 3600);
    var d = String(dir || '').toUpperCase();
    if (d === 'S' || d === 'W') val = -val;
    return val;
  }

  function parseCoordinates(text) {
    var lines = String(text || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
    var pts = [];
    lines.forEach(function (line, idx) {
      var dms = /(\d{1,3})[°\s]+(\d{1,2})['′\s]+(\d{1,2}(?:\.\d+)?)["″\s]*([NS])\s*[,;\s]+(\d{1,3})[°\s]+(\d{1,2})['′\s]+(\d{1,2}(?:\.\d+)?)["″\s]*([EW])/i.exec(line);
      if (dms) {
        var lat = dmsToDecimal(dms[1], dms[2], dms[3], dms[4]);
        var lon = dmsToDecimal(dms[5], dms[6], dms[7], dms[8]);
        pts.push({ lat: lat, lon: lon, label: 'Point #' + (idx + 1), time: '' });
        return;
      }
      var dec = /(-?\d{1,2}\.\d{3,})\s*[,;\s\t]+\s*(-?\d{1,3}\.\d{3,})(?:\s*[,;\t|]+\s*(.*))?/.exec(line);
      if (dec) {
        var la = parseFloat(dec[1]), lo = parseFloat(dec[2]);
        if (la >= -90 && la <= 90 && lo >= -180 && lo <= 180) {
          var rest = (dec[3] || '').trim();
          pts.push({ lat: la, lon: lo, label: rest || ('Point #' + (pts.length + 1)), time: '' });
        }
      }
    });
    var totalKm = 0;
    for (var i = 1; i < pts.length; i++) {
      totalKm += haversineKm(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
    }
    return { points: pts, totalKm: totalKm };
  }

  function analyzeRoute(waypoints) {
    var pts = (waypoints || []).filter(function (w) { return isFinite(w.lat) && isFinite(w.lon); });
    var legs = [];
    var totalKm = 0;
    var impossibleCount = 0;
    for (var i = 1; i < pts.length; i++) {
      var a = pts[i - 1], b = pts[i];
      var km = haversineKm(a.lat, a.lon, b.lat, b.lon);
      totalKm += km;
      var hours = null, speedKmh = null, flag = 'OK';
      if (a.time && b.time) {
        var t1 = Date.parse(a.time), t2 = Date.parse(b.time);
        if (isFinite(t1) && isFinite(t2) && t2 > t1) {
          hours = (t2 - t1) / 3600000;
          speedKmh = km / hours;
          if (speedKmh > 140) { flag = speedKmh > 900 ? 'IMPOSSIBLE_AIR' : 'HIGH_SPEED_ROAD'; impossibleCount++; }
        }
      }
      legs.push({
        from: a.label || ('#' + i),
        to: b.label || ('#' + (i + 1)),
        km: km,
        hours: hours,
        speedKmh: speedKmh,
        flag: flag
      });
    }
    return { points: pts, legs: legs, totalKm: totalKm, impossibleCount: impossibleCount };
  }

  function parseGoogleExport(text) {
    var raw = cleanStr(text);
    var ips = {}, phones = {}, emails = {}, locations = [];
    var ids = typeof TRN_FINANCE !== 'undefined' ? TRN_FINANCE.extractIdentifiers(raw) : { phones: [], ifscs: [], upis: [] };
    ids.phones.forEach(function (p) { phones[p] = true; });

    var m;
    var reIp = /\b((?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3})\b/g;
    while ((m = reIp.exec(raw)) !== null) ips[m[1]] = true;

    var reEm = /\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/g;
    while ((m = reEm.exec(raw)) !== null) emails[m[1].toLowerCase()] = true;

    if (raw.charAt(0) === '{' || raw.charAt(0) === '[') {
      try {
        var obj = JSON.parse(raw);
        var list = Array.isArray(obj) ? obj : (obj.locations || obj.semanticSegments || []);
        if (Array.isArray(list)) {
          list.slice(0, 500).forEach(function (item) {
            if (item && item.latitudeE7 != null && item.longitudeE7 != null) {
              locations.push({
                lat: item.latitudeE7 / 1e7,
                lon: item.longitudeE7 / 1e7,
                time: item.timestamp || '',
                label: 'Takeout Fix'
              });
            } else if (item && item.lat != null && item.lng != null) {
              locations.push({ lat: Number(item.lat), lon: Number(item.lng), time: item.time || '', label: 'Fix' });
            }
          });
        }
      } catch (e) {}
    }

    return {
      ips: Object.keys(ips),
      phones: Object.keys(phones),
      emails: Object.keys(emails),
      locations: locations
    };
  }

  function utcToIst(isoOrStr) {
    var d = new Date(isoOrStr);
    if (isNaN(d)) return '';
    var ist = new Date(d.getTime() + (5 * 60 + 30) * 60000);
    return ist.toISOString().replace('T', ' ').slice(0, 19) + ' IST';
  }

  function parseCyberTipline(text) {
    var raw = String(text || '');
    var reportIds = {}, ips = {}, emails = {}, phones = {}, hashes = {}, timestamps = [];
    var m;

    var reRep = /\b(?:Report\s*ID|CyberTipline\s*ID|NCMEC\s*ID)\s*[:#\-]?\s*(\d{6,12})\b/gi;
    while ((m = reRep.exec(raw)) !== null) reportIds[m[1]] = true;

    var reIp = /\b((?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3})\b/g;
    while ((m = reIp.exec(raw)) !== null) ips[m[1]] = true;

    var reEm = /\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/g;
    while ((m = reEm.exec(raw)) !== null) emails[m[1].toLowerCase()] = true;

    var rePh = /(?:\+91[\s\-]?)?\b([6-9]\d{9})\b/g;
    while ((m = rePh.exec(raw)) !== null) phones[m[1]] = true;

    var reHash = /\b([a-fA-F0-9]{32}|[a-fA-F0-9]{64})\b/g;
    while ((m = reHash.exec(raw)) !== null) hashes[m[1].toLowerCase()] = true;

    var reTs = /\b(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)\b/g;
    while ((m = reTs.exec(raw)) !== null) {
      var utc = m[1];
      timestamps.push({ utc: utc, ist: utcToIst(utc.indexOf('Z') === -1 ? utc + 'Z' : utc) });
    }

    return {
      reportIds: Object.keys(reportIds),
      ips: Object.keys(ips),
      emails: Object.keys(emails),
      phones: Object.keys(phones),
      hashes: Object.keys(hashes),
      timestamps: timestamps.slice(0, 100)
    };
  }

  return {
    parseMac: parseMac,
    haversineKm: haversineKm,
    parseCoordinates: parseCoordinates,
    analyzeRoute: analyzeRoute,
    parseGoogleExport: parseGoogleExport,
    parseCyberTipline: parseCyberTipline,
    utcToIst: utcToIst
  };
})();
