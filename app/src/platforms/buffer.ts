// TikTok через Buffer (тикеты 02, 08): GraphQL api.buffer.com, ключ BUFFER_ACCESS_TOKEN с экрана «Ключи».
// createPost (shareNow) с видео по подписанной ссылке → Buffer публикует сам → спрашиваем post до «sent».
import { PlatformError, failure, type PlatformAdapter, type PublishInput, type PublishResult } from "./adapter.ts";
import { http, type Fetch } from "./http.ts";

export const BUFFER_API = "https://api.buffer.com";

export type Deps = { fetch: Fetch; secret: (name: string) => string | undefined; channelId: string };

export async function gql(d: Pick<Deps, "fetch" | "secret">, query: string, variables: object = {}): Promise<any> {
  const token = d.secret("BUFFER_ACCESS_TOKEN");
  if (!token) throw new PlatformError("не задан токен Buffer (экран «Ключи»)", true);
  const r = await http(d.fetch, BUFFER_API, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, variables }),
  });
  if (r.status === 401 || r.status === 403) throw new PlatformError("Buffer: ключ не принят — проверьте токен на экране «Ключи»", true);
  const err = r.body?.errors?.[0];
  if (err || r.status !== 200) throw new PlatformError(`Buffer: ${err?.message ?? `HTTP ${r.status}`}`.slice(0, 240));
  return r.body.data;
}

/** Каналы TikTok во всех организациях Buffer — для подключения. */
export async function tiktokChannels(d: Pick<Deps, "fetch" | "secret">): Promise<{ id: string; name: string }[]> {
  const orgs = await gql(d, "query { account { organizations { id name } } }");
  const out: { id: string; name: string }[] = [];
  for (const o of orgs?.account?.organizations ?? []) {
    const ch = await gql(d, "query Channels($org: OrganizationId!) { channels(input: { organizationId: $org }) { id name service } }", { org: o.id });
    for (const c of ch?.channels ?? []) if (String(c.service).toLowerCase() === "tiktok") out.push({ id: String(c.id), name: String(c.name ?? "") });
  }
  return out;
}

const CREATE = `mutation Create($input: CreatePostInput!) {
  createPost(input: $input) {
    ... on PostActionSuccess { post { id status externalLink } }
    ... on MutationError { message }
  }
}`;
const POST = `query Post($id: PostId!) { post(input: { id: $id }) { id status externalLink error { message } } }`;

function fromPost(p: any): PublishResult {
  const id = String(p?.id ?? "");
  if (p?.status === "sent") return { ok: true, externalId: id, url: p.externalLink ?? null };
  if (p?.status === "error") throw new PlatformError(`TikTok через Buffer: ${p.error?.message ?? "ошибка публикации"}`, /reconnect|disconnect|expired|unauthori[sz]ed/i.test(String(p.error?.message)));
  return { ok: true, externalId: id, url: null, pending: true };
}

export class BufferTikTokAdapter implements PlatformAdapter {
  readonly platform = "tiktok" as const;
  private d: Deps;
  constructor(d: Deps) {
    this.d = d;
  }

  async publish(i: PublishInput): Promise<PublishResult> {
    try {
      if (!this.d.channelId) throw new PlatformError("Канал TikTok в Buffer не подключён", true);
      const data = await gql(this.d, CREATE, {
        input: { channelId: this.d.channelId, text: i.text, schedulingType: "automatic", mode: "shareNow", assets: [{ video: { url: i.videoUrl } }] },
      });
      const r = data?.createPost;
      if (!r?.post) throw new PlatformError(`TikTok через Buffer: ${r?.message ?? "пост не создан"}`, /reconnect|disconnect/i.test(String(r?.message)));
      return fromPost(r.post);
    } catch (e) {
      return failure(e);
    }
  }

  async poll(id: string): Promise<PublishResult> {
    try {
      const data = await gql(this.d, POST, { id });
      if (!data?.post) throw new PlatformError("TikTok через Buffer: пост не найден в Buffer");
      return fromPost(data.post);
    } catch (e) {
      return failure(e);
    }
  }
}
