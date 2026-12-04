# Casa Di Mauro — Gestión de Mesas

Sistema interno **independiente** de Atiende y Rayen (sin IA, sin conversación). Conecta el celular del cliente (QR de la mesa) con los celulares del equipo.

| Pieza | Dónde |
|---|---|
| Landing del cliente | `https://dimauro.cl/mesa.html?mesa=01` … `?mesa=13` (permanentes) — `prototipo-casa-di-mauro/mesa.html` |
| App del equipo (PWA) | `https://dimauro.cl/equipo/` — `prototipo-casa-di-mauro/equipo/` |
| API | Edge Function `cdm-mesas` (Supabase `fnxflyrtedpigkcyhrbz`) — `mesas/edge/cdm-mesas/index.ts` |
| Base de datos | `sala_*` (migraciones 01/02/05 previas) + `cdm_*` (`mesas/sql/06_…`, con rollback). Negocio 45. |
| QR | `mesas/qr/qr-mesa-01.svg` … `13.svg` |

## Seguridad
- El navegador del cliente no tiene ninguna clave: la función resuelve mesa → token interno y negocio 45 en el servidor.
- Límite de ritmo por IP y por mesa; un llamado vigente por motivo y mesa (no se duplica).
- El equipo entra con un **código de 8 dígitos enviado a su correo**; solo entran correos habilitados en `cdm_equipo`. Sin contraseñas ni cuentas de Fudo.
- El personal de mesas **no** recibe roles ni acceso al backoffice de Atiende (tablas propias `cdm_*`).
- Claves VAPID/tick: tabla `cdm_secretos` (sin acceso público; solo service_role). No están en el repositorio.
- Escalamiento: pg_cron `cdm-mesas-tick` cada 10 s. Cuenta sin tomar a los 60 s → aviso a todo el equipo; atención sin tomar a los 90 s → reaviso (`cdm_config`).

## Instalación para el equipo
1. Abrir **https://dimauro.cl/equipo/** en el celular.
2. Escribir el correo, tocar *Recibir código*, ingresar el código de 8 dígitos.
3. **iPhone**: Safari → Compartir ⬆ → *Agregar a pantalla de inicio* → abrir desde el ícono (iOS 16.4+). **Android**: Chrome → menú ⋮ → *Instalar app*.
4. Tocar **Sonido** y aceptar permisos. Menú ☰ → *Probar aviso en este teléfono*.
5. Administración (Carola, Mauro): menú ☰ → *Equipo y accesos* para registrar el correo de cada persona.

## Rollback
`mesas/sql/06_cdm_mesas_equipo_push_avisos_rollback.sql` (desprograma el cron y elimina `cdm_*`). La landing vuelve al estado anterior revirtiendo el commit en `main-6fxfs4`.
