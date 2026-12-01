import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { mensajeDeError } from '../api/client';
import { useSesion } from '../auth/SesionContext';
import { Aviso, Boton, Campo, COLOR, estilos, LogoHoja, Opciones, useRellenoInferior } from '../ui/componentes';

type Modo = 'ingresar' | 'registrarse';

/** Ingreso y registro (solo clientes: un administrador recibe el mensaje del BFF y usa el panel de la web). */
export default function IngresoScreen() {
  const { ingresar, crearCuenta, motivo } = useSesion();
  const relleno = useRellenoInferior();
  // Sin cabecera: el contenido empieza bajo la barra de estado real del teléfono (hora, batería), no a un margen fijo.
  const { top } = useSafeAreaInsets();
  const [modo, setModo] = useState<Modo>('ingresar');
  const [nombre, setNombre] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const listo = email.includes('@') && password.length > 0 && (modo === 'ingresar' || (nombre.trim().length > 0 && password.length >= 8));

  async function enviar() {
    if (enviando || !listo) return;
    setEnviando(true);
    setError(null);
    try {
      if (modo === 'ingresar') await ingresar(email.trim(), password);
      else await crearCuenta(nombre.trim(), email.trim(), password);
    } catch (e) {
      setError(mensajeDeError(e));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <KeyboardAvoidingView style={estilos.pantalla} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={[estilos.contenido, { paddingTop: top + 32 }, relleno]} keyboardShouldPersistTaps="handled">
        <View style={{ alignItems: 'center', gap: 6, marginBottom: 12 }}>
          <LogoHoja size={88} />
          <Text style={[estilos.titulo, { fontSize: 30, color: COLOR.primarioOscuro }]}>EcoAirlines</Text>
          <Text style={estilos.suave}>Vuela a donde sueñas, cuidando el planeta</Text>
        </View>
        {motivo ? <Aviso texto={motivo} tipo="info" /> : null}
        <Opciones<Modo>
          opciones={[
            { valor: 'ingresar', texto: 'Ingresar' },
            { valor: 'registrarse', texto: 'Crear cuenta' },
          ]}
          valor={modo}
          onChange={(m) => {
            setModo(m);
            setError(null);
          }}
        />
        {modo === 'registrarse' ? <Campo etiqueta="Nombre completo" value={nombre} onChangeText={setNombre} autoComplete="name" textContentType="name" /> : null}
        <Campo etiqueta="Correo" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="emailAddress" />
        <Campo
          etiqueta="Contraseña"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete={modo === 'ingresar' ? 'current-password' : 'new-password'}
          onSubmitEditing={enviar}
        />
        {modo === 'registrarse' ? <Text style={estilos.suave}>La contraseña debe tener al menos 8 caracteres.</Text> : null}
        {error ? <Aviso texto={error} /> : null}
        <Boton titulo={modo === 'ingresar' ? 'Ingresar' : 'Crear cuenta'} onPress={enviar} cargando={enviando} deshabilitado={!listo} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
