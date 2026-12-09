---
name: mobile-security-privacy
description: Usar cuando la app Expo guarda tokens o datos locales, pide permisos, maneja deep links, agrega analytics o crash reporting, usa variables de entorno o configura red/pinning. Keywords - MASVS, expo-secure-store, AsyncStorage, tokens, permisos, permissions, infoPlist, blockedPermissions, deep link, universal links, App Links, EXPO_PUBLIC, Sentry, analytics, PII, certificate pinning, allowBackup.
---

# Seguridad y privacidad móvil (MASVS L1)

## Principio
El dispositivo y el bundle son territorio del atacante: lo que va en el bundle es público, lo que se guarda en claro se puede leer y lo que entra por un deep link no es confiable. Se guarda lo mínimo, cifrado por el sistema, y nada personal sale hacia logs ni terceros.

## Cuándo
- Login, sesión, refresh de tokens o cualquier persistencia local.
- Nuevos permisos (cámara, ubicación, notificaciones, contactos…), deep links o links universales.
- SDKs de analytics, crash reporting o cualquier tercero que reciba datos (tier alto, §4).
- Variables `EXPO_PUBLIC_*`, `app.config.*`, configuración de red.

## Cuándo no
- Estructura, cliente generado y formularios: rn-conventions.
- Seguridad del build web en el navegador (CSP, XSS, cookies): react-conventions.
- Controles del servidor (JWT, rate limit, ownership): nestjs-security.

## Reglas
1. **MASVS-STORAGE: tokens solo en `expo-secure-store`** (Keychain/Keystore). Nunca en AsyncStorage, MMKV sin cifrar, archivos, Redux persistido ni en el estado de navegación. En web no existe SecureStore: aplica react-conventions (cookie httpOnly o memoria). Gate: Semgrep taint §5 (dato `@Pii`/token hacia AsyncStorage).
2. **Persistir lo mínimo:** sin PII en caché persistente; si TanStack Query persiste caché, excluye queries con datos `personal`/`sensitive`. Al cerrar sesión, borrar tokens, caché de queries y datos locales del usuario.
3. **`android.allowBackup: false`** en `app.config.*` para que los datos de la app no salgan en backups. Cambiarlo es tier alto.
4. **MASVS-PLATFORM: permisos mínimos.** Cada permiso nuevo se justifica en la propuesta, se pide en el momento de uso (no al arrancar), maneja el rechazo y trae su texto de uso iOS (`infoPlist` `NS…UsageDescription`) en es-CL. Bloquea los que agregan librerías y no se usan (`android.blockedPermissions`). Gate: triage los marca tier alto.
5. **Deep links:** todo parámetro se valida con zod antes de usarlo; nunca tokens, códigos de un solo uso de larga vida ni PII en la URL; ningún link ejecuta una acción sensible (pago, transferencia, cambio de datos) sin confirmación del usuario autenticado. Preferir App Links/Universal Links verificados sobre esquemas custom.
6. **MASVS-CODE: sin secretos en el bundle.** Todo `EXPO_PUBLIC_*` y todo lo que esté en `app.config.*`/`extra` es público. Claves de terceros solo si el proveedor las declara públicas y restringibles (por bundle id / dominio). Gate: gitleaks + revisión de `EXPO_PUBLIC_*`.
7. **MASVS-PRIVACY: sin PII en logs, analytics ni crash reports.** Sin `console.*` con datos de usuario; analytics con eventos sin PII e id pseudónimo; crash reporting sin PII por defecto, con scrubbing (`beforeSend` o equivalente) de headers, bodies y breadcrumbs de red. Agregar un SDK de terceros es tier alto y exige bloque de datos. Gate: Semgrep taint §5.
8. **MASVS-NETWORK:** solo HTTPS (sin excepciones de cleartext/ATS en prod). Pinning es **opcional** (L2 o si el threat model lo pide): con pin de respaldo, plan de rotación y kill switch, nunca solo la hoja.
9. **Pantallas sensibles:** ocultar datos sensibles en el multitarea y, si el riesgo lo pide, bloquear capturas (`expo-screen-capture`). No copiar datos sensibles al portapapeles.
10. **MASVS-AUTH:** la sesión la valida el servidor; la biometría local, si se usa, solo desbloquea un token guardado en SecureStore, no reemplaza la autenticación.

## Patrón
Almacén de sesión con implementación por plataforma (`src/shared/auth/tokenStore.ts`):
```ts
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

const REFRESH_KEY = 'acme.refreshToken';
let accessToken: string | null = null; // access token solo en memoria, en todas las plataformas

export const tokenStore = {
  getAccess: () => accessToken,
  setAccess: (t: string | null) => { accessToken = t; },

  async saveRefresh(token: string): Promise<void> {
    // En web el refresh viaja como cookie httpOnly que pone el back: nunca se guarda en JS.
    if (Platform.OS === 'web') return;
    await SecureStore.setItemAsync(REFRESH_KEY, token, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY, // no migra a otro dispositivo
    });
  },

  async getRefresh(): Promise<string | null> {
    if (Platform.OS === 'web') return null;
    return SecureStore.getItemAsync(REFRESH_KEY);
  },

  async clear(): Promise<void> {
    accessToken = null;
    if (Platform.OS !== 'web') await SecureStore.deleteItemAsync(REFRESH_KEY);
  },
};
```
`clear()` se llama en el logout junto con `queryClient.clear()`. Nunca registres el valor de un token, ni siquiera truncado.

## Checklist de revisión
- [ ] Tokens solo en SecureStore (nativo) o memoria/cookie httpOnly (web).
- [ ] Logout borra tokens, caché de queries y datos locales.
- [ ] `allowBackup: false`; sin excepciones de cleartext.
- [ ] Permisos nuevos justificados, pedidos en contexto, con texto es-CL y manejo del rechazo.
- [ ] Deep links validados; ninguna acción sensible por link sin confirmación.
- [ ] Ningún secreto en `EXPO_PUBLIC_*` ni en `app.config.*`.
- [ ] Analytics y crash reporting sin PII, con scrubbing; tercero nuevo con bloque de datos.
- [ ] Pinning, si existe, con pin de respaldo y plan de rotación.
La lista completa está en `rn-conventions/references/checklist-revision-movil.md`.

## Errores comunes
| Error | Corrección |
|---|---|
| `AsyncStorage.setItem('token', …)` | `SecureStore.setItemAsync` (nativo) |
| `EXPO_PUBLIC_API_SECRET` | El secreto vive en el back; la app llama al back |
| Pedir todos los permisos al iniciar | Pedirlos al usar la función, con explicación |
| `console.log(user)` para depurar | Nada; o log local sin datos de usuario que no llega a prod |
| Crash reporting con `sendDefaultPii` o sin scrubbing | PII desactivada y `beforeSend` que limpia |
| Link `acme://reset?token=…` de larga vida | Token de un solo uso, corta expiración, verificado en el back |
| Pinning con un solo pin | Pin principal + respaldo + plan de rotación |

## Referencias
- Checklist completa: `rn-conventions/references/checklist-revision-movil.md`.
- Skills relacionadas: rn-conventions, react-conventions, privacy-by-design, secure-by-design, threat-model, nestjs-security.
- OWASP MASVS v2 (categorías STORAGE, CRYPTO, AUTH, NETWORK, PLATFORM, CODE, PRIVACY).
- Acuerdo §4 (permisos, deep links y terceros son tier alto), §5 (Semgrep taint).
