import { BottomTabBarHeightContext } from '@react-navigation/bottom-tabs';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Modal, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { mensajeDeError } from '../api/client';
import { obtenerAsientos } from '../api/movil';
import { SONDEO_ASIENTOS_MS } from '../config';
import { asientosPerdidos, mensajeAsientosPerdidos, sinPerdidos } from '../lib/reglas';
import type { Asiento, MapaAsientos } from '../types';
import { Aviso, Boton, Cargando, COLOR, estilos, PieFijo } from '../ui/componentes';
import { nombreCabina } from './DetalleScreen';

export interface PasajeroConAsiento {
  passengerId: string;
  etiqueta: string;
}

const CARACTERISTICAS: Record<string, string> = { WINDOW: 'ventana', AISLE: 'pasillo', EXTRA_LEGROOM: 'espacio extra', EMERGENCY_EXIT: 'salida de emergencia' };
const LADO = 40; // 6 asientos + número de fila + pasillo caben en 360 px (los botones de la app miden 48)

const iniciales = (nombre: string) =>
  nombre
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('') || '?';

/**
 * Elegir asiento (OPCIONAL, APP-D6), igual que en la web (`SeatMapPicker`): número de fila a la izquierda, el pasillo entre los
 * dos asientos de pasillo, y los mismos colores (libre, tu elección, tu grupo con sus iniciales, ocupado y espacio extra). Mapa
 * de UN tramo, solo de la cabina comprada. Nada se reserva aquí: los asientos viajan en `assignedSeats` al reservar y la saga
 * los valida ANTES de cobrar (`SEAT_TAKEN`: se elige otro). Para no enterarse recién al pagar, el mapa se vuelve a pedir cada
 * 5 s mientras el selector está abierto: lo que otro cliente acaba de reservar se pinta ocupado y, si era un asiento elegido,
 * se quita con un aviso. Los infantes viajan en brazos y no aparecen. Sin elegir, se asigna uno en el check-in.
 */
export function SelectorAsientos({ visible, offerId, segmentId, vuelo, cabina, pasajeros, asignados, onListo, onCerrar }: {
  visible: boolean;
  offerId: string;
  segmentId: string;
  vuelo: string;
  cabina: string;
  pasajeros: PasajeroConAsiento[];
  /** passengerId → asiento ya elegido en este tramo. */
  asignados: Record<string, string>;
  onListo: (asignados: Record<string, string>) => void;
  onCerrar: () => void;
}) {
  const { top } = useSafeAreaInsets();
  const [mapa, setMapa] = useState<MapaAsientos | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [elegidos, setElegidos] = useState<Record<string, string>>(asignados);
  const [activo, setActivo] = useState(pasajeros[0]?.passengerId ?? '');
  // «Tu asiento ya fue reservado»: se muestra cuando el sondeo quita un asiento elegido.
  const [aviso, setAviso] = useState<string | null>(null);
  // La elección vigente, para compararla con cada mapa nuevo sin reiniciar el sondeo en cada toque.
  const elegidosActuales = useRef(elegidos);
  elegidosActuales.current = elegidos;
  const pidiendo = useRef(false);

  const etiquetaDe = (passengerId: string) => pasajeros.find((p) => p.passengerId === passengerId)?.etiqueta ?? '';
  const etiquetas = useRef(etiquetaDe);
  etiquetas.current = etiquetaDe;

  /**
   * Pide el mapa. La primera vez muestra «cargando»; el sondeo (`silencioso`) solo reemplaza el mapa, sin parpadeo, y si falla
   * deja el anterior. Si un asiento elegido ahora aparece ocupado (otro cliente lo reservó), se quita con un aviso.
   */
  const cargar = useCallback(
    async (silencioso = false) => {
      if (pidiendo.current) return;
      pidiendo.current = true;
      if (!silencioso) {
        setError(null);
        setMapa(null);
      }
      try {
        const nuevo = await obtenerAsientos(offerId, segmentId, cabina);
        setMapa(nuevo);
        const perdidos = asientosPerdidos(elegidosActuales.current, nuevo);
        if (perdidos.length) {
          const restantes = sinPerdidos(elegidosActuales.current, perdidos);
          elegidosActuales.current = restantes;
          setElegidos(restantes);
          setActivo(perdidos[0]!.passengerId); // el pasajero que se quedó sin asiento elige de nuevo
          setAviso(mensajeAsientosPerdidos(perdidos, etiquetas.current));
        }
      } catch (e) {
        if (!silencioso) setError(mensajeDeError(e));
      } finally {
        pidiendo.current = false;
      }
    },
    [offerId, segmentId, cabina],
  );

  // Cada vez que se abre: lo que ya se había elegido y el mapa al día (otros clientes compran).
  useEffect(() => {
    if (!visible) return;
    elegidosActuales.current = asignados;
    setElegidos(asignados);
    setActivo(pasajeros[0]?.passengerId ?? '');
    setAviso(null);
    void cargar();
  }, [visible]); // a propósito solo al abrir: el sondeo de abajo mantiene el mapa al día

  // Mientras está abierto: el mapa cada 5 s, para ver al momento los asientos que otros acaban de reservar.
  useEffect(() => {
    if (!visible) return;
    const id = setInterval(() => void cargar(true), SONDEO_ASIENTOS_MS);
    return () => clearInterval(id);
  }, [visible, cargar]);

  const duenoDe = (numero: string) => Object.entries(elegidos).find(([, n]) => n === numero)?.[0];

  function tocar(asiento: Asiento) {
    const dueno = duenoDe(asiento.numero);
    if (dueno === activo) {
      // Tocar el propio asiento lo quita.
      setElegidos(({ [activo]: _quitado, ...resto }) => resto);
      return;
    }
    if (dueno) {
      // Asiento de un acompañante: se pasa a ese pasajero (como en la web).
      setActivo(dueno);
      return;
    }
    if (!asiento.disponible) return;
    setAviso(null);
    const nuevos = { ...elegidos, [activo]: asiento.numero };
    setElegidos(nuevos);
    // Pasa al siguiente pasajero que todavía no tiene asiento.
    const siguiente = pasajeros.find((p) => !nuevos[p.passengerId]);
    if (siguiente) setActivo(siguiente.passengerId);
  }

  return (
    // El modal se dibuja de borde a borde (debajo de la barra de estado y de los botones del sistema) y TAPA la barra de
    // pestañas: arriba se deja el alto de la barra de estado y, al quitar el contexto de pestañas, el pie fijo deja el de los
    // botones del sistema (si no, «Listo» quedaba debajo de ellos).
    <Modal visible={visible} animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={onCerrar}>
      <BottomTabBarHeightContext.Provider value={undefined}>
        <View style={[estilos.pantalla, { paddingTop: top + 12 }]}>
          <View style={[estilos.entre, { paddingHorizontal: 16 }]}>
            <Text style={[estilos.titulo, { flexShrink: 1 }]}>Asientos · {vuelo}</Text>
            <Pressable onPress={onCerrar} hitSlop={12} accessibilityRole="button" style={{ minHeight: 48, justifyContent: 'center' }}>
              <Text style={{ color: COLOR.primario, fontWeight: '600', fontSize: 16 }}>Cerrar</Text>
            </Pressable>
          </View>
          <Text style={[estilos.suave, { paddingHorizontal: 16 }]}>Cabina {nombreCabina(cabina)}. Toca un asiento libre para el pasajero marcado.</Text>

          <View style={[estilos.opciones, { paddingHorizontal: 16, paddingVertical: 10 }]}>
            {pasajeros.map((p) => {
              const esActivo = p.passengerId === activo;
              return (
                <Pressable
                  key={p.passengerId}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: esActivo }}
                  onPress={() => setActivo(p.passengerId)}
                  style={[estilos.opcion, esActivo && estilos.opcionActiva]}
                >
                  <Text style={[estilos.texto, esActivo && { color: '#fff', fontWeight: '600' }]}>
                    {p.etiqueta}: {elegidos[p.passengerId] ?? 'sin elegir'}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Leyenda grupo={pasajeros.length > 1} />
          {aviso ? (
            <View style={{ paddingHorizontal: 16, paddingTop: 6 }} accessibilityLiveRegion="polite">
              <Aviso texto={aviso} />
            </View>
          ) : null}

          {error ? (
            <View style={{ padding: 16, gap: 8 }}>
              <Aviso texto={error} />
              <Boton titulo="Reintentar" secundario onPress={() => void cargar(false)} />
            </View>
          ) : !mapa ? (
            <Cargando />
          ) : mapa.filas.length === 0 ? (
            <View style={{ padding: 16 }}>
              <Aviso texto="No hay mapa de asientos para esta cabina. Se te asignará uno en el check-in." tipo="info" />
            </View>
          ) : (
            <FlatList
              data={mapa.filas}
              keyExtractor={(f) => String(f.fila)}
              contentContainerStyle={{ alignItems: 'center', paddingVertical: 8, gap: 6 }}
              initialNumToRender={14}
              renderItem={({ item }) => {
                // El pasillo va entre dos asientos de pasillo seguidos (C y D), como en la web; si el mapa no los marca, al medio.
                const marcaPasillo = item.asientos.some((a) => a.caracteristicas.includes('AISLE'));
                const mitad = Math.ceil(item.asientos.length / 2);
                return (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <Text style={[estilos.suave, { width: 26, textAlign: 'right', marginRight: 4, fontSize: 12 }]}>{item.fila}</Text>
                    {item.asientos.map((a, i) => {
                      const anterior = item.asientos[i - 1];
                      const pasillo = marcaPasillo ? Boolean(anterior?.caracteristicas.includes('AISLE') && a.caracteristicas.includes('AISLE')) : i === mitad;
                      const dueno = duenoDe(a.numero);
                      return (
                        <AsientoBoton
                          key={a.numero}
                          asiento={a}
                          estado={dueno === activo ? 'mio' : dueno ? 'grupo' : a.disponible ? 'libre' : 'ocupado'}
                          grupo={dueno && dueno !== activo ? etiquetaDe(dueno) : undefined}
                          pasillo={pasillo}
                          onPress={() => tocar(a)}
                        />
                      );
                    })}
                  </View>
                );
              }}
            />
          )}

          <PieFijo>
            <Text style={estilos.suave}>Elegir asiento es opcional y sin costo. Se confirma al pagar.</Text>
            <Boton titulo="Listo" onPress={() => onListo(elegidos)} />
            {Object.keys(elegidos).length ? <Boton titulo="Quitar los asientos de este vuelo" secundario onPress={() => setElegidos({})} /> : null}
          </PieFijo>
        </View>
      </BottomTabBarHeightContext.Provider>
    </Modal>
  );
}

type EstadoAsiento = 'libre' | 'mio' | 'grupo' | 'ocupado';

/** Colores de la web (`index.css`, `.seat-*`): libre, tu elección, tu grupo, ocupado y espacio extra. */
function colores(estado: EstadoAsiento, extra: boolean) {
  switch (estado) {
    case 'mio':
      return { fondo: COLOR.primario, borde: COLOR.primario, texto: '#fff', ancho: 1 };
    case 'grupo':
      return { fondo: COLOR.tinte, borde: COLOR.primario, texto: COLOR.primarioOscuro, ancho: 2 };
    case 'ocupado':
      return { fondo: COLOR.borde, borde: COLOR.borde, texto: COLOR.suave, ancho: 1 };
    default:
      return { fondo: extra ? COLOR.tinte : COLOR.tarjeta, borde: COLOR.acento, texto: COLOR.texto, ancho: 1 };
  }
}

function AsientoBoton({ asiento, estado, grupo, pasillo, onPress }: { asiento: Asiento; estado: EstadoAsiento; grupo?: string; pasillo: boolean; onPress: () => void }) {
  const extra = asiento.caracteristicas.includes('EXTRA_LEGROOM');
  const c = colores(estado, extra);
  const rasgos = asiento.caracteristicas.map((x) => CARACTERISTICAS[x] ?? x).join(', ');
  const situacion = estado === 'mio' ? 'tu elección' : estado === 'grupo' ? `de ${grupo}` : estado === 'ocupado' ? 'ocupado' : 'libre';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Asiento ${asiento.numero}, ${situacion}${rasgos ? `, ${rasgos}` : ''}`}
      accessibilityState={{ disabled: estado === 'ocupado', selected: estado === 'mio' }}
      disabled={estado === 'ocupado'}
      onPress={onPress}
      style={{ marginLeft: pasillo ? 14 : 0, width: LADO, height: LADO, borderRadius: 8, borderWidth: c.ancho, borderColor: c.borde, backgroundColor: c.fondo, alignItems: 'center', justifyContent: 'center' }}
    >
      <Text style={{ fontSize: 13, color: c.texto, fontWeight: estado === 'grupo' || estado === 'mio' ? '700' : '400' }}>{grupo ? iniciales(grupo) : asiento.numero.replace(/^\d+/, '')}</Text>
    </Pressable>
  );
}

function Leyenda({ grupo }: { grupo: boolean }) {
  const items: [string, EstadoAsiento, boolean][] = [
    ['Libre', 'libre', false],
    ['Tu elección', 'mio', false],
    ...(grupo ? ([['Tu grupo', 'grupo', false]] as [string, EstadoAsiento, boolean][]) : []),
    ['Ocupado', 'ocupado', false],
    ['Espacio extra', 'libre', true],
  ];
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, paddingHorizontal: 16, paddingBottom: 4 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {items.map(([texto, estado, extra]) => {
        const c = colores(estado, extra);
        return (
          <View key={texto} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View style={{ width: 14, height: 14, borderRadius: 3, borderWidth: c.ancho, borderColor: c.borde, backgroundColor: c.fondo }} />
            <Text style={[estilos.suave, { fontSize: 13 }]}>{texto}</Text>
          </View>
        );
      })}
    </View>
  );
}
