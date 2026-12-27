/* The workspace's drawings, all made here as SVG (no picture files): a face for each digital employee and a building for
   each project. A drawing says only what the records say; the same employee always has the same face, here and in the
   3D office (hq-office.js). Loaded before hq-brain.js and ws.js.
   ABArt.look(role) -> what an employee looks like; ABArt.avatar(role) and ABArt.building(project) -> <svg>. */
window.ABArt = (function () {
  'use strict';
  var SKIN = ['#F2CDAE', '#E3B08A', '#C98F66', '#A06A45'];
  var HAIR = ['#2A211C', '#4A3324', '#6B4A2F', '#3A3F47', '#8A8F96'];
  var HATS = ['#F2B632', '#F4F6F8', '#E2762B'];
  var STYLES = ['short', 'parted', 'curly', 'long', 'scarf', 'short', 'parted'];

  function svg(tag, attrs) {
    var el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    for (var i = 2; i < arguments.length; i++) [].concat(arguments[i]).forEach(function (c) { if (c) el.appendChild(c); });
    return el;
  }
  function hash(text) {
    var n = 2166136261;
    for (var i = 0; i < text.length; i++) n = Math.imul(n ^ text.charCodeAt(i), 16777619);
    return (n ^ n >>> 15) >>> 0;
  }
  function look(role) {
    var n = hash(String(role.name)), style = STYLES[n % STYLES.length], covered = style === 'scarf' || style === 'long';
    return {
      style: style, skin: SKIN[(n >>> 4) % SKIN.length], hair: HAIR[(n >>> 8) % HAIR.length],
      beard: !covered && (n >>> 12) % 3 === 0, glasses: role.department === 'research' || (n >>> 16) % 4 === 0,
      hat: role.department === 'engineering' ? HATS[(n >>> 20) % HATS.length] : null, headset: role.department === 'executive' && style !== 'scarf',
    };
  }

  function avatar(role) {
    var l = look(role), top = l.style === 'scarf' ? null : l.hair;
    return svg('svg', { class: 'av', viewBox: '0 0 64 64', 'aria-hidden': 'true', focusable: 'false' },
      svg('circle', { class: 'av-bg', cx: 32, cy: 32, r: 32 }),
      l.style === 'long' && svg('path', { fill: l.hair, d: 'M17 27a15 15 0 0 1 30 0v18H17z' }),
      l.style === 'scarf' && svg('path', { class: 'av-scarf', d: 'M15 28a17 17 0 0 1 34 0c0 9 2 14 4 20H11c2-6 4-11 4-20z' }),
      svg('path', { class: 'av-shirt', d: 'M9 58c2-9 11-13 23-13s21 4 23 13a32 32 0 0 1-46 0z' }),
      l.style !== 'scarf' && svg('path', { fill: l.skin, d: 'M27 38h10v8a5 5 0 0 1-10 0z' }),
      l.style === 'scarf' && svg('path', { class: 'av-scarf', d: 'M20 38h24l3 9c-9 6-21 6-30 0z' }),
      svg('ellipse', { fill: l.skin, cx: 32, cy: 29, rx: 11.5, ry: 13 }),
      l.beard && svg('path', { fill: l.hair, d: 'M20.5 29c1 3 3 4 5 4h13c2 0 4-1 5-4 .4 9-4.5 14-11.5 14S20 38 20.5 29z' }),
      l.beard && svg('path', { d: 'M29 37h6', stroke: l.skin, 'stroke-width': 1.8, 'stroke-linecap': 'round' }),
      l.style === 'scarf' ? svg('path', { class: 'av-scarf', d: 'M19 29c0-11 5-16 13-16s13 5 13 16c-2-7-6-9-13-9s-11 2-13 9z' })
        : l.style === 'parted' ? svg('path', { fill: top, d: 'M19.5 28C18 17 24 12.5 33 12.5S46 18 44.5 28c-1-4-3-6-5-7-6 1.5-11 0-14-3-1 4-4 5-6 10z' })
          : l.style === 'curly' ? svg('path', { fill: top, d: 'M19.5 27c-4-3-1-8 2-8-1-4 4-7 7-5 2-3 7-3 8 0 4-2 8 2 6 5 4 1 5 6 2 8-1-4-4-5-6-5-4 1-9 1-13 0-3 0-5 2-6 5z' })
            : svg('path', { fill: top, d: 'M20 27c-2-9 3-14.5 12-14.5S46 18 44 27c-1-4-3-6-5-6H25c-2 0-4 2-5 6z' }),
      !l.beard && svg('path', { d: 'M28 36.5q4 3 8 0', fill: 'none', stroke: '#7A3E2B', 'stroke-width': 1.5, 'stroke-linecap': 'round' }),
      svg('circle', { fill: '#1E252C', cx: 27.5, cy: 29, r: 1.5 }), svg('circle', { fill: '#1E252C', cx: 36.5, cy: 29, r: 1.5 }),
      l.glasses && svg('path', { d: 'M23.5 29a4 4 0 1 0 8 0 4 4 0 1 0-8 0zM32.5 29a4 4 0 1 0 8 0 4 4 0 1 0-8 0z', fill: 'none', stroke: '#1E252C', 'stroke-width': 1.3 }),
      l.hat && svg('path', { fill: l.hat, stroke: 'rgba(10,31,49,.35)', 'stroke-width': .8, d: 'M17 23.5a2 2 0 0 1 2-2.5c0-8 5-12.5 13-12.5S45 13 45 21a2 2 0 0 1 2 2.5z' }),
      l.hat && svg('path', { fill: 'rgba(10,31,49,.18)', d: 'M30 8.6h4V21h-4z' }),
      l.headset && svg('path', { d: 'M19.5 29c-1-11 4-18 12.5-18s13.5 7 12.5 18M44 33c0 4-3 6-7 6.5', fill: 'none', stroke: '#1A3D5C', 'stroke-width': 1.8, 'stroke-linecap': 'round' }),
      l.headset && svg('path', { fill: '#1A3D5C', d: 'M17.5 27h4v7h-4zM42.5 27h4v7h-4z' }));
  }

  /** project: { id, items, open }. More tasks make a taller building; lit windows are the finished share of them;
   *  a crane stands on it while tasks are open, a flag when all are finished. */
  function building(p) {
    var items = p.items || 0, open = p.open || 0, floors = Math.min(8, Math.max(3, Math.ceil(items / 3)));
    var cells = floors * 3 - 1, lit = items ? Math.round((items - open) / items * cells) : 0;
    if (items > open && open && lit === cells) lit--; // never "all finished" while something is open
    var H = floors * 15 + 8, W = 54, x0 = 20, roof = 34, y0 = roof, parts = [];
    for (var i = 0; i < cells; i++) {
      // windows light up from the ground; the door has the middle of the ground floor
      var k = i < 1 ? 0 : i + 1, f = Math.floor(k / 3), c = k % 3;
      parts.push(svg('rect', { class: i < lit ? 'bl-lit' : 'bl-win', x: x0 + 7 + c * 15, y: y0 + H - 17 - f * 15, width: 10, height: 9, rx: 1 }));
    }
    var kind = p.id % 3;
    var top = kind === 0 ? [ // a chiller with its fan
      svg('rect', { class: 'bl-metal', x: x0 + 30, y: y0 - 12, width: 18, height: 12, rx: 1.5 }),
      svg('g', { class: 'bl-fan' }, svg('circle', { class: 'bl-dark', cx: x0 + 39, cy: y0 - 6, r: 4.6 }), svg('path', { class: 'bl-blade', d: 'M' + (x0 + 39) + ' ' + (y0 - 6) + 'm-4 0h8m-4-4v8' }))]
      : kind === 1 ? [svg('rect', { class: 'bl-metal', x: x0 + 33, y: y0 - 11, width: 14, height: 9, rx: 2 }), svg('path', { class: 'bl-line', d: 'M' + (x0 + 35) + ' ' + (y0 - 2) + 'v2m10-2v2' })]
        : [svg('path', { class: 'bl-line', d: 'M' + (x0 + 40) + ' ' + y0 + 'v-15m-5 5h10m-8-4h6' })];
    return svg('svg', { class: 'bl bl-' + p.id % 5, viewBox: '0 0 88 ' + (y0 + H), width: 88, height: y0 + H, 'aria-hidden': 'true', focusable: 'false' },
      top,
      open ? svg('g', { class: 'bl-crane' }, svg('path', { d: 'M' + (x0 + 11) + ' ' + y0 + 'V6M' + (x0 - 14) + ' 9H' + (x0 + 34) + 'M' + (x0 + 11) + ' 3L' + (x0 - 12) + ' 9M' + (x0 + 11) + ' 3l20 6M' + (x0 - 8) + ' 9v11' }), svg('rect', { x: x0 - 11, y: 20, width: 6, height: 5 }))
        : items ? svg('g', { class: 'bl-flag' }, svg('path', { class: 'bl-line', d: 'M' + (x0 + 11) + ' ' + y0 + 'V10' }), svg('path', { d: 'M' + (x0 + 11) + ' 10h15l-4 5 4 5H' + (x0 + 11) + 'z' })) : null,
      svg('rect', { class: 'bl-body', x: x0, y: y0, width: W, height: H + 4, rx: 3 }),
      svg('rect', { class: 'bl-edge', x: x0 - 2, y: y0, width: W + 4, height: 4, rx: 1.5 }),
      parts, svg('rect', { class: 'bl-door', x: x0 + 22, y: y0 + H - 14, width: 10, height: 14, rx: 1 }));
  }
  return { look: look, avatar: avatar, building: building };
})();
