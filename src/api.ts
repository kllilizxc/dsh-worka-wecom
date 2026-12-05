const help: Record<number, string> = {
  60020: '可信 IP 未放行（60020）：请在企业微信后台「应用管理 → 目标自建应用 → 企业可信 IP」填入本机实际 API 出口公网 IP（含代理或网关出口 IP），保存后再检查连接。',
  40001: '凭据无效或无接口权限（40001）：请核对企业 ID 与对应自建应用的 Secret 是否一致且未重置；若勾选了同步客户群名称，需在「客户联系 → 可调用应用」中授权该应用。',
  40014: '访问令牌失效（40014）：已自动刷新重试一次仍无效，请核对自建应用是否启用、可见范围是否有效，并在便笺中重新填写 Secret 保存。',
  42001: '访问令牌过期（42001）：已自动刷新重试一次仍过期，请核对本机系统时间、应用 Secret 及企业微信接口状态后重试。',
  45009: '接口达到调用频率限制（45009），已按平台冷却时间退避，请稍后重试。',
};

export class ApiError extends Error {
  constructor(readonly code: number, readonly retryMs = 0) {
    super(help[code] ?? `企业微信接口错误 ${code}，请核对网络与接口权限。`);
  }
}

export function retryDelay(header: string | null) {
  if (!header) return 0;
  return /^\d+$/.test(header) ? Number(header) * 1000 : Math.max(0, Date.parse(header) - Date.now()) || 0;
}

export class WeComApi {
  private token?: { value: string; expiresAt: number };
  private fetching?: Promise<string>;

  constructor(private credentials: { corpId: string; corpSecret: string }, private origin = 'https://qyapi.weixin.qq.com') {}

  private async json(path: string, params: Record<string, string>, signal: AbortSignal, body?: object) {
    const url = new URL('/cgi-bin/' + path, this.origin);
    url.search = new URLSearchParams(params).toString();
    const response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), redirect: 'error',
      ...(body && { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    }).catch(() => { throw new ApiError(503); });
    if (!response.ok) throw new ApiError(response.status, retryDelay(response.headers.get('retry-after')));
    const result = await response.json().catch(() => { throw new ApiError(502); });
    if (typeof result?.errcode !== 'number') throw new ApiError(502);
    if (result.errcode) throw new ApiError(result.errcode, retryDelay(response.headers.get('retry-after')));
    return result;
  }

  accessToken(signal: AbortSignal): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt) return Promise.resolve(this.token.value);
    return this.fetching ??= this.json('gettoken', {
      corpid: this.credentials.corpId, corpsecret: this.credentials.corpSecret,
    }, signal).then(result => {
      if (typeof result.access_token !== 'string' || !result.access_token || !(result.expires_in > 0)) throw new ApiError(502);
      this.token = { value: result.access_token, expiresAt: Date.now() + result.expires_in * 1000 };
      return this.token.value;
    }).finally(() => { this.fetching = undefined; });
  }

  private async read(path: string, signal: AbortSignal, params: Record<string, string> = {}, body?: object) {
    const token = await this.accessToken(signal);
    const send = (value: string) => this.json(path, { ...params, access_token: value }, signal, body);
    try {
      return await send(token);
    } catch (error) {
      if (!(error instanceof ApiError) || ![40014, 42001].includes(error.code)) throw error;
      if (this.token?.value === token) this.token = undefined;
      const refreshed = await this.accessToken(signal);
      try { return await send(refreshed); }
      catch (retryError) {
        if (retryError instanceof ApiError && [40014, 42001].includes(retryError.code) && this.token?.value === refreshed) this.token = undefined;
        throw retryError;
      }
    }
  }

  appChat(id: string, signal: AbortSignal) {
    return this.read('appchat/get', signal, { chatid: id });
  }

  customerGroups(cursor: string, signal: AbortSignal) {
    return this.read('externalcontact/groupchat/list', signal, {}, { limit: 100, ...(cursor && { cursor }) });
  }

  customerGroup(id: string, signal: AbortSignal) {
    return this.read('externalcontact/groupchat/get', signal, {}, { chat_id: id });
  }
}
