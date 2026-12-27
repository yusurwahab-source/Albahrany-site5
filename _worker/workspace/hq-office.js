/* The company brain's office in 3D: a room for each department, a desk for each digital employee.
   Loaded by hq-brain.js only when the person opens the 3D view. Plain WebGL, no library.
   It shows the same states as the team list and nothing else: green works now, grey is available, an
   empty chair with a red lamp is switched off. Nothing moves unless the person moves the view.
   ABOffice(opts) -> { el, update(rooms), back(), destroy() }, or null when the browser has no WebGL.
   opts: h, onRoom(key or null), onPerson(role), onLost(), onSlow()
   onSlow is called when, while the person turns the view, a turn takes more than SLOW ms to show.
   rooms: [{ key, label, count, roles: [{ name, title, working, enabled }] }] */
window.ABOffice = function (opts) {
  'use strict';
  var h = opts.h;
  var ROOM_W = 11, ROOM_D = 8, GAP = 1.6, WALL = 1.5, SLOW = 120, TURNS = 10;
  var canvas = h('canvas', { 'aria-hidden': 'true' });
  var labels = h('div', { class: 'hq-labels' });
  var el = h('div', { class: 'hq-office' }, canvas, labels);
  var gl = canvas.getContext('webgl', { antialias: true, alpha: true });
  if (!gl) return null;

  var rooms = [], people = [], tags = [], solid, walls, shape = '', cols = 3;
  var focus = null;                                    // key of the room that fills the view, or null for the whole office
  var view = null, yaw = 0.62, pitch = 0.62, turnedByHand = false, frame = 0, dead = false, asked = 0, waits = [];

  // ---------------------------------------------------------------- drawing
  var program = link(
    'attribute vec3 p; attribute vec3 n; attribute vec3 c; uniform vec3 right; uniform vec3 up; uniform vec3 toward; uniform vec3 centre; uniform vec2 zoom; varying vec3 v;' +
    'void main() { vec3 q = p - centre; gl_Position = vec4(dot(q, right) * zoom.x, dot(q, up) * zoom.y, -dot(q, toward) / 200.0, 1.0);' +
    ' v = c * (0.72 + 0.28 * max(dot(n, normalize(vec3(0.35, 0.85, 0.55))), 0.0) + 0.06 * n.y); }',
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
  ['right', 'up', 'toward', 'centre', 'zoom'].forEach(function (k) { at[k] = gl.getUniformLocation(program, k); });
  function colour(name) {
    var m = /^#(..)(..)(..)$/.exec(getComputedStyle(el).getPropertyValue(name).trim());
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
  /** A round body from a list of [height, radius], smooth all round. */
  function turned(out, x, z, profile, col) {
    var N = 20;
    // the slope at a ring is the average of the pieces above and below it, so no bands show
    var steep = profile.map(function (p, k) {
      var a = profile[Math.max(0, k - 1)], b = profile[Math.min(profile.length - 1, k + 1)];
      var up = a[1] - b[1], l = Math.hypot(up, b[0] - a[0]) || 1;
      return [Math.abs(b[0] - a[0]) / l, up / l];
    });
    for (var k = 0; k + 1 < profile.length; k++) for (var i = 0; i < N; i++) {
      var y0 = profile[k][0], r0 = profile[k][1], y1 = profile[k + 1][0], r1 = profile[k + 1][1];
      [[i, 0], [i + 1, 0], [i + 1, 1], [i, 0], [i + 1, 1], [i, 1]].forEach(function (s) {
        var t = s[0] / N * 2 * Math.PI, r = s[1] ? r1 : r0, g = steep[k + s[1]];
        out.push(x + Math.cos(t) * r, s[1] ? y1 : y0, z + Math.sin(t) * r, Math.cos(t) * g[0], g[1], Math.sin(t) * g[0], col[0], col[1], col[2]);
      });
    }
  }
  function ball(y, r) {
    var out = [];
    for (var i = 0; i <= 8; i++) { var t = Math.PI * (i / 8 - 0.5); out.push([y + Math.sin(t) * r, Math.cos(t) * r]); }
    return out;
  }
  function buffer(data) {
    var b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    return { b: b, n: data.length / 9 };
  }

  /** The whole office, or the open room alone, as one mesh; rebuilt only when what it shows changes. */
  function build() {
    var C = { floor: colour('--surface'), slab: colour('--line'), shade: colour('--line'), desk: colour('--ice-200'), leg: colour('--line-2'), dark: colour('--navy-700'), idle: colour('--office-idle'), on: colour('--ok'), off: colour('--error') };
    var mesh = [], sides = [[], [], [], []];
    people = [];
    rooms.forEach(function (r, i) {
      var tint = colour('--office-' + r.key);
      r.x = (i % cols) * (ROOM_W + GAP); r.z = Math.floor(i / cols) * (ROOM_D + GAP);
      if (focus && r.key !== focus) return;
      box(mesh, r.x, -0.3, r.z, ROOM_W, 0.3, ROOM_D, mix(C.floor, tint, 0.08));
      var pale = mix(C.floor, tint, 0.38);
      box(sides[0], r.x, 0, r.z - ROOM_D / 2, ROOM_W, WALL, 0.12, pale);
      box(sides[1], r.x, 0, r.z + ROOM_D / 2, ROOM_W, WALL, 0.12, pale);
      box(sides[2], r.x - ROOM_W / 2, 0, r.z, 0.12, WALL, ROOM_D, pale);
      box(sides[3], r.x + ROOM_W / 2, 0, r.z, 0.12, WALL, ROOM_D, pale);
      var rows = Math.max(2, Math.ceil(r.roles.length / 4));
      r.roles.forEach(function (role, k) {
        var x = r.x + (k % 4 - 1.5) * 2.5, z = r.z + (Math.floor(k / 4) - (rows - 1) / 2) * (ROOM_D - 0.8) / rows - 0.4;
        people.push({ role: role, room: r, x: x, z: z });
        turned(mesh, x, z, [[0.012, 0.62], [0.013, 0]], C.shade);
        box(mesh, x, 0, z - 0.42, 0.7, 1.05, 0.12, C.leg);                              // chair
        box(mesh, x, 0.82, z + 0.85, 1.9, 0.1, 0.9, C.desk);                            // desk
        box(mesh, x - 0.85, 0, z + 0.85, 0.1, 0.82, 0.8, C.leg);
        box(mesh, x + 0.85, 0, z + 0.85, 0.1, 0.82, 0.8, C.leg);
        box(mesh, x - 0.1, 0.92, z + 0.95, 0.75, 0.5, 0.06, C.dark);                    // screen
        turned(mesh, x + 0.7, z + 0.85, ball(1.05, 0.14), role.enabled ? (role.working ? C.on : C.leg) : C.off);   // lamp
        if (!role.enabled) return;
        var body = role.working ? C.on : C.idle;
        turned(mesh, x, z, [[0, 0.3], [0.9, 0.4], [1.3, 0.36], [1.5, 0.16], [1.52, 0]], body);
        turned(mesh, x, z, ball(1.85, 0.36), mix(body, C.floor, 0.25));
      });
    });
    [solid].concat(walls || []).forEach(function (m) { if (m) gl.deleteBuffer(m.b); });
    solid = buffer(mesh);
    walls = sides.map(buffer);
  }

  function axes(a) {
    var s = Math.sin(a), c = Math.cos(a), sp = Math.sin(pitch), cp = Math.cos(pitch);
    return { right: [c, 0, -s], up: [-s * sp, cp, -c * sp], toward: [s * cp, sp, c * cp] };
  }
  function dot(a, x, y, z) { return a[0] * x + a[1] * y + a[2] * z; }
  /** Where to stand so that the chosen room, or the whole office, fills the view. */
  function aim() {
    var list = focus ? rooms.filter(function (r) { return r.key === focus; }) : rooms;
    var x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    list.forEach(function (r) { x0 = Math.min(x0, r.x - ROOM_W / 2); x1 = Math.max(x1, r.x + ROOM_W / 2); z0 = Math.min(z0, r.z - ROOM_D / 2); z1 = Math.max(z1, r.z + ROOM_D / 2); });
    var a = axes(yaw), w = (x1 - x0) / 2, d = (z1 - z0) / 2, t = 1.3;
    var wide = Math.abs(a.right[0]) * w + Math.abs(a.right[2]) * d, high = Math.abs(a.up[0]) * w + Math.abs(a.up[1]) * t + Math.abs(a.up[2]) * d;
    return { x: (x0 + x1) / 2, y: 0.9, z: (z0 + z1) / 2, s: Math.min((el.clientWidth - 12) / 2 / wide, (el.clientHeight - 36) / 2 / high) };
  }
  function place(x, y, z) {
    var a = axes(yaw), q = [x - view.x, y - view.y, z - view.z];
    return [el.clientWidth / 2 + dot(a.right, q[0], q[1], q[2]) * view.s, el.clientHeight / 2 - dot(a.up, q[0], q[1], q[2]) * view.s];
  }

  function draw() {
    frame = 0;
    if (dead || !rooms.length || !el.clientWidth) return;
    view = aim();
    var ratio = Math.min(window.devicePixelRatio || 1, 2), W = Math.round(el.clientWidth * ratio), H = Math.round(el.clientHeight * ratio);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(program);
    var a = axes(yaw);
    ['right', 'up', 'toward'].forEach(function (k) { gl.uniform3fv(at[k], a[k]); });
    gl.uniform3f(at.centre, view.x, view.y, view.z);
    gl.uniform2f(at.zoom, 2 * view.s / el.clientWidth, 2 * view.s / el.clientHeight);
    // only the two far walls of each room, so that nobody is hidden behind one
    [solid, a.toward[2] > 0 ? walls[0] : walls[1], a.toward[0] > 0 ? walls[2] : walls[3]].forEach(function (m) {
      gl.bindBuffer(gl.ARRAY_BUFFER, m.b);
      ['p', 'n', 'c'].forEach(function (name, i) { gl.enableVertexAttribArray(at[name]); gl.vertexAttribPointer(at[name], 3, gl.FLOAT, false, 36, i * 12); });
      gl.drawArrays(gl.TRIANGLES, 0, m.n);
    });
    // sizes are read once, before any label moves: reading between moves makes the browser lay the page out each time
    tags.forEach(function (t) { if (!t.w) { t.w = t.el.offsetWidth; t.h = t.el.offsetHeight; } });
    var wide = el.clientWidth;
    tags.map(function (t) { return place(t.x, t.y, t.z); }).forEach(function (q, i) {
      var t = tags[i], half = t.w / 2;
      t.el.style.transform = 'translate(' + Math.round(Math.max(half + 2, Math.min(wide - half - 2, q[0])) - half) + 'px,' + Math.round(Math.max(2, q[1] - t.h)) + 'px)';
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

  // ---------------------------------------------------------------- names over the picture
  function label() {
    while (labels.firstChild) labels.removeChild(labels.firstChild);
    tags = [];
    function tag(node, x, y, z) { labels.appendChild(node); tags.push({ el: node, x: x, y: y, z: z }); }
    rooms.forEach(function (r) {
      if (focus) return;
      var busy = r.roles.filter(function (p) { return p.working; }).length;
      tag(h('button', { type: 'button', class: 'hq-room' + (busy ? ' on' : ''), 'data-room': r.key, onclick: function () { enter(r.key); } }, r.label + ' · ' + r.count), r.x, WALL + 0.1, r.z - ROOM_D / 2);
    });
    // names appear where there is room for them: everybody in an open room on a wide screen, otherwise only who works now
    people.forEach(function (p) {
      if (focus && (el.clientWidth >= 700 || p.role.working)) tag(h('span', { class: 'hq-name' + (p.role.working ? ' on' : p.role.enabled ? '' : ' off') }, p.role.title), p.x, 2.6, p.z);
    });
  }
  function enter(key) {
    focus = key;
    build();
    label();
    ask();
    opts.onRoom(key);
  }

  // ---------------------------------------------------------------- touch and mouse: drag turns the office, a tap opens a room or a person
  var held = null;
  canvas.addEventListener('pointerdown', function (e) { held = { x: e.clientX, y: e.clientY, yaw: yaw, moved: false }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', function (e) {
    if (!held) return;
    var dx = e.clientX - held.x;
    if (!held.moved && Math.abs(dx) < 8 && Math.abs(e.clientY - held.y) < 8) return;
    held.moved = turnedByHand = true;
    yaw = held.yaw - dx * 0.008;
    ask();
  });
  canvas.addEventListener('pointercancel', function () { held = null; });
  canvas.addEventListener('pointerup', function (e) {
    var was = held;
    held = null;
    if (!was || was.moved || !view) return;
    var at = canvas.getBoundingClientRect(), x = e.clientX - at.left, y = e.clientY - at.top;
    function nearest(list, height) {
      return list.map(function (o) { var p = place(o.x, height, o.z); return { o: o, d: Math.hypot(p[0] - x, p[1] - y) }; }).sort(function (a, b) { return a.d - b.d; })[0];
    }
    // people are far enough apart on the screen to be meant one by one
    if (view.s >= 14) {
      var p = nearest(people, 1.1);
      if (p && p.d < view.s * 1.25) return opts.onPerson(p.o.role);
    }
    if (focus) return;
    var a = axes(yaw), sx = (x - el.clientWidth / 2) / view.s, sy = (el.clientHeight / 2 - y) / view.s;
    // the point on the floor under the finger: solve for y = 0
    var t = (-view.y - sy * a.up[1]) / a.toward[1];
    var fx = view.x + a.right[0] * sx + a.up[0] * sy + a.toward[0] * t, fz = view.z + a.right[2] * sx + a.up[2] * sy + a.toward[2] * t;
    var r = rooms.filter(function (o) { return Math.abs(fx - o.x) < ROOM_W / 2 && Math.abs(fz - o.z) < ROOM_D / 2; })[0];
    if (r) enter(r.key);
  });

  function arrange() {
    var n = el.clientWidth >= 700 ? 3 : 2;
    // on a narrow screen the office is seen from higher up, which fills the height a phone has
    pitch = n === 3 ? 0.62 : 0.9;
    if (!turnedByHand) yaw = n === 3 ? 0.62 : 0.42;
    if (n !== cols) { cols = n; if (rooms.length) build(); }
    if (rooms.length) label();
    ask();
  }
  var watch = new ResizeObserver(function () { if (el.isConnected) arrange(); else destroy(); });
  watch.observe(el);
  canvas.addEventListener('webglcontextlost', function () { if (!dead && opts.onLost) opts.onLost(); });

  function update(next) {
    var now = JSON.stringify(next);
    if (now === shape || dead) return;
    shape = now;
    rooms = next;
    if (focus && !rooms.some(function (r) { return r.key === focus; })) focus = null;
    build();
    label();
    ask();
  }
  function destroy() {
    if (dead) return;
    dead = true;
    watch.disconnect();
    cancelAnimationFrame(frame);
    var x = gl.getExtension('WEBGL_lose_context');
    if (x) x.loseContext();
  }
  return { el: el, update: update, back: function () { enter(null); }, destroy: destroy };
};
