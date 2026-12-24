import { expect, type APIRequestContext } from '@playwright/test';

const MAILPIT = process.env.MAILPIT_URL ?? 'http://mailpit:8025';

/** Primer enlace que cumple `pattern` en el correo más reciente enviado a `to`. Solo datos sintéticos. */
export async function linkFromEmail(request: APIRequestContext, to: string, pattern: RegExp): Promise<string> {
  let link = '';
  await expect
    .poll(async () => {
      const found = await (await request.get(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`)).json();
      const id = found.messages?.[0]?.ID;
      if (!id) return false;
      const message = await (await request.get(`${MAILPIT}/api/v1/message/${id}`)).json();
      link = pattern.exec(message.Text ?? '')?.[0] ?? '';
      return link !== '';
    }, { message: `sin correo con el enlace para ${to}`, timeout: 30_000 })
    .toBe(true);
  return link;
}
