import { useFocusEffect } from '@react-navigation/native';
import { memo, useCallback, useRef, useState } from 'react';
import { FlatList, RefreshControl, Text, View } from 'react-native';
import { mensajeDeError } from '../api/client';
import { buscarVuelos } from '../api/movil';
import { SONDEO_MS } from '../config';
import { formatoDinero, formatoDuracion, formatoFecha, formatoHora } from '../lib/reglas';
import type { PropsDe } from '../navigation/AppNavigator';
import type { Itinerario, Oferta } from '../types';
import { Cargando, COLOR, EstadoLista, estilos, Tarjeta, useRellenoInferior } from '../ui/componentes';

/**
 * Resultados = el catálogo (guía §6.D): los 4 estados (cargando, error con Reintentar, vacío, datos), pull-to-refresh y un
 * sondeo silencioso cada 12 s que se DETIENE al salir de la pantalla (también al pasar al detalle). Si el sondeo falla se
 * conserva lo último real: nunca se muestran datos inventados.
 */
export default function ResultadosScreen({ route, navigation }: PropsDe<'Resultados'>) {
  const { busqueda } = route.params;
  const relleno = useRellenoInferior();
  const [ofertas, setOfertas] = useState<Oferta[]>([]);
  const [cargando, setCargando] = useState(true);
  const [refrescando, setRefrescando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enCurso = useRef(false);

  const cargar = useCallback(
    async (silencioso = false) => {
      if (enCurso.current) return; // no solapar peticiones
      enCurso.current = true;
      try {
        setOfertas(await buscarVuelos(busqueda));
        setError(null);
      } catch (e) {
        if (!silencioso) setError(mensajeDeError(e));
      } finally {
        enCurso.current = false;
        setCargando(false);
      }
    },
    [busqueda],
  );

  useFocusEffect(
    useCallback(() => {
      void cargar();
      const id = setInterval(() => void cargar(true), SONDEO_MS);
      return () => clearInterval(id); // sin esto seguiría llamando a la API fuera de la pantalla
    }, [cargar]),
  );

  const onRefresh = useCallback(async () => {
    setRefrescando(true);
    try {
      await cargar();
    } finally {
      setRefrescando(false);
    }
  }, [cargar]);

  if (cargando && ofertas.length === 0) return <Cargando />;

  return (
    <FlatList
      style={estilos.pantalla}
      data={ofertas}
      keyExtractor={(o) => o.offerId}
      contentContainerStyle={[ofertas.length === 0 ? { flexGrow: 1 } : estilos.contenido, relleno]}
      refreshControl={<RefreshControl refreshing={refrescando} onRefresh={onRefresh} colors={[COLOR.primario]} />}
      ListHeaderComponent={
        ofertas.length > 0 ? (
          <Text style={estilos.suave}>
            {busqueda.origen} → {busqueda.destino} · {formatoFecha(busqueda.fechaIda)}
            {busqueda.fechaRegreso ? ` – ${formatoFecha(busqueda.fechaRegreso)}` : ''} · se actualiza solo
          </Text>
        ) : undefined
      }
      ListEmptyComponent={<EstadoLista error={error} vacio="No hay vuelos disponibles para esa búsqueda." onReintentar={() => void cargar()} />}
      renderItem={({ item }) => <OfertaItem oferta={item} onPress={() => navigation.navigate('Detalle', { oferta: item, pasajeros: busqueda.pasajeros })} />}
    />
  );
}

const OfertaItem = memo(function OfertaItem({ oferta, onPress }: { oferta: Oferta; onPress: () => void }) {
  return (
    <Tarjeta onPress={onPress}>
      {oferta.itinerarios.map((it, i) => (
        <TramoResumen key={it.itineraryId || i} itinerario={it} etiqueta={oferta.itinerarios.length > 1 ? (i === 0 ? 'Ida' : 'Regreso') : null} />
      ))}
      <View style={estilos.entre}>
        <Text style={estilos.suave}>Desde, para todos los pasajeros</Text>
        <Text style={[estilos.subtitulo, { color: COLOR.primario }]}>{formatoDinero(oferta.total)}</Text>
      </View>
    </Tarjeta>
  );
});

export function TramoResumen({ itinerario, etiqueta }: { itinerario: Itinerario; etiqueta: string | null }) {
  return (
    <View style={{ gap: 2 }}>
      {etiqueta ? <Text style={estilos.suave}>{etiqueta} · {formatoFecha(itinerario.salida.hora)}</Text> : <Text style={estilos.suave}>{formatoFecha(itinerario.salida.hora)}</Text>}
      <View style={estilos.entre}>
        <Text style={estilos.subtitulo}>
          {formatoHora(itinerario.salida.hora)} {itinerario.salida.aeropuerto} → {formatoHora(itinerario.llegada.hora)} {itinerario.llegada.aeropuerto}
        </Text>
      </View>
      <Text style={estilos.suave}>
        {itinerario.escalas === 0 ? 'Directo' : `${itinerario.escalas} escala${itinerario.escalas > 1 ? 's' : ''}`} · {formatoDuracion(itinerario.duracionMinutos)} · {itinerario.vuelos.join(', ')}
      </Text>
    </View>
  );
}
