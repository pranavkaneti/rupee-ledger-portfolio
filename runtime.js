import { statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export function runtimeConfig(env = process.env) {
  const port = Number(env.PORT || 8780);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Set PORT to a valid TCP port.');

  if (env.NODE_ENV !== 'production' && !env.RAILWAY_ENVIRONMENT_ID) {
    return { port, host: '127.0.0.1', secureCookies: env.SECURE_COOKIES === '1' };
  }

  const volume = env.RAILWAY_VOLUME_MOUNT_PATH;
  if (!volume || !isAbsolute(volume) || !statSync(volume, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('Attach a Railway persistent volume before starting the public service.');
  }
  const candidate = env.PUBLIC_ORIGIN || (env.RAILWAY_PUBLIC_DOMAIN && 'https://' + env.RAILWAY_PUBLIC_DOMAIN);
  let publicOrigin;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:' || url.href !== url.origin + '/') throw new Error();
    publicOrigin = url.origin;
  } catch {
    throw new Error('Generate a public HTTPS domain or set PUBLIC_ORIGIN explicitly.');
  }
  return { port, host: '0.0.0.0', filename: join(volume, 'ledger.sqlite'), secureCookies: true, publicOrigin };
}
