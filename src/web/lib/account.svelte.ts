import type { KeyInfo, QueryInfo } from "./account.ts";
import { api, errorText } from "./api.ts";

export type CredentialKind = "mcp" | "api";

const credentialPaths: Record<CredentialKind, string> = {
  mcp: "/api/me/keys",
  api: "/api/me/api-tokens",
};

type CredentialList = { keys: KeyInfo[]; max: number };

// The signed-in person's own credentials and recent searches.
class Account {
  keys = $state<KeyInfo[] | null>(null);
  maxKeys = $state(10);
  apiTokens = $state<CredentialList | null>(null);
  apiTokensError = $state("");
  queries = $state<QueryInfo[] | null>(null);
  kept = $state(200);
  error = $state("");
  private refreshId = 0;

  private async refreshProfile(id: number) {
    try {
      const [k, q] = await Promise.all([api<CredentialList>(credentialPaths.mcp), api<{ queries: QueryInfo[]; kept: number }>("/api/me/queries")]);
      if (id !== this.refreshId) return;
      this.keys = k.keys;
      this.maxKeys = k.max;
      this.queries = q.queries;
      this.kept = q.kept;
      this.error = "";
    } catch (err) {
      if (id === this.refreshId) this.error = errorText(err);
    }
  }

  private async refreshApiTokens(id: number) {
    try {
      const list = await api<CredentialList>(credentialPaths.api);
      if (id !== this.refreshId) return;
      this.apiTokens = list;
      this.apiTokensError = "";
    } catch (err) {
      if (id === this.refreshId) this.apiTokensError = errorText(err);
    }
  }

  refresh = async (): Promise<void> => {
    const id = ++this.refreshId;
    await Promise.all([this.refreshProfile(id), this.refreshApiTokens(id)]);
  };

  create(kind: CredentialKind, name: string) {
    return api<{ key: KeyInfo; token: string }>(credentialPaths[kind], { method: "POST", body: { name } });
  }

  revoke(kind: CredentialKind, id: number) {
    return api<{ ok: true }>(`${credentialPaths[kind]}/${id}`, { method: "DELETE", body: {} });
  }
}

export const account = new Account();
