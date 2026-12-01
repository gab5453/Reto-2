import { useFocusEffect } from '@react-navigation/native';
import { memo, useCallback, useRef, useState } from 'react';
import { FlatList, RefreshControl, Text, View } from 'react-native';
import { mensajeDeError } from '../api/client';
import { listarMisReservas } from '../api/movil';
import { SONDEO_MS } from '../config';
import { badgeVuelo, formatoDinero, formatoFecha, formatoHora, textoEstadoReserva } from '../lib/reglas';
import type { PropsDe } from '../navigation/AppNavigator';
import type { ReservaResumen } from '../types';
import { Boton, Cargando, COLOR, EstadoLista, estilos, Tarjeta, useRellenoInferior } from '../ui/componentes';

/**
 * Mis reservas (guía §6.C y §6.D): una sola petición trae cada reserva con su hora de salida y el estado del vuelo (lo agrega
 * el BFF Móvil). Pull-to-refresh y sondeo de 12 s mientras la pantalla está visible. `epoch` descarta una respuesta de sondeo
 * que salió ANTES de una acción (cancelar, refrescar): así un GET lento no repinta CONFIRMED sobre una reserva cancelada.
 */
export default function MisReservasScreen({ navigation }: PropsDe<'MisReservas'>) {

  const relleno = useRellenoInferior();
  const [reservas, setReservas] = useState<ReservaResumen[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);
  const [refrescando, setRefrescando] = useState(false);
  const [masCargando, setMasCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const epoch = useRef(0);
  const enCurso = useRef(false);

  // ¿El cliente cargó más páginas con «Ver más»? Entonces el sondeo actualiza solo la primera y conserva las demás.
  const paginasExtra = useRef(false);

  const cargar = useCallback(async (silencioso = false) => {
    if (silencioso && enCurso.current) return;
    enCurso.current = true;
    const miEpoch = silencioso ? epoch.current : ++epoch.current;
    try {
      const pagina = await listarMisReservas();
      if (miEpoch !== epoch.current) return; // llegó tarde: hubo una acción después
      if (silencioso && paginasExtra.current) {
        // Primera página al día + las reservas de las páginas siguientes que ya se veían (el cursor sigue donde estaba).
        setReservas((prev) => [...pagina.reservas, ...prev.filter((r) => !pagina.reservas.some((p) => p.bookingId === r.bookingId))]);
      } else {
        paginasExtra.current = false;
        setReservas(pagina.reservas);
        setCursor(pagina.siguienteCursor);
      }
      setError(null);
    } catch (e) {
      if (!silencioso && miEpoch === epoch.current) setError(mensajeDeError(e));
    } finally {
      enCurso.current = false;
      setCargando(false);
    }
  }, []);

  // Al volver del voucher (p. ej. tras cancelar) se recarga de inmediato y se reanuda el sondeo.
  useFocusEffect(
    useCallback(() => {
      void cargar();
      const id = setInterval(() => void cargar(true), SONDEO_MS);
      return () => clearInterval(id);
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

  async function cargarMas() {
    if (!cursor || masCargando) return;
    setMasCargando(true);
    try {
      const pagina = await listarMisReservas(cursor);
      setReservas((prev) => [...prev, ...pagina.reservas.filter((r) => !prev.some((p) => p.bookingId === r.bookingId))]);
      setCursor(pagina.siguienteCursor);
      paginasExtra.current = true;
    } catch (e) {
      setError(mensajeDeError(e));
    } finally {
      setMasCargando(false);
    }
  }

  if (cargando && reservas.length === 0) return <Cargando />;

  return (
    <FlatList
      style={estilos.pantalla}
      data={reservas}
      keyExtractor={(r) => r.bookingId}
      contentContainerStyle={[reservas.length === 0 ? { flexGrow: 1 } : estilos.contenido, relleno]}
      refreshControl={<RefreshControl refreshing={refrescando} onRefresh={onRefresh} colors={[COLOR.primario]} />}
      ListEmptyComponent={<EstadoLista error={error} vacio="Todavía no tienes reservas." onReintentar={() => void cargar()} />}
      ListFooterComponent={cursor ? <Boton titulo="Ver más reservas" secundario cargando={masCargando} onPress={() => void cargarMas()} /> : undefined}
      renderItem={({ item }) => <ReservaItem reserva={item} onPress={() => navigation.navigate('Voucher', { bookingId: item.bookingId })} />}
    />
  );
}

const ReservaItem = memo(function ReservaItem({ reserva, onPress }: { reserva: ReservaResumen; onPress: () => void }) {
  const badge = reserva.vuelo ? badgeVuelo(reserva.vuelo.estado, reserva.vuelo.demoraMinutos) : null;
  const cancelada = reserva.estado === 'CANCELLED';
  return (
    <Tarjeta onPress={onPress}>
      <View style={estilos.entre}>
        <Text style={[estilos.subtitulo, cancelada && { color: COLOR.suave, textDecorationLine: 'line-through' }]}>
          {reserva.origen} → {reserva.destino}
        </Text>
        <Text style={estilos.suave}>{reserva.pnr}</Text>
      </View>
      <Text style={estilos.texto}>
        {formatoFecha(reserva.salida)} · {formatoHora(reserva.salida)}
      </Text>
      <View style={estilos.entre}>
        <Text style={[estilos.suave, cancelada && { color: COLOR.error }]}>{textoEstadoReserva(reserva.estado)}</Text>
        <Text style={estilos.texto}>{formatoDinero(reserva.total)}</Text>
      </View>
      {badge && reserva.vuelo ? (
        <View style={[estilos.badge, { backgroundColor: badge.color }]}>
          <Text style={estilos.badgeTexto}>
            {reserva.vuelo.numero} · {badge.texto}
          </Text>
        </View>
      ) : null}
    </Tarjeta>
  );
});
