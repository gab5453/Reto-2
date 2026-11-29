import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack';
import { Pressable, Text } from 'react-native';
import type { Busqueda, Seleccion } from '../api/movil';
import { useSesion } from '../auth/SesionContext';
import BuscarScreen from '../screens/BuscarScreen';
import ConfirmacionScreen from '../screens/ConfirmacionScreen';
import DetalleScreen from '../screens/DetalleScreen';
import IngresoScreen from '../screens/IngresoScreen';
import MisReservasScreen from '../screens/MisReservasScreen';
import ResultadosScreen from '../screens/ResultadosScreen';
import VoucherScreen from '../screens/VoucherScreen';
import type { Oferta, Pasajeros } from '../types';
import { Cargando, COLOR, Marca } from '../ui/componentes';

/**
 * Navegación mínima con native-stack (guía RDA3 §1.1: sin pestañas ni secciones inventadas):
 * Buscar → Resultados (catálogo) → Detalle → Confirmación → Voucher, y «Mis reservas» en la cabecera.
 * Sin sesión solo existe el Ingreso (las pantallas del cliente ni se montan).
 */
export type RutasApp = {
  Ingreso: undefined;
  Buscar: undefined;
  Resultados: { busqueda: Busqueda };
  Detalle: { oferta: Oferta; pasajeros: Pasajeros };
  Confirmacion: { oferta: Oferta; selecciones: Seleccion[]; pasajeros: Pasajeros };
  MisReservas: undefined;
  Voucher: { bookingId: string };
};

export type PropsDe<R extends keyof RutasApp> = NativeStackScreenProps<RutasApp, R>;

const Stack = createNativeStackNavigator<RutasApp>();

export default function AppNavigator() {
  const { cargando, sesion } = useSesion();
  if (cargando) return <Cargando />;
  return (
    <NavigationContainer>
      <Stack.Navigator
        screenOptions={({ navigation, route }) => ({
          headerStyle: { backgroundColor: COLOR.primarioOscuro },
          headerTintColor: '#fff',
          // «Mis reservas» en la cabecera de las pantallas de compra (guía §1.1).
          headerRight: ['Buscar', 'Resultados', 'Detalle'].includes(route.name)
            ? () => (
                <Pressable accessibilityRole="button" onPress={() => navigation.navigate('MisReservas')} hitSlop={8}>
                  <Text style={{ color: '#fff', fontWeight: '600' }}>Mis reservas</Text>
                </Pressable>
              )
            : undefined,
        })}
      >
        {sesion ? (
          <>
            <Stack.Screen name="Buscar" component={BuscarScreen} options={{ title: 'EcoAirlines', headerTitle: () => <Marca /> }} />
            <Stack.Screen name="Resultados" component={ResultadosScreen} options={{ title: 'Vuelos' }} />
            <Stack.Screen name="Detalle" component={DetalleScreen} options={{ title: 'Elige tu tarifa' }} />
            <Stack.Screen name="Confirmacion" component={ConfirmacionScreen} options={{ title: 'Confirmar y pagar' }} />
            <Stack.Screen name="MisReservas" component={MisReservasScreen} options={{ title: 'Mis reservas' }} />
            <Stack.Screen name="Voucher" component={VoucherScreen} options={{ title: 'Tu reserva' }} />
          </>
        ) : (
          <Stack.Screen name="Ingreso" component={IngresoScreen} options={{ headerShown: false }} />
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}
