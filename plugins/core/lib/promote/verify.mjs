// ¿Una persona autorizada aprobó este release? Lo decide cada repo antes de pedir credenciales, sin confiar en quien
// lanzó el workflow: lee el repo de infra y saca el digest de ahí.
import { parseLock, parseRelease, COMMIT_RE, ENVS } from './lock.mjs';

export const parseApprovers = (text) => text.split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
// Una promoción develop → main que arrastre el lock no cuenta: quien la mergea no está aprobando un release.
const RELEASE_HEAD = /^(release\/|revert-)/;
const content = (f) => Buffer.from(f.content, 'base64').toString('utf8');

/** Devuelve { name, entry } del componente de `repo`; lanza con el motivo si no está aprobado. */
export function verify({ api, releaseRepo, release, env, repo, approvers }) {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(releaseRepo)) throw new Error('El repo del release debe ser owner/nombre.');
  if (!COMMIT_RE.test(release)) throw new Error('El release debe ser un commit completo (40 hex).');
  if (!ENVS.includes(env)) throw new Error(`El ambiente debe ser ${ENVS.join(' o ')}.`);
  const root = `repos/${releaseRepo}`;
  const path = `releases/${env}.lock`;

  const current = api(`${root}/contents/${path}?ref=main`);
  if (!current.sha || api(`${root}/contents/${path}?ref=${release}`).sha !== current.sha) throw new Error(`${release} no es el release vigente de ${env}: ${path} cambió después en main.`);

  // El merge commit no figura en el historial de un archivo (GitHub lo simplifica): se parte del último commit que
  // cambió el lock y se busca el PR que lo trajo.
  const [last] = api(`${root}/commits?sha=main&path=${path}&per_page=1`);
  const prs = last ? api(`${root}/commits/${last.sha}/pulls`) : [];
  const pr = prs.find((p) => p.merged_at && p.base?.ref === 'main' && RELEASE_HEAD.test(p.head?.ref ?? '') && p.base.repo?.full_name?.toLowerCase() === releaseRepo.toLowerCase());
  if (!pr) throw new Error(`El último cambio de ${path} no viene de un PR mergeado en main desde una rama de release.`);
  const by = api(`${root}/pulls/${pr.number}`).merged_by;
  if (!by?.login) throw new Error(`PR #${pr.number}: no se sabe quién lo mergeó.`);
  if (by.type !== 'User') throw new Error(`PR #${pr.number}: lo mergeó un bot (${by.login}); un release lo aprueba una persona.`);
  if (!approvers.some((a) => a.toLowerCase() === by.login.toLowerCase())) throw new Error(`PR #${pr.number}: ${by.login} no está en prod-approvers de este repo.`);

  const component = parseRelease(content(api(`${root}/contents/deploy/release.yaml?ref=main`))).find((c) => c.repo === repo);
  const entry = component && parseLock(content(current)).components[component.name];
  if (!entry) throw new Error(`${repo} no tiene entrada en el release de ${env}.`);
  return { name: component.name, entry, by: by.login, pr: pr.number };
}
