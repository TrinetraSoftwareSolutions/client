/* Trinetra Investigation Tools — Telecom, CDR, IPDR, MNI Graph & IMEI Pure Logic (No DOM / No Network) */
var TRN_TELECOM = (function () {
  'use strict';

  function cleanStr(v) {
    return String(v == null ? '' : v).trim();
  }

  function digitsOnly(v) {
    return String(v == null ? '' : v).replace(/\D/g, '');
  }

  function normPhone10(v) {
    var d = digitsOnly(v);
    if (d.length === 12 && d.indexOf('91') === 0) d = d.slice(2);
    if (d.length === 11 && d.indexOf('0') === 0) d = d.slice(1);
    return /^[6-9]\d{9}$/.test(d) ? d : '';
  }

  function detectDelimiter(lines) {
    var candidates = ['\t', ',', ';', '|'];
    var best = ',';
    var bestScore = -1;
    var sample = lines.slice(0, 15);
    candidates.forEach(function (sep) {
      var counts = sample.map(function (l) { return l.split(sep).length; }).filter(function (n) { return n > 1; });
      if (!counts.length) return;
      var avg = counts.reduce(function (a, b) { return a + b; }, 0) / counts.length;
      if (avg > bestScore) {
        bestScore = avg;
        best = sep;
      }
    });
    return best;
  }

  function splitCsvLine(line, sep) {
    if (sep !== ',') {
      return line.split(sep).map(function (s) { return s.replace(/^"(.*)"$/, '$1').trim(); });
    }
    var out = [];
    var cur = '';
    var inQ = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      if (ch === '"') {
        if (inQ && line.charAt(i + 1) === '"') { cur += '"'; i++; }
        else inQ = !inQ;
      } else if (ch === sep && !inQ) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  }

  function parseDelimited(text) {
    var rawLines = String(text || '').replace(/\r\n?/g, '\n').split('\n').filter(function (l) { return l.trim() !== ''; });
    if (!rawLines.length) return { headers: [], rows: [], delimiter: ',' };
    var sep = detectDelimiter(rawLines);
    var parsed = rawLines.map(function (l) { return splitCsvLine(l, sep); });

    // Skip telecom preamble metadata lines until the widest header row
    var maxCols = 0;
    var headerIdx = 0;
    for (var i = 0; i < Math.min(parsed.length, 25); i++) {
      if (parsed[i].length > maxCols) {
        maxCols = parsed[i].length;
        headerIdx = i;
      }
    }
    var headers = parsed[headerIdx].map(function (h, idx) {
      return cleanStr(h) || ('col_' + (idx + 1));
    });
    var rows = [];
    for (var r = headerIdx + 1; r < parsed.length; r++) {
      var cells = parsed[r];
      if (cells.length < Math.max(2, Math.floor(headers.length / 2))) continue;
      var obj = {};
      for (var c = 0; c < headers.length; c++) {
        obj[headers[c]] = cells[c] != null ? cells[c] : '';
      }
      rows.push(obj);
    }
    return { headers: headers, rows: rows, delimiter: sep };
  }

  function findHeader(headers, patterns) {
    var norm = headers.map(function (h) { return h.toLowerCase().replace(/[^a-z0-9]/g, ''); });
    for (var p = 0; p < patterns.length; p++) {
      var pat = patterns[p];
      for (var i = 0; i < norm.length; i++) {
        if (pat.test(norm[i])) return headers[i];
      }
    }
    return '';
  }

  function parseDurationSec(v) {
    var s = cleanStr(v);
    if (!s) return 0;
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    var m = /^(\d+):(\d{1,2}):(\d{1,2})$/.exec(s);
    if (m) return parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseInt(m[3], 10);
    var m2 = /^(\d+):(\d{1,2})$/.exec(s);
    if (m2) return parseInt(m2[1], 10) * 60 + parseInt(m2[2], 10);
    return 0;
  }

  function extractHour(dtStr) {
    var m = /\b(\d{1,2}):(\d{2})(?::\d{2})?\b/.exec(String(dtStr || ''));
    if (!m) return null;
    var h = parseInt(m[1], 10);
    return (h >= 0 && h <= 23) ? h : null;
  }

  function parseCdr(text) {
    var tbl = parseDelimited(text);
    var H = tbl.headers;
    if (!H.length || !tbl.rows.length) {
      return { error: 'No tabular CDR/Tower-Dump rows detected.', records: [], summary: {} };
    }

    var colA = findHeader(H, [/^calling/, /^aparty/, /^msisdn$/, /^target/, /^mobile/, /^callingno/]);
    var colB = findHeader(H, [/^called/, /^bparty/, /^otherparty/, /^calledno/, /^tocall/]);
    var colType = findHeader(H, [/^calltype$/, /^type$/, /^toc$/, /^direction/, /^service/]);
    var colDt = findHeader(H, [/^datetime$/, /^timestamp$/, /^calldate/, /^start/, /^dateandtime/]);
    var colDate = findHeader(H, [/^date$/]);
    var colTime = findHeader(H, [/^time$/]);
    var colDur = findHeader(H, [/^dur/, /^duration/, /^calldur/, /^sec$/]);
    var colImei = findHeader(H, [/^imei/]);
    var colImsi = findHeader(H, [/^imsi/]);
    var colCell1 = findHeader(H, [/^firstcgi/, /^firstcell/, /^cgi/, /^cellid/, /^towerid/, /^lac/]);
    var colCell2 = findHeader(H, [/^lastcgi/, /^lastcell/]);
    var colRoam = findHeader(H, [/^roam/, /^circle/, /^operator/]);

    var records = [];
    var contactMap = {};
    var imeiMap = {};
    var cellMap = {};
    var typeCounts = { incoming: 0, outgoing: 0, sms: 0, other: 0 };
    var dayCalls = 0;
    var nightCalls = 0;
    var totalDuration = 0;
    var minTime = '';
    var maxTime = '';

    tbl.rows.forEach(function (row) {
      var aParty = cleanStr(colA ? row[colA] : '');
      var bPartyRaw = cleanStr(colB ? row[colB] : '');
      var bNorm = normPhone10(bPartyRaw) || bPartyRaw;
      var aNorm = normPhone10(aParty) || aParty;
      var dt = colDt ? cleanStr(row[colDt]) : [colDate ? cleanStr(row[colDate]) : '', colTime ? cleanStr(row[colTime]) : ''].filter(Boolean).join(' ');
      var ctype = cleanStr(colType ? row[colType] : '');
      var dur = parseDurationSec(colDur ? row[colDur] : '');
      var imei = digitsOnly(colImei ? row[colImei] : '');
      var imsi = digitsOnly(colImsi ? row[colImsi] : '');
      var cgi1 = cleanStr(colCell1 ? row[colCell1] : '');
      var cgi2 = cleanStr(colCell2 ? row[colCell2] : '');
      var roam = cleanStr(colRoam ? row[colRoam] : '');

      if (!aNorm && !bNorm && !cgi1 && !imei) return;

      var rec = {
        aParty: aNorm,
        bParty: bNorm,
        type: ctype,
        time: dt,
        durationSec: dur,
        imei: imei,
        imsi: imsi,
        cgi: cgi1,
        lastCgi: cgi2,
        roaming: roam
      };
      records.push(rec);

      totalDuration += dur;
      if (dt) {
        if (!minTime || dt < minTime) minTime = dt;
        if (!maxTime || dt > maxTime) maxTime = dt;
      }

      var tl = ctype.toLowerCase();
      if (/sms/.test(tl)) typeCounts.sms++;
      else if (/\bin\b|incom|mt|terminat/.test(tl)) typeCounts.incoming++;
      else if (/\bout\b|outgo|mo|originat/.test(tl)) typeCounts.outgoing++;
      else typeCounts.other++;

      var hr = extractHour(dt);
      var isNight = hr !== null && (hr >= 22 || hr < 6);
      if (hr !== null) {
        if (isNight) nightCalls++; else dayCalls++;
      }

      var contactKey = bNorm || aNorm;
      if (contactKey) {
        if (!contactMap[contactKey]) {
          contactMap[contactKey] = {
            number: contactKey,
            count: 0,
            incoming: 0,
            outgoing: 0,
            sms: 0,
            night: 0,
            durationSec: 0,
            firstSeen: dt,
            lastSeen: dt
          };
        }
        var cm = contactMap[contactKey];
        cm.count++;
        cm.durationSec += dur;
        if (/sms/.test(tl)) cm.sms++;
        else if (/\bin\b|incom|mt/.test(tl)) cm.incoming++;
        else if (/\bout\b|outgo|mo/.test(tl)) cm.outgoing++;
        if (isNight) cm.night++;
        if (dt && (!cm.firstSeen || dt < cm.firstSeen)) cm.firstSeen = dt;
        if (dt && (!cm.lastSeen || dt > cm.lastSeen)) cm.lastSeen = dt;
      }

      if (imei && imei.length >= 14) {
        if (!imeiMap[imei]) imeiMap[imei] = { imei: imei, count: 0, firstSeen: dt, lastSeen: dt, numbers: {} };
        imeiMap[imei].count++;
        if (aNorm) imeiMap[imei].numbers[aNorm] = true;
        if (dt && (!imeiMap[imei].firstSeen || dt < imeiMap[imei].firstSeen)) imeiMap[imei].firstSeen = dt;
        if (dt && (!imeiMap[imei].lastSeen || dt > imeiMap[imei].lastSeen)) imeiMap[imei].lastSeen = dt;
      }

      if (cgi1) {
        if (!cellMap[cgi1]) cellMap[cgi1] = { cgi: cgi1, count: 0, firstSeen: dt, lastSeen: dt, night: 0 };
        cellMap[cgi1].count++;
        if (isNight) cellMap[cgi1].night++;
        if (dt && (!cellMap[cgi1].firstSeen || dt < cellMap[cgi1].firstSeen)) cellMap[cgi1].firstSeen = dt;
        if (dt && (!cellMap[cgi1].lastSeen || dt > cellMap[cgi1].lastSeen)) cellMap[cgi1].lastSeen = dt;
      }
    });

    var topContacts = Object.keys(contactMap).map(function (k) { return contactMap[k]; })
      .sort(function (x, y) { return y.count - x.count || y.durationSec - x.durationSec; });

    var imeis = Object.keys(imeiMap).map(function (k) {
      var v = imeiMap[k];
      return {
        imei: v.imei,
        luhnValid: v.imei.length === 15 ? luhnCheck(v.imei) : null,
        count: v.count,
        firstSeen: v.firstSeen,
        lastSeen: v.lastSeen,
        numbers: Object.keys(v.numbers)
      };
    }).sort(function (x, y) { return y.count - x.count; });

    var topTowers = Object.keys(cellMap).map(function (k) { return cellMap[k]; })
      .sort(function (x, y) { return y.count - x.count; });

    return {
      headers: H,
      records: records,
      summary: {
        totalRecords: records.length,
        uniqueContacts: topContacts.length,
        uniqueImeis: imeis.length,
        uniqueTowers: topTowers.length,
        totalDurationSec: totalDuration,
        dayCalls: dayCalls,
        nightCalls: nightCalls,
        types: typeCounts,
        firstSeen: minTime,
        lastSeen: maxTime
      },
      topContacts: topContacts,
      imeis: imeis,
      topTowers: topTowers
    };
  }

  function findCommonNumbers(cdrAnalyses) {
    var numSets = {};
    (cdrAnalyses || []).forEach(function (item, idx) {
      var label = item.name || ('File #' + (idx + 1));
      var seenInFile = {};
      (item.topContacts || []).forEach(function (c) {
        if (!c.number || seenInFile[c.number]) return;
        seenInFile[c.number] = true;
        if (!numSets[c.number]) numSets[c.number] = { number: c.number, files: [], totalCalls: 0 };
        numSets[c.number].files.push(label);
        numSets[c.number].totalCalls += c.count;
      });
    });
    return Object.keys(numSets)
      .map(function (k) { return numSets[k]; })
      .filter(function (x) { return x.files.length >= 2; })
      .sort(function (a, b) { return b.files.length - a.files.length || b.totalCalls - a.totalCalls; });
  }

  function parseIpdr(text) {
    var tbl = parseDelimited(text);
    var H = tbl.headers;
    if (!H.length || !tbl.rows.length) {
      return { error: 'No tabular IPDR rows detected.', records: [], summary: {} };
    }
    var colMsisdn = findHeader(H, [/^msisdn/, /^mobile/, /^userid/, /^subscriber/, /^phone/]);
    var colSrcIp = findHeader(H, [/^sourceip/, /^srcip/, /^privateip/, /^natip/, /^ipaddress$/]);
    var colPubIp = findHeader(H, [/^publicip/, /^translatedip/, /^natpublic/]);
    var colDstIp = findHeader(H, [/^destip/, /^dstip/, /^remoteip/, /^serverip/]);
    var colDstPort = findHeader(H, [/^destport/, /^dstport/, /^remoteport/, /^port$/]);
    var colProto = findHeader(H, [/^proto/, /^protocol/]);
    var colStart = findHeader(H, [/^start/, /^timestamp/, /^datetime/, /^time$/]);
    var colBytes = findHeader(H, [/^totalbytes/, /^bytes/, /^volume/, /^downlink/, /^uplink/]);
    var colCgi = findHeader(H, [/^cgi/, /^cellid/]);

    var records = [];
    var dstIpMap = {};
    var portMap = {};
    var phoneSet = {};
    var totalBytes = 0;

    tbl.rows.forEach(function (row) {
      var msisdn = normPhone10(colMsisdn ? row[colMsisdn] : '') || cleanStr(colMsisdn ? row[colMsisdn] : '');
      var srcIp = cleanStr(colSrcIp ? row[colSrcIp] : '');
      var pubIp = cleanStr(colPubIp ? row[colPubIp] : '');
      var dstIp = cleanStr(colDstIp ? row[colDstIp] : '');
      var dstPort = cleanStr(colDstPort ? row[colDstPort] : '');
      var proto = cleanStr(colProto ? row[colProto] : '');
      var time = cleanStr(colStart ? row[colStart] : '');
      var bytes = parseInt(digitsOnly(colBytes ? row[colBytes] : '') || '0', 10) || 0;
      var cgi = cleanStr(colCgi ? row[colCgi] : '');

      if (!srcIp && !dstIp && !pubIp && !msisdn) return;
      totalBytes += bytes;
      if (normPhone10(msisdn)) phoneSet[normPhone10(msisdn)] = true;

      records.push({
        msisdn: msisdn,
        srcIp: srcIp,
        pubIp: pubIp,
        dstIp: dstIp,
        dstPort: dstPort,
        proto: proto,
        time: time,
        bytes: bytes,
        cgi: cgi
      });

      var trackIp = dstIp || pubIp || srcIp;
      if (trackIp) {
        if (!dstIpMap[trackIp]) dstIpMap[trackIp] = { ip: trackIp, sessions: 0, bytes: 0, ports: {} };
        dstIpMap[trackIp].sessions++;
        dstIpMap[trackIp].bytes += bytes;
        if (dstPort) dstIpMap[trackIp].ports[dstPort] = true;
      }
      if (dstPort) {
        portMap[dstPort] = (portMap[dstPort] || 0) + 1;
      }
    });

    var topIps = Object.keys(dstIpMap).map(function (k) {
      var v = dstIpMap[k];
      return { ip: v.ip, sessions: v.sessions, bytes: v.bytes, ports: Object.keys(v.ports) };
    }).sort(function (a, b) { return b.sessions - a.sessions; });

    var topPorts = Object.keys(portMap).map(function (p) {
      return { port: p, sessions: portMap[p] };
    }).sort(function (a, b) { return b.sessions - a.sessions; });

    return {
      headers: H,
      records: records,
      summary: {
        totalSessions: records.length,
        uniqueIps: topIps.length,
        uniquePhones: Object.keys(phoneSet).length,
        totalBytes: totalBytes
      },
      topIps: topIps,
      topPorts: topPorts,
      uniquePhones: Object.keys(phoneSet)
    };
  }

  function luhnCheck(numStr) {
    var d = digitsOnly(numStr);
    if (d.length < 2) return false;
    var sum = 0;
    var dbl = false;
    for (var i = d.length - 1; i >= 0; i--) {
      var n = parseInt(d.charAt(i), 10);
      if (dbl) {
        n *= 2;
        if (n > 9) n -= 9;
      }
      sum += n;
      dbl = !dbl;
    }
    return sum % 10 === 0;
  }

  function parseBulkTokens(text) {
    return String(text || '')
      .split(/[\s,;|\n\r]+/)
      .map(function (s) { return s.trim(); })
      .filter(function (s, idx, arr) { return s && arr.indexOf(s) === idx; });
  }

  function escXml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function renderLinkGraphSvg(graph, opts) {
    opts = opts || {};
    var nodes = (graph && Array.isArray(graph.nodes)) ? graph.nodes : [];
    var edges = (graph && Array.isArray(graph.edges)) ? graph.edges : [];
    var w = opts.width || 760;
    var h = opts.height || 440;
    if (!nodes.length) {
      return '<div class="empty">No graph nodes available.</div>';
    }

    var cx = w / 2;
    var cy = h / 2;
    var pos = {};
    pos[nodes[0].id] = { x: cx, y: cy };
    var ring = nodes.slice(1);
    var rx = Math.min(w, h) * 0.36;
    var ry = Math.min(w, h) * 0.34;
    ring.forEach(function (n, idx) {
      var ang = (2 * Math.PI * idx) / Math.max(1, ring.length) - Math.PI / 2;
      var layerBoost = (idx % 2 === 0) ? 1.0 : 0.78;
      pos[n.id] = {
        x: cx + rx * layerBoost * Math.cos(ang),
        y: cy + ry * layerBoost * Math.sin(ang)
      };
    });

    var COLORS = {
      target: '#19ffb6',
      person: '#3a9cff',
      phone: '#b4e23c',
      family: '#22c55e',
      associate: '#f2a93a',
      crime: '#e63946',
      id: '#8b7cf6',
      email: '#6dbbff',
      osint: '#7a7a7a'
    };

    var out = ['<svg class="trn-graph-svg" viewBox="0 0 ' + w + ' ' + h + '" width="100%" height="' + h + '" xmlns="http://www.w3.org/2000/svg">'];
    out.push('<rect width="' + w + '" height="' + h + '" rx="12" fill="#080808" stroke="rgba(255,255,255,0.08)"/>');

    edges.forEach(function (e) {
      var a = pos[e.from];
      var b = pos[e.to];
      if (!a || !b) return;
      var mx = (a.x + b.x) / 2;
      var my = (a.y + b.y) / 2;
      out.push('<line x1="' + a.x.toFixed(1) + '" y1="' + a.y.toFixed(1) + '" x2="' + b.x.toFixed(1) + '" y2="' + b.y.toFixed(1) + '" stroke="rgba(255,255,255,0.18)" stroke-width="1.3"/>');
      if (e.rel) {
        out.push('<text x="' + mx.toFixed(1) + '" y="' + (my - 3).toFixed(1) + '" fill="#7a7a7a" font-size="9" text-anchor="middle" font-family="monospace">' + escXml(e.rel) + '</text>');
      }
    });

    nodes.forEach(function (n, idx) {
      var p = pos[n.id];
      if (!p) return;
      var fill = COLORS[n.kind] || '#3a9cff';
      var r = idx === 0 ? 22 : 14;
      var isPhone = n.kind === 'phone' || n.kind === 'family' || n.kind === 'associate' || n.kind === 'target';
      var attr = isPhone ? ' data-pivot-phone="' + escXml(n.label) + '" style="cursor:pointer"' : '';
      out.push('<g class="trn-graph-node"' + attr + '>');
      out.push('<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="' + r + '" fill="' + fill + '" fill-opacity="0.22" stroke="' + fill + '" stroke-width="2"/>');
      out.push('<text x="' + p.x.toFixed(1) + '" y="' + (p.y + r + 12).toFixed(1) + '" fill="#ffffff" font-size="10.5" text-anchor="middle" font-family="monospace">' + escXml(String(n.label || '').slice(0, 22)) + '</text>');
      if (n.sub) {
        out.push('<text x="' + p.x.toFixed(1) + '" y="' + (p.y + r + 23).toFixed(1) + '" fill="#7a7a7a" font-size="9" text-anchor="middle">' + escXml(String(n.sub || '').slice(0, 26)) + '</text>');
      }
      out.push('</g>');
    });

    out.push('</svg>');
    return out.join('');
  }

  // Summarize an mni_investigate response for rendering.
  // crime: server sends crime.matches (flattened) plus the original crime.subjects[*].matches;
  //        each match carries crimeNo / office / district / tier.
  // posMaster: server sends { count, rows: [...] }.
  function mniSummary(d) {
    d = d || {};
    var crime = d.crime || {};
    var crimeHits = [];
    if (Array.isArray(crime.matches)) {
      crimeHits = crime.matches;
    } else if (Array.isArray(crime.subjects)) {
      crime.subjects.forEach(function (s) {
        (Array.isArray(s.matches) ? s.matches : []).forEach(function (m) { crimeHits.push(m); });
      });
    }
    var pos = d.posMaster || {};
    var posRows = Array.isArray(pos.rows) ? pos.rows : [];
    var errors = [];
    (Array.isArray(d.errors) ? d.errors : []).forEach(function (e) {
      if (e && e.section) errors.push(String(e.section) + ': ' + String(e.error || 'failed'));
    });
    return {
      crimeHits: crimeHits,
      crimeLabels: crimeHits.map(function (c) {
        return [c.crimeNo || '', c.office || '', c.district || ''].filter(Boolean).join(' · ');
      }),
      posRows: posRows,
      posCount: posRows.length,
      errors: errors
    };
  }

  return {
    mniSummary: mniSummary,
    parseDelimited: parseDelimited,
    parseCdr: parseCdr,
    findCommonNumbers: findCommonNumbers,
    parseIpdr: parseIpdr,
    luhnCheck: luhnCheck,
    parseBulkTokens: parseBulkTokens,
    normPhone10: normPhone10,
    renderLinkGraphSvg: renderLinkGraphSvg
  };
})();
