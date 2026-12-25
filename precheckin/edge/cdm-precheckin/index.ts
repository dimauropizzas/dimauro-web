// CASA DI MAURO — PRE-CHECK-IN · API pública (Supabase Edge Function `cdm-precheckin`, sin JWT).
// La usa dimauro.cl/precheckin.html con el token del link que recibe el huésped. Toda la validación vive en la base
// (precheckin_ver / precheckin_guardar, docs/cdm_pre_01_precheckin.sql en atiende-app); aquí solo: origen, límite por IP y normalización.
//   POST ?op=ver      {t}          → {ok, nombre, llegada, salida, personas, habitaciones, completado, telefono, datos}
//     datos = lo ya guardado (o null), para que al volver a abrir el enlace se corrija sin escribir todo de nuevo.
//   POST ?op=guardar  {t, datos}   → {ok} | {ok:false, codigo, campos?}
// No envía mensajes ni toca reservas.
import { createClient } from 'npm:@supabase/supabase-js@2';

const ORIGENES = new Set(['https://dimauro.cl', 'https://www.dimauro.cl', 'https://web-production-08dc8838.up.railway.app']);
const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });

const cors = (req: Request) => {
  const o = req.headers.get('origin') ?? '';
  return { 'Access-Control-Allow-Origin': ORIGENES.has(o) ? o : 'https://dimauro.cl', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Vary': 'Origin', 'Cache-Control': 'no-store' };
};
const json = (req: Request, status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors(req), 'Content-Type': 'application/json; charset=utf-8' } });
async function hash(s: string) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return Array.from(new Uint8Array(b)).slice(0, 10).map((x) => x.toString(16).padStart(2, '0')).join(''); }
const ipDe = (req: Request) => (req.headers.get('x-forwarded-for') ?? 'sin-ip').split(',')[0].trim();
async function limite(clave: string, max: number, ventanaS: number) {
  const { data, error } = await sb.rpc('limite_ritmo_consumir', { p_clave: clave, p_max: max, p_ventana_s: ventanaS });
  if (error && /could not find|does not exist/i.test(error.message)) return true; // staging sin limitador
  return !error && !!data?.ok && !!data.permitido;
}
const esToken = (t: unknown): t is string => typeof t === 'string' && /^[0-9a-f]{48}$/.test(t);
const bool = (v: unknown) => v === true || v === 'true' || v === 'on' || v === 1;
const txt = (v: unknown, n: number) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);

function normalizar(d: Record<string, unknown>) {
  const acomp = Array.isArray(d.acompanantes) ? d.acompanantes.slice(0, 20).map((a) => {
    const x = (a ?? {}) as Record<string, unknown>;
    return { nombre: txt(x.nombre, 120), documento: txt(x.documento, 40), nacionalidad: txt(x.nacionalidad, 60), menor: bool(x.menor), edad: txt(x.edad, 3), telefono: txt(x.telefono, 30) };
  }) : [];
  const f = (d.factura_datos ?? {}) as Record<string, unknown>;
  return {
    nombres: txt(d.nombres, 80), apellidos: txt(d.apellidos, 80), tipo_documento: txt(d.tipo_documento, 10).toLowerCase(), numero_documento: txt(d.numero_documento, 40),
    nacionalidad: txt(d.nacionalidad, 60), pais_residencia: txt(d.pais_residencia, 60), fecha_nacimiento: txt(d.fecha_nacimiento, 10),
    email: txt(d.email, 120), telefono: txt(d.telefono, 30), hora_desayuno: txt(d.hora_desayuno, 5),
    acompanantes: acomp, factura: bool(d.factura), factura_datos: { rut: txt(f.rut, 15), razon_social: txt(f.razon_social, 120), giro: txt(f.giro, 120), direccion: txt(f.direccion, 160) },
    alergias: txt(d.alergias, 300), consentimiento_alergias: bool(d.consentimiento_alergias), emergencia: txt(d.emergencia, 120), comentarios: txt(d.comentarios, 500),
    consentimiento: bool(d.consentimiento), idioma: txt(d.idioma, 2) || 'es',
  };
}

/** Teléfono que ya tenemos (del link o de la reserva), para que el huésped no lo escriba de nuevo. Si falla, queda vacío. */
async function telefonoDe(token: string): Promise<string> {
  const { data: p } = await sb.from('precheckin').select('cliente_id, reserva_ids, telefono_reserva').eq('token', token).maybeSingle();
  if (!p) return '';
  if (p.telefono_reserva) return String(p.telefono_reserva);
  if (!p.reserva_ids?.length) return '';
  const { data: rs } = await sb.from('reservas').select('telefono').eq('cliente_id', p.cliente_id).in('id', p.reserva_ids);
  return String(rs?.find((r) => r.telefono)?.telefono ?? '');
}

/** Lo que ya se guardó con este link, para mostrarlo al corregir. Si falla, el formulario sale en blanco. */
async function datosDe(token: string): Promise<Record<string, unknown> | null> {
  const { data: p } = await sb.from('precheckin').select('datos, completado_en').eq('token', token).maybeSingle();
  return p?.completado_en ? (p.datos ?? null) : null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  try {
    if (req.method !== 'POST') return json(req, 405, { ok: false });
    const o = req.headers.get('origin'); if (o && !ORIGENES.has(o)) return json(req, 403, { ok: false, codigo: 'origen' });
    if (!await limite('cdm:pre:ip:' + await hash(ipDe(req)), 40, 600)) return json(req, 429, { ok: false, codigo: 'demasiadas' });
    let b: { t?: unknown; datos?: unknown } = {};
    try { b = await req.json(); } catch { return json(req, 400, { ok: false, codigo: 'solicitud' }); }
    if (!esToken(b.t)) return json(req, 404, { ok: false, codigo: 'link_invalido' });
    const op = new URL(req.url).searchParams.get('op');
    if (op === 'ver') {
      const { data, error } = await sb.rpc('precheckin_ver', { p_token: b.t });
      if (error) throw new Error(error.message);
      return json(req, data?.ok ? 200 : 404, data?.ok ? { ...data, telefono: await telefonoDe(b.t), datos: await datosDe(b.t) } : data);
    }
    if (op === 'guardar') {
      if (!b.datos || typeof b.datos !== 'object' || Array.isArray(b.datos)) return json(req, 400, { ok: false, codigo: 'datos_invalidos' });
      if (!await limite('cdm:pre:tok:' + b.t.slice(0, 16), 15, 3600)) return json(req, 429, { ok: false, codigo: 'demasiadas' });
      const { data, error } = await sb.rpc('precheckin_guardar', { p_token: b.t, p_datos: normalizar(b.datos as Record<string, unknown>) });
      if (error) throw new Error(error.message);
      return json(req, data?.ok ? 200 : 422, data);
    }
    return json(req, 400, { ok: false, codigo: 'op' });
  } catch (e) {
    console.error('[cdm-precheckin] error:', e instanceof Error ? e.message : e);
    return json(req, 500, { ok: false, codigo: 'error' });
  }
});
