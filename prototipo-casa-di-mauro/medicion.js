/* Medición de visitas con PostHog (proyecto de Atiende, región UE). Mismo archivo en dimauro.cl, huesped.dimauro.cl y atiende.tech.
   Sin grabaciones, sin captura de clics ni de lo que se escribe, sin cookies (persistence: memory).
   Las direcciones se envían sin parámetros (?c=, ?t=…): llevan códigos de estadía y de check-in.
   La clave phc_ es pública (solo permite escribir eventos). Solo mide en los dominios de la lista. */
(function () {
  var HOSTS = ['dimauro.cl', 'www.dimauro.cl', 'huesped.dimauro.cl', 'atiende.tech', 'www.atiende.tech'];
  if (HOSTS.indexOf(location.hostname) === -1 || window.posthog) return;

  // Secciones internas de dimauro.cl que sí se conservan en la dirección.
  var SECCIONES = /^#(inicio|alojamiento|grupos|pizzeria|privacidad)$/;
  function limpiar(url) {
    if (typeof url !== 'string' || url.indexOf('http') !== 0) return url;
    try {
      var u = new URL(url);
      return u.origin + u.pathname + (SECCIONES.test(u.hash) ? u.hash : '');
    } catch (e) { return ''; }
  }
  function limpiarObjeto(o) {
    if (!o) return;
    for (var k in o) if (/url|referrer/i.test(k)) o[k] = limpiar(o[k]);
  }

  var ph = window.posthog = [];
  ph._i = [['phc_ChC3TnyeWQnqJNZmQUyTGsYECKfgUuwPEUdVtRC8LpVs', {
    api_host: 'https://eu.i.posthog.com',
    persistence: 'memory',
    person_profiles: 'identified_only',
    autocapture: false,
    capture_pageview: 'history_change',
    capture_pageleave: true,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_exceptions: false,
    capture_performance: false,
    disable_session_recording: true,
    disable_surveys: true,
    advanced_disable_flags: true,
    before_send: function (ev) {
      if (!ev) return ev;
      limpiarObjeto(ev.properties);
      limpiarObjeto(ev.$set);
      limpiarObjeto(ev.$set_once);
      return ev;
    }
  }]];
  ph.__SV = 1;
  var s = document.createElement('script');
  s.async = true;
  s.crossOrigin = 'anonymous';
  s.src = 'https://eu-assets.i.posthog.com/static/array.js';
  document.head.appendChild(s);
})();
