import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { avisarAlPerderSesion } from '../api/client';
import { iniciarSesion, registrarse } from '../api/movil';
import { borrarSesion, cargarSesion, guardarSesion, type SesionGuardada } from './sesion';

interface ValorSesion {
  /** Leyendo el almacén seguro al abrir la app. */
  cargando: boolean;
  sesion: SesionGuardada | null;
  /** Por qué se cerró la sesión sin que el usuario saliera (token vencido): se muestra en el ingreso. */
  motivo: string | null;
  ingresar: (email: string, password: string) => Promise<void>;
  crearCuenta: (nombre: string, email: string, password: string) => Promise<void>;
  salir: () => Promise<void>;
}

const Contexto = createContext<ValorSesion | null>(null);

/** Sesión de toda la app: con sesión se ven las pantallas del cliente; sin ella, solo el ingreso. */
export function SesionProvider({ children }: { children: ReactNode }) {
  const [cargando, setCargando] = useState(true);
  const [sesion, setSesion] = useState<SesionGuardada | null>(null);
  const [motivo, setMotivo] = useState<string | null>(null);

  useEffect(() => {
    cargarSesion()
      .then(setSesion)
      .finally(() => setCargando(false));
  }, []);

  const salir = useCallback(async () => {
    await borrarSesion();
    setSesion(null);
  }, []);

  // Un 401 del BFF (el token venció o ya no es válido) devuelve al ingreso con un aviso.
  useEffect(() => {
    avisarAlPerderSesion(() => {
      setMotivo('Tu sesión venció. Vuelve a ingresar.');
      void salir();
    });
    return () => avisarAlPerderSesion(null);
  }, [salir]);

  const ingresar = useCallback(async (email: string, password: string) => {
    setMotivo(null);
    setSesion(await guardarSesion(await iniciarSesion(email, password)));
  }, []);

  const crearCuenta = useCallback(async (nombre: string, email: string, password: string) => {
    setMotivo(null);
    setSesion(await guardarSesion(await registrarse(nombre, email, password)));
  }, []);

  const valor = useMemo(() => ({ cargando, sesion, motivo, ingresar, crearCuenta, salir }), [cargando, sesion, motivo, ingresar, crearCuenta, salir]);
  return <Contexto.Provider value={valor}>{children}</Contexto.Provider>;
}

export function useSesion(): ValorSesion {
  const valor = useContext(Contexto);
  if (!valor) throw new Error('useSesion fuera de SesionProvider');
  return valor;
}
