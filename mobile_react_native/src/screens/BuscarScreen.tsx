import DateTimePicker, { DateTimePickerAndroid, type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { mensajeDeError } from '../api/client';
import { listarAeropuertos } from '../api/movil';
import { aFechaIso, errorPasajeros, formatoFecha, MAX_CON_ASIENTO } from '../lib/reglas';
import type { PropsDe } from '../navigation/AppNavigator';
import type { Aeropuerto, Pasajeros } from '../types';
import { Aviso, Boton, Contador, COLOR, EstadoLista, estilos, Opciones, Tarjeta, useRellenoInferior } from '../ui/componentes';

type Viaje = 'ida' | 'idaVuelta';

/**
 * Búsqueda (§7 Vuelos): aeropuertos de la API (origen ≠ destino), fechas con DateTimePicker desde hoy y pasajeros con
 * al menos 1 adulto e infantes ≤ adultos. Las opciones salen de la API, no se escriben a mano en la app.
 */
export default function BuscarScreen({ navigation }: PropsDe<'Buscar'>) {
  const relleno = useRellenoInferior();
  const [aeropuertos, setAeropuertos] = useState<Aeropuerto[]>([]);
  const [errorAeropuertos, setErrorAeropuertos] = useState<string | null>(null);
  const [origen, setOrigen] = useState<Aeropuerto | null>(null);
  const [destino, setDestino] = useState<Aeropuerto | null>(null);
  const [eligiendo, setEligiendo] = useState<'origen' | 'destino' | null>(null);
  const [viaje, setViaje] = useState<Viaje>('ida');
  const manana = useMemo(() => new Date(Date.now() + 86_400_000), []);
  const [ida, setIda] = useState(manana);
  const [regreso, setRegreso] = useState(new Date(manana.getTime() + 3 * 86_400_000));
  const [calendario, setCalendario] = useState<'ida' | 'regreso' | null>(null);
  const [pasajeros, setPasajeros] = useState<Pasajeros>({ adultos: 1, jovenes: 0, ninos: 0, infantes: 0 });
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(() => {
    setErrorAeropuertos(null);
    listarAeropuertos()
      .then(setAeropuertos)
      .catch((e: unknown) => setErrorAeropuertos(mensajeDeError(e)));
  }, []);
  useEffect(cargar, [cargar]);

  const cambiarFecha = (cual: 'ida' | 'regreso', event: DateTimePickerEvent, fecha?: Date) => {
    setCalendario(null);
    if (event.type !== 'set' || !fecha) return;
    if (cual === 'ida') {
      setIda(fecha);
      setRegreso((r) => (r < fecha ? fecha : r));
    } else setRegreso(fecha);
  };
  // Android: diálogo IMPERATIVO (como en `CampoFecha`): un render de la pantalla no lo devuelve a la fecha inicial.
  const abrirCalendario = (cual: 'ida' | 'regreso') => {
    if (Platform.OS !== 'android') return setCalendario(cual);
    DateTimePickerAndroid.open({ value: cual === 'ida' ? ida : regreso, mode: 'date', minimumDate: cual === 'ida' ? new Date() : ida, onChange: (e, f) => cambiarFecha(cual, e, f) });
  };

  function buscar() {
    if (!origen || !destino) return setError('Elige el origen y el destino.');
    if (origen.codigo === destino.codigo) return setError('El origen y el destino deben ser distintos.');
    const problema = errorPasajeros(pasajeros);
    if (problema) return setError(problema);
    setError(null);
    navigation.navigate('Resultados', {
      busqueda: { origen: origen.codigo, destino: destino.codigo, fechaIda: aFechaIso(ida), ...(viaje === 'idaVuelta' ? { fechaRegreso: aFechaIso(regreso) } : {}), pasajeros },
    });
  }

  const sumar = (campo: keyof Pasajeros) => (v: number) => setPasajeros((p) => ({ ...p, [campo]: v }));
  const libres = MAX_CON_ASIENTO - (pasajeros.adultos + pasajeros.jovenes + pasajeros.ninos);

  return (
    <View style={estilos.pantalla}>
      <ScrollView contentContainerStyle={[estilos.contenido, relleno]} keyboardShouldPersistTaps="handled">
        <Text style={estilos.titulo}>¿A dónde vas?</Text>
        {errorAeropuertos ? (
          <View style={{ gap: 8 }}>
            <Aviso texto={`No se pudieron cargar los aeropuertos: ${errorAeropuertos}`} />
            <Boton titulo="Reintentar" secundario onPress={cargar} />
          </View>
        ) : null}
        <Tarjeta>
          <Selector etiqueta="Origen" valor={origen} onPress={() => setEligiendo('origen')} />
          <Selector etiqueta="Destino" valor={destino} onPress={() => setEligiendo('destino')} />
        </Tarjeta>
        <Opciones<Viaje>
          opciones={[
            { valor: 'ida', texto: 'Solo ida' },
            { valor: 'idaVuelta', texto: 'Ida y vuelta' },
          ]}
          valor={viaje}
          onChange={setViaje}
        />
        <Tarjeta>
          <Pressable onPress={() => abrirCalendario('ida')} style={estilos.entre}>
            <Text style={estilos.suave}>Ida</Text>
            <Text style={estilos.subtitulo}>{formatoFecha(aFechaIso(ida))}</Text>
          </Pressable>
          {viaje === 'idaVuelta' ? (
            <Pressable onPress={() => abrirCalendario('regreso')} style={estilos.entre}>
              <Text style={estilos.suave}>Regreso</Text>
              <Text style={estilos.subtitulo}>{formatoFecha(aFechaIso(regreso))}</Text>
            </Pressable>
          ) : null}
        </Tarjeta>
        {calendario && Platform.OS !== 'android' ? (
          <DateTimePicker value={calendario === 'ida' ? ida : regreso} mode="date" minimumDate={calendario === 'ida' ? new Date() : ida} onChange={(e, f) => cambiarFecha(calendario, e, f)} />
        ) : null}
        <Tarjeta>
          {/* Mismas edades que la web (SearchWidget). */}
          <Contador etiqueta="Adultos" detalle="15 años o más" valor={pasajeros.adultos} min={1} max={pasajeros.adultos + libres} onChange={sumar('adultos')} />
          <Contador etiqueta="Jóvenes" detalle="12 a 14 años" valor={pasajeros.jovenes} max={pasajeros.jovenes + libres} onChange={sumar('jovenes')} />
          <Contador etiqueta="Niños" detalle="2 a 11 años" valor={pasajeros.ninos} max={pasajeros.ninos + libres} onChange={sumar('ninos')} />
          <Contador etiqueta="Infantes" detalle="Menores de 2, en brazos" valor={pasajeros.infantes} max={pasajeros.adultos} onChange={sumar('infantes')} />
        </Tarjeta>
        {error ? <Aviso texto={error} /> : null}
        <Boton titulo="Buscar vuelos" onPress={buscar} />
      </ScrollView>

      <Modal visible={eligiendo !== null} animationType="slide" onRequestClose={() => setEligiendo(null)}>
        <ListaAeropuertos
          titulo={eligiendo === 'origen' ? 'Origen' : 'Destino'}
          aeropuertos={aeropuertos}
          error={errorAeropuertos}
          onReintentar={cargar}
          onElegir={(a) => {
            if (eligiendo === 'origen') setOrigen(a);
            else setDestino(a);
            setEligiendo(null);
          }}
          onCerrar={() => setEligiendo(null)}
        />
      </Modal>
    </View>
  );
}

const Selector = ({ etiqueta, valor, onPress }: { etiqueta: string; valor: Aeropuerto | null; onPress: () => void }) => (
  <Pressable accessibilityRole="button" onPress={onPress} style={[estilos.entre, { paddingVertical: 6 }]}>
    <Text style={estilos.suave}>{etiqueta}</Text>
    <Text style={[estilos.subtitulo, !valor && { color: COLOR.suave }]}>{valor ? `${valor.ciudad} (${valor.codigo})` : 'Elegir'}</Text>
  </Pressable>
);

function ListaAeropuertos({ titulo, aeropuertos, error, onReintentar, onElegir, onCerrar }: {
  titulo: string;
  aeropuertos: Aeropuerto[];
  error: string | null;
  onReintentar: () => void;
  onElegir: (a: Aeropuerto) => void;
  onCerrar: () => void;
}) {
  const [filtro, setFiltro] = useState('');
  const relleno = useRellenoInferior();
  const visibles = useMemo(() => {
    const f = filtro.trim().toLowerCase();
    return f ? aeropuertos.filter((a) => a.ciudad.toLowerCase().includes(f) || a.codigo.toLowerCase().includes(f)) : aeropuertos;
  }, [aeropuertos, filtro]);
  return (
    <View style={[estilos.pantalla, { paddingTop: 24 }]}>
      <View style={[estilos.entre, { paddingHorizontal: 16 }]}>
        <Text style={estilos.titulo}>{titulo}</Text>
        <Pressable onPress={onCerrar} hitSlop={8}>
          <Text style={{ color: COLOR.primario, fontWeight: '600' }}>Cerrar</Text>
        </Pressable>
      </View>
      <TextInput placeholder="Ciudad o código" value={filtro} onChangeText={setFiltro} autoFocus style={[estilos.input, { margin: 16 }]} />
      <FlatList
        data={visibles}
        keyExtractor={(a) => a.codigo}
        contentContainerStyle={[visibles.length === 0 ? { flexGrow: 1 } : null, relleno]}
        ListEmptyComponent={<EstadoLista error={error} vacio="No hay aeropuertos con ese nombre." onReintentar={onReintentar} />}
        renderItem={({ item }) => (
          <Pressable onPress={() => onElegir(item)} style={{ paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderColor: COLOR.borde }}>
            <Text style={estilos.texto}>
              {item.ciudad} <Text style={estilos.suave}>({item.codigo} · {item.pais})</Text>
            </Text>
          </Pressable>
        )}
      />
    </View>
  );
}
