import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * El `npm ci` de EAS (Linux, npm 10) exige que el `package-lock.json` tenga TODAS las dependencias de cada paquete listado,
 * también las de los opcionales de otras plataformas. npm en Windows a veces las quita al instalar algo (pasó el 29/11 y el
 * 01/12 con `@emnapi/*`, que trae `vitest`) y el APK falla en «Install dependencies». Esta prueba lo detecta antes de compilar.
 * Si falla: completar el lock con Docker (ver README, «Si cambian las dependencias»).
 */
const lock = JSON.parse(readFileSync(new URL('./package-lock.json', import.meta.url), 'utf8'));
const paquetes = lock.packages;

/** Ruta en el lock donde Node encontraría `dep` pedida desde `desde` (sube por los node_modules como hace Node). */
function resuelve(desde, dep) {
  let base = desde;
  for (;;) {
    if (paquetes[`${base ? `${base}/` : ''}node_modules/${dep}`]) return true;
    if (!base) return false;
    const i = base.lastIndexOf('/node_modules/');
    base = i >= 0 ? base.slice(0, i) : '';
  }
}

describe('package-lock.json listo para el npm ci de EAS (Linux)', () => {
  it('cada dependencia (normal u opcional) de cada paquete del lock tiene su entrada', () => {
    const faltan = [];
    for (const [ruta, info] of Object.entries(paquetes)) {
      for (const dep of Object.keys({ ...info.dependencies, ...info.optionalDependencies })) {
        // Las opcionales DE la raíz o de un paquete que npm no pudo listar no cuentan; las de un paquete listado, sí.
        if (!resuelve(ruta, dep) && !(info.optionalDependencies?.[dep] && !info.dependencies?.[dep] && ruta === '')) faltan.push(`${ruta || '(raíz)'} → ${dep}`);
      }
    }
    expect(faltan).toEqual([]);
  });
});
