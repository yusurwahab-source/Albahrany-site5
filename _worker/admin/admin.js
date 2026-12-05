/* Albahrany Group dashboard: "Requests & studies" and "Article management".
   Everything a visitor typed is put on the page as text (never as HTML). */
(function () {
  'use strict';
  var app = document.getElementById('app');
  var META = { services: [], types: [] };
  var STATUS = { new: 'جديد', review: 'قيد المراجعة', progress: 'قيد التنفيذ', done: 'مكتمل', archived: 'مؤرشف' };
  var LANG = { ar: 'العربية', en: 'English', ku: 'کوردی' };
  var LANG_PATH = { ar: '/blog/', en: '/en/blog/', ku: '/ku/blog/' };

  // ---------------------------------------------------------------- helpers
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(function (x) { add(el, x); });
    else el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function api(method, path, body, isForm) {
    var opt = { method: method, headers: { 'X-AB-Admin': '1', Accept: 'application/json' }, credentials: 'same-origin' };
    if (body !== undefined) {
      if (isForm) opt.body = body;
      else { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    }
    return fetch('/api/admin/' + path, opt).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.status === 401) { toast('انتهت الجلسة. أعد تحميل الصفحة لتسجيل الدخول.', true); throw d; }
        if (!r.ok || d.ok === false) { d.status = r.status; throw d; }
        return d;
      });
    });
  }
  var toastTimer;
  function toast(msg, bad) {
    var t = document.getElementById('toast');
    t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, 4000);
  }
  function fail(e) {
    var map = { slug_taken: 'الرابط (slug) مستخدم في مقال آخر.', invalid: 'بعض الحقول غير صحيحة.', empty: 'لا يوجد محتوى للحفظ.', empty_body: 'لا يمكن نشر مقال بلا نص.',
      in_use: 'هذا التصنيف مستخدم في مقالات.', type: 'نوع الملف غير مقبول.', size: 'الملف أكبر من 10 ميغابايت.', content: 'محتوى الملف لا يطابق نوعه.', csrf: 'رُفض الطلب لأسباب أمنية.' };
    toast((e && map[e.error]) || 'تعذّر تنفيذ العملية' + (e && e.status ? ' (' + e.status + ')' : '') + '.', true);
  }
  function fmt(iso) {
    if (!iso) return '';
    try { return new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Baghdad' }).format(new Date(iso)); }
    catch (e) { return iso; }
  }
  function svcName(k) { var s = META.services.find(function (x) { return x.key === k; }); return s ? s.name.ar : k; }
  function typeName(k) { var s = META.types.find(function (x) { return x.key === k; }); return s ? s.name.ar : k; }
  function pill(cls, text) { return h('span', { class: 'pill ' + cls, text: text }); }
  function setTab(name) {
    Array.prototype.forEach.call(document.querySelectorAll('[data-tab]'), function (a) {
      if (a.getAttribute('data-tab') === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
  }
  function refreshBadge() {
    api('GET', 'summary').then(function (s) {
      var b = document.getElementById('unreadBadge');
      b.textContent = s.unread; b.hidden = !s.unread;
      b.setAttribute('aria-label', s.unread + ' غير مقروء');
    }).catch(function () {});
  }

  // ---------------------------------------------------------------- routing
  var dirty = false;
  window.addEventListener('beforeunload', function (e) { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
  function route() {
    var hash = location.hash.replace(/^#/, '') || 'requests';
    var p = hash.split('/');
    if (p[0] === 'blog') {
      setTab('blog');
      if (p[1] === 'categories') return viewCategories();
      if (p[1] === 'new') return viewPost(null);
      if (p[1]) return viewPost(+p[1]);
      return viewPosts();
    }
    setTab('requests');
    return viewRequests(p[1] ? +p[1] : null);
  }
  window.addEventListener('hashchange', function () {
    if (dirty && !confirm('توجد تعديلات غير محفوظة. هل تريد المغادرة دون حفظ؟')) return;
    dirty = false; route();
  });

  // ---------------------------------------------------------------- requests
  var rq = { status: '', q: '', type: '', service: '', unread: false, page: 1 };
  function viewRequests(openId) {
    clear(app);
    var stats = h('div', { class: 'stats', role: 'group', 'aria-label': 'تصفية حسب الحالة' });
    var q = h('input', { type: 'search', value: rq.q, placeholder: 'رقم الطلب، الاسم، الهاتف، النص…', 'aria-label': 'بحث' });
    var type = h('select', { 'aria-label': 'نوع الطلب' }, h('option', { value: '', text: 'كل الأنواع' }),
      META.types.map(function (t) { return h('option', { value: t.key, text: t.name.ar }); }));
    type.value = rq.type;
    var svc = h('select', { 'aria-label': 'الخدمة' }, h('option', { value: '', text: 'كل الخدمات' }),
      META.services.map(function (s) { return h('option', { value: s.key, text: s.name.ar }); }));
    svc.value = rq.service;
    var unread = h('input', { type: 'checkbox', checked: rq.unread });
    var listBox = h('div');
    var detailBox = h('div');
    var split = h('div', { class: 'split' + (openId ? ' open' : '') }, h('div', null, listBox), detailBox);
    function apply() { rq.q = q.value.trim(); rq.type = type.value; rq.service = svc.value; rq.unread = unread.checked; rq.page = 1; load(); }
    q.addEventListener('keydown', function (e) { if (e.key === 'Enter') apply(); });
    [type, svc, unread].forEach(function (el) { el.addEventListener('change', apply); });
    app.appendChild(h('h1', { text: 'الطلبات والدراسات' }));
    app.appendChild(stats);
    app.appendChild(h('div', { class: 'card row', style: 'margin-bottom:14px' },
      h('label', null, 'بحث', q), h('label', null, 'النوع', type), h('label', null, 'الخدمة', svc),
      h('label', { class: 'chk' }, unread, 'غير المقروءة فقط'), h('button', { class: 'btn', type: 'button', onclick: apply, text: 'بحث' })));
    app.appendChild(split);

    function drawStats() {
      api('GET', 'summary').then(function (s) {
        clear(stats);
        var opts = [['', 'المفتوحة', s.total - (s.by.archived || 0)]].concat(Object.keys(STATUS).map(function (k) { return [k, STATUS[k], s.by[k] || 0]; }), [['all', 'الكل', s.total]]);
        opts.forEach(function (o) {
          stats.appendChild(h('button', { type: 'button', 'aria-pressed': String(rq.status === o[0]), onclick: function () { rq.status = o[0]; rq.page = 1; load(); drawStats(); } },
            o[1] + ' ', h('b', { text: o[2] })));
        });
        var b = document.getElementById('unreadBadge'); b.textContent = s.unread; b.hidden = !s.unread;
      }).catch(fail);
    }
    function load() {
      var qs = new URLSearchParams({ page: rq.page });
      if (rq.status) qs.set('status', rq.status);
      if (rq.q) qs.set('q', rq.q);
      if (rq.type) qs.set('type', rq.type);
      if (rq.service) qs.set('service', rq.service);
      if (rq.unread) qs.set('unread', '1');
      clear(listBox).appendChild(h('p', { class: 'loading', text: 'جارٍ التحميل…' }));
      api('GET', 'requests?' + qs).then(function (d) {
        clear(listBox);
        if (!d.items.length) { listBox.appendChild(h('p', { class: 'card', text: 'لا توجد طلبات مطابقة.' })); return; }
        var tb = h('tbody');
        d.items.forEach(function (r) {
          tb.appendChild(h('tr', { class: 'click' + (r.unread ? ' unread' : ''), tabindex: '0',
            onclick: function () { location.hash = 'requests/' + r.id; },
            onkeydown: function (e) { if (e.key === 'Enter') location.hash = 'requests/' + r.id; } },
            h('td', null, r.unread ? h('span', { class: 'dot', title: 'غير مقروء' }) : null, h('span', { class: 'mono', text: r.ref })),
            h('td', { text: fmt(r.created_at) }),
            h('td', null, h('div', { text: r.name }), h('small', { class: 'mono', text: r.phone })),
            h('td', { class: 'hide-sm' }, typeName(r.type), h('br'), h('small', { text: r.services.map(svcName).join('، ') })),
            h('td', null, pill('st-' + r.status, STATUS[r.status]), r.file_count ? h('small', { text: ' 📎' + r.file_count }) : null)));
        });
        listBox.appendChild(h('table', { class: 'list' }, h('thead', null, h('tr', null, ['الرقم', 'التاريخ', 'الاسم', 'الطلب', 'الحالة'].map(function (x, i) {
          return h('th', { text: x, class: i === 3 ? 'hide-sm' : null }); }))), tb));
        if (d.pages > 1) listBox.appendChild(h('nav', { class: 'pager', 'aria-label': 'الصفحات' },
          h('button', { class: 'btn light', type: 'button', disabled: d.page <= 1, onclick: function () { rq.page--; load(); }, text: 'السابق' }),
          h('span', { text: d.page + ' / ' + d.pages + ' (' + d.total + ')' }),
          h('button', { class: 'btn light', type: 'button', disabled: d.page >= d.pages, onclick: function () { rq.page++; load(); }, text: 'التالي' })));
      }).catch(fail);
    }
    drawStats(); load();
    if (openId) viewRequest(openId, detailBox, function () { load(); drawStats(); });
  }

  function viewRequest(id, box, changed) {
    clear(box).appendChild(h('p', { class: 'loading', text: 'جارٍ التحميل…' }));
    api('GET', 'requests/' + id).then(function (d) {
      var r = d.request;
      clear(box);
      var status = h('select', { 'aria-label': 'الحالة' }, Object.keys(STATUS).map(function (k) { return h('option', { value: k, text: STATUS[k] }); }));
      status.value = r.status;
      var note = h('textarea', { rows: '3', 'aria-label': 'ملاحظة داخلية', placeholder: 'ملاحظة داخلية (لا يراها العميل)…' });
      var phoneDigits = r.phone.replace(/[^\d+]/g, '');
      var wa = phoneDigits.replace(/^\+/, '').replace(/^0/, '964');
      box.appendChild(h('section', { class: 'card detail', 'aria-label': 'تفاصيل الطلب' },
        h('div', { class: 'row', style: 'justify-content:space-between' },
          h('h2', null, 'طلب ', h('span', { class: 'mono', text: r.ref })),
          h('a', { href: '#requests', text: 'إغلاق ✕' })),
        h('dl', null,
          h('dt', { text: 'التاريخ' }), h('dd', { text: fmt(r.created_at) }),
          h('dt', { text: 'نوع الطلب' }), h('dd', { text: typeName(r.type) }),
          h('dt', { text: 'الخدمات' }), h('dd', { text: r.services.map(svcName).join('، ') }),
          h('dt', { text: 'الاسم' }), h('dd', { text: r.name }),
          h('dt', { text: 'الهاتف' }), h('dd', null, h('a', { href: 'tel:' + phoneDigits, class: 'mono', text: r.phone }), ' · ',
            h('a', { href: 'https://wa.me/' + wa, target: '_blank', rel: 'noopener', text: 'واتساب' })),
          h('dt', { text: 'البريد' }), h('dd', null, r.email ? h('a', { href: 'mailto:' + r.email, class: 'mono', text: r.email }) : '—'),
          h('dt', { text: 'الموقع' }), h('dd', { text: r.location || '—' }),
          h('dt', { text: 'العنوان' }), h('dd', { text: r.title || '—' }),
          h('dt', { text: 'التفاصيل' }), h('dd', { text: r.details }),
          h('dt', { text: 'أُرسل من' }), h('dd', null, h('span', { class: 'mono', text: r.page || '—' }), ' · ', r.source === 'dialog' ? 'نافذة الطلب' : 'صفحة التواصل', ' · ', LANG[r.lang] || r.lang)),
        d.files.length ? h('div', null, h('h3', { text: 'المرفقات' }), h('ul', null, d.files.map(function (f) {
          return h('li', null, h('a', { href: '/api/admin/files/' + f.id, download: f.name, text: f.name }), h('small', { text: ' — ' + Math.ceil(f.size / 1024) + ' KB' }));
        }))) : null,
        h('div', { class: 'row', style: 'margin:12px 0' },
          h('label', null, 'الحالة', status),
          h('button', { class: 'btn', type: 'button', text: 'حفظ الحالة', onclick: function () {
            api('PATCH', 'requests/' + id, { status: status.value }).then(function () { toast('تم حفظ الحالة.'); changed(); viewRequest(id, box, changed); }).catch(fail);
          } }),
          h('button', { class: 'btn light', type: 'button', text: 'تعليم كغير مقروء', onclick: function () {
            api('PATCH', 'requests/' + id, { unread: true }).then(function () { toast('عُلِّم كغير مقروء.'); location.hash = 'requests'; }).catch(fail);
          } })),
        h('h3', { text: 'الملاحظات الداخلية' }),
        h('ul', { class: 'plain notes' }, d.notes.length ? d.notes.map(function (n) {
          return h('li', null, h('small', { text: fmt(n.created_at) + ' — ' + n.author }), h('div', { text: n.body }));
        }) : h('li', { class: 'hint', text: 'لا توجد ملاحظات.' })),
        note,
        h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', text: 'إضافة ملاحظة', onclick: function () {
          if (!note.value.trim()) return;
          api('POST', 'requests/' + id + '/notes', { body: note.value }).then(function () { toast('أضيفت الملاحظة.'); viewRequest(id, box, changed); }).catch(fail);
        } })),
        d.history.length ? h('details', null, h('summary', { text: 'سجل التغييرات' }), h('ul', { class: 'plain history' }, d.history.map(function (x) {
          return h('li', null, h('small', { text: fmt(x.at) + ' — ' + x.actor + ' — ' }), x.action === 'status' ? 'الحالة: ' + x.detail.replace(/\w+/g, function (w) { return STATUS[w] || w; }) :
            x.action === 'note' ? 'ملاحظة' : x.action === 'download' ? 'تنزيل: ' + x.detail : x.action);
        }))) : null));
      changed();
      refreshBadge();
    }).catch(function (e) { clear(box); fail(e); });
  }

  // ---------------------------------------------------------------- articles
  var CATS = [];
  function loadCats() { return api('GET', 'categories').then(function (d) { CATS = d.items; return CATS; }); }
  function trState(t, now) {
    if (!t) return null;
    if (t.status !== 'published') return ['draft', 'مسودة'];
    if (t.published_at > now) return ['scheduled', 'مجدول ' + fmt(t.published_at)];
    return ['published', 'منشور'];
  }

  function viewPosts() {
    clear(app);
    app.appendChild(h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:12px' },
      h('h1', { text: 'إدارة المقالات' }),
      h('div', { class: 'row' }, h('a', { class: 'btn light', href: '#blog/categories', text: 'التصنيفات' }), h('a', { class: 'btn', href: '#blog/new', text: '+ مقال جديد' }))));
    app.appendChild(h('p', { class: 'hint', text: 'كل لغة تُنشر وحدها. المسودات لا تظهر للزوار. المقال المجدول يظهر تلقائياً في موعده.' }));
    var box = h('div', null, h('p', { class: 'loading', text: 'جارٍ التحميل…' }));
    app.appendChild(box);
    api('GET', 'posts').then(function (d) {
      clear(box);
      if (!d.items.length) { box.appendChild(h('p', { class: 'card', text: 'لا توجد مقالات بعد.' })); return; }
      var tb = h('tbody');
      d.items.forEach(function (p) {
        var title = (p.translations.ar || p.translations.en || p.translations.ku || {}).title || '(بلا عنوان)';
        tb.appendChild(h('tr', { class: 'click', tabindex: '0', onclick: function () { location.hash = 'blog/' + p.id; },
          onkeydown: function (e) { if (e.key === 'Enter') location.hash = 'blog/' + p.id; } },
          h('td', { text: title }), h('td', { class: 'hide-sm', text: p.category || '—' }),
          h('td', null, ['ar', 'en', 'ku'].map(function (l) {
            var s = trState(p.translations[l], d.now);
            return s ? h('div', null, h('small', { text: LANG[l] + ': ' }), pill('st-' + s[0], s[1])) : null;
          })),
          h('td', { class: 'hide-sm', text: fmt(p.updated_at) })));
      });
      box.appendChild(h('table', { class: 'list' }, h('thead', null, h('tr', null, h('th', { text: 'العنوان' }), h('th', { class: 'hide-sm', text: 'التصنيف' }),
        h('th', { text: 'الحالة حسب اللغة' }), h('th', { class: 'hide-sm', text: 'آخر تعديل' }))), tb));
    }).catch(fail);
  }

  function viewCategories() {
    clear(app);
    app.appendChild(h('p', null, h('a', { href: '#blog', text: '→ المقالات' })));
    app.appendChild(h('h1', { text: 'التصنيفات' }));
    var box = h('div');
    app.appendChild(box);
    function form(c) {
      var f = { slug: h('input', { type: 'text', value: c ? c.slug : '', dir: 'ltr', 'aria-label': 'الرابط' }),
        name_ar: h('input', { type: 'text', value: c ? c.name_ar : '', 'aria-label': 'الاسم بالعربية' }),
        name_en: h('input', { type: 'text', value: c ? c.name_en : '', dir: 'ltr', 'aria-label': 'الاسم بالإنكليزية' }),
        name_ku: h('input', { type: 'text', value: c ? c.name_ku : '', 'aria-label': 'الاسم بالكردية' }),
        sort: h('input', { type: 'text', value: c ? c.sort : '0', dir: 'ltr', size: '3', 'aria-label': 'الترتيب' }) };
      return h('tr', null, ['name_ar', 'name_en', 'name_ku', 'slug', 'sort'].map(function (k) { return h('td', null, f[k]); }),
        h('td', null, c ? c.posts : '',
          h('button', { class: 'btn light', type: 'button', text: c ? 'حفظ' : 'إضافة', onclick: function () {
            var b = {}; Object.keys(f).forEach(function (k) { b[k] = f[k].value; });
            api(c ? 'PUT' : 'POST', 'categories' + (c ? '/' + c.id : ''), b).then(function () { toast('تم الحفظ.'); draw(); }).catch(fail);
          } }),
          c && !c.posts ? h('button', { class: 'btn danger', type: 'button', text: 'حذف', onclick: function () {
            if (!confirm('حذف التصنيف «' + c.name_ar + '»؟')) return;
            api('DELETE', 'categories/' + c.id).then(function () { toast('حُذف.'); draw(); }).catch(fail);
          } }) : null));
    }
    function draw() {
      loadCats().then(function () {
        clear(box).appendChild(h('table', { class: 'list' },
          h('thead', null, h('tr', null, ['العربية', 'English', 'کوردی', 'الرابط', 'الترتيب', 'مقالات'].map(function (x) { return h('th', { text: x }); }))),
          h('tbody', null, CATS.map(form), form(null))));
      }).catch(fail);
    }
    draw();
  }

  // the editor bundle is only loaded when an article is opened
  var editorLoading;
  function loadEditor() {
    if (window.ABEditor) return Promise.resolve();
    return editorLoading || (editorLoading = new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = '/admin/editor.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s);
    }));
  }

  function count(input, max, label) {
    var c = h('span', { class: 'count' });
    function upd() { var n = input.value.length; c.textContent = n + ' / ' + max + (label ? ' ' + label : ''); c.className = 'count' + (n > max ? ' over' : ''); }
    input.addEventListener('input', upd); upd();
    return c;
  }

  function mediaPicker(onPick) {
    var dlg = h('dialog', { 'aria-label': 'مكتبة الصور' });
    var grid = h('div', { class: 'media-grid' });
    var file = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
    var alt = h('input', { type: 'text', placeholder: 'وصف الصورة (نص بديل) بالعربية', 'aria-label': 'النص البديل' });
    dlg.appendChild(h('h2', { text: 'إدراج صورة' }));
    dlg.appendChild(h('p', { class: 'hint', text: 'صور حقيقية من أعمال الشركة فقط. JPG أو PNG أو WebP، حتى 10 ميغابايت. يُفضّل عرض 1600 بكسل أو أقل.' }));
    dlg.appendChild(h('div', { class: 'row' }, file, alt, h('button', { class: 'btn', type: 'button', text: 'رفع', onclick: function () {
      if (!file.files[0]) return;
      var fd = new FormData(); fd.append('file', file.files[0]); fd.append('alt_ar', alt.value);
      api('POST', 'media', fd, true).then(function (d) { dlg.close(); dlg.remove(); onPick({ key: d.key, url: d.url, alt: alt.value }); }).catch(fail);
    } })));
    dlg.appendChild(grid);
    dlg.appendChild(h('button', { class: 'btn light', type: 'button', text: 'إغلاق', onclick: function () { dlg.close(); dlg.remove(); } }));
    document.body.appendChild(dlg); dlg.showModal();
    api('GET', 'media').then(function (d) {
      d.items.forEach(function (m) {
        grid.appendChild(h('button', { type: 'button', title: m.name, onclick: function () { dlg.close(); dlg.remove(); onPick({ key: m.r2_key, url: m.url, alt: m.alt_ar }); } },
          h('img', { src: m.url, alt: m.alt_ar || m.name, loading: 'lazy' })));
      });
    }).catch(fail);
  }

  function viewPost(id) {
    clear(app).appendChild(h('p', { class: 'loading', text: 'جارٍ التحميل…' }));
    Promise.all([loadCats(), id ? api('GET', 'posts/' + id) : Promise.resolve(null), loadEditor()]).then(function (res) {
      var data = res[1];
      var post = data ? data.post : { id: null, category_id: null, services: [], cover_key: null, review_notes: '', translations: {} };
      var now = data ? data.now : new Date().toISOString();
      drawPost(post, now);
    }).catch(function (e) { clear(app); fail(e); });
  }

  function drawPost(post, now) {
    clear(app);
    dirty = false;
    var cur = 'ar';
    var editors = {};
    var forms = {};
    function mark() { dirty = true; }

    var cat = h('select', { onchange: mark }, h('option', { value: '', text: '— بلا تصنيف —' }), CATS.map(function (c) { return h('option', { value: c.id, text: c.name_ar }); }));
    cat.value = post.category_id || '';
    var svcs = h('div', null, META.services.filter(function (s) { return s.key !== 'other'; }).map(function (s) {
      return h('label', { class: 'chk' }, h('input', { type: 'checkbox', value: s.key, checked: post.services.indexOf(s.key) > -1, onchange: mark }), s.name.ar);
    }));
    var coverKey = post.cover_key;
    var coverBox = h('div', { class: 'cover' });
    function drawCover() {
      clear(coverBox);
      if (coverKey) coverBox.appendChild(h('img', { src: '/media/' + coverKey, alt: '' }));
      coverBox.appendChild(h('button', { class: 'btn light', type: 'button', text: coverKey ? 'تغيير صورة الغلاف' : 'اختيار صورة غلاف', onclick: function () {
        mediaPicker(function (m) { coverKey = m.key; mark(); drawCover(); });
      } }));
      if (coverKey) coverBox.appendChild(h('button', { class: 'btn danger', type: 'button', text: 'إزالة', onclick: function () { coverKey = null; mark(); drawCover(); } }));
    }
    drawCover();
    var notes = h('textarea', { rows: '3', value: post.review_notes || '', oninput: mark });

    var tabs = h('div', { class: 'langtabs', role: 'tablist' });
    var panels = h('div');
    ['ar', 'en', 'ku'].forEach(function (l) {
      var t = post.translations[l] || {};
      var dir = l === 'en' ? 'ltr' : 'rtl';
      var f = {
        title: h('input', { type: 'text', value: t.title || '', dir: dir, oninput: mark }),
        slug: h('input', { type: 'text', value: t.slug || '', dir: 'ltr', oninput: mark, placeholder: 'chillers-guide' }),
        excerpt: h('textarea', { rows: '2', value: t.excerpt || '', dir: dir, oninput: mark }),
        seo_title: h('input', { type: 'text', value: t.seo_title || '', dir: dir, oninput: mark }),
        seo_description: h('textarea', { rows: '2', value: t.seo_description || '', dir: dir, oninput: mark }),
        cover_alt: h('input', { type: 'text', value: t.cover_alt || '', dir: dir, oninput: mark }),
      };
      forms[l] = f;
      var edHost = h('div', { class: 'ed' });
      var toolbar = h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': 'أدوات التنسيق' });
      var st = trState(post.translations[l], now);
      var publishAt = h('input', { type: 'datetime-local', 'aria-label': 'موعد النشر' });
      var panel = h('div', { class: 'panel', role: 'tabpanel', hidden: l !== cur },
        st ? h('p', null, 'الحالة: ', pill('st-' + st[0], st[1]),
          st[0] === 'published' ? [' · ', h('a', { href: LANG_PATH[l] + encodeURIComponent(t.slug) + '/', target: '_blank', rel: 'noopener', text: 'عرض في الموقع' })] : null) :
          h('p', { class: 'hint', text: 'لم تُكتب هذه اللغة بعد. اتركها فارغة إن لم تكن الترجمة جاهزة.' }),
        h('label', { class: 'field' }, h('span', { text: 'العنوان (H1)' }), f.title),
        h('div', { class: 'grid2' },
          h('label', { class: 'field' }, h('span', { text: 'الرابط (slug) — حروف لاتينية صغيرة وشرطات' }), f.slug),
          h('label', { class: 'field' }, h('span', { text: 'النص البديل لصورة الغلاف' }), f.cover_alt)),
        h('label', { class: 'field' }, h('span', { text: 'المقتطف (يظهر في القوائم)' }), f.excerpt),
        h('div', { class: 'grid2' },
          h('label', { class: 'field' }, h('span', null, 'عنوان SEO ', count(f.seo_title, 60)), f.seo_title),
          h('label', { class: 'field' }, h('span', null, 'وصف SEO (meta description) ', count(f.seo_description, 155)), f.seo_description)),
        h('div', { class: 'field' }, h('span', { text: 'نص المقال — يمكن اللصق من ChatGPT أو Claude أو Word، ويُنظَّف التنسيق عند الحفظ' }), toolbar, edHost),
        h('div', { class: 'actions' },
          h('button', { class: 'btn', type: 'button', text: 'حفظ', onclick: function () { save(); } }),
          h('button', { class: 'btn light', type: 'button', text: 'معاينة', onclick: function () {
            save().then(function (p) { if (p && p.translations[l]) window.open('/admin/preview/' + p.id + '/' + l, '_blank', 'noopener'); });
          } }),
          st && st[0] !== 'draft' ? h('button', { class: 'btn danger', type: 'button', text: 'إلغاء النشر', onclick: function () {
            if (!confirm('إلغاء نشر النسخة ' + LANG[l] + '؟ ستعود مسودة ولن يراها الزوار.')) return;
            api('POST', 'posts/' + post.id + '/' + l + '/unpublish', {}).then(function (d) { toast('أُلغي النشر.'); drawPost(d.post, d.now); }).catch(fail);
          } }) : null,
          h('button', { class: 'btn ok', type: 'button', text: 'نشر الآن', onclick: function () { publish(l, null); } }),
          h('span', { class: 'row' }, publishAt, h('button', { class: 'btn light', type: 'button', text: 'جدولة', onclick: function () {
            if (!publishAt.value) { toast('اختر موعد النشر أولاً.', true); return; }
            publish(l, new Date(publishAt.value).toISOString());
          } })),
          st ? h('button', { class: 'btn danger', type: 'button', text: 'حذف هذه اللغة', onclick: function () {
            if (!confirm('حذف نسخة ' + LANG[l] + ' من هذا المقال نهائياً؟')) return;
            api('DELETE', 'posts/' + post.id + '/' + l).then(function (d) { toast('حُذفت النسخة.'); drawPost(d.post, d.now); }).catch(fail);
          } }) : null));
      panels.appendChild(panel);
      var ed = window.ABEditor.create(edHost, t.body_html || '', { dir: dir, placeholder: 'اكتب أو الصق نص المقال هنا…', onChange: mark });
      editors[l] = ed;
      drawToolbar(toolbar, ed);
      tabs.appendChild(h('button', { type: 'button', role: 'tab', 'aria-selected': String(l === cur), text: LANG[l] + (st ? ' • ' + st[1].split(' ')[0] : ''), onclick: function () {
        cur = l;
        Array.prototype.forEach.call(tabs.children, function (b, i) { b.setAttribute('aria-selected', String(i === ['ar', 'en', 'ku'].indexOf(l))); });
        Array.prototype.forEach.call(panels.children, function (p, i) { p.hidden = i !== ['ar', 'en', 'ku'].indexOf(l); });
      } }));
    });

    function collect() {
      var tr = {};
      ['ar', 'en', 'ku'].forEach(function (l) {
        var f = forms[l];
        tr[l] = { title: f.title.value, slug: f.slug.value, excerpt: f.excerpt.value, seo_title: f.seo_title.value,
          seo_description: f.seo_description.value, cover_alt: f.cover_alt.value, body_html: editors[l].isEmpty ? '' : editors[l].getHTML() };
      });
      return { category_id: cat.value || null, cover_key: coverKey, review_notes: notes.value,
        services: Array.prototype.map.call(svcs.querySelectorAll('input:checked'), function (c) { return c.value; }), translations: tr };
    }
    function save() {
      return api(post.id ? 'PUT' : 'POST', 'posts' + (post.id ? '/' + post.id : ''), collect()).then(function (d) {
        dirty = false;
        toast('تم الحفظ.');
        var wasNew = !post.id;
        post = d.post;
        if (wasNew) { history.replaceState(null, '', '#blog/' + post.id); }
        drawPost(d.post, d.now);
        return d.post;
      }).catch(function (e) {
        if (e && e.fields) toast('تحقق من: ' + Object.keys(e.fields).map(function (l) { return LANG[l] + ' (' + e.fields[l].join('، ') + ')'; }).join(' — '), true);
        else fail(e);
        return null;
      });
    }
    function publish(l, at) {
      var f = forms[l];
      var warn = [];
      if (!f.seo_description.value.trim()) warn.push('وصف SEO فارغ');
      if (coverKey && !f.cover_alt.value.trim()) warn.push('النص البديل لصورة الغلاف فارغ');
      if (post.review_notes && post.review_notes.trim()) warn.push('توجد ملاحظات مراجعة لم تُحذف بعد');
      var msg = (at ? 'جدولة نشر ' : 'نشر ') + 'النسخة ' + LANG[l] + (at ? ' في ' + fmt(at) : ' الآن') + '؟' + (warn.length ? '\n\nتنبيه: ' + warn.join('، ') + '.' : '') +
        '\n\nتأكد أن المعلومات راجعها مختص قبل النشر.';
      if (!confirm(msg)) return;
      save().then(function (p) {
        if (!p) return;
        api('POST', 'posts/' + p.id + '/' + l + '/publish', at ? { at: at } : {}).then(function (d) { toast(at ? 'تمت الجدولة.' : 'نُشر المقال.'); drawPost(d.post, d.now); }).catch(fail);
      });
    }

    app.appendChild(h('p', null, h('a', { href: '#blog', text: '→ كل المقالات' })));
    app.appendChild(h('h1', { text: post.id ? 'تعديل مقال' : 'مقال جديد' }));
    if (post.review_notes) app.appendChild(h('div', { class: 'warnbox', text: 'ملاحظات المراجعة (داخلية — لا تُنشر):\n' + post.review_notes }));
    app.appendChild(h('div', { class: 'card', style: 'margin:12px 0' },
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, h('span', { text: 'التصنيف' }), cat), h('div', { class: 'field' }, h('span', { text: 'صورة الغلاف' }), coverBox)),
      h('div', { class: 'field' }, h('span', { text: 'الخدمات المرتبطة (يظهر المقال في صفحاتها)' }), svcs),
      h('label', { class: 'field' }, h('span', { text: 'ملاحظات المراجعة (داخلية). احذفها بعد المراجعة.' }), notes)));
    app.appendChild(tabs);
    app.appendChild(panels);
    if (post.id) app.appendChild(h('div', { class: 'actions' }, h('button', { class: 'btn danger', type: 'button', text: 'حذف المقال كاملاً', onclick: function () {
      var typed = prompt('سيُحذف المقال بكل لغاته نهائياً. للتأكيد اكتب رقم المقال: ' + post.id);
      if (typed !== String(post.id)) { if (typed !== null) toast('لم يُحذف: الرقم غير مطابق.', true); return; }
      api('DELETE', 'posts/' + post.id + '?confirm=' + post.id).then(function () { dirty = false; toast('حُذف المقال.'); location.hash = 'blog'; }).catch(fail);
    } })));
  }

  function drawToolbar(bar, ed) {
    var buttons = [
      ['H2', 'عنوان رئيسي', function () { ed.chain().focus().toggleHeading({ level: 2 }).run(); }, function () { return ed.isActive('heading', { level: 2 }); }],
      ['H3', 'عنوان فرعي', function () { ed.chain().focus().toggleHeading({ level: 3 }).run(); }, function () { return ed.isActive('heading', { level: 3 }); }],
      ['ب', 'عريض', function () { ed.chain().focus().toggleBold().run(); }, function () { return ed.isActive('bold'); }],
      ['م', 'مائل', function () { ed.chain().focus().toggleItalic().run(); }, function () { return ed.isActive('italic'); }],
      ['• قائمة', 'قائمة نقطية', function () { ed.chain().focus().toggleBulletList().run(); }, function () { return ed.isActive('bulletList'); }],
      ['1. قائمة', 'قائمة مرقمة', function () { ed.chain().focus().toggleOrderedList().run(); }, function () { return ed.isActive('orderedList'); }],
      ['❝', 'اقتباس', function () { ed.chain().focus().toggleBlockquote().run(); }, function () { return ed.isActive('blockquote'); }],
      ['رابط', 'إضافة رابط', function () {
        var prev = ed.getAttributes('link').href || '';
        var url = prompt('الرابط (https://… أو /contact.html). اتركه فارغاً لإزالة الرابط:', prev);
        if (url === null) return;
        if (!url.trim()) ed.chain().focus().extendMarkRange('link').unsetLink().run();
        else if (/^(https?:\/\/|\/|mailto:|tel:)/i.test(url.trim())) ed.chain().focus().extendMarkRange('link').setLink({ href: url.trim() }).run();
        else toast('رابط غير مقبول.', true);
      }, function () { return ed.isActive('link'); }],
      ['صورة', 'إدراج صورة', function () { mediaPicker(function (m) { ed.chain().focus().setImage({ src: m.url, alt: m.alt || '' }).run(); }); }],
      ['جدول', 'إدراج جدول', function () { ed.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); }],
      ['+صف', 'إضافة صف', function () { ed.chain().focus().addRowAfter().run(); }],
      ['+عمود', 'إضافة عمود', function () { ed.chain().focus().addColumnAfter().run(); }],
      ['−صف', 'حذف الصف', function () { ed.chain().focus().deleteRow().run(); }],
      ['−عمود', 'حذف العمود', function () { ed.chain().focus().deleteColumn().run(); }],
      ['×جدول', 'حذف الجدول', function () { ed.chain().focus().deleteTable().run(); }],
      ['⌫ تنسيق', 'إزالة التنسيق', function () { ed.chain().focus().unsetAllMarks().clearNodes().run(); }],
      ['↶', 'تراجع', function () { ed.chain().focus().undo().run(); }],
      ['↷', 'إعادة', function () { ed.chain().focus().redo().run(); }],
    ];
    var els = buttons.map(function (b) {
      var el = h('button', { type: 'button', title: b[1], 'aria-label': b[1], text: b[0], onmousedown: function (e) { e.preventDefault(); }, onclick: b[2] });
      return [el, b[3]];
    });
    els.forEach(function (x) { bar.appendChild(x[0]); });
    function sync() { els.forEach(function (x) { if (x[1]) { var on = x[1](); x[0].classList.toggle('on', on); x[0].setAttribute('aria-pressed', String(on)); } }); }
    ed.on('selectionUpdate', sync); ed.on('transaction', sync);
  }

  // ---------------------------------------------------------------- start
  Promise.all([api('GET', 'me'), fetch('/assets/services.json').then(function (r) { return r.json(); })]).then(function (r) {
    document.getElementById('who').textContent = r[0].email;
    META = r[1];
    refreshBadge();
    route();
  }).catch(function () { clear(app).appendChild(h('p', { text: 'تعذّر التحقق من الدخول. أعد تحميل الصفحة.' })); });
})();
