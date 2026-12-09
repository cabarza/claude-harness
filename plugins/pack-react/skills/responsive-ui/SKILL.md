---
name: responsive-ui
description: Usar cuando se construye o revisa UI que debe adaptarse a teléfono, tablet, orientación y escritorio, o cumplir accesibilidad - en Expo/React Native o web. Keywords - responsive, mobile-first, breakpoints, design tokens, container queries, useWindowDimensions, safe area, fuente dinámica, font scaling, orientación, tablet, WCAG 2.2, a11y, accessibilityLabel, axe, Playwright viewport.
---

# UI responsiva y accesible

## Principio
Se diseña primero para el teléfono más angosto y se amplía con tokens y breakpoints compartidos. Accesibilidad WCAG 2.2 AA es requisito de aceptación, no mejora: se verifica con axe y con tests en varios viewports.

## Cuándo
- Pantallas o componentes nuevos o cambios de layout en la app Expo (nativo y web) o en React web.
- Soporte de tablet, orientación, fuente dinámica, safe areas.
- Fallos de axe o de regresión visual en Playwright.

## Cuándo no
- Estructura de features, datos y `testID`: rn-conventions.
- Seguridad web: react-conventions. Seguridad móvil: mobile-security-privacy.
- Dirección visual o estética de marca: fuera de alcance de esta skill.

## Reglas
1. **Tokens únicos** en `src/shared/theme/` (colores, espaciado, tipografía, radios, breakpoints). Sin colores ni tamaños literales en componentes. Gate: lint (regla de estilos literales si está configurada) + revisión.
2. **Mobile-first:** estilos base para ancho mínimo (320 px / teléfono pequeño); breakpoints `md` (≥ 768) y `lg` (≥ 1024) amplían. En RN/Expo web, con `useWindowDimensions()` y un hook `useBreakpoint()`; nunca `Dimensions.get` leído una sola vez (no reacciona a rotación ni resize).
3. **Container queries** (`@container` con `container-type: inline-size`) para componentes web en CSS que se reutilizan en contenedores de distinto ancho. En componentes RN compartidos, el ancho se mide con `onLayout`.
4. **Safe areas:** `react-native-safe-area-context` (`SafeAreaProvider` en la raíz, `useSafeAreaInsets` o `SafeAreaView` del paquete) en toda pantalla; nada interactivo bajo el notch, la isla ni la barra de gestos. En web, `env(safe-area-inset-*)` si aplica.
5. **Fuente dinámica:** no desactives `allowFontScaling`; limita con `maxFontSizeMultiplier` solo donde el layout se rompa, nunca por debajo de 1.5. Sin alturas fijas en contenedores de texto. Gate: test con escala de fuente aumentada (Maestro/RNTL) o zoom 200 % en web (WCAG 1.4.4).
6. **Tablet y orientación:** la app no bloquea orientación salvo justificación; en `md`+ usar layouts de dos columnas o anchos máximos de lectura en vez de estirar. Probar retrato y apaisado.
7. **Semántica:** `accessibilityRole`/`role`, `accessibilityLabel` en controles sin texto visible, `accessibilityState` (disabled, selected, checked), encabezados con rol `header`. En web, HTML semántico y un único `h1` por pantalla.
8. **WCAG 2.2 AA:** contraste ≥ 4.5:1 en texto y ≥ 3:1 en texto grande y componentes; objetivo táctil ≥ 24×24 CSS px (2.5.8) y 44 pt/48 dp como convención de plataforma; foco visible y no tapado por elementos fijos (2.4.11); alternativa a gestos de arrastre (2.5.7); sin pedir el mismo dato dos veces en un flujo (3.3.7); autenticación sin pruebas cognitivas (3.3.8), permitiendo pegar contraseñas y gestores.
9. **Movimiento y color:** respeta "reducir movimiento" (`AccessibilityInfo.isReduceMotionEnabled` / `prefers-reduced-motion`); el color nunca es el único indicador (errores con texto e ícono).
10. **Formularios:** cada campo con etiqueta visible asociada, error anunciado (`accessibilityLiveRegion`/`aria-live`) y tipo de teclado y `autoComplete` correctos.
11. **Verificación:** Playwright sobre el build web en al menos 3 viewports (360×800, 768×1024, 1280×800) con axe y `toHaveScreenshot`. Gate (§19): axe sin hallazgos *serious* ni *critical* en la CI del PR; regresión visual en tier medio+; Maestro Android para nativo.

## Patrón
Test Playwright multi-viewport con axe (`e2e/budgets.a11y.spec.ts`):
```ts
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const viewports = [
  { name: 'phone', width: 360, height: 800 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1280, height: 800 },
] as const;

for (const vp of viewports) {
  test.describe(`budgets list @${vp.name}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test(`SC-PROJ-12-3 lista de presupuestos accesible (${vp.name})`, async ({ page }) => {
      await page.goto('/budgets'); // datos creados vía API en el fixture, nunca reales
      await expect(page.getByTestId('budgets.list')).toBeVisible();

      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      // El gate de §19 bloquea serious/critical; el resto queda en el reporte.
      const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      expect(blocking.map((v) => `${v.id}: ${v.nodes.length} nodos`)).toEqual([]);

      await expect(page).toHaveScreenshot(`budgets-list-${vp.name}.png`, { fullPage: true });
    });
  });
}
```

## Checklist de revisión
- [ ] Sin colores, espaciados ni tamaños literales: todo desde tokens.
- [ ] Layout probado en teléfono pequeño, tablet (retrato y apaisado) y escritorio.
- [ ] Safe areas respetadas en cada pantalla nueva.
- [ ] Fuente dinámica habilitada; texto sin alturas fijas.
- [ ] Roles, labels y estados accesibles; un `h1` por pantalla en web.
- [ ] Contraste, tamaño de objetivos, foco visible y alternativas a gestos.
- [ ] Playwright multi-viewport con axe sin *serious*/*critical* y screenshots actualizados solo con label.

## Errores comunes
| Error | Corrección |
|---|---|
| `const { width } = Dimensions.get('window')` al cargar el módulo | `useWindowDimensions()` dentro del componente |
| `allowFontScaling={false}` para que "no se rompa" | Layout flexible + `maxFontSizeMultiplier` ≥ 1.5 si es inevitable |
| Ícono-botón sin label | `accessibilityLabel` en es-CL |
| Error mostrado solo en rojo | Texto + ícono + anuncio accesible |
| Header bajo el notch | `useSafeAreaInsets()` |
| Pantalla de tablet = teléfono estirado | Dos columnas o ancho máximo en `md`+ |
| Corregir axe con `disableRules` | Corregir el componente; excepciones solo con issue |

## Referencias
- Skills relacionadas: rn-conventions (`testID`, i18n), react-conventions, e2e-from-spec, test-strategy; oficiales `expo:expo-ui`, `expo:expo-design-system`.
- WCAG 2.2 (criterios nuevos: 2.4.11, 2.5.7, 2.5.8, 3.2.6, 3.3.7, 3.3.8).
- Acuerdo §6 (absorbe `rn-responsive-a11y`, U5), §19 (axe y regresión visual como gate).
