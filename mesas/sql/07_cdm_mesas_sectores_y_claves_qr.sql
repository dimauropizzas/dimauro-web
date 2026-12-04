-- 07 · Sectores (Salón 01-04, Terraza 05-09, Jardín 10-13) y clave individual por mesa para el QR.
-- Ya aplicada en producción como `cdm_mesas_07_sectores_y_claves_qr`. Idempotente.
-- Las mesas y sus identificadores NO se duplican ni cambian: solo se actualiza su sector.
create table if not exists cdm_mesa_clave (
  mesa_id uuid primary key references sala_mesas(id) on delete cascade,
  tenant_id integer not null,
  clave text not null unique check (clave ~ '^[0-9a-f]{20}$'),
  creada_en timestamptz not null default now()
);
alter table cdm_mesa_clave enable row level security; -- sin políticas: solo service_role (Edge Function)

-- Sectores: usar los existentes por nombre; crear los que falten.
insert into sala_sectores (tenant_id, nombre)
select 45, n from (values ('Salón'),('Terraza'),('Jardín')) v(n)
where not exists (select 1 from sala_sectores s where s.tenant_id = 45 and s.nombre = v.n);

update sala_mesas m set sector_id = (select id from sala_sectores s where s.tenant_id = 45 and s.nombre =
  case when m.codigo between '01' and '04' then 'Salón' when m.codigo between '05' and '09' then 'Terraza' else 'Jardín' end)
where m.tenant_id = 45 and m.codigo between '01' and '13';

-- Una clave aleatoria de 20 hex (80 bits) por mesa; no se regenera si ya existe.
insert into cdm_mesa_clave (mesa_id, tenant_id, clave)
select m.id, 45, encode(gen_random_bytes(10), 'hex') from sala_mesas m
where m.tenant_id = 45 and m.activo and not exists (select 1 from cdm_mesa_clave c where c.mesa_id = m.id);

-- cdm_por_escalar ahora devuelve también el sector (ver definición vigente en la base).
