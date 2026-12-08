// CASA DI MAURO — NEGOCIO (Supabase Edge Function `cdm-negocio`). Vista consolidada PRIVADA: solo `cdm_equipo.nivel = 'admin'` (Carola y Mauro).
// Caja del día (alojamiento, Booking, restaurante, delegaciones), delegaciones que llegan, huéspedes en la casa y su consumo en el restaurante.
// Lee/escribe las tablas del negocio 50 (casa_*). No toca cdm-gestion ni cdm-mesas. La venta del restaurante la deja al día el bot (Fudo) en casa_ventas_restaurante.
import { createClient } from 'npm:@supabase/supabase-js@2';

const TENANT = 45, HOSTAL = 50, ZONA = 'America/Santiago';
const ORIGENES = new Set(['https://dimauro.cl', 'https://www.dimauro.cl', 'https://web-production-08dc8838.up.railway.app', 'https://huesped.dimauro.cl']);
const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
const cors = (req: Request) => ({ 'Access-Control-Allow-Origin': ORIGENES.has(req.headers.get('origin') ?? '') ? req.headers.get('origin')! : 'https://dimauro.cl', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Vary': 'Origin' });
const json = (req: Request, status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors(req), 'Content-Type': 'application/json; charset=utf-8' } });
const diaChile = (iso: string | Date) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const sumarDias = (f: string, n: number) => new Date(Date.parse(f + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const fechaOk = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const txt = (v: unknown, max: number) => { const s = typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : ''; return s || null; };
const MEDIOS = ['transferencia', 'efectivo', 'tarjeta', 'otro'];
const num = (v: unknown) => Number(v ?? 0) || 0;
const malo = (req: Request, error: string) => json(req, 400, { ok: false, codigo: 'datos', mensaje: error });

// deno-lint-ignore no-explicit-any
type Fila = Record<string, any>;

async function resumen(hoy: string) {
  const d0 = new Date(hoy + 'T00:00:00Z'); d0.setUTCDate(1); d0.setUTCMonth(d0.getUTCMonth() - 5);
  const desde = d0.toISOString().slice(0, 10);
  const [pagos, cobros, ventas, manuales, bk, deleg, cons, res] = await Promise.all([
    sb.from('casa_pagos').select('monto,fecha_pago').eq('cliente_id', HOSTAL).gte('fecha_pago', desde).lte('fecha_pago', hoy),
    sb.from('alojamiento_cobros').select('monto,pago_registrado_en').eq('cliente_id', HOSTAL).eq('estado', 'pagado').not('pago_registrado_en', 'is', null).gte('pago_registrado_en', `${desde}T00:00:00-04:00`).lte('pago_registrado_en', `${hoy}T23:59:59-03:00`),
    sb.from('casa_ventas_restaurante').select('fecha,monto,fuente').eq('cliente_id', HOSTAL).gte('fecha', desde).lte('fecha', hoy),
    sb.from('casa_ingresos_manuales').select('monto,fecha,delegacion_id').eq('cliente_id', HOSTAL).gte('fecha', desde).lte('fecha', hoy),
    sb.from('reservas').select('id,nombre_huesped,fecha_entrada,fecha_salida,total').eq('cliente_id', HOSTAL).eq('origen', 'booking').in('estado', ['confirmada', 'check_in', 'pago_completo', 'finalizada']).gte('fecha_entrada', desde).lte('fecha_entrada', hoy),
    sb.from('casa_delegaciones').select('*').eq('cliente_id', HOSTAL).eq('estado', 'confirmada').gte('fecha_llegada', sumarDias(hoy, -7)).order('fecha_llegada'),
    sb.from('casa_consumos').select('reserva_id,fecha,monto').eq('cliente_id', HOSTAL),
    sb.from('reservas').select('id,nombre_huesped,num_personas,fecha_entrada,fecha_salida,unidad_id').eq('cliente_id', HOSTAL).in('estado', ['confirmada', 'check_in', 'pago_completo', 'finalizada']).lte('fecha_entrada', hoy),
  ]);
  for (const r of [pagos, cobros, ventas, manuales, bk, deleg, cons, res]) if (r.error) throw new Error(r.error.message);
  const por = (arr: Fila[] | null, f: (x: Fila) => string, m: (x: Fila) => number) => { const o: Record<string, number> = {}; for (const x of arr ?? []) o[f(x)] = (o[f(x)] ?? 0) + m(x); return o; };
  const aloj = por([...(pagos.data ?? []).map((p) => ({ f: String(p.fecha_pago), m: p.monto })), ...(cobros.data ?? []).map((c) => ({ f: diaChile(c.pago_registrado_en), m: c.monto }))], (x) => x.f, (x) => num(x.m));
  const book = por((bk.data ?? []).filter((r) => num(r.total) > 0), (r) => String(r.fecha_entrada), (r) => num(r.total));
  const man = por(manuales.data, (x) => String(x.fecha), (x) => num(x.monto));
  const rest: Record<string, number> = {};
  for (const f of new Set((ventas.data ?? []).map((v) => String(v.fecha)))) {
    const d = (ventas.data ?? []).filter((v) => String(v.fecha) === f); const fudo = d.find((v) => v.fuente === 'fudo');
    rest[f] = fudo ? num(fudo.monto) : d.reduce((s, v) => s + num(v.monto), 0);
  }
  const dias = [];
  for (let t = Date.parse(desde + 'T00:00:00Z'); t <= Date.parse(hoy + 'T00:00:00Z'); t += 864e5) {
    const f = new Date(t).toISOString().slice(0, 10);
    const d = { fecha: f, alojamiento: aloj[f] ?? 0, booking: book[f] ?? 0, restaurante: rest[f] ?? 0, manuales: man[f] ?? 0, total: 0 };
    d.total = d.alojamiento + d.booking + d.restaurante + d.manuales; dias.push(d);
  }
  const pagadoPor: Record<string, number> = {};
  for (const m of manuales.data ?? []) if (m.delegacion_id) pagadoPor[m.delegacion_id] = (pagadoPor[m.delegacion_id] ?? 0) + num(m.monto);
  const delegaciones = (deleg.data ?? []).map((d) => ({ id: d.id, nombre: d.nombre, telefono: d.telefono, comuna: d.comuna, tipo: d.tipo, personas: d.personas, pagan: d.pagan, liberados: d.liberados, llegada: String(d.fecha_llegada), salida: d.fecha_salida ? String(d.fecha_salida) : null, acordado: num(d.acordado), pagado: pagadoPor[d.id] ?? 0, notas: d.notas }));
  const bookingSinValor = (bk.data ?? []).filter((r) => num(r.total) <= 0).map((r) => ({ id: r.id, nombre: r.nombre_huesped ?? 'Sin nombre', entrada: String(r.fecha_entrada), salida: String(r.fecha_salida) }));
  // Consumo de huéspedes: NO suma a la caja (ya está en Fudo); sirve para el gasto promedio por persona y noche, desde que se empezó a registrar.
  const consPorRes: Record<string, number> = {};
  for (const c of cons.data ?? []) consPorRes[c.reserva_id] = (consPorRes[c.reserva_id] ?? 0) + num(c.monto);
  const cdesde = (cons.data ?? []).map((c) => String(c.fecha)).sort()[0] ?? null;
  const reservas = res.data ?? [];
  const ids = [...new Set(reservas.filter((r) => String(r.fecha_salida) > hoy && r.unidad_id).map((r) => r.unidad_id))];
  const um = new Map<number, string>();
  if (ids.length) { const { data: u } = await sb.from('unidades').select('id,nombre').in('id', ids); for (const x of u ?? []) um.set(x.id, x.nombre); }
  const enCasa = reservas.filter((r) => String(r.fecha_salida) > hoy).map((r) => ({ reservaId: r.id, nombre: r.nombre_huesped ?? 'Sin nombre', habitacion: um.get(r.unidad_id) ?? null, personas: num(r.num_personas) || 1, entrada: String(r.fecha_entrada), salida: String(r.fecha_salida), consumo: consPorRes[r.id] ?? 0 }));
  let personaNoches = 0;
  if (cdesde) for (const r of reservas) {
    const ini = String(r.fecha_entrada) > cdesde ? String(r.fecha_entrada) : cdesde, sig = sumarDias(hoy, 1), fin = String(r.fecha_salida) < sig ? String(r.fecha_salida) : sig;
    personaNoches += Math.max(0, Math.round((Date.parse(fin + 'T00:00:00Z') - Date.parse(ini + 'T00:00:00Z')) / 864e5)) * (num(r.num_personas) || 1);
  }
  const total = (cons.data ?? []).reduce((t, c) => t + num(c.monto), 0);
  return { hoy, dias, delegaciones, bookingSinValor, enCasa, consumo: { desde: cdesde, total, personaNoches, porPersonaNoche: personaNoches > 0 ? Math.round(total / personaNoches) : null, estadiasConConsumo: Object.keys(consPorRes).length } };
}

async function pagar(delegacionId: number, monto: number, medio: string, hoy: string): Promise<string | null> {
  if (!Number.isFinite(monto) || monto <= 0 || monto > 1e9) return 'Escribe un monto válido.';
  const { data: d } = await sb.from('casa_delegaciones').select('id,nombre,telefono,comuna,tipo').eq('cliente_id', HOSTAL).eq('id', delegacionId).maybeSingle();
  if (!d) return 'No encontramos esa delegación.';
  const { error } = await sb.from('casa_ingresos_manuales').insert({ cliente_id: HOSTAL, fecha: hoy, monto: Math.round(monto), concepto: 'Pago de delegación', medio: MEDIOS.includes(medio) ? medio : 'otro', delegacion_nombre: d.nombre, delegacion_telefono: d.telefono, delegacion_comuna: d.comuna, delegacion_tipo: d.tipo, delegacion_id: d.id });
  return error ? 'No pudimos guardar el pago.' : null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  try {
    if (req.method !== 'POST') return json(req, 405, { ok: false });
    const jwt = (req.headers.get('authorization') ?? '').slice(7);
    if (!jwt) return json(req, 401, { ok: false, codigo: 'sin_sesion' });
    const { data: u, error: ue } = await sb.auth.getUser(jwt);
    if (ue || !u?.user?.email) return json(req, 401, { ok: false, codigo: 'sesion_invalida' });
    const { data: yo } = await sb.rpc('cdm_vincular', { p_usuario: u.user.id, p_email: u.user.email, p_tenant: TENANT });
    if (!yo?.ok || yo.nivel !== 'admin') return json(req, 403, { ok: false, codigo: 'sin_permiso' });
    let b: Fila = {}; try { b = await req.json(); } catch { /* sin cuerpo */ }
    const hoy = diaChile(new Date());
    switch (String(b.accion ?? '')) {
      case 'negocio': return json(req, 200, { ok: true, ...(await resumen(hoy)) });
      case 'delegacion_crear': {
        const nombre = txt(b.nombre, 120); if (!nombre) return malo(req, 'Escribe el nombre de la delegación.');
        const llegada = fechaOk(b.llegada) ? b.llegada : hoy;
        const salida = b.salida ? (fechaOk(b.salida) ? b.salida : 'mal') : null;
        if (salida === 'mal' || (salida && salida < llegada)) return malo(req, 'La fecha de salida no es válida.');
        const cnt = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));
        const pagan = cnt(b.pagan), liberados = cnt(b.liberados);
        let personas = cnt(b.personas);
        if (personas === null && pagan !== null) personas = pagan + (liberados ?? 0);
        if ([personas, pagan, liberados].some((n) => n !== null && (!Number.isInteger(n) || n < 0 || n > 2000)) || personas === 0) return malo(req, 'Las cantidades de personas deben ser números.');
        const acordado = b.acordado ? Number(b.acordado) : 0;
        if (!Number.isFinite(acordado) || acordado < 0 || acordado > 1e9) return malo(req, 'El monto acordado no es válido.');
        const { data, error } = await sb.from('casa_delegaciones').insert({ cliente_id: HOSTAL, nombre, telefono: txt(b.telefono, 40), comuna: txt(b.comuna, 80), tipo: txt(b.tipo, 80), personas, pagan, liberados, fecha_llegada: llegada, fecha_salida: salida, acordado: Math.round(acordado), notas: txt(b.notas, 400) }).select('id').single();
        if (error || !data) return malo(req, 'No pudimos guardar la delegación.');
        if (Number(b.pagado) > 0) { const e = await pagar(data.id, Number(b.pagado), String(b.medio ?? 'transferencia'), hoy); if (e) return malo(req, e); }
        return json(req, 200, { ok: true });
      }
      case 'delegacion_editar': {
        const cnt = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));
        const upd: Fila = {};
        if ('notas' in b) upd.notas = txt(b.notas, 400);
        for (const k of ['personas', 'pagan', 'liberados']) if (k in b) { const n = cnt(b[k]); if (n !== null && (!Number.isInteger(n) || n < 0 || n > 2000)) return malo(req, 'Las cantidades deben ser números.'); upd[k] = n; }
        if (!Object.keys(upd).length) return malo(req, 'No hay nada que cambiar.');
        const { error } = await sb.from('casa_delegaciones').update(upd).eq('cliente_id', HOSTAL).eq('id', Number(b.id));
        return error ? malo(req, 'No pudimos guardar el cambio.') : json(req, 200, { ok: true });
      }
      case 'delegacion_pago': { const e = await pagar(Number(b.id), Number(b.monto), String(b.medio ?? 'otro'), hoy); return e ? malo(req, e) : json(req, 200, { ok: true }); }
      case 'delegacion_cancelar': { const { error } = await sb.from('casa_delegaciones').update({ estado: 'cancelada' }).eq('cliente_id', HOSTAL).eq('id', Number(b.id)); return error ? malo(req, 'No pudimos cancelar.') : json(req, 200, { ok: true }); }
      case 'booking_valor': {
        const m = Number(b.monto); if (!Number.isFinite(m) || m <= 0 || m > 1e9) return malo(req, 'Escribe un monto válido.');
        const { error } = await sb.from('reservas').update({ total: Math.round(m) }).eq('cliente_id', HOSTAL).eq('id', Number(b.id)).eq('origen', 'booking').is('total', null);
        return error ? malo(req, 'No pudimos guardar el valor.') : json(req, 200, { ok: true });
      }
      case 'consumo': {
        const m = Number(b.monto); if (!Number.isFinite(m) || m <= 0 || m > 1e8) return malo(req, 'Escribe un monto válido.');
        const { data: r } = await sb.from('reservas').select('id').eq('cliente_id', HOSTAL).eq('id', Number(b.reservaId)).maybeSingle();
        if (!r) return malo(req, 'No encontramos esa reserva.');
        const { error } = await sb.from('casa_consumos').insert({ cliente_id: HOSTAL, reserva_id: r.id, fecha: hoy, monto: Math.round(m), nota: txt(b.nota, 200) });
        return error ? malo(req, 'No pudimos guardar el consumo.') : json(req, 200, { ok: true });
      }
      default: return json(req, 400, { ok: false, codigo: 'accion' });
    }
  } catch (e) {
    console.error('[cdm-negocio] error:', e instanceof Error ? e.message : e);
    return json(req, 500, { ok: false, codigo: 'error' });
  }
});
