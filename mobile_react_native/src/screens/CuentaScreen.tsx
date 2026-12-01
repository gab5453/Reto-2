import { useState } from 'react';
import { Alert, ScrollView, Text, View } from 'react-native';
import { useSesion } from '../auth/SesionContext';
import { Boton, COLOR, estilos, LogoHoja, Tarjeta, useRellenoInferior } from '../ui/componentes';

/**
 * Cuenta: quién está usando la app y CERRAR SESIÓN (pedido del responsable, 01/12). La sesión dura 1 h, pero en un mismo
 * teléfono pueden comprar varias personas, cada una con su cuenta: al salir se borra el token del almacén cifrado y se
 * desmontan todas las pantallas (no queda nada del cliente anterior; solo la huella del dispositivo, que es del teléfono).
 */
export default function CuentaScreen() {
  const { sesion, salir } = useSesion();
  const relleno = useRellenoInferior();
  const [saliendo, setSaliendo] = useState(false);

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
    <ScrollView style={estilos.pantalla} contentContainerStyle={[estilos.contenido, relleno]}>
      <View style={{ alignItems: 'center', gap: 6, paddingVertical: 8 }}>
        <LogoHoja size={56} />
        <Text style={estilos.titulo}>{sesion?.usuario.nombre || 'Cliente'}</Text>
        <Text style={estilos.suave}>{sesion?.usuario.email}</Text>
      </View>
      <Tarjeta>
        <Text style={estilos.subtitulo}>Sesión</Text>
        <Text style={estilos.texto}>
          Activa en este teléfono{vence ? ` hasta las ${String(vence.getHours()).padStart(2, '0')}:${String(vence.getMinutes()).padStart(2, '0')}` : ''}.
        </Text>
        <Text style={estilos.suave}>Si otra persona va a usar este teléfono para comprar con su cuenta, cierra la sesión primero.</Text>
      </Tarjeta>
      <Boton titulo="Cerrar sesión" peligro cargando={saliendo} onPress={confirmarSalida} />
      <Text style={[estilos.suave, { textAlign: 'center', color: COLOR.suave }]}>EcoAirlines · app para clientes</Text>
    </ScrollView>
  );
}
