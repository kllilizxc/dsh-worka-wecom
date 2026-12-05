import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

export type CallbackConfig = { token: string; encodingAESKey: string; corpId: string };
export function signature(token: string, timestamp: string, nonce: string, encrypted: string) {
  return createHash('sha1').update([token, timestamp, nonce, encrypted].sort().join('')).digest('hex');
}

function key(config: CallbackConfig) {
  if (!/^[A-Za-z0-9]{43}$/.test(config.encodingAESKey)) throw Error('EncodingAESKey 格式无效');
  return Buffer.from(config.encodingAESKey + '=', 'base64');
}

export function encrypt(config: CallbackConfig, message: string) {
  const aes = key(config);
  const bytes = Buffer.from(message);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(bytes.length);
  const data = Buffer.concat([randomBytes(16), size, bytes, Buffer.from(config.corpId)]);
  const pad = 32 - data.length % 32;
  const cipher = createCipheriv('aes-256-cbc', aes, aes.subarray(0, 16)).setAutoPadding(false);
  return Buffer.concat([cipher.update(Buffer.concat([data, Buffer.alloc(pad, pad)])), cipher.final()]).toString('base64');
}

export function decrypt(config: CallbackConfig, query: URLSearchParams, encrypted: string) {
  const signed = query.get('msg_signature') ?? '';
  const timestamp = query.get('timestamp') ?? '';
  const nonce = query.get('nonce') ?? '';
  if (!/^[a-f0-9]{40}$/.test(signed) || !/^\d+$/.test(timestamp) || !nonce ||
      !timingSafeEqual(Buffer.from(signed), Buffer.from(signature(config.token, timestamp, nonce, encrypted)))) {
    throw Error('回调签名不匹配');
  }
  const aes = key(config);
  const decoder = createDecipheriv('aes-256-cbc', aes, aes.subarray(0, 16)).setAutoPadding(false);
  const data = Buffer.concat([decoder.update(Buffer.from(encrypted, 'base64')), decoder.final()]);
  const pad = data.at(-1) ?? 0;
  if (pad < 1 || pad > 32 || data.length % 32 || data.length - pad < 20 ||
      !data.subarray(-pad).every(value => value === pad)) throw Error('回调填充无效');
  const end = 20 + data.readUInt32BE(16);
  if (end > data.length - pad || !data.subarray(end, -pad).equals(Buffer.from(config.corpId))) {
    throw Error('回调接收方不匹配');
  }
  return data.subarray(20, end).toString('utf8');
}

export function field(xml: string, name: string) {
  return xml.match(new RegExp('<' + name + '>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))</' + name + '>'))?.slice(1).find(value => value !== undefined) ?? '';
}

export function gateway(config: CallbackConfig, receive: (xml: string) => void) {
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== '/wecom/callback') { response.writeHead(404).end(); return; }
    response.setHeader('content-type', 'text/plain; charset=utf-8');
    let encrypted = url.searchParams.get('echostr') ?? '';
    if (request.method === 'POST') {
      let body = '';
      for await (const chunk of request) {
        body += chunk.toString();
        if (Buffer.byteLength(body) > 256 * 1024) { response.writeHead(413).end(); return; }
      }
      encrypted = field(body, 'Encrypt');
    } else if (request.method !== 'GET') {
      response.writeHead(405).end();
      return;
    }
    let plain: string;
    try { plain = decrypt(config, url.searchParams, encrypted); }
    catch { response.writeHead(403).end(); return; }
    if (request.method === 'GET') { response.end(plain); return; }
    try { receive(plain); }
    catch { response.writeHead(503).end(); return; }
    response.end('success');
  });
}
