import * as Crypto from 'expo-crypto';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { mensajeDeError, operacionRechazada } from '../api/client';
import { type Intencion, intencionPara } from '../lib/idempotencia';
import { cancelarReserva, cotizarCancelacion, hacerCheckIn, obtenerVoucher } from '../api/movil';
import { SONDEO_MS } from '../config';
import { formatoDinero, formatoFecha, formatoHora, puedeCancelar, puedeHacerCheckIn, segundosHasta, textoEstadoReserva, valorQr } from '../lib/reglas';
import type { PropsDe } from '../navigation/AppNavigator';
import type { Cotizacion, Voucher } from '../types';
import { Aviso, Boton, Cargando, COLOR, estilos, Opciones, Tarjeta, useRellenoInferior } from '../ui/componentes';

const EN_CURSO = new Set(['PENDING', 'PENDING_PAYMENT', 'TICKET_ISSUING', 'CHANGE_PENDING', 'CANCELLATION_PENDING']);

/**
 * Voucher (guía §6.A–§6.C): el QR con el identificador REAL (el código del pase tras el check-in; antes, el PNR), el check-in
 * y la cancelación. La app solo ofrece lo que el backend permitiría; si igual lo rechaza, se muestra su mensaje.
 */
export default function VoucherScreen({ route }: PropsDe<'Voucher'>) {
  const { bookingId } = route.params;
  const relleno = useRellenoInferior();
  const [voucher, setVoucher] = useState<Voucher | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refrescando, setRefrescando] = useState(false);
  const [pase, setPase] = useState('0');
  const [accion, setAccion] = useState<'checkin' | 'cotizar' | 'cancelar' | null>(null);
  const [cotizacion, setCotizacion] = useState<Cotizacion | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  // Una clave por intención (§5.1): si el check-in o la cancelación se reintentan, el backend no repite la operación. Si el
  // servidor la RECHAZA (4xx), no se hizo: el siguiente intento lleva otra clave (si no, el ESB repetiría el mismo error).
  const claveCheckIn = useRef(Crypto.randomUUID());
  // Cancelar: la clave va con la cotización (una cotización nueva es otra intención).
  const intencionCancelar = useRef<Intencion | null>(null);

  const cargar = useCallback(async () => {
    try {
      setVoucher(await obtenerVoucher(bookingId));
      setError(null);
    } catch (e) {
      setError(mensajeDeError(e));
    }
  }, [bookingId]);
  useEffect(() => void cargar(), [cargar]);

  // Mientras la reserva sigue en curso (p. ej. emitiendo boletos), se vuelve a consultar cada 12 s.
  const estado = voucher?.estado ?? '';
  useEffect(() => {
    if (!EN_CURSO.has(estado)) return;
    const id = setInterval(() => void cargar(), SONDEO_MS);
    return () => clearInterval(id);
  }, [estado, cargar]);

  async function checkIn() {
    if (accion) return;
    setAccion('checkin');
    setAviso(null);
    try {
      setVoucher(await hacerCheckIn(bookingId, claveCheckIn.current));
      setPase('0');
      setAviso('Check-in hecho: tu pase de abordar está listo.');
    } catch (e) {
      if (operacionRechazada(e)) claveCheckIn.current = Crypto.randomUUID();
      setAviso(mensajeDeError(e));
    } finally {
      setAccion(null);
    }
  }

  async function cotizar() {
    if (accion) return;
    setAccion('cotizar');
    setAviso(null);
    try {
      setCotizacion(await cotizarCancelacion(bookingId));
    } catch (e) {
      setAviso(mensajeDeError(e));
    } finally {
      setAccion(null);
    }
  }

  async function cancelar() {
    if (accion || !cotizacion) return;
    setAccion('cancelar');
    try {
      intencionCancelar.current = intencionPara(intencionCancelar.current, { bookingId, quoteId: cotizacion.quoteId }, () => Crypto.randomUUID());
      const resultado = await cancelarReserva(bookingId, cotizacion.quoteId, 'Cancelada desde la app móvil', intencionCancelar.current.clave);
      // Refresco inmediato (§6.C): se pinta el estado que devolvió el servidor y luego se recarga lo que quedó registrado.
      setVoucher((v) => (v ? { ...v, estado: resultado.estado } : v));
      setCotizacion(null);
      // Solo se dice «cancelada» si el servidor lo confirma (guía de vuelos); si sigue en curso, se dice así y se vuelve a consultar.
      const reembolso = resultado.reembolso ? ` Reembolso: ${formatoDinero(resultado.reembolso)}.` : '';
      setAviso(resultado.estado === 'CANCELLED' ? `Reserva cancelada.${reembolso}` : `La cancelación está en curso; te mostraremos el estado final aquí.${reembolso}`);
      // Mis reservas se recarga sola al volver a ella (y descarta cualquier sondeo que haya salido antes, `epoch`).
      await cargar();
    } catch (e) {
      if (operacionRechazada(e)) {
        intencionCancelar.current = null;
        // p. ej. la cotización venció (QUOTE_EXPIRED): hay que pedir otra.
        setCotizacion(null);
      }
      setAviso(mensajeDeError(e));
    } finally {
      setAccion(null);
    }
  }

  if (!voucher && !error) return <Cargando />;
  if (!voucher) {
    return (
      <View style={[estilos.pantalla, estilos.contenido]}>
        <Aviso texto={error ?? 'No se pudo cargar la reserva.'} />
        <Boton titulo="Reintentar" onPress={() => void cargar()} />
      </View>
    );
  }

  const salida = voucher.tramos[0]?.salida.hora ?? null;
  const indice = Number(pase);
  const paseActual = voucher.pases[indice];
  const nombre = (id: string) => voucher.pasajeros.find((p) => p.passengerId === id)?.nombre ?? id;
  const cancelada = voucher.estado === 'CANCELLED';

  return (
    <ScrollView
      style={estilos.pantalla}
      contentContainerStyle={[estilos.contenido, relleno]}
      refreshControl={
        <RefreshControl
          refreshing={refrescando}
          colors={[COLOR.primario]}
          onRefresh={async () => {
            setRefrescando(true);
            await cargar();
            setRefrescando(false);
          }}
        />
      }
    >
      <Tarjeta>
        <View style={estilos.entre}>
          <Text style={estilos.suave}>Código de reserva</Text>
          <Text style={[estilos.suave, cancelada && { color: COLOR.error }]}>{textoEstadoReserva(voucher.estado)}</Text>
        </View>
        <Text style={[estilos.titulo, { fontSize: 28, letterSpacing: 2 }]}>{voucher.pnr}</Text>
      </Tarjeta>

      {!cancelada ? (
        <Tarjeta>
          {voucher.pases.length > 1 ? (
            <Opciones
              opciones={voucher.pases.map((p, i) => ({ valor: String(i), texto: `${nombre(p.passengerId).split(' ')[0]} · ${voucher.tramos.find((t) => t.segmentId === p.segmentId)?.vuelo ?? `tramo ${i + 1}`}` }))}
              valor={pase}
              onChange={setPase}
            />
          ) : null}
          <View style={{ alignItems: 'center', padding: 12 }}>
            <QRCode value={valorQr(voucher, indice)} size={220} color={COLOR.primarioOscuro} backgroundColor="white" />
          </View>
          {paseActual ? (
            <Text style={[estilos.texto, { textAlign: 'center' }]}>
              {nombre(paseActual.passengerId)} · asiento {paseActual.asiento}
              {paseActual.puerta ? ` · puerta ${paseActual.puerta}` : ''}
              {paseActual.grupo ? ` · grupo ${paseActual.grupo}` : ''}
            </Text>
          ) : (
            <Text style={[estilos.suave, { textAlign: 'center' }]}>Muestra este código en el aeropuerto. Tras el check-in verás aquí tu pase de abordar.</Text>
          )}
        </Tarjeta>
      ) : null}

      {voucher.tramos.map((t) => (
        <Tarjeta key={t.segmentId || t.vuelo}>
          <Text style={estilos.suave}>
            {t.vuelo} · {formatoFecha(t.salida.hora)}
          </Text>
          <Text style={estilos.subtitulo}>
            {formatoHora(t.salida.hora)} {t.salida.aeropuerto} → {formatoHora(t.llegada.hora)} {t.llegada.aeropuerto}
          </Text>
        </Tarjeta>
      ))}
      <Tarjeta>
        <Text style={estilos.subtitulo}>Pasajeros</Text>
        {voucher.pasajeros.map((p) => {
          // 1.1.0: el boleto electrónico de cada pasajero (se emite al confirmar la reserva).
          const boleto = voucher.boletos.find((b) => b.passengerId === p.passengerId);
          return (
            <View key={p.passengerId} style={{ gap: 2 }}>
              <Text style={estilos.texto}>{p.nombre}</Text>
              {boleto ? <Text style={estilos.suave}>{boleto.numero ? `Boleto ${boleto.numero}` : 'Boleto en emisión'} · {textoEstadoBoleto(boleto.estado)}</Text> : null}
            </View>
          );
        })}
      </Tarjeta>

      {aviso ? <Aviso texto={aviso} tipo="info" /> : null}
      {puedeHacerCheckIn(voucher.estado, salida) && voucher.pases.length === 0 ? <Boton titulo="Hacer check-in" cargando={accion === 'checkin'} onPress={() => void checkIn()} /> : null}
      {!puedeHacerCheckIn(voucher.estado, salida) && voucher.estado === 'CONFIRMED' && voucher.pases.length === 0 ? (
        <Text style={estilos.suave}>El check-in abre 48 horas antes de la salida.</Text>
      ) : null}

      {puedeCancelar(voucher.estado, salida) && !cotizacion ? <Boton titulo="Cancelar reserva" secundario cargando={accion === 'cotizar'} onPress={() => void cotizar()} /> : null}
      {cotizacion ? (
        <Tarjeta>
          <Text style={estilos.subtitulo}>¿Cancelar la reserva?</Text>
          <Text style={estilos.texto}>
            {cotizacion.reembolsable ? `Te reembolsamos ${formatoDinero(cotizacion.reembolso)}` : 'Esta tarifa no es reembolsable'}
            {cotizacion.penalidad && cotizacion.penalidad.total > 0 ? ` (penalidad ${formatoDinero(cotizacion.penalidad)})` : ''}.
          </Text>
          <Text style={estilos.suave}>Esta cotización vale por {Math.max(1, Math.round(segundosHasta(cotizacion.expiraEn) / 60))} min.</Text>
          <Boton titulo="Sí, cancelar" peligro cargando={accion === 'cancelar'} onPress={() => void cancelar()} />
          <Boton titulo="No, mantener" secundario onPress={() => setCotizacion(null)} />
        </Tarjeta>
      ) : null}
    </ScrollView>
  );
}

const ESTADOS_BOLETO: Record<string, string> = { PENDING: 'pendiente', ISSUING: 'emitiéndose', ISSUED: 'emitido', FAILED: 'falló la emisión', VOIDED: 'anulado', REFUNDED: 'reembolsado' };
const textoEstadoBoleto = (estado: string) => ESTADOS_BOLETO[estado] ?? estado;
