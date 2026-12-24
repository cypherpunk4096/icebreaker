/*
 * theme.js: the theme picker, from saltgrinder, used by icebreaker with its own storage key and one more theme (hacker)
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2026 Professor Codephreak · DeltaVerse — see LICENSE
 *
 * Loaded as a plain (blocking) script in <head>, so data-theme is set BEFORE first paint and the page
 * never flashes the wrong colours. Order of precedence: ?theme= in the URL · the saved choice · cracker.
 * Themes live entirely in styled.css; this file only sets one attribute and remembers it.
 */
(function () {
  var THEMES = ['cracker', 'hacker', 'dark', 'terminal', 'ocean', 'desert', 'cypherpunk', 'arctic'];   // arctic = the light one
  var BAR = { cracker: '#0c0202', hacker: '#000000', dark: '#0e1014', terminal: '#000000', ocean: '#021526', desert: '#24160c', cypherpunk: '#0a0614', arctic: '#e6f0f7' };
  var KEY = 'icebreaker.theme';   // changed for icebreaker: its own saved choice
  function pick() {
    var q = null;
    try { q = new URLSearchParams(location.search).get('theme'); } catch (e) { /* old browser */ }
    if (q && THEMES.indexOf(q) > -1) return q;
    var s = null;
    try { s = localStorage.getItem(KEY); } catch (e) { /* storage blocked */ }
    return s && THEMES.indexOf(s) > -1 ? s : 'cracker';
  }
  function apply(t) {
    document.documentElement.setAttribute('data-theme', t);
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', BAR[t]);
    var bs = document.querySelectorAll('[data-theme-set]');
    for (var i = 0; i < bs.length; i++) bs[i].setAttribute('aria-pressed', String(bs[i].getAttribute('data-theme-set') === t));
  }
  apply(pick());
  function set(t) {
    if (THEMES.indexOf(t) < 0) return;
    try { localStorage.setItem(KEY, t); } catch (e) { /* storage blocked: the choice lasts this visit */ }
    apply(t);
  }
  window.SGTheme = { set: set, list: THEMES.slice(), current: function () { return document.documentElement.getAttribute('data-theme'); } };
  document.addEventListener('DOMContentLoaded', function () {
    apply(document.documentElement.getAttribute('data-theme'));
    // theme buttons are wired by gnome.js (the accordion is built on demand)
  });
})();
