/* Albahrany Group staff workspace: projects, folders, files and one checklist per project.
   Mobile first. Everything users typed is put on the page as text (never as HTML).
   Screens (in the address hash, so the phone's back button works):
     #/            projects + search
     #/f/<id>      a project or folder: its files
     #/f/<id>/tasks  the project's checklist
     #/f/<id>/chat   the project's chat
     #/search/<q>  search results
     #/trash       deleted files (administrator) */
(function () {
  'use strict';
  var API = '/api/workspace/';
  var app = document.getElementById('app');
  var ME = { email: '', admin: false, limits: { singleMax: 20 * 1048576, maxFileBytes: 2 * 1073741824 } };
  var view = { folderId: null };

  var ERR = {
    network: 'تعذر الاتصال. تحقق من الإنترنت ثم أعد المحاولة.',
    session: 'انتهت جلسة الدخول. أعد تحميل الصفحة وسجّل الدخول من جديد.',
    unauthorized: 'انتهت جلسة الدخول. أعد تحميل الصفحة وسجّل الدخول من جديد.',
    too_large: 'الملف أكبر من الحد المسموح (2 غيغابايت).',
    exists: 'يوجد عنصر بهذا الاسم في المكان نفسه. اختر اسمًا آخر.',
    name: 'الاسم غير صالح.',
    text: 'اكتب نص المهمة أولًا.',
    empty: 'الملف فارغ.',
    not_empty: 'المجلد ليس فارغًا. انقل ما فيه أو احذفه أولًا.',
    trash_not_empty: 'في هذا المجلد ملفات محذوفة تنتظر المدير في سلة المحذوفات.',
    admin_only: 'هذا الإجراء للمدير فقط.',
    not_found: 'العنصر غير موجود، ربما حُذف أو نُقل. حدّث الصفحة.',
    depth: 'لا يمكن إنشاء مجلدات أعمق من ذلك.',
    short: 'اكتب حرفين على الأقل للبحث.',
    incomplete: 'لم يكتمل رفع الملف. أعد المحاولة.',
    csrf: 'رُفض الطلب. أعد تحميل الصفحة.',
    has_saved_messages: 'في محادثة المشروع رسائل محفوظة. ألغِ حفظها أولًا.',
  };
  function errText(e) { return ERR[e && e.code] || 'حدث خطأ. حاول مرة أخرى.'; }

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
  function icon(name, cls) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('class', 'ic' + (cls ? ' ' + cls : ''));
    s.setAttribute('aria-hidden', 'true');
    var u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    u.setAttribute('href', '#i-' + name);
    s.appendChild(u);
    return s;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function fail(code, status) { var e = new Error(code); e.code = code; e.status = status; return e; }

  function api(method, path, body) {
    var opt = { method: method, headers: { 'X-AB-WS': '1', Accept: 'application/json' }, credentials: 'same-origin', redirect: 'manual' };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch(API + path, opt).then(function (r) {
      if (r.type === 'opaqueredirect' || r.status === 0 || r.status === 401) throw fail('session', r.status);
      return r.json().catch(function () { throw fail('session', r.status); }).then(function (d) {
        if (!r.ok || !d.ok) throw fail(d.error || 'server', r.status);
        return d;
      });
    }, function () { throw fail('network'); });
  }

  var toastTimer;
  function toast(msg, isErr) {
    var t = document.getElementById('toast');
    t.textContent = msg;
    t.className = 'toast' + (isErr ? ' err' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, isErr ? 6000 : 2500);
  }

  var NUM = new Intl.NumberFormat('ar-IQ', { maximumFractionDigits: 1 });
  function size(b) {
    if (b < 1024) return NUM.format(b) + ' بايت';
    if (b < 1048576) return NUM.format(b / 1024) + ' كيلوبايت';
    if (b < 1073741824) return NUM.format(b / 1048576) + ' ميغابايت';
    return NUM.format(b / 1073741824) + ' غيغابايت';
  }
  function date(iso) {
    try { return new Date(iso).toLocaleDateString('ar-IQ', { year: 'numeric', month: 'short', day: 'numeric' }); } catch (e) { return ''; }
  }
  function person(email) { return String(email || '').split('@')[0]; }
  function fileIcon(name) { return /\.(jpe?g|png|webp|heic|gif)$/i.test(name) ? 'image' : 'file'; }

  // ---------------------------------------------------------------- sheet (dialog)
  var dlg = document.getElementById('dlg');
  /** opts: { title, body: [nodes], actions: [{ label, cls, value, onclick }] } -> Promise(value) */
  function sheet(opts) {
    var title = document.getElementById('dlgTitle');
    var bodyEl = clear(document.getElementById('dlgBody'));
    var acts = clear(document.getElementById('dlgActions'));
    title.textContent = opts.title || '';
    add(bodyEl, opts.body || []);
    (opts.actions || []).filter(Boolean).forEach(function (a) {
      if (a.href) add(acts, h('a', { class: 'btn block ' + (a.cls || ''), href: a.href, download: a.download ? '' : null, target: a.target || null, rel: a.target ? 'noopener' : null, onclick: function () { dlg.close('link'); } }, a.label));
      else add(acts, h('button', { class: 'btn block ' + (a.cls || ''), value: a.value || '', type: a.submit ? 'submit' : 'button', onclick: a.submit ? null : function () { dlg.close(a.value || ''); } }, a.label));
    });
    return new Promise(function (resolve) {
      dlg.returnValue = '';
      dlg.addEventListener('close', function done() { dlg.removeEventListener('close', done); resolve(dlg.returnValue); }, { once: true });
      dlg.showModal();
      var first = bodyEl.querySelector('input, textarea, select');
      if (first) { first.focus(); if (first.select && opts.selectStem) selectStem(first); }
    });
  }
  function selectStem(input) {
    var v = input.value, dot = v.lastIndexOf('.');
    try { input.setSelectionRange(0, dot > 0 ? dot : v.length); } catch (e) { /* not supported */ }
  }
  /** A sheet with one text field; resolves to the trimmed text or null. */
  function ask(title, label, value, okLabel, multiline, selectStemFlag) {
    var field = multiline ? h('textarea', { name: 'v', maxlength: '500', required: true }) : h('input', { type: 'text', name: 'v', maxlength: '150', required: true, autocomplete: 'off', enterkeyhint: 'done' });
    field.value = value || '';
    return sheet({ title: title, body: [h('label', null, label, field)], selectStem: selectStemFlag,
      actions: [{ label: okLabel || 'حفظ', value: 'ok', submit: true }, { label: 'إلغاء', cls: 'light', value: 'cancel' }] })
      .then(function (v) { var t = field.value.trim(); return v === 'ok' && t ? t : null; });
  }

  // ---------------------------------------------------------------- router
  function route() {
    var hash = location.hash.replace(/^#\/?/, '');
    var m;
    document.querySelectorAll('details.menu').forEach(function (d) { d.open = false; });
    stopChat();
    if ((m = hash.match(/^f\/(\d+)(?:\/(tasks|chat))?$/))) return showFolder(+m[1], m[2] || 'files');
    if ((m = hash.match(/^search\/(.*)$/))) return showSearch(safeDecode(m[1]));
    if (hash === 'trash') return showTrash();
    return showHome();
  }
  function safeDecode(s) { try { return decodeURIComponent(s); } catch (e) { return ''; } }
  function go(h2) { if (location.hash === h2) route(); else location.hash = h2; }
  function render(nodes) { view.folderId = null; app.classList.remove('chat-mode'); clear(app); add(app, nodes); window.scrollTo(0, 0); }
  function failView(e) {
    render([h('p', { class: 'banner' }, errText(e)), e.code === 'session' || e.code === 'network'
      ? h('button', { class: 'btn', type: 'button', onclick: function () { location.reload(); } }, 'إعادة تحميل الصفحة')
      : h('a', { class: 'btn light', href: '#/' }, 'العودة إلى المشاريع')]);
  }

  function searchBox(q) {
    var input = h('input', { type: 'search', name: 'q', value: q || '', placeholder: 'ابحث باسم ملف أو مجلد', 'aria-label': 'بحث', enterkeyhint: 'search', autocomplete: 'off' });
    return h('form', { class: 'search', role: 'search', onsubmit: function (e) {
      e.preventDefault();
      var v = input.value.trim();
      if (v.length < 2) return toast(ERR.short, true);
      go('#/search/' + encodeURIComponent(v));
    } }, icon('search'), input);
  }

  // ---------------------------------------------------------------- home: projects
  function showHome() {
    render(h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    api('GET', 'projects').then(function (d) {
      var list = d.projects.length ? h('ul', { class: 'list' }, d.projects.map(function (p) {
        var meta = p.items ? (p.open ? p.open + ' من ' + p.items + ' مهام غير مكتملة' : 'كل المهام مكتملة') : 'لا مهام بعد';
        return h('li', null, h('a', { class: 'main', href: '#/f/' + p.id },
          icon('folder', 'proj-ic'),
          h('span', { class: 'txt' }, h('span', { class: 'name' }, p.name), h('span', { class: 'meta' }, meta)),
          icon('chev')));
      })) : h('p', { class: 'empty' }, 'لا توجد مشاريع بعد. أنشئ أول مشروع.');
      render([
        searchBox(''),
        h('button', { class: 'btn block', type: 'button', onclick: newProject }, icon('plus'), 'مشروع جديد'),
        h('p', { class: 'section-title' }, h('span', null, 'المشاريع'), h('span', null, String(d.projects.length))),
        list,
      ]);
    }, failView);
  }
  function newProject() {
    ask('مشروع جديد', 'اسم المشروع', '', 'إنشاء').then(function (name) {
      if (!name) return;
      api('POST', 'folders', { name: name, parent_id: null }).then(function (d) { go('#/f/' + d.id); }, function (e) { toast(errText(e), true); });
    });
  }

  // ---------------------------------------------------------------- folder: files and checklist
  var current = null; // { folder, path, folders, files }
  function showFolder(id, tab) {
    if (!(view.folderId === id && current)) render(h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    var projectIdGuess = current && current.folder.id === id ? current.path[0].id : null;
    Promise.all([api('GET', 'folders/' + id), projectIdGuess ? api('GET', 'projects/' + projectIdGuess + '/checklist') : null]).then(function (res) {
      var d = res[0];
      var projectId = d.path[0].id;
      return (res[1] && projectId === projectIdGuess ? Promise.resolve(res[1]) : api('GET', 'projects/' + projectId + '/checklist')).then(function (c) {
        current = d;
        drawFolder(d, c.items, tab);
      });
    }).catch(failView);
  }

  function drawFolder(d, items, tab) {
    var f = d.folder, path = d.path, project = path[0];
    var parent = path.length > 1 ? '#/f/' + path[path.length - 2].id : '#/';
    var open = items.filter(function (i) { return !i.done; }).length;
    var crumbs = h('nav', { class: 'crumbs', 'aria-label': 'المسار' }, h('a', { href: '#/' }, 'المشاريع'),
      path.slice(0, -1).map(function (p) { return [icon('chev'), h('a', { href: '#/f/' + p.id }, p.name)]; }));
    var head = h('div', { class: 'head' },
      h('a', { class: 'icon-btn back', href: parent, 'aria-label': 'رجوع' }, icon('back')),
      h('h1', null, f.name),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'خيارات المجلد', onclick: function () { folderMenu(f, path); } }, icon('more')));
    var tabs = h('nav', { class: 'tabs', 'aria-label': 'أقسام المشروع' },
      h('a', { href: '#/f/' + f.id, 'aria-current': tab === 'files' ? 'page' : null }, 'الملفات'),
      h('a', { href: '#/f/' + f.id + '/tasks', 'aria-current': tab === 'tasks' ? 'page' : null }, 'قائمة المهام',
        h('span', { class: 'count' + (open ? '' : ' zero'), 'aria-label': open + ' غير مكتملة' }, String(open))),
      h('a', { href: '#/f/' + f.id + '/chat', 'aria-current': tab === 'chat' ? 'page' : null }, 'المحادثة'));
    clear(app);
    app.classList.toggle('chat-mode', tab === 'chat');
    add(app, [crumbs, head, tabs, tab === 'tasks' ? drawChecklist(project, items) : tab === 'chat' ? drawChat(project) : drawFiles(d)]);
    view.folderId = f.id;
    view.tab = tab;
  }

  function drawFiles(d) {
    var f = d.folder;
    var actions = h('div', { class: 'actions' },
      h('button', { class: 'btn', type: 'button', onclick: function () { pick('pickFiles', f.id); } }, icon('upload'), 'رفع ملفات'),
      h('button', { class: 'btn light', type: 'button', onclick: function () { pick('pickCamera', f.id); } }, icon('camera'), 'التقاط صورة'),
      h('button', { class: 'btn light', type: 'button', onclick: function () { newFolder(f.id); } }, icon('plus'), 'مجلد جديد'));
    var rows = [];
    d.folders.forEach(function (sf) {
      rows.push(h('li', null,
        h('a', { class: 'main', href: '#/f/' + sf.id }, icon('folder', 'folder-ic'), h('span', { class: 'txt' }, h('span', { class: 'name' }, sf.name)), icon('chev'))));
    });
    d.files.forEach(function (file) {
      rows.push(h('li', null,
        h('a', fileLink(file),
          icon(fileIcon(file.name), 'file-ic'),
          h('span', { class: 'txt' }, h('bdi', { class: 'name' }, file.name),
            h('span', { class: 'meta' }, size(file.size) + ' · ' + date(file.created_at) + ' · ' + person(file.created_by)))),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'خيارات الملف ' + file.name, onclick: function () { fileMenu(file, f.id); } }, icon('more'))));
    });
    return h('div', null, actions,
      h('p', { class: 'drop-hint' }, 'على الحاسوب: يمكنك أيضًا سحب الملفات وإفلاتها هنا.'),
      rows.length ? h('ul', { class: 'list' }, rows) : h('p', { class: 'empty' }, 'المجلد فارغ. ابدأ برفع الملفات أو أنشئ مجلدًا.'));
  }

  function refresh() { if (view.folderId && view.tab !== 'chat') showFolder(view.folderId, view.tab); }

  function newFolder(parentId) {
    ask('مجلد جديد', 'اسم المجلد', '', 'إنشاء').then(function (name) {
      if (!name) return;
      api('POST', 'folders', { name: name, parent_id: parentId }).then(function () { toast('أُنشئ المجلد'); refresh(); }, function (e) { toast(errText(e), true); });
    });
  }

  function folderMenu(f, path) {
    var isProject = path.length === 1;
    var acts = [{ label: isProject ? 'إعادة تسمية المشروع' : 'إعادة تسمية المجلد', cls: 'light', value: 'rename' }];
    if (!isProject || ME.admin) acts.push({ label: isProject ? 'حذف المشروع' : 'حذف المجلد', cls: 'danger', value: 'delete' });
    acts.push({ label: 'إغلاق', cls: 'light', value: '' });
    sheet({ title: f.name, body: [isProject && !ME.admin ? h('p', { class: 'sheet-note' }, 'حذف المشروع متاح للمدير فقط.') : null], actions: acts }).then(function (v) {
      if (v === 'rename') {
        ask('إعادة تسمية', 'الاسم الجديد', f.name, 'حفظ').then(function (name) {
          if (!name || name === f.name) return;
          api('PATCH', 'folders/' + f.id, { name: name }).then(function () { toast('تم تغيير الاسم'); refresh(); }, function (e) { toast(errText(e), true); });
        });
      } else if (v === 'delete') {
        if (!confirm('حذف «' + f.name + '»؟ يجب أن يكون فارغًا.' + (isProject ? ' ستُحذف قائمة مهامه ومحادثته أيضًا.' : ''))) return;
        api('DELETE', 'folders/' + f.id).then(function () {
          toast('تم الحذف');
          current = null;
          go(path.length > 1 ? '#/f/' + path[path.length - 2].id : '#/');
        }, function (e) { toast(errText(e), true); });
      }
    });
  }

  /** A file row opens a preview when the browser can show the file, otherwise it downloads it. */
  function fileLink(file) {
    var kind = previewKind(file.name);
    if (kind === 'pdf') return { class: 'main', href: viewUrl(file), target: '_blank', rel: 'noopener' };
    if (kind) return { class: 'main', href: viewUrl(file), onclick: function (e) { e.preventDefault(); preview(file); } };
    return { class: 'main', href: API + 'files/' + file.id, download: file.name };
  }

  function fileMenu(file, folderId) {
    var kind = previewKind(file.name);
    sheet({
      title: file.name,
      body: [h('p', { class: 'sheet-note' }, size(file.size) + ' · رُفع ' + date(file.created_at) + ' بواسطة ' + person(file.created_by))],
      actions: [
        kind === 'pdf' ? { label: 'عرض', href: viewUrl(file), target: '_blank' } : kind ? { label: 'عرض', value: 'view' } : null,
        { label: 'تنزيل', cls: kind ? 'light' : '', href: API + 'files/' + file.id, download: true },
        { label: 'إعادة تسمية', cls: 'light', value: 'rename' },
        { label: 'نقل إلى مجلد آخر', cls: 'light', value: 'move' },
        { label: 'حذف', cls: 'danger', value: 'delete' },
        { label: 'إغلاق', cls: 'light', value: '' },
      ],
    }).then(function (v) {
      if (v === 'rename') {
        ask('إعادة تسمية', 'الاسم الجديد', file.name, 'حفظ', false, true).then(function (name) {
          if (!name || name === file.name) return;
          api('PATCH', 'files/' + file.id, { name: name }).then(function () { toast('تم تغيير الاسم'); refresh(); }, function (e) { toast(errText(e), true); });
        });
      } else if (v === 'view') preview(file);
      else if (v === 'move') moveFile(file, folderId);
      else if (v === 'delete') {
        if (!confirm('حذف «' + file.name + '»؟ سيُنقل إلى سلة المحذوفات، ويستطيع المدير استعادته.')) return;
        api('DELETE', 'files/' + file.id).then(function () { toast('نُقل الملف إلى سلة المحذوفات'); refresh(); }, function (e) { toast(errText(e), true); });
      }
    });
  }

  function moveFile(file, folderId) {
    api('GET', 'folders-tree').then(function (d) {
      var select = h('select', { name: 'to' }, d.folders.map(function (f) {
        return h('option', { value: String(f.id), disabled: f.id === folderId ? true : null }, f.path.join(' / ') + (f.id === folderId ? ' (الحالي)' : ''));
      }));
      var firstOther = d.folders.filter(function (f) { return f.id !== folderId; })[0];
      if (firstOther) select.value = String(firstOther.id);
      return sheet({ title: 'نقل «' + file.name + '»', body: [h('label', null, 'إلى المجلد', select)],
        actions: [{ label: 'نقل', value: 'ok', submit: true }, { label: 'إلغاء', cls: 'light', value: 'cancel' }] }).then(function (v) {
        if (v !== 'ok' || !select.value || +select.value === folderId) return;
        return api('PATCH', 'files/' + file.id, { folder_id: +select.value }).then(function () { toast('نُقل الملف'); refresh(); });
      });
    }).catch(function (e) { toast(errText(e), true); });
  }

  // ---------------------------------------------------------------- checklist
  function drawChecklist(project, items) {
    var input = h('input', { type: 'text', name: 'text', maxlength: '500', placeholder: 'أضف مهمة أو تعليمات…', 'aria-label': 'نص المهمة', autocomplete: 'off', enterkeyhint: 'send' });
    var form = h('form', { class: 'add-item', onsubmit: function (e) {
      e.preventDefault();
      var t = input.value.trim();
      if (!t) return input.focus();
      var btn = form.querySelector('button');
      btn.disabled = true;
      api('POST', 'projects/' + project.id + '/checklist', { text: t }).then(function () {
        input.value = '';
        view.focusAdd = true; // keep the keyboard open to add the next one
        refresh();
      }, function (e2) { toast(errText(e2), true); }).then(function () { btn.disabled = false; });
    } }, input, h('button', { class: 'btn', type: 'submit' }, 'إضافة'));
    var open = items.filter(function (i) { return !i.done; });
    var done = items.filter(function (i) { return i.done; });
    function row(it) {
      var cb = h('input', { type: 'checkbox', checked: !!it.done, onchange: function () {
        cb.disabled = true;
        api('PATCH', 'checklist/' + it.id, { done: cb.checked }).then(refresh, function (e) { cb.checked = !cb.checked; cb.disabled = false; toast(errText(e), true); });
      } });
      return h('li', { class: it.done ? 'done' : null },
        h('label', { class: 'check' }, cb, h('span', null, it.text)),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'تعديل المهمة', onclick: function () { editItem(it); } }, icon('edit')));
    }
    if (view.focusAdd) { view.focusAdd = false; setTimeout(function () { input.focus(); }, 0); }
    return h('div', null, form,
      open.length ? h('ul', { class: 'list' }, open.map(row)) : h('p', { class: 'empty' }, items.length ? 'كل المهام مكتملة.' : 'لا توجد مهام بعد. أضف أول مهمة.'),
      done.length ? h('details', { class: 'done-list', open: view.doneOpen ? true : null, ontoggle: function (e) { view.doneOpen = e.target.open; } },
        h('summary', null, 'المكتملة (' + done.length + ')'), h('ul', { class: 'list' }, done.map(row))) : null);
  }

  function editItem(it) {
    var field = h('textarea', { name: 'v', maxlength: '500' });
    field.value = it.text;
    sheet({ title: 'تعديل المهمة', body: [h('label', null, 'النص', field), h('p', { class: 'sheet-note' }, 'آخر تعديل ' + date(it.updated_at) + ' بواسطة ' + person(it.updated_by))],
      actions: [{ label: 'حفظ', value: 'ok', submit: true }, { label: 'حذف المهمة', cls: 'danger', value: 'delete' }, { label: 'إلغاء', cls: 'light', value: '' }] }).then(function (v) {
      if (v === 'ok') {
        var t = field.value.trim();
        if (!t || t === it.text) return;
        api('PATCH', 'checklist/' + it.id, { text: t }).then(refresh, function (e) { toast(errText(e), true); });
      } else if (v === 'delete') {
        if (!confirm('حذف هذه المهمة؟')) return;
        api('DELETE', 'checklist/' + it.id).then(function () { toast('حُذفت المهمة'); refresh(); }, function (e) { toast(errText(e), true); });
      }
    });
  }

  // ---------------------------------------------------------------- preview (no copies, no outside viewers)
  // PDFs open in the browser's own viewer in a new tab; images and videos open in a full-screen viewer here.
  // Both read the same private address with ?view=1 (the Worker sends it "inline"); nothing loads until asked.
  function previewKind(name) {
    if (/\.pdf$/i.test(name)) return 'pdf';
    if (/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(name)) return 'image';
    if (/\.(mp4|m4v|mov|webm)$/i.test(name)) return 'video';
    return null;
  }
  function viewUrl(file) { return API + 'files/' + file.id + '?view=1'; }

  var viewer = null;
  function preview(file) {
    var kind = previewKind(file.name);
    if (kind === 'pdf') { window.open(viewUrl(file), '_blank', 'noopener'); return; }
    if (!viewer) {
      viewer = h('dialog', { class: 'viewer', 'aria-label': 'معاينة الملف' });
      viewer.addEventListener('close', function () { clear(viewer); }); // stops a playing video and frees memory
      viewer.addEventListener('click', function (e) { if (e.target === viewer) viewer.close(); });
      document.body.appendChild(viewer);
    }
    var note = h('p', { class: 'viewer-note', hidden: true }, 'لا يستطيع هذا المتصفح عرض الملف. نزّله لفتحه.');
    function failed() { media.hidden = true; note.hidden = false; }
    var media = kind === 'image'
      ? h('img', { src: viewUrl(file), alt: file.name, decoding: 'async', onerror: failed })
      : h('video', { src: viewUrl(file), controls: true, playsinline: true, preload: 'metadata', onerror: failed });
    clear(viewer);
    add(viewer, [
      h('div', { class: 'viewer-bar' },
        h('bdi', { class: 'viewer-name' }, file.name),
        h('a', { class: 'btn light', href: API + 'files/' + file.id, download: file.name }, 'تنزيل'),
        h('button', { class: 'btn', type: 'button', onclick: function () { viewer.close(); } }, 'إغلاق')),
      h('div', { class: 'viewer-body' }, media, note),
    ]);
    viewer.showModal();
  }

  // ---------------------------------------------------------------- chat (one per project)
  // Updates by polling for changes only (?after=<cursor>): every 3 s while people are active,
  // slower when quiet, and not at all while the chat is closed or the phone/tab is in the background.
  var chat = null;
  var CHAT_POLL = { active: 3000, quiet: 8000, idle: 20000 };

  function stopChat() {
    if (!chat) return;
    clearTimeout(chat.timer);
    chat.stopped = true;
    chat = null;
  }
  function newCid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }
  var TIME = { hour: 'numeric', minute: '2-digit' };
  function clock(iso) { try { return new Date(iso).toLocaleTimeString('ar-IQ', TIME); } catch (e) { return ''; } }
  function dayKey(iso) { var d = new Date(iso); return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); }
  function dayLabel(iso) {
    var d = new Date(iso), t = new Date(), y = new Date(Date.now() - 864e5);
    if (dayKey(iso) === dayKey(t.toISOString())) return 'اليوم';
    if (dayKey(iso) === dayKey(y.toISOString())) return 'أمس';
    return d.toLocaleDateString('ar-IQ', { weekday: 'long', day: 'numeric', month: 'long' });
  }
  function nearBottom() { return window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160; }
  function toBottom() { window.scrollTo(0, document.documentElement.scrollHeight); }

  function drawChat(project) {
    var days = ME.chat_retention_days || 7;
    var c = chat = { pid: project.id, cursor: null, msgs: {}, pending: [], last: Date.now(), fails: 0, more: false, timer: 0 };
    var draftKey = 'ab-ws-draft-' + project.id;
    c.list = h('div', { class: 'msgs', role: 'log', 'aria-label': 'رسائل المشروع' }, h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    c.older = h('button', { class: 'link older', type: 'button', hidden: true, onclick: loadOlder }, 'عرض الرسائل الأقدم');
    c.status = h('p', { class: 'chat-status', role: 'status', hidden: true });
    c.pill = h('button', { class: 'new-pill', type: 'button', hidden: true, onclick: function () { c.pill.hidden = true; toBottom(); } }, 'رسائل جديدة ↓');
    var ta = c.input = h('textarea', { rows: '1', maxlength: '2000', placeholder: 'اكتب رسالة…', 'aria-label': 'نص الرسالة', dir: 'auto' });
    try { ta.value = localStorage.getItem(draftKey) || ''; } catch (e) { /* private mode */ }
    function grow() { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight + 2, 150) + 'px'; }
    ta.addEventListener('input', function () {
      grow();
      c.last = Date.now();
      try { if (ta.value) localStorage.setItem(draftKey, ta.value); else localStorage.removeItem(draftKey); } catch (e) { /* full */ }
    });
    var desktop = window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches;
    ta.addEventListener('keydown', function (e) {
      // on a computer Enter sends (Shift+Enter = new line); on phones Enter is a new line and the button sends
      if (desktop && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit ? form.requestSubmit() : submit(e); }
    });
    ta.addEventListener('focus', function () { setTimeout(function () { if (nearBottom()) toBottom(); }, 300); });
    function submit(e) {
      if (e) e.preventDefault();
      var text = ta.value.trim();
      if (!text) { ta.focus(); return; }
      ta.value = '';
      grow();
      try { localStorage.removeItem(draftKey); } catch (e2) { /* ignore */ }
      var p = { cid: newCid(), text: text, author: ME.email, created_at: new Date().toISOString(), pending: true };
      c.pending.push(p);
      c.last = Date.now();
      renderMsgs(true);
      sendPending(p);
      ta.focus();
    }
    var form = h('form', { class: 'composer', onsubmit: submit }, c.pill, ta,
      h('button', { class: 'btn send', type: 'submit', 'aria-label': 'إرسال' }, icon('send')));
    setTimeout(grow, 0);

    var note = h('p', { class: 'chat-note' }, 'تُحذف الرسائل العادية تلقائيًا بعد ' + days + ' أيام. اضغط النجمة ☆ على رسالة مهمة لحفظها بشكل دائم.');
    var savedBtn = h('button', { class: 'btn light saved-btn', type: 'button', onclick: function () { showSaved(c); } }, icon('star-on', 'star-ic'), 'الرسائل المحفوظة');

    api('GET', 'projects/' + project.id + '/chat').then(function (d) {
      if (c.stopped) return;
      d.items.forEach(function (m) { c.msgs[m.id] = m; });
      c.cursor = d.cursor || 0;
      c.more = d.more;
      renderMsgs(true);
      toBottom();
      schedule(c);
    }, function (e) {
      if (c.stopped) return;
      clear(c.list);
      add(c.list, h('p', { class: 'banner' }, errText(e)));
    });

    return h('div', { class: 'chat' }, h('div', { class: 'chat-head' }, note, savedBtn), c.older, c.list, c.status, form);

    function loadOlder() {
      var ids = Object.keys(c.msgs).map(Number);
      if (!ids.length) return;
      c.older.disabled = true;
      var h0 = document.documentElement.scrollHeight, y0 = window.scrollY;
      api('GET', 'projects/' + project.id + '/chat?before=' + Math.min.apply(null, ids)).then(function (d) {
        d.items.forEach(function (m) { c.msgs[m.id] = m; });
        c.more = d.more;
        renderMsgs(false);
        window.scrollTo(0, y0 + document.documentElement.scrollHeight - h0); // stay on the same message
      }, function (e) { toast(errText(e), true); }).then(function () { c.older.disabled = false; });
    }
  }

  function sendPending(p) {
    var c = chat;
    p.failed = false;
    p.sending = true;
    api('POST', 'projects/' + c.pid + '/chat', { text: p.text, cid: p.cid }).then(function (d) {
      c.pending.splice(c.pending.indexOf(p), 1);
      c.msgs[d.item.id] = d.item;
      if (chat === c) renderMsgs(true);
    }, function (e) {
      p.sending = false;
      p.failed = true;
      p.error = e.code === 'session' ? ERR.session : 'لم تُرسل. اضغط لإعادة المحاولة.';
      if (chat === c) renderMsgs(false);
    });
  }
  window.addEventListener('online', function () {
    if (!chat) return;
    chat.pending.filter(function (p) { return p.failed; }).forEach(sendPending);
    poll(chat);
  });

  function schedule(c) {
    clearTimeout(c.timer);
    if (c.stopped || document.hidden) return; // paused in the background; resumes on visibilitychange
    var idle = Date.now() - c.last;
    var ms = c.fails ? Math.min(30000, CHAT_POLL.active * Math.pow(2, c.fails)) : idle < 60000 ? CHAT_POLL.active : idle < 300000 ? CHAT_POLL.quiet : CHAT_POLL.idle;
    c.timer = setTimeout(function () { poll(c); }, ms);
  }
  function poll(c) {
    if (!c || c.stopped || c.busy || c.cursor === null) return;
    c.busy = true;
    var wasBottom = nearBottom();
    api('GET', 'projects/' + c.pid + '/chat?after=' + c.cursor).then(function (d) {
      c.fails = 0;
      c.status.hidden = true;
      c.cursor = Math.max(c.cursor, d.cursor);
      if (d.items.length) {
        var fresh = d.items.some(function (m) { return !c.msgs[m.id] && m.author !== ME.email; });
        d.items.forEach(function (m) { c.msgs[m.id] = m; });
        if (fresh) c.last = Date.now();
        renderMsgs(wasBottom);
        if (fresh && !wasBottom) c.pill.hidden = false;
      } else dropExpired(c);
    }, function (e) {
      c.fails++;
      c.status.textContent = e.code === 'session' ? ERR.session : 'لا يوجد اتصال. ستظهر الرسائل الجديدة عند عودته.';
      c.status.hidden = false;
    }).then(function () { c.busy = false; schedule(c); });
  }
  document.addEventListener('visibilitychange', function () {
    if (!chat) return;
    if (document.hidden) clearTimeout(chat.timer);
    else { chat.last = Date.now(); poll(chat); }
  });

  function dropExpired(c) {
    var now = new Date().toISOString(), gone = false;
    Object.keys(c.msgs).forEach(function (id) { var m = c.msgs[id]; if (m.expires_at && m.expires_at <= now) { delete c.msgs[id]; gone = true; } });
    if (gone) renderMsgs(false);
  }

  function renderMsgs(stick) {
    var c = chat;
    if (!c) return;
    var bottom = stick || nearBottom();
    var list = Object.keys(c.msgs).map(function (id) { return c.msgs[id]; }).sort(function (a, b) { return a.id - b.id; }).concat(c.pending);
    clear(c.list);
    c.older.hidden = !c.more;
    if (!list.length) add(c.list, h('p', { class: 'empty' }, 'لا توجد رسائل بعد. اكتب أول رسالة لفريق المشروع.'));
    var lastDay = '';
    list.forEach(function (m) {
      var k = dayKey(m.created_at);
      if (k !== lastDay) { add(c.list, h('p', { class: 'day' }, dayLabel(m.created_at))); lastDay = k; }
      add(c.list, bubble(m));
    });
    if (bottom) { c.pill.hidden = true; toBottom(); }
  }

  function bubble(m) {
    var mine = m.author === ME.email;
    var imp = !m.pending && m.expires_at == null;
    var meta = m.pending ? (m.failed ? m.error : 'جارٍ الإرسال…') : clock(m.created_at);
    var star = m.pending ? null : h('button', { class: 'star' + (imp ? ' on' : ''), type: 'button', 'aria-pressed': imp ? 'true' : 'false',
      'aria-label': imp ? 'إلغاء حفظ الرسالة' : 'حفظ الرسالة كمهمة', onclick: function () { toggleStar(m); } }, icon(imp ? 'star-on' : 'star'));
    var b = h('div', { class: 'bubble' },
      mine ? null : h('span', { class: 'from' }, person(m.author)),
      h('p', { class: 'text', dir: 'auto' }, m.text),
      h('span', { class: 'when' }, imp ? h('b', { class: 'saved-tag' }, '★ محفوظة') : null, meta));
    if (m.pending && m.failed) {
      b = h('button', { class: 'bubble retry', type: 'button', onclick: function () { sendPending(m); renderMsgs(false); } },
        h('p', { class: 'text', dir: 'auto' }, m.text), h('span', { class: 'when err' }, meta));
    }
    return h('div', { class: 'msg' + (mine ? ' mine' : '') + (imp ? ' important' : '') + (m.pending ? ' pending' : '') }, b, star);
  }

  function toggleStar(m) {
    var imp = m.expires_at == null;
    var days = ME.chat_retention_days || 7;
    if (imp && !confirm('إلغاء حفظ هذه الرسالة؟ ستعود رسالة عادية وتُحذف تلقائيًا بعد ' + days + ' أيام.')) return;
    var c = chat;
    return api('PATCH', 'chat/' + m.id, { important: !imp }).then(function (d) {
      if (c && c.msgs[d.item.id]) { c.msgs[d.item.id] = d.item; if (chat === c) renderMsgs(false); }
      toast(imp ? 'أُلغي حفظ الرسالة' : 'حُفظت الرسالة');
      return d.item;
    }, function (e) { toast(errText(e), true); });
  }

  function showSaved(c) {
    var body = h('div', { class: 'saved-list' }, h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    sheet({ title: 'الرسائل المحفوظة', body: [body], actions: [{ label: 'إغلاق', cls: 'light', value: '' }] });
    api('GET', 'projects/' + c.pid + '/chat?important=1').then(function (d) {
      clear(body);
      if (!d.items.length) { add(body, h('p', { class: 'sheet-note' }, 'لا توجد رسائل محفوظة في هذا المشروع. اضغط ☆ بجانب أي رسالة لحفظها.')); return; }
      add(body, h('ul', { class: 'plain' }, d.items.map(function (m) {
        var li = h('li', null,
          h('p', { class: 'saved-meta' }, person(m.author) + ' · ' + dayLabel(m.created_at) + ' ' + clock(m.created_at)),
          h('p', { class: 'text', dir: 'auto' }, m.text),
          h('button', { class: 'link', type: 'button', onclick: function () {
            toggleStar(m).then(function (item) { if (item) li.remove(); });
          } }, 'إلغاء الحفظ'));
        return li;
      })));
    }, function (e) { clear(body); add(body, h('p', { class: 'err-msg' }, errText(e))); });
  }

  // ---------------------------------------------------------------- search
  function showSearch(q) {
    render([searchBox(q), h('p', { class: 'loading' }, 'جارٍ البحث…')]);
    api('GET', 'search?q=' + encodeURIComponent(q)).then(function (d) {
      var rows = [];
      d.folders.forEach(function (f) {
        rows.push(h('li', null, h('a', { class: 'main', href: '#/f/' + f.id }, icon('folder', f.parent_id ? 'folder-ic' : 'proj-ic'),
          h('span', { class: 'txt' }, h('span', { class: 'name' }, f.name), h('span', { class: 'meta' }, f.path.length ? f.path.join(' / ') : 'مشروع')), icon('chev'))));
      });
      d.files.forEach(function (f) {
        rows.push(h('li', null,
          h('a', fileLink(f), icon(fileIcon(f.name), 'file-ic'),
            h('span', { class: 'txt' }, h('bdi', { class: 'name' }, f.name), h('span', { class: 'meta' }, f.path.join(' / ') + ' · ' + size(f.size)))),
          h('a', { class: 'icon-btn', href: '#/f/' + f.folder_id, 'aria-label': 'فتح المجلد' }, icon('folder', 'folder-ic'))));
      });
      render([searchBox(q),
        h('p', { class: 'section-title' }, h('span', null, 'نتائج البحث'), h('span', null, String(rows.length))),
        rows.length ? h('ul', { class: 'list' }, rows) : h('p', { class: 'empty' }, 'لا توجد نتائج.'),
        h('p', null, h('a', { href: '#/' }, 'العودة إلى المشاريع'))]);
    }, failView);
  }

  // ---------------------------------------------------------------- trash (administrator)
  function showTrash() {
    if (!ME.admin) return go('#/');
    render(h('p', { class: 'loading' }, 'جارٍ التحميل…'));
    api('GET', 'trash').then(function (d) {
      var rows = d.files.map(function (f) {
        return h('li', null,
          h('a', { class: 'main', href: API + 'files/' + f.id, download: f.name }, icon(fileIcon(f.name), 'file-ic'),
            h('span', { class: 'txt' }, h('bdi', { class: 'name' }, f.name),
              h('span', { class: 'meta' }, f.path.join(' / ') + ' · ' + size(f.size) + ' · حذفه ' + person(f.deleted_by) + ' ' + date(f.deleted_at)))),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'خيارات', onclick: function () {
            sheet({ title: f.name, body: [h('p', { class: 'sheet-note' }, 'الحذف النهائي لا يمكن التراجع عنه.')],
              actions: [{ label: 'استعادة', value: 'restore' }, { label: 'حذف نهائي', cls: 'danger', value: 'purge' }, { label: 'إغلاق', cls: 'light', value: '' }] }).then(function (v) {
              if (v === 'restore') api('POST', 'files/' + f.id + '/restore').then(function () { toast('استُعيد الملف'); showTrash(); }, function (e) { toast(errText(e), true); });
              else if (v === 'purge') {
                if (!confirm('حذف «' + f.name + '» نهائيًا؟ لا يمكن التراجع.')) return;
                api('POST', 'files/' + f.id + '/purge').then(function () { toast('حُذف نهائيًا'); showTrash(); }, function (e) { toast(errText(e), true); });
              }
            });
          } }, icon('more')));
      });
      render([h('div', { class: 'head' }, h('a', { class: 'icon-btn back', href: '#/', 'aria-label': 'رجوع' }, icon('back')), h('h1', null, 'سلة المحذوفات')),
        h('p', { class: 'sheet-note' }, 'الملفات التي حذفها الموظفون. يمكنك استعادتها أو حذفها نهائيًا.'),
        rows.length ? h('ul', { class: 'list' }, rows) : h('p', { class: 'empty' }, 'السلة فارغة.')]);
    }, failView);
  }

  // ---------------------------------------------------------------- uploads
  var queue = [];
  var running = false;
  var upList = document.getElementById('upList');
  var upPanel = document.getElementById('uploads');
  var pickTarget = null;

  function pick(id, folderId) { pickTarget = folderId; var el = document.getElementById(id); el.value = ''; el.click(); }
  ['pickFiles', 'pickCamera'].forEach(function (id) {
    document.getElementById(id).addEventListener('change', function (e) {
      var files = Array.prototype.slice.call(e.target.files || []);
      if (files.length && pickTarget) enqueue(files, pickTarget);
    });
  });

  function niceName(file) {
    // phones often call every camera photo "image.jpg": give it the date and time instead
    if (/^image\.(jpe?g|png|heic)$/i.test(file.name)) {
      var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; };
      return 'IMG_' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '.' + file.name.split('.').pop().toLowerCase();
    }
    return file.name;
  }

  function enqueue(files, folderId) {
    files.forEach(function (file) {
      var it = { file: file, name: niceName(file), folderId: folderId, loaded: 0, state: 'wait' };
      it.bar = h('i');
      it.st = h('span', { class: 'up-st' }, 'في الانتظار');
      it.btn = h('button', { class: 'link', type: 'button', onclick: function () { cancelOrRetry(it); } }, 'إلغاء');
      it.li = h('li', null, h('div', { class: 'up-row' }, h('bdi', { class: 'up-name' }, it.name), it.st, it.btn), h('div', { class: 'bar' }, it.bar));
      if (file.size > ME.limits.maxFileBytes) { it.state = 'error'; setState(it, 'error', ERR.too_large); }
      else if (!file.size) { it.state = 'error'; setState(it, 'error', ERR.empty); }
      queue.push(it);
      upList.appendChild(it.li);
    });
    upPanel.hidden = false;
    updateTitle();
    run();
  }

  function setState(it, state, msg) {
    it.state = state;
    it.li.className = state === 'done' ? 'ok' : '';
    it.st.className = 'up-st' + (state === 'error' ? ' err' : state === 'done' ? ' ok' : '');
    it.st.textContent = msg;
    it.btn.textContent = state === 'error' ? 'إعادة المحاولة' : state === 'done' ? '' : 'إلغاء';
    it.btn.hidden = state === 'done' || (state === 'error' && it.file.size > ME.limits.maxFileBytes) || (state === 'error' && !it.file.size);
    updateTitle();
  }
  function progress(it, loaded) {
    it.loaded = loaded;
    var pct = Math.min(100, Math.round((loaded / it.file.size) * 100));
    it.bar.style.width = pct + '%';
    it.st.textContent = pct + '٪';
  }
  function updateTitle() {
    var left = queue.filter(function (i) { return i.state === 'wait' || i.state === 'up'; }).length;
    var errs = queue.filter(function (i) { return i.state === 'error'; }).length;
    var done = queue.filter(function (i) { return i.state === 'done'; }).length;
    document.getElementById('upTitle').textContent = left ? 'جارٍ رفع ' + left + ' ملف…' : errs ? 'لم يُرفع ' + errs + ' ملف' : 'اكتمل رفع ' + done + ' ملف';
    // all sent without errors: tidy the panel away after a moment
    clearTimeout(hideTimer);
    if (!left && !errs && done) hideTimer = setTimeout(function () { document.getElementById('upClose').click(); }, 4000);
  }
  var hideTimer;
  function cancelOrRetry(it) {
    if (it.state === 'error') { it.loaded = 0; it.bar.style.width = '0'; setState(it, 'wait', 'في الانتظار'); run(); return; }
    if (it.state === 'wait') { it.state = 'cancel'; it.li.remove(); queue.splice(queue.indexOf(it), 1); updateTitle(); return; }
    if (it.state === 'up') { it.cancelled = true; if (it.xhr) it.xhr.abort(); }
  }
  document.getElementById('upClose').addEventListener('click', function () {
    queue = queue.filter(function (i) { if (i.state === 'done') { i.li.remove(); return false; } return true; });
    if (!queue.length) upPanel.hidden = true;
    else toast('ما زال هناك ملفات قيد الرفع أو بحاجة إلى إعادة محاولة.');
  });
  window.addEventListener('beforeunload', function (e) {
    if (queue.some(function (i) { return i.state === 'up' || i.state === 'wait'; })) { e.preventDefault(); e.returnValue = ''; }
  });

  function run() {
    if (running) return;
    var it = queue.filter(function (i) { return i.state === 'wait'; })[0];
    if (!it) return;
    running = true;
    it.cancelled = false;
    setState(it, 'up', '٠٪');
    var p = it.file.size <= ME.limits.singleMax ? putSmall(it) : putLarge(it);
    p.then(function () {
      setState(it, 'done', 'تم');
      it.bar.style.width = '100%';
      if (view.folderId === it.folderId) refreshSoon();
    }, function (e) {
      if (it.cancelled) { it.li.remove(); queue.splice(queue.indexOf(it), 1); updateTitle(); return; }
      setState(it, 'error', errText(e));
    }).then(function () { running = false; run(); });
  }
  var refreshTimer;
  function refreshSoon() { clearTimeout(refreshTimer); refreshTimer = setTimeout(refresh, 400); }

  function xhrPut(it, url, blob, base) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      it.xhr = x;
      x.open('PUT', url);
      x.setRequestHeader('X-AB-WS', '1');
      x.setRequestHeader('Content-Type', 'application/octet-stream');
      x.upload.onprogress = function (e) { progress(it, base + e.loaded); };
      x.onload = function () {
        var d = {};
        try { d = JSON.parse(x.responseText); } catch (e) { /* not json */ }
        if (x.status >= 200 && x.status < 300 && d.ok) resolve(d);
        else reject(fail(x.status === 401 || x.status === 0 ? 'session' : d.error || 'server', x.status));
      };
      x.onerror = function () { reject(fail('network')); };
      x.onabort = function () { reject(fail('abort')); };
      x.send(blob);
    });
  }
  function withRetry(fn, tries) {
    return fn().catch(function (e) {
      if (tries <= 1 || e.code === 'abort' || e.code === 'session' || (e.status >= 400 && e.status < 500)) throw e;
      return new Promise(function (r) { setTimeout(r, 1500); }).then(function () { return withRetry(fn, tries - 1); });
    });
  }

  function putSmall(it) {
    return withRetry(function () {
      return xhrPut(it, API + 'folders/' + it.folderId + '/files?name=' + encodeURIComponent(it.name), it.file, 0);
    }, 3);
  }

  function putLarge(it) {
    var size2 = it.file.size;
    return api('POST', 'uploads', { folder_id: it.folderId, name: it.name, size: size2 }).then(function (u) {
      var parts = [];
      var n = 0;
      function next() {
        n++;
        if (n > u.parts) return Promise.resolve();
        var start = (n - 1) * u.partBytes;
        var blob = it.file.slice(start, Math.min(size2, start + u.partBytes));
        var num = n;
        return withRetry(function () { return xhrPut(it, API + 'uploads/' + encodeURIComponent(u.uploadId) + '/' + num, blob, start); }, 4)
          .then(function (d) { parts.push({ partNumber: d.partNumber, etag: d.etag }); return next(); });
      }
      return next().then(function () {
        it.st.textContent = 'جارٍ الإنهاء…';
        return withRetry(function () { return api('POST', 'uploads/' + encodeURIComponent(u.uploadId) + '/complete', { parts: parts }); }, 3);
      }).catch(function (e) {
        api('DELETE', 'uploads/' + encodeURIComponent(u.uploadId)).catch(function () {});
        throw e;
      });
    });
  }

  // desktop: drag and drop files onto the folder
  var dragDepth = 0;
  document.addEventListener('dragenter', function (e) { if (view.folderId && view.tab === 'files' && hasFiles(e)) { dragDepth++; app.classList.add('dragging'); } });
  document.addEventListener('dragleave', function () { if (dragDepth && --dragDepth === 0) app.classList.remove('dragging'); });
  document.addEventListener('dragover', function (e) { if (view.folderId && view.tab === 'files' && hasFiles(e)) e.preventDefault(); });
  document.addEventListener('drop', function (e) {
    dragDepth = 0; app.classList.remove('dragging');
    if (!(view.folderId && view.tab === 'files' && hasFiles(e))) return;
    e.preventDefault();
    var files = Array.prototype.slice.call(e.dataTransfer.files || []).filter(function (f) { return f.size || f.type; });
    if (files.length) enqueue(files, view.folderId);
  });
  function hasFiles(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0; }

  // close the top menu when tapping elsewhere
  document.addEventListener('click', function (e) {
    var m = document.querySelector('details.menu');
    if (m && m.open && !m.contains(e.target)) m.open = false;
  });

  // ---------------------------------------------------------------- start
  api('GET', 'me').then(function (d) {
    ME = d;
    document.getElementById('who').textContent = person(d.email);
    document.getElementById('whoFull').textContent = d.email;
    document.getElementById('trashLink').hidden = !d.admin;
    document.getElementById('exportLink').hidden = !d.admin;
    window.addEventListener('hashchange', route);
    route();
  }, failView);
})();
