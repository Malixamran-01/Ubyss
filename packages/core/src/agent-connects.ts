import { randomBytes, randomInt } from "node:crypto";
import { newId } from "@ubyss/contract";
import { iso, json, type Db } from "@ubyss/db";
import { isPermission, ROLE_PERMISSIONS, type Permission, type Principal } from "./access";
import { sha256, type Accounts } from "./accounts";
import { audit } from "./connections";
import { UbyssError, invalid } from "./errors";

/** A code waits ten minutes for someone to approve it; the agent asks every few seconds. */
const LIFETIME_MINUTES = 10;
const INTERVAL_SECONDS = 3;
/** Tokens made this way last 90 days; the person can revoke one any time in Settings, Access tokens. */
const TOKEN_DAYS = 90;
/** Letters people cannot mistake for one another, as RFC 8628 suggests: no vowels, no 0/O or 1/I. */
const ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";

/** Marks a code made for a phone. An agent's own name is trimmed, so none can end in a space and pass for one. */
const PHONE = "Phone ";

/** What an agent gets by default when it does not ask for less: everyday work, not people or connections. */
export const AGENT_DEFAULT_SCOPES: Permission[] = ["workspace:read", "task:run", "approval:decide", "workspace:edit", "connection:read"];

export interface AgentConnectStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
}

export type AgentConnectPoll =
  | { status: "pending" }
  | { status: "slow_down" }
  | { status: "denied" }
  | { status: "expired" }
  | { status: "approved"; token: string; scopes: Permission[]; orgName: string; userName: string; expiresAt: string | null };

interface Row {
  id: string;
  user_code: string;
  client_name: string;
  scopes: string[];
  status: "pending" | "approved" | "denied" | "used";
  approved_by: string | null;
  org_id: string | null;
  granted_scopes: Permission[] | null;
  last_poll_at: Date | null;
  expires_at: Date;
}

const formatCode = (c: string) => c.replace(/[^A-Za-z]/g, "").toUpperCase();

/**
 * Connecting an agent by approval (OAuth 2.0 device authorization, RFC 8628), so no one copies a token by hand:
 * the Ubyss plugin asks for a code, shows a link, the person opens it while signed in to Ubyss, checks what the
 * agent may do and allows it; the plugin then receives an access token once. Only a browser session can approve.
 */
export class AgentConnects {
  constructor(
    private readonly db: Db,
    private readonly accounts: Accounts,
    private readonly publicUrl: string,
  ) {}

  async start(input: { clientName?: string; scopes?: string[] }): Promise<AgentConnectStart> {
    const clientName = (input.clientName ?? "An agent").trim().slice(0, 60) || "An agent";
    const scopes = [...new Set(input.scopes?.length ? input.scopes : AGENT_DEFAULT_SCOPES)];
    const unknown = scopes.filter((s) => !isPermission(s));
    if (unknown.length) throw invalid([`Unknown scope ${unknown.join(", ")}.`]);
    const deviceCode = `dev_${randomBytes(32).toString("base64url")}`;
    const userCode = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    await this.db.query(
      `delete from agent_connects where expires_at < now() - interval '1 day'`,
    );
    await this.db.query(
      `insert into agent_connects (id, user_code, device_hash, client_name, scopes, expires_at)
       values ($1, $2, $3, $4, $5::jsonb, now() + make_interval(mins => $6))`,
      [newId(), userCode, sha256(deviceCode), clientName, json(scopes), LIFETIME_MINUTES],
    );
    const base = this.publicUrl.replace(/\/$/, "");
    const shown = `${userCode.slice(0, 4)}-${userCode.slice(4)}`;
    return {
      deviceCode,
      userCode: shown,
      verificationUri: `${base}/connect`,
      verificationUriComplete: `${base}/connect?code=${shown}`,
      expiresIn: LIFETIME_MINUTES * 60,
      interval: INTERVAL_SECONDS,
    };
  }

  private async byCode(userCode: string): Promise<Row> {
    const [row] = await this.db.query<Row>(`select * from agent_connects where user_code = $1`, [formatCode(userCode)]);
    if (!row || row.expires_at.getTime() < Date.now() || row.status !== "pending") {
      throw new UbyssError(410, "This code has expired", "Codes work once, for ten minutes. Ask the agent to connect again.");
    }
    return row;
  }

  /** What the code asks for, for the approval page: who asks, and what it may do (capped by the person's role). */
  async describe(p: Principal, userCode: string) {
    const row = await this.byCode(userCode);
    const mine = ROLE_PERMISSIONS[p.role];
    return {
      clientName: row.client_name,
      scopes: row.scopes.filter((s): s is Permission => isPermission(s)).map((s) => ({ scope: s, allowed: mine.includes(s) })),
      expiresAt: iso(row.expires_at)!,
      tokenDays: TOKEN_DAYS,
    };
  }

  /** The person allows it (with the scopes they keep) or turns it down. */
  async decide(p: Principal, userCode: string, input: { allow: boolean; scopes?: string[] }): Promise<void> {
    if (p.via !== "session") throw new UbyssError(403, "Not allowed", "Only a signed-in browser can connect an agent.");
    const row = await this.byCode(userCode);
    if (!input.allow) {
      await this.db.query(`update agent_connects set status = 'denied' where id = $1`, [row.id]);
      return;
    }
    const asked = row.scopes;
    const chosen = (input.scopes ?? asked).filter((s) => asked.includes(s));
    const granted = chosen.filter((s): s is Permission => isPermission(s) && ROLE_PERMISSIONS[p.role].includes(s));
    if (!granted.length) throw invalid(["Keep at least one thing it may do."]);
    await this.db.query(
      `update agent_connects set status = 'approved', approved_by = $2, org_id = $3, granted_scopes = $4::jsonb where id = $1 and status = 'pending'`,
      [row.id, p.userId, p.orgId, json(granted)],
    );
    await audit(this.db, p, "agent.connect_approved", row.id, { client: row.client_name, scopes: granted });
  }

  /**
   * A code for the signed-in person's own phone, approved as it is made: they are the one showing it to the
   * phone's camera. The phone trades it for its own token with the same request an agent uses.
   */
  async pairPhone(p: Principal): Promise<{ code: string; expiresAt: string }> {
    if (p.via !== "session") throw new UbyssError(403, "Not allowed", "Only a signed-in browser can pair a phone.");
    const code = `dev_${randomBytes(32).toString("base64url")}`;
    const userCode = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    const scopes = AGENT_DEFAULT_SCOPES.filter((s) => ROLE_PERMISSIONS[p.role].includes(s));
    const [row] = await this.db.query<{ id: string; expires_at: Date }>(
      `insert into agent_connects (id, user_code, device_hash, client_name, scopes, status, approved_by, org_id, granted_scopes, expires_at)
       values ($1, $2, $3, $4, $5::jsonb, 'approved', $6, $7, $5::jsonb, now() + make_interval(mins => $8)) returning id, expires_at`,
      [newId(), userCode, sha256(code), PHONE, json(scopes), p.userId, p.orgId, LIFETIME_MINUTES],
    );
    await audit(this.db, p, "phone.pairing_made", row!.id, { scopes });
    return { code, expiresAt: iso(row!.expires_at)! };
  }

  /** The agent asks whether it was approved yet. The token is handed over once, then the code is spent. */
  async poll(deviceCode: string, phoneName?: string): Promise<AgentConnectPoll> {
    const [row] = await this.db.query<Row>(`select * from agent_connects where device_hash = $1`, [sha256(String(deviceCode))]);
    if (!row || row.status === "used") return { status: "expired" };
    if (row.status === "denied") return { status: "denied" };
    if (row.status === "pending") {
      if (row.expires_at.getTime() < Date.now()) return { status: "expired" };
      const tooSoon = row.last_poll_at && Date.now() - row.last_poll_at.getTime() < (INTERVAL_SECONDS - 1) * 1000;
      await this.db.query(`update agent_connects set last_poll_at = now() where id = $1`, [row.id]);
      return { status: tooSoon ? "slow_down" : "pending" };
    }
    // An approved code still ends on time, with a minute for an agent approved at the last moment to collect it.
    if (row.expires_at.getTime() + 60_000 < Date.now()) return { status: "expired" };
    const spent = await this.db.query(`update agent_connects set status = 'used' where id = $1 and status = 'approved' returning id`, [row.id]);
    if (!spent.length) return { status: "expired" };
    const phone = row.client_name === PHONE;
    const day = new Date().toISOString().slice(0, 10);
    const { token, info } = await this.accounts.createTokenFor(row.approved_by!, row.org_id!, {
      name: `${(phone && phoneName?.trim().slice(0, 60)) || row.client_name.trim()} (connected ${day})`,
      scopes: row.granted_scopes ?? [],
      expiresInDays: TOKEN_DAYS,
      phone,
    });
    const [who] = await this.db.query<{ org: string; name: string }>(
      `select o.name as org, u.name from orgs o, users u where o.id = $1 and u.id = $2`,
      [row.org_id, row.approved_by],
    );
    return { status: "approved", token, scopes: info.scopes, orgName: who?.org ?? "", userName: who?.name ?? "", expiresAt: info.expiresAt };
  }
}
