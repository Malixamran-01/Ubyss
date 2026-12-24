import {expect,it} from "vitest";
import {harness} from "./test-helpers";
import {Registration,moderateAccount} from "./registration";

const password="Long test password 123!";
const profile={name:"Operator",email:"first@example.test",password};
const identity=(email:string)=>({provider:"github",email,subject:email,name:"Person",emailVerified:true});

async function fixture(mode?:string){
  const mail=new Map<string,string>();
  const h=await harness({edition:"cloud",registration:{mode},notifications:{publicUrl:"http://localhost",mailer:{
    async send(m){mail.set(m.to,m.text.match(/[a-f0-9]{24}/)![0]);}
  }}});
  const {accounts,db}=h.ubyss;
  const {principal:owner}=await accounts.setup(profile);
  return {h,accounts,db,owner,mail};
}

it("defaults to invitation only, binds verification to one invite and allows existing sign-ins",async()=>{
  const {h,accounts,db,owner,mail}=await fixture();
  try{
    expect(accounts.registration.mode).toBe("invite_only");
    const email="new@example.test";
    await expect(accounts.requestSignup(email)).rejects.toThrow(/invitation/i);
    await expect(accounts.signInWithIdentity(identity(email))).rejects.toThrow(/invitation/i);
    await expect(accounts.signInEmbedded({email,orgId:owner.orgId})).rejects.toThrow(/invitation/i);
    await expect(accounts.createInvite(owner,{role:"runner"})).rejects.toThrow(/email/i);
    const {token}=await accounts.createInvite(owner,{role:"runner",email});
    await expect(accounts.acceptInvite(token,{},owner)).rejects.toThrow(/another account/);
    await accounts.requestSignup(email,"",token);
    const input={email,name:"Invited",password,code:mail.get(email)!};
    const second=await accounts.createInvite(owner,{role:"runner",email});
    await expect(accounts.acceptInvite(second.token,input,null)).rejects.toThrow(/code/);
    await db.query("update org_entitlements set extra_seats=1");
    const joined=await accounts.acceptInvite(token,input,null);
    expect(joined.principal.orgId).toBe(owner.orgId);
    await expect(accounts.acceptInvite(token,input,null)).rejects.toThrow();
    await expect(accounts.createOrg(joined.principal,"More")).rejects.toThrow(/invitation/i);
    await moderateAccount(db,joined.principal.userId,"suspend");
    expect(await accounts.fromSession(joined.token)).toBeNull();
    await expect(accounts.signIn(input)).rejects.toThrow();
    await moderateAccount(db,joined.principal.userId,"restore");
    expect((await accounts.signIn(input))).toHaveProperty("principal");
    await moderateAccount(db,joined.principal.userId,"suspend");
    await moderateAccount(db,joined.principal.userId,"remove");
    await expect(moderateAccount(db,joined.principal.userId,"restore")).rejects.toThrow(/removed/);
    expect(await db.query("select 1 from memberships where user_id=$1",[joined.principal.userId])).toHaveLength(0);
  }finally{await h.close();}
});

it("keeps closed sign-ins available but disallows registration and new invitations",async()=>{
  const {h,accounts,owner,db}=await fixture("closed");
  try{
    expect(await accounts.signIn(profile)).toHaveProperty("principal");
    await expect(accounts.createInvite(owner,{role:"runner",email:"someone@example.test"})).rejects.toThrow(/closed/);
    await expect(accounts.createOrg(owner,"Another")).rejects.toThrow(/closed/);
    await expect(accounts.signInWithIdentity(identity("other@example.test"))).rejects.toThrow(/closed/);
    await expect(accounts.acceptInvite("unused",{},owner)).rejects.toThrow(/closed/);
    expect(()=>new Registration(db,"cloud",{mode:"public"})).toThrow(/UBYSS_REGISTRATION/);
    expect(()=>new Registration(db,"cloud",{maxOrgs:"0"})).toThrow(/UBYSS_MAX/);
  }finally{await h.close();}
});

it("shares throttles, expires codes and invalidates them after five guesses",async()=>{
  const {h,accounts,db,mail}=await fixture("open");
  try{
    const email="code@example.test";
    await accounts.requestSignup(email);
    const input={...profile,email,code:mail.get(email)!,orgName:"New"};
    await accounts.requestSignup(email);
    expect(mail.get(email)).toBe(input.code);
    for(let i=0;i<5;i++)await expect(accounts.signup({...input,code:"invalid"})).rejects.toThrow(/code/);
    await expect(accounts.signup(input)).rejects.toThrow(/code/);
    await db.query("update cloud_signup set expires_at=now()-interval '1 minute'");
    await accounts.requestSignup(email);
    expect(mail.get(email)).not.toBe(input.code);
    await expect(accounts.signup(input)).rejects.toThrow(/code/);
    await db.query("update cloud_signup set expires_at=now()-interval '1 minute'");
    await expect(accounts.signup({...input,code:mail.get(email)!})).rejects.toThrow(/code/);
    await accounts.registration.throttle("ip","test",1,60);
    await expect(new Registration(db,"cloud").throttle("ip","test",1,60)).rejects.toMatchObject({status:429});
    await db.query("update registration_limits set expires_at=now()");
    await accounts.registration.throttle("ip","test",1,60);
  }finally{await h.close();}
});

it("limits organisation creation across simultaneous requests and Gmail aliases",async()=>{
  const {h,accounts,db,owner}=await fixture("open");
  try{
    await expect(accounts.createOrg(owner,"Second")).rejects.toThrow(/limit/);
    await accounts.signInWithIdentity(identity("one.person@gmail.com"));
    await expect(accounts.signInWithIdentity(identity("oneperson+again@googlemail.com"))).rejects.toThrow(/limit/);
    const {Accounts}=await import("./accounts");
    const api=new Accounts(db,{plans:h.ubyss.plans,registration:{mode:"open",maxOrgs:"2"}});
    const race=await Promise.allSettled([api.createOrg(owner,"A"),api.createOrg(owner,"B")]);
    expect(race.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    expect((await api.me(owner)).canCreateOrg).toBe(false);
    await api.registration.initialize();
  }finally{await h.close();}
});

it("ignores Cloud restrictions on Local",async()=>{
  const h=await harness({registration:{mode:"closed",maxOrgs:"0"}});
  try{
    const {accounts}=h.ubyss;
    const {principal}=await accounts.setup(profile);
    await accounts.createOrg(principal,"Another");
    await accounts.createOrg(principal,"Third");
    expect((await accounts.me(principal)).orgs).toHaveLength(3);
    expect((await accounts.createInvite(principal,{role:"viewer"})).invite.email).toBeNull();
  }finally{await h.close();}
});

it("throttles alias mail across replicas and restores the creation limit on a legacy deployment",async()=>{
  const {h,db,owner,accounts}=await fixture("open");
  try{
    const other=new Registration(db,"cloud",{mode:"open"});
    for(let i=0;i<5;i++)await accounts.registration.throttle("signup-mail","user+"+i+"@gmail.com",5,3600);
    await expect(other.throttle("signup-mail","u.ser@googlemail.com",5,3600)).rejects.toMatchObject({status:429});
    await db.query("delete from registration_origins");
    await other.initialize();
    await other.initialize();
    expect((await accounts.me(owner)).canCreateOrg).toBe(false);
    await expect(accounts.createOrg(owner,"Another")).rejects.toThrow(/limit/);
  }finally{await h.close();}
});

it("accepts a verified provider invitation once and keeps access when registrations close",async()=>{
  const {h,db,owner,accounts}=await fixture();
  try{
    const email="verified@example.test";
    await db.query("update org_entitlements set extra_seats=1");
    const {token}=await accounts.createInvite(owner,{email,role:"viewer"});
    const session=await accounts.signInWithIdentity(identity(email));
    expect(session.principal).toMatchObject({orgId:owner.orgId,role:"viewer"});
    await expect(accounts.inviteInfo(token)).rejects.toThrow();
    const {Accounts}=await import("./accounts");
    const closed=new Accounts(db,{plans:h.ubyss.plans,registration:{mode:"closed"}});
    expect((await closed.signInWithIdentity(identity(email))).principal.userId).toBe(session.principal.userId);
    expect(await db.query("select * from orgs")).toHaveLength(1);
  }finally{await h.close();}
});
