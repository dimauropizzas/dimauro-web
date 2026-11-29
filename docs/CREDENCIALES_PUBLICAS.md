# Credenciales en el HTML público de dimauro.cl

Todas son **publicables por diseño**: el navegador las necesita. Ninguna es un secreto de servidor. Lo que las protege no es ocultarlas, sino lo que cada una permite hacer y que el servidor decide el negocio.

| Credencial | Para qué | Qué NO permite | Protección |
|---|---|---|---|
| `ca_…` (alojamiento) | Consultar disponibilidad y precios y crear solicitudes de reserva en `/api/alojamiento/v1` | Leer otros negocios, ver reservas de otras personas, confirmar pagos | Negocio resuelto en el servidor; límites por IP; Turnstile en acciones |
| `ct_…` (turismo) | Cupos y reservas de experiencias en `/api/turismo/v1` | Lo mismo: nada fuera de turismo del negocio | Igual que arriba |
| `cw_…` (chat) | Conversar con Rayén en `/api/chat/v1` | Reservar, pagar, elegir otro negocio, leer conversaciones ajenas | Lista de orígenes permitidos (dimauro.cl y www), Turnstile por mensaje, límites por IP, por conversación y diario; historial aislado por conversación |
| Clave de sitio Turnstile | Mostrar el desafío anti-bots | Nada: la clave secreta vive solo en el servidor | Cloudflare valida el hostname |

## Pruebas hechas (29-nov-2026)
- Chat sin credencial: 401. Chat desde un origen ajeno: 403.
- Alojamiento con su credencial desde www.dimauro.cl: 200.
- Chat desde un navegador automatizado: 403 de Turnstile (correcto: bloquea bots).

## Decisión sobre rotar
No se rotan `ca_` ni `ct_`: no son secretos y rotarlas obligaría a cambiar todos los clientes que las usan sin mejorar la seguridad. Se rotarían solo si hubiera abuso. La `cw_` se puede revocar o reemplazar en `chat_web_negocios` sin tocar nada más.

## Qué nunca va en el HTML
Claves secretas de Turnstile, Khipu, Supabase (service role), WhatsApp o del modelo de IA. Los datos bancarios de transferencia son públicos a propósito (el huésped los necesita).
