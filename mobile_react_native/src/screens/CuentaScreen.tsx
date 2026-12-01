import { useCallback, useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { mensajeDeError } from '../api/client';
import { guardarPerfil, obtenerPerfil } from '../api/movil';
import { useSesion } from '../auth/SesionContext';
import { aFechaIso, faltantesPerfil, normalizarDocumento, restarAnios, sumarDias } from '../lib/reglas';
import type { Perfil } from '../types';
import { Aviso, Boton, Campo, CampoFecha, Cargando, COLOR, estilos, LogoHoja, Opciones, Tarjeta, useRellenoInferior } from '../ui/componentes';

const dia = (iso: string) => new Date(`${iso}T12:00:00`);

/**
 * Cuenta (decisiones APP-D5 y APP-D6, 01/12):
 * - Perfil de viajero OPCIONAL, como en la web: sirve para completar al primer pasajero cuando el cliente viaja él mismo
 *   («Viajo yo» en la compra). Sin la asistencia médica: la app no maneja datos de salud (el BFF conserva la de la web).
 * - CERRAR SESIÓN: varias personas pueden comprar desde el mismo teléfono, cada una con su cuenta. Al salir se borra el token
 *   del almacén cifrado y se desmontan todas las pantallas (solo queda la huella del dispositivo, que es del teléfono).
 */
export default function CuentaScreen() {
  const { sesion, salir } = useSesion();
  const relleno = useRellenoInferior();
  const hoy = aFechaIso(new Date());
  const [saliendo, setSaliendo] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [existe, setExiste] = useState(false);
  const [perfil, setPerfil] = useState<Perfil>(() => vacio(sesion?.usuario.nombre ?? '', sesion?.usuario.email ?? ''));
  const [faltan, setFaltan] = useState<string[]>([]);
  const [guardando, setGuardando] = useState(false);
  const [aviso, setAviso] = useState<{ texto: string; tipo: 'error' | 'info' } | null>(null);

  const cargar = useCallback(async () => {
    setCargando(true);
    setErrorCarga(null);
    try {
      const guardado = await obtenerPerfil();
      if (guardado) {
        setPerfil(guardado);
        setExiste(true);
      }
    } catch (e) {
      setErrorCarga(mensajeDeError(e));
    } finally {
      setCargando(false);
    }
  }, []);
  useEffect(() => void cargar(), [cargar]);

  const cambiar = (cambios: Partial<Perfil>) => setPerfil((p) => ({ ...p, ...cambios }));

  async function guardar() {
    if (guardando) return;
    const listo = { ...perfil, documentNumber: normalizarDocumento(perfil.documentNumber), contact: { ...perfil.contact, phone: perfil.contact.phone.replace(/[\s-]/g, '') } };
    const pendientes = faltantesPerfil(listo, hoy);
    setFaltan(pendientes);
    if (pendientes.length) return setAviso({ texto: `Revisa: ${pendientes.join(', ')}.`, tipo: 'error' });
    setGuardando(true);
    setAviso(null);
    try {
      const guardado = await guardarPerfil(listo);
      if (guardado) setPerfil(guardado);
      setExiste(true);
      setAviso({ texto: 'Perfil guardado. Al comprar, activa «Viajo yo» para usarlo en el primer pasajero.', tipo: 'info' });
    } catch (e) {
      setAviso({ texto: mensajeDeError(e), tipo: 'error' });
    } finally {
      setGuardando(false);
    }
  }

  const confirmarSalida = () =>
    Alert.alert('Cerrar sesión', '¿Quieres cerrar la sesión en este teléfono? Para volver a comprar tendrás que ingresar de nuevo.', [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Cerrar sesión',
        style: 'destructive',
        onPress: () => {
          setSaliendo(true);
          void salir();
        },
      },
    ]);

  const vence = sesion ? new Date(sesion.venceEn) : null;
  return (
    <KeyboardAvoidingView style={estilos.pantalla} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={[estilos.contenido, relleno]} keyboardShouldPersistTaps="handled">
        <View style={{ alignItems: 'center', gap: 6, paddingVertical: 8 }}>
          <LogoHoja size={56} />
          <Text style={estilos.titulo}>{sesion?.usuario.nombre || 'Cliente'}</Text>
          <Text style={estilos.suave}>{sesion?.usuario.email}</Text>
        </View>

        <Tarjeta>
          <Text style={estilos.subtitulo}>Perfil de viajero (opcional)</Text>
          <Text style={estilos.suave}>
            Guarda tus datos una sola vez: al comprar podrás usarlos para el primer pasajero con «Viajo yo». No es obligatorio: quien
            compra no siempre es quien viaja.
          </Text>
          {cargando ? (
            <Cargando />
          ) : errorCarga ? (
            <>
              <Aviso texto={`No se pudo cargar tu perfil: ${errorCarga}`} />
              <Boton titulo="Reintentar" secundario onPress={() => void cargar()} />
            </>
          ) : (
            <>
              {!existe ? <Aviso texto="Todavía no guardaste tu perfil." tipo="info" /> : null}
              <Campo etiqueta="Nombres" value={perfil.firstName} onChangeText={(v) => cambiar({ firstName: v })} autoComplete="given-name" />
              <Campo etiqueta="Apellidos" value={perfil.lastName} onChangeText={(v) => cambiar({ lastName: v })} autoComplete="family-name" />
              <Opciones<Perfil['documentType']>
                opciones={[
                  { valor: 'NATIONAL_ID', texto: 'Cédula' },
                  { valor: 'PASSPORT', texto: 'Pasaporte' },
                ]}
                valor={perfil.documentType}
                onChange={(v) => cambiar({ documentType: v })}
              />
              <Campo etiqueta="Número de documento" value={perfil.documentNumber} onChangeText={(v) => cambiar({ documentNumber: v })} autoCapitalize="characters" />
              {perfil.documentType === 'PASSPORT' ? (
                <CampoFecha
                  etiqueta="Vencimiento del pasaporte (opcional)"
                  valor={perfil.documentExpiryDate ?? ''}
                  minimo={dia(sumarDias(hoy, 1))}
                  maximo={dia(restarAnios(hoy, -20))}
                  inicial={dia(restarAnios(hoy, -5))}
                  onChange={(v) => cambiar({ documentExpiryDate: v })}
                />
              ) : null}
              <CampoFecha etiqueta="Fecha de nacimiento" valor={perfil.birthDate} minimo={dia(restarAnios(hoy, 120))} maximo={dia(hoy)} inicial={dia(restarAnios(hoy, 30))} onChange={(v) => cambiar({ birthDate: v })} />
              <Campo etiqueta="Nacionalidad (2 letras)" value={perfil.nationality} onChangeText={(v) => cambiar({ nationality: v.toUpperCase().slice(0, 2) })} autoCapitalize="characters" />
              <Opciones<Perfil['gender']>
                opciones={[
                  { valor: 'F', texto: 'Femenino' },
                  { valor: 'M', texto: 'Masculino' },
                  { valor: 'X', texto: 'Otro' },
                ]}
                valor={perfil.gender}
                onChange={(v) => cambiar({ gender: v })}
              />
              <Campo etiqueta="Correo" value={perfil.contact.email} onChangeText={(v) => cambiar({ contact: { ...perfil.contact, email: v.trim() } })} keyboardType="email-address" autoCapitalize="none" />
              <Campo etiqueta="Teléfono (con código de país)" value={perfil.contact.phone} onChangeText={(v) => cambiar({ contact: { ...perfil.contact, phone: v } })} keyboardType="phone-pad" placeholder="+593987654321" />
              {faltan.length ? <Aviso texto={`Falta o es inválido: ${faltan.join(', ')}`} /> : null}
              {aviso ? <Aviso texto={aviso.texto} tipo={aviso.tipo} /> : null}
              <Boton titulo={existe ? 'Guardar cambios' : 'Guardar perfil'} cargando={guardando} onPress={() => void guardar()} />
            </>
          )}
        </Tarjeta>

        <Tarjeta>
          <Text style={estilos.subtitulo}>Sesión</Text>
          <Text style={estilos.texto}>
            Activa en este teléfono{vence ? ` hasta las ${String(vence.getHours()).padStart(2, '0')}:${String(vence.getMinutes()).padStart(2, '0')}` : ''}.
          </Text>
          <Text style={estilos.suave}>Si otra persona va a usar este teléfono para comprar con su cuenta, cierra la sesión primero.</Text>
          <Boton titulo="Cerrar sesión" peligro cargando={saliendo} onPress={confirmarSalida} />
        </Tarjeta>
        <Text style={[estilos.suave, { textAlign: 'center', color: COLOR.suave }]}>EcoAirlines · app para clientes</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** Perfil vacío; el nombre y el correo de la cuenta se proponen (editables) porque el perfil es del titular. */
function vacio(nombreCompleto: string, email: string): Perfil {
  const [nombre = '', ...apellidos] = nombreCompleto.trim().split(/\s+/);
  return { firstName: nombre, lastName: apellidos.join(' '), documentType: 'NATIONAL_ID', documentNumber: '', nationality: 'EC', birthDate: '', gender: 'F', contact: { email, phone: '' } };
}
