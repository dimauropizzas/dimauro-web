// CASA DI MAURO — GESTIÓN INTERNA · API (Supabase Edge Function `cdm-gestion`)
// Complementa a `cdm-mesas` (mesas). Misma autenticación del equipo (correo habilitado en cdm_equipo). Independiente de Rayen/Atiende:
// las reservas y estadías del alojamiento se LEEN de las tablas del negocio 50 (Casa Di Mauro Hostal); nada se duplica.
// - Equipo (Bearer JWT): hoy, hab_hecho, msg_visto, hsol_tomar, hsol_resolver, nota_subir (audio crudo), admin*, asistente*.
// - Huésped (token de estadía firmado, sin JWT): POST ?op=huesped  {token, mensaje?}
// - Programador: POST ?op=tick con x-cdm-tick (cada minuto): envía mensajes/recordatorios programados.
// Las llaves de IA (ANTHROPIC_API_KEY, OPENAI_API_KEY o ELEVENLABS_API_KEY) viven SOLO aquí, como secretos de la función.
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const TENANT = 45, HOSTAL = 50, ZONA = 'America/Santiago';
const ORIGENES = new Set(['https://dimauro.cl', 'https://www.dimauro.cl', 'https://web-production-08dc8838.up.railway.app', 'https://huesped.dimauro.cl']);
const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
const env = (k: string) => Deno.env.get(k) ?? '';
const MODELO_RAPIDO = 'claude-haiku-5-5', MODELO = 'claude-sonnet-5-5';

let secretos: Record<string, string> | null = null;
async function leerSecretos() {
  if (secretos) return secretos;
  const { data, error } = await sb.from('cdm_secretos').select('clave,valor');
  if (error) throw new Error('secretos: ' + error.message);
  secretos = Object.fromEntries((data ?? []).map((r) => [r.clave, r.valor]));
  webpush.setVapidDetails('https://dimauro.cl', secretos.vapid_pub, secretos.vapid_priv);
  return secretos;
}
const cors = (req: Request) => {
  const o = req.headers.get('origin') ?? '';
  return { 'Access-Control-Allow-Origin': ORIGENES.has(o) ? o : 'https://dimauro.cl', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Vary': 'Origin', 'Cache-Control': 'no-store' };
};
const json = (req: Request, status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors(req), 'Content-Type': 'application/json; charset=utf-8' } });
const esUuid = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s);
const hoyChile = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const sumarDias = (f: string, n: number) => new Date(Date.parse(f + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
// Instante UTC de una fecha/hora LOCAL de Chile ("2026-12-05T18:00").
function instanteLocal(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(iso); if (!m) return null;
  const sup = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  const p = new Intl.DateTimeFormat('en-US', { timeZone: ZONA, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(sup));
  const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
  return new Date(sup - (Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - sup));
}
const primerNombre = (n: string) => (String(n ?? '').trim().split(/\s+/)[0] ?? '').replace(/[<>\u0000-\u001f]/g, '').slice(0, 40) || 'Huésped';
async function hash(s: string) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return Array.from(new Uint8Array(b)).slice(0, 10).map((x) => x.toString(16).padStart(2, '0')).join(''); }
const ipDe = (req: Request) => (req.headers.get('x-forwarded-for') ?? 'sin-ip').split(',')[0].trim();
async function limite(clave: string, max: number, ventanaS: number) {
  const { data, error } = await sb.rpc('limite_ritmo_consumir', { p_clave: clave, p_max: max, p_ventana_s: ventanaS });
  return !error && !!data?.ok && !!data.permitido;
}
function bg(p: Promise<unknown>) {
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  const s = p.catch((e) => console.error('[cdm-gestion] bg:', e instanceof Error ? e.message : e));
  if (rt?.waitUntil) rt.waitUntil(s);
}

// ───────────── Push ─────────────
type Aviso = { titulo: string; cuerpo: string; tag: string; urgente?: boolean };
type Destino = 'todos' | 'caja' | 'admin' | { ids: string[] };
async function push(dest: Destino, aviso: Aviso) {
  await leerSecretos();
  const { data: eq } = await sb.from('cdm_equipo').select('id,nivel,prioridad_caja').eq('tenant_id', TENANT).eq('activo', true).not('usuario_id', 'is', null);
  const ids = (eq ?? []).filter((e) => dest === 'todos' || (dest === 'caja' && e.prioridad_caja) || (dest === 'admin' && e.nivel === 'admin') || (typeof dest === 'object' && dest.ids.includes(e.id))).map((e) => e.id);
  if (!ids.length) return 0;
  const { data: subs } = await sb.from('cdm_push').select('endpoint,p256dh,auth_key').in('equipo_id', ids);
  let n = 0;
  await Promise.all((subs ?? []).map(async (s) => {
    try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth_key } }, JSON.stringify({ ...aviso, url: '/equipo/' }), { TTL: 3600, urgency: 'high' }); n++; }
    catch (e) { const c = (e as { statusCode?: number }).statusCode; if (c === 404 || c === 410) await sb.from('cdm_push').delete().eq('endpoint', s.endpoint); }
  }));
  return n;
}

// ───────────── IA (llaves solo en el servidor) ─────────────
const iaDisponible = () => ({ analisis: !!env('ANTHROPIC_API_KEY'), transcripcion: !!(env('OPENAI_API_KEY') || env('ELEVENLABS_API_KEY')) });
async function transcribir(bytes: Uint8Array, mime: string): Promise<string> {
  const ext = mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac') ? 'm4a' : mime.includes('ogg') ? 'ogg' : mime.includes('wav') ? 'wav' : 'webm';
  const fd = new FormData(); fd.append('file', new Blob([bytes], { type: mime }), 'nota.' + ext);
  if (env('OPENAI_API_KEY')) {
    fd.append('model', 'gpt-4o-mini-transcribe'); fd.append('language', 'es');
    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: 'Bearer ' + env('OPENAI_API_KEY') }, body: fd });
    if (!r.ok) throw new Error('transcripcion ' + r.status);
    return String((await r.json()).text ?? '').trim();
  }
  fd.append('model_id', 'scribe_v1'); fd.append('language_code', 'spa');
  const r = await fetch('https://api.elevenlabs.io/v1/speech-to-text', { method: 'POST', headers: { 'xi-api-key': env('ELEVENLABS_API_KEY') }, body: fd });
  if (!r.ok) throw new Error('transcripcion ' + r.status);
  return String((await r.json()).text ?? '').trim();
}
// deno-lint-ignore no-explicit-any
async function claude(modelo: string, system: string, messages: any[], tools: any[], toolChoice?: any, maxTokens = 1500) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: { 'x-api-key': env('ANTHROPIC_API_KEY'), 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: modelo, max_tokens: maxTokens, system, messages, ...(tools.length ? { tools } : {}), ...(toolChoice ? { tool_choice: toolChoice } : {}) }),
  });
  if (!r.ok) throw new Error('claude ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return await r.json();
}
const TIPOS = ['necesidad', 'incidencia', 'sugerencia', 'pendiente', 'tarea', 'consulta'];
async function analizarNota(notaId: string, autor: string, creada: string, texto: string) {
  const sistema = 'Eres el asistente interno de Casa Di Mauro (restaurante y hostal en Licán Ray, Chile). Recibes la transcripción de una nota de voz dejada por una persona del equipo para administración. ' +
    'Resume en una frase y extrae TODAS las cosas accionables, separadas: necesidades (insumos que faltan), incidencias (algo roto o que pasó), sugerencias, pendientes, posibles tareas y consultas de clientes (p.ej. alojamiento para un grupo). ' +
    'No inventes datos. Si menciona una habitación, indica su número en "hab". Prioridad alta solo si hay urgencia, riesgo o un evento próximo.';
  const tool = { name: 'registrar_analisis', description: 'Registra el análisis de la nota', input_schema: { type: 'object', properties: {
    resumen: { type: 'string' }, categoria: { type: 'string', enum: [...TIPOS, 'otro'] }, prioridad: { type: 'string', enum: ['alta', 'normal', 'baja'] },
    items: { type: 'array', items: { type: 'object', properties: { tipo: { type: 'string', enum: TIPOS }, texto: { type: 'string' }, hab: { type: 'integer' }, prioridad: { type: 'string', enum: ['alta', 'normal', 'baja'] } }, required: ['tipo', 'texto'] } } }, required: ['resumen', 'categoria', 'prioridad', 'items'] } };
  const r = await claude(MODELO_RAPIDO, sistema, [{ role: 'user', content: `Autor: ${autor}\nFecha: ${creada}\nTranscripción:\n${texto}` }], [tool], { type: 'tool', name: 'registrar_analisis' }, 1200);
  // deno-lint-ignore no-explicit-any
  const u = (r.content ?? []).find((c: any) => c.type === 'tool_use')?.input;
  if (!u) throw new Error('sin análisis');
  const items = (Array.isArray(u.items) ? u.items : []).slice(0, 12);
  await sb.from('cdm_nota').update({ estado: 'analizada', resumen: String(u.resumen ?? '').slice(0, 400), categoria: u.categoria ?? 'otro', prioridad: u.prioridad ?? 'normal', items }).eq('id', notaId);
  // deno-lint-ignore no-explicit-any
  const filas = items.filter((i: any) => i?.texto).map((i: any) => ({ tenant_id: TENANT, titulo: String(i.texto).slice(0, 200), tipo: TIPOS.includes(i.tipo) ? i.tipo : 'pendiente', prioridad: i.prioridad ?? u.prioridad ?? 'normal', origen_nota_id: notaId, hab: Number.isInteger(i.hab) ? i.hab : null }));
  if (filas.length) await sb.from('cdm_pendiente').insert(filas);
}
async function procesarNota(notaId: string) {
  const { data: n } = await sb.from('cdm_nota').select('id,audio_ruta,mime,creada_en,autor_id,transcripcion').eq('id', notaId).maybeSingle();
  if (!n) return;
  const ia = iaDisponible();
  if (!ia.transcripcion) { await sb.from('cdm_nota').update({ estado: 'sin_ia' }).eq('id', notaId); return; }
  try {
    let texto = n.transcripcion as string | null;
    if (!texto) {
      const { data: f, error } = await sb.storage.from('cdm-notas').download(n.audio_ruta); if (error || !f) throw new Error('audio no disponible');
      texto = await transcribir(new Uint8Array(await f.arrayBuffer()), n.mime);
      await sb.from('cdm_nota').update({ transcripcion: texto, estado: 'transcrita', error: null }).eq('id', notaId);
    }
    if (!texto) { await sb.from('cdm_nota').update({ estado: 'error', error: 'Audio sin voz reconocible' }).eq('id', notaId); return; }
    if (!ia.analisis) return;
    const { data: a } = await sb.from('cdm_equipo').select('nombre').eq('id', n.autor_id).maybeSingle();
    await analizarNota(notaId, a?.nombre ?? '—', new Date(n.creada_en).toLocaleString('es-CL', { timeZone: ZONA }), texto);
  } catch (e) { await sb.from('cdm_nota').update({ estado: 'error', error: (e instanceof Error ? e.message : String(e)).slice(0, 200) }).eq('id', notaId); }
}

// ───────────── Huésped (token de estadía firmado por el sistema de llaveros) ─────────────
async function hmac(secreto: string, dato: string) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secreto), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(dato)));
}
const b64u = (u: Uint8Array) => btoa(String.fromCharCode(...u)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function secretoEstadias(): Promise<string | null> {
  if (env('ESTADIAS_SECRETO').length >= 24) return env('ESTADIAS_SECRETO');
  const m = env('MESAS_SECRETO'); if (m.length < 16) return null;
  return Array.from(await hmac(m, 'estadias-v1')).map((x) => x.toString(16).padStart(2, '0')).join('');
}
async function estadiaDeToken(token: unknown): Promise<{ id: string; hab: number; nombre: string; reserva: number } | null> {
  const sec = await secretoEstadias(); if (!sec || typeof token !== 'string' || token.length > 400) return null;
  const [cuerpo, f, resto] = token.split('.'); if (!cuerpo || !f || resto !== undefined) return null;
  const esperado = b64u(await hmac(sec, 'token:' + cuerpo));
  if (esperado.length !== f.length) return null;
  let d = 0; for (let i = 0; i < f.length; i++) d |= esperado.charCodeAt(i) ^ f.charCodeAt(i);
  if (d !== 0) return null;
  try {
    const p = JSON.parse(atob(cuerpo.replace(/-/g, '+').replace(/_/g, '/'))) as { e?: string; x?: number };
    if (!esUuid(p.e) || typeof p.x !== 'number' || p.x <= Date.now()) return null;
    const { data: e } = await sb.from('huesped_estadias').select('id,habitacion,nombre,reserva_id,estado,valido_desde,valido_hasta').eq('id', p.e).eq('cliente_id', HOSTAL).maybeSingle();
    if (!e || e.estado !== 'activa' || Date.now() >= Date.parse(e.valido_hasta) || Date.now() < Date.parse(e.valido_desde)) return null;
    return { id: e.id, hab: e.habitacion, nombre: e.nombre, reserva: e.reserva_id };
  } catch { return null; }
}
async function huesped(req: Request): Promise<Response> {
  const o = req.headers.get('origin'); if (o && !ORIGENES.has(o)) return json(req, 403, { ok: false, codigo: 'origen' });
  const ip = ipDe(req);
  if (!await limite('cdm:h:ip:' + await hash(ip), 30, 600)) return json(req, 429, { ok: false, codigo: 'demasiadas' });
  let b: { token?: string; mensaje?: string } = {};
  try { b = await req.json(); } catch { return json(req, 400, { ok: false, codigo: 'solicitud' }); }
  const e = await estadiaDeToken(b.token);
  if (!e) return json(req, 401, { ok: false, codigo: 'estadia_no_valida' });
  const mensaje = String(b.mensaje ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300) || null;
  // Una solicitud abierta por estadía: no se duplica.
  const { data: abierta } = await sb.from('cdm_huesped_solicitud').select('id,estado').eq('estadia_id', e.id).in('estado', ['pendiente', 'tomada']).limit(1).maybeSingle();
  if (abierta) return json(req, 200, { ok: true, nuevo: false, estado: abierta.estado });
  const { data: s, error } = await sb.from('cdm_huesped_solicitud').insert({ tenant_id: TENANT, estadia_id: e.id, reserva_id: e.reserva, hab: e.hab, huesped: primerNombre(e.nombre), mensaje }).select('id').single();
  if (error || !s) return json(req, 502, { ok: false, codigo: 'no_registrado' });
  bg(push('caja', { titulo: `Habitación ${String(e.hab).padStart(2, '0')} · ${primerNombre(e.nombre)} solicita contactar al equipo`, cuerpo: mensaje ?? 'Responder por WhatsApp corporativo', tag: 'hsol-' + s.id, urgente: true }));
  return json(req, 200, { ok: true, nuevo: true, estado: 'pendiente' });
}

// ───────────── Equipo ─────────────
type Yo = { id: string; nombre: string; nivel: string; prioridad_caja: boolean };
async function ctxHoy(yo: Yo) {
  const hoy = hoyChile(), manana = sumarDias(hoy, 1);
  const { data: plan } = await sb.rpc('cdm_plan', { p_desde: hoy, p_hasta: manana });
  const { data: rut } = await sb.from('cdm_hab_rutina').select('id,situacion,orden,titulo,detalle').eq('tenant_id', TENANT).eq('activo', true).order('orden');
  const { data: hechos } = await sb.from('cdm_hab_hecho').select('fecha,hab,rutina_id').in('fecha', [hoy, manana]);
  const hs = new Set((hechos ?? []).map((h) => `${h.fecha}|${h.hab}|${h.rutina_id}`));
  const completo = yo.nivel !== 'garzona' || yo.prioridad_caja;
  // deno-lint-ignore no-explicit-any
  const dias = ((plan?.dias ?? []) as any[]).map((d) => ({ fecha: d.fecha, habitaciones: (d.habitaciones as any[]).map((h) => {
    const rutinas = (rut ?? []).filter((r) => r.situacion === h.situacion).map((r) => ({ ...r, hecho: hs.has(`${d.fecha}|${h.hab}|${r.id}`) }));
    const nom = (x: { nombre?: string; personas?: number } | null) => x ? { nombre: completo ? x.nombre : primerNombre(x.nombre ?? ''), personas: x.personas } : null;
    return { hab: h.hab, nombre_hab: h.nombre_hab, situacion: h.situacion, llega: nom(h.llega), sale: nom(h.sale), continua: nom(h.continua), bloqueada_noche: h.bloqueada_noche, motivo_bloqueo: completo ? h.motivo_bloqueo : null, proxima_llegada: h.proxima_llegada, rutinas };
  }) }));
  const ahora = new Date().toISOString();
  const { data: msgs } = await sb.from('cdm_mensaje').select('id,texto,destino_tipo,enviado_en,autor_id,vigente_hasta').eq('tenant_id', TENANT).eq('estado', 'enviado')
    .gt('enviado_en', new Date(Date.now() - 72 * 3600e3).toISOString()).or(`destino_tipo.eq.todos,destino_equipo_id.eq.${yo.id}`).order('enviado_en', { ascending: false }).limit(15);
  const vig = (msgs ?? []).filter((m) => !m.vigente_hasta || m.vigente_hasta > ahora);
  const { data: lect } = vig.length ? await sb.from('cdm_mensaje_lectura').select('mensaje_id,hecho_en').eq('equipo_id', yo.id).in('mensaje_id', vig.map((m) => m.id)) : { data: [] };
  const lm = new Map((lect ?? []).map((l) => [l.mensaje_id, l]));
  const { data: autores } = await sb.from('cdm_equipo').select('id,nombre').eq('tenant_id', TENANT);
  const an = new Map((autores ?? []).map((a) => [a.id, a.nombre]));
  const mensajes = vig.map((m) => ({ id: m.id, texto: m.texto, de: an.get(m.autor_id) ?? 'Administración', enviado_en: m.enviado_en, para: m.destino_tipo, visto: lm.has(m.id), hecho: !!lm.get(m.id)?.hecho_en }));
  const { data: hs2 } = await sb.from('cdm_huesped_solicitud').select('id,hab,huesped,mensaje,estado,creada_en,tomada_por,reserva_id').eq('tenant_id', TENANT).in('estado', ['pendiente', 'tomada']).order('creada_en');
  const caja = yo.prioridad_caja || yo.nivel === 'admin';
  const tels = new Map<number, string>();
  if (caja && hs2?.length) { const { data: rs } = await sb.from('reservas').select('id,telefono').in('id', hs2.map((x) => x.reserva_id).filter(Boolean)); (rs ?? []).forEach((r) => r.telefono && tels.set(r.id, String(r.telefono).replace(/[^\d]/g, ''))); }
  const solicitudes = (hs2 ?? []).map((s) => ({ id: s.id, hab: s.hab, huesped: s.huesped, mensaje: s.mensaje, estado: s.estado, creada_en: s.creada_en, mia: s.tomada_por === yo.id, por: s.tomada_por ? an.get(s.tomada_por) : null, puede_atender: caja, wa: caja && tels.get(s.reserva_id) ? 'https://wa.me/' + tels.get(s.reserva_id) : null }));
  return { ok: true, hoy, dias, mensajes, solicitudes, ahora };
}


// ── Acceso temporal: código de 8 dígitos de un solo uso (15 min) que SOLO administración emite. Sin él, el ingreso normal sigue siendo por correo. ──
async function sha(s: string) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('cdm-acceso:' + s)); return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, '0')).join(''); }
async function canjear(req: Request): Promise<Response> {
  const ip = await hash(ipDe(req));
  if (!await limite('cdm:cj:ip:' + ip, 20, 600)) return json(req, 429, { ok: false, codigo: 'demasiadas' });
  let b: Record<string, unknown> = {}; try { b = await req.json(); } catch { /* */ }
  const email = String(b.email ?? '').trim().toLowerCase(), codigo = String(b.codigo ?? '').replace(/\D/g, '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || codigo.length !== 8) return json(req, 400, { ok: false, codigo: 'datos' });
  if (!await limite('cdm:cj:em:' + await hash(email), 5, 900)) return json(req, 429, { ok: false, codigo: 'demasiadas' });
  const { data: eq } = await sb.from('cdm_equipo').select('id,activo').eq('tenant_id', TENANT).ilike('email', email).maybeSingle();
  const malo = () => json(req, 401, { ok: false, codigo: 'codigo_invalido' });
  if (!eq?.activo) return malo();
  const h = await sha(codigo);
  const { data: a } = await sb.from('cdm_acceso_temp').select('id').eq('equipo_id', eq.id).eq('hash', h).is('usado_en', null).gt('expira_en', new Date().toISOString()).maybeSingle();
  if (!a) return malo();
  const { data: u } = await sb.from('cdm_acceso_temp').update({ usado_en: new Date().toISOString() }).eq('id', a.id).is('usado_en', null).select('id');
  if (!u?.length) return malo();
  const { data: l, error } = await sb.auth.admin.generateLink({ type: 'magiclink', email });
  const th = l?.properties?.hashed_token;
  if (error || !th) return json(req, 502, { ok: false, codigo: 'no_se_pudo' });
  return json(req, 200, { ok: true, token_hash: th });
}

async function equipo(req: Request): Promise<Response> {
  const jwt = (req.headers.get('authorization') ?? '').slice(7);
  const { data: u, error: ue } = await sb.auth.getUser(jwt);
  if (ue || !u?.user?.email) return json(req, 401, { ok: false, codigo: 'sesion_invalida' });
  const { data: yo } = await sb.rpc('cdm_vincular', { p_usuario: u.user.id, p_email: u.user.email, p_tenant: TENANT });
  if (!yo?.ok) return json(req, 403, { ok: false, codigo: 'sin_acceso' });
  const url = new URL(req.url);
  const admin = yo.nivel === 'admin';
  const sinPermiso = () => json(req, 403, { ok: false, codigo: 'sin_permiso' });

  // Nota de voz: el cuerpo ES el audio. La confirmación solo se entrega cuando el archivo ya está guardado y registrado.
  if (url.searchParams.get('accion') === 'nota_subir') {
    if (!await limite('cdm:nota:' + yo.id, 30, 3600)) return json(req, 429, { ok: false, codigo: 'demasiadas' });
    const mime = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!/^audio\/(webm|mp4|x-m4a|m4a|aac|ogg|mpeg|wav|x-wav)$/.test(mime)) return json(req, 415, { ok: false, codigo: 'formato' });
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.length < 800) return json(req, 400, { ok: false, codigo: 'audio_vacio' });
    if (bytes.length > 9_000_000) return json(req, 413, { ok: false, codigo: 'audio_largo' });
    const id = crypto.randomUUID(); const ext = mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac') ? 'm4a' : mime.includes('ogg') ? 'ogg' : mime.includes('wav') ? 'wav' : mime.includes('mpeg') ? 'mp3' : 'webm';
    const ruta = `${hoyChile()}/${id}.${ext}`;
    const { error: ue2 } = await sb.storage.from('cdm-notas').upload(ruta, bytes, { contentType: mime, upsert: false });
    if (ue2) return json(req, 502, { ok: false, codigo: 'no_guardado' });
    const dur = Math.min(600, Math.max(0, parseInt(url.searchParams.get('dur') ?? '0', 10) || 0));
    const { data: n, error: ie } = await sb.from('cdm_nota').insert({ id, tenant_id: TENANT, autor_id: yo.id, audio_ruta: ruta, mime, bytes: bytes.length, duracion_s: dur }).select('id,recibida_en').single();
    if (ie || !n) { await sb.storage.from('cdm-notas').remove([ruta]); return json(req, 502, { ok: false, codigo: 'no_registrado' }); }
    bg((async () => { await push('admin', { titulo: `Nota de ${yo.nombre}`, cuerpo: 'Nueva nota de voz para administración', tag: 'nota-' + id }); await procesarNota(id); })());
    return json(req, 200, { ok: true, id: n.id, recibida_en: n.recibida_en });
  }

  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* sin cuerpo */ }
  const accion = String(b.accion ?? '');
  switch (accion) {
    case 'hoy': return json(req, 200, { ...(await ctxHoy(yo)), ia: admin ? iaDisponible() : undefined });
    case 'hab_hecho': {
      const fecha = String(b.fecha ?? ''), hab = Number(b.hab);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !Number.isInteger(hab) || !esUuid(b.rutina)) return json(req, 400, { ok: false, codigo: 'solicitud' });
      if (b.valor === false) await sb.from('cdm_hab_hecho').delete().eq('fecha', fecha).eq('hab', hab).eq('rutina_id', b.rutina);
      else await sb.from('cdm_hab_hecho').upsert({ fecha, hab, rutina_id: b.rutina, hecho_por: yo.id, hecho_en: new Date().toISOString() });
      return json(req, 200, { ok: true });
    }
    case 'msg_visto': {
      if (!esUuid(b.id)) return json(req, 400, { ok: false, codigo: 'solicitud' });
      const { data: m } = await sb.from('cdm_mensaje').select('id,destino_tipo,destino_equipo_id').eq('id', b.id).eq('estado', 'enviado').maybeSingle();
      if (!m || (m.destino_tipo === 'persona' && m.destino_equipo_id !== yo.id)) return json(req, 404, { ok: false, codigo: 'no_encontrado' });
      await sb.from('cdm_mensaje_lectura').upsert({ mensaje_id: m.id, equipo_id: yo.id, visto_en: new Date().toISOString(), ...(b.hecho ? { hecho_en: new Date().toISOString() } : {}) });
      return json(req, 200, { ok: true });
    }
    case 'hsol_tomar': case 'hsol_resolver': {
      if (!(yo.prioridad_caja || admin) || !esUuid(b.id)) return sinPermiso();
      const { data: s } = await sb.from('cdm_huesped_solicitud').select('id,estado,tomada_por').eq('id', b.id).maybeSingle();
      if (!s) return json(req, 404, { ok: false, codigo: 'no_encontrado' });
      if (accion === 'hsol_tomar') {
        if (s.estado === 'tomada' && s.tomada_por !== yo.id) return json(req, 200, { ok: false, codigo: 'ya_tomada' });
        await sb.from('cdm_huesped_solicitud').update({ estado: 'tomada', tomada_por: yo.id, tomada_en: new Date().toISOString() }).eq('id', s.id).in('estado', ['pendiente', 'tomada']);
      } else await sb.from('cdm_huesped_solicitud').update({ estado: 'resuelta', resuelta_en: new Date().toISOString(), tomada_por: s.tomada_por ?? yo.id }).eq('id', s.id);
      return json(req, 200, { ok: true });
    }
    case 'msg_enviar': {
      if (yo.nivel === 'garzona') return sinPermiso();
      const texto = String(b.texto ?? '').trim().slice(0, 600); if (!texto) return json(req, 400, { ok: false, codigo: 'solicitud' });
      const para = esUuid(b.para) ? b.para : null;
      const cuando = typeof b.cuando === 'string' && b.cuando ? instanteLocal(b.cuando) : null;
      return json(req, 200, await crearMensaje(yo.id, texto, para, cuando, 'manual'));
    }
    default: break;
  }
  if (!admin) return sinPermiso();
  return await adminAcciones(req, accion, b, yo);
}

async function crearMensaje(autor: string, texto: string, para: string | null, cuando: Date | null, origen: string) {
  const ahora = new Date(); const prog = cuando && cuando.getTime() > ahora.getTime() + 30000 ? cuando : ahora;
  const { data: m, error } = await sb.from('cdm_mensaje').insert({ tenant_id: TENANT, autor_id: autor, texto, destino_tipo: para ? 'persona' : 'todos', destino_equipo_id: para, programado_para: prog.toISOString(), origen, vigente_hasta: new Date(prog.getTime() + 48 * 3600e3).toISOString(), estado: 'programado' }).select('id').single();
  if (error || !m) return { ok: false, codigo: 'no_registrado' };
  if (prog === ahora) await despachar(m.id);
  return { ok: true, id: m.id, programado: prog !== ahora, para_cuando: prog.toISOString() };
}
async function despachar(id: string) {
  const { data: m } = await sb.from('cdm_mensaje').update({ estado: 'enviado', enviado_en: new Date().toISOString() }).eq('id', id).eq('estado', 'programado').select('id,texto,destino_tipo,destino_equipo_id,autor_id').maybeSingle();
  if (!m) return;
  const { data: a } = await sb.from('cdm_equipo').select('nombre').eq('id', m.autor_id).maybeSingle();
  bg(push(m.destino_tipo === 'todos' ? 'todos' : { ids: [m.destino_equipo_id] }, { titulo: `Indicación de ${a?.nombre ?? 'administración'}`, cuerpo: m.texto, tag: 'msg-' + m.id, urgente: true }));
}

async function contextoIA() {
  const hoy = hoyChile();
  const { data: plan } = await sb.rpc('cdm_plan', { p_desde: hoy, p_hasta: sumarDias(hoy, 6) });
  // deno-lint-ignore no-explicit-any
  const sem = ((plan?.dias ?? []) as any[]).map((d) => ({ fecha: d.fecha, movimiento: (d.habitaciones as any[]).filter((h) => h.situacion !== 'disponible').map((h) => `hab ${h.hab}: ${h.situacion}${h.llega ? ' llega ' + h.llega.nombre + ' (' + h.llega.personas + ' pers.)' : ''}${h.sale ? ' sale ' + h.sale.nombre : ''}`) }));
  const { data: res } = await sb.from('reservas').select('id,estado,fecha_entrada,fecha_salida,num_personas,nombre_huesped,unidad_id').eq('cliente_id', HOSTAL).in('estado', ['confirmada', 'check_in', 'pendiente']).gte('fecha_salida', hoy).order('fecha_entrada').limit(40);
  const { data: unis } = await sb.from('unidades').select('id,numero').eq('cliente_id', HOSTAL);
  const um = new Map((unis ?? []).map((u) => [u.id, u.numero]));
  const { data: notas } = await sb.from('cdm_nota').select('creada_en,autor_id,resumen,transcripcion,categoria,prioridad').gte('creada_en', new Date(Date.now() - 72 * 3600e3).toISOString()).order('creada_en', { ascending: false }).limit(25);
  const { data: pend } = await sb.from('cdm_pendiente').select('titulo,tipo,estado,prioridad,hab,vence').eq('estado', 'abierto').order('creado_en', { ascending: false }).limit(40);
  const { data: eq } = await sb.from('cdm_equipo').select('id,nombre,nivel,prioridad_caja').eq('tenant_id', TENANT).eq('activo', true);
  const nm = new Map((eq ?? []).map((e) => [e.id, e.nombre]));
  return { hoy, equipo: (eq ?? []).map((e) => ({ id: e.id, nombre: e.nombre, nivel: e.nivel, caja: e.prioridad_caja })), semana: sem,
    reservas: (res ?? []).map((r) => ({ hab: um.get(r.unidad_id), estado: r.estado, entrada: r.fecha_entrada, salida: r.fecha_salida, personas: r.num_personas, nombre: r.nombre_huesped })),
    notas: (notas ?? []).map((n) => ({ fecha: n.creada_en, autor: nm.get(n.autor_id), texto: (n.resumen || n.transcripcion || '(sin transcribir)'), categoria: n.categoria, prioridad: n.prioridad })), pendientes: pend ?? [] };
}

// deno-lint-ignore no-explicit-any
async function adminAcciones(req: Request, accion: string, b: Record<string, any>, yo: Yo): Promise<Response> {
  switch (accion) {
    case 'admin': {
      const hoy = hoyChile();
      const { data: notas } = await sb.from('cdm_nota').select('id,autor_id,creada_en,recibida_en,duracion_s,estado,transcripcion,resumen,categoria,prioridad,items,error,revisada_en').order('creada_en', { ascending: false }).limit(40);
      const { data: pend } = await sb.from('cdm_pendiente').select('*').in('estado', ['abierto']).order('creado_en', { ascending: false }).limit(80);
      const { data: eq } = await sb.from('cdm_equipo').select('id,nombre,nivel,prioridad_caja,activo').eq('tenant_id', TENANT).order('nombre');
      const { data: msgs } = await sb.from('cdm_mensaje').select('id,texto,destino_tipo,destino_equipo_id,programado_para,enviado_en,estado,origen').eq('tenant_id', TENANT).order('creado_en', { ascending: false }).limit(25);
      const { data: lect } = msgs?.length ? await sb.from('cdm_mensaje_lectura').select('mensaje_id,equipo_id,hecho_en').in('mensaje_id', msgs.map((m) => m.id)) : { data: [] };
      const { data: rut } = await sb.from('cdm_hab_rutina').select('*').eq('tenant_id', TENANT).order('situacion').order('orden');
      const { data: res } = await sb.from('reservas').select('id,estado,fecha_entrada,fecha_salida,num_personas,nombre_huesped,telefono,origen,unidad_id').eq('cliente_id', HOSTAL).gte('fecha_salida', sumarDias(hoy, -1)).order('fecha_entrada').limit(80);
      const { data: unis } = await sb.from('unidades').select('id,numero,nombre,estado').eq('cliente_id', HOSTAL);
      const um = new Map((unis ?? []).map((u) => [u.id, u.numero]));
      const { data: cier } = await sb.from('unidad_cierres').select('id,unidad_id,primera_noche,ultima_noche,motivo').eq('cliente_id', HOSTAL).is('anulado_en', null).gte('ultima_noche', hoy).order('primera_noche').limit(40);
      return json(req, 200, { ok: true, hoy, ia: iaDisponible(), equipo: eq, notas, pendientes: pend, mensajes: (msgs ?? []).map((m) => ({ ...m, lecturas: (lect ?? []).filter((l) => l.mensaje_id === m.id) })), rutinas: rut,
        reservas: (res ?? []).map((r) => ({ id: r.id, hab: um.get(r.unidad_id), estado: r.estado, entrada: r.fecha_entrada, salida: r.fecha_salida, personas: r.num_personas, nombre: r.nombre_huesped, telefono: r.telefono, origen: r.origen })),
        habitaciones: (unis ?? []).filter((u) => u.estado !== 'inactiva').map((u) => ({ id: u.id, numero: Number(u.numero), nombre: u.nombre })).sort((a, c) => a.numero - c.numero),
        cierres: (cier ?? []).map((c) => ({ id: c.id, hab: um.get(c.unidad_id), desde: c.primera_noche, hasta: c.ultima_noche, motivo: c.motivo })) });
    }
    case 'acceso_emitir': {
      if (!esUuid(b.equipo_id)) return json(req, 400, { ok: false, codigo: 'solicitud' });
      const { data: e } = await sb.from('cdm_equipo').select('id,nombre,email,activo').eq('id', b.equipo_id).eq('tenant_id', TENANT).maybeSingle();
      if (!e?.activo) return json(req, 404, { ok: false, codigo: 'no_encontrado' });
      const n = new Uint32Array(1); crypto.getRandomValues(n); const codigo = String(n[0] % 100000000).padStart(8, '0');
      await sb.from('cdm_acceso_temp').delete().eq('equipo_id', e.id).is('usado_en', null);
      const expira = new Date(Date.now() + 15 * 60000);
      const { error } = await sb.from('cdm_acceso_temp').insert({ equipo_id: e.id, hash: await sha(codigo), expira_en: expira.toISOString(), creado_por: yo.id });
      if (error) return json(req, 500, { ok: false, codigo: 'error' });
      return json(req, 200, { ok: true, codigo, para: e.nombre, expira_en: expira.toISOString() });
    }
    case 'nota_audio': {
      if (!esUuid(b.id)) return json(req, 400, { ok: false, codigo: 'solicitud' });
      const { data: n } = await sb.from('cdm_nota').select('audio_ruta').eq('id', b.id).maybeSingle(); if (!n) return json(req, 404, { ok: false, codigo: 'no_encontrado' });
      const { data: f } = await sb.storage.from('cdm-notas').createSignedUrl(n.audio_ruta, 300);
      await sb.from('cdm_nota').update({ revisada_en: new Date().toISOString(), revisada_por: yo.id }).eq('id', b.id).is('revisada_en', null);
      return json(req, f ? 200 : 502, { ok: !!f, url: f?.signedUrl });
    }
    case 'nota_reprocesar': { if (!esUuid(b.id)) return json(req, 400, { ok: false, codigo: 'solicitud' }); await sb.from('cdm_nota').update({ estado: 'recibida', error: null }).eq('id', b.id); bg(procesarNota(b.id)); return json(req, 200, { ok: true }); }
    case 'pend_estado': {
      if (!esUuid(b.id) || !['abierto', 'hecho', 'descartado'].includes(b.estado)) return json(req, 400, { ok: false, codigo: 'solicitud' });
      await sb.from('cdm_pendiente').update({ estado: b.estado, cerrado_en: b.estado === 'abierto' ? null : new Date().toISOString() }).eq('id', b.id); return json(req, 200, { ok: true });
    }
    case 'pend_crear': {
      const t = String(b.titulo ?? '').trim().slice(0, 200); if (!t) return json(req, 400, { ok: false, codigo: 'solicitud' });
      await sb.from('cdm_pendiente').insert({ tenant_id: TENANT, titulo: t, tipo: TIPOS.includes(b.tipo) ? b.tipo : 'tarea', prioridad: ['alta', 'normal', 'baja'].includes(b.prioridad) ? b.prioridad : 'normal' }); return json(req, 200, { ok: true });
    }
    case 'rutina_guardar': {
      const sit = String(b.situacion ?? ''); const titulo = String(b.titulo ?? '').trim().slice(0, 120);
      if (!['solo_checkin', 'solo_checkout', 'checkout_checkin', 'continua', 'disponible', 'bloqueada'].includes(sit) || !titulo) return json(req, 400, { ok: false, codigo: 'solicitud' });
      const fila = { tenant_id: TENANT, situacion: sit, titulo, detalle: b.detalle ? String(b.detalle).slice(0, 400) : null, orden: Number.isInteger(b.orden) ? b.orden : 50, activo: b.activo !== false };
      const r = esUuid(b.id) ? await sb.from('cdm_hab_rutina').update(fila).eq('id', b.id) : await sb.from('cdm_hab_rutina').insert(fila);
      return json(req, r.error ? 400 : 200, { ok: !r.error });
    }
    case 'reserva_crear': {
      // Carga de reservas por la vía oficial del alojamiento (bloqueo, solapes y trazabilidad ya resueltos en la base).
      const hab = Number(b.hab); const { data: u } = await sb.from('unidades').select('id').eq('cliente_id', HOSTAL).eq('numero', String(hab)).neq('estado', 'inactiva').maybeSingle();
      if (!u || !/^\d{4}-\d{2}-\d{2}$/.test(b.entrada) || !/^\d{4}-\d{2}-\d{2}$/.test(b.salida)) return json(req, 400, { ok: false, codigo: 'datos_invalidos' });
      const { data, error } = await sb.rpc('reservar_estadia', { p_cliente_id: HOSTAL, p_entrada: b.entrada, p_salida: b.salida, p_personas: Number(b.personas) || 1, p_nombre: String(b.nombre ?? '').trim(), p_telefono: String(b.telefono ?? '').trim() || 'sin-telefono', p_origen: 'backoffice', p_clave_idempotencia: `cdm-${crypto.randomUUID()}`, p_unidad_id: u.id });
      if (error) return json(req, 502, { ok: false, codigo: 'no_disponible' });
      return json(req, 200, data?.ok === false ? { ok: false, codigo: data.codigo } : { ok: true, reserva: data });
    }
    case 'cierre_crear': {
      const hab = Number(b.hab); const { data: u } = await sb.from('unidades').select('id').eq('cliente_id', HOSTAL).eq('numero', String(hab)).maybeSingle();
      if (!u || !/^\d{4}-\d{2}-\d{2}$/.test(b.desde) || !/^\d{4}-\d{2}-\d{2}$/.test(b.hasta)) return json(req, 400, { ok: false, codigo: 'datos_invalidos' });
      const { data, error } = await sb.rpc('unidad_cerrar_noches', { p_cliente_id: HOSTAL, p_unidad_id: u.id, p_primera_noche: b.desde, p_ultima_noche: b.hasta, p_motivo: String(b.motivo ?? 'Bloqueo interno').slice(0, 200), p_origen: 'backoffice', p_clave_idempotencia: `cdm-${crypto.randomUUID()}` });
      if (error) return json(req, 502, { ok: false, codigo: 'no_disponible' });
      return json(req, 200, data?.ok === false ? { ok: false, codigo: data.codigo } : { ok: true });
    }
    case 'resumen_dia': {
      const c = await contextoIA(); const hoy = c.hoy;
      const { data: hs } = await sb.from('cdm_huesped_solicitud').select('id').in('estado', ['pendiente', 'tomada']);
      const d0 = c.semana[0]?.movimiento ?? []; const d1 = c.semana[1]?.movimiento ?? [];
      const base = [`Resumen · ${hoy}`, `Hoy en alojamiento: ${d0.length ? d0.join(' · ') : 'sin movimientos'}`, `Mañana: ${d1.length ? d1.join(' · ') : 'sin movimientos'}`,
        `Notas del equipo (72 h): ${c.notas.length}`, `Pendientes abiertos: ${c.pendientes.length}`, `Solicitudes de huéspedes abiertas: ${hs?.length ?? 0}`].join('\n');
      if (!iaDisponible().analisis) return json(req, 200, { ok: true, resumen: base, ia: false });
      const r = await claude(MODELO, 'Eres el asistente interno de Carola, administradora de Casa Di Mauro. Redacta un resumen diario breve y claro en español de Chile (máx. 12 líneas): novedades, lo urgente, lo que se viene en alojamiento y qué conviene anticipar. Usa solo los datos entregados; no inventes.', [{ role: 'user', content: JSON.stringify(c) }], [], undefined, 900);
      // deno-lint-ignore no-explicit-any
      const t = (r.content ?? []).filter((x: any) => x.type === 'text').map((x: any) => x.text).join('\n').trim();
      return json(req, 200, { ok: true, resumen: t || base, ia: true });
    }
    case 'asistente': {
      if (!iaDisponible().analisis) return json(req, 200, { ok: false, codigo: 'ia_no_configurada' });
      const msg = String(b.mensaje ?? '').trim().slice(0, 1500); if (!msg) return json(req, 400, { ok: false, codigo: 'solicitud' });
      if (!await limite('cdm:ia:' + yo.id, 60, 3600)) return json(req, 429, { ok: false, codigo: 'demasiadas' });
      const c = await contextoIA();
      const sistema = 'Eres el asistente interno de Carola, administradora de Casa Di Mauro (restaurante y hostal, Licán Ray). Hablas español de Chile, breve y concreto. ' +
        'Respondes con los datos entregados en el contexto (reservas, planificación, notas del equipo, pendientes); si algo no está, dilo, no inventes reservas ni datos. ' +
        'Cuando Carola dicte una instrucción o pida un recordatorio, NO la envíes: usa la herramienta correspondiente para PREPARAR la acción; ella la confirmará. ' +
        'Para dirigirte a una persona usa su id exacto de "equipo"; para todos, omite "para". "cuando" va en hora de Chile (YYYY-MM-DDTHH:MM) solo si pide programarla; si no, envío inmediato. ' +
        'Redacta el texto de la instrucción en segunda persona, claro y completo (ej.: "Noe, mañana tenemos un grupo de 30 personas a las 19:00"). Hoy es ' + c.hoy + '.\n\nCONTEXTO:\n' + JSON.stringify(c);
      const tools = [
        { name: 'proponer_mensaje', description: 'Prepara una instrucción o recordatorio para una persona o todo el equipo (se mostrará en su aplicación).', input_schema: { type: 'object', properties: { texto: { type: 'string' }, para: { type: 'string', description: 'id de equipo; omitir = todo el equipo' }, para_nombre: { type: 'string' }, cuando: { type: 'string' } }, required: ['texto'] } },
        { name: 'proponer_pendiente', description: 'Prepara un pendiente/tarea en la bitácora.', input_schema: { type: 'object', properties: { titulo: { type: 'string' }, tipo: { type: 'string', enum: TIPOS }, prioridad: { type: 'string', enum: ['alta', 'normal', 'baja'] } }, required: ['titulo'] } },
      ];
      // deno-lint-ignore no-explicit-any
      const hist: any[] = (Array.isArray(b.historial) ? b.historial : []).slice(-8).filter((m: any) => (m?.rol === 'user' || m?.rol === 'assistant') && typeof m.texto === 'string' && m.texto).map((m: any) => ({ role: m.rol, content: m.texto.slice(0, 1500) }));
      while (hist.length && hist[0].role !== 'user') hist.shift();
      const r = await claude(MODELO, sistema, [...hist, { role: 'user', content: msg }], tools, undefined, 1500);
      // deno-lint-ignore no-explicit-any
      const partes: any[] = r.content ?? [];
      const texto = partes.filter((x) => x.type === 'text').map((x) => x.text).join('\n').trim();
      const ids = new Set(c.equipo.map((e) => e.id));
      const propuestas = [];
      for (const p of partes.filter((x) => x.type === 'tool_use')) {
        const i = p.input ?? {};
        if (p.name === 'proponer_mensaje' && i.texto) {
          const para = ids.has(i.para) ? i.para : null; const cuando = i.cuando ? instanteLocal(String(i.cuando)) : null;
          const pl = { texto: String(i.texto).slice(0, 600), para, para_nombre: para ? c.equipo.find((e) => e.id === para)?.nombre : 'Todo el equipo', cuando: cuando?.toISOString() ?? null };
          const { data: pr } = await sb.from('cdm_propuesta').insert({ autor_id: yo.id, tipo: cuando ? 'recordatorio' : 'mensaje', payload: pl }).select('id').single();
          if (pr) propuestas.push({ id: pr.id, tipo: cuando ? 'recordatorio' : 'mensaje', ...pl, cuando_texto: cuando ? cuando.toLocaleString('es-CL', { timeZone: ZONA, dateStyle: 'full', timeStyle: 'short' }) : null });
        } else if (p.name === 'proponer_pendiente' && i.titulo) {
          const pl = { titulo: String(i.titulo).slice(0, 200), tipo: TIPOS.includes(i.tipo) ? i.tipo : 'tarea', prioridad: i.prioridad ?? 'normal' };
          const { data: pr } = await sb.from('cdm_propuesta').insert({ autor_id: yo.id, tipo: 'pendiente', payload: pl }).select('id').single();
          if (pr) propuestas.push({ id: pr.id, tipo: 'pendiente', ...pl });
        }
      }
      return json(req, 200, { ok: true, respuesta: texto || (propuestas.length ? 'Preparé esto para que lo confirmes:' : 'Listo.'), propuestas });
    }
    case 'propuesta_confirmar': case 'propuesta_descartar': {
      if (!esUuid(b.id)) return json(req, 400, { ok: false, codigo: 'solicitud' });
      const { data: p } = await sb.from('cdm_propuesta').update({ estado: accion === 'propuesta_confirmar' ? 'confirmada' : 'descartada', resuelta_en: new Date().toISOString() }).eq('id', b.id).eq('autor_id', yo.id).eq('estado', 'propuesta').select('tipo,payload').maybeSingle();
      if (!p) return json(req, 404, { ok: false, codigo: 'no_encontrado' });
      if (accion === 'propuesta_descartar') return json(req, 200, { ok: true });
      if (p.tipo === 'pendiente') { await sb.from('cdm_pendiente').insert({ tenant_id: TENANT, titulo: p.payload.titulo, tipo: p.payload.tipo, prioridad: p.payload.prioridad }); return json(req, 200, { ok: true }); }
      const r = await crearMensaje(yo.id, p.payload.texto, p.payload.para ?? null, p.payload.cuando ? new Date(p.payload.cuando) : null, 'asistente');
      if (!r.ok) await sb.from('cdm_propuesta').update({ estado: 'error' }).eq('id', b.id);
      return json(req, 200, r);
    }
    default: return json(req, 400, { ok: false, codigo: 'accion' });
  }
}

async function tick(req: Request): Promise<Response> {
  const s = await leerSecretos();
  if (req.headers.get('x-cdm-tick') !== s.tick) return json(req, 401, { ok: false });
  const { data } = await sb.from('cdm_mensaje').select('id').eq('estado', 'programado').lte('programado_para', new Date().toISOString()).limit(20);
  for (const m of data ?? []) await despachar(m.id);
  return json(req, 200, { ok: true, enviados: (data ?? []).length });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  try {
    const url = new URL(req.url); const op = url.searchParams.get('op');
    if (req.method !== 'POST') return json(req, 405, { ok: false });
    if (op === 'tick') return await tick(req);
    if (op === 'huesped') return await huesped(req);
    if (op === 'canjear') return await canjear(req);
    if (req.headers.get('authorization')?.startsWith('Bearer ')) return await equipo(req);
    return json(req, 401, { ok: false, codigo: 'sin_sesion' });
  } catch (e) {
    console.error('[cdm-gestion] error:', e instanceof Error ? e.message : e);
    return json(req, 500, { ok: false, codigo: 'error' });
  }
});
