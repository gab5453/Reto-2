import * as Crypto from 'expo-crypto';
import { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { codigoDeError, mensajeDeError, operacionRechazada } from '../api/client';
import { crearReserva, obtenerAsientos, obtenerPerfil, retenerOferta } from '../api/movil';
import { autorizarPago, type IntentoPago, intentoPara, type Tarjeta as DatosTarjeta, tarjetasDePrueba } from '../api/pagos';
import { useSesion } from '../auth/SesionContext';
import { type Intencion, intencionPara } from '../lib/idempotencia';
import { SONDEO_ASIENTOS_CONFIRMACION_MS } from '../config';
import {
  aFechaIso,
  asientosPerdidos,
  errorNacimiento,
  faltantesPasajero,
  type FechasViaje,
  formatoDinero,
  formatoFechaLarga,
  mensajeAsientosPerdidos,
  pasajeroDesdePerfil,
  pasajerosVacios,
  rangoNacimiento,
  restarAnios,
  segundosHasta,
  sinPerdidos,
} from '../lib/reglas';
import type { PropsDe } from '../navigation/AppNavigator';
import type { Hold, PasajeroReserva, Perfil } from '../types';
import { Aviso, Boton, Campo, CampoFecha, Cargando, COLOR, estilos, Opciones, PieFijo, Tarjeta, useRellenoInferior } from '../ui/componentes';
import { SelectorAsientos } from './SelectorAsientos';

const dia = (iso: string) => new Date(`${iso}T12:00:00`);

const TIPOS: Record<PasajeroReserva['passengerType'], string> = { ADULT: 'Adulto', YOUTH: 'Joven', CHILD: 'Niño', INFANT: 'Infante' };

/**
 * Confirmación (guía §1.1 y §5.1): retiene la oferta, pide los pasajeros y la tarjeta y crea UNA reserva atómica.
 * - Cada intención tiene su `Idempotency-Key`, generada UNA vez (useRef) y reutilizada en los reintentos: un timeout o un doble
 *   toque nunca crean dos holds ni dos reservas.
 * - La tarjeta va a la Payment API; la autorización se guarda y se reutiliza si la reserva falla y se reintenta (no se cobra dos veces).
 * - Sin carrito: una oferta, un `POST /reservas`.
 */
export default function ConfirmacionScreen({ route, navigation }: PropsDe<'Confirmacion'>) {
  const { oferta, selecciones, pasajeros } = route.params;
  const { sesion } = useSesion();
  const relleno = useRellenoInferior();
  const hoy = aFechaIso(new Date());
  // Fechas del viaje para validar edades y el pasaporte (las mismas que usa el backend: primer y último vuelo).
  const viaje: FechasViaje = {
    primero: oferta.itinerarios[0]?.salida.hora?.slice(0, 10) ?? hoy,
    ultimo: (oferta.itinerarios.at(-1)?.llegada.hora ?? oferta.itinerarios.at(-1)?.salida.hora)?.slice(0, 10) ?? hoy,
  };
  const claveHold = useRef(Crypto.randomUUID());
  // Reserva: una clave por INTENCIÓN (mismo cuerpo); si el cliente corrige algo tras un rechazo, otra clave (lib/idempotencia).
  const intencionReserva = useRef<Intencion | null>(null);
  const referenciaPago = useRef<string | null>(null);
  // El intento de pago vigente (misma tarjeta y monto): un reintento repite la misma autorización en la pasarela.
  const intentoPago = useRef<IntentoPago | null>(null);
  const enviando = useRef(false);

  const [hold, setHold] = useState<Hold | null>(null);
  const [errorHold, setErrorHold] = useState<string | null>(null);
  const [restantes, setRestantes] = useState(0);
  // Pasajeros vacíos: quien compra no siempre viaja. Solo el CONTACTO de la reserva se propone con el correo de la cuenta.
  const [lista, setLista] = useState<PasajeroReserva[]>(() =>
    pasajerosVacios(pasajeros).map((p, i) => (i === 0 ? { ...p, contact: { email: sesion?.usuario.email ?? '', phone: '' } } : p)),
  );
  // «Viajo yo» (opcional, apagado): copia el perfil guardado al primer pasajero.
  const [viajoYo, setViajoYo] = useState(false);
  const [cargandoPerfil, setCargandoPerfil] = useState(false);
  const [avisoPerfil, setAvisoPerfil] = useState<string | null>(null);
  const perfil = useRef<Perfil | null>(null);
  // Asientos (opcional): segmentId → passengerId → asiento.
  const [asientos, setAsientos] = useState<Record<string, Record<string, string>>>({});
  const [eligiendo, setEligiendo] = useState<{ segmentId: string; vuelo: string; cabina: string } | null>(null);
  // «Tu asiento ya fue reservado»: lo pone el sondeo de asientos (o la revisión antes de pagar) al quitar uno.
  const [avisoAsientos, setAvisoAsientos] = useState<string | null>(null);
  const asientosActuales = useRef(asientos);
  asientosActuales.current = asientos;
  const revisandoAsientos = useRef(false);
  const [tarjeta, setTarjeta] = useState<DatosTarjeta>({ titular: '', numero: '', mes: 12, anio: new Date().getFullYear() + 2, cvv: '' });
  const [faltan, setFaltan] = useState<string[]>([]);
  const [procesando, setProcesando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const retener = useCallback(async () => {
    setErrorHold(null);
    try {
      setHold(await retenerOferta(oferta.offerId, selecciones, pasajeros, claveHold.current));
    } catch (e) {
      if (operacionRechazada(e)) claveHold.current = Crypto.randomUUID(); // no se hizo: el reintento es otra intención
      setErrorHold(mensajeDeError(e));
    }
  }, [oferta.offerId, selecciones, pasajeros]);
  useEffect(() => void retener(), [retener]);

  // Cuenta regresiva del hold (precio y cupos congelados por unos minutos).
  useEffect(() => {
    if (!hold?.expiraEn) return;
    const tick = () => setRestantes(segundosHasta(hold.expiraEn));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [hold]);

  const cambiar = (i: number, cambios: Partial<PasajeroReserva>) => setLista((prev) => prev.map((p, j) => (j === i ? { ...p, ...cambios } : p)));
  // Un solo contacto para la reserva: el del primer pasajero se copia a todos (el contrato lo pide en cada uno).
  const conContacto = (l: PasajeroReserva[]) => l.map((p) => ({ ...p, contact: l[0]!.contact, nationality: p.nationality.toUpperCase() }));

  async function alternarViajoYo(activar: boolean) {
    setAvisoPerfil(null);
    if (!activar) {
      // Se vacía el primer pasajero (el contacto de la reserva se conserva).
      setViajoYo(false);
      setLista((prev) => prev.map((p, i) => (i === 0 ? { ...pasajerosVacios(pasajeros)[0]!, contact: p.contact } : p)));
      return;
    }
    setCargandoPerfil(true);
    try {
      perfil.current = perfil.current ?? (await obtenerPerfil());
      if (!perfil.current) {
        setAvisoPerfil('Todavía no guardaste tu perfil: puedes hacerlo en la pestaña Cuenta.');
        return;
      }
      const datos = perfil.current;
      setViajoYo(true);
      setLista((prev) => prev.map((p, i) => (i === 0 ? pasajeroDesdePerfil(p, datos) : p)));
    } catch (e) {
      setAvisoPerfil(mensajeDeError(e));
    } finally {
      setCargandoPerfil(false);
    }
  }

  // Tramos de la oferta con la cabina de la tarifa elegida en su itinerario (vacío con un BFF anterior a 1.1.0).
  const tramos = oferta.itinerarios.flatMap((it, i) => it.tramos.map((t) => ({ ...t, cabina: selecciones[i]?.cabina ?? '' })));
  // Los infantes viajan en brazos: no tienen asiento.
  const conAsientoPropio = lista.filter((p) => p.passengerType !== 'INFANT').map((p, i) => ({ passengerId: p.passengerId, etiqueta: `${p.firstName} ${p.lastName}`.trim() || `Pasajero ${i + 1}` }));
  const asientosDe = (p: PasajeroReserva) => tramos.flatMap((t) => (asientos[t.segmentId]?.[p.passengerId] ? [{ segmentId: t.segmentId, seatNumber: asientos[t.segmentId]![p.passengerId]! }] : []));
  const hayAsientos = Object.values(asientos).some((porPasajero) => Object.keys(porPasajero).length > 0);
  const datosAsientos = useRef({ tramos, conAsientoPropio });
  datosAsientos.current = { tramos, conAsientoPropio };

  /**
   * Vuelve a mirar el mapa de cada tramo donde se eligió asiento y quita los que otro cliente ya reservó (elegir no los aparta).
   * Devuelve true si quitó alguno. Si el mapa no llega, no quita nada: la saga igual valida al reservar (`SEAT_TAKEN`).
   */
  const revisarAsientos = useCallback(async (): Promise<boolean> => {
    // Si ya hay una revisión en curso (el sondeo), se espera y se hace otra con los datos de ahora (la de antes de pagar).
    while (revisandoAsientos.current) await new Promise((r) => setTimeout(r, 100));
    revisandoAsientos.current = true;
    try {
      const { tramos: lista, conAsientoPropio: personas } = datosAsientos.current;
      const etiquetaDe = (id: string) => personas.find((p) => p.passengerId === id)?.etiqueta ?? 'un pasajero';
      const avisos: string[] = [];
      for (const t of lista) {
        const elegidos = asientosActuales.current[t.segmentId];
        if (!elegidos || !Object.keys(elegidos).length) continue;
        const mapa = await obtenerAsientos(oferta.offerId, t.segmentId, t.cabina).catch(() => null);
        if (!mapa) continue;
        const perdidos = asientosPerdidos(asientosActuales.current[t.segmentId] ?? {}, mapa);
        if (!perdidos.length) continue;
        const restantes = sinPerdidos(asientosActuales.current[t.segmentId] ?? {}, perdidos);
        asientosActuales.current = { ...asientosActuales.current, [t.segmentId]: restantes };
        setAsientos((prev) => ({ ...prev, [t.segmentId]: sinPerdidos(prev[t.segmentId] ?? {}, perdidos) }));
        avisos.push(mensajeAsientosPerdidos(perdidos, etiquetaDe, lista.length > 1 ? t.vuelo : undefined));
      }
      if (avisos.length) setAvisoAsientos(avisos.join(' '));
      return avisos.length > 0;
    } finally {
      revisandoAsientos.current = false;
    }
  }, [oferta.offerId]);

  // Con el selector cerrado y asientos elegidos: revisar cada 10 s (se pausa mientras se paga o se elige).
  useEffect(() => {
    if (eligiendo || procesando || !hayAsientos) return;
    const id = setInterval(() => {
      if (!enviando.current && !revisandoAsientos.current) void revisarAsientos();
    }, SONDEO_ASIENTOS_CONFIRMACION_MS);
    return () => clearInterval(id);
  }, [eligiendo, procesando, hayAsientos, revisarAsientos]);

  async function usarTarjetaDePrueba() {
    try {
      const aprobada = (await tarjetasDePrueba()).find((t) => t.resultado === 'AUTHORIZED');
      if (!aprobada) return setError('La pasarela no ofrece una tarjeta de prueba aprobada.');
      setTarjeta({ titular: lista[0]?.firstName ? `${lista[0].firstName} ${lista[0].lastName}`.trim() : 'PRUEBA', numero: aprobada.numero, mes: aprobada.mes, anio: aprobada.anio, cvv: aprobada.cvv });
    } catch (e) {
      setError(mensajeDeError(e));
    }
  }

  async function confirmar() {
    if (enviando.current || !hold) return; // evita el doble toque
    const completos = conContacto(lista).map((p) => {
      const elegidos = asientosDe(p);
      return elegidos.length ? { ...p, assignedSeats: elegidos } : p;
    });
    const pendientes = completos.flatMap((p, i) => faltantesPasajero(p, viaje, hoy).map((f) => `${i + 1}: ${f}`));
    setFaltan(pendientes);
    if (pendientes.length) return setError('Completa los datos marcados de los pasajeros.');
    if (!referenciaPago.current && (tarjeta.numero.replace(/\D/g, '').length < 12 || tarjeta.cvv.length < 3 || !tarjeta.titular.trim())) return setError('Completa los datos de la tarjeta.');
    if (!hold.total) return setError('El precio del hold no está disponible: vuelve a intentarlo.');

    enviando.current = true;
    setProcesando(true);
    setError(null);
    try {
      // Revisión final de los asientos ANTES de autorizar la tarjeta: si otro cliente reservó uno, se elige otro sin cobrar nada.
      if (hayAsientos && (await revisarAsientos())) {
        setError('Uno de los asientos que elegiste ya fue reservado. Elige otro (o quítalo) y vuelve a pagar.');
        return;
      }
      if (!referenciaPago.current) {
        const datos = { ...tarjeta, numero: tarjeta.numero.replace(/\D/g, '') };
        intentoPago.current = intentoPara(intentoPago.current, datos, hold.total);
        const pago = await autorizarPago(datos, hold.total, `EcoAirlines ${oferta.offerId}`, intentoPago.current);
        if (!pago.paymentReference || pago.estado === 'DECLINED') {
          setError(pago.rechazo === 'insufficient_funds' ? 'La tarjeta no tiene fondos suficientes. Prueba con otra.' : 'La tarjeta fue rechazada. Prueba con otra.');
          return;
        }
        referenciaPago.current = pago.paymentReference;
      }
      const cuerpo = { holdId: hold.holdId, pasajeros: completos, paymentReference: referenciaPago.current };
      intencionReserva.current = intencionPara(intencionReserva.current, cuerpo, () => Crypto.randomUUID());
      const reserva = await crearReserva(hold.holdId, completos, referenciaPago.current, intencionReserva.current.clave);
      navigation.reset({ index: 1, routes: [{ name: 'Buscar' }, { name: 'Voucher', params: { bookingId: reserva.bookingId } }] });
    } catch (e) {
      const codigo = codigoDeError(e);
      // Rechazada (4xx): no se hizo; el próximo intento, aunque sea igual, es otra intención con otra clave.
      if (operacionRechazada(e)) intencionReserva.current = null;
      if (codigo === 'HOLD_EXPIRED' || codigo === 'OFFER_NO_LONGER_AVAILABLE') setError(`${mensajeDeError(e)} Vuelve a buscar la oferta.`);
      else if (codigo === 'SEAT_TAKEN') setError(`${mensajeDeError(e)} Elige otro asiento (o quítalo y se te asignará uno en el check-in).`);
      else if (operacionRechazada(e)) setError(mensajeDeError(e));
      else setError(`${mensajeDeError(e)} Reintenta: no se duplicará tu reserva.`);
    } finally {
      enviando.current = false;
      setProcesando(false);
    }
  }

  if (!hold && !errorHold) return <Cargando />;
  if (errorHold) {
    return (
      <View style={[estilos.pantalla, estilos.contenido]}>
        <Aviso texto={`No se pudo retener la oferta: ${errorHold}`} />
        <Boton titulo="Reintentar" onPress={() => void retener()} />
        <Boton titulo="Volver a los resultados" secundario onPress={() => navigation.goBack()} />
      </View>
    );
  }
  const vencido = hold?.expiraEn ? restantes === 0 : false;

  return (
    <KeyboardAvoidingView style={estilos.pantalla} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={[estilos.contenido, relleno]} keyboardShouldPersistTaps="handled">
        <Tarjeta>
          <View style={estilos.entre}>
            <Text style={estilos.texto}>Total a pagar</Text>
            <Text style={estilos.titulo}>{formatoDinero(hold?.total ?? null)}</Text>
          </View>
          <Text style={estilos.suave}>
            {vencido ? 'La oferta retenida venció.' : `Precio y cupos retenidos por ${Math.floor(restantes / 60)}:${String(restantes % 60).padStart(2, '0')} min`}
          </Text>
        </Tarjeta>
        {vencido ? <Boton titulo="Volver a buscar" secundario onPress={() => navigation.goBack()} /> : null}

        <Tarjeta>
          <View style={estilos.entre}>
            <Text style={[estilos.subtitulo, { flexShrink: 1 }]}>Viajo yo: usar mi perfil</Text>
            <Switch value={viajoYo} disabled={cargandoPerfil} onValueChange={(v) => void alternarViajoYo(v)} trackColor={{ true: COLOR.acento, false: COLOR.borde }} thumbColor={viajoYo ? COLOR.primario : '#f4f4f4'} />
          </View>
          <Text style={estilos.suave}>Opcional: completa al primer pasajero con tu perfil guardado. Déjalo apagado si compras para otra persona.</Text>
          {avisoPerfil ? <Aviso texto={avisoPerfil} tipo="info" /> : null}
        </Tarjeta>

        {lista.map((p, i) => (
          <Tarjeta key={p.passengerId}>
            <Text style={estilos.subtitulo}>
              Pasajero {i + 1} · {TIPOS[p.passengerType]}
              {p.associatedAdultId ? ` (con el pasajero ${p.associatedAdultId.replace('PAX-', '')})` : ''}
            </Text>
            <Campo etiqueta="Nombres" value={p.firstName} onChangeText={(v) => cambiar(i, { firstName: v })} />
            <Campo etiqueta="Apellidos" value={p.lastName} onChangeText={(v) => cambiar(i, { lastName: v })} />
            <Opciones<PasajeroReserva['documentType']>
              opciones={[
                { valor: 'NATIONAL_ID', texto: 'Cédula' },
                { valor: 'PASSPORT', texto: 'Pasaporte' },
              ]}
              valor={p.documentType}
              onChange={(v) => cambiar(i, { documentType: v })}
            />
            <Campo etiqueta="Número de documento" value={p.documentNumber} onChangeText={(v) => cambiar(i, { documentNumber: v.trim() })} autoCapitalize="characters" />
            {p.documentType === 'PASSPORT' ? (
              <CampoFecha
                etiqueta="Vencimiento del pasaporte"
                valor={p.documentExpiryDate ?? ''}
                minimo={dia(viaje.ultimo)}
                maximo={dia(restarAnios(viaje.ultimo, -20))}
                inicial={dia(viaje.ultimo)}
                ayuda="Debe seguir vigente el día del último vuelo (obligatorio en vuelos internacionales)."
                onChange={(v) => cambiar(i, { documentExpiryDate: v })}
              />
            ) : null}
            <FechaNacimiento pasajero={p} viaje={viaje} hoy={hoy} marcar={faltan.length > 0} onChange={(v) => cambiar(i, { birthDate: v })} />
            <Campo etiqueta="Nacionalidad (2 letras)" value={p.nationality} onChangeText={(v) => cambiar(i, { nationality: v.toUpperCase().slice(0, 2) })} autoCapitalize="characters" />
            <Opciones<PasajeroReserva['gender']>
              opciones={[
                { valor: 'F', texto: 'Femenino' },
                { valor: 'M', texto: 'Masculino' },
                { valor: 'X', texto: 'Otro' },
              ]}
              valor={p.gender}
              onChange={(v) => cambiar(i, { gender: v })}
            />
            {i === 0 ? (
              <>
                <Text style={estilos.suave}>Contacto de la reserva (se usa para todos los pasajeros)</Text>
                <Campo etiqueta="Correo" value={p.contact.email} onChangeText={(v) => cambiar(0, { contact: { ...p.contact, email: v.trim() } })} keyboardType="email-address" autoCapitalize="none" />
                <Campo etiqueta="Teléfono" value={p.contact.phone} onChangeText={(v) => cambiar(0, { contact: { ...p.contact, phone: v } })} keyboardType="phone-pad" placeholder="+593987654321" />
              </>
            ) : null}
            {faltan.some((f) => f.startsWith(`${i + 1}:`)) ? <Aviso texto={`Falta o es inválido: ${faltan.filter((f) => f.startsWith(`${i + 1}:`)).map((f) => f.slice(f.indexOf(':') + 2)).join(', ')}`} /> : null}
          </Tarjeta>
        ))}

        {tramos.length && conAsientoPropio.length ? (
          <Tarjeta>
            <Text style={estilos.subtitulo}>Asientos (opcional)</Text>
            <Text style={estilos.suave}>Si no eliges, te asignamos uno en el check-in.</Text>
            {tramos.map((t) => {
              const elegidos = Object.values(asientos[t.segmentId] ?? {});
              return (
                <Pressable
                  key={t.segmentId}
                  accessibilityRole="button"
                  onPress={() => {
                    setAvisoAsientos(null);
                    setEligiendo(t);
                  }}
                  style={[estilos.entre, { paddingVertical: 8 }]}
                >
                  <Text style={estilos.texto}>{t.vuelo}</Text>
                  <Text style={{ color: COLOR.primario, fontWeight: '600' }}>{elegidos.length ? elegidos.join(', ') : 'Elegir'}</Text>
                </Pressable>
              );
            })}
          </Tarjeta>
        ) : null}
        {eligiendo ? (
          <SelectorAsientos
            visible
            offerId={oferta.offerId}
            segmentId={eligiendo.segmentId}
            vuelo={eligiendo.vuelo}
            cabina={eligiendo.cabina}
            pasajeros={conAsientoPropio}
            asignados={asientos[eligiendo.segmentId] ?? {}}
            onListo={(elegidos) => {
              setAsientos((prev) => ({ ...prev, [eligiendo.segmentId]: elegidos }));
              setEligiendo(null);
            }}
            onCerrar={() => setEligiendo(null)}
          />
        ) : null}

        <Tarjeta>
          <View style={estilos.entre}>
            <Text style={estilos.subtitulo}>Tarjeta</Text>
            <Boton titulo="Usar tarjeta de prueba" secundario onPress={() => void usarTarjetaDePrueba()} />
          </View>
          {referenciaPago.current ? (
            <Aviso texto="Pago ya autorizado: al reintentar no se vuelve a cobrar." tipo="info" />
          ) : (
            <>
              <Campo etiqueta="Titular" value={tarjeta.titular} onChangeText={(v) => setTarjeta((t) => ({ ...t, titular: v }))} autoCapitalize="characters" />
              <Campo etiqueta="Número" value={tarjeta.numero} onChangeText={(v) => setTarjeta((t) => ({ ...t, numero: v }))} keyboardType="number-pad" placeholder="4242 4242 4242 4242" />
              <View style={estilos.fila}>
                <View style={{ flex: 1 }}>
                  <Campo etiqueta="Mes" value={String(tarjeta.mes)} onChangeText={(v) => setTarjeta((t) => ({ ...t, mes: Number(v.replace(/\D/g, '')) || 0 }))} keyboardType="number-pad" />
                </View>
                <View style={{ flex: 1 }}>
                  <Campo etiqueta="Año" value={String(tarjeta.anio)} onChangeText={(v) => setTarjeta((t) => ({ ...t, anio: Number(v.replace(/\D/g, '')) || 0 }))} keyboardType="number-pad" />
                </View>
                <View style={{ flex: 1 }}>
                  <Campo etiqueta="CVV" value={tarjeta.cvv} onChangeText={(v) => setTarjeta((t) => ({ ...t, cvv: v.replace(/\D/g, '').slice(0, 4) }))} keyboardType="number-pad" secureTextEntry />
                </View>
              </View>
            </>
          )}
          <Text style={estilos.suave}>La tarjeta va directo a la pasarela de pagos; EcoAirlines solo recibe la referencia del pago.</Text>
        </Tarjeta>

      </ScrollView>
      <PieFijo>
        {avisoAsientos ? (
          <View accessibilityLiveRegion="polite">
            <Aviso texto={avisoAsientos} />
          </View>
        ) : null}
        {error ? <Aviso texto={error} /> : null}
        <Boton titulo={`Pagar ${formatoDinero(hold?.total ?? null)} y reservar`} onPress={() => void confirmar()} cargando={procesando} deshabilitado={vencido} />
      </PieFijo>
    </KeyboardAvoidingView>
  );
}

/**
 * Fecha de nacimiento con calendario (no a mano): solo deja elegir fechas válidas para el tipo de pasajero el día del vuelo
 * (las mismas reglas del backend) y explica el rango. Así nadie «nace mañana» ni hay un adulto nacido el año pasado.
 */
function FechaNacimiento({ pasajero, viaje, hoy, marcar, onChange }: { pasajero: PasajeroReserva; viaje: FechasViaje; hoy: string; marcar: boolean; onChange: (iso: string) => void }) {
  const { min, max } = rangoNacimiento(pasajero.passengerType, viaje, hoy);
  const error = pasajero.birthDate || marcar ? errorNacimiento(pasajero.passengerType, pasajero.birthDate, viaje, hoy) : null;
  const inicial = pasajero.passengerType === 'ADULT' ? restarAnios(hoy, 30) : max;
  return (
    <CampoFecha
      etiqueta="Fecha de nacimiento"
      valor={pasajero.birthDate}
      minimo={dia(min)}
      maximo={dia(max)}
      inicial={dia(inicial)}
      ayuda={pasajero.passengerType === 'ADULT' ? `Nacido hasta el ${formatoFechaLarga(max)}.` : `Entre el ${formatoFechaLarga(min)} y el ${formatoFechaLarga(max)}.`}
      error={error ?? undefined}
      onChange={onChange}
    />
  );
}
