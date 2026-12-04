/* Casa Di Mauro · «Contacta con nuestro equipo» para la guía del huésped (huesped.dimauro.cl).
   Se agrega a la landing existente con UNA línea y no crea otra página ni otro QR:
     <div id="cdm-contacto"></div>
     <script src="https://dimauro.cl/huesped-contacto.js"></script>
     <script>CDMContacto.montar('#cdm-contacto', { token: function () { return TOKEN_DE_LA_ESTADIA; } });</script>
   `token` es el token de estadía que la guía ya obtiene al entrar con el código del llavero. La habitación y la reserva
   las resuelve el servidor a partir de esa estadía vigente; el navegador no envía ni elige habitación. */
(function () {
  var API = 'https://fnxflyrtedpigkcyhrbz.supabase.co/functions/v1/cdm-gestion?op=huesped';
  var ESTILO = '.cdmc{font:16px/1.4 system-ui,sans-serif;border:1px solid #b98f2f;border-radius:16px;background:#fff;padding:16px;margin:16px 0;color:#10382c}.cdmc button{width:100%;background:#10382c;color:#fff;border:1px solid #b98f2f;border-radius:14px;padding:16px;font-weight:700;font-size:17px;box-shadow:0 2px 0 #b98f2f}.cdmc button[disabled]{opacity:.6}.cdmc textarea{width:100%;box-sizing:border-box;border:1px solid #b98f2f;border-radius:12px;padding:10px;font:inherit;margin:8px 0}.cdmc p{margin:8px 0 0}.cdmc .ok{background:#e2eed8;border-radius:10px;padding:10px}.cdmc .err{background:#f6e0d9;border-radius:10px;padding:10px}';
  function montar(sel, o) {
    var el = typeof sel === 'string' ? document.querySelector(sel) : sel; if (!el) return;
    if (!document.getElementById('cdmc-css')) { var s = document.createElement('style'); s.id = 'cdmc-css'; s.textContent = ESTILO; document.head.appendChild(s); }
    el.innerHTML = '<div class="cdmc"><button type="button">Contacta con nuestro equipo</button><div class="m"></div></div>';
    var b = el.querySelector('button'), m = el.querySelector('.m'), abierto = false;
    function enviar(texto) {
      b.disabled = true; m.innerHTML = '<p>Enviando…</p>';
      fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: o.token(), mensaje: texto || undefined }) })
        .then(function (r) { return r.json().then(function (d) { return { s: r.status, d: d }; }); })
        .then(function (x) {
          if (x.d && x.d.ok) { b.style.display = 'none'; m.innerHTML = '<p class="ok">' + (x.d.nuevo ? 'Recibimos tu solicitud. Nuestro equipo te escribirá por WhatsApp desde el número oficial de Casa Di Mauro.' : 'Ya tenemos una solicitud tuya abierta. Te escribiremos pronto por WhatsApp.') + '</p>'; }
          else { b.disabled = false; m.innerHTML = '<p class="err">' + (x.s === 401 ? 'Tu acceso a la guía venció. Vuelve a ingresar con el código de tu llavero.' : 'No pudimos enviar tu solicitud. Intenta de nuevo o acércate a recepción.') + '</p>'; }
        }).catch(function () { b.disabled = false; m.innerHTML = '<p class="err">Sin conexión. Intenta de nuevo o acércate a recepción.</p>'; });
    }
    b.addEventListener('click', function () {
      if (!abierto) { abierto = true; m.innerHTML = '<textarea rows="3" maxlength="300" placeholder="Cuéntanos en qué podemos ayudarte (opcional)"></textarea>'; b.textContent = 'Enviar'; return; }
      var t = m.querySelector('textarea'); enviar(t ? t.value : '');
    });
  }
  window.CDMContacto = { montar: montar };
})();
