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


## Fase 2 · Sectores, claves en el QR y accesos

- **Sectores** (solo ubicación/coordinación; cualquier persona puede atender cualquier mesa): Salón 01–04 · Terraza 05–09 · Jardín 10–13. La app del equipo agrupa por sector y tiene filtros Todas/Salón/Terraza/Jardín (se recuerda el último). Los avisos dicen p. ej. «Mesa 07 · Terraza · Solicita su cuenta».
- **QR seguro**: cada mesa tiene una clave aleatoria de 80 bits (`cdm_mesa_clave`). La URL es `https://dimauro.cl/mesa.html?mesa=NN&k=<clave>`; sin la clave correcta el servidor responde 404 y no registra nada. Los intentos con clave inválida tienen tope por IP (20 / 10 min → 429). Se mantienen el tope por IP/mesa y la deduplicación de llamados. El número visible sigue siendo 01–13.
- **Cambiar la clave de una mesa** (si un QR se filtra): `update cdm_mesa_clave set clave = encode(gen_random_bytes(10),'hex') where mesa_id = (select id from sala_mesas where tenant_id=45 and codigo='NN');` y reimprimir ese QR.
- **Accesos**: lista blanca `cdm_equipo` con los correos reales; el primer ingreso con código por correo vincula la cuenta. Quien no esté en la lista no entra aunque reciba un código.
- Migración: `sql/07_cdm_mesas_sectores_y_claves_qr.sql` (rollback incluido).

### Direcciones definitivas de los QR

| Mesa | Sector | URL |
|---|---|---|
| 01 | Salón | `https://dimauro.cl/mesa.html?mesa=01&k=c82e05e2c245b0c08b14` |
| 02 | Salón | `https://dimauro.cl/mesa.html?mesa=02&k=59a194047a5fe00052dd` |
| 03 | Salón | `https://dimauro.cl/mesa.html?mesa=03&k=ef32e885900902131f95` |
| 04 | Salón | `https://dimauro.cl/mesa.html?mesa=04&k=2e33db76dcaba9f149c7` |
| 05 | Terraza | `https://dimauro.cl/mesa.html?mesa=05&k=a3e4b7a6556f52b93e0c` |
| 06 | Terraza | `https://dimauro.cl/mesa.html?mesa=06&k=9e93131cef0af9cf7cb1` |
| 07 | Terraza | `https://dimauro.cl/mesa.html?mesa=07&k=f39849a4ec92a0b929a1` |
| 08 | Terraza | `https://dimauro.cl/mesa.html?mesa=08&k=a502229798733e9fccd8` |
| 09 | Terraza | `https://dimauro.cl/mesa.html?mesa=09&k=fc29e5cf4af02f0d8785` |
| 10 | Jardín | `https://dimauro.cl/mesa.html?mesa=10&k=e86ccd4de9923057e275` |
| 11 | Jardín | `https://dimauro.cl/mesa.html?mesa=11&k=48039ee3cf00ecd1aef0` |
| 12 | Jardín | `https://dimauro.cl/mesa.html?mesa=12&k=ee63d752efaae8fd829f` |
| 13 | Jardín | `https://dimauro.cl/mesa.html?mesa=13&k=b3ef8b797cad3bf78c30` |
