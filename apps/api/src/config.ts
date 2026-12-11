export type ApiConfig = {
  host: string;
  port: number;
  webOrigin: string;
};

export function readConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const host = env.API_HOST ?? '127.0.0.1';
  const port = Number(env.API_PORT ?? '4000');
  const webOrigin = env.WEB_ORIGIN ?? 'http://localhost:3000';

  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('API_PORT must be a valid TCP port');
  }
  if (!/^https?:\/\//.test(webOrigin)) {
    throw new Error('WEB_ORIGIN must be an http(s) origin');
  }
  return { host, port, webOrigin };
}
