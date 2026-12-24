import { afterEach, describe, expect, it } from "vitest";
import type { Session } from "./accounts";
import type { Principal } from "./access";
import { hashPassword, verifyPassword } from "./accounts";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const PASSWORD = "correct horse battery";

it.each(["local","cloud"] as const)("serializes invite and SSO admission for the last seat in %s",async edition=>{
  let code="";
  h=await harness({edition,notifications:{publicUrl:"http://localhost",mailer:{send:async message=>{
    code=message.text.match(/[a-f0-9]{24}/)?.[0]??"";
  }}}});
  const {accounts,db,plans}=h.ubyss;
  const {principal:owner}=await accounts.setup({name:"Owner",email:"owner@example.test",password:PASSWORD,orgName:"Team"});
  if(edition==="cloud")await db.query("update org_entitlements set extra_seats=1 where org_id=$1",[owner.orgId]);
  const first=await accounts.createInvite(owner,{email:"one@example.test",role:"editor"});
  await accounts.createInvite(owner,{email:"two@example.test",role:"viewer"});
  if(edition==="cloud")await accounts.requestSignup("one@example.test","127.0.0.1",first.token);
  const join=()=>accounts.acceptInvite(first.token,{name:"One",email:"one@example.test",password:PASSWORD,code},null);
  const sso=()=>accounts.signInWithIdentity({provider:"github",subject:"two",email:"two@example.test",emailVerified:true,name:"Two"});
  const results=await Promise.allSettled([join(),sso()]);
  expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(edition==="cloud"?1:2);
  expect((await plans.report(owner.orgId)).usage.seats).toBe(edition==="cloud"?2:3);
  if(edition==="cloud"){
    const failure=results.find(r=>r.status==="rejected");
    expect(failure).toMatchObject({reason:{status:409}});
    const member=(await accounts.members(owner)).find(m=>!m.you)!;
    await accounts.removeMember(owner,member.userId);
    await (results[0]!.status==="rejected"?join():sso());
    expect((await plans.report(owner.orgId)).usage.seats).toBe(2);
  }
});

async function withOwner() {
  h = await harness();
  const { principal } = await h.ubyss.accounts.setup({ name: "Ada", email: "Ada@Example.com", password: PASSWORD, orgName: "Ada Co" });
  return { h, owner: principal };
}

async function member(h: Harness, owner: Principal, role: "editor" | "runner" | "viewer", email: string) {
  const { token } = await h.ubyss.accounts.createInvite(owner, { email, role });
  const { principal } = await h.ubyss.accounts.acceptInvite(token, { name: email.split("@")[0], email, password: PASSWORD }, null);
  return principal;
}

describe("Passwords", () => {
  it("hashes with scrypt and verifies", async () => {
    const stored = await hashPassword(PASSWORD);
    expect(stored).toMatch(/^scrypt\$/);
    expect(stored).not.toContain(PASSWORD);
    expect(await verifyPassword(PASSWORD, stored)).toBe(true);
    expect(await verifyPassword("wrong password!", stored)).toBe(false);
  });
});

describe("Setup and sign-in (ACC-001)", () => {
  it("claims the bootstrap owner once, then signs in with email and password", async () => {
    h = await harness();
    expect(await h.ubyss.accounts.setupRequired()).toBe(true);
    const { principal, token } = await h.ubyss.accounts.setup({ name: "Ada", email: "ada@example.com", password: PASSWORD });
    // The harness's existing workspace belongs to the claimed owner.
    expect(principal).toMatchObject({ orgId: h.actor.orgId, userId: h.actor.userId, role: "owner", via: "session" });
    expect(await h.ubyss.accounts.fromSession(token)).toMatchObject({ userId: h.actor.userId });
    expect(await h.ubyss.accounts.setupRequired()).toBe(false);
    await expect(h.ubyss.accounts.setup({ name: "Eve", email: "eve@example.com", password: PASSWORD })).rejects.toThrow(/already set up/);

    await expect(h.ubyss.accounts.signIn({ email: "ada@example.com", password: "nope nope nope" })).rejects.toThrow(/email or password is wrong/);
    await expect(h.ubyss.accounts.signIn({ email: "nobody@example.com", password: PASSWORD })).rejects.toThrow(/email or password is wrong/);
    const again = (await h.ubyss.accounts.signIn({ email: "ADA@example.com", password: PASSWORD })) as Session;
    expect(again.principal.role).toBe("owner");

    await h.ubyss.accounts.signOut(again.token);
    expect(await h.ubyss.accounts.fromSession(again.token)).toBeNull();
  });

  it("rejects short passwords", async () => {
    h = await harness();
    await expect(h.ubyss.accounts.setup({ name: "Ada", email: "ada@example.com", password: "short" })).rejects.toThrow(/at least 10/);
  });
});

describe("Members, roles and invites (ACC-003, ACC-004)", () => {
  it("invites people with a role and keeps at least one owner", async () => {
    const { h, owner } = await withOwner();
    const runner = await member(h, owner, "runner", "rui@example.com");
    expect(runner.role).toBe("runner");
    expect((await h.ubyss.accounts.members(owner)).map((m) => [m.email, m.role])).toEqual([
      ["ada@example.com", "owner"],
      ["rui@example.com", "runner"],
    ]);
    await expect(h.ubyss.accounts.setMemberRole(owner, owner.userId, "editor")).rejects.toThrow(/at least one owner/);
    await h.ubyss.accounts.setMemberRole(owner, runner.userId, "editor");
    expect(((await h.ubyss.accounts.signIn({ email: "rui@example.com", password: PASSWORD })) as Session).principal.role).toBe("editor");
  });

  it("allows each role exactly its permissions, with per-workspace overrides", async () => {
    const { h, owner } = await withOwner();
    const viewer = await member(h, owner, "viewer", "vic@example.com");
    const access = h.ubyss.access;
    const ws = h.workspaceId;
    expect(await access.can(h.ubyss.db, viewer, "workspace:read", ws)).toBe(true);
    expect(await access.can(h.ubyss.db, viewer, "task:run", ws)).toBe(false);
    expect(await access.can(h.ubyss.db, viewer, "connection:manage")).toBe(false);
    expect(await access.can(h.ubyss.db, owner, "member:manage")).toBe(true);

    await h.ubyss.accounts.setWorkspaceRole(owner, ws, viewer.userId, "runner");
    expect(await access.can(h.ubyss.db, viewer, "task:run", ws)).toBe(true);
    expect(await access.can(h.ubyss.db, viewer, "workspace:edit", ws)).toBe(false);
    await h.ubyss.accounts.setWorkspaceRole(owner, ws, viewer.userId, null);
    expect(await access.can(h.ubyss.db, viewer, "task:run", ws)).toBe(false);
  });

  it("hides personal workspaces from everyone but their creator", async () => {
    const { h, owner } = await withOwner();
    const editor = await member(h, owner, "editor", "eda@example.com");
    const personal = await h.ubyss.workspaces.createFromTemplate(owner, { templateKey: "research-brief", name: "Mine", private: true });
    expect((await h.ubyss.workspaces.list(owner)).map((w) => w.name)).toContain("Mine");
    expect((await h.ubyss.workspaces.list(editor)).map((w) => w.name)).not.toContain("Mine");
    expect(await h.ubyss.access.workspaceRole(h.ubyss.db, editor, personal.id)).toBeNull();
    await expect(h.ubyss.access.ensure(h.ubyss.db, editor, "workspace:read", personal.id)).rejects.toThrow(/not found/);
  });

  it("keeps each org's workspaces in that org", async () => {
    const { h, owner } = await withOwner();
    const other = await h.ubyss.accounts.createOrg(owner, "Side project");
    const inOther: Principal = { ...owner, orgId: other.id };
    expect(await h.ubyss.workspaces.list(inOther)).toEqual([]);
    expect((await h.ubyss.workspaces.list(owner)).length).toBe(1);
    const me = await h.ubyss.accounts.me(owner);
    expect(me.orgs.map((o) => o.name).sort()).toEqual(["Ada Co", "Side project"]);
  });
});

describe("Access tokens (ACC-006)", () => {
  it("issues scoped tokens no wider than the maker's role, and revokes them", async () => {
    const { h, owner } = await withOwner();
    const viewer = await member(h, owner, "viewer", "vic@example.com");
    await expect(h.ubyss.accounts.createToken(viewer, { name: "CI", scopes: ["task:run"] })).rejects.toThrow(/cannot grant task:run/);

    const { token, info } = await h.ubyss.accounts.createToken(owner, { name: "Script", scopes: ["workspace:read", "task:run"], expiresInDays: 30 });
    expect(token).toMatch(/^cnc_/);
    expect(info.prefix).toBe(token.slice(0, 10));
    const p = await h.ubyss.accounts.fromToken(token);
    expect(p).toMatchObject({ userId: owner.userId, scopes: ["workspace:read", "task:run"], via: "token" });
    expect(await h.ubyss.access.can(h.ubyss.db, p!, "task:run", h.workspaceId)).toBe(true);
    expect(await h.ubyss.access.can(h.ubyss.db, p!, "connection:manage")).toBe(false);

    const rows = await h.ubyss.db.query(`select * from api_tokens`);
    expect(JSON.stringify(rows)).not.toContain(token);

    await h.ubyss.accounts.revokeToken(owner, info.id);
    expect(await h.ubyss.accounts.fromToken(token)).toBeNull();
  });
});

describe("Outside identities (OIDC, GitHub)", () => {
  it("needs an invite or an allowed domain, then links the identity", async () => {
    const { h, owner } = await withOwner();
    const identity = { provider: "oidc:google", subject: "123", email: "gia@example.com", emailVerified: true, name: "Gia" };
    await expect(h.ubyss.accounts.signInWithIdentity(identity)).rejects.toThrow(/no invite/i);

    await h.ubyss.accounts.createInvite(owner, { email: "gia@example.com", role: "runner" });
    const first = await h.ubyss.accounts.signInWithIdentity(identity);
    expect(first.principal.role).toBe("runner");
    const second = await h.ubyss.accounts.signInWithIdentity({ ...identity, email: "changed@example.com" });
    expect(second.principal.userId).toBe(first.principal.userId);

    // An existing password account links by verified email.
    const linked = await h.ubyss.accounts.signInWithIdentity({ provider: "github", subject: "9", email: "ada@example.com", emailVerified: true, name: "Ada" });
    expect(linked.principal.userId).toBe(owner.userId);
    await expect(
      h.ubyss.accounts.signInWithIdentity({ provider: "github", subject: "10", email: "ada@example.com", emailVerified: false, name: "Ada" }),
    ).rejects.toThrow(/verified email/);
  });
});
