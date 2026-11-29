import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SesionProvider } from './src/auth/SesionContext';
import AppNavigator from './src/navigation/AppNavigator';

/** EcoAirlines para clientes (Reto 3, RDA3): consume solo el BFF Móvil (`PLAN/PLAN_RETO3_APP.md`). */
export default function App() {
  return (
    <SafeAreaProvider>
      <SesionProvider>
        <AppNavigator />
      </SesionProvider>
      <StatusBar style="light" />
    </SafeAreaProvider>
  );
}
