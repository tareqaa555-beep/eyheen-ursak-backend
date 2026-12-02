/* ==========================================================================
   qr.js — مُرمِّز QR صغير مكتوب داخل التطبيق، بلا أي مكتبة خارجية أو CDN.
   الوضع: بايت (UTF-8)، تصحيح الأخطاء L، الإصدارات ١–١٠ (حتى ٢٧١ بايت).
   يعيد مصفوفة مربعة من true/false فقط؛ الرسم على canvas يقوم به استدعاء آخر.
   ========================================================================== */
(function (root) {
  'use strict';

  /* عدد كلمات التصحيح لكل بلوك + توزيع البلوكات (المستوى L) */
  var ECC = {
    1: [7, [[1, 19]]],
    2: [10, [[1, 34]]],
    3: [15, [[1, 55]]],
    4: [20, [[1, 80]]],
    5: [26, [[1, 108]]],
    6: [18, [[2, 68]]],
    7: [20, [[2, 78]]],
    8: [24, [[2, 97]]],
    9: [30, [[2, 116]]],
    10: [18, [[2, 68], [2, 69]]]
  };
  var ALIGN = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34],
    7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50]
  };

  /* ── حقل جالوا GF(256) بالكثير الحدود 0x11D ── */
  var EXP = new Uint8Array(512), LOG = new Uint8Array(256);
  (function () {
    var x = 1;
    for (var i = 0; i < 255; i += 1) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
    for (var k = 255; k < 512; k += 1) EXP[k] = EXP[k - 255];
  })();
  function fmul(a, b) { return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]]; }

  var genCache = {};
  function generator(n) {
    if (genCache[n]) return genCache[n];
    var g = [1];
    for (var i = 0; i < n; i += 1) {
      var next = new Array(g.length + 1).fill(0);
      for (var j = 0; j < g.length; j += 1) {
        next[j] ^= g[j];
        next[j + 1] ^= fmul(g[j], EXP[i]);
      }
      g = next;
    }
    genCache[n] = g;
    return g;
  }

  function eccBytes(data, count) {
    var g = generator(count);
    var res = new Array(data.length + count).fill(0);
    for (var i = 0; i < data.length; i += 1) res[i] = data[i];
    for (var k = 0; k < data.length; k += 1) {
      var coef = res[k];
      if (coef === 0) continue;
      for (var j = 0; j < g.length; j += 1) res[k + j] ^= fmul(g[j], coef);
    }
    return res.slice(data.length);
  }

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(str));
    var out = [];
    for (var i = 0; i < str.length; i += 1) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0xd800 || c >= 0xe000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else {
        i += 1;
        var cp = 0x10000 + (((c & 0x3ff) << 10) | (str.charCodeAt(i) & 0x3ff));
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      }
    }
    return out;
  }

  function dataCapacity(v) {
    var groups = ECC[v][1], total = 0;
    for (var i = 0; i < groups.length; i += 1) total += groups[i][0] * groups[i][1];
    return total;
  }

  function pickVersion(byteLen) {
    for (var v = 1; v <= 10; v += 1) {
      var bits = 4 + (v <= 9 ? 8 : 16) + byteLen * 8;
      if (bits <= dataCapacity(v) * 8) return v;
    }
    return 0;
  }

  function buildCodewords(bytes, version) {
    var cap = dataCapacity(version);
    var bits = [];
    function push(value, len) { for (var i = len - 1; i >= 0; i -= 1) bits.push((value >> i) & 1); }
    push(4, 4);                                   /* وضع البايت */
    push(bytes.length, version <= 9 ? 8 : 16);     /* طول البيانات */
    for (var i = 0; i < bytes.length; i += 1) push(bytes[i], 8);
    var maxBits = cap * 8;
    var term = Math.min(4, maxBits - bits.length);
    for (var t = 0; t < term; t += 1) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    var words = [];
    for (var b = 0; b < bits.length; b += 8) {
      var v = 0;
      for (var k = 0; k < 8; k += 1) v = (v << 1) | bits[b + k];
      words.push(v);
    }
    var pad = [0xec, 0x11], p = 0;
    while (words.length < cap) { words.push(pad[p % 2]); p += 1; }
    return words;
  }

  function interleave(words, version) {
    var ecCount = ECC[version][0];
    var groups = ECC[version][1];
    var blocks = [], offset = 0;
    for (var g = 0; g < groups.length; g += 1) {
      for (var n = 0; n < groups[g][0]; n += 1) {
        var len = groups[g][1];
        var data = words.slice(offset, offset + len);
        offset += len;
        blocks.push({ data: data, ec: eccBytes(data, ecCount) });
      }
    }
    var out = [];
    var maxData = 0;
    blocks.forEach(function (bl) { if (bl.data.length > maxData) maxData = bl.data.length; });
    for (var i = 0; i < maxData; i += 1) {
      blocks.forEach(function (bl) { if (i < bl.data.length) out.push(bl.data[i]); });
    }
    for (var j = 0; j < ecCount; j += 1) {
      blocks.forEach(function (bl) { out.push(bl.ec[j]); });
    }
    return out;
  }

  function makeMatrix(version) {
    var size = version * 4 + 17;
    var m = [], reserved = [];
    for (var r = 0; r < size; r += 1) {
      m.push(new Array(size).fill(false));
      reserved.push(new Array(size).fill(false));
    }
    function setFn(y, x, dark) { if (y >= 0 && y < size && x >= 0 && x < size) { m[y][x] = dark; reserved[y][x] = true; } }

    /* أنماط الموقع الثلاثة + الفواصل */
    [[0, 0], [size - 7, 0], [0, size - 7]].forEach(function (p) {
      for (var dy = -1; dy <= 7; dy += 1) {
        for (var dx = -1; dx <= 7; dx += 1) {
          var y = p[1] + dy, x = p[0] + dx;
          if (y < 0 || y >= size || x < 0 || x >= size) continue;
          var inner = dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6;
          var dark = inner && (dy === 0 || dy === 6 || dx === 0 || dx === 6 ||
            (dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4));
          setFn(y, x, dark);
        }
      }
    });

    /* التوقيت */
    for (var i = 8; i < size - 8; i += 1) {
      setFn(6, i, i % 2 === 0);
      setFn(i, 6, i % 2 === 0);
    }

    /* أنماط المحاذاة */
    var al = ALIGN[version];
    for (var a = 0; a < al.length; a += 1) {
      for (var b = 0; b < al.length; b += 1) {
        var cy = al[a], cx = al[b];
        if ((cy === 6 && cx === 6) || (cy === 6 && cx === size - 7) || (cy === size - 7 && cx === 6)) continue;
        for (var yy = -2; yy <= 2; yy += 1) {
          for (var xx = -2; xx <= 2; xx += 1) {
            setFn(cy + yy, cx + xx, Math.max(Math.abs(yy), Math.abs(xx)) !== 1);
          }
        }
      }
    }

    /* الوحدة الداكنة + مساحات معلومات التنسيق والإصدار */
    setFn(size - 8, 8, true);
    for (var f = 0; f <= 8; f += 1) {
      if (f !== 6) { reserved[8][f] = true; reserved[f][8] = true; }
    }
    reserved[8][8] = true;
    /* النسخة الثانية من معلومات التنسيق + الوحدة الداكنة */
    for (var r1 = 0; r1 < 8; r1 += 1) {
      reserved[8][size - 1 - r1] = true;
      reserved[size - 1 - r1][8] = true;
    }
    if (version >= 7) {
      for (var v1 = 0; v1 < 6; v1 += 1) {
        for (var v2 = 0; v2 < 3; v2 += 1) {
          reserved[size - 11 + v2][v1] = true;
          reserved[v1][size - 11 + v2] = true;
        }
      }
    }
    return { matrix: m, reserved: reserved, size: size };
  }

  function placeData(mm, codewords) {
    var bits = [];
    codewords.forEach(function (w) { for (var i = 7; i >= 0; i -= 1) bits.push((w >> i) & 1); });
    var size = mm.size, idx = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert += 1) {
        for (var j = 0; j < 2; j += 1) {
          var x = right - j;
          var upward = ((right + 1) & 2) === 0;
          var y = upward ? size - 1 - vert : vert;
          if (!mm.reserved[y][x]) {
            var dark = false;
            if (idx < bits.length) { dark = bits[idx] === 1; idx += 1; }
            mm.matrix[y][x] = dark;
          }
        }
      }
    }
  }

  function maskFn(mask, y, x) {
    switch (mask) {
      case 0: return (y + x) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (y + x) % 3 === 0;
      case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
      case 5: return (y * x) % 2 + (y * x) % 3 === 0;
      case 6: return ((y * x) % 2 + (y * x) % 3) % 2 === 0;
      case 7: return ((y + x) % 2 + (y * x) % 3) % 2 === 0;
      default: return false;
    }
  }

  function applyMask(mm, mask) {
    for (var y = 0; y < mm.size; y += 1) {
      for (var x = 0; x < mm.size; x += 1) {
        if (!mm.reserved[y][x] && maskFn(mask, y, x)) mm.matrix[y][x] = !mm.matrix[y][x];
      }
    }
  }

  function bchFormat(data) {
    var d = data << 10;
    for (var i = 14; i >= 10; i -= 1) {
      if ((d >> i) & 1) d ^= 0x537 << (i - 10);
    }
    return ((data << 10) | d) ^ 0x5412;
  }

  function placeFormat(mm, mask) {
    /* المستوى L = 01 — خمس بتات ثم ١٠ بت BCH */
    var bits = bchFormat((1 << 3) | mask);
    var n = mm.size;
    for (var i = 0; i < 15; i += 1) {
      var mod = ((bits >> i) & 1) === 1;
      if (i < 6) mm.matrix[i][8] = mod;
      else if (i < 8) mm.matrix[i + 1][8] = mod;
      else mm.matrix[n - 15 + i][8] = mod;

      if (i < 8) mm.matrix[8][n - i - 1] = mod;
      else if (i < 9) mm.matrix[8][15 - i - 1 + 1] = mod;
      else mm.matrix[8][15 - i - 1] = mod;
    }
    mm.matrix[n - 8][8] = true;
  }

  function placeVersion(mm, version) {
    if (version < 7) return;
    var d = version << 12;
    for (var i = 17; i >= 12; i -= 1) {
      if ((d >> i) & 1) d ^= 0x1f25 << (i - 12);
    }
    var bits = (version << 12) | d;
    for (var k = 0; k < 18; k += 1) {
      var dark = ((bits >> k) & 1) === 1;
      var y = Math.floor(k / 3), x = mm.size - 11 + (k % 3);
      mm.matrix[y][x] = dark;
      mm.matrix[x][y] = dark;
    }
  }

  function penalty(m) {
    var size = m.length, score = 0, x, y, run, dark;
    /* 1) سلاسل متشابهة */
    for (y = 0; y < size; y += 1) {
      run = 1; dark = m[y][0];
      for (x = 1; x < size; x += 1) {
        if (m[y][x] === dark) { run += 1; if (run === 5) score += 3; else if (run > 5) score += 1; }
        else { dark = m[y][x]; run = 1; }
      }
    }
    for (x = 0; x < size; x += 1) {
      run = 1; dark = m[0][x];
      for (y = 1; y < size; y += 1) {
        if (m[y][x] === dark) { run += 1; if (run === 5) score += 3; else if (run > 5) score += 1; }
        else { dark = m[y][x]; run = 1; }
      }
    }
    /* 2) مربعات 2×2 */
    for (y = 0; y < size - 1; y += 1) {
      for (x = 0; x < size - 1; x += 1) {
        var v = m[y][x];
        if (v === m[y][x + 1] && v === m[y + 1][x] && v === m[y + 1][x + 1]) score += 3;
      }
    }
    /* 3) أنماط تشبه علامات الموقع */
    var pat = [true, false, true, true, true, false, true, false, false, false, false];
    var patR = pat.slice().reverse();
    function matches(arr, i, p) {
      for (var k = 0; k < p.length; k += 1) if (arr[i + k] !== p[k]) return false;
      return true;
    }
    for (y = 0; y < size; y += 1) {
      var row = m[y];
      for (x = 0; x <= size - 11; x += 1) {
        if (matches(row, x, pat) || matches(row, x, patR)) score += 40;
      }
    }
    for (x = 0; x < size; x += 1) {
      var col = [];
      for (y = 0; y < size; y += 1) col.push(m[y][x]);
      for (y = 0; y <= size - 11; y += 1) {
        if (matches(col, y, pat) || matches(col, y, patR)) score += 40;
      }
    }
    /* 4) نسبة الداكن */
    var darkCount = 0;
    for (y = 0; y < size; y += 1) for (x = 0; x < size; x += 1) if (m[y][x]) darkCount += 1;
    var ratio = Math.abs((darkCount * 100) / (size * size) - 50);
    score += Math.floor(ratio / 5) * 10;
    return score;
  }

  function encode(text) {
    var bytes = utf8Bytes(String(text));
    var version = pickVersion(bytes.length);
    if (!version) throw new Error('النص أطول من سعة المرمز');
    var words = buildCodewords(bytes, version);
    var codewords = interleave(words, version);

    var best = null;
    for (var mask = 0; mask < 8; mask += 1) {
      var mm = makeMatrix(version);
      placeData(mm, codewords);
      placeVersion(mm, version);
      applyMask(mm, mask);
      placeFormat(mm, mask);
      var p = penalty(mm.matrix);
      if (!best || p < best.penalty) best = { matrix: mm.matrix, penalty: p, mask: mask };
    }
    return { size: best.matrix.length, version: version, mask: best.mask, matrix: best.matrix };
  }

  var api = { encode: encode };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.EyhQR = api;
})(typeof window !== 'undefined' ? window : this);
