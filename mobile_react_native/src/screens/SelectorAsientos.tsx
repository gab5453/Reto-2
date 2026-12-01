import { useCallback, useEffect, useState } from 'react';
import { FlatList, Modal, Pressable, Text, View } from 'react-native';
import { mensajeDeError } from '../api/client';
import { obtenerAsientos } from '../api/movil';
import type { Asiento, MapaAsientos } from '../types';
import { Aviso, Boton, Cargando, COLOR, estilos, PieFijo } from '../ui/componentes';
import { nombreCabina } from './DetalleScreen';

export interface PasajeroConAsiento {
  passengerId: string;
  etiqueta: string;
}

const CARACTERISTICAS: Record<string, string> = { WINDOW: 'ventana', AISLE: 'pasillo', EXTRA_LEGROOM: 'más espacio', EMERGENCY_EXIT: 'salida de emergencia' };

/**
 * Elegir asiento (OPCIONAL, APP-D6): mapa de UN tramo, solo de la cabina comprada (el backend no acepta otra). Se toca un
 * asiento libre para el pasajero activo; tocarlo de nuevo lo quita. Nada se reserva aquí: los asientos viajan en
 * `assignedSeats` al reservar y la saga los valida ANTES de cobrar (si alguien lo tomó: `SEAT_TAKEN`, se elige otro). Los
 * infantes viajan en brazos y no aparecen. Si no se elige, se asigna uno en el check-in.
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
  const [mapa, setMapa] = useState<MapaAsientos | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [elegidos, setElegidos] = useState<Record<string, string>>(asignados);
  const [activo, setActivo] = useState(pasajeros[0]?.passengerId ?? '');

  const cargar = useCallback(async () => {
    setError(null);
    setMapa(null);
    try {
      setMapa(await obtenerAsientos(offerId, segmentId, cabina));
    } catch (e) {
      setError(mensajeDeError(e));
    }
  }, [offerId, segmentId, cabina]);

  // Cada vez que se abre: el mapa al día (otros clientes compran) y lo que ya se había elegido.
  useEffect(() => {
    if (!visible) return;
    setElegidos(asignados);
    setActivo(pasajeros[0]?.passengerId ?? '');
    void cargar();
  }, [visible]); // a propósito solo al abrir: no se recarga mientras se elige

  function tocar(asiento: Asiento) {
    const dueno = Object.entries(elegidos).find(([, numero]) => numero === asiento.numero)?.[0];
    if (dueno === activo) {
      // Tocar el propio asiento lo quita.
      setElegidos(({ [activo]: _quitado, ...resto }) => resto);
      return;
    }
    if (!asiento.disponible || dueno) return;
    const nuevos = { ...elegidos, [activo]: asiento.numero };
    setElegidos(nuevos);
    // Pasa al siguiente pasajero que todavía no tiene asiento.
    const siguiente = pasajeros.find((p) => !nuevos[p.passengerId]);
    if (siguiente) setActivo(siguiente.passengerId);
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onCerrar}>
      <View style={[estilos.pantalla, { paddingTop: 16 }]}>
        <View style={[estilos.entre, { paddingHorizontal: 16 }]}>
          <Text style={estilos.titulo}>
            Asientos · {vuelo}
          </Text>
          <Pressable onPress={onCerrar} hitSlop={8} accessibilityRole="button">
            <Text style={{ color: COLOR.primario, fontWeight: '600' }}>Cerrar</Text>
          </Pressable>
        </View>
        <Text style={[estilos.suave, { paddingHorizontal: 16 }]}>Cabina {nombreCabina(cabina)}. Toca un asiento libre para el pasajero marcado.</Text>
        <View style={[estilos.opciones, { paddingHorizontal: 16, paddingVertical: 10 }]}>
          {pasajeros.map((p) => (
            <Pressable
              key={p.passengerId}
              accessibilityRole="radio"
              accessibilityState={{ selected: p.passengerId === activo }}
              onPress={() => setActivo(p.passengerId)}
              style={[estilos.opcion, p.passengerId === activo && estilos.opcionActiva]}
            >
              <Text style={[estilos.texto, p.passengerId === activo && { color: '#fff', fontWeight: '600' }]}>
                {p.etiqueta}: {elegidos[p.passengerId] ?? '—'}
              </Text>
            </Pressable>
          ))}
        </View>
        {error ? (
          <View style={{ padding: 16, gap: 8 }}>
            <Aviso texto={error} />
            <Boton titulo="Reintentar" secundario onPress={() => void cargar()} />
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
            contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16, gap: 6 }}
            initialNumToRender={12}
            renderItem={({ item }) => {
              const mitad = Math.ceil(item.asientos.length / 2);
              return (
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                  {item.asientos.map((a, i) => {
                    const dueno = Object.entries(elegidos).find(([, numero]) => numero === a.numero)?.[0];
                    const mio = dueno === activo;
                    const fondo = mio ? COLOR.primario : dueno ? COLOR.acento : a.disponible ? COLOR.tarjeta : COLOR.borde;
                    return (
                      <View key={a.numero} style={{ flexDirection: 'row', alignItems: 'center' }}>
                        {i === mitad ? <Text style={[estilos.suave, { width: 22, textAlign: 'center' }]}>{item.fila}</Text> : null}
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Asiento ${a.numero}, ${dueno ? 'elegido' : a.disponible ? 'libre' : 'ocupado'}${a.caracteristicas.length ? `, ${a.caracteristicas.map((c) => CARACTERISTICAS[c] ?? c).join(', ')}` : ''}`}
                          accessibilityState={{ disabled: !a.disponible && !dueno, selected: Boolean(dueno) }}
                          onPress={() => tocar(a)}
                          style={{ width: 40, height: 40, borderRadius: 8, borderWidth: 1, borderColor: a.disponible || dueno ? COLOR.primario : COLOR.borde, backgroundColor: fondo, alignItems: 'center', justifyContent: 'center' }}
                        >
                          <Text style={{ fontSize: 12, color: mio || dueno ? '#fff' : a.disponible ? COLOR.texto : COLOR.suave }}>{a.numero.replace(/^\d+/, '')}</Text>
                        </Pressable>
                      </View>
                    );
                  })}
                </View>
              );
            }}
          />
        )}
        <PieFijo>
          <Text style={estilos.suave}>Blanco: libre · gris: ocupado · verde: elegido. El asiento se confirma al pagar.</Text>
          <Boton titulo="Listo" onPress={() => onListo(elegidos)} />
          {Object.keys(elegidos).length ? <Boton titulo="Quitar los asientos de este vuelo" secundario onPress={() => setElegidos({})} /> : null}
        </PieFijo>
      </View>
    </Modal>
  );
}
