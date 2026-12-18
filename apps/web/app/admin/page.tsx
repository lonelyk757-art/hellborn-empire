import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@hellborn/database";
import { loadWebEnv, verifySession } from "@hellborn/shared";
import { setFileVisibility, setUserStatus, setRequestStatus, setGroupEnabled, setGateActive } from "./actions";

export const dynamic = "force-dynamic";
const date = (d: Date) => d.toLocaleString();
export default async function AdminPage() {
  let env;
  try { env = loadWebEnv(); } catch { return <main className="auth-wrap"><div className="auth-card"><h1>SETUP REQUIRED</h1><p className="muted">Configure the web environment before opening administration.</p></div></main>; }
  const jar = await cookies();
  const session = verifySession(jar.get("hb_session")?.value, env.SESSION_SECRET);
  if (!session) redirect("/launch");
  const actor = await prisma.user.findUnique({where:{id:session.uid},include:{admin:true}});
  if (!actor || actor.telegramId !== session.tg || actor.status !== "ACTIVE") redirect("/launch");
  const owner = actor.telegramId === env.OWNER_ID;
  if (!owner && !actor.admin) redirect("/dashboard");
  const permissions = new Set(owner ? ["FILES", "USERS", "REQUESTS", "GROUPS", "GATES", "GIVEAWAYS", "EMOJIS"] : actor.admin?.permissions ?? []);
  const [users, files, requests, groups, gates, giveaways, emojis, logs, counts] = await Promise.all([
    prisma.user.findMany({orderBy:{createdAt:"desc"},take:30,select:{id:true,telegramId:true,telegramUsername:true,firstName:true,status:true,createdAt:true,validReferralCount:true}}),
    prisma.file.findMany({where:{deletedAt:null},orderBy:{createdAt:"desc"},take:30,select:{id:true,title:true,category:true,isPublished:true,isAvailable:true,unlockCount:true,createdAt:true}}),
    prisma.fileRequest.findMany({include:{user:{select:{telegramId:true,telegramUsername:true}}},orderBy:{createdAt:"desc"},take:30}),
    prisma.telegramGroup.findMany({orderBy:{updatedAt:"desc"},take:30}),
    prisma.joinGate.findMany({orderBy:{createdAt:"desc"},take:30}),
    prisma.giveaway.findMany({include:{file:{select:{title:true}}},orderBy:{createdAt:"desc"},take:15}),
    prisma.emoji.findMany({orderBy:{createdAt:"desc"},take:20}),
    prisma.activityLog.findMany({orderBy:{createdAt:"desc"},take:20,select:{action:true,entityType:true,createdAt:true,actorTelegramId:true}}),
    Promise.all([prisma.user.count(),prisma.user.count({where:{status:"ACTIVE"}}),prisma.file.count({where:{deletedAt:null}}),prisma.fileRequest.count({where:{status:"OPEN"}}),prisma.telegramGroup.count(),prisma.giveaway.count({where:{status:"ACTIVE"}})])
  ]);
  const [allUsers,activeUsers,fileCount,openRequests,groupCount,activeGiveaways]=counts;
  return <main className="dash-wrap">
    <nav><b>𓆤</b> THE HELLBORN EMPIRE <span>{owner?"OWNER CONSOLE":"ADMIN CONSOLE"}</span></nav>
    <div className="dash-hero"><small>NETWORK CONTROL / WEB ADMINISTRATION</small><h1>COMMAND<br/><i>CENTER</i></h1><p>Manage the file network, members, requests, groups and access gates.</p><div className="admin-links"><a href="/dashboard">MEMBER DASHBOARD</a><a href="/">PUBLIC WEBSITE</a><form action="/api/logout" method="post"><button className="logout">SIGN OUT</button></form></div></div>
    <section className="stats-grid">
      <article><strong>{allUsers}</strong><h2>REGISTERED MEMBERS</h2><p>{activeUsers} active</p></article>
      <article><strong>{fileCount}</strong><h2>FILES IN VAULT</h2><p>Published and drafts</p></article>
      <article><strong>{openRequests}</strong><h2>OPEN REQUESTS</h2><p>Awaiting responses</p></article>
      <article><strong>{activeGiveaways}</strong><h2>ACTIVE GIVEAWAYS</h2><p>{groupCount} registered groups</p></article>
    </section>
    <section className="admin-section"><article><div className="section-head"><h2>FILE VAULT</h2><span>Latest 30</span></div>{permissions.has("FILES") && files.map(f=><div className="manage-row" key={f.id}><div><b>{f.title}</b><small>{f.category} · {f.unlockCount} unlocks · {f.isAvailable?"Available":"Unavailable"}</small></div><form action={setFileVisibility}><input type="hidden" name="id" value={f.id}/><input type="hidden" name="published" value={String(!f.isPublished)}/><button className="mini-btn">{f.isPublished?"UNPUBLISH":"PUBLISH"}</button></form></div>)}</article>
    <article><div className="section-head"><h2>MEMBER MANAGEMENT</h2><span>Latest 30 · owner-only status changes</span></div>{permissions.has("USERS") && users.map(u=><div className="manage-row" key={u.id}><div><b>{u.firstName||u.telegramUsername||u.telegramId}</b><small>ID {u.telegramId} · {u.validReferralCount} referrals · {u.status}</small></div>{owner&&<form action={setUserStatus} className="inline-form"><input type="hidden" name="telegramId" value={u.telegramId}/><select name="status" defaultValue={u.status}><option>ACTIVE</option><option>SUSPENDED</option><option>BANNED</option><option>TERMINATED</option></select><button className="mini-btn">SAVE</button></form>}</div>)}</article></section>
    <section className="admin-section"><article><div className="section-head"><h2>REQUEST BOARD</h2><span>Latest 30</span></div>{permissions.has("REQUESTS") && requests.map(r=><div className="manage-row stacked" key={r.id}><div><b>#{r.number} · {r.text}</b><small>By {r.user.telegramUsername?`@${r.user.telegramUsername}`:r.user.telegramId} · {date(r.createdAt)}</small></div><form action={setRequestStatus} className="inline-form"><input type="hidden" name="id" value={r.id}/><select name="status" defaultValue={r.status}><option>OPEN</option><option>FULFILLED</option><option>CANCELLED</option><option>REMOVED</option></select><button className="mini-btn">UPDATE</button></form></div>)}</article>
    <article><div className="section-head"><h2>GROUP CONTROL</h2><span>Registered Telegram chats</span></div>{permissions.has("GROUPS") && groups.map(g=><div className="manage-row" key={g.id}><div><b>{g.title||g.chatId}</b><small>{g.type} · {g.botCanPost?"Bot can post":"Posting not confirmed"}</small></div><form action={setGroupEnabled}><input type="hidden" name="id" value={g.id}/><input type="hidden" name="enabled" value={String(!g.enabled)}/><button className="mini-btn">{g.enabled?"DISABLE":"ENABLE"}</button></form></div>)}</article></section>
    <section className="admin-section"><article><div className="section-head"><h2>JOIN GATES</h2><span>Access requirements</span></div>{permissions.has("GATES") && gates.map(g=><div className="manage-row" key={g.id}><div><b>{g.title||g.chatId}</b><small>{g.chatId} · {g.inviteUrl||"No invite URL"}</small></div><form action={setGateActive}><input type="hidden" name="id" value={g.id}/><input type="hidden" name="active" value={String(!g.isActive)}/><button className="mini-btn">{g.isActive?"TURN OFF":"ACTIVATE"}</button></form></div>)}</article>
    <article><div className="section-head"><h2>GIVEAWAYS & EMOJI</h2><span>Recent records</span></div>{permissions.has("GIVEAWAYS") && giveaways.map(g=><div className="manage-row" key={g.id}><div><b>#{g.number} · {g.title}</b><small>{g.file.title} · {g.status} · ends {date(g.endsAt)}</small></div></div>)}{permissions.has("EMOJIS") && emojis.map(e=><div className="manage-row" key={e.id}><div><b>{e.fallback} {e.name}</b><small>{e.setName||"Custom emoji"} · {e.isAnimated?"Animated":"Static"}</small></div></div>)}</article></section>
    <article className="activity"><div className="section-head"><h2>RECENT ACTIVITY</h2><span>Latest 20 events</span></div>{logs.map((l,i)=><div className="manage-row" key={i}><div><b>{l.action}</b><small>{l.entityType||"Event"} · {l.actorTelegramId||"System"} · {date(l.createdAt)}</small></div></div>)}</article>
    <footer>𓆤 THE HELLBORN EMPIRE <span>LEGACY OVER ATTENTION. PURPOSE OVER NOISE.</span></footer>
  </main>;
}
