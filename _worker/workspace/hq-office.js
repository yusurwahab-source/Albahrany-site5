/* The company brain's office in 3D: a room for each department, a desk for each digital employee, and at every desk a
   plate with the employee's job, readable without opening anything.
   Loaded by hq-brain.js only when the person opens the 3D view. Plain WebGL, no library.
   It shows the same states as the team list and nothing else: a green plate works now, a white one is available, an
   empty chair with a red lamp is switched off. Each room turns on its own place, so the names never leave the screen;
   the rooms swing into place once when the view opens, then nothing moves unless the person moves it.
   ABOffice(opts) -> { el, update(rooms), back(), destroy() }, or null when the browser has no WebGL.
   opts: h, onRoom(key or null), onPerson(role), onLost(), onSlow()
   onSlow is called when, while the person turns the view, a turn takes more than SLOW ms to show.
   rooms: [{ key, label, count, roles: [{ name, title, department, working, enabled }] }] */
window.ABOffice = function (opts) {
  'use strict';
  var h = opts.h;
  var ROOM_W = 11, DESK_W = 2.65, WALL = 2.7, SLOW = 120, TURNS = 10, TURN = 0.42, SIGN = 40, INTRO = 700, SPARE = 300;
  var canvas = h('canvas', { 'aria-hidden': 'true' });
  var labels = h('div', { class: 'hq-labels' });
  var el = h('div', { class: 'hq-office' }, canvas, labels);
  var gl = canvas.getContext('webgl', { antialias: true, alpha: true });
  if (!gl) return null;

  var rooms = [], shown = [], shape = '', cols = 2, width = 0;
  var focus = null;                                    // key of the room that fills the view, or null for the whole office
  var home = 0.2, pitch = 0.72, turn = 0, rowDeep = 6.5, frame = 0, dead = false, asked = 0, waits = [], started = 0, top = 0, tall = 0;
  var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------------------------------------------------------------- drawing
  var program = link(
    'attribute vec3 p; attribute vec3 n; attribute vec3 c; uniform vec3 right; uniform vec3 up; uniform vec3 toward; uniform vec2 shift; uniform vec2 zoom; varying vec3 v;' +
    'void main() { gl_Position = vec4(dot(p, right) * zoom.x + shift.x, dot(p, up) * zoom.y + shift.y, -dot(p, toward) / 200.0, 1.0);' +
    ' v = c * (0.74 + 0.26 * max(dot(n, normalize(vec3(0.35, 0.85, 0.55))), 0.0) + 0.05 * n.y); }',
    'precision mediump float; varying vec3 v; void main() { gl_FragColor = vec4(v, 1.0); }');
  function link(vs, fs) {
    var p = gl.createProgram();
    [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].forEach(function (s) {
      var x = gl.createShader(s[0]);
      gl.shaderSource(x, s[1]); gl.compileShader(x); gl.attachShader(p, x);
    });
    gl.linkProgram(p);
    return p;
  }
  var at = {};
  ['p', 'n', 'c'].forEach(function (k) { at[k] = gl.getAttribLocation(program, k); });
  ['right', 'up', 'toward', 'shift', 'zoom'].forEach(function (k) { at[k] = gl.getUniformLocation(program, k); });
  function hex(text) {
    var m = /^#(..)(..)(..)$/.exec(text.trim());
    return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : [0.6, 0.65, 0.7];
  }
  function mix(a, b, t) { return a.map(function (x, i) { return x + (b[i] - x) * t; }); }

  function quad(out, a, b, c, d, n, col) { [a, b, c, a, c, d].forEach(function (p) { out.push(p[0], p[1], p[2], n[0], n[1], n[2], col[0], col[1], col[2]); }); }
  /** A box standing on y, centred on x and z. */
  function box(out, x, y, z, w, t, d, col) {
    var a = x - w / 2, b = x + w / 2, e = y + t, f = z - d / 2, g = z + d / 2;
    quad(out, [a, e, f], [a, e, g], [b, e, g], [b, e, f], [0, 1, 0], col);
    quad(out, [a, y, g], [b, y, g], [b, e, g], [a, e, g], [0, 0, 1], col);
    quad(out, [b, y, f], [a, y, f], [a, e, f], [b, e, f], [0, 0, -1], col);
    quad(out, [b, y, g], [b, y, f], [b, e, f], [b, e, g], [1, 0, 0], col);
    quad(out, [a, y, f], [a, y, g], [a, e, g], [a, e, f], [-1, 0, 0], col);
  }
  /** A round body from a list of [height, radius], smooth all round; from and to limit it to a part of the circle. */
  function turned(out, x, z, profile, col, from, to) {
    var N = 12, start = from || 0, sweep = (to === undefined ? 2 * Math.PI : to) - start;
    // the slope at a ring is the average of the pieces above and below it, so no bands show
    var steep = profile.map(function (p, k) {
      var a = profile[Math.max(0, k - 1)], b = profile[Math.min(profile.length - 1, k + 1)];
      var up = a[1] - b[1], l = Math.hypot(up, b[0] - a[0]) || 1;
      return [Math.abs(b[0] - a[0]) / l, up / l];
    });
    for (var k = 0; k + 1 < profile.length; k++) for (var i = 0; i < N; i++) {
      var y0 = profile[k][0], r0 = profile[k][1], y1 = profile[k + 1][0], r1 = profile[k + 1][1];
      [[i, 0], [i + 1, 0], [i + 1, 1], [i, 0], [i + 1, 1], [i, 1]].forEach(function (s) {
        var t = start + s[0] / N * sweep, r = s[1] ? r1 : r0, g = steep[k + s[1]];
        out.push(x + Math.cos(t) * r, s[1] ? y1 : y0, z + Math.sin(t) * r, Math.cos(t) * g[0], g[1], Math.sin(t) * g[0], col[0], col[1], col[2]);
      });
    }
  }
  /** A ball, or the part of it between two heights (-1 is its foot, 1 its top). */
  function ball(y, r, low, high) {
    var out = [], a = Math.asin(low === undefined ? -1 : low), b = Math.asin(high === undefined ? 1 : high);
    for (var i = 0; i <= 6; i++) { var t = a + (b - a) * i / 6; out.push([y + Math.sin(t) * r, Math.cos(t) * r]); }
    return out;
  }
  /** A straight arm from one point to another. */
  function limb(out, a, b, r, col) {
    var d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(d[0], d[1], d[2]);
    d = d.map(function (x) { return x / l; });
    var u = [d[2], 0, -d[0]], m = Math.hypot(u[0], u[2]) || 1;
    u = [u[0] / m, 0, u[2] / m];
    var w = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]], ring = [];
    for (var i = 0; i < 6; i++) { var t = i / 6 * 2 * Math.PI, c = Math.cos(t), s = Math.sin(t); ring.push([u[0] * c + w[0] * s, u[1] * c + w[1] * s, u[2] * c + w[2] * s]); }
    function p(o, n) { return [o[0] + n[0] * r, o[1] + n[1] * r, o[2] + n[2] * r]; }
    ring.forEach(function (n, k) { var q = ring[(k + 1) % 6]; quad(out, p(a, n), p(a, q), p(b, q), p(b, n), n, col); });
  }
  function buffer(data) {
    var b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    return { b: b, n: data.length / 9 };
  }

  /** One employee at the desk, looking like the face in the team list (ws-art.js). */
  function person(mesh, role, x, z, shirt, C) {
    var l = window.ABArt.look(role), skin = hex(l.skin), hair = hex(l.hair), Y = 1.92, R = 0.42;
    turned(mesh, x, z, [[0.45, 0.42], [0.9, 0.46], [1.25, 0.42], [1.45, 0.24], [1.5, 0.12]], shirt);
    limb(mesh, [x - 0.42, 1.28, z + 0.05], [x - 0.36, 0.98, z + 0.72], 0.11, shirt);
    limb(mesh, [x + 0.42, 1.28, z + 0.05], [x + 0.36, 0.98, z + 0.72], 0.11, shirt);
    turned(mesh, x - 0.36, z + 0.78, ball(0.99, 0.11), skin);
    turned(mesh, x + 0.36, z + 0.78, ball(0.99, 0.11), skin);
    turned(mesh, x, z, [[1.42, 0.14], [1.62, 0.14]], skin);
    turned(mesh, x, z, ball(Y, R), skin);
    [-0.15, 0.15].forEach(function (s) { box(mesh, x + s, Y - 0.02, z + R - 0.05, 0.07, 0.1, 0.05, C.dark); });
    if (l.beard) turned(mesh, x, z, ball(Y, R + 0.025, -0.95, -0.28), hair, 0.35, Math.PI - 0.35);
    if (l.style === 'scarf') {
      var cloth = mix(shirt, C.floor, 0.45);
      turned(mesh, x, z, ball(Y, R + 0.06, 0.45, 1), cloth);
      turned(mesh, x, z, [[1.38, 0.36], [1.6, 0.42], [Y, R + 0.07], [Y + 0.24, R]], cloth, Math.PI * 0.86, Math.PI * 2.14);
      turned(mesh, x, z, [[1.36, 0.36], [1.58, 0.36]], cloth);
      return;
    }
    turned(mesh, x, z, ball(Y, R + 0.05, l.hat ? 0.1 : 0.42, 1), hair);
    turned(mesh, x, z, l.style === 'long' ? [[1.4, 0.34], [1.6, 0.44], [Y, R + 0.05], [Y + 0.24, R]] : [[Y - 0.2, R + 0.01], [Y, R + 0.05], [Y + 0.24, R]], hair, Math.PI * 1.02, Math.PI * 1.98);
    if (l.hat) {
      var hat = hex(l.hat);
      turned(mesh, x, z, [[Y + 0.2, R + 0.17], [Y + 0.24, R + 0.17], [Y + 0.25, R + 0.06]], hat);
      turned(mesh, x, z, ball(Y + 0.16, R + 0.07, 0.15, 1), hat);
    }
    if (l.headset) {
      box(mesh, x - R - 0.03, Y - 0.1, z, 0.1, 0.24, 0.2, C.dark);
      box(mesh, x + R + 0.03, Y - 0.1, z, 0.1, 0.24, 0.2, C.dark);
    }
  }
  /** What hangs on the back wall says what the department does. */
  function board(mesh, key, z, tint, C) {
    function sheet(x, w, col) { box(mesh, x, 1.15, z, w, 1.15, 0.05, col || C.floor); }
    function mark(x, y, w, t, col) { box(mesh, x, y, z + 0.04, w, t, 0.04, col); }
    if (key === 'engineering') { sheet(0, 3, hex('#1F5F95')); [0, 1, 2].forEach(function (i) { mark(0, 1.4 + i * 0.3, 2.6, 0.035, C.floor); }); [-0.9, 0, 0.9].forEach(function (x) { mark(x, 1.3, 0.035, 0.85, C.floor); }); }
    else if (key === 'commercial') { sheet(0, 3); [0.3, 0.5, 0.42, 0.7, 0.85].forEach(function (t, i) { mark(i * 0.5 - 1, 1.28, 0.3, t, i === 4 ? C.on : tint); }); }
    else if (key === 'creative') { ['#E2762B', '#F2B632', '#2F8FB3', '#96405F'].forEach(function (c, i) { sheet(i * 0.95 - 1.42, 0.8, hex(c)); }); }
    else if (key === 'research') { [1.0, 1.55, 2.1].forEach(function (y) { box(mesh, 0, y, z + 0.08, 3.2, 0.06, 0.3, C.leg); for (var i = 0; i < 11; i++) box(mesh, i * 0.27 - 1.35, y + 0.06, z + 0.08, 0.17, 0.3 + (i * 7 % 4) * 0.035, 0.2, [tint, C.dark, hex('#C98A0B'), C.desk][i * 5 % 4]); }); }
    else if (key === 'governance') { sheet(0, 2.4); [0, 1, 2].forEach(function (i) { mark(-0.85, 1.35 + i * 0.3, 0.16, 0.16, C.on); mark(0.2, 1.4 + i * 0.3, 1.5, 0.06, C.leg); }); }
    else { sheet(0, 3.2, C.dark); mark(-0.8, 1.35, 1.1, 0.7, tint); mark(0.75, 1.75, 1.3, 0.08, C.on); mark(0.55, 1.5, 0.9, 0.08, C.leg); }
  }
  function plant(mesh, x, z, C) {
    turned(mesh, x, z, [[0, 0.26], [0.55, 0.36], [0.56, 0]], C.pot);
    [[0, 1.15, 0, 0.42], [-0.22, 0.88, 0.1, 0.3], [0.24, 0.92, 0.05, 0.3]].forEach(function (b) { turned(mesh, x + b[0], z + b[2], ball(b[1], b[3]), C.leaf); });
  }

  /** The rooms in view, each as its own mesh around its own centre; rebuilt only when what they show changes. */
  function build() {
    shown.forEach(function (r) { [r.solid].concat(r.walls).forEach(function (m) { gl.deleteBuffer(m.b); }); });
    var css = getComputedStyle(el);
    function colour(name) { return hex(css.getPropertyValue(name)); }
    var C = { floor: colour('--surface'), shade: colour('--line'), desk: hex('#E9D9C3'), leg: colour('--line-2'), dark: colour('--navy-700'), on: colour('--ok'), off: colour('--error'), pot: hex('#B9714A'), leaf: hex('#3F8A5C') };
    shown = rooms.filter(function (r) { return !focus || r.key === focus; }).map(function (r) {
      var tint = colour('--office-' + r.key), rows = Math.max(1, Math.ceil(r.roles.length / 4)), deep = (rows - 1) * rowDeep + 5.6;
      var mesh = [], sides = [[], [], [], []], people = [], back = -deep / 2;
      box(mesh, 0, -0.3, 0, ROOM_W, 0.3, deep, mix(C.floor, tint, 0.1));
      var pale = mix(C.floor, tint, 0.42);
      box(sides[0], 0, 0, back, ROOM_W, WALL, 0.12, pale);
      box(sides[2], -ROOM_W / 2, 0, 0, 0.12, WALL, deep, pale);
      box(sides[3], ROOM_W / 2, 0, 0, 0.12, WALL, deep, pale);
      board(sides[0], r.key, back + 0.1, tint, C);
      plant(mesh, ROOM_W / 2 - 0.7, back + 0.6, C);
      r.roles.forEach(function (role, k) {
        var row = Math.floor(k / 4), inRow = Math.min(4, r.roles.length - row * 4);
        // the first of each row sits on the right, as the names are read
        var x = ((inRow - 1) / 2 - k % 4) * DESK_W, z = back + 1.5 + row * rowDeep;
        people.push({ role: role, x: x, z: z });
        turned(mesh, x, z + 0.5, [[0.012, 1.25], [0.013, 0]], role.working ? mix(C.floor, C.on, 0.45) : mix(C.floor, tint, 0.2));
        box(mesh, x, 0, z - 0.1, 0.16, 0.5, 0.16, C.dark);                             // chair
        box(mesh, x, 0.42, z, 0.8, 0.1, 0.7, C.dark);
        box(mesh, x, 0.55, z - 0.5, 0.8, 0.95, 0.12, C.dark);
        box(mesh, x, 0.82, z + 1.0, 2.1, 0.1, 0.95, C.desk);                           // desk
        box(mesh, x, 0.2, z + 1.4, 1.9, 0.62, 0.06, mix(C.floor, tint, 0.6));
        box(mesh, x - 0.98, 0, z + 1.0, 0.1, 0.82, 0.9, C.leg);
        box(mesh, x + 0.98, 0, z + 1.0, 0.1, 0.82, 0.9, C.leg);
        box(mesh, x - 0.62, 0.92, z + 1.1, 0.62, 0.42, 0.06, C.dark);                  // screen, beside the face and not before it
        turned(mesh, x + 0.72, z + 1.1, ball(1.06, 0.15), role.enabled ? (role.working ? C.on : C.leg) : C.off);   // lamp
        if (role.enabled) person(mesh, role, x, z, mix(tint, C.floor, 0.12), C);
      });
      return { room: r, deep: deep, people: people, tags: [], solid: buffer(mesh), walls: sides.map(buffer) };
    });
  }

  function axes(a) {
    var s = Math.sin(a), c = Math.cos(a), sp = Math.sin(pitch), cp = Math.cos(pitch);
    return { right: [c, 0, -s], up: [-s * sp, cp, -c * sp], toward: [s * cp, sp, c * cp] };
  }
  function dot(a, x, y, z) { return a[0] * x + a[1] * y + a[2] * z; }
  /** Half the width, and the reach above and below its centre, of a room seen from angle a. */
  function reach(r, a) {
    var x = axes(a), w = ROOM_W / 2 + 0.1, d = r.deep / 2, flat = Math.abs(x.up[0]) * w + Math.abs(x.up[2]) * d;
    return { wide: Math.abs(x.right[0]) * w + Math.abs(x.right[2]) * d, above: flat + x.up[1] * WALL, below: flat + x.up[1] * 0.3 };
  }
  /** A place on the page for every room: rows from the top, the first room of a row on the right. */
  function arrange() {
    width = el.clientWidth;
    if (!width || !shown.length) return;
    var per = focus ? 1 : cols, cell = width / per, y = 6;
    for (var i = 0; i < shown.length; i += per) {
      var row = shown.slice(i, i + per), above = 0, below = 0;
      row.forEach(function (r, k) {
        var m = reach(r, home);
        r.cx = width - cell * (k + 0.5);
        r.s = Math.min((cell - 14) / 2 / m.wide, focus ? 62 : 46);
        above = Math.max(above, m.above * r.s); below = Math.max(below, m.below * r.s);
      });
      row.forEach(function (r) { r.cy = y + SIGN + above; });
      y += SIGN + above + below + (width < 700 ? 14 : 22);
    }
    el.style.height = Math.round(y) + 'px';
    label();
  }
  function place(r, a, x, y, z) { return [r.cx + dot(a.right, x, y, z) * r.now, r.cy - dot(a.up, x, y, z) * r.now]; }

  /** On a phone the rooms stand one below the other, several screens long. The canvas covers only the part on the
      screen and SPARE above and below it, and follows the page. True when it had to move. */
  function follow() {
    var high = el.clientHeight, y = -el.getBoundingClientRect().top, view = window.innerHeight;
    var want = Math.min(high, view + 2 * SPARE), last = high - want;
    if (tall === want && top <= last && (y >= top || !top) && (y + view <= top + tall || top === last)) return false;
    tall = want;
    top = Math.round(Math.max(0, Math.min(last, y - SPARE)));
    return true;
  }
  function scrolled() { if (!dead && shown.length && width && follow()) ask(); }

  function draw(now) {
    frame = 0;
    if (dead || !shown.length || !width) return;
    var swing = 0;
    if (started) {
      var t = Math.min(1, (now - started) / INTRO);
      swing = Math.pow(1 - Math.max(0, t), 3) * 0.55;
      if (t < 1) frame = requestAnimationFrame(draw); else started = 0;
    }
    var yaw = home + turn + swing;
    follow();
    var ratio = held && held.moved ? 1 : Math.min(window.devicePixelRatio || 1, 2), W = Math.round(width * ratio), H = Math.round(tall * ratio);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; canvas.style.height = tall + 'px'; }
    canvas.style.top = top + 'px';
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(program);
    var a = axes(yaw);
    ['right', 'up', 'toward'].forEach(function (k) { gl.uniform3fv(at[k], a[k]); });
    shown.forEach(function (r) {
      // a turned room is wider: it steps back just enough to stay inside its place
      var size = reach(r, yaw);
      r.now = Math.min(r.s, (width / (focus ? 1 : cols) - 6) / 2 / size.wide);
      r.seen = r.cy + size.below * r.now > top && r.cy - size.above * r.now < top + tall;
      if (!r.seen) return;
      gl.uniform2f(at.shift, 2 * r.cx / width - 1, 1 - 2 * (r.cy - top) / tall);
      gl.uniform2f(at.zoom, 2 * r.now / width, 2 * r.now / tall);
      // only the far walls, so that nobody is hidden behind one
      [r.solid, r.walls[0], a.toward[0] > 0 ? r.walls[2] : r.walls[3]].forEach(function (m) {
        gl.bindBuffer(gl.ARRAY_BUFFER, m.b);
        ['p', 'n', 'c'].forEach(function (name, i) { gl.enableVertexAttribArray(at[name]); gl.vertexAttribPointer(at[name], 3, gl.FLOAT, false, 36, i * 12); });
        gl.drawArrays(gl.TRIANGLES, 0, m.n);
      });
    });
    // sizes are read once, before any label moves: reading between moves makes the browser lay the page out each time
    shown.forEach(function (r) { r.tags.forEach(function (t) { if (!t.w) { t.w = t.el.offsetWidth; t.h = t.el.offsetHeight; } }); });
    shown.forEach(function (r) {
      if (!r.seen && r.placed) return;
      r.placed = true;
      r.tags.forEach(function (t) {
        var q = place(r, a, t.x, t.y, t.z), half = t.w / 2;
        t.el.style.transform = 'translate(' + Math.round(Math.max(half + 2, Math.min(width - half - 2, q[0])) - half) + 'px,' + Math.round(t.above ? Math.max(2, q[1] - t.h) : q[1]) + 'px)';
      });
    });
    if (held && held.moved) requestAnimationFrame(timed(asked));
  }
  function ask() { if (!frame && !dead) { asked = performance.now(); frame = requestAnimationFrame(draw); } }
  /** From the finger's move to the next picture on the screen; most of the last TURNS must be slow, not one. */
  function timed(from) {
    return function () {
      if (dead || document.hidden) return;
      waits = waits.concat(performance.now() - from).slice(-TURNS);
      if (waits.length < TURNS || waits.filter(function (x) { return x > SLOW; }).length <= TURNS / 2) return;
      waits = [];
      if (opts.onSlow) opts.onSlow();
    };
  }

  // ---------------------------------------------------------------- the rooms' signs and the employees' plates
  function label() {
    while (labels.firstChild) labels.removeChild(labels.firstChild);
    shown.forEach(function (r) {
      r.tags = []; r.placed = false;
      function tag(node, x, y, z, above) { labels.appendChild(node); r.tags.push({ el: node, x: x, y: y, z: z, above: above }); }
      var room = r.room;
      if (!focus) {
        var busy = room.roles.filter(function (p) { return p.working; }).length;
        tag(h('button', { type: 'button', class: 'hq-room' + (busy ? ' on' : ''), 'data-room': room.key, onclick: function () { enter(room.key); } }, room.label + ' · ' + room.count), 0, WALL + 0.1, -r.deep / 2, true);
      }
      r.people.forEach(function (p) {
        var state = p.role.working ? 'on' : p.role.enabled ? '' : 'off';
        var plate = h('button', { type: 'button', class: 'hq-name ' + state, onclick: function () { opts.onPerson(p.role); } }, h('span', { class: 'hq-plate' }, p.role.title),
          p.role.working ? h('span', { class: 'hq-typing' }, h('span', { class: 'sr-only' }, '، يعمل الآن'), h('i'), h('i'), h('i')) : null,
          p.role.enabled ? null : h('span', { class: 'sr-only' }, '، موقوف'));
        plate.style.maxWidth = Math.floor(DESK_W * r.s * Math.cos(home) - 3) + 'px';
        tag(plate, p.x, 0, p.z + 1.55, false);
      });
    });
  }
  function enter(key) {
    focus = key;
    turn = 0;
    build();
    arrange();
    ask();
    opts.onRoom(key);
  }

  // ---------------------------------------------------------------- touch and mouse: drag turns the rooms, a tap opens a person or a room
  var held = null;
  canvas.addEventListener('pointerdown', function (e) { held = { x: e.clientX, y: e.clientY, turn: turn, moved: false }; started = 0; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', function (e) {
    if (!held) return;
    var dx = e.clientX - held.x;
    if (!held.moved && Math.abs(dx) < 8 && Math.abs(e.clientY - held.y) < 8) return;
    held.moved = true;
    turn = Math.max(-TURN - home, Math.min(TURN - home, held.turn - dx * 0.005));
    ask();
  });
  canvas.addEventListener('pointercancel', function () { held = null; ask(); });
  canvas.addEventListener('pointerup', function (e) {
    var was = held;
    held = null;
    if (was && was.moved) ask(); // sharp again
    if (!was || was.moved || !shown.length || !shown[0].now) return;
    var on = el.getBoundingClientRect(), x = e.clientX - on.left, y = e.clientY - on.top, a = axes(home + turn), best = null;
    shown.forEach(function (r) {
      r.people.forEach(function (p) {
        var q = place(r, a, p.x, 1.2, p.z + 0.4), d = Math.hypot(q[0] - x, q[1] - y) / r.now;
        if (d < 1.35 && (!best || d < best.d)) best = { d: d, role: p.role };
      });
    });
    if (best) return opts.onPerson(best.role);
    if (focus) return;
    shown.forEach(function (r) {
      // the point on the floor under the finger: solve for y = 0
      var sx = (x - r.cx) / r.now, sy = (r.cy - y) / r.now, t = -sy * a.up[1] / a.toward[1];
      var fx = a.right[0] * sx + a.up[0] * sy + a.toward[0] * t, fz = a.right[2] * sx + a.up[2] * sy + a.toward[2] * t;
      if (Math.abs(fx) < ROOM_W / 2 && Math.abs(fz) < r.deep / 2 && !best) { best = r; enter(r.room.key); }
    });
  });

  function resized() {
    if (el.clientWidth === width) return;
    var wide = el.clientWidth >= 700;
    // a phone shows one room across; its plates need more lines, so its rows stand further apart
    cols = wide ? 2 : 1; home = wide ? 0.2 : 0.13; rowDeep = wide ? 6.5 : 7.3;
    if (rooms.length) { build(); arrange(); }
    ask();
  }
  var watch = new ResizeObserver(function () { if (el.isConnected) resized(); else destroy(); });
  watch.observe(el);
  window.addEventListener('scroll', scrolled, { passive: true, capture: true });
  window.addEventListener('resize', scrolled);
  canvas.addEventListener('webglcontextlost', function () { if (!dead && opts.onLost) opts.onLost(); });

  function update(next) {
    var now = JSON.stringify(next);
    if (now === shape || dead) return;
    if (!shape && !still) started = performance.now();
    shape = now;
    rooms = next;
    if (focus && !rooms.some(function (r) { return r.key === focus; })) focus = null;
    if (el.clientWidth !== width) return resized();
    build();
    arrange();
    ask();
  }
  function destroy() {
    if (dead) return;
    dead = true;
    watch.disconnect();
    window.removeEventListener('scroll', scrolled, { capture: true });
    window.removeEventListener('resize', scrolled);
    cancelAnimationFrame(frame);
    var x = gl.getExtension('WEBGL_lose_context');
    if (x) x.loseContext();
  }
  return { el: el, update: update, back: function () { enter(null); }, destroy: destroy };
};
