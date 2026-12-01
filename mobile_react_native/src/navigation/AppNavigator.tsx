import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack';
import type { Busqueda, Seleccion } from '../api/movil';
import { useSesion } from '../auth/SesionContext';
import BuscarScreen from '../screens/BuscarScreen';
import ConfirmacionScreen from '../screens/ConfirmacionScreen';
import CuentaScreen from '../screens/CuentaScreen';
import DetalleScreen from '../screens/DetalleScreen';
import IngresoScreen from '../screens/IngresoScreen';
import MisReservasScreen from '../screens/MisReservasScreen';
import ResultadosScreen from '../screens/ResultadosScreen';
import VoucherScreen from '../screens/VoucherScreen';
import type { Oferta, Pasajeros } from '../types';
import { Cargando, COLOR, IconoCuenta, IconoInicio, IconoReservas, Marca } from '../ui/componentes';

/**
 * Navegación (decisión del responsable, 01/12): barra inferior con SOLO tres pestañas reales —Inicio, Reservas y Cuenta—
 * (la guía de vuelos la recomienda; la guía oficial RDA3 §1.1 prohíbe pestañas y secciones inventadas: por eso no hay
 * «Facturas» ni nada que no exista). Cada pestaña tiene su pila native-stack:
 * - Inicio: Buscar → Resultados (catálogo) → Detalle → Confirmación → Voucher.
 * - Reservas: Mis reservas → Voucher.
 * - Cuenta: datos de la cuenta y cerrar sesión.
 * Sin sesión solo existe el Ingreso (las pestañas ni se montan: al cerrar sesión no queda nada del cliente anterior).
 */
export type RutasPila = {
  Buscar: undefined;
  Resultados: { busqueda: Busqueda };
  Detalle: { oferta: Oferta; pasajeros: Pasajeros };
  Confirmacion: { oferta: Oferta; selecciones: Seleccion[]; pasajeros: Pasajeros };
  MisReservas: undefined;
  Voucher: { bookingId: string };
};

export type PropsDe<R extends keyof RutasPila> = NativeStackScreenProps<RutasPila, R>;

const Raiz = createNativeStackNavigator();
const Pestanas = createBottomTabNavigator();
const PilaInicio = createNativeStackNavigator<RutasPila>();
const PilaReservas = createNativeStackNavigator<RutasPila>();
const PilaCuenta = createNativeStackNavigator();

const cabecera = { headerStyle: { backgroundColor: COLOR.primarioOscuro }, headerTintColor: '#fff' } as const;

function Inicio() {
  return (
    <PilaInicio.Navigator screenOptions={cabecera}>
      <PilaInicio.Screen name="Buscar" component={BuscarScreen} options={{ title: 'EcoAirlines', headerTitle: () => <Marca /> }} />
      <PilaInicio.Screen name="Resultados" component={ResultadosScreen} options={{ title: 'Vuelos' }} />
      <PilaInicio.Screen name="Detalle" component={DetalleScreen} options={{ title: 'Elige tu tarifa' }} />
      <PilaInicio.Screen name="Confirmacion" component={ConfirmacionScreen} options={{ title: 'Confirmar y pagar' }} />
      <PilaInicio.Screen name="Voucher" component={VoucherScreen} options={{ title: 'Tu reserva' }} />
    </PilaInicio.Navigator>
  );
}

function Reservas() {
  return (
    <PilaReservas.Navigator screenOptions={cabecera}>
      <PilaReservas.Screen name="MisReservas" component={MisReservasScreen} options={{ title: 'Mis reservas' }} />
      <PilaReservas.Screen name="Voucher" component={VoucherScreen} options={{ title: 'Tu reserva' }} />
    </PilaReservas.Navigator>
  );
}

function Cuenta() {
  return (
    <PilaCuenta.Navigator screenOptions={cabecera}>
      <PilaCuenta.Screen name="MiCuenta" component={CuentaScreen} options={{ title: 'Mi cuenta' }} />
    </PilaCuenta.Navigator>
  );
}

function Principal() {
  return (
    <Pestanas.Navigator
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: COLOR.primario,
        tabBarInactiveTintColor: COLOR.suave,
        tabBarLabelStyle: { fontSize: 12, fontWeight: '600' },
      }}
    >
      <Pestanas.Screen name="Inicio" component={Inicio} options={{ tabBarIcon: IconoInicio }} />
      {/* Siempre empieza en la lista (y se recarga al entrar). */}
      <Pestanas.Screen name="Reservas" component={Reservas} options={{ tabBarIcon: IconoReservas, popToTopOnBlur: true }} />
      <Pestanas.Screen name="Cuenta" component={Cuenta} options={{ tabBarIcon: IconoCuenta }} />
    </Pestanas.Navigator>
  );
}

export default function AppNavigator() {
  const { cargando, sesion } = useSesion();
  if (cargando) return <Cargando />;
  return (
    <NavigationContainer>
      <Raiz.Navigator screenOptions={{ headerShown: false }}>
        {sesion ? <Raiz.Screen name="Principal" component={Principal} /> : <Raiz.Screen name="Ingreso" component={IngresoScreen} />}
      </Raiz.Navigator>
    </NavigationContainer>
  );
}
