begin;
select cron.unschedule('cdm-mesas-tick') where exists (select 1 from cron.job where jobname = 'cdm-mesas-tick');
drop function if exists public.cdm_vincular(uuid, text, int), public.cdm_panel(uuid, int, int), public.cdm_tomar(uuid, int, uuid),
  public.cdm_resolver(uuid, int, uuid), public.cdm_cerrar(uuid, int, uuid), public.cdm_reclamar_aviso(uuid, text),
  public.cdm_por_escalar(int), public.cdm_limpiar_sesiones(int);
drop table if exists cdm_avisos, cdm_push, cdm_config, cdm_equipo;
commit;
