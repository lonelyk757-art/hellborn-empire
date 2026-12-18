import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@hellborn/database";
import { loadWebEnv, verifySession } from "@hellborn/shared";

export const dynamic = "force-dynamic";
export default async function DashboardPage() {
  let env;
  try { env = loadWebEnv(); } catch { return <main className="auth-wrap"><div className="auth-card"><h1>SETUP REQUIRED</h1><p className="muted">The website environment is incomplete. Configure the required values in the root .env file.</p></div></main>; }
  const jar = await cookies();
  const session = verifySession(jar.get("hb_session")?.value, env.SESSION_SECRET);
  if (!session) redirect("/launch");
  const user = await prisma.user.findUnique({ where: { id: session.uid }, include: { profile: true, admin: true } });
  if (!user || user.telegramId !== session.tg || user.status !== "ACTIVE") redirect("/launch");
  const [unlocks, referrals, requests, activeGiveaways, fileCount, userCount] = await Promise.all([
    prisma.fileUnlock.count({ where: { userId: user.id } }),
    prisma.referral.count({ where: { referrerId: user.id, status: "VALID" } }),
    prisma.fileRequest.count({ where: { userId: user.id, status: "OPEN" } }),
    prisma.giveaway.count({ where: { status: "ACTIVE" } }),
    prisma.file.count({ where: { isAvailable: true, isPublished: true, deletedAt: null } }),
    prisma.user.count({ where: { status: "ACTIVE" } }),
  ]);
  const isOwner = user.telegramId === env.OWNER_ID;
  const isAdmin = isOwner || Boolean(user.admin);
  const name = user.profile?.displayName || user.firstName || user.telegramUsername || "Member";
  return <main className="dash-wrap">
    <nav><b>𓆤</b> THE HELLBORN EMPIRE <span>{isOwner ? "OWNER ACCESS" : isAdmin ? "ADMIN ACCESS" : "MEMBER ACCESS"}</span></nav>
    <header className="dash-hero"><small>PERSONAL COMMAND CENTER</small><h1>WELCOME BACK,<br/><i>{name.toUpperCase()}</i></h1><p>Your network activity and account overview.</p><div className="admin-links">{isAdmin && <a href="/admin">OPEN ADMIN CONSOLE ↗</a>}<a href={`https://t.me/${env.NEXT_PUBLIC_BOT_USERNAME}`}>OPEN BOT ↗</a><form action="/api/logout" method="post"><button className="logout">SIGN OUT</button></form></div></header>
    <section className="stats-grid">
      <article><strong>{unlocks}</strong><h2>UNLOCKED FILES</h2><p>Your personal library</p></article>
      <article><strong>{referrals}</strong><h2>VALID REFERRALS</h2><p>Qualified invitations</p></article>
      <article><strong>{requests}</strong><h2>OPEN REQUESTS</h2><p>Your active requests</p></article>
      <article><strong>{activeGiveaways}</strong><h2>ACTIVE GIVEAWAYS</h2><p>Currently running</p></article>
    </section>
    <section className="dash-lower"><article><h2>YOUR ACCOUNT</h2><p>Telegram ID <b>{user.telegramId}</b></p><p>Username <b>{user.telegramUsername ? `@${user.telegramUsername}` : "Not set"}</b></p><p>Status <b className="good">{user.status}</b></p><p>Joined <b>{user.createdAt.toLocaleDateString()}</b></p></article>
      <article><h2>EMPIRE NETWORK</h2><p>Published files <b>{fileCount}</b></p><p>Active members <b>{userCount}</b></p><p>Account role <b>{isOwner ? "Owner" : isAdmin ? "Administrator" : "Member"}</b></p><p className="muted">File browsing, requests and account management remain available through the Telegram bot.</p></article></section>
    <footer>𓆤 THE HELLBORN EMPIRE <span>LEGACY OVER ATTENTION. PURPOSE OVER NOISE.</span></footer>
  </main>;
}
