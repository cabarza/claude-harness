// URL de la API. En web sale de /config.js, que cada ambiente publica aparte (deploy/config/<ambiente>.js): así el mismo
// bundle probado en staging llega a producción sin recompilar. En móvil y en desarrollo, de EXPO_PUBLIC_API_URL.
// Úsala en vez de leer process.env.EXPO_PUBLIC_API_URL en el cliente HTTP.
type Scope = { __APP_CONFIG__?: { apiUrl?: string } };

export function apiUrl(scope: Scope = globalThis as Scope, fallback: string | undefined = process.env.EXPO_PUBLIC_API_URL): string {
  const url = scope.__APP_CONFIG__?.apiUrl || fallback;
  if (!url) throw new Error('Falta la URL de la API: define apiUrl en /config.js (web) o EXPO_PUBLIC_API_URL (móvil y desarrollo).');
  return url;
}
