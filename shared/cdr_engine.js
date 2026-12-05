/**
 * TRN_CDR: CDR parsing and analysis for the Client's Cases workspace.
 *
 * Pure functions, no DOM: runs in the browser and in Node (tests). Everything happens on the officer's device;
 * nothing here talks to the server.
 *
 * Parsing follows the Android CDR Analyzer's ColumnMapper/RowProcessor (owner's code): header aliases, header-row
 * discovery under an operator preamble, day/month order voting, target-party voting for raw switch formats whose
 * calling/called columns swap per direction, phone and call-type normalisation.
 *
 * Time convention: every timestamp is "wall-clock milliseconds" = Date.UTC(y, m, d, h, mi, s) of the time written in
 * the CDR (Indian operators write IST). Always read it back with getUTC*: the officer's browser time zone can never
 * shift a call to another hour or day.
 *
 * Record shape (short keys keep a 200k-row CDR small in IndexedDB):
 *   t   wall-clock ms (0 = unparsed)     a  target (CDR number)      b  other party (number or SMS sender id)
 *   ty  normalised type: CALL_IN, CALL_OUT, SMS_IN, SMS_OUT, CALL_FORWARD, DATA, with _WIFI_/_VIDEO_/_CONFERENCE_ infix
 *   rt  raw call type    d  duration seconds   im IMEI   is IMSI   c1/c2 first/last cell   a1/a2 first/last cell address
 *   la1/lo1/az1, la2/lo2/az2 coordinates and azimuth (numbers or null)   bn other-party name (from file)
 *   op  provider  ci circle  ro roaming text  lr LRN code  bp other-party provider/circle text
 */
var TRN_CDR = (function () {
  'use strict';

  // ------------------------------------------------------------------------------------------------ columns
  var ALIASES = {
    a: ['aparty', 'apartynumber', 'apartyno', 'anumber', 'amsisdn', 'msisdn', 'msisdnno', 'callingno', 'callingparty', 'callingnumber',
      'callingpartynumber', 'callingmsisdn', 'originatingnumber', 'originatingparty', 'aend', 'subscribernumber', 'callingsubscriber',
      'mobileno', 'mobilenumber', 'targetapartynumber', 'targetno', 'cdrnumber', 'cdrno', 'callingpartytelephonenumber',
      'callingphonenumber', 'callingtelephonenumber', 'targetnumbera', 'partya'],
    b: ['bparty', 'bpartynumber', 'bpartyno', 'bnumber', 'bmsisdn', 'calledno', 'calledparty', 'callednumber', 'calledpartynumber',
      'calledmsisdn', 'destinationnumber', 'destinationparty', 'bend', 'targetnumber', 'otherparty', 'dialednumber', 'dialledpartynumber',
      'calleddn', 'destinationmsisdn', 'otherpartyno', 'otherpartynumber', 'calledpartytelephonenumber', 'calledphonenumber',
      'calledtelephonenumber', 'partyb', 'othernumber'],
    bn: ['bpartyname', 'calledpartyname', 'subscribername', 'customername', 'name', 'subname', 'bname', 'callingpartyname'],
    rt: ['calltype', 'type', 'direction', 'calldirection', 'activity', 'smstype', 'calltypeinout', 'callinout', 'eventtype', 'recordtype'],
    sv: ['service', 'servicetype', 'communicationtype', 'callservice', 'servicetypevoicesms', 'teleservice'],
    date: ['calldate', 'date', 'callstartdate', 'startdate', 'datecall', 'dateofcall'],
    time: ['calltime', 'time', 'callstarttime', 'starttime', 'callinitiationtime', 'callinitiationtimecit', 'cit', 'timeofcall'],
    dt: ['calldatetime', 'datetime', 'callstartdatetime', 'datetimecall', 'sessionstartdatetime', 'datetime1', 'calltimestamp', 'starttimestamp',
      'callstarttimestamp', 'eventdatetime'],
    ds: ['duration', 'callduration', 'calldurations', 'calldurationsec', 'calldurationseconds', 'calldurationinsec', 'calldurationsecs',
      'durationseconds', 'durationsec', 'durationinsec', 'durationinseconds', 'durs', 'callduration1', 'durationsecs'],
    dh: ['calldurationtime', 'durationhhmmss', 'durationtime', 'calldurationhhmmss', 'durationhms'],
    im: ['imei', 'imeinumber', 'imeino', 'imeia', 'imeib'],
    is: ['imsi', 'imsinumber', 'imsino', 'imsia', 'imsib'],
    c: ['cellid', 'cgi', 'bts', 'cellidaddress', 'cellidname', 'cellnumber'],
    c1: ['firstcellid', 'firstcell', 'firstcgi', 'firstbts', 'firstbtsid', 'cellidstart', 'fcellid', 'firstcellidnamelocation', 'firstcellida',
      'firstcellidb', 'firstcellglobalid', 'cell1', 'firstcgiid'],
    c2: ['lastcellid', 'lastcell', 'lastcgi', 'lastbts', 'lastbtsid', 'cellidend', 'lcellid', 'lastcellidnamelocation', 'lastcellida',
      'lastcellidb', 'lastcellglobalid', 'cell2', 'lastcgiid'],
    a1: ['firstcelladdress', 'firstbtsaddress', 'firstcelllocation', 'firstlocation', 'firstcellname', 'firstcelladdr', 'firstcelladdresslocation',
      'firstcellidname', 'firstcellidaaddress', 'firstcellidbaddress', 'firstbtslocation', 'firstcellidaddress', 'firstcelldesc'],
    a2: ['lastcelladdress', 'lastbtsaddress', 'lastcelllocation', 'lastlocation', 'lastcellname', 'lastcelladdr', 'lastcellidaaddress',
      'lastcellidbaddress', 'lastbtslocation', 'lastcellidaddress', 'lastcelldesc'],
    la1: ['firstlatitude', 'firstlat', 'startlatitude', 'originlatitude', 'latitude', 'lat'],
    lo1: ['firstlongitude', 'firstlong', 'firstlng', 'firstlon', 'startlongitude', 'originlongitude', 'longitude', 'long', 'lng', 'lon'],
    az1: ['firstazimuth', 'firstantennaazimuth', 'firstazim', 'azimuth'],
    la2: ['lastlatitude', 'lastlat', 'endlatitude'],
    lo2: ['lastlongitude', 'lastlong', 'lastlng', 'lastlon', 'endlongitude'],
    az2: ['lastazimuth', 'lastantennaazimuth', 'lastazim'],
    ll1: ['firstlatlong', 'firstlatlng', 'firstlatitudelongitude', 'firstcgilatlong'],
    ll2: ['lastlatlong', 'lastlatlng', 'lastlatitudelongitude', 'lastcgilatlong'],
    op: ['provider', 'operator', 'tsp', 'telco', 'mprovider', 'telecomoperator'],
    bp: ['bpartyprovider', 'bprovider', 'calledpartyprovider', 'destinationprovider', 'calledoperator', 'lrntsplsa', 'lrntsp', 'lrndescription'],
    ci: ['circle', 'lsa', 'servicearea', 'telecomcircle', 'providerstate', 'bpartycircle', 'roamingcirclename'],
    ro: ['roaming', 'isroaming', 'roamingflag', 'roamingstatus', 'roaminga', 'roamingb', 'roamingnetworkcircle', 'roamingnetwork', 'roamnw', 'roamingcircle'],
    lr: ['lrn', 'lrnno', 'lrnnumber', 'lrncode', 'routingnumber', 'mnplrn', 'portedlrn', 'lrnroutingnumber', 'lrncalledno', 'lrncallednumber'],
    cf: ['callfowno', 'callforwarding', 'callforwardingno', 'callforwardingnumber', 'callforwardno', 'callforwardnumber', 'cfno', 'forwardedno',
      'forwardednumber', 'callfwdno', 'redirectingnumber', 'redirectednumber'],
    vw: ['vowififirstueip', 'vowifiueip', 'vowifiip', 'firstueip']
  };
  var LOOKUP = {};
  Object.keys(ALIASES).forEach(function (f) { ALIASES[f].forEach(function (al) { if (!LOOKUP[al]) LOOKUP[al] = f; }); });

  function normHeader(h) { return String(h == null ? '' : h).toLowerCase().replace(/[^a-z0-9]/g, ''); }

  /** Maps header cells to fields: the first column carrying a field wins. */
  function mapColumns(headers) {
    var m = {};
    headers.forEach(function (h, i) {
      var f = LOOKUP[normHeader(h)];
      if (f && m[f] === undefined) m[f] = i;
    });
    return m;
  }

  // ------------------------------------------------------------------------------------------------ text tables
  /** Splits delimited text into rows of cells (quotes, doubled quotes and quoted newlines handled). */
  function parseDelimitedText(text) {
    text = String(text || '').replace(/^﻿/, '');
    var sample = text.slice(0, 20000).split(/\r?\n/).filter(function (l) { return l.trim(); }).slice(0, 40);
    var best = ',', bestScore = -1;
    [',', '\t', ';', '|'].forEach(function (sep) {
      var counts = sample.map(function (l) { return l.split(sep).length; }).filter(function (n) { return n > 2; });
      if (!counts.length) return;
      counts.sort(function (x, y) { return x - y; });
      var median = counts[Math.floor(counts.length / 2)];
      var score = counts.length * 10 + median;
      if (score > bestScore) { bestScore = score; best = sep; }
    });
    var rows = [], row = [], cell = '', q = false, i = 0, n = text.length;
    while (i < n) {
      var ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i += 2; continue; } q = false; i++; continue; }
        cell += ch; i++; continue;
      }
      if (ch === '"' && cell.trim() === '') { q = true; cell = ''; i++; continue; }
      if (ch === best) { row.push(cell); cell = ''; i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; continue; }
      cell += ch; i++;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  /** Strips Excel text wrappers ="..." , quotes and stray apostrophes. */
  function clean(v) {
    if (v == null) return '';
    var s = String(v).trim();
    if (/^="(.*)"$/.test(s)) s = s.slice(2, -1);
    s = s.replace(/^'+/, '').replace(/^"(.*)"$/, '$1').replace(/^=/, '').trim();
    if (/^(null|nan|n\/a|na|-|--)$/i.test(s)) return '';
    return s;
  }

  // ------------------------------------------------------------------------------------------------ numbers
  function normalizeSenderId(s) {
    return String(s).replace(/[‐-―−]/g, '-').replace(/\s+/g, '').toUpperCase().replace(/^[-.]+|[-.]+$/g, '');
  }
  /** Same rules as the Android RowProcessor.normalizePhone. */
  function unSci(t) { return /^\d(\.\d+)?E\+?\d+$/i.test(t) ? Number(t).toFixed(0) : t; }
  function normalizePhone(raw) {
    var t = unSci(clean(raw));
    if (!t) return '';
    if (/[A-Za-z]/.test(t)) return normalizeSenderId(t);
    var d = t.replace(/\D/g, '');
    if (d.length < 8) return d || t;
    if (d.length === 13 && d[0] === '5') return d;              // M2M series: a whole number, never cut to 10
    if (d.length === 15 && d.indexOf('915') === 0) return d.slice(2);
    if ((d.length === 13 || d.length === 12) && d.indexOf('91') === 0) return d.slice(2);
    if (d.length === 11 && d[0] === '0') return d.slice(1);
    if (d.length >= 10) return d.slice(-10);
    return d;
  }
  function isSubscriberNumber(n) { return /^[6-9]\d{9}$/.test(n) || (n.length === 13 && n[0] === '5'); }
  function isMobile(n) { return /^[6-9]\d{9}$/.test(n); }
  function isSenderId(n) { return /[A-Z]/.test(n); }
  /** International: dialled with 00 or + and not India, or longer than a national number. */
  function isIsd(raw, n) {
    var s = String(raw || '').replace(/\s/g, '');
    if (/^(\+|00)/.test(s)) return !/^(\+|00)91/.test(s);
    return /^\d{11,15}$/.test(n) && n.indexOf('91') !== 0 && n[0] !== '0' && !(n.length === 13 && n[0] === '5');
  }
  function cleanImei(v) {
    var d = unSci(clean(v)).replace(/\D/g, '');
    if (d.length < 14 || /^0+$/.test(d)) return '';
    return d.slice(0, 15);
  }
  function cleanCell(v) {
    var s = clean(v);
    if (!s || !/\d/.test(s) || /^0+$/.test(s)) return '';
    return s.replace(/\s+/g, '');
  }
  function num(v) {
    var s = clean(v);
    if (!s) return null;
    var x = parseFloat(s);
    return isFinite(x) ? x : null;
  }
  function splitLatLong(v) {
    var p = clean(v).split(/[,/| ]+/).filter(Boolean);
    if (p.length < 2) return [null, null];
    var la = parseFloat(p[0]), lo = parseFloat(p[1]);
    return [isFinite(la) ? la : null, isFinite(lo) ? lo : null];
  }

  // ------------------------------------------------------------------------------------------------ call type
  function normalizeCallType(raw, dur, service) {
    var up = clean(raw).toUpperCase(), srv = clean(service).toUpperCase();
    var mod = /WIFI|VW|WV/.test(up) ? 'WIFI' : /VDO|VIDEO/.test(up) ? 'VIDEO' : /-CC|_CC/.test(up) ? 'CONFERENCE' : null;
    function w(base, dir) { return mod ? base + '_' + mod + '_' + dir : base + '_' + dir; }
    var msg = up.indexOf('SMS') >= 0 || srv.indexOf('SMS') >= 0 || /P2P|P2A|A2P/.test(up);
    if (msg) {
      if (/^(MO|SMO|SMS_MO|SMS-MO|OUTGOING|SMOSMS|DSM)$/.test(up)) return w('SMS', 'OUT');
      if (/^(MT|SMT|SMS_MT|SMS-MT|INCOMING|SMTSMS)$/.test(up)) return w('SMS', 'IN');
      if (up.indexOf('OUT') >= 0) return w('SMS', 'OUT');
      if (up.indexOf('IN') >= 0) return w('SMS', 'IN');
      return w('SMS', 'OUT');
    }
    if (/^(MOC|MO|OUTGOING|OUT|CALL_OUT|CALLOUT|OG|MOVOICE|VOICE_OUT|O)$/.test(up)) return w('CALL', 'OUT');
    if (/^(MTC|MT|INCOMING|IN|CALL_IN|CALLIN|IC|MTVOICE|VOICE_IN|I)$/.test(up)) return w('CALL', 'IN');
    if (up === 'CF' || up === 'CALL FORWARD' || up.indexOf('FRW') >= 0 || up.indexOf('FORWARD') >= 0 || up.indexOf('FWD') >= 0) return 'CALL_FORWARD';
    if (up === 'GPRS' || up === 'DATA') return 'DATA';
    if (up.indexOf('ORIG') >= 0) return w('CALL', 'OUT');
    if (up.indexOf('TERM') >= 0) return w('CALL', 'IN');
    if (up.indexOf('OUT') >= 0) return w('CALL', 'OUT');
    if (up.indexOf('IN') >= 0) return w('CALL', 'IN');
    if (!up && !dur) return 'SMS_OUT';
    return up || 'CALL_OUT';
  }
  function isCall(ty) { return ty.indexOf('CALL_') === 0 && ty !== 'CALL_FORWARD'; }
  function isSms(ty) { return ty.indexOf('SMS_') === 0; }
  function isIn(ty) { return /_IN$/.test(ty); }
  function isOut(ty) { return /_OUT$/.test(ty); }

  // ------------------------------------------------------------------------------------------------ dates
  var MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  function year4(y) { y = +y; return y < 100 ? (y < 70 ? 2000 + y : 1900 + y) : y; }
  function okDate(y, m, d) { return y >= 1990 && y <= 2100 && m >= 0 && m < 12 && d >= 1 && d <= 31; }
  /** Parses a time-of-day string to seconds (handles AM/PM and Excel day fractions). Returns -1 when absent. */
  function parseTimeOfDay(s) {
    s = clean(s);
    if (!s) return -1;
    if (/^0?\.\d+$/.test(s)) return Math.round(parseFloat(s) * 86400) % 86400;
    var m = /(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*([AaPp][Mm])?/.exec(s);
    if (!m) {
      var c = /^(\d{2})(\d{2})(\d{2})$/.exec(s);
      if (c) return (+c[1]) * 3600 + (+c[2]) * 60 + (+c[3]);
      return -1;
    }
    var h = +m[1];
    if (m[4]) { var pm = /p/i.test(m[4]); if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
    return h * 3600 + (+m[2]) * 60 + (m[3] ? +m[3] : 0);
  }
  /**
   * Parses a date (optionally with time) to wall-clock ms. `order` is 'DMY' or 'MDY' for ambiguous slash/dash dates.
   * Returns 0 when it cannot.
   */
  function parseDateTime(s, order) {
    s = clean(s);
    if (!s) return 0;
    var m, y, mo, d, rest = '';
    // Excel serial date (from an xlsx cell)
    if (/^\d{5}(\.\d+)?$/.test(s)) {
      var serial = parseFloat(s);
      if (serial > 30000 && serial < 80000) return Math.round((serial - 25569) * 86400000 / 1000) * 1000;
    }
    if ((m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(s))) {
      y = +m[1]; mo = +m[2] - 1; d = +m[3];
      return okDate(y, mo, d) ? Date.UTC(y, mo, d, +m[4], +m[5], +m[6]) : 0;
    }
    if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(.*)$/.exec(s))) { y = +m[1]; mo = +m[2] - 1; d = +m[3]; rest = m[4]; }
    else if ((m = /^(\d{1,2})[-/. ]([A-Za-z]{3,9})[-/. ,]+(\d{2,4})(.*)$/.exec(s))) {
      d = +m[1]; mo = MONTHS[m[2].slice(0, 3).toLowerCase()]; y = year4(m[3]); rest = m[4];
      if (mo === undefined) return 0;
    }
    else if ((m = /^([A-Za-z]{3,9})[-/. ](\d{1,2}),?[-/. ](\d{2,4})(.*)$/.exec(s))) {
      mo = MONTHS[m[1].slice(0, 3).toLowerCase()]; d = +m[2]; y = year4(m[3]); rest = m[4];
      if (mo === undefined) return 0;
    }
    else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(.*)$/.exec(s))) {
      var p1 = +m[1], p2 = +m[2];
      if (p1 > 12) { d = p1; mo = p2 - 1; } else if (p2 > 12) { mo = p1 - 1; d = p2; }
      else if (order === 'MDY') { mo = p1 - 1; d = p2; } else { d = p1; mo = p2 - 1; }
      y = year4(m[3]); rest = m[4];
    }
    else return 0;
    if (!okDate(y, mo, d)) return 0;
    var secs = rest ? parseTimeOfDay(rest.replace(/^[T\s]+/, '')) : -1;
    return Date.UTC(y, mo, d) + (secs > 0 ? secs * 1000 : 0);
  }
  function parseDuration(sec, hms) {
    var s = clean(sec);
    if (s) {
      if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s));
      var t = parseTimeOfDay(s);
      if (t >= 0) return t;
    }
    var h = clean(hms);
    if (h) {
      var p = h.split(':').map(Number);
      if (p.every(isFinite)) {
        if (p.length === 3) return p[0] * 3600 + p[1] * 60 + p[2];
        if (p.length === 2) return p[0] * 60 + p[1];
      }
      if (/^\d+$/.test(h)) return +h;
    }
    return 0;
  }

  // ------------------------------------------------------------------------------------------------ parse
  /**
   * Turns table rows (from CSV or one or more xlsx sheets, concatenated as separate tables) into CDR records.
   * `tables` is an array of row arrays. `hint` may carry { fileName } for target fallback.
   */
  function parseCdrTables(tables, hint) {
    hint = hint || {};
    var records = [], preamble = [], warnings = [], header = null, columns = null;
    var dmy = 0, mdy = 0;
    var cand = null, votes = 0, target = '', targetDecided = false;
    var skipped = 0, undated = 0;

    tables.forEach(function (rows) {
      var map = null, hdr = null, weak = null;
      var buffer = [];
      for (var r = 0; r < rows.length; r++) {
        var row = rows[r];
        if (!row || !row.length || row.every(function (c) { return clean(c) === ''; })) continue;
        if (!map) {
          var mm = mapColumns(row), n = Object.keys(mm).length;
          if ((mm.a !== undefined || mm.b !== undefined) && n >= 2) { map = mm; hdr = row.map(clean); continue; }
          if (n >= 3 && !weak) weak = { map: mm, row: row.map(clean), at: r };
          if (preamble.length < 60) preamble.push(row.map(clean).filter(Boolean).join(' '));
          continue;
        }
        if (row.length === hdr.length && row.every(function (c, i) { return clean(c).toLowerCase() === String(hdr[i]).toLowerCase(); })) continue;
        buffer.push(row);
      }
      if (!map && weak) { map = weak.map; hdr = weak.row; buffer = rows.slice(weak.at + 1); }
      if (!map) return;
      if (!header) { header = hdr; columns = map; }

      function get(row, f) { var i = map[f]; return i === undefined ? '' : (row[i] == null ? '' : row[i]); }
      // Vote the day/month order and the target party over the whole table before building records.
      buffer.forEach(function (row) {
        var v = clean(get(row, 'dt') || get(row, 'date'));
        var mt = /^(\d{1,2})[/-](\d{1,2})[/-]\d{2,4}/.exec(v);
        if (mt) { if (+mt[1] > 12 && +mt[2] <= 12) dmy++; else if (+mt[2] > 12 && +mt[1] <= 12) mdy++; }
        if (!targetDecided && map.a !== undefined && map.b !== undefined) {
          var an = normalizePhone(get(row, 'a')), bn = normalizePhone(get(row, 'b'));
          var set = [an, bn].filter(isSubscriberNumber);
          if (!set.length) return;
          if (!cand) cand = set;
          else {
            var inter = cand.filter(function (x) { return set.indexOf(x) >= 0; });
            if (inter.length) cand = inter;
          }
          votes++;
          if (cand.length === 1 && votes >= 5) { target = cand[0]; targetDecided = true; }
        }
      });
      var order = mdy > dmy ? 'MDY' : 'DMY';

      buffer.forEach(function (row) {
        if (row.length < 3 && hdr.length > 5) { skipped++; return; }
        var a = normalizePhone(get(row, 'a')), rawB = get(row, 'b'), b = normalizePhone(rawB);
        var rt = clean(get(row, 'rt')), d = parseDuration(get(row, 'ds'), get(row, 'dh'));
        var ty = normalizeCallType(rt, d, get(row, 'sv'));
        if (target && b === target && a !== target) { var sw = a; a = b; b = sw; rawB = get(row, 'a'); }
        if (!a && !b) { skipped++; return; }
        var t = 0, dts = get(row, 'dt');
        if (clean(dts)) {
          t = parseDateTime(dts, order);
          if (t && t % 86400000 === 0 && clean(get(row, 'time'))) {
            var ts = parseTimeOfDay(get(row, 'time')); if (ts > 0) t += ts * 1000;
          }
        } else {
          t = parseDateTime(get(row, 'date'), order);
          var tod = parseTimeOfDay(get(row, 'time'));
          if (t && tod > 0) t += tod * 1000;
        }
        if (!t) undated++;
        var c1 = cleanCell(get(row, 'c1')) || cleanCell(get(row, 'c')), c2 = cleanCell(get(row, 'c2')) || c1;
        var la1 = num(get(row, 'la1')), lo1 = num(get(row, 'lo1')), la2 = num(get(row, 'la2')), lo2 = num(get(row, 'lo2'));
        if (la1 == null && map.ll1 !== undefined) { var s1 = splitLatLong(get(row, 'll1')); la1 = s1[0]; lo1 = s1[1]; }
        if (la2 == null && map.ll2 !== undefined) { var s2 = splitLatLong(get(row, 'll2')); la2 = s2[0]; lo2 = s2[1]; }
        var rec = { t: t, a: a, b: b, ty: ty, rt: rt, d: d };
        var im = cleanImei(get(row, 'im')); if (im) rec.im = im;
        var is = clean(get(row, 'is')).replace(/\D/g, ''); if (is.length >= 14) rec.is = is;
        if (c1) rec.c1 = c1; if (c2) rec.c2 = c2;
        var a1 = clean(get(row, 'a1')), a2 = clean(get(row, 'a2'));
        if (a1) rec.a1 = a1; if (a2) rec.a2 = a2;
        if (la1 != null && lo1 != null) { rec.la1 = la1; rec.lo1 = lo1; }
        if (la2 != null && lo2 != null) { rec.la2 = la2; rec.lo2 = lo2; }
        var az1 = num(get(row, 'az1')), az2 = num(get(row, 'az2'));
        if (az1 != null) rec.az1 = az1; if (az2 != null) rec.az2 = az2;
        var bn = clean(get(row, 'bn')); if (bn) rec.bn = bn;
        var op = clean(get(row, 'op')); if (op) rec.op = op;
        var ci = clean(get(row, 'ci')); if (ci) rec.ci = ci;
        var ro = clean(get(row, 'ro')); if (ro) rec.ro = ro;
        var lr = clean(get(row, 'lr')); if (lr) rec.lr = lr;
        var bp = clean(get(row, 'bp')); if (bp) rec.bp = bp;
        var cf = normalizePhone(get(row, 'cf')); if (cf && cf !== a && /\d{8,}/.test(cf)) rec.cf = cf;
        var vw = clean(get(row, 'vw')); if (vw && /\d+\.\d+\.\d+\.\d+|:/.test(vw)) rec.vw = vw;
        if (isIsd(rawB, b)) rec.isd = 1;
        records.push(rec);
      });
    });

    if (!header) return { error: 'No CDR header row found (expected columns such as A Party / B Party / Call Date).' };
    if (!records.length) return { error: 'The header was found but no data rows could be read.' };

    // Target: voted from swapped calling/called columns, else the commonest A party, else the file name / preamble.
    if (!target) {
      var cnt = {};
      records.forEach(function (r) { if (isSubscriberNumber(r.a)) cnt[r.a] = (cnt[r.a] || 0) + 1; });
      var top = Object.keys(cnt).sort(function (x, y) { return cnt[y] - cnt[x]; })[0];
      if (top && cnt[top] >= records.length * 0.6) target = top;
    }
    if (!target) {
      var pm = /(?:target|msisdn|mobile|cdr|number)[^0-9]{0,20}((?:\+?91)?[6-9]\d{9})/i.exec(preamble.join(' '));
      if (pm) target = normalizePhone(pm[1]);
    }
    if (!target && hint.fileName) {
      var fm = /(?:^|\D)([6-9]\d{9})(?:\D|$)/.exec(hint.fileName);
      if (fm) target = fm[1];
    }
    if (target) records.forEach(function (r) { if (!r.a || (r.a !== target && !isSubscriberNumber(r.a))) r.a = target; });
    records.sort(function (x, y) { return x.t - y.t; });
    if (undated) warnings.push(undated + ' row(s) had no readable date and are kept without a time.');
    if (skipped) warnings.push(skipped + ' row(s) were skipped (blank or too short).');
    var found = Object.keys(columns).sort();
    return { records: records, target: target, header: header, fields: found, preamble: preamble.slice(0, 20), warnings: warnings, dateOrder: mdy > dmy ? 'MDY' : 'DMY' };
  }
  function parseCdrText(text, hint) { return parseCdrTables([parseDelimitedText(text)], hint); }

  // ------------------------------------------------------------------------------------------------ time helpers
  var DAY = 86400000;
  function hourOf(t) { return new Date(t).getUTCHours(); }
  function dateKey(t) { return t ? new Date(t).toISOString().slice(0, 10) : ''; }
  function fmtDT(t) {
    if (!t) return '';
    var x = new Date(t);
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return p(x.getUTCDate()) + '-' + p(x.getUTCMonth() + 1) + '-' + x.getUTCFullYear() + ' ' + p(x.getUTCHours()) + ':' + p(x.getUTCMinutes()) + ':' + p(x.getUTCSeconds());
  }
  function fmtDate(t) { return t ? fmtDT(t).slice(0, 10) : ''; }
  function fmtTime(t) { return t ? fmtDT(t).slice(11) : ''; }
  function fmtDur(s) {
    s = Math.round(s || 0);
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return p(h) + ':' + p(m) + ':' + p(x);
  }
  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function isNight(t) { var h = hourOf(t); return h >= 18 || h < 6; }       // day 06:00-18:00 / night 18:00-06:00
  function isLateNight(t) { var h = hourOf(t); return h >= 23 || h < 5; }

  // ------------------------------------------------------------------------------------------------ analyses
  // Every report returns { cols: [{k, label, kind}], rows: [..], note? }. kind: num | dur | dt | date | phone | text.
  function col(k, label, kind) { return { k: k, label: label, kind: kind || 'text' }; }
  function groupBy(recs, keyFn) {
    var m = new Map();
    recs.forEach(function (r) {
      var k = keyFn(r);
      if (k === '' || k == null) return;
      var g = m.get(k); if (!g) { g = []; m.set(k, g); } g.push(r);
    });
    return m;
  }
  function contactStats(list) {
    var o = { total: list.length, callIn: 0, callOut: 0, smsIn: 0, smsOut: 0, dur: 0, first: 0, last: 0, days: 0, night: 0 };
    var days = {};
    list.forEach(function (r) {
      if (isCall(r.ty)) { if (isIn(r.ty)) o.callIn++; else o.callOut++; o.dur += r.d; }
      else if (isSms(r.ty)) { if (isIn(r.ty)) o.smsIn++; else o.smsOut++; }
      if (r.t) {
        if (!o.first || r.t < o.first) o.first = r.t;
        if (r.t > o.last) o.last = r.t;
        days[dateKey(r.t)] = 1;
        if (isNight(r.t)) o.night++;
      }
    });
    o.days = Object.keys(days).length;
    return o;
  }
  function firstVal(list, f) { for (var i = 0; i < list.length; i++) if (list[i][f]) return list[i][f]; return ''; }

  /** A party's display name: an accused label from the case, else the name written in the CDR. */
  function nameFor(ctx, n, list) {
    var lab = ctx && ctx.labels && ctx.labels[n];
    return lab || (list ? firstVal(list, 'bn') : '');
  }

  var REPORTS = [];
  function report(id, group, title, desc, fn, opts) { REPORTS.push({ id: id, group: group, title: title, desc: desc, fn: fn, multi: !!(opts && opts.multi), needs: opts && opts.needs }); }

  report('mapping', 'General', 'Mapping', 'Every record with both towers, newest first.', function (recs, ctx) {
    return {
      cols: [col('t', 'Date & time', 'dt'), col('a', 'CDR number', 'phone'), col('b', 'Other party', 'phone'), col('name', 'Name'),
        col('ty', 'Type'), col('d', 'Duration', 'dur'), col('im', 'IMEI'), col('c1', 'First cell'), col('a1', 'First cell address'),
        col('c2', 'Last cell'), col('ro', 'Roaming'), col('op', 'Operator')],
      rows: recs.slice().reverse().map(function (r) {
        return { t: r.t, a: r.a, b: r.b, name: nameFor(ctx, r.b) || r.bn || '', ty: r.ty, d: r.d, im: r.im || '', c1: r.c1 || '', a1: r.a1 || '', c2: r.c2 || '', ro: r.ro || '', op: r.op || '' };
      })
    };
  });

  function summaryRows(recs, ctx) {
    var rows = [];
    groupBy(recs, function (r) { return r.b; }).forEach(function (list, b) {
      var s = contactStats(list);
      rows.push({ b: b, name: nameFor(ctx, b, list), total: s.total, callIn: s.callIn, callOut: s.callOut, smsIn: s.smsIn, smsOut: s.smsOut,
        dur: s.dur, days: s.days, first: s.first, last: s.last, prov: firstVal(list, 'bp'), night: s.night });
    });
    return rows.sort(function (x, y) { return y.total - x.total || y.dur - x.dur; });
  }
  var SUMMARY_COLS = [col('b', 'Other party', 'phone'), col('name', 'Name'), col('total', 'Total', 'num'), col('callIn', 'Calls in', 'num'),
    col('callOut', 'Calls out', 'num'), col('smsIn', 'SMS in', 'num'), col('smsOut', 'SMS out', 'num'), col('dur', 'Talk time', 'dur'),
    col('days', 'Active days', 'num'), col('first', 'First', 'dt'), col('last', 'Last', 'dt'), col('prov', 'Provider / circle')];

  report('summary', 'General', 'Summary', 'Every contact with calls and SMS counted each way.', function (recs, ctx) {
    return { cols: SUMMARY_COLS, rows: summaryRows(recs, ctx) };
  });
  report('max_calls', 'General', 'Max calls', 'Contacts by number of calls (SMS excluded).', function (recs, ctx) {
    return { cols: SUMMARY_COLS, rows: summaryRows(recs.filter(function (r) { return isCall(r.ty); }), ctx) };
  });
  report('max_duration', 'General', 'Max duration', 'Contacts by total talk time.', function (recs, ctx) {
    return { cols: SUMMARY_COLS, rows: summaryRows(recs.filter(function (r) { return isCall(r.ty); }), ctx).sort(function (x, y) { return y.dur - x.dur; }) };
  });
  report('max_daily', 'General', 'Max daily', 'The busiest contact-days: records per contact per day.', function (recs, ctx) {
    var rows = [];
    groupBy(recs, function (r) { return r.t ? dateKey(r.t) + '|' + r.b : ''; }).forEach(function (list, k) {
      var s = contactStats(list);
      rows.push({ date: list[0].t, b: list[0].b, name: nameFor(ctx, list[0].b, list), total: s.total, dur: s.dur });
    });
    rows.sort(function (x, y) { return y.total - x.total; });
    return { cols: [col('date', 'Date', 'date'), col('b', 'Other party', 'phone'), col('name', 'Name'), col('total', 'Records', 'num'), col('dur', 'Talk time', 'dur')], rows: rows };
  });

  function cellRows(recs, filter) {
    var rows = [];
    groupBy(recs.filter(filter || function () { return true; }), function (r) { return r.c1 || ''; }).forEach(function (list, c) {
      var s = contactStats(list), days = {}, nightN = 0;
      list.forEach(function (r) { if (r.t) { days[dateKey(r.t)] = 1; if (isNight(r.t)) nightN++; } });
      rows.push({ c: c, addr: firstVal(list, 'a1'), lat: firstVal(list, 'la1'), lng: firstVal(list, 'lo1'), total: list.length,
        days: Object.keys(days).length, night: nightN, day: list.length - nightN, first: s.first, last: s.last });
    });
    return rows.sort(function (x, y) { return y.total - x.total; });
  }
  var CELL_COLS = [col('c', 'Cell ID'), col('addr', 'Address'), col('total', 'Records', 'num'), col('day', 'Day (06-18)', 'num'),
    col('night', 'Night (18-06)', 'num'), col('days', 'Days seen', 'num'), col('first', 'First', 'dt'), col('last', 'Last', 'dt'), col('lat', 'Lat'), col('lng', 'Long')];
  report('max_stay', 'Location', 'Max stay', 'Towers used (first cell), most records first.', function (recs) { return { cols: CELL_COLS, rows: cellRows(recs) }; });
  report('day_stay', 'Location', 'Day stay', 'Towers used between 06:00 and 18:00: where the phone spends the day.', function (recs) {
    return { cols: CELL_COLS, rows: cellRows(recs, function (r) { return r.t && !isNight(r.t); }) };
  });
  report('night_stay', 'Location', 'Night stay', 'Towers used between 18:00 and 06:00: where the phone spends the night.', function (recs) {
    return { cols: CELL_COLS, rows: cellRows(recs, function (r) { return r.t && isNight(r.t); }) };
  });
  report('home_work', 'Location', 'Home & work', 'Likely home (21:00-06:59) and work (10:00-17:59) towers, top 10 each.', function (recs) {
    var home = cellRows(recs, function (r) { var h = hourOf(r.t); return r.t && (h >= 21 || h < 7); }).slice(0, 10).map(function (x) { x.role = 'Home'; return x; });
    var work = cellRows(recs, function (r) { var h = hourOf(r.t); return r.t && h >= 10 && h < 18; }).slice(0, 10).map(function (x) { x.role = 'Work'; return x; });
    return { cols: [col('role', 'Likely')].concat(CELL_COLS.slice(0, 3), [CELL_COLS[5], CELL_COLS[6], CELL_COLS[7]]), rows: home.concat(work) };
  });
  report('route', 'Location', 'Call route', 'Tower changes in time order: each row is a move to a different tower.', function (recs) {
    var rows = [], prev = null;
    recs.forEach(function (r) {
      if (!r.c1 || !r.t) return;
      if (prev && prev.c1 === r.c1) { prev.until = r.t; prev.n++; return; }
      prev = { t: r.t, until: r.t, c1: r.c1, a1: r.a1 || '', n: 1 };
      rows.push(prev);
    });
    return { cols: [col('t', 'Arrived', 'dt'), col('until', 'Last seen', 'dt'), col('c1', 'Cell ID'), col('a1', 'Address'), col('n', 'Records', 'num')], rows: rows };
  });
  report('roaming', 'Location', 'Roaming', 'Records marked as roaming, grouped by roaming circle.', function (recs) {
    var rows = [];
    groupBy(recs.filter(function (r) { return r.ro && !/^(home|no|n|0|false|local)$/i.test(r.ro); }), function (r) { return r.ro; }).forEach(function (list, k) {
      var s = contactStats(list);
      rows.push({ circle: k, total: list.length, days: s.days, first: s.first, last: s.last });
    });
    return { cols: [col('circle', 'Roaming circle'), col('total', 'Records', 'num'), col('days', 'Days', 'num'), col('first', 'First', 'dt'), col('last', 'Last', 'dt')],
      rows: rows.sort(function (x, y) { return y.total - x.total; }), note: rows.length ? '' : 'No roaming column, or no roaming records, in this CDR.' };
  });

  report('imei', 'Device', 'Max IMEI', 'Handsets used, busiest first, with first and last use.', function (recs) {
    var rows = [];
    groupBy(recs, function (r) { return r.im || ''; }).forEach(function (list, im) {
      var s = contactStats(list), sims = {};
      list.forEach(function (r) { sims[r.a] = 1; });
      rows.push({ im: im, tac: im.slice(0, 8), total: list.length, first: s.first, last: s.last, days: s.days, sims: Object.keys(sims).join(', ') });
    });
    return { cols: [col('im', 'IMEI'), col('tac', 'TAC'), col('total', 'Records', 'num'), col('days', 'Days', 'num'), col('first', 'First use', 'dt'), col('last', 'Last use', 'dt'), col('sims', 'SIMs')],
      rows: rows.sort(function (x, y) { return y.total - x.total; }) };
  });
  report('imsi', 'Device', 'Max IMSI', 'SIM identities seen, busiest first.', function (recs) {
    var rows = [];
    groupBy(recs, function (r) { return r.is || ''; }).forEach(function (list, is) {
      var s = contactStats(list);
      rows.push({ is: is, total: list.length, first: s.first, last: s.last, imeis: Object.keys(list.reduce(function (o, r) { if (r.im) o[r.im] = 1; return o; }, {})).join(', ') });
    });
    return { cols: [col('is', 'IMSI'), col('total', 'Records', 'num'), col('first', 'First', 'dt'), col('last', 'Last', 'dt'), col('imeis', 'IMEIs')], rows: rows.sort(function (x, y) { return y.total - x.total; }) };
  });
  report('device_changes', 'Device', 'New handsets', 'The first use of each handset (IMEI), in time order. Two IMEIs that alternate all along are usually the two slots of one dual-SIM phone.', function (recs) {
    var seen = {}, rows = [], prevTac = '';
    recs.forEach(function (r) {
      if (!r.im || !r.t || seen[r.im]) { if (r.im && seen[r.im]) { seen[r.im].until = r.t; seen[r.im].n++; } return; }
      var tac = r.im.slice(0, 8);
      seen[r.im] = { from: r.t, until: r.t, im: r.im, a: r.a, n: 1, note: rows.length && tac === prevTac ? 'Same model as the previous handset (TAC ' + tac + '): possibly the other SIM slot' : '' };
      rows.push(seen[r.im]); prevTac = tac;
    });
    return { cols: [col('from', 'First used', 'dt'), col('until', 'Last used', 'dt'), col('im', 'IMEI'), col('a', 'SIM', 'phone'), col('n', 'Records', 'num'), col('note', 'Note')], rows: rows };
  });

  report('sms', 'Messages', 'SMS senders', 'Messages from service senders (bank, app and company header codes), and person-to-person SMS.', function (recs) {
    var rows = [];
    groupBy(recs.filter(function (r) { return isSms(r.ty); }), function (r) { return r.b; }).forEach(function (list, b) {
      var inN = list.filter(function (r) { return isIn(r.ty); }).length;
      var brand = isSenderId(b) ? smsBrand(b) : '';
      rows.push({ b: b, kind: isSenderId(b) ? 'Service header' : 'Person', brand: brand, total: list.length, inN: inN, outN: list.length - inN, last: contactStats(list).last });
    });
    return { cols: [col('b', 'Sender / number', 'phone'), col('kind', 'Kind'), col('brand', 'Header code'), col('total', 'SMS', 'num'), col('inN', 'In', 'num'), col('outN', 'Out', 'num'), col('last', 'Last', 'dt')],
      rows: rows.sort(function (x, y) { return y.total - x.total; }) };
  });
  report('only_sms', 'Messages', 'Only SMS', 'Parties the target only ever exchanged SMS with: no calls.', function (recs, ctx) {
    var rows = summaryRows(recs, ctx).filter(function (r) { return r.callIn + r.callOut === 0 && r.smsIn + r.smsOut > 0 && !isSenderId(r.b); });
    return { cols: SUMMARY_COLS, rows: rows };
  });

  report('night', 'Pattern', 'Night calls', 'Calls and SMS between 23:00 and 05:00, newest first.', function (recs, ctx) {
    return { cols: [col('t', 'Date & time', 'dt'), col('b', 'Other party', 'phone'), col('name', 'Name'), col('ty', 'Type'), col('d', 'Duration', 'dur'), col('c1', 'Cell')],
      rows: recs.filter(function (r) { return r.t && isLateNight(r.t); }).reverse().map(function (r) { return { t: r.t, b: r.b, name: nameFor(ctx, r.b) || r.bn || '', ty: r.ty, d: r.d, c1: r.c1 || '' }; }) };
  });
  report('hourly', 'Pattern', 'Hourly activity', 'Records in each hour of the day, with weekday split.', function (recs) {
    var rows = [];
    for (var h = 0; h < 24; h++) rows.push({ h: (h < 10 ? '0' : '') + h + ':00', total: 0, calls: 0, sms: 0, Sun: 0, Mon: 0, Tue: 0, Wed: 0, Thu: 0, Fri: 0, Sat: 0 });
    recs.forEach(function (r) {
      if (!r.t) return;
      var row = rows[hourOf(r.t)];
      row.total++; if (isCall(r.ty)) row.calls++; else if (isSms(r.ty)) row.sms++;
      row[WEEKDAYS[new Date(r.t).getUTCDay()]]++;
    });
    return { cols: [col('h', 'Hour'), col('total', 'Records', 'num'), col('calls', 'Calls', 'num'), col('sms', 'SMS', 'num')].concat(WEEKDAYS.map(function (w) { return col(w, w, 'num'); })), rows: rows };
  });
  report('daily', 'Pattern', 'Day by day', 'Activity per day with the first and last record of the day and where.', function (recs) {
    var rows = [];
    groupBy(recs.filter(function (r) { return r.t; }), function (r) { return dateKey(r.t); }).forEach(function (list) {
      var s = contactStats(list), f = list[0], l = list[list.length - 1];
      rows.push({ date: f.t, wd: WEEKDAYS[new Date(f.t).getUTCDay()], total: list.length, calls: s.callIn + s.callOut, sms: s.smsIn + s.smsOut, dur: s.dur,
        first: f.t, firstCell: f.c1 || '', last: l.t, lastCell: l.c1 || '' });
    });
    return { cols: [col('date', 'Date', 'date'), col('wd', 'Day'), col('total', 'Records', 'num'), col('calls', 'Calls', 'num'), col('sms', 'SMS', 'num'), col('dur', 'Talk time', 'dur'),
      col('first', 'First record', 'dt'), col('firstCell', 'First cell'), col('last', 'Last record', 'dt'), col('lastCell', 'Last cell')], rows: rows };
  });
  report('silence', 'Pattern', 'Off periods', 'Gaps of 12 hours or more with no record: phone off, out of coverage or not used.', function (recs) {
    var rows = [], prev = null;
    recs.forEach(function (r) {
      if (!r.t) return;
      if (prev && r.t - prev.t >= 12 * 3600000) {
        rows.push({ from: prev.t, to: r.t, hours: Math.round((r.t - prev.t) / 3600000), lastCell: prev.c1 || '', nextCell: r.c1 || '' });
      }
      prev = r;
    });
    return { cols: [col('from', 'Last record before', 'dt'), col('to', 'Next record', 'dt'), col('hours', 'Gap (hours)', 'num'), col('lastCell', 'Cell before'), col('nextCell', 'Cell after')],
      rows: rows.sort(function (x, y) { return y.hours - x.hours; }) };
  });
  report('single', 'Pattern', 'Single contacts', 'Parties seen exactly once.', function (recs, ctx) {
    var rows = [];
    groupBy(recs, function (r) { return r.b; }).forEach(function (list, b) {
      if (list.length === 1) { var r = list[0]; rows.push({ t: r.t, b: b, name: nameFor(ctx, b, list), ty: r.ty, d: r.d, c1: r.c1 || '' }); }
    });
    return { cols: [col('t', 'Date & time', 'dt'), col('b', 'Other party', 'phone'), col('name', 'Name'), col('ty', 'Type'), col('d', 'Duration', 'dur'), col('c1', 'Cell')],
      rows: rows.sort(function (x, y) { return y.t - x.t; }) };
  });
  // Contact profiling tags (same thresholds as investigationcamp CDR 2.0's published rules).
  report('profile', 'Pattern', 'Contact profiling', 'Behaviour tag per contact: one-way, night, burst, missed, short calls, single day.', function (recs, ctx) {
    var rows = [];
    groupBy(recs.filter(function (r) { return !isSenderId(r.b); }), function (r) { return r.b; }).forEach(function (list, b) {
      var s = contactStats(list), calls = list.filter(function (r) { return isCall(r.ty); });
      var shortN = calls.filter(function (r) { return r.d <= 10; }).length, missed = calls.filter(function (r) { return r.d === 0 && isIn(r.ty); }).length;
      var bursts = 0, run = 1;
      for (var i = 1; i < list.length; i++) {
        if (list[i].t && list[i - 1].t && list[i].t - list[i - 1].t <= 10 * 60000) { run++; if (run === 3) bursts++; } else run = 1;
      }
      var tags = [];
      var inN = s.callIn + s.smsIn, outN = s.callOut + s.smsOut;
      if (s.total >= 3 && outN === 0) tags.push('One-way incoming');
      if (s.total >= 3 && inN === 0) tags.push('One-way outgoing');
      if (s.total >= 3 && s.night / s.total > 0.5) tags.push('Night dominant');
      else if (s.total >= 3 && s.night / s.total > 0.2) tags.push('Night active');
      if (bursts >= 3) tags.push('Burst caller');
      if (calls.length > 5 && missed / calls.length > 0.5) tags.push('High missed');
      if (calls.length >= 3 && shortN / calls.length > 0.5) tags.push('Short calls');
      if (s.days === 1 && s.total >= 3) tags.push('Single day');
      rows.push({ b: b, name: nameFor(ctx, b, list), tags: tags.join(', ') || 'Normal', total: s.total, night: s.night, days: s.days, dur: s.dur });
    });
    return { cols: [col('b', 'Other party', 'phone'), col('name', 'Name'), col('tags', 'Profile'), col('total', 'Records', 'num'), col('night', 'Night', 'num'), col('days', 'Days', 'num'), col('dur', 'Talk time', 'dur')],
      rows: rows.sort(function (x, y) { return (y.tags !== 'Normal') - (x.tags !== 'Normal') || y.total - x.total; }) };
  });
  // Silent contacts: frequent for a while, then silent (Android GAP_ANALYSIS defaults 5 calls / 7-day span / 14 silent days).
  report('silent', 'Pattern', 'Went silent', 'Contacts with 5+ records over 7+ days that then stopped for 14+ days before the CDR ends.', function (recs, ctx) {
    var end = 0; recs.forEach(function (r) { if (r.t > end) end = r.t; });
    var rows = [];
    groupBy(recs.filter(function (r) { return !isSenderId(r.b); }), function (r) { return r.b; }).forEach(function (list, b) {
      var s = contactStats(list);
      var span = (s.last - s.first) / DAY, silent = (end - s.last) / DAY;
      if (s.total >= 5 && span >= 7 && silent >= 14) rows.push({ b: b, name: nameFor(ctx, b, list), total: s.total, first: s.first, last: s.last, silent: Math.floor(silent) });
    });
    return { cols: [col('b', 'Other party', 'phone'), col('name', 'Name'), col('total', 'Records', 'num'), col('first', 'First', 'dt'), col('last', 'Last contact', 'dt'), col('silent', 'Silent days', 'num')],
      rows: rows.sort(function (x, y) { return y.total - x.total; }) };
  });
  report('conference', 'Pattern', 'Conference calls', 'Two calls with different parties that overlap in time (a possible conference).', function (recs, ctx) {
    var calls = recs.filter(function (r) { return isCall(r.ty) && r.t && r.d > 0; }), rows = [];
    for (var i = 0; i < calls.length; i++) {
      var x = calls[i], xe = x.t + x.d * 1000;
      for (var j = i + 1; j < calls.length && calls[j].t < xe; j++) {
        var y = calls[j];
        if (y.b !== x.b) rows.push({ t: y.t, b1: x.b, n1: nameFor(ctx, x.b), b2: y.b, n2: nameFor(ctx, y.b), overlap: Math.round((Math.min(xe, y.t + y.d * 1000) - y.t) / 1000), c1: x.c1 || '' });
      }
    }
    return { cols: [col('t', 'Overlap starts', 'dt'), col('b1', 'Party 1', 'phone'), col('n1', 'Name 1'), col('b2', 'Party 2', 'phone'), col('n2', 'Name 2'), col('overlap', 'Overlap', 'dur'), col('c1', 'Cell')], rows: rows.reverse() };
  });
  report('forward', 'Pattern', 'Call forwarding', 'Records marked as forwarded calls.', function (recs, ctx) {
    return { cols: [col('t', 'Date & time', 'dt'), col('b', 'Caller', 'phone'), col('name', 'Name'), col('cf', 'Forwarded to', 'phone'), col('rt', 'Raw type'), col('d', 'Duration', 'dur')],
      rows: recs.filter(function (r) { return r.ty === 'CALL_FORWARD' || r.cf; }).reverse().map(function (r) { return { t: r.t, b: r.b, name: nameFor(ctx, r.b), cf: r.cf || '', rt: r.rt, d: r.d }; }) };
  });
  report('isd', 'Pattern', 'International (ISD)', 'Calls and SMS with numbers outside India.', function (recs, ctx) {
    var rows = summaryRows(recs.filter(function (r) { return r.isd; }), ctx);
    return { cols: SUMMARY_COLS, rows: rows };
  });
  report('new_numbers', 'Pattern', 'New numbers in window', 'Contacts whose first appearance falls inside the case offence window.', function (recs, ctx) {
    var w = ctx && ctx.window;
    if (!w || !w.from || !w.to) return { cols: SUMMARY_COLS, rows: [], note: 'Set the offence window (from / to) on the case to use this report.' };
    return { cols: SUMMARY_COLS, rows: summaryRows(recs, ctx).filter(function (r) { return r.first >= w.from && r.first <= w.to && !isSenderId(r.b); }) };
  }, { needs: 'window' });
  report('window', 'Pattern', 'Offence window', 'Every record inside the case offence window.', function (recs, ctx) {
    var w = ctx && ctx.window;
    if (!w || !w.from || !w.to) return { cols: [], rows: [], note: 'Set the offence window (from / to) on the case to use this report.' };
    return { cols: [col('t', 'Date & time', 'dt'), col('a', 'CDR number', 'phone'), col('b', 'Other party', 'phone'), col('name', 'Name'), col('ty', 'Type'), col('d', 'Duration', 'dur'), col('c1', 'Cell'), col('a1', 'Address')],
      rows: recs.filter(function (r) { return r.t >= w.from && r.t <= w.to; }).map(function (r) { return { t: r.t, a: r.a, b: r.b, name: nameFor(ctx, r.b) || r.bn || '', ty: r.ty, d: r.d, c1: r.c1 || '', a1: r.a1 || '' }; }) };
  }, { needs: 'window' });

  // ---- multi-party reports: `groups` = [{ key, label, recs, subjects:[numbers] }] (one group per accused or per file)
  function subjectsOf(groups) { var s = {}; groups.forEach(function (g) { g.subjects.forEach(function (n) { s[n] = g.label; }); }); return s; }
  report('common_numbers', 'Common', 'Common numbers', 'Numbers in contact with two or more of the selected accused / CDRs.', function (groups, ctx) {
    var subj = subjectsOf(groups), m = {};
    groups.forEach(function (g, gi) {
      groupBy(g.recs, function (r) { return r.b; }).forEach(function (list, b) {
        if (subj[b] || isSenderId(b)) return;
        var e = m[b] || (m[b] = { b: b, groups: {}, total: 0, list: list });
        e.groups[g.label] = (e.groups[g.label] || 0) + list.length; e.total += list.length;
      });
    });
    var rows = Object.keys(m).map(function (k) { return m[k]; }).filter(function (e) { return Object.keys(e.groups).length >= 2; }).map(function (e) {
      return { b: e.b, name: nameFor(ctx, e.b, e.list), n: Object.keys(e.groups).length, who: Object.keys(e.groups).map(function (g) { return g + ' (' + e.groups[g] + ')'; }).join('; '), total: e.total };
    });
    return { cols: [col('b', 'Number', 'phone'), col('name', 'Name'), col('n', 'Shared by', 'num'), col('who', 'With (records)'), col('total', 'Records', 'num')],
      rows: rows.sort(function (x, y) { return y.n - x.n || y.total - x.total; }) };
  }, { multi: true });
  report('target_to_target', 'Common', 'Accused to accused', 'Calls and SMS directly between the selected accused / CDR numbers.', function (groups, ctx) {
    var subj = subjectsOf(groups), rows = [];
    groups.forEach(function (g) {
      groupBy(g.recs.filter(function (r) { return subj[r.b] && subj[r.b] !== g.label; }), function (r) { return r.a + '|' + r.b; }).forEach(function (list) {
        var s = contactStats(list);
        rows.push({ from: g.label, a: list[0].a, to: subj[list[0].b], b: list[0].b, total: s.total, calls: s.callIn + s.callOut, sms: s.smsIn + s.smsOut, dur: s.dur, first: s.first, last: s.last });
      });
    });
    return { cols: [col('from', 'Accused / CDR'), col('a', 'Number', 'phone'), col('to', 'Contacted'), col('b', 'Their number', 'phone'), col('total', 'Records', 'num'),
      col('calls', 'Calls', 'num'), col('sms', 'SMS', 'num'), col('dur', 'Talk time', 'dur'), col('first', 'First', 'dt'), col('last', 'Last', 'dt')], rows: rows.sort(function (x, y) { return y.total - x.total; }) };
  }, { multi: true });
  report('common_imei', 'Common', 'Common handsets', 'Handsets (IMEI) used by two or more of the selected accused / CDRs.', function (groups) {
    var m = {};
    groups.forEach(function (g) { g.recs.forEach(function (r) { if (!r.im) return; var e = m[r.im] || (m[r.im] = { im: r.im, who: {}, sims: {} }); e.who[g.label] = 1; e.sims[r.a] = 1; }); });
    var rows = Object.keys(m).map(function (k) { return m[k]; }).filter(function (e) { return Object.keys(e.who).length >= 2; })
      .map(function (e) { return { im: e.im, n: Object.keys(e.who).length, who: Object.keys(e.who).join(', '), sims: Object.keys(e.sims).join(', ') }; });
    return { cols: [col('im', 'IMEI'), col('n', 'Shared by', 'num'), col('who', 'Accused / CDRs'), col('sims', 'SIMs in it')], rows: rows };
  }, { multi: true });
  report('common_cells', 'Common', 'Common towers', 'Towers used by two or more of the selected accused / CDRs.', function (groups) {
    var m = {};
    groups.forEach(function (g) { g.recs.forEach(function (r) { if (!r.c1) return; var e = m[r.c1] || (m[r.c1] = { c: r.c1, addr: r.a1 || '', who: {} }); e.who[g.label] = (e.who[g.label] || 0) + 1; if (!e.addr && r.a1) e.addr = r.a1; }); });
    var rows = Object.keys(m).map(function (k) { return m[k]; }).filter(function (e) { return Object.keys(e.who).length >= 2; })
      .map(function (e) { return { c: e.c, addr: e.addr, n: Object.keys(e.who).length, who: Object.keys(e.who).map(function (g) { return g + ' (' + e.who[g] + ')'; }).join('; ') }; });
    return { cols: [col('c', 'Cell ID'), col('addr', 'Address'), col('n', 'Shared by', 'num'), col('who', 'Accused / CDRs (records)')], rows: rows.sort(function (x, y) { return y.n - x.n; }) };
  }, { multi: true });
  report('meetings', 'Common', 'Possible meetings', 'Two of the selected on the same tower within 30 minutes of each other. An indicator, not proof of a meeting.', function (groups) {
    var ev = [];
    groups.forEach(function (g) { g.recs.forEach(function (r) { if (r.c1 && r.t) ev.push({ t: r.t, c: r.c1, addr: r.a1 || '', g: g.label }); }); });
    ev.sort(function (x, y) { return x.t - y.t; });
    var byCell = {}, rows = [], seen = {};
    ev.forEach(function (e) {
      var list = byCell[e.c] || (byCell[e.c] = []);
      while (list.length && e.t - list[0].t > 30 * 60000) list.shift();
      list.forEach(function (o) {
        if (o.g === e.g) return;
        var key = [o.g, e.g].sort().join('|') + '|' + e.c + '|' + dateKey(e.t) + '|' + hourOf(e.t);
        if (seen[key]) return; seen[key] = 1;
        rows.push({ t: o.t, c: e.c, addr: e.addr || o.addr, p1: o.g, p2: e.g, gap: Math.round((e.t - o.t) / 60000) });
      });
      list.push(e);
    });
    return { cols: [col('t', 'Time', 'dt'), col('c', 'Cell ID'), col('addr', 'Address'), col('p1', 'First'), col('p2', 'Second'), col('gap', 'Minutes apart', 'num')], rows: rows.reverse() };
  }, { multi: true });
  report('chains', 'Common', 'Call chains', 'One number contacted by two of the selected within 5 minutes (a relay or instruction chain).', function (groups, ctx) {
    var ev = [];
    groups.forEach(function (g) { g.recs.forEach(function (r) { if (r.t && !isSenderId(r.b)) ev.push({ t: r.t, b: r.b, g: g.label, ty: r.ty }); }); });
    ev.sort(function (x, y) { return x.t - y.t; });
    var last = {}, rows = [];
    ev.forEach(function (e) {
      var p = last[e.b];
      if (p && p.g !== e.g && e.t - p.t <= 5 * 60000) rows.push({ t1: p.t, p1: p.g, b: e.b, name: nameFor(ctx, e.b), t2: e.t, p2: e.g, gap: Math.round((e.t - p.t) / 60000) });
      last[e.b] = e;
    });
    return { cols: [col('t1', 'First contact', 'dt'), col('p1', 'By'), col('b', 'Number', 'phone'), col('name', 'Name'), col('t2', 'Second contact', 'dt'), col('p2', 'By'), col('gap', 'Minutes apart', 'num')], rows: rows.reverse() };
  }, { multi: true });

  /** SMS header (DLT sender id) to its brand code: AX-HDFCBK -> HDFCBK, JD-SBIINB-S -> SBIINB. Same rule as the Android app. */
  function smsBrand(id) {
    var p = String(id).split('-').filter(Boolean);
    if (p.length >= 3) return p[1];
    if (p.length === 2) return /^[A-Z]{2}$/.test(p[0]) ? p[1] : p[0];
    return p[0] || '';
  }

  function runReport(id, input, ctx) {
    var r = REPORTS.filter(function (x) { return x.id === id; })[0];
    if (!r) throw new Error('Unknown report: ' + id);
    return r.fn(input, ctx || {});
  }

  /** Headline numbers for a set of records (the accused / file card). */
  function overview(recs) {
    var s = contactStats(recs), parties = {}, imeis = {}, cells = {};
    recs.forEach(function (r) { parties[r.b] = 1; if (r.im) imeis[r.im] = 1; if (r.c1) cells[r.c1] = 1; });
    return { records: recs.length, calls: s.callIn + s.callOut, sms: s.smsIn + s.smsOut, talk: s.dur, first: s.first, last: s.last, days: s.days,
      parties: Object.keys(parties).length, imeis: Object.keys(imeis).length, cells: Object.keys(cells).length, night: s.night };
  }

  /**
   * Deterministic narrative for the PDF report (no AI: every sentence is computed from the records).
   * `recs` are one accused's records; returns an array of sentences.
   */
  function narrative(recs, ctx) {
    var o = overview(recs), out = [];
    if (!recs.length) return ['No CDR records are attached.'];
    out.push('The records cover ' + fmtDate(o.first) + ' to ' + fmtDate(o.last) + ' (' + o.days + ' active days): ' + o.calls + ' calls, ' + o.sms +
      ' SMS and ' + fmtDur(o.talk) + ' of talk time with ' + o.parties + ' different parties.');
    var top = summaryRows(recs, ctx).filter(function (r) { return !isSenderId(r.b); }).slice(0, 3);
    if (top.length) out.push('Most frequent contacts: ' + top.map(function (r) { return r.b + (r.name ? ' (' + r.name + ')' : '') + ', ' + r.total + ' records'; }).join('; ') + '.');
    var home = cellRows(recs, function (r) { var h = hourOf(r.t); return r.t && (h >= 21 || h < 7); })[0];
    var work = cellRows(recs, function (r) { var h = hourOf(r.t); return r.t && h >= 10 && h < 18; })[0];
    if (home) out.push('At night the phone is most often on cell ' + home.c + (home.addr ? ' (' + home.addr + ')' : '') + ', a likely home location.');
    if (work && (!home || work.c !== home.c)) out.push('During working hours it is most often on cell ' + work.c + (work.addr ? ' (' + work.addr + ')' : '') + '.');
    if (o.imeis > 1) out.push(o.imeis + ' different handsets (IMEI) were used; see Handset changes.');
    var night = recs.filter(function (r) { return r.t && isLateNight(r.t); }).length;
    if (night) out.push(night + ' records (' + Math.round(night * 100 / recs.length) + '%) fall between 23:00 and 05:00.');
    var gaps = runReport('silence', recs).rows;
    if (gaps.length) out.push('The longest silence is ' + gaps[0].hours + ' hours, from ' + fmtDT(gaps[0].from) + ' to ' + fmtDT(gaps[0].to) + '.');
    var isd = recs.filter(function (r) { return r.isd; }).length;
    if (isd) out.push(isd + ' records involve international numbers.');
    return out;
  }

  return {
    ALIASES: ALIASES, REPORTS: REPORTS,
    mapColumns: mapColumns, parseDelimitedText: parseDelimitedText, parseCdrTables: parseCdrTables, parseCdrText: parseCdrText,
    normalizePhone: normalizePhone, normalizeCallType: normalizeCallType, parseDateTime: parseDateTime, parseDuration: parseDuration,
    isMobile: isMobile, isSenderId: isSenderId, isCall: isCall, isSms: isSms, smsBrand: smsBrand,
    runReport: runReport, overview: overview, narrative: narrative, summaryRows: summaryRows,
    fmtDT: fmtDT, fmtDate: fmtDate, fmtTime: fmtTime, fmtDur: fmtDur, dateKey: dateKey
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TRN_CDR;
