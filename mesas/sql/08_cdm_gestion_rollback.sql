select cron.unschedule('cdm-gestion-tick');
drop function if exists cdm_plan(date, date);
drop table if exists cdm_propuesta, cdm_huesped_solicitud, cdm_pendiente, cdm_nota, cdm_mensaje_lectura, cdm_mensaje, cdm_hab_hecho, cdm_hab_rutina cascade;
-- Vaciar y borrar el bucket `cdm-notas` desde el panel de Storage si se quiere eliminar los audios.
