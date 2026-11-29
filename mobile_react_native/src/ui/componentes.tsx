import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { type ReactNode, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, type TextInputProps, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import { aFechaIso, formatoFechaLarga } from '../lib/reglas';

/**
 * Componentes y tema de la app. Livianos a propósito (gama baja, APP-D3): sin imágenes ni animaciones; el logo es un SVG
 * (el mismo de la web, `ecoairlines-web/src/components/LeafLogo.tsx`) y los colores son los de la web (`index.css`).
 */
export const COLOR = {
  primario: '#2e7d32', // --green-800 (--primary de la web)
  primarioOscuro: '#1b5e20', // --green-900
  acento: '#66bb6a', // --green-400
  tinte: '#e8f5e9', // --green-50
  fondo: '#f3faf3', // --surface-tint
  tarjeta: '#ffffff',
  texto: '#13261a',
  suave: '#4d6354',
  borde: '#d5e6d6',
  error: '#b3261e',
  aviso: '#8a5300',
};

/** Logo de EcoAirlines: una hoja verde con su nervadura, que sugiere también la estela de un avión (igual que en la web). */
export function LogoHoja({ size = 36 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 48 48" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Defs>
        <LinearGradient id="hoja" x1="0" y1="1" x2="1" y2="0">
          <Stop offset="0" stopColor="#1B5E20" />
          <Stop offset="1" stopColor="#66BB6A" />
        </LinearGradient>
      </Defs>
      <Path d="M8 40C8 20 20 6 42 6c0 22-14 34-34 34Z" fill="url(#hoja)" />
      <Path d="M10 38C18 28 26 20 38 10" stroke="#E8F5E9" strokeWidth={2.4} strokeLinecap="round" fill="none" />
      <Path d="M18 30l-1-7M24 24l-1-7M30 18l-1-6M18 30l7 1M24 24l7 1" stroke="#E8F5E9" strokeWidth={1.6} strokeLinecap="round" />
    </Svg>
  );
}

/** Marca para la cabecera: la hoja y el nombre. */
export const Marca = () => (
  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }} accessibilityRole="header" accessibilityLabel="EcoAirlines">
    <LogoHoja size={26} />
    <Text style={{ color: '#fff', fontSize: 18, fontWeight: '700' }}>EcoAirlines</Text>
  </View>
);

/**
 * Espacio inferior de las pantallas con scroll: Android 15+ dibuja la app detrás de la barra de navegación del sistema
 * (edge-to-edge). Sin esto, el último botón (p. ej. «Pagar») queda tapado por los botones del teléfono.
 */
export function useRellenoInferior() {
  const { bottom } = useSafeAreaInsets();
  return { paddingBottom: bottom + 24 };
}

export function Boton({ titulo, onPress, cargando = false, deshabilitado = false, secundario = false, peligro = false }: {
  titulo: string;
  onPress: () => void;
  cargando?: boolean;
  deshabilitado?: boolean;
  secundario?: boolean;
  peligro?: boolean;
}) {
  const inactivo = deshabilitado || cargando;
  const fondo = secundario ? COLOR.tarjeta : peligro ? COLOR.error : COLOR.primario;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: inactivo, busy: cargando }}
      onPress={inactivo ? undefined : onPress}
      style={({ pressed }) => [estilos.boton, { backgroundColor: fondo, opacity: inactivo ? 0.5 : pressed ? 0.8 : 1 }, secundario && estilos.botonSecundario]}
    >
      {cargando ? <ActivityIndicator color={secundario ? COLOR.primario : '#fff'} /> : <Text style={[estilos.botonTexto, secundario && { color: COLOR.primario }]}>{titulo}</Text>}
    </Pressable>
  );
}

export function Campo({ etiqueta, error, ...props }: TextInputProps & { etiqueta: string; error?: string | undefined }) {
  return (
    <View style={estilos.campo}>
      <Text style={estilos.etiqueta}>{etiqueta}</Text>
      <TextInput placeholderTextColor={COLOR.suave} style={[estilos.input, error ? { borderColor: COLOR.error } : null]} {...props} />
      {error ? <Text style={estilos.errorCampo}>{error}</Text> : null}
    </View>
  );
}

/**
 * Fecha elegida en el calendario del teléfono, nunca escrita a mano: así no hay formatos mal escritos y el calendario solo deja
 * elegir entre `minimo` y `maximo` (p. ej. la fecha de nacimiento válida para el tipo de pasajero). Valor en `AAAA-MM-DD`.
 */
export function CampoFecha({ etiqueta, valor, minimo, maximo, inicial, ayuda, error, onChange }: {
  etiqueta: string;
  valor: string;
  minimo: Date;
  maximo: Date;
  /** Fecha en la que abre el calendario si todavía no hay valor. */
  inicial: Date;
  ayuda?: string | undefined;
  error?: string | undefined;
  onChange: (iso: string) => void;
}) {
  const [abierto, setAbierto] = useState(false);
  const elegir = (event: DateTimePickerEvent, fecha?: Date) => {
    setAbierto(false);
    if (event.type === 'set' && fecha) onChange(aFechaIso(fecha));
  };
  const actual = valor ? new Date(`${valor}T12:00:00`) : inicial;
  return (
    <View style={estilos.campo}>
      <Text style={estilos.etiqueta}>{etiqueta}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`${etiqueta}: ${valor ? formatoFechaLarga(valor) : 'sin elegir'}`} onPress={() => setAbierto(true)} style={[estilos.input, error ? { borderColor: COLOR.error } : null]}>
        <Text style={{ fontSize: 16, color: valor ? COLOR.texto : COLOR.suave }}>{valor ? formatoFechaLarga(valor) : 'Elegir fecha'}</Text>
      </Pressable>
      {ayuda && !error ? <Text style={estilos.suave}>{ayuda}</Text> : null}
      {error ? <Text style={estilos.errorCampo}>{error}</Text> : null}
      {abierto ? <DateTimePicker value={actual < minimo ? minimo : actual > maximo ? maximo : actual} mode="date" minimumDate={minimo} maximumDate={maximo} onChange={elegir} /> : null}
    </View>
  );
}

/** Contador −/+ (pasajeros). */
export function Contador({ etiqueta, detalle, valor, min = 0, max, onChange }: { etiqueta: string; detalle: string; valor: number; min?: number; max: number; onChange: (v: number) => void }) {
  return (
    <View style={estilos.contador}>
      <View style={{ flex: 1 }}>
        <Text style={estilos.texto}>{etiqueta}</Text>
        <Text style={estilos.suave}>{detalle}</Text>
      </View>
      <Pressable accessibilityLabel={`Quitar ${etiqueta}`} onPress={() => valor > min && onChange(valor - 1)} style={[estilos.circulo, valor <= min && { opacity: 0.4 }]}>
        <Text style={estilos.circuloTexto}>−</Text>
      </Pressable>
      <Text style={estilos.valor}>{valor}</Text>
      <Pressable accessibilityLabel={`Agregar ${etiqueta}`} onPress={() => valor < max && onChange(valor + 1)} style={[estilos.circulo, valor >= max && { opacity: 0.4 }]}>
        <Text style={estilos.circuloTexto}>+</Text>
      </Pressable>
    </View>
  );
}

/** Opciones excluyentes en fila (género, tipo de documento, ida/vuelta). */
export function Opciones<T extends string>({ opciones, valor, onChange }: { opciones: { valor: T; texto: string }[]; valor: T; onChange: (v: T) => void }) {
  return (
    <View style={estilos.opciones}>
      {opciones.map((o) => (
        <Pressable key={o.valor} accessibilityRole="radio" accessibilityState={{ selected: o.valor === valor }} onPress={() => onChange(o.valor)} style={[estilos.opcion, o.valor === valor && estilos.opcionActiva]}>
          <Text style={[estilos.texto, o.valor === valor && { color: '#fff', fontWeight: '600' }]}>{o.texto}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export const Tarjeta = ({ children, onPress }: { children: ReactNode; onPress?: () => void }) =>
  onPress ? (
    <Pressable onPress={onPress} style={({ pressed }) => [estilos.tarjeta, pressed && { opacity: 0.85 }]}>
      {children}
    </Pressable>
  ) : (
    <View style={estilos.tarjeta}>{children}</View>
  );

export const Aviso = ({ texto, tipo = 'error' }: { texto: string; tipo?: 'error' | 'info' }) => (
  <View style={[estilos.aviso, tipo === 'info' && { backgroundColor: '#e7f3ec', borderColor: COLOR.primario }]}>
    <Text style={{ color: tipo === 'info' ? COLOR.primarioOscuro : COLOR.error }}>{texto}</Text>
  </View>
);

/**
 * Estado vacío o de error de una lista (guía §6.D: va en `ListEmptyComponent` para que también se pueda deslizar para refrescar).
 * Nunca muestra datos falsos: el mensaje y un botón Reintentar.
 */
export const EstadoLista = ({ error, vacio, onReintentar }: { error: string | null; vacio: string; onReintentar: () => void }) => (
  <View style={estilos.estadoLista}>
    <Text style={[estilos.texto, { textAlign: 'center', marginBottom: 12 }]}>{error ?? vacio}</Text>
    <Boton titulo="Reintentar" secundario onPress={onReintentar} />
  </View>
);

export const Cargando = () => <ActivityIndicator style={{ flex: 1 }} size="large" color={COLOR.primario} />;

export const estilos = StyleSheet.create({
  pantalla: { flex: 1, backgroundColor: COLOR.fondo },
  contenido: { padding: 16, gap: 12 },
  titulo: { fontSize: 20, fontWeight: '700', color: COLOR.texto },
  subtitulo: { fontSize: 16, fontWeight: '600', color: COLOR.texto },
  texto: { fontSize: 15, color: COLOR.texto },
  suave: { fontSize: 13, color: COLOR.suave },
  fila: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  entre: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  boton: { minHeight: 48, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  botonSecundario: { borderWidth: 1, borderColor: COLOR.primario },
  botonTexto: { color: '#fff', fontSize: 16, fontWeight: '600' },
  campo: { gap: 4 },
  etiqueta: { fontSize: 13, color: COLOR.suave },
  input: { borderWidth: 1, borderColor: COLOR.borde, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, backgroundColor: COLOR.tarjeta, color: COLOR.texto },
  errorCampo: { fontSize: 12, color: COLOR.error },
  contador: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 },
  circulo: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: COLOR.primario, alignItems: 'center', justifyContent: 'center' },
  circuloTexto: { fontSize: 20, color: COLOR.primario },
  valor: { minWidth: 20, textAlign: 'center', fontSize: 16, fontWeight: '600', color: COLOR.texto },
  opciones: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  opcion: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16, borderWidth: 1, borderColor: COLOR.borde, backgroundColor: COLOR.tarjeta },
  opcionActiva: { backgroundColor: COLOR.primario, borderColor: COLOR.primario },
  tarjeta: { backgroundColor: COLOR.tarjeta, borderRadius: 12, padding: 14, gap: 6, borderWidth: 1, borderColor: COLOR.borde },
  aviso: { borderWidth: 1, borderColor: COLOR.error, backgroundColor: '#fdecea', borderRadius: 8, padding: 10 },
  estadoLista: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  badge: { alignSelf: 'flex-start', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10 },
  badgeTexto: { color: '#fff', fontSize: 12, fontWeight: '600' },
});
