// CASA DI MAURO — GESTIÓN DE MESAS · API (Supabase Edge Function `cdm-mesas`)
// Sistema independiente de Atiende/Rayen: sin IA, sin conversación. Solo llamados de mesa ↔ equipo.
// - Público (cliente, QR): GET ?mesa=05&k=<clave> · POST {accion:'atencion'|'cuenta', mesa, k}. Sin credenciales en el navegador.
// - Equipo (PWA): POST con Authorization: Bearer <sesión del equipo>. Acceso por lista cdm_equipo (correo habilitado).
// - Programador: POST ?op=tick con cabecera x-cdm-tick (cada 10 s por pg_cron): reavisos y limpieza.
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const TENANT = 45;
const MESA_RE = /^(0[1-9]|1[0-9]|20)$/;
const CLAVE_RE = /^[0-9a-f]{20}$/;
const ORIGENES = new Set(['https://dimauro.cl', 'https://www.dimauro.cl', 'https://web-production-08dc8838.up.railway.app']);

const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });

let secretos: Record<string, string> | null = null;
async function leerSecretos() {
  if (secretos) return secretos;
  const { data, error } = await sb.from('cdm_secretos').select('clave,valor');
  if (error) throw new Error('secretos: ' + error.message);
  secretos = Object.fromEntries((data ?? []).map((r) => [r.clave, r.valor]));
  webpush.setVapidDetails('https://dimauro.cl', secretos.vapid_pub, secretos.vapid_priv);
  return secretos;
}

function cors(req: Request): Record<string, string> {
  const o = req.headers.get('origin') ?? '';
  return {
    'Access-Control-Allow-Origin': ORIGENES.has(o) ? o : 'https://dimauro.cl',
    'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Vary': 'Origin',
    'Cache-Control': 'no-store',
  };
}
function json(req: Request, status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors(req), 'Content-Type': 'application/json; charset=utf-8' } });
}

async function hash(s: string) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(b)).slice(0, 10).map((x) => x.toString(16).padStart(2, '0')).join('');
}
function ipDe(req: Request) {
  return (req.headers.get('x-forwarded-for') ?? req.headers.get('cf-connecting-ip') ?? 'sin-ip').split(',')[0].trim();
}
// Consulta de estado (solo lectura): tope barato en memoria por IP.
const memo = new Map<string, { n: number; t: number }>();
function topeMemoria(ip: string, max: number) {
  const ahora = Date.now(); const e = memo.get(ip);
  if (!e || ahora - e.t > 60_000) { memo.set(ip, { n: 1, t: ahora }); return true; }
  e.n++; return e.n <= max;
}
async function limite(clave: string, max: number, ventanaS: number) {
  const { data, error } = await sb.rpc('limite_ritmo_consumir', { p_clave: clave, p_max: max, p_ventana_s: ventanaS });
  if (error || !data?.ok) return { permitido: false, error: true as const };
  return { permitido: !!data.permitido, error: false as const, reintentar: data.reintentar_en_s as number };
}

// Una mesa solo se reconoce con su número Y su clave individual (la que va en el QR). La clave nunca se devuelve al navegador.
async function resolverMesa(codigo: string, clave: string): Promise<{ token: string; sector: string } | null> {
  if (!MESA_RE.test(codigo) || !CLAVE_RE.test(clave)) return null;
  const { data: c } = await sb.from('cdm_mesa_clave').select('mesa_id').eq('tenant_id', TENANT).eq('clave', clave).maybeSingle();
  if (!c) return null;
  const { data: m } = await sb.from('sala_mesas').select('codigo,qr_token,sector_id').eq('id', c.mesa_id).eq('tenant_id', TENANT).eq('activo', true).maybeSingle();
  if (!m || m.codigo !== codigo) return null;
  const { data: sec } = await sb.from('sala_sectores').select('nombre').eq('id', m.sector_id).eq('tenant_id', TENANT).maybeSingle();
  return { token: m.qr_token, sector: sec?.nombre ?? '' };
}
// Intentos con clave inválida: tope por IP para frenar adivinación.
async function claveInvalida(req: Request, ip: string) {
  const r = await limite('cdm:mal:' + await hash(ip), 20, 600);
  return r.permitido ? json(req, 404, { ok: false, codigo: 'mesa_no_valida' }) : json(req, 429, { ok: false, codigo: 'demasiadas' });
}

// ───────────────────────────── Push ─────────────────────────────
type Aviso = { titulo: string; cuerpo: string; tag: string; urgente?: boolean };
async function enviarPush(destinatarios: 'todos' | 'caja' | 'sin_caja', aviso: Aviso, soloEquipoId?: string) {
  await leerSecretos();
  let q = sb.from('cdm_equipo').select('id, prioridad_caja').eq('tenant_id', TENANT).eq('activo', true).not('usuario_id', 'is', null);
  if (soloEquipoId) q = q.eq('id', soloEquipoId);
  const { data: eq } = await q;
  const ids = (eq ?? []).filter((e) => destinatarios === 'todos' || (destinatarios === 'caja') === e.prioridad_caja).map((e) => e.id);
  if (ids.length === 0) return { enviados: 0, fallidos: 0, dispositivos: 0 };
  const { data: subs } = await sb.from('cdm_push').select('endpoint,p256dh,auth_key').in('equipo_id', ids);
  let enviados = 0, fallidos = 0;
  await Promise.all((subs ?? []).map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth_key } },
        JSON.stringify({ ...aviso, url: '/equipo/' }), { TTL: 120, urgency: 'high' });
      enviados++;
    } catch (e) {
      fallidos++;
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await sb.from('cdm_push').delete().eq('endpoint', s.endpoint);
    }
  }));
  return { enviados, fallidos, dispositivos: (subs ?? []).length };
}
async function hayDispositivos(soloCaja: boolean) {
  const { data: eq } = await sb.from('cdm_equipo').select('id').eq('tenant_id', TENANT).eq('activo', true).not('usuario_id', 'is', null).eq('prioridad_caja', soloCaja);
  const ids = (eq ?? []).map((e) => e.id);
  if (!ids.length) return false;
  const { count } = await sb.from('cdm_push').select('endpoint', { count: 'exact', head: true }).in('equipo_id', ids);
  return (count ?? 0) > 0;
}
function bg(p: Promise<unknown>) {
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  const seguro = p.catch((e) => console.error('[cdm-mesas] push:', e instanceof Error ? e.message : e));
  if (rt?.waitUntil) rt.waitUntil(seguro);
}

// ───────────────────────────── Cliente (público) ─────────────────────────────
async function cliente(req: Request, url: URL): Promise<Response> {
  const origen = req.headers.get('origin');
  if (origen && !ORIGENES.has(origen)) return json(req, 403, { ok: false, codigo: 'origen' });
  const ip = ipDe(req);

  if (req.method === 'GET') {
    if (!topeMemoria(ip, 240)) return json(req, 429, { ok: false, codigo: 'demasiadas' });
    const mesa = url.searchParams.get('mesa') ?? '';
    const r = await resolverMesa(mesa, url.searchParams.get('k') ?? '');
    if (!r) return await claveInvalida(req, ip);
    if (url.searchParams.get('vista') === 'wifi') {
      const { data: entrada, error: wifiError } = await sb.from('cdm_secretos').select('valor').eq('clave', 'wifi_restaurante').maybeSingle();
      if (wifiError || !entrada?.valor) return json(req, 503, { ok: false, codigo: 'wifi_no_disponible' });
      try {
        const wifi = JSON.parse(entrada.valor);
        if (typeof wifi.red !== 'string' || !wifi.red || typeof wifi.clave !== 'string' || !wifi.clave) return json(req, 503, { ok: false, codigo: 'wifi_no_disponible' });
        return json(req, 200, { ok: true, red: wifi.red, clave: wifi.clave });
      } catch {
        return json(req, 503, { ok: false, codigo: 'wifi_no_disponible' });
      }
    }
    const { data, error } = await sb.rpc('sala_cliente_resolver', { p_token: r.token });
    if (error || !data?.ok) return json(req, 502, { ok: false, codigo: 'no_disponible' });
    return json(req, 200, { ok: true, mesa, sector: r.sector, llamados: data.llamados ?? [] });
  }

  let body: { accion?: string; mesa?: string; k?: string } = {};
  try { body = await req.json(); } catch { return json(req, 400, { ok: false, codigo: 'solicitud' }); }
  const accion = body.accion; const mesa = String(body.mesa ?? '');
  if (accion !== 'atencion' && accion !== 'cuenta') return json(req, 400, { ok: false, codigo: 'accion' });
  const r = await resolverMesa(mesa, String(body.k ?? ''));
  if (!r) return await claveInvalida(req, ip);
  const token = r.token;

  const porIp = await limite('cdm:ip:' + await hash(ip), 40, 600);
  const porMesa = await limite('cdm:mesa:' + mesa, 30, 600);
  if (porIp.error || porMesa.error) return json(req, 503, { ok: false, codigo: 'no_disponible' });
  if (!porIp.permitido || !porMesa.permitido) return json(req, 429, { ok: false, codigo: 'demasiadas' });

  const { data, error } = await sb.rpc('sala_cliente_llamar', { p_token: token, p_motivo: accion });
  if (error || !data?.ok) { console.error('[cdm-mesas] llamar falló', error?.message, data?.codigo); return json(req, 502, { ok: false, codigo: 'no_registrado' }); }

  if (data.nuevo) {
    const nombre = `Mesa ${mesa} · ${r.sector}`;
    if (accion === 'atencion') {
      bg(enviarPush('todos', { titulo: `${nombre} · Solicita atención`, cuerpo: 'Toca para tomar el llamado', tag: 'llamado-' + data.llamado_id, urgente: true }));
    } else {
      // Cuenta: primero Carola y Noelia (caja). Si ninguna tiene el aviso activado en un dispositivo, avisa a todo el equipo de inmediato.
      bg((async () => {
        if (await hayDispositivos(true)) await enviarPush('caja', { titulo: `${nombre} · Solicita su cuenta`, cuerpo: 'Prioridad de caja', tag: 'llamado-' + data.llamado_id, urgente: true });
        else await enviarPush('todos', { titulo: `${nombre} · Solicita su cuenta`, cuerpo: 'Toca para tomar el llamado', tag: 'llamado-' + data.llamado_id, urgente: true });
      })());
    }
  }
  return json(req, 200, { ok: true, nuevo: !!data.nuevo });
}

// ───────────────────────────── Equipo (PWA) ─────────────────────────────
async function equipo(req: Request): Promise<Response> {
  const auth = req.headers.get('authorization') ?? '';
  const jwt = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!jwt) return json(req, 401, { ok: false, codigo: 'sin_sesion' });
  const { data: u, error: ue } = await sb.auth.getUser(jwt);
  if (ue || !u?.user?.email) return json(req, 401, { ok: false, codigo: 'sesion_invalida' });
  const { data: yo } = await sb.rpc('cdm_vincular', { p_usuario: u.user.id, p_email: u.user.email, p_tenant: TENANT });
  if (!yo?.ok) return json(req, 403, { ok: false, codigo: 'sin_acceso' });
  const actor = u.user.id;

  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* sin cuerpo */ }
  const accion = String(b.accion ?? '');
  const esUuid = (s: unknown) => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s);

  const config = async () => (await sb.from('cdm_config').select('plazo_cuenta_s,reaviso_atencion_s').eq('tenant_id', TENANT).maybeSingle()).data ?? { plazo_cuenta_s: 60, reaviso_atencion_s: 90 };

  switch (accion) {
    case 'yo': {
      const s = await leerSecretos();
      return json(req, 200, { ok: true, yo, vapid: s.vapid_pub, config: await config() });
    }
    case 'panel': {
      const { data, error } = await sb.rpc('cdm_panel', { p_actor: actor, p_tenant: TENANT });
      if (error || !data?.ok) return json(req, 502, { ok: false, codigo: 'no_disponible' });
      return json(req, 200, { ...data, config: await config() });
    }
    case 'tomar': case 'resolver': {
      if (!esUuid(b.llamado)) return json(req, 400, { ok: false, codigo: 'solicitud' });
      const { data, error } = await sb.rpc(accion === 'tomar' ? 'cdm_tomar' : 'cdm_resolver', { p_actor: actor, p_tenant: TENANT, p_llamado: b.llamado });
      if (error) return json(req, 502, { ok: false, codigo: 'no_disponible' });
      return json(req, 200, data);
    }
    case 'cerrar': {
      if (!esUuid(b.sesion)) return json(req, 400, { ok: false, codigo: 'solicitud' });
      const { data, error } = await sb.rpc('cdm_cerrar', { p_actor: actor, p_tenant: TENANT, p_sesion: b.sesion });
      if (error) return json(req, 502, { ok: false, codigo: 'no_disponible' });
      return json(req, 200, data);
    }
    case 'push_alta': {
      const s = b.suscripcion as { endpoint?: string; keys?: { p256dh?: string; auth?: string } } | undefined;
      if (!s?.endpoint || !s.keys?.p256dh || !s.keys?.auth || !s.endpoint.startsWith('https://')) return json(req, 400, { ok: false, codigo: 'solicitud' });
      const { error } = await sb.from('cdm_push').upsert({ endpoint: s.endpoint, equipo_id: yo.id, p256dh: s.keys.p256dh, auth_key: s.keys.auth, user_agent: String(req.headers.get('user-agent') ?? '').slice(0, 200), actualizado_en: new Date().toISOString() });
      return json(req, error ? 500 : 200, { ok: !error });
    }
    case 'push_baja': {
      if (typeof b.endpoint === 'string') await sb.from('cdm_push').delete().eq('endpoint', b.endpoint).eq('equipo_id', yo.id);
      return json(req, 200, { ok: true });
    }
    case 'push_prueba': {
      const r = await enviarPush('todos', { titulo: 'Prueba de aviso', cuerpo: `Hola ${yo.nombre}, los avisos funcionan en este teléfono`, tag: 'prueba-' + Date.now() }, yo.id);
      return json(req, 200, { ok: r.enviados > 0, ...r });
    }
    case 'equipo': {
      if (yo.nivel !== 'admin') return json(req, 403, { ok: false, codigo: 'sin_permiso' });
      const { data } = await sb.from('cdm_equipo').select('id,nombre,email,nivel,prioridad_caja,activo,usuario_id').eq('tenant_id', TENANT).order('nombre');
      const { data: pushes } = await sb.from('cdm_push').select('equipo_id');
      const cuenta = new Map<string, number>(); (pushes ?? []).forEach((p) => cuenta.set(p.equipo_id, (cuenta.get(p.equipo_id) ?? 0) + 1));
      return json(req, 200, { ok: true, equipo: (data ?? []).map((e) => ({ id: e.id, nombre: e.nombre, email: e.email, nivel: e.nivel, prioridad_caja: e.prioridad_caja, activo: e.activo, ingreso: !!e.usuario_id, dispositivos: cuenta.get(e.id) ?? 0 })) });
    }
    case 'equipo_guardar': {
      if (yo.nivel !== 'admin') return json(req, 403, { ok: false, codigo: 'sin_permiso' });
      const nombre = String(b.nombre ?? '').trim().slice(0, 60);
      const email = b.email ? String(b.email).trim().toLowerCase() : null;
      const nivel = String(b.nivel ?? 'garzona');
      if (!nombre || !['garzona', 'supervision', 'admin'].includes(nivel) || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return json(req, 400, { ok: false, codigo: 'datos_invalidos' });
      const fila = { tenant_id: TENANT, nombre, email, nivel, prioridad_caja: !!b.prioridad_caja, activo: b.activo !== false };
      if (esUuid(b.id)) {
        const { data: previo } = await sb.from('cdm_equipo').select('email').eq('id', b.id).eq('tenant_id', TENANT).maybeSingle();
        if (!previo) return json(req, 404, { ok: false, codigo: 'no_encontrado' });
        // Si cambia el correo, la ficha queda libre para que ingrese la persona nueva.
        const extra = previo.email !== email ? { usuario_id: null } : {};
        const { error } = await sb.from('cdm_equipo').update({ ...fila, ...extra }).eq('id', b.id).eq('tenant_id', TENANT);
        if (error) return json(req, 409, { ok: false, codigo: 'correo_repetido' });
      } else {
        const { error } = await sb.from('cdm_equipo').insert(fila);
        if (error) return json(req, 409, { ok: false, codigo: 'correo_repetido' });
      }
      return json(req, 200, { ok: true });
    }
    default:
      return json(req, 400, { ok: false, codigo: 'accion' });
  }
}

// ───────────────────────────── Programador ─────────────────────────────
async function tick(req: Request): Promise<Response> {
  const s = await leerSecretos();
  if (req.headers.get('x-cdm-tick') !== s.tick) return json(req, 401, { ok: false });
  await sb.rpc('cdm_limpiar_sesiones', { p_tenant: TENANT });
  const { data } = await sb.rpc('cdm_por_escalar', { p_tenant: TENANT });
  const items = (data ?? []) as { llamado_id: string; motivo: string; mesa: string; sector: string; segundos: number; fase: string }[];
  for (const it of items) {
    const min = Math.max(1, Math.round(it.segundos / 60));
    const espera = it.segundos >= 90 ? min + ' min' : it.segundos + ' s';
    const txt = `Mesa ${it.mesa} · ${it.sector} · ` + (it.motivo === 'cuenta' ? `Espera su cuenta (${espera})` : `Sigue esperando atención (${espera})`);
    await enviarPush('todos', { titulo: txt, cuerpo: 'Nadie lo ha tomado todavía. Toca para tomarlo', tag: 'llamado-' + it.llamado_id, urgente: true });
  }
  return json(req, 200, { ok: true, escalados: items.length });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  try {
    const url = new URL(req.url);
    if (url.searchParams.get('op') === 'tick' && req.method === 'POST') return await tick(req);
    if (req.headers.get('authorization')?.startsWith('Bearer ') && req.method === 'POST') return await equipo(req);
    return await cliente(req, url);
  } catch (e) {
    console.error('[cdm-mesas] error:', e instanceof Error ? e.message : e);
    return json(req, 500, { ok: false, codigo: 'error' });
  }
});
