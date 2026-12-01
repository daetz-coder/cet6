/* ============================================================================
 * CET-6 手写批注 · 原型模块（2026-12）
 * ----------------------------------------------------------------------------
 * 设计要点：
 *  1) 笔迹保留段落归一化坐标，贴近文字的新笔迹额外记录起笔字符。
 *  2) 画布位于正文坐标系，只绘制 visualViewport 中可见的区域。
 *  3) 单指滚动、笔尖书写，双指缩放由浏览器处理。
 *  4) 数据落 IndexedDB（主）+ localStorage（防丢缓冲），无后端也能跨天记住。
 * ========================================================================== */
(function () {
  'use strict';
  if (window.CET6Ink) return;

  var CFG = window.CET6_INK || {};
  var ROOT_SEL = CFG.root || 'main';
  var PAGE_ID = ((document.body && document.body.getAttribute('data-id')) || location.pathname)
    .replace(/[^\w\-.]/g, '_');
  var BUF_PREFIX = 'cet6_ink_buf:';
  var BUF_KEY = BUF_PREFIX + PAGE_ID;
  var DB_NAME = 'cet6-ink';
  var SAVE_DELAY = 600;

  var COLORS = ['#e5484d', '#2f6fdb', '#0f9d76', '#f59e0b'];
  var WIDTHS = { pen: 2.6, hl: 24 };

  var ICONS = {
    expand: '<path d="M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6"/>',
    pen: '<path d="M4.5 19.5l4.4-1.1L20 6.9a2.3 2.3 0 0 0-3.2-3.2L4.9 14.9z"/><path d="M14.2 5.4l3.7 3.7"/>',
    hl: '<path d="M6.5 14.5L15 5.8a2.2 2.2 0 0 1 3.2 3.1l-8.6 8.6z"/><path d="M5 20h14"/><path d="M7.5 17.5l2.7-2.7"/>',
    eraser: '<path d="M4.5 20h15"/><path d="M8.8 17.7l-3.6-3.6a1.6 1.6 0 0 1 0-2.3l7.1-7.1a1.6 1.6 0 0 1 2.3 0l3.6 3.6a1.6 1.6 0 0 1 0 2.3l-7.1 7.1z"/>',
    undo: '<path d="M9 7L4 12l5 5"/><path d="M4 12h10a5 5 0 0 1 0 10h-2"/>',
    redo: '<path d="M15 7l5 5-5 5"/><path d="M20 12H10a5 5 0 0 0 0 10h2"/>',
    trash: '<path d="M5 7h14"/><path d="M10 7V4.8h4V7"/><path d="M7 7l1 12h8l1-12"/>',
    eye: '<path d="M2.5 12S6 6.2 12 6.2 21.5 12 21.5 12 18 17.8 12 17.8 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
    check: '<path d="M5 12.5l4.2 4.2L19 6.5"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v6"/><circle cx="12" cy="7.8" r="1.1" fill="currentColor" stroke="none"/>'
  };

  var anchors = {};      // id -> element
  var sigOf = {};        // id -> 内容签名
  var rootEl = null;

  var inkLayer, canvas, ctx, fab, bar, hud, toastEl;
  var active = false;
  var dirty = false;
  var tool = 'pen';
  var color = COLORS[0];
  var strokes = [];
  var history = [[]], hIdx = 0;
  var rectGen = 0, rectCache = {};
  var drawing = null, pan = null, penCooldown = 0;
  var eraseGesture = null;
  var saveTimer = 0, pendingSave = null, toastTimer = 0;
  var inertiaFrame = 0, restored = false, suppressContentClick = false;
  var hudOn = false;
  var inkHidden = false;
  var introDone = false;
  var lastFrame = 0;

  /* ---------------------------------------------------------------- 工具块 */

  function sig(el) {
    var t = (el.textContent || '').replace(/\s+/g, ' ').trim();
    return el.tagName + '#' + t.length + '#' + t.slice(0, 24);
  }

  function collectBlocks() {
    rootEl = document.querySelector(ROOT_SEL) || document.body;
    var sel = 'h1,h2,h3,h4,p,li,blockquote,summary,.q,.card,.part';
    var list = [rootEl].concat([].slice.call(rootEl.querySelectorAll(sel)));
    var i = 0;
    list.forEach(function (el) {
      if (el.getAttribute('data-ink-id')) return;
      var id = 'b' + (i++);
      el.setAttribute('data-ink-id', id);
      anchors[id] = el;
      sigOf[id] = sig(el);
    });
  }

  function anchorForPoint(x, y) {
    var el = document.elementFromPoint(x, y);
    while (el && !el.getAttribute('data-ink-id') && el !== rootEl) el = el.parentElement;
    return el && el.getAttribute('data-ink-id') ? el : rootEl;
  }

  function textPin(el, x, y) {
    var range;
    if (document.caretPositionFromPoint) {
      var pos = document.caretPositionFromPoint(x, y);
      if (!pos) return null;
      range = document.createRange();
      range.setStart(pos.offsetNode, pos.offset);
    } else if (document.caretRangeFromPoint) {
      range = document.caretRangeFromPoint(x, y);
    }
    if (!range) return null;
    var node = range.startContainer;
    if (node.nodeType !== 3 || !node.length || !el.contains(node)) return null;
    var offset = Math.min(range.startOffset, node.length - 1);
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    var box = range.getBoundingClientRect();
    if (!box.height || x < box.left - 12 || x > box.right + 12 ||
        y < box.top - 8 || y > box.bottom + 8) return null;
    var path = [];
    while (node !== el) {
      path.unshift(Array.prototype.indexOf.call(node.parentNode.childNodes, node));
      node = node.parentNode;
    }
    return { path: path, offset: offset, char: range.toString(), height: box.height,
      dx: x - box.left, dy: y - box.top };
  }

  function pinnedBox(el, pin) {
    var node = el;
    for (var i = 0; node && i < pin.path.length; i++) node = node.childNodes[pin.path[i]];
    if (!node || node.nodeType !== 3 || node.data[pin.offset] !== pin.char) return null;
    var range = document.createRange();
    range.setStart(node, pin.offset);
    range.setEnd(node, pin.offset + 1);
    var box = range.getBoundingClientRect();
    return box.height ? box : null;
  }

  function invalidateLayout() {
    rectGen++;
    requestDraw();
  }

  function anchorRect(id) {
    var c = rectCache[id];
    if (c && c.gen === rectGen) return c;
    var el = anchors[id];
    var r = { gen: rectGen, x: 0, y: 0, w: 0, h: 0 };
    if (el && el.isConnected) {
      var b = el.getBoundingClientRect();
      if (b.width > 0.5 && b.height > 0.5) {
        var origin = inkLayer.getBoundingClientRect();
        r.x = b.left - origin.left;
        r.y = b.top - origin.top;
        r.w = b.width;
        r.h = b.height;
      }
    }
    rectCache[id] = r;
    return r;
  }

  /* 每个笔迹的页面坐标几何（按 layoutGen 缓存） */
  function geom(st) {
    if (st._g && st._g.gen === rectGen) return st._g;
    var r = anchorRect(st.a);
    var g = { gen: rectGen, pts: null, bb: null };
    if (r.w > 0 && r.h > 0) {
      var box = st.pin && pinnedBox(anchors[st.a], st.pin);
      if (box) {
        var origin = inkLayer.getBoundingClientRect();
        var scale = box.height / st.pin.height;
        var w = st.pin.w * scale, h = st.pin.h * scale;
        r = { x: box.left - origin.left + st.pin.dx * scale - st.s[0] * w,
          y: box.top - origin.top + st.pin.dy * scale - st.s[1] * h, w: w, h: h };
      }
      var n = st.s.length / 3;
      var pts = new Array(n);
      var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (var i = 0; i < n; i++) {
        var x = r.x + st.s[i * 3] * r.w;
        var y = r.y + st.s[i * 3 + 1] * r.h;
        pts[i] = { x: x, y: y, p: st.s[i * 3 + 2] };
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
      g.pts = pts;
      g.bb = [x0, y0, x1, y1];
    }
    st._g = g;
    return g;
  }

  /* ------------------------------------------------------------ 笔迹 → 轮廓 */

  function radiusOf(st, p) {
    var base = st.w * 0.5;
    if (st.t === 'hl') return base;
    var k = st.fp ? 1 : (0.45 + 0.95 * p);
    return Math.max(0.35, base * k);
  }

  function outline(pts, st, capSamples) {
    var n = pts.length;
    var out = [];
    if (n === 1) {
      var r0 = radiusOf(st, pts[0].p);
      for (var a = 0; a < 16; a++) {
        var ang = a / 16 * Math.PI * 2;
        out.push([pts[0].x + Math.cos(ang) * r0, pts[0].y + Math.sin(ang) * r0]);
      }
      return out;
    }
    var L = [], R = [], NL = [];
    for (var i = 0; i < n; i++) {
      var pv = pts[Math.max(0, i - 1)], nx = pts[Math.min(n - 1, i + 1)];
      var dx = nx.x - pv.x, dy = nx.y - pv.y;
      var len = Math.sqrt(dx * dx + dy * dy) || 1;
      var nxn = -dy / len, nyn = dx / len;
      var r = radiusOf(st, pts[i].p);
      L.push([pts[i].x + nxn * r, pts[i].y + nyn * r]);
      R.push([pts[i].x - nxn * r, pts[i].y - nyn * r]);
      NL.push([nxn, nyn, r]);
    }
    for (i = 0; i < n; i++) out.push(L[i]);

    // 终点圆头：从左法线角出发，逆时针扫到右法线角，经过 +方向
    var e = n - 1;
    var aL = Math.atan2(NL[e][1], NL[e][0]);
    var re = NL[e][2];
    for (var k = 1; k <= capSamples; k++) {
      var t = aL - Math.PI * (k / capSamples);
      out.push([pts[e].x + Math.cos(t) * re, pts[e].y + Math.sin(t) * re]);
    }
    for (i = n - 1; i >= 0; i--) out.push(R[i]);

    // 起点圆头：从右法线角（aL+PI）扫回左法线角，经过 -方向
    var a0 = Math.atan2(NL[0][1], NL[0][0]) + Math.PI;
    var rs = NL[0][2];
    for (k = 1; k <= capSamples; k++) {
      var t2 = a0 - Math.PI * (k / capSamples);
      out.push([pts[0].x + Math.cos(t2) * rs, pts[0].y + Math.sin(t2) * rs]);
    }
    return out;
  }

  function drawStroke(st) {
    var g = geom(st);
    if (!g.pts) return;
    var o = outline(g.pts, st, 10);
    ctx.beginPath();
    ctx.moveTo(o[0][0], o[0][1]);
    for (var i = 1; i < o.length; i++) ctx.lineTo(o[i][0], o[i][1]);
    ctx.closePath();
    ctx.fillStyle = st.c;
    ctx.globalAlpha = st.t === 'hl' ? 0.3 : 1;
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  /* --------------------------------------------------------------- 渲染循环 */

  var drawPending = false;

  function requestDraw() {
    if (drawPending) return;
    drawPending = true;
    requestAnimationFrame(frame);
  }

  function refreshCanvas() {
    if (!canvas) return;
    var show = (active || strokes.length > 0) && !inkHidden;
    canvas.classList.toggle('on', show);
    if (show) requestDraw();
  }

  function setHidden(v) {
    if (v) finishDrawing();
    inkHidden = !!v;
    try { localStorage.setItem('cet6_ink_hidden', inkHidden ? '1' : '0'); } catch (e) {}
    var btn = document.getElementById('inkEye');
    if (btn) btn.classList.toggle('off', inkHidden);
    refreshCanvas();
  }

  function resetPage() {
    strokes = [];
    history = [[]];
    hIdx = 0;
    saveData(true);
    refreshCanvas();
    refreshButtons();
  }

  function frame() {
    drawPending = false;
    if (!active && !strokes.length) return;
    draw();
  }

  function draw() {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var view = window.visualViewport;
    var w = Math.ceil(view ? view.width : window.innerWidth);
    var h = Math.ceil(view ? view.height : window.innerHeight);
    var sx = Math.floor(view ? view.pageLeft : window.scrollX);
    var sy = Math.floor(view ? view.pageTop : window.scrollY);
    canvas.style.transform = 'translate(' + sx + 'px,' + sy + 'px)';
    var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(dpr, 0, 0, dpr, -sx * dpr, -sy * dpr);
    var vx0 = sx - 60, vy0 = sy - 60, vx1 = sx + w + 60, vy1 = sy + h + 60;
    for (var i = 0; i < strokes.length; i++) {
      var st = strokes[i];
      var g = geom(st);
      if (!g.bb) continue;
      if (g.bb[2] < vx0 || g.bb[0] > vx1 || g.bb[3] < vy0 || g.bb[1] > vy1) continue;
      drawStroke(st);
    }
    // 正在画的那一笔
    if (drawing && drawing.live && drawing.live.length > 1) {
      var tmp = { t: drawing.t, c: drawing.c, w: drawing.w, s: [], fp: drawing.fp };
      for (var j = 0; j < drawing.live.length; j++) {
        var q = drawing.live[j];
        tmp.s.push(q.u, q.v, q.p);
      }
      var fake = { a: drawing.a, s: tmp.s, c: tmp.c, w: tmp.w, t: tmp.t, fp: tmp.fp };
      // 直接按页面坐标画，避免依赖已提交笔迹
      var pts = drawing.live.map(function (q) {
        return { x: drawing.rect.x + q.u * drawing.rect.w, y: drawing.rect.y + q.v * drawing.rect.h, p: q.p };
      });
      var o = outline(pts, fake, 10);
      ctx.beginPath();
      ctx.moveTo(o[0][0], o[0][1]);
      for (var m = 1; m < o.length; m++) ctx.lineTo(o[m][0], o[m][1]);
      ctx.closePath();
      ctx.fillStyle = fake.c;
      ctx.globalAlpha = fake.t === 'hl' ? 0.3 : 1;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  /* --------------------------------------------------------------- 输入处理 */

  function isPen(e) {
    return e.pointerType === 'pen' ||
      (e.pointerType === 'mouse' && !navigator.maxTouchPoints &&
       window.matchMedia('(pointer: fine)').matches && e.button === 0);
  }

  function now() { return performance.now(); }

  function addPoint(cx, cy, pressure) {
    if (!drawing) return;
    var r = drawing.rect;
    if (r.w <= 0 || r.h <= 0) return;
    var origin = inkLayer.getBoundingClientRect();
    var u = (cx - origin.left - r.x) / r.w;
    var v = (cy - origin.top - r.y) / r.h;
    var last = drawing.live[drawing.live.length - 1];
    if (last) {
      var dx = (u - last.u) * r.w, dy = (v - last.v) * r.h;
      if (dx * dx + dy * dy < 0.36) return;   // < 0.6 CSS px 的重复点丢掉
    }
    var p = pressure > 0 ? pressure : 0.5;
    if (drawing.pen && pressure > 0) drawing.fp = false;
    drawing.live.push({ u: u, v: v, p: p });
    requestDraw();
  }

  function startStroke(e) {
    var el = anchorForPoint(e.clientX, e.clientY);
    var id = el.getAttribute('data-ink-id');
    var b = el.getBoundingClientRect();
    if (b.width <= 0 || b.height <= 0) return;
    var w = tool === 'hl' ? WIDTHS.hl : WIDTHS.pen * (1 + (e.pressure > 0.85 ? 0.15 : 0));
    var origin = inkLayer.getBoundingClientRect();
    var pin = textPin(el, e.clientX, e.clientY);
    if (pin) { pin.w = b.width; pin.h = b.height; }
    drawing = {
      pin: pin,
      pointerId: e.pointerId,
      a: id,
      rect: { x: b.left - origin.left, y: b.top - origin.top, w: b.width, h: b.height },
      live: [],
      t: tool,
      c: color,
      w: w,
      pen: e.pointerType === 'pen',
      fp: true,
      id: Date.now() + '-' + Math.random().toString(36).slice(2, 7)
    };
    addPoint(e.clientX, e.clientY, e.pressure);
    requestDraw();
  }

  function endStroke() {
    if (!drawing) return;
    var d = drawing;
    drawing = null;
    if (!d.live.length) { requestDraw(); return; }
    var pts = d.live;
    if (pts.length > 2) pts = simplify(pts, d.rect, 0.5);
    var s = [];
    for (var i = 0; i < pts.length; i++) {
      s.push(round4(pts[i].u), round4(pts[i].v), round4(pts[i].p));
    }
    var st = {
      i: d.id, a: d.a, pin: d.pin, c: d.c, w: d.w, t: d.t, fp: d.fp ? 1 : 0, s: s
    };
    strokes = strokes.concat([st]);
    pushHistory(strokes);
    saveData(false);
    refreshCanvas();
  }

  function round4(v) { return Math.round(v * 10000) / 10000; }

  function simplify(pts, rect, tol) {
    var n = pts.length;
    if (n < 3) return pts;
    var keep = new Array(n);
    keep[0] = keep[n - 1] = 1;
    var stack = [[0, n - 1]];
    var t2 = tol * tol;
    while (stack.length) {
      var seg = stack.pop(), a = seg[0], b = seg[1];
      var ax = pts[a].u * rect.w, ay = pts[a].v * rect.h;
      var bx = pts[b].u * rect.w, by = pts[b].v * rect.h;
      var best = -1, bd = t2;
      for (var i = a + 1; i < b; i++) {
        var px = pts[i].u * rect.w, py = pts[i].v * rect.h;
        var d = segDist2(px, py, ax, ay, bx, by);
        if (d > bd) { bd = d; best = i; }
      }
      if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
    }
    var out = [];
    for (var j = 0; j < n; j++) if (keep[j]) out.push(pts[j]);
    return out;
  }

  function segDist2(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    var l2 = dx * dx + dy * dy;
    var t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    var qx = ax + t * dx, qy = ay + t * dy;
    return (px - qx) * (px - qx) + (py - qy) * (py - qy);
  }

  /* ------------------------------------------------------------------ 橡皮 */

  function hitStroke(x, y) {
    for (var i = strokes.length - 1; i >= 0; i--) {
      var st = strokes[i], g = geom(st);
      if (!g.pts) continue;
      if (x < g.bb[0] - 14 || x > g.bb[2] + 14 || y < g.bb[1] - 14 || y > g.bb[3] + 14) continue;
      if (g.pts.length === 1) {
        if (Math.hypot(x - g.pts[0].x, y - g.pts[0].y) < 14) return i;
        continue;
      }
      for (var j = 1; j < g.pts.length; j++) {
        if (segDist2(x, y, g.pts[j - 1].x, g.pts[j - 1].y, g.pts[j].x, g.pts[j].y) < 144) return i;
      }
    }
    return -1;
  }

  function eraseAt(x, y) {
    var idx = hitStroke(x, y);
    if (idx < 0) return false;
    if (!eraseGesture) eraseGesture = { work: strokes.slice(), removed: 0, touched: {} };
    var st = eraseGesture.work[idx];
    if (st && !eraseGesture.touched[st.i]) {
      eraseGesture.touched[st.i] = 1;
      eraseGesture.removed++;
    }
    eraseGesture.work.splice(idx, 1);
    strokes = eraseGesture.work;
    requestDraw();
    return true;
  }

  function eraseAtPointer(e) {
    var origin = inkLayer.getBoundingClientRect();
    eraseAt(e.clientX - origin.left, e.clientY - origin.top);
  }

  function endErase() {
    if (eraseGesture && eraseGesture.removed) {
      pushHistory(strokes);
      saveData(false);
    }
    eraseGesture = null;
    requestDraw();
  }

  /* -------------------------------------------------------------- 手指滚动 */

  function panStart(e) {
    cancelAnimationFrame(inertiaFrame);
    pan = {
      id: e.pointerId, startY: e.clientY, startScroll: window.scrollY,
      lastY: e.clientY, lastTime: now(), velocity: 0, moved: false
    };
  }

  function panMove(e) {
    if (!pan || pan.id !== e.pointerId) return;
    var distance = pan.startY - e.clientY;
    if (!pan.moved && Math.abs(distance) < 4) return;
    pan.moved = true;
    suppressContentClick = true;
    var time = now();
    var elapsed = Math.max(8, time - pan.lastTime);
    pan.velocity = Math.max(-3, Math.min(3, (pan.lastY - e.clientY) / elapsed));
    pan.lastY = e.clientY;
    pan.lastTime = time;
    window.scrollTo({ top: pan.startScroll + distance, behavior: 'instant' });
  }

  function panEnd(e) {
    if (!pan || pan.id !== e.pointerId) return;
    if (pan.moved && now() - pan.lastTime < 80) inertia(0, pan.velocity);
    pan = null;
  }

  function inertia(vx, vy) {
    if (Math.abs(vx) < 0.04 && Math.abs(vy) < 0.04) return;
    var last = now();
    function tick() {
      var t = now();
      var dt = Math.min(50, t - last);
      last = t;
      window.scrollBy(vx * dt, vy * dt);
      vx *= 0.94; vy *= 0.94;
      if (Math.abs(vx) > 0.015 || Math.abs(vy) > 0.015) inertiaFrame = requestAnimationFrame(tick);
    }
    inertiaFrame = requestAnimationFrame(tick);
  }

  /* ------------------------------------------------------------ 事件绑定 */

  function onDown(e) {
    if (!active) return;
    suppressContentClick = false;
    var t = e.target;
    if (t && t.closest && t.closest('.ink-ui, .topbar, .tabs, #player')) return;
    if (hudOn) updateHud(e);
    if (drawing) { suppressContentClick = true; return; }

    if (isPen(e)) {
      suppressContentClick = true;
      e.preventDefault();
      if (inkHidden) return;
      if (!restored) { toast('正在读取本页批注'); return; }
      cancelAnimationFrame(inertiaFrame);
      pan = null;
      if (tool === 'eraser') {
        drawing = { erasing: true, pointerId: e.pointerId };
        eraseAtPointer(e);
      } else {
        startStroke(e);
      }
      return;
    }
    if (e.pointerType === 'touch') {
      if (now() < penCooldown) return;
      if (e.isPrimary && !pan) panStart(e);
    }
  }

  function onMove(e) {
    if (!active) return;
    if (drawing && drawing.pointerId !== e.pointerId) return;
    if (hudOn) updateHud(e);
    if (drawing && drawing.live) {
      e.preventDefault();
      var evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      if (!evs || !evs.length) evs = [e];
      for (var i = 0; i < evs.length; i++) {
        addPoint(evs[i].clientX, evs[i].clientY, evs[i].pressure);
      }
      return;
    }
    if (drawing && drawing.erasing) {
      e.preventDefault();
      eraseAtPointer(e);
      return;
    }
    if (e.pointerType === 'touch' && pan) {
      e.preventDefault();
      panMove(e);
    }
  }

  function onUp(e) {
    if (!active) return;
    if (drawing && drawing.pointerId !== e.pointerId) return;
    if (drawing) {
      if (drawing.live) {
        var last = drawing.live[drawing.live.length - 1];
        addPoint(e.clientX, e.clientY, e.pressure || (last && last.p));
      }
      finishDrawing();
    } else if (pan && pan.id === e.pointerId) {
      panEnd(e);
    }
  }

  function finishDrawing() {
    if (!drawing) return;
    if (drawing.erasing) { endErase(); drawing = null; }
    else endStroke();
    penCooldown = now() + 150;
  }

  function onCancel(e) {
    if (drawing && drawing.pointerId === e.pointerId) finishDrawing();
    if (pan && pan.id === e.pointerId) pan = null;
  }

  /* ------------------------------------------------------------------ 历史 */

  function pushHistory(arr) {
    history = history.slice(0, hIdx + 1);
    history.push(arr.slice());
    if (history.length > 80) history.shift();
    hIdx = history.length - 1;
    refreshButtons();
  }

  function undo() {
    if (hIdx <= 0) return;
    hIdx--;
    strokes = history[hIdx].slice();
    saveData(false);
    refreshCanvas();
    refreshButtons();
  }

  function redo() {
    if (hIdx >= history.length - 1) return;
    hIdx++;
    strokes = history[hIdx].slice();
    saveData(false);
    refreshCanvas();
    refreshButtons();
  }

  function clearAll() {
    if (!strokes.length) return;
    if (!window.confirm('清空本页全部手写批注？')) return;
    strokes = [];
    pushHistory(strokes);
    saveData(false);
    refreshCanvas();
  }

  /* ------------------------------------------------------------------ 持久化 */

  function currentSigs() {
    var map = {}, used = {};
    for (var i = 0; i < strokes.length; i++) {
      var a = strokes[i].a;
      if (!used[a]) { used[a] = 1; map[a] = sigOf[a] || ''; }
    }
    return map;
  }

  function makeRec() {
    return { id: PAGE_ID, v: 1, updated: Date.now(), strokes: strokes, sigs: currentSigs() };
  }

  function saveData(immediate) {
    dirty = true;
    pendingSave = makeRec();
    // Rendering geometry is transient. Store only the original stroke fields.
    pendingSave.strokes = strokes.map(function (st) {
      return { i: st.i, a: st.a, pin: st.pin, c: st.c, w: st.w, t: st.t, fp: st.fp, s: st.s };
    });
    try { localStorage.setItem(BUF_KEY, JSON.stringify(pendingSave)); } catch (e) {}
    clearTimeout(saveTimer);
    if (immediate) flushSave();
    else saveTimer = setTimeout(flushSave, SAVE_DELAY);
  }

  function flushSave() {
    clearTimeout(saveTimer);
    if (!pendingSave) return;
    var rec = pendingSave;
    pendingSave = null;
    idbPut(rec);
  }

  function idbOpen() {
    return new Promise(function (resolve) {
      if (!window.indexedDB) return resolve(null);
      var req;
      try { req = indexedDB.open(DB_NAME, 1); } catch (e) { return resolve(null); }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('pages')) db.createObjectStore('pages', { keyPath: 'id' });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { resolve(null); };
      req.onblocked = function () { resolve(null); };
    });
  }

  function idbPut(rec) {
    idbOpen().then(function (db) {
      if (!db) return;
      try {
        var tx = db.transaction('pages', 'readwrite');
        var pages = tx.objectStore('pages');
        var read = pages.get(rec.id);
        read.onsuccess = function () {
          if (!read.result || read.result.updated <= rec.updated) pages.put(rec);
        };
        tx.oncomplete = function () {
          db.close();
          try {
            if (localStorage.getItem(BUF_KEY) === JSON.stringify(rec)) localStorage.removeItem(BUF_KEY);
          } catch (e) {}
        };
        tx.onerror = function () { db.close(); };
      } catch (e) { try { db.close(); } catch (e2) {} }
    });
  }

  function idbGet(id) {
    return idbOpen().then(function (db) {
      if (!db) return null;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction('pages', 'readonly');
          var rq = tx.objectStore('pages').get(id);
          rq.onsuccess = function () { db.close(); resolve(rq.result || null); };
          rq.onerror = function () { db.close(); resolve(null); };
        } catch (e) { try { db.close(); } catch (e2) {} resolve(null); }
      });
    });
  }

  function readBuf() {
    try {
      var b = JSON.parse(localStorage.getItem(BUF_KEY) || 'null');
      return (b && b.id === PAGE_ID) ? b : null;
    } catch (e) { return null; }
  }

  function adopt(rec) {
    if (!rec || !rec.strokes) return;
    var sigs = rec.sigs || {};
    strokes = rec.strokes.filter(function (s) {
      return s && s.s && s.s.length >= 3 && s.a;
    }).map(function (s) {
      if (!anchors[s.a]) {
        var want = sigs[s.a];
        for (var id in sigOf) {
          if (sigOf[id] === want && want) { s.a = id; break; }
        }
      }
      if (!anchors[s.a]) s.orphan = 1;
      return s;
    });
    history = [strokes.slice()];
    hIdx = 0;
  }

  /* -------------------------------------------------------------------- UI */

  function svg(name) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + '</svg>';
  }

  function buildUI() {
    canvas = document.createElement('canvas');
    canvas.className = 'ink-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    inkLayer = document.createElement('div');
    inkLayer.className = 'ink-layer';
    inkLayer.appendChild(canvas);
    document.body.appendChild(inkLayer);
    ctx = canvas.getContext('2d');

    var swatches = COLORS.map(function (c, i) {
      return '<button class="ink-swatch' + (i === 0 ? ' on' : '') + '" data-color="' + c +
        '" style="--c:' + c + '" aria-label="颜色' + (i + 1) + '"></button>';
    }).join('');

    var el = document.createElement('div');
    el.className = 'ink-ui';
    el.innerHTML =
      '<button class="ink-fab" id="inkFab" title="手写批注" aria-label="手写批注">' + svg('pen') + '</button>' +
      '<div class="ink-bar" id="inkBar" hidden>' +
        '<button class="ink-btn" id="inkExpand" title="全屏书写" aria-label="全屏书写">' + svg('expand') + '</button>' +
        '<button class="ink-btn on" data-tool="pen" title="钢笔">' + svg('pen') + '</button>' +
        '<button class="ink-btn" data-tool="hl" title="荧光笔">' + svg('hl') + '</button>' +
        '<button class="ink-btn" data-tool="eraser" title="橡皮">' + svg('eraser') + '</button>' +
        '<span class="ink-sep"></span>' +
        '<span class="ink-colors">' + swatches + '</span>' +
        '<span class="ink-sep"></span>' +
        '<button class="ink-btn" id="inkUndo" title="撤销">' + svg('undo') + '</button>' +
        '<button class="ink-btn" id="inkRedo" title="重做">' + svg('redo') + '</button>' +
        '<button class="ink-btn" id="inkEye" title="显示/隐藏批注">' + svg('eye') + '</button>' +
        '<button class="ink-btn" id="inkTrash" title="清空">' + svg('trash') + '</button>' +
        '<button class="ink-btn" id="inkHudBtn" title="输入诊断">' + svg('info') + '</button>' +
        '<span class="ink-sep"></span>' +
        '<button class="ink-btn ink-done" id="inkDone" title="完成">' + svg('check') + '<span class="ink-exit-label">退出</span></button>' +
      '</div>' +
      '<div class="ink-hud" id="inkHud" hidden></div>' +
      '<div class="ink-toast" id="inkToast"></div>';
    document.body.appendChild(el);

    fab = document.getElementById('inkFab');
    bar = document.getElementById('inkBar');
    hud = document.getElementById('inkHud');
    toastEl = document.getElementById('inkToast');
  }

  var entryScroll = 0, writingStart = 0;

  function setWritingView(on) {
    var html = document.documentElement;
    if (html.classList.contains('ink-full') === on) return;
    var header = document.querySelector('.topbar');
    var tabs = document.querySelector('.tabs');
    var headerEdge = function () {
      var edge = header ? header.getBoundingClientRect().bottom : 0;
      if (tabs && getComputedStyle(tabs).position === 'sticky') {
        var rect = tabs.getBoundingClientRect();
        if (rect.top <= edge + 1) edge = Math.max(edge, rect.bottom);
      }
      return Math.max(0, edge);
    };
    var edge = headerEdge();
    var section = Array.from(rootEl.querySelectorAll('.part')).find(function (el) {
      return el.getClientRects().length && el.getBoundingClientRect().bottom > edge;
    });
    var offset = section ? Math.max(0, edge - section.getBoundingClientRect().top) : 0;
    var returnToEntry = !on && Math.abs(window.scrollY - writingStart) < 1;
    if (on) entryScroll = window.scrollY;
    html.classList.toggle('ink-full', on);
    document.getElementById('inkDone').title = on ? '退出全屏书写' : '完成';
    if (returnToEntry) {
      window.scrollTo({ top: entryScroll, behavior: 'instant' });
    } else if (section) {
      var top = section.getBoundingClientRect().top + window.scrollY + offset;
      window.scrollTo({ top: top - headerEdge(), behavior: 'instant' });
      if (!on) window.scrollTo({ top: top - headerEdge(), behavior: 'instant' });
    }
    if (on) writingStart = window.scrollY;
    invalidateLayout();
  }

  function refreshButtons() {
    var u = document.getElementById('inkUndo');
    var r = document.getElementById('inkRedo');
    if (u) u.disabled = hIdx <= 0;
    if (r) r.disabled = hIdx >= history.length - 1;
  }

  function setTool(t) {
    tool = t;
    var btns = bar.querySelectorAll('[data-tool]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('on', btns[i].getAttribute('data-tool') === t);
    }
  }

  function setColor(c) {
    color = c;
    var s = bar.querySelectorAll('.ink-swatch');
    for (var i = 0; i < s.length; i++) s[i].classList.toggle('on', s[i].getAttribute('data-color') === c);
  }

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 1100);
  }

  function updateHud(e) {
    var p = e.pressure != null ? e.pressure.toFixed(2) : '-';
    var alt = e.altitudeAngle != null ? (e.altitudeAngle * 180 / Math.PI).toFixed(0) + '°' : '-';
    var type = e.pointerType || '-';
    hud.textContent = type + ' · p=' + p + ' · alt=' + alt + ' · ' +
      (strokes.length + (drawing && drawing.live ? 1 : 0)) + ' 笔';
  }

  function toggle(on) {
    active = typeof on === 'boolean' ? on : !active;
    if (active) {
      document.documentElement.classList.add('ink-mode');
      if (inkHidden) setHidden(false);
      bar.hidden = false;
      fab.style.display = 'none';
      invalidateLayout();
      requestDraw();
      if (!introDone) {
        introDone = true;
        setTimeout(function () { toast('笔 = 写 · 手指 = 滚动 · ✓ 退出'); }, 120);
      } else if (strokes.length) {
        toast('已载入 ' + strokes.length + ' 笔');
      }
    } else {
      setWritingView(false);
      document.documentElement.classList.remove('ink-mode');
      bar.hidden = true;
      fab.style.display = '';
      finishDrawing();
      cancelAnimationFrame(inertiaFrame);
      pan = null;
    }
    refreshCanvas();
    refreshButtons();
  }

  function bindEvents() {
    document.addEventListener('pointerdown', onDown, { passive: false });
    document.addEventListener('pointermove', onMove, { passive: false });
    document.addEventListener('pointerup', onUp, { passive: false });
    document.addEventListener('pointercancel', onCancel, { passive: false });
    document.addEventListener('click', function (e) {
      if (active && e.detail && suppressContentClick &&
          !e.target.closest('.ink-ui, .topbar, .tabs, #player')) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }, true);
    window.addEventListener('scroll', function () {
      if (!inkHidden && (strokes.length || drawing)) requestDraw();
    }, { passive: true });

    if (window.visualViewport) {
      window.visualViewport.addEventListener('scroll', requestDraw, { passive: true });
      window.visualViewport.addEventListener('resize', invalidateLayout);
    }
    window.addEventListener('resize', invalidateLayout);
    window.addEventListener('orientationchange', function () { setTimeout(invalidateLayout, 300); });
    document.addEventListener('click', function () { setTimeout(invalidateLayout, 60); }, true);
    document.addEventListener('toggle', function () { setTimeout(invalidateLayout, 60); }, true);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(invalidateLayout);
    if (window.ResizeObserver && rootEl) {
      new ResizeObserver(function () { invalidateLayout(); }).observe(rootEl);
    }
    try {
      new MutationObserver(function () { invalidateLayout(); })
        .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme-mode', 'class'] });
    } catch (e) {}

    document.getElementById('inkFab').addEventListener('click', function () { toggle(true); });
    function enterWritingView() {
      if (!active) toggle(true);
      if (inkHidden) setHidden(false);
      finishDrawing();
      cancelAnimationFrame(inertiaFrame);
      pan = null;
      setWritingView(true);
      document.getElementById('inkDone').focus({ preventScroll: true });
    }
    document.getElementById('inkExpand').addEventListener('click', enterWritingView);
    var toolbar = rootEl.querySelector('.toolbar');
    if (toolbar) {
      var entry = document.createElement('button');
      entry.className = 'btn';
      entry.textContent = '全屏书写';
      entry.addEventListener('click', enterWritingView);
      toolbar.insertBefore(entry, toolbar.querySelector('.hint'));
    }
    document.getElementById('inkDone').addEventListener('click', function () { toggle(false); });
    document.getElementById('inkUndo').addEventListener('click', undo);
    document.getElementById('inkRedo').addEventListener('click', redo);
    document.getElementById('inkEye').addEventListener('click', function () {
      setHidden(!inkHidden);
      toast(inkHidden ? '批注已隐藏' : '批注已显示');
    });
    document.getElementById('inkTrash').addEventListener('click', clearAll);
    document.getElementById('inkHudBtn').addEventListener('click', function () {
      hudOn = !hudOn;
      hud.hidden = !hudOn;
      if (!hudOn) hud.textContent = '';
    });
    bar.addEventListener('click', function (e) {
      var b = e.target.closest('[data-tool]');
      if (b) { setTool(b.getAttribute('data-tool')); return; }
      var s = e.target.closest('[data-color]');
      if (s) { setColor(s.getAttribute('data-color')); if (tool === 'eraser') setTool('pen'); }
    });

    document.addEventListener('keydown', function (e) {
      if (!active) return;
      if (e.key === 'Escape') toggle(false);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
      }
    });

    function syncPlayer() {
      var p = document.getElementById('player');
      var open = !!(p && p.style.display !== 'none' && p.offsetHeight > 0);
      document.documentElement.classList.toggle('ink-audio', open);
    }
    try {
      new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          if (muts[i].type === 'childList' || muts[i].target.id === 'player') { syncPlayer(); return; }
        }
      }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
    } catch (e) {}
    syncPlayer();

    function saveBeforeLeaving() { finishDrawing(); flushSave(); }
    window.addEventListener('pagehide', saveBeforeLeaving);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') saveBeforeLeaving();
    });
  }

  /* --------------------------------------------------------------- 启动 */

  function boot() {
    collectBlocks();
    buildUI();
    bindEvents();

    // 先同步读 localStorage 缓冲，保证「上次写的，一打开就在」
    try { inkHidden = localStorage.getItem('cet6_ink_hidden') === '1'; } catch (e) {}
    var eye = document.getElementById('inkEye');
    if (eye) eye.classList.toggle('off', inkHidden);
    var buf = readBuf();
    if (buf) adopt(buf);
    refreshButtons();
    refreshCanvas();

    // IndexedDB 里可能有更完整的记录；它慢/被系统回收时不能拖住首屏
    restored = !!buf;
    idbGet(PAGE_ID).then(function (rec) {
      restored = true;
      if (dirty) return;
      if (buf && (!rec || buf.updated >= rec.updated)) idbPut(buf);
      if (rec && (!buf || rec.updated > buf.updated)) {
        adopt(rec);
        refreshButtons();
        refreshCanvas();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.CET6Ink = {
    toggle: toggle,
    open: function () { toggle(true); },
    close: function () { toggle(false); },
    count: function () { return strokes.length; },
    reset: resetPage,
    hidden: function () { return inkHidden; },
    exportJSON: function () { return makeRec(); },
    _debug: function () { return { strokes: strokes, anchors: anchors, rectGen: rectGen }; }
  };
})();
