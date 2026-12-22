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
  /* Pasos de reserva (solo dimauro.cl). Solo nombres de pasos y códigos fijos: nunca nombre, teléfono, correo, fechas ni montos.
     Se hace por fuera del código de reservas y todo va en try: si la medición falla, la reserva sigue igual. */
  if (/(^|\.)dimauro\.cl$/.test(location.hostname) && location.hostname !== 'huesped.dimauro.cl') embudo(function (nombre, props) {
    var q = window.posthog;
    if (!q) return;
    if (typeof q.capture === 'function') q.capture(nombre, props); else q.push(['capture', nombre, props]);
  });

  function embudo(medir) {
    var BOTONES = {
      hgo: ['reserva_buscar'], rsv: ['reserva_resumen'],
      go: ['reserva_confirmar_clic', 'habitaciones'], rgo: ['reserva_confirmar_clic', 'escapada_romantica'],
      vgo: ['reserva_confirmar_clic', 'escapada'], ggo: ['reserva_confirmar_clic', 'grupos']
    };
    document.addEventListener('click', function (e) {
      try {
        var t = e.target && e.target.closest ? e.target.closest('button,a') : null;
        if (!t) return;
        var href = t.getAttribute('href') || '';
        if (href.indexOf('https://wa.me/') === 0) return medir('whatsapp_clic', {});
        if (href.indexOf('tel:') === 0) return medir('llamada_clic', {});
        var b = BOTONES[t.id];
        if (b) return medir(b[0], b[1] ? { flujo: b[1] } : {});
        var st = t.classList.contains('mas') ? t.closest('.stp[data-r]') : null;
        if (st) medir('reserva_habitacion', { tipo: st.getAttribute('data-r') });
      } catch (err) {}
    }, true);

    if (typeof window.fetch !== 'function') return;
    var original = window.fetch;
    window.fetch = function (url, opciones) {
      var respuesta = original.apply(this, arguments);
      try {
        var m = /\/api\/(alojamiento|turismo)\/v1\/reservas(\/[^/?]+\/pago)?$/.exec(String(url));
        if (m && opciones && opciones.method === 'POST') {
          var linea = m[1], esPago = !!m[2];
          respuesta.then(function (r) { return r.clone().json(); }).then(function (j) {
            var ok = !!(j && j.ok);
            var props = { linea: linea };
            if (!ok) props.codigo = String((j && j.codigo) || 'sin_codigo').slice(0, 40);
            medir(esPago ? (ok ? 'pago_iniciado' : 'pago_fallido') : (ok ? 'reserva_creada' : 'reserva_fallida'), props);
          }).catch(function () {});
        }
      } catch (err) {}
      return respuesta;
    };
  }
})();
