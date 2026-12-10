// La carta manda en Rayen: aquí solo se superponen precios y agotados sobre la carta de la web. Si no se puede leer, la web queda como está.
const URL_CARTA = "https://atiende-bot-production-4757.up.railway.app/api/carta-publica/v1/45";

export type EntradaCarta = { nombre: string; precio: number | null; disponible: boolean };
export type CartaRayen = { productos: EntradaCarta[]; ingredientes: EntradaCarta[] };
type Local = { name: string; price?: number; agotado?: boolean };

export function normalizar(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s*\d+\s*(cc|ml)\b/g, "").replace(/\s+/g, " ").trim();
}

// «Rukapillán» en la web es «Hamburguesa Rukapillán» en Rayen: se aceptan esos prefijos, nunca coincidencias parciales.
export function buscar(nombre: string, entradas: EntradaCarta[], prefijos: string[] = []): EntradaCarta | undefined {
  const posibles = ["", ...prefijos].map((p) => normalizar(`${p} ${nombre}`));
  return entradas.find((e) => posibles.includes(normalizar(e.nombre)));
}

export function aplicar(locales: Local[], entradas: EntradaCarta[], prefijos: string[] = []): void {
  for (const local of locales) {
    const e = buscar(local.name, entradas, prefijos);
    if (!e) continue;
    local.agotado = !e.disponible;
    if (e.precio && e.precio > 0 && typeof local.price === "number") local.price = e.precio;
  }
}

// Tarjetas genéricas de la web («Sandwich», «Burger», «Bebidas»): se agotan cuando Rayen tiene apagadas TODAS las opciones.
export const GRUPOS: Record<string, string[]> = { Burger: ["burger ", "hamburguesa "], Sandwich: ["sandwich "], Bebidas: ["coca-cola", "sprite", "fanta"] };

export function agotarGrupos(locales: Local[], entradas: EntradaCarta[]): void {
  for (const local of locales) {
    const inicios = GRUPOS[local.name];
    if (!inicios) continue;
    const opciones = entradas.filter((e) => inicios.some((i) => normalizar(e.nombre).startsWith(i.trimEnd())));
    if (opciones.length) local.agotado = opciones.every((e) => !e.disponible);
  }
}

export async function leerCarta(): Promise<CartaRayen | null> {
  try {
    const r = await fetch(URL_CARTA, { signal: AbortSignal.timeout(6000) });
    const j = await r.json();
    return r.ok && j.ok && Array.isArray(j.productos) && Array.isArray(j.ingredientes) ? j : null;
  } catch {
    return null;
  }
}
