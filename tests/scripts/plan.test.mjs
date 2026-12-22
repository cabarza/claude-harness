import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkPlan } from '../../plugins/core/lib/plan.mjs';
import { checkProposal } from '../../plugins/core/scripts/intent.mjs';

const prop = (plan, escenarios = '- **SC-ABC-1-1:** uno\n- **SC-ABC-1-2:** dos\n- **SC-ABC-1-3:** tres') => `# ABC-1: x
**Tier:** medio · **Ticket:** ABC-1

## Escenarios
${escenarios}

## Plan de hijos
${plan}
`;
const HEAD = '| Hijo | Repo / capa | Rutas | Escenarios | Depende de |\n|---|---|---|---|---|\n';

describe('checkPlan: lo que el merge bot descubriría tarde', () => {
  test('plan válido con escenarios abreviados → sin problemas', () => {
    assert.deepEqual(checkPlan(prop(`${HEAD}| \`--esquema\` | liquibase | \`changelog/\` | SC-1 | — |\n| \`--api\` | back | \`src/a/\` | SC-2, 3 | --esquema |`), 'ABC-1'), []);
  });
  test('"ninguno" o sin sección → no se valida', () => {
    assert.deepEqual(checkPlan(prop('ninguno')), []);
    assert.deepEqual(checkPlan('# x\n## Escenarios\n- SC-A-1-1'), []);
  });
  test('sin tabla legible', () => {
    assert.match(checkPlan(prop('texto libre sin tabla'))[0], /no hay una tabla legible/);
  });
  test('escenario inexistente y escenario sin hijo', () => {
    const p = checkPlan(prop(`${HEAD}| \`--api\` | back | \`src/a/\` | SC-1, 9 | — |`), 'ABC-1');
    assert.ok(p.some((x) => /no declara: SC-ABC-1-9/.test(x)), p.join('|'));
    assert.ok(p.some((x) => /ningún hijo cubre: SC-ABC-1-2, SC-ABC-1-3/.test(x)), p.join('|'));
  });
  test('hijo duplicado, sin repo, sin rutas y ruta inválida', () => {
    const p = checkPlan(prop(`${HEAD}| \`--api\` | back | \`src/a/\` | SC-1 a 3 | — |\n| \`--api\` | | | — | — |\n| \`--app\` | front | \`../x\` | — | — |`), 'ABC-1');
    assert.ok(p.some((x) => /--api aparece más de una vez/.test(x)));
    assert.ok(p.some((x) => /--api no dice su repo/.test(x)));
    assert.ok(p.some((x) => /--api no declara rutas/.test(x)));
    assert.ok(p.some((x) => /ruta inválida \(\.\.\/x\)/.test(x)));
  });
  test('escenarios agrupados con barra, en la propuesta y en el plan', () => {
    const esc = '- **SC-ABC-1-1/2:** uno y dos\n- **SC-ABC-1-3:** tres';
    assert.deepEqual(checkPlan(prop(`${HEAD}| \`--api\` | back | \`src/a/\` | SC-1/2/3 | — |`, esc), 'ABC-1'), []);
  });
  test('fila sin --parte', () => {
    assert.ok(checkPlan(prop(`${HEAD}| esquema | liquibase | \`c/\` | SC-1 a 3 | — |`), 'ABC-1').some((x) => /no nombra su rama/.test(x)));
  });
  test('intent check usa el id del change para completar escenarios abreviados', () => {
    const full = `${prop(`${HEAD}| \`--api\` | back | \`src/a/\` | SC-1 a 3 | — |`)}`;
    // checkProposal exige más secciones: solo importa que el plan no aporte problemas
    const problems = checkProposal(full, { id: 'ABC-1-algo' }).filter((x) => x.startsWith('Plan de hijos'));
    assert.deepEqual(problems, []);
  });
});
