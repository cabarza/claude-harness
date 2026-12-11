// Configuración de runtime del ambiente staging (pública: nunca secretos). El bundle es el mismo en todos los
// ambientes; la app la lee de window.__APP_CONFIG__, que define /config.js antes de cargar el bundle.
window.__APP_CONFIG__ = {
  apiUrl: '',
};
