-- CASA DI MAURO — GESTIÓN DE MESAS · capa propia (independiente de Atiende/Rayen).
-- Aditivo e idempotente. Usa las tablas sala_* ya instaladas (02/05). No toca roles, perfiles ni permisos de Atiende:
-- el personal de mesas vive en cdm_equipo (acceso solo a este sistema).
begin;
set local lock_timeout = '5s';

do $pre$ begin
  if to_regclass('public.sala_llamados') is null then raise exception 'cdm_mesas_06: faltan las tablas sala_*'; end if;
end $pre$;

create table if not exists cdm_equipo (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      int  not null references clientes(id),
  nombre         text not null check (length(nombre) between 1 and 60),
  email          text check (email is null or email = lower(email)),
  nivel          text not null check (nivel in ('garzona','supervision','admin')),
  prioridad_caja boolean not null default false,
  activo         boolean not null default true,
  usuario_id     uuid unique,
  creado_en      timestamptz not null default now()
);
create unique index if not exists cdm_equipo_email_uq on cdm_equipo (tenant_id, email) where email is not null;

create table if not exists cdm_push (
  endpoint       text primary key,
  equipo_id      uuid not null references cdm_equipo(id) on delete cascade,
  p256dh         text not null,
  auth_key       text not null,
  user_agent     text,
  creado_en      timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);

create table if not exists cdm_avisos (
  llamado_id uuid not null references sala_llamados(id) on delete cascade,
  fase       text not null check (fase in ('inicial','prioritario','resto','reaviso')),
  creado_en  timestamptz not null default now(),
  primary key (llamado_id, fase)
);

create table if not exists cdm_config (
  tenant_id          int primary key references clientes(id),
  plazo_cuenta_s     int not null default 60  check (plazo_cuenta_s between 15 and 900),
  reaviso_atencion_s int not null default 90  check (reaviso_atencion_s between 20 and 900),
  sesion_max_h       int not null default 8   check (sesion_max_h between 1 and 24)
);

alter table cdm_equipo enable row level security;
alter table cdm_push   enable row level security;
alter table cdm_avisos enable row level security;
alter table cdm_config enable row level security;
revoke all on cdm_equipo, cdm_push, cdm_avisos, cdm_config from public, anon, authenticated;
grant all on cdm_equipo, cdm_push, cdm_avisos, cdm_config to service_role;

create or replace function public.cdm_vincular(p_usuario uuid, p_email text, p_tenant int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v cdm_equipo%rowtype;
begin
  if p_usuario is null or p_email is null then return jsonb_build_object('ok', false, 'codigo', 'sin_acceso'); end if;
  select * into v from cdm_equipo where usuario_id = p_usuario and tenant_id = p_tenant and activo;
  if not found then
    update cdm_equipo set usuario_id = p_usuario
     where tenant_id = p_tenant and email = lower(p_email) and activo and usuario_id is null returning * into v;
    if not found then return jsonb_build_object('ok', false, 'codigo', 'sin_acceso'); end if;
  end if;
  return jsonb_build_object('ok', true, 'id', v.id, 'nombre', v.nombre, 'nivel', v.nivel, 'prioridad_caja', v.prioridad_caja);
end $$;

create or replace function public.cdm_panel(p_actor uuid, p_tenant int, p_umbral_min int default 5)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_a cdm_equipo%rowtype; v_ahora timestamptz := now(); v_mesas jsonb;
begin
  select * into v_a from cdm_equipo where usuario_id = p_actor and tenant_id = p_tenant and activo;
  if not found then return jsonb_build_object('ok', false, 'codigo', 'sin_permiso'); end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'mesa_id', m.id, 'codigo', m.codigo, 'sector', sec.nombre, 'capacidad', m.capacidad,
      'ocupada', s.id is not null, 'sesion_id', s.id, 'personas', s.personas,
      'llegada_en', s.llegada_en,
      'atendida', s.primera_atencion_en is not null,
      'atrasada', s.id is not null and s.primera_atencion_en is null and v_ahora - s.llegada_en > make_interval(mins => p_umbral_min),
      'cuenta_solicitada', s.cuenta_solicitada_en is not null,
      'llamados', coalesce((select jsonb_agg(jsonb_build_object(
            'id', l.id, 'motivo', l.motivo, 'estado', l.estado, 'creado_en', l.creado_en, 'tomado_en', l.tomado_en,
            'tomado_por_nombre', e.nombre, 'mio', l.tomado_por = p_actor) order by l.creado_en)
          from sala_llamados l left join cdm_equipo e on e.usuario_id = l.tomado_por and e.tenant_id = l.tenant_id
          where l.sesion_id = s.id and l.estado in ('pendiente','tomado')), '[]'::jsonb)
    ) order by m.codigo), '[]'::jsonb) into v_mesas
  from sala_mesas m
  join sala_sectores sec on sec.id = m.sector_id and sec.tenant_id = m.tenant_id
  left join sala_sesiones s on s.mesa_id = m.id and s.estado = 'abierta'
  where m.tenant_id = p_tenant and m.activo;
  return jsonb_build_object('ok', true, 'ahora', v_ahora,
    'yo', jsonb_build_object('id', v_a.id, 'nombre', v_a.nombre, 'nivel', v_a.nivel, 'prioridad_caja', v_a.prioridad_caja),
    'mesas', v_mesas);
end $$;

create or replace function public.cdm_tomar(p_actor uuid, p_tenant int, p_llamado uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ahora timestamptz := now(); v_l sala_llamados%rowtype; v_s sala_sesiones%rowtype; v_nom text;
begin
  if not exists (select 1 from cdm_equipo where usuario_id = p_actor and tenant_id = p_tenant and activo) then return jsonb_build_object('ok', false, 'codigo', 'sin_permiso'); end if;
  update sala_llamados set estado = 'tomado', tomado_por = p_actor, tomado_en = greatest(v_ahora, creado_en)
   where id = p_llamado and tenant_id = p_tenant and estado = 'pendiente' returning * into v_l;
  if not found then
    select * into v_l from sala_llamados where id = p_llamado and tenant_id = p_tenant;
    if not found then return jsonb_build_object('ok', false, 'codigo', 'no_encontrado'); end if;
    if v_l.estado = 'tomado' then
      select nombre into v_nom from cdm_equipo where usuario_id = v_l.tomado_por and tenant_id = p_tenant;
      return jsonb_build_object('ok', false, 'codigo', 'ya_tomado', 'por', v_nom, 'por_mi', v_l.tomado_por = p_actor);
    end if;
    return jsonb_build_object('ok', false, 'codigo', 'no_vigente');
  end if;
  select * into v_s from sala_sesiones where id = v_l.sesion_id for update;
  if v_s.primera_atencion_en is null and v_l.motivo = 'atencion' then
    update sala_sesiones set primera_atencion_en = greatest(v_ahora, llegada_en), primera_atencion_por = p_actor where id = v_s.id;
    insert into sala_eventos (tenant_id, sesion_id, tipo, actor_id, created_at) values (p_tenant, v_s.id, 'primera_atencion', p_actor, v_ahora);
  end if;
  return jsonb_build_object('ok', true, 'llamado_id', v_l.id);
end $$;

create or replace function public.cdm_resolver(p_actor uuid, p_tenant int, p_llamado uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ahora timestamptz := now(); v_l sala_llamados%rowtype; v_a cdm_equipo%rowtype;
begin
  select * into v_a from cdm_equipo where usuario_id = p_actor and tenant_id = p_tenant and activo;
  if not found then return jsonb_build_object('ok', false, 'codigo', 'sin_permiso'); end if;
  select * into v_l from sala_llamados where id = p_llamado and tenant_id = p_tenant for update;
  if not found then return jsonb_build_object('ok', false, 'codigo', 'no_encontrado'); end if;
  if v_l.estado <> 'tomado' then return jsonb_build_object('ok', false, 'codigo', case when v_l.estado = 'pendiente' then 'sin_tomar' else 'no_vigente' end); end if;
  if v_l.tomado_por <> p_actor and v_a.nivel = 'garzona' then return jsonb_build_object('ok', false, 'codigo', 'no_responsable'); end if;
  update sala_llamados set estado = 'resuelto', resuelto_en = greatest(v_ahora, tomado_en) where id = p_llamado;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.cdm_cerrar(p_actor uuid, p_tenant int, p_sesion uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ahora timestamptz := now(); v_s sala_sesiones%rowtype;
begin
  if not exists (select 1 from cdm_equipo where usuario_id = p_actor and tenant_id = p_tenant and activo) then return jsonb_build_object('ok', false, 'codigo', 'sin_permiso'); end if;
  select * into v_s from sala_sesiones where id = p_sesion and tenant_id = p_tenant for update;
  if not found then return jsonb_build_object('ok', false, 'codigo', 'sesion_no_encontrada'); end if;
  if v_s.estado = 'cerrada' then return jsonb_build_object('ok', true, 'repetido', true); end if;
  update sala_llamados set estado = case when estado = 'tomado' then 'resuelto' else 'cancelado' end,
                           resuelto_en = case when estado = 'tomado' then greatest(v_ahora, tomado_en) else resuelto_en end
   where sesion_id = p_sesion and estado in ('pendiente','tomado');
  update sala_sesiones set estado = 'cerrada', cerrada_en = greatest(v_ahora, llegada_en), cerrada_por = p_actor where id = p_sesion;
  insert into sala_eventos (tenant_id, sesion_id, tipo, actor_id, created_at) values (p_tenant, p_sesion, 'cierre', p_actor, v_ahora);
  return jsonb_build_object('ok', true, 'repetido', false);
end $$;

create or replace function public.cdm_reclamar_aviso(p_llamado uuid, p_fase text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v int;
begin
  insert into cdm_avisos (llamado_id, fase) values (p_llamado, p_fase) on conflict do nothing;
  get diagnostics v = row_count;
  return v = 1;
end $$;

create or replace function public.cdm_por_escalar(p_tenant int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_c cdm_config%rowtype; v_res jsonb := '[]'::jsonb; r record; v_cuenta int := 60; v_aten int := 90;
begin
  select * into v_c from cdm_config where tenant_id = p_tenant;
  if found then v_cuenta := v_c.plazo_cuenta_s; v_aten := v_c.reaviso_atencion_s; end if;
  for r in
    select l.id, l.motivo, m.codigo, floor(extract(epoch from (now() - l.creado_en)))::int seg
      from sala_llamados l join sala_sesiones s on s.id = l.sesion_id join sala_mesas m on m.id = s.mesa_id
     where l.tenant_id = p_tenant and l.estado = 'pendiente'
       and ((l.motivo = 'cuenta'   and l.creado_en + make_interval(secs => v_cuenta) <= now())
         or (l.motivo = 'atencion' and l.creado_en + make_interval(secs => v_aten)   <= now()))
     order by l.creado_en limit 50
  loop
    if public.cdm_reclamar_aviso(r.id, case when r.motivo = 'cuenta' then 'resto' else 'reaviso' end) then
      v_res := v_res || jsonb_build_object('llamado_id', r.id, 'motivo', r.motivo, 'mesa', r.codigo, 'segundos', r.seg,
                                           'fase', case when r.motivo = 'cuenta' then 'resto' else 'reaviso' end);
    end if;
  end loop;
  return v_res;
end $$;

create or replace function public.cdm_limpiar_sesiones(p_tenant int)
returns int language plpgsql security definer set search_path = public as $$
declare v_h int; v_n int;
begin
  select coalesce((select sesion_max_h from cdm_config where tenant_id = p_tenant), 8) into v_h;
  update sala_llamados set estado = case when estado = 'tomado' then 'resuelto' else 'cancelado' end,
                           resuelto_en = case when estado = 'tomado' then greatest(now(), tomado_en) else resuelto_en end
   where tenant_id = p_tenant and estado in ('pendiente','tomado')
     and sesion_id in (select id from sala_sesiones where tenant_id = p_tenant and estado = 'abierta' and llegada_en < now() - make_interval(hours => v_h));
  update sala_sesiones set estado = 'cerrada', cerrada_en = now()
   where tenant_id = p_tenant and estado = 'abierta' and llegada_en < now() - make_interval(hours => v_h);
  get diagnostics v_n = row_count;
  return v_n;
end $$;

revoke execute on function public.cdm_vincular(uuid, text, int), public.cdm_panel(uuid, int, int), public.cdm_tomar(uuid, int, uuid),
  public.cdm_resolver(uuid, int, uuid), public.cdm_cerrar(uuid, int, uuid), public.cdm_reclamar_aviso(uuid, text),
  public.cdm_por_escalar(int), public.cdm_limpiar_sesiones(int) from public, anon, authenticated;
grant execute on function public.cdm_vincular(uuid, text, int), public.cdm_panel(uuid, int, int), public.cdm_tomar(uuid, int, uuid),
  public.cdm_resolver(uuid, int, uuid), public.cdm_cerrar(uuid, int, uuid), public.cdm_reclamar_aviso(uuid, text),
  public.cdm_por_escalar(int), public.cdm_limpiar_sesiones(int) to service_role;

-- Equipo vigente. Los correos que no están registrados NO se inventan: la administración los habilita desde la app.
insert into cdm_config (tenant_id) values (45) on conflict do nothing;
insert into cdm_equipo (tenant_id, nombre, email, nivel, prioridad_caja)
select 45, v.nombre, v.email, v.nivel, v.caja from (values
  ('Carola', 'kine.carola@gmail.com', 'admin',       true),
  ('Noelia', null,                    'supervision', true),
  ('Kathy',  null,                    'garzona',     false),
  ('Chriss', null,                    'garzona',     false),
  ('Gloria', null,                    'garzona',     false),
  ('Mauro',  null,                    'admin',       false)
) as v(nombre, email, nivel, caja)
where not exists (select 1 from cdm_equipo e where e.tenant_id = 45 and e.nombre = v.nombre);

commit;
