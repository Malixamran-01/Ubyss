import { createHash } from "node:crypto";
import type { Db, Queryable } from "@ubyss/db";
import { UbyssError, conflict } from "./errors";

export type RegistrationOptions = { mode?: string | undefined; maxOrgs?: string | undefined };
const digest = (s:string) => createHash("sha256").update(s).digest("hex");

// Treat known consumer Gmail aliases as one mailbox for allowances only.
// Never use this comparison to authenticate, link identities or accept an invite.
function mailbox(email:string) {
  const [local,domain] = email.trim().toLowerCase().split("@");
  return digest(domain==="gmail.com" || domain==="googlemail.com"
    ? local!.split("+")[0]!.replaceAll(".","")+"@gmail.com" : email.trim().toLowerCase());
}

export class Registration {
  readonly mode: "local"|"open"|"invite_only"|"closed";
  readonly maxOrgs: number;
  constructor(private db: Db, edition:"local"|"cloud", options:RegistrationOptions={}) {
    const mode = options.mode ?? "invite_only";
    if(edition==="local"){
      this.mode="local";
      this.maxOrgs=0;
      return;
    }
    if (mode!=="open" && mode!=="invite_only" && mode!=="closed")
      throw new Error("UBYSS_REGISTRATION must be open, invite_only or closed");
    this.mode=mode;
    this.maxOrgs=Number(options.maxOrgs??1);
    if(!Number.isSafeInteger(this.maxOrgs)||this.maxOrgs<1)
      throw new Error("UBYSS_MAX_ORGS_PER_USER must be a positive integer");
  }

  async initialize(){
    if(this.mode==="local") return;
    // Preserve existing organisations, including those from before registration controls.
    const rows=await this.db.query<{org_id:string;user_id:string;email:string}>(`
      select distinct on (m.org_id) m.org_id,m.user_id,u.email
      from memberships m join users u on u.id=m.user_id
      where m.role='owner' and not exists(select 1 from registration_origins o where o.org_id=m.org_id)
      order by m.org_id,u.created_at,m.user_id`);
    if(rows.length) await this.db.query(`insert into registration_origins(org_id,creator,mailbox)
      select * from unnest($1::uuid[],$2::uuid[],$3::text[]) on conflict do nothing`,
      [rows.map(r=>r.org_id),rows.map(r=>r.user_id),rows.map(r=>mailbox(r.email))]);
  }

  allow(invited=false){
    if(this.mode==="local"||this.mode==="open"||(invited&&this.mode==="invite_only"))return;
    throw new UbyssError(403,"Registration unavailable",this.mode==="closed"?"Registration is closed.":"An invitation is required.");
  }

  async checkAddress(q:Queryable,email:string){
    if(this.mode==="local")return;
    if((await q.query("select 1 from registration_blocks where mailbox=$1",[mailbox(email)])).length)
      throw new UbyssError(403,"Registration unavailable","Contact the service operator.");
  }

  async canCreate(userId:string,email:string){
    if(this.mode==="local")return true;
    if(this.mode!=="open")return false;
    const [n]=await this.db.query<{total:number}>("select count(*)::int total from registration_origins where creator=$1 or mailbox=$2",[userId,mailbox(email)]);
    return n!.total<this.maxOrgs;
  }

  async record(q:Queryable,userId:string,orgId:string,bootstrap=false){
    if(this.mode==="local") return;
    if(!bootstrap)this.allow();
    const [u]=await q.query<{email:string}>("select email from users where id=$1 and disabled_at is null for update",[userId]);
    if(!u)throw new UbyssError(403,"Account unavailable");
    const key=mailbox(u.email);
    await q.query("select pg_advisory_xact_lock(hashtext($1))",["registration:"+key]);
    if(!bootstrap){
      await this.checkAddress(q,u.email);
      const [n]=await q.query<{total:number}>(`select count(*)::int total from registration_origins
        where creator=$1 or mailbox=$2`,[userId,key]);
      if(n!.total>=this.maxOrgs)throw conflict("Organisation creation limit reached. Switch to an existing organisation.");
    }
    await q.query("insert into registration_origins values($1,$2,$3) on conflict(org_id) do update set creator=excluded.creator,mailbox=excluded.mailbox",[orgId,userId,key]);
  }

  // Persist across API replicas. All increments commit separately from any rejected signup.
  async throttle(action:string,key:string,max:number,seconds:number){
    if(this.mode==="local"||!key)return;
    const rows=await this.db.query(`insert into registration_limits as l values($1,1,now()+make_interval(secs=>$2))
      on conflict(bucket) do update set hits=case when l.expires_at<=now() then 1 else l.hits+1 end,
      expires_at=case when l.expires_at<=now() then excluded.expires_at else l.expires_at end
      where l.hits<$3 or l.expires_at<=now() returning hits`,[digest(action+":"+(action==="signup-mail"?mailbox(key):key)),seconds,max]);
    if(!rows.length)throw new UbyssError(429,"Too many attempts","Please wait before trying again.");
    if(Math.random()<0.02) await this.db.query("delete from registration_limits where bucket in (select bucket from registration_limits where expires_at<=now() limit 500)");
  }
}

// Cloud operator only. There is deliberately no tenant-facing route for this operation.
export async function moderateAccount(db:Db, userId:string, action:"suspend"|"restore"|"remove"){
  const {Plans}=await import("./plans");
  await db.tx(async q=>{
    const [user]=await q.query<{email:string;disabled_at:Date|null}>("select email,disabled_at from users where id=$1 for update",[userId]);
    if(!user)throw conflict("Account not found.");
    const [block]=await q.query<{removed:boolean}>("select removed from registration_blocks where user_id=$1",[userId]);
    if(block?.removed)throw conflict("This account has already been removed.");
    if(action==="restore"){
      if(!block)throw conflict("This account was not suspended here.");
      const plans=new Plans(db,"cloud");
      const memberships=await q.query<{org_id:string}>("select org_id from memberships where user_id=$1 order by org_id",[userId]);
      for(const m of memberships)await plans.requireRoom(q,m.org_id,"seats");
      await q.query("delete from registration_blocks where user_id=$1",[userId]);
      await q.query("update users set disabled_at=null where id=$1",[userId]);
    }else{
      if(action==="remove" && (!block || !user.disabled_at))throw conflict("Suspend the account before removing it.");
      if(action==="remove" && (await q.query("select 1 from memberships where user_id=$1 and role='owner'",[userId])).length)
        throw conflict("Transfer all owner roles before removing the account.");
      await q.query("update users set disabled_at=now() where id=$1",[userId]);
      await q.query("insert into registration_blocks(mailbox,user_id) values($1,$2) on conflict do nothing",[mailbox(user.email),userId]);
      await q.query("delete from sessions where user_id=$1",[userId]);
      await q.query("update api_tokens set revoked_at=now() where user_id=$1 and revoked_at is null",[userId]);
      await q.query("delete from password_resets where user_id=$1",[userId]);
      await q.query("delete from auth_challenges where user_id=$1",[userId]);
      await q.query("delete from cloud_signup where email=$1",[user.email]);
      await q.query("update invites set expires_at=now() where (created_by=$1 or email=$2) and accepted_at is null",[userId,user.email]);
      if(action==="remove"){
        for(const table of ["identities","passkeys","recovery_codes","user_totp","workspace_members","memberships","library_state"])
          await q.query("delete from "+table+" where user_id=$1",[userId]);
        await q.query("update users set name='Deleted account',email=$2,password_hash=null where id=$1",[userId,userId+"@removed.invalid"]);
        await q.query("update registration_blocks set removed=true where user_id=$1",[userId]);
      }
    }
    await q.query("insert into registration_events(user_id,action) values($1,$2)",[userId,action]);
  });
}
