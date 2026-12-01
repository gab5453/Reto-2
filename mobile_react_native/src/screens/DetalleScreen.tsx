import { useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { conAsiento, formatoDinero } from '../lib/reglas';
import type { PropsDe } from '../navigation/AppNavigator';
import type { Tarifa } from '../types';
import { Aviso, Boton, COLOR, estilos, PieFijo, Tarjeta, useRellenoInferior } from '../ui/componentes';
import { TramoResumen } from './ResultadosScreen';

const CABINAS: Record<string, string> = { ECONOMY: 'Económica', PREMIUM_ECONOMY: 'Premium', BUSINESS: 'Ejecutiva', FIRST: 'Primera' };
export const nombreCabina = (cabina: string) => CABINAS[cabina] ?? cabina;
const titulo = (marca: string) => (marca ? marca.charAt(0) + marca.slice(1).toLowerCase() : '');

/**
 * Detalle y disponibilidad (§7 Vuelos): una tarifa por tramo, solo de las cabinas con cupos (las trae así el BFF). El precio
 * de cada tarifa es para TODOS los pasajeros; el final se congela al retener la oferta.
 */
export default function DetalleScreen({ route, navigation }: PropsDe<'Detalle'>) {
  const relleno = useRellenoInferior();
  const { oferta, pasajeros } = route.params;
  // Por defecto, la tarifa más barata de cada tramo (la primera: el BFF las ordena por cabina).
  const [elegidas, setElegidas] = useState<(Tarifa | null)[]>(() => oferta.itinerarios.map((it) => it.tarifas[0] ?? null));
  const asientos = conAsiento(pasajeros);

  const total = useMemo(() => {
    if (elegidas.some((t) => !t?.total)) return null;
    return { moneda: elegidas[0]?.total?.moneda ?? 'USD', total: elegidas.reduce((s, t) => s + (t?.total?.total ?? 0), 0) };
  }, [elegidas]);
  const sinCupos = elegidas.some((t) => !t || t.cupos < asientos);

  return (
    <View style={estilos.pantalla}>
    <ScrollView style={estilos.pantalla} contentContainerStyle={[estilos.contenido, relleno]}>
      {oferta.itinerarios.map((it, i) => (
        <Tarjeta key={it.itineraryId || i}>
          <TramoResumen itinerario={it} etiqueta={oferta.itinerarios.length > 1 ? (i === 0 ? 'Ida' : 'Regreso') : null} />
          <View style={{ gap: 8, marginTop: 6 }}>
            {it.tarifas.map((t) => {
              const activa = elegidas[i] === t;
              return (
                <Pressable
                  key={`${t.cabina}-${t.marca}`}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: activa }}
                  onPress={() => setElegidas((prev) => prev.map((x, j) => (j === i ? t : x)))}
                  style={[estilos.tarjeta, { padding: 10 }, activa && { borderColor: COLOR.primario, borderWidth: 2 }]}
                >
                  <View style={estilos.entre}>
                    <Text style={estilos.subtitulo}>
                      {nombreCabina(t.cabina)} · {titulo(t.marca)}
                    </Text>
                    <Text style={[estilos.subtitulo, { color: COLOR.primario }]}>{formatoDinero(t.total)}</Text>
                  </View>
                  <Text style={[estilos.suave, t.cupos < asientos && { color: COLOR.error }]}>
                    {t.cupos < asientos ? `Solo ${t.cupos} cupo${t.cupos > 1 ? 's' : ''}: no alcanza para ${asientos} pasajeros` : `${t.cupos} cupos disponibles`}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </Tarjeta>
      ))}
      <Text style={estilos.suave}>El precio final se congela al retener la oferta en el siguiente paso.</Text>
    </ScrollView>
    {/* La acción principal fija abajo, con el total a la vista (guía de vuelos). */}
    <PieFijo>
      {sinCupos ? <Aviso texto="Elige una tarifa con cupos suficientes para todos los pasajeros." /> : null}
      <View style={estilos.entre}>
        <Text style={estilos.texto}>Total estimado</Text>
        <Text style={[estilos.titulo, { color: COLOR.primario }]}>{formatoDinero(total)}</Text>
      </View>
      <Boton
        titulo="Continuar"
        deshabilitado={sinCupos}
        onPress={() =>
          navigation.navigate('Confirmacion', {
            oferta,
            pasajeros,
            selecciones: oferta.itinerarios.map((it, i) => ({ itineraryId: it.itineraryId, cabina: String(elegidas[i]?.cabina), marca: elegidas[i]?.marca ?? '' })),
          })
        }
      />
    </PieFijo>
    </View>
  );
}
