# Límites permanentes de los proyectos

Este repositorio es **dimauro-web**: el sitio comercial y la experiencia de cliente de **Casa Di Mauro** (hostal, restaurante y experiencias en Licán Ray). El sitio vive en `prototipo-casa-di-mauro/` (HTML estático, servicio Railway `web`, dominios dimauro.cl y www.dimauro.cl).

## Quién es quién
- **dimauro-web** (este repo): sitio comercial y experiencia del cliente de Casa Di Mauro.
- **atiende-web**: landing comercial de Atiende (el producto). No es de Casa Di Mauro.
- **atiende-app**: motor central de inteligencia y operaciones (bot, reservas, conocimiento, pagos). Aquí solo se consume vía API.
- **Casa Di Mauro es un negocio que usa Atiende.** No es Atiende.

## Reglas
1. Rayén en www.dimauro.cl conversa con el motor real de Atiende (`POST /api/chat/v1/mensajes`) usando la credencial publicable `cw_…` (`CDM_CONFIG.chatKey`). El negocio y su conocimiento los resuelve el servidor; el navegador nunca elige ni envía el negocio.
2. No usar el Gateway comercial de prospectos de Atiende como agente de Casa Di Mauro.
3. No trasladar al asistente de Casa Di Mauro promociones de Atiende, precios de suscripción, campañas, instrucciones a prospectos ni flujos de contratación.
4. Sin respuestas pregrabadas en el chat: los chips de preguntas frecuentes solo envían la pregunta al motor.
5. Las credenciales públicas del HTML (`ca_` alojamiento, `ct_` turismo, `cw_` chat, clave de sitio Turnstile) son publicables por diseño: cada una solo permite su propia función y el servidor resuelve el negocio. Los secretos nunca van en el HTML.
6. No inventar disponibilidad, precios ni confirmaciones; cualquier acción comercial se valida en el servidor.
