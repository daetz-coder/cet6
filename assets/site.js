/* CET-6 自学网站 · 全站脚本：点词查询 / 生词收藏 / 进度 / 播放器 / 译文开关 */
(function () {
  'use strict';
  var $ = function (s, el) { return (el || document).querySelector(s); };

  /* ---------- 整页主题切换（自动/浅色/深色/护眼米黄/夜读墨蓝，localStorage 记忆；须在首次绘制前应用） ---------- */
  var MODES = [
    { id: '',      name: '自动 · 跟随系统', dot: 'linear-gradient(135deg,#f5f3ee 50%,#191a1e 50%)' },
    { id: 'light', name: '浅色', dot: '#f5f3ee' },
    { id: 'dark',  name: '深色', dot: '#191a1e' },
    { id: 'sepia', name: '护眼米黄', dot: '#f3ead8' },
    { id: 'night', name: '夜读墨蓝', dot: '#0f141d' }
  ];
  var MODE_KEY = 'cet6_mode';
  function savedMode() { try { return localStorage.getItem(MODE_KEY) || ''; } catch (e) { return ''; } }
  function applyMode(id) {
    if (id) document.documentElement.setAttribute('data-theme-mode', id);
    else document.documentElement.removeAttribute('data-theme-mode');
  }
  try { localStorage.removeItem('cet6_theme'); } catch (e) {}  // 清理上一版强调色主题遗留键
  applyMode(savedMode());
  function initThemer() {
    var bar = $('.topbar');
    if (!bar || $('#themerBtn')) return;
    var cur = savedMode();
    var btn = document.createElement('button');
    btn.id = 'themerBtn'; btn.className = 'themer'; btn.title = '切换主题';
    btn.setAttribute('aria-label', btn.title);
    bar.appendChild(btn);
    var popEl = document.createElement('div');
    popEl.id = 'themepop'; popEl.className = 'themepop';
    popEl.innerHTML = MODES.map(function (m) {
      return '<button class="trow' + (m.id === cur ? ' on' : '') + '" data-mode-id="' + m.id + '">' +
        '<span class="dot" style="background:' + m.dot + '"></span>' +
        '<span class="tname">' + m.name + '</span><span class="tick">✓</span></button>';
    }).join('');
    document.body.appendChild(popEl);
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      var opening = !popEl.classList.contains('open');
      popEl.classList.toggle('open', opening);
      if (!opening) return;
      var r = btn.getBoundingClientRect();
      popEl.style.top = (r.bottom + 6) + 'px';
      popEl.style.left = 'auto';
      popEl.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
    });
    popEl.addEventListener('click', function (e) {
      var row = e.target.closest('.trow');
      if (!row) return;
      var id = row.getAttribute('data-mode-id');
      applyMode(id);
      try { localStorage.setItem(MODE_KEY, id); } catch (err) {}
      popEl.querySelectorAll('.trow').forEach(function (x) { x.classList.toggle('on', x === row); });
      popEl.classList.remove('open');
    });
    document.addEventListener('pointerdown', function (e) {
      if (popEl.classList.contains('open') && !popEl.contains(e.target) && !btn.contains(e.target)) popEl.classList.remove('open');
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') popEl.classList.remove('open'); });
  }
  initThemer();

  /* ---------- localStorage 封装 ---------- */
  function lsGet(k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  var VOCAB_KEY = 'cet6_vocab', PROG_KEY = 'cet6_progress', AUDIO_KEY = 'cet6_audio_state';

  /* ---------- 词典（懒加载 + 内存缓存 + 简单词形还原） ---------- */
  var dictCache = {};
  function loadLetter(letter, cb) {
    if (dictCache[letter] !== undefined) { cb(dictCache[letter]); return; }
    var x = new XMLHttpRequest();
    x.open('GET', (window.DICT_BASE || '') + 'dict/' + letter + '.json', true);
    x.onload = function () {
      try { dictCache[letter] = JSON.parse(x.responseText); } catch (e) { dictCache[letter] = null; }
      cb(dictCache[letter]);
    };
    x.onerror = function () { cb(null); };  // 失败不缓存，下次点击可重试
    x.send();
  }
  function stems(w) {
    var out = [w], lower = w.toLowerCase();
    if (lower !== w) out.push(lower);
    var push = function (s) { if (s.length >= 3 && out.indexOf(s) < 0) out.push(s); };
    if (/ies$/.test(lower)) push(lower.slice(0, -3) + 'y');
    if (/es$/.test(lower)) push(lower.slice(0, -2));
    if (/s$/.test(lower)) push(lower.slice(0, -1));
    if (/ied$/.test(lower)) push(lower.slice(0, -3) + 'y');
    if (/ed$/.test(lower)) {
      push(lower.slice(0, -2)); push(lower.slice(0, -1));
      var stem2 = lower.slice(0, -2);
      if (/(.)\1$/.test(stem2) && stem2.length > 3) push(stem2.slice(0, -1));  // stopped→stop
    }
    if (/ing$/.test(lower)) {
      push(lower.slice(0, -3));
      if (lower.length > 5) push(lower.slice(0, -3) + 'e');
      var stem3 = lower.slice(0, -3);
      if (/(.)\1$/.test(stem3) && stem3.length > 3) push(stem3.slice(0, -1));  // running→run
    }
    if (/ly$/.test(lower)) push(lower.slice(0, -2));
    return out;
  }
  function lookup(word, cb) {
    var cands = stems(word);
    var letters = [];
    cands.forEach(function (c) { var l = c[0].toLowerCase(); if (letters.indexOf(l) < 0) letters.push(l); });
    var pending = letters.length, result = null;
    letters.forEach(function (l) {
      loadLetter(l, function (d) {
        if (!result && d) {
          for (var i = 0; i < cands.length; i++) {
            var hit = d[cands[i]];
            if (hit) { result = { word: cands[i], ph: hit[0] || '', t: hit[1] || '' }; break; }
          }
        }
        if (--pending === 0) cb(result);
      });
    });
  }

  /* ---------- 生词本 ---------- */
  function getVocab() { return lsGet(VOCAB_KEY, {}); }
  function starWord(entry, source) {
    var v = getVocab();
    if (v[entry.word]) { delete v[entry.word]; lsSet(VOCAB_KEY, v); toast('已移除 ' + entry.word); }
    else {
      v[entry.word] = { p: entry.ph || '', t: entry.t || '', s: source || '', ts: Date.now() };
      lsSet(VOCAB_KEY, v); toast('已收藏 ' + entry.word);
    }
    return !!v[entry.word];
  }

  /* ---------- toast ---------- */
  var toastTimer = null;
  function toast(msg) {
    var el = $('#toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
    el.textContent = msg; el.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.style.display = 'none'; }, 1600);
  }

  /* ---------- 点词查询弹窗 ---------- */
  var pop = null;
  function ensurePop() {
    if (pop) return;
    pop = document.createElement('div'); pop.id = 'wordpop';
    pop.innerHTML = '<div><span class="w"></span><span class="ph"></span></div><div class="t"></div>' +
      '<button class="btn small star"></button><div class="src hint"></div>';
    document.body.appendChild(pop);
    document.addEventListener('pointerdown', function (e) {
      if (pop.style.display === 'block' && !pop.contains(e.target)) hidePop();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') hidePop(); });
  }
  function hidePop() { if (pop) pop.style.display = 'none'; }
  function wordAt(x, y) {
    var el = document.elementFromPoint(x, y);
    if (!el || !el.closest || !el.closest('.en, .q, .opts')) return null;
    var range = null, node = null, offset = 0;
    if (document.caretRangeFromPoint) { range = document.caretRangeFromPoint(x, y); }
    else if (document.caretPositionFromPoint) {
      var cp = document.caretPositionFromPoint(x, y);
      if (cp) { node = cp.offsetNode; offset = cp.offset; range = document.createRange(); range.setStart(node, offset); }
    }
    if (!range) return null;
    node = range.startContainer; offset = range.startOffset;
    if (node.nodeType !== 3) return null;
    var text = node.nodeValue;
    var L = offset; var R = offset;
    var isW = function (c) { return /[A-Za-z'-]/.test(c); };
    while (L > 0 && isW(text[L - 1])) L--;
    while (R < text.length && isW(text[R])) R++;
    var w = text.slice(L, R).replace(/^[-']+|[-']+$/g, '');
    return /^[A-Za-z]{2,}$/.test(w) ? w : null;
  }
  document.addEventListener('click', function (e) {
    if (e.target.closest('.paragraph-translate, .q-translate, .q-zh, .opt-zh')) return;
    var wordButton = e.target.closest('.sample-word');
    var w = wordButton ? wordButton.dataset.word : wordAt(e.clientX, e.clientY);
    if (!w) return;
    e.preventDefault();
    ensurePop();
    var source = e.target.closest('[data-source]');
    var src = source ? source.dataset.source : '';
    var anchor = wordButton && wordButton.getBoundingClientRect();
    var x = anchor ? anchor.left : e.clientX;
    var y = anchor ? anchor.bottom : e.clientY;
    pop.style.display = 'block';
    $('.w', pop).textContent = '…';
    $('.ph', pop).textContent = ''; $('.t', pop).textContent = '查询中…';
    $('.src', pop).textContent = ''; $('.star', pop).style.visibility = 'hidden';
    function positionWordPop() {
      var width = pop.offsetWidth;
      var height = pop.offsetHeight;
      var below = y + 14;
      var above = (anchor ? anchor.top : y) - height - 14;
      var top = below + height <= window.innerHeight - 10 ? below : above;
      pop.style.left = Math.max(10, Math.min(x, window.innerWidth - width - 10)) + 'px';
      pop.style.top = Math.max(10, top) + 'px';
    }
    positionWordPop();
    lookup(w, function (r) {
      if (!r) {
        $('.w', pop).textContent = w;
        $('.t', pop).textContent = '词典未收录（可能是专有名词）';
        positionWordPop();
        return;
      }
      var inVocab = !!getVocab()[r.word];
      $('.w', pop).textContent = r.word;
      $('.ph', pop).textContent = r.ph ? '/' + r.ph + '/' : '';
      $('.t', pop).textContent = r.t || '（无释义）';
      $('.src', pop).textContent = src ? '来源：' + src : '';
      var b = $('.star', pop);
      b.style.visibility = 'visible';
      b.textContent = inVocab ? '★ 移除生词' : '☆ 加入生词';
      positionWordPop();
      b.onclick = function () {
        var now = starWord({ word: r.word, ph: r.ph, t: r.t }, src);
        b.textContent = now ? '★ 移除生词' : '☆ 加入生词';
      };
    });
  });

  /* ---------- 进度 ---------- */
  var PROG_LABELS = ['未开始', '做题中', '已核对'];
  var RESUME_KEY = 'cet6_last_practice';

  function updateHomeResume() {
    var resume = $('#resumePractice');
    if (!resume) return;
    var last = lsGet(RESUME_KEY, {});
    var papers = Array.from(document.querySelectorAll('[data-prog]'));
    var paper = papers.find(function (link) {
      return link.dataset.prog === last.id;
    });
    var label = $('#resumeLabel');
    var context = $('#resumeContext');
    if (!paper || typeof last.part !== 'string' || typeof last.label !== 'string') {
      if (papers.length) resume.href = papers[0].href;
      label.textContent = '练习最新真题';
      context.hidden = true;
      resume.removeAttribute('aria-describedby');
      return;
    }
    var target = new URL(paper.href);
    target.searchParams.set('part', last.part);
    resume.href = target.href;
    label.textContent = '继续练习';
    var date = $('time', paper.closest('.ycard')).textContent;
    context.textContent = date + ' ' + paper.textContent.trim() + ' · ' + last.label;
    context.hidden = false;
    resume.setAttribute('aria-describedby', context.id);
  }
  window.cet6 = {
    cycleProgress: function (id, btn) {
      var p = lsGet(PROG_KEY, {});
      p[id] = ((p[id] || 0) + 1) % 3;
      lsSet(PROG_KEY, p);
      btn.textContent = '进度：' + PROG_LABELS[p[id]];
      btn.classList.toggle('primary', p[id] === 2);
    },
    initProgressBtn: function () {
      var b = $('#progBtn');
      if (!b) return;
      var id = document.body.getAttribute('data-id') || '';
      var p = lsGet(PROG_KEY, {});
      b.textContent = '进度：' + PROG_LABELS[p[id] || 0];
      b.classList.toggle('primary', (p[id] || 0) === 2);
      b.onclick = function () { window.cet6.cycleProgress(id, b); };
    },
    progressSummary: function (ids) {
      var p = lsGet(PROG_KEY, {}), done = 0, doing = 0;
      ids.forEach(function (i) { if (p[i] === 2) done++; else if (p[i] === 1) doing++; });
      return { total: ids.length, done: done, doing: doing };
    }
  };

  /* ---------- 播放器 ---------- */
  var audioEl = null;
  window.cet6.play = function (src, title) {
    var box = $('#player');
    if (!box) {
      box = document.createElement('div'); box.id = 'player';
      box.innerHTML = '<div class="row"><span class="title"></span><audio controls preload="none"></audio>' +
        '<select><option value="0.75">0.75×</option><option value="1" selected>1×</option><option value="1.25">1.25×</option>' +
        '<option value="1.5">1.5×</option><option value="2">2×</option></select>' +
        '<button class="close" title="关闭">✕</button></div>';
      document.body.appendChild(box);
      audioEl = $('audio', box);
      var sel = $('select', box);
      sel.onchange = function () { audioEl.playbackRate = parseFloat(sel.value); };
      $('.close', box).onclick = function () { audioEl.pause(); box.style.display = 'none'; };
      audioEl.addEventListener('timeupdate', function () {
        var now = Date.now();
        if (now - (audioEl._lastSave || 0) < 1500) return;
        audioEl._lastSave = now;
        var st = lsGet(AUDIO_KEY, {});
        if (audioEl.currentTime > 5) { st.current = audioEl.currentTime; lsSet(AUDIO_KEY, st); }
      });
      audioEl.addEventListener('ended', function () {
        var st = lsGet(AUDIO_KEY, {});
        if (st.src === audioEl.getAttribute('src')) { st.current = 0; lsSet(AUDIO_KEY, st); }
      });
      audioEl.addEventListener('pause', function () {
        // 手动拖到片尾未触发 ended 的兜底：接近结尾视为已听完
        if (audioEl.duration && audioEl.currentTime >= audioEl.duration - 3) {
          var st = lsGet(AUDIO_KEY, {});
          if (st.src === audioEl.getAttribute('src')) { st.current = 0; lsSet(AUDIO_KEY, st); }
        }
      });
    }
    box.style.display = 'block';
    $('.title', box).textContent = title || '';
    audioEl.onerror = function () {
      toast('音频加载失败，请检查网络后重试');
    };
    var st = lsGet(AUDIO_KEY, {});
    if (st.src === src && st.current > 5) {
      audioEl.src = src;
      audioEl.addEventListener('loadedmetadata', function once() {
        audioEl.removeEventListener('loadedmetadata', once);
        try { audioEl.currentTime = st.current; } catch (e) {}
      });
    } else {
      audioEl.src = src;
      lsSet(AUDIO_KEY, { src: src, current: 0 });
    }
    audioEl.play().catch(function () {
      toast('播放被浏览器拦截，请再点一次播放键');
    });
  };

  /* ---------- 译文开关 ---------- */
  window.cet6.initZhToggle = function () {
    var allButton = $('#zhBtn');
    var hidden = allButton && localStorage.getItem('cet6_zh_off') !== '0';
    var toggles = [];
    var nextId = 0;

    function bindTranslation(original, translation, expanded) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'paragraph-translate';
      button.setAttribute('aria-label', '本段译文');
      translation.id = translation.id || 'paragraph-translation-' + (++nextId);
      translation.setAttribute('data-paragraph-translation', '');
      button.setAttribute('aria-controls', translation.id);

      function setExpanded(open) {
        translation.hidden = !open;
        button.setAttribute('aria-expanded', open);
        button.title = open ? '收起本段译文' : '展开本段译文';
      }
      setExpanded(expanded);
      button.addEventListener('click', function () { setExpanded(translation.hidden); });
      // Keep the icon with the last word, or the last Chinese character and punctuation.
      var tail = original.lastChild;
      var ending = tail && tail.nodeType === Node.TEXT_NODE &&
        (tail.data.match(/\p{Script=Han}\p{P}*\s*$/u) || tail.data.match(/\S+\s*$/));
      if (ending && ending[0].length <= 24) {
        var inline = document.createElement('span');
        inline.className = 'paragraph-end';
        inline.append(tail.splitText(ending.index), button);
        original.append(inline);
      } else {
        original.append(' ', button);
      }
      return setExpanded;
    }

    document.querySelectorAll('main p.en').forEach(function (original) {
      var translation = original.nextElementSibling;
      if (translation && translation.matches('p.zh')) {
        toggles.push(bindTranslation(original, translation, !hidden));
      }
    });

    // 听力原文和写作范文把逐段译文集中放在同级折叠区里。
    document.querySelectorAll('.part .inner > details > .inner').forEach(function (group) {
      var details = group.parentElement;
      var originals = details.parentElement.querySelectorAll(':scope > p.en');
      var translations = group.querySelectorAll(':scope > p.zh');
      if (!translations.length || translations.length !== originals.length || translations.length !== group.children.length) return;
      originals.forEach(function (original, index) {
        var translation = translations[index];
        original.after(translation);
        toggles.push(bindTranslation(original, translation, !hidden));
      });
      details.remove();
    });

    var sample = $('.reading-sample');
    if (sample) bindTranslation($('.en', sample), $('.sample-translation', sample), true);

    var translationPart = $('#part-translation');
    if (translationPart) {
      var prompt = translationPart.querySelectorAll(':scope > .card > p');
      var reference = $(':scope > details > .inner', translationPart);
      if (prompt.length === 1 && reference && reference.querySelector('p.en')) {
        var details = reference.parentElement;
        reference.className = 'reference-translation';
        bindTranslation(prompt[0], reference, details.open);
        prompt[0].after(reference);
        details.remove();
      }
    }

    // 题干与选项译文：每个小题末尾的「译」，与逐段译文共用全局开关。
    document.querySelectorAll('.q[data-zh]').forEach(function (question) {
      var stem = question.querySelector('.stem');
      if (!stem) return;
      var stemZh = document.createElement('div');
      stemZh.className = 'q-zh';
      stemZh.id = 'question-translation-' + (++nextId);
      stemZh.textContent = question.getAttribute('data-zh');
      stemZh.hidden = true;
      stem.after(stemZh);
      var optionZhs = [];
      question.querySelectorAll('.opts > div[data-zh]').forEach(function (option) {
        var zh = document.createElement('span');
        zh.className = 'opt-zh';
        zh.textContent = '｜' + option.getAttribute('data-zh');
        zh.hidden = true;
        option.append(zh);
        optionZhs.push(zh);
      });
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'q-translate';
      button.setAttribute('aria-label', '本题译文');
      button.setAttribute('aria-controls', stemZh.id);
      stem.append(' ', button);
      function setExpanded(open) {
        stemZh.hidden = !open;
        optionZhs.forEach(function (zh) { zh.hidden = !open; });
        button.setAttribute('aria-expanded', open);
        button.title = open ? '收起本题译文' : '展开本题译文';
      }
      setExpanded(false);
      button.addEventListener('click', function () { setExpanded(stemZh.hidden); });
      toggles.push(setExpanded);
    });

    if (!allButton) return;
    function setAll(open) {
      document.body.classList.toggle('hide-zh', !open);
      allButton.textContent = open ? '隐藏全部译文' : '显示全部译文';
      toggles.forEach(function (setExpanded) { setExpanded(open); });
    }
    setAll(!hidden);
    allButton.addEventListener('click', function () {
      hidden = !hidden;
      setAll(!hidden);
      localStorage.setItem('cet6_zh_off', hidden ? '1' : '0');
    });
  };

  /* ---------- 生词导入导出 ---------- */
  window.cet6.exportVocab = function () {
    var v = getVocab();
    var blob = new Blob([JSON.stringify(v, null, 1)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'cet6-生词本-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    toast('已导出 ' + Object.keys(v).length + ' 个生词');
  };
  window.cet6.importVocab = function (file) {
    var fr = new FileReader();
    fr.onload = function () {
      try {
        var inc = JSON.parse(fr.result), v = getVocab(), n = 0;
        Object.keys(inc).forEach(function (k) { if (!v[k]) { v[k] = inc[k]; n++; } });
        lsSet(VOCAB_KEY, v);
        toast('导入 ' + n + ' 个生词，即将刷新…');
        setTimeout(function () { location.reload(); }, 800);
      } catch (e) { toast('文件格式错误'); }
    };
    fr.readAsText(file);
  };
  window.cet6.removeVocab = function (w) { var v = getVocab(); delete v[w]; lsSet(VOCAB_KEY, v); };

  /* ---------- 题型标签栏 ---------- */
  window.cet6.initTabs = function () {
    var bar = $('#partTabs');
    if (!bar) return;
    var buttons = Array.from(bar.querySelectorAll('[data-part]'));
    if (!buttons.length) return;
    var mode = $('#allBtn', bar);
    var examId = document.body.dataset.id;
    var header = $('.topbar');
    var narrow = window.matchMedia('(max-width: 690px) and (min-height: 481px)');
    var compact = document.createElement('nav');
    var picker = document.createElement('select');
    compact.className = 'compact-tabs';
    compact.setAttribute('aria-label', '试卷题型快捷切换');
    compact.hidden = true;
    picker.setAttribute('aria-label', '切换题型');
    buttons.forEach(function (button) {
      picker.add(new Option(button.textContent.trim(), button.dataset.part));
    });
    if (mode) picker.add(new Option('连续模式', 'all'));
    compact.append(picker);
    bar.after(compact);

    var selected = buttons.find(function (button) { return button.classList.contains('active'); }) || buttons[0];
    bar.setAttribute('aria-label', '试卷题型');

    function updateCompact() {
      var visible = narrow.matches && bar.getBoundingClientRect().bottom <= header.getBoundingClientRect().bottom;
      if (!visible && !compact.hidden && document.activeElement === picker && selected) {
        selected.focus({ preventScroll: true });
      }
      compact.hidden = !visible;
    }

    function updateSelected() {
      var continuous = document.body.classList.contains('show-all');
      buttons.forEach(function (button) {
        button.setAttribute('aria-pressed', !continuous && button === selected);
      });
      if (mode) mode.textContent = continuous ? '分栏模式' : '连续模式';
      picker.value = continuous ? 'all' : selected.dataset.part;
    }

    function selectPart(button) {
      selected = button;
      var part = button.dataset.part;
      document.body.classList.remove('show-all');
      buttons.forEach(function (item) { item.classList.toggle('active', item === selected); });
      document.querySelectorAll('section.part').forEach(function (section) {
        section.classList.toggle('active', section.id === 'part-' + part);
      });
      if (examId) lsSet(RESUME_KEY, { id: examId, part: part, label: button.textContent.trim() });
      updateSelected();
    }

    function activate(button) {
      if (button === mode) {
        document.body.classList.toggle('show-all');
        updateSelected();
        return;
      }
      selectPart(button);
      var url = new URL(location.href);
      url.searchParams.set('part', selected.dataset.part);
      history.replaceState(history.state, '', url);
      window.scrollTo({ top: 0, behavior: 'instant' });
      updateCompact();
    }

    var requestedPart = new URLSearchParams(location.search).get('part');
    var requestedButton = buttons.find(function (button) { return button.dataset.part === requestedPart; });
    selectPart(requestedButton || selected);
    bar.addEventListener('click', function (event) {
      var button = event.target.closest('.tabbtn');
      if (button) activate(button);
    });
    picker.addEventListener('change', function () {
      var button = picker.value === 'all' ? mode : buttons.find(function (item) {
        return item.dataset.part === picker.value;
      });
      if (button) activate(button);
    });
    window.addEventListener('scroll', updateCompact, { passive: true });
    window.addEventListener('resize', updateCompact);
    updateCompact();
  };

  /* ---------- 逐篇核对 ---------- */
  function initReadingReview() {
    var explanations = new Map();
    document.querySelectorAll('#part-answers details .inner > p').forEach(function (paragraph) {
      var number = paragraph.textContent.trim().match(/^(\d+)\s*[.．、]/);
      if (number) explanations.set(number[1], paragraph);
    });
    document.querySelectorAll('#part-cloze, #part-match, #part-careful1, #part-careful2').forEach(function (part) {
      var questions = Array.from(part.querySelectorAll('.q .stem'));
      var numbers = questions.map(function (question) {
        return question.textContent.trim().match(/^(\d+)\s*[.．、]/)?.[1];
      });
      if (!numbers.length || !numbers.every(function (number) { return explanations.has(number); })) return;

      var review = document.createElement('details');
      var summary = document.createElement('summary');
      var content = document.createElement('div');
      review.className = 'reading-review';
      content.className = 'inner';
      summary.textContent = '核对本篇（' + numbers[0] + '–' + numbers[numbers.length - 1] + ' 题）';
      numbers.forEach(function (number) { content.append(explanations.get(number).cloneNode(true)); });
      review.append(summary, content);
      part.append(review);
    });
  }

  window.addEventListener('pageshow', updateHomeResume);
  window.addEventListener('storage', function (event) {
    if (event.key === RESUME_KEY || event.key === null) updateHomeResume();
  });

  /* ---------- 手写批注：试卷页按需加载（不动 52 个页面） ---------- */
  (function loadInk() {
    if (!document.body || !document.body.hasAttribute('data-id')) return;
    var base = window.DICT_BASE || '';
    var v = "20261201h";
    if (!document.getElementById('inkCss')) {
      var l = document.createElement('link');
      l.id = 'inkCss'; l.rel = 'stylesheet'; l.href = base + 'assets/ink.css?v=' + v;
      document.head.appendChild(l);
    }
    if (window.CET6Ink) return;
    var s = document.createElement('script');
    s.src = base + 'assets/ink.js?v=' + v;
    s.async = true;
    document.body.appendChild(s);
  })();

  document.addEventListener('DOMContentLoaded', function () {
    var examTitle = document.body.getAttribute('data-id') && $('.topbar .crumb');
    if (examTitle) {
      var heading = document.createElement('h1');
      heading.textContent = examTitle.textContent;
      var main = $('main');
      main.prepend(heading);
      var note = $('main > .card');
      if (note && /^说明[：:]/.test(note.textContent.trim())) {
        var details = document.createElement('details');
        var summary = document.createElement('summary');
        details.className = 'paper-notes';
        summary.textContent = '试卷说明';
        note.replaceWith(details);
        details.append(summary, note);
      }
    }
    window.cet6.initProgressBtn();
    window.cet6.initZhToggle();
    window.cet6.initTabs();
    initReadingReview();
    updateHomeResume();
    // 播放按钮（生成页 data-audio 委托）
    document.addEventListener('click', function (e) {
      var b = e.target.closest('[data-audio]');
      if (b) window.cet6.play(b.getAttribute('data-audio'), b.getAttribute('data-title') || '');
    });
  });
})();
